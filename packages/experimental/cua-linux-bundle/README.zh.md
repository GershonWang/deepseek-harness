---
description: "通过 Cua Driver 原生提供方在 Linux 上手动启用自动电脑操作。"
kind: "package-bundle"
---

# @deepseek-ai/dsh-cua-linux-bundle

[English](README.md) | 中文

## 概述

“自动电脑操作（Linux）”预装且默认关闭。在**插件 → 实验性插件 → 更多**中启用后，重启 DeepSeek Harness。该组合包在 Linux 上启用“自动电脑操作”开关并加载 Cua Driver 原生提供方。Linux 上的自动电脑操作需要 X11 会话与 AT-SPI 可访问性总线；目前只有玲珑桌面客户端随包提供可访问性总线。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [模型体验](#model-experience)
- [已知限制与延后工作](#known-limitations-and-deferred-work)

<a id="use-this-package"></a>
## 使用此包

打开**插件**，在**实验性插件**旁点击**更多**，启用**自动电脑操作（Linux）**。重启 DeepSeek Harness，让桌面进程启动随包的可访问性总线和 Chromium 可访问性。重启后，**内置插件配置**下会出现**自动电脑操作**开关；关闭开关会移除 Cua Driver 工具，但不会卸载组合包。再次开启或关闭后，需要重启客户端才会生效。Linux 不会请求系统权限；插件详情页会报告 X11、AT-SPI、XSendEvent 与 Wayland 观测结果。

<a id="understand-the-implementation"></a>
## 理解实现

[`cordis.patch.yml`](cordis.patch.yml) 启用现有的 `ui-cua` 行，并将 Cua Driver 原生提供方插入 Web 组合的 `cua-runtime` 分组。Linux 上继续禁用实时预览和操作动画，因此偏好设置只保留系统输入开关。Web 组合不再在 Linux 上默认加载该提供方；本组合包是用户显式选择的入口。在玲珑客户端中，已声明的宿主逃逸通道会让提供方列出宿主桌面条目，并在宿主启动匹配的应用。

<a id="model-experience"></a>
## 模型体验

间接，通过此组合包启用的 Cua Driver 原生提供方。

#### KV Cache 影响

无。

## 已知限制与延后工作

<a id="known-limitations-and-deferred-work"></a>

- Linux 需要 X11 会话以及可达的 AT-SPI 可访问性总线；暂不完整支持 Wayland 会话。
- 在 Linux 上切换组合包或“自动电脑操作”开关后，需要重启 DeepSeek Harness 才会生效。
- Linux 目前没有应用图标、实时窗口预览和操作动画；它直接暴露 Cua Driver 工具，而不是共享的 `cua` / `cua_run_code` 接口。
- 宿主应用的发现和启动依赖沙箱的宿主逃逸通道；没有该通道时，只能看到容器内可用的应用。
- 提供方按可执行文件路径识别应用。共用解释器或启动器的应用会共享同一授权，启动某一入口不会自动授权它打开的窗口。

<a id="dev-note"></a>
### 开发备注

<details>
<summary>维护者工作上下文</summary>

该组合包作为可选的实验性组合包列出，并声明支持 `linux` 平台。它唯一的运行时依赖是实验性的 Cua Driver 原生提供方。

</details>
