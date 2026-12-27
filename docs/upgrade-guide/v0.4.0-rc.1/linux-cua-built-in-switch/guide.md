---
kind: upgrade-guide
description: "The Computer use (Linux) optional bundle is removed; Linux Computer use is mounted by the Web composition under the built-in Computer use switch and on by default."
---

# Computer use (Linux) bundle replaced by the built-in Computer use switch

English | [中文](guide.zh.md)

## Change

The optional bundle `@deepseek-ai/dsh-cua-linux-bundle` ("Computer use (Linux)") is removed. In earlier releases, enabling it added the bundle to `dsh.profile.bundles`, enabled the `ui-cua` row on Linux, and mounted the Cua Driver native provider in `cua-runtime`; without the bundle, Linux had neither the provider nor the built-in Computer use switch.

The next release mounts the `ui-cua` row on Linux like macOS and Windows, and `@deepseek-ai/dsh-web-app` mounts the Cua Driver native provider in `cua-runtime` on Linux. The provider package is renamed from `@deepseek-ai/dsh-experimental-computer-use-cua-driver-native` to [`@deepseek-ai/dsh-cua-driver-native`](../../../../packages/computer-use/cua-driver-native/README.md).

Computer use on Linux is now on by default, and **Plugins → Built-in plugin settings → Computer use** is its only switch; the row stores `ui-cua.enabled` as on macOS and Windows. Turning it off removes the tools and stops the desktop from starting its bundled AT-SPI bus and renderer accessibility at launch, which requires a restart. Profiles that enabled the old bundle keep their `ui-cua` settings in `cordis.patch.yml`; loading a profile removes the retired bundle from `dsh.profile.bundles` and keeps other manifest fields.

## Migration

1. Start each affected profile once with `dsh` to remove `@deepseek-ai/dsh-cua-linux-bundle` from `dsh.profile.bundles` automatically. A profile directory that another tool writes must remove the entry itself.
2. To keep Computer use off on Linux, turn off **Computer use** under **Plugins → Built-in plugin settings**, or set `config.enabled: false` on the `ui-cua` row in `$DSH_HOME/profiles/<name>/cordis.patch.yml`, then restart DeepSeek Harness. To omit the row and its startup accessibility entirely, set `disabled: true` on that row instead.
3. Custom compositions that name `@deepseek-ai/dsh-experimental-computer-use-cua-driver-native` must use `@deepseek-ai/dsh-cua-driver-native` instead.
4. Confirm: **Plugins** no longer lists **Computer use (Linux)** under **Experimental plugins → More**, **Built-in plugin settings** shows **Computer use**, and Linux starts or skips the accessibility bus according to that switch after a restart.
