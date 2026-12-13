#!/usr/bin/env python3
"""振達廚房 v2 菜單卡 (/menu)「全部設為 N 人份」一鍵批次調整 Playwright 實測與截圖腳本。

啟動本機 local-preview.ts（複製 test.sqlite 到暫存檔，PORT=8807），
以桌機 1920 與手機 390 各跑一遍完整實點驗證（含未登入 localStorage 與登入 API 同步），
並輸出截圖到：
  /workspace/cooking-system/v2-photos-b12-15-screenshots/menu-batch-servings.png
  /workspace/cooking-system/v2-photos-b12-15-screenshots/menu-batch-servings-mobile.png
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
PORT = int(os.environ.get("PW_MENU_BATCH_PORT", "8807"))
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


def parse_grams(text: str) -> float:
    m = re.search(r"(\d+(?:\.\d+)?)\s*(?:公克|克|g|毫升|ml)", text, re.I)
    return float(m.group(1)) if m else -1.0


def read_shop_amounts(page) -> dict:
    rows = page.evaluate("""() =>
      [...document.querySelectorAll('#mc-groups .sl-row')].map((li) => ({
        name: (li.querySelector('.sl-nm')?.textContent || '').trim(),
        amt: (li.querySelector('.sl-amt')?.textContent || '').trim(),
        inFridge: li.classList.contains('is-in-fridge'),
        hasBadge: !!li.querySelector('.sl-fridge-have'),
      }))
    """)
    return {r["name"]: r for r in rows}


def read_dish_people(page) -> dict:
    return page.evaluate("""() => {
      const out = {};
      document.querySelectorAll('#mc-list [data-ppl]').forEach((el) => {
        const m = (el.textContent || '').match(/(\\d+)/);
        out[el.dataset.ppl] = m ? Number(m[1]) : 0;
      });
      return out;
    }""")


def main() -> int:
    if not SRC_DB.exists():
        print(f"失敗：找不到測試資料庫 {SRC_DB}")
        return 1
    if not (ROOT / "app" / "public" / "assets" / "site.css").exists():
        print("失敗：找不到 app/public/assets/site.css，請先執行 node app/scripts/prepare-assets.mjs")
        return 1

    SHOT_DIR.mkdir(parents=True, exist_ok=True)
    tmp_dir = Path(tempfile.mkdtemp(prefix="zd_pw_menu_batch_"))
    tmp_db = tmp_dir / "test.sqlite"
    shutil.copy2(SRC_DB, tmp_db)

    env = os.environ.copy()
    env["PORT"] = str(PORT)
    env["LOCAL_SQLITE_DB"] = str(tmp_db)
    env["SUPER_ADMIN_EMAIL"] = "batch-desktop@example.com,batch-mobile@example.com,batch-auth@example.com"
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
                    u_email = "batch-mobile@example.com" if mobile else "batch-desktop@example.com"
                    u_name = "pw_batch_mob" if mobile else "pw_batch_desk"
                    setup_active_user(ctx, u_name, u_email, "批廚測試", "批廚測試家")

                    # 0. 空菜單時批次控制項應隱藏
                    page.goto(f"{BASE}/menu", wait_until="load")
                    wait_ready(page)
                    assert page.locator("#mc-batch-ppl").is_hidden(), f"[{mode_label}] 菜單為空時批次人份控制項應隱藏"

                    # 1. 寫入 3 道人份不同的菜（2、4、2 人份 → 最常見為 2 人份）與冰箱食材
                    assert ctx.request.put(
                        f"{BASE}/api/shopping/state",
                        data={
                            "selected_slugs": ["sanbei_ji", "baicai_lu", "mapo_doufu"],
                            "dish_people": {"sanbei_ji": 2, "baicai_lu": 4, "mapo_doufu": 2},
                        },
                    ).status == 200
                    assert ctx.request.put(f"{BASE}/api/fridge/state", data={"items": ["蒜頭", "雞腿"]}).status == 200
                    page.reload(wait_until="load")
                    wait_ready(page)
                    page.wait_for_selector("#mc-groups .sl-row", timeout=6000)

                    if mobile:
                        sw = page.evaluate("() => document.documentElement.scrollWidth")
                        assert sw <= 390, f"[{mode_label}] 手機版 /menu 水平溢出：{sw}"

                    assert page.locator("#mc-batch-ppl").is_visible(), f"[{mode_label}] 有菜時應顯示「全部設為 N 人份」控制項"
                    init_ppl = read_dish_people(page)
                    assert init_ppl == {"sanbei_ji": 2, "baicai_lu": 4, "mapo_doufu": 2}, f"[{mode_label}] 初始人份不符：{init_ppl}"
                    assert page.locator("#mc-batch-val").inner_text().strip() == "2 人份", f"[{mode_label}] 預設 N 應為最常見人份 2"

                    # 記錄批次調整前的採買清單份量與冰箱已有標示
                    shop_before = read_shop_amounts(page)
                    assert "帶骨雞腿塊" in shop_before and shop_before["帶骨雞腿塊"]["hasBadge"], f"[{mode_label}] 應含帶骨雞腿塊與冰箱已有徽章"
                    assert "九層塔" in shop_before and "大白菜" in shop_before and "石膏豆腐" in shop_before, f"[{mode_label}] 採買清單缺預期食材：{list(shop_before.keys())}"
                    basil_before = parse_grams(shop_before["九層塔"]["amt"])
                    cabbage_before = parse_grams(shop_before["大白菜"]["amt"])
                    tofu_before = parse_grams(shop_before["石膏豆腐"]["amt"])
                    assert basil_before > 0 and cabbage_before > 0 and tofu_before > 0, f"[{mode_label}] 調整前克數異常：{shop_before}"

                    # 2. 操作「全部設為 6 人份」：由 2 按 ＋ 四次到 6，再按「套用」
                    for _ in range(4):
                        page.locator("#mc-batch-inc").click()
                    assert page.locator("#mc-batch-val").inner_text().strip() == "6 人份", f"[{mode_label}] 步進後應顯示 6 人份"
                    with page.expect_response(lambda r: "/api/shopping/state" in r.url and r.request.method == "PUT" and r.status == 200):
                        page.locator("#mc-batch-apply").click()
                    page.wait_for_function(
                        """() => {
                          const els = [...document.querySelectorAll('#mc-list [data-ppl]')];
                          return els.length === 3 && els.every((el) => el.textContent.trim() === '6 人份');
                        }""",
                        timeout=4000,
                    )
                    after_ppl = read_dish_people(page)
                    assert after_ppl == {"sanbei_ji": 6, "baicai_lu": 6, "mapo_doufu": 6}, f"[{mode_label}] 全部菜應同步為 6 人份：{after_ppl}"

                    # 3. 採買清單即時重算且「冰箱已有・請確認」照舊
                    shop_after = read_shop_amounts(page)
                    basil_after = parse_grams(shop_after["九層塔"]["amt"])
                    cabbage_after = parse_grams(shop_after["大白菜"]["amt"])
                    tofu_after = parse_grams(shop_after["石膏豆腐"]["amt"])
                    assert basil_after > basil_before * 2.5, (
                        f"[{mode_label}] 九層塔（三杯雞 2→6 人份）應增為約 3 倍：{basil_before} -> {basil_after}"
                    )
                    assert cabbage_after > cabbage_before * 1.3, (
                        f"[{mode_label}] 大白菜（白菜滷 4→6 人份）應增為約 1.5 倍：{cabbage_before} -> {cabbage_after}"
                    )
                    assert tofu_after > tofu_before * 2.5, (
                        f"[{mode_label}] 石膏豆腐（麻婆豆腐 2→6 人份）應增為約 3 倍：{tofu_before} -> {tofu_after}"
                    )
                    assert shop_after["帶骨雞腿塊"]["hasBadge"] and shop_after["帶骨雞腿塊"]["inFridge"], (
                        f"[{mode_label}] 批次調整後「冰箱已有・請確認」標示應維持：{shop_after['帶骨雞腿塊']}"
                    )
                    print(
                        f"   [{mode_label}] 批次全部設為 6 人份：九層塔 {basil_before:g}g→{basil_after:g}g，大白菜 {cabbage_before:g}g→{cabbage_after:g}g，石膏豆腐 {tofu_before:g}g→{tofu_after:g}g"
                    )

                    if mobile:
                        sw2 = page.evaluate("() => document.documentElement.scrollWidth")
                        assert sw2 <= 390, f"[{mode_label}] 批次套用後手機版水平溢出：{sw2}"

                    # 截圖（含「這次要煮的」標題列右側控制項、所有菜 6 人份、下方採買清單）
                    if not mobile:
                        page.mouse.move(10, 10)
                    page.evaluate("() => window.scrollTo(0, 0)")
                    page.wait_for_timeout(150)
                    page.screenshot(path=str(SHOT_DIR / shot_filename))

                    # 4. 重新整理後維持 6 人份與相同採買份量
                    page.reload(wait_until="load")
                    wait_ready(page)
                    page.wait_for_selector("#mc-groups .sl-row", timeout=6000)
                    reload_ppl = read_dish_people(page)
                    assert reload_ppl == {"sanbei_ji": 6, "baicai_lu": 6, "mapo_doufu": 6}, f"[{mode_label}] 重整後應維持 6 人份：{reload_ppl}"
                    assert page.locator("#mc-batch-val").inner_text().strip() == "6 人份"
                    shop_reload = read_shop_amounts(page)
                    assert parse_grams(shop_reload["九層塔"]["amt"]) == basil_after, f"[{mode_label}] 重整後採買份量應維持"
                    assert parse_grams(shop_reload["大白菜"]["amt"]) == cabbage_after, f"[{mode_label}] 重整後大白菜份量應維持"

                    # 5. 單道菜仍可個別調整（將三杯雞按 − 改為 5 人份，其餘維持 6 人份）
                    page.locator('#mc-list [data-slug="sanbei_ji"][data-step="-1"]').click()
                    page.wait_for_function(
                        "() => document.querySelector('#mc-list [data-ppl=\"sanbei_ji\"]')?.textContent.trim() === '5 人份'",
                        timeout=4000,
                    )
                    indiv_ppl = read_dish_people(page)
                    assert indiv_ppl == {"sanbei_ji": 5, "baicai_lu": 6, "mapo_doufu": 6}, f"[{mode_label}] 個別調整後人份異常：{indiv_ppl}"
                    shop_indiv = read_shop_amounts(page)
                    basil_indiv = parse_grams(shop_indiv["九層塔"]["amt"])
                    assert basil_indiv < basil_after, f"[{mode_label}] 個別調降三杯雞後九層塔克數應減少：{basil_after} -> {basil_indiv}"

                    # 測試下限按鈕（1 人份時 − 應 disabled）
                    for _ in range(5):
                        page.locator("#mc-batch-dec").click()
                    assert page.locator("#mc-batch-val").inner_text().strip() == "1 人份"
                    assert page.locator("#mc-batch-dec").is_disabled(), f"[{mode_label}] 1 人份時減少鈕應停用"

                    assert not errs, f"[{mode_label}] JS 錯誤：{errs}"
                finally:
                    ctx.close()

            run_case(
                "1. 桌機 1920：空菜單隱藏、批次全部設為 N 人份、即時重算採買清單與冰箱標示、重整維持、單道可再調",
                lambda: verify_viewport("desktop-1920", False, "menu-batch-servings.png"),
            )
            run_case(
                "2. 手機 390：無水平溢出、完整批次調整與個別調整流程",
                lambda: verify_viewport("mobile-390", True, "menu-batch-servings-mobile.png"),
            )

            # 3. 登入帳號路徑：走既有 PUT /api/shopping/state 同步並重整維持
            def case_logged_in_sync():
                ctx = new_ctx(mobile=False)
                page = ctx.new_page()
                errs = attach_errors(page, "auth-sync")
                try:
                    setup_active_user(ctx, "pw_batch_u", "batch-auth@example.com", "批廚", "批廚家")
                    put = ctx.request.put(
                        f"{BASE}/api/shopping/state",
                        data={
                            "selected_slugs": ["sanbei_ji", "baicai_lu"],
                            "dish_people": {"sanbei_ji": 2, "baicai_lu": 5},
                        },
                    )
                    assert put.status == 200

                    page.goto(f"{BASE}/menu", wait_until="load")
                    wait_ready(page)
                    page.wait_for_selector("#mc-groups .sl-row", timeout=6000)
                    assert read_dish_people(page) == {"sanbei_ji": 2, "baicai_lu": 5}
                    # 平手時取第一道菜的人份（2 人份）
                    assert page.locator("#mc-batch-val").inner_text().strip() == "2 人份"

                    # 調成 4 人份並套用，確認同步寫入既有 /api/shopping/state
                    page.locator("#mc-batch-inc").click()
                    page.locator("#mc-batch-inc").click()
                    with page.expect_response(lambda r: "/api/shopping/state" in r.url and r.request.method == "PUT" and r.status == 200):
                        page.locator("#mc-batch-apply").click()
                    page.wait_for_function(
                        "() => [...document.querySelectorAll('#mc-list [data-ppl]')].every(el => el.textContent.trim() === '4 人份')",
                        timeout=4000,
                    )

                    # 驗證後端 DB 狀態與重整一致
                    st_res = ctx.request.get(f"{BASE}/api/shopping/state")
                    assert st_res.status == 200
                    assert st_res.json()["state"]["dish_people"] == {"sanbei_ji": 4, "baicai_lu": 4}

                    page.reload(wait_until="load")
                    wait_ready(page)
                    assert read_dish_people(page) == {"sanbei_ji": 4, "baicai_lu": 4}
                    assert not errs, f"登入同步路徑 JS 錯誤：{errs}"
                finally:
                    ctx.close()

            run_case("3. 已登入帳號：批次全部設為 N 人份走既有 PUT /api/shopping/state 並重整維持", case_logged_in_sync)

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

    expected_shots = ["menu-batch-servings.png", "menu-batch-servings-mobile.png"]
    missing = [s for s in expected_shots if not (SHOT_DIR / s).exists()]
    if missing:
        print(f"缺少截圖：{missing}")
        return 1
    print(f"已產出截圖於 {SHOT_DIR}：{', '.join(expected_shots)}")
    return 0 if passed == total else 1


if __name__ == "__main__":
    sys.exit(main())
