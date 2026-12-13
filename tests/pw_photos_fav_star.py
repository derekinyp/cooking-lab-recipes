#!/usr/bin/env python3
"""振達廚房 v2 食譜庫菜卡「菜名右側收藏星星」Playwright 實測與截圖腳本。

啟動本機 local-preview.ts（複製 test.sqlite 到暫存檔，PORT=8806），
以桌機 1920 與手機 390 各跑一遍完整實點驗證，並輸出截圖到：
  /workspace/cooking-system/v2-photos-b12-15-screenshots/home-card-fav-star.png
  /workspace/cooking-system/v2-photos-b12-15-screenshots/home-card-fav-star-mobile.png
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
SHOT_DIR = Path("/workspace/cooking-system/v2-photos-b12-15-screenshots")
CHROME = os.environ.get("CHROME_BIN") or "/usr/bin/google-chrome"
PORT = int(os.environ.get("PW_FAV_STAR_PORT", "8806"))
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


def wait_ready(page, extra_ms: int = 200) -> None:
    page.wait_for_load_state("networkidle")
    page.evaluate("() => document.fonts ? document.fonts.ready : Promise.resolve()")
    if extra_ms:
        page.wait_for_timeout(extra_ms)


def parse_result_n(text: str) -> int:
    m = re.search(r"(\d+)\s*道", text)
    return int(m.group(1)) if m else -1


def check_star_visual(page, slug: str) -> dict:
    return page.evaluate(
        """(slug) => {
          const card = document.querySelector('#dish-grid .dish-card[data-slug="' + slug + '"]');
          if (!card) return { exists: false };
          const btn = card.querySelector('.dc-fav[data-fav-toggle="' + slug + '"]');
          const svg = btn ? btn.querySelector('.dc-fav-ic') : null;
          const nameEl = card.querySelector('.dc-name');
          const bRect = btn ? btn.getBoundingClientRect() : null;
          const nRect = nameEl ? nameEl.getBoundingClientRect() : null;
          const fill = svg ? getComputedStyle(svg).fill : '';
          const color = btn ? getComputedStyle(btn).color : '';
          return {
            exists: !!btn,
            type: btn ? btn.getAttribute('type') : '',
            pressed: btn ? btn.getAttribute('aria-pressed') : '',
            ariaLabel: btn ? btn.getAttribute('aria-label') : '',
            isOn: btn ? btn.classList.contains('is-on') : false,
            insideAnchor: btn ? !!btn.closest('a') : false,
            fill,
            color,
            w: bRect ? bRect.width : 0,
            h: bRect ? bRect.height : 0,
            btnLeft: bRect ? bRect.left : 0,
            btnRight: bRect ? bRect.right : 0,
            nameLeft: nRect ? nRect.left : 0,
            nameRight: nRect ? nRect.right : 0,
            nameText: nameEl ? nameEl.textContent.trim() : '',
          };
        }""",
        slug,
    )


def main() -> int:
    if not SRC_DB.exists():
        print(f"失敗：找不到測試資料庫 {SRC_DB}")
        return 1
    if not (ROOT / "app" / "public" / "assets" / "site.css").exists():
        print("失敗：找不到 app/public/assets/site.css，請先執行 node app/scripts/prepare-assets.mjs")
        return 1

    SHOT_DIR.mkdir(parents=True, exist_ok=True)
    tmp_dir = Path(tempfile.mkdtemp(prefix="zd_pw_fav_star_"))
    tmp_db = tmp_dir / "test.sqlite"
    shutil.copy2(SRC_DB, tmp_db)

    env = os.environ.copy()
    env["PORT"] = str(PORT)
    env["LOCAL_SQLITE_DB"] = str(tmp_db)
    env["SUPER_ADMIN_EMAIL"] = "fav-desktop@example.com,fav-mobile@example.com,fav-auth@example.com"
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
                page.on(
                    "console",
                    lambda m: (errs.append(f"[{tag}] console.error: {m.text}"), all_errors.append(f"[{tag}] console.error: {m.text}"))
                    if m.type == "error"
                    else None,
                )
                return errs

            def setup_active_user(ctx, username: str, email: str, display_name: str, hh_name: str):
                reg = ctx.request.post(
                    f"{BASE}/api/auth/register",
                    data={"username": username, "email": email, "display_name": display_name, "password": "password123"},
                )
                assert reg.status == 201, f"註冊測試帳號失敗：{reg.status} {reg.text()}"
                hh = ctx.request.post(f"{BASE}/api/household/create", data={"name": hh_name})
                assert hh.status == 201, f"建立測試家庭失敗：{hh.status} {hh.text()}"

            def verify_viewport(mode_label: str, mobile: bool, shot_filename: str):
                ctx = new_ctx(mobile=mobile)
                page = ctx.new_page()
                errs = attach_errors(page, mode_label)
                try:
                    u_email = "fav-mobile@example.com" if mobile else "fav-desktop@example.com"
                    u_name = "pw_fav_mob" if mobile else "pw_fav_desk"
                    setup_active_user(ctx, u_name, u_email, "星廚測試", "星廚測試家")
                    page.goto(f"{BASE}/", wait_until="load")
                    wait_ready(page)

                    if mobile:
                        sw = page.evaluate("() => document.documentElement.scrollWidth")
                        assert sw <= 390, f"[{mode_label}] 手機版水平溢出：{sw}"

                    # 確認無無效 HTML（button 絕不巢狀在 a 內）
                    nested = page.evaluate("() => document.querySelectorAll('a button, button a').length")
                    assert nested == 0, f"[{mode_label}] 不得出現 a 與 button 互相巢狀，實得 {nested}"

                    # 取得前兩張卡片的 slug
                    first_slugs = page.evaluate(
                        "() => [...document.querySelectorAll('#dish-grid .dish-card')].slice(0, 3).map(c => c.dataset.slug)"
                    )
                    assert len(first_slugs) >= 3, f"[{mode_label}] 首屏卡片數不足：{first_slugs}"
                    slug1, slug2, slug3 = first_slugs[0], first_slugs[1], first_slugs[2]

                    # 檢查星星熱區 >= 40x40px、在菜名右側且不與菜名重疊、初始為空心星
                    info0 = check_star_visual(page, slug1)
                    assert info0["exists"] and info0["type"] == "button", f"[{mode_label}] 找不到有效星星按鈕：{info0}"
                    assert not info0["insideAnchor"], f"[{mode_label}] 星星按鈕不應巢狀在 <a> 內"
                    assert info0["w"] >= 40 and info0["h"] >= 40, f"[{mode_label}] 觸控熱區應 >= 40x40px：{info0['w']}x{info0['h']}"
                    assert info0["btnLeft"] >= info0["nameRight"] - 1, f"[{mode_label}] 星星應在菜名右側且不重疊：{info0}"
                    assert info0["pressed"] == "false" and not info0["isOn"], f"[{mode_label}] 初始應為未收藏：{info0}"
                    assert info0["ariaLabel"] == f"收藏 {info0['nameText']}", f"[{mode_label}] aria-label 異常：{info0}"
                    assert info0["fill"] == "none", f"[{mode_label}] 未收藏應為空心星（fill: none），實得 {info0['fill']}"

                    # 1. 點星收藏不跳頁（URL 不變）
                    url_before = page.url
                    star1 = page.locator(f'#dish-grid .dc-fav[data-fav-toggle="{slug1}"]')
                    star1.click()
                    page.wait_for_function(
                        "(s) => document.querySelector('#dish-grid .dc-fav[data-fav-toggle=\"' + s + '\"]')?.getAttribute('aria-pressed') === 'true'",
                        arg=slug1,
                        timeout=4000,
                    )
                    page.wait_for_timeout(150)
                    assert page.url == url_before, f"[{mode_label}] 點星不應跳頁：{url_before} -> {page.url}"

                    info1 = check_star_visual(page, slug1)
                    assert info1["pressed"] == "true" and info1["isOn"], f"[{mode_label}] 點星後應為已收藏：{info1}"
                    assert info1["ariaLabel"] == f"取消收藏 {info1['nameText']}", f"[{mode_label}] 已收藏 aria-label 異常：{info1}"
                    assert info1["fill"] != "none" and info1["fill"] != "", f"[{mode_label}] 已收藏應為實心星：{info1['fill']}"

                    # 檢查快照 zd-snap-v1 同步寫入收藏
                    snap_on = page.evaluate("() => JSON.parse(localStorage.getItem('zd-snap-v1') || 'null')")
                    assert snap_on and slug1 in (snap_on.get("favorites") or []), f"[{mode_label}] zd-snap-v1 應含 {slug1}：{snap_on}"

                    # 截圖（第 1 張卡為實心星，第 2、3 張卡為空心星，清楚呈現實心與空心對比）
                    if not mobile:
                        page.mouse.move(10, 10)
                    page.evaluate("() => { const g = document.getElementById('dish-grid'); if (g) g.scrollIntoView({ block: 'start' }); window.scrollBy(0, -140); }")
                    page.wait_for_timeout(150)
                    page.screenshot(path=str(SHOT_DIR / shot_filename))

                    # 2. 重新整理後該卡仍為已收藏，且首屏 SSR 繪製前即為實心（延遲 /api/recipes 驗證零閃爍）
                    delay_api = {"active": True}

                    def slow_recipes(route):
                        if delay_api["active"]:
                            time.sleep(0.35)
                        route.continue_()

                    page.route("**/api/recipes**", slow_recipes)
                    page.reload(wait_until="domcontentloaded")
                    ssr_info = check_star_visual(page, slug1)
                    assert ssr_info["pressed"] == "true" and ssr_info["isOn"], f"[{mode_label}] 重整首屏 SSR 應於首次繪製前即為已收藏：{ssr_info}"
                    assert ssr_info["fill"] != "none", f"[{mode_label}] 重整首屏 SSR 星星應直接為實心：{ssr_info['fill']}"
                    delay_api["active"] = False
                    page.unroute("**/api/recipes**")
                    wait_ready(page)
                    post_info = check_star_visual(page, slug1)
                    assert post_info["pressed"] == "true" and post_info["isOn"], f"[{mode_label}] 載入完成後仍應為已收藏：{post_info}"

                    # 3. 再點星取消收藏
                    page.locator(f'#dish-grid .dc-fav[data-fav-toggle="{slug1}"]').click()
                    page.wait_for_function(
                        "(s) => document.querySelector('#dish-grid .dc-fav[data-fav-toggle=\"' + s + '\"]')?.getAttribute('aria-pressed') === 'false'",
                        arg=slug1,
                        timeout=4000,
                    )
                    assert page.url == url_before, f"[{mode_label}] 取消收藏不應跳頁"
                    info_off = check_star_visual(page, slug1)
                    assert info_off["fill"] == "none" and info_off["ariaLabel"] == f"收藏 {info_off['nameText']}", f"[{mode_label}] 取消後應恢復空心：{info_off}"
                    snap_after = page.evaluate("() => JSON.parse(localStorage.getItem('zd-snap-v1') || 'null')")
                    assert slug1 not in ((snap_after or {}).get("favorites") or []), f"[{mode_label}] 取消後 zd-snap-v1 不應再含 {slug1}"

                    # 4. 先收藏兩道後切到「我的收藏」篩選，取消其中一道後該卡即時消失、計數更新；再取消最後一道顯示空狀態
                    page.locator(f'#dish-grid .dc-fav[data-fav-toggle="{slug1}"]').click()
                    page.locator(f'#dish-grid .dc-fav[data-fav-toggle="{slug2}"]').click()
                    page.wait_for_function(
                        "([a, b]) => document.querySelector('.dc-fav[data-fav-toggle=\"' + a + '\"]')?.getAttribute('aria-pressed') === 'true' && document.querySelector('.dc-fav[data-fav-toggle=\"' + b + '\"]')?.getAttribute('aria-pressed') === 'true'",
                        arg=[slug1, slug2],
                        timeout=4000,
                    )

                    page.locator("#f-fav").click()
                    page.wait_for_function(
                        "() => document.querySelectorAll('#dish-grid .dish-card').length === 2",
                        timeout=6000,
                    )
                    assert parse_result_n(page.locator("#result-n").inner_text()) == 2, f"[{mode_label}] 收藏篩選應顯示找到 2 道"

                    # 在「我的收藏」下取消第一道 → 該卡即時移除、計數變 1
                    page.locator(f'#dish-grid .dc-fav[data-fav-toggle="{slug1}"]').click()
                    page.wait_for_function(
                        "(s) => !document.querySelector('#dish-grid .dish-card[data-slug=\"' + s + '\"]')",
                        arg=slug1,
                        timeout=4000,
                    )
                    assert page.locator("#dish-grid .dish-card").count() == 1, f"[{mode_label}] 取消後清單應剩 1 張卡"
                    assert parse_result_n(page.locator("#result-n").inner_text()) == 1, f"[{mode_label}] 取消後計數應更新為 1 道"
                    assert page.locator("#none-hit").is_hidden(), f"[{mode_label}] 仍有 1 道時不應顯示空狀態"

                    # 取消最後一道 → 清單清空、計數變 0、顯示空狀態
                    page.locator(f'#dish-grid .dc-fav[data-fav-toggle="{slug2}"]').click()
                    page.wait_for_function(
                        "() => document.querySelectorAll('#dish-grid .dish-card').length === 0",
                        timeout=4000,
                    )
                    assert parse_result_n(page.locator("#result-n").inner_text()) == 0, f"[{mode_label}] 全部取消後計數應為 0 道"
                    assert page.locator("#none-hit").is_visible(), f"[{mode_label}] 全部取消後應顯示空狀態"

                    # 切回全部清單
                    page.locator("#f-fav").click()
                    page.wait_for_function("() => document.querySelectorAll('#dish-grid .dish-card').length >= 24", timeout=6000)

                    # 5. 捲動載入第二批後的卡片點星也有效（事件委派）
                    page.evaluate("() => window.scrollTo(0, document.documentElement.scrollHeight)")
                    page.wait_for_function("() => document.querySelectorAll('#dish-grid .dish-card').length >= 48", timeout=8000)
                    batch2_slug = page.evaluate(
                        "() => document.querySelectorAll('#dish-grid .dish-card')[30]?.dataset.slug || ''"
                    )
                    assert batch2_slug, f"[{mode_label}] 應取得第二批卡片 slug"
                    star_b2 = page.locator(f'#dish-grid .dc-fav[data-fav-toggle="{batch2_slug}"]')
                    star_b2.scroll_into_view_if_needed()
                    url_b2 = page.url
                    star_b2.click()
                    page.wait_for_function(
                        "(s) => document.querySelector('#dish-grid .dc-fav[data-fav-toggle=\"' + s + '\"]')?.getAttribute('aria-pressed') === 'true'",
                        arg=batch2_slug,
                        timeout=4000,
                    )
                    assert page.url == url_b2, f"[{mode_label}] 第二批卡片點星不應跳頁"

                    # 點卡片菜名仍正常跳轉至詳頁，且詳頁收藏鈕同步為已收藏
                    page.locator(f'#dish-grid .dish-card[data-slug="{batch2_slug}"] a.dc-link').click()
                    page.wait_for_url(f"**/{batch2_slug}", timeout=6000)
                    wait_ready(page)
                    assert page.locator("#btn-fav").get_attribute("aria-pressed") == "true", f"[{mode_label}] 詳頁收藏鈕應與首頁同步為已收藏"

                    assert not errs, f"[{mode_label}] JS 錯誤：{errs}"
                finally:
                    ctx.close()

            run_case(
                "1. 桌機 1920：菜卡收藏星（不跳頁、重整首屏實心、取消、我的收藏即時移除、第二批事件委派、詳頁同步）",
                lambda: verify_viewport("desktop-1920", False, "home-card-fav-star.png"),
            )
            run_case(
                "2. 手機 390：菜卡收藏星（無水平溢出、觸控熱區 >=40px、全部流程）",
                lambda: verify_viewport("mobile-390", True, "home-card-fav-star-mobile.png"),
            )

            # 3. 已登入帳號路徑（zd-snap-v1 + PUT /api/recipes/:slug/state 同步）與 /fridge 不受影響
            def case_logged_in_and_fridge():
                ctx = new_ctx(mobile=False)
                page = ctx.new_page()
                errs = attach_errors(page, "auth-and-fridge")
                try:
                    setup_active_user(ctx, "pw_fav_star_u", "fav-auth@example.com", "星廚", "星廚家")

                    page.goto(f"{BASE}/", wait_until="load")
                    wait_ready(page)
                    slug_a = page.evaluate("() => document.querySelector('#dish-grid .dish-card')?.dataset.slug")
                    assert slug_a
                    page.locator(f'#dish-grid .dc-fav[data-fav-toggle="{slug_a}"]').click()
                    page.wait_for_function(
                        "(s) => document.querySelector('#dish-grid .dc-fav[data-fav-toggle=\"' + s + '\"]')?.getAttribute('aria-pressed') === 'true'",
                        arg=slug_a,
                        timeout=4000,
                    )
                    page.wait_for_timeout(300)

                    # 確認 zd-snap-v1 與後端 /api/recipes/:slug/state 都同步更新
                    snap = page.evaluate("() => JSON.parse(localStorage.getItem('zd-snap-v1') || 'null')")
                    assert snap and slug_a in (snap.get("favorites") or []), f"登入後 zd-snap-v1 應含 {slug_a}：{snap}"
                    st_res = ctx.request.get(f"{BASE}/api/recipes/{slug_a}/state")
                    assert st_res.status == 200 and st_res.json()["state"]["is_favorite"] is True, "後端 API 應已同步收藏狀態"

                    # 重整驗證登入首屏 SSR 直接實心
                    page.reload(wait_until="domcontentloaded")
                    ssr_auth = check_star_visual(page, slug_a)
                    assert ssr_auth["pressed"] == "true" and ssr_auth["isOn"] and ssr_auth["fill"] != "none", f"登入重整首屏應為實心：{ssr_auth}"
                    wait_ready(page)

                    # 切到 /fridge：清冰箱不出現菜卡星星按鈕（確保 /fridge 版型不變）
                    page.goto(f"{BASE}/fridge", wait_until="load")
                    wait_ready(page)
                    page.locator("#fr-quick .fr-q-b").first.click()
                    page.locator("#fr-go").click()
                    page.wait_for_selector("#fr-grid .dish-card", timeout=6000)
                    assert page.locator("#fr-grid .dc-fav").count() == 0, "/fridge 菜卡不應出現星星按鈕，維持原版型"
                    assert page.locator("#fr-grid .dish-card > a").count() > 0, "/fridge 菜卡應維持原本直接 <a> 結構"

                    assert not errs, f"登入與清冰箱驗證 JS 錯誤：{errs}"
                finally:
                    ctx.close()

            run_case("3. 已登入同步（zd-snap-v1 + API + 首屏實心）＆ /fridge 畫面不變", case_logged_in_and_fridge)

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

    expected_shots = ["home-card-fav-star.png", "home-card-fav-star-mobile.png"]
    missing = [s for s in expected_shots if not (SHOT_DIR / s).exists()]
    if missing:
        print(f"缺少截圖：{missing}")
        return 1
    print(f"已產出截圖於 {SHOT_DIR}：{', '.join(expected_shots)}")
    return 0 if passed == total else 1


if __name__ == "__main__":
    sys.exit(main())
