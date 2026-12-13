#!/usr/bin/env python3
"""振達廚房 v2 料理學前導總覽 (/explore/) 編輯文案定案 Playwright 實測與截圖腳本。

啟動本機 local-preview.ts（複製 test.sqlite 到暫存檔，PORT=8809），
驗證全頁新標題、小字去留、四把鑰匙【底】【材】定案原文與小字典虛底線提示，
並輸出桌機 1920 全頁截圖到：
  /workspace/cooking-system/v2-photos-b12-15-screenshots/explore-editorial-desktop.png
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
PORT = int(os.environ.get("PW_EXPLORE_ED_PORT", "8809"))
BASE = f"http://127.0.0.1:{PORT}"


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


def main() -> int:
    if not SRC_DB.exists():
        print(f"失敗：找不到測試資料庫 {SRC_DB}")
        return 1
    if not (ROOT / "app" / "public" / "assets" / "site.css").exists():
        print("失敗：找不到 app/public/assets/site.css，請先執行 node app/scripts/prepare-assets.mjs")
        return 1

    SHOT_DIR.mkdir(parents=True, exist_ok=True)
    tmp_dir = Path(tempfile.mkdtemp(prefix="zd_pw_explore_ed_"))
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

    all_errors = []

    try:
        wait_server(f"{BASE}/")

        with sync_playwright() as p:
            browser = p.chromium.launch(executable_path=CHROME, headless=True, args=["--no-sandbox"])

            # 1. 桌機 1920 驗證與全頁截圖
            ctx = browser.new_context(viewport={"width": 1920, "height": 1080}, locale="zh-TW")
            page = ctx.new_page()
            page.on("pageerror", lambda e: all_errors.append(f"[1920] pageerror: {e}"))
            page.on("console", lambda m: all_errors.append(f"[1920] console.error: {m.text}") if m.type == "error" else None)

            page.goto(f"{BASE}/explore/", wait_until="load")
            wait_ready(page)
            page.wait_for_selector("#keys .kcard", timeout=6000)

            assert page.title() == "風味地圖：從自家餐桌讀懂菜系｜振達廚房 · 料理學", f"title 不符：{page.title()}"

            info = page.evaluate("""() => {
              const txt = (sel) => (document.querySelector(sel)?.textContent || '').trim();
              const kcards = [...document.querySelectorAll('#keys .kcard')].map((c) => {
                const rows = [...c.querySelectorAll('.kcard-row')];
                return {
                  k: (c.querySelector('.k')?.textContent || '').trim(),
                  title: (c.querySelector('h3')?.textContent || '').trim(),
                  why: (c.querySelector('.kcard-why')?.textContent || '').trim(),
                  cn: (rows[0]?.querySelector('dd')?.textContent || '').trim(),
                  west: (rows[1]?.querySelector('dd')?.textContent || '').trim(),
                  tips: c.querySelectorAll('.term-tip').length,
                };
              });
              const groupCard = document.querySelector('#groups').closest('.panel');
              const contrastCard = document.querySelector('#contrast').closest('.panel');
              return {
                h1: txt('#atlas-top h1'),
                topSubCount: document.querySelectorAll('#atlas-top .sub').length,
                kicker01: txt('#keys .kicker'),
                h2_01: txt('#keys h2'),
                lead01: document.querySelectorAll('#keys .lead').length,
                kcards,
                kicker02: txt('#home .kicker'),
                h2_02: txt('#home h2'),
                lead02: document.querySelectorAll('#home > .lead').length,
                groupH3: (groupCard.querySelector('h3')?.textContent || '').trim(),
                groupSubCount: groupCard.querySelectorAll(':scope > p.muted.small').length,
                contrastH3: (contrastCard.querySelector('h3')?.textContent || '').trim(),
                contrastSubs: [...contrastCard.querySelectorAll(':scope > p.muted.small')].map((el) => el.textContent.trim()),
                pantryH3: txt('#pantry-box > h3'),
                pantryMainSubCount: document.querySelectorAll('#pantry-box > p.muted.small').length,
                pantryH5s: [...document.querySelectorAll('#pantry-box h5')].map((el) => el.textContent.trim()),
                pantryPillSubCount: document.querySelectorAll('#pantry-box h5 + p.muted.small').length,
                pantryKneeNotes: [...document.querySelectorAll('#pantry-box .steps + p.muted.small')].map((el) => el.textContent.trim()),
                pantryAromLegend: txt('#pantry-box .pantry-legend'),
                combosH3: txt('#combos > h3'),
                combosSubCount: document.querySelectorAll('#combos > p.muted.small').length,
                matrixH3: txt('#matrix > h3'),
                matrixSubCount: document.querySelectorAll('#matrix > p.muted.small').length,
                matrixLegend: txt('#matrix .mx-legend'),
                similarH3: txt('#similar > h3'),
                similarSubCount: document.querySelectorAll('#similar > p.muted.small').length,
                kicker03: txt('#go .kicker'),
                h2_03: txt('#go h2'),
                lead03: document.querySelectorAll('#go .lead').length,
                bodyText: document.body.innerText,
              };
            }""")

            # 頁首與全頁標題／小字去留
            assert info["h1"] == "風味地圖：從自家餐桌讀懂菜系", f"頁首 h1 不符：{info['h1']}"
            assert info["topSubCount"] == 0, "頁首應移除原 intro 小字"

            assert info["kicker01"] == "01 / 風味的四把鑰匙", f"01 kicker 不符：{info['kicker01']}"
            assert info["h2_01"] == "油、底、材、法，讀懂一道菜的來處", f"01 h2 不符：{info['h2_01']}"
            assert info["lead01"] == 0, "01 應移除副標小字"

            assert info["kicker02"] == "02 / 振達廚房的風味版圖", f"02 kicker 不符：{info['kicker02']}"
            assert info["h2_02"] == "465 道家常菜的餐桌側寫", f"02 h2 不符：{info['h2_02']}"
            assert info["lead02"] == 0, "02 應移除副標小字"

            assert info["groupH3"] == "本站上線分類" and info["groupSubCount"] == 0, f"分類卡不符：{info['groupH3']} / {info['groupSubCount']}"
            assert info["contrastH3"] == "東西廚房的風味分水嶺", f"中西卡標題不符：{info['contrastH3']}"
            assert info["contrastSubs"] == ["每 100 道菜的使用比例"], f"中西卡小字不符：{info['contrastSubs']}"

            assert info["pantryH3"] == "常備調味的黃金順序" and info["pantryMainSubCount"] == 0, "調味卡主標／主小字不符"
            assert info["pantryH5s"] == ["再補一樣，多解鎖幾道菜？", "再補一樣，多解鎖幾道菜？"], f"調味卡小標不符：{info['pantryH5s']}"
            assert info["pantryPillSubCount"] == 0, "調味卡膠囊小字應移除"
            assert len(info["pantryKneeNotes"]) == 2 and all("橘色是轉折點" in x for x in info["pantryKneeNotes"]), "應保留橘色轉折點說明"
            assert "暖琥珀底色標示" in info["pantryAromLegend"], "應保留右欄暖琥珀色塊說明"

            assert info["combosH3"] == "經典味型與常見工序" and info["combosSubCount"] == 0, "組合卡不符"
            assert info["matrixH3"] == "火候 × 主料矩陣" and info["matrixSubCount"] == 0, "矩陣卡不符"
            for tok in ("少", "多", "還沒收", "－ 沒有菜"):
                assert tok in info["matrixLegend"], f"矩陣圖例缺「{tok}」：{info['matrixLegend']}"
            assert info["similarH3"] == "同源變奏：相近菜色群組" and info["similarSubCount"] == 0, "相近卡不符"

            assert info["kicker03"] == "03 / 深入菜系地圖", f"03 kicker 不符：{info['kicker03']}"
            assert info["h2_03"] == "打開地圖，走進各地餐桌", f"03 h2 不符：{info['h2_03']}"
            assert info["lead03"] == 0, "03 應移除副標小字"

            # 四把鑰匙【底】【材】精確原文與小字典虛底線提示
            by_k = {c["k"]: c for c in info["kcards"]}
            assert list(by_k.keys()) == ["油", "底", "材", "法"], f"四把鑰匙順序異常：{list(by_k.keys())}"

            base = by_k["底"]
            assert base["title"] == "底味、調料、高湯"
            assert base["why"] == "爆香辛香料、發酵醬料與高湯是辨認菜系最直接的指紋；鹹鮮、甘醇與辛香怎麼疊加，決定整道菜的靈魂走向與尾韻深度。", f"【底】why 不符：{base['why']}"
            assert base["cn"] == "先以蔥、薑、蒜、辣椒或花椒爆香定底，再以吊湯提鮮、醬油沿鍋邊嗆香，配郫縣豆瓣炒紅油，或用蠔油、豆豉、陳皮、柱侯醬與紹興酒疊出醇厚醬韻。", f"【底】cn 不符：{base['cn']}"
            assert base["west"] == "先以洋蔥、胡蘿蔔與西洋芹慢炒出甜底，配百里香、迷迭香等香草提氣，再用烤骨高湯、紅白酒刮起鍋底焦香，借番茄或鮮奶油收出圓潤醬汁。", f"【底】west 不符：{base['west']}"

            ingr = by_k["材"]
            assert ingr["title"] == "食材"
            assert ingr["why"] == "豬、雞、牛、魚與當令蔬菜在東西方廚房其實相通，真正拉開風土辨識度的，是各地獨有的發酵、乾貨與乳製品配搭。", f"【材】why 不符：{ingr['why']}"
            assert ingr["cn"] == "善用豆腐與各式豆製品、香菇與干貝等山海乾貨，以及臘肉、火腿、鹹蛋與筍乾，把熟成鮮味煮進家常主料裡。", f"【材】cn 不符：{ingr['cn']}"
            assert ingr["west"] == "常配熟成起司、培根與風乾火腿、各類豆子與根莖馬鈴薯，以及橄欖、酸豆與酸奶油，為肉類與蔬菜添上濃郁厚度。", f"【材】west 不符：{ingr['west']}"

            # 確認既有小字典虛底線提示保留且可點開
            total_tips = sum(c["tips"] for c in info["kcards"])
            assert total_tips >= 12, f"四把鑰匙應保留烹調詞彙虛底線提示，實得 {total_tips}"
            first_tip = page.locator("#keys .term-tip").first
            first_tip.click()
            page.wait_for_selector("#tip-pop:not([hidden])", timeout=3000)
            page.mouse.move(10, 10)
            page.keyboard.press("Escape")
            page.wait_for_selector("#tip-pop[hidden]", state="attached", timeout=3000)

            # 確認舊文案未殘留
            for old in (
                "看懂菜系：從自家餐桌出發",
                "先看自家餐桌，再學會分辨菜系",
                "油脂、底味調料高湯、食材、做法，決定一道菜的味道",
                "我們家常煮的，是哪些菜系？",
                "各菜系有幾道",
                "中式和西式廚房，差在哪？",
                "調味料先備哪幾樣最划算？",
                "再補哪一種最划算？",
                "做法 × 主料：每一格有幾道菜",
                "哪些菜彼此相近",
                "選一張地圖開始",
                "看到不懂的烹調詞，點一下就有白話解說",
            ):
                assert old not in info["bodyText"], f"不應殘留舊文案「{old}」"

            # 全頁截圖（桌機 1920）
            page.evaluate("() => window.scrollTo(0, 0)")
            page.wait_for_timeout(150)
            shot_path = SHOT_DIR / "explore-editorial-desktop.png"
            page.screenshot(path=str(shot_path), full_page=True)
            print(f"通過 1. 桌機 1920：/explore/ 全頁新標題、小字去留、四把鑰匙【底】【材】定案文案與詞彙提示（共 {total_tips} 處）")
            ctx.close()

            # 2. 手機 390 無水平溢出確認
            ctx_m = browser.new_context(
                viewport={"width": 390, "height": 844},
                device_scale_factor=2,
                is_mobile=True,
                has_touch=True,
                locale="zh-TW",
            )
            page_m = ctx_m.new_page()
            page_m.on("pageerror", lambda e: all_errors.append(f"[390] pageerror: {e}"))
            page_m.on("console", lambda m: all_errors.append(f"[390] console.error: {m.text}") if m.type == "error" else None)
            page_m.goto(f"{BASE}/explore/", wait_until="load")
            wait_ready(page_m)
            sw = page_m.evaluate("() => document.documentElement.scrollWidth")
            assert sw <= 390, f"手機 390 /explore/ 水平溢出：{sw}"
            print("通過 2. 手機 390：/explore/ 無水平溢出與 0 JS 錯誤")
            ctx_m.close()

            browser.close()
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
        shutil.rmtree(tmp_dir, ignore_errors=True)

    assert len(all_errors) == 0, f"全程 console/pageerror 應為 0：{all_errors}"
    assert (SHOT_DIR / "explore-editorial-desktop.png").exists(), "缺少截圖"
    print(f"總計 2 項，通過 2 項；console/pageerror = 0；截圖：{SHOT_DIR / 'explore-editorial-desktop.png'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
