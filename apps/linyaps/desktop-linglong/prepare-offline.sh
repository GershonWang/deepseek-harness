#!/bin/sh
# 在宿主机产出「官方 Electron Desktop 客户端」的 Linux 可运行目录，暂存到
# stage-<arch>/，玲珑构建容器只做复制组装。
#
# 为什么不直接复用 apps/desktop/scripts/package-target.ts：
# 那个入口把目标类型绑在「发布目标」上（DesktopPackageTargetName 只含 mac-arm64 /
# mac-x64 / win-x64），而 Linux 不是发布目标——它没有签名、公证、electron-updater
# 与 COS 上传，分发完全交给玲珑包。把 linux 塞进那套类型会牵动整条上传/更新链路
# （实测一次性引发 12 处类型错误），因此这里只调用它的**底层步骤**。
#
# 步骤顺序与参数取自 package-target.ts 的编排（build:official → release:pack →
# native/system → prepare:runtime → prepare:packages → prepare:dsh →
# electron-builder --dir），上游调整编排时需同步核对本脚本。
#
# 用法：在仓库根运行
#   sh apps/linyaps/desktop-linglong/prepare-offline.sh [--arch x86_64|arm64]
# 目标平台固定 linux；arm64 与 x86_64 的 Electron、原生依赖和主运行时都按目标架构准备，
# 因此 x86_64 主机可以交叉产出 arm64 的 stage。
set -eu

LL_DIR=$(cd "$(dirname "$0")" && pwd)
cd "$LL_DIR/../../.." # 仓库根

LL_ARCH=x86_64
while [ $# -gt 0 ]; do
  case "$1" in
    --arch)
      shift
      [ $# -gt 0 ] || { echo "--arch 缺少参数" >&2; exit 2; }
      LL_ARCH=$1
      ;;
    --arch=*) LL_ARCH=${1#--arch=} ;;
    *) echo "未知参数: $1" >&2; exit 2 ;;
  esac
  shift
done
case "$LL_ARCH" in
  x86_64)
    DSH_ARCH=x64
    TARGET=linux-x64
    EB_ARCH=--x64
    UNPACKED_NAME=linux-unpacked
    ;;
  arm64)
    DSH_ARCH=arm64
    TARGET=linux-arm64
    EB_ARCH=--arm64
    UNPACKED_NAME=linux-arm64-unpacked
    ;;
  *)
    echo "用法: sh apps/linyaps/desktop-linglong/prepare-offline.sh [--arch x86_64|arm64]" >&2
    exit 2
    ;;
esac

# 应用 ID 是 electron-builder 的 appId：Linux 没有 .env 平台文件（.env.macos/.env.windows
# 那套是为签名与公证凭据设计的），该值只能从环境传入。沿用薄壳版的 ID，本包因此是它的
# 升级而不是并列安装。
export DSH_DESKTOP_TARGET_PLATFORM=linux
export DSH_DESKTOP_TARGET_ARCH=$DSH_ARCH
export DSH_DESKTOP_APP_ID=com.deepseek.dsh-desktop

# 构建路径由 desktop-build-paths.mjs 解析，不在本脚本里重复上游的目录结构，
# 否则上游调整 .desktop-build 布局时这里会静默取到空目录。
eval "$(node -e "
import('./apps/desktop/scripts/desktop-build-paths.mjs').then(m => {
  const paths = m.desktopTargetBuildPaths('$TARGET')
  console.log(Object.entries(paths).map(([key, value]) => 'PATHS_' + key + '=' + JSON.stringify(value)).join('\n'))
})
")"

echo "==> 目标玲珑架构: $LL_ARCH ($TARGET)"
echo "==> 目标目录: $PATHS_root"

echo "==> 1/9 安装依赖"
pnpm install --frozen-lockfile

echo "==> 2/9 构建仓库（lib + web 前端 + desktop bundle）"
pnpm run build:official

echo "==> 3/9 打包 dsh 包集"
pnpm run release:pack --family dsh --out "$PATHS_packedDsh"
pnpm --dir apps/desktop-host pack --pack-destination "$PATHS_packedDsh"

echo "==> 4/9 打包 vendor 包集"
pnpm run release:pack --family vendor --out "$PATHS_packedVendor"

echo "==> 5/9 构建 native/system 并打包 landlock"
pnpm --dir native/system run build:ts
rm -rf "$PATHS_packedLandlock"
mkdir -p "$PATHS_packedLandlock"
pnpm --dir native/system/packages/entry pack --pack-destination "$PATHS_packedLandlock"

echo "==> 6/9 准备 Electron 与主运行时"
# @electron/get 默认直连 GitHub 下载 Electron 二进制。Node 的 fetch 不读 http_proxy /
# https_proxy 这类环境变量，所以「机器上有代理」并不等于这里能下下来——国内网络下的
# 典型表现就是一句 TypeError: fetch failed。两条出路：设 ELECTRON_MIRROR 走镜像，或设
# NODE_USE_ENV_PROXY=1 让 fetch 认代理。这里只提示，不替用户挑，也不硬编码镜像地址。
if [ -z "${ELECTRON_MIRROR:-}" ] && [ -z "${NODE_USE_ENV_PROXY:-}" ]; then
  echo "    提示: 若此步报 fetch failed，先设 ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ 再重试" >&2
fi
(cd apps/desktop && pnpm run prepare:runtime)

echo "==> 7/9 准备包集"
(cd apps/desktop && pnpm run prepare:packages)

echo "==> 8/9 准备 dsh 树"
(cd apps/desktop && pnpm run prepare:dsh)

echo "==> 9/9 electron-builder 产出 Linux 可运行目录"
(cd apps/desktop && pnpm exec electron-builder \
  --config electron-builder.config.mjs \
  --linux "$EB_ARCH" --publish never --dir)

# electron-builder 的 --dir 在 artifacts 下产出 linux-unpacked/ 或 linux-arm64-unpacked/。
UNPACKED="$PATHS_artifacts/$UNPACKED_NAME"
if [ ! -d "$UNPACKED" ]; then
  echo "$UNPACKED_NAME 未产出（期望 $UNPACKED）；electron-builder 的目录名可能已变" >&2
  exit 1
fi

STAGE=apps/linyaps/desktop-linglong/stage-$LL_ARCH
rm -rf "$STAGE"
mkdir -p "$STAGE"
cp -a "$UNPACKED/." "$STAGE/"

echo "==> 暂存完成: $STAGE"

# 「关于」窗口显示的分发包版本由构建写进产物：应用运行时读不到 linglong.yaml。
sh apps/linyaps/desktop-linglong/write-package-version.sh "$LL_ARCH"
du -sh "$STAGE"
