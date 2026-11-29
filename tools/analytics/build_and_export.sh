#!/usr/bin/env bash
# 先建置網站，再額外匯出分析資料庫。
# 匯出失敗不會讓建置失敗（結束代碼仍以建置為準）。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"
python3 site/build_site.py "$@"
BUILD_RC=$?

VENV_PY="${ANALYTICS_PYTHON:-/workspace/cooking-system/analytics/.venv/bin/python}"
if [[ ! -x "$VENV_PY" ]]; then
  VENV_PY="${ANALYTICS_PYTHON:-python3}"
fi
set +e
"$VENV_PY" "$ROOT/tools/analytics/export_db.py"
EXPORT_RC=$?
set -e
if [[ "$EXPORT_RC" -ne 0 ]]; then
  echo "警告：分析資料庫匯出失敗（結束代碼 $EXPORT_RC），不影響網站建置。" >&2
fi
exit "$BUILD_RC"
