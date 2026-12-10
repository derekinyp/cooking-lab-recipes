#!/usr/bin/env python3
"""買菜清單頁（F4b）驗收：挑菜改用首頁的卡片與「用分類找」篩選。
 1 沿用：買菜頁的找菜區、卡片格和首頁是同一份元件（逐字相同，卡片只多「加入／已加入」按鈕）。
 2 篩選後加入、移除；卡片的「加入／已加入」、已選的菜標籤、清單三者同步。
 3 篩選的連動數字（每個選項旁的數字隨已選條件更新）與父子選項同步（勾父＝全選子；部分子選項＝父顯示部分選取）。
 4 手機 390 浮動「看清單（N 道）」：在卡片區才出現、N 即時更新、按下跳到清單。
 5 分享網址還原：卡片按鈕狀態一起還原。
用法：先 python3 site/build_site.py，再 python3 tests/test_shopping_cards.py。結束代碼 0 通過、1 失敗。"""
import os, re, sys, functools
sys.stdout.reconfigure(line_buffering=True)
print = functools.partial(print, flush=True)
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
DOCS = ROOT / 'build' / 'static-site'
URL = (DOCS / 'shopping.html').resolve().as_uri()
HOME = (DOCS / 'index.html').resolve().as_uri()
CHROME = os.environ.get('CHROME_BIN') or '/usr/bin/google-chrome'
fails = []; checked = 0
def ok(c, msg):
    global checked
    checked += 1
    if not c: fails.append(msg); print('  失敗:', msg)

# ---------- 1 沿用同一份元件（靜態比對）----------
print('== 1 沿用')
def part(html, start, end):
    i = html.index(start); j = html.index(end, i)
    return html[i:j]
home = (DOCS / 'index.html').read_text(encoding='utf-8')
shop = (DOCS / 'shopping.html').read_text(encoding='utf-8')
hf = part(home, '<section class="finder card" id="finder"', '<p class="none-hit')
sf = part(shop, '<section class="finder card" id="finder"', '<p class="none-hit')
ok(hf == sf, '買菜頁的「找菜＋用分類找」和首頁不同')
def cards(html):
    g = part(html, '<ul class="dish-grid', '</ul>')
    return re.findall(r'<li class="dish-card.*?</li>', g, re.S)
hc, sc = cards(home), cards(shop)
ok(len(hc) == 386 and len(sc) == 386, f'卡片數：首頁 {len(hc)}、買菜頁 {len(sc)}')
strip = lambda c: re.sub(r'<button type="button" class="zd-btn[^"]*sl-pick.*?</button>', '', c)
ok(all(strip(s) == h for h, s in zip(hc, sc)), '買菜頁的卡片除了加入按鈕外，和首頁卡片不同')
ok(all(s.count('sl-pick') == 1 for s in sc) and all('sl-pick' not in h for h in hc), '買菜頁每張卡片應有 1 個加入按鈕，首頁不該有')
ok(sum(1 for s in sc if 'dc-photo' in s) == sum(1 for h in hc if 'dc-photo' in h) >= 380, '卡片圖片數和首頁不同')
ok(shop.count('id="finder"') == 1 and shop.count('id="dish-grid"') == 1 and shop.count('id="dish-index"') == 1, '買菜頁的找菜區／卡片格／搜尋資料應各只有一份')
ok('sl-results' not in shop, '舊的純搜尋結果清單還在')

def vis(pg): return pg.evaluate("() => [...document.querySelectorAll('#dish-grid li.dish-card')].filter(c => !c.hidden).length")
def chip_names(pg): return pg.locator('#sl-chips .sl-chip-n').all_inner_texts()
def btn_state(pg, slug):
    b = pg.locator(f'.sl-pick[data-s="{slug}"]')
    return (b.inner_text(), b.get_attribute('aria-pressed'))
def open_filters(pg):
    pg.evaluate("() => { document.querySelector('.fbox').open = true; document.querySelectorAll('.fsub').forEach(d => d.open = true); }")
def opt(pg, name, value): return pg.locator(f'#finder input[name="{name}"][value="{value}"]')
def opt_n(pg, name, value): return int(opt(pg, name, value).locator('xpath=..').locator('.fopt-n').inner_text())
def opt_state(pg, name, value): return opt(pg, name, value).evaluate("el => ({c: el.checked, i: el.indeterminate})")
def click_opt(pg, name, value): opt(pg, name, value).locator('xpath=..').click(); pg.wait_for_timeout(120)
def expected_n(pg, name, value):
    """這項自己的菜，且通過其他欄已勾選項。"""
    return pg.evaluate("""([name, value]) => {
      const keys = ['ing','grp','tech','time'], sel = {}; keys.forEach(k => sel[k] = []);
      document.querySelectorAll('#finder input[type=checkbox]').forEach(i => { if (i.checked) sel[i.name].push(i.value); });
      return [...document.querySelectorAll('#dish-grid li.dish-card')].filter(c => {
        if (!(c.dataset[name] || '').split('|').includes(value)) return false;
        return keys.every(k => k === name || !sel[k].length || sel[k].some(x => (c.dataset[k] || '').split('|').includes(x)));
      }).length; }""", [name, value])
def all_opts(pg): return pg.evaluate("() => [...document.querySelectorAll('#finder input[type=checkbox]')].map(i => [i.name, i.value])")
def visible_slugs(pg): return pg.evaluate("() => [...document.querySelectorAll('#dish-grid li.dish-card')].filter(c => !c.hidden).map(c => c.dataset.slug)")
def list_rows(pg): return pg.evaluate("() => document.querySelectorAll('#sl-list .sl-row').length")

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=CHROME, args=['--no-sandbox'])
    for label, vw, vh in (('桌機 1280', 1280, 900), ('手機 390', 390, 844)):
        print('== 點擊', label)
        ctx = b.new_context(viewport={'width': vw, 'height': vh}, locale='zh-TW', permissions=['clipboard-read', 'clipboard-write'])
        pg = ctx.new_page(); errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' and 'pinyin' not in m.text and 'Failed to load resource' not in m.text else None)   # 直接開檔案時讀音表載不到是已知現象
        pg.goto(URL); pg.wait_for_load_state('load'); pg.wait_for_timeout(300)
        ok(pg.locator('#finder').is_visible(), f'{label}: 找菜區沒顯示')
        ok(vis(pg) == 386, f'{label}: 卡片應有 386 張，實際 {vis(pg)}')
        ok(pg.locator('#sl-fab').is_hidden(), f'{label}: 沒選菜時浮動按鈕不該出現')
        # ---------- 3 篩選：連動數字 ----------
        open_filters(pg)
        base = {(n, v): opt_n(pg, n, v) for n, v in all_opts(pg)}
        ok(all(base[k] == expected_n(pg, *k) for k in base), f'{label}: 初始的選項數字不對')
        click_opt(pg, 'ing', '豬肉')
        after = {(n, v): opt_n(pg, n, v) for n, v in all_opts(pg)}
        ok(all(after[k] == expected_n(pg, *k) for k in after), f'{label}: 勾「豬肉」後選項數字沒有隨條件更新')
        ok(any(after[k] != base[k] for k in after if k[0] != 'ing'), f'{label}: 勾「豬肉」後其他欄的數字完全沒變')
        n_pork = vis(pg)
        ok(n_pork == after[('ing', '豬肉')] and 0 < n_pork < 386, f'{label}: 勾「豬肉」後卡片數 {n_pork}，選項數字 {after[("ing", "豬肉")]}')
        # ---------- 2 篩選後加入 ----------
        first = visible_slugs(pg)[0]
        pg.locator(f'.sl-pick[data-s="{first}"]').click()
        ok(btn_state(pg, first) == ('已加入', 'true'), f'{label}: 卡片按鈕沒變成「已加入」：{btn_state(pg, first)}')
        ok(len(chip_names(pg)) == 1, f'{label}: 已選的菜沒出現')
        ok(list_rows(pg) > 0 and pg.locator('#sl-listbox').is_visible(), f'{label}: 清單沒出現')
        second = visible_slugs(pg)[1]
        pg.locator(f'.sl-pick[data-s="{second}"]').click()
        ok(len(chip_names(pg)) == 2 and btn_state(pg, second) == ('已加入', 'true'), f'{label}: 第二道沒加入')
        # 再按一次卡片按鈕＝移除
        pg.locator(f'.sl-pick[data-s="{second}"]').click()
        ok(len(chip_names(pg)) == 1 and btn_state(pg, second) == ('加入', 'false'), f'{label}: 再按卡片按鈕沒有移除')
        # 從已選標籤移除 → 卡片回到「加入」
        pg.locator('#sl-chips .sl-rm').first.click()
        ok(len(chip_names(pg)) == 0 and btn_state(pg, first) == ('加入', 'false') and not pg.locator('#sl-listbox').is_visible(), f'{label}: 從標籤移除後卡片狀態沒同步')
        # 搜尋框＋篩選一起作用
        pg.fill('#q', '豆腐'); pg.wait_for_timeout(300)
        n_both = vis(pg)
        ok(0 < n_both <= n_pork, f'{label}: 搜尋「豆腐」＋篩選「豬肉」的卡片數 {n_both}（只篩選 {n_pork}）')
        pg.locator('#finder .search-clear').click(); pg.wait_for_timeout(300)
        ok(vis(pg) == n_pork, f'{label}: 清除搜尋後應回到只篩選的結果')
        # 全部清空
        pg.locator('#finder .f-reset').click(); pg.wait_for_timeout(200)
        ok(vis(pg) == 386, f'{label}: 清除全部條件後卡片應全部顯示')
        # ---------- 3 父子同步 ----------
        E8, YUE, CHUAN = '中華八大菜系', '中華八大菜系/粵菜', '中華八大菜系/川菜'
        kids = [v for n, v in all_opts(pg) if n == 'grp' and v.startswith(E8 + '/')]
        ok(len(kids) >= 8, f'{label}: 八大細分只有 {len(kids)} 項')
        click_opt(pg, 'grp', E8)
        st = opt_state(pg, 'grp', E8)
        ok(st['c'] and not st['i'] and all(opt_state(pg, 'grp', k)['c'] for k in kids), f'{label}: 勾父選項後子選項沒有全部勾選')
        click_opt(pg, 'grp', E8)
        ok(not opt_state(pg, 'grp', E8)['c'] and not any(opt_state(pg, 'grp', k)['c'] for k in kids), f'{label}: 取消父選項後子選項沒有清空')
        click_opt(pg, 'grp', YUE)
        st = opt_state(pg, 'grp', E8)
        cls = opt(pg, 'grp', E8).locator('xpath=..').get_attribute('class') or ''
        ok(not st['c'] and st['i'] and 'part' in cls, f'{label}: 只勾粵菜時父選項應為部分選取：{st} {cls}')
        click_opt(pg, 'grp', CHUAN)
        ok(opt_state(pg, 'grp', E8)['i'], f'{label}: 粵＋川時父選項應為部分選取')
        for k in kids:
            if not opt_state(pg, 'grp', k)['c']: click_opt(pg, 'grp', k)
        st = opt_state(pg, 'grp', E8)
        ok(st['c'] and not st['i'], f'{label}: 子選項全勾後父選項應全選：{st}')
        click_opt(pg, 'grp', YUE)
        ok(opt_state(pg, 'grp', E8)['i'], f'{label}: 全選後取消粵菜，父選項應回部分選取')
        pg.locator('#finder .f-reset').click(); pg.wait_for_timeout(200)
        # ---------- 4 浮動按鈕 ----------
        for s in ('sanbei_ji', 'chao_kongxincai', 'ganbian_sijidou'):
            pg.locator(f'.sl-pick[data-s="{s}"]').scroll_into_view_if_needed(); pg.locator(f'.sl-pick[data-s="{s}"]').click()
        pg.evaluate("() => { const g = document.getElementById('dish-grid'); window.scrollTo(0, g.getBoundingClientRect().top + window.scrollY + 600); }"); pg.wait_for_timeout(300)
        fab = pg.locator('#sl-fab')
        if vw == 390:
            ok(fab.is_visible() and fab.inner_text() == '看清單（3 道）', f'{label}: 卡片區的浮動按鈕應顯示「看清單（3 道）」，實際 {fab.inner_text()!r} 顯示={fab.is_visible()}')
            fb = fab.bounding_box()
            ok(fb and fb['y'] + fb['height'] <= vh + 1 and fb['height'] >= 44, f'{label}: 浮動按鈕位置或大小不對 {fb}')
            ok(pg.evaluate("""() => { const f = document.getElementById('sl-fab').getBoundingClientRect();
                 return ![...document.querySelectorAll('#dish-grid li:not([hidden]) .dc-name')].some(n => { const r = n.getBoundingClientRect(); return r.bottom > f.top && r.top < f.bottom && r.right > f.left && r.left < f.right; }); }"""), f'{label}: 浮動按鈕蓋住了菜名')
            pg.locator('.sl-pick[data-s="ganbian_sijidou"]').scroll_into_view_if_needed(); pg.locator('.sl-pick[data-s="ganbian_sijidou"]').click(); pg.wait_for_timeout(200)
            pg.evaluate("() => { const g = document.getElementById('dish-grid'); window.scrollTo(0, g.getBoundingClientRect().top + window.scrollY + 600); }"); pg.wait_for_timeout(300)
            ok(fab.inner_text() == '看清單（2 道）', f'{label}: 移除一道後浮動按鈕沒即時更新：{fab.inner_text()!r}')
            pg.locator('.sl-pick[data-s="ganbian_sijidou"]').scroll_into_view_if_needed(); pg.locator('.sl-pick[data-s="ganbian_sijidou"]').click(); pg.wait_for_timeout(200)
            pg.evaluate("() => { const g = document.getElementById('dish-grid'); window.scrollTo(0, g.getBoundingClientRect().top + window.scrollY + 600); }"); pg.wait_for_timeout(300)
            ok(fab.inner_text() == '看清單（3 道）', f'{label}: 再加入後浮動按鈕沒即時更新：{fab.inner_text()!r}')
            fab.click(); pg.wait_for_timeout(2500)
            top = pg.evaluate("document.getElementById('sl-selbox').getBoundingClientRect().top")
            ok(0 <= top < vh * 0.6, f'{label}: 按浮動按鈕沒跳到「已選的菜／清單」（top={round(top)}）')
            ok(fab.is_hidden(), f'{label}: 到了清單區，浮動按鈕應收起')
        else:
            ok(True, f'{label}: 桌機不檢查浮動按鈕')
        # ---------- 5 分享網址 ----------
        ok('#d=sanbei_ji,chao_kongxincai,ganbian_sijidou' in pg.url, f'{label}: 網址沒帶菜單')
        pg2 = ctx.new_page(); pg2.goto(URL + '#d=sanbei_ji,chao_kongxincai,ganbian_sijidou'); pg2.wait_for_load_state('load'); pg2.wait_for_timeout(300)
        ok(chip_names(pg2) == ['三杯雞', '蒜炒空心菜', '乾煸四季豆'], f'{label}: 分享網址沒還原已選的菜：{chip_names(pg2)}')
        ok(all(btn_state(pg2, s) == ('已加入', 'true') for s in ('sanbei_ji', 'chao_kongxincai', 'ganbian_sijidou')), f'{label}: 分享網址還原後卡片按鈕不是「已加入」')
        ok(pg2.locator('.sl-pick[aria-pressed="true"]').count() == 3, f'{label}: 還原後「已加入」卡片數不是 3')
        ok(list_rows(pg2) == 11, f'{label}: 還原後清單行數 {list_rows(pg2)}')
        pg2.close()
        ok(pg.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1'), f'{label}: 頁面橫向溢出')
        ok(pg.locator('.sl-pick').first.evaluate('e => e.getBoundingClientRect().height') >= 44, f'{label}: 加入按鈕太小')
        errs = [e for e in errs if 'pinyin.json' not in e]      # 直接開檔案（file://）時讀音表載不到是已知現象，首頁測試同樣略過
        ok(not errs, f'{label}: 有錯誤訊息 {errs[:2]}')
        ctx.close()
    b.close()

print(f'檢查 {checked} 項，失敗 {len(fails)} 項')
sys.exit(1 if fails else 0)
