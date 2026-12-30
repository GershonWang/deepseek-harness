#!/bin/bash
# 玲珑容器内的组装脚本：由 linglong.yaml 的 build 段调用，把 prepare-offline.sh 暂存的
# Electron 发行目录装入 /opt/apps/com.deepseek.dsh-desktop/files，并补齐随包工具链。
#
# 为什么单独成文件：build 段原先在 build 与 builder_ui.script.build 两处各写一份，已经
# 出现漂移（builder_ui 少了进程名图标副本）。容器内只能看到仓库挂载 /project，两处都
# 调用这里的同一份脚本，才不会再次各改各的。
#
# 用法: linglong-build.sh <x86_64|arm64>
#   x86_64: 工具链由 linglong.yaml 的 buildext.apt.depends 在 build 段之后合并；
#   arm64:  构建容器仍是 x86_64，depends 装进去的会是 x86_64 包，因此改为在此处从同一
#           仓库下载 arm64 deb 解包到 $PREFIX，路径布局与玲珑的 /usr → $PREFIX 合并一致。
set -e

ARCH=${1:?usage: linglong-build.sh <x86_64|arm64>}
case "$ARCH" in
  x86_64)
    LIBDIR=x86_64-linux-gnu
    PKG_SUFFIX=
    ;;
  arm64)
    LIBDIR=aarch64-linux-gnu
    PKG_SUFFIX=:arm64
    ;;
  *)
    echo "unsupported arch: $ARCH" >&2
    exit 2
    ;;
esac

STAGE=/project/apps/linyaps/desktop-linglong/stage-$ARCH
if [ ! -d "$STAGE" ]; then
  echo "stage 缺失：先在仓库根运行 sh apps/linyaps/desktop-linglong/prepare-offline.sh" >&2
  exit 1
fi

# arm64：从同一仓库取 arm64 deb 并按 /usr → $PREFIX 的合并布局解包（清单与
# verify-merged-deps.sh 共用 arm64-tool-packages.txt）。x86_64 交给 buildext.apt.depends。
if [ "$ARCH" = arm64 ]; then
  dpkg --add-architecture arm64
  apt-get update
  TOOLS_TMP=$(mktemp -d)
  TOOL_PKGS=""
  while IFS= read -r pkg || [ -n "$pkg" ]; do
    case "$pkg" in ''|'#'*) continue ;; esac
    case "$pkg" in
      *@all) TOOL_PKGS="$TOOL_PKGS ${pkg%@all}" ;;
      *) TOOL_PKGS="$TOOL_PKGS $pkg:arm64" ;;
    esac
  done < /project/apps/linyaps/desktop-linglong/arm64-tool-packages.txt
  if [ -z "$TOOL_PKGS" ]; then
    echo "arm64-tool-packages.txt 为空，无法安装随包工具链" >&2
    exit 1
  fi
  ( cd "$TOOLS_TMP" && apt-get download $TOOL_PKGS ) \
    || { echo "arm64 工具链 apt-get download 失败" >&2; exit 1; }
  mkdir -p "$TOOLS_TMP/x"
  for deb in "$TOOLS_TMP"/*.deb; do
    [ -f "$deb" ] || { echo "arm64 工具链未下载到 deb" >&2; exit 1; }
    dpkg-deb -x "$deb" "$TOOLS_TMP/x"
  done
  mkdir -p ${PREFIX}/bin ${PREFIX}/lib/${LIBDIR} ${PREFIX}/lib ${PREFIX}/share
  cp -a "$TOOLS_TMP/x/usr/bin/." ${PREFIX}/bin/
  if [ -d "$TOOLS_TMP/x/usr/lib/${LIBDIR}" ]; then
    cp -a "$TOOLS_TMP/x/usr/lib/${LIBDIR}/." ${PREFIX}/lib/${LIBDIR}/
  fi
  if [ -d "$TOOLS_TMP/x/usr/lib/git-core" ]; then
    cp -a "$TOOLS_TMP/x/usr/lib/git-core" ${PREFIX}/lib/
  fi
  if [ -d "$TOOLS_TMP/x/usr/share/git-core" ]; then
    cp -a "$TOOLS_TMP/x/usr/share/git-core" ${PREFIX}/share/
  fi
  rm -rf "$TOOLS_TMP"
fi

mkdir -p ${PREFIX}/bin ${PREFIX}/electron
cp -a "$STAGE/." ${PREFIX}/electron/

# 主程序名由 electron-builder 的 executableName/productName 决定（上游改过两次：
# @deepseek-aidsh-desktop → deepseek-harness），因此不在这里硬编码。Electron 发行
# 目录顶层的可执行文件因此只有三类：主程序、需要 setuid（玲珑禁止提权）的
# chrome-sandbox、只做崩溃转储的 chrome_crashpad_handler，其余是共享库与数据文件。
#
# 排除这三类后必须恰好剩一个候选：0.2.2.5 就是因为漏排 crashpad handler、又「扫到
# 第一个就 break」，把启动包装指到了 chrome_crashpad_handler 上，实测启动直接报
# unrecognized option '--no-sandbox' 退出。多候选同样说明布局已变，直接失败而不是
# 静默挑一个。
MAIN_EXE=
for candidate in "$STAGE"/*; do
  [ -f "$candidate" ] || continue
  [ -x "$candidate" ] || continue
  case "$candidate" in
    */chrome-sandbox|*/chrome_crashpad_handler|*.so|*.so.*) continue ;;
  esac
  if [ -n "$MAIN_EXE" ]; then
    echo "暂存目录顶层有多个候选主程序：$MAIN_EXE 与 $(basename "$candidate")；Electron 布局已变，请核对" >&2
    exit 1
  fi
  MAIN_EXE=$(basename "$candidate")
done
if [ -z "$MAIN_EXE" ]; then
  echo "未在暂存目录找到 Electron 主程序" >&2
  exit 1
fi
echo "Electron 主程序: $MAIN_EXE"

# 启动包装：玲珑容器内 SUID 不可用，Chromium 沙箱无法工作，必须 --no-sandbox
# （玲珑化的 Electron 应用通行做法）。用绝对路径解析自身，避免依赖调用方 cwd。
printf '%s\n' \
  '#!/bin/sh' \
  'SELF=$(readlink -f "$0" 2>/dev/null || echo "$0")' \
  'DIR=$(dirname "$SELF")' \
  "exec \"\$DIR/../electron/$MAIN_EXE\" --no-sandbox \"\$@\"" \
  > ${PREFIX}/bin/dsh-desktop
chmod +x ${PREFIX}/bin/dsh-desktop

# CLI 包装：桌面应用内的 dsh 命令。$PREFIX/bin 在容器 PATH 首位，因此托盘
# 「终端」与应用内的终端都能直接执行它；CLI 复用随包的 Electron 运行时
# （ELECTRON_RUN_AS_NODE 以纯 Node 方式运行，不创建窗口），不要求宿主另装
# Node，也不需要 electron-builder 产出的 MacOS 专用 cli/bin/dsh 脚本。
printf '%s\n' \
  '#!/bin/sh' \
  'SELF=$(readlink -f "$0" 2>/dev/null || echo "$0")' \
  'DIR=$(dirname "$SELF")' \
  'RES="$DIR/../electron/resources"' \
  "ELECTRON_RUN_AS_NODE=1 exec \"\$DIR/../electron/$MAIN_EXE\" --expose-internals \"\$RES/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js\" \"\$@\"" \
  > ${PREFIX}/bin/dsh
chmod +x ${PREFIX}/bin/dsh

for s in 16 22 24 32 48 64 128 256 512; do
  install -Dm644 /project/apps/linyaps/desktop-linglong/icons/hicolor/${s}x${s}/apps/dsh-desktop.png \
    ${PREFIX}/share/icons/hicolor/${s}x${s}/apps/dsh-desktop.png
  # 任务管理器按进程名（deepseek-harness）查图标，同名副本避免显示默认图标。
  install -Dm644 /project/apps/linyaps/desktop-linglong/icons/hicolor/${s}x${s}/apps/dsh-desktop.png \
    ${PREFIX}/share/icons/hicolor/${s}x${s}/apps/deepseek-harness.png
done

install -Dm644 /project/apps/linyaps/desktop-linglong/com.deepseek.dsh-desktop.desktop \
  ${PREFIX}/share/applications/com.deepseek.dsh-desktop.desktop

# git 的 init 模板（hooks/*.sample、description、info/exclude）：随包的 git 按
# 编译期路径 /usr/share/git-core/templates 去找，容器里没有，于是每次 init 都打
# 「templates not found」告警，新仓库也没有示例钩子。
#
# 从 .deb 里自行解出而不是复制构建容器的 /usr：apt 装进来的实体在 /usr 下，而
# /usr 不随 layer 导出，复制过去要么拿不到、要么拿到字符设备（薄壳版 AUDIT N19
# 记录过同一现象）。apt-get download + dpkg-deb -x 得到的是普通文件，两条路都绕开。
# git 已在 buildext.apt.depends 里，此处只取它的数据文件。
# 基础镜像自带的 apt 索引为空，直接 download 会报「Unable to locate package」，
# 先刷新索引再取 .deb。
apt-get update
GIT_TMP=$(mktemp -d)
( cd "$GIT_TMP" && apt-get download "git${PKG_SUFFIX}" ) \
  || { echo "git templates: apt-get download git${PKG_SUFFIX} 失败" >&2; exit 1; }
set -- "$GIT_TMP"/git_*.deb
[ "$#" -eq 1 ] && [ -f "$1" ] || { echo "git templates: .deb 未唯一命中（$# 个：$*）" >&2; exit 1; }
dpkg-deb -x "$1" "$GIT_TMP/x"
GIT_TEMPLATES="$GIT_TMP/x/usr/share/git-core/templates"
[ -d "$GIT_TEMPLATES" ] || { echo "git templates: 解包后没有 $GIT_TEMPLATES（包布局变化？）" >&2; exit 1; }
mkdir -p ${PREFIX}/share/git-core
cp -a "$GIT_TEMPLATES" ${PREFIX}/share/git-core/
echo "git templates: 交付 $(find ${PREFIX}/share/git-core/templates -type f | wc -l) 个文件"

# at-spi2-core：Linux 可访问性总线（org.a11y.Bus）随包自带。宿主与玲珑基础镜像
# 都可能没有 at-spi2-core，而 Cua Driver 需要它才能暴露可访问性树。宿主的
# D-Bus 不会读取容器内的 /usr service 文件，因此由 Electron 主进程在启动时
# 用这里的启动器自行拉起总线并占用 org.a11y.Bus。
#
# 上游启动器把配置路径写死为 /usr/share/defaults/at-spi2/accessibility.conf 与
# /etc/at-spi2/accessibility.conf；容器 /usr、/etc 均不可写。这里只把两个路径
# 字符串原位替换为相对配置名与一个不存在的路径（等长替换、补 NUL），运行时由
# 主进程把 cwd 设为自生成的配置目录，dbus-daemon 按相对路径读取配置。替换失败
# 直接构建失败，避免交付一个启动必败的启动器。
ATSPI_TMP=$(mktemp -d)
( cd "$ATSPI_TMP" && apt-get download "at-spi2-core${PKG_SUFFIX}" ) \
  || { echo "at-spi2-core: apt-get download at-spi2-core${PKG_SUFFIX} 失败" >&2; exit 1; }
set -- "$ATSPI_TMP"/at-spi2-core_*.deb
[ "$#" -eq 1 ] && [ -f "$1" ] || { echo "at-spi2-core: .deb 未唯一命中（$# 个：$*）" >&2; exit 1; }
dpkg-deb -x "$1" "$ATSPI_TMP/x"
ATSPI_SRC="$ATSPI_TMP/x/usr"
ATSPI_DST=${PREFIX}/share/dsh-atspi
[ -x "$ATSPI_SRC/libexec/at-spi-bus-launcher" ] || { echo "at-spi2-core: 解包后没有 at-spi-bus-launcher（包布局变化？）" >&2; exit 1; }
[ -x "$ATSPI_SRC/libexec/at-spi2-registryd" ] || { echo "at-spi2-core: 解包后没有 at-spi2-registryd（包布局变化？）" >&2; exit 1; }
[ -f "$ATSPI_SRC/share/defaults/at-spi2/accessibility.conf" ] || { echo "at-spi2-core: 解包后没有 accessibility.conf（包布局变化？）" >&2; exit 1; }
[ -f "$ATSPI_SRC/share/doc/at-spi2-core/copyright" ] || { echo "at-spi2-core: 解包后没有 copyright（包布局变化？）" >&2; exit 1; }
mkdir -p "$ATSPI_DST"
cp "$ATSPI_SRC/libexec/at-spi-bus-launcher" "$ATSPI_DST/at-spi-bus-launcher"
cp "$ATSPI_SRC/libexec/at-spi2-registryd" "$ATSPI_DST/at-spi2-registryd"
cp "$ATSPI_SRC/share/defaults/at-spi2/accessibility.conf" "$ATSPI_DST/accessibility.conf"
cp "$ATSPI_SRC/share/doc/at-spi2-core/copyright" "$ATSPI_DST/LICENSE.at-spi2-core"
chmod +x "$ATSPI_DST/at-spi-bus-launcher" "$ATSPI_DST/at-spi2-registryd"
python3 - "$ATSPI_DST/at-spi-bus-launcher" <<'PYATSPI'
import sys

path = sys.argv[1]
with open(path, "rb") as source:
    data = source.read()


def replace_constant(old: bytes, new: bytes) -> None:
    global data
    if old not in data:
        raise SystemExit(f"at-spi2-core: launcher 缺少期望字符串 {old!r}（at-spi2-core 版本变化？）")
    if len(new) > len(old):
        raise SystemExit("at-spi2-core: launcher 替换字符串不能变长")
    data = data.replace(old, new + b"\0" * (len(old) - len(new)))


replace_constant(
    b"--config-file=/usr/share/defaults/at-spi2/accessibility.conf",
    b"--config-file=atspi-accessibility.conf",
)
# 若容器 /etc 恰好存在该文件，上游会优先走 /etc 分支并引用 /usr 下的 registryd；
# 替换成不存在的路径，强制走随包的相对配置。
replace_constant(b"/etc/at-spi2/accessibility.conf", b"/nonexistent/atspi.conf")

with open(path, "wb") as target:
    target.write(data)
PYATSPI
echo "at-spi2-core: 已随包交付可访问性总线组件（$(du -sh "$ATSPI_DST" | cut -f1)）"
