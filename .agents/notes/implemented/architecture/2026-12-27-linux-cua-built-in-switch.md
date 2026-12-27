# Agent Note: Mount Linux Computer use under the built-in switch

Status: implemented

English | [中文](2026-12-27-linux-cua-built-in-switch.zh.md)

## Problem

Linux Computer use needed two switches: the optional **Computer use (Linux)** bundle first enabled the `ui-cua` row and the Cua Driver native provider, and only then did the built-in **Computer use** switch appear. The second layer existed because the provider was an experimental package, which the default product must not reference. macOS and Windows have one switch; asking Linux users to enable a bundle, restart, and then find the real switch is unnecessary friction when both switches only serve one capability.

## Decision

The Cua Driver native provider is a release package at `packages/computer-use/cua-driver-native` named `@deepseek-ai/dsh-cua-driver-native`. The [Web composition](../../../../packages/bundle/web-app/cua.patch.yml) mounts `ui-cua` on every platform and mounts the provider in `cua-runtime` on Linux with `inject: [cuaEnabled]`, like the macOS and Windows providers. The [Computer use switch](../../../../packages/computer-use/cua/README.md) is the only user-facing control on all three platforms and is on by default.

The optional bundle is removed and listed in `RETIRED_BUNDLES`, so app-boot drops it from existing profiles while keeping their `ui-cua` settings. The [Desktop startup check](../../../../apps/desktop/src/linux-cua-startup.ts) reads only the `ui-cua` switch to decide whether to start the bundled AT-SPI bus and renderer accessibility. The Cua Driver MCP provider remains experimental.

## Alternatives considered

**Hide the bundle and enable it automatically.** This keeps a hidden second layer and makes a shipped composition reference an experimental package, breaking default-product isolation.

**Keep the bundle visible as the only switch.** It still names one capability in the Experimental section while the built-in switch exists elsewhere; the two switches stay.

## Consequences

Install footprint does not grow: the provider already shipped as the optional bundle's dependency. Linux Computer use, including its accessibility startup, is now on by default and requires an explicit switch-off or `disabled: true` row override to omit it. The package rename is an externally visible change recorded in the [upgrade guide](../../../../docs/upgrade-guide/v0.4.0-rc.1/linux-cua-built-in-switch/guide.md). Tool schemas still follow the pinned upstream SDK without a DSH stability promise.
