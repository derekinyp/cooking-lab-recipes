#!/usr/bin/env python3
"""點選篩選：親子連動、部分選取，以及電商式計數（數字＝這項自己的菜，只受其他欄已選項影響）。
用法：先 python3 site/build_site.py，再 python3 tests/test_filter_click.py
      查已上線網站：FILTER_TEST_URL=https://derekinyp.github.io/cooking-lab-recipes/ python3 tests/test_filter_click.py
結束代碼：0 通過、1 失敗。"""
import os, sys, functools
sys.stdout.reconfigure(line_buffering=True)
print=functools.partial(print, flush=True)
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
DEFAULT = (ROOT / 'build' / 'static-site' / 'index.html').resolve().as_uri()
URL = os.environ.get('FILTER_TEST_URL') or DEFAULT
CHROME = os.environ.get('CHROME_BIN') or '/usr/bin/google-chrome'
fails = []
checked = 0

def vis(pg):
    return pg.evaluate("() => [...document.querySelectorAll('li.dish-card')].filter(c => !c.hidden).length")

def total(pg):
    return pg.evaluate("() => document.querySelectorAll('li.dish-card').length")

def inp(pg, name, value):
    return pg.locator(f'input[name="{name}"][value="{value}"]')

def label_n(pg, name, value):
    loc = inp(pg, name, value)
    if loc.count() == 0:
        return None
    return int(loc.locator('xpath=..').locator('.fopt-n').inner_text())

def state_of(pg, name, value):
    loc = inp(pg, name, value)
    if loc.count() == 0:
        return None
    return loc.evaluate("el => ({checked: el.checked, indet: el.indeterminate})")

def all_opts(pg):
    return pg.evaluate("() => [...document.querySelectorAll('#finder input[type=checkbox]')].map(i => [i.name, i.value])")

def open_filters(pg):
    pg.evaluate("""() => {
      const b = document.querySelector('.fbox'); if (b) b.open = true;
      document.querySelectorAll('.fsub').forEach(d => d.open = true);
    }""")

def clear(pg):
    ok = pg.evaluate("""() => {
      const b = document.querySelector('.fbox'); if (b) b.open = true;
      document.querySelectorAll('.fsub').forEach(d => d.open = true);
      const r = document.querySelector('.f-reset');
      if (!r) return false;
      r.click();
      return true;
    }""")
    if not ok:
        fails.append('找不到「清除全部條件」')
        return False
    return True

def click_opt(pg, name, value):
    ok = pg.evaluate("""([n, v]) => {
      const box = document.querySelector('.fbox'); if (box) box.open = true;
      document.querySelectorAll('.fsub').forEach(d => d.open = true);
      const el = [...document.querySelectorAll('#finder input[type=checkbox]')].find(i => i.name === n && i.value === v);
      if (!el) return false;
      (el.closest('label') || el).click();
      return true;
    }""", [name, value])
    if not ok:
        fails.append(f'沒有篩選項 {name}={value}')
        return False
    return True

def apply_state(pg, ticks):
    ok = pg.evaluate("""(ticks) => {
      const box = document.querySelector('.fbox'); if (box) box.open = true;
      document.querySelectorAll('.fsub').forEach(d => d.open = true);
      const r = document.querySelector('.f-reset');
      if (!r) return 'no-reset';
      r.click();
      for (const [n, v] of ticks) {
        const el = [...document.querySelectorAll('#finder input[type=checkbox]')].find(i => i.name === n && i.value === v);
        if (!el) return n + '=' + v;
        (el.closest('label') || el).click();
      }
      return '';
    }""", ticks)
    if ok:
        fails.append('套用起始狀態失敗：' + ok)
        return False
    return True

def expected_attr(pg, name, value):
    return pg.evaluate(
        """([n, v]) => [...document.querySelectorAll('li.dish-card')]
            .filter(c => (c.dataset[n] || '').split('|').includes(v)).length""",
        [name, value])

def expected_facet(pg, name, value):
    """這項自己的菜，且通過其他欄已勾選項（同欄勾選不影響）。"""
    return pg.evaluate(
        """([name, value]) => {
          const keys = ['ing','course','grp','tech','flavor','time'];
          const sel = {}; keys.forEach(k => sel[k] = []);
          document.querySelectorAll('#finder input[type=checkbox]').forEach(i => {
            if (!sel[i.name]) sel[i.name] = [];
            if (i.checked) sel[i.name].push(i.value);
          });
          return [...document.querySelectorAll('li.dish-card')].filter(c => {
            if (!(c.dataset[name] || '').split('|').includes(value)) return false;
            return keys.every(k => {
              if (k === name || !(sel[k] || []).length) return true;
              const vals = (c.dataset[k] || '').split('|');
              return sel[k].some(x => vals.includes(x));
            });
          }).length;
        }""",
        [name, value])

def section_ticked(pg, name):
    return pg.evaluate(
        """(name) => [...document.querySelectorAll('#finder input[type=checkbox]')]
            .some(i => i.name === name && i.checked)""",
        name)

def check_tree(pg, width):
    global checked
    eight = '中華八大菜系'
    yue = '中華八大菜系/粵菜'
    chuan = '中華八大菜系/川菜'
    west = '西式／異國料理'
    kids_e = [v for n, v in all_opts(pg) if n == 'grp' and v.startswith(eight + '/')]
    kids_w = [v for n, v in all_opts(pg) if n == 'grp' and v.startswith(west + '/')]
    if len(kids_e) < 8:
        fails.append(f'{width}px：八大細分只有 {len(kids_e)} 項'); return
    if len(kids_w) < 2:
        fails.append(f'{width}px：歐美細分只有 {len(kids_w)} 項'); return
    if f'{west}/美洲' not in kids_w:
        fails.append(f'{width}px：歐美細分沒有「美洲」，實際 {kids_w}')
    if any(v.endswith('/美國') for v in kids_w):
        fails.append(f'{width}px：歐美細分仍有「美國」，應已改為「美洲」')

    # 點父 → 全選子
    clear(pg)
    click_opt(pg, 'grp', eight)
    st = state_of(pg, 'grp', eight)
    if not st or not st['checked'] or st['indet']:
        fails.append(f'{width}px：點「{eight}」後父選項應全選，實際 {st}')
    for v in kids_e:
        k = state_of(pg, 'grp', v)
        if not k or not k['checked']:
            fails.append(f'{width}px：點父後「{v}」未勾選')
    checked += 1 + len(kids_e)

    # 取消父 → 清空子
    click_opt(pg, 'grp', eight)
    st = state_of(pg, 'grp', eight)
    if not st or st['checked'] or st['indet']:
        fails.append(f'{width}px：取消父後應全空，實際 {st}')
    for v in kids_e:
        k = state_of(pg, 'grp', v)
        if not k or k['checked']:
            fails.append(f'{width}px：取消父後「{v}」仍勾選')
    checked += 1 + len(kids_e)

    # 只點粵菜 → 父為部分選取
    clear(pg)
    click_opt(pg, 'grp', yue)
    st = state_of(pg, 'grp', eight)
    y = state_of(pg, 'grp', yue)
    if not y or not y['checked']:
        fails.append(f'{width}px：點粵菜後粵菜未勾選')
    if not st or st['checked'] or not st['indet']:
        fails.append(f'{width}px：只選粵菜時父應為部分選取，實際 {st}')
    for v in kids_e:
        if v == yue:
            continue
        k = state_of(pg, 'grp', v)
        if k and k['checked']:
            fails.append(f'{width}px：只選粵菜時「{v}」不應勾選')
    pill = inp(pg, 'grp', eight).locator('xpath=..')
    if 'part' not in (pill.get_attribute('class') or ''):
        fails.append(f'{width}px：部分選取時父選項應有 part 樣式')
    checked += 2 + len(kids_e)

    # 再點川菜，父仍部分選取
    click_opt(pg, 'grp', chuan)
    st = state_of(pg, 'grp', eight)
    if not st or st['checked'] or not st['indet']:
        fails.append(f'{width}px：粵＋川時父應為部分選取，實際 {st}')
    checked += 1

    # 逐一點完其餘細分 → 父變全選
    for v in kids_e:
        k = state_of(pg, 'grp', v)
        if k and not k['checked']:
            click_opt(pg, 'grp', v)
    st = state_of(pg, 'grp', eight)
    if not st or not st['checked'] or st['indet']:
        fails.append(f'{width}px：八個細分都勾了，父應全選，實際 {st}')
    checked += 1

    # 全選後取消粵菜 → 父回部分選取，其他子仍在
    click_opt(pg, 'grp', yue)
    st = state_of(pg, 'grp', eight)
    if not st or st['checked'] or not st['indet']:
        fails.append(f'{width}px：全選後取消粵菜，父應為部分選取，實際 {st}')
    for v in kids_e:
        k = state_of(pg, 'grp', v)
        want = v != yue
        if not k or k['checked'] != want:
            fails.append(f'{width}px：取消粵菜後「{v}」勾選應為 {want}')
    checked += 1 + len(kids_e)

    # 歐美：點父全選、取消父清空
    clear(pg)
    click_opt(pg, 'grp', west)
    st = state_of(pg, 'grp', west)
    if not st or not st['checked'] or st['indet']:
        fails.append(f'{width}px：點「{west}」後父應全選，實際 {st}')
    if not all(state_of(pg, 'grp', v) and state_of(pg, 'grp', v)['checked'] for v in kids_w):
        fails.append(f'{width}px：點歐美後細分未全選')
    click_opt(pg, 'grp', west)
    if any(state_of(pg, 'grp', v) and state_of(pg, 'grp', v)['checked'] for v in kids_w):
        fails.append(f'{width}px：取消歐美後細分未清空')
    checked += 2 + 2 * len(kids_w)


def check_preview_states(pg, width):
    global checked
    opts = all_opts(pg)
    time_vals = [v for n, v in opts if n == 'time']
    ing_pork = next((v for n, v in opts if n == 'ing' and v == '豬肉'), None)
    time_wd = next((v for n, v in opts if n == 'time' and '平日' in v), time_vals[0] if time_vals else None)
    if not ing_pork:
        fails.append(f'{width}px：沒有「豬肉」選項'); return
    if not time_wd:
        fails.append(f'{width}px：沒有時間選項'); return
    ame = '西式／異國料理/美洲'
    if not any(n == 'grp' and v == ame for n, v in opts):
        fails.append(f'{width}px：沒有「美洲」選項'); return

    states = [
        ('未選', []),
        ('只選粵菜', [('grp', '中華八大菜系/粵菜')]),
        ('八大＋豬肉', [('grp', '中華八大菜系'), ('ing', ing_pork)]),
        ('歐美＋平日可做', [('grp', '西式／異國料理'), ('time', time_wd)]),
    ]
    focus = ['台灣家常', '中華八大菜系', '中華八大菜系/粵菜', '中華八大菜系/川菜',
             '日式料理', '韓國料理', '西式／異國料理', '西式／異國料理/法國', '西式／異國料理/美洲']
    for sname, ticks in states:
        if not apply_state(pg, ticks):
            continue
        shown0 = vis(pg)
        print(f'  {width}px 起始「{sname}」：可見 {shown0} 道')
        if sname in ('未選', '只選粵菜'):
            for v in focus:
                n = label_n(pg, 'grp', v)
                if n is not None:
                    print(f'    標籤 {v}＝{n}')
            for name, value in (('ing', '豬肉'), ('tech', '炒')):
                n = label_n(pg, name, value)
                if n is not None:
                    print(f'    標籤 {value}＝{n}')
        n_ame = label_n(pg, 'grp', ame)
        exp_ame = expected_facet(pg, 'grp', ame)
        print(f'    「{sname}」美洲＝{n_ame}（資料 {exp_ame}）')
        if n_ame != exp_ame:
            fails.append(f'{width}px 起始「{sname}」美洲顯示 {n_ame}，依資料應為 {exp_ame}')
        checked += 1

        for name, value in opts:
            shown = label_n(pg, name, value)
            exp = expected_facet(pg, name, value)
            st = state_of(pg, name, value)
            if shown is None:
                fails.append(f'{width}px {sname}：讀不到 {name}={value} 的數字')
                continue
            if shown != exp:
                fails.append(f'{width}px 起始「{sname}」「{value}」顯示 {shown}，依資料應為 {exp}')
            checked += 1
            # 未勾且該欄目前沒勾任何項：點下去後，可見道數須等於這個數字
            if st and not st['checked'] and not st['indet'] and not section_ticked(pg, name):
                if not click_opt(pg, name, value):
                    continue
                after = vis(pg)
                checked += 1
                if after != shown:
                    fails.append(f'{width}px 起始「{sname}」點未勾的「{value}」：點前數字 {shown}，點後可見 {after}')
                apply_state(pg, ticks)

    # 粵菜＋豬肉：各菜系數字應為該菜系的豬肉道數（供回報，也核對定義）
    if apply_state(pg, [('grp', '中華八大菜系/粵菜'), ('ing', ing_pork)]):
        print(f'  {width}px 起始「粵菜＋豬肉」：可見 {vis(pg)} 道')
        for v in focus:
            n, exp = label_n(pg, 'grp', v), expected_facet(pg, 'grp', v)
            if n is not None:
                print(f'    標籤 {v}＝{n}')
            if n != exp:
                fails.append(f'{width}px 粵菜＋豬肉「{v}」顯示 {n}，依資料應為 {exp}')
            checked += 1

    # 會得到 0 道的選項要有虛線樣式、仍可見
    zeros = pg.evaluate("""() => [...document.querySelectorAll('#finder .fopt')].filter(l => {
      const n = l.querySelector('.fopt-n');
      return n && n.textContent.trim() === '0';
    }).map(l => ({cls: l.className, hidden: l.hidden || l.getAttribute('hidden') !== null, text: (l.querySelector('.fopt-t')||{}).textContent}))""")
    for z in zeros:
        if 'zero' not in z['cls']:
            fails.append(f'{width}px：數字為 0 的「{z["text"]}」沒有虛線樣式')
        if z['hidden']:
            fails.append(f'{width}px：數字為 0 的「{z["text"]}」被藏起來了')
    checked += max(len(zeros), 1)


def run_on(pg, width):
    pg.set_viewport_size({'width': width, 'height': 900})
    pg.goto(URL, wait_until='domcontentloaded')
    pg.wait_for_timeout(400)
    if pg.locator('#finder').count() == 0:
        fails.append(f'{width}px：沒有找菜區塊'); return
    open_filters(pg)
    n = total(pg)
    print(f'== {width}px  共 {n} 道  {URL}')
    if n < 50:
        fails.append(f'{width}px：卡片太少（{n}）'); return
    if vis(pg) != n:
        fails.append(f'{width}px：未篩選時可見 {vis(pg)}，不是全部 {n}')
    check_tree(pg, width)
    check_preview_states(pg, width)
    clear(pg)
    if vis(pg) != n:
        fails.append(f'{width}px：清除後可見 {vis(pg)}，不是全部 {n}')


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
        except Exception as e:
            fails.append('測試執行中斷：' + type(e).__name__ + '：' + str(e).splitlines()[0])
        finally:
            ctx.close(); b.close()
    if logs:
        fails.extend('頁面腳本錯誤：' + x for x in logs)
    print(f'共檢查 {checked} 次（含親子狀態、電商計數，以及未勾且該欄為空時點後可見＝數字）')
    if fails:
        print(f'失敗 {len(fails)} 項：')
        for x in fails:
            print('  ' + x)
        return 1
    print('篩選點選檢查：全部通過')
    return 0

if __name__ == '__main__':
    sys.exit(main())
