#!/bin/sh
# 校验随包依赖是否真的进了玲珑合并产物树，并确认产物里的 ELF 全部是目标架构。
#
# 为什么需要它：x86_64 的依赖由 buildext.apt.depends 在 build 段之后（preCommit 的
# 合并阶段）才安装并合进 $PREFIX，日志看不到落点；arm64 的依赖由 linglong-build.sh
# 在 build 段按 :arm64 下载并解包（容器是 x86_64，depends 会装错架构）。两条路径都
# 只能在这棵合并产物树上回答「依赖是否真的进了包、架构是否正确」。
#
# 用法: verify-merged-deps.sh <merged-prefix> [x86_64|arm64]（缺省 x86_64）
#
# 依赖清单只有 buildext.apt 一处来源，这里一律用 path: 直接断言产物内实体存在，
# 理由写在规则表每一行的注释里。
#
# 校验项（任一不满足即非零退出）：
#   1. 产物树里不得出现字符设备，也不得残留 *.dpkg-new——「写入未落盘」在产物侧的判据；
#   2. buildext.apt 里声明的每个包都必须在下面的规则表里被认领，认领方式三选一：
#        path:<rel>      断言产物内该实体存在且是普通文件
#        present:<rel>   断言产物内该路径存在（文件、目录或符号链接均可）
#        base:<理由>     由基础运行时 org.deepin.base 提供，按设计不进 $PREFIX
#      未认领即失败：新增依赖不允许静默地无人校验。
#   3. 库搜索路径上不得有断链符号链接——动态链接器会静默跳过整块依赖它的库。
#
# 用法: verify-merged-deps.sh <merged-prefix>   e.g. linglong/output/binary/files
set -eu

PREFIX=${1:?usage: verify-merged-deps.sh <merged-prefix> [x86_64|arm64]}
ARCH=${2:-x86_64}
case "$ARCH" in
  x86_64) LIBDIR=x86_64-linux-gnu ;;
  arm64) LIBDIR=aarch64-linux-gnu ;;
  *) echo "verify-merged-deps: 不支持的架构 $ARCH" >&2; exit 2 ;;
esac
YAML=$(dirname "$0")/linglong.yaml
ARM64_PACKAGES=$(dirname "$0")/arm64-tool-packages.txt
DEPS=$(mktemp)
RULES=$(mktemp)
trap 'rm -f "$DEPS" "$RULES"' EXIT

# 规则表：包名|认领方式。每一行都对应产物里的一个真实落点，不是按包名猜的：
# 基础镜像已有的包不会进 $PREFIX（buildext 只合并"新装差异"），这类只能标 base。
cat > "$RULES" <<'EOF'
# --- Chromium 运行库：基础层已提供，合并不产生新文件 ---
libgtk-3-0|base:基础层已提供 libgtk-3.so.0
libnss3|base:基础层已提供 libnss3.so
libgbm1|base:基础层已提供 libgbm.so.1
libasound2|base:基础层已提供 libasound.so.2
libatk-bridge2.0-0|base:基础层已提供 libatk-bridge-2.0.so.0
libatspi2.0-0|base:基础层已提供 libatspi.so.0
libcups2|base:基础层已提供 libcups.so.2
libxkbcommon0|base:基础层已提供 libxkbcommon.so.0
libxcomposite1|base:基础层已提供 libXcomposite.so.1
libxdamage1|base:基础层已提供 libXdamage.so.1
libxrandr2|base:基础层已提供 libXrandr.so.2
libdrm2|base:基础层已提供 libdrm.so.2
libpango-1.0-0|base:基础层已提供 libpango-1.0.so.0
libcairo2|base:基础层已提供 libcairo.so.2
libxshmfence1|base:基础层已提供 libxshmfence.so.1
# --- 通用工具链：合并在 build 段之后写入 $PREFIX/bin ---
git|path:bin/git
git-lfs|path:bin/git-lfs
wget|path:bin/wget
jq|path:bin/jq
xxd|path:bin/xxd
zip|path:bin/zip
xdg-utils|path:bin/xdg-open
wl-clipboard|path:bin/wl-paste
# jq 的共享库（apt 传递依赖，x86_64 与 arm64 都在 lib/<triplet> 下）。
libjq1|path:lib/@LIBDIR@/libjq.so.1
libonig5|path:lib/@LIBDIR@/libonig.so.5
# 基础层已带 python3 / curl / unzip。
python3|base:基础层已提供
curl|base:基础层已提供
unzip|base:基础层已提供
# 证书落在 /etc 而非 $PREFIX；git/https/python 的校验链由基础层提供。
ca-certificates|base:基础层已提供 /etc/ssl/certs/ca-certificates.crt
EOF

# 依赖清单：buildext.apt 的 build_depends 与 depends 两段一并读（去重、剥注释）。
if [ "$ARCH" = x86_64 ]; then
  awk '
    /^[a-zA-Z0-9_-]+:/ { in_bx = ($1 == "buildext:") ? 1 : 0; in_apt = 0; next }
    in_bx && /^  apt:/ { in_apt = 1; next }
    in_bx && in_apt && /^      - / {
      sub(/^      - /, ""); sub(/[[:space:]]*#.*$/, "");
      if ($0 != "" && !seen[$0]++) print
    }
  ' "$YAML" > "$DEPS"
  DEPS_SOURCE=$YAML
else
  if [ ! -f "$ARM64_PACKAGES" ]; then
    echo "verify-merged-deps: 找不到 arm64 工具清单 $ARM64_PACKAGES" >&2
    exit 1
  fi
  grep -v '^[[:space:]]*#' "$ARM64_PACKAGES" | grep -v '^[[:space:]]*$' | sed -e 's/[[:space:]]*$//' -e 's/@all$//' > "$DEPS"
  DEPS_SOURCE=$ARM64_PACKAGES
fi

if [ ! -s "$DEPS" ]; then
  echo "verify-merged-deps: 未能从 $DEPS_SOURCE 解析出依赖（清单结构变了？）" >&2
  exit 1
fi

fail=0

# --- 1. 结构性损坏：字符设备与 dpkg 中间态残留 ---
chardev=$(find "$PREFIX" -type c 2>/dev/null | head -5 || true)
if [ -n "$chardev" ]; then
  echo "FAIL 产物树里存在字符设备（写入未落盘被复制进包）：" >&2
  printf '%s\n' "$chardev" | sed 's/^/       /' >&2
  fail=1
fi
residue=$(find "$PREFIX" -name '*.dpkg-new' 2>/dev/null | head -5 || true)
if [ -n "$residue" ]; then
  echo "FAIL 产物树里残留 dpkg 中间态文件：" >&2
  printf '%s\n' "$residue" | sed 's/^/       /' >&2
  fail=1
fi

# --- 1b. ELF 架构一致性：产物里的可执行文件必须全部是目标架构 ---
if python3 - "$PREFIX" "$ARCH" <<'PYELF'
import os
import sys

root, arch = sys.argv[1], sys.argv[2]
expected = {'x86_64': 62, 'arm64': 183}[arch]
# node-pty 等包会把所有平台的预编译二进制放在 prebuilds/<os>-<arch>/ 下，运行时只加载
# 目标平台目录；其它平台目录里的 ELF 不属于「宿主架构混入」，这里跳过。
platform_arch = {'x86_64': 'linux-x64', 'arm64': 'linux-arm64'}[arch]
bad = []
for dirpath, _dirnames, filenames in os.walk(root):
    for name in filenames:
        path = os.path.join(dirpath, name)
        parts = os.path.relpath(path, root).split(os.sep)
        if 'prebuilds' in parts:
            index = parts.index('prebuilds')
            if index + 1 < len(parts) and parts[index + 1] != platform_arch:
                continue
        try:
            if os.path.islink(path) or not os.path.isfile(path):
                continue
            with open(path, 'rb') as handle:
                head = handle.read(20)
        except OSError:
            continue
        if len(head) < 20 or head[:4] != b'\x7fELF' or head[4] != 2 or head[5] != 1:
            continue
        machine = int.from_bytes(head[18:20], 'little')
        if machine != expected:
            bad.append((os.path.relpath(path, root), machine))
if bad:
    print(f'FAIL 产物树中有 {len(bad)} 个 ELF 与目标架构 {arch} 不一致（宿主架构二进制混入？）：', file=sys.stderr)
    for rel, machine in bad[:5]:
        print(f'     {rel} (e_machine={machine})', file=sys.stderr)
    sys.exit(1)
PYELF
then
  echo "OK   ELF 架构全部为 $ARCH"
else
  fail=1
fi

# --- 2. 库搜索路径上的断链符号链接 ---
# depends 合并会原样保留符号链接，而 Debian 的 alternatives 顶层链接指向
# /etc/alternatives 这个绝对路径，该目录由基础层提供、不进 $PREFIX，链接即断。
# 后果不是链接报错，而是依赖它的动态库加载失败、使用方被整块跳过。
# 检查范围有意限定在 lib/<triplet>：只有这里的断链会被动态链接器遇到，
# 全树扫描必然误报「按设计就断」的链接（aspell 词典指向宿主挂载点等）。
dangling=$(find "$PREFIX/lib/$LIBDIR" -maxdepth 1 -type l ! -exec test -e {} \; -print 2>/dev/null | head -5 || true)
if [ -n "$dangling" ]; then
  echo "FAIL 库搜索路径上存在断链符号链接（dynamic linker 会静默跳过其依赖方）：" >&2
  printf '%s\n' "$dangling" | sed 's/^/       /' >&2
  fail=1
fi

# --- 2b. git 的 init 模板必须进了产物树 ---
# build 段从 .deb 解出并复制；模板缺失不会让任何命令失败，只会让每次 init 打一条
# 告警、并给新仓库少一套示例钩子——正是那种「装得上但静默降级」的缺陷。
if [ -d "$PREFIX/share/git-core" ]; then
  if [ ! -f "$PREFIX/share/git-core/templates/description" ]; then
    echo "FAIL git templates: $PREFIX/share/git-core/templates 缺少 description" >&2
    fail=1
  else
    echo "OK   git templates (share/git-core/templates)"
  fi
else
  echo "WARN git templates: 产物内没有 share/git-core（非玲珑打包场景？）"
fi

# --- 2c. 随包 at-spi2-core 可访问性总线组件 ---
# 组件由 build 段从 apt 下载并放入 $PREFIX/share/dsh-atspi；启动器内的两个
# 配置路径必须已被原位替换，否则运行时会去读容器里不存在的 /usr 配置。
ATSPI_DIR="$PREFIX/share/dsh-atspi"
for entry in at-spi-bus-launcher at-spi2-registryd accessibility.conf LICENSE.at-spi2-core; do
  if [ ! -f "$ATSPI_DIR/$entry" ]; then
    echo "FAIL at-spi: 产物树缺少 share/dsh-atspi/$entry" >&2
    fail=1
  fi
done
if [ -f "$ATSPI_DIR/at-spi-bus-launcher" ]; then
  if [ ! -x "$ATSPI_DIR/at-spi-bus-launcher" ] || [ ! -x "$ATSPI_DIR/at-spi2-registryd" ]; then
    echo "FAIL at-spi: at-spi-bus-launcher / at-spi2-registryd 缺少可执行位" >&2
    fail=1
  elif ! grep -aq -- '--config-file=atspi-accessibility.conf' "$ATSPI_DIR/at-spi-bus-launcher"; then
    echo "FAIL at-spi: at-spi-bus-launcher 未按预期改写配置路径" >&2
    fail=1
  elif grep -aq -- '--config-file=/usr/share/defaults/at-spi2/accessibility.conf' "$ATSPI_DIR/at-spi-bus-launcher" \
    || grep -aq -- '--config-file=/etc/at-spi2/accessibility.conf' "$ATSPI_DIR/at-spi-bus-launcher"; then
    echo "FAIL at-spi: at-spi-bus-launcher 仍含原 /usr 或 /etc 配置路径" >&2
    fail=1
  else
    echo "OK   at-spi (share/dsh-atspi)"
  fi
fi

# --- 3. 逐个 depends 包套用认领规则 ---
while IFS= read -r pkg; do
  rule=$(awk -F'|' -v p="$pkg" '$1 == p { print $2; exit }' "$RULES")
  if [ -z "$rule" ]; then
    echo "FAIL $pkg: 未在 verify-merged-deps.sh 的规则表里认领——新增依赖需要一条可核对的落点断言" >&2
    fail=1
    continue
  fi
  kind=${rule%%:*}
  arg=$(printf '%s' "${rule#*:}" | sed "s/@LIBDIR@/$LIBDIR/g")
  case "$kind" in
    path)
      if [ -f "$PREFIX/$arg" ]; then
        echo "OK   $pkg ($arg)"
      else
        echo "FAIL $pkg: 产物树缺少 $arg" >&2
        fail=1
      fi
      ;;
    present)
      if [ -e "$PREFIX/$arg" ] || [ -L "$PREFIX/$arg" ]; then
        echo "OK   $pkg ($arg)"
      else
        echo "FAIL $pkg: 产物树缺少 $arg" >&2
        fail=1
      fi
      ;;
    base)
      echo "OK   $pkg (基础层提供：$arg)"
      ;;
    *)
      echo "FAIL $pkg: 规则表里的认领方式「$kind」无法识别" >&2
      fail=1
      ;;
  esac
done < "$DEPS"

if [ "$fail" -ne 0 ]; then
  echo "verify-merged-deps: 依赖未按声明交付到产物树。" >&2
  exit 1
fi

echo "verify-merged-deps: 依赖在产物树中均有落点"
exit 0
