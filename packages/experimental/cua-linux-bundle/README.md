---
description: "Opt-in Linux Computer use through the Cua Driver native provider."
kind: "package-bundle"
---

# @deepseek-ai/dsh-cua-linux-bundle

English | [中文](README.zh.md)

## Summary

Computer use (Linux) is preinstalled and disabled by default. Enable it under **Plugins → Experimental plugins → More**, then restart DeepSeek Harness. The bundle enables the Computer use switch on Linux and adds the Cua Driver native provider. Linux computer use requires an X11 session and an AT-SPI accessibility bus; only the Linglong Desktop package ships the accessibility bus with the client.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

<a id="use-this-package"></a>
## Use this package

Open **Plugins**, choose **More** beside **Experimental plugins**, and switch on **Computer use (Linux)**. Restart DeepSeek Harness so the desktop process starts the bundled accessibility bus and Chromium accessibility. After the restart, the **Computer use** switch appears under **Built-in plugin settings**; turning it off removes the Cua Driver tools without removing the bundle. Turning it on or off again takes effect after another restart. Linux does not ask for a system permission; the plugin page reports X11, AT-SPI, XSendEvent, and Wayland observations.

<a id="understand-the-implementation"></a>
## Understand the implementation

[`cordis.patch.yml`](cordis.patch.yml) enables the existing `ui-cua` row and inserts the Cua Driver native provider into the Web composition's `cua-runtime` group. Live previews and operation animations stay disabled on Linux, so only the system-input preference is available. The Web composition no longer loads the provider by default on Linux; the bundle is the explicit opt-in. In the Linglong client, the declared host-escape channel lets the provider list host desktop entries and launch matching host applications on the host.

<a id="model-experience"></a>
## Model Experience

Indirectly, through the Cua Driver native provider that this bundle enables.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- Linux requires an X11 session and a reachable AT-SPI accessibility bus. Wayland sessions are not fully supported.
- Switching the bundle or the Computer use switch on Linux takes effect after restarting DeepSeek Harness.
- Linux currently has no application icons, live window previews, or operation animations; it exposes the Cua Driver tools directly rather than the shared `cua` / `cua_run_code` interface.
- Host application discovery and launch use the sandbox's host-escape channel; without that channel, only applications visible inside the container are available.
- The provider identifies an application by its executable path. Applications sharing an interpreter or launcher share one authorization, and a launch entry does not automatically authorize the resulting window.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers</summary>

The bundle is listed as an optional experimental bundle and declares the `linux` platform. Its only runtime dependency is the experimental Cua Driver native provider.

</details>
