#!/bin/sh
# 从单源 linglong.yaml 生成 arm64 用的 linglong.arm64.yaml。
#
# arm64 与 x86_64 只应有三处差异：package.architecture、去掉仅适用于宿主构建的
# buildext.apt（arm64 工具链由 linglong-build.sh 在 build 段按 :arm64 安装），以及
# 调用 linglong-build.sh 时传 arm64。其余元数据与 build 行为必须保持同步，因此不在
# 仓库里再维护一份手写清单，统一由本脚本生成（build-linglong.sh 每次生成）。
set -eu
cd "$(dirname "$0")/../../.." # 仓库根

SRC=apps/linyaps/desktop-linglong/linglong.yaml
DST=apps/linyaps/desktop-linglong/linglong.arm64.yaml

python3 - "$SRC" "$DST" <<'PYGEN'
import sys

src, dst = sys.argv[1], sys.argv[2]
lines = open(src, encoding='utf-8').read().split('\n')

# 1. package 块里声明目标架构：插在 package 的 kind 之后（kind 是 package 最后一项元数据）。
out = []
in_package = False
for line in lines:
    if line == 'package:':
        in_package = True
    elif in_package and line and not line.startswith(' '):
        in_package = False
    out.append(line)
    if in_package and line.startswith('  kind: '):
        out.append('  architecture: arm64')
lines = out
if sum(1 for line in lines if line == '  architecture: arm64') != 1:
    raise SystemExit('write-arch-manifest: 未能唯一定位 package.kind 以写入 architecture')

# 2. 去掉顶层 buildext 块：arm64 构建容器是 x86_64，apt depends 会装入 x86_64 包。
out = []
skipping = False
for line in lines:
    if line == 'buildext:':
        skipping = True
        continue
    if skipping:
        if line and not line.startswith(' '):
            skipping = False
        else:
            continue
    out.append(line)
lines = out
if any(line == 'buildext:' for line in lines):
    raise SystemExit('write-arch-manifest: buildext 块移除失败')

# 3. 两处 build 入口改为 arm64。
text = '\n'.join(lines)
if text.count('linglong-build.sh x86_64') != 2:
    raise SystemExit('write-arch-manifest: 未找到两处 linglong-build.sh x86_64 调用')
text = text.replace('linglong-build.sh x86_64', 'linglong-build.sh arm64')
open(dst, 'w', encoding='utf-8').write(text)
PYGEN

echo "==> 已生成 $DST（arm64）"
