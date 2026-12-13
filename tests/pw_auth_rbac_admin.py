#!/usr/bin/env python3
"""振達廚房 v2「分級門禁＋超級管理員後台＋Google 登入＋隱私權／條款」Playwright 實測與截圖腳本。

啟動本機 local-preview.ts（複製 test.sqlite 到暫存檔，PORT=8811，SUPER_ADMIN_EMAIL=chef-admin@example.com），
以桌機 1920×1080 與手機 390×844 實點驗證全部路徑，並輸出截圖到：
  /workspace/cooking-system/v2-auth-rbac-screenshots/
"""
import functools
import json
import os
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
SHOT_DIR = Path("/workspace/cooking-system/v2-auth-rbac-screenshots")
CHROME = os.environ.get("CHROME_BIN") or "/usr/bin/google-chrome"
PORT = int(os.environ.get("PW_AUTH_RBAC_PORT", "8811"))
BASE = f"http://127.0.0.1:{PORT}"
SUPER_ADMIN_EMAIL = "chef-admin@example.com"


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


def http_json(method: str, path: str, body: dict | None = None, cookie: str = "") -> tuple[int, dict]:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {}
    if data is not None:
        headers["Content-Type"] = "application/json"
    if cookie:
        headers["Cookie"] = cookie
    req = urllib.request.Request(f"{BASE}{path}", data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            raw = resp.read().decode("utf-8")
            return resp.status, json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8")
        try:
            parsed = json.loads(raw) if raw else {}
        except Exception:
            parsed = {"raw": raw}
        return e.code, parsed


def main() -> int:
    if not SRC_DB.exists():
        print(f"失敗：找不到測試資料庫 {SRC_DB}")
        return 1
    if not (ROOT / "app" / "public" / "assets" / "site.css").exists():
        print("失敗：找不到 app/public/assets/site.css，請先執行 node app/scripts/prepare-assets.mjs")
        return 1

    SHOT_DIR.mkdir(parents=True, exist_ok=True)
    tmp_dir = Path(tempfile.mkdtemp(prefix="zd_pw_auth_rbac_"))
    tmp_db = tmp_dir / "test.sqlite"
    shutil.copy2(SRC_DB, tmp_db)

    env = os.environ.copy()
    env["PORT"] = str(PORT)
    env["LOCAL_SQLITE_DB"] = str(tmp_db)
    env["SUPER_ADMIN_EMAIL"] = SUPER_ADMIN_EMAIL
    env["GOOGLE_CLIENT_ID"] = ""
    env["GOOGLE_CLIENT_SECRET"] = ""

    proc = subprocess.Popen(
        ["node", "--experimental-strip-types", "app/scripts/local-preview.ts"],
        cwd=str(ROOT),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )

    results: list[tuple[str, bool, str]] = []
    console_errors: list[str] = []
    page_errors: list[str] = []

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
                        viewport={"width": 1920, "height": 1080},
                        locale="zh-TW",
                    )
                ctx.add_init_script(
                    """(() => {
                      Object.defineProperty(navigator, 'clipboard', {
                        configurable: true,
                        value: { writeText: async (t) => { window.__COPIED__ = String(t || ''); } }
                      });
                    })();"""
                )
                return ctx

            def attach(page, tag: str):
                page.on("pageerror", lambda e: page_errors.append(f"[{tag}] pageerror: {e}"))
                page.on(
                    "console",
                    lambda m: console_errors.append(f"[{tag}] console.error: {m.text}")
                    if m.type == "error"
                    else None,
                )

            # 1) 訪客瀏覽公開頁、照片載入、受保護頁攔截與寫入動作導登入
            def case_guest_public_and_gate():
                ctx = new_ctx(mobile=False)
                page = ctx.new_page()
                attach(page, "guest-desktop")
                try:
                    page.goto(f"{BASE}/", wait_until="load")
                    wait_ready(page)
                    photo_ok = page.evaluate(
                        """() => {
                          const imgs = [...document.querySelectorAll('#dish-grid img.dc-photo')];
                          return imgs.filter(img => img.complete && img.naturalWidth > 0).length;
                        }"""
                    )
                    assert photo_ok > 0, f"首頁應有成功載入的照片（naturalWidth>0），實得 {photo_ok}"
                    page.screenshot(path=str(SHOT_DIR / "guest-home-desktop.png"), full_page=False)

                    # 訪客開食譜詳頁（照片載入成功）
                    page.goto(f"{BASE}/recipes/sanbei_ji", wait_until="load")
                    wait_ready(page)
                    assert "三杯雞" in page.title()
                    detail_photo = page.evaluate(
                        """() => {
                          const img = document.querySelector('main img');
                          return img ? (img.complete && img.naturalWidth > 0) : true;
                        }"""
                    )
                    assert detail_photo, "食譜詳頁照片應載入成功"

                    # 訪客點詳頁「加入菜單卡」→ 導向 /account?next=...&reason=login
                    page.locator("#btn-add-menu").click()
                    page.wait_for_url("**/account**reason=login**", timeout=5000)
                    wait_ready(page)

                    # 訪客點首頁菜卡收藏星星 → 導向 /account?next=...&reason=login
                    page.goto(f"{BASE}/", wait_until="load")
                    wait_ready(page)
                    page.locator("#dish-grid .dc-fav").first.click()
                    page.wait_for_url("**/account**reason=login**", timeout=5000)
                    wait_ready(page)

                    # 訪客開受保護路徑都被導向 /account
                    for idx, path in enumerate(["/explore/", "/explore/data/overview.json", "/menu", "/fridge"]):
                        page.goto(f"{BASE}{path}", wait_until="load")
                        wait_ready(page)
                        assert "/account" in page.url and "reason=login" in page.url, f"訪客開 {path} 應導向登入：{page.url}"
                        if idx == 0:
                            page.screenshot(path=str(SHOT_DIR / "guest-blocked-explore-desktop.png"), full_page=False)

                    # 未登入打受保護 API 回 401 AUTH_REQUIRED
                    st_api, body_api = http_json("GET", "/api/shopping/state")
                    assert st_api == 401 and body_api.get("code") == "AUTH_REQUIRED", f"未登入 API 應 401：{st_api} {body_api}"

                    # /account Google 按鈕顯示「尚未啟用」且點了不報錯
                    page.goto(f"{BASE}/account", wait_until="load")
                    wait_ready(page)
                    gbtn = page.locator("#btn-google-login")
                    assert "尚未啟用" in gbtn.inner_text(), f"Google 按鈕應標示尚未啟用：{gbtn.inner_text()}"
                    gbtn.click(force=True)
                    page.wait_for_timeout(150)
                    page.screenshot(path=str(SHOT_DIR / "login-register-desktop.png"), full_page=True)

                    # /privacy 與 /terms 訪客 200 正常渲染
                    resp_p = page.goto(f"{BASE}/privacy", wait_until="load")
                    assert resp_p and resp_p.status == 200
                    wait_ready(page)
                    assert "2026-12-13" in page.content() and "Google OAuth" in page.content()
                    page.screenshot(path=str(SHOT_DIR / "privacy-desktop.png"), full_page=True)

                    resp_t = page.goto(f"{BASE}/terms", wait_until="load")
                    assert resp_t and resp_t.status == 200
                    wait_ready(page)
                    assert "使用條款" in page.title() and "/privacy" in page.content()
                finally:
                    ctx.close()

            run_case("1. 訪客瀏覽公開頁、攔截受保護路徑、Google 停用提示與隱私／條款頁", case_guest_public_and_gate)

            # 準備常駐的 super_admin context 與 pending user context
            admin_ctx = new_ctx(mobile=False)
            admin_page = admin_ctx.new_page()
            attach(admin_page, "super-admin")
            admin_page.on("dialog", lambda d: d.accept())

            user1_ctx = new_ctx(mobile=False)
            user1_page = user1_ctx.new_page()
            attach(user1_page, "member-1")

            user2_ctx = new_ctx(mobile=False)
            user2_page = user2_ctx.new_page()
            attach(user2_page, "member-2")

            try:
                # 2) 超級管理員註冊（email=chef-admin@example.com → 自動 super_admin + active）
                def case_register_super_admin():
                    admin_page.goto(f"{BASE}/account", wait_until="load")
                    wait_ready(admin_page)
                    admin_page.fill("#r-name", "振達主廚")
                    admin_page.fill("#r-user", "chef_admin")
                    admin_page.fill("#r-email", SUPER_ADMIN_EMAIL)
                    admin_page.fill("#r-pass", "adminpass123")
                    admin_page.click("#btn-reg-submit")
                    admin_page.wait_for_load_state("networkidle")
                    wait_ready(admin_page)
                    assert admin_page.locator("a[href='/admin']").count() >= 1, "super_admin 登入後應看到管理後台入口"

                run_case("2. 註冊 SUPER_ADMIN_EMAIL 帳號自動成為 super_admin", case_register_super_admin)

                # 3) 一般註冊（無邀請碼）→ pending → 顯示等待審核且受保護頁仍被擋
                def case_pending_user_and_block():
                    user1_page.goto(f"{BASE}/account", wait_until="load")
                    wait_ready(user1_page)
                    user1_page.fill("#r-name", "待審小廚")
                    user1_page.fill("#r-user", "new_cook_1")
                    user1_page.fill("#r-email", "cook1@example.com")
                    user1_page.fill("#r-pass", "cookpass123")
                    user1_page.click("#btn-reg-submit")
                    user1_page.wait_for_load_state("networkidle")
                    wait_ready(user1_page)
                    body_txt = user1_page.locator("#account-app").inner_text()
                    assert "帳號等待管理員審核開通" in body_txt, f"應顯示等待審核開通：{body_txt}"
                    user1_page.screenshot(path=str(SHOT_DIR / "pending-account-desktop.png"), full_page=False)

                    for path in ["/explore/", "/menu", "/fridge"]:
                        user1_page.goto(f"{BASE}{path}", wait_until="load")
                        wait_ready(user1_page)
                        assert "/account" in user1_page.url and "reason=pending" in user1_page.url, (
                            f"pending 開 {path} 應導向 reason=pending：{user1_page.url}"
                        )

                run_case("3. 一般註冊進入 pending 狀態且 /explore /menu /fridge 皆被擋", case_pending_user_and_block)

                # 4) super_admin 進 /admin 核准 pending → user1 立即能進 /explore/ → 看到家庭引導 → 建立家庭 → user2 加入家庭
                family_invite_holder = {"code": ""}

                def case_admin_approve_and_family_onboarding():
                    admin_page.goto(f"{BASE}/admin", wait_until="load")
                    wait_ready(admin_page)
                    assert "待審小廚" in admin_page.locator("#adm-pending").inner_text(), "後台應列出待審核帳號"
                    admin_page.screenshot(path=str(SHOT_DIR / "admin-dashboard-desktop.png"), full_page=True)

                    # 按「同意開通」
                    admin_page.locator("#adm-pending [data-act='approve']").first.click()
                    admin_page.wait_for_function(
                        "() => !document.querySelector('#adm-pending [data-act=\"approve\"]')",
                        timeout=5000,
                    )
                    wait_ready(admin_page)

                    # user1 立即可以進 /explore/（不需家庭）
                    resp = user1_page.goto(f"{BASE}/explore/", wait_until="load")
                    assert resp and resp.status == 200
                    wait_ready(user1_page)
                    assert "/explore" in user1_page.url and "料理學" in user1_page.title()

                    # user1 無家庭時開 /menu 會被導向 /account?next=/menu&reason=family，看到建立／加入家庭兩張卡
                    user1_page.goto(f"{BASE}/menu", wait_until="load")
                    wait_ready(user1_page)
                    assert "/account" in user1_page.url and "reason=family" in user1_page.url
                    acct_txt = user1_page.locator("#account-app").inner_text()
                    assert "建立新家庭群組" in acct_txt and "輸入家庭邀請碼加入既有群組" in acct_txt
                    user1_page.screenshot(path=str(SHOT_DIR / "family-onboarding-desktop.png"), full_page=True)

                    # user1 建立家庭群組（因為 next=/menu，建立後會直接導向 /menu）
                    user1_page.fill("#c-name", "小廚快樂家")
                    user1_page.click("#create-hh-form button[type='submit']")
                    user1_page.wait_for_url("**/menu**", timeout=5000)
                    wait_ready(user1_page)
                    assert "小廚快樂家" in user1_page.locator("#mc-hh-kicker").inner_text()

                    # user1 回 /account 取得家庭邀請碼
                    user1_page.goto(f"{BASE}/account", wait_until="load")
                    wait_ready(user1_page)
                    hh_code = user1_page.locator("#inv-code").inner_text().strip()
                    assert len(hh_code) >= 8, f"家庭邀請碼異常：{hh_code}"
                    family_invite_holder["code"] = hh_code

                    # user1 也能正常開 /fridge
                    r_fr = user1_page.goto(f"{BASE}/fridge", wait_until="load")
                    assert r_fr and r_fr.status == 200
                    wait_ready(user1_page)
                    assert "/fridge" in user1_page.url

                run_case("4. 管理員核准 pending → 開通 /explore/ → 無家庭引導建立家庭並開通 /menu、/fridge", case_admin_approve_and_family_onboarding)

                # 5) /admin 生成次數 1 的註冊邀請碼 → user2 持碼註冊直接 active → 用家庭邀請碼加入 → 後台顯示 1/1 → 第二人用同碼被拒
                def case_registration_invite_and_family_join():
                    admin_page.goto(f"{BASE}/admin", wait_until="load")
                    wait_ready(admin_page)
                    admin_page.fill("#inv-max-uses", "1")
                    admin_page.fill("#inv-days", "7")
                    admin_page.fill("#inv-note", "實測單次邀請碼")
                    admin_page.click("#btn-create-invite")
                    admin_page.wait_for_selector("#adm-invites tbody tr[data-invite-code]", timeout=5000)
                    wait_ready(admin_page)
                    reg_code = admin_page.locator("#adm-invites tbody tr[data-invite-code]").first.get_attribute("data-invite-code")
                    assert reg_code and reg_code.startswith("ZD-"), f"註冊邀請碼異常：{reg_code}"
                    admin_page.screenshot(path=str(SHOT_DIR / "admin-invites-desktop.png"), full_page=True)

                    # user2 持註冊邀請碼註冊 → 直接 active
                    user2_page.goto(f"{BASE}/account", wait_until="load")
                    wait_ready(user2_page)
                    user2_page.fill("#r-name", "持碼夥伴")
                    user2_page.fill("#r-user", "invite_cook_2")
                    user2_page.fill("#r-email", "cook2@example.com")
                    user2_page.fill("#r-pass", "cookpass456")
                    user2_page.fill("#r-invite", reg_code)
                    user2_page.click("#btn-reg-submit")
                    user2_page.wait_for_load_state("networkidle")
                    wait_ready(user2_page)
                    assert "帳號已開通" in user2_page.locator("#account-app").inner_text()

                    # user2 可進 /explore/
                    r_ex = user2_page.goto(f"{BASE}/explore/", wait_until="load")
                    assert r_ex and r_ex.status == 200
                    wait_ready(user2_page)

                    # user2 用家庭邀請碼加入 user1 的家庭 → 可進 /menu、/fridge
                    user2_page.goto(f"{BASE}/account", wait_until="load")
                    wait_ready(user2_page)
                    user2_page.fill("#j-code", family_invite_holder["code"])
                    user2_page.click("#join-form button[type='submit']")
                    user2_page.wait_for_load_state("networkidle")
                    wait_ready(user2_page)
                    assert "小廚快樂家" in user2_page.locator("#account-app").inner_text()
                    assert user2_page.goto(f"{BASE}/menu", wait_until="load").status == 200
                    wait_ready(user2_page)
                    assert user2_page.goto(f"{BASE}/fridge", wait_until="load").status == 200
                    wait_ready(user2_page)

                    # 後台確認該註冊邀請碼已用 1 / 1（已用完）
                    admin_page.reload(wait_until="load")
                    wait_ready(admin_page)
                    row_txt = admin_page.locator(f"tr[data-invite-code='{reg_code}']").inner_text()
                    assert "1 / 1" in row_txt and "已用完" in row_txt, f"邀請碼應顯示 1 / 1 已用完：{row_txt}"

                    # 第二人用同碼註冊被後端拒絕（400 INVITE_INVALID）
                    st_dup, body_dup = http_json(
                        "POST",
                        "/api/auth/register",
                        {
                            "display_name": "搶碼二號",
                            "username": "dup_inv_user",
                            "email": "dup@example.com",
                            "password": "password123",
                            "registration_invite": reg_code,
                        },
                    )
                    assert st_dup == 400 and body_dup.get("code") == "INVITE_INVALID", f"重複用碼應 400 INVITE_INVALID：{st_dup} {body_dup}"

                run_case("5. 註冊邀請碼單次扣抵、家庭邀請碼加入共享與重複用碼拒絕", case_registration_invite_and_family_join)

                # 6) /admin 關閉註冊 → 新註冊被阻擋（畫面與 API）→ 重新開啟
                def case_toggle_registration():
                    admin_page.goto(f"{BASE}/admin", wait_until="load")
                    wait_ready(admin_page)
                    admin_page.click("#btn-toggle-reg")
                    admin_page.wait_for_function(
                        "() => (document.getElementById('reg-state-badge')?.textContent || '').includes('已暫停註冊')",
                        timeout=5000,
                    )
                    wait_ready(admin_page)

                    # 新訪客在 /account 看到明確阻擋訊息，且嘗試送出時顯示阻擋（0 console error）
                    guest2_ctx = new_ctx(mobile=False)
                    g2 = guest2_ctx.new_page()
                    attach(g2, "guest-reg-closed")
                    try:
                        g2.goto(f"{BASE}/account", wait_until="load")
                        wait_ready(g2)
                        assert "目前暫停開放註冊" in g2.locator("#reg-closed-banner").inner_text()
                        g2.fill("#r-name", "關門測試")
                        g2.fill("#r-user", "closed_test")
                        g2.fill("#r-email", "closed@example.com")
                        g2.fill("#r-pass", "password123")
                        g2.click("#btn-reg-submit")
                        g2.wait_for_timeout(150)
                        assert "目前暫停開放註冊" in g2.locator("#r-err").inner_text()
                    finally:
                        guest2_ctx.close()

                    # API 亦回 403 REGISTRATION_CLOSED
                    st_c, body_c = http_json(
                        "POST",
                        "/api/auth/register",
                        {"display_name": "關門API", "username": "closed_api", "email": "closedapi@example.com", "password": "password123"},
                    )
                    assert st_c == 403 and body_c.get("code") == "REGISTRATION_CLOSED"

                    # 重新開啟註冊
                    admin_page.click("#btn-toggle-reg")
                    admin_page.wait_for_function(
                        "() => (document.getElementById('reg-state-badge')?.textContent || '').includes('開放註冊中')",
                        timeout=5000,
                    )
                    wait_ready(admin_page)

                run_case("6. 關閉全站註冊明確阻擋新註冊並重新開啟", case_toggle_registration)

                # 7) 手機 390×844 驗證 /admin 排版無水平溢出並截圖
                def case_admin_mobile_390():
                    mob_ctx = new_ctx(mobile=True)
                    mob_page = mob_ctx.new_page()
                    attach(mob_page, "admin-mobile-390")
                    try:
                        mob_page.goto(f"{BASE}/account", wait_until="load")
                        wait_ready(mob_page)
                        mob_page.fill("#l-user", SUPER_ADMIN_EMAIL)
                        mob_page.fill("#l-pass", "adminpass123")
                        mob_page.click("#login-form button[type='submit']")
                        mob_page.wait_for_load_state("networkidle")
                        wait_ready(mob_page)

                        mob_page.goto(f"{BASE}/admin", wait_until="load")
                        wait_ready(mob_page)
                        sw = mob_page.evaluate("() => document.documentElement.scrollWidth")
                        assert sw <= 390, f"手機 390 /admin 出現水平溢出：scrollWidth={sw}"
                        mob_page.screenshot(path=str(SHOT_DIR / "admin-mobile-390.png"), full_page=True)
                    finally:
                        mob_ctx.close()

                run_case("7. 手機 390×844 管理後台版面驗證與截圖", case_admin_mobile_390)

                # 8) /admin 刪除測試人員 → 原 context 重新整理 /explore/ 立即被導回登入
                def case_admin_delete_user_revokes_session():
                    admin_page.goto(f"{BASE}/admin", wait_until="load")
                    wait_ready(admin_page)
                    del_btn = admin_page.locator("#adm-users button[data-act='delete'][data-name='持碼夥伴']")
                    assert del_btn.count() == 1, "找不到要刪除的測試人員「持碼夥伴」"
                    del_btn.click()
                    admin_page.wait_for_function(
                        "() => !document.querySelector('#adm-users button[data-act=\"delete\"][data-name=\"持碼夥伴\"]')",
                        timeout=5000,
                    )
                    wait_ready(admin_page)

                    # user2 原 context 重新整理 /explore/ → 立即被導回 /account?next=...&reason=login
                    user2_page.goto(f"{BASE}/explore/", wait_until="load")
                    wait_ready(user2_page)
                    assert "/account" in user2_page.url and "reason=login" in user2_page.url, (
                        f"刪除後原使用者重整 /explore/ 應立即導回登入：{user2_page.url}"
                    )

                run_case("8. 刪除人員後原瀏覽器重新整理 /explore/ 立即被踢回登入", case_admin_delete_user_revokes_session)

                # 9) 已登入帳號在 /account 看到「Google 帳號綁定」區塊、未設憑證顯示「尚未啟用」且點擊不報錯並截圖
                def case_logged_in_google_link_ui():
                    user1_page.goto(f"{BASE}/account", wait_until="load")
                    wait_ready(user1_page)
                    link_sec = user1_page.locator("#google-link-sec")
                    assert link_sec.count() == 1, "已登入 /account 應顯示「Google 帳號綁定」區塊"
                    sec_txt = link_sec.inner_text()
                    assert "Google 帳號綁定" in sec_txt, f"區塊應包含標題「Google 帳號綁定」：{sec_txt}"
                    link_btn = user1_page.locator("#btn-google-link")
                    assert link_btn.count() == 1, "未綁定時應顯示「綁定 Google 帳號」按鈕"
                    btn_txt = link_btn.inner_text()
                    assert "綁定 Google 帳號" in btn_txt and "尚未啟用" in btn_txt, (
                        f"未設憑證時綁定按鈕應標示「尚未啟用」：{btn_txt}"
                    )
                    assert link_btn.get_attribute("aria-disabled") == "true", "未設憑證時按鈕應標示 aria-disabled=true"
                    link_btn.click(force=True)
                    user1_page.wait_for_timeout(200)
                    assert "/account" in user1_page.url, f"未啟用時點擊綁定按鈕應停留在 /account：{user1_page.url}"
                    user1_page.screenshot(
                        path=str(SHOT_DIR / "account-google-link-desktop.png"),
                        full_page=True,
                    )

                run_case("9. 已登入 /account 顯示「Google 帳號綁定」區塊、未設憑證停用點擊不報錯與截圖", case_logged_in_google_link_ui)
            finally:
                admin_ctx.close()
                user1_ctx.close()
                user2_ctx.close()

            browser.close()
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()
        shutil.rmtree(tmp_dir, ignore_errors=True)

    # 檢查截圖皆存在且非空
    expected_shots = [
        "guest-home-desktop.png",
        "guest-blocked-explore-desktop.png",
        "login-register-desktop.png",
        "pending-account-desktop.png",
        "admin-dashboard-desktop.png",
        "admin-invites-desktop.png",
        "family-onboarding-desktop.png",
        "admin-mobile-390.png",
        "privacy-desktop.png",
        "account-google-link-desktop.png",
    ]
    missing_shots = [s for s in expected_shots if not (SHOT_DIR / s).exists() or (SHOT_DIR / s).stat().st_size == 0]
    if missing_shots:
        results.append(("截圖產出完整性", False, f"缺少或空檔：{missing_shots}"))
    else:
        results.append((f"截圖產出完整性（共 {len(expected_shots)} 張）", True, ""))

    print("\n--- 測試摘要 ---")
    for name, ok, err in results:
        print(f"[{'PASS' if ok else 'FAIL'}] {name}" + (f" -> {err}" if err else ""))
    print(f"console error 數：{len(console_errors)}；pageerror 數：{len(page_errors)}")
    for e in console_errors + page_errors:
        print("  ERROR:", e)

    all_ok = all(ok for _, ok, _ in results) and not console_errors and not page_errors
    return 0 if all_ok else 1


if __name__ == "__main__":
    sys.exit(main())
