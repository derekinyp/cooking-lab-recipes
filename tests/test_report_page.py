#!/usr/bin/env python3
"""菜系資料探勘報告頁的點擊測試：導覽新入口、頁內目錄、點選切換菜系、名詞說明展開、回頂部、圖片都載入、手機寬度不橫向捲動。
用法：先 python3 site/build_site.py，再 python3 tests/test_report_page.py。結束代碼：0 通過、1 失敗。"""
import os, re, sys, functools
sys.stdout.reconfigure(line_buffering=True)
print = functools.partial(print, flush=True)
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
DOCS = ROOT / 'docs'
INDEX = (DOCS / 'index.html').resolve().as_uri()
CHROME = os.environ.get('CHROME_BIN') or '/usr/bin/google-chrome'
fails, checked = [], 0

def ok(cond, msg):
    global checked
    checked += 1
    if not cond: fails.append(msg)

TOC = ['concl', 'how', 'cnwest', 'eight', 'profiles', 'small', 'method']
TABS = ['川', '魯', '粵', '蘇', '浙', '閩', '湘', '徽', '台式家常', '義大利', '法國', '美國']
GONE = ['請你決定', '四條路', '外部語料', '維持不加菜', '只補樣本不足的四組', '再加強八大較弱各系', 'Kimi', 'Gemini']

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=CHROME, args=['--no-sandbox'])
    for label, vw, vh in (('桌機 1280', 1280, 900), ('手機 390', 390, 844)):
        ctx = b.new_context(viewport={'width': vw, 'height': vh}, locale='zh-TW')
        pg = ctx.new_page()
        errs, bad = [], []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
        pg.on('requestfailed', lambda r: bad.append(r.url) if '/assets/icons/' not in r.url else None)  # 換頁時被中斷的網站小圖示不算
        pg.on('response', lambda r: bad.append(f'{r.status} {r.url}') if r.status >= 400 else None)
        # 1 新入口：從首頁點進報告
        pg.goto(INDEX); pg.wait_for_load_state('load')
        links = pg.locator('header.top a.top-conv', has_text='菜系分析')
        ok(links.count() == 1, f'{label}: 首頁導覽列「菜系分析」應有 1 個，實際 {links.count()}')
        ok(pg.locator('header.top a.top-conv').count() == 4, f'{label}: 導覽只能新增一個入口（首頁預期 4 個導覽按鈕），實際 {pg.locator("header.top a.top-conv").count()}')
        links.first.click(); pg.wait_for_load_state('load')
        ok(pg.url.endswith('cuisine-report.html'), f'{label}: 點「菜系分析」沒有進報告頁：{pg.url}')
        ok('菜系資料探勘總報告' in pg.locator('h1').inner_text(), f'{label}: 報告頁標題不對')
        # 其他頁也有同一個入口
        for other in ('seasonings.html', 'conversions.html', 'new.html'):
            pg.goto((DOCS / other).resolve().as_uri())
            ok(pg.locator('header.top a.top-conv', has_text='菜系分析').count() == 1, f'{label}: {other} 沒有新入口')
            pg.locator('header.top a.top-conv', has_text='菜系分析').first.click(); pg.wait_for_load_state('load')
            ok(pg.url.endswith('cuisine-report.html'), f'{label}: 從 {other} 點新入口沒到報告頁')
        pg.goto((DOCS / 'cuisine-report.html').resolve().as_uri()); pg.wait_for_load_state('load')
        txt = pg.locator('body').inner_text()
        for g in GONE:
            ok(g not in txt, f'{label}: 報告頁還有已拿掉的內容「{g}」')
        for must in ('站得住', '只能描述', '先講結論', '資料與方法', '樣本不足的組'):
            ok(must in txt, f'{label}: 報告頁缺「{must}」')
        # 2 頁內目錄：每個連結都要捲到對的區塊
        for sid in TOC:
            pg.evaluate('window.scrollTo(0,0)')
            pg.locator(f'nav.jump a[href="#{sid}"]').click()
            pg.wait_for_function(f"() => location.hash === '#{sid}'")
            try:  # 頁面用平滑捲動，遠的區塊要等它捲完
                pg.wait_for_function(f"() => {{ const t = document.getElementById('{sid}').getBoundingClientRect().top; return t >= -10 && t <= {vh * 0.6}; }}", timeout=6000)
            except Exception:
                pass
            top = pg.evaluate(f"() => document.getElementById('{sid}').getBoundingClientRect().top")
            ok(-10 <= top <= vh * 0.6, f'{label}: 目錄 #{sid} 點了之後區塊不在畫面上（top={top:.0f}）')
        # 3 點選切換菜系／國家
        tabs = pg.locator('.rep-tab')
        ok(tabs.count() == len(TABS), f'{label}: 菜系標籤應有 {len(TABS)} 個，實際 {tabs.count()}')
        for i, name in enumerate(TABS):
            t = pg.locator(f'#tab-{name}')
            t.scroll_into_view_if_needed(); t.click()
            vis = pg.evaluate("() => [...document.querySelectorAll('.rep-panel')].filter(p => !p.hidden && p.offsetParent !== null).map(p => p.id)")
            ok(vis == [f'panel-{name}'], f'{label}: 點「{name}」後可見面板應只有 panel-{name}，實際 {vis}')
            ok(t.get_attribute('aria-selected') == 'true', f'{label}: 「{name}」沒有被標成選取')
            sel = pg.locator('.rep-tab[aria-selected=true]').count()
            ok(sel == 1, f'{label}: 同時被選取的標籤應為 1，實際 {sel}')
            body = pg.locator(f'#panel-{name}').inner_text()
            ok('站得住' in body and '只能描述' in body and '道數' in body, f'{label}: 「{name}」面板缺站得住／只能描述／道數')
        pg.locator('#tab-川').click()
        ok('郫縣豆瓣醬' in pg.locator('#panel-川').inner_text(), f'{label}: 川面板沒有郫縣豆瓣醬')
        pg.locator('#tab-川').focus(); pg.keyboard.press('ArrowRight')
        ok(pg.locator('#tab-魯').get_attribute('aria-selected') == 'true', f'{label}: 方向鍵右沒有切到魯')
        pg.keyboard.press('End'); ok(pg.locator('#tab-美國').get_attribute('aria-selected') == 'true', f'{label}: End 沒有切到最後一個')
        # 4 名詞說明展開
        d = pg.locator('details.rep-gloss'); d.locator('summary').click()
        ok(d.evaluate('e => e.open') is True, f'{label}: 名詞說明沒有展開')
        ok(pg.locator('details.rep-gloss td', has_text='不太可能只是巧合').is_visible(), f'{label}: 展開後看不到名詞說明內容')
        d.locator('summary').click(); ok(d.evaluate('e => e.open') is False, f'{label}: 名詞說明沒有收合')
        # 5 回頂部
        pg.locator('.rep-top a').scroll_into_view_if_needed(); pg.locator('.rep-top a').click()
        try: pg.wait_for_function('() => window.scrollY < 5', timeout=8000)
        except Exception: pass
        ok(pg.evaluate('window.scrollY') < 5, f'{label}: 回頂部沒有回到頂端')
        # 6 圖片都載入、頁面不橫向捲動
        pg.evaluate("() => document.querySelectorAll('img[loading=lazy]').forEach(i => i.loading = 'eager')")
        pg.wait_for_timeout(1500)
        imgs = pg.evaluate("() => [...document.querySelectorAll('.rep img')].map(i => [i.getAttribute('src'), i.naturalWidth, i.alt.length])")
        ok(len(imgs) == 12, f'{label}: 報告頁圖片應有 12 張，實際 {len(imgs)}')
        for s, w, a in imgs:
            ok(w > 0, f'{label}: 圖沒載入 {s}'); ok(a > 10, f'{label}: 圖缺替代文字 {s}')
        over = pg.evaluate('() => document.documentElement.scrollWidth - window.innerWidth')
        ok(over <= 1, f'{label}: 頁面橫向溢出 {over}px')
        # 7 品牌列回首頁
        pg.locator('a.brand-lockup').click(); pg.wait_for_load_state('load')
        ok(pg.url.endswith('index.html'), f'{label}: 品牌列沒有回首頁：{pg.url}')
        ok(not errs, f'{label}: 瀏覽器錯誤 {errs[:3]}'); ok(not bad, f'{label}: 請求失敗 {bad[:3]}')
        ctx.close()
    # 沒有 JS：所有菜系面板都看得到（內容不會被藏起來）
    ctx = b.new_context(viewport={'width': 1280, 'height': 900}, java_script_enabled=False); pg = ctx.new_page()
    pg.goto((DOCS / 'cuisine-report.html').resolve().as_uri())
    ok(pg.locator('.rep-panel:visible').count() == len(TABS), f'沒有 JS 時應顯示全部 {len(TABS)} 個面板，實際 {pg.locator(".rep-panel:visible").count()}')
    ctx.close(); b.close()

if fails:
    print(f'失敗 {len(fails)} 項（報告頁點擊測試，共 {checked} 項檢查）：')
    for f in fails[:60]: print('  ' + f)
    sys.exit(1)
print(f'報告頁點擊測試：{checked} 項檢查全部通過（桌機 1280、手機 390、無 JS）')
