---
description: "通过继承的 Node IPC 通道向 Desktop 主进程发送需要用户关注的类别，由桌面端按用户设置展示系统通知。"
kind: "package-library"
---

# @deepseek-ai/dsh-desktop-attention

[English](README.md) | 中文

## 概述

`dsh-desktop-attention` 让 Host 包报告需要用户关注的事件——审批请求、等待中的提问、会话提醒、子智能体消息、后台任务结束、目标完成、团队任务完成或会话回合结束。`sendDesktopAttention` 只把包含类别的 `attention` 消息写入 Desktop 所启动 Host 进程的 Node IPC 通道；CLI、Web 与测试进程没有该通道，行为保持不变。每个类别的开关、当前语言文案、通知发送方式以及窗口聚焦时的抑制都由 Desktop 主进程负责，Host 包不需要知道通知是否或如何展示。

## 目录

- [使用此包](#use-this-package)
- [理解实现](#understand-the-implementation)
- [已知限制与延后工作](#known-limitations-and-deferred-work)
- [开发备注](#dev-note)

-----

<a id="use-this-package"></a>
## 使用此包

在需要用户关注的 Host 事件处调用 `sendDesktopAttention`，传入 Desktop 设置行使用的类别。该调用只是附加提醒：立即返回、不会抛出，进程没有父级 IPC 通道时什么也不做。

```ts
import { sendDesktopAttention } from '@deepseek-ai/dsh-desktop-attention'

sendDesktopAttention('approval')
```

消息只包含 `{ type: 'attention', kind }`，不携带工具参数、应用名称、标题或其他用户数据；Desktop 主进程按当前语言和该类别开关解析文案。当前调用方包括审批请求、提问、提醒、子智能体消息、后台任务、目标、团队任务和 Agent 回合。

-----

<a id="understand-the-implementation"></a>
## 理解实现

<details>
<summary>实现内部——点击展开</summary>

[src/index.ts](src/index.ts) 定义封闭的类别联合和唯一的发送函数。可选的通道参数用于测试；生产调用方使用当前进程通道。通道未连接或正在关闭时丢弃本次提醒，因此通知失败不会改变触发它的操作结果。

</details>

-----

<a id="known-limitations-and-deferred-work"></a>
## 已知限制与延后工作

- 提醒只到达 Desktop 启动的 Host 进程的私有 IPC 通道；CLI 与普通 Web Host 不会为这些事件显示系统通知。
- 发送方不确认 Desktop 主进程是否展示了通知；它只报告类别，投递、开关、聚焦抑制和声音都留给 Desktop 外壳决定。

<a id="dev-note"></a>
## 开发备注

<details>
<summary>维护者工作上下文——点击展开</summary>

无。

</details>
