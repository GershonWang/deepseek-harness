---
description: "Send advisory Host attention categories to the Desktop main process over the inherited Node IPC channel, so it can show system notifications under the user's settings."
kind: "package-library"
---

# @deepseek-ai/dsh-desktop-attention

English | [中文](README.zh.md)

## Summary

`dsh-desktop-attention` lets Host packages report that the user's attention is needed — an approval request, a waiting question, a reminder, a subagent message, a settled background job, a completed goal, a completed team task, or a finished session turn. `sendDesktopAttention` writes one `attention` message carrying only the category to the Node IPC channel of the Desktop-spawned Host process; CLI, Web, and test processes have no such channel and continue unchanged. The Desktop main process owns the per-category switches, localized copy, notification transport, and focus suppression, so Host packages do not know whether or how a notice is shown.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Call `sendDesktopAttention` at the Host event that needs the user's attention, with the category the Desktop settings row uses. The call is advisory: it returns immediately, never throws, and does nothing when the process has no parent IPC channel.

```ts
import { sendDesktopAttention } from '@deepseek-ai/dsh-desktop-attention'

sendDesktopAttention('approval')
```

The message carries only `{ type: 'attention', kind }`. It never includes tool arguments, application names, titles, or other user data; the Desktop main process resolves the current language copy and switch for that kind. Approval requests, questions, reminders, subagent messages, background jobs, goals, team tasks, and Agent turns are the current callers.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

[src/index.ts](src/index.ts) defines the closed category union and the single send function. The optional transport parameter exists for tests; production callers use the current process channel. A disconnected or closing channel drops the notice so a notification failure can never change the result of the operation that triggered it.

</details>

-----

<a id="known-limitations-and-deferred-work"></a>
## Known Limitations and Deferred Work

- Notices reach only a Desktop-spawned Host process over its private IPC channel; CLI and plain Web hosts show no system notifications for these events.
- The sender does not confirm that the Desktop main process displayed a notice; it reports only the category and leaves delivery, settings, focus suppression, and sound to the Desktop shell.

<a id="dev-note"></a>
## Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
