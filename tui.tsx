// TUI part of the provider plugin.
//
// Shows a small "inference on Neko" badge in the session sidebar whenever the
// selected model belongs to the provider this plugin registers. The badge is
// additively appended to the sidebar footer, so it never replaces the built-in
// session details.
//
// While the session is running (streaming), the cat runs back and forth along
// a short lane in the footer; when the session becomes idle again it returns to
// its resting icon. A TPS line underneath shows live generation speed while
// streaming and the exact speed reported when the step ends.
//
// OpenCode publishes the right sidebar to plugins as `sidebar.content` and
// `sidebar.footer`; there is no dedicated `sidebar.footer.status` slot, so the
// footer is the closest "status" anchor. Switch `append` to `sidebar.content`
// to place it above the footer instead.

import { Plugin } from "@opencode/plugin/tui";
import { Show, createEffect, createSignal, onCleanup } from "solid-js";

const DEFAULT_PROVIDER_ID = "neko-ai";
const DEFAULT_ICON = "=^._.^=";
const DEFAULT_TEXT = "inference on Neko";
const RUN_OFFSETS = [0, 1, 2, 3, 2, 1];
const RUN_INTERVAL_MS = 90;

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
    const laneWidth = icon.length + 3;
    const runFrames = RUN_OFFSETS.map((offset) =>
      (" ".repeat(offset) + icon).padEnd(laneWidth, " "),
    );

    const [tpsBySession, setTpsBySession] = createSignal<
      Record<string, number | undefined>
    >({});
    const steps = new Map<string, StepStats>();

    const setTps = (sessionID: string, value: number) => {
      setTpsBySession((current) => ({ ...current, [sessionID]: value }));
    };

    const ensureStep = (sessionID: string, startedAt: number) => {
      let step = steps.get(sessionID);
      if (!step) {
        step = { startedAt, tokens: 0 };
        steps.set(sessionID, step);
      }
      return step;
    };

    const offs = [
      context.data.on("session.step.started", (event) => {
        steps.set(event.data.sessionID, {
          startedAt: event.data.started ?? event.created,
          tokens: 0,
        });
      }),
      context.data.on("session.step.first-token", (event) => {
        const step = ensureStep(event.data.sessionID, event.created);
        step.firstTokenAt ??= event.created;
      }),
      context.data.on("session.text.delta", (event) => {
        const { sessionID, delta } = event.data;
        const step = ensureStep(sessionID, event.created);
        step.firstTokenAt ??= event.created;
        step.tokens += estimateTokens(delta);
        const elapsed = (event.created - step.firstTokenAt) / 1000;
        if (elapsed >= 0.05) setTps(sessionID, step.tokens / elapsed);
      }),
      context.data.on("session.reasoning.delta", (event) => {
        const { sessionID, delta } = event.data;
        const step = ensureStep(sessionID, event.created);
        step.firstTokenAt ??= event.created;
        step.tokens += estimateTokens(delta);
        const elapsed = (event.created - step.firstTokenAt) / 1000;
        if (elapsed >= 0.05) setTps(sessionID, step.tokens / elapsed);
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
      }),
      context.data.on("session.step.failed", (event) => {
        steps.delete(event.data.sessionID);
      }),
    ];

    const CatBadge = (props: { sessionID: string }) => {
      const [frame, setFrame] = createSignal(0);
      const running = () =>
        context.data.session.status(props.sessionID) === "running";
      const tps = () => tpsBySession()[props.sessionID];
      const tpsText = () => {
        const value = tps();
        return value === undefined ? "-- tok/s" : `${value.toFixed(1)} tok/s`;
      };

      createEffect(() => {
        if (!running()) return;
        setFrame(0);
        const timer = setInterval(
          () => setFrame((current) => (current + 1) % runFrames.length),
          RUN_INTERVAL_MS,
        );
        onCleanup(() => clearInterval(timer));
      });

      return (
        <box flexDirection="column" paddingLeft={1}>
          <box flexDirection="row" gap={1}>
            <box width={laneWidth}>
              <text fg={context.theme.text.faint}>
                {running() ? runFrames[frame()] : icon}
              </text>
            </box>
            <text fg={context.theme.text.muted}>{label}</text>
          </box>
          <text fg={context.theme.text.faint}>{tpsText()}</text>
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
      disposeSlot();
    };
  },
});
