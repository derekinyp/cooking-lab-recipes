#!/usr/bin/env python3
"""全站導覽列（頁首）測試：
 A 標記：每一頁（含 519 頁裡有頁首的）導覽區只有一份、7 顆按鈕、載入 nav.js，返回鍵不在導覽區裡。
 B 桌機 1280：7 顆真按鈕與「加 2 顆假按鈕＝9 顆」（只在測試頁面裡臨時加，不動網站）都在同一列、頁首高度 70px、不捲動、沒有淡出。
 C 窄視窗 900：一列、70px；放不下時在導覽區內捲動，不換行。
 D 手機 390：頁首高度 114px（含返回鍵的頁面也一樣）、按鈕單列橫向捲動、右緣淡出「還有更多才顯示、捲到底就消失」、
   載入後目前頁的按鈕在畫面內（尤其最右邊的菜系分析）、按鈕至少 44px、點按鈕會換頁；9 顆假按鈕也一樣。
 E 沒有 JavaScript：高度不變、仍可捲動、淡出仍會隨捲動出現／消失，只是不會自動捲到目前頁。
高度上限（70／114）不放寬。用法：先 python3 site/build_site.py，再 python3 tests/test_nav.py。結束代碼 0 通過、1 失敗。"""
import os, sys, re, functools, glob
sys.stdout.reconfigure(line_buffering=True)
print = functools.partial(print, flush=True)
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
DOCS = ROOT / 'build' / 'static-site'
CHROME = os.environ.get('CHROME_BIN') or '/usr/bin/google-chrome'
CAP = {1280: 70, 900: 70, 390: 114}
fails = []; checked = 0
def ok(c, msg):
    global checked
    checked += 1
    if not c:
        fails.append(msg); print('  失敗:', msg)

PAGES = ['index.html', 'new.html', 'week-menu.html', 'shopping.html', 'fridge.html', 'seasonings.html', 'conversions.html', 'cuisine-report.html',
         'recipes/sanbei_ji.html', 'recipes/fanqie_chaodan.html', 'recipes/dong_po_rou.html']
CURRENT = {'new.html': '最新食譜', 'week-menu.html': '一週菜單', 'shopping.html': '買菜清單', 'fridge.html': '冰箱找菜', 'seasonings.html': '調味料',
           'conversions.html': '量匙換算', 'cuisine-report.html': '菜系分析'}
NAMES = ['最新食譜', '一週菜單', '買菜清單', '冰箱找菜', '調味料', '量匙換算', '菜系分析']

# ---------- A 標記 ----------
print('== A 標記')
allp = sorted(glob.glob(str(DOCS / '*.html')) + glob.glob(str(DOCS / 'recipes' / '*.html')))
n_hdr = 0
for f in allp:
    h = Path(f).read_text(encoding='utf-8')
    if '<header class="top">' not in h: continue
    n_hdr += 1
    nm = Path(f).name
    hdr = re.search(r'<header class="top">.*?</header>', h, re.S).group(0)
    ok(hdr.count('class="top-navwrap"') == 1 and hdr.count('<nav class="top-nav"') == 1, f'{nm}: 導覽區應只有 1 份')
    nav = re.search(r'<nav class="top-nav".*?</nav>', hdr, re.S).group(0)
    ok(nav.count('class="top-conv"') == len(NAMES) and [re.sub('<[^>]+>', '', x) for x in re.findall(r'<a class="top-conv"[^>]*>.*?</a>', nav)] == NAMES, f'{nm}: 導覽按鈕應是 {NAMES}')
    ok('top-back' not in nav, f'{nm}: 返回鍵不該在可捲動的導覽區裡')
    ok(re.search(r'<script src="(\.\./)?assets/nav\.js\?v=[0-9a-f]{10}" defer></script>', hdr) is not None, f'{nm}: 沒載入 nav.js')
ok(n_hdr >= 380, f'有頁首的頁面只有 {n_hdr} 頁')
ok((DOCS / 'assets/nav.js').exists(), 'build/static-site/assets/nav.js 不存在')

# ---------- 共用量測 ----------
JS_INFO = """() => {
  const h = document.querySelector('header.top'), n = document.querySelector('.top-nav'), w = document.querySelector('.top-navwrap');
  const links = [...n.querySelectorAll('a')].map(a => { const r = a.getBoundingClientRect(); return {t: a.textContent.trim(), top: r.top, bottom: r.bottom, left: r.left, right: r.right, w: r.width, h: r.height}; });
  const back = document.querySelector('.top-back'), brand = document.querySelector('.brand-lockup');
  const rr = e => e ? (r => ({top: r.top, bottom: r.bottom, left: r.left, right: r.right, h: r.height}))(e.getBoundingClientRect()) : null;
  const nr = n.getBoundingClientRect();
  return {h: h.getBoundingClientRect().height, sw: n.scrollWidth, cw: n.clientWidth, sl: n.scrollLeft, links, back: rr(back), brand: rr(brand),
          nav: {top: nr.top, bottom: nr.bottom, left: nr.left, right: nr.right}, more: w.getAttribute('data-more'), js: w.classList.contains('nav-js'),
          fade: parseFloat(getComputedStyle(w, '::after').opacity), cur: (n.querySelector('[aria-current]') || {}).textContent || null,
          doc: document.documentElement.scrollWidth, vw: window.innerWidth};
}"""
def info(pg): return pg.evaluate(JS_INFO)
def same_row(links): return max(l['top'] for l in links) - min(l['top'] for l in links) <= 2
def add_fixture(pg, n=2):
    """測試用：在頁面裡臨時多加 n 顆假按鈕（複製現有按鈕），模擬之後 F5 等新入口；不改網站。"""
    pg.evaluate("""(n) => { const nav = document.querySelector('.top-nav'); const src = nav.querySelector('a');
      for (let i = 0; i < n; i++) { const a = src.cloneNode(true); a.removeAttribute('aria-current'); a.setAttribute('href', '#fixture' + i); nav.appendChild(a); }
      window.dispatchEvent(new Event('resize')); }""", n)
    pg.wait_for_timeout(100)
def settle(pg): pg.wait_for_timeout(250)

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=CHROME, args=['--no-sandbox'])

    # ---------- B 桌機 1280 ----------
    print('== B 桌機 1280')
    ctx = b.new_context(viewport={'width': 1280, 'height': 900}, locale='zh-TW'); pg = ctx.new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    for x in PAGES:
        pg.goto((DOCS / x).resolve().as_uri()); settle(pg); i = info(pg)
        ok(i['h'] <= CAP[1280], f'桌機 1280 {x}: 頁首高度 {i["h"]}px 超過 {CAP[1280]}px')
        ok(len(i['links']) == len(NAMES) and same_row(i['links']), f'桌機 1280 {x}: 7 顆按鈕應在同一列')
        ok(i['sw'] <= i['cw'] and i['fade'] == 0, f'桌機 1280 {x}: 放得下時不該捲動或淡出（scrollWidth {i["sw"]}／{i["cw"]}，淡出 {i["fade"]}）')
        ok(all(l['h'] >= 44 and l['w'] >= 44 for l in i['links']), f'桌機 1280 {x}: 按鈕小於 44px')
        ok(i['nav']['right'] - i['brand']['left'] > 960, f'桌機 1280 {x}: 頁首內容沒有用到整個頁首寬度')
        if i['back']: ok(i['back']['top'] - i['brand']['top'] < 20 and i['back']['right'] <= i['nav']['left'] + 1, f'桌機 1280 {x}: 返回鍵應和按鈕同一列、在導覽區左邊')
        ok(i['doc'] <= i['vw'], f'桌機 1280 {x}: 頁面橫向溢出')
        if x in CURRENT: ok(i['cur'] == CURRENT[x], f'桌機 1280 {x}: 目前頁標記應是 {CURRENT[x]}，實際 {i["cur"]}')
    for x in ('index.html', 'shopping.html', 'fridge.html', 'cuisine-report.html', 'recipes/sanbei_ji.html'):
        pg.goto((DOCS / x).resolve().as_uri()); settle(pg); add_fixture(pg, 2); i = info(pg)
        ok(len(i['links']) == len(NAMES) + 2, f'桌機 1280 {x}: 假按鈕沒加成 9 顆')
        ok(i['h'] <= CAP[1280] and same_row(i['links']) and i['sw'] <= i['cw'] and i['fade'] == 0, f'桌機 1280 {x}（9 顆）: 應同一列、{CAP[1280]}px、不捲動；實際高 {i["h"]}、同列 {same_row(i["links"])}、scrollWidth {i["sw"]}/{i["cw"]}、淡出 {i["fade"]}')
        ok(i['links'][-1]['right'] <= i['nav']['right'] + 1, f'桌機 1280 {x}（9 顆）: 最右邊的按鈕被切到')
        if i['back']: ok(i['back']['top'] - i['brand']['top'] < 20, f'桌機 1280 {x}（9 顆）: 返回鍵換列了')
    # 導覽列點擊：從首頁點每顆按鈕都到對的頁
    for name in NAMES:
        pg.goto((DOCS / 'index.html').resolve().as_uri()); settle(pg)
        pg.locator('.top-nav a', has_text=name).first.click(); pg.wait_for_load_state('load')
        ok(pg.url.split('#')[0].endswith(next(k for k, v in CURRENT.items() if v == name)), f'桌機 1280: 點「{name}」沒到對的頁 {pg.url}')
    ok(not errs, f'桌機 1280: 有錯誤訊息 {errs[:2]}')
    ctx.close()

    # ---------- C 窄視窗 900 ----------
    print('== C 窄視窗 900')
    ctx = b.new_context(viewport={'width': 900, 'height': 800}, locale='zh-TW'); pg = ctx.new_page()
    for x in ('index.html', 'shopping.html', 'cuisine-report.html'):
        pg.goto((DOCS / x).resolve().as_uri()); settle(pg); add_fixture(pg, 2); i = info(pg)
        ok(i['h'] <= CAP[900] and same_row(i['links']), f'視窗 900 {x}（9 顆）: 應同一列且 {CAP[900]}px；實際 {i["h"]}px')
        if i['sw'] > i['cw']:
            ok(i['fade'] == 1 or i['cur'] is not None, f'視窗 900 {x}: 放不下時應有右緣淡出')
        ok(i['doc'] <= i['vw'], f'視窗 900 {x}: 頁面橫向溢出')
    ctx.close()

    # ---------- D 手機 390 ----------
    print('== D 手機 390')
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, locale='zh-TW', has_touch=True, is_mobile=True); pg = ctx.new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    for x in PAGES:
        pg.goto((DOCS / x).resolve().as_uri()); settle(pg); i = info(pg)
        ok(i['h'] <= CAP[390], f'手機 390 {x}: 頁首高度 {i["h"]}px 超過 {CAP[390]}px')
        ok(len(i['links']) == len(NAMES) and same_row(i['links']), f'手機 390 {x}: 按鈕應單列不換行')
        ok(i['sw'] > i['cw'], f'手機 390 {x}: 導覽區應可橫向捲動（{i["sw"]}／{i["cw"]}）')
        ok(i['js'] and all(l['h'] >= 44 and l['w'] >= 44 for l in i['links']), f'手機 390 {x}: 按鈕小於 44px')
        ok(i['nav']['top'] >= (i['back'] or i['brand'])['bottom'] - 1, f'手機 390 {x}: 導覽區應在品牌列下面一列')
        if i['back']: ok(abs(i['back']['top'] - i['brand']['top']) < 12 and i['back']['right'] <= i['vw'] and i['back']['bottom'] <= i['nav']['top'] + 1, f'手機 390 {x}: 返回鍵應和品牌在同一列，不多一列')
        ok(i['doc'] <= i['vw'], f'手機 390 {x}: 頁面橫向溢出 {i["doc"]}')
        cur = CURRENT.get(x)
        if cur:
            l = next(l for l in i['links'] if l['t'] == cur)
            ok(l['left'] >= i['nav']['left'] - 1 and l['right'] <= i['nav']['right'] + 1, f'手機 390 {x}: 載入後「{cur}」應在畫面內（{l["left"]:.0f}–{l["right"]:.0f}，導覽區 {i["nav"]["left"]:.0f}–{i["nav"]["right"]:.0f}）')
            ok(i['cur'] == cur, f'手機 390 {x}: 目前頁標記應是 {cur}')
        else:
            ok(i['sl'] == 0, f'手機 390 {x}: 沒有對應按鈕的頁面應停在最左（scrollLeft {i["sl"]}）')
        # 淡出要和位置一致
        more = i['sw'] - i['cw'] - i['sl'] > 2
        ok((i['fade'] == 1) == more, f'手機 390 {x}: 淡出 {i["fade"]} 與是否還有更多（{more}）不一致')
    # 捲動：淡出出現／消失，最右邊的按鈕捲得到
    pg.goto((DOCS / 'index.html').resolve().as_uri()); settle(pg)
    i = info(pg); ok(i['sl'] == 0 and i['fade'] == 1 and i['more'] == '1', f'手機 390 首頁: 一開始在最左，應有右緣淡出（scrollLeft {i["sl"]}，淡出 {i["fade"]}）')
    pg.evaluate("() => { const n = document.querySelector('.top-nav'); n.scrollLeft = n.scrollWidth; }"); settle(pg); i = info(pg)
    last = i['links'][-1]
    ok(i['fade'] == 0 and i['more'] == '0', f'手機 390 首頁: 捲到底淡出應消失（淡出 {i["fade"]}）')
    ok(last['t'] == '菜系分析' and last['right'] <= i['nav']['right'] + 1 and last['left'] >= i['nav']['left'], f'手機 390 首頁: 捲到底「菜系分析」應完整看得到')
    pg.evaluate("() => { document.querySelector('.top-nav').scrollLeft = 30; }"); settle(pg); i = info(pg)
    ok(i['fade'] == 1, f'手機 390 首頁: 離開底端淡出應再出現（淡出 {i["fade"]}）')
    pg.evaluate("() => { document.querySelector('.top-nav').scrollLeft = 0; }"); settle(pg)
    # 真的用手指／滾輪捲：滾輪橫向捲動
    bb = pg.locator('.top-nav').bounding_box(); pg.mouse.move(bb['x'] + 100, bb['y'] + 20); pg.mouse.wheel(120, 0); settle(pg)
    ok(info(pg)['sl'] > 20, '手機 390 首頁: 在導覽區橫向滾動，導覽區應跟著捲')
    # 點最右邊的按鈕換頁
    pg.evaluate("() => { const n = document.querySelector('.top-nav'); n.scrollLeft = n.scrollWidth; }"); settle(pg)
    pg.locator('.top-nav a', has_text='菜系分析').click(); pg.wait_for_load_state('load')
    ok(pg.url.endswith('cuisine-report.html'), f'手機 390: 捲到底點「菜系分析」沒換頁 {pg.url}')
    ok(info(pg)['cur'] == '菜系分析' and info(pg)['h'] <= CAP[390], '手機 390: 換頁後導覽列不對')
    # 從報告頁往左邊的按鈕點（自動捲到右邊後，捲回去點）
    pg.locator('.top-nav a', has_text='最新食譜').scroll_into_view_if_needed(); pg.locator('.top-nav a', has_text='最新食譜').click(); pg.wait_for_load_state('load')
    ok(pg.url.endswith('new.html'), f'手機 390: 點「最新食譜」沒換頁 {pg.url}')
    for name in NAMES:
        pg.goto((DOCS / 'index.html').resolve().as_uri()); settle(pg)
        pg.locator('.top-nav a', has_text=name).first.scroll_into_view_if_needed(); pg.locator('.top-nav a', has_text=name).first.click(); pg.wait_for_load_state('load')
        ok(pg.url.split('#')[0].endswith(next(k for k, v in CURRENT.items() if v == name)), f'手機 390: 點「{name}」沒到對的頁 {pg.url}')
    # 8 顆假按鈕
    for x in ('index.html', 'shopping.html', 'cuisine-report.html'):
        pg.goto((DOCS / x).resolve().as_uri()); settle(pg); add_fixture(pg, 2); i = info(pg)
        ok(len(i['links']) == len(NAMES) + 2 and i['h'] <= CAP[390] and same_row(i['links']) and i['sw'] > i['cw'], f'手機 390 {x}（9 顆）: 應單列、{CAP[390]}px、可捲動；實際高 {i["h"]}')
        pg.evaluate("() => { const n = document.querySelector('.top-nav'); n.scrollLeft = n.scrollWidth; }"); settle(pg); i = info(pg)
        ok(i['fade'] == 0 and i['links'][-1]['right'] <= i['nav']['right'] + 1, f'手機 390 {x}（9 顆）: 捲到底淡出應消失、最後一顆完整看得到')
        pg.evaluate("() => { document.querySelector('.top-nav').scrollLeft = 0; }"); settle(pg)
        ok(info(pg)['fade'] == 1, f'手機 390 {x}（9 顆）: 回到最左應有淡出')
    ok(not errs, f'手機 390: 有錯誤訊息 {errs[:2]}')
    ctx.close()

    # ---------- E 沒有 JavaScript ----------
    print('== E 沒有 JavaScript')
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, locale='zh-TW', java_script_enabled=False); pg = ctx.new_page()
    for x in ('index.html', 'shopping.html', 'cuisine-report.html', 'recipes/sanbei_ji.html'):
        pg.goto((DOCS / x).resolve().as_uri()); settle(pg); i = info(pg)
        ok(not i['js'] and i['cur'] is None, f'無 JS 手機 390 {x}: 不該有 JS 才加的標記')
        ok(i['h'] <= CAP[390] and same_row(i['links']) and i['sw'] > i['cw'], f'無 JS 手機 390 {x}: 應單列、{CAP[390]}px、可捲動；實際高 {i["h"]}')
        ok(i['sl'] == 0 and i['fade'] == 1, f'無 JS 手機 390 {x}: 一開始在最左（不會自動捲），應有淡出；scrollLeft {i["sl"]}，淡出 {i["fade"]}')
        pg.locator('.top-nav a', has_text='菜系分析').scroll_into_view_if_needed(); settle(pg); i = info(pg)
        ok(i['sl'] > 0 and i['fade'] == 0, f'無 JS 手機 390 {x}: 捲到最右後淡出應消失；scrollLeft {i["sl"]}，淡出 {i["fade"]}')
        bb = pg.locator('.top-nav').bounding_box(); pg.mouse.move(bb['x'] + 100, bb['y'] + 20); pg.mouse.wheel(-400, 0); settle(pg)
        ok(info(pg)['sl'] < i['sl'] and info(pg)['fade'] == 1, f'無 JS 手機 390 {x}: 往回捲後淡出應再出現')
    pg.goto((DOCS / 'index.html').resolve().as_uri()); pg.locator('.top-nav a', has_text='菜系分析').scroll_into_view_if_needed()
    pg.locator('.top-nav a', has_text='菜系分析').click(); pg.wait_for_load_state('load')
    ok(pg.url.endswith('cuisine-report.html'), f'無 JS 手機 390: 點「菜系分析」沒換頁 {pg.url}')
    ctx.close()
    b.close()

print(f'導覽列檢查 {checked} 項，失敗 {len(fails)} 項' if fails else f'導覽列測試：{checked} 項檢查全部通過（桌機 1280、視窗 900、手機 390、無 JS）')
sys.exit(1 if fails else 0)
