#!/usr/bin/env python3
"""振達廚房 v2 Tonight Polish 動態網站 Playwright 實測與截圖腳本。

事前準備：
  npm --prefix app run prepare:assets

腳本會自動複製 app/.sync-cache/test.sqlite 到暫存檔，以 PORT=8799 啟動
node --experimental-strip-types app/scripts/local-preview.ts，執行完整測項並產出截圖至
/workspace/cooking-system/v2-tonight-polish-screenshots/，結束時一定關閉伺服器並清除暫存檔。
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
SHOT_DIR = Path("/workspace/cooking-system/v2-tonight-polish-screenshots")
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
        b_cy = (br["top"] + br["bottom"]) / 2
        a_cy = (ar["top"] + ar["bottom"]) / 2
        assert abs(b_cy - a_cy) <= 12, f"{url_path} 手機登入鈕未與品牌同行：brand_cy={b_cy}, acct_cy={a_cy}"
        assert ar["left"] >= br["right"] - 2, f"{url_path} 手機登入鈕應在品牌右側：brand_right={br['right']}, acct_left={ar['left']}"
        assert ar["right"] <= 391, f"{url_path} 手機登入鈕超出視口右緣：{ar['right']}"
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

            def attach_error_tracker(page):
                errs = []
                page.on("pageerror", lambda e: errs.append(f"pageerror: {e}"))
                page.on("console", lambda m: errs.append(f"console.error: {m.text}") if m.type == "error" else None)
                return errs

            # ----------------------------------------------------------------
            # a. 首頁 1920×1080：Hero 精簡、30 分鐘／我的收藏膠囊同高、排序在右、無限捲動、回到最上 + home-1920.png
            # ----------------------------------------------------------------
            def case_a():
                ctx = new_ctx(mobile=False, width=1920, height=1080)
                page = ctx.new_page()
                errs = attach_error_tracker(page)
                try:
                    page.goto(f"{BASE}/", wait_until="load")
                    wait_ready(page)

                    # 1) Hero 無兩行說明
                    hero_text = page.locator("header.home-hero").inner_text()
                    assert "465 道家常菜" in hero_text and "今天做哪一道？" in hero_text, f"Hero 文案異常：{hero_text}"
                    assert "從白菜滷" not in hero_text and page.locator("header.home-hero .intro").count() == 0, "Hero 不應再有兩行說明"
                    assert page.locator(".tag-pick").count() == 0, "卡片不應再有家常精選晶片"

                    total_text = page.locator("#result-n").inner_text().strip()
                    assert total_text == "找到 465 道", f"首頁筆數應只顯示「找到 465 道」，實得 {total_text}"
                    assert page.locator("#pager").count() == 0, "首頁不應再有分頁列 #pager"
                    assert "上一頁" not in page.content() and "下一頁" not in page.content(), "首頁不應有上一頁／下一頁"

                    # 2) 30 分鐘上桌與我的收藏膠囊同 class 同高，排序在最右側
                    tb = page.evaluate(
                        """() => {
                          const q = document.getElementById('f-quick');
                          const f = document.getElementById('f-fav');
                          const s = document.querySelector('.app-toolbar .app-sort');
                          const qr = q.getBoundingClientRect(), fr = f.getBoundingClientRect(), sr = s.getBoundingClientRect();
                          return {
                            qClass: q.className, fClass: f.className,
                            qRect: { left: qr.left, right: qr.right, top: qr.top, height: qr.height },
                            fRect: { left: fr.left, right: fr.right, top: fr.top, height: fr.height },
                            sRect: { left: sr.left, right: sr.right, top: sr.top, height: sr.height },
                          };
                        }"""
                    )
                    assert tb["qClass"] == tb["fClass"] and "tool-pill" in tb["qClass"], f"兩顆膠囊應共用同 class：{tb}"
                    assert abs(tb["qRect"]["height"] - tb["fRect"]["height"]) <= 1.0, f"兩顆膠囊應同高：{tb['qRect']} vs {tb['fRect']}"
                    assert tb["qRect"]["left"] < tb["fRect"]["left"] < tb["sRect"]["left"], f"順序應為 30 分鐘 → 我的收藏 → 排序：{tb}"
                    assert abs(tb["qRect"]["top"] - tb["sRect"]["top"]) <= 12, f"桌機排序應與膠囊同列靠右：{tb}"

                    # 首頁截圖前先加 3 道菜到菜單卡展示角標
                    cards = page.locator("#dish-grid .dish-card")
                    for idx in range(3):
                        card = cards.nth(idx)
                        btn = card.locator("[data-menu-add]")
                        btn.click()
                        page.wait_for_function(
                            "(el) => el.getAttribute('aria-pressed') === 'true'",
                            arg=btn.element_handle(),
                        )
                        assert btn.inner_text().strip() == "✓ 已在菜單卡"
                        if idx == 0:
                            toast = page.locator("#zd-toast")
                            assert toast.is_visible(), "#zd-toast 應可見"
                            photo = card.locator(".dc-photo")
                            if photo.count() > 0:
                                assert not boxes_overlap(toast.bounding_box(), photo.bounding_box()), "toast 不應蓋住卡片照片"

                    assert page.locator("[data-menu-count]").first.inner_text().strip() == "3"
                    page.evaluate("() => window.scrollTo(0, 0)")
                    page.wait_for_timeout(200)
                    page.screenshot(path=str(SHOT_DIR / "home-1920-fold.png"))
                    page.screenshot(path=str(SHOT_DIR / "home-1920.png"), full_page=True)

                    # 3) 點 30 分鐘上桌：筆數減少且 > 0
                    page.click("#f-quick")
                    page.wait_for_function("() => { const t = document.getElementById('result-n').textContent; return /找到\\s+\\d+\\s+道/.test(t) && !t.includes('465'); }")
                    quick_n = parse_result_n(page.locator("#result-n").inner_text())
                    assert 0 < quick_n < 465, f"點 30 分鐘上桌後筆數應減少且 > 0，實得 {quick_n}"
                    assert "quick=30" in page.url, f"點 30 分鐘上桌後網址應含 quick=30：{page.url}"
                    page.click("#f-quick")
                    page.wait_for_function("() => document.getElementById('result-n').textContent.includes('465')")

                    # 4) Infinite Scroll：捲到底後卡片數增加，且在較小子集捲到底出現「已顯示全部」
                    count0 = page.locator("#dish-grid .dish-card").count()
                    assert count0 == 24, f"初始應載入 24 張卡，實得 {count0}"
                    page.evaluate("() => window.scrollTo(0, document.body.scrollHeight)")
                    page.wait_for_function("() => document.querySelectorAll('#dish-grid .dish-card').length > 24", timeout=8000)
                    count1 = page.locator("#dish-grid .dish-card").count()
                    assert count1 > 24, f"捲到底後卡片數應增加，實得 {count1}"

                    # 回到最上按鈕在捲動超過 1 個視口高度後出現，點擊回頂
                    page.wait_for_function("() => { const b = document.getElementById('zd-back-top'); return b && b.classList.contains('is-show'); }", timeout=5000)
                    page.click("#zd-back-top")
                    page.wait_for_function("() => window.scrollY < 40", timeout=5000)

                    # 切到一個中量篩選（例如搜尋「雞」或 30~50 道左右）驗證捲到底顯示「已顯示全部 N 道家常菜」
                    page.fill("#q", "豆腐")
                    page.wait_for_function("() => { const t = document.getElementById('result-n').textContent; return /找到\\s+\\d+\\s+道/.test(t) && !t.includes('465'); }")
                    tofu_n = parse_result_n(page.locator("#result-n").inner_text())
                    assert tofu_n > 0
                    for _ in range(10):
                        done = page.evaluate("() => (document.getElementById('feed-status').textContent || '').includes('已顯示全部')")
                        if done:
                            break
                        page.evaluate("() => window.scrollTo(0, document.body.scrollHeight)")
                        page.wait_for_timeout(350)
                    feed_txt = page.locator("#feed-status").inner_text().strip()
                    assert f"已顯示全部 {tofu_n} 道家常菜" in feed_txt, f"捲到底應出現已顯示全部提示，實得：{feed_txt}"
                    page.click("#q-clear")
                    page.wait_for_function("() => document.getElementById('result-n').textContent.includes('465')")

                    # 5) 收藏篩選（本機）
                    page.goto(f"{BASE}/recipes/baicai_lu", wait_until="load")
                    wait_ready(page)
                    page.click("#btn-fav")
                    assert page.locator("#btn-fav").get_attribute("aria-pressed") == "true"
                    page.goto(f"{BASE}/", wait_until="load")
                    wait_ready(page)
                    page.click("#f-fav")
                    page.wait_for_function("() => document.getElementById('result-n').textContent.includes('找到 1 道')")
                    assert page.locator("#dish-grid .dish-card").count() == 1
                    assert page.locator("#dish-grid .dish-card").first.get_attribute("data-slug") == "baicai_lu"
                    page.click("#f-fav")
                    page.wait_for_function("() => document.getElementById('result-n').textContent.includes('465')")

                    # 6) 舊網址 /?collection=家常精選 不可壞掉
                    page.goto(f"{BASE}/?collection=%E5%AE%B6%E5%B8%B8%E7%B2%BE%E9%81%B8", wait_until="load")
                    wait_ready(page)
                    assert parse_result_n(page.locator("#result-n").inner_text()) > 0

                    assert not errs, f"有 JS 錯誤：{errs}"
                finally:
                    ctx.close()

            run_case("a. 首頁 Hero、30 分鐘膠囊、無限捲動與回到最上", case_a)

            # ----------------------------------------------------------------
            # b. 料理學 /explore/ 三頁與 /explore/basics：對齊、四把鑰匙四色、調味料兩欄、基礎構成浮層＋篩選跳轉
            # ----------------------------------------------------------------
            def case_b():
                ctx = new_ctx(mobile=False, width=1920, height=1080)
                page = ctx.new_page()
                errs = attach_error_tracker(page)
                try:
                    # 1) /explore/ 前導總覽
                    page.goto(f"{BASE}/explore/", wait_until="load")
                    wait_ready(page)
                    ov = page.evaluate(
                        """() => {
                          const brandL = document.querySelector('.zd-top-brand').getBoundingClientRect().left;
                          const xtL1 = document.querySelector('.xt-l1').getBoundingClientRect().left;
                          const xtL2 = document.querySelector('.xt-l2').getBoundingClientRect().left;
                          const wrap = document.querySelector('main.wrap');
                          const wc = getComputedStyle(wrap);
                          const contentL = wrap.getBoundingClientRect().left + parseFloat(wc.paddingLeft);
                          const kcards = [...document.querySelectorAll('#keys .kcard')];
                          const kTitles = kcards.map(c => c.querySelector('h3').textContent.trim());
                          const kBorders = kcards.map(c => getComputedStyle(c).borderTopColor);
                          const pCols = [...document.querySelectorAll('#pantry .pantry-col')];
                          const pInfo = pCols.map(c => {
                            const r = c.getBoundingClientRect();
                            return { title: c.querySelector('h4').textContent.trim(), left: r.left, right: r.right, top: r.top };
                          });
                          const valHeights = [...document.querySelectorAll('#pantry .step .v')].map(el => ({
                            txt: el.textContent.trim(),
                            h: el.getBoundingClientRect().height,
                          }));
                          const glossBtns = document.querySelectorAll('[data-open-glossary]').length;
                          const pvBtns = document.querySelectorAll('#pv button').length;
                          return { brandL, xtL1, xtL2, contentL, kTitles, kBorders, pInfo, valHeights, glossBtns, pvBtns };
                        }"""
                    )
                    assert abs(ov["xtL1"] - ov["brandL"]) <= 2 and abs(ov["xtL2"] - ov["brandL"]) <= 2, f"/explore/ 子導覽未對齊頂欄：{ov}"
                    assert abs(ov["xtL1"] - ov["contentL"]) <= 2, f"/explore/ 子導覽未對齊主內容：{ov}"
                    assert ov["kTitles"] == ["油脂", "底味、調料、高湯", "食材", "做法"], f"前導總覽四把鑰匙標題不符：{ov['kTitles']}"
                    assert len(set(ov["kBorders"])) == 4, f"四把鑰匙邊條色應為四色互不相同：{ov['kBorders']}"
                    assert ov["pvBtns"] == 0, "調味料先備應取消切換鈕"
                    assert len(ov["pInfo"]) == 2, f"調味料先備應同時顯示兩欄：{ov['pInfo']}"
                    assert [x["title"] for x in ov["pInfo"]] == ["已常備蔥、薑、蒜、辣椒", "連蔥、薑、蒜、辣椒一起備"], f"調味料兩欄標題不符：{ov['pInfo']}"
                    assert ov["pInfo"][0]["left"] < ov["pInfo"][1]["left"] and abs(ov["pInfo"][0]["top"] - ov["pInfo"][1]["top"]) <= 4, f"桌機兩欄應左右並排：{ov['pInfo']}"
                    bad_vals = [v for v in ov["valHeights"] if v["h"] > 26]
                    assert not bad_vals, f"圖表右側數值欄折行了：{bad_vals[:5]}"
                    assert ov["glossBtns"] == 1, f"應移除頁底小字典按鈕，只留上方橫幅 1 顆，實得 {ov['glossBtns']}"

                    page.evaluate("() => window.scrollTo(0, 0)")
                    page.wait_for_timeout(200)
                    page.screenshot(path=str(SHOT_DIR / "explore-overview-1920-fold.png"))
                    page.screenshot(path=str(SHOT_DIR / "explore-overview-1920.png"), full_page=True)

                    # 2) /explore/cn8.html 中華八大
                    page.goto(f"{BASE}/explore/cn8.html", wait_until="load")
                    wait_ready(page)
                    cn8 = page.evaluate(
                        """() => {
                          const brandL = document.querySelector('.zd-top-brand').getBoundingClientRect().left;
                          const xtL1 = document.querySelector('.xt-l1').getBoundingClientRect().left;
                          const xtL2 = document.querySelector('.xt-l2').getBoundingClientRect().left;
                          const dims = [...document.querySelectorAll('#detail .dims .dim')];
                          return {
                            brandL, xtL1, xtL2,
                            titles: dims.map(d => d.querySelector('h4').textContent.trim()),
                            colors: dims.map(d => getComputedStyle(d).borderLeftColor),
                          };
                        }"""
                    )
                    assert abs(cn8["xtL1"] - cn8["brandL"]) <= 2 and abs(cn8["xtL2"] - cn8["brandL"]) <= 2, f"cn8 子導覽未對齊：{cn8}"
                    assert cn8["titles"] == ["油脂", "底味、調料、高湯", "食材", "做法"], f"cn8 四格標題不符：{cn8['titles']}"
                    assert len(set(cn8["colors"])) == 4, f"cn8 四格邊條色應互不相同：{cn8['colors']}"
                    page.evaluate("() => window.scrollTo(0, 0)")
                    page.wait_for_timeout(200)
                    page.screenshot(path=str(SHOT_DIR / "explore-cn8-1920-fold.png"))
                    page.screenshot(path=str(SHOT_DIR / "explore-cn8-1920.png"), full_page=True)

                    # 3) /explore/west20.html 世界二十大
                    page.goto(f"{BASE}/explore/west20.html", wait_until="load")
                    wait_ready(page)
                    w20 = page.evaluate(
                        """() => {
                          const brandL = document.querySelector('.zd-top-brand').getBoundingClientRect().left;
                          const xtL1 = document.querySelector('.xt-l1').getBoundingClientRect().left;
                          const dims = [...document.querySelectorAll('#detail .dims .dim')];
                          return {
                            brandL, xtL1,
                            titles: dims.map(d => d.querySelector('h4').textContent.trim()),
                            colors: dims.map(d => getComputedStyle(d).borderLeftColor),
                          };
                        }"""
                    )
                    assert abs(w20["xtL1"] - w20["brandL"]) <= 2, f"west20 子導覽未對齊：{w20}"
                    assert w20["titles"] == ["油脂", "底味、調料、高湯", "食材", "做法"], f"west20 四格標題不符：{w20['titles']}"
                    assert len(set(w20["colors"])) == 4, f"west20 四格邊條色應互不相同：{w20['colors']}"

                    # 4) /explore/basics 二、基礎構成
                    page.goto(f"{BASE}/explore/basics", wait_until="load")
                    wait_ready(page)
                    bs = page.evaluate(
                        """() => {
                          const brandL = document.querySelector('.zd-top-brand').getBoundingClientRect().left;
                          const xtL1 = document.querySelector('.xt-l1').getBoundingClientRect().left;
                          const xtL2 = document.querySelector('.xt-l2').getBoundingClientRect().left;
                          const wrap = document.querySelector('main.wrap');
                          const wc = getComputedStyle(wrap);
                          const contentL = wrap.getBoundingClientRect().left + parseFloat(wc.paddingLeft);
                          const h2s = [...document.querySelectorAll('#basics section.block > h2')].map(h => h.textContent.trim());
                          const l2s = [...document.querySelectorAll('#explore-tabs .xt-l2 a')].map(a => a.textContent.trim());
                          const oldSeaTables = document.querySelectorAll('#seasonings table.season-table').length;
                          const seaChips = document.querySelectorAll('#seasonings .bs-chip--link').length;
                          const emptyNotes = [...document.querySelectorAll('.bs-chip--link')].filter(a => !(a.dataset.bsNote || '').trim()).length;
                          return { brandL, xtL1, xtL2, contentL, h2s, l2s, oldSeaTables, seaChips, emptyNotes };
                        }"""
                    )
                    assert abs(bs["xtL1"] - bs["brandL"]) <= 2 and abs(bs["xtL2"] - bs["brandL"]) <= 2, f"/explore/basics 子導覽未對齊頂欄：{bs}"
                    assert abs(bs["xtL1"] - bs["contentL"]) <= 2, f"/explore/basics 子導覽未對齊主內容：{bs}"
                    assert bs["h2s"] == ["一、食材結構", "二、調味料", "三、刀工與基本做法"], f"基礎構成標題不符：{bs['h2s']}"
                    assert bs["l2s"] == ["一、食材結構", "二、調味料", "三、刀工與基本做法"], f"基礎構成快速跳轉標籤不符：{bs['l2s']}"
                    assert bs["oldSeaTables"] == 0 and bs["seaChips"] >= 50, f"二、調味料應改為卡片＋膠囊：{bs}"
                    assert bs["emptyNotes"] == 0, f"不可有空白膠囊說明：{bs['emptyNotes']}"

                    page.evaluate("() => window.scrollTo(0, 0)")
                    page.wait_for_timeout(200)
                    page.screenshot(path=str(SHOT_DIR / "explore-basics-1920-fold.png"))
                    page.screenshot(path=str(SHOT_DIR / "explore-basics-1920.png"), full_page=True)

                    # Hover 出現非空說明浮層
                    first_ing = page.locator("#ingredients .bs-chip--link").first
                    first_ing.hover()
                    page.wait_for_selector("#bs-pop:not([hidden])")
                    pop_note = page.locator("#bs-pop .bs-pop-note").inner_text().strip()
                    assert len(pop_note) >= 6, f"浮層說明不可為空：{pop_note}"

                    # 依序抽測食材、調味料、做法膠囊點擊跳回 / 帶參數且列出 >0 道並顯示「已套用：○○」
                    for sec_id, param_key in [("ingredients", "ingredient="), ("seasonings", "seasoning="), ("techniques", "technique=")]:
                        page.goto(f"{BASE}/explore/basics", wait_until="load")
                        wait_ready(page)
                        chip = page.locator(f"#{sec_id} .bs-chip--link").first
                        chip_title = chip.get_attribute("data-bs-title")
                        chip.click()
                        page.wait_for_load_state("networkidle")
                        assert param_key in page.url, f"點 {sec_id} 膠囊後網址應含 {param_key}：{page.url}"
                        page.wait_for_selector("#applied-bar:not([hidden])")
                        applied_txt = page.locator("#applied-bar").inner_text()
                        assert "已套用：" in applied_txt and chip_title in applied_txt, f"首頁應顯示已套用條件：{applied_txt}"
                        n_hit = parse_result_n(page.locator("#result-n").inner_text())
                        assert n_hit > 0, f"套用 {sec_id}:{chip_title} 不應為 0 道"

                    # 驗證 /explore/ 靜態頁也有回到最上按鈕
                    page.goto(f"{BASE}/explore/", wait_until="load")
                    wait_ready(page)
                    page.evaluate("() => window.scrollTo(0, document.body.scrollHeight)")
                    page.wait_for_function("() => { const b = document.getElementById('zd-back-top'); return b && b.classList.contains('is-show'); }")
                    page.click("#zd-back-top")
                    page.wait_for_function("() => window.scrollY < 40")

                    assert not errs, f"有 JS 錯誤：{errs}"
                finally:
                    ctx.close()

            run_case("b. 料理學對齊、四把鑰匙四色、調味料兩欄與基礎構成互動", case_b)

            # ----------------------------------------------------------------
            # c. 詳頁 1920×1080 與 390×844：回到最上不與三鍵列／底部固定列／toast 重疊
            # ----------------------------------------------------------------
            def case_c():
                for mobile in (False, True):
                    ctx = new_ctx(mobile=mobile, width=1920, height=1080)
                    page = ctx.new_page()
                    errs = attach_error_tracker(page)
                    try:
                        page.goto(f"{BASE}/recipes/baicai_lu", wait_until="load")
                        wait_ready(page)
                        assert page.locator(".tag-pick").count() == 0, "詳頁不應有家常精選"
                        assert page.locator(".tag-hands").count() == 1, "詳頁應有客觀動手時間標籤"

                        # 捲到超過一屏，讓 #zd-back-top 出現，同時按加入菜單卡觸發 #zd-toast
                        page.evaluate("() => window.scrollTo(0, window.innerHeight + 400)")
                        page.wait_for_function("() => document.getElementById('zd-back-top').classList.contains('is-show')")
                        page.click("#btn-add-menu")
                        page.wait_for_selector("#zd-toast:not([hidden])")
                        page.wait_for_timeout(260)

                        btop = page.locator("#zd-back-top").bounding_box()
                        dock = page.locator("#kt-dock").bounding_box()
                        toast = page.locator("#zd-toast").bounding_box()
                        assert btop and dock and toast, f"元素應可見：{btop}, {dock}, {toast}"
                        tag = "手機" if mobile else "桌機"
                        assert not boxes_overlap(btop, dock), f"{tag}詳頁回到最上 {btop} 不得與廚房工具列 {dock} 重疊"
                        assert not boxes_overlap(btop, toast), f"{tag}詳頁回到最上 {btop} 不得與 toast {toast} 重疊"
                        assert not boxes_overlap(dock, toast), f"{tag}詳頁工具列 {dock} 不得與 toast {toast} 重疊"

                        page.click("#zd-back-top")
                        page.wait_for_function("() => window.scrollY < 40")
                        assert not errs, f"{tag}詳頁有 JS 錯誤：{errs}"
                    finally:
                        ctx.close()

            run_case("c. 詳頁回到最上與三鍵列／底部列／toast 防重疊", case_c)

            # ----------------------------------------------------------------
            # d. 手機 390×844：首頁工具列不溢出、基礎構成手機輕點浮層與截圖
            # ----------------------------------------------------------------
            def case_d():
                ctx = new_ctx(mobile=True)
                page = ctx.new_page()
                errs = attach_error_tracker(page)
                try:
                    page.goto(f"{BASE}/", wait_until="load")
                    wait_ready(page)

                    # 手機工具列不溢出，兩膠囊同高，排序在最後
                    mtb = page.evaluate(
                        """() => {
                          const q = document.getElementById('f-quick').getBoundingClientRect();
                          const f = document.getElementById('f-fav').getBoundingClientRect();
                          const s = document.querySelector('.app-toolbar .app-sort').getBoundingClientRect();
                          return {
                            q, f, s,
                            overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
                          };
                        }"""
                    )
                    assert not mtb["overflow"], "手機首頁不應出現橫向捲動"
                    assert abs(mtb["q"]["height"] - mtb["f"]["height"]) <= 1.0, f"手機兩膠囊應同高：{mtb}"
                    assert mtb["s"]["right"] <= 391, f"手機排序下拉不應超出 390px：{mtb['s']}"

                    # 首頁手機版加 3 道菜展示角標再拍 home-mobile.png
                    for i in range(3):
                        page.locator("[data-menu-add]").nth(i).click()
                    page.wait_for_function("() => document.querySelector('[data-menu-count]').textContent.trim() === '3'")
                    page.evaluate("() => window.scrollTo(0, 0)")
                    page.wait_for_timeout(250)
                    page.screenshot(path=str(SHOT_DIR / "home-mobile.png"))

                    # /explore/ 手機版：調味料兩欄上下堆疊且數值欄單行不折行
                    page.goto(f"{BASE}/explore/", wait_until="load")
                    wait_ready(page)
                    mp = page.evaluate(
                        """() => {
                          const cols = [...document.querySelectorAll('#pantry .pantry-col')].map(c => c.getBoundingClientRect());
                          const vals = [...document.querySelectorAll('#pantry .step .v')].map(v => v.getBoundingClientRect().height);
                          return { cols, maxValH: Math.max(...vals), overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth };
                        }"""
                    )
                    assert not mp["overflow"], "手機 /explore/ 不應出現橫向捲動"
                    assert len(mp["cols"]) == 2 and mp["cols"][1]["top"] >= mp["cols"][0]["bottom"] - 2, f"手機調味料兩欄應上下堆疊：{mp['cols']}"
                    assert mp["maxValH"] <= 26, f"手機數值欄不應折行，最大高 {mp['maxValH']}"

                    # /explore/basics 手機版：拍 fold + full，並測試第一次輕點顯示浮層不跳轉
                    page.goto(f"{BASE}/explore/basics", wait_until="load")
                    wait_ready(page)
                    page.evaluate("() => window.scrollTo(0, 0)")
                    page.wait_for_timeout(200)
                    page.screenshot(path=str(SHOT_DIR / "explore-basics-mobile-fold.png"))
                    page.screenshot(path=str(SHOT_DIR / "explore-basics-mobile.png"), full_page=True)

                    chip = page.locator("#ingredients .bs-chip--link").first
                    chip.tap()
                    page.wait_for_selector("#bs-pop:not([hidden])")
                    assert "/explore/basics" in page.url, "手機第一次輕點應先開說明浮層，不直接跳轉"
                    assert page.locator("#bs-pop .bs-pop-go").is_visible(), "手機浮層應含「查看相關食譜 →」連結"

                    assert not errs, f"手機版有 JS 錯誤：{errs}"
                finally:
                    ctx.close()

            run_case("d. 手機 390×844 首頁、料理學堆疊與基礎構成輕點", case_d)

            # ----------------------------------------------------------------
            # e. 已登入換頁零閃跳：DOMContentLoaded 時頂欄已顯示使用者名與菜單卡角標（不先出現「登入」）
            # ----------------------------------------------------------------
            def case_e():
                ctx = new_ctx(mobile=False, width=1920, height=1080)
                ctx.add_init_script(
                    """(() => {
                      window.__ZD_DCL_SNAP__ = null;
                      document.addEventListener('DOMContentLoaded', () => {
                        const a = document.querySelector('[data-acct]');
                        const b = document.querySelector('[data-menu-count]');
                        window.__ZD_DCL_SNAP__ = {
                          acctIn: !!(a && a.classList.contains('is-in')),
                          acctText: a ? a.textContent.trim() : '',
                          badgeHidden: b ? b.hidden : true,
                          badgeText: b ? b.textContent.trim() : '',
                          hasBoot: !!document.getElementById('zd-boot'),
                        };
                      });
                    })();"""
                )
                page = ctx.new_page()
                errs = attach_error_tracker(page)
                try:
                    # 註冊測試帳號並寫入 2 道菜單卡與冰箱
                    reg = ctx.request.post(
                        f"{BASE}/api/auth/register",
                        data={"username": "pw_snap", "display_name": "小廚神", "password": "password123", "household_name": "神廚之家"},
                    )
                    assert reg.status == 201, f"註冊失敗：{reg.status}"
                    put_mc = ctx.request.put(
                        f"{BASE}/api/shopping/state",
                        data={"selected_slugs": ["baicai_lu", "sanbei_ji"]},
                    )
                    assert put_mc.status == 200

                    # 先開一次首頁讓 bootstrap 寫入 zd-snap-v1 快照
                    page.goto(f"{BASE}/", wait_until="load")
                    wait_ready(page)
                    page.wait_for_selector(".top-acct.is-in .top-acct-name")
                    snap_raw = page.evaluate("() => localStorage.getItem('zd-snap-v1')")
                    assert snap_raw and "小廚神" in snap_raw, f"登入後應寫入 zd-snap-v1：{snap_raw}"

                    # 逐一換頁檢查 DOMContentLoaded 當下是否已零閃跳顯示使用者名與角標 2
                    for path_str, expect_boot in [
                        ("/", False),
                        ("/explore/", False),
                        ("/explore/basics", False),
                        ("/recipes/baicai_lu", False),
                        ("/menu", True),
                        ("/fridge", True),
                        ("/account", True),
                    ]:
                        resp = page.goto(f"{BASE}{path_str}", wait_until="load")
                        assert resp is not None and resp.status == 200
                        cc = resp.headers.get("cache-control", "")
                        if expect_boot:
                            assert "private" in cc and "no-store" in cc, f"{path_str} 應為 private, no-store：{cc}"
                        elif not path_str.startswith("/explore/") or path_str == "/explore/basics":
                            assert "s-maxage=" in cc, f"公開頁 {path_str} 應維持 s-maxage：{cc}"
                        dcl = page.evaluate("() => window.__ZD_DCL_SNAP__")
                        assert dcl is not None, f"{path_str} 缺少 DCL 紀錄"
                        assert dcl["hasBoot"] is expect_boot, f"{path_str} #zd-boot 預期 {expect_boot}，實得 {dcl}"
                        assert dcl["acctIn"] and "小廚神" in dcl["acctText"] and "登入" not in dcl["acctText"], (
                            f"{path_str} DOMContentLoaded 時頂欄應已顯示使用者名（不可先閃「登入」）：{dcl}"
                        )
                        assert (not dcl["badgeHidden"]) and dcl["badgeText"] == "2", (
                            f"{path_str} DOMContentLoaded 時菜單卡角標應已顯示 2：{dcl}"
                        )

                    # 登出後快照立即清空
                    page.goto(f"{BASE}/account", wait_until="load")
                    wait_ready(page)
                    page.click("#btn-logout")
                    page.wait_for_load_state("networkidle")
                    assert page.evaluate("() => localStorage.getItem('zd-snap-v1')") is None, "登出後應立即清空 zd-snap-v1"

                    assert not errs, f"登入換頁測試有 JS 錯誤：{errs}"
                finally:
                    ctx.close()

            run_case("e. 已登入換頁零閃跳（#zd-boot＋zd-snap-v1）", case_e)

            # ----------------------------------------------------------------
            # f. 全站頂欄對齊：1920 / 1280 / 1024 / 390 不換行不擠壓＋Service Worker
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

            def case_f():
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
                        page.goto(f"{BASE}/", wait_until="load")
                        wait_ready(page)
                        if w == 1920:
                            sw_res = ctx.request.get(f"{BASE}/sw.js")
                            assert sw_res.status == 200 and "zd-v2-polish-5" in sw_res.text()
                        btns = page.locator("[data-menu-add]")
                        for i in range(3):
                            btns.nth(i).click()
                        page.wait_for_function("() => document.querySelector('[data-menu-count]').textContent.trim() === '3'")
                        for path_str in paths:
                            page.goto(f"{BASE}{path_str}", wait_until="load")
                            wait_ready(page, extra_ms=80)
                            check_nav_on_page(page, path_str, mobile=(w == 390))
                            m = page.evaluate(ALIGN_JS)
                            tag = f"{w}×{h} {path_str}"
                            assert m["badge"] == "3", f"{tag} 角標應為 3，實得 {m['badge']}"
                            assert abs(m["bar"][0]) <= 0.5 and abs(m["bar"][1] - w) <= 0.5, f"{tag} 頂欄應滿版"
                            assert abs(m["topIn"][0] - m["wrap"][0]) <= 1.5 and abs(m["topIn"][1] - m["wrap"][1]) <= 1.5, f"{tag} 頂欄未對齊主內容"
                            assert abs(m["brandL"] - m["contentL"]) <= 1.5, f"{tag} Logo 左緣未對齊內容左緣"
                            if not (path_str.startswith("/recipes/") and 900 <= w <= 1120):
                                assert abs(m["acctR"] - m["contentR"]) <= 1.5, f"{tag} 登入鈕右緣未對齊內容右緣"
                            assert m["pillRows"] == 1, f"{tag} 4 主入口換行"
                            assert not m["clipped"], f"{tag} 頂欄文字被截斷"
                            assert not m["brandNavOverlap"] and not m["navAcctOverlap"], f"{tag} 頂欄元素擠壓"
                            assert not m["overflowX"], f"{tag} 出現橫向捲動"
                        assert not errs, f"{w}×{h} 有 JS 錯誤：{errs}"
                    finally:
                        ctx.close()

            run_case("f. 1920／1280／1024／390 頂欄對齊與 SW 驗證", case_f)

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
        "home-1920.png",
        "home-1920-fold.png",
        "explore-overview-1920.png",
        "explore-overview-1920-fold.png",
        "explore-cn8-1920.png",
        "explore-cn8-1920-fold.png",
        "explore-basics-1920.png",
        "explore-basics-1920-fold.png",
        "home-mobile.png",
        "explore-basics-mobile.png",
        "explore-basics-mobile-fold.png",
    ]
    missing_shots = [s for s in expected_shots if not (SHOT_DIR / s).exists()]
    if missing_shots:
        print(f"缺少截圖：{missing_shots}")
        return 1
    print(f"已產出 {len(expected_shots)} 張截圖於 {SHOT_DIR}")
    return 0 if passed == total else 1


if __name__ == "__main__":
    raise SystemExit(main())
