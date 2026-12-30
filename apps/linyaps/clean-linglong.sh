#!/bin/sh
# linyaps 玲珑包的聚合清理入口。
#
# 与 build-linglong.sh 同理：清理逻辑住在模块自己的 clean-linglong.sh 里
# （含 --deep/--nuclear 分级），本脚本只做版本名到模块路径的映射与转发。
#
# 用法: 在仓库根运行
#   sh apps/linyaps/clean-linglong.sh [版本] [模块脚本参数]
# 版本:
#   official  玲珑官方客户端版（Electron）
# 也接受模块目录名 desktop-linglong；省略时默认 official。
# 参数原样透传给模块脚本（如 --deep / --nuclear）。
set -eu
cd "$(dirname "$0")/../.." # 仓库根

case "${1:-}" in
  official | desktop-linglong)
    shift
    ;;
  "" | --*)
    ;;
  *)
    echo "用法: sh apps/linyaps/clean-linglong.sh [official] [模块脚本参数]" >&2
    exit 2
    ;;
esac

exec sh apps/linyaps/desktop-linglong/clean-linglong.sh "$@"
