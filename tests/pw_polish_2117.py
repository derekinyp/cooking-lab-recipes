#!/usr/bin/env python3
"""振達廚房 v2 Polish 2117（6 項改動）Playwright 實測與截圖腳本。

事前準備：
  npm --prefix app run prepare:assets

腳本自動複製 app/.sync-cache/test.sqlite 到暫存檔，以 PORT=8801 啟動
node --experimental-strip-types app/scripts/local-preview.ts，驗證全部 6 項改動並產出截圖至
/workspace/cooking-system/v2-polish-2117-screenshots/，結束時保證關閉伺服器並清除暫存檔。
"""
import functools
import json
import os
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

sys.stdout.reconfigure(line_buffering=True)
print = functools.partial(print, flush=True)

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
SRC_DB = ROOT / "app" / ".sync-cache" / "test.sqlite"
SHOT_DIR = Path("/workspace/cooking-system/v2-polish-2117-screenshots")
CHROME = os.environ.get("CHROME_BIN") or "/usr/bin/google-chrome"
PORT = int(os.environ.get("PW_POLISH_PORT", "8801"))
BASE = f"http://127.0.0.1:{PORT}"

WAKELOCK_STUB = """
(() => {
  Object.defineProperty(navigator, 'wakeLock', {
    configurable: true,
    value: {
      request: async (type) => {
        const listeners = [];
        return {
          type: type || 'screen',
          released: false,
          addEventListener(ev, fn) { if (ev === 'release' && typeof fn === 'function') listeners.push(fn); },
          removeEventListener(ev, fn) { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); },
          async release() {
            if (this.released) return;
            this.released = true;
            listeners.slice().forEach((fn) => { try { fn(new Event('release')); } catch (e) {} });
          }
        };
      }
    }
  });
})();
"""

CLS_TRACKER_INIT = """
(() => {
  window.__ZD_CLS__ = 0;
  window.__ZD_CLS_ENTRIES__ = [];
  if (typeof PerformanceObserver === 'function') {
    try {
      const po = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (!entry.hadRecentInput) {
            window.__ZD_CLS__ += entry.value;
            window.__ZD_CLS_ENTRIES__.push(entry.value);
          }
        }
      });
      po.observe({ type: 'layout-shift', buffered: true });
    } catch (e) {}
  }
  window.__ZD_FRIDGE_DCL__ = null;
  document.addEventListener('DOMContentLoaded', () => {
    const qk = document.querySelectorAll('#fr-quick li').length;
    const trs = [...document.querySelectorAll('#fr-tbody tr')].map((tr) => tr.textContent.trim());
    const em = document.getElementById('fr-haveempty');
    const tw = document.getElementById('fr-table-wrap');
    window.__ZD_FRIDGE_DCL__ = {
      quickCount: qk,
      rows: trs,
      emptyHidden: em ? em.hidden : null,
      tableWrapHidden: tw ? tw.hidden : null,
    };
  });
})();
"""


def wait_server(url: str, timeout: float = 15.0) -> None:
    deadline = time.time() + timeout
    last_err = None
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=2) as resp:
                if resp.status == 200:
                    return
        except Exception as e:
            last_err = e
        time.sleep(0.2)
    raise RuntimeError(f"local-preview 啟動逾時：{last_err}")


def wait_ready(page, extra_ms: int = 250) -> None:
    page.wait_for_load_state("networkidle")
    page.evaluate("() => document.fonts ? document.fonts.ready : Promise.resolve()")
    if extra_ms:
        page.wait_for_timeout(extra_ms)


def parse_result_n(text: str) -> int:
    m = re.search(r"(\d+)\s*道", text)
    return int(m.group(1)) if m else -1


def sql_quick_count(db_path: Path) -> int:
    con = sqlite3.connect(str(db_path))
    try:
        return con.execute(
            "SELECT COUNT(*) FROM recipes WHERE is_published = 1 AND is_dish = 1 AND total_min IS NOT NULL AND total_min <= 30"
        ).fetchone()[0]
    finally:
        con.close()


def main() -> int:
    if not SRC_DB.exists():
        print(f"失敗：找不到測試資料庫 {SRC_DB}")
        return 1
    if not (ROOT / "app" / "public" / "assets" / "site.css").exists():
        print("失敗：找不到 app/public/assets/site.css，請先執行 npm --prefix app run prepare:assets")
        return 1

    SHOT_DIR.mkdir(parents=True, exist_ok=True)
    tmp_dir = Path(tempfile.mkdtemp(prefix="zd_pw_2117_"))
    tmp_db = tmp_dir / "test.sqlite"
    shutil.copy2(SRC_DB, tmp_db)
    expected_quick = sql_quick_count(tmp_db)
    print(f"[SQL] 嚴格 total_min <= 30（is_published=1 AND is_dish=1）道數：{expected_quick}")

    env = os.environ.copy()
    env["PORT"] = str(PORT)
    env["LOCAL_SQLITE_DB"] = str(tmp_db)
    proc = subprocess.Popen(
        ["node", "--experimental-strip-types", "app/scripts/local-preview.ts"],
        cwd=str(ROOT),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )

    results = []
    all_errors = []

    def run_case(name: str, fn):
        try:
            fn()
            print(f"通過 {name}")
            results.append((name, True, ""))
        except Exception as exc:
            print(f"失敗 {name}：{exc}")
            results.append((name, False, str(exc)))

    try:
        wait_server(f"{BASE}/")

        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=CHROME, headless=True, args=["--no-sandbox"])

            def new_ctx(mobile: bool = False, width: int = 1920, height: int = 1080):
                if mobile:
                    ctx = browser.new_context(
                        viewport={"width": 390, "height": 844},
                        device_scale_factor=2,
                        is_mobile=True,
                        has_touch=True,
                        locale="zh-TW",
                    )
                else:
                    ctx = browser.new_context(
                        viewport={"width": width, "height": height},
                        locale="zh-TW",
                    )
                ctx.add_init_script(WAKELOCK_STUB)
                return ctx

            def attach_errors(page, tag: str):
                errs = []
                page.on("pageerror", lambda e: (errs.append(f"[{tag}] pageerror: {e}"), all_errors.append(f"[{tag}] pageerror: {e}")))
                page.on("console", lambda m: (errs.append(f"[{tag}] console.error: {m.text}"), all_errors.append(f"[{tag}] console.error: {m.text}")) if m.type == "error" else None)
                return errs

            # ----------------------------------------------------------------
            # 1. 首頁 /：無「尋味」、上半部收緊、30 分鐘上桌嚴格 total_min <= 30
            # ----------------------------------------------------------------
            def case_1_home():
                with urllib.request.urlopen(f"{BASE}/") as resp:
                    raw_home = resp.read().decode("utf-8")
                assert "尋味" not in raw_home, "首頁原始 HTML 不得包含「尋味」"

                with urllib.request.urlopen(f"{BASE}/api/recipes?quick=30&pageSize=24") as resp:
                    api_data = json.loads(resp.read().decode("utf-8"))
                api_quick = api_data["quickCount"]
                assert api_quick == expected_quick == api_data["total"], (
                    f"API quickCount={api_quick}, total={api_data['total']}, SQL={expected_quick} 不一致"
                )

                ctx = new_ctx(mobile=False, width=1920, height=1080)
                page = ctx.new_page()
                errs = attach_errors(page, "home-1920")
                try:
                    page.goto(f"{BASE}/", wait_until="load")
                    wait_ready(page)

                    body_txt = page.locator("body").inner_text()
                    assert "尋味" not in body_txt, "首頁畫面不得出現「尋味」"

                    btn_count = int(page.locator("#f-quick-n").inner_text().strip())
                    assert btn_count == api_quick == expected_quick, (
                        f"按鈕道數({btn_count}) != API({api_quick}) != SQL({expected_quick})"
                    )
                    print(f"   [30 分鐘上桌] 修正前 323 道 → 修正後實際道數：{btn_count} 道")

                    # 上半部收緊檢查：Hero 與搜尋區間距小巧（<= 16px）
                    gap = page.evaluate("""() => {
                      const h = document.querySelector('header.home-hero').getBoundingClientRect();
                      const f = document.getElementById('dyn-finder').getBoundingClientRect();
                      return { heroH: h.height, gap: f.top - h.bottom };
                    }""")
                    assert gap["gap"] <= 18, f"Hero 與搜尋區間距過寬：{gap}"
                    page.screenshot(path=str(SHOT_DIR / "home-desktop-1920.png"))

                    # 點擊【30 分鐘上桌】並載完全部結果，驗證每張卡時間 <= 30 分鐘
                    page.click("#f-quick")
                    page.wait_for_function(
                        "(want) => document.getElementById('result-n').textContent.trim() === '找到 ' + want + ' 道'",
                        arg=expected_quick,
                    )
                    wait_ready(page, extra_ms=150)
                    page.screenshot(path=str(SHOT_DIR / "home-quick30-desktop.png"))

                    # 捲到底載完全部結果
                    for _ in range(25):
                        loaded = page.locator("#dish-grid .dish-card").count()
                        if loaded >= expected_quick:
                            break
                        page.evaluate("() => window.scrollTo(0, document.body.scrollHeight)")
                        page.wait_for_timeout(300)

                    cards_info = page.evaluate("""() => {
                      return [...document.querySelectorAll('#dish-grid .dish-card')].map((li) => ({
                        slug: li.dataset.slug || '',
                        name: (li.querySelector('.dc-name')?.textContent || '').trim(),
                        tag: (li.querySelector('.dc-tag')?.textContent || '').trim(),
                        meta: (li.querySelector('.dc-meta')?.textContent || '').trim(),
                      }));
                    }""")
                    assert len(cards_info) == expected_quick, f"載完卡片數 {len(cards_info)} != 道數 {expected_quick}"
                    bad_cards = []
                    for c in cards_info:
                        m = re.search(r"(\d+)\s*分鐘", c["meta"])
                        if "小時" in c["meta"] or not m or int(m.group(1)) > 30 or "30 分鐘內" not in c["tag"]:
                            bad_cards.append(c)
                    assert not bad_cards, f"有卡片時間超過 30 分鐘或標示不一致：{bad_cards[:5]}"
                    assert not errs, f"首頁桌機 JS 錯誤：{errs}"
                finally:
                    ctx.close()

                # 手機 390 首頁截圖與防溢位
                ctx_m = new_ctx(mobile=True)
                page_m = ctx_m.new_page()
                errs_m = attach_errors(page_m, "home-390")
                try:
                    page_m.goto(f"{BASE}/", wait_until="load")
                    wait_ready(page_m)
                    assert "尋味" not in page_m.locator("body").inner_text()
                    sw = page_m.evaluate("() => document.documentElement.scrollWidth")
                    assert sw <= 390, f"手機首頁水平溢出：{sw}"
                    page_m.screenshot(path=str(SHOT_DIR / "home-mobile-390.png"))
                    assert not errs_m, f"首頁手機 JS 錯誤：{errs_m}"
                finally:
                    ctx_m.close()

            run_case("1. 首頁無尋味、上半部收緊、30 分鐘上桌嚴格 total_min <= 30（159 道）", case_1_home)

            # ----------------------------------------------------------------
            # 2 & 3. /explore/ 四把鑰匙標準化 + 全站料理學標準 Toggle
            # ----------------------------------------------------------------
            def case_2_3_explore():
                ctx = new_ctx(mobile=False, width=1920, height=1080)
                page = ctx.new_page()
                errs = attach_errors(page, "explore-desktop")
                try:
                    # --- /explore/ 前導總覽 ---
                    page.goto(f"{BASE}/explore/", wait_until="load")
                    wait_ready(page)

                    # 四把鑰匙 4 張卡皆含「中式常見：」與「西式常見：」，不再有「川菜：」「粵菜：」
                    keys_info = page.evaluate("""() => {
                      return [...document.querySelectorAll('#keys .kcard')].map((c) => ({
                        title: (c.querySelector('h3')?.textContent || '').trim(),
                        text: c.innerText,
                      }));
                    }""")
                    assert len(keys_info) == 4, f"四把鑰匙應為 4 張卡：{len(keys_info)}"
                    for k in keys_info:
                        assert "中式常見：" in k["text"], f"鑰匙「{k['title']}」缺「中式常見：」：{k['text']}"
                        assert "西式常見：" in k["text"], f"鑰匙「{k['title']}」缺「西式常見：」：{k['text']}"
                        assert "川菜：" not in k["text"] and "粵菜：" not in k["text"], f"鑰匙「{k['title']}」殘留舊舉例：{k['text']}"
                    page.locator("#keys").scroll_into_view_if_needed()
                    page.wait_for_timeout(150)
                    page.screenshot(path=str(SHOT_DIR / "explore-four-keys-desktop.png"))

                    def assert_toggle(btn_loc, panel_sel: str, label: str, active_cls: str = "on", shot_when_open: bool = False):
                        # 初始（先確認收合或點一次展開）
                        btn_loc.scroll_into_view_if_needed()
                        btn_loc.click()
                        page.wait_for_timeout(120)
                        st1 = page.evaluate("""([el, psel, cls]) => {
                          const p = document.querySelector(psel);
                          return {
                            pressed: el.getAttribute('aria-pressed'),
                            expanded: el.getAttribute('aria-expanded'),
                            hasCls: el.classList.contains(cls),
                            panelHidden: p ? p.hidden : true,
                            panelText: p ? p.textContent.trim().length : 0,
                          };
                        }""", [btn_loc.element_handle(), panel_sel, active_cls])
                        assert st1["pressed"] == "true" and st1["expanded"] == "true" and st1["hasCls"], f"{label} 展開態屬性錯誤：{st1}"
                        assert not st1["panelHidden"] and st1["panelText"] > 0, f"{label} 展開後面板應顯示：{st1}"
                        if shot_when_open:
                            page.screenshot(path=str(SHOT_DIR / "explore-toggle-check.png"))

                        # 再點同一顆 → 收合
                        btn_loc.click()
                        page.wait_for_timeout(120)
                        st2 = page.evaluate("""([el, psel, cls]) => {
                          const p = document.querySelector(psel);
                          return {
                            pressed: el.getAttribute('aria-pressed'),
                            expanded: el.getAttribute('aria-expanded'),
                            hasCls: el.classList.contains(cls),
                            panelHidden: p ? p.hidden : true,
                          };
                        }""", [btn_loc.element_handle(), panel_sel, active_cls])
                        assert st2["pressed"] == "false" and st2["expanded"] == "false" and not st2["hasCls"], f"{label} 收合態屬性錯誤：{st2}"
                        assert st2["panelHidden"], f"{label} 再點一次面板應收合隱藏：{st2}"

                    # 測試 /explore/ 全部 6 類展開元件（含「黑胡椒」）
                    assert_toggle(page.locator("#groups [data-g]").first, "#subs", "/explore/ #groups")
                    assert_toggle(page.locator('#pantry-box [data-pmode="no"][data-step="1"]').first, "#plist-no", "/explore/ #pantry steps")
                    pepper_btn = page.locator('#pantry-box [data-pmode="no"][data-next]', has_text="黑胡椒").first
                    assert pepper_btn.count() == 1, "找不到「再補哪一種最划算？」的黑胡椒膠囊"
                    assert_toggle(pepper_btn, "#nlist-no", "/explore/ 黑胡椒", shot_when_open=True)
                    assert_toggle(page.locator("#gcards [data-grp]").first, "#glist", "/explore/ #similar")
                    assert_toggle(page.locator("#mxwrap [data-mx]").first, "#mxlist", "/explore/ #matrix")
                    assert_toggle(page.locator("#cbody [data-cb]").first, "#clist", "/explore/ #combos")

                    # --- /explore/cn8.html ---
                    page.goto(f"{BASE}/explore/cn8.html", wait_until="load")
                    wait_ready(page)

                    # .mcard：選第二張展開 → 再點同一張收合 #detail → 再點展開
                    m2 = page.locator(".mcard").nth(1)
                    assert_toggle(m2, "#detail", "cn8 .mcard", active_cls="active")
                    m2.click()  # 恢復展開狀態

                    # #duel [data-r]：以穩定 data-r 鎖定非預設比較對象（renderDuel 會重繪 #duel）
                    r_name = page.locator('#duel [data-r][aria-pressed="false"]').first.get_attribute("data-r")
                    r_btn = page.locator(f'#duel [data-r="{r_name}"]')
                    assert_toggle(r_btn, "#duel-body", "cn8 #duel [data-r]")
                    r_btn.click()  # 展開以測試小測驗

                    # #duel 小測驗 [data-ans]
                    ans_btn = page.locator("#duel .quiz").first.locator("[data-ans]").first
                    assert_toggle(ans_btn, "#duel .quiz .ans", "cn8 #duel [data-ans]")

                    # --- /explore/west20.html ---
                    page.goto(f"{BASE}/explore/west20.html", wait_until="load")
                    wait_ready(page)

                    # #blocks 板塊篩選 Toggle（點板塊 0 開啟 → 再點板塊 0 取消）
                    blk = page.locator('#blocks [data-b="0"]')
                    blk.click()
                    page.wait_for_timeout(120)
                    assert blk.get_attribute("aria-pressed") == "true" and "on" in (blk.get_attribute("class") or ""), "west20 #blocks 開啟失敗"
                    blk.click()
                    page.wait_for_timeout(120)
                    assert blk.get_attribute("aria-pressed") == "false" and "on" not in (blk.get_attribute("class") or ""), "west20 #blocks 再點應關閉"

                    # #chips Toggle #detail
                    c2 = page.locator("#chips .chip").nth(1)
                    assert_toggle(c2, "#detail", "west20 #chips", active_cls="active")
                    c2.click()

                    # #rank #ktabs Toggle #rank-panel（以穩定 data-k 鎖定）
                    k2 = page.locator('#rank #ktabs [data-k="1"]')
                    assert_toggle(k2, "#rank-panel", "west20 #rank [data-k]")
                    k2.click()

                    # #rank #clues Toggle #rank-bars（以穩定 data-clue 鎖定）
                    cl_name = page.locator('#rank #clues [data-clue][aria-pressed="false"]').first.get_attribute("data-clue")
                    cl2 = page.locator(f'#rank #clues [data-clue="{cl_name}"]')
                    assert_toggle(cl2, "#rank-bars", "west20 #rank [data-clue]", active_cls="active")

                    # #duel [data-ans] Toggle
                    w_ans = page.locator("#duel .quiz").first.locator("[data-ans]").first
                    assert_toggle(w_ans, "#duel .quiz .ans", "west20 #duel [data-ans]")

                    assert not errs, f"料理學桌機 JS 錯誤：{errs}"
                finally:
                    ctx.close()

            run_case("2&3. 料理學四把鑰匙標準化＋全站 Toggle（overview / cn8 / west20）", case_2_3_explore)

            # ----------------------------------------------------------------
            # 4 & 5. 清冰箱 /fridge SSR + 零 CLS、精簡 Hero、/menu 精簡 Hero
            # ----------------------------------------------------------------
            def case_4_5_fridge_menu():
                # 原始 HTML 與 Header 檢查
                with urllib.request.urlopen(f"{BASE}/fridge") as resp:
                    fr_cc = resp.headers.get("Cache-Control", "")
                    fr_html = resp.read().decode("utf-8")
                assert "private" in fr_cc and "no-store" in fr_cc, f"/fridge Cache-Control 錯誤：{fr_cc}"
                assert "常用食材" in fr_html, "/fridge 原始 HTML 缺「常用食材」標題"
                m_quick = re.search(r'<ul[^>]*id="fr-quick"[^>]*>([\s\S]*?)</ul>', fr_html)
                assert m_quick and m_quick.group(1).count("<li") >= 1, "/fridge SSR #fr-quick 必須直出 >= 1 個 <li>"
                assert "把手邊的肉、魚、蛋、豆腐" not in fr_html, "/fridge 上半部不應再有長段說明"

                with urllib.request.urlopen(f"{BASE}/menu") as resp:
                    mc_cc = resp.headers.get("Cache-Control", "")
                    mc_html = resp.read().decode("utf-8")
                assert "private" in mc_cc and "no-store" in mc_cc, f"/menu Cache-Control 錯誤：{mc_cc}"
                assert "在食譜庫或食譜頁按「加入菜單卡」，這裡會把挑好的菜收成一張採買清單" not in mc_html, "/menu 上半部不應再有長段說明"

                # 情況 A：未登入但 localStorage 已有 2 樣（雞腿、番茄）
                ctx_pop = new_ctx(mobile=False, width=1920, height=1080)
                ctx_pop.add_init_script(CLS_TRACKER_INIT)
                ctx_pop.add_init_script("""(() => {
                  if (!localStorage.getItem('zd_fridge_v2')) {
                    localStorage.setItem('zd_fridge_v2', JSON.stringify(['雞腿', '番茄']));
                    localStorage.setItem('zd_fridge_times_v1', JSON.stringify({'雞腿': new Date().toISOString(), '番茄': new Date().toISOString()}));
                  }
                })();""")
                page = ctx_pop.new_page()
                errs = attach_errors(page, "fridge-pop-1920")
                try:
                    page.goto(f"{BASE}/fridge", wait_until="load")
                    wait_ready(page, extra_ms=300)

                    dcl = page.evaluate("() => window.__ZD_FRIDGE_DCL__")
                    cls_val = page.evaluate("() => window.__ZD_CLS__")
                    assert dcl["quickCount"] >= 10, f"DCL 時應已直出常用食材：{dcl}"
                    assert len(dcl["rows"]) == 2 and any("雞腿" in r for r in dcl["rows"]) and any("番茄" in r for r in dcl["rows"]), (
                        f"DCL 時應已渲染 2 樣冰箱食材：{dcl}"
                    )
                    assert dcl["emptyHidden"] is True and dcl["tableWrapHidden"] is False, f"DCL 空狀態／表格顯示錯誤：{dcl}"
                    assert cls_val < 0.02, f"/fridge（有 2 樣）CLS 過高：{cls_val:.4f}"
                    print(f"   [/fridge localStorage 2 樣] DCL quick={dcl['quickCount']} 顆, rows={len(dcl['rows'])} 列, CLS={cls_val:.4f}")
                    assert page.locator("header.hero .intro").count() == 0, "/fridge Hero 不應有 .intro 長段"
                    page.screenshot(path=str(SHOT_DIR / "fridge-desktop-1920.png"))

                    # 互動驗證：點常用食材加入、看看能煮什麼、移除
                    page.locator('#fr-quick .fr-q-b', has_text="豆腐").first.click()
                    page.wait_for_function("() => document.querySelectorAll('#fr-tbody tr').length === 3")
                    page.click("#fr-go")
                    page.wait_for_selector("#fr-count", timeout=5000)
                    assert "找到" in page.locator("#fr-count").inner_text()

                    # 順便拍 /menu 1920 截圖
                    page.goto(f"{BASE}/menu", wait_until="load")
                    wait_ready(page)
                    assert page.locator("header.hero .intro").count() == 0, "/menu Hero 不應有 .intro 長段"
                    page.screenshot(path=str(SHOT_DIR / "menu-desktop-1920.png"))

                    assert not errs, f"/fridge & /menu JS 錯誤：{errs}"
                finally:
                    ctx_pop.close()

                # 情況 B：未登入空清單
                ctx_empty = new_ctx(mobile=False, width=1920, height=1080)
                ctx_empty.add_init_script(CLS_TRACKER_INIT)
                page_e = ctx_empty.new_page()
                errs_e = attach_errors(page_e, "fridge-empty-1920")
                try:
                    page_e.goto(f"{BASE}/fridge", wait_until="load")
                    wait_ready(page_e, extra_ms=300)
                    dcl_e = page_e.evaluate("() => window.__ZD_FRIDGE_DCL__")
                    cls_e = page_e.evaluate("() => window.__ZD_CLS__")
                    assert dcl_e["quickCount"] >= 10, f"空清單 DCL 時仍應直出常用食材：{dcl_e}"
                    assert len(dcl_e["rows"]) == 0 and dcl_e["emptyHidden"] is False and dcl_e["tableWrapHidden"] is True, (
                        f"空清單 DCL 狀態錯誤：{dcl_e}"
                    )
                    assert cls_e < 0.02, f"/fridge（空清單）CLS 過高：{cls_e:.4f}"
                    print(f"   [/fridge 空清單] DCL quick={dcl_e['quickCount']} 顆, rows=0, CLS={cls_e:.4f}")
                    assert not errs_e, f"/fridge 空清單 JS 錯誤：{errs_e}"
                finally:
                    ctx_empty.close()

                # 情況 C：手機 390 /fridge 截圖與 CLS
                ctx_fm = new_ctx(mobile=True)
                ctx_fm.add_init_script(CLS_TRACKER_INIT)
                ctx_fm.add_init_script("localStorage.setItem('zd_fridge_v2', JSON.stringify(['雞腿', '番茄']));")
                page_fm = ctx_fm.new_page()
                errs_fm = attach_errors(page_fm, "fridge-390")
                try:
                    page_fm.goto(f"{BASE}/fridge", wait_until="load")
                    wait_ready(page_fm, extra_ms=250)
                    cls_fm = page_fm.evaluate("() => window.__ZD_CLS__")
                    sw_fm = page_fm.evaluate("() => document.documentElement.scrollWidth")
                    assert cls_fm < 0.02, f"手機 /fridge CLS 過高：{cls_fm:.4f}"
                    assert sw_fm <= 390, f"手機 /fridge 水平溢出：{sw_fm}"
                    page_fm.screenshot(path=str(SHOT_DIR / "fridge-mobile-390.png"))
                    assert not errs_fm, f"手機 /fridge JS 錯誤：{errs_fm}"
                finally:
                    ctx_fm.close()

            run_case("4&5. /fridge SSR 常用食材＋首屏零跳動（CLS < 0.02）＋/fridge /menu 上半部精簡", case_4_5_fridge_menu)

            # ----------------------------------------------------------------
            # 6. 390px 手機版 /explore/basics：Hero 跳轉膠囊防截邊 + 膠囊 Toggle
            # ----------------------------------------------------------------
            def case_6_basics_mobile():
                ctx = new_ctx(mobile=True)
                page = ctx.new_page()
                errs = attach_errors(page, "basics-390")
                try:
                    page.goto(f"{BASE}/explore/basics", wait_until="load")
                    wait_ready(page)

                    info = page.evaluate("""() => {
                      const pills = [...document.querySelectorAll('#basics .hero .jump a')].map((a) => {
                        const r = a.getBoundingClientRect();
                        return { text: a.textContent.trim(), left: r.left, right: r.right, top: r.top, bottom: r.bottom };
                      });
                      return {
                        scrollWidth: document.documentElement.scrollWidth,
                        clientWidth: document.documentElement.clientWidth,
                        pills,
                      };
                    }""")
                    assert len(info["pills"]) == 3, f"應有 3 顆跳轉膠囊：{info['pills']}"
                    assert info["scrollWidth"] <= 390, f"390 手機 /explore/basics 發生水平溢出：scrollWidth={info['scrollWidth']}"
                    for pill in info["pills"]:
                        assert pill["left"] >= 0 and pill["right"] <= 390, f"跳轉膠囊超出 390 視窗：{pill}"

                    page.evaluate("() => window.scrollTo(0, 0)")
                    page.wait_for_timeout(150)
                    page.screenshot(path=str(SHOT_DIR / "basics-mobile-390.png"))

                    # 實測手機版 /explore/basics 膠囊 Toggle（輕點展開 #bs-pop → 再點同一顆收合）
                    chip = page.locator("#ingredients .bs-chip--link").first
                    chip.scroll_into_view_if_needed()
                    chip.tap()
                    page.wait_for_selector("#bs-pop:not([hidden])")
                    assert chip.get_attribute("aria-expanded") == "true" and "is-pop-open" in (chip.get_attribute("class") or ""), "basics 膠囊輕點應展開"
                    chip.tap()
                    page.wait_for_timeout(150)
                    assert page.locator("#bs-pop").is_hidden(), "basics 膠囊再點同一顆應收合 #bs-pop"
                    assert chip.get_attribute("aria-expanded") == "false" and "is-pop-open" not in (chip.get_attribute("class") or ""), "basics 膠囊收合應清除狀態"
                    assert "/explore/basics" in page.url, "手機再點同一顆應收合而非跳頁"

                    assert not errs, f"390 /explore/basics JS 錯誤：{errs}"
                finally:
                    ctx.close()

            run_case("6. 390px /explore/basics Hero 跳轉膠囊防截邊＋觸控 Toggle", case_6_basics_mobile)

            browser.close()
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
        shutil.rmtree(tmp_dir, ignore_errors=True)

    assert len(all_errors) == 0, f"全程 console/pageerror 應為 0：{all_errors}"
    passed = sum(1 for _, ok, _ in results if ok)
    total = len(results)
    print(f"總計 {total} 項，通過 {passed} 項；console/pageerror = {len(all_errors)}")

    expected_shots = [
        "home-desktop-1920.png",
        "home-quick30-desktop.png",
        "explore-four-keys-desktop.png",
        "explore-toggle-check.png",
        "fridge-desktop-1920.png",
        "menu-desktop-1920.png",
        "basics-mobile-390.png",
        "home-mobile-390.png",
        "fridge-mobile-390.png",
    ]
    missing = [s for s in expected_shots if not (SHOT_DIR / s).exists()]
    if missing:
        print(f"缺少截圖：{missing}")
        return 1
    print(f"已產出 {len(expected_shots)} 張截圖於 {SHOT_DIR}")
    return 0 if passed == total else 1


if __name__ == "__main__":
    sys.exit(main())
