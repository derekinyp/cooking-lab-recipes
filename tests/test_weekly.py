#!/usr/bin/env python3
"""一週菜單頁（F5）驗收：
 A 資料：可排的菜用另一套寫法（直接讀食譜與規則檔）重算，與頁面逐道相同；辣麻（標記與食材雙重判斷）、工具、禁用食材、
   主料家族、湯與菜的分法、每一項的流程拆解（備料＋鍋具各段，總和等於食譜總時間）；手動抽查；辣度標記與食材不一致的假菜會被擋。
 B 排菜規則（Node 跑 weekly.js，Python 用獨立寫法逐週驗證）：1500 個隨機的一週，每一週都要：
   (1) 辣麻：每一道都不是「辣」、食材裡沒有不可省略的辣麻（用食譜原文判斷，不看頁面的過濾結果）；
   (2) 平日每一項 ≤20 分鐘、整晚動手 ≤30 分鐘（參雞湯平日不排）；週末每道 ≤120 分鐘、整晚動手 ≤120 分鐘、最早 16:30 開始；
       醃、泡、靜置這類等待另列、不算動手；
   (3) 同一主料家族不連兩天（也不在同一天）、一週不重複；
   (4) 平日每晚兩道菜＋一道湯；流程要排得進鍋子和爐子：同一時間最多 2 個爐上的鍋、各鍋具一次一件事、一個人不分身、
       電鍋煮飯時不能同時煮別的、不能有兩項都用炒鍋——流程由 JS 排出，這裡獨立驗證它的每一格。
   再加：同一個 seed 排出同一週、換一項後整週仍合規、偏好（愛吃的菜、週末長時間、快湯）真的有效、可排的一晚夠不夠多樣。
   一晚的判斷另用假資料測：兩個炒鍋菜、超過 30 分鐘、電鍋被飯占住、單爐。網址還原：不合規的網址一律不收。
   一晚兩道菜一道湯、週末要不要長菜都可以只改規則檔一行（用改過的設定重新排 500 週驗證）。
 C 真的點擊（桌機 1280、手機 390）：重排、換一道、流程展開、網址還原、加入買菜清單（點過去買菜頁真的出現這些菜）、
   導覽 7 顆按鈕 70／114px、按鈕 ≥44px、沒有橫向捲動、沒有 JavaScript 的提示。
用法：先 python3 site/build_site.py，再 python3 tests/test_weekly.py。結束代碼 0 通過、1 失敗。"""
import copy, json, os, re, subprocess, sys, functools, random
sys.stdout.reconfigure(line_buffering=True)
print = functools.partial(print, flush=True)
from pathlib import Path
import yaml
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
DOCS = ROOT / 'build' / 'static-site'
CHROME = os.environ.get('CHROME_BIN') or '/usr/bin/google-chrome'
sys.path.insert(0, str(ROOT / 'site'))
import build_site as B
import weekly as W

fails = []; checked = 0
def ok(c, msg):
    global checked
    checked += 1
    if not c:
        fails.append(msg); print('  失敗:', msg)

html = (DOCS / 'week-menu.html').read_text(encoding='utf-8')
blob = re.search(r'<script type="application/json" id="week-data">(.*?)</script>', html, re.S).group(1).replace('<\\/', '</')
data = json.loads(blob)
DATAFILE = Path('/tmp/zd_week_data_test.json'); DATAFILE.write_text(blob, encoding='utf-8')
CLI = str(ROOT / 'tests/weekly_cli.js')
def cli(cmd, arg, over=None, datafile=DATAFILE):
    a = ['node', CLI, str(datafile), cmd, arg] + ([json.dumps(over)] if over else [])
    out = subprocess.run(a, capture_output=True, text=True)
    assert out.returncode == 0, out.stderr
    return json.loads(out.stdout)

# ---------- 另一套寫法：直接讀食譜與規則檔 ----------
R = yaml.safe_load((ROOT / 'vocab/weekly_menu_rules.yaml').read_text(encoding='utf-8'))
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
def cons(i):
    raw = i.get('concept'); raw = raw if isinstance(raw, list) else [raw]
    return {canon(c) for c in raw if isinstance(c, str)}
def is_skipped(c):
    it = item.get(c)
    return bool(it) and (bool(it.get('staple')) or mode[it['category']] != '列量')
def o_mode(m): return (m['ov'].get('spice') or {}).get('mode', 'none')
def o_total(m): return int((m['d'].get('notes') or {}).get('total_min'))
SPICY = {canon(c) for c in R['spicy_concepts']}; NUMB = {canon(c) for c in R['numbing_concepts']}
DEFN = {canon(c) for c in R['defining_heat_concepts']}

def o_has_hard_heat(m):
    """食材表有「不可省略」的辣或麻食材（用詞表代號；沒有代號的看標籤字）"""
    for i in m['flat']['ings']:
        if i.get('optional'): continue
        cs = cons(i)
        if cs & (SPICY | NUMB): return True
        lab = i.get('label') or ''
        if not (cs & (SPICY | NUMB)) and not re.search(r'甜不辣|不辣|胡椒|梅林辣醬油|辣根|不加辣', lab) and re.search(r'辣椒|辣油|辣醬|(?<!豌)豆瓣|朝天椒|剁椒|泡椒|辣粉|辣味|辣|花椒|麻椒|藤椒', lab):
            return True
    return False
def o_by_nature(m):
    if any(t in m['name'] for t in R['spicy_name_terms']): return True
    return o_mode(m) == 'addon' and any(i.get('optional') and (cons(i) & DEFN) for i in m['flat']['ings'])
def o_tools(m):
    out = set()
    for a in m['flat']['actions']:
        t = a.get('tool')
        for x in (t if isinstance(t, list) else [t]):
            if x: out.add(x)
    return out
def o_eligible(m):
    if o_mode(m) == 'separate': return False
    if o_has_hard_heat(m): return False
    if o_by_nature(m): return False
    if any(t in m['name'] + ''.join(i.get('label') or '' for i in m['flat']['ings']) for t in R['forbidden_name_terms']): return False
    if o_tools(m) - set(R['allowed_tools']): return False
    return o_total(m) <= R['weekend_max_min']
def o_soup(m): return m['slug'] not in R['soup_exclude_slugs'] and any(t in m['name'] for t in R['soup_name_terms'])

GM = {}
for g in fg['groups']:
    for x in list(g['members']) + list(g['generic']): GM[canon(x)] = g['name']
def zh(c): return re.sub(r'[（(][^）)]*[）)]', '', B.VZH.get(c, '')).strip() or B.VZH.get(c, c)
def o_fams(m):
    out = set()
    for i in m['flat']['ings']:
        if i.get('role') != '主料' or i.get('optional'): continue
        cs = {c for c in cons(i) if not is_skipped(c)}
        for c in cs: out.add(GM.get(c) or zh(c))
    return out

# ---------- A 資料 ----------
print('== A 資料')
exp = {s for s, m in models.items() if o_eligible(m)}
got = {d['s'] for d in data['dishes']}
ok(got == exp, f'可排的菜和獨立重算不同：多 {sorted(got - exp)[:3]}、缺 {sorted(exp - got)[:3]}')
print(f'  386 道裡可排 {len(got)} 道（平日 ≤20 分鐘：{sum(1 for d in data["dishes"] if d["t"] <= 20)}；湯 {sum(1 for d in data["dishes"] if d["k"] == "s")}）')
rows = {d['s']: d for d in data['dishes']}
fam_names = data['fam']
badf = badk = badp = 0
EQN = {'tool/wok': 0, 'tool/frying_pan': 1, 'tool/stock_pot': 2, 'tool/pot': 2, 'tool/saucepan': 2, 'tool/heavy_pot': 2, 'tool/electric_cooker': 3}
for s, d in rows.items():
    m = models[s]
    if {fam_names[i] for i in d['f']} != o_fams(m): badf += 1; print('  家族不同', s)
    if (d['k'] == 's') != o_soup(m): badk += 1; print('  湯菜分類不同', s)
    if d['t'] != o_total(m): badp += 1; print('  總時間不同', s)
    seq = []
    for a in m['flat']['actions']:
        t = a.get('tool')
        e = next((EQN[x] for x in (t if isinstance(t, list) else [t]) if x in EQN), None)
        if e is not None and (not seq or seq[-1] != e): seq.append(e)
    gs = [g[0] for g in d['g']]
    if gs != seq or d['p'] < 0 or any(g[1] < 1 for g in d['g']) or d['p'] + d['wb'] + d['wa'] + sum(g[1] for g in d['g']) != d['t']:
        badp += 1; print('  流程拆解不對', s, d['p'], d['g'], d['t'], seq)
def o_profile(m):
    """獨立重算流程拆解：逐步看工具與時間；同一鍋具連續幾步合成一段，沒寫時間的步驟算 0（全都沒寫才未知）；未知的段用中位數，全未知用總時間一半平分。"""
    T = o_total(m); segs = []
    for a in m['flat']['actions']:
        t = a.get('tool'); t = t if isinstance(t, list) else [t]
        e = next((EQN[x] for x in t if x in EQN), None)
        if e is None: continue
        du = (a.get('params') or {}).get('duration')
        sec = None if not du or du.get('min_s') is None else (du['min_s'] + (du['max_s'] if du.get('max_s') is not None else du['min_s'])) / 2 / 60
        if segs and segs[-1][0] == e: segs[-1][1] = None if (segs[-1][1] is None and sec is None) else (segs[-1][1] or 0) + (sec or 0)
        else: segs.append([e, sec])
    if not segs: return T, []
    known = sorted(x for _, x in segs if x is not None)
    mins = [x if x is not None else known[len(known) // 2] for _, x in segs] if known else [R['heat_fallback_share'] * T / len(segs)] * len(segs)
    mins = [max(1, int(round(x))) for x in mins]
    while sum(mins) > T and max(mins) > 1: mins[mins.index(max(mins))] -= 1
    return max(0, T - sum(mins)), [[segs[k][0], mins[k]] for k in range(len(segs))]
WAITS = yaml.safe_load((ROOT / 'vocab/weekly_prep_wait.yaml').read_text(encoding='utf-8'))['dishes']
badprof = badec = 0
for s_, d in rows.items():
    pp, gg = o_profile(models[s_])
    e_ = WAITS.get(s_) or {}
    wb_, wa_ = int(e_.get('before_min') or 0), int(e_.get('after_min') or 0)
    if d['p'] + d['wb'] + d['wa'] != pp or d['wb'] != wb_ or d['wa'] != wa_ or d['g'] != gg or d['wbl'] != (e_.get('before_label') or '' if wb_ else '') or d['wal'] != (e_.get('after_label') or '' if wa_ else ''):
        badprof += 1; print('  流程分鐘和獨立重算不同', s_, d['p'], d['wb'], d['wa'], d['g'], pp, gg)
    ec_exp = int(o_soup(models[s_]) and bool(gg) and all(e == 3 for e, _ in gg))
    rc_exp = int(o_soup(models[s_]) and any(e == 3 for e, _ in gg))
    if d['ec'] != ec_exp or d['rc'] != rc_exp: badec += 1; print('  電鍋湯標記不對', s_, d['ec'], d['rc'], ec_exp, rc_exp)
ok(badprof == 0, f'{badprof} 道菜的流程分鐘和獨立重算不同')
ok(badec == 0, f'{badec} 道湯的「全程電鍋／有用電鍋」標記和逐步檢查不同')
# 每一道湯逐步看工具：只有每一步（有鍋具的步驟）都是電鍋，才能提早下鍋；清湯越雞有湯鍋段、法式洋蔥湯有炒鍋與湯鍋段，都不行
ok(rows['qing_tang_yue_ji']['ec'] == 0 and rows['qing_tang_yue_ji']['rc'] == 1, '清湯越雞有湯鍋燉煮，不能提早下電鍋')
ok(rows['fa_shi_yang_cong_tang']['ec'] == 0, '法式洋蔥湯有炒鍋、湯鍋段，不能提早下電鍋')
ok(rows['shen_ji_tang']['ec'] == 1 and rows['shen_ji_tang']['g'] == [[3, 60]] and rows['shen_ji_tang']['p'] + rows['shen_ji_tang']['wb'] + rows['shen_ji_tang']['wa'] == 15, '參雞湯：備料 15 分鐘、電鍋 60 分鐘（來源「保溫約一小時」）')
ok(badf == 0, f'{badf} 道菜的主料家族和獨立重算不同')
ok(badk == 0, f'{badk} 道菜的湯／菜分類不同')
ok(badp == 0, f'{badp} 道菜的流程拆解不對（總和要等於總時間、鍋具順序要等於步驟）')
# 手動抽查（照食譜原文與辣度說明手查）
IN = ['eggs_benedict', 'pasta_bianca', 'yanduxian', 'ganbian_sijidou', 'chaye_dan', 'yumi_dandan', 'wei_zeng_tang', 'bai_zhuo_xia', 'pidan_doufu']
OUT = {'hongshao_niurou_mian': '辣度改為「辣」（豆瓣醬省不掉）',        'la_zi_ji': '本來就是辣的菜', 'ma_la_zai_ji': '麻辣', 'dan_dan_mian': '擔擔麵', 'ma_po_doufu': '辣度標記是辣', 'spaghetti_aglio_olio': '菜名帶辣',
       'steak_au_poivre': '用擂缽', 'fan_qie_hong_jiang_yi_da_li_mian': '番茄紅醬麵本來就能排？', 'xiong_ya_li_la_jiao_dun_ji': '菜名帶辣（保守不排）'}
for s in IN: ok(s in rows, f'{s} 應該可以排')
for s, why in OUT.items():
    if s in models and s != 'fan_qie_hong_jiang_yi_da_li_mian': ok(s not in rows, f'{s} 不該排（{why}）')
# 假菜：辣度標記寫不辣，食材卻有不可省略的辣椒／豆瓣醬／花椒，要被擋掉
V = W.Vocab()
for fake_mode in ('none', 'addon'):
    fm = copy.deepcopy(models['hongshao_niurou_mian']); fm['ov']['spice'] = {'mode': fake_mode}
    ok('spice_conflict' in W.ineligible_reasons(fm, V, R, B._concepts), f'標記「{fake_mode}」但有不可省略的豆瓣醬，應被擋（spice_conflict）')
fm = copy.deepcopy(models['hongshao_niurou_mian']); fm['ov']['spice'] = {'mode': 'separate'}
ok('spice_separate' in W.ineligible_reasons(fm, V, R, B._concepts), '標記「辣」應被擋')
fm = copy.deepcopy(models['sanbei_ji']); fm['flat']['ings'] = fm['flat']['ings'] + [{'label': '花椒粒', 'concept': 'ing/sichuan_pepper', 'role': '調料', 'optional': False}]
ok('spice_conflict' in W.ineligible_reasons(fm, V, R, B._concepts), '多了不可省略的花椒，應被擋')
fm = copy.deepcopy(models['sanbei_ji']); fm['flat']['ings'] = fm['flat']['ings'] + [{'label': '花椒粒', 'concept': 'ing/sichuan_pepper', 'role': '調料', 'optional': True}]
ok('spice_conflict' not in W.ineligible_reasons(fm, V, R, B._concepts), '花椒標為可省略就不算衝突')
fm = copy.deepcopy(models['sanbei_ji']); fm['name'] = '田雞三杯'
ok('forbidden' in W.ineligible_reasons(fm, V, R, B._concepts), '田雞要被擋')
fm = copy.deepcopy(models['sanbei_ji']); fm['flat']['actions'] = fm['flat']['actions'] + [{'tool': 'tool/oven', 'technique': 'tech/bake'}]
ok(any(x.startswith('tool:') for x in W.ineligible_reasons(fm, V, R, B._concepts)), '用到烤箱要被擋')
ok(set(R['allowed_tools']).isdisjoint({'tool/oven', 'tool/steamer', 'tool/thermometer', 'tool/scale'}), '規則檔不該允許烤箱、蒸籠、溫度計、電子秤')
ok(R['weeknight_dishes'] == 2 and R['weeknight_soups'] == 1 and R['weekend_prefer_long'] is True, '預設應是平日 2 菜 1 湯、週末偏好長菜')
ok(data['cfg']['slots'][0] == ['d', 'd', 's'] and data['cfg']['slots'][5] == ['d', 'd', 's'] and data['cfg']['slots'][6] == ['d', 'd', 's'], '每天的菜數不對（平日、週末都是兩菜一湯）')
ok(data['cfg']['wdMax'] == 20 and data['cfg']['nightMax'] == 30 and data['cfg']['burners'] == 2, '時間或爐數設定不對')
ok(all(d['t'] <= 120 for d in data['dishes']), '有菜超過週末上限')

# ---------- B 規則（很多週）----------
print('== B 排菜規則')
N = int(os.environ.get('ZD_WEEKS', '1500'))   # 預設 1500 週；開發時可用環境變數縮小
weeks = cli('plan', str(N))
ok(len(weeks) == N and all(w['days'] for w in weeks), '有排不出來的週')
FAM = {s: o_fams(models[s]) for s in rows}
ATT_EQ = {0, 1}
COOK_EQ = {'tool/wok': 0, 'tool/frying_pan': 1, 'tool/stock_pot': 2, 'tool/pot': 2, 'tool/saucepan': 2, 'tool/heavy_pot': 2, 'tool/electric_cooker': 3}
def o_item_min(s, weekend):
    """獨立算「這一項算幾分鐘」：週末看食譜總時間；平日只有「全程在電鍋、備料加下鍋 ≤10 分鐘」的電鍋湯（可提早下）只算動手時間，其他一律算食譜總時間。"""
    d = rows[s]
    if weekend or not (d['k'] == 's' and d.get('ec') and data['cfg'].get('early') and o_hands_of(s) <= R['early_cooker_hands_max_min']): return o_total(models[s])
    return o_hands_of(s)

def verify_night(slugs, tasks, total, cfg=None, tag=''):
    """獨立驗證流程：每一格都核對。回傳違規清單。"""
    bad = []
    cfg = cfg or data['cfg']
    items = {s: rows[s] for s in slugs}
    # 每項的格子要和該項的資料相符
    for s, d in items.items():
        mine = sorted([t for t in tasks if t['item'] == s], key=lambda t: t['start'])
        exp_chain = ([('prep', -1, d['p'])] if d['p'] > 0 else []) + ([('wait', -1, d['wb'])] if d['wb'] > 0 else []) + [('heat', g[0], g[1]) for g in d['g']] + ([('wait', -1, d['wa'])] if d['wa'] > 0 else [])
        if [(t['kind'], t['eq'], t['end'] - t['start']) for t in mine] != exp_chain: bad.append(f'{tag}{s}: 格子和資料不同')
        labs = [t.get('lab') for t in mine if t['kind'] == 'wait']
        exp_labs = ([d['wbl']] if d['wb'] > 0 else []) + ([d['wal']] if d['wa'] > 0 else [])
        if labs != exp_labs: bad.append(f'{tag}{s}: 等待的名稱不對 {labs} {exp_labs}')
        for a, b in zip(mine, mine[1:]):
            if b['start'] < a['end']: bad.append(f'{tag}{s}: 步驟順序亂')
        if mine and mine[0]['start'] < 0 and not (items[s].get('ec') and cfg.get('early')): bad.append(f'{tag}{s}: 不是全程電鍋的湯，卻提早開始')
    rice = [t for t in tasks if t['item'] == 'rice']
    if cfg['rice'] == 'cooker':
        if len(rice) != 1 or rice[0]['end'] - rice[0]['start'] != cfg['riceMin'] or rice[0]['eq'] != 3: bad.append(f'{tag}煮飯那格不對')
    elif rice: bad.append(f'{tag}飯已煮好卻還有煮飯格')
    if {t['item'] for t in tasks} - set(slugs) - {'rice'}: bad.append(f'{tag}多出不認識的項目')
    # 時間點逐分鐘核對資源
    end = max([t['end'] for t in tasks] or [0])
    if end != total: bad.append(f'{tag}總時間 {total} 不等於最後一格結束 {end}')
    beg = min([t['start'] for t in tasks] or [0])
    for x in range(beg, end):
        act = [t for t in tasks if t['start'] <= x < t['end']]
        if sum(1 for t in act if t['burner']) > cfg['burners']: bad.append(f'{tag}第 {x} 分鐘爐上超過 {cfg["burners"]} 個鍋')
        eqs = [t['eq'] for t in act if t['eq'] >= 0]
        if len(eqs) != len(set(eqs)): bad.append(f'{tag}第 {x} 分鐘同一個鍋具做兩件事')
        if sum(1 for t in act if t['cook']) > 1: bad.append(f'{tag}第 {x} 分鐘你要同時顧兩件事')
    for t in tasks:
        if t['burner'] != (t['eq'] in (0, 1, 2)): bad.append(f'{tag}爐上標記不對')
        if t['cook'] != (t['kind'] == 'prep' or (t['kind'] == 'heat' and t['eq'] in cfg['attended'])): bad.append(f'{tag}要顧著的標記不對')
        if t['kind'] == 'wait' and (t['eq'] != -1 or t['burner'] or t['cook']): bad.append(f'{tag}等待不該占人、鍋或爐')
        if t['burner'] and t.get('lane') not in range(1, cfg['burners'] + 1): bad.append(f'{tag}沒有爐號')
    for lane in range(1, cfg['burners'] + 1):
        L = sorted([t for t in tasks if t.get('lane') == lane], key=lambda t: t['start'])
        for a, b in zip(L, L[1:]):
            if b['start'] < a['end']: bad.append(f'{tag}爐 {lane} 重疊')
    if cfg['oneWok'] and sum(1 for s in slugs if any(g[0] == 0 for g in rows[s]['g'])) > 1: bad.append(f'{tag}兩項都用炒鍋')
    return bad

def o_hands_of(s):
    d = rows[s]; att = data['cfg']['attended']
    return d['p'] + sum(x for e, x in d['g'] if e in att)

def clock_minus(hhmm, mins):
    h, m = [int(x) for x in str(hhmm).split(':')]
    t = (h * 60 + m - mins) % 1440
    return f'{t // 60:02d}:{t % 60:02d}'

def hm_min(hhmm): h, m = [int(x) for x in str(hhmm).split(':')]; return h * 60 + m

def verify_hands_and_rc(slugs, nt, day, tag='', cfg=None):
    """獨立核對：動手分鐘數、平日整晚 ≤30、電鍋湯只有一道、「開飯前幾分鐘先下電鍋」和鐘點與流程一致、
    只有全程電鍋的湯才提早（平日再加：動手 ≤10 分鐘）、平日第一步不早於最早開工時間、每晚的「從幾點開始」和流程一致。"""
    cfg = cfg or data['cfg']
    bad = []
    tasks = nt['tasks']
    hands = sum(t['end'] - t['start'] for t in tasks if t['kind'] == 'prep' or (t['kind'] == 'heat' and t['eq'] in cfg['attended']))   # 等待不算動手
    if nt.get('hands') != hands: bad.append(f'{tag}動手分鐘數 {nt.get("hands")} 不等於獨立計算 {hands}')
    if day < 5 and hands > 30: bad.append(f'{tag}平日動手 {hands} 分鐘超過 30')
    if day >= 5 and hands > R['weekend_night_hands_max_min']: bad.append(f'{tag}週末動手 {hands} 分鐘超過 {R["weekend_night_hands_max_min"]}')
    if day < 5 and any(s in R['weeknight_exclude_slugs'] for s in slugs): bad.append(f'{tag}平日排了不排的菜')
    rc = [s for s in slugs if rows[s].get('rc')]
    if len(rc) > 1: bad.append(f'{tag}一晚有 {len(rc)} 道電鍋湯')
    # 提早：只有全程電鍋的湯；平日動手還要 ≤ earlyHands
    for s in slugs:
        mine = [t for t in tasks if t['item'] == s]
        if mine and min(t['start'] for t in mine) < 0:
            if not rows[s].get('ec'): bad.append(f'{tag}{s} 不是全程電鍋，卻提早開始')
            if day < 5 and rows[s]['h'] > cfg['earlyHands']: bad.append(f'{tag}{s} 平日提早下鍋，動手 {rows[s]["h"]} 分鐘超過 {cfg["earlyHands"]}')
    if day < 5:
        for s in slugs:
            if rows[s]['k'] == 's' and not rows[s].get('ec') and rows[s]['t'] > 20: bad.append(f'{tag}{s} 平日有開火燉煮的湯超過 20 分鐘')
    # 整晚第一步與「從幾點開始」
    first = min([t['start'] for t in tasks] + [0])
    exp_start = clock_minus(cfg['dinner'], nt['total'] - first)
    if nt.get('startClock') != exp_start: bad.append(f'{tag}「從幾點開始」{nt.get("startClock")} 和流程算出的 {exp_start} 不同')
    if day < 5 and hm_min(cfg['dinner']) + (first - nt['total']) < hm_min(R['earliest_start']): bad.append(f'{tag}第一步 {exp_start} 早於最早開工 {R["earliest_start"]}')
    if day >= 5 and hm_min(cfg['dinner']) + (first - nt['total']) < hm_min(R['weekend_earliest_start']): bad.append(f'{tag}週末第一步 {exp_start} 早於最早開工 {R["weekend_earliest_start"]}')
    if rc:
        seg = [t for t in tasks if t['item'] == rc[0] and t['eq'] == 3]
        if not seg: bad.append(f'{tag}電鍋湯沒有電鍋那一格')
        else:
            before = nt['total'] - min(t['start'] for t in seg)
            info = nt.get('rc')
            if not info or info['before'] != before: bad.append(f'{tag}先下電鍋的時間不一致：頁面 {info} 獨立算 {before}')
            elif info['clock'] != clock_minus(cfg['dinner'], before): bad.append(f'{tag}鐘點不對 {info["clock"]}')
            if max(t['end'] for t in tasks if t['item'] == rc[0]) > nt['total']: bad.append(f'{tag}電鍋湯在開飯之後才完成')
    elif nt.get('rc'): bad.append(f'{tag}沒有電鍋湯卻有先下電鍋的說明')
    return bad

viol = {'heat': 0, 'time': 0, 'night': 0, 'family': 0, 'dup': 0, 'shape': 0, 'sched': 0}
nights_seen = 0; totals = []; we_hands = []; we_start = []; we_wait_nights = 0
use_dish = {}; use_soup = {}; wk_long = wk_all = 0; fav_hits = 0; soup_quick = soup_all = 0; staple_n = dish_n = 0
for w in weeks:
    days = w['days']; flat = [s for l in days for s in l]
    if len(days) != 7 or [len(l) for l in days] != [3] * 7: viol['shape'] += 1; continue
    if len(flat) != len(set(flat)): viol['dup'] += 1
    for di, l in enumerate(days):
        kinds = [rows[s]['k'] for s in l]
        if kinds != ['d', 'd', 's']: viol['shape'] += 1
        for s in l:
            m = models[s]
            if o_mode(m) == 'separate' or o_has_hard_heat(m): viol['heat'] += 1; print('  辣麻違規', s)   # 規則 1
            lim = 20 if di < 5 else 120
            if o_item_min(s, di >= 5) > lim: viol['time'] += 1; print('  時間違規', s)                                      # 規則 2
        if di > 0:
            for a in days[di - 1]:
                for b in l:
                    if FAM[a] & FAM[b]: viol['family'] += 1                                               # 規則 3
        for i, a in enumerate(l):
            for b in l[i + 1:]:
                if FAM[a] & FAM[b]: viol['family'] += 1
        # 規則 4：流程（平日與週末都驗；平日另有整晚動手 ≤30 分鐘）
        nt = w['nights'][di]; nights_seen += 1
        if di < 5: totals.append(nt['hands'])
        else:
            we_hands.append(nt['hands']); we_start.append(hm_min(nt['startClock']))
            if any(t['kind'] == 'wait' for t in nt['tasks']): we_wait_nights += 1
            if nt['hands'] > 120 or hm_min(nt['startClock']) < hm_min('16:30'): viol['sched'] += 1
        b = verify_night(l, nt['tasks'], nt['total'], tag=f'seed{w["seed"]} 第{di + 1}天 ')
        b += verify_hands_and_rc(l, nt, di, tag=f'seed{w["seed"]} 第{di + 1}天 ')
        if b: viol['sched'] += len(b); print('  ', b[:3])
    for di, l in enumerate(days):
        for s in l:
            d = rows[s]
            if di < 5 and d['k'] == 'd': use_dish[s] = use_dish.get(s, 0) + 1; dish_n += 1; staple_n += d['st']
            if di < 5 and d['k'] == 's': use_soup[s] = use_soup.get(s, 0) + 1; soup_all += 1; soup_quick += d['q']
            if di >= 5 and d['k'] == 'd': wk_all += 1; wk_long += d['t'] > 20
            fav_hits += d['fav']
ok(all('shen_ji_tang' not in l for w in weeks for l in w['days'][:5]), '參雞湯平日不排：1500 週裡卻排進了平日')
ok(we_hands and max(we_hands) <= 120 and min(we_start) >= hm_min('16:30'), f'週末動手最多 {max(we_hands)}、最早 {min(we_start)}')
ok(we_wait_nights > 0, '1500 週的週末從沒排到有「等待」的一晚')
_q = sorted(we_hands); print(f'  週末 {len(we_hands)} 晚：動手分鐘 最少 {_q[0]}、中位 {_q[len(_q)//2]}、90% {_q[int(len(_q)*.9)]}、最多 {_q[-1]}；最早開始 {min(we_start)//60:02d}:{min(we_start)%60:02d}；有等待的 {we_wait_nights} 晚')
ok(viol['heat'] == 0, f'規則 1 辣麻違規 {viol["heat"]} 次（{N} 週）')
ok(viol['time'] == 0, f'規則 2 單項時間違規 {viol["time"]} 次')
ok(viol['night'] == 0, f'規則 2 整晚超過 30 分鐘 {viol["night"]} 次')
ok(viol['family'] == 0, f'規則 3 連兩天（或同一天）同主料 {viol["family"]} 次')
ok(viol['dup'] == 0 and viol['shape'] == 0, f'一週重複 {viol["dup"]}、形狀不對 {viol["shape"]}')
ok(viol['sched'] == 0, f'規則 4 流程驗證違規 {viol["sched"]} 格')
print(f'  {N} 週、{nights_seen} 個平日晚上全數驗證；一晚預估 {min(totals)}–{max(totals)} 分鐘（平均 {sum(totals) / len(totals):.1f}）')
ok(max(totals) <= 30, '有一晚超過 30 分鐘')
print(f'  平日用到的菜 {len(use_dish)} 道、湯 {len(use_soup)} 道；最常出現的菜 {max(use_dish.values())} 次、湯 {max(use_soup.values())} 次（共 {N * 5} 個晚上）')
nweekdish = sum(1 for d in data['dishes'] if d['k'] == 'd' and d['t'] <= 20); nsoup = sum(1 for d in data['dishes'] if d['k'] == 's' and d['t'] <= 20)
top = sorted(use_dish.items(), key=lambda kv: -kv[1])[:5]; print('  最常排到的菜：' + '、'.join(f'{rows[k]["n"]} {v}' for k, v in top))
print('  最常排到的湯：' + '、'.join(f'{rows[k]["n"]} {v}' for k, v in sorted(use_soup.items(), key=lambda kv: -kv[1])[:4]))
ok(len(use_dish) >= 0.7 * nweekdish, f'平日的菜太單調：只用到 {len(use_dish)}／{nweekdish} 道')
ok(len(use_soup) >= nsoup - 2, f'平日的湯太單調：只用到 {len(use_soup)}／{nsoup} 道')
uniq = len({json.dumps(w['days']) for w in weeks}); ok(uniq >= N * 0.99, f'{N} 個 seed 只排出 {uniq} 種一週')
# 決定性
again = cli('plan', '40')
ok(all(a['days'] == b['days'] for a, b in zip(again, weeks[:40])), '同一個 seed 排出的一週不一樣')
# 偏好
print(f'  偏好：愛吃的菜出現 {fav_hits} 次；週末超過 20 分鐘的菜 {wk_long}／{wk_all}；快湯或電鍋湯 {soup_quick}／{soup_all}；平日飯麵類的菜 {staple_n}／{dish_n}')
ok(fav_hits > 0, '愛吃的菜從沒被排到')
flat_off = cli('plan', '500', {'preferLong': False})
off_long = sum(1 for w in flat_off for s in (w['days'][5] + w['days'][6]) if rows[s]['k'] == 'd' and rows[s]['t'] > 20) / sum(1 for w in flat_off for s in (w['days'][5] + w['days'][6]) if rows[s]['k'] == 'd')
on_long = wk_long / wk_all
print(f'  週末偏好長菜：開 {on_long:.2f}、關 {off_long:.2f}')
ok(on_long > off_long + 0.1, '週末偏好長菜的開關沒有作用')
ok(wk_long > 0, '週末從沒排到超過 20 分鐘的菜')
# 一晚的可排組合夠不夠多樣（嚴格解讀）
share = lambda a, b: bool(FAM[a] & FAM[b])
dishes20 = [s for s, d in rows.items() if d['k'] == 'd' and d['t'] <= 20]; soups20 = [s for s, d in rows.items() if d['k'] == 's' and d['t'] <= 20]
print(f'  平日可排：菜 {len(dishes20)} 道、湯 {len(soups20)} 道')

# ---------- 換一項 ----------
print('== 換一項')
sw = cli('swap', '600')
n_null = sum(1 for x in sw if x['to'] is None)
bad_sw = 0
for x in sw:
    if x['to'] is None: continue
    newp = [list(l) for l in x['plan']]
    ok(x['to'] != newp[x['day']][x['slot']], '換一道換出同一道')
    newp[x['day']][x['slot']] = x['to']
    flat = [s for l in newp for s in l]
    kinds = [rows[s]['k'] for s in newp[x['day']]]
    if len(set(flat)) != len(flat) or kinds != ['d', 'd', 's']: bad_sw += 1; continue
    for di, l in enumerate(newp):
        for s in l:
            if o_mode(models[s]) == 'separate' or o_has_hard_heat(models[s]) or o_item_min(s, di >= 5) > (20 if di < 5 else 120): bad_sw += 1
        if di and any(FAM[a] & FAM[b] for a in newp[di - 1] for b in l): bad_sw += 1
        if any(FAM[a] & FAM[b] for i, a in enumerate(l) for b in l[i + 1:]): bad_sw += 1
    if x['day'] < 5:
        r = cli('night', json.dumps(newp[x['day']]))
        if not r['ok'] or verify_night(newp[x['day']], r['tasks'], r['total']): bad_sw += 1
ok(bad_sw == 0, f'換一項後有 {bad_sw} 處違規')
print(f'  {len(sw)} 次換菜；沒有別的選擇 {n_null} 次')
ok(n_null < len(sw) * 0.5, f'換一項太常「沒得換」：{n_null}／{len(sw)}')

# ---------- 一晚的判斷（假資料）----------
print('== 一晚的判斷')
def night(slugs, over=None): return cli('night', json.dumps(slugs), over)
wok = [s for s in dishes20 if any(g[0] == 0 for g in rows[s]['g'])]
a, b = None, None
for x in wok:
    for y in wok:
        if x < y and not share(x, y): a, b = x, y; break
    if a: break
r = night([a, b, 'yumi_dandan']); ok(not r['ok'] and r['why'] == 'two_wok', f'兩個炒鍋菜應被擋（two_wok），實際 {r["why"]}')
r = night([a, b, 'yumi_dandan'], {'oneWok': False}); ok(r['why'] != 'two_wok', '關掉「一晚一炒鍋」後不該再因炒鍋被擋')
if r['total'] is not None: ok(not verify_night([a, b, 'yumi_dandan'], r['tasks'], r['total'], {**data['cfg'], 'oneWok': False}), '兩個炒鍋菜依序用炒鍋：流程驗證不過')
for s in ('bai_zhuo_xia', 'pidan_doufu', 'yumi_dandan'): ok(s in rows, s)
r = night(['bai_zhuo_xia', 'pidan_doufu', 'yumi_dandan']); ok(r['ok'] and r['total'] <= 30 and not verify_night(['bai_zhuo_xia', 'pidan_doufu', 'yumi_dandan'], r['tasks'], r['total']), '白灼蝦、皮蛋豆腐、玉米蛋花湯應可排')
r = night(['bai_zhuo_xia', 'pidan_doufu', 'yumi_dandan'], {'nightMax': 15}); ok(not r['ok'] and r['why'] == 'too_long', f'動手時間上限 15 分鐘應排不進（too_long），實際 {r["why"]}')
r = night(['bai_zhuo_xia', 'pidan_doufu', 'yumi_dandan'], {'rice': 'ready'}); ok(r['ok'] and r['total'] < 25 + 1 and not any(t['item'] == 'rice' for t in r['tasks']), '飯已煮好：不該有煮飯格')
r1 = night(['bai_zhuo_xia', 'pidan_doufu', 'yumi_dandan'], {'burners': 1, 'rice': 'ready'}); r2 = night(['bai_zhuo_xia', 'pidan_doufu', 'yumi_dandan'], {'burners': 2, 'rice': 'ready'})
ok(r1['total'] >= r2['total'], '單爐不該比雙爐快')
ok(not verify_night(['bai_zhuo_xia', 'pidan_doufu', 'yumi_dandan'], r1['tasks'], r1['total'], {**data['cfg'], 'burners': 1, 'rice': 'ready'}), '單爐流程驗證不過')
# 電鍋被飯占住：電鍋菜（瓜仔肉）要等飯，整晚超過 30
r = night(['guazai_rou', 'pidan_doufu', 'yumi_dandan']) if 'guazai_rou' in rows else None
if r: ok(r['hands'] is not None and r['hands'] <= 30, f'飯事先煮好時（預設）電鍋菜可以排，動手 {r["hands"]} 分鐘')
if r:
    rc = night(['guazai_rou', 'pidan_doufu', 'yumi_dandan'], {'rice': 'cooker'})
    ok(any(t['item'] == 'rice' for t in rc['tasks']) and not verify_night(['guazai_rou', 'pidan_doufu', 'yumi_dandan'], rc['tasks'], rc['total'], {**data['cfg'], 'rice': 'cooker'}), '飯在電鍋煮時：流程裡有煮飯那格，電鍋不重疊')
if r:
    r = night(['guazai_rou', 'pidan_doufu', 'yumi_dandan'], {'rice': 'ready'}); ok(r['ok'] and not verify_night(['guazai_rou', 'pidan_doufu', 'yumi_dandan'], r['tasks'], r['total'], {**data['cfg'], 'rice': 'ready'}), '飯已煮好時電鍋菜可排')
# 你一個人：把每項備料拉長，整晚就排不進
heavy = copy.deepcopy(data); 
for s in ('bai_zhuo_xia', 'pidan_doufu', 'yumi_dandan'):
    for d in heavy['dishes']:
        if d['s'] == s: d['p'] += 8; d['h'] += 8
HF = Path('/tmp/zd_week_heavy.json'); HF.write_text(json.dumps(heavy), encoding='utf-8')
r = cli('night', json.dumps(['bai_zhuo_xia', 'pidan_doufu', 'yumi_dandan']), None, HF); ok(not r['ok'] and r['why'] == 'too_long', f'備料各加 8 分鐘（你一個人備不完）應 too_long，實際 {r["why"]}')
# 平日提早下電鍋的規則（假湯，逐項驗）：全程電鍋＋動手 ≤10 才能提早；有開火燉煮的湯平日照總時間；最早開工時間；開飯時間
def fake_soup(slug, t, p, g, rc, ec):
    att = data['cfg']['attended']
    return {'s': slug, 'n': slug, 't': t, 'f': [], 'r': '', 'fav': 0, 'k': 's', 'p': p, 'g': g, 'st': 0, 'q': 1 if rc else 0,
            'h': p + sum(x for e, x in g if e in att), 'rc': rc, 'ec': ec, 'wb': 0, 'wa': 0, 'wbl': '', 'wal': '', 'sv': 2}
FAKES = [fake_soup('fake_ec_ok', 70, 8, [[3, 62]], 1, 1), fake_soup('fake_ec_h15', 70, 15, [[3, 55]], 1, 1),
         fake_soup('fake_ec_150', 150, 8, [[3, 142]], 1, 1), fake_soup('fake_ec_151', 151, 8, [[3, 143]], 1, 1),
         fake_soup('fake_stove', 70, 10, [[2, 60]], 0, 0), fake_soup('fake_mixed', 75, 5, [[2, 40], [3, 30]], 1, 0)]
fk = copy.deepcopy(data); fk['dishes'] += FAKES
FKF = Path('/tmp/zd_week_fake.json'); FKF.write_text(json.dumps(fk), encoding='utf-8')
for f_ in FAKES: rows[f_['s']] = f_
def fnight(soup, day=0, over=None, partners=('bai_zhuo_xia', 'pidan_doufu')):
    o = dict(over or {}); o['__day'] = day
    return cli('night', json.dumps(list(partners) + [soup]), o, FKF)
CFG = data['cfg']
ok(CFG['dinner'] == '20:00' and CFG['earliest'] == '17:30' and CFG['earlyHands'] == 10, f'開飯 20:00、最早開工 17:30、提早下鍋動手 ≤10 的設定不對：{CFG["dinner"]} {CFG["earliest"]} {CFG["earlyHands"]}')
r = fnight('fake_ec_ok')
ok(r['ok'] and r['first'] < 0 and r['rc'] and r['hands'] <= 30, f'全程電鍋、動手 8 分鐘的湯，平日應能提早下鍋：{r["why"]} {r.get("first")}')
ok(not verify_night(['bai_zhuo_xia', 'pidan_doufu', 'fake_ec_ok'], r['tasks'], r['total']) and not verify_hands_and_rc(['bai_zhuo_xia', 'pidan_doufu', 'fake_ec_ok'], r, 0), '假電鍋湯的流程驗證不過')
ok(hm_min(r['startClock']) >= hm_min('17:30'), f'第一步 {r["startClock"]} 早於 17:30')
r = fnight('fake_ec_h15'); ok(not r['ok'] and r['why'] == 'item_too_long', f'動手 15 分鐘的電鍋湯，平日不能提早（要照總時間 70 分鐘算）：{r["why"]}')
r = fnight('fake_ec_h15', 5); ok(r['ok'] and r['first'] < 0, f'週末沒有動手 ≤10 的限制，全程電鍋的湯可提早：{r["why"]}')
r = fnight('fake_ec_150'); ok(r['ok'] and r['startClock'] == '17:30', f'電鍋湯從下鍋到上桌 150 分鐘：第一步剛好 17:30，應可排：{r["why"]} {r.get("startClock")}')
r = fnight('fake_ec_151'); ok(not r['ok'] and r['why'] == 'too_early', f'151 分鐘會早於 17:30，平日不能排（too_early）：{r["why"]} {r.get("startClock")}')
r = fnight('fake_ec_151', 5); ok(r['ok'], f'週末不設最早開工時間：{r["why"]}')
r = fnight('fake_ec_ok', 0, {'earliest': '19:00'}); ok(not r['ok'] and r['why'] == 'too_early', f'最早開工 19:00 時，70 分鐘的電鍋湯排不進（too_early）：{r["why"]}')
r = fnight('fake_ec_ok', 0, {'earliest': '18:30'}); ok(r['ok'], f'最早開工 18:30，70 分鐘（20:00 開飯→18:50）應可：{r["why"]}')
r = fnight('fake_ec_ok', 0, {'dinner': '18:00'}); ok(not r['ok'] and r['why'] == 'too_early', f'開飯改 18:00 → 第一步 16:50 早於 17:30（too_early）：{r["why"]}')
r = fnight('fake_ec_ok', 0, {'dinner': '19:00'}); ok(r['ok'] and hm_min(r['startClock']) >= hm_min('17:30') and r['rc']['clock'] == clock_minus('19:00', r['rc']['before']), f'開飯改 19:00，鐘點要跟著變：{r.get("startClock")} {r.get("rc")}')
r = fnight('fake_stove'); ok(not r['ok'] and r['why'] == 'item_too_long', f'平日有 60 分鐘湯鍋燉煮的湯不能排：{r["why"]}')
r = fnight('fake_stove', 5); ok(r['ok'] and min(t['start'] for t in r['tasks']) >= 0, '週末的湯鍋湯不提早（所有格子從 0 起）')
r = fnight('fake_mixed'); ok(not r['ok'] and r['why'] == 'item_too_long', f'有湯鍋段的電鍋湯，平日不能提早、也排不進：{r["why"]}')
r = fnight('fake_mixed', 5); ok(r['ok'] and min(t['start'] for t in r['tasks']) >= 0 and r['rc'] and r['rc']['before'] == r['total'] - min(t['start'] for t in r['tasks'] if t['item'] == 'fake_mixed' and t['eq'] == 3), '週末有湯鍋段的電鍋湯不提早，先下電鍋的時間要和流程一致')
r = cli('night', json.dumps(['bai_zhuo_xia', 'fake_ec_ok', 'shen_ji_tang']), {'__day': 5}, FKF); ok(not r['ok'] and r['why'] == 'two_cooker_soup', f'一晚兩道電鍋湯要擋：{r["why"]}')
r = cli('night', json.dumps(['guazai_rou', 'pidan_doufu', 'fake_ec_ok']), None, FKF)
ok(r['ok'] and not verify_night(['guazai_rou', 'pidan_doufu', 'fake_ec_ok'], r['tasks'], r['total']) and not verify_hands_and_rc(['guazai_rou', 'pidan_doufu', 'fake_ec_ok'], r, 0), f'電鍋菜（瓜仔肉）和電鍋湯同一晚，電鍋不能重疊：{r["why"]}')
# 用假湯排很多週：每一晚逐項驗
fw = cli('plan', '300', None, FKF)
n_early = n_bad = 0
for w in fw:
    for di, l in enumerate(w['days'] or []):
        nt = w['nights'][di]
        if any(s.startswith('fake_') for s in l) and di < 5 and any(t['start'] < 0 for t in nt['tasks']): n_early += 1
        bb = verify_night(l, nt['tasks'], nt['total']) + verify_hands_and_rc(l, nt, di)
        if bb: n_bad += 1; print('  ', bb[:2])
ok(n_bad == 0, f'用假電鍋湯排 300 週，有 {n_bad} 晚驗證不過')
ok(n_early > 0, '假電鍋湯在 300 週裡從沒在平日提早下鍋（排程沒用上這條路）')
ok(all(not w['bad'] for w in fw), '用假電鍋湯排出來的週，有的沒過 check')
for f_ in FAKES: rows.pop(f_['s'], None)
print(f'  假電鍋湯：300 週裡平日提早下鍋 {n_early} 晚，全部驗證通過')
# 規則檔鐘點驗證
for key, bad_v in (('dinner_time', '8pm'), ('earliest_start', '25:00'), ('earliest_start', '17:3'), ('earliest_start', '20:00'), ('earliest_start', '21:00'), ('weekend_earliest_start', '4pm'), ('weekend_earliest_start', '20:00'), ('weekend_earliest_start', '21:30')):
    rr = copy.deepcopy(R); rr[key] = bad_v; raised = False
    try: W.build_weekly_data(list(models.values()), lambda m: 'x', rules=rr, concepts_of=B._concepts)
    except ValueError: raised = True
    ok(raised, f'規則檔 {key}={bad_v!r} 應被擋（格式或要早於開飯）')
rules_text = (ROOT / 'vocab/weekly_menu_rules.yaml').read_text(encoding='utf-8')
ok(R['dinner_time'] == '20:00' and R['earliest_start'] == '17:30' and R['early_cooker_hands_max_min'] == 10 and R['weekend_night_hands_max_min'] == 120 and R['weekend_earliest_start'] == '16:30' and R['menu_servings'] == 2 and R['weeknight_exclude_slugs'] == ['shen_ji_tang'] and 'weekend_night_cap' not in R, '規則檔的開飯、最早開工、提早動手上限、週末動手上限與最早開工、人份、參雞湯平日不排不對')
ok(len(re.findall(r'振達 2026-12-09 確認', rules_text)) == 2, '規則檔的 dinner_time、earliest_start 要標「振達 2026-12-09 確認」')
RM = Path('/workspace/cooking-system/RULES.md')
if RM.exists():
    rt = RM.read_text(encoding='utf-8'); f5 = rt[rt.index('## F5 一週菜單'):]; f5 = f5[:f5.index('\n## ', 5)] if '\n## ' in f5[5:] else f5
    ok('20:00' in f5 and '17:30' in f5 and f5.count('2026-12-09 確認') >= 2 and '週末' in f5 and '16:30' in f5 and '120' in f5 and '參雞湯' in f5 and '等待' in f5 and '2 人份' in f5 and '酸辣湯' in f5 and '匈牙利辣椒燉雞' in f5, 'RULES.md 的 F5 段要寫 20:00、17:30（振達 2026-12-09 確認）、週末動手 ≤120 與最早 16:30、參雞湯平日不排、等待不算動手、換算 2 人份、酸辣湯與匈牙利辣椒燉雞維持排除')
# ---------- 等待時間對照檔 ----------
print('== 等待時間對照檔')
def strings_of(o):
    if isinstance(o, str): yield o
    elif isinstance(o, dict):
        for v in o.values(): yield from strings_of(v)
    elif isinstance(o, list):
        for v in o: yield from strings_of(v)
bad_w = 0
for slug, e in WAITS.items():
    if slug not in models: bad_w += 1; print('  對照檔有不存在的菜', slug); continue
    pp, _ = o_profile(models[slug])
    wt = e['before_min'] + e['after_min']
    f_ = next(ROOT.glob(f'recipes/{slug}.*.yaml'), None) or next(ROOT.glob(f'recipes/{slug}.yaml'))
    texts = list(strings_of(yaml.safe_load(f_.read_text(encoding='utf-8'))))
    if (e['prep_total_min'] != pp or wt != e['wait_min'] or e['hands_min'] != pp - wt or wt <= 0 or e['hands_min'] < min(10, pp)
            or (e['before_min'] > 0 and not e['before_label']) or (e['after_min'] > 0 and not e['after_label'])
            or not e.get('basis') or any(not any(b_['quote'] in t for t in texts) for b_ in e['basis'])):
        bad_w += 1; print('  對照檔項目有問題', slug)
ok(bad_w == 0, f'等待時間對照檔有 {bad_w} 項有問題（備料總分鐘、動手下限、名稱、依據原文要是食譜裡真有的字）')
ok(len(WAITS) >= 100 and sum(1 for sl in WAITS if sl in rows) >= 55, f'對照檔太少：{len(WAITS)} 道，可排 {sum(1 for sl in WAITS if sl in rows)} 道')
ok('basis' not in html and '補寫依據' not in html and '"quote"' not in html, '依據只留資料檔，一週菜單頁不該帶 basis')
ok((rows['xi_xi_li_qie_zi_dun_cai']['p'], rows['xi_xi_li_qie_zi_dun_cai']['wa'], rows['xi_xi_li_qie_zi_dun_cai']['wal']) == (21, 60, '冷藏'), '西西里茄子燉菜：動手備料 21 分鐘＋冷藏等待 60 分鐘')
ok((rows['ying_shi_zha_yu_shu_tiao']['p'], rows['ying_shi_zha_yu_shu_tiao']['wb'], rows['ying_shi_zha_yu_shu_tiao']['wbl']) == (19, 30, '靜置'), '英式炸魚薯條：動手備料 19 分鐘＋靜置 30 分鐘')
# 這兩道週末同一晚：等待要顯示成等待、不算人要顧
wn = night(['xi_xi_li_qie_zi_dun_cai', 'ying_shi_zha_yu_shu_tiao', 'bai_zhuo_xia'], {'__day': 5})
if wn['total'] is not None:
    ok(not verify_night(['xi_xi_li_qie_zi_dun_cai', 'ying_shi_zha_yu_shu_tiao', 'bai_zhuo_xia'], wn['tasks'], wn['total']) and not verify_hands_and_rc(['xi_xi_li_qie_zi_dun_cai', 'ying_shi_zha_yu_shu_tiao', 'bai_zhuo_xia'], wn, 5), '週末有等待的一晚：流程驗證不過')
    ok(sorted(t['lab'] for t in wn['tasks'] if t['kind'] == 'wait') == ['冷藏', '靜置'], f'等待格的名稱不對 {[t.get("lab") for t in wn["tasks"] if t["kind"] == "wait"]}')
    w_total = sum(t['end'] - t['start'] for t in wn['tasks'] if t['kind'] == 'wait')
    ok(w_total == 90 and wn['hands'] == sum(t['end'] - t['start'] for t in wn['tasks'] if t['cook']) and wn['hands'] < sum(t['end'] - t['start'] for t in wn['tasks']) - 89, f'等待不該算人要顧：等待 {w_total}、動手 {wn["hands"]}')
else: ok(False, '西西里茄子燉菜＋英式炸魚薯條＋白灼蝦 週末排不出來')
# 週末整晚上限與最早開工（可改規則檔數字；用覆寫驗證判斷真的在用）
wk_night = weeks[0]['days'][5]
ok(night(wk_night, {'__day': 5})['ok'] or night(wk_night, {'__day': 5})['why'] != 'too_long', '週末一晚應可排')
r = night(wk_night, {'__day': 5, 'weHands': 5}); ok(not r['ok'] and r['why'] == 'too_long', f'週末動手上限 5 分鐘應排不進（too_long），實際 {r["why"]}')
r = night(wk_night, {'__day': 5, 'weEarliest': '19:59'}); ok(not r['ok'] and r['why'] == 'too_early', f'週末最早 19:59 開工應排不進（too_early），實際 {r["why"]}')
r = night(wk_night, {'__day': 5, 'weHands': 100000, 'weEarliest': '00:00'}); ok(r['ok'], '週末不設限時應可排')
# 參雞湯平日不排（秘書 2026-12-09 決定），週末可以
r = night(['bai_zhuo_xia', 'pidan_doufu', 'shen_ji_tang'], {'__day': 0}); ok(not r['ok'] and r['why'] == 'weeknight_excluded', f'參雞湯平日應被擋，實際 {r["why"]}')
r = night(['bai_zhuo_xia', 'pidan_doufu', 'shen_ji_tang'], {'__day': 5}); ok(r['why'] != 'weeknight_excluded', '參雞湯週末不該因平日規則被擋')
ok(data['cfg']['wkExclude'] == ['shen_ji_tang'] and data['cfg']['weHands'] == 120 and data['cfg']['weEarliest'] == '16:30' and data['cfg']['servings'] == 2, '一週菜單資料裡的設定和規則檔不同')
# 網址還原：不合規的一律不收
good = weeks[0]['days']; enc = ','.join('+'.join(l) for l in good)
ok(cli('decode', enc) == {'days': good}, '合規的網址還原不回來')
ok(cli('decode', enc.replace(good[0][0], 'hongshao_niurou_mian', 1)) is None, '辣的菜（紅燒牛肉麵）的網址不該還原')
ok(cli('decode', enc.replace(good[0][0], 'eggs_benedict', 1)) is None, '班尼迪克蛋（辣椒粉不可省）的網址不該還原')
long_d = next(s for s, d in rows.items() if d['k'] == 'd' and d['t'] > 20)
ok(cli('decode', enc.replace(good[0][0], long_d, 1)) is None, '平日放超過 20 分鐘的菜，網址不該還原')
ok(cli('decode', enc.replace(good[0][2], good[0][0], 1)) is None, '菜放在湯的位置，網址不該還原')
ok(cli('decode', ','.join('+'.join(l) for l in good[:6])) is None, '少一天的網址不該還原')
ok(cli('decode', enc.replace(good[0][0], 'no_such_dish', 1)) is None, '不認識的菜，網址不該還原')
ok(cli('decode', '') is None, '空網址不該還原')
# 連兩天同主料
found = None
for s1 in rows:
    for s2 in rows:
        if s1 != s2 and share(s1, s2) and rows[s1]['k'] == 'd' == rows[s2]['k'] and rows[s1]['t'] <= 20 and rows[s2]['t'] <= 20: found = (s1, s2); break
    if found: break
p2 = [list(l) for l in good]; p2[0][0] = found[0]; p2[1][0] = found[1]
ok(cli('decode', ','.join('+'.join(l) for l in p2)) is None, f'連兩天同主料（{found}）的網址不該還原')
# 規則檔一行改設定：平日 1 菜 0 湯、週末不偏好長菜
r2 = copy.deepcopy(R); r2['weeknight_dishes'] = 1; r2['weeknight_soups'] = 0; r2['weekend_prefer_long'] = False
d2, _, _ = W.build_weekly_data(list(models.values()), lambda m: 'x', rules=r2, concepts_of=B._concepts)
ok(d2['cfg']['slots'][0] == ['d'] and d2['cfg']['preferLong'] is False, '改規則檔一行，設定沒跟著變')
D2 = Path('/tmp/zd_week_data2.json'); D2.write_text(json.dumps(d2), encoding='utf-8')
w2 = cli('plan', '300', None, D2)
ok(all(w['days'] and [len(l) for l in w['days']] == [1] * 5 + [3] * 2 and not w['bad'] for w in w2), '平日 1 菜 0 湯的設定排不出合規的一週')
r3 = copy.deepcopy(R); r3['weeknight_dishes'] = 3; r3['weeknight_soups'] = 1
d3, _, _ = W.build_weekly_data(list(models.values()), lambda m: 'x', rules=r3, concepts_of=B._concepts)
D3 = Path('/tmp/zd_week_data3.json'); D3.write_text(json.dumps(d3), encoding='utf-8')
w3 = cli('plan', '4', None, D3)
ok(all((w['days'] is None) or not w['bad'] for w in w3), '平日 3 菜 1 湯：排得出來的週一律要合規（排不出來就回傳空，不放寬規則）')
print(f'  3 菜 1 湯：{sum(1 for w in w3 if w["days"])}／4 週排得出（排不出就不排，不放寬規則）')

# ---------- C 點擊 ----------
print('== C 點擊')
URL = (DOCS / 'week-menu.html').resolve().as_uri()
def slugs_dom(pg): return pg.evaluate("() => [...document.querySelectorAll('.wk-day')].map(d => [...d.querySelectorAll('.dish-card')].map(c => c.dataset.slug))")
def dom_check(days, tag):
    flat = [s for l in days for s in l]
    ok(len(days) == 7 and [len(l) for l in days] == [3] * 7, f'{tag}: 一週的形狀不對 {[len(l) for l in days]}')
    ok(len(flat) == len(set(flat)), f'{tag}: 有重複')
    for di, l in enumerate(days):
        for s in l:
            ok(s in rows and o_mode(models[s]) != 'separate' and not o_has_hard_heat(models[s]), f'{tag}: {s} 辣麻不合規')
            ok(o_item_min(s, di >= 5) <= (20 if di < 5 else 120), f'{tag}: {s} 時間不合規')
        if di: ok(not any(FAM[a] & FAM[b] for a in days[di - 1] for b in l), f'{tag}: 第 {di + 1} 天和前一天同主料')
        if di < 5: ok([rows[s]['k'] for s in l] == ['d', 'd', 's'], f'{tag}: 第 {di + 1} 天不是兩菜一湯')
JS_NAV = "() => ({h: document.querySelector('header.top').getBoundingClientRect().height, n: document.querySelectorAll('.top-nav a').length, cur: (document.querySelector('.top-nav [aria-current]')||{}).textContent, doc: document.documentElement.scrollWidth, vw: window.innerWidth})"
with sync_playwright() as p:
    b = p.chromium.launch(executable_path=CHROME, args=['--no-sandbox'])
    first_weeks = []; wait_rows_seen = [0]
    for vw, vh, cap in ((1280, 900, 70), (390, 844, 114)):
        ctx = b.new_context(viewport={'width': vw, 'height': vh}, locale='zh-TW'); pg = ctx.new_page(); errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
        pg.goto(URL); pg.wait_for_selector('.wk-day'); pg.wait_for_timeout(200)
        tag = f'{vw}px'
        days = slugs_dom(pg); dom_check(days, tag); first_weeks.append(days)
        nv = pg.evaluate(JS_NAV)
        ok(nv['n'] == 7 and nv['h'] <= cap and nv['cur'] == '一週菜單', f'{tag}: 導覽應 7 顆、≤{cap}px、目前頁「一週菜單」；實際 {nv}')
        ok(nv['doc'] <= nv['vw'], f'{tag}: 有橫向捲動 {nv["doc"]}>{nv["vw"]}')
        ok(pg.locator('.wk-day').count() == 7, f'{tag}: 應有 7 天')
        # 每晚標題：人要顧約 X 分鐘、從 HH:MM 開始（用 Node 另外算一次核對）；不再有「預估 N 分鐘做完」
        for i in range(7):
            dayel = pg.locator('.wk-day').nth(i)
            t = dayel.locator('.wk-daytip').inner_text(); nn = cli('night', json.dumps(days[i]), {'__day': i})
            m1 = re.search(r'人要顧約 (\d+) 分鐘', t); m2 = re.search(r'從 (\d\d:\d\d) 開始', t)
            ok(m1 and m2, f'{tag}: 第 {i + 1} 天標題要有「人要顧約 X 分鐘」和「從 HH:MM 開始」：{t!r}')
            if m1 and m2:
                ok(int(m1.group(1)) == nn['hands'] and m2.group(1) == nn['startClock'], f'{tag}: 第 {i + 1} 天標題 {t!r} 和流程 {nn["hands"]}、{nn["startClock"]} 不同')
                if i < 5: ok(int(m1.group(1)) <= 30 and hm_min(m2.group(1)) >= hm_min('17:30'), f'{tag}: 第 {i + 1} 天動手超過 30 或早於 17:30：{t!r}')
                else: ok(int(m1.group(1)) <= 120 and hm_min(m2.group(1)) >= hm_min('16:30'), f'{tag}: 週末第 {i + 1} 天動手超過 120 或早於 16:30：{t!r}')
                ok(('週末' in t) == (i >= 5) and '20:00 開飯' in t, f'{tag}: 第 {i + 1} 天標題的平日／週末或開飯時間不對：{t!r}')
            ok('預估' not in t and '做完' not in t, f'{tag}: 標題不該再有「預估…做完」：{t!r}')
        kinds = pg.locator('.wk-day:nth-child(1) .wk-kind').all_inner_texts(); ok(kinds == ['菜 1', '菜 2', '湯'], f'{tag}: 第一天標示 {kinds}')
        # 流程展開／收合：每一晚都測（一開始收合；點一下展開並看到內容；再點收合；aria-expanded、記號、文字跟著變；按鈕 ≥44px）
        def plan_state(i):
            dayel = pg.locator('.wk-day').nth(i); bt = dayel.locator('.wk-plan-btn')
            return {'exp': bt.get_attribute('aria-expanded'), 'mark': bt.locator('.wk-plan-mark').inner_text(), 'act': bt.locator('.wk-plan-act').inner_text(),
                    'vis': dayel.locator('.wk-plan-body').is_visible(), 'rows': dayel.locator('.wk-tl-i').count(), 'ctl': bt.get_attribute('aria-controls'),
                    'pid': dayel.locator('.wk-plan-body').get_attribute('id'), 'h': bt.bounding_box()['height'], 'w': bt.bounding_box()['width']}
        for i in range(7):
            dayel = pg.locator('.wk-day').nth(i); bt = dayel.locator('.wk-plan-btn')
            ok(bt.count() == 1 and dayel.locator('details').count() == 0, f'{tag}: 第 {i + 1} 天要有一個流程按鈕')
            st0 = plan_state(i)
            ok(st0['exp'] == 'false' and st0['mark'] == '▸' and st0['act'] == '展開' and not st0['vis'], f'{tag}: 第 {i + 1} 天一開始應收合：{st0}')
            ok(st0['ctl'] == st0['pid'] and st0['h'] >= 44, f'{tag}: 第 {i + 1} 天按鈕的 aria-controls 或高度不對：{st0}')
            ok('展開' in bt.inner_text() and '這一晚怎麼排' in bt.inner_text(), f'{tag}: 第 {i + 1} 天按鈕文字 {bt.inner_text()!r}')
            bt.click(); pg.wait_for_timeout(60)
            st1 = plan_state(i)
            ok(st1['exp'] == 'true' and st1['mark'] == '▾' and st1['act'] == '收合' and st1['vis'] and st1['rows'] >= 3, f'{tag}: 第 {i + 1} 天點一下應展開並看到流程：{st1}')
            rowsx = dayel.locator('.wk-tl-i').all_inner_texts()
            ok(any('備料' in l for l in rowsx) and all(re.search(r'\d\d:\d\d–\d\d:\d\d', l) for l in rowsx), f'{tag}: 第 {i + 1} 天流程列要用鐘點：{rowsx[:2]}')
            ok(not any('煮飯' in l for l in rowsx), f'{tag}: 飯事先煮好，流程不該有煮飯')
            nn_i = cli('night', json.dumps(days[i]), {'__day': i})
            exp_wait = sorted(f"{t_['lab']}" for t_ in nn_i['tasks'] if t_['kind'] == 'wait')
            got_wait = sorted(re.search(r'等待・(\S+)', l).group(1) for l in rowsx if '等待・' in l)
            ok(exp_wait == got_wait, f'{tag}: 第 {i + 1} 天的等待列 {got_wait} 和流程 {exp_wait} 不同')
            wait_rows_seen[0] += len(got_wait)
            times = [hm_min(re.search(r'(\d\d:\d\d)–', l).group(1)) for l in rowsx]
            ok(times == sorted(times), f'{tag}: 第 {i + 1} 天流程沒有依時間排序')
            ok(dayel.locator('.wk-plan-btn').evaluate('e => document.activeElement === e'), f'{tag}: 點完焦點應留在按鈕上')
            bt.click(); pg.wait_for_timeout(60)
            st2 = plan_state(i)
            ok(st2['exp'] == 'false' and st2['mark'] == '▸' and st2['act'] == '展開' and not st2['vis'], f'{tag}: 第 {i + 1} 天再點一下應收合：{st2}')
        # 鍵盤也能開合
        kb = pg.locator('.wk-day').nth(2).locator('.wk-plan-btn'); kb.focus(); pg.keyboard.press('Enter'); pg.wait_for_timeout(60)
        ok(kb.get_attribute('aria-expanded') == 'true', f'{tag}: Enter 應展開'); pg.keyboard.press('Space'); pg.wait_for_timeout(60)
        ok(kb.get_attribute('aria-expanded') == 'false', f'{tag}: 空白鍵應收合')
        # 換菜時，已展開的那一晚維持展開；重排一週後全部收合
        pg.locator('.wk-day').nth(1).locator('.wk-plan-btn').click(); pg.wait_for_timeout(40)
        sw_btn = pg.locator('.wk-day').nth(1).locator('.wk-swap').first; sw_btn.click(); pg.wait_for_timeout(60)
        ok(pg.locator('.wk-day').nth(1).locator('.wk-plan-btn').get_attribute('aria-expanded') == 'true', f'{tag}: 換菜後該晚的流程應維持展開')
        pg.click('#wk-reroll'); pg.wait_for_timeout(60)
        ok(all(pg.locator('.wk-day').nth(i).locator('.wk-plan-btn').get_attribute('aria-expanded') == 'false' for i in range(7)), f'{tag}: 重排後流程應全部收合')
        pg.goto(URL); pg.wait_for_selector('.wk-day'); pg.wait_for_timeout(100); days = slugs_dom(pg)
        # 電鍋湯：頁面上的「開飯前 N 分鐘先下電鍋（幾點）」要和流程一致（用 Node 另外算一次）
        rc_seen = 0
        for wk_i in range(6):
            pg.click('#wk-reroll'); pg.wait_for_timeout(40)
            dd = slugs_dom(pg)
            for di in range(7):
                day_el = pg.locator('.wk-day').nth(di)
                note = day_el.locator('.wk-rc')
                r_ = cli('night', json.dumps(dd[di]), {'__day': di})
                if r_.get('rc'):
                    rc_seen += 1
                    ok(note.count() == 1, f'{tag}: 第 {di + 1} 天有電鍋湯，頁面沒有提早下電鍋的說明')
                    if note.count() == 1:
                        txt = note.inner_text()
                        ok(f"開飯前 {r_['rc']['before']} 分鐘先下電鍋" in txt and r_['rc']['clock'] in txt, f'{tag}: 提早下電鍋說明不對：{txt} vs {r_["rc"]}')
                        ok(note.get_attribute('data-before') == str(r_['rc']['before']), f'{tag}: data-before 不對')
                else:
                    ok(note.count() == 0, f'{tag}: 沒有電鍋湯卻顯示提早下電鍋')
        print(f'  {tag}: 點擊中看到電鍋湯 {rc_seen} 晚')
        # 網址
        h = pg.evaluate('location.hash'); ok(h.startswith('#w=') and len(h.split(',')) == 7, f'{tag}: 網址 {h[:40]}')
        # 買菜清單連結
        href = pg.get_attribute('#wk-shop', 'href'); uniq_s = sorted({s for l in slugs_dom(pg) for s in l})
        ok(href.startswith('shopping.html#d=') and href.endswith('&n=2') and sorted(href.split('#d=')[1].split('&n=')[0].split(',')) == uniq_s, f'{tag}: 買菜清單連結不對（要帶 &n=2）{href[-30:]}')
        # 「已換算成 2 人份」：只有這一週有菜的份量不是 2 人份時才出現（頁面文字要一字不差，換菜後也要跟著變）
        def scale_ok(label_):
            cur_ = sorted({s_ for l in slugs_dom(pg) for s_ in l}); need_ = any(rows[s_]['sv'] != 2 for s_ in cur_)
            vis_ = pg.locator('#wk-scale').is_visible()
            ok(vis_ == need_, f'{tag}{label_}: 「已換算成 2 人份」顯示 {vis_}、應該 {need_}')
            if vis_: ok(pg.inner_text('#wk-scale') == '已換算成 2 人份', f'{tag}{label_}: 換算說明文字 {pg.inner_text("#wk-scale")!r}')
            return vis_
        scale_seen = [scale_ok('')]
        ok(pg.inner_text('#wk-shopn') == f'（{len(uniq_s)} 道）', f'{tag}: 道數 {pg.inner_text("#wk-shopn")}')
        # 觸控大小
        for sel in ('#wk-reroll', '#wk-shop', '.wk-swap'):
            for bx in [e.bounding_box() for e in pg.locator(sel).all()]:
                ok(bx['height'] >= 44 and bx['width'] >= 44, f'{tag}: {sel} 小於 44px {bx}')
        # 重排 40 次，每次都驗
        seen = {json.dumps(days)}
        for k in range(40):
            pg.click('#wk-reroll'); pg.wait_for_timeout(30)
            dd = slugs_dom(pg); dom_check(dd, f'{tag}重排{k}'); seen.add(json.dumps(dd))
            ok(pg.evaluate('location.hash') .count(',') == 6, f'{tag}: 重排後網址沒更新')
            scale_seen.append(scale_ok(f'重排{k}'))
        ok(len(seen) >= 38, f'{tag}: 重排 40 次只有 {len(seen)} 種')
        ok('重新排好' in pg.inner_text('#wk-status'), f'{tag}: 重排後沒有提示')
        # 換一道：每個位置各一次，只有那一項變
        def try_swap(di, slot):
            before = slugs_dom(pg)
            pg.locator(f'.wk-swap[data-day="{di}"][data-slot="{slot}"]').click(); pg.wait_for_timeout(50)
            after = slugs_dom(pg); dom_check(after, f'{tag}換{di}-{slot}')
            diff = [(i, j) for i in range(7) for j in range(len(before[i])) if before[i][j] != after[i][j]]
            st = pg.inner_text('#wk-status')
            if diff:
                ok(diff == [(di, slot)], f'{tag}: 換一道應只改 {(di, slot)}，實際 {diff}')
                ok('換成' in st, f'{tag}: 換菜提示 {st}')
                ok('wk-swap' in pg.evaluate('document.activeElement.className'), f'{tag}: 換菜後焦點沒留在換一道')
            else:
                ok('沒有別的菜可以換' in st, f'{tag}: 沒換成卻沒有說明 {st}')
            return bool(diff)
        for di, slot in ((0, 0), (0, 1), (1, 0), (5, 0), (6, 0)):
            ok(try_swap(di, slot) or True, '')
            scale_ok(f'換{di}-{slot}')
            h_ = pg.get_attribute('#wk-shop', 'href'); u_ = sorted({s_ for l in slugs_dom(pg) for s_ in l})
            ok(h_.endswith('&n=2') and sorted(h_.split('#d=')[1].split('&n=')[0].split(',')) == u_, f'{tag}: 換菜後買菜連結沒跟著變 {h_[-40:]}')
        soup_done = any(try_swap(di, 2) for di in range(5))          # 湯的選擇比較少：五天裡至少要有一天換得成
        ok(soup_done, f'{tag}: 五天的湯都換不成')
        # 網址還原
        cur = slugs_dom(pg); hsh = pg.evaluate('location.hash')
        pg.goto(URL + hsh); pg.reload(); pg.wait_for_selector('.wk-day'); pg.wait_for_timeout(100)
        ok(slugs_dom(pg) == cur, f'{tag}: 網址還原的一週和原本不同')
        pg.goto(URL + '#w=hongshao_niurou_mian,a,b,c,d,e,f'); pg.reload(); pg.wait_for_selector('.wk-day')
        dd = slugs_dom(pg); dom_check(dd, f'{tag}壞網址'); ok('hongshao_niurou_mian' not in sum(dd, []), f'{tag}: 壞網址不該顯示紅燒牛肉麵')
        # 點「全部加入買菜清單」→ 買菜頁真的出現這些菜
        dd = slugs_dom(pg); uniq_s = sorted({s for l in dd for s in l})
        pg.click('#wk-shop'); pg.wait_for_load_state('load'); pg.wait_for_selector('#sl-chips')
        pg.wait_for_timeout(200)
        names_in = pg.locator('#sl-chips .sl-chip-n').all_inner_texts()
        ok(len(names_in) == len(uniq_s) == 21, f'{tag}: 買菜頁應有 21 道，實際 {len(names_in)}')
        ok(set(names_in) == {rows[s]['n'] for s in uniq_s}, f'{tag}: 買菜頁的菜名不同')
        ok(pg.locator('#sl-listbox li').count() > 0, f'{tag}: 買菜清單沒有品項')
        need_sc = any(rows[s_]['sv'] != 2 for s_ in uniq_s)
        ok(pg.locator('#sl-scale').is_visible() == need_sc and (not need_sc or pg.inner_text('#sl-scale') == '已換算成 2 人份'), f'{tag}: 買菜頁的「已換算成 2 人份」不對')
        ok(pg.evaluate('location.hash').endswith('&n=2'), f'{tag}: 買菜頁網址沒帶 &n=2')
        ok(not errs, f'{tag}: 頁面錯誤 {errs[:2]}')
        ctx.close()
    ok(wait_rows_seen[0] > 0, '點擊測試的一週裡從沒看到「等待」列（至少抽一個週末有醃、泡、靜置的菜）')
    # 全部菜都是 2 人份時，不該顯示換算說明（把頁面資料裡的份量全改成 2 再開）
    ctx = b.new_context(viewport={'width': 1280, 'height': 900}, locale='zh-TW'); pg = ctx.new_page()
    tmp2 = DOCS / '_wk_all_two.html'
    try:
        tmp2.write_text(re.sub(r'"sv":(?:\d+(?:\.\d+)?|null)', '"sv":2', html), encoding='utf-8')
        pg.goto(tmp2.resolve().as_uri()); pg.wait_for_selector('.wk-day'); pg.wait_for_timeout(100)
    finally:
        tmp2.unlink(missing_ok=True)
    ok(pg.locator('.wk-day').count() == 7 and not pg.locator('#wk-scale').is_visible(), '全部菜都是 2 人份時不該顯示「已換算成 2 人份」')
    ctx.close()
    # 兩個全新瀏覽環境，第一次載入的一週不該一樣
    heads = set()
    for k in range(4):
        c = b.new_context(viewport={'width': 1280, 'height': 900}); q = c.new_page(); q.goto(URL); q.wait_for_selector('.wk-day'); heads.add(json.dumps(slugs_dom(q))); c.close()
    ok(len(heads) >= 3, f'全新環境每次開都排出一樣的一週（{len(heads)} 種／4 次）')
    # 沒有 JavaScript
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, java_script_enabled=False, locale='zh-TW'); pg = ctx.new_page()
    pg.goto(URL); pg.wait_for_timeout(200)
    ok(pg.locator('#wk-app').is_hidden() and pg.locator('noscript').count() == 1, '沒有 JavaScript：應隱藏操作區並有提示')
    ok(pg.locator('#wk-pool').is_hidden(), '沒有 JavaScript：候選菜單不該露出來')
    nv = pg.evaluate(JS_NAV); ok(nv['h'] <= 114 and nv['n'] == 7, f'沒有 JavaScript：導覽 {nv}')
    ctx.close(); b.close()

print(f'\n一週菜單頁檢查 {checked} 項，失敗 {len(fails)} 項')
if fails:
    for f in fails[:30]: print(' -', f)
sys.exit(1 if fails else 0)
