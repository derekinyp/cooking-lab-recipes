#!/bin/bash
# 依結束代碼判定：任一檢查非 0 就失敗。不要只掃輸出有沒有「失敗」二字。
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
status=0
# 箱子偶爾被主機整台凍結一兩分鐘，期間瀏覽器的 30 秒逾時照樣到期（2026-12-09 診斷，見 tests/gate_freeze.py）。
# 背景偵測凍結；某項測試失敗時，只有「失敗那段時間裡真的有凍結」才把那一項重跑一次（印出證據），沒有證據就照常判失敗。逾時與門檻都不動。
FREEZE_LOG="$(mktemp /tmp/gate_freeze.XXXXXX)"
python3 tests/gate_freeze.py watch "$FREEZE_LOG" &
WATCH_PID=$!
trap 'kill "$WATCH_PID" 2>/dev/null; rm -f "$FREEZE_LOG"' EXIT
# 凍結重跑的規則（秘書 2026-12-09 20:38 決定）：
#   1. 同一項最多重跑一次（每一次 run 只會重跑一次）。
#   2. 每次觸發都寫進持久的驗收紀錄：測試名、失敗時間、凍結起訖與秒數、重跑結果。
#   3. 同一次關卡裡凍結重跑觸發 2 次以上，這次關卡判失敗（非 0），並印出要回報秘書的訊息。
ACCEPT_LOG="${GATE_ACCEPT_LOG:-/workspace/cooking-system/plans/extensions/gate-acceptance-freeze.log}"
GATE_RUN_ID="$(date +%Y%m%d-%H%M%S)-$$"
FREEZE_RERUNS=0
accept() {  # $1 測試名 $2 失敗時間 $3 凍結證據 $4 重跑結果
  mkdir -p "$(dirname "$ACCEPT_LOG")"
  printf '%s\t關卡=%s\t測試=%s\t失敗時間=%s\t凍結=%s\t重跑結果=%s\n' "$(date '+%F %T')" "$GATE_RUN_ID" "$1" "$2" "$3" "$4" >> "$ACCEPT_LOG"
}
run() {
  local name="$1"; shift
  echo "== $name"
  local t0 t1 c ev
  t0=$(date +%s.%N)
  "$@"; c=$?
  t1=$(date +%s.%N)
  if [ "$c" -eq 0 ]; then
    echo "通過  $name（結束代碼 0）"
    return
  fi
  if ev=$(python3 tests/gate_freeze.py overlap "$FREEZE_LOG" "$t0" "$t1"); then
    FREEZE_RERUNS=$((FREEZE_RERUNS+1))
    fail_at=$(date -d "@${t1%.*}" '+%F %T')
    echo "偵測到箱子被凍結（$ev），和這一項執行時間重疊；只把這一項重跑一次（本次第 $FREEZE_RERUNS 次凍結重跑）（結束代碼 $c 不算數）"
    "$@"; c=$?
    if [ "$c" -eq 0 ]; then rr="通過（結束代碼 0）"; else rr="仍失敗（結束代碼 $c）"; fi
    accept "$name" "$fail_at" "$ev" "$rr"
    if [ "$c" -eq 0 ]; then
      echo "通過  $name（重跑後結束代碼 0；第一次因凍結失敗）"
      return
    fi
  fi
  echo "失敗  $name（結束代碼 $c）"
  status=1
}
run build_site.py          python3 site/build_site.py
run lint_taxonomy.py       python3 tools/lint_taxonomy.py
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
run test_stable_ids.py       python3 tests/test_stable_ids.py
run test_explore_links.py   python3 tests/test_explore_links.py
run prepare_app_assets      npm --prefix app run prepare:assets
run pw_site_v2.py           python3 tests/pw_site_v2.py
run test_gate_freeze.py     python3 tests/test_gate_freeze.py
if [ -f /workspace/cooking-system/pipeline/tools/lint_recipe.py ]; then
  run "lint_recipe.py --published" python3 /workspace/cooking-system/pipeline/tools/lint_recipe.py --published --site "$ROOT" --vocab "$ROOT/vocab"
fi
if [ "$FREEZE_RERUNS" -ge 2 ]; then
  echo "這次關卡裡凍結重跑觸發了 $FREEZE_RERUNS 次（上限 1 次）：這次關卡判失敗，請回報秘書（紀錄：$ACCEPT_LOG）"
  status=1
fi
if [ "$status" -ne 0 ]; then
  echo "測試未全部通過（結束代碼 $status）"
  exit "$status"
fi
echo "全部測試通過（結束代碼 0）"
exit 0
