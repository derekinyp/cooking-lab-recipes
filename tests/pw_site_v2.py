#!/usr/bin/env python3
"""振達廚房 v2 動態網站 Playwright 實測與截圖腳本。

事前準備（由呼叫者或 tests/run.sh 先執行）：
  npm --prefix app run prepare:assets

腳本會自動複製 app/.sync-cache/test.sqlite 到暫存檔，以 PORT=8799 啟動
node --experimental-strip-types app/scripts/local-preview.ts，執行測項 a–h 並產出 14 張截圖至
/workspace/cooking-system/v2-preview-screenshots/，結束時一定關閉伺服器並清除暫存檔。
"""
import functools
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

sys.stdout.reconfigure(line_buffering=True)
print = functools.partial(print, flush=True)

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
SRC_DB = ROOT / "app" / ".sync-cache" / "test.sqlite"
SHOT_DIR = Path("/workspace/cooking-system/v2-preview-screenshots")
CHROME = os.environ.get("CHROME_BIN") or "/usr/bin/google-chrome"
PORT = int(os.environ.get("PW_V2_PORT", "8799"))
BASE = f"http://127.0.0.1:{PORT}"

WAKELOCK_STUB = """
(() => {
  Object.defineProperty(navigator, 'wakeLock', {
    configurable: true,
    value: {
      request: async (type) => {
        const listeners = [];
        const sentinel = {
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
        return sentinel;
      }
    }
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


def check_nav_on_page(page, url_path: str) -> None:
    nav_sel = ".top-nav a" if page.locator(".top-nav a").count() else ".sb-nav a"
    items = page.evaluate(
        """(sel) => [...document.querySelectorAll(sel)].map(a => {
          const clone = a.cloneNode(true);
          clone.querySelectorAll('[data-menu-count]').forEach(el => el.remove());
          return { text: clone.textContent.trim(), href: a.getAttribute('href'), acct: a.classList.contains('top-acct') || a.classList.contains('sb-acct') };
        })""",
        nav_sel,
    )
    header_text = page.evaluate("() => { const h = document.querySelector('header.top, header.sb'); return h ? h.textContent : ''; }")
    assert "全部菜色" not in header_text, f"{url_path} 頂欄不應有「← 全部菜色」膠囊"
    for old in ["菜餚", "好菜", "發動配適", "冰箱出菜", "菜餚總覽"]:
        assert old not in header_text, f"{url_path} 頂欄不應殘留「{old}」"
    assert page.locator(".top-back, .sb-back").count() == 0, f"{url_path} 不應有返回鍵元素"
    main_items = [x for x in items if not x["acct"]]
    acct_items = [x for x in items if x["acct"]]
    got_labels = [x["text"] for x in main_items]
    want_labels = ["食譜庫", "料理學", "清冰箱", "菜單卡"]
    assert got_labels == want_labels, f"{url_path} 導覽主入口應為 {want_labels}，實得 {got_labels}"
    assert len(acct_items) == 1 and "登入" in acct_items[0]["text"], f"{url_path} 應有帳號登入膠囊，實得 {acct_items}"


def main() -> int:
    if not SRC_DB.exists():
        print(f"失敗：找不到測試資料庫 {SRC_DB}")
        return 1
    if not (ROOT / "app" / "public" / "assets" / "site.css").exists():
        print("失敗：找不到 app/public/assets/site.css，請先執行 npm --prefix app run prepare:assets")
        return 1

    SHOT_DIR.mkdir(parents=True, exist_ok=True)
    tmp_dir = Path(tempfile.mkdtemp(prefix="zd_pw_v2_"))
    tmp_db = tmp_dir / "test.sqlite"
    shutil.copy2(SRC_DB, tmp_db)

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

            def new_ctx(mobile: bool = False):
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
                        viewport={"width": 1280, "height": 800},
                        locale="zh-TW",
                    )
                ctx.add_init_script(WAKELOCK_STUB)
                return ctx

            def attach_error_tracker(page):
                errs = []
                page.on("pageerror", lambda e: errs.append(f"pageerror: {e}"))
                page.on("console", lambda m: errs.append(f"console.error: {m.text}") if m.type == "error" else None)
                return errs

            # ----------------------------------------------------------------
            # a. 首頁篩選連鎖 + home-desktop.png
            # ----------------------------------------------------------------
            def case_a():
                ctx = new_ctx(mobile=False)
                page = ctx.new_page()
                errs = attach_error_tracker(page)
                try:
                    page.goto(f"{BASE}/", wait_until="load")
                    wait_ready(page)
                    total_text = page.locator("#result-n").inner_text()
                    total_n = parse_result_n(total_text)
                    assert total_n == 465, f"首頁總數應為 465，實得 {total_text}"
                    first_default = page.locator("#dish-grid .dish-card").first.get_attribute("data-slug")

                    # 截圖 home-desktop.png
                    page.screenshot(path=str(SHOT_DIR / "home-desktop.png"))

                    # 1) 搜尋框
                    page.fill("#q", "白菜")
                    page.wait_for_function("() => { const t = document.getElementById('result-n').textContent; return /找到\\s+\\d+\\s+道/.test(t) && !t.includes('465'); }")
                    search_n = parse_result_n(page.locator("#result-n").inner_text())
                    assert 0 < search_n < 465, f"搜尋「白菜」結果數異常：{search_n}"
                    page.click("#q-clear")
                    page.wait_for_function("() => document.getElementById('result-n').textContent.includes('465')")

                    # 2) 排序切換
                    page.select_option("#f-sort", "time_desc")
                    page.wait_for_function(
                        "(orig) => { const c = document.querySelector('#dish-grid .dish-card'); return c && c.dataset.slug !== orig; }",
                        arg=first_default,
                    )
                    page.select_option("#f-sort", "default")
                    page.wait_for_function(
                        "(orig) => { const c = document.querySelector('#dish-grid .dish-card'); return c && c.dataset.slug === orig; }",
                        arg=first_default,
                    )

                    # 3) 家常精選篩選
                    page.locator('#f-pick input[type="checkbox"]').check()
                    page.wait_for_function("() => document.getElementById('result-n').textContent.includes('123')")
                    page.locator('#f-pick input[type="checkbox"]').uncheck()
                    page.wait_for_function("() => document.getElementById('result-n').textContent.includes('465')")

                    # 4) 收藏篩選（先到詳頁收藏一道再回首頁）
                    page.goto(f"{BASE}/recipes/baicai_lu", wait_until="load")
                    wait_ready(page)
                    page.click("#btn-fav")
                    assert page.locator("#btn-fav").get_attribute("aria-pressed") == "true"
                    page.goto(f"{BASE}/", wait_until="load")
                    wait_ready(page)
                    page.check("#f-fav")
                    page.wait_for_function("() => document.getElementById('result-n').textContent.includes('找到 1 道')")
                    assert page.locator("#dish-grid .dish-card").count() == 1
                    assert page.locator("#dish-grid .dish-card").first.get_attribute("data-slug") == "baicai_lu"
                    page.uncheck("#f-fav")
                    page.wait_for_function("() => document.getElementById('result-n').textContent.includes('465')")

                    # 5) 用分類找 4 組各點一個選項，結果數改變且可清除
                    page.locator("#fbox > summary").click()
                    groups = page.locator("#fbox fieldset.fgroup")
                    assert groups.count() >= 4, f"分類組數不足 4 組：{groups.count()}"
                    for idx in range(4):
                        cb = groups.nth(idx).locator('input[type="checkbox"]').first
                        cb.check()
                        page.wait_for_function("() => { const t = document.getElementById('result-n').textContent; return /找到\\s+\\d+\\s+道/.test(t) && !t.includes('465'); }")
                        n_after = parse_result_n(page.locator("#result-n").inner_text())
                        assert 0 < n_after < 465, f"第 {idx+1} 組分類篩選後筆數異常：{n_after}"
                        page.click("#f-reset")
                        page.wait_for_function("() => document.getElementById('result-n').textContent.includes('465')")
                    page.locator("#fbox > summary").click()

                    # 6) 分頁到第 2 頁卡片改變
                    page1_first = page.locator("#dish-grid .dish-card").first.get_attribute("data-slug")
                    page.locator('#pager button[data-p="2"]').first.click()
                    page.wait_for_function(
                        "(orig) => { const c = document.querySelector('#dish-grid .dish-card'); return c && c.dataset.slug !== orig; }",
                        arg=page1_first,
                    )
                    page2_first = page.locator("#dish-grid .dish-card").first.get_attribute("data-slug")
                    assert page2_first != page1_first, "切到第 2 頁後卡片應改變"

                    assert not errs, f"有 JS 錯誤：{errs}"
                finally:
                    ctx.close()

            run_case("a. 首頁篩選連鎖", case_a)

            # ----------------------------------------------------------------
            # b. 清冰箱 + fridge-desktop.png
            # ----------------------------------------------------------------
            def case_b():
                ctx = new_ctx(mobile=False)
                page = ctx.new_page()
                errs = attach_error_tracker(page)
                try:
                    page.goto(f"{BASE}/fridge", wait_until="load")
                    wait_ready(page)
                    page.wait_for_selector("#fr-quick .fr-q-b")

                    for item in ["雞腿", "番茄", "豆腐"]:
                        page.fill("#fr-q", item)
                        page.click("#fr-add")
                    assert page.locator("#fr-table tbody tr").count() == 3, "新增 3 樣後資料表應為 3 列"

                    # 刪除 1 列 → 2 列
                    page.locator("#fr-table tbody tr [data-del]").first.click()
                    assert page.locator("#fr-table tbody tr").count() == 2, "刪除 1 列後資料表應為 2 列"

                    # 重新整理後仍在（localStorage）
                    page.reload(wait_until="load")
                    wait_ready(page)
                    page.wait_for_selector("#fr-table tbody tr")
                    assert page.locator("#fr-table tbody tr").count() == 2, "重新整理後資料表應保留 2 列"

                    # 按「看看能煮什麼」
                    page.click("#fr-go")
                    page.wait_for_selector("#fr-out .dish-grid .dish-card")
                    cards = page.locator("#fr-out .dish-grid .dish-card")
                    card_count = cards.count()
                    assert card_count > 0, "搜尋結果卡片數應大於 0"
                    need_re = re.compile(r"^(可直接開煮|缺 1 樣：.+|缺 2 樣：.+)$")
                    for i in range(card_count):
                        need_el = cards.nth(i).locator(".fr-need")
                        assert need_el.count() == 1, f"第 {i+1} 張卡缺少 .fr-need"
                        txt = need_el.inner_text().strip()
                        assert need_re.match(txt), f"第 {i+1} 張卡 .fr-need 文字格式不符：{txt}"

                    page.evaluate("() => window.scrollTo(0, 0)")
                    page.wait_for_timeout(200)
                    page.screenshot(path=str(SHOT_DIR / "fridge-desktop.png"), full_page=True)

                    assert not errs, f"有 JS 錯誤：{errs}"
                finally:
                    ctx.close()

            run_case("b. 清冰箱", case_b)

            # ----------------------------------------------------------------
            # c. 菜單卡 + menu-desktop.png
            # ----------------------------------------------------------------
            def case_c():
                ctx = new_ctx(mobile=False)
                page = ctx.new_page()
                errs = attach_error_tracker(page)
                try:
                    # 兩道不同食譜各按「加入菜單卡」
                    page.goto(f"{BASE}/recipes/baicai_lu", wait_until="load")
                    wait_ready(page)
                    page.click("#btn-add-menu")
                    page.wait_for_function("() => document.getElementById('btn-add-menu').getAttribute('aria-pressed') === 'true'")
                    assert page.locator("[data-menu-count]").first.inner_text().strip() == "1"

                    page.goto(f"{BASE}/recipes/sanbei_ji", wait_until="load")
                    wait_ready(page)
                    page.click("#btn-add-menu")
                    page.wait_for_function("() => document.getElementById('btn-add-menu').getAttribute('aria-pressed') === 'true'")
                    assert page.locator("[data-menu-count]").first.inner_text().strip() == "2"

                    # 進 /menu 看到 2 道
                    page.goto(f"{BASE}/menu", wait_until="load")
                    wait_ready(page)
                    page.wait_for_selector("#mc-list .mc-item")
                    assert page.locator("#mc-list .mc-item").count() == 2, "菜單卡應顯示 2 道菜"
                    assert page.locator("#mc-groups .sl-row").count() > 0, "彙整清單應有項目"
                    assert page.locator('input[type="search"], #dyn-finder, #fbox').count() == 0, "菜單卡不應有搜尋框或篩選器"

                    # 截圖 menu-desktop.png（含已挑菜色＋彙整清單）
                    page.screenshot(path=str(SHOT_DIR / "menu-desktop.png"), full_page=True)

                    # 勾一項後重新整理仍勾著
                    first_cb = page.locator("#mc-groups input[data-bought]").first
                    first_ci = first_cb.get_attribute("data-bought")
                    first_cb.check()
                    page.wait_for_timeout(200)
                    page.reload(wait_until="load")
                    wait_ready(page)
                    page.wait_for_selector(f'#mc-groups input[data-bought="{first_ci}"]')
                    assert page.locator(f'#mc-groups input[data-bought="{first_ci}"]').is_checked(), "已買勾選重新整理後應保留"

                    # 份數調整
                    first_item = page.locator("#mc-list .mc-item").first
                    ppl_before = first_item.locator(".mc-ppl-v").inner_text().strip()
                    first_item.locator('button[data-step="1"]').click()
                    page.wait_for_timeout(150)
                    ppl_after = first_item.locator(".mc-ppl-v").inner_text().strip()
                    assert ppl_after != ppl_before, f"份數調整無效：{ppl_before} -> {ppl_after}"

                    # 移除一道剩 1 道且徽章 = 1
                    first_item.locator("button[data-rm]").click()
                    page.wait_for_function("() => document.querySelectorAll('#mc-list .mc-item').length === 1")
                    assert page.locator("[data-menu-count]").first.inner_text().strip() == "1", "移除一道後徽章應為 1"

                    # /shopping 與 /week-menu 導向 /menu
                    for old_path in ["/shopping", "/week-menu"]:
                        page.goto(f"{BASE}{old_path}", wait_until="load")
                        wait_ready(page)
                        assert page.url.rstrip("/").endswith("/menu"), f"{old_path} 應導向 /menu，實得 {page.url}"

                    assert not errs, f"有 JS 錯誤：{errs}"
                finally:
                    ctx.close()

            run_case("c. 菜單卡", case_c)

            # ----------------------------------------------------------------
            # d. 詳頁（無上桌、保留 #shop-h、量匙換算 dialog）+ recipe-desktop-conv-modal.png
            # ----------------------------------------------------------------
            def case_d():
                ctx = new_ctx(mobile=False)
                page = ctx.new_page()
                errs = attach_error_tracker(page)
                try:
                    page.goto(f"{BASE}/recipes/baicai_lu", wait_until="load")
                    wait_ready(page)
                    assert page.locator("#sv-h").count() == 0, "詳頁不應有 #sv-h"
                    assert page.locator('a[href="#sv-h"]').count() == 0, "詳頁不應有指向 #sv-h 的連結"
                    headings = page.evaluate("() => [...document.querySelectorAll('h1,h2,h3')].map(e => e.textContent)")
                    assert not any("上桌" in h for h in headings), f"詳頁標題不應含「上桌」：{headings}"
                    assert "上桌：成品該有的樣子" not in page.locator("main").inner_text()
                    assert page.locator("#shop-h").is_visible(), "詳頁 #shop-h 應存在"

                    # 開啟量匙換算 dialog
                    page.click("#btn-conv")
                    page.wait_for_timeout(200)
                    assert page.evaluate("() => document.getElementById('conv-dialog').open") is True, "按 #btn-conv 應開啟 dialog"
                    page.screenshot(path=str(SHOT_DIR / "recipe-desktop-conv-modal.png"))

                    # 按關閉
                    page.click("#conv-close")
                    page.wait_for_timeout(150)
                    assert page.evaluate("() => document.getElementById('conv-dialog').open") is False, "按 #conv-close 應關閉 dialog"

                    # 再開一次並按 Esc 關閉
                    page.click("#btn-conv")
                    page.wait_for_timeout(150)
                    assert page.evaluate("() => document.getElementById('conv-dialog').open") is True
                    page.keyboard.press("Escape")
                    page.wait_for_timeout(150)
                    assert page.evaluate("() => document.getElementById('conv-dialog').open") is False, "按 Esc 應關閉 dialog"

                    assert not errs, f"有 JS 錯誤：{errs}"
                finally:
                    ctx.close()

            run_case("d. 詳頁與量匙換算彈窗", case_d)

            # ----------------------------------------------------------------
            # e. 桌機 1280×800（#kt-dock）+ recipe-desktop.png & recipe-desktop-dock-hover.png
            # ----------------------------------------------------------------
            def case_e():
                ctx = new_ctx(mobile=False)
                page = ctx.new_page()
                errs = attach_error_tracker(page)
                try:
                    page.goto(f"{BASE}/recipes/baicai_lu", wait_until="load")
                    wait_ready(page)
                    page.mouse.move(10, 10)
                    page.wait_for_timeout(250)

                    dock = page.locator("#kt-dock")
                    box = dock.bounding_box()
                    assert box is not None, "#kt-dock 應可見"
                    right_edge = box["x"] + box["width"]
                    center_y = box["y"] + box["height"] / 2
                    assert 1220 <= right_edge <= 1280, f"#kt-dock 右緣應貼近右側 1280，實得 {right_edge}"
                    assert abs(center_y - 400) <= 60, f"#kt-dock 應垂直置中於 400 附近，實得 {center_y}"

                    op0 = float(dock.evaluate("el => getComputedStyle(el).opacity"))
                    assert op0 < 1.0, f"#kt-dock 初始 opacity 應 < 1，實得 {op0}"
                    assert not page.locator("#kt-dock .kt-label").first.is_visible(), "未 hover 時 .kt-label 應隱藏"

                    # 截圖 recipe-desktop.png（未 hover）
                    page.screenshot(path=str(SHOT_DIR / "recipe-desktop.png"))

                    # Hover 後 opacity == 1 且 .kt-label 可見
                    dock.hover()
                    page.wait_for_timeout(300)
                    op_hover = float(dock.evaluate("el => getComputedStyle(el).opacity"))
                    assert abs(op_hover - 1.0) < 0.01, f"hover 後 opacity 應為 1，實得 {op_hover}"
                    for i in range(3):
                        assert page.locator("#kt-dock .kt-label").nth(i).is_visible(), f"hover 後第 {i+1} 個 .kt-label 應可見"

                    # 截圖 recipe-desktop-dock-hover.png
                    page.screenshot(path=str(SHOT_DIR / "recipe-desktop-dock-hover.png"))

                    # 按恆亮 → aria-pressed=true 且 dock 有 is-awake，移開滑鼠後 opacity 仍為 1
                    page.click("#btn-wakelock")
                    page.wait_for_timeout(150)
                    assert page.locator("#btn-wakelock").get_attribute("aria-pressed") == "true"
                    assert dock.evaluate("el => el.classList.contains('is-awake')") is True
                    page.mouse.move(10, 10)
                    page.evaluate("() => document.activeElement && document.activeElement.blur()")
                    page.wait_for_timeout(300)
                    op_awake = float(dock.evaluate("el => getComputedStyle(el).opacity"))
                    assert abs(op_awake - 1.0) < 0.01, f"恆亮開啟後滑鼠移開 opacity 應維持 1，實得 {op_awake}"

                    # 關閉恆亮
                    page.click("#btn-wakelock")
                    page.wait_for_timeout(150)
                    assert page.locator("#btn-wakelock").get_attribute("aria-pressed") == "false"
                    assert dock.evaluate("el => el.classList.contains('is-awake')") is False

                    # 收藏與菜單卡按鈕 aria-pressed 切換
                    page.click("#btn-fav")
                    assert page.locator("#btn-fav").get_attribute("aria-pressed") == "true"
                    page.click("#btn-fav")
                    assert page.locator("#btn-fav").get_attribute("aria-pressed") == "false"

                    page.click("#btn-add-menu")
                    page.wait_for_function("() => document.getElementById('btn-add-menu').getAttribute('aria-pressed') === 'true'")
                    page.click("#btn-add-menu")
                    page.wait_for_function("() => document.getElementById('btn-add-menu').getAttribute('aria-pressed') === 'false'")

                    assert not errs, f"有 JS 錯誤：{errs}"
                finally:
                    ctx.close()

            run_case("e. 桌機 1280×800 廚房工具列", case_e)

            # ----------------------------------------------------------------
            # f. 手機 390×844（#kt-dock + mobile screenshots）
            # ----------------------------------------------------------------
            def case_f():
                ctx = new_ctx(mobile=True)
                page = ctx.new_page()
                errs = attach_error_tracker(page)
                try:
                    # 順便拍 home-mobile.png
                    page.goto(f"{BASE}/", wait_until="load")
                    wait_ready(page)
                    page.screenshot(path=str(SHOT_DIR / "home-mobile.png"))

                    # 食譜詳頁手機版 + recipe-mobile.png
                    page.goto(f"{BASE}/recipes/baicai_lu", wait_until="load")
                    wait_ready(page)
                    dock = page.locator("#kt-dock")
                    box = dock.bounding_box()
                    assert box is not None, "手機版 #kt-dock 應可見"
                    assert abs((box["y"] + box["height"]) - 844) <= 2, f"手機版 dock 應貼齊底部 844，實得 {box['y'] + box['height']}"
                    assert 44 <= box["height"] <= 48, f"手機版 dock 高度應在 44–48px，實得 {box['height']}"
                    assert abs(box["width"] - 390) <= 2, f"手機版 dock 寬度應等於 390，實得 {box['width']}"

                    page.screenshot(path=str(SHOT_DIR / "recipe-mobile.png"))

                    # 捲到底時 footer 底緣不被 dock 蓋住
                    page.evaluate("() => window.scrollTo(0, document.body.scrollHeight)")
                    page.wait_for_timeout(200)
                    footer_box = page.locator("footer.zd-footer").bounding_box()
                    dock_box2 = dock.bounding_box()
                    assert footer_box is not None and dock_box2 is not None
                    footer_bottom = footer_box["y"] + footer_box["height"]
                    assert footer_bottom <= dock_box2["y"] + 1, f"footer 底緣 {footer_bottom} 不得超過 dock 頂緣 {dock_box2['y']}"

                    # 3 鍵狀態切換正常
                    page.click("#btn-wakelock")
                    assert page.locator("#btn-wakelock").get_attribute("aria-pressed") == "true"
                    assert dock.evaluate("el => el.classList.contains('is-awake')") is True
                    page.click("#btn-wakelock")
                    assert page.locator("#btn-wakelock").get_attribute("aria-pressed") == "false"

                    page.click("#btn-fav")
                    assert page.locator("#btn-fav").get_attribute("aria-pressed") == "true"

                    page.click("#btn-add-menu")
                    page.wait_for_function("() => document.getElementById('btn-add-menu').getAttribute('aria-pressed') === 'true'")

                    # 再加一道菜並拍 menu-mobile.png
                    page.goto(f"{BASE}/recipes/sanbei_ji", wait_until="load")
                    wait_ready(page)
                    page.click("#btn-add-menu")
                    page.wait_for_function("() => document.getElementById('btn-add-menu').getAttribute('aria-pressed') === 'true'")
                    page.goto(f"{BASE}/menu", wait_until="load")
                    wait_ready(page)
                    page.wait_for_selector("#mc-list .mc-item")
                    page.screenshot(path=str(SHOT_DIR / "menu-mobile.png"), full_page=True)

                    # 清冰箱手機版（資料表＋搜尋結果＋缺什麼要買）→ fridge-mobile.png
                    page.goto(f"{BASE}/fridge", wait_until="load")
                    wait_ready(page)
                    page.wait_for_selector("#fr-quick .fr-q-b")
                    for item in ["雞腿", "番茄"]:
                        page.fill("#fr-q", item)
                        page.click("#fr-add")
                    page.click("#fr-go")
                    page.wait_for_selector("#fr-out .dish-grid .dish-card .fr-need")
                    page.evaluate("() => window.scrollTo(0, 0)")
                    page.wait_for_timeout(200)
                    page.screenshot(path=str(SHOT_DIR / "fridge-mobile.png"), full_page=True)

                    assert not errs, f"有 JS 錯誤：{errs}"
                finally:
                    ctx.close()

            run_case("f. 手機 390×844 廚房工具列與版面", case_f)

            # ----------------------------------------------------------------
            # g. 料理學 + explore screenshots (desktop & mobile)
            # ----------------------------------------------------------------
            def case_g():
                ctx = new_ctx(mobile=False)
                page = ctx.new_page()
                errs = attach_error_tracker(page)
                try:
                    for path_str in ["/explore/", "/explore/cn8.html", "/explore/west20.html", "/explore/basics"]:
                        resp = page.goto(f"{BASE}{path_str}", wait_until="load")
                        assert resp is not None and resp.status == 200, f"{path_str} 應回 200，實得 {resp and resp.status}"
                        wait_ready(page)
                        assert page.locator("#explore-tabs .xt-l1 a").count() == 2, f"{path_str} 應有第一層分頁"
                        assert page.locator("#explore-tabs .xt-l2 a").count() == 3, f"{path_str} 應有第二層分頁"
                        if path_str == "/explore/":
                            page.screenshot(path=str(SHOT_DIR / "explore-overview-desktop.png"))
                        elif path_str == "/explore/basics":
                            assert page.locator("#seasonings").is_visible(), "/explore/basics 應有 #seasonings"
                            assert page.locator("#ingredients").is_visible(), "/explore/basics 應有 #ingredients"
                            assert page.locator("#techniques").is_visible(), "/explore/basics 應有 #techniques"
                            page.screenshot(path=str(SHOT_DIR / "explore-basics-desktop.png"))

                    # /seasonings 導向 /explore/basics#seasonings
                    page.goto(f"{BASE}/seasonings", wait_until="load")
                    wait_ready(page)
                    assert "/explore/basics" in page.url and page.url.endswith("#seasonings"), f"/seasonings 導向異常：{page.url}"

                    # /analytics 回 404（使用 APIRequestContext 避免頁面 console 404 誤判為 JS 錯誤）
                    an_resp = ctx.request.get(f"{BASE}/analytics")
                    assert an_resp.status == 404, f"/analytics 應回 404，實得 {an_resp.status}"

                    assert not errs, f"有 JS 錯誤：{errs}"
                finally:
                    ctx.close()

                # 手機版 explore 截圖
                mctx = new_ctx(mobile=True)
                mpage = mctx.new_page()
                merrs = attach_error_tracker(mpage)
                try:
                    mpage.goto(f"{BASE}/explore/", wait_until="load")
                    wait_ready(mpage)
                    mpage.screenshot(path=str(SHOT_DIR / "explore-overview-mobile.png"))

                    mpage.goto(f"{BASE}/explore/basics", wait_until="load")
                    wait_ready(mpage)
                    mpage.screenshot(path=str(SHOT_DIR / "explore-basics-mobile.png"))
                    assert not merrs, f"手機版 explore 有 JS 錯誤：{merrs}"
                finally:
                    mctx.close()

            run_case("g. 料理學與轉址／404", case_g)

            # ----------------------------------------------------------------
            # h. 導覽（恰好 4 個主入口＋登入膠囊）
            # ----------------------------------------------------------------
            def case_h():
                ctx = new_ctx(mobile=False)
                page = ctx.new_page()
                errs = attach_error_tracker(page)
                try:
                    for path_str in ["/", "/fridge", "/menu", "/recipes/baicai_lu", "/explore/", "/explore/basics"]:
                        page.goto(f"{BASE}{path_str}", wait_until="load")
                        wait_ready(page, extra_ms=100)
                        check_nav_on_page(page, path_str)
                    assert not errs, f"有 JS 錯誤：{errs}"
                finally:
                    ctx.close()

            run_case("h. 全站導覽 4 主入口與帳號膠囊", case_h)

            # ----------------------------------------------------------------
            # i. 菜單卡動態角標（0 隱藏、1→2→3、切頁含 /explore/、移除／清空、跨分頁）
            # ----------------------------------------------------------------
            def case_i():
                def expect_badge(pg, n, where):
                    try:
                        pg.wait_for_function(
                            """(n) => { const b = document.querySelector('[data-menu-count]'); if (!b) return false; const hid = b.hidden || getComputedStyle(b).display === 'none'; return n === 0 ? hid : (!hid && b.textContent.trim() === String(n)); }""",
                            arg=n, timeout=8000,
                        )
                    except Exception:
                        got = pg.evaluate("() => { const b = document.querySelector('[data-menu-count]'); return b ? [b.hidden, b.textContent.trim()] : null; }")
                        raise AssertionError(f"{where} 角標應為 {n}（0 時隱藏），實得 {got}")

                def nav_one_line(pg, where):
                    tops = pg.evaluate("""() => { const nav = document.querySelector('.top-nav, .sb-nav'); return [...nav.querySelectorAll('a')].map(a => Math.round(a.getBoundingClientRect().top)); }""")
                    assert max(tops) - min(tops) <= 2, f"{where} 頂欄換行了：{tops}"

                for mobile in (False, True):
                    tag = "手機" if mobile else "桌機"
                    ctx = new_ctx(mobile=mobile)
                    page = ctx.new_page()
                    errs = attach_error_tracker(page)
                    try:
                        page.goto(f"{BASE}/", wait_until="load")
                        wait_ready(page)
                        expect_badge(page, 0, tag + " 食譜庫（初始）")
                        page.wait_for_selector("[data-menu-add]")
                        btns = page.locator("[data-menu-add]")
                        slugs = [btns.nth(i).get_attribute("data-menu-add") for i in range(btns.count())]
                        assert len(slugs) >= 3, "食譜庫應至少有 3 張卡片可加入菜單卡"
                        for i in range(3):
                            page.locator(f'[data-menu-add="{slugs[i]}"]').click()
                            expect_badge(page, i + 1, f"{tag} 食譜庫加入第 {i+1} 道")
                        nav_one_line(page, tag + " 食譜庫")
                        page.evaluate("() => window.scrollTo(0, 0)")
                        page.wait_for_timeout(400)
                        page.screenshot(path=str(SHOT_DIR / ("nav-badge-mobile.png" if mobile else "nav-badge-desktop.png")))

                        for path_str in ["/explore/", "/explore/cn8.html", "/explore/west20.html", "/explore/basics", "/fridge", "/menu", f"/recipes/{slugs[0]}"]:
                            page.goto(f"{BASE}{path_str}", wait_until="load")
                            wait_ready(page)
                            expect_badge(page, 3, f"{tag} {path_str}")
                            check_nav_on_page(page, path_str)
                            nav_one_line(page, tag + " " + path_str)

                        # 詳頁移出一道 → 2
                        page.click("#btn-add-menu")
                        expect_badge(page, 2, tag + " 詳頁移出")

                        # /menu 移除一道 → 1
                        page.goto(f"{BASE}/menu", wait_until="load")
                        wait_ready(page)
                        page.wait_for_selector("#mc-list .mc-item")
                        page.locator("#mc-list .mc-item").first.locator("button[data-rm]").click()
                        expect_badge(page, 1, tag + " 菜單卡移除")

                        # 跨分頁：另一個分頁在食譜庫移除最後一道，這一頁角標即時歸零
                        other = ctx.new_page()
                        other.goto(f"{BASE}/", wait_until="load")
                        wait_ready(other)
                        expect_badge(other, 1, tag + " 另一分頁")
                        other.locator("[data-menu-add].is-on").first.click()
                        expect_badge(other, 0, tag + " 另一分頁移除")
                        expect_badge(page, 0, tag + " 菜單卡分頁同步歸零")
                        other.close()

                        # 再加 2 道後在 /menu 清空 → 0 隱藏
                        page.goto(f"{BASE}/", wait_until="load")
                        wait_ready(page)
                        page.wait_for_selector("[data-menu-add]")
                        for i in range(2):
                            page.locator(f'[data-menu-add="{slugs[i]}"]').click()
                            expect_badge(page, i + 1, f"{tag} 再加入第 {i+1} 道")
                        page.goto(f"{BASE}/menu", wait_until="load")
                        wait_ready(page)
                        page.wait_for_selector("#mc-clear")
                        page.click("#mc-clear")
                        expect_badge(page, 0, tag + " 清空菜單卡")
                        assert not errs, f"有 JS 錯誤：{errs}"
                    finally:
                        ctx.close()

            run_case("i. 菜單卡動態角標", case_i)

            browser.close()
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
        shutil.rmtree(tmp_dir, ignore_errors=True)

    passed = sum(1 for _, ok, _ in results if ok)
    total = len(results)
    print(f"共 {total} 項，通過 {passed} 項")

    expected_shots = [
        "home-desktop.png",
        "home-mobile.png",
        "fridge-desktop.png",
        "fridge-mobile.png",
        "menu-desktop.png",
        "menu-mobile.png",
        "explore-overview-desktop.png",
        "explore-overview-mobile.png",
        "explore-basics-desktop.png",
        "explore-basics-mobile.png",
        "recipe-desktop.png",
        "recipe-desktop-dock-hover.png",
        "recipe-desktop-conv-modal.png",
        "recipe-mobile.png",
    ]
    missing_shots = [s for s in expected_shots if not (SHOT_DIR / s).exists()]
    if missing_shots:
        print(f"缺少截圖：{missing_shots}")
        return 1
    print(f"已產出 {len(expected_shots)} 張截圖於 {SHOT_DIR}")
    return 0 if passed == total else 1


if __name__ == "__main__":
    raise SystemExit(main())
