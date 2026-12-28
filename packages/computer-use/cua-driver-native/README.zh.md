---
description: "通过原生 npm SDK 运行 Cua Driver 的电脑操作工具，持久化截图，并明确主机桌面权限要求。"
kind: "package-reference"
---

# @deepseek-ai/dsh-cua-driver-native

[English](README.md) | 中文

## 概述

使用 Cua Driver 检查和操作桌面窗口，无需安装其独立 CLI 或应用。原生 npm 依赖在 DSH 主机进程内运行，提供 Cua Driver 自己的工具。截图通过持久化附件传给支持图像的模型。在 Linux 上，这些工具接入应用访问决策、显式系统输入确认和共享的电脑操作设置页。此软件包会发布到 npm，需要启动主机的桌面权限；Web 组合在 Linux 上把它挂载到 `cua-runtime` 分组，受内置“自动电脑操作”开关控制。

## 目录

- [使用本包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [进一步探索](#further-exploration)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用本包

在已经提供工具注册表和系统提示词的组合中挂载此提供者。

### 最小配置

```yaml
- name: '@deepseek-ai/dsh-computer-use'
- name: '@deepseek-ai/dsh-cua-driver-native'
```

此提供者加载 [package.json](package.json) 声明的确切 Cua Driver npm 版本，并采用其进程内默认配置。原生模块导入、运行时初始化、目录格式、工具重名或电脑操作注册冲突会使激活失败，并回滚所拥有的资源。注册的提供者名称为 `cua-driver-native`。它需要 `agents` 服务，并为共享权限页提供 `cuaAccess`。

### 配置

| 字段 | 默认值 | 行为 |
|---|---|---|
| `blockSystemInput` | 未设置 | 覆盖用户画像的系统鼠标和键盘设置。未设置时由 `ui-cua` 持有该项；两处都未设置时，显式系统输入保持禁止。 |
| `requireSystemInputApproval` | `true` | 显式请求系统键盘或鼠标输入前，在每个存活会话询问一次。 |
| `approvalTimeoutMs` | `30000` | 应用与系统输入确认的等待毫秒数；`false` 表示一直等待。只有挂载 `ui-cua` 的用户画像会应用该超时。 |
| `allowedApps` | `[]` | 首次访问用户画像权限存储时导入的长期应用授权；每项需要 `id`（64 位小写十六进制）和 `name`。 |
| `timeoutMs` | `30000` | 用户画像锁与操作的等待预算，毫秒。 |
| `hostLaunchWatchMs` | `1000` | 宿主逃逸应用启动的早期失败观察窗口，毫秒；仅在声明 Linux 宿主逃逸通道时生效。 |
| `waylandBackend` | `false` | 在 Linux 上启用实验性的 CUA Driver Wayland 后端（`CUA_DRIVER_RS_ENABLE_WAYLAND=1`）。在受支持的合成器上提供窗口树查看与截图；鼠标键盘输入仍依赖受支持的 Wayland 输入后端。 |

在 Linux Wayland 下，可在 profile 的 `cordis.patch.yml` 中加入 `- id: cua-driver-native` 及 `config: { waylandBackend: true }`（或在启动 Host 前导出 `CUA_DRIVER_RS_ENABLE_WAYLAND=1`）启用实验后端；修改 CUA Driver 后端后需要重启 Host。未启用时，纯 Wayland 会话仍不受支持。

当组合提供 `profileContext` 和 `storageDomain` 时，用户画像权限存储会持久化应用决策；缺少它们时，决策只在进程生命周期内有效。

挂载附件存储并使用明确声明支持图像输入的模型路由，才能接收截图。[MCP 结果适配器](../../mcp/mcp-client/README.zh.md) 负责图像接纳和诊断行为；模型无法接收图像时，程序调用方仍保留规范原始结果。调用采用 Cua Driver 上游的工具参数和结果。

### 主机要求

原生依赖通过 npm 可选依赖提供各平台二进制文件，因此必须保留可选依赖安装。在 macOS 和 Windows 上，请向启动 DSH 的应用授予桌面权限；此提供者既不安装独立持有权限的应用，也不更改操作系统授权。在 Linux 上，电脑操作需要 X11 会话，并确保 AT-SPI 可访问性总线与 X11 输入注入可用；共享权限页会报告这些观测结果并对 Wayland 给出警告。当沙箱声明 `DSH_HOST_ROOTFS` 与 `DSH_HOST_LAUNCH=systemd-run` 时，`list_apps` 会包含宿主的桌面条目，`launch_app` 会通过宿主用户管理器启动匹配的宿主应用以及仅 URL 启动；没有该通道时，提供者保持进程命名空间内的行为。原生运行时与主机共享进程，因此原生崩溃可能终止该进程。如果需要由独立的 Cua Driver 应用持有权限并执行操作，请使用[已安装的 MCP 提供者](../../experimental/computer-use-cua-driver-mcp/README.zh.md)。

### 应用与系统输入决策

Cua Driver 工具按可影响的范围分组。发现和元数据工具直接执行，不额外询问。应用工具把 `pid`、`window_id`、`element_token` 和 `snapshot_id` 解析为应用身份，并在读取或控制该应用前要求应用访问决策；会话中的首次请求会显示电脑操作提示。桌面与系统工具、前台应用投递、剪贴板访问、桌面捕获以及未指定应用的浏览器工具需要允许系统鼠标和键盘输入，并在每个会话确认一次。委派的子代理不能使用系统输入。文件与配置工具仍受 DSH 工具审批和沙箱规则约束。

### 验证已安装的 SDK

在仓库根目录运行这项显式启用的检查，验证已安装的原生依赖。它发现工具、通过 `prompt: false` 读取权限状态，并验证卸载；它不截图、不发送输入，也不请求操作系统权限。清除 `NODE_USE_ENV_PROXY` 可防止 Node 在测试初始化之前采用启动 shell 的代理设置。

```sh
env -u NODE_USE_ENV_PROXY DSH_COMPUTER_USE_NATIVE_E2E=1 node node_modules/vitest/vitest.mjs run --config vitest.e2e.config.ts packages/computer-use/cua-driver-native/tests/native.e2e.ts
```

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部——点击展开</summary>

此提供者在加载原生代码前占用共享电脑操作注册名额。子插件拥有目录发现、模型工具、指导文本和原生运行时。父插件保留注册名额，直到子插件卸载完成工具移除、中断原生调用和图像能力准入、等待调用结束及原生关闭。取消不会撤销已经传给应用的输入。

| 文件 | 职责 |
|---|---|
| [src/index.ts](src/index.ts) | 原生运行时所有权、目录校验、工具注册和提供者指导文本 |
| [src/error.ts](src/error.ts) | `CuaDriverError` 及其封闭代码列表 |
| [src/linux-access.ts](src/linux-access.ts) | 工具授权分类、共享 `cuaAccess` 服务、应用授权与系统输入确认 |
| [src/linux-apps.ts](src/linux-apps.ts) | Linux 进程、窗口、启动目标与快照令牌的身份解析 |
| [src/linux-host.ts](src/linux-host.ts) | 通过已声明的宿主逃逸通道发现宿主桌面条目并在宿主命名空间启动应用 |

工具定义复用现有 MCP 结果适配器。Cua Driver 的 JSON 目录决定 schema，其原始结果提供规范文本、结构化输出和图像字节。电脑操作服务只保存提供者名称并保证独占注册。

原生调用被拒绝时抛出带 `CUA_DRIVER_FAILED` 的 `CuaDriverError`，保留 SDK 的消息并以其错误作为 `cause`；调用或提供者已取消时改为传播取消。原始结果不是 JSON 时抛出 `CUA_DRIVER_INVALID_RESULT`。无法解析目标应用的调用抛出 `CUA_DRIVER_TARGET_REQUIRED`；系统输入偏好禁止时抛出 `CUA_DRIVER_SYSTEM_INPUT_BLOCKED`。结果中报告的上游工具拒绝仍由 MCP 结果适配器处理。每次通过授权的原生调用都会上报 `cua/operation-submit`，并在已知时带上应用目标与输入路由。

</details>

-----

<a id="further-exploration"></a>
## 进一步探索

- [电脑操作服务](../computer-use/README.zh.md)——独占的具名注册。
- [MCP 客户端](../../mcp/mcp-client/README.zh.md)——共享结果与图像投影。
- [Cua Driver SDK](https://cua.ai/docs/reference/cua-driver/sdk-reference)——上游运行时 API 和主机能力。

-----

<a id="model-experience"></a>
## 模型体验

### 系统提示词

#### 模型看到什么

在原生工具挂载期间，此提供者加入以下电脑操作指导文本。

##### 原生 Cua Driver 指导文本

```markdown
Cua Driver native computer-use tools operate the host desktop. Discover the exact app and window, then get a fresh window snapshot before acting. Use element_token from that snapshot, or coordinates from its screenshot. A new snapshot of that window invalidates its earlier element tokens. Select either target or the legacy pid/window_id fields; do not combine them.

Prefer background delivery. A refusal does not authorize a foreground retry. Verify the requested outcome from fresh state after an action; a delivered click alone does not prove the outcome. After cancellation, inspect current state before retrying because completed input is not rolled back. Other sessions and applications may change the same desktop.

On Linux, an application tool asks for application access before reading or controlling that application; the first request in a Session shows a notice, then each application has its own decision. Desktop-scoped tools and foreground delivery require system mouse and keyboard input, which must be enabled in Computer Use settings and is approved per Session. Delegated subagents cannot use system input. A launch_app call that opens only URLs is a desktop operation.

On macOS, cursor-overlay operations may return facility_unavailable even when screenshots and input work.
```

#### Token 影响

提供者挂载期间，这段固定指导文本增加系统提示词 token。上游指导资源不会自动加载。

#### KV Cache 影响

指导文本不变时，其重复提示词前缀保持稳定。挂载、移除或编辑它会改变此前缀，并可能减少缓存复用。

### 发现的 Cua Driver 工具与结果

#### 模型看到什么

工具名称使用 `cua_driver_native__` 前缀并附加上游名称，保留上游描述和输入 schema。上游工具拒绝转为工具错误。支持的截图作为持久化图像引用出现在结果文本旁；程序调用方仍可读取规范原始结果。

#### Token 影响

发现的目录为每个请求加入工具定义。无障碍树、结果文本和获准接纳的截图增加每次调用的上下文。原始 base64 保留在执行期间的规范值中，不复制到模型历史。

#### KV Cache 影响

目录不变时，工具定义前缀保持稳定。工具结果追加到 Session 历史。替换提供者或其目录会改变模型可见工具，并可能减少前缀复用。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

此软件包保留上游驱动的平台和应用限制。

- **主机权限与图形会话**——npm 安装不会授予桌面访问权限或创建图形会话。
- **Linux 会话要求**——Linux 的输入需要 X11、可用的 AT-SPI 可访问性总线和 X11 输入注入。显式启用的实验性 Wayland 后端可在受支持的合成器上提供窗口树查看与截图，但缺少受支持的 Wayland 输入后端（例如可用的 portal/libei RemoteDesktop 后端）时仍无法注入鼠标键盘输入。共享权限页会显示观测到的状态。
- **Linux 应用图标与不稳定回退**——Linux 提供者目前不上报应用图标；无法读取可执行路径的应用会使用基于 pid 的身份，该身份在重启后可能变化。
- **宿主应用启动**——仅在沙箱声明宿主逃逸通道时，提供者才能发现并启动宿主桌面条目；没有该通道时，提供者只能看到其进程命名空间内可用的应用。
- **原生光标覆盖层**——无界面的 macOS Node 主机可能对覆盖层操作返回 `facility_unavailable`，同时截图和后台输入仍可用。
- **共享桌面**——此提供者不为某个 Session 预留窗口或完整工作流。其他调用方和应用可以在两次调用之间更改同一桌面。
- **取消**——被取消的调用可能已经传入输入；重试前必须检查新状态。卸载时提供者等待 SDK 关闭，但不承诺回滚原生操作。
- **关闭失败**——如果原生关闭失败，注册名额保持占用。挂载其他电脑操作提供者之前必须重启主机。
- **上游工具 schema**——工具 schema 跟随锁定的上游 SDK，不作 DSH 稳定性承诺。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
