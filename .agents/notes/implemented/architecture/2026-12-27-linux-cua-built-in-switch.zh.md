# Agent Note: 在 Linux 上由内置开关直接挂载自动电脑操作

Status: implemented

[English](2026-12-27-linux-cua-built-in-switch.md) | 中文

## 问题

Linux 上的自动电脑操作需要两层开关：先启用可选的**自动电脑操作（Linux）**组合包，才会启用 `ui-cua` 行与 Cua Driver 原生提供方，之后内置的**自动电脑操作**开关才会出现。多这一层是因为提供方原本属于实验性包，默认产品不能引用它。macOS 和 Windows 只有一个开关；两个开关服务同一项能力，让 Linux 用户先启用组合包、重启，再去找真正的开关，是不必要的麻烦。

## 决策

Cua Driver 原生提供方成为正式包，位于 `packages/computer-use/cua-driver-native`，名为 `@deepseek-ai/dsh-cua-driver-native`。[Web 组合](../../../../packages/bundle/web-app/cua.patch.yml)在所有平台挂载 `ui-cua`，并像 macOS、Windows 提供方一样，在 Linux 上以 `inject: [cuaEnabled]` 把该提供方挂载到 `cua-runtime`。[自动电脑操作开关](../../../../packages/computer-use/cua/README.zh.md)是三个平台唯一面向用户的控制，默认开启。

可选组合包被移除并列入 `RETIRED_BUNDLES`，app-boot 会把它从已有 profile 中删除，同时保留其中的 `ui-cua` 设置。[桌面端启动期判断](../../../../apps/desktop/src/linux-cua-startup.ts)只读取 `ui-cua` 开关，决定是否启动随包 AT-SPI 总线与渲染器可访问性。Cua Driver MCP 提供方仍为实验性。

## 考虑过的替代方案

**隐藏组合包并自动启用。** 这会保留一个隐藏的第二层，并让发布出去的组合引用实验性包，破坏默认产品隔离。

**保留组合包可见并作为唯一开关。** 同一项能力仍会在实验性分区出现，同时内置开关仍在别处，两个开关继续并存。

## 后果

安装占用不增加：提供方此前已作为可选组合包的依赖发布。Linux 上的自动电脑操作（连同其可访问性启动）现在默认开启，需要显式关闭开关或用 `disabled: true` 行覆盖才能省略。包名变更是对外可见的改动，记录在[升级指南](../../../../docs/upgrade-guide/v0.4.0-rc.1/linux-cua-built-in-switch/guide.zh.md)中。工具 schema 仍跟随锁定的上游 SDK，不作 DSH 稳定性承诺。
