---
kind: upgrade-guide
description: "Linux 自动电脑操作不再默认加载；需启用“自动电脑操作（Linux）”组合包并重启。"
---

# Linux 自动电脑操作改为手动开启

[English](guide.md) | 中文

## 变更

Linux 上，Web 组合不再默认挂载 `ui-cua` 行，也不再包含 Cua Driver 原生提供方。Linux 自动电脑操作现在通过可选的 `@deepseek-ai/dsh-cua-linux-bundle`（**自动电脑操作（Linux）**）组合包启用。`app-cast` 与 `cua-animations` 行在 Linux 上禁用。桌面主进程现在只在用户启用该组合包并重启后，才启动随包的 AT-SPI 可访问性总线、设置 `toolkit-accessibility` 并添加 `--force-renderer-accessibility`。切换组合包或内置的“自动电脑操作”开关后，需要再次重启。

## 迁移

1. 打开**插件 → 实验性插件 → 更多**，启用**自动电脑操作（Linux）**。
2. 重启 DeepSeek Harness，确认**内置插件配置**下出现**自动电脑操作**开关，且插件详情页显示 AT-SPI 与 X11 输入注入可用。macOS 和 Windows 配置无需操作。
3. 如需再次关闭 Linux 自动电脑操作，关闭**自动电脑操作**开关或该组合包，然后重启。已经设置 `ui-cua.enabled: false` 或禁用 `ui-cua` 行的配置会保持关闭。
