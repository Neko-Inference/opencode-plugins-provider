// TUI part of the provider plugin.
//
// Shows a small "inference on Neko" badge in the session sidebar whenever the
// selected model belongs to the provider this plugin registers. The badge is
// additively appended to the sidebar footer, so it never replaces the built-in
// session details.
//
// OpenCode publishes the right sidebar to plugins as `sidebar.content` and
// `sidebar.footer`; there is no dedicated `sidebar.footer.status` slot, so the
// footer is the closest "status" anchor. Switch `append` to `sidebar.content`
// to place it above the footer instead.

import { Plugin } from "@opencode/plugin/tui";
import { Show } from "solid-js";

const DEFAULT_PROVIDER_ID = "neko-ai";
const DEFAULT_ICON = "=^._.^=";
const DEFAULT_TEXT = "inference on Neko";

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

    return context.ui.slot({
      append: "sidebar.footer",
      render: () => (
        <Show when={context.ui.model.current()?.providerID === providerID}>
          <box flexDirection="row" gap={1} paddingLeft={1}>
            <text fg={context.theme.text.faint}>{icon}</text>
            <text fg={context.theme.text.muted}>{label}</text>
          </box>
        </Show>
      ),
    });
  },
});
