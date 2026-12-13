#!/usr/bin/env python3
"""振達廚房 v2 Polish 動態網站 Playwright 實測與截圖腳本。

事前準備：
  npm --prefix app run prepare:assets

腳本會自動複製 app/.sync-cache/test.sqlite 到暫存檔，以 PORT=8799 啟動
node --experimental-strip-types app/scripts/local-preview.ts，執行測項 a–j 並產出截圖至
/workspace/cooking-system/v2-polish-screenshots/，結束時一定關閉伺服器並清除暫存檔。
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
SHOT_DIR = Path("/workspace/cooking-system/v2-polish-screenshots")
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


def check_nav_on_page(page, url_path: str, mobile: bool = False) -> None:
    info = page.evaluate(
        """() => {
          const header = document.querySelector('header.zd-top');
          if (!header) return null;
          const brand = header.querySelector('.zd-top-brand');
          const acct = header.querySelector('.top-acct[data-acct]');
          const nav = header.querySelector('.zd-top-nav');
          const pills = nav ? [...nav.querySelectorAll('a.zd-top-pill')].map(a => {
            const clone = a.cloneNode(true);
            clone.querySelectorAll('[data-menu-count]').forEach(el => el.remove());
            const r = a.getBoundingClientRect();
            return { text: clone.textContent.trim(), href: a.getAttribute('href'), top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width };
          }) : [];
          const br = brand ? brand.getBoundingClientRect() : null;
          const ar = acct ? acct.getBoundingClientRect() : null;
          return {
            headerText: header.textContent || '',
            hasBack: document.querySelectorAll('.top-back, .sb-back').length > 0,
            acctInNav: !!(nav && nav.querySelector('.top-acct')),
            acctText: acct ? acct.textContent.trim() : '',
            acctIsIn: acct ? acct.classList.contains('is-in') : false,
            brandRect: br ? { top: br.top, bottom: br.bottom, left: br.left, right: br.right } : null,
            acctRect: ar ? { top: ar.top, bottom: ar.bottom, left: ar.left, right: ar.right, width: ar.width, height: ar.height } : null,
            pills,
          };
        }"""
    )
    assert info is not None, f"{url_path} 缺少共用頂欄 header.zd-top"
    assert "全部菜色" not in info["headerText"], f"{url_path} 頂欄不應有「← 全部菜色」"
    for old in ["菜餚", "好菜", "發動配適", "冰箱出菜", "菜餚總覽", "保持螢幕恆亮"]:
        assert old not in info["headerText"], f"{url_path} 頂欄不應殘留「{old}」"
    assert not info["hasBack"], f"{url_path} 不應有返回鍵元素"
    assert not info["acctInNav"], f"{url_path} 登入鈕不得放在 .zd-top-nav 內"
    got_labels = [x["text"] for x in info["pills"]]
    want_labels = ["食譜庫", "料理學", "清冰箱", "菜單卡"]
    assert got_labels == want_labels, f"{url_path} 導覽主入口應為 {want_labels}，實得 {got_labels}"
    assert info["acctRect"] is not None and info["acctRect"]["width"] > 20, f"{url_path} 應有可見帳號鈕"
    if not info["acctIsIn"]:
        assert "登入" in info["acctText"], f"{url_path} 未登入帳號鈕應含「登入」，實得 {info['acctText']}"

    tops = [round(p["top"]) for p in info["pills"]]
    assert max(tops) - min(tops) <= 2, f"{url_path} 4 個主入口折行了：{tops}"

    if mobile:
        br = info["brandRect"]
        ar = info["acctRect"]
        assert br is not None and ar is not None
        # 第一行：品牌列右側有登入鈕（同列、不重疊、在視口內）
        b_cy = (br["top"] + br["bottom"]) / 2
        a_cy = (ar["top"] + ar["bottom"]) / 2
        assert abs(b_cy - a_cy) <= 12, f"{url_path} 手機登入鈕未與品牌同行：brand_cy={b_cy}, acct_cy={a_cy}"
        assert ar["left"] >= br["right"] - 2, f"{url_path} 手機登入鈕應在品牌右側：brand_right={br['right']}, acct_left={ar['left']}"
        assert ar["right"] <= 391, f"{url_path} 手機登入鈕超出視口右緣：{ar['right']}"
        # 第二行：4 主入口在品牌下方，單行不折行、不超出 390px
        assert min(tops) >= br["bottom"] - 2, f"{url_path} 手機 4 入口應在第二行：pills_top={min(tops)}, brand_bottom={br['bottom']}"
        assert max(p["right"] for p in info["pills"]) <= 391, f"{url_path} 手機 4 入口超出 390px"


def boxes_overlap(a: dict, b: dict) -> bool:
    return not (
        a["x"] + a["width"] <= b["x"] + 1
        or b["x"] + b["width"] <= a["x"] + 1
        or a["y"] + a["height"] <= b["y"] + 1
        or b["y"] + b["height"] <= a["y"] + 1
    )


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
            # a. 首頁篩選連鎖、搜尋 placeholder、分類篩選、底部浮動條 + home-desktop.png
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

                    # 搜尋框 placeholder 與「分類篩選 ▾」漏斗圖示
                    assert page.locator("#q").get_attribute("placeholder") == "搜尋菜名、食材或拼音，如：高麗菜"
                    assert page.locator("#fbox > summary svg.fbox-ic").count() == 1, "分類篩選應有漏斗 SVG 圖示"
                    fsum_closed = page.locator("#fbox > summary").inner_text().strip()
                    assert "分類篩選" in fsum_closed and "▾" in fsum_closed, f"收合時應為「分類篩選 ▾」，實得 {fsum_closed}"

                    # 首頁截圖前先加 3 道菜到菜單卡展示角標，同時驗證按鈕文案「✓ 已在菜單卡」與底部浮動條不重疊卡片照片
                    cards = page.locator("#dish-grid .dish-card")
                    for idx in range(3):
                        card = cards.nth(idx)
                        btn = card.locator("[data-menu-add]")
                        btn.click()
                        page.wait_for_function(
                            "(el) => el.getAttribute('aria-pressed') === 'true'",
                            arg=btn.element_handle(),
                        )
                        assert btn.inner_text().strip() == "✓ 已在菜單卡", f"加入後應顯示「✓ 已在菜單卡」，實得 {btn.inner_text()}"
                        if idx == 0:
                            toast = page.locator("#zd-toast")
                            assert toast.is_visible(), "加入菜單卡後底部浮動條 #zd-toast 應可見"
                            in_card = toast.evaluate("el => !!el.closest('.dish-card')")
                            assert not in_card, "#zd-toast 不應位於卡片內"
                            photo = card.locator(".dc-photo")
                            if photo.count() > 0:
                                tbox = toast.bounding_box()
                                pbox = photo.bounding_box()
                                assert tbox and pbox
                                assert not boxes_overlap(tbox, pbox), f"底部浮動條 {tbox} 不應與該卡片照片 {pbox} 重疊"

                    assert page.locator("[data-menu-count]").first.inner_text().strip() == "3"
                    page.evaluate("() => window.scrollTo(0, 0)")
                    page.wait_for_timeout(200)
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

                    # 4) 收藏篩選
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

                    # 5) 分類篩選展開（▴）與 4 組選項測試
                    page.locator("#fbox > summary").click()
                    fsum_open = page.locator("#fbox > summary").inner_text().strip()
                    assert "分類篩選" in fsum_open and "▴" in fsum_open, f"展開時應為「分類篩選 ▴」，實得 {fsum_open}"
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

                    # 6) 分頁到第 2 頁
                    page1_first = page.locator("#dish-grid .dish-card").first.get_attribute("data-slug")
                    page.locator('#pager button[data-p="2"]').first.click()
                    page.wait_for_function(
                        "(orig) => { const c = document.querySelector('#dish-grid .dish-card'); return c && c.dataset.slug !== orig; }",
                        arg=page1_first,
                    )
                    assert page.locator("#dish-grid .dish-card").first.get_attribute("data-slug") != page1_first

                    assert not errs, f"有 JS 錯誤：{errs}"
                finally:
                    ctx.close()

            run_case("a. 首頁篩選連鎖與底部浮動條", case_a)

            # ----------------------------------------------------------------
            # b. 清冰箱（今天入庫、≥36px 刪除鈕一點即刪＋復原）+ fridge-desktop.png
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
                    rows = page.locator("#fr-table tbody tr")
                    assert rows.count() == 3, "新增 3 樣後資料表應為 3 列"
                    for i in range(3):
                        assert "今天入庫" in rows.nth(i).inner_text(), f"第 {i+1} 列應顯示「今天入庫」"

                    # 刪除鈕至少 36×36px，一點即刪不跳確認，且底部浮動條提供復原
                    del_btn = rows.first.locator("[data-del]")
                    dbox = del_btn.bounding_box()
                    assert dbox is not None and dbox["width"] >= 36 and dbox["height"] >= 36, f"刪除鈕應至少 36×36px，實得 {dbox}"
                    del_btn.click()
                    assert page.locator("#fr-table tbody tr").count() == 2, "點刪除鈕應一點即刪成 2 列"
                    assert page.locator("#zd-toast").is_visible() and "復原" in page.locator("#zd-toast").inner_text()

                    # 重新整理後仍保留 2 列與「今天入庫」
                    page.reload(wait_until="load")
                    wait_ready(page)
                    page.wait_for_selector("#fr-table tbody tr")
                    assert page.locator("#fr-table tbody tr").count() == 2, "重新整理後資料表應保留 2 列"
                    assert "今天入庫" in page.locator("#fr-table tbody tr").first.inner_text()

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

            run_case("b. 清冰箱（今天入庫與一點即刪）", case_b)

            # ----------------------------------------------------------------
            # c. 菜單卡（動態生鮮入庫數、0 時 disabled、已買劃線沉底、隱藏已買、清空復原）+ menu-desktop.png
            # ----------------------------------------------------------------
            def case_c():
                ctx = new_ctx(mobile=False)
                page = ctx.new_page()
                errs = attach_error_tracker(page)
                try:
                    for slug, want_n in [("baicai_lu", "1"), ("sanbei_ji", "2")]:
                        page.goto(f"{BASE}/recipes/{slug}", wait_until="load")
                        wait_ready(page)
                        page.click("#btn-add-menu")
                        page.wait_for_function("() => document.getElementById('btn-add-menu').getAttribute('aria-pressed') === 'true'")
                        assert page.locator("#btn-add-menu .kt-label").text_content().strip() == "✓ 已在菜單卡"
                        assert page.locator("[data-menu-count]").first.inner_text().strip() == want_n

                    page.goto(f"{BASE}/menu", wait_until="load")
                    wait_ready(page)
                    page.wait_for_selector("#mc-list .mc-item")
                    assert page.locator("#mc-list .mc-item").count() == 2, "菜單卡應顯示 2 道菜"
                    assert page.locator("#mc-groups .sl-row").count() > 0, "彙整清單應有項目"
                    assert page.locator('input[type="search"], #dyn-finder, #fbox').count() == 0

                    # N=0 時主按鈕 disabled
                    restock = page.locator("#mc-restock-btn")
                    assert restock.is_visible() and restock.is_disabled(), "未勾選生鮮時入庫鈕應為 disabled"
                    assert "先勾選買到的生鮮" in restock.inner_text()

                    # 勾選非生鮮（調味料／油品／高湯等 data-fresh="0"）不應計入生鮮數
                    non_fresh = page.locator('#mc-groups li[data-fresh="0"] input[data-bought]')
                    if non_fresh.count() > 0:
                        nf_ci = non_fresh.first.get_attribute("data-bought")
                        page.locator(f'#mc-groups input[data-bought="{nf_ci}"]').check()
                        page.wait_for_timeout(150)
                        assert restock.is_disabled(), "只勾選非生鮮調味品時，生鮮入庫鈕仍應 disabled"
                        page.locator(f'#mc-groups input[data-bought="{nf_ci}"]').uncheck()
                        page.wait_for_timeout(150)

                    # 在同一個生鮮分區（例如蔬菜）勾選前 2 樣 → 應顯示「把已買的 2 樣生鮮入庫」，且已買劃線＋半透明＋沉底
                    veg_group = page.locator('#mc-groups .shop-g').first
                    first_fresh_ci = veg_group.locator('li[data-fresh="1"] input[data-bought]').first.get_attribute("data-bought")
                    veg_group.locator(f'input[data-bought="{first_fresh_ci}"]').check()
                    page.wait_for_function("() => document.getElementById('mc-restock-btn').textContent.includes('把已買的 1 樣生鮮入庫')")
                    assert not restock.is_disabled()

                    second_fresh_ci = veg_group.locator('li[data-fresh="1"]:not(.is-bought) input[data-bought]').first.get_attribute("data-bought")
                    veg_group.locator(f'input[data-bought="{second_fresh_ci}"]').check()
                    page.wait_for_function("() => document.getElementById('mc-restock-btn').textContent.includes('把已買的 2 樣生鮮入庫')")

                    # 驗證劃線、半透明與沉底（所有 .is-bought 都排在未勾選後面）
                    sink_check = veg_group.evaluate(
                        """(g) => {
                          const rows = [...g.querySelectorAll('ul.shop-list > li.sl-row')];
                          const flags = rows.map(li => li.classList.contains('is-bought'));
                          const firstBought = flags.indexOf(true);
                          const allAtBottom = firstBought >= 0 && flags.slice(firstBought).every(Boolean);
                          const boughtLi = rows[firstBought];
                          const op = parseFloat(getComputedStyle(boughtLi).opacity);
                          const td = getComputedStyle(boughtLi.querySelector('.sl-nm')).textDecorationLine;
                          return { allAtBottom, op, td, flags };
                        }"""
                    )
                    assert sink_check["allAtBottom"], f"已買品項應沉底：{sink_check['flags']}"
                    assert sink_check["op"] < 0.9, f"已買品項應半透明：{sink_check['op']}"
                    assert "line-through" in sink_check["td"], f"已買品項應有劃線：{sink_check['td']}"

                    # 截圖 menu-desktop.png（展示已買劃線沉底＋動態入庫鈕）
                    page.screenshot(path=str(SHOT_DIR / "menu-desktop.png"), full_page=True)

                    # 「隱藏已買」切換開關
                    page.check("#mc-hide-bought")
                    page.wait_for_timeout(150)
                    assert page.locator("#mc-groups li.sl-row.is-bought:visible").count() == 0, "開啟隱藏已買後不應顯示已買列"
                    page.uncheck("#mc-hide-bought")
                    page.wait_for_timeout(150)
                    assert page.locator("#mc-groups li.sl-row.is-bought:visible").count() >= 2

                    # 按下生鮮入庫 → 寫入本機清冰箱並記錄「今天入庫」
                    restock.click()
                    page.wait_for_timeout(350)
                    assert page.locator("#zd-toast").is_visible()

                    # 調整第一道菜份數，再按「清空菜單卡」→ 透過底部浮動條「復原」完整恢復含份數
                    first_item = page.locator("#mc-list .mc-item").first
                    ppl_before = first_item.locator(".mc-ppl-v").inner_text().strip()
                    first_item.locator('button[data-step="1"]').click()
                    page.wait_for_timeout(150)
                    ppl_after = first_item.locator(".mc-ppl-v").inner_text().strip()
                    assert ppl_after != ppl_before, f"份數調整無效：{ppl_before} -> {ppl_after}"

                    page.click("#mc-clear")
                    page.wait_for_function("() => document.querySelectorAll('#mc-list .mc-item').length === 0")
                    assert page.locator("#zd-toast").is_visible() and "復原" in page.locator("#zd-toast").inner_text()
                    page.locator("#zd-toast .zd-toast-act").click()
                    page.wait_for_function("() => document.querySelectorAll('#mc-list .mc-item').length === 2")
                    assert page.locator("#mc-list .mc-item").first.locator(".mc-ppl-v").inner_text().strip() == ppl_after, "復原後份數應完整回來"

                    # /shopping 與 /week-menu 導向 /menu
                    for old_path in ["/shopping", "/week-menu"]:
                        page.goto(f"{BASE}{old_path}", wait_until="load")
                        wait_ready(page)
                        assert page.url.rstrip("/").endswith("/menu"), f"{old_path} 應導向 /menu，實得 {page.url}"

                    assert not errs, f"有 JS 錯誤：{errs}"
                finally:
                    ctx.close()

            run_case("c. 菜單卡（生鮮計數、劃線沉底與清空復原）", case_c)

            # ----------------------------------------------------------------
            # d. 詳頁（採買精簡、Cache-Control、無個人狀態 HTML、量匙換算 dialog）
            # ----------------------------------------------------------------
            def case_d():
                ctx = new_ctx(mobile=False)
                page = ctx.new_page()
                errs = attach_error_tracker(page)
                try:
                    # 註冊並登入測試帳號，驗證 /recipes/:slug HTML 不帶登入者名且帶邊緣快取標頭
                    reg_res = ctx.request.post(
                        f"{BASE}/api/auth/register",
                        data={"username": "pw_chef", "display_name": "小廚神", "password": "password123", "household_name": "神廚之家"},
                    )
                    assert reg_res.status == 201, f"測試帳號註冊失敗：{reg_res.status}"

                    resp = page.goto(f"{BASE}/recipes/baicai_lu", wait_until="load")
                    assert resp is not None and resp.status == 200
                    cc = resp.headers.get("cache-control", "")
                    assert "s-maxage=" in cc and "stale-while-revalidate=" in cc, f"/recipes/baicai_lu Cache-Control 異常：{cc}"
                    raw_html = resp.text()
                    assert "小廚神" not in raw_html and "神廚之家" not in raw_html, "詳頁 HTML 不得包含登入使用者名或家庭名"
                    assert "data-logged-in" not in raw_html, "詳頁 HTML 不得包含 data-logged-in"

                    wait_ready(page)
                    # 前端 /api/auth/me 應把頂欄帳號鈕換成頭像＋綠點，title 帶「名字・家庭名」
                    page.wait_for_selector(".top-acct.is-in .top-acct-avatar")
                    assert page.locator(".top-acct .top-acct-dot").count() == 1
                    assert page.locator(".top-acct").get_attribute("title") == "小廚神・神廚之家"

                    assert page.locator("#sv-h").count() == 0, "詳頁不應有 #sv-h"
                    assert page.locator("#shop-h").inner_text().strip() == "採買", "詳頁採買標題應為「採買」"
                    jump_labels = page.evaluate("() => [...document.querySelectorAll('.hero .jump a')].map(a => a.textContent.trim())")
                    assert jump_labels == ["材料", "採買", "流程", "步驟", "參考"], f"詳頁分頁標籤應為精簡 5 項，實得 {jump_labels}"

                    # 開啟量匙換算 dialog
                    page.click("#btn-conv")
                    page.wait_for_timeout(200)
                    assert page.evaluate("() => document.getElementById('conv-dialog').open") is True
                    page.screenshot(path=str(SHOT_DIR / "recipe-desktop-conv-modal.png"))
                    page.click("#conv-close")
                    page.wait_for_timeout(150)
                    assert page.evaluate("() => document.getElementById('conv-dialog').open") is False

                    page.click("#btn-conv")
                    page.wait_for_timeout(150)
                    page.keyboard.press("Escape")
                    page.wait_for_timeout(150)
                    assert page.evaluate("() => document.getElementById('conv-dialog').open") is False

                    assert not errs, f"有 JS 錯誤：{errs}"
                finally:
                    ctx.close()

            run_case("d. 詳頁快取、無個人狀態 HTML 與量匙換算", case_d)

            # ----------------------------------------------------------------
            # e. 桌機 1280×800（#kt-dock 三鍵文案）+ recipe-desktop.png & recipe-desktop-dock-hover.png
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
                    assert 1220 <= box["x"] + box["width"] <= 1280
                    assert abs((box["y"] + box["height"] / 2) - 400) <= 60

                    op0 = float(dock.evaluate("el => getComputedStyle(el).opacity"))
                    assert op0 < 1.0
                    assert not page.locator("#kt-dock .kt-label").first.is_visible()

                    page.screenshot(path=str(SHOT_DIR / "recipe-desktop.png"))

                    dock.hover()
                    page.wait_for_timeout(300)
                    assert abs(float(dock.evaluate("el => getComputedStyle(el).opacity")) - 1.0) < 0.01
                    labels = [page.locator("#kt-dock .kt-label").nth(i).inner_text().strip() for i in range(3)]
                    assert labels == ["螢幕常亮", "收藏", "加入菜單卡"], f"桌機三鍵文案不符：{labels}"

                    page.screenshot(path=str(SHOT_DIR / "recipe-desktop-dock-hover.png"))

                    page.click("#btn-wakelock")
                    page.wait_for_timeout(150)
                    assert page.locator("#btn-wakelock").get_attribute("aria-pressed") == "true"
                    assert dock.evaluate("el => el.classList.contains('is-awake')") is True
                    page.click("#btn-wakelock")
                    page.wait_for_timeout(150)
                    assert page.locator("#btn-wakelock").get_attribute("aria-pressed") == "false"

                    page.click("#btn-fav")
                    assert page.locator("#btn-fav").get_attribute("aria-pressed") == "true"
                    assert page.locator("#btn-fav .kt-label").text_content().strip() == "★ 已收藏"
                    page.click("#btn-fav")
                    assert page.locator("#btn-fav").get_attribute("aria-pressed") == "false"

                    page.click("#btn-add-menu")
                    page.wait_for_function("() => document.getElementById('btn-add-menu').getAttribute('aria-pressed') === 'true'")
                    assert page.locator("#btn-add-menu .kt-label").text_content().strip() == "✓ 已在菜單卡"
                    page.click("#btn-add-menu")
                    page.wait_for_function("() => document.getElementById('btn-add-menu').getAttribute('aria-pressed') === 'false'")

                    assert not errs, f"有 JS 錯誤：{errs}"
                finally:
                    ctx.close()

            run_case("e. 桌機 1280×800 廚房工具列", case_e)

            # ----------------------------------------------------------------
            # f. 手機 390×844（分頁單行、≥52px 固定列、三鍵文案、浮動條位置 + mobile screenshots）
            # ----------------------------------------------------------------
            def case_f():
                ctx = new_ctx(mobile=True)
                page = ctx.new_page()
                errs = attach_error_tracker(page)
                try:
                    # 首頁手機版：加 3 道菜展示角標，拍 home-mobile.png
                    page.goto(f"{BASE}/", wait_until="load")
                    wait_ready(page)
                    page.wait_for_selector("[data-menu-add]")
                    for i in range(3):
                        page.locator("[data-menu-add]").nth(i).click()
                    page.wait_for_function("() => document.querySelector('[data-menu-count]').textContent.trim() === '3'")
                    page.evaluate("() => window.scrollTo(0, 0)")
                    page.wait_for_timeout(250)
                    page.screenshot(path=str(SHOT_DIR / "home-mobile.png"))

                    # 清掉這 3 道以便詳頁與菜單卡乾淨測試
                    page.evaluate("() => localStorage.removeItem('zd_menu_card_v1')")

                    # 食譜詳頁手機版 + recipe-mobile.png
                    page.goto(f"{BASE}/recipes/baicai_lu", wait_until="load")
                    wait_ready(page)
                    # 手機分頁標籤必須單行不折行
                    jump_tops = page.evaluate("() => [...document.querySelectorAll('.hero .jump a')].map(a => Math.round(a.getBoundingClientRect().top))")
                    assert max(jump_tops) - min(jump_tops) <= 2, f"手機詳頁分頁標籤折行了：{jump_tops}"

                    dock = page.locator("#kt-dock")
                    box = dock.bounding_box()
                    assert box is not None, "手機版 #kt-dock 應可見"
                    assert abs((box["y"] + box["height"]) - 844) <= 2, f"手機版 dock 應貼齊底部 844，實得 {box['y'] + box['height']}"
                    assert 52 <= box["height"] <= 58, f"手機版 dock 高度應 ≥52（52–56px），實得 {box['height']}"
                    assert abs(box["width"] - 390) <= 2
                    m_labels = [page.locator("#kt-dock .kt-label").nth(i).inner_text().strip() for i in range(3)]
                    assert m_labels == ["螢幕常亮", "收藏", "加入菜單卡"], f"手機三鍵文案不符：{m_labels}"

                    page.screenshot(path=str(SHOT_DIR / "recipe-mobile.png"))

                    # 詳頁加入菜單卡：按鈕變「✓ 已在菜單卡」且浮動條在固定列上方
                    page.click("#btn-add-menu")
                    page.wait_for_function("() => document.getElementById('btn-add-menu').getAttribute('aria-pressed') === 'true'")
                    assert page.locator("#btn-add-menu .kt-label").inner_text().strip() == "✓ 已在菜單卡"
                    tbox = page.locator("#zd-toast").bounding_box()
                    assert tbox is not None, "詳頁底部浮動條應顯示"
                    assert tbox["y"] + tbox["height"] <= box["y"] + 1, f"詳頁浮動條底緣 {tbox['y'] + tbox['height']} 應在固定列上方 {box['y']}"

                    # 捲到底時 footer 底緣不被 dock 蓋住
                    page.evaluate("() => window.scrollTo(0, document.body.scrollHeight)")
                    page.wait_for_timeout(200)
                    footer_box = page.locator("footer.zd-footer").bounding_box()
                    dock_box2 = dock.bounding_box()
                    assert footer_box is not None and dock_box2 is not None
                    assert footer_box["y"] + footer_box["height"] <= dock_box2["y"] + 1

                    # 再加一道菜並勾選 2 樣生鮮拍 menu-mobile.png
                    page.goto(f"{BASE}/recipes/sanbei_ji", wait_until="load")
                    wait_ready(page)
                    page.click("#btn-add-menu")
                    page.wait_for_function("() => document.getElementById('btn-add-menu').getAttribute('aria-pressed') === 'true'")
                    page.goto(f"{BASE}/menu", wait_until="load")
                    wait_ready(page)
                    page.wait_for_selector("#mc-groups li[data-fresh='1'] input[data-bought]")
                    fresh_cis = page.evaluate(
                        """() => [...document.querySelectorAll('#mc-groups li[data-fresh="1"] input[data-bought]')]
                          .slice(0, 2)
                          .map(el => el.dataset.bought)"""
                    )
                    for ci in fresh_cis:
                        page.locator(f'#mc-groups input[data-bought="{ci}"]').check()
                        page.wait_for_timeout(150)
                    page.screenshot(path=str(SHOT_DIR / "menu-mobile.png"), full_page=True)

                    # 清冰箱手機版（今天入庫＋大刪除鈕＋結果）→ fridge-mobile.png
                    page.goto(f"{BASE}/fridge", wait_until="load")
                    wait_ready(page)
                    page.wait_for_selector("#fr-quick .fr-q-b")
                    for item in ["雞腿", "番茄"]:
                        page.fill("#fr-q", item)
                        page.click("#fr-add")
                    assert "今天入庫" in page.locator("#fr-table tbody tr").first.inner_text()
                    page.click("#fr-go")
                    page.wait_for_selector("#fr-out .dish-grid .dish-card .fr-need")
                    page.evaluate("() => window.scrollTo(0, 0)")
                    page.wait_for_timeout(200)
                    page.screenshot(path=str(SHOT_DIR / "fridge-mobile.png"), full_page=True)

                    assert not errs, f"有 JS 錯誤：{errs}"
                finally:
                    ctx.close()

            run_case("f. 手機 390×844 詳頁、浮動條與各頁版面", case_f)

            # ----------------------------------------------------------------
            # g. 料理學與轉址／404
            # ----------------------------------------------------------------
            def case_g():
                ctx = new_ctx(mobile=False)
                page = ctx.new_page()
                errs = attach_error_tracker(page)
                try:
                    for path_str in ["/explore/", "/explore/cn8.html", "/explore/west20.html", "/explore/basics"]:
                        resp = page.goto(f"{BASE}{path_str}", wait_until="load")
                        assert resp is not None and resp.status == 200
                        wait_ready(page)
                        assert page.locator("#explore-tabs .xt-l1 a").count() == 2
                        assert page.locator("#explore-tabs .xt-l2 a").count() == 3
                        if path_str == "/explore/":
                            page.screenshot(path=str(SHOT_DIR / "explore-overview-desktop.png"))
                        elif path_str == "/explore/basics":
                            page.screenshot(path=str(SHOT_DIR / "explore-basics-desktop.png"))

                    page.goto(f"{BASE}/seasonings", wait_until="load")
                    wait_ready(page)
                    assert "/explore/basics" in page.url and page.url.endswith("#seasonings")
                    assert ctx.request.get(f"{BASE}/analytics").status == 404
                    assert not errs, f"有 JS 錯誤：{errs}"
                finally:
                    ctx.close()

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
            # h. 全站共用頂欄：桌機＋手機（品牌列右登入＋第二行 4 入口單行）
            # ----------------------------------------------------------------
            def case_h():
                for mobile in (False, True):
                    ctx = new_ctx(mobile=mobile)
                    page = ctx.new_page()
                    errs = attach_error_tracker(page)
                    try:
                        for path_str in ["/", "/explore/", "/fridge", "/menu", "/recipes/baicai_lu", "/explore/basics"]:
                            page.goto(f"{BASE}{path_str}", wait_until="load")
                            wait_ready(page, extra_ms=100)
                            check_nav_on_page(page, path_str, mobile=mobile)
                        assert not errs, f"有 JS 錯誤：{errs}"
                    finally:
                        ctx.close()

            run_case("h. 全站統一頂欄（桌機＋手機兩行結構）", case_h)

            # ----------------------------------------------------------------
            # i. 角標 0→1 膠囊寬度不變、跨頁同步與 Service Worker 註冊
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

                for mobile in (False, True):
                    tag = "手機" if mobile else "桌機"
                    ctx = new_ctx(mobile=mobile)
                    page = ctx.new_page()
                    errs = attach_error_tracker(page)
                    try:
                        # 驗證 /sw.js 200 且 content-type 為 application/javascript
                        if not mobile:
                            sw_res = ctx.request.get(f"{BASE}/sw.js")
                            assert sw_res.status == 200, f"/sw.js 應回 200，實得 {sw_res.status}"
                            assert "javascript" in (sw_res.headers.get("content-type") or "").lower()
                            assert sw_res.headers.get("cache-control") == "no-cache"

                        page.goto(f"{BASE}/", wait_until="load")
                        wait_ready(page)
                        expect_badge(page, 0, tag + " 食譜庫（初始）")

                        # 驗證 Service Worker 註冊成功
                        if not mobile:
                            sw_url = page.evaluate(
                                """async () => {
                                  if (!('serviceWorker' in navigator)) return 'unsupported';
                                  const reg = await navigator.serviceWorker.ready;
                                  return (reg.active && reg.active.scriptURL) || '';
                                }"""
                            )
                            assert sw_url.endswith("/sw.js"), f"Service Worker 未註冊成功：{sw_url}"

                        # 量測角標 0→1 時「菜單卡」膠囊寬度完全不變
                        menu_pill = page.locator("a.zd-top-pill[href='/menu']")
                        w0 = menu_pill.bounding_box()["width"]

                        page.wait_for_selector("[data-menu-add]")
                        btns = page.locator("[data-menu-add]")
                        slugs = [btns.nth(i).get_attribute("data-menu-add") for i in range(btns.count())]
                        assert len(slugs) >= 3
                        page.locator(f'[data-menu-add="{slugs[0]}"]').click()
                        expect_badge(page, 1, f"{tag} 加入第 1 道")
                        w1 = menu_pill.bounding_box()["width"]
                        assert abs(w1 - w0) <= 0.5, f"{tag} 角標 0→1 時「菜單卡」膠囊寬度變動：{w0} -> {w1}"

                        for i in range(1, 3):
                            page.locator(f'[data-menu-add="{slugs[i]}"]').click()
                            expect_badge(page, i + 1, f"{tag} 加入第 {i+1} 道")

                        page.evaluate("() => window.scrollTo(0, 0)")
                        page.wait_for_timeout(300)
                        page.screenshot(path=str(SHOT_DIR / ("nav-badge-mobile.png" if mobile else "nav-badge-desktop.png")))

                        for path_str in ["/explore/", "/explore/cn8.html", "/explore/west20.html", "/explore/basics", "/fridge", "/menu", f"/recipes/{slugs[0]}"]:
                            page.goto(f"{BASE}{path_str}", wait_until="load")
                            wait_ready(page)
                            expect_badge(page, 3, f"{tag} {path_str}")
                            check_nav_on_page(page, path_str, mobile=mobile)

                        # 跨分頁同步歸零測試
                        page.goto(f"{BASE}/menu", wait_until="load")
                        wait_ready(page)
                        other = ctx.new_page()
                        other.goto(f"{BASE}/", wait_until="load")
                        wait_ready(other)
                        expect_badge(other, 3, tag + " 另一分頁")
                        for s in slugs[:3]:
                            other.locator(f'[data-menu-add="{s}"]').click()
                        expect_badge(other, 0, tag + " 另一分頁全移除")
                        expect_badge(page, 0, tag + " 菜單卡分頁同步歸零")
                        other.close()

                        assert not errs, f"有 JS 錯誤：{errs}"
                    finally:
                        ctx.close()

            run_case("i. 角標定寬、跨頁同步與 Service Worker", case_i)

            # ----------------------------------------------------------------
            # j. 頂欄內層與主內容欄左右切齊（1920×1080）、1024／1280／390 頂欄不換行不擠壓
            # ----------------------------------------------------------------
            ALIGN_JS = """() => {
              const q = (s) => document.querySelector(s);
              const R = (e) => { const b = e.getBoundingClientRect(); return [b.left, b.right]; };
              const wrap = q('main.wrap'), wc = getComputedStyle(wrap), wb = wrap.getBoundingClientRect();
              const brand = q('.zd-top-brand').getBoundingClientRect();
              const acct = q('.top-acct').getBoundingClientRect();
              const pills = [...document.querySelectorAll('.zd-top-nav .zd-top-pill')];
              const pillTops = new Set(pills.map((e) => Math.round(e.getBoundingClientRect().top)));
              const clipped = pills.filter((e) => { const cs = getComputedStyle(e); const clips = cs.overflowX !== 'visible' || cs.textOverflow === 'ellipsis'; return clips && e.scrollWidth > e.clientWidth + 1; }).map((e) => e.textContent.trim());
              const nav = q('.zd-top-nav').getBoundingClientRect();
              return {
                bar: R(q('.zd-top')), topIn: R(q('.zd-top-in')), wrap: R(wrap),
                brandL: brand.left, acctR: acct.right,
                contentL: wb.left + parseFloat(wc.paddingLeft),
                contentR: wb.right - parseFloat(wc.paddingRight),
                pillRows: pillTops.size, clipped,
                brandNavOverlap: brand.right > nav.left + 0.5 && Math.abs(brand.top - nav.top) < 20,
                navAcctOverlap: nav.right > acct.left + 0.5 && Math.abs(nav.top - acct.top) < 20,
                overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
                badge: (() => { const b = q('[data-menu-count]'); return b && !b.hidden ? b.textContent.trim() : '0'; })(),
              };
            }"""
            LOGIN_MOCK = """() => { const a = document.querySelector('.top-acct'); a.classList.add('is-in'); a.innerHTML = '<span class="top-acct-avatar" aria-hidden="true">振<span class="top-acct-dot" aria-hidden="true"></span></span><span class="top-acct-name">振達的家庭廚房</span>'; }"""

            def case_j():
                paths = ["/", "/explore/", "/explore/cn8.html", "/explore/west20.html", "/explore/basics", "/fridge", "/menu", "/recipes/sanbei_ji"]
                sizes = [(1920, 1080), (1280, 800), (1024, 768), (390, 844)]
                for (w, h) in sizes:
                    ctx = browser.new_context(
                        viewport={"width": w, "height": h},
                        is_mobile=(w == 390), has_touch=(w == 390), locale="zh-TW",
                    )
                    ctx.add_init_script(WAKELOCK_STUB)
                    page = ctx.new_page()
                    errs = attach_error_tracker(page)
                    try:
                        # 先在首頁加入 3 道菜，讓菜單卡角標出現
                        page.goto(f"{BASE}/", wait_until="load")
                        wait_ready(page)
                        page.wait_for_selector("[data-menu-add]")
                        btns = page.locator("[data-menu-add]")
                        for i in range(3):
                            btns.nth(i).click()
                        page.wait_for_timeout(200)
                        for login in (False, True):
                            for path_str in paths:
                                page.goto(f"{BASE}{path_str}", wait_until="load")
                                wait_ready(page, extra_ms=100)
                                if login:
                                    page.evaluate(LOGIN_MOCK)
                                m = page.evaluate(ALIGN_JS)
                                tag = f"{w}×{h} {'登入' if login else '未登入'} {path_str}"
                                assert m["badge"] == "3", f"{tag} 菜單卡角標應為 3，實得 {m['badge']}"
                                assert abs(m["bar"][0]) <= 0.5 and abs(m["bar"][1] - w) <= 0.5, f"{tag} 頂欄背景條應滿版：{m['bar']}"
                                assert abs(m["topIn"][0] - m["wrap"][0]) <= 1 and abs(m["topIn"][1] - m["wrap"][1]) <= 1, (
                                    f"{tag} 頂欄內層 {m['topIn']} 未與主內容欄 {m['wrap']} 左右切齊"
                                )
                                assert abs(m["brandL"] - m["contentL"]) <= 1, f"{tag} Logo 左緣 {m['brandL']} 未對齊內容左緣 {m['contentL']}"
                                if not (path_str.startswith("/recipes/") and 900 <= w <= 1120):
                                    assert abs(m["acctR"] - m["contentR"]) <= 1, f"{tag} 登入鈕右緣 {m['acctR']} 未對齊內容右緣 {m['contentR']}"
                                assert m["pillRows"] == 1, f"{tag} 頂欄 4 主入口換行"
                                assert not m["clipped"], f"{tag} 頂欄文字被截斷：{m['clipped']}"
                                assert not m["brandNavOverlap"] and not m["navAcctOverlap"], f"{tag} 頂欄元素互相擠壓"
                                assert not m["overflowX"], f"{tag} 出現橫向捲動"
                                if w >= 761:
                                    tops = page.evaluate("() => [...document.querySelectorAll('.zd-top-in > *')].map(e => Math.round(e.getBoundingClientRect().top))")
                                    assert max(tops) - min(tops) <= 4, f"{tag} 桌機頂欄不應換成兩行：{tops}"
                        # 清掉菜單卡，避免影響其他情境
                        page.goto(f"{BASE}/", wait_until="load")
                        wait_ready(page)
                        btns = page.locator("[data-menu-add]")
                        for i in range(3):
                            btns.nth(i).click()
                        assert not errs, f"{w}×{h} 有 JS 錯誤：{errs}"
                    finally:
                        ctx.close()

            run_case("j. 頂欄內層對齊主內容欄（1920）與 1024／1280／390 不換行", case_j)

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
        "nav-badge-desktop.png",
        "nav-badge-mobile.png",
    ]
    missing_shots = [s for s in expected_shots if not (SHOT_DIR / s).exists()]
    if missing_shots:
        print(f"缺少截圖：{missing_shots}")
        return 1
    print(f"已產出 {len(expected_shots)} 張截圖於 {SHOT_DIR}")
    return 0 if passed == total else 1


if __name__ == "__main__":
    raise SystemExit(main())
