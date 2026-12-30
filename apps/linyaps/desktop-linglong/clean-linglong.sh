#!/bin/sh
# 清除 desktop-linglong 的构建缓存与中间产物，确保下一次构建从干净状态开始。
#
# 三级清理策略：
#   普通清理（默认）— 玲珑构建产物 + 通用构建缓存，不含 node_modules，几秒搞定
#   深度清理（--deep）— 以上全部 + 所有 node_modules + 依赖缓存，较慢
#   彻底清理（--nuclear）— 深度清理 + 清除 pnpm store 孤立包，最慢
#
# 用法: 在仓库根运行
#   sh apps/linyaps/desktop-linglong/clean-linglong.sh            # 普通清理（默认）
#   sh apps/linyaps/desktop-linglong/clean-linglong.sh --deep     # 深度清理（依赖 + 构建）
#   sh apps/linyaps/desktop-linglong/clean-linglong.sh --nuclear  # 彻底清理（最极端）
#
# 注意: 不会删除源码、pnpm-lock.yaml、package.json 等版本控制文件。
set -eu
cd "$(dirname "$0")/../../.." # 仓库根

DEEP=false
NUCLEAR=false
if [ "${1:-}" = "--deep" ]; then
  DEEP=true
elif [ "${1:-}" = "--nuclear" ]; then
  DEEP=true
  NUCLEAR=true
fi

# 本模块目录：stage（prepare-offline 的宿主暂存）与玲珑源码目录都在这里。
APP_DIR=apps/linyaps/desktop-linglong
# 玲珑源码目录：源码树内唯一可清理项是 prepare-offline.sh 的宿主暂存 stage*/。
LL_SRC="$APP_DIR"
# ll-builder 构建工作区：ll-builder 以仓库根为基准创建 linglong/{output,cache,overlay}，
# 并在每次构建时重写 entry.sh/buildext.sh/depends.yaml。与 .gitignore 的 /linglong/ 一致。
LL_WORK=linglong
# 在 linglong.yaml 所在目录内直接执行 ll-builder 时的嵌套变体：路径不同、内容同源，
# 一并清理（.gitignore 已为该路径预留忽略规则）。
LL_WORK_NESTED="$LL_SRC/linglong"

if [ "$NUCLEAR" = true ]; then
  echo "==> 彻底清理（含依赖 + 构建 + pnpm store，最慢）"
elif [ "$DEEP" = true ]; then
  echo "==> 深度清理（含依赖 + 编译产物，较慢）"
else
  echo "==> 普通清理（构建产物 + 缓存，几秒搞定）"
fi

# ====================================================================
# 普通清理（默认）
# ====================================================================

# 1. 玲珑构建产物
#    - stage*/: prepare-offline.sh 的宿主构建暂存（Electron 与主运行时，约 1.1 GB）。
#      上游升级后旧产物会导致难以定位的问题，必须与共享的层缓存同时清。
#    - $LL_WORK/: ll-builder 工作区，含 output/（layers 与 binary 组装树、.uab 源）、
#      cache/（层缓存）、overlay/（基础层 overlay）。层缓存与基础 overlay 正是
#      「上游升级后旧闭包」的载体，必须与 stage 同时清。
#    - $LL_WORK_NESTED/: 上一项的路径变体，见常量处说明。
for target in "$LL_WORK" "$LL_WORK_NESTED"; do
  if [ -d "$target" ]; then
    echo "  - $target/"
    # overlayfs 挂载期间会把 workdir 置为 0000，ll-builder 异常退出后卸载会
    # 留下无法遍历的残渣；不补回属主权限，rm 会在中途失败并因 set -e 中断
    # 后续全部清理。目标均为属主自己的构建产物，chmod 失败即交由 rm 报错。
    chmod -R u+rwX "$target" 2>/dev/null || true
    rm -rf "$target"
  fi
done
# stage 按架构分目录（stage/、stage-arm64/ 等），统一按前缀清理。
stage_count=0
for target in "$LL_SRC"/stage "$LL_SRC"/stage-*; do
  if [ -d "$target" ]; then
    stage_count=$((stage_count + 1))
    chmod -R u+rwX "$target" 2>/dev/null || true
    rm -rf "$target"
  fi
done
if [ "$stage_count" -gt 0 ]; then
  echo "  - $LL_SRC/stage* (共 $stage_count 个宿主暂存目录)"
fi

# 2. 仓库根的 .uab 导出产物（build-linglong.sh 会导出到这里）
uab_count=$(find . -maxdepth 1 -name "*.uab" -type f 2>/dev/null | wc -l)
if [ "$uab_count" -gt 0 ]; then
  echo "  - *.uab (共 $uab_count 个)"
  rm -f ./*.uab
fi

# 3. 通用构建产物 — 重建代价低，不含 node_modules 不影响依赖

# 3a. lib/ 编译产物
lib_count=0
for d in lib packages/*/*/lib apps/*/lib vendor/*/lib native/landlock-run/packages/entry/lib; do
  if [ -d "$d" ]; then
    lib_count=$((lib_count + 1))
    rm -rf "$d"
  fi
done
if [ "$lib_count" -gt 0 ]; then
  echo "  - lib/ (共 $lib_count 个编译产物目录)"
fi

# 3b. types/ 类型声明
types_count=0
for d in packages/*/*/types; do
  if [ -d "$d" ]; then
    types_count=$((types_count + 1))
    rm -rf "$d"
  fi
done
if [ "$types_count" -gt 0 ]; then
  echo "  - types/ (共 $types_count 个包的类型声明)"
fi

# 3c. dist/ Web 前端构建
for d in apps/*/dist; do
  if [ -d "$d" ]; then
    echo "  - $d/"
    rm -rf "$d"
  fi
done

# 3d. .dsh-build/ 客户端构建元数据
if [ -d ".dsh-build" ]; then
  echo "  - .dsh-build/"
  rm -rf .dsh-build
fi

# 3e. .typecheck/ 类型检查缓存
if [ -d ".typecheck" ]; then
  echo "  - .typecheck/"
  rm -rf .typecheck
fi

# 3f. *.tsbuildinfo 增量编译缓存
tsbuildinfo_count=0
for f in *.tsbuildinfo; do
  if [ -f "$f" ]; then
    tsbuildinfo_count=$((tsbuildinfo_count + 1))
    rm -f "$f"
  fi
done
if [ "$tsbuildinfo_count" -gt 0 ]; then
  echo "  - *.tsbuildinfo (共 $tsbuildinfo_count 个增量编译缓存)"
fi

# ====================================================================
# 深度清理（--deep 或 --nuclear）
# ====================================================================

if [ "$DEEP" = true ]; then

  # 4. 根 node_modules — 全部依赖（最深的重置，之后需要 pnpm install）
  if [ -d "node_modules" ]; then
    echo "  - node_modules/  (全部依赖，之后需 pnpm install)"
    rm -rf node_modules
  fi

  # 5. 所有子包的 node_modules
  sub_nm_count=0
  for d in packages/*/*/node_modules apps/*/node_modules vendor/*/node_modules native/*/node_modules website/node_modules python/*/node_modules; do
    if [ -d "$d" ]; then
      sub_nm_count=$((sub_nm_count + 1))
      rm -rf "$d"
    fi
  done
  if [ "$sub_nm_count" -gt 0 ]; then
    echo "  - 子包 node_modules/  (共 $sub_nm_count 个，之后需 pnpm install)"
  fi

  # 6. 工具缓存文件
  for f in .eslintcache .oxlintcache; do
    if [ -f "$f" ]; then
      echo "  - $f"
      rm -f "$f"
    fi
  done

  # 7. DSH home 残留 — 测试、或把仓库根当 DSH home 的源码运行，会在根留下
  #    profiles/<name>（profile 脚手架）、sessions/、backups/。它们的形状是
  #    用户数据目录而非构建产物（.gitignore 已标注为测试残留），因此只在
  #    --deep 这个显式重置档里清，普通清理不碰，避免误删会话数据。
  for d in profiles sessions backups; do
    if [ -d "$d" ]; then
      echo "  - $d/  (DSH home 残留)"
      rm -rf "$d"
    fi
  done

  echo ""
  echo "  提示: 深度清理后需要先执行 pnpm install，再构建。"
fi

# ====================================================================
# 彻底清理（--nuclear）
# ====================================================================

if [ "$NUCLEAR" = true ]; then
  echo ""
  echo "  正在清理 pnpm store 中的孤立包..."
  pnpm store prune 2>/dev/null && echo "  - pnpm store prune 完成" || echo "  - pnpm store prune 跳过（未安装或无孤立包）"
fi

echo ""
echo "==> 清理完成"
echo ""
if [ "$DEEP" = true ]; then
  echo "下一步:"
  echo "  1. pnpm install"
  echo "  2. sh apps/linyaps/build-linglong.sh official"
else
  echo "下一步: sh apps/linyaps/build-linglong.sh official"
fi
