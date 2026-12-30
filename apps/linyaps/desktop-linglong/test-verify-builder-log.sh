#!/bin/sh
# verify-builder-log.sh 的通过/失败路径。
# 用法: sh apps/linyaps/desktop-linglong/test-verify-builder-log.sh
set -eu

ROOT=$(cd "$(dirname "$0")/../../.." && pwd)   # 仓库根
VERIFY="$ROOT/apps/linyaps/desktop-linglong/verify-builder-log.sh"
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

# 通过路径：正常构建日志（含 [Install Files]/[Commit Contents] 等正常行）
cat > "$TMP/ok.log" <<'OKLOG'
[Build] start
[Install Files] copying files
[Commit Contents] done
[Runtime Check] pass
OKLOG
if out=$("$VERIFY" "$TMP/ok.log" 2>&1); then
  echo "PASS: 正常日志应通过"
else
  echo "FAIL: 正常日志未通过" >&2; echo "$out" >&2; exit 1
fi

# 失败路径：任何 'failed to copy' 都必须非零退出并指明位置
cat > "$TMP/bad.log" <<'BADLOG'
[Build] start
failed to copy /home/u/proj/linglong/overlay/prepare_base/upperdir/usr/lib/x86_64-linux-gnu/libgtk-3.so.0 to /home/u/proj/linglong/output/_build/lib/x86_64-linux-gnu/libgtk-3.so.0: 无效的参数
[Install Files] copying files
[Commit Contents] done
BADLOG
set +e
out=$("$VERIFY" "$TMP/bad.log" 2>&1)
status=$?
set -e
if [ "$status" -eq 0 ]; then
  echo "FAIL: 'failed to copy' 应失败" >&2; exit 1
fi
for needle in "failed to copy" "libgtk-3.so.0"; do
  case "$out" in
    *"$needle"*) ;;
    *) echo "FAIL: 失败输出缺少「$needle」" >&2; echo "$out" >&2; exit 1 ;;
  esac
done
echo "PASS: 'failed to copy' 非零退出并指明位置"
