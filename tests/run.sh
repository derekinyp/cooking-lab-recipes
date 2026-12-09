#!/bin/bash
# 依結束代碼判定：任一檢查非 0 就失敗。不要只掃輸出有沒有「失敗」二字。
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
status=0
run() {
  local name="$1"; shift
  echo "== $name"
  if "$@"; then
    echo "通過  $name（結束代碼 0）"
  else
    local c=$?
    echo "失敗  $name（結束代碼 $c）"
    status=1
  fi
}
run test_search.js          node tests/test_search.js
run test_public_text.py     python3 tests/test_public_text.py
run test_published_pages.py python3 tests/test_published_pages.py
run test_source_urls.py     python3 tests/test_source_urls.py
run test_tw_and_backfill.py python3 tests/test_tw_and_backfill.py
run test_kind_guard.py      python3 tests/test_kind_guard.py
run test_variant_note.py    python3 tests/test_variant_note.py
run test_filter_click.py    python3 tests/test_filter_click.py
run test_report_page.py     python3 tests/test_report_page.py
run test_ext_data.py        python3 tests/test_ext_data.py
run test_shopping.py        python3 tests/test_shopping.py
run test_fridge.py          python3 tests/test_fridge.py
run test_nav.py             python3 tests/test_nav.py
run test_weekly.py          python3 tests/test_weekly.py
run test_shopping_cards.py  python3 tests/test_shopping_cards.py
run test_also_like.py       python3 tests/test_also_like.py
if [ -f /workspace/cooking-system/pipeline/tools/lint_recipe.py ]; then
  run "lint_recipe.py --published" python3 /workspace/cooking-system/pipeline/tools/lint_recipe.py --published --site "$ROOT"
fi
if [ "$status" -ne 0 ]; then
  echo "測試未全部通過（結束代碼 $status）"
  exit "$status"
fi
echo "全部測試通過（結束代碼 0）"
exit 0
