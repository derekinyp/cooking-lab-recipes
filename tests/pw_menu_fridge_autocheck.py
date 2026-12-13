#!/usr/bin/env python3
"""振達廚房 v2 菜單卡 (/menu)「冰箱已有・請確認」預設自動打勾 Playwright 實測與截圖腳本。

啟動本機 local-preview.ts（複製 test.sqlite 到暫存檔，PORT=8808），
以桌機 1920 與手機 390 各跑一遍完整實點驗證（含未登入 localStorage 與登入 API 同步），
並輸出截圖到：
  /workspace/cooking-system/v2-photos-b12-15-screenshots/menu-fridge-autocheck.png
"""
import functools
import os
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
PORT = int(os.environ.get("PW_FRIDGE_AUTOCHECK_PORT", "8808"))
BASE = f"http://127.0.0.1:{PORT}"

INIT_STUB = """
(() => {
  window.__COPIED_TEXT__ = '';
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: {
      writeText: async (text) => {
        window.__COPIED_TEXT__ = String(text || '');
      }
    }
  });
  Object.defineProperty(navigator, 'wakeLock', {
    configurable: true,
    value: {
      request: async (type) => ({
        type: type || 'screen',
        released: false,
        addEventListener() {},
        removeEventListener() {},
        async release() { this.released = true; }
      })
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


def read_rows(page) -> dict:
    rows = page.evaluate("""() =>
      [...document.querySelectorAll('#mc-groups .sl-row')].map((li) => {
        const cb = li.querySelector('input[type="checkbox"]');
        return {
          name: (li.querySelector('.sl-nm')?.textContent || '').trim(),
          ci: cb ? cb.dataset.bought : '',
          checked: cb ? cb.checked : false,
          inFridge: li.classList.contains('is-in-fridge'),
          isBought: li.classList.contains('is-bought'),
          hidden: li.hidden,
          hasBadge: !!li.querySelector('.sl-fridge-have'),
        };
      })
    """)
    return {r["name"]: r for r in rows}


def copy_unbought(page) -> str:
    page.evaluate("() => { window.__COPIED_TEXT__ = ''; }")
    page.locator("#mc-copy").click()
    page.wait_for_function("() => window.__COPIED_TEXT__.length > 0", timeout=4000)
    return page.evaluate("() => window.__COPIED_TEXT__")


def main() -> int:
    if not SRC_DB.exists():
        print(f"失敗：找不到測試資料庫 {SRC_DB}")
        return 1
    if not (ROOT / "app" / "public" / "assets" / "site.css").exists():
        print("失敗：找不到 app/public/assets/site.css，請先執行 node app/scripts/prepare-assets.mjs")
        return 1

    SHOT_DIR.mkdir(parents=True, exist_ok=True)
    tmp_dir = Path(tempfile.mkdtemp(prefix="zd_pw_fridge_ac_"))
    tmp_db = tmp_dir / "test.sqlite"
    shutil.copy2(SRC_DB, tmp_db)

    env = os.environ.copy()
    env["PORT"] = str(PORT)
    env["LOCAL_SQLITE_DB"] = str(tmp_db)
    env["SUPER_ADMIN_EMAIL"] = "ac-desktop@example.com,ac-mobile@example.com,ac-auth@example.com"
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
                ctx.add_init_script(INIT_STUB)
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

            def verify_viewport(mode_label: str, mobile: bool, take_shot: bool):
                ctx = new_ctx(mobile=mobile)
                page = ctx.new_page()
                errs = attach_errors(page, mode_label)
                try:
                    u_email = "ac-mobile@example.com" if mobile else "ac-desktop@example.com"
                    u_name = "pw_ac_mob" if mobile else "pw_ac_desk"
                    setup_active_user(ctx, u_name, u_email, "凍廚測試", "凍廚測試家")

                    # 1. 先到 /fridge 放入「雞腿」與「紅蘿蔔」（實點主食材加入流程）
                    page.goto(f"{BASE}/fridge", wait_until="load")
                    wait_ready(page)
                    page.locator("#fr-q").fill("雞腿")
                    page.locator("#fr-add").click()
                    page.locator("#fr-q").fill("紅蘿蔔")
                    page.locator("#fr-add").click()
                    page.wait_for_function(
                        "() => document.querySelectorAll('#fr-tbody tr').length >= 2",
                        timeout=4000,
                    )
                    wait_ready(page)

                    # 2. 加入用到它們的菜（三杯雞 + 白菜滷）並開啟 /menu
                    put_mc = ctx.request.put(
                        f"{BASE}/api/shopping/state",
                        data={"selected_slugs": ["sanbei_ji", "baicai_lu"], "dish_people": {"sanbei_ji": 2, "baicai_lu": 3}},
                    )
                    assert put_mc.status == 200
                    page.goto(f"{BASE}/menu", wait_until="load")
                    wait_ready(page)
                    page.wait_for_selector("#mc-groups .sl-fridge-have", timeout=6000)

                    if mobile:
                        sw = page.evaluate("() => document.documentElement.scrollWidth")
                        assert sw <= 390, f"[{mode_label}] 手機 /menu 水平溢出：{sw}"

                    # 3. 冰箱已有項目預設自動打勾；不在冰箱的項目未勾選
                    rows0 = read_rows(page)
                    for nm in ("帶骨雞腿塊", "紅蘿蔔"):
                        assert nm in rows0, f"[{mode_label}] 採買清單應含「{nm}」"
                        assert rows0[nm]["inFridge"] and rows0[nm]["hasBadge"], f"[{mode_label}] 「{nm}」應標示冰箱已有：{rows0[nm]}"
                        assert rows0[nm]["checked"] and rows0[nm]["isBought"], f"[{mode_label}] 「{nm}」預設應自動打勾：{rows0[nm]}"
                    assert "大白菜" in rows0 and not rows0["大白菜"]["inFridge"] and not rows0["大白菜"]["checked"], (
                        f"[{mode_label}] 不在冰箱的「大白菜」應預設未勾選：{rows0.get('大白菜')}"
                    )

                    # 4. 「把已買的 N 樣生鮮入庫」：自動勾選的冰箱項目不計入待入庫
                    restock_btn = page.locator("#mc-restock-btn")
                    assert restock_btn.is_disabled(), f"[{mode_label}] 僅有冰箱自動勾選時入庫鈕應為 disabled"
                    assert restock_btn.get_attribute("data-fresh-count") == "0", (
                        f"[{mode_label}] 冰箱已有項目不應計入待入庫：{restock_btn.get_attribute('data-fresh-count')}"
                    )

                    if take_shot:
                        page.evaluate("() => { const r = document.getElementById('mc-shop').getBoundingClientRect(); window.scrollTo(0, Math.max(0, window.scrollY + r.top - 90)); }")
                        page.wait_for_timeout(150)
                        page.screenshot(path=str(SHOT_DIR / "menu-fridge-autocheck.png"))

                    # 5. 「複製未買清單」預設不含自動打勾的冰箱項目，但包含未買的大白菜
                    copied0 = copy_unbought(page)
                    assert "大白菜" in copied0, f"[{mode_label}] 複製未買清單應含大白菜：{copied0}"
                    assert "□ 帶骨雞腿塊" not in copied0 and "□ 紅蘿蔔" not in copied0, (
                        f"[{mode_label}] 複製未買清單預設不應包含冰箱已有的項目：{copied0}"
                    )

                    # 6. 勾選「隱藏已買」時，自動勾選的冰箱項目會隱藏
                    page.locator("#mc-hide-bought").click()
                    rows_hidden = read_rows(page)
                    assert rows_hidden["帶骨雞腿塊"]["hidden"] and rows_hidden["紅蘿蔔"]["hidden"], (
                        f"[{mode_label}] 隱藏已買開啟時，冰箱已有自動打勾項目應隱藏"
                    )
                    assert not rows_hidden["大白菜"]["hidden"]
                    page.locator("#mc-hide-bought").click()

                    # 7. 勾選原本不在冰箱的生鮮「大白菜」→ 入庫計數應為 1（仍排除冰箱已有的雞腿與紅蘿蔔）
                    cabbage_ci = rows0["大白菜"]["ci"]
                    page.locator(f'#mc-groups input[data-bought="{cabbage_ci}"]').click()
                    page.wait_for_function(
                        "() => document.getElementById('mc-restock-btn')?.getAttribute('data-fresh-count') === '1'",
                        timeout=4000,
                    )
                    assert not restock_btn.is_disabled() and "1 樣生鮮入庫" in restock_btn.inner_text()
                    # 還原取消勾選大白菜
                    page.locator(f'#mc-groups input[data-bought="{cabbage_ci}"]').click()
                    page.wait_for_function(
                        "() => document.getElementById('mc-restock-btn')?.getAttribute('data-fresh-count') === '0'",
                        timeout=4000,
                    )

                    # 8. 手動取消勾選「帶骨雞腿塊」
                    chicken_ci = rows0["帶骨雞腿塊"]["ci"]
                    page.locator(f'#mc-groups input[data-bought="{chicken_ci}"]').click()
                    page.wait_for_function(
                        "(k) => { const el = document.querySelector('#mc-groups input[data-bought=\"' + k + '\"]'); return el && !el.checked; }",
                        arg=chicken_ci,
                        timeout=4000,
                    )
                    rows_un = read_rows(page)
                    assert not rows_un["帶骨雞腿塊"]["checked"] and rows_un["帶骨雞腿塊"]["inFridge"], (
                        f"[{mode_label}] 手動取消後帶骨雞腿塊應為未勾選且保留冰箱徽章：{rows_un['帶骨雞腿塊']}"
                    )
                    assert rows_un["紅蘿蔔"]["checked"], f"[{mode_label}] 未手動取消的「紅蘿蔔」仍應維持自動打勾"

                    # 9. 重繪（單道調人份＋批次「全部設為 4 人份」）後仍未勾選
                    page.locator('#mc-list [data-slug="sanbei_ji"][data-step="1"]').click()
                    page.wait_for_function(
                        "() => document.querySelector('#mc-list [data-ppl=\"sanbei_ji\"]')?.textContent.trim() === '3 人份'",
                        timeout=4000,
                    )
                    assert not read_rows(page)["帶骨雞腿塊"]["checked"], f"[{mode_label}] 單道調人份重繪後不應自動勾回"

                    page.locator("#mc-batch-inc").click()
                    page.locator("#mc-batch-apply").click()
                    page.wait_for_function(
                        "() => [...document.querySelectorAll('#mc-list [data-ppl]')].every((el) => el.textContent.trim() === '4 人份')",
                        timeout=4000,
                    )
                    assert not read_rows(page)["帶骨雞腿塊"]["checked"], f"[{mode_label}] 批次調人份重繪後不應自動勾回"

                    # 10. 重新整理後仍未勾選
                    page.reload(wait_until="load")
                    wait_ready(page)
                    page.wait_for_selector("#mc-groups .sl-fridge-have", timeout=6000)
                    rows_rel = read_rows(page)
                    assert not rows_rel["帶骨雞腿塊"]["checked"], f"[{mode_label}] 重新整理後手動取消的項目不應自動勾回：{rows_rel['帶骨雞腿塊']}"
                    assert rows_rel["紅蘿蔔"]["checked"], f"[{mode_label}] 重新整理後未手動取消的「紅蘿蔔」應仍自動打勾"

                    # 11. 複製未買清單改為包含「帶骨雞腿塊」，仍不含「紅蘿蔔」
                    copied1 = copy_unbought(page)
                    assert "□ 帶骨雞腿塊" in copied1, f"[{mode_label}] 手動取消後複製未買清單應包含帶骨雞腿塊：{copied1}"
                    assert "□ 紅蘿蔔" not in copied1, f"[{mode_label}] 仍自動勾選的紅蘿蔔不應出現在複製未買清單：{copied1}"

                    print(f"   [{mode_label}] 預設自動勾選、入庫計數排除、手動取消經調人份與重整皆維持未勾選、複製清單同步正確")
                    assert not errs, f"[{mode_label}] JS 錯誤：{errs}"
                finally:
                    ctx.close()

            run_case(
                "1. 桌機 1920：冰箱已有預設自動打勾、複製排除、入庫計數排除、手動取消跨調人份與重整保留",
                lambda: verify_viewport("desktop-1920", False, True),
            )
            run_case(
                "2. 手機 390：無水平溢出、完整自動打勾與手動取消覆寫流程",
                lambda: verify_viewport("mobile-390", True, False),
            )

            # 3. 已登入帳號路徑：走既有 PUT /api/shopping/state 同步手動取消覆寫
            def case_logged_in_autocheck():
                ctx = new_ctx(mobile=False)
                page = ctx.new_page()
                errs = attach_errors(page, "auth-autocheck")
                try:
                    setup_active_user(ctx, "pw_ac_u", "ac-auth@example.com", "凍廚", "凍廚家")
                    assert ctx.request.put(f"{BASE}/api/fridge/state", data={"items": ["雞腿", "蒜頭"]}).status == 200
                    assert ctx.request.put(
                        f"{BASE}/api/shopping/state",
                        data={"selected_slugs": ["sanbei_ji", "baicai_lu"], "dish_people": {"sanbei_ji": 2, "baicai_lu": 2}},
                    ).status == 200

                    page.goto(f"{BASE}/menu", wait_until="load")
                    wait_ready(page)
                    page.wait_for_selector("#mc-groups .sl-fridge-have", timeout=6000)

                    rows = read_rows(page)
                    assert rows["帶骨雞腿塊"]["checked"] and rows["蒜"]["checked"], "登入後冰箱已有項目預設應自動打勾"
                    assert page.locator("#mc-restock-btn").get_attribute("data-fresh-count") == "0", "登入後冰箱已有項目不計入待入庫"

                    chicken_ci = rows["帶骨雞腿塊"]["ci"]
                    with page.expect_response(lambda r: "/api/shopping/state" in r.url and r.request.method == "PUT" and r.status == 200):
                        page.locator(f'#mc-groups input[data-bought="{chicken_ci}"]').click()
                    page.wait_for_function(
                        "(k) => { const el = document.querySelector('#mc-groups input[data-bought=\"' + k + '\"]'); return el && !el.checked; }",
                        arg=chicken_ci,
                        timeout=4000,
                    )

                    # 確認後端 bought_json 儲存 false 覆寫，且重整後仍未勾選
                    st = ctx.request.get(f"{BASE}/api/shopping/state").json()
                    assert st["state"]["bought"].get(chicken_ci) is False, f"後端 bought 應存 false 覆寫：{st['state']['bought']}"

                    page.reload(wait_until="load")
                    wait_ready(page)
                    page.wait_for_selector("#mc-groups .sl-fridge-have", timeout=6000)
                    rows2 = read_rows(page)
                    assert not rows2["帶骨雞腿塊"]["checked"], "登入重整後手動取消的項目應保持未勾選"
                    assert rows2["蒜"]["checked"], "登入重整後未取消的冰箱項目仍應自動打勾"
                    assert not errs, f"登入同步路徑 JS 錯誤：{errs}"
                finally:
                    ctx.close()

            run_case("3. 已登入帳號：冰箱已有自動打勾與手動取消覆寫走既有 PUT /api/shopping/state 並重整保留", case_logged_in_autocheck)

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

    shot = SHOT_DIR / "menu-fridge-autocheck.png"
    if not shot.exists():
        print(f"缺少截圖：{shot}")
        return 1
    print(f"已產出截圖於 {shot}")
    return 0 if passed == total else 1


if __name__ == "__main__":
    sys.exit(main())
