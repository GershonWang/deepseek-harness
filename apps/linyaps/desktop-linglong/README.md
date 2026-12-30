# DeepSeek Harness official desktop client as a Linglong bundle

English | [中文](README.zh.md)

`apps/linyaps/desktop-linglong` packages the upstream Electron Desktop client ([`apps/desktop`](../../desktop)) as a Linglong bundle for Deepin 25. It keeps the application id `com.deepseek.dsh-desktop` of the former Go + Wails thin shell, so it replaces that bundle as an upgrade: desktop icons, launcher entries, and user data stay in place.

## What this module produces

One `.uab` per target architecture (x86_64 and arm64), each providing two commands: `/opt/apps/com.deepseek.dsh-desktop/files/bin/dsh-desktop` starts the Electron application with `--no-sandbox`, and `/opt/apps/com.deepseek.dsh-desktop/files/bin/dsh` is the CLI the application carries; the tray Terminal and any other container terminal run it directly because `$PREFIX/bin` leads the container PATH.

Electron Desktop is self-contained: it ships its own Electron runtime and its own `resources/app.asar/dsh` tree, so the bundle adds no second Node runtime and no second harness tree. The unpacked Linux x64 application measures about 1.2 GiB: the primary runtime takes 328 MiB, the Electron runtime 276 MiB, the dsh tree 310 MiB (241 MiB of it the native Office engine), and the bundled toolchain 88 MiB. That is the same order as the former thin-shell bundle: bundling an Electron application does not shrink the payload.

## Why the upstream packaging entry is not reused

[`package-target.ts`](../../desktop/scripts/package-target.ts) binds its target type to release targets (`DesktopPackageTargetName` is mac-arm64, mac-x64, win-x64): code signing, notarization, `electron-updater`, and COS upload. Linux is not a release target, because the Linglong bundle owns distribution. Adding `linux-x64` to that type pulled the whole upload and update type chain along, measured as 12 type errors, so `prepare-offline.sh` calls the underlying packaging steps directly in the order that `package-target.ts` uses.

## Building

From the repository root run the one-shot build (x86_64 by default; `--arch all` builds x86_64 and arm64 in sequence):

```sh
sh apps/linyaps/build-linglong.sh official --arch all
```

The module script can also be called directly: `sh apps/linyaps/desktop-linglong/build-linglong.sh [--no-prepare] [--arch x86_64|arm64|all]`. Each architecture goes through three steps:

1. `prepare-offline.sh --arch <arch>` builds the repository, packs the dsh and vendor package sets, prepares Electron and the primary runtime for the target architecture (`@electron/get` and the primary-runtime lock both carry `linux-arm64`), and runs `electron-builder --linux --x64` or `--arm64` `--dir` into `apps/linyaps/desktop-linglong/stage-<arch>/`;
2. `ll-builder build -f <manifest>` uses `linglong.yaml` for x86_64 and the `linglong.arm64.yaml` generated from it by [write-arch-manifest.sh](write-arch-manifest.sh) for arm64 (adding `package.architecture: arm64` and dropping the host-architecture `buildext.apt`). Inside the container [linglong-build.sh](linglong-build.sh) `<arch>` copies the staged tree, installs icons and the desktop entry, and writes the launchers and bundled toolchain;
3. after verifying dependency landing and ELF architecture, `ll-builder export --ref main:com.deepseek.dsh-desktop/<version>/<arch>` produces `com.deepseek.dsh-desktop_<version>_<arch>_main.uab` in the repository root.

After staging, `write-package-version.sh <arch>` copies `package.version` from `linglong.yaml` into `stage-<arch>/resources/linglong-version.json`, which the running application reads back so its About window reports the Linglong package version; reusing an old staging directory with `build-linglong.sh --no-prepare` rewrites that file.

### Bundled toolchain

The container ships no `git`, `wget`, or `jq`, yet the harness itself calls `git` (`workspace-changes` diffs the workspace, and the `worktree` plugin's `gitCommand` points at it), and the model needs ordinary shell tools through its bash tool. For x86_64 those dependencies are declared in [linglong.yaml](linglong.yaml) under `buildext.apt.depends`, which Linglong merges into `${PREFIX}` after the build stage (`$PREFIX/bin` leads the container PATH).

The arm64 build container is still x86_64, so `buildext.apt.depends` would install x86_64 packages. The arm64 manifest drops `buildext.apt`; `linglong-build.sh` downloads the packages listed in [arm64-tool-packages.txt](arm64-tool-packages.txt) (including jq's libjq1/libonig5 and git templates) with the `:arm64` suffix inside the build stage and unpacks them into `${PREFIX}` with the same `/usr → $PREFIX` layout; git templates and at-spi2-core are also fetched as `:arm64`.

Electron renders its own input methods and clipboard, so the WebKitGTK-only packages the thin wrapper ships (`libwebkitgtk-6.0-4`, `fcitx5-frontend-gtk4`, `bubblewrap`) are not needed here.

[verify-merged-deps.sh](verify-merged-deps.sh) asserts on the merged tree that every dependency reached it (from `buildext.apt` for x86_64 and from `arm64-tool-packages.txt` for arm64) and that every ELF in the payload matches the target architecture (non-target platform directories under node-pty prebuilds are ignored): `ll-builder` downgrades a failed copy to a warning, and `depends` is merged after the build stage, so the log carries no landing evidence. A new dependency must also be claimed in that script's rule table or the build fails; [test-verify-merged-deps.sh](test-verify-merged-deps.sh) covers its pass and fail paths.

The bundle also carries at-spi2-core's accessibility-bus launcher and registry daemon under `share/dsh-atspi`, with the launcher's hard-coded `/usr` configuration paths rewritten during the build stage. The Electron main process starts that bus (or reuses an existing one), turns on `toolkit-accessibility`, and enables renderer accessibility while the built-in **Computer use** setting under **Plugins → Built-in plugin settings** is on; it observes the profile switch and starts or stops those resources immediately without a client restart. While the switch is off, the client neither starts the bus nor enables renderer accessibility, and it restores `toolkit-accessibility` when its own activation changed that setting. Linux computer use therefore does not require the host to install at-spi2-core. On exit it waits to stop its launcher and terminates any bundled `at-spi2-registryd` that dbus activation left running after the launcher exited. `verify-merged-deps.sh` asserts these files and the rewritten path; [test-verify-merged-deps.sh](test-verify-merged-deps.sh) covers their pass and fail paths.

`prepare-offline.sh` downloads the Electron binary through `@electron/get`, which fetches from GitHub and ignores `http_proxy`/`https_proxy` (Node's `fetch` does not read them). On a network that cannot reach GitHub, set `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`, or `NODE_USE_ENV_PROXY=1` when a proxy is already exported.

## Upstream changes this module depends on

`apps/desktop` gained a Linux platform path in the same change.

| File | Change |
|---|---|
| [`desktop-build-paths.mjs`](../../desktop/scripts/desktop-build-paths.mjs) | `linux-x64` and `linux-arm64` join `TARGETS`; `desktopTargetPlatform` returns `linux` |
| [`desktop-build-paths.d.mts`](../../desktop/scripts/desktop-build-paths.d.mts) | `DesktopBuildTarget` is the release targets plus `linux-x64` and `linux-arm64`; `DesktopPackageTargetName` stays limited to release targets |
| [`prepare-runtime.ts`](../../desktop/scripts/prepare-runtime.ts) | platform and architecture derivation and the Electron executable path know `linux` and `arm64` |
| [`prepare-dsh.ts`](../../desktop/scripts/prepare-dsh.ts) | the Electron executable resolves from the packaging target; pnpm installs target-architecture optional dependencies with `--os`/`--cpu`; cross-architecture builds run pnpm under the host-runnable workspace Electron and defer the runtime smoke; arm64 downloads the patched sharp-electron |
| [`prepare-cli.ts`](../../desktop/scripts/prepare-cli.ts) | the POSIX `dsh` launcher is made executable on Linux; its launch path targets the macOS app bundle, so the Linux container uses the `$PREFIX/bin/dsh` written by `linglong.yaml` |
| [`electron-builder-config.mjs`](../../desktop/scripts/electron-builder-config.mjs) | the Linux target generates no updater feed |

## Known limits

- The bundle has no code signing, notarization, or in-app updater, because the Linglong container forbids privilege escalation. The Electron sandbox is therefore disabled with `--no-sandbox`. Because no `app-update.yml` reaches the installed tree, the application also presents no update command, tray entry, channel row, or sidebar status, and never polls a feed: those controls appear only in builds that carry one.
- Office conversion runs on the pinned `libreoffice-kit` native `linux-<arch>-glibc` engine (one per architecture), which the bundle ships at about 241 MiB unpacked and which dominates the dsh tree.
- Linux x86_64 replaces official sharp with the community-patched `@janhapke/sharp-electron` (linux-x64 only) to avoid the Electron glib collision that crashes image decoding; for arm64, `.github/workflows/sharp-electron-arm64.yml` builds the patched package from a pinned source version on `ubuntu-24.04-arm` and publishes it as a release asset, which `prepare-dsh.ts` downloads by pinned URL and integrity.
- The runtime libraries come from the base runtime; the `depends` list in [`linglong.yaml`](linglong.yaml) only guarantees build-time resolution. The x86_64 bundle is built and exported on the build host; the arm64 bundle is cross-built on x86_64 and its runtime verification has to happen on arm64 Deepin 25 (arm64 binaries cannot run on the build host, so it has not been verified at runtime there).
