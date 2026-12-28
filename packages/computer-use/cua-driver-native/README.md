---
description: "Run Cua Driver computer-use tools from its native npm SDK, with durable screenshots and explicit host desktop permissions."
kind: "package-reference"
---

# @deepseek-ai/dsh-cua-driver-native

English | [中文](README.zh.md)

## Summary

Use Cua Driver to inspect and operate desktop windows without installing its separate CLI or application. The native npm dependency runs inside the DSH host and exposes Cua Driver's own tools. Screenshots reach image-capable models through durable attachments. Application access decisions, explicit system input approval, and the shared Computer Use settings page apply to these tools on Linux. This published package requires the launching host's desktop permissions; the Web composition mounts it in the `cua-runtime` group on Linux under the built-in Computer use switch.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount the provider in a composition that already supplies the tool registry and system prompt.

### Minimal configuration

```yaml
- name: '@deepseek-ai/dsh-computer-use'
- name: '@deepseek-ai/dsh-cua-driver-native'
```

The provider loads the exact Cua Driver npm version declared in [package.json](package.json) and uses its same-process defaults. Native import, runtime initialization, malformed catalog, duplicate tool name, or occupied computer-use registration failures reject activation and roll back owned resources. The registered provider name is `cua-driver-native`. It requires the `agents` service and provides `cuaAccess` for the shared permission page.

### Configuration

| Field | Default | Behavior |
|---|---|---|
| `blockSystemInput` | unset | Overrides the profile's system mouse and keyboard setting. When unset, `ui-cua` owns the setting; with neither source, explicit system input remains blocked. |
| `requireSystemInputApproval` | `true` | Ask once per live Session before explicitly requested system keyboard or mouse input. |
| `approvalTimeoutMs` | `30000` | Application and system-input approval prompt timeout in milliseconds; `false` waits indefinitely. Only profiles that mount `ui-cua` apply the timeout. |
| `allowedApps` | `[]` | Saved application grants to import on the first access to the profile permission store. Each entry needs an `id` (64 lowercase hex characters) and `name`. |
| `timeoutMs` | `30000` | Profile lock and operation wait budget in milliseconds. |
| `hostLaunchWatchMs` | `1000` | Early-failure watch window for a host-escape application launch in milliseconds; applies only when the Linux host-escape channel is declared. |
| `waylandBackend` | `false` | Opts in to the experimental CUA Driver Wayland backend on Linux (`CUA_DRIVER_RS_ENABLE_WAYLAND=1`). It provides window inspection and screenshots where supported; pointer and keyboard injection still requires a supported Wayland input backend. |

On Linux Wayland, add `- id: cua-driver-native` with `config: { waylandBackend: true }` to the profile's `cordis.patch.yml` (or export `CUA_DRIVER_RS_ENABLE_WAYLAND=1` before starting the Host) to enable the experimental backend; changing CUA Driver's backend requires restarting the Host. Without it, pure Wayland sessions remain unsupported.

The profile permission store persists application decisions when the composition provides `profileContext` and `storageDomain`; without them, decisions last for the process lifetime.

Use an attachment store and a model route that explicitly declares image input to receive screenshots. The [MCP result adapter](../../mcp/mcp-client/README.md) owns image admission and diagnostic behavior; programmatic callers retain the canonical raw result when a model cannot receive its images. Calls use Cua Driver's upstream tool parameters and results.

### Host requirements

The native dependency supplies platform binaries through npm optional dependencies. Keep optional dependencies enabled. On macOS and Windows, grant desktop permissions to the application that launches DSH; this provider neither installs a permission-owning app nor changes OS grants. On Linux, computer use requires an X11 session with the AT-SPI accessibility bus and X11 input injection available; the shared permission page reports these observations and warns on Wayland. When the sandbox declares `DSH_HOST_ROOTFS` and `DSH_HOST_LAUNCH=systemd-run`, `list_apps` includes the host's desktop entries and `launch_app` starts matching host applications, and URL-only launches, through the host user manager; without that channel the provider keeps its process-namespace behavior. The native runtime shares the host process, so native crashes can terminate that process. Use the [installed MCP provider](../../experimental/computer-use-cua-driver-mcp/README.md) when the separate Cua Driver application should own permissions and execution.

### Application and system input decisions

Cua Driver tools are grouped by what they can affect. Discovery and metadata tools run without additional prompts. Application tools resolve `pid`, `window_id`, `element_token`, and `snapshot_id` to an application identity and require an application decision before reading or controlling it; the first request in a Session shows the Computer Use notice. Desktop and system tools, foreground application delivery, clipboard access, desktop capture, and browser tools that name no application require system mouse and keyboard input to be allowed and are approved once per Session. Delegated subagents cannot use system input. File and configuration tools stay under DSH tool approval and sandbox rules.

### Verify the installed SDK

From the repository root, run this opt-in check against the installed native dependency. It discovers tools, reads permission status with `prompt: false`, and verifies teardown; it captures no screenshots, sends no input, and requests no OS permissions. Clearing `NODE_USE_ENV_PROXY` prevents Node from installing the launching shell's proxy before test setup.

```sh
env -u NODE_USE_ENV_PROXY DSH_COMPUTER_USE_NATIVE_E2E=1 node node_modules/vitest/vitest.mjs run --config vitest.e2e.config.ts packages/computer-use/cua-driver-native/tests/native.e2e.ts
```

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

The provider reserves the shared computer-use registration before loading native code. A child plugin owns discovery, model tools, guidance, and the native runtime. The parent retains the registration until child teardown has removed tools, interrupted native calls and image-capability admission, awaited settlement, and completed native shutdown. Cancellation does not undo input already delivered to an application.

| File | Role |
|---|---|
| [src/index.ts](src/index.ts) | Native runtime ownership, catalog validation, tool registration, and provider guidance |
| [src/error.ts](src/error.ts) | `CuaDriverError` and its closed code list |
| [src/linux-access.ts](src/linux-access.ts) | Tool authorization classes, shared `cuaAccess` service, application consent, and system input approval |
| [src/linux-apps.ts](src/linux-apps.ts) | Linux process, window, launch, and snapshot-token identity resolution |
| [src/linux-host.ts](src/linux-host.ts) | Host desktop-entry discovery and host-namespace application launch through the declared escape channel |

Tool definitions reuse the existing MCP result adapter. Cua Driver's JSON catalog determines the schemas; its raw result supplies canonical text, structured output, and image bytes. The computer-use service carries only the provider name and exclusive registration.

A rejected native call throws `CuaDriverError` with `CUA_DRIVER_FAILED`, keeping the SDK's message and its error as `cause`; once the call or the provider is canceled, the cancellation propagates instead. A raw result that is not JSON throws `CUA_DRIVER_INVALID_RESULT`. An application tool with no resolvable target throws `CUA_DRIVER_TARGET_REQUIRED`; a disabled system input preference throws `CUA_DRIVER_SYSTEM_INPUT_BLOCKED`. Upstream tool refusals reported in a result stay with the MCP result adapter. Every authorized native call reports `cua/operation-submit` with its application target and input route when known.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Computer-use service](../computer-use/README.md) — exclusive named registration.
- [MCP client](../../mcp/mcp-client/README.md) — shared result and image projection.
- [Cua Driver SDK](https://cua.ai/docs/reference/cua-driver/sdk-reference) — upstream runtime API and host facilities.

-----

<a id="model-experience"></a>
## Model Experience

### System prompt

#### What the model sees

The provider contributes the following computer-use guidance while its native tools are mounted.

##### Native Cua Driver guidance

```markdown
Cua Driver native computer-use tools operate the host desktop. Discover the exact app and window, then get a fresh window snapshot before acting. Use element_token from that snapshot, or coordinates from its screenshot. A new snapshot of that window invalidates its earlier element tokens. Select either target or the legacy pid/window_id fields; do not combine them.

Prefer background delivery. A refusal does not authorize a foreground retry. Verify the requested outcome from fresh state after an action; a delivered click alone does not prove the outcome. After cancellation, inspect current state before retrying because completed input is not rolled back. Other sessions and applications may change the same desktop.

On Linux, an application tool asks for application access before reading or controlling that application; the first request in a Session shows a notice, then each application has its own decision. Desktop-scoped tools and foreground delivery require system mouse and keyboard input, which must be enabled in Computer Use settings and is approved per Session. Delegated subagents cannot use system input. A launch_app call that opens only URLs is a desktop operation.

On macOS, cursor-overlay operations may return facility_unavailable even when screenshots and input work.
```

#### Token effect

This fixed guidance adds system-prompt tokens while the provider is mounted. Upstream guidance resources are not automatically loaded.

#### KV Cache effect

The unchanged guidance preserves its repeated prompt prefix. Mounting, removing, or editing it changes that prefix and can reduce cache reuse.

### Discovered Cua Driver tools and results

#### What the model sees

Tools use the `cua_driver_native__` prefix followed by the upstream name and retain the upstream descriptions and input schemas. Upstream tool refusals become tool errors. Supported screenshots appear as durable image references beside result text; the canonical raw result remains available to programmatic callers.

#### Token effect

The discovered catalog adds tool definitions to each request. Accessibility trees, result text, and admitted screenshots add per-call context. Raw base64 remains in execution-local canonical values and is not copied into model history.

#### KV Cache effect

An unchanged catalog preserves its tool-definition prefix. Tool results append to Session history. Replacing the provider or its catalog changes the model-visible tools and can reduce prefix reuse.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

The package preserves the upstream driver's platform and application limits.

- **Host permissions and graphics session** — npm installation does not grant desktop access or create a graphical session.
- **Linux session requirements** — Linux input requires X11 with the AT-SPI accessibility bus and X11 input injection. The opt-in experimental Wayland backend provides window inspection and screenshots on supported compositors, but pointer and keyboard injection remains unavailable without a supported Wayland input backend (for example a working portal/libei RemoteDesktop backend). The shared permission page shows the observed status.
- **Linux application icons and unstable fallbacks** — the Linux provider currently reports no application icons, and applications whose executable path cannot be read receive a pid-based identity that can change between launches.
- **Host application launch** — Host desktop entries are discovered and launched only when the sandbox declares a host-escape channel; without it, the provider sees only applications available in its process namespace.
- **Native cursor overlay** — a headless macOS Node host can receive `facility_unavailable` for overlay operations while screenshots and background input remain usable.
- **Shared desktop** — the provider does not reserve windows or complete workflows for a Session. Other callers and applications can change the same desktop between calls.
- **Cancellation** — an aborted call can have delivered input already; inspect fresh state before retrying. The provider waits for SDK shutdown during unload but does not promise native action rollback.
- **Failed shutdown** — if native shutdown fails, the registration remains occupied. Restart the host before mounting another computer-use provider.
- **Upstream tool schemas** — tool schemas follow the pinned upstream SDK and have no DSH stability promise.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
