#!/usr/bin/env python3
"""點選篩選：每個菜系頂層與細分、以及和做法／時間交叉，可見道數必須與標籤數字（及卡片 data 屬性）一致。
用法：先 python3 site/build_site.py，再 python3 tests/test_filter_click.py
      查已上線網站：FILTER_TEST_URL=https://derekinyp.github.io/cooking-lab-recipes/ python3 tests/test_filter_click.py
結束代碼：0 通過、1 失敗。"""
import os, sys
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
DEFAULT = (ROOT / 'docs' / 'index.html').resolve().as_uri()
URL = os.environ.get('FILTER_TEST_URL') or DEFAULT
CHROME = os.environ.get('CHROME_BIN') or '/usr/bin/google-chrome'
GROUPS = ['台灣家常', '中華八大菜系', '日式料理', '韓國料理', '歐美料理']
EIGHT = [f'中華八大菜系/{x}' for x in ('川菜', '粵菜', '魯菜', '蘇菜', '浙菜', '閩菜', '湘菜', '徽菜')]
WEST = [f'歐美料理/{x}' for x in ('法國', '其他歐洲', '義大利', '西班牙', '美國', '英國')]
ALL_GRP = GROUPS + EIGHT + WEST
fails = []

def vis(pg):
    return pg.evaluate("() => [...document.querySelectorAll('li.dish-card')].filter(c => !c.hidden).length")

def total(pg):
    return pg.evaluate("() => document.querySelectorAll('li.dish-card').length")

def expected(pg, name, value):
    return pg.evaluate(
        """([n, v]) => [...document.querySelectorAll('li.dish-card')]
            .filter(c => (c.dataset[n] || '').split('|').includes(v)).length""",
        [name, value])

def expected_and(pg, pairs):
    return pg.evaluate(
        """pairs => [...document.querySelectorAll('li.dish-card')].filter(c =>
            pairs.every(([n, v]) => (c.dataset[n] || '').split('|').includes(v))).length""",
        pairs)

def label_n(pg, name, value):
    loc = pg.locator(f'input[name="{name}"][value="{value}"]')
    if loc.count() == 0:
        return None
    return int(loc.locator('xpath=..').locator('.fopt-n').inner_text())

def clear(pg):
    pg.locator('.f-reset').click()
    pg.wait_for_timeout(80)

def tick(pg, name, value):
    loc = pg.locator(f'input[name="{name}"][value="{value}"]')
    if loc.count() == 0:
        fails.append(f'沒有篩選項 {name}={value}')
        return False
    loc.check(force=True)
    pg.wait_for_timeout(80)
    return True

def check_one(pg, name, value, tag):
    clear(pg)
    if not tick(pg, name, value):
        return
    got, exp, lab = vis(pg), expected(pg, name, value), label_n(pg, name, value)
    if lab is not None and lab != exp:
        fails.append(f'{tag}：標籤數字 {lab} 與卡片屬性 {exp} 不一致')
    if got != exp:
        fails.append(f'{tag}：可見 {got} 道，應為 {exp} 道（標籤 {lab}）')
    print(f'  {tag}：可見 {got}／標籤 {lab}／屬性 {exp}')

def run_on(pg, width):
    pg.set_viewport_size({'width': width, 'height': 900})
    pg.goto(URL, wait_until='domcontentloaded')
    pg.wait_for_timeout(600)
    if pg.locator('#finder').count() == 0:
        fails.append(f'{width}px：沒有找菜區塊'); return
    # 打開分類
    pg.evaluate("""() => {
      const b = document.querySelector('.fbox'); if (b) b.open = true;
      document.querySelectorAll('.fsub').forEach(d => d.open = true);
    }""")
    pg.wait_for_timeout(200)
    n = total(pg)
    print(f'== {width}px  共 {n} 道  {URL}')
    if n < 50:
        fails.append(f'{width}px：卡片太少（{n}）'); return
    # 未篩選
    if vis(pg) != n:
        fails.append(f'{width}px：未篩選時可見 {vis(pg)}，不是全部 {n}')
    for v in ALL_GRP:
        check_one(pg, 'grp', v, f'{width}px {v}')
    # 做法、時間交叉
    tech_vals = pg.evaluate("() => [...document.querySelectorAll('input[name=tech]')].map(i => i.value)")
    time_vals = pg.evaluate("() => [...document.querySelectorAll('input[name=time]')].map(i => i.value)")
    combos = []
    if '炒' in tech_vals:
        combos.append([('grp', '台灣家常'), ('tech', '炒')])
        combos.append([('grp', '中華八大菜系'), ('tech', '炒')])
    if time_vals:
        combos.append([('grp', '歐美料理'), ('time', time_vals[0])])
        combos.append([('grp', '台灣家常'), ('time', time_vals[-1])])
    if '炒' in tech_vals and time_vals:
        combos.append([('grp', '中華八大菜系'), ('tech', '炒'), ('time', time_vals[0])])
    for pairs in combos:
        clear(pg)
        for key, v in pairs:
            tick(pg, key, v)
        got, exp = vis(pg), expected_and(pg, pairs)
        tag = ' + '.join(v for _, v in pairs)
        if got != exp:
            fails.append(f'{width}px 交叉「{tag}」：可見 {got}，應為 {exp}')
        print(f'  交叉 {tag}：可見 {got}／應為 {exp}')
    # 清除
    clear(pg)
    if vis(pg) != n:
        fails.append(f'{width}px：清除後可見 {vis(pg)}，不是全部 {n}')
    else:
        print(f'  清除後：可見 {vis(pg)}（全部 {n}）')

def main():
    logs = []
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=CHROME, args=['--no-sandbox'])
        ctx = b.new_context()
        pg = ctx.new_page()
        pg.on('pageerror', lambda e: logs.append(str(e)))
        try:
            run_on(pg, 390)
            run_on(pg, 1280)
        finally:
            ctx.close(); b.close()
    if logs:
        fails.extend('頁面腳本錯誤：' + x for x in logs)
    if fails:
        print(f'失敗 {len(fails)} 項：')
        for x in fails:
            print('  ' + x)
        return 1
    print('篩選點選檢查：全部通過')
    return 0

if __name__ == '__main__':
    sys.exit(main())
