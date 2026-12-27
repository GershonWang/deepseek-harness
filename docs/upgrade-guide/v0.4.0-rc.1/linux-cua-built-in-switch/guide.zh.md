---
kind: upgrade-guide
description: "“自动电脑操作（Linux）”可选组合包已移除；Linux 上的自动电脑操作由 Web 组合直接挂载，受内置“自动电脑操作”开关控制并默认开启。"
---

# “自动电脑操作（Linux）”组合包并入内置“自动电脑操作”开关

[English](guide.md) | 中文

## 变更

可选组合包 `@deepseek-ai/dsh-cua-linux-bundle`（“自动电脑操作（Linux）”）已移除。在较早的版本中，启用它会将该组合包加入 `dsh.profile.bundles`，在 Linux 上启用 `ui-cua` 行并在 `cua-runtime` 中挂载 Cua Driver 原生提供方；未启用时，Linux 上既没有该提供方，也没有内置的“自动电脑操作”开关。

下一版本在 Linux 上和 macOS、Windows 一样挂载 `ui-cua` 行，`@deepseek-ai/dsh-web-app` 在 Linux 上把 Cua Driver 原生提供方挂载到 `cua-runtime`。该提供方的包名从 `@deepseek-ai/dsh-experimental-computer-use-cua-driver-native` 改为 [`@deepseek-ai/dsh-cua-driver-native`](../../../../packages/computer-use/cua-driver-native/README.zh.md)。

Linux 上的自动电脑操作现在默认开启，**插件 → 内置插件配置 → 自动电脑操作**是它的唯一开关；该行与 macOS、Windows 一样保存 `ui-cua.enabled`。关闭后会移除模型工具，并在重启后让桌面端不再启动随包 AT-SPI 总线与渲染器可访问性。曾启用旧组合包的 profile 会在 `cordis.patch.yml` 中保留原有的 `ui-cua` 设置；加载 profile 时会从 `dsh.profile.bundles` 中移除已退役的组合包，其余 manifest 字段保持不变。

## 迁移

1. 用 `dsh` 启动每个受影响的 profile 一次，自动从 `dsh.profile.bundles` 中移除 `@deepseek-ai/dsh-cua-linux-bundle`。由其他工具写入的 profile 目录需要自行删除该条目。
2. 如要在 Linux 上保持自动电脑操作关闭，在**插件 → 内置插件配置**中关闭**自动电脑操作**，或在 `$DSH_HOME/profiles/<name>/cordis.patch.yml` 的 `ui-cua` 行中设置 `config.enabled: false`，然后重启 DeepSeek Harness。若要连同该行及其启动期可访问性一起移除，改为设置 `disabled: true`。
3. 引用 `@deepseek-ai/dsh-experimental-computer-use-cua-driver-native` 的自定义组合需改用 `@deepseek-ai/dsh-cua-driver-native`。
4. 确认：**插件**页面的**实验性插件 → 更多**中不再出现**自动电脑操作（Linux）**，**内置插件配置**中显示**自动电脑操作**，重启后 Linux 按该开关启动或跳过可访问性总线。
