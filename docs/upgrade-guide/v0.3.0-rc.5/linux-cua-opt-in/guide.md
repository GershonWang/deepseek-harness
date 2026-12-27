---
kind: upgrade-guide
description: "Linux Computer use no longer loads by default; enable the Computer use (Linux) bundle and restart."
---

# Linux Computer use is opt-in

English | [中文](guide.zh.md)

## Change

On Linux, the Web composition no longer mounts the `ui-cua` row by default and no longer includes the Cua Driver native provider. Linux computer use is now enabled by the optional `@deepseek-ai/dsh-cua-linux-bundle` ("Computer use (Linux)") bundle. The `app-cast` and `cua-animations` rows are disabled on Linux. The Desktop main process now starts the bundled AT-SPI accessibility bus, sets `toolkit-accessibility`, and adds `--force-renderer-accessibility` only after the user enables that bundle and restarts. Changing the bundle or the built-in Computer use switch requires another restart.

## Migration

1. Open **Plugins → Experimental plugins → More** and enable **Computer use (Linux)**.
2. Restart DeepSeek Harness and confirm that the **Computer use** switch appears under **Built-in plugin settings** and that the plugin page reports AT-SPI and X11 input injection as available. macOS and Windows profiles need no action.
3. To turn Linux computer use off again, disable the **Computer use** switch or the bundle, then restart. Profiles that already set `ui-cua.enabled: false` or disable the `ui-cua` row stay off.
