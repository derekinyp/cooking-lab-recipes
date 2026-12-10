#!/usr/bin/env python3
"""菜系資料探勘報告頁的點擊測試：導覽新入口、頁內目錄、點選切換菜系、回頂部、圖片都載入、手機寬度不橫向捲動。
用法：先 python3 site/build_site.py，再 python3 tests/test_report_page.py。結束代碼：0 通過、1 失敗。"""
import os, sys, functools
sys.stdout.reconfigure(line_buffering=True)
print = functools.partial(print, flush=True)
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
DOCS = ROOT / 'build' / 'static-site'
INDEX = (DOCS / 'index.html').resolve().as_uri()
CHROME = os.environ.get('CHROME_BIN') or '/usr/bin/google-chrome'
fails, checked = [], 0


def local_file_missing(url):
    """file:// 網址對應的本機檔案不存在（或不是檔案）就回 True；非 file:// 不判斷。"""
    if not url.startswith('file:'):
        return False
    from urllib.parse import urlparse, unquote
    return not Path(unquote(urlparse(url).path)).is_file()


def on_failed(r, bad):
    """只把真正的載入失敗算進 bad。
    換頁時還沒載完就被取消的請求，瀏覽器回報 net::ERR_ABORTED；這種不算失敗，
    但若該本機檔案其實不存在，仍然算失敗（缺檔不會被放過）。"""
    if '/assets/icons/' in r.url:
        return
    if (r.failure or '') == 'net::ERR_ABORTED' and not local_file_missing(r.url):
        return
    bad.append(f'{r.failure} {r.url}')

def ok(cond, msg):
    global checked
    checked += 1
    if not cond: fails.append(msg)

TOC = ['concl', 'how', 'cnwest', 'eight', 'profiles', 'seasoning', 'similar']
TABS = ['川', '魯', '粵', '蘇', '浙', '閩', '湘', '徽', '台式家常', '義大利', '法國', '美國']
GONE = [
    '請你決定', '四條路', '外部語料', '維持不加菜', '只補樣本不足的四組', '再加強八大較弱各系', 'Kimi', 'Gemini',
    '樣本不足的組', '出現在 3 道以上的食材', '只列計數、不下判斷',
    '資料與方法', '站得住', '只能描述',
    'q 值', 'p 值', '費雪', '排列檢定', '交叉驗證', '準確率', '邏輯迴歸',
    '轉移熵', '位元', '模組度', '一致度', '分類器', '多數類', '多重比較',
    '測試集', '訓練 /', 'q = 0', 'q <', 'p = 0', 'p <',
]
MUST = ['先講結論', '閱讀前先知道', '中式與西方', '八大之內分不開的程度', '各菜系與主要國家',
        '分得開', '分不太開', '郫縣豆瓣醬', '地瓜粉']

def _fig_source_block(src, name):
    token = f"save(fig, '{name}')"
    end = src.find(token)
    if end < 0:
        return ''
    start = src.rfind('# ----------', 0, end)
    return src[start:end + len(token)]

_src = (ROOT / 'site' / 'report' / 'make_figs.py').read_text()
for _name in ('cn-vs-west', 'seq-features', 'eight-heatmap'):
    block = _fig_source_block(_src, _name)
    ok(block, f'找不到 {_name} 的畫圖程式')
    ok('★' not in block, f'{_name} 的畫圖程式還有顯著星號')

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=CHROME, args=['--no-sandbox'])
    for label, vw, vh in (('桌機 1280', 1280, 900), ('手機 390', 390, 844)):
        ctx = b.new_context(viewport={'width': vw, 'height': vh}, locale='zh-TW')
        pg = ctx.new_page()
        errs, bad = [], []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
        pg.on('requestfailed', lambda r: on_failed(r, bad))
        pg.on('response', lambda r: bad.append(f'{r.status} {r.url}') if r.status >= 400 else None)
        pg.goto(INDEX); pg.wait_for_load_state('load')
        links = pg.locator('header.top a.top-conv', has_text='菜系分析')
        ok(links.count() == 1, f'{label}: 首頁導覽列「菜系分析」應有 1 個，實際 {links.count()}')
        ok(pg.locator('header.top a.top-conv').count() == 7, f'{label}: 導覽只能新增一個入口（首頁預期 7 個導覽按鈕：最新食譜、一週菜單、買菜清單、冰箱找菜、調味料、量匙換算、菜系分析），實際 {pg.locator("header.top a.top-conv").count()}')
        links.first.click(); pg.wait_for_load_state('load')
        ok(pg.url.endswith('cuisine-report.html'), f'{label}: 點「菜系分析」沒有進報告頁：{pg.url}')
        ok('菜系資料探勘總報告' in pg.locator('h1').inner_text(), f'{label}: 報告頁標題不對')
        for other in ('seasonings.html', 'conversions.html', 'new.html'):
            pg.goto((DOCS / other).resolve().as_uri())
            ok(pg.locator('header.top a.top-conv', has_text='菜系分析').count() == 1, f'{label}: {other} 沒有新入口')
            pg.locator('header.top a.top-conv', has_text='菜系分析').first.click(); pg.wait_for_load_state('load')
            ok(pg.url.endswith('cuisine-report.html'), f'{label}: 從 {other} 點新入口沒到報告頁')
        pg.goto((DOCS / 'cuisine-report.html').resolve().as_uri()); pg.wait_for_load_state('load')
        html = pg.content()
        txt = pg.locator('body').inner_text()
        for g in GONE:
            ok(g not in html and g not in txt, f'{label}: 報告頁還有已拿掉的內容「{g}」')
        for must in MUST:
            ok(must in txt, f'{label}: 報告頁缺「{must}」')
        ok(pg.locator('#method').count() == 0, f'{label}: 不應再有資料與方法區塊')
        ok(pg.locator('#small').count() == 0, f'{label}: 不應再有樣本不足區塊')
        ok(pg.locator('nav.jump a[href="#small"]').count() == 0, f'{label}: 目錄不應再有樣本不足連結')
        ok(pg.locator('nav.jump a[href="#method"]').count() == 0, f'{label}: 目錄不應再有資料與方法連結')
        ok(pg.locator('details.rep-gloss').count() == 0, f'{label}: 不應再有統計詞彙表')
        ok(pg.locator('h4.rep-sub-ok, h4.rep-sub-desc').count() == 0, f'{label}: 不應再有站得住／只能描述小標')
        # 限制數字仍在結論或閱讀說明（不是獨立的樣本不足節）
        ok('英國、西班牙各 9 道' in txt and '日本、韓國各 8 道' in txt, f'{label}: 應保留英西日韓道數限制的說明')
        ok('西方其他 27 道' in txt and '其他中式 31 道' in txt, f'{label}: 應保留混雜類限制數字')
        # 2 頁內目錄
        ok(pg.locator('nav.jump a').count() == len(TOC), f'{label}: 目錄應有 {len(TOC)} 項，實際 {pg.locator("nav.jump a").count()}')
        for sid in TOC:
            pg.evaluate('window.scrollTo(0,0)')
            pg.locator(f'nav.jump a[href="#{sid}"]').click()
            pg.wait_for_function(f"() => location.hash === '#{sid}'")
            try:
                pg.wait_for_function(f"() => {{ const t = document.getElementById('{sid}').getBoundingClientRect().top; return t >= -10 && t <= {vh * 0.6}; }}", timeout=6000)
            except Exception:
                pass
            top = pg.evaluate(f"() => document.getElementById('{sid}').getBoundingClientRect().top")
            ok(-10 <= top <= vh * 0.6, f'{label}: 目錄 #{sid} 點了之後區塊不在畫面上（top={top:.0f}）')
        # 3 分頁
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
            ok('道數' in body, f'{label}: 「{name}」面板缺道數')
            ok(pg.locator(f'#panel-{name} h4.rep-sub-ok').count() == 0, f'{label}: 「{name}」不應有站得住小標')
        for g in ('英國', '西班牙', '日本', '韓國'):
            ok(pg.locator(f'#tab-{g}').count() == 0, f'{label}: 不應有「{g}」分頁')
        pg.locator('#tab-川').click()
        ok('郫縣豆瓣醬' in pg.locator('#panel-川').inner_text() and '明顯較常用' in pg.locator('#panel-川').inner_text(), f'{label}: 川面板沒有郫縣豆瓣醬的白話結論')
        ok('還不能當成' in pg.locator('#panel-川').inner_text(), f'{label}: 川面板應保留不能當成確立特色的限制')
        pg.locator('#tab-粵').click()
        ok('油脂明顯較少' in pg.locator('#panel-粵').inner_text(), f'{label}: 粵面板沒有油脂較少')
        ok('還沒看出哪一味特別突出' in pg.locator('#panel-粵').inner_text(), f'{label}: 粵面板應保留食材上還沒看出特色的結論')
        pg.locator('#tab-閩').click()
        ok('地瓜粉' in pg.locator('#panel-閩').inner_text() and '6 道' in pg.locator('#panel-閩').inner_text(), f'{label}: 閩面板沒有地瓜粉道數')
        pg.locator('#tab-徽').click()
        ok('收尾是燒的有 9/20 道' in pg.locator('#panel-徽').inner_text() and '其餘七大 147 道' in pg.locator('#panel-徽').inner_text(), f'{label}: 徽面板沒有燒這一步的白話結論')
        pg.locator('#tab-美國').click()
        ok('還沒看出哪一味特別突出' in pg.locator('#panel-美國').inner_text(), f'{label}: 美國面板應保留還沒看出特色的結論')
        pg.locator('#tab-川').click()
        pg.locator('#tab-川').focus(); pg.keyboard.press('ArrowRight')
        ok(pg.locator('#tab-魯').get_attribute('aria-selected') == 'true', f'{label}: 方向鍵右沒有切到魯')
        pg.keyboard.press('End'); ok(pg.locator('#tab-美國').get_attribute('aria-selected') == 'true', f'{label}: End 沒有切到最後一個')
        # 5 回頂部
        pg.locator('.rep-top a').scroll_into_view_if_needed(); pg.locator('.rep-top a').click()
        try: pg.wait_for_function('() => window.scrollY < 5', timeout=8000)
        except Exception: pass
        ok(pg.evaluate('window.scrollY') < 5, f'{label}: 回頂部沒有回到頂端')
        # 6 圖片
        pg.evaluate("() => document.querySelectorAll('img[loading=lazy]').forEach(i => i.loading = 'eager')")
        pg.wait_for_timeout(1500)
        imgs = pg.evaluate("() => [...document.querySelectorAll('.rep img')].map(i => [i.getAttribute('src'), i.naturalWidth, i.alt.length])")
        ok(len(imgs) == 16, f'{label}: 報告頁圖片應有 16 張（含 F13 新增 2 張），實際 {len(imgs)}')
        for s, w, a in imgs:
            ok(w > 0, f'{label}: 圖沒載入 {s}'); ok(a > 10, f'{label}: 圖缺替代文字 {s}')
        # 三張倍率圖與對應圖說不能有顯著星號（刀工圖仍可有星號，不在此列）
        FOLD_FIGS = ('cn-vs-west', 'seq-features', 'eight-heatmap')
        for name in FOLD_FIGS:
            loc = pg.locator(f'img[src*="{name}.png"]').first
            alt = loc.get_attribute('alt') or ''
            cap = loc.locator('xpath=ancestor::figure').inner_text()
            ok('★' not in alt and '星號' not in alt and '★' not in cap and '星號' not in cap,
               f'{label}: {name} 圖說或替代文字還有顯著星號')
            png = (DOCS / 'assets' / 'report' / f'{name}.png')
            ok(png.is_file(), f'{label}: 缺少圖檔 {name}')
            raw = png.read_bytes()
            ok('★'.encode('utf-8') not in raw and '星號'.encode('utf-8') not in raw,
               f'{label}: 圖檔 {name} 內嵌了顯著星號文字')

        # 6b 哪些菜彼此相近（F13）：兩張圖、手機改用直式圖、文字不寫權重／門檻／分數
        ok(pg.locator('section#similar').count() == 1, f'{label}: 應有「哪些菜彼此相近」一節')
        for desk, mob in (('f13-groups', 'f13-groups-mobile'), ('f13-combos', 'f13-combos-mobile')):
            src = pg.evaluate("(n) => { const i=[...document.querySelectorAll('section#similar img')].find(x => (x.getAttribute('src')||'').includes(n + '.png')); if(!i) return null; const so=i.closest('picture') && i.closest('picture').querySelector('source'); return [i.currentSrc.split('/').pop(), so ? so.getAttribute('srcset') : null, so ? so.getAttribute('media') : null]; }", desk)
            ok(src is not None, f'{label}: 缺少 {desk} 圖')
            if src:
                want = mob + '.png' if w <= 760 else desk + '.png'
                ok(src[0] == want, f'{label}: {desk} 實際顯示 {src[0]}，應為 {want}')
                ok(src[1] and mob in src[1] and src[2] == '(max-width: 760px)', f'{label}: {desk} 沒有用 <picture> 切換手機直式圖 {src}')
        txt = pg.locator('section#similar').inner_text()
        for word in ('權重', '門檻', '分數', '相似度', 'Jaccard'):
            ok(word not in txt, f'{label}: 「哪些菜彼此相近」出現技術用語「{word}」')

        # 7 調味料要先備哪些（F14）：兩個版本各一張圖、註記、只加新區塊
        import json as _json
        f14 = _json.loads((ROOT / 'site' / 'report' / 'f14_seasoning.json').read_text(encoding='utf-8'))
        sec14 = pg.locator('#seasoning')
        ok(sec14.count() == 1, f'{label}: 應有一個「調味料要先備哪些」區塊')
        s14 = sec14.inner_text()
        ok('以目前上線的 386 道計' in s14, f'{label}: 新區塊應寫「以目前上線的 386 道計」')
        ok(pg.locator('nav.jump a[href="#seasoning"]').count() == 1, f'{label}: 目錄應有「調味料要先備哪些」')
        for name in ('f14-with-aromatics', 'f14-no-aromatics'):
            loc = sec14.locator(f'img[src*="{name}.png"]')
            ok(loc.count() == 1, f'{label}: 新區塊應有 {name} 圖 1 張')
            ok((DOCS / 'assets' / 'report' / f'{name}.png').is_file(), f'{label}: 缺少圖檔 {name}')
        ok(sec14.locator('img').count() == 2, f'{label}: 新區塊應剛好兩張圖（含／不含辛香料各一張）')
        ok(sec14.locator('button, details, input, select').count() == 0, f'{label}: 新區塊不應有互動元件')
        w, n = f14['variants']['with'], f14['variants']['no']
        for must in (f"能做 {w['knee_cum']} 道", f"只能做 {w['common_cum']} 道", f"能做 {n['common_cum']} 道", f"能做 {n['knee_cum']} 道",
                     f"手邊共 {w['knee_items']} 種", f"手邊共 {n['knee_items']} 種", '雞粉', '白醋'):
            ok(must in s14, f'{label}: 新區塊缺「{must}」')
        for bw in ('貪婪', '合併', '演算法', 'p 值', 'q 值', '信賴區間', '顯著', '★', '逐步加入一種能讓', '採買品項'):
            ok(bw not in s14, f'{label}: 新區塊不應出現「{bw}」')
        others = pg.evaluate("() => [...document.querySelectorAll('section.rep-sec')].filter(s => s.id !== 'seasoning').map(s => s.innerText).join('\\n')")
        ok('386 道' not in others, f'{label}: 其他區塊不應改成 386 道')


        # 8 手機版圖：<picture> 依螢幕寬度換圖（手機 390 用直式大字圖，桌機 1280 用原本的圖）
        pics = pg.evaluate("""() => [...document.querySelectorAll('#seasoning picture')].map(p => {
            const i = p.querySelector('img'); const s = p.querySelector('source');
            return {cur: (i.currentSrc || '').split('/').pop(), src: i.getAttribute('src').split('/').pop(),
                    media: s ? s.getAttribute('media') : null, msrc: s ? s.getAttribute('srcset').split('/').pop() : null,
                    w: i.getBoundingClientRect().width, h: i.getBoundingClientRect().height, nw: i.naturalWidth, nh: i.naturalHeight};
        })""")
        ok(len(pics) == 2, f'{label}: 新區塊應有 2 個 <picture>，實際 {len(pics)}')
        want_mobile = vw <= 760
        for pc, base in zip(pics, ('f14-with-aromatics', 'f14-no-aromatics')):
            exp = f'{base}-mobile.png' if want_mobile else f'{base}.png'
            ok(pc['cur'] == exp, f'{label}: {base} 實際載入的圖應為 {exp}，實際 {pc["cur"]}')
            ok(pc['src'] == f'{base}.png', f'{label}: <img> 的預設圖應是桌機版 {base}.png')
            ok(pc['media'] == '(max-width: 760px)' and pc['msrc'] == f'{base}-mobile.png', f'{label}: <source> 設定不對：{pc["media"]} {pc["msrc"]}')
            if pc['nw']:
                ok(abs(pc['w'] / pc['h'] - pc['nw'] / pc['nh']) < 0.02, f'{label}: {base} 圖被拉伸（顯示 {pc["w"]:.0f}x{pc["h"]:.0f}，原圖 {pc["nw"]}x{pc["nh"]}）')
        # 圖說：手機只顯示手機版圖說，桌機只顯示原本圖說
        caps = pg.evaluate("""() => [...document.querySelectorAll('#seasoning figcaption')].map(c => ({
            d: [...c.querySelectorAll('.rep-cap-d')].filter(e => e.offsetParent !== null).length,
            m: [...c.querySelectorAll('.rep-cap-m')].filter(e => e.offsetParent !== null).length}))""")
        for c in caps:
            ok(c['m'] == (1 if want_mobile else 0) and c['d'] == (0 if want_mobile else 1), f'{label}: 圖說顯示不對 {c}')

        over = pg.evaluate('() => document.documentElement.scrollWidth - window.innerWidth')
        ok(over <= 1, f'{label}: 頁面橫向溢出 {over}px')
        pg.locator('a.brand-lockup').click(); pg.wait_for_load_state('load')
        ok(pg.url.endswith('index.html'), f'{label}: 品牌列沒有回首頁：{pg.url}')
        ok(not errs, f'{label}: 瀏覽器錯誤 {errs[:3]}'); ok(not bad, f'{label}: 請求失敗 {bad[:3]}')
        ctx.close()
    ctx = b.new_context(viewport={'width': 1280, 'height': 900}, java_script_enabled=False); pg = ctx.new_page()
    pg.goto((DOCS / 'cuisine-report.html').resolve().as_uri())
    ok(pg.locator('.rep-panel:visible').count() == len(TABS), f'沒有 JS 時應顯示全部 {len(TABS)} 個面板，實際 {pg.locator(".rep-panel:visible").count()}')
    ctx.close()
    for label, vw in (('無 JS 桌機 1280', 1280), ('無 JS 手機 390', 390)):
        ctx = b.new_context(viewport={'width': vw, 'height': 900}, java_script_enabled=False); pg = ctx.new_page()
        pg.goto((DOCS / 'cuisine-report.html').resolve().as_uri())
        pg.evaluate("() => document.querySelectorAll('img[loading=lazy]').forEach(i => i.loading = 'eager')")
        pg.locator('#seasoning').scroll_into_view_if_needed(); pg.wait_for_timeout(800)
        curs = pg.evaluate("() => [...document.querySelectorAll('#seasoning picture img')].map(i => (i.currentSrc || '').split('/').pop())")
        exp = [f'f14-{b_}-mobile.png' if vw <= 760 else f'f14-{b_}.png' for b_ in ('with-aromatics', 'no-aromatics')]
        ok(curs == exp, f'{label}: 載入的圖應為 {exp}，實際 {curs}')
        ctx.close()
    b.close()

if fails:
    print(f'失敗 {len(fails)} 項（報告頁點擊測試，共 {checked} 項檢查）：')
    for f in fails[:60]: print('  ' + f)
    sys.exit(1)
print(f'報告頁點擊測試：{checked} 項檢查全部通過（桌機 1280、手機 390、無 JS）')
