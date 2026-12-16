# opencode-plugins-provider

Auto-discovers models from an OpenAI-compatible `/models` endpoint and registers
them in [OpenCode](https://opencode.ai) V2 with:

- reasoning-effort variants (`#low`, `#high`, …) taken from the endpoint
- context/output limits (`context_window`, `max_output_tokens`)
- vision input and per-million pricing when the endpoint reports them
- automatic refresh (default: every 5 minutes), plus a forced reload on
  every OpenCode restart so upstream model changes apply immediately
- an `inference on Neko` badge in the session sidebar while one of the
  provider's models is selected

## Install

One command:

```bash
opencode plugin add github:Neko-Inference/opencode-plugins-provider
```

That's it — it installs the plugin and writes the entry into
`~/.config/opencode/opencode.json`. Restart OpenCode and skip to
[Connect](#connect).

<details>
<summary>Other ways to install</summary>

From a local clone:

```bash
git clone https://github.com/Neko-Inference/opencode-plugins-provider \
  ~/.config/opencode/plugins/provider
```

then in `~/.config/opencode/opencode.json`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["./plugins/provider"],
}
```

Or point at a directory directly:

```jsonc
{ "plugins": ["/home/you/code/opencode-plugins-provider"] }
```

</details>

No options are required. The defaults target Neko AI
(`https://api.neko-inference.com/v1`).

## Connect

1. Run `/connect`.
2. Pick **Neko AI** and paste your API key.
3. Run `/models` and choose a model.

The key is stored by OpenCode's credential store. Models appear as soon as the
key is connected and refresh in the background afterwards.

## Use

```bash
opencode run --model neko-ai/deepseek-v4.1-flash-1017-eco#low "Refactor parseToken"
```

Variants come from each model's `efforts` list. In the TUI, select the variant
from the model picker.

## Options

Pass options with the object form when the defaults do not fit:

```jsonc
{
  "plugins": [
    {
      "package": "github:Neko-Inference/opencode-plugins-provider",
      "options": {
        "providerID": "neko-ai",
        "name": "Neko AI",
        "baseURL": "https://api.neko-inference.com/v1",
        "refresh": 300000,
      },
    },
  ],
}
```

| Option           | Default                            | Description                                      |
| ---------------- | ---------------------------------- | ------------------------------------------------ |
| `providerID`     | `neko-ai`                          | Provider ID registered with OpenCode             |
| `integrationID`  | `providerID`                       | Integration used by `/connect`                   |
| `baseURL`        | `https://api.neko-inference.com/v1`| OpenAI-compatible base URL (must include `/v1`)  |
| `name`           | `Neko AI`                          | Display name in `/connect` and `/models`         |
| `apiKey`         | —                                  | Fixed key for non-interactive use; skips `/connect` |
| `context`        | `200000`                           | Context fallback when the endpoint omits it      |
| `output`         | `32768`                            | Output-token fallback when the endpoint omits it |
| `refresh`        | `300000`                           | Refresh interval in milliseconds                 |
| `reasoningField` | `reasoning_content`                | Streamed reasoning field for reasoning models    |
| `statusIcon`     | `=^._.^=`                          | Sidebar badge icon shown for this provider       |
| `statusText`     | `inference on Neko`                | Sidebar badge label shown for this provider      |

### Sidebar badge

When a model from this provider is selected, the plugin appends a small badge
(`=^._.^= inference on Neko`) to the session sidebar. It is additive, so the
built-in sidebar details stay in place, and it disappears when you switch to a
model from another provider. The cat changes state with the session: thought
dots while thinking, running while streaming, chasing a sparkle during tool
calls, waiting for permission/forms, `<3` when done, a sad face on errors, and
sleeping after a quiet spell (with occasional idle blinks). The TPS line shows
live generation speed and finalises from the provider's usage when the step
ends. Set `statusIcon` or `statusText` to change the cat or label. The card uses
the `sidebar.footer` slot; edit `tui.tsx` to move it to `sidebar.content`
instead.

### Endpoint fields

| Endpoint field                  | OpenCode field                         |
| ------------------------------- | -------------------------------------- |
| `id`                            | model ID                               |
| `display_name`                  | model name                             |
| `context_window`                | `limit.context`                        |
| `max_output_tokens`             | `limit.output`                         |
| `capabilities: ["vision"]`      | `capabilities.input` includes `image`  |
| `efforts`                       | `variants` with `settings.reasoningEffort` |
| `pricing.input/output/cache_*`  | `cost` per million tokens              |

Placeholder `max_output_tokens: null` falls back to `output`, capped at the
model's context window.

## Coming from a hard-coded provider

If you previously had a hand-written provider block (for example `providers.neko`
with a `models` map and a `{file:...}` API key), delete that block. The key moves
into `/connect`, and the model list is discovered, so keeping the old block only
shadows it.

```diff
 {
   "$schema": "https://opencode.ai/config.json",
   "plugins": ["github:Neko-Inference/opencode-plugins-provider"],
-  "providers": {
-    "neko": {
-      "name": "Neko AI",
-      "settings": { "apiKey": "{file:~/.config/opencode/neko.key}" },
-      "models": { "…": {} }
-    }
-  }
 }
```

Then restart OpenCode and run `/connect` once. The old key file is no longer
read and can be deleted.

## Notes

The plugin owns the provider it registers. Do not also define the same ID under
`providers`, because configuration-defined models take precedence and an empty
model map hides the discovered inventory.

## Development

```bash
bun install
bun check.ts
bun x tsc -p tsconfig.json
```
