#!/usr/bin/env python3
"""冰箱找菜頁（F7）驗收：
 A 資料：每道菜的必備主料（含可擇一、可省略、常備不算）與食譜原文逐道比對（465 道）。
 B 10 組食材組合：用另一套寫法（直接讀詞表與家族對照檔）算出預期的「可以做／只差 1 樣／差 2 樣」，與網頁的比對結果逐道相同，順序也要符合規則。
 C 人工抽查：照食譜原文手查過的結果，直接寫死在這裡。
 D 同義詞：蕃茄、番茄、西紅柿找到同一個選項、結果完全相同；甘藍＝高麗菜；蛋＝雞蛋。
 E 真的點擊（桌機 1280、手機 390）與導覽、沒有 JavaScript。
用法：先 python3 site/build_site.py，再 python3 tests/test_fridge.py。結束代碼 0 通過、1 失敗。"""
import json, os, re, subprocess, sys, functools
sys.stdout.reconfigure(line_buffering=True)
print = functools.partial(print, flush=True)
from pathlib import Path
import yaml
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
DOCS = ROOT / 'build' / 'static-site'
sys.path.insert(0, str(ROOT / 'site'))
import build_site as B

fails = []; checked = 0
def ok(c, msg):
    global checked
    checked += 1
    if not c:
        fails.append(msg); print('  失敗:', msg)

html = (DOCS / 'fridge.html').read_text(encoding='utf-8')
blob = re.search(r'<script type="application/json" id="fridge-data">(.*?)</script>', html, re.S).group(1).replace('<\\/', '</')
data = json.loads(blob)
DATAFILE = Path('/tmp/zd_fridge_data_test.json'); DATAFILE.write_text(blob, encoding='utf-8')
CLI = str(ROOT / 'tests/fridge_match_cli.js')

def cli(*a):
    out = subprocess.run(['node', CLI, str(DATAFILE), *a], capture_output=True, text=True)
    assert out.returncode == 0, out.stderr
    return json.loads(out.stdout)

# ---------- 另一套寫法：直接讀詞表與對照檔 ----------
order = yaml.safe_load((ROOT / 'site/order.yaml').read_text(encoding='utf-8'))
models = {}
for p in sorted((ROOT / 'recipes').glob('*.yaml')):
    if p.name.split('.')[0] in order:
        m = B.build_model(p)
        if (m['r'].get('kind') or 'dish') == 'dish': models[m['slug']] = m
voc = {c['id']: c for c in yaml.safe_load((ROOT / 'vocab/ingredients.yaml').read_text(encoding='utf-8'))['concepts']}
meta = yaml.safe_load((ROOT / 'vocab/ingredient_meta.yaml').read_text(encoding='utf-8'))
mode = {c['name']: c['list_mode'] for c in meta['categories']}
item = {i['concept']: i for i in meta['items']}
fg = yaml.safe_load((ROOT / 'vocab/fridge_groups.yaml').read_text(encoding='utf-8'))

def canon(c):
    seen = set()
    while voc.get(c, {}).get('alias_of') and c not in seen:
        seen.add(c); c = voc[c]['alias_of']
    return c

def is_skipped(c):
    it = item.get(c)
    return bool(it) and (bool(it.get('staple')) or mode[it['category']] != '列量')

def oracle_needs(m):
    out = set()
    for i in m['flat']['ings']:
        if i.get('role') != '主料' or i.get('optional'): continue
        raw = i.get('concept'); raw = raw if isinstance(raw, list) else [raw]
        cs = {canon(c) for c in raw if isinstance(c, str)}
        cs = {c for c in cs if not is_skipped(c)}
        if cs: out.add(frozenset(cs))
    return out

def zh(c): return re.sub(r'[（(][^）)]*[）)]', '', B.VZH.get(c, '')).strip() or B.VZH.get(c, c)

def o_cover(c):
    """手上有具體食材 c 時，算符合哪些代號（直接依詞表與對照檔）"""
    c = canon(c); s = {c}
    par = {a: canon(b['broader']) for a, b in voc.items() if b.get('broader')}
    x = c
    while x in par and par[x] not in s:
        x = par[x]; s.add(x)
    st = [c]
    while st:                                   # 往下：所有以它為上位的
        y = st.pop()
        for a, p in par.items():
            if p == y and canon(a) not in s:
                s.add(canon(a)); st.append(canon(a))
    for g in fg['groups']:
        if c in {canon(m) for m in g['members']}: s |= {canon(m) for m in g['generic']}
    for e in fg['equivalents']:
        if c in {canon(m) for m in e}: s |= {canon(m) for m in e}
    out = set()
    for a in voc:                               # 同一食材的各種代號
        if canon(a) in s: out.add(a)
    return out | s

def o_entry(name):
    for g in fg['groups']:
        if g['name'] == name:
            s = set()
            for m in g['members']: s |= o_cover(m)
            return s
    cs = [c for c in voc if zh(c) == name]
    assert cs, f'詞表找不到 {name}'
    s = set()
    for c in cs: s |= o_cover(c)
    return s

def o_label(group):
    names = list(dict.fromkeys(zh(c) for c in sorted(group)[:3]))
    return '或'.join(names) + ('等' if len(group) > 3 else '')

# ---------- A 資料 ----------
print('== A 資料')
exp_needs = {s: oracle_needs(m) for s, m in models.items()}
has = {s for s, n in exp_needs.items() if n}
ok({d['s'] for d in data['dishes']} == has, f'有主料的菜不一致：缺 {sorted(has - {d["s"] for d in data["dishes"]})[:3]}')
bad = 0
for d in data['dishes']:
    got = {frozenset(data['needs'][ni]['c']) for ni in d['N']}
    if got != exp_needs[d['s']]:
        bad += 1; print('  不一致', d['s'])
ok(bad == 0, f'{bad} 道菜的必備主料和食譜原文不同')
none_n = sorted(set(models) - has)
print(f'  沒有可比對主料的菜 {len(none_n)} 道（只有調味料或沒標主料）')
ok(len(none_n) <= 5, f'沒有可比對主料的菜太多：{len(none_n)}')
ok(all(g['name'] and set(g['generic']) <= set(g['members']) for g in fg['groups']), '家族對照檔：generic 要是 members 的一部分')
ok(all(m in voc for g in fg['groups'] for m in g['members']) and all(m in voc for e in fg['equivalents'] for m in e), '家族對照檔有不在詞表的代號')
names = [e['n'] for e in data['entries']]
ok(len(names) == len(set(names)), '選項名稱有重複')
ok(all(e['cv'] for e in data['entries']), '有選項沒有對應到任何菜的主料')
ok(all(0 <= i < len(data['entries']) for i in data['quick']) and len(data['quick']) == 24, '常用食材清單不對')

# ---------- B 10 組食材 ----------
print('== B 10 組食材組合')
COMBOS = [['雞蛋', '番茄'], ['豬肉', '高麗菜', '豆腐'], ['五花肉', '馬鈴薯'], ['雞腿'], ['蝦', '雞蛋', '豆腐'],
          ['魚', '蛤蜊'], ['義大利麵', '番茄', '牛肉'], ['白麵條', '豬絞肉'], ['牛肉', '洋蔥', '馬鈴薯', '紅蘿蔔'], ['雞肉', '菇類', '大白菜', '豆腐', '雞蛋']]
def expected(combo):
    have = set()
    for n in combo: have |= o_entry(n)
    res = {0: {}, 1: {}, 2: {}}
    for s, needs in exp_needs.items():
        if not needs: continue
        miss = [g for g in needs if not (g & have)]
        used = len(needs) - len(miss)
        if used and len(miss) <= 2:
            res[len(miss)][s] = (sorted(o_label(g) for g in miss), used)
    return res
for k, combo in enumerate(COMBOS, 1):
    r = cli('match', json.dumps(combo, ensure_ascii=False))
    e = expected(combo)
    for lv in range(3):
        got = {x['s']: sorted(x['miss']) for x in r[lv]}
        want = {s: v[0] for s, v in e[lv].items()}
        ok(got == want, f'組合 {k} {combo} 差 {lv} 樣：多 {sorted(set(got) - set(want))[:3]} 少 {sorted(set(want) - set(got))[:3]}')
        # 順序：吃到的主料多的在前，同分依菜名
        keys = [(-e[lv][x['s']][1], B.__dict__.get('x', 0)) for x in r[lv] if x['s'] in e[lv]]
        used_seq = [e[lv][x['s']][1] for x in r[lv] if x['s'] in e[lv]]
        ok(used_seq == sorted(used_seq, reverse=True), f'組合 {k} 差 {lv} 樣：排序不是「用到手邊食材多的在前」')
    ok(len(r[0]) + len(r[1]) + len(r[2]) > 0, f'組合 {k} 完全沒結果')
    print(f'  組合 {k} {combo}：{len(r[0])} / {len(r[1])} / {len(r[2])}')

# ---------- C 人工抽查（照食譜原文）----------
print('== C 人工抽查')
def lv_of(res, s):
    for lv in range(3):
        for x in res[lv]:
            if x['s'] == s: return lv, x['miss']
    return None, None
R = {tuple(c): cli('match', json.dumps(c, ensure_ascii=False)) for c in COMBOS}
# 番茄炒蛋：主料 雞蛋＋番茄
ok(lv_of(R[('雞蛋', '番茄')], 'fanqie_chaodan') == (0, []), '抽查1 番茄炒蛋：有雞蛋和番茄就能做')
# 西班牙馬鈴薯烘蛋：主料 馬鈴薯＋雞蛋
ok(lv_of(R[('雞蛋', '番茄')], 'tortilla_de_patatas') == (1, ['馬鈴薯']), '抽查2 西班牙烘蛋：只差馬鈴薯')
# 紅燒獅子頭：主料 瘦肉＋肥肉（家族「豬肉」都算有）
ok(lv_of(R[('豬肉', '高麗菜', '豆腐')], 'hong_shao_shi_zi_tou') == (0, []), '抽查3 紅燒獅子頭：有豬肉就行')
# 毛氏紅燒肉：主料 五花肉；台式咖哩雞：主料 雞腿＋馬鈴薯
ok(lv_of(R[('五花肉', '馬鈴薯')], 'mao_shi_hong_shao_rou') == (0, []), '抽查4 紅燒肉：有五花肉就行')
ok(lv_of(R[('五花肉', '馬鈴薯')], 'tai_shi_ka_li_ji') == (1, ['雞腿']), '抽查5 台式咖哩雞：只差雞腿')
# 白斬雞、火腿燉雞：主料只寫「雞」；三杯雞：主料「帶骨雞腿塊」；雞腿算
for s in ('bai_zhan_ji', 'huo_tui_dun_ji', 'sanbei_ji'):
    ok(lv_of(R[('雞腿',)], s) == (0, []), f'抽查6 有雞腿就能做 {s}')
# 日式馬鈴薯燉肉：主料 牛肉＋馬鈴薯
ok(lv_of(R[('牛肉', '洋蔥', '馬鈴薯', '紅蘿蔔')], 'ri_shi_ma_ling_shu_dun_rou') == (0, []), '抽查7 馬鈴薯燉肉')
# 白醬義大利麵：主料 義大利麵＋雞胸肉
ok(lv_of(R[('義大利麵', '番茄', '牛肉')], 'pasta_bianca') == (1, ['雞胸肉']), '抽查8 白醬義大利麵：只差雞胸肉')
# 瓜仔肉：主料 豬絞肉；片兒川：豬小里肌＋麵條
ok(lv_of(R[('白麵條', '豬絞肉')], 'guazai_rou') == (0, []), '抽查9 瓜仔肉')
ok(lv_of(R[('白麵條', '豬絞肉')], 'pian_er_chuan') == (1, ['里肌肉']), '抽查9 片兒川：只差里肌肉')
# 大黃魚燒：主料 黃魚；挪威奶油鮭魚湯：白肉魚片或鮭魚片、蝦
ok(lv_of(R[('魚', '蛤蜊')], 'da_qian_gan_shao_yu') == (0, []), '抽查10 乾燒黃魚：有魚就行')
ok(lv_of(R[('魚', '蛤蜊')], 'nuo_wei_nai_you_gui_yu_tang') == (1, ['蝦']), '抽查10 挪威奶油鮭魚湯：魚有了、只差蝦')
# 開水白菜：大白菜＋雞；匈牙利辣椒燉雞：雞腿＋麵粉＋雞蛋
ok(lv_of(R[('雞肉', '菇類', '大白菜', '豆腐', '雞蛋')], 'kai_shui_bai_cai') == (0, []), '抽查11 開水白菜')
ok(lv_of(R[('雞肉', '菇類', '大白菜', '豆腐', '雞蛋')], 'xiong_ya_li_la_jiao_dun_ji') == (1, ['中筋麵粉']), '抽查11 匈牙利燉雞：只差麵粉')
# 沒有的就是沒有：只有雞蛋、番茄時，不會冒出需要肉的菜
ok(lv_of(R[('雞蛋', '番茄')], 'sanbei_ji')[0] is None, '抽查12 只有蛋和番茄不該出現三杯雞')
# 只有「雞蛋」時，單項主料的蛋料理在最前面
r1 = cli('match', json.dumps(['雞蛋'], ensure_ascii=False))
ok(all(x['miss'] == [] for x in r1[0]) and len(r1[0]) >= 4, '抽查13 只輸入雞蛋時，現在就能做的蛋料理至少 4 道')

# ---------- D 同義詞 ----------
print('== D 同義詞')
for a, b in (('蕃茄', '番茄'), ('西紅柿', '番茄'), ('甘藍', '高麗菜'), ('捲心菜', '高麗菜'), ('胡蘿蔔', '紅蘿蔔'), ('三層肉', '五花肉')):
    s = cli('suggest', a)
    ok(s and s[0] == b, f'輸入「{a}」第一個選項應是「{b}」，實際 {s[:3]}')
ok(cli('suggest', '蛋')[0] == '雞蛋', '輸入「蛋」第一個選項應是雞蛋')
ok(cli('suggest', '五花肉片')[:1] == ['五花肉'], '輸入「五花肉片」應找到五花肉')
a = cli('match', json.dumps(['番茄'], ensure_ascii=False))
for syn in ('蕃茄', '西紅柿'):
    nm = cli('suggest', syn)[0]
    ok(cli('match', json.dumps([nm], ensure_ascii=False)) == a, f'「{syn}」和「番茄」的結果應完全相同')
_seasoning_inputs = ('花椒', '醬油', '鹽', '米酒', '太白粉')
ok(all(q not in cli('suggest', q) for q in _seasoning_inputs), '輸入花椒、醬油、鹽、米酒、太白粉時，選項不得出現這些調味料本身（Taxonomy v2 歸為肉品主料的「醬油雞」可以出現）')
ok(cli('suggest', '') == [], '空字串沒有選項')

# ---------- E 點擊 ----------
print('== E 點擊')
URL = (DOCS / 'fridge.html').resolve().as_uri()
CHROME = os.environ.get('CHROME_BIN') or '/usr/bin/google-chrome'
def sec(pg, k): return pg.locator(f'#fr-out .fr-sec[data-miss="{k}"]')
def dishes_in(pg, k): return pg.evaluate(f"() => [...document.querySelectorAll('#fr-out .fr-sec[data-miss=\"{k}\"] .fr-dish-a')].map(a => a.getAttribute('href').replace('recipes/', '').replace('.html', ''))")

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=CHROME, args=['--no-sandbox'])
    for label, vw, vh in (('桌機 1280', 1280, 900), ('手機 390', 390, 844)):
        ctx = b.new_context(viewport={'width': vw, 'height': vh}, locale='zh-TW'); pg = ctx.new_page(); errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
        pg.goto(URL); pg.wait_for_load_state('load')
        ok(pg.locator('#fr-app').is_visible(), f'{label}: 頁面沒顯示')
        ok('還沒加入食材' in pg.locator('#fr-haveempty').inner_text() and pg.locator('#fr-out .fr-sec').count() == 0, f'{label}: 空狀態不對')
        ok(pg.locator('#fr-quick button').count() == 24, f'{label}: 常用食材應有 24 個')
        # 打字找選項（同義詞）、點選加入
        pg.fill('#fr-q', '蕃茄')
        ok(pg.locator('#fr-sug button').count() >= 1 and pg.locator('#fr-sug button').first.inner_text() == '番茄', f'{label}: 打「蕃茄」第一個選項應是番茄')
        pg.locator('#fr-sug button').first.click()
        ok(pg.locator('#fr-chips li').count() == 1 and '番茄' in pg.locator('#fr-chips').inner_text(), f'{label}: 加入後沒出現在手邊有')
        ok(pg.locator('#fr-q').input_value() == '', f'{label}: 加入後輸入框應清空')
        n_tomato = pg.locator('#fr-out .fr-dish').count()
        ok(n_tomato > 0, f'{label}: 只有番茄就該有結果')
        # 常用食材按鈕
        pg.locator('#fr-quick button', has_text='雞蛋').first.click()
        ok(pg.locator('#fr-chips li').count() == 2, f'{label}: 點常用食材沒加入')
        ok('fanqie_chaodan' in dishes_in(pg, 0), f'{label}: 雞蛋＋番茄應該能做番茄炒蛋')
        ok(pg.locator('#fr-quick button', has_text='雞蛋').first.get_attribute('aria-pressed') == 'true', f'{label}: 已加入的常用食材要顯示選取')
        ok('還差：馬鈴薯' in sec(pg, 1).inner_text(), f'{label}: 只差 1 樣的卡片要寫缺什麼')
        ok('6 道' in sec(pg, 0).locator('h2').inner_text(), f'{label}: 現在就能做應為 6 道：{sec(pg, 0).locator("h2").inner_text()}')
        # 結果和程式算的一致
        want = cli('match', json.dumps(['番茄', '雞蛋'], ensure_ascii=False))
        for lv in range(3):
            ok(dishes_in(pg, lv)[:12] == [x['s'] for x in want[lv]][:12], f'{label}: 差 {lv} 樣畫面與預期不同')
        # 移除
        pg.locator('#fr-chips .fr-rm[aria-label="移除 雞蛋"]').click()
        ok(pg.locator('#fr-chips li').count() == 1 and 'fanqie_chaodan' not in dishes_in(pg, 0), f'{label}: 移除雞蛋後番茄炒蛋應變成只差 1 樣')
        ok('已移除' in pg.locator('#fr-msg').inner_text(), f'{label}: 移除後沒提示')
        # 找不到、已加入
        pg.fill('#fr-q', '花椒'); ok('找不到' in pg.locator('#fr-msg').inner_text() and '調味料不用輸入' in pg.locator('#fr-msg').inner_text(), f'{label}: 找不到時沒說明')
        pg.fill('#fr-q', '番茄'); ok(all(t != '番茄' for t in pg.locator('#fr-sug button').all_inner_texts()), f'{label}: 已加入的番茄不該再出現在選項（罐頭番茄等其他食材可以出現）')
        pg.fill('#fr-q', '洋蔥'); pg.press('#fr-q', 'Enter'); pg.fill('#fr-q', '洋蔥')
        ok(pg.locator('#fr-sug button').count() == 0 and '已經加入' in pg.locator('#fr-msg').inner_text(), f'{label}: 已加入的食材不該再出現在選項')
        pg.locator('#fr-chips .fr-rm[aria-label="移除 洋蔥"]').click()
        pg.locator('#fr-qclear').click(); ok(pg.locator('#fr-q').input_value() == '' and pg.locator('#fr-sug button').count() == 0, f'{label}: 清除輸入沒清乾淨')
        # Enter 加入第一個
        pg.fill('#fr-q', '豆腐'); pg.press('#fr-q', 'Enter')
        ok(pg.locator('#fr-chips li', has_text='豆腐').count() == 1, f'{label}: 按 Enter 沒加入第一個選項')
        # 再看更多
        pg.locator('#fr-quick button', has_text='豬肉').first.click(); pg.locator('#fr-quick button', has_text='雞肉').first.click()
        more = pg.locator('#fr-out .fr-more').first
        if more.count():
            k = int(more.get_attribute('data-k')); before = sec(pg, k).locator('.fr-dish').count()
            more.click(); ok(sec(pg, k).locator('.fr-dish').count() > before, f'{label}: 再看更多沒有多出菜')
        else:
            ok(False, f'{label}: 預期有「再看更多」')
        # 點菜名進食譜頁
        first = pg.locator('#fr-out .fr-dish-a').first; slug = first.get_attribute('href')
        first.click(); pg.wait_for_load_state('load')
        ok(pg.url.endswith(slug) and pg.locator('h1').count() >= 1, f'{label}: 點菜名沒進食譜頁 {pg.url}')
        # 網址帶食材、重新整理後還在
        pg.goto(URL); pg.wait_for_load_state('load')
        pg.locator('#fr-quick button', has_text='五花肉').first.click()
        ok('#i=' in pg.url, f'{label}: 網址沒帶食材 {pg.url[-40:]}')
        pg.reload(); pg.wait_for_load_state('load')
        ok(pg.locator('#fr-chips li').count() == 1 and '五花肉' in pg.locator('#fr-chips').inner_text(), f'{label}: 重新整理後沒還原')
        pg.goto(URL + '#i=' + '%E9%9B%9E%E8%9B%8B,%E4%B8%8D%E5%AD%98%E5%9C%A8'); pg.reload()
        ok(pg.locator('#fr-chips li').count() == 1 and '雞蛋' in pg.locator('#fr-chips').inner_text(), f'{label}: 網址帶入應只收有效食材')
        # 全部清空
        pg.locator('#fr-clear').click()
        ok(pg.locator('#fr-chips li').count() == 0 and pg.locator('#fr-out .fr-sec').count() == 0 and '#i=' not in pg.url, f'{label}: 全部清空沒清乾淨')
        # 沒結果
        pg.locator('#fr-quick button', has_text='蛤蜊').first.click()
        pg.locator('#fr-quick button', has_text='麵粉').first.click() if pg.locator('#fr-quick button', has_text='麵粉').count() else None
        ok(pg.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1'), f'{label}: 頁面橫向溢出')
        ok(pg.locator('#fr-quick button').first.evaluate('e => e.getBoundingClientRect().height') >= 44, f'{label}: 常用食材按鈕太小')
        ok(pg.locator('#fr-chips .fr-rm').first.evaluate('e => e.getBoundingClientRect().height') >= 40, f'{label}: 移除按鈕太小')
        ok(pg.locator('#fr-out .fr-dish-a').first.evaluate('e => e.getBoundingClientRect().height') >= 44, f'{label}: 菜名連結太矮')
        ok(not errs, f'{label}: 有錯誤訊息 {errs[:2]}')
        ctx.close()
    # ---------- F 補充點擊：同義詞、只差 1 樣／2 樣要寫對缺什麼、清空 ----------
    print('== F 補充點擊')
    # 人工照食譜原文查過的缺料（手上有番茄、雞蛋）：馬鈴薯蛋餅主料是馬鈴薯＋雞蛋；班尼迪克蛋主料是英式瑪芬＋加拿大培根或火腿＋雞蛋；石鍋拌飯主料是米＋牛絞肉＋雞蛋
    SPOT1 = {'tortilla_de_patatas': '還差：馬鈴薯'}
    SPOT2 = {'eggs_benedict': '還差：英式瑪芬、加拿大培根或火腿', 'shi_guo_ban_fan': '還差：白米、牛絞肉'}
    def dish_li(pg, slug): return pg.locator(f'#fr-out .fr-dish:has(a[href="recipes/{slug}.html"])')
    for label, vw, vh in (('桌機 1280', 1280, 900), ('手機 390', 390, 844)):
        ctx = b.new_context(viewport={'width': vw, 'height': vh}, locale='zh-TW'); pg = ctx.new_page(); errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.goto(URL); pg.wait_for_load_state('load')
        seen = {}
        for term in ('蕃茄', '番茄', '西紅柿'):
            pg.fill('#fr-q', term)
            sug = pg.locator('#fr-sug button').all_inner_texts()
            ok(sug and sug[0] == '番茄', f'{label}: 打「{term}」第一個選項應是番茄，實際 {sug[:3]}')
            pg.locator('#fr-sug button').first.click()
            ok(pg.locator('#fr-chips li').count() == 1 and '番茄' in pg.locator('#fr-chips').inner_text(), f'{label}: 「{term}」加入後手邊有應是番茄')
            seen[term] = [dishes_in(pg, k) for k in range(3)]
            ok(seen[term][0] or seen[term][1], f'{label}: 「{term}」應有結果')
            pg.locator('#fr-clear').click()
            ok(pg.locator('#fr-chips li').count() == 0, f'{label}: 「{term}」測完應能清空')
        ok(seen['蕃茄'] == seen['番茄'] == seen['西紅柿'], f'{label}: 蕃茄、番茄、西紅柿三種打法的結果應完全相同')
        pg.locator('#fr-quick button', has_text='雞蛋').first.click()
        pg.fill('#fr-q', '蕃茄'); pg.locator('#fr-sug button').first.click()
        ok(pg.locator('#fr-chips li').count() == 2, f'{label}: 番茄＋雞蛋應有 2 個食材')
        ok('6 道' in sec(pg, 0).locator('h2').inner_text() and '13 道' in sec(pg, 1).locator('h2').inner_text() and '9 道' in sec(pg, 2).locator('h2').inner_text(),
           f'{label}: 三區標題數量應為 6／13／9 道：{[sec(pg, k).locator("h2").inner_text() for k in range(3)]}')
        for slug, txt in SPOT1.items():
            ok(dish_li(pg, slug).count() == 1 and sec(pg, 1).locator(f'.fr-dish:has(a[href="recipes/{slug}.html"])').count() == 1, f'{label}: {slug} 應在「只差 1 樣」')
            ok(dish_li(pg, slug).locator('.fr-dish-m').inner_text() == txt, f'{label}: {slug} 缺的料應寫「{txt}」，實際 {dish_li(pg, slug).locator(".fr-dish-m").inner_text()!r}')
        for slug, txt in SPOT2.items():
            ok(sec(pg, 2).locator(f'.fr-dish:has(a[href="recipes/{slug}.html"])').count() == 1, f'{label}: {slug} 應在「只差 2 樣」')
            ok(dish_li(pg, slug).locator('.fr-dish-m').inner_text() == txt, f'{label}: {slug} 缺的料應寫「{txt}」，實際 {dish_li(pg, slug).locator(".fr-dish-m").inner_text()!r}')
        want = cli('match', json.dumps(['番茄', '雞蛋'], ensure_ascii=False))
        for k in (1, 2):
            ms = sec(pg, k).locator('.fr-dish').evaluate_all("els => els.map(e => [e.querySelector('.fr-dish-a').getAttribute('href').replace('recipes/', '').replace('.html', ''), (e.querySelector('.fr-dish-m') || {innerText: ''}).innerText])")
            ok(len(ms) > 0 and all(m[1].startswith('還差：') and len(m[1][3:].split('、')) == k for m in ms), f'{label}: 「只差 {k} 樣」每道菜都應剛好列出 {k} 樣缺的料')
            ok(all(dict(ms)[d['s']] == '還差：' + '、'.join(d['miss']) for d in want[k] if d['s'] in dict(ms)), f'{label}: 「只差 {k} 樣」畫面寫的缺料與演算結果不同')
        ok(sec(pg, 0).locator('.fr-dish-m').count() == 0, f'{label}: 「現在就能做」不該有缺料')
        # 清空
        pg.locator('#fr-clear').click()
        ok(pg.locator('#fr-chips li').count() == 0 and pg.locator('#fr-out .fr-sec').count() == 0 and '還沒加入食材' in pg.locator('#fr-haveempty').inner_text() and '#i=' not in pg.url, f'{label}: 清空後應回到空狀態')
        ok(pg.locator('#fr-quick button[aria-pressed="true"]').count() == 0, f'{label}: 清空後常用食材不該還是選取狀態')
        ok(not errs, f'{label}: 有錯誤訊息 {errs[:2]}')
        ctx.close()
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, java_script_enabled=False, locale='zh-TW'); pg = ctx.new_page()
    pg.goto(URL); pg.wait_for_load_state('load')
    ok(not pg.locator('#fr-app').is_visible() and '互動功能' in pg.locator('main').inner_text(), '沒有互動功能時要顯示說明')
    ctx.close()
    for label, vw, vh in (('桌機 1280', 1280, 900), ('手機 390', 390, 844)):
        ctx = b.new_context(viewport={'width': vw, 'height': vh}, locale='zh-TW'); pg = ctx.new_page()
        for other in ('index.html', 'seasonings.html', 'conversions.html', 'new.html', 'cuisine-report.html', 'recipes/sanbei_ji.html', 'fridge.html'):
            pg.goto((DOCS / other).resolve().as_uri())
            ln = pg.locator('header.top a.top-conv', has_text='冰箱找菜')
            ok(ln.count() == 1, f'{label}: {other} 導覽列「冰箱找菜」應有 1 個，實際 {ln.count()}')
            if other == 'index.html': ok(pg.locator('header.top a.top-conv').count() == 7, f'{label}: 首頁導覽按鈕應為 7 個（含一週菜單、買菜清單、冰箱找菜）')
            hh = pg.evaluate("document.querySelector('header.top').getBoundingClientRect().height")
            ok(hh <= (114 if vw == 390 else 70) + 1, f'{label}: {other} 導覽列變高了（{hh}px）')
            if other != 'fridge.html':
                ln.first.click(); pg.wait_for_load_state('load'); ok(pg.url.endswith('fridge.html'), f'{label}: 從 {other} 點「冰箱找菜」沒進頁面')
        ctx.close()
    b.close()

print(f'檢查 {checked} 項，失敗 {len(fails)} 項')
sys.exit(1 if fails else 0)
