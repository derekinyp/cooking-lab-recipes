#!/usr/bin/env python3
"""79 道補圖抽驗：本機 local-preview（test.sqlite 已含 465/465 has_photo），匈牙利炸麵餅詳頁與 /fridge 照片、首頁新圖。"""
import urllib.parse, os, shutil, subprocess, sys, tempfile, time, urllib.request, sqlite3
from pathlib import Path
from playwright.sync_api import sync_playwright
ROOT = Path(__file__).resolve().parent.parent
SHOT = Path("/workspace/cooking-system/v2-photos-b12-15-screenshots"); SHOT.mkdir(parents=True, exist_ok=True)
PORT = 8811; BASE = f"http://127.0.0.1:{PORT}"
tmp = Path(tempfile.mkdtemp()) / "t.sqlite"; shutil.copy(ROOT / "app/.sync-cache/test.sqlite", tmp)
c = sqlite3.connect(tmp); n, p = c.execute("select count(*), sum(has_photo) from recipes").fetchone(); print("has_photo", p, "/", n); assert n == 465 and p == 465
env = dict(os.environ, PORT=str(PORT), LOCAL_SQLITE_DB=str(tmp))
proc = subprocess.Popen(["node", "--experimental-strip-types", "app/scripts/local-preview.ts"], cwd=ROOT, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
try:
    for _ in range(60):
        try: urllib.request.urlopen(BASE + "/", timeout=2); break
        except Exception: time.sleep(0.5)
    with sync_playwright() as pw:
        b = pw.chromium.launch(executable_path=os.environ.get("CHROME_BIN", "/usr/bin/google-chrome"))
        pg = b.new_page(viewport={"width": 1920, "height": 1080})
        pg.goto(BASE + "/recipes/xiong_ya_li_zha_mian_bing", wait_until="networkidle")
        w = pg.evaluate("Math.max(0,...[...document.images].filter(i=>i.src.includes('xiong_ya_li_zha_mian_bing')).map(i=>i.naturalWidth))")
        print("detail naturalWidth", w); assert w > 0
        pg.screenshot(path=str(SHOT / "langos-detail-desktop.png"))
        pg.goto(BASE + "/fridge", wait_until="networkidle")
        pg.evaluate("localStorage.setItem('zd_fridge_v2', JSON.stringify({items:[{name:'中筋麵粉'},{name:'酸奶油'},{name:'起司絲'},{name:'速發乾酵母'}]}))")
        pg.reload(wait_until="networkidle"); pg.wait_for_timeout(800)
        imgs = pg.evaluate("[...document.images].filter(i=>i.src.includes('/photos/')).map(i=>[i.src.split('/').pop(), i.naturalWidth])")
        print("fridge photos", len(imgs), [x for x in imgs if 'xiong_ya_li_zha' in x[0]])
        el = pg.locator("a[href*='xiong_ya_li_zha_mian_bing']").first
        if el.count(): el.scroll_into_view_if_needed(); pg.wait_for_timeout(400)
        pg.screenshot(path=str(SHOT / "langos-fridge-desktop.png"))
        pg.goto(BASE + "/?q=" + urllib.parse.quote("匈牙利"), wait_until="networkidle"); pg.wait_for_timeout(800)
        bad = pg.evaluate("[...document.images].filter(i=>i.src.includes('/photos/') && i.complete && i.naturalWidth===0).length")
        print("home broken imgs", bad); assert bad == 0
        pg.screenshot(path=str(SHOT / "home-new-photos-desktop.png"))
        b.close()
finally:
    proc.terminate()
print("OK")
