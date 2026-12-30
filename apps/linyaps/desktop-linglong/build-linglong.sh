#!/bin/sh
# 一键构建玲珑包（官方 Electron 客户端）:
#   1. 宿主机产出 Electron 的 Linux 可运行目录并暂存(stage-<arch>/, prepare-offline.sh)
#   2. ll-builder build 在容器内组装
#   3. ll-builder export 导出 .uab 安装包到仓库根
#
# 用法: 在仓库根运行
#   sh apps/linyaps/desktop-linglong/build-linglong.sh [--no-prepare] [--arch x86_64|arm64|all]
#   --no-prepare: 跳过 prepare-offline(复用现有 stage-<arch>/,仅重打包)
#   --arch:       目标架构，缺省 x86_64；all 依次构建 x86_64 与 arm64（失败即停）
set -eu
cd "$(dirname "$0")/../../.." # 仓库根

NO_PREPARE=0
ARCH_ARG=x86_64
while [ $# -gt 0 ]; do
  case "$1" in
    --no-prepare) NO_PREPARE=1 ;;
    --arch)
      shift
      [ $# -gt 0 ] || { echo "--arch 缺少参数" >&2; exit 2; }
      ARCH_ARG=$1
      ;;
    --arch=*) ARCH_ARG=${1#--arch=} ;;
    *) echo "未知参数: $1" >&2; exit 2 ;;
  esac
  shift
done
case "$ARCH_ARG" in
  all) ARCHES="x86_64 arm64" ;;
  x86_64|arm64) ARCHES=$ARCH_ARG ;;
  *)
    echo "用法: sh apps/linyaps/desktop-linglong/build-linglong.sh [--no-prepare] [--arch x86_64|arm64|all]" >&2
    exit 2
    ;;
esac

# ll-builder 用 setuid newuidmap 映射用户命名空间；集成终端的 NoNewPrivs 会让它失败，
# 预检在必要时改走宿主透传包装。
. apps/linyaps/desktop-linglong/ll-builder-preflight.sh

# 日志落在 ll-builder 的工作区内（.gitignore 的 /linglong/）。该目录由构建器在构建
# 过程中自行创建，脚本不能假设它在此之前存在：工作区被清空后 tee 因父目录缺失写不进
# 日志，却仍照常把构建输出转发到终端，外围看起来是一次正常构建，而导出已被跳过。
mkdir -p linglong
STATUS_FILE=$(mktemp)
trap 'rm -f "$STATUS_FILE"' EXIT

for ARCH in $ARCHES; do
  if [ "$ARCH" = arm64 ]; then
    sh apps/linyaps/desktop-linglong/write-arch-manifest.sh >/dev/null
    YAML=apps/linyaps/desktop-linglong/linglong.arm64.yaml
  else
    YAML=apps/linyaps/desktop-linglong/linglong.yaml
  fi
  LL_ID=$(grep -oP '^\s+id: \K[0-9a-zA-Z.-]+' "$YAML" | head -1)
  LL_VERSION=$(grep -oP '^\s+version: \K[0-9.]+' "$YAML" | head -1)
  echo "==> 目标玲珑包: $LL_ID $LL_VERSION ($ARCH)"

  if [ "$NO_PREPARE" = 1 ]; then
    echo "==> 跳过 prepare-offline(复用现有 stage-$ARCH/)"
    # 复用旧 stage 时也要刷新分发包版本，否则包版本涨了而「关于」窗口仍报旧号。
    sh apps/linyaps/desktop-linglong/write-package-version.sh "$ARCH"
  else
    sh apps/linyaps/desktop-linglong/prepare-offline.sh --arch "$ARCH"
  fi

  # 构建器把「拷不进去」降级成警告：之后照常 [Install Files]/[Commit Contents] 并导出
  # 产物，而包内那份文件停留在基础层的旧版本，两个环节都不报错（AUDIT N17）。因此保留
  # 完整日志，并在导出前把该告警升级为硬失败：能出包不等于出的是这次构建的东西。
  BUILD_LOG=linglong/build-$ARCH.log
  # POSIX sh 没有 pipefail，pipeline 的退出码只反映 tee。这里临时关掉 errexit，把 tee 与
  # 构建器两侧的退出码都读回来，并先判日志是否真的落盘；否则 tee 失败会被 errexit 静默
  # 吞掉，后续校验与导出全部跳过而终端上没有任何失败提示。
  set +e
  ( set +e; ll-builder build -f "$YAML"; echo $? > "$STATUS_FILE" ) 2>&1 | tee "$BUILD_LOG"
  TEE_STATUS=$?
  set -e
  if [ "$TEE_STATUS" -ne 0 ] || [ ! -s "$BUILD_LOG" ]; then
    echo "构建日志未完整落盘（$BUILD_LOG，tee 退出码 $TEE_STATUS），无法校验构建输出，中止导出" >&2
    exit 1
  fi
  BUILD_STATUS=$(cat "$STATUS_FILE")
  if [ "$BUILD_STATUS" -ne 0 ]; then
    echo "ll-builder build 失败（退出码 $BUILD_STATUS），完整日志: $BUILD_LOG" >&2
    exit 1
  fi

  sh apps/linyaps/desktop-linglong/verify-builder-log.sh "$BUILD_LOG"

  # depends 在 build 段之后才合并，日志里看不到它的落点，只能在合并产物树上断言。
  # 这里只断言、不改产物：导出树是提交层的物化副本，改它不会进包。
  echo "==> 验收依赖落点与 ELF 架构（$ARCH）"
  sh apps/linyaps/desktop-linglong/verify-merged-deps.sh linglong/output/binary/files "$ARCH"

  ll-builder export --ref "main:$LL_ID/$LL_VERSION/$ARCH"

  ART="${LL_ID}_${LL_VERSION}_${ARCH}_main.uab"
  [ -f "$ART" ] || { echo "导出失败: 未找到 $ART" >&2; exit 1; }
  echo "==> 完成: $ART ($(du -h "$ART" | cut -f1))"
  echo "==> 安装: ll-cli install ./$ART"
done
