# TD-REQ-001：Desktop 桌面通知与声音提醒

- 状态：已确认（用户回执 2026-12-18）
- 日期 / 作者：2026-12-18 / harness
- 关联需求：`docs/requirements/REQ-001-桌面通知与声音提醒.md`（REQ-001，状态已确认）

## 1. 关联需求

REQ-001：四类事件（工具调用审批、ask-user 提问卡片、会话提醒/定时任务、新消息/子智能体回复）触发系统桌面通知 + 系统默认提示音；四类事件各自独立开关（默认开）；点击通知聚焦应用；并入 0.3.0.3 包。

## 2. 关联 ADR

无 ADR 索引（`docs/adr/README.md` 不存在，已核实）。本方案不改变既有架构约定，不强制新增 ADR；若评审认定"新增 Host 消息频道"属架构级约定，再走 `adr-architecture` 补一条。

## 3. 模块划分

| 模块 | 职责 | 依赖方向 |
|---|---|---|
| `apps/desktop/src/attention-events.ts`（新增） | 识别四类 Host 消息、维护四类开关、触发通知。职责单一：事件→提醒 | 依赖 DesktopLocale（文案）、Electron Notification；不反向依赖 Host |
| Host 侧事件源（待确认，见 §9） | 在四类事件发生时向 Desktop 发一条约定消息 | 只发消息，不依赖 Desktop 通知实现 |
| `apps/desktop/src/main.ts`（修改，最小） | 把新频道通过 `DesktopHostChannel` 注册进 Host 进程；窗口聚焦 handler 供点击通知调用 | 现有装配点，只加注册 |

依赖单向：Host →（IPC 消息）→ Desktop 频道 → 通知模块 → Electron。无循环依赖。

## 4. 接口契约

复用现有 `DesktopHostChannel`（`apps/desktop/src/host-process.ts`）：

```ts
interface DesktopHostChannel {
  attach(child: DesktopHostChild, host: { fail(error: Error): void; stopping(): boolean }): (message: unknown) => boolean
}
```

- 新增频道 `attach` 返回的 receiver：识别 `type: 'attention'` 且 `kind ∈ {approval, ask-user, reminder, message}` 的消息，返回 `true` 表示已消费（避免被 `isDesktopHostEvent` 判为非法事件）；四类之外的消息返回 `false`。
- 开关：四个 `boolean`，默认 `true`，来自 `desktop/settings.json` 的新字段（如 `attention: { approval, askUser, reminder, message }`）；读取沿用 `DesktopSettingsFile` 的 zod schema 扩展方式。
- 通知：`new Notification({ title, body, silent: false })`（系统默认提示音，不设 `silent: true`）；`once('click')` 调用 `focusPrimaryWindow()`；`failed` 事件清理引用。
- 幂等：同一 `kind` 短时间内重复事件做合并（复用 `DesktopUpdateAttention` 的"每版本一条、focus 后清理"思路）。

## 5. 数据模型

- `desktop/settings.json` 增加可选字段 `attention`（四类布尔，默认全开），向后兼容（缺字段视为全开）；沿用 `DesktopSettingsFile` 的 zod `looseObject` 与只读校验，不覆盖未知字段。
- 无数据库表变更。

## 6. 分层与依赖约定（TypeScript/Electron 档）

- 组件/主进程不直接拼装业务数据；通知文案统一走 `DesktopLocale`（i18n 拥有文案）。
- 跨进程只经既有 `DesktopHostChannel` 具名扩展点；不新开私有 IPC 通道绕过宿主。
- 通知模块不 import Host 侧内部包（packages/interaction/* 的实现），只识别 IPC 消息形状。

## 7. 非功能要点

- 性能：通知创建/销毁 O(1)，事件合并避免刷屏。
- 幂等：同一事件重复到达不重复弹通知。
- 超时/失败：`Notification.isSupported()` 为 false 时静默跳过；`notification.on('failed')` 清理；不因通知失败影响 Host 通信。
- 安全：通知内容只含固定文案，不回显工具参数/用户数据；不随包携带音频文件。
- 对齐 S4：无跨模块 DAO；新增字段走既有 settings schema；文案走 locale。

## 8. 任务拆分建议

- TASK-1（来源 REQ-001）：Host 侧四类事件发 `attention` 消息（含消息形状定义）。图谱核查：待 execute。
- TASK-2（来源 REQ-001）：Desktop 新增 `attention-events.ts` 频道 + 通知实现 + 开关读取。图谱核查：复用 `DesktopUpdateAttention` / `DesktopHostChannel`。
- TASK-3（来源 REQ-001）：settings schema 增加 `attention` 字段 + locale 文案（中英）。图谱核查：复用 `DesktopSettingsFile` / `locale.ts`。
- TASK-4（来源 REQ-001）：单元测试（频道识别、开关、通知不阻塞）。图谱核查：复用 `apps/desktop/tests/*` 模式。

## 9. 待确认项

无（用户已确认范围与开关入口）。

- 已确认：改动范围=接受跨 packages 改动（完整方案），Host 侧加 `process.send` 发送点 + Desktop 侧通知频道。
- 已确认：开关入口=设置页加 UI 开关（含前端改动）。
- 运行风险（非待确认项，实测项）：Electron `Notification` 依赖桌面 notification daemon，Deepin 25 / DDE 下需在宿主构建后实测 `Notification.isSupported()` 与声音是否真正播放；容器里无法验证。

## 10. 变更记录

- 2026-12-18 草稿建立。
- 2026-12-18 已确认：范围=完整跨 packages；开关=设置页 UI；进入 TASK 拆解与编码。
