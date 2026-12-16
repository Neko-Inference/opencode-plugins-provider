// TUI part of the provider plugin.
//
// Shows a small "inference on Neko" card in the session sidebar whenever the
// selected model belongs to the provider this plugin registers. The card is
// additively appended to the sidebar footer, so it never replaces the built-in
// session details.
//
// The cat companion changes pose with the session state: thinking dots, running
// while streaming, chasing a spark while running tools, waiting for input,
// happy when done, sad on errors, and sleeping after a quiet spell. A TPS line
// shows live generation speed and finalises from the provider's usage when the
// step ends.
//
// OpenCode publishes the right sidebar to plugins as `sidebar.content` and
// `sidebar.footer`; there is no dedicated `sidebar.footer.status` slot, so the
// footer is the closest "status" anchor. Switch `append` to `sidebar.content`
// to place it above the footer instead.

import { Plugin } from "@opencode/plugin/tui";
import { Show, createEffect, createSignal, onCleanup } from "solid-js";

const DEFAULT_PROVIDER_ID = "neko-ai";
const DEFAULT_ICON = "=^._.^=";
const BLINK_ICON = "=^.-.^=";
const DEFAULT_TEXT = "inference on Neko";
const RUN_OFFSETS = [0, 1, 2, 3, 2, 1];
const RUN_INTERVAL_MS = 90;
const BLINK_INTERVAL_MS = 3200;
const BLINK_DURATION_MS = 150;
const SLEEP_AFTER_MS = 12_000;
const HAPPY_DURATION_MS = 2600;
const ERROR_DURATION_MS = 3200;

type CatMood =
  | "idle"
  | "sleeping"
  | "thinking"
  | "running"
  | "tool"
  | "waiting"
  | "happy"
  | "error";

// Rough tokenizer for live TPS before the provider reports exact usage:
// one token per wide/CJK character, about four ASCII characters per token.
function estimateTokens(text: string) {
  let tokens = 0;
  for (const char of text) {
    const code = char.codePointAt(0)!;
    tokens += code > 0x2e7f ? 1 : 0.25;
  }
  return tokens;
}

type StepStats = {
  startedAt: number;
  firstTokenAt?: number;
  tokens: number;
};

type Animation = {
  frames: string[];
  interval: number;
};

export default Plugin.define({
  id: "provider.models.tui",
  setup(context) {
    const options = context.options as {
      providerID?: string;
      statusIcon?: string;
      statusText?: string;
    };
    const providerID = options.providerID ?? DEFAULT_PROVIDER_ID;
    const icon = options.statusIcon ?? DEFAULT_ICON;
    const label = options.statusText ?? DEFAULT_TEXT;
    const laneWidth = icon.length + 6;

    const sprite = (body: string, suffix = "") =>
      ((icon === DEFAULT_ICON ? body : icon) + suffix).padEnd(laneWidth, " ");
    const framesWithSuffix = (body: string, suffixes: string[]) =>
      suffixes.map((suffix) => sprite(body, suffix));

    const animations: Partial<Record<CatMood, Animation>> = {
      thinking: {
        frames: framesWithSuffix("=^.o.^=", [" .", " ..", " ...", " .."]),
        interval: 320,
      },
      running: {
        frames: RUN_OFFSETS.map((offset) =>
          (" ".repeat(offset) + icon).padEnd(laneWidth, " "),
        ),
        interval: RUN_INTERVAL_MS,
      },
      tool: {
        frames: framesWithSuffix("=^>.<^=", [" *", "  *", "   *", "  *"]),
        interval: 130,
      },
      waiting: {
        frames: [
          sprite("=^._.^=", " ?"),
          sprite("=^o.o^=", " ?"),
        ],
        interval: 480,
      },
      happy: {
        frames: framesWithSuffix("=^._.^=", [" <3", "  <3", "   <3", "  <3"]),
        interval: 220,
      },
      error: {
        frames: [
          sprite("=^T.T^=", " !"),
          sprite("=^;.;^=", " !"),
        ],
        interval: 340,
      },
      sleeping: {
        frames: framesWithSuffix("=^.-.^=", [" z", "  Z", " zz", "  Z"]),
        interval: 650,
      },
    };
    const idleFrame = sprite(icon);
    const idleBlinkFrame = sprite(icon === DEFAULT_ICON ? BLINK_ICON : icon);

    const [moods, setMoods] = createSignal<Record<string, CatMood | undefined>>(
      {},
    );
    const [tpsBySession, setTpsBySession] = createSignal<
      Record<string, number | undefined>
    >({});
    const steps = new Map<string, StepStats>();
    const moodTimers = new Map<string, ReturnType<typeof setTimeout>>();
    const activeTools = new Map<string, Set<string>>();
    const pendingRequests = new Map<string, Set<string>>();

    const setMood = (sessionID: string, mood: CatMood) => {
      setMoods((current) =>
        current[sessionID] === mood
          ? current
          : { ...current, [sessionID]: mood },
      );
    };

    const clearMoodTimer = (sessionID: string) => {
      const timer = moodTimers.get(sessionID);
      if (timer !== undefined) {
        clearTimeout(timer);
        moodTimers.delete(sessionID);
      }
    };

    const setTps = (sessionID: string, value: number) => {
      setTpsBySession((current) => ({ ...current, [sessionID]: value }));
    };

    const settleMood = (sessionID: string) => {
      if ((pendingRequests.get(sessionID)?.size ?? 0) > 0) {
        setMood(sessionID, "waiting");
        return;
      }
      if ((activeTools.get(sessionID)?.size ?? 0) > 0) {
        setMood(sessionID, "tool");
        return;
      }
      const running = context.data.session.status(sessionID) === "running";
      setMood(sessionID, running ? "thinking" : "idle");
    };

    const setTransientMood = (
      sessionID: string,
      mood: CatMood,
      duration: number,
    ) => {
      clearMoodTimer(sessionID);
      setMood(sessionID, mood);
      const timer = setTimeout(() => {
        moodTimers.delete(sessionID);
        settleMood(sessionID);
      }, duration);
      moodTimers.set(sessionID, timer);
    };

    const setStreamingMood = (sessionID: string, mood: CatMood) => {
      if ((pendingRequests.get(sessionID)?.size ?? 0) > 0) return;
      if ((activeTools.get(sessionID)?.size ?? 0) > 0) return;
      setMood(sessionID, mood);
    };

    const addEntry = (
      map: Map<string, Set<string>>,
      sessionID: string,
      key: string,
      mood: CatMood,
    ) => {
      let entries = map.get(sessionID);
      if (!entries) {
        entries = new Set();
        map.set(sessionID, entries);
      }
      entries.add(key);
      setMood(sessionID, mood);
    };

    const removeEntry = (
      map: Map<string, Set<string>>,
      sessionID: string,
      key: string,
    ) => {
      const entries = map.get(sessionID);
      if (entries) {
        entries.delete(key);
        if (entries.size === 0) map.delete(sessionID);
      }
      if ((entries?.size ?? 0) === 0) settleMood(sessionID);
    };

    const ensureStep = (sessionID: string, startedAt: number) => {
      let step = steps.get(sessionID);
      if (!step) {
        step = { startedAt, tokens: 0 };
        steps.set(sessionID, step);
      }
      return step;
    };

    const onDelta = (
      mood: CatMood,
      event: { created: number; data: { sessionID: string; delta: string } },
    ) => {
      const { sessionID, delta } = event.data;
      setStreamingMood(sessionID, mood);
      const step = ensureStep(sessionID, event.created);
      step.firstTokenAt ??= event.created;
      step.tokens += estimateTokens(delta);
      const elapsed = (event.created - step.firstTokenAt) / 1000;
      if (elapsed >= 0.05) setTps(sessionID, step.tokens / elapsed);
    };

    const offs = [
      context.data.on("session.execution.started", (event) => {
        const { sessionID } = event.data;
        clearMoodTimer(sessionID);
        activeTools.delete(sessionID);
        if ((pendingRequests.get(sessionID)?.size ?? 0) > 0) {
          setMood(sessionID, "waiting");
        } else {
          setMood(sessionID, "thinking");
        }
      }),
      context.data.on("session.execution.succeeded", (event) => {
        const { sessionID } = event.data;
        activeTools.delete(sessionID);
        pendingRequests.delete(sessionID);
        setTransientMood(sessionID, "happy", HAPPY_DURATION_MS);
      }),
      context.data.on("session.execution.failed", (event) => {
        const { sessionID } = event.data;
        activeTools.delete(sessionID);
        pendingRequests.delete(sessionID);
        setTransientMood(sessionID, "error", ERROR_DURATION_MS);
      }),
      context.data.on("session.execution.interrupted", (event) => {
        const { sessionID } = event.data;
        clearMoodTimer(sessionID);
        activeTools.delete(sessionID);
        pendingRequests.delete(sessionID);
        setMood(sessionID, "idle");
      }),
      context.data.on("session.step.started", (event) => {
        const { sessionID } = event.data;
        clearMoodTimer(sessionID);
        steps.set(sessionID, {
          startedAt: event.data.started ?? event.created,
          tokens: 0,
        });
        if ((pendingRequests.get(sessionID)?.size ?? 0) > 0) {
          setMood(sessionID, "waiting");
        } else if ((activeTools.get(sessionID)?.size ?? 0) > 0) {
          setMood(sessionID, "tool");
        } else {
          setMood(sessionID, "thinking");
        }
      }),
      context.data.on("session.step.first-token", (event) => {
        const step = ensureStep(event.data.sessionID, event.created);
        step.firstTokenAt ??= event.created;
      }),
      context.data.on("session.reasoning.started", (event) => {
        setStreamingMood(event.data.sessionID, "thinking");
      }),
      context.data.on("session.reasoning.delta", (event) => {
        onDelta("thinking", event);
      }),
      context.data.on("session.text.started", (event) => {
        setStreamingMood(event.data.sessionID, "running");
      }),
      context.data.on("session.text.delta", (event) => {
        onDelta("running", event);
      }),
      context.data.on("session.tool.input.started", (event) => {
        addEntry(activeTools, event.data.sessionID, event.data.id, "tool");
      }),
      context.data.on("session.tool.called", (event) => {
        addEntry(activeTools, event.data.sessionID, event.data.id, "tool");
      }),
      context.data.on("session.tool.success", (event) => {
        removeEntry(activeTools, event.data.sessionID, event.data.id);
      }),
      context.data.on("session.tool.failed", (event) => {
        const { sessionID, id } = event.data;
        const tools = activeTools.get(sessionID);
        if (tools) {
          tools.delete(id);
          if (tools.size === 0) activeTools.delete(sessionID);
        }
        if (
          (tools?.size ?? 0) === 0 &&
          (pendingRequests.get(sessionID)?.size ?? 0) === 0
        ) {
          setTransientMood(sessionID, "error", 1400);
        } else {
          settleMood(sessionID);
        }
      }),
      context.data.on("permission.asked", (event) => {
        addEntry(
          pendingRequests,
          event.data.sessionID,
          `p:${event.data.id}`,
          "waiting",
        );
      }),
      context.data.on("permission.replied", (event) => {
        removeEntry(
          pendingRequests,
          event.data.sessionID,
          `p:${event.data.requestID}`,
        );
      }),
      context.data.on("form.created", (event) => {
        addEntry(
          pendingRequests,
          event.data.form.sessionID,
          `f:${event.data.form.id}`,
          "waiting",
        );
      }),
      context.data.on("form.replied", (event) => {
        removeEntry(
          pendingRequests,
          event.data.sessionID,
          `f:${event.data.id}`,
        );
      }),
      context.data.on("form.cancelled", (event) => {
        removeEntry(
          pendingRequests,
          event.data.sessionID,
          `f:${event.data.id}`,
        );
      }),
      context.data.on("session.step.ended", (event) => {
        const { sessionID, tokens } = event.data;
        const step = steps.get(sessionID);
        steps.delete(sessionID);
        const generated = tokens.output + tokens.reasoning;
        const start = step?.firstTokenAt ?? step?.startedAt;
        if (generated > 0 && start !== undefined) {
          const elapsed = (event.created - start) / 1000;
          if (elapsed > 0.05) setTps(sessionID, generated / elapsed);
        }
        settleMood(sessionID);
      }),
      context.data.on("session.step.failed", (event) => {
        const { sessionID } = event.data;
        const step = steps.get(sessionID);
        steps.delete(sessionID);
        if (step && (pendingRequests.get(sessionID)?.size ?? 0) === 0) {
          setTransientMood(sessionID, "error", 1800);
        } else {
          settleMood(sessionID);
        }
      }),
    ];

    const CatBadge = (props: { sessionID: string }) => {
      const [frame, setFrame] = createSignal(0);
      const [blink, setBlink] = createSignal(false);
      const [sleeping, setSleeping] = createSignal(false);
      const running = () =>
        context.data.session.status(props.sessionID) === "running";
      const rawMood = () => moods()[props.sessionID] ?? "idle";
      const mood = (): CatMood => {
        const current = rawMood();
        if (!running()) {
          if (
            current === "happy" ||
            current === "error" ||
            current === "waiting"
          ) {
            return current;
          }
          return "idle";
        }
        if (current === "idle" || current === "happy" || current === "error") {
          return "thinking";
        }
        return current;
      };
      const activeMood = (): CatMood =>
        mood() === "idle" && sleeping() ? "sleeping" : mood();
      const animation = () => animations[activeMood()];
      const spriteText = () => {
        const current = activeMood();
        if (current === "idle") return blink() ? idleBlinkFrame : idleFrame;
        const anim = animations[current];
        if (!anim) return idleFrame;
        return anim.frames[frame() % anim.frames.length];
      };
      const tps = () => tpsBySession()[props.sessionID];
      const tpsText = () => {
        const value = tps();
        return value === undefined ? "-- tok/s" : `${value.toFixed(1)} tok/s`;
      };
      const catColor = () => {
        switch (activeMood()) {
          case "error":
            return context.theme.text.feedback.error.base;
          case "happy":
            return context.theme.text.feedback.success.base;
          case "waiting":
            return context.theme.text.feedback.warning.base;
          case "sleeping":
            return context.theme.text.faint;
          case "idle":
            return context.theme.text.muted;
          default:
            return context.theme.text.base;
        }
      };
      const dotColor = () => {
        switch (activeMood()) {
          case "error":
            return context.theme.text.feedback.error.base;
          case "waiting":
            return context.theme.text.feedback.warning.base;
          case "happy":
          case "thinking":
          case "running":
          case "tool":
            return context.theme.text.feedback.success.base;
          default:
            return context.theme.text.faint;
        }
      };

      createEffect(() => {
        const anim = animation();
        if (!anim) return;
        setFrame(0);
        const timer = setInterval(
          () => setFrame((current) => (current + 1) % anim.frames.length),
          anim.interval,
        );
        onCleanup(() => clearInterval(timer));
      });

      createEffect(() => {
        if (mood() !== "idle") {
          setSleeping(false);
          return;
        }
        setSleeping(false);
        const timer = setTimeout(() => setSleeping(true), SLEEP_AFTER_MS);
        onCleanup(() => clearTimeout(timer));
      });

      createEffect(() => {
        if (mood() !== "idle" || sleeping()) {
          setBlink(false);
          return;
        }
        let close: ReturnType<typeof setTimeout> | undefined;
        const timer = setInterval(() => {
          setBlink(true);
          close = setTimeout(() => setBlink(false), BLINK_DURATION_MS);
        }, BLINK_INTERVAL_MS);
        onCleanup(() => {
          clearInterval(timer);
          if (close) clearTimeout(close);
        });
      });

      return (
        <box
          width="100%"
          flexDirection="column"
          border
          borderStyle="rounded"
          borderColor={context.theme.border.base}
          backgroundColor={context.theme.background.raised.high}
          paddingX={1}
        >
          <box
            flexDirection="row"
            justifyContent="space-between"
            alignItems="center"
            gap={1}
          >
            <box width={laneWidth}>
              <text fg={catColor()}>{spriteText()}</text>
            </box>
            <text fg={context.theme.text.muted}>{label}</text>
          </box>
          <box
            flexDirection="row"
            justifyContent="space-between"
            alignItems="center"
          >
            <box flexDirection="row" gap={1}>
              <text fg={dotColor()}>●</text>
              <text fg={context.theme.text.faint}>TPS</text>
            </box>
            <text fg={context.theme.text.muted}>{tpsText()}</text>
          </box>
        </box>
      );
    };

    const disposeSlot = context.ui.slot({
      append: "sidebar.footer",
      render: (input) => (
        <Show when={context.ui.model.current()?.providerID === providerID}>
          <CatBadge sessionID={input.sessionID} />
        </Show>
      ),
    });

    return () => {
      for (const off of offs) off();
      for (const timer of moodTimers.values()) clearTimeout(timer);
      moodTimers.clear();
      disposeSlot();
    };
  },
});
