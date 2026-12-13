#!/usr/bin/env python3
"""振達廚房 v2 Polish 2200 Playwright 實測與截圖腳本。

事前準備：
  node app/scripts/prepare-assets.mjs

啟動本機 local-preview.ts（複製 test.sqlite 到暫存檔，PORT=8802），驗證所有改動規格，
並輸出截圖到 /workspace/cooking-system/v2-polish-2200-screenshots/。
"""
import functools
import json
import os
import re
import shutil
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
SHOT_DIR = Path("/workspace/cooking-system/v2-polish-2200-screenshots")
CHROME = os.environ.get("CHROME_BIN") or "/usr/bin/google-chrome"
PORT = int(os.environ.get("PW_POLISH_2200_PORT", "8802"))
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


def main() -> int:
    if not SRC_DB.exists():
        print(f"失敗：找不到測試資料庫 {SRC_DB}")
        return 1
    if not (ROOT / "app" / "public" / "assets" / "site.css").exists():
        print("失敗：找不到 app/public/assets/site.css，請先執行 node app/scripts/prepare-assets.mjs")
        return 1

    SHOT_DIR.mkdir(parents=True, exist_ok=True)
    tmp_dir = Path(tempfile.mkdtemp(prefix="zd_pw_2200_"))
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
            # 1. 食譜庫 /：卡片無左側綠邊線、50% 捲動背景預載、手機 390 截圖
            # ----------------------------------------------------------------
            def case_1_home():
                ctx = new_ctx(mobile=False, width=1920, height=1080)
                page = ctx.new_page()
                errs = attach_errors(page, "home-1920")
                try:
                    page.goto(f"{BASE}/", wait_until="load")
                    wait_ready(page)

                    assert "雞粉" not in page.locator("body").inner_text(), "首頁不應出現「雞粉」"

                    # 1b: .dish-card 左邊框與其他三邊一致，且無 ::before 綠條
                    border_info = page.evaluate("""() => {
                      const card = document.querySelector('#dish-grid .dish-card');
                      const cs = getComputedStyle(card);
                      const bf = getComputedStyle(card, '::before');
                      return {
                        bw: [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth],
                        bs: [cs.borderTopStyle, cs.borderRightStyle, cs.borderBottomStyle, cs.borderLeftStyle],
                        bc: [cs.borderTopColor, cs.borderRightColor, cs.borderBottomColor, cs.borderLeftColor],
                        beforeContent: bf.content,
                        beforeDisplay: bf.display,
                      };
                    }""")
                    assert len(set(border_info["bw"])) == 1 and border_info["bw"][0] == "1px", f".dish-card 四邊寬度應一致為 1px：{border_info}"
                    assert len(set(border_info["bs"])) == 1, f".dish-card 四邊樣式應一致：{border_info}"
                    assert len(set(border_info["bc"])) == 1, f".dish-card 四邊顏色應一致（無左側深綠）：{border_info}"
                    assert border_info["beforeContent"] in ("none", "normal", '""') and border_info["beforeDisplay"] == "none", (
                        f".dish-card 不應有 ::before 綠條：{border_info}"
                    )

                    page.screenshot(path=str(SHOT_DIR / "home-desktop-1920.png"))

                    # 1a: 初始 24 張卡，捲到頁面已載內容約 50%（不到底）即自動背景預載下一批
                    count0 = page.locator("#dish-grid .dish-card").count()
                    assert count0 == 24, f"初始應為 24 張卡，實得 {count0}"
                    scroll_meta = page.evaluate("""() => {
                      const sh = document.documentElement.scrollHeight;
                      const vh = window.innerHeight;
                      const maxScroll = sh - vh;
                      const halfY = Math.round(maxScroll * 0.5);
                      window.scrollTo(0, halfY);
                      return { sh, vh, maxScroll, halfY };
                    }""")
                    assert scroll_meta["halfY"] < scroll_meta["maxScroll"] - 300, f"應遠未到底部：{scroll_meta}"
                    page.wait_for_function("() => document.querySelectorAll('#dish-grid .dish-card').length > 24", timeout=8000)
                    count1 = page.locator("#dish-grid .dish-card").count()
                    assert count1 >= 48, f"捲到約 50% 應自動背景預載至 >= 48 張，實得 {count1}"
                    print(f"   [背景預載] scrollY={scroll_meta['halfY']}/{scroll_meta['maxScroll']}（50%）觸發預載：{count0} -> {count1} 張")

                    # 切換搜尋條件重置狀態並確認最後一頁停止
                    page.evaluate("() => window.scrollTo(0, 0)")
                    page.fill("#q", "三杯雞")
                    page.wait_for_function("() => { const n = document.querySelectorAll('#dish-grid .dish-card').length; return n > 0 && n < 24; }", timeout=6000)
                    assert "已顯示全部" in page.locator("#feed-status").inner_text()
                    assert not errs, f"首頁桌機 JS 錯誤：{errs}"
                finally:
                    ctx.close()

                # 手機 390
                ctx_m = new_ctx(mobile=True)
                page_m = ctx_m.new_page()
                errs_m = attach_errors(page_m, "home-390")
                try:
                    page_m.goto(f"{BASE}/", wait_until="load")
                    wait_ready(page_m)
                    sw = page_m.evaluate("() => document.documentElement.scrollWidth")
                    assert sw <= 390, f"手機首頁水平溢出：{sw}"
                    page_m.screenshot(path=str(SHOT_DIR / "home-mobile-390.png"))
                    assert not errs_m, f"首頁手機 JS 錯誤：{errs_m}"
                finally:
                    ctx_m.close()

            run_case("1. 食譜庫 / 無左側綠線＋50% 捲動背景預載＋手機 390", case_1_home)

            # ----------------------------------------------------------------
            # 2. 料理學 /explore/ 前導總覽全部改動驗證與截圖
            # ----------------------------------------------------------------
            def case_2_explore():
                ctx = new_ctx(mobile=False, width=1920, height=1080)
                page = ctx.new_page()
                errs = attach_errors(page, "explore-1920")
                try:
                    page.goto(f"{BASE}/explore/", wait_until="load")
                    wait_ready(page)

                    body_txt = page.locator("body").inner_text()
                    assert "蔥薑蒜辣椒" not in body_txt and "蔥薑蒜" not in body_txt, "頁面不應殘留連寫「蔥薑蒜辣椒」或「蔥薑蒜」"
                    assert "雞精" in body_txt, "/explore/ 應含「雞精」"
                    assert "雞粉" not in body_txt, "/explore/ 不應再含「雞粉」"

                    # (a) & (b): 四把鑰匙虛線齊平 (<= 1px) ＋ 內文充實 (>= 25 字) ＋ 詞彙提示保留
                    keys_info = page.evaluate("""() => {
                      const cards = [...document.querySelectorAll('#keys .kcard')];
                      return cards.map((c) => {
                        const pair = c.querySelector('.kcard-pair');
                        const rows = [...c.querySelectorAll('.kcard-row')].map((r) => ({
                          dt: (r.querySelector('dt')?.textContent || '').trim(),
                          dd: (r.querySelector('dd')?.textContent || '').trim(),
                        }));
                        return {
                          title: (c.querySelector('h3')?.textContent || '').trim(),
                          pairTop: pair ? pair.getBoundingClientRect().top : null,
                          rows,
                          termTips: c.querySelectorAll('.term-tip').length,
                        };
                      });
                    }""")
                    assert len(keys_info) == 4, f"四把鑰匙應為 4 張卡：{len(keys_info)}"
                    pair_tops = [k["pairTop"] for k in keys_info]
                    top_diff = max(pair_tops) - min(pair_tops)
                    assert top_diff <= 1.0, f"四把鑰匙分隔虛線未對齊（差 {top_diff:.2f}px）：{pair_tops}"
                    total_tips = sum(k["termTips"] for k in keys_info)
                    assert total_tips >= 8, f"四把鑰匙應保留烹調詞彙虛底線提示，實得 {total_tips} 個"
                    for k in keys_info:
                        dts = [r["dt"] for r in k["rows"]]
                        assert "中式常見：" in dts and "西式常見：" in dts, f"鑰匙「{k['title']}」缺中式／西式常見：{dts}"
                        for r in k["rows"]:
                            assert len(r["dd"]) >= 25, f"鑰匙「{k['title']}」{r['dt']} 字數不足 25 字（{len(r['dd'])}）：{r['dd']}"
                    print(f"   [四把鑰匙] 虛線 top 差 = {top_diff:.2f}px，詞彙提示共 {total_tips} 處")
                    page.locator("#keys").scroll_into_view_if_needed()
                    page.wait_for_timeout(120)
                    page.locator("#keys").screenshot(path=str(SHOT_DIR / "explore-four-keys-desktop.png"))

                    # (d) & (e): 調味料先備左右兩欄各恰 10 名；右欄蒜/蔥/薑標示 .is-aromatic 且底色不同
                    pantry_info = page.evaluate("""() => {
                      const cols = ['no', 'with'].map((id) => {
                        const col = document.querySelector('#pantry .pantry-col[data-pmode="' + id + '"]');
                        const ranked = [...col.querySelectorAll('.step[data-step]:not([data-step="0"])')].map((b) => ({
                          step: Number(b.dataset.step),
                          text: b.textContent.trim(),
                          isArom: b.classList.contains('is-aromatic'),
                          bg: getComputedStyle(b).backgroundColor,
                        }));
                        return {
                          id,
                          title: (col.querySelector('h4')?.textContent || '').trim(),
                          legend: (col.querySelector('.pantry-legend')?.textContent || '').trim(),
                          ranked,
                        };
                      });
                      return cols;
                    }""")
                    assert [c["title"] for c in pantry_info] == ["已常備蔥、薑、蒜、辣椒", "連蔥、薑、蒜、辣椒一起備"], f"兩欄標題不符：{pantry_info}"
                    for c in pantry_info:
                        assert len(c["ranked"]) == 10, f"欄位 {c['id']} 應恰 10 名，實得 {len(c['ranked'])}"
                        assert [r["step"] for r in c["ranked"]] == list(range(1, 11)), f"欄位 {c['id']} 序號應為 1..10"
                    right_col = pantry_info[1]
                    assert right_col["legend"], "右欄應有說明底色意義的小字圖例"
                    arom_rows = [r for r in right_col["ranked"] if r["isArom"]]
                    plain_rows = [r for r in right_col["ranked"] if not r["isArom"]]
                    arom_names = [r["text"] for r in arom_rows]
                    assert len(arom_rows) >= 3, f"右欄應標示蒜、蔥、薑（至少 3 列）：{arom_names}"
                    for kw in ("蒜", "蔥", "薑"):
                        assert any(kw in t for t in arom_names), f"右欄 .is-aromatic 缺「{kw}」：{arom_names}"
                    arom_bgs = set(r["bg"] for r in arom_rows)
                    plain_bgs = set(r["bg"] for r in plain_rows)
                    assert arom_bgs.isdisjoint(plain_bgs), f"右欄辛香料底色應不同於一般列：{arom_bgs} vs {plain_bgs}"
                    page.evaluate("() => { const r = document.getElementById('pantry-box').getBoundingClientRect(); window.scrollTo(0, Math.max(0, window.scrollY + r.top - 96)); }")
                    page.wait_for_timeout(120)
                    page.locator("#pantry-box").screenshot(path=str(SHOT_DIR / "explore-seasoning-top10-desktop.png"))

                    # (f): 中式和西式廚房實心色條（無 gradient）
                    contrast_info = page.evaluate("""() => {
                      const card = document.querySelector('#contrast').closest('.card');
                      const bars = [...card.querySelectorAll('.dbar .a, .dbar .b, .legend i')].map((el) => {
                        const cs = getComputedStyle(el);
                        return { cls: el.className || el.tagName, bg: cs.backgroundColor, bgImg: cs.backgroundImage };
                      });
                      return bars;
                    }""")
                    assert len(contrast_info) >= 10, f"中式和西式對比長條與圖例數量異常：{len(contrast_info)}"
                    for b in contrast_info:
                        assert "gradient" not in (b["bgImg"] or "").lower(), f"不應含斜線／漸層背景：{b}"
                    contrast_card = page.locator("#contrast").locator("xpath=ancestor::div[contains(@class,'card')][1]")
                    contrast_card.scroll_into_view_if_needed()
                    page.wait_for_timeout(120)
                    contrast_card.screenshot(path=str(SHOT_DIR / "explore-cn-west-solid-desktop.png"))

                    # (g): 章節順序：調味料先備 → 常見組合 → 做法 × 主料 → 哪些菜相近
                    sec_order = page.evaluate("""() => {
                      const ids = ['pantry-box', 'combos', 'matrix', 'similar'];
                      const domSubsecs = [...document.querySelectorAll('#home > .subsec')].map((el) => el.id);
                      const tops = ids.map((id) => document.getElementById(id).getBoundingClientRect().top);
                      return { domSubsecs, tops };
                    }""")
                    assert sec_order["domSubsecs"] == ["pantry-box", "combos", "matrix", "similar"], f"章節 DOM 順序不符：{sec_order}"
                    assert sec_order["tops"] == sorted(sec_order["tops"]), f"章節視覺垂直順序不符：{sec_order}"
                    page.evaluate("() => window.scrollTo(0, 0)")
                    page.wait_for_timeout(120)
                    page.screenshot(path=str(SHOT_DIR / "explore-section-order-desktop.png"), full_page=True)

                    # Toggle 行為正常（抽 4 種元件：步驟條、常見組合、做法×主料、哪些菜相近）
                    for sel, panel_sel in [
                        ('#pantry-box [data-pmode="no"][data-step="1"]', "#plist-no"),
                        ("#cbody [data-cb]", "#clist"),
                        ("#mxwrap [data-mx]", "#mxlist"),
                        ("#gcards [data-grp]", "#glist"),
                    ]:
                        btn = page.locator(sel).first
                        btn.scroll_into_view_if_needed()
                        btn.click()
                        page.wait_for_timeout(100)
                        assert btn.get_attribute("aria-pressed") == "true" and not page.locator(panel_sel).is_hidden(), f"{sel} 展開失敗"
                        btn.click()
                        page.wait_for_timeout(100)
                        assert btn.get_attribute("aria-pressed") == "false" and page.locator(panel_sel).is_hidden(), f"{sel} 再點收合失敗"

                    # 檢查 cn8 與 west20 皆無「雞粉」
                    for subp in ("/explore/cn8.html", "/explore/west20.html"):
                        page.goto(f"{BASE}{subp}", wait_until="load")
                        wait_ready(page)
                        assert "雞粉" not in page.locator("body").inner_text(), f"{subp} 不應出現「雞粉」"

                    assert not errs, f"/explore/ 桌機 JS 錯誤：{errs}"
                finally:
                    ctx.close()

            run_case("2. 料理學 /explore/ 四把鑰匙、Top10、辛香底色、實心長條、章節順序、雞精與 Toggle", case_2_explore)

            # ----------------------------------------------------------------
            # 3. /explore/basics：無雞粉、合併後的「雞精」膠囊點擊跳轉 / 道數一致
            # ----------------------------------------------------------------
            def case_3_basics():
                ctx = new_ctx(mobile=False, width=1920, height=1080)
                page = ctx.new_page()
                errs = attach_errors(page, "basics-1920")
                try:
                    page.goto(f"{BASE}/explore/basics", wait_until="load")
                    wait_ready(page)

                    txt = page.locator("body").inner_text()
                    assert "雞粉" not in txt, "/explore/basics 不應出現「雞粉」"
                    pills = page.locator('#seasonings .bs-chip--link[data-bs-title="雞精"]')
                    assert pills.count() == 1, f"/explore/basics 應恰有 1 顆合併後的「雞精」膠囊，實得 {pills.count()}"
                    pill = pills.first
                    pill_count = int(pill.get_attribute("data-bs-count") or "0")
                    pill_href = pill.get_attribute("href") or ""
                    assert pill_count == 29, f"「雞精」聯集道數應為 29，實得 {pill_count}"
                    assert "chicken_powder" in pill_href and "chicken_bouillon" in pill_href, f"連結應合併兩個 id：{pill_href}"

                    umami_card = pill.locator("xpath=ancestor::article[1]")
                    umami_card.scroll_into_view_if_needed()
                    page.wait_for_timeout(120)
                    page.screenshot(path=str(SHOT_DIR / "basics-chicken-desktop.png"))

                    pill.click()
                    page.wait_for_load_state("networkidle")
                    page.wait_for_selector("#applied-bar:not([hidden])")
                    applied_txt = page.locator("#applied-bar").inner_text()
                    assert applied_txt.count("雞精") == 1, f"applied-bar 應只顯示「雞精」一次：{applied_txt}"
                    res_n = parse_result_n(page.locator("#result-n").inner_text())
                    assert res_n == pill_count, f"首頁篩選結果道數({res_n}) != 膠囊道數({pill_count})"
                    print(f"   [/explore/basics 雞精] 膠囊 {pill_count} 道 == 首頁篩選 {res_n} 道，href={pill_href}")
                    assert not errs, f"/explore/basics JS 錯誤：{errs}"
                finally:
                    ctx.close()

            run_case("3. /explore/basics 無雞粉＋合併「雞精」膠囊跳轉道數一致", case_3_basics)

            # ----------------------------------------------------------------
            # 4. /menu 採買清單整合「冰箱已有・請確認」（未登入 localStorage + 同義詞 + 登入路徑 + 去重）
            # ----------------------------------------------------------------
            def case_4_menu_fridge():
                # 4a. 未登入：localStorage 設 sanbei_ji + baicai_lu，冰箱設 蒜頭（對「蒜」）、雞腿（對「帶骨雞腿塊」）、胡蘿蔔（對「紅蘿蔔」）
                ctx = new_ctx(mobile=False, width=1920, height=1080)
                ctx.add_init_script("""(() => {
                  localStorage.setItem('zd_menu_card_v1', JSON.stringify({
                    slugs: ['sanbei_ji', 'baicai_lu'],
                    people: { sanbei_ji: 2, baicai_lu: 2 },
                    bought: {},
                    staples: {},
                    custom: []
                  }));
                  localStorage.setItem('zd_fridge_v2', JSON.stringify(['蒜頭', '雞腿', '胡蘿蔔']));
                })();""")
                page = ctx.new_page()
                errs = attach_errors(page, "menu-desktop")
                try:
                    page.goto(f"{BASE}/menu", wait_until="load")
                    wait_ready(page)
                    page.wait_for_selector("#mc-groups .sl-fridge-have", timeout=6000)

                    rows = page.evaluate("""() => {
                      return [...document.querySelectorAll('#mc-groups .sl-row')].map((li) => ({
                        name: (li.querySelector('.sl-nm')?.textContent || '').trim(),
                        hasBadge: !!li.querySelector('.sl-fridge-have'),
                        badgeText: (li.querySelector('.sl-fridge-have')?.textContent || '').trim(),
                        inFridgeCls: li.classList.contains('is-in-fridge'),
                        bg: getComputedStyle(li).backgroundColor,
                      }));
                    }""")
                    by_name = {r["name"]: r for r in rows}
                    for want in ("蒜", "帶骨雞腿塊", "紅蘿蔔"):
                        assert want in by_name, f"採買清單應含「{want}」：{list(by_name.keys())}"
                        assert by_name[want]["hasBadge"] and by_name[want]["badgeText"] == "冰箱已有・請確認", (
                            f"「{want}」應出現「冰箱已有・請確認」徽章：{by_name[want]}"
                        )
                        assert by_name[want]["inFridgeCls"], f"「{want}」應有 .is-in-fridge 樣式"
                    for not_have in ("大白菜", "九層塔", "蔥", "薑"):
                        assert not_have in by_name, f"採買清單應含「{not_have}」"
                        assert not by_name[not_have]["hasBadge"] and not by_name[not_have]["inFridgeCls"], (
                            f"不在冰箱的「{not_have}」不應出現冰箱已有標示：{by_name[not_have]}"
                        )
                    assert by_name["蒜"]["bg"] != by_name["大白菜"]["bg"], "冰箱已有品項應有柔和區分底色"

                    # 確認冰箱已有品項預設自動打勾，且可手動取消再重新勾選（以穩定 data-bought 鎖定）
                    first_in_fridge = page.locator('#mc-groups .sl-row.is-in-fridge input[type="checkbox"]').first
                    ci_key = first_in_fridge.get_attribute("data-bought")
                    assert ci_key, "應有 data-bought 屬性"
                    target_cb = page.locator(f'#mc-groups input[type="checkbox"][data-bought="{ci_key}"]')
                    assert target_cb.is_checked(), "冰箱已有品項預設應自動打勾"
                    target_cb.click()
                    page.wait_for_function(
                        "(k) => { const el = document.querySelector('#mc-groups input[data-bought=\"' + k + '\"]'); return el && !el.checked; }",
                        arg=ci_key,
                    )
                    assert not target_cb.is_checked(), "冰箱已有品項應可手動取消勾選"
                    target_cb.click()
                    page.wait_for_function(
                        "(k) => { const el = document.querySelector('#mc-groups input[data-bought=\"' + k + '\"]'); return el && el.checked; }",
                        arg=ci_key,
                    )
                    assert target_cb.is_checked(), "冰箱已有品項應可重新勾選"

                    page.evaluate("() => { const r = document.getElementById('mc-shop').getBoundingClientRect(); window.scrollTo(0, Math.max(0, window.scrollY + r.top - 96)); }")
                    page.wait_for_timeout(120)
                    page.screenshot(path=str(SHOT_DIR / "menu-fridge-match-desktop.png"))
                    print(f"   [/menu 未登入比對] 命中 {sum(1 for r in rows if r['hasBadge'])} 項（蒜頭→蒜、雞腿→帶骨雞腿塊、胡蘿蔔→紅蘿蔔），其餘 {sum(1 for r in rows if not r['hasBadge'])} 項無標示")
                    assert not errs, f"/menu 桌機 JS 錯誤：{errs}"
                finally:
                    ctx.close()

                # 4b. 手機 390 /menu 截圖與防溢位
                ctx_m = new_ctx(mobile=True)
                ctx_m.add_init_script("""(() => {
                  localStorage.setItem('zd_menu_card_v1', JSON.stringify({
                    slugs: ['sanbei_ji', 'baicai_lu'],
                    people: { sanbei_ji: 2, baicai_lu: 2 },
                    bought: {},
                    staples: {},
                    custom: []
                  }));
                  localStorage.setItem('zd_fridge_v2', JSON.stringify(['蒜頭', '雞腿', '胡蘿蔔']));
                })();""")
                page_m = ctx_m.new_page()
                errs_m = attach_errors(page_m, "menu-390")
                try:
                    page_m.goto(f"{BASE}/menu", wait_until="load")
                    wait_ready(page_m)
                    page_m.wait_for_selector("#mc-groups .sl-fridge-have", timeout=6000)
                    sw = page_m.evaluate("() => document.documentElement.scrollWidth")
                    assert sw <= 390, f"手機 /menu 水平溢出：{sw}"
                    page_m.locator("#mc-shop").scroll_into_view_if_needed()
                    page_m.wait_for_timeout(150)
                    page_m.screenshot(path=str(SHOT_DIR / "menu-fridge-match-mobile-390.png"))
                    assert not errs_m, f"/menu 手機 JS 錯誤：{errs_m}"
                finally:
                    ctx_m.close()

                # 4c. 登入路徑驗證（Mock /api/fridge/state 回傳已登入與冰箱清單「青蔥」「大蒜」，確認不靠 localStorage 也套用標示）
                ctx_mock = new_ctx(mobile=False, width=1920, height=1080)
                ctx_mock.add_init_script("""(() => {
                  localStorage.setItem('zd_menu_card_v1', JSON.stringify({
                    slugs: ['sanbei_ji', 'baicai_lu'],
                    people: { sanbei_ji: 2, baicai_lu: 2 },
                    bought: {},
                    staples: {},
                    custom: []
                  }));
                  localStorage.removeItem('zd_fridge_v2');
                })();""")
                page_mock = ctx_mock.new_page()
                errs_mock = attach_errors(page_mock, "menu-logged-mock")
                try:
                    def handle_fridge_mock(route):
                        resp = route.fetch()
                        body = json.loads(resp.text())
                        body["authenticated"] = True
                        body["items"] = ["青蔥", "大蒜"]
                        route.fulfill(status=200, content_type="application/json", body=json.dumps(body, ensure_ascii=False))

                    page_mock.route("**/api/fridge/state", handle_fridge_mock)
                    page_mock.goto(f"{BASE}/menu", wait_until="load")
                    wait_ready(page_mock)
                    page_mock.wait_for_selector("#mc-groups .sl-fridge-have", timeout=6000)
                    matched_names = page_mock.evaluate("""() =>
                      [...document.querySelectorAll('#mc-groups .sl-row.is-in-fridge .sl-nm')].map((el) => el.textContent.trim())
                    """)
                    assert "蔥" in matched_names and "蒜" in matched_names, f"Mock /api/fridge/state 應命中蔥與蒜，實得：{matched_names}"
                    assert "大白菜" not in matched_names, f"不應誤標大白菜：{matched_names}"
                    assert not errs_mock, f"/menu mock 登入路徑 JS 錯誤：{errs_mock}"
                finally:
                    ctx_mock.close()

                # 4d. 真實登入帳號（#zd-boot + /api/fridge/state）＋ 雞精跨概念去重檢查
                ctx_auth = new_ctx(mobile=False, width=1920, height=1080)
                page_auth = ctx_auth.new_page()
                errs_auth = attach_errors(page_auth, "menu-auth-real")
                try:
                    reg = ctx_auth.request.post(
                        f"{BASE}/api/auth/register",
                        data={"username": "pw_2200_u", "display_name": "小達", "password": "password123", "household_name": "達家"},
                    )
                    assert reg.status == 201
                    assert ctx_auth.request.put(
                        f"{BASE}/api/shopping/state",
                        data={"selected_slugs": ["lei_gong_ya", "chao_kongxincai"]},
                    ).status == 200
                    assert ctx_auth.request.put(
                        f"{BASE}/api/fridge/state",
                        data={"items": ["空心菜"]},
                    ).status == 200

                    page_auth.goto(f"{BASE}/menu", wait_until="load")
                    wait_ready(page_auth)
                    page_auth.wait_for_selector("#mc-groups .sl-fridge-have", timeout=6000)
                    matched_real = page_auth.evaluate("""() =>
                      [...document.querySelectorAll('#mc-groups .sl-row.is-in-fridge .sl-nm')].map((el) => el.textContent.trim())
                    """)
                    assert "空心菜" in matched_real, f"真實登入路徑應命中空心菜，實得：{matched_real}"
                    chicken_rows = page_auth.evaluate("""() =>
                      [...document.querySelectorAll('#mc-groups .sl-nm, #mc-staplist .sl-nm')]
                        .map((el) => el.textContent.trim())
                        .filter((t) => t.startsWith('雞精'))
                    """)
                    assert len(chicken_rows) == 1, f"菜單卡採買清單不應出現兩個「雞精」：{chicken_rows}"
                    assert "雞粉" not in page_auth.locator("body").inner_text(), "/menu 不應出現「雞粉」"
                    assert not errs_auth, f"/menu 真實登入路徑 JS 錯誤：{errs_auth}"
                finally:
                    ctx_auth.close()

            run_case("4. /menu 採買清單「冰箱已有・請確認」（未登入同義詞＋登入路徑＋雞精去重）", case_4_menu_fridge)

            # ----------------------------------------------------------------
            # 5. /fridge 與食譜詳頁無「雞粉」且無 JS 錯誤
            # ----------------------------------------------------------------
            def case_5_other_pages():
                ctx = new_ctx(mobile=False, width=1920, height=1080)
                page = ctx.new_page()
                errs = attach_errors(page, "other-pages")
                try:
                    for path_str in ("/fridge", "/recipes/chao_kongxincai", "/recipes/lei_gong_ya"):
                        page.goto(f"{BASE}{path_str}", wait_until="load")
                        wait_ready(page)
                        assert "雞粉" not in page.locator("body").inner_text(), f"{path_str} 不應出現「雞粉」"
                    assert not errs, f"其他頁面 JS 錯誤：{errs}"
                finally:
                    ctx.close()

            run_case("5. /fridge 與食譜詳頁無「雞粉」與 0 JS 錯誤", case_5_other_pages)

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
        "explore-four-keys-desktop.png",
        "explore-seasoning-top10-desktop.png",
        "explore-cn-west-solid-desktop.png",
        "explore-section-order-desktop.png",
        "basics-chicken-desktop.png",
        "menu-fridge-match-desktop.png",
        "menu-fridge-match-mobile-390.png",
        "home-mobile-390.png",
    ]
    missing = [s for s in expected_shots if not (SHOT_DIR / s).exists()]
    if missing:
        print(f"缺少截圖：{missing}")
        return 1
    print(f"已產出 {len(expected_shots)} 張截圖於 {SHOT_DIR}")
    return 0 if passed == total else 1


if __name__ == "__main__":
    sys.exit(main())
