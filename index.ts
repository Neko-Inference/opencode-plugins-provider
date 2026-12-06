// Auto-discovers models from an OpenAI-compatible `/models` endpoint and
// registers them with reasoning-effort variants and context limits.
//
//   {
//     "plugins": [
//       {
//         "package": "opencode-plugins-provider",
//         "options": {
//           "providerID": "neko-ai",
//           "name": "Neko AI",
//           "baseURL": "https://api.neko-inference.com/v1"
//         }
//       }
//     ]
//   }
//
// Run `/connect` and pick the provider to store its API key. The plugin owns
// the provider it registers. Do not also define the same provider in
// `providers`: configuration-defined models take precedence and an empty
// config model map hides the discovered inventory.

import { Integration, Model, Plugin, Provider } from "@opencode/plugin";

const PACKAGE = "@opencode/ai/providers/openai-compatible";
const DEFAULT_BASE_URL = "https://api.neko-inference.com/v1";

type Options = {
  providerID?: string;
  integrationID?: string;
  baseURL?: string;
  name?: string;
  apiKey?: string;
  context?: number;
  output?: number;
  refresh?: number;
  reasoningField?: string;
};

type RemoteModel = {
  id: string;
  name?: string;
  display_name?: string;
  context_window?: number;
  max_output_tokens?: number | null;
  capabilities?: string[];
  efforts?: string[];
  pricing?: {
    input?: string | number;
    output?: string | number;
    cache_read?: string | number;
    cache_write?: string | number;
  };
};

const number = (value: unknown) => {
  if (value === null || value === undefined || value === "") return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
};

export function toModel(
  providerID: Provider.ID,
  raw: RemoteModel,
  options: Pick<Options, "context" | "output" | "reasoningField"> = {},
): Model.Info {
  const base = Model.Info.default(providerID, Model.ID.make(raw.id));
  const efforts = Array.isArray(raw.efforts) ? raw.efforts : [];
  const vision = raw.capabilities?.includes("vision") ?? false;
  const context = number(raw.context_window) ?? options.context ?? 200_000;
  const output = Math.min(
    number(raw.max_output_tokens) ?? options.output ?? 32_768,
    context,
  );
  const input = number(raw.pricing?.input);
  const outputPrice = number(raw.pricing?.output);

  return {
    ...base,
    name: raw.display_name ?? raw.name ?? raw.id,
    capabilities: {
      ...base.capabilities,
      input: vision ? ["text", "image"] : ["text"],
    },
    variants: efforts.map((effort) => ({
      id: effort,
      settings: { reasoningEffort: effort },
    })),
    limit: { context, output },
    ...(input !== undefined && outputPrice !== undefined
      ? {
          cost: [
            {
              input,
              output: outputPrice,
              cache: {
                read: number(raw.pricing?.cache_read) ?? 0,
                write: number(raw.pricing?.cache_write) ?? 0,
              },
            },
          ],
        }
      : {}),
    ...(efforts.length
      ? { compatibility: { reasoningField: options.reasoningField ?? "reasoning_content" } }
      : {}),
  } as unknown as Model.Info;
}

async function fetchModels(baseURL: string, apiKey?: string): Promise<RemoteModel[]> {
  const response = await fetch(`${baseURL.replace(/\/+$/, "")}/models`, {
    headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`GET ${baseURL}/models -> HTTP ${response.status}`);

  const body = (await response.json()) as
    | { data?: RemoteModel[] }
    | RemoteModel[];
  const list = Array.isArray(body) ? body : body.data;
  if (!Array.isArray(list)) throw new Error("unexpected /models response");
  return list.filter((item) => typeof item?.id === "string" && item.id.length > 0);
}

export default Plugin.define({
  id: "provider.models",
  async setup(ctx) {
    const options = ctx.options as Options;
    const providerID = Provider.ID.make(options.providerID ?? "neko-ai");
    const integrationID = Integration.ID.make(
      options.integrationID ?? options.providerID ?? "neko-ai",
    );

    await ctx.integration.transform((editor) => {
      if (!editor.get(integrationID)) {
        editor.update(integrationID, (integration) => {
          integration.name = options.name ?? "Neko AI";
        });
      }
      editor.method.update({
        integrationID,
        method: { type: "key", label: "Manually enter API Key" },
      });
    });

    const existing = await ctx.provider
      .get({ providerID })
      .then((result) => result.data)
      .catch(() => undefined);
    const settings = (existing?.settings ?? {}) as Record<string, unknown>;
    const baseURL =
      options.baseURL ?? (settings.baseURL as string | undefined) ?? DEFAULT_BASE_URL;

    const resolveApiKey = async () => {
      if (options.apiKey) return options.apiKey;
      const connection = await ctx.integration.connection
        .active(integrationID)
        .catch(() => undefined);
      if (!connection) return undefined;
      const credential = await ctx.integration.connection
        .resolve(connection)
        .catch(() => undefined);
      if (credential?.type === "key") return credential.key;
      if (credential?.type === "oauth") return credential.access;
      return undefined;
    };

    let apiKey = await resolveApiKey();
    let models: Model.Info[] = [];
    let loaded = false;

    const load = async () => {
      apiKey = await resolveApiKey();
      if (!apiKey) return;
      const fetched = await fetchModels(baseURL, apiKey);
      models = fetched.map((raw) => toModel(providerID, raw, options));
      loaded = true;
    };

    const refresh = async () => {
      await load();
      await ctx.provider.reload();
    };

    // Force a fresh inventory on every load (setup runs on restart) so models
    // added or removed upstream replace whatever was persisted last session.
    try {
      await load();
    } catch (error) {
      console.warn(`[provider-models] initial fetch failed: ${error}`);
    }

    await ctx.provider.transform((editor) => {
      const info = {
        ...Provider.Info.empty(providerID),
        name: options.name ?? "Neko AI",
        activation: "enabled" as const,
        package: PACKAGE,
        integrationID,
        settings: {
          baseURL,
          ...(apiKey ? { apiKey } : {}),
        },
      };

      const current = editor.get(providerID);
      if (current) {
        editor.update(providerID, (provider) => {
          provider.name = info.name;
          provider.integrationID = integrationID;
          provider.settings = { ...(provider.settings ?? {}), ...info.settings };
        });
        if (loaded) editor.models.set(providerID, models);
      } else {
        editor.add({ info, models });
      }
    });

    const controller = new AbortController();
    void (async () => {
      for await (const event of ctx.event.subscribe({
        types: ["credential.updated", "credential.switched"],
        signal: controller.signal,
      })) {
        if (event.data.integrationID !== integrationID) continue;
        await refresh().catch((error) =>
          console.warn(`[provider-models] refresh after connect failed: ${error}`),
        );
      }
    })();

    const timer = setInterval(() => {
      void refresh().catch((error) =>
        console.warn(`[provider-models] refresh failed: ${error}`),
      );
    }, options.refresh ?? 300_000);

    return () => {
      controller.abort();
      clearInterval(timer);
    };
  },
});
