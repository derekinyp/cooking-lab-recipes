#!/usr/bin/env python3
"""買菜清單頁（F4）驗收：
 A 資料：每道菜的材料一個不漏地進了買菜資料（386 道逐道比對）。
 B2 換算人數（F5）：每道菜依「想要的人數 ÷ 食譜份量」按比例換算；個、顆、隻、片這類往上取整數；不印奇怪的小數；有換算才出現「已換算成 N 人份」。
 B 合併：10 組菜單，用另一套寫法算出預期清單，與網頁實際合併結果逐項相同（含「約」、單位、常備不列、適量不加總）。
 C 人工抽查：3 組菜單，預期結果是照食譜原文數字手算出來的，直接寫死在這裡。
 D 真的點擊（桌機 1280、手機 390）：搜尋、加入、移除、勾常備、勾已買、複製、網址帶菜單、清空、沒有 JavaScript。
 E 導覽：每種頁面的導覽列都有「買菜清單」入口，且首頁導覽按鈕數 = 5。
用法：先 python3 site/build_site.py，再 python3 tests/test_shopping.py。結束代碼 0 通過、1 失敗。"""
import json, math, os, re, subprocess, sys, functools
sys.stdout.reconfigure(line_buffering=True)
print = functools.partial(print, flush=True)
from collections import Counter
from pathlib import Path
import yaml
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
DOCS = ROOT / 'build' / 'static-site'
sys.path.insert(0, str(ROOT / 'site')); sys.path.insert(0, str(ROOT / 'tools'))
import ext_data_check as D
import build_site as B

fails = []; checked = 0
def ok(c, msg):
    global checked
    checked += 1
    if not c:
        fails.append(msg); print('  失敗:', msg)

# ---------- 讀頁面內嵌資料 ----------
html = (DOCS / 'shopping.html').read_text(encoding='utf-8')
blob = re.search(r'<script type="application/json" id="shop-data">(.*?)</script>', html, re.S).group(1).replace('<\\/', '</')
data = json.loads(blob)
DATAFILE = Path('/tmp/zd_shop_data_test.json'); DATAFILE.write_text(blob, encoding='utf-8')
CON = {c['k']: i for i, c in enumerate(data['con'])}

def merge_cli(menu, staples_on=(), people=0):
    out = subprocess.run(['node', str(ROOT / 'tests/shopping_merge_cli.js'), str(DATAFILE), json.dumps(menu), json.dumps(list(staples_on)), str(people)], capture_output=True, text=True)
    assert out.returncode == 0, out.stderr
    return json.loads(out.stdout)

# ---------- 另一套算法（預期值）----------
order = yaml.safe_load((ROOT / 'site/order.yaml').read_text(encoding='utf-8'))
models = {}
for p in sorted((ROOT / 'recipes').glob('*.yaml')):
    if p.name.split('.')[0] in order:
        m = B.build_model(p)
        if (m['r'].get('kind') or 'dish') == 'dish':
            models[m['slug']] = m
meta = yaml.safe_load((ROOT / 'vocab/ingredient_meta.yaml').read_text(encoding='utf-8'))
cv = D.Conv(yaml.safe_load((ROOT / 'vocab/unit_conv.yaml').read_text(encoding='utf-8')))
# 沒有重量的「1 把」「1 塊」：vocab/unit_estimates.yaml 補每單位幾克（unit_conv 已有的不覆蓋）；新鮮香草以大匙顯示
EST = yaml.safe_load((ROOT / 'vocab/unit_estimates.yaml').read_text(encoding='utf-8'))
for e_ in EST['per_ingredient']:
    cv.per[e_['concept']].setdefault(e_['unit'], float(e_['g']))
HERBS = {c_ for d_ in EST['display'] for c_ in d_['concepts']}
LIQ = set(EST['liquid_ml'])
CWORD = EST['count_word']
item = {i['concept']: i for i in meta['items']}
cat_order = [c['name'] for c in meta['categories']]
cat_mode = {c['name']: c['list_mode'] for c in meta['categories']}
SKIP = {'ing/water', 'ing/pan_fond'}

def lines_of(m):
    for i in m['flat']['ings']:
        c = D.first_concept(i.get('concept'))
        if c and c not in SKIP:
            yield c, i

def qv(i):
    q = i.get('qty') or {}
    v = None if q.get('qualitative') else q.get('value')       # 少許、適量：不加總
    return (v, q['unit']) if isinstance(v, (int, float)) and not isinstance(v, bool) and v > 0 and q.get('unit') and q['unit'] not in D.NOT_AMOUNT else (None, None)

fam = {}
for m in models.values():
    for c, i in lines_of(m):
        if cat_mode[item[c]['category']] == '列量':
            v, u = qv(i)
            if v is not None: fam.setdefault(c, Counter())[D.family(u)] += 1
BASE = {c: sorted(k.items(), key=lambda t: (-t[1], t[0]))[0][0] for c, k in fam.items()}

def rnd(x): return math.floor(x + 0.5)
def numtxt(n): return str(rnd(n * 10) / 10).rstrip('0').rstrip('.') if rnd(n * 10) % 10 else str(rnd(n * 10) // 10)

def to_base(c, u, v):
    b = BASE[c]
    if D.family(u) == b:
        if b == 'g': return v * (cv.liang() if u == 'liang' else D.MASS[u]), False
        if b == 'ml':
            x = cv.ml(c, u, v); return (x, False) if x is not None else (None, None)
        return v, False
    if b in ('g', 'ml'):
        x = cv.grams(c, u, v) if b == 'g' else cv.ml(c, u, v)
        return (x, True) if x is not None else (None, None)
    g = cv.grams(c, u, v); per = cv.per.get(c, {}).get(b)
    return (g / per, True) if g is not None and per else (None, None)

COUNTW = '個顆隻尾根片塊朵罐盒包碗把瓣付條枝棵粒'
def sv_of(slug):
    v = (models[slug]['r'].get('servings') or {}).get('value')
    return v or None
def factor(slug, n):
    sv = sv_of(slug)
    return n / sv if n and sv and sv != n else 1
FRACS = [(0.0, ''), (0.125, '1/8'), (0.25, '1/4'), (1 / 3, '1/3'), (0.375, '3/8'), (0.5, '1/2'), (0.625, '5/8'), (2 / 3, '2/3'), (0.75, '3/4'), (0.875, '7/8'), (1.0, '')]
def fr_text(x, ceil=False):
    """清單上的數字不帶小數點：5 以上整數、5 以下整數或分數（1/4、1 1/2）；往上取整數的單位用 ceil"""
    if ceil: return str(max(1, math.ceil(x - 1e-9)))
    if x >= 5: return str(rnd(x))
    whole = math.floor(x + 1e-9); frac = x - whole
    best = FRACS[0]
    for t in FRACS:
        if abs(t[0] - frac) < abs(best[0] - frac): best = t
    lab = best[1]
    if best[0] == 1.0: whole += 1; lab = ''
    if whole == 0 and not lab: lab = '1/4'
    return f'{whole} {lab}' if whole and lab else (str(whole) if whole else lab)
NUMTOK = re.compile(r'(\d+) (\d+)/(\d+)|(\d+)/(\d+)|\d+(?:\.\d+)?')
def tok_val(m):
    if m.group(1): return int(m.group(1)) + int(m.group(2)) / int(m.group(3))
    if m.group(4): return int(m.group(4)) / int(m.group(5))
    return float(m.group(0))
def scale_text(x, f):
    if f == 1: return x
    ceil = any(ch in x for ch in COUNTW)
    y = NUMTOK.sub(lambda m: fr_text(tok_val(m) * f, ceil), x)
    return re.sub(r'(\d+(?: \d+/\d+)?|\d+/\d+)–\1(?![\d/])', r'\1', y)

def is_cw(w): return len(w) == 1 and w in COUNTW
def amt_t(v, base, word):
    """(數量文字, 有沒有進位, 是不是「不到 1 寫 1」)；公克、毫升 10 以下整數、其餘抓 5、一千以上寫成「3 公斤 500 公克」"""
    if base in ('g', 'ml'):
        big = ('公斤', '公克') if base == 'g' else ('公升', '毫升')
        if v >= 1000:
            r_ = rnd(v / 100) * 100; k_ = r_ // 1000; rem = r_ - k_ * 1000
            return f'{k_} {big[0]}' + (f' {rem} {big[1]}' if rem else ''), abs(r_ - v) > 0.5, False
        n_ = max(1, rnd(v)) if v < 10 else rnd(v / 5) * 5
        return f'{n_} {word}', abs(n_ - v) > 0.05, False
    if v < 1: return f'1 {word}', False, True
    m_ = (math.ceil(v - 1e-9) if v < 5 else rnd(v)) if is_cw(word) else max(1, rnd(v))
    return f'{m_} {word}', abs(m_ - v) > 0.01, False
def pre(approx, t):
    return ('約 ' if (not t[2] and (approx or t[1])) else '') + t[0]

def spoon_text(c, ml, approx):
    herb = c in HERBS; d = round(cv.density(c), 4) if cv.density(c) else 0
    if not herb and d and ml >= 60: return '約 ' + amt_t(ml * d, 'g', '公克')[0]
    if ml < 15: t = amt_t(ml / 5, 'tsp', '小匙')
    elif not herb and not d and ml >= 240: t = amt_t(ml / 240, 'cup', '杯')
    else: t = amt_t(ml / 15, 'tbsp', '大匙')
    return pre(approx, t)

def fmt_total(c, total, approx, label, scaled=False, cn=None, cw=None, gd=None):
    b = BASE[c]
    if b == 'ml' and c in LIQ and gd is not None: return amt_t(gd, 'g', '公克')[0]     # 液體但食譜直接寫公克：照寫公克
    if b == 'ml' and c not in LIQ:       # 粉類、醬料、香草：不顯示毫升
        if c not in HERBS and gd is not None: return amt_t(gd, 'g', '公克')[0]     # 食譜直接寫公克：照寫，不加「約」
        return spoon_text(c, total, approx)
    if scaled and b not in ('g', 'ml') and label and label[0] in COUNTW:
        return ('約 ' if approx and total >= 1 else '') + f'{max(1, math.ceil(total - 1e-9))} {label}'
    if b == 'g' and cw and cn:           # 數得出來的東西：4 隻（約 120 公克）
        return pre(False, amt_t(cn, 'count', cw)) + '（約 ' + amt_t(total, 'g', label)[0] + '）'
    return pre(approx, amt_t(total, b, label))


# ---------- 形態合併與小量（vocab/shopping_merge.yaml）的獨立算法 ----------
MG = yaml.safe_load((ROOT / 'vocab/shopping_merge.yaml').read_text(encoding='utf-8'))
MGROUP = {}          # concept → group
for _g in MG['groups']:
    for _mem in _g['members']:
        MGROUP[_mem['concept']] = (_g, _mem)
SMALL = MG['small_amount']

def m_form(mem, label):
    for f in mem.get('forms') or []:
        if f['contains'] in label:
            return f['form']
    return mem['form']

def m_buy(g, c, u, v, label):
    best = None
    for e in g.get('conv') or []:
        if e['unit'] != u: continue
        if e.get('concept') and e['concept'] != c: continue
        if e.get('when_label_contains') and e['when_label_contains'] not in label: continue
        spec = (1 if e.get('concept') else 0) + (1 if e.get('when_label_contains') else 0)
        if best is None or spec > best[0]: best = (spec, float(e['buy_per_unit']))
    return v * best[1] if best else None

def m_note(i, v, u):
    q = i.get('qty') or {}
    c_ = D.first_concept(i.get('concept'))
    if v is not None:
        w = (CWORD.get(c_) if u == 'piece' else None) or B.unit_word(u, i.get('label') or '') or {'whole_bird': '隻', 'can': '罐'}.get(u, u)
        return f'{fr_text(v)} {w}'.strip()
    if (q.get('min') is not None or q.get('max') is not None) and q.get('unit') and q['unit'] not in D.NOT_AMOUNT:
        w = B.unit_word(q['unit'], i.get('label') or '') or {'whole_bird': '隻', 'can': '罐'}.get(q['unit'], q['unit'])
        a, bb = q.get('min'), q.get('max')
        return f'{fr_text(a)}–{fr_text(bb)} {w}' if a is not None and bb is not None else f'{fr_text(a if a is not None else bb)} {w}'
    if q.get('qualitative'):
        return str(q['qualitative'])
    return None

def m_exact(g, u):
    """食譜寫的單位和購買單位相同（公克的組，公斤、台兩也算同一族）→ 不是換算來的"""
    return u == g['unit'] or (g['unit'] == 'g' and (u in D.MASS or u == 'liang'))

def m_display(g, total, apx=False, cn=None, cw=None):
    """合併行的數量文字"""
    if g['unit'] != 'g' and g['unit_word'] in COUNTW:
        c = max(1, math.ceil(total - 1e-6))
        return ('約 ' if abs(c - total) > 1e-6 and total >= 1 else '') + f'{c} {g["unit_word"]}'
    if g['unit'] == 'g' and cw and cn:   # 食譜寫的都是同一種數得出來的單位（薑片 3 片）：直接寫數量
        return pre(False, amt_t(cn, 'count', cw))
    return pre(apx, amt_t(total, g['unit'], g['unit_word']))

def small_text(c, amount, base='g'):
    lim = SMALL['under_ml'] if base == 'ml' else SMALL['under_g']
    if not (amount and 0 < amount < lim): return None
    if c in SMALL.get('handful', []): return SMALL['handful_text']
    if c in SMALL.get('pinch', []): return SMALL['default_text']
    return None

def count_info(c, i, u, v):
    """食譜寫的是數得出來的單位（隻、片、把…）→ (數量, 數量字)；否則 None"""
    if u in D.MASS or u == 'liang' or u in D.VOLUME_UNITS: return None
    w = (CWORD.get(c) if u == 'piece' else None) or B.unit_word(u, i.get('label') or '') or {'whole_bird': '隻', 'whole_bird_piece': '隻', 'can': '罐', 'bicchiere': '杯', 'cucchiaio': '匙'}.get(u, u)
    return (v, w) if is_cw(w) else None

def expected(menu, staples_on=(), n=0):
    """回傳 {材料編號 → (分區, 名稱, 數量文字, 是否可省)}"""
    rows = {}
    for s in menu:
        fa = factor(s, n)
        for c, i in lines_of(models[s]):
            it = item[c]
            if it.get('staple') and c not in staples_on: continue
            r = rows.setdefault(c, {'cat': it['category'], 'tot': 0.0, 'has': False, 'apx': False, 'ex': [], 'opt': True, 'sc': False, 'cn': 0.0, 'cw': None, 'cmix': False, 'gd': 0.0, 'gmix': False})
            if fa != 1: r['sc'] = True
            v, u = qv(i)
            if not i.get('optional'): r['opt'] = False
            if cat_mode[it['category']] != '列量': continue
            if v is None:
                q = i.get('qty') or {}
                if (q.get('min') is not None or q.get('max') is not None) and q.get('unit') and q['unit'] not in D.NOT_AMOUNT:
                    w = B.unit_word(q['unit'], i.get('label') or '') or {'whole_bird': '隻', 'can': '罐'}.get(q['unit'], q['unit'])
                    a, bb = q.get('min'), q.get('max')
                    r['ex'].append(scale_text(f'{a:g}–{bb:g} {w}' if a is not None and bb is not None else f'{(a if a is not None else bb):g} {w}', fa))
                continue
            nv, ap = to_base(c, u, v) if c in BASE else (None, None)
            if nv is None:
                w = B.unit_word(u, i.get('label') or '') or {'whole_bird': '隻', 'can': '罐', 'bicchiere': '杯', 'cucchiaio': '匙'}.get(u, u)
                r['ex'].append(scale_text(f'{round(v, 2):g} {w}', fa)); continue
            r['tot'] += round(nv, 3) * fa; r['has'] = True; r['apx'] = r['apx'] or ap
            if BASE.get(c) == 'ml' and c not in HERBS and (u in D.MASS or u == 'liang'): r['gd'] += v * (cv.liang() if u == 'liang' else D.MASS[u]) * fa
            else: r['gmix'] = True
            ci_ = count_info(c, i, u, v)
            if ci_ and r['cw'] in (None, ci_[1]): r['cw'] = ci_[1]; r['cn'] += ci_[0] * fa
            else: r['cmix'] = True
    out = {}
    for c, r in rows.items():
        txt = ''
        if cat_mode[r['cat']] == '列量':
            parts = []
            if r['has'] and r['tot'] > 0:
                con = data['con'][CON[c]]
                parts.append(fmt_total(c, r['tot'], r['apx'], con['w'], r['sc'], None if r['cmix'] else r['cn'], r['cw'], None if r['gmix'] else r['gd']))
            parts += r['ex']
            txt = ' ＋ '.join(parts) or '適量'
        out[c] = (r['cat'], B.VZH.get(c) or c, txt, r['opt'], r['sc'])
    # 形態合併：成員合成一行，名稱用「要買的東西」
    uses_by_parent = {}
    for g in MG['groups']:
        mems = [m['concept'] for m in g['members']]
        present = [c for c in mems if c in out]
        if not present: continue
        parent = mems[0]
        opt = all(out[c][3] for c in present); sc = any(out[c][4] for c in present)
        ex = []
        for c in present:
            for x in rows[c]['ex']:
                if x not in ex: ex.append(x)
        total, has, g_apx = 0.0, False, False; uses = []
        g_cn, g_cw, g_mix = 0.0, None, False
        for s_ in menu:
            fa = factor(s_, n); byform = {}; forms = []; dish_has = False
            for c, i in lines_of(models[s_]):
                if c not in mems: continue
                if item[c].get('staple') and c not in staples_on: continue
                dish_has = True
                v, u = qv(i); label = i.get('label') or ''
                form = m_form(MGROUP[c][1], label)
                if v is not None and c in BASE and to_base(c, u, v)[0] is not None:
                    ci_ = count_info(c, i, u, v)
                    if ci_ and g_cw in (None, ci_[1]): g_cw = ci_[1]; g_cn += ci_[0] * fa
                    else: g_mix = True
                if v is not None:
                    b = m_buy(g, c, u, v, label)
                    if b is not None:
                        byform[form] = byform.get(form, 0) + b * fa
                        if not m_exact(g, u): g_apx = True
                nt = m_note(i, v, u)
                t = form + (' ' + scale_text(nt, fa) if nt else '')
                if t not in forms: forms.append(t)
            if dish_has:
                uses.append((models[s_]['name'], forms))
                vals = list(byform.values())
                if vals:
                    total += max(vals) if g.get('within_dish') == 'max' else sum(vals); has = True
        for c in present: del out[c]
        parts = []
        if has and total > 0:
            st = small_text(parent, total) if g['unit'] == 'g' else None
            parts.append(st or m_display(g, total, g_apx, None if g_mix else g_cn, g_cw))
        parts += ex
        txt = ' ＋ '.join(parts) or '適量'
        out[parent] = (item[parent]['category'], g['buy'], txt, opt, sc)
        uses_by_parent[parent] = uses
    # 小量：香草、香料未滿 5 公克 → 少許／1 小把
    for c in list(out):
        if c in uses_by_parent or c not in rows: continue
        r = rows[c]
        if BASE.get(c) in ('g', 'ml') and r['has'] and not r['ex']:
            st = small_text(c, r['tot'], BASE.get(c))
            if st: out[c] = (out[c][0], out[c][1], st, out[c][3], out[c][4])
    expected.uses = uses_by_parent
    return out

def flatten_result(res):
    """網頁（node）的合併結果 → {材料名稱 → (分區, 數量文字, 可省)}，順便檢查分區順序"""
    d = {}
    cats = [g['cat'] for g in res['groups']]
    for g in res['groups']:
        for r in g['items']:
            d[r['name']] = (g['cat'], r['amt'], r['opt'])
    return d, cats

# ---------- A 資料完整 ----------
print('== A 資料')
ok(len(data['dishes']) == len(models), f'菜數不一致：頁面 {len(data["dishes"])}、食譜 {len(models)}')
bad_a = 0
for d in data['dishes']:
    want = {c for c, _ in lines_of(models[d['s']])}
    got = {data['con'][l[0]]['k'] for l in d['l']}
    if want != got:
        bad_a += 1; print('  不一致', d['s'], sorted(want ^ got)[:5])
ok(bad_a == 0, f'有 {bad_a} 道菜的材料沒有完整進買菜資料')
ok(all(c['c'] < len(data['cats']) for c in data['con']), '材料的分區編號超出範圍')
ok([c['n'] for c in data['cats']] == cat_order, '分區順序和 D1 分類表不同')
ok(len({d['s'] for d in data['dishes']}) == len(data['dishes']), '菜的代號有重複')
ok(all(len(set(c['k'] for c in data['con'])) == len(data['con']) for _ in [0]), '材料有重複')
ok(sum(1 for c in data['con'] if c['s']) >= 15, '常備材料太少，D1 的 staple 旗標沒讀到')

# ---------- B 10 組菜單 ----------
print('== B 菜單對照（含形態合併與少許）')
MENUS = [
    ['sanbei_ji', 'chao_kongxincai', 'ganbian_sijidou'],
    ['pasta_bianca', 'spaghetti_aglio_olio', 'qing_jiang_yi_da_li_mian'],
    ['fanqie_chaodan', 'fanqie_doufu_tang', 'mapo_doufu'],
    ['baicai_lu', 'yanduxian', 'danchao_fan'],
    ['congbao_niurou', 'hei_hu_jiao_niu_liu', 'shacha_niurou'],
    ['tai_shi_ka_li_ji', 'hongshao_yu', 'jiachang_doufu'],
    ['fan_qie_hong_jiang_yi_da_li_mian', 'yi_shi_fan_qie_mian_bao_tang', 'steak_au_poivre'],
    ['yanduxian'],
    ['hongshao_niurou_mian', 'cong_you_ban_mian', 'danchao_fan', 'pidan_doufu'],
    ['sanbei_ji', 'chao_kongxincai', 'ganbian_sijidou', 'mapo_doufu', 'baicai_lu'],
    # 形態合併：檸檬（汁、皮、片、半顆）、雞蛋（整顆、只取蛋黃）、蒜、薑、鹹檸檬（有疑問，不合）
    ['xi_la_ning_meng_ji_tang', 'ningmeng_ya', 'tangcu_paigu', 'eggs_benedict'],
    # 少許／1 小把：薑絲 3 公克、九層塔 3 公克（兩道加起來 6 公克就不是少許）、香菜 2 大匙、迷迭香（毫升）
    ['si_gua_ge_li', 'xi_xi_li_qie_zi_dun_cai', 'yi_shi_suan_xiang_bai_jiu_ge_li_yi_da_li_mian', 'mi_lu_chao_niu_rou', 'ying_shi_mu_yang_ren_pai'],
    ['xi_xi_li_qie_zi_dun_cai'], ['si_gua_ge_li'], ['ying_shi_mu_yang_ren_pai'],
]
ok(all(s in models for m in MENUS for s in m), '測試菜單裡有不存在的菜')
for k, menu in enumerate(MENUS, 1):
    for on_names in ((), ('ing/soy_sauce', 'ing/salt')):
        on = [CON[c] for c in on_names if c in CON]
        exp = expected(menu, set(on_names))
        res = merge_cli(menu, on)
        got, cats = flatten_result(res)
        want = {v[1]: (v[0], v[2], v[3]) for v in exp.values()}
        ok(set(got) == set(want), f'菜單 {k}{"+常備" if on_names else ""}：材料名稱不同 缺 {sorted(set(want) - set(got))[:4]} 多 {sorted(set(got) - set(want))[:4]}')
        for n in sorted(set(got) & set(want)):
            ok(got[n][0] == want[n][0], f'菜單 {k}：{n} 分區 {got[n][0]} ≠ {want[n][0]}')
            ok(got[n][1] == want[n][1], f'菜單 {k}：{n} 數量 {got[n][1]!r} ≠ 預期 {want[n][1]!r}')
            ok(got[n][2] == want[n][2], f'菜單 {k}：{n} 可省標示不同')
        ok(cats == sorted(cats, key=cat_order.index), f'菜單 {k}：分區順序不對 {cats}')
        ok(res['n'] == len(menu), f'菜單 {k}：道數 {res["n"]}')
        if not on_names:
            stap_in_list = [n for n in got if item.get(next((c for c in item if B.VZH.get(c) == n), ''), {}).get('staple')]
            ok(not stap_in_list, f'菜單 {k}：預設不該列常備材料 {stap_in_list}')
        for n, (_, amt, _) in got.items():
            ok(amt in ('', '適量', SMALL['default_text'], SMALL['handful_text']) or re.search(r'\d', amt), f'菜單 {k}：{n} 數量文字怪怪的：{amt!r}')
    # 適量、少許不加總：只有文字量的材料，不會冒出數字
    qual_only = {c for c in exp if cat_mode[exp[c][0]] == '列量' and exp[c][2] == '適量'}
    for c in qual_only:
        ok(not any(qv(i)[0] for s in menu for cc, i in lines_of(models[s]) if cc == c), f'菜單 {k}：{c} 有數字卻被寫成適量')


# ---------- B3 形態合併與少許（專屬檢查）----------
print('== B3 形態合併與少許')
mem_all = [m['concept'] for g_ in MG['groups'] for m in g_['members']]
amb_all = [c for a_ in MG['ambiguous'] for c in a_['concepts']]
ok(len(mem_all) == len(set(mem_all)), '同一個食材概念不能同時在兩個合併組')
ok(not (set(mem_all) & set(amb_all)), f'有疑問的概念不能在合併組裡：{sorted(set(mem_all) & set(amb_all))}')
ok(set(mem_all) <= set(CON), f'合併組的概念網站沒有：{sorted(set(mem_all) - set(CON))}')
ok(len(MG['groups']) == 6 and len(data['merge']) == 6, f'有把握的合併組應是 6 組（檸檬、蔥、薑、蒜、雞蛋、香菜），實際 {len(MG["groups"])}／{len(data["merge"])}')
ok(all(e.get('basis') and float(e['buy_per_unit']) > 0 for g_ in MG['groups'] for e in g_['conv']), '每一條換算都要有依據（basis）而且大於 0')
ok(all(g_.get('within_dish') in ('max', 'sum') for g_ in MG['groups']), 'within_dish 只能是 max 或 sum')
# 換算依據只留在資料檔：頁面（含內嵌資料）完全沒有依據文字、也沒有「估算」「依據」
bases = [e['basis'] for g_ in MG['groups'] for e in g_['conv'] if len(e['basis']) >= 8]
ok(bases and not any(b_ in html for b_ in bases), '換算依據不該出現在買菜頁')
ok('估算' not in html and '依據' not in html and 'buy_per_unit' not in html, '買菜頁不該有「估算」「依據」等字眼')
# 有疑問不合：每個有疑問的概念（網站上有的）在清單上維持自己的一行，名稱不變，不出現在任何合併行的小字裡
amb_here = [c for c in amb_all if c in CON]
amb_dishes = [d['s'] for d in data['dishes'] if any(data['con'][l[0]]['k'] in amb_all for l in d['l'])]
ok(len(amb_here) >= 10 and len(amb_dishes) >= 20, f'有疑問的概念太少，測不出東西：{len(amb_here)} 個概念、{len(amb_dishes)} 道菜')
big = merge_cli(amb_dishes)
big_items = [it for gp in big['groups'] for it in gp['items']]
names = [it['name'].replace('（可省）', '') for it in big_items]
dups = {n_ for n_, c_ in Counter(names).items() if c_ > 1}
ok(dups <= {'番茄醬', '迷迭香'}, f'清單有同名的兩行：{sorted(dups)}（番茄糊、番茄醬、新鮮與乾燥迷迭香（分區不同），不在這次合併範圍）')
for c in amb_here:
    nm = B.VZH.get(c) or c
    ok(nm in names or nm in {x['name'] for x in big['staples']}, f'有疑問的「{nm}」（{c}）沒有維持自己的一行')
    ok(nm not in {g_['buy'] for g_ in MG['groups']}, f'有疑問的「{nm}」名稱和合併行相同，會被誤認')
dish_names = {models[s_]['name'] for s_ in amb_dishes}
for it in big_items:
    if not it['uses']: continue
    t = it['uses']
    for dn in dish_names: t = t.replace(dn, '')
    ok(not any((B.VZH.get(c) or c) in t for c in amb_here if (B.VZH.get(c) or c) not in ('薑', '蒜', '蔥', '檸檬', '雞蛋')), f'合併行「{it["name"]}」的小字出現有疑問的食材：{it["uses"][:40]}')
ok(any(it['uses'] for it in big_items), '大菜單裡應有至少一行合併行（小字）')
# 鹹檸檬和檸檬分開（檸檬鴨同時有兩者）
dk = flatten_result(merge_cli(['ningmeng_ya']))[0]
ok(dk['鹹檸檬'][1] == '250 公克' and dk['檸檬'][1] == '1 顆', f'檸檬鴨：鹹檸檬 250 公克要自己一行、鮮檸檬 3 片 ≈ 1/4 顆 → 不到 1 寫 1 顆：{dk["鹹檸檬"]} {dk["檸檬"]}')
# 手算（照食譜原文與對照檔的換算）
#  檸檬：希臘檸檬雞湯 同一顆的汁 24 公克×(1/30.4)＝0.79、皮 10 公克×(1/6)＝1.67、1 片×(1/12)＝0.08 → 同一道菜取最多 1.67；
#       檸檬鴨 3 片＝0.25；糖醋排骨 汁 1 顆；班尼迪克蛋 ¼ 顆 → 1.67＋0.25＋1＋0.25＝3.17 → 約 4 顆
#  雞蛋：希臘檸檬雞湯 1 顆；班尼迪克蛋 4 顆（只取蛋黃）＋1 顆，同一道菜相加＝5 → 6 顆
#  蒜：檸檬鴨 250 公克÷3＝83.33 瓣；糖醋排骨 3 瓣 → 86.33 → 約 87 瓣
hm, _ = flatten_result(merge_cli(['xi_la_ning_meng_ji_tang', 'ningmeng_ya', 'tangcu_paigu', 'eggs_benedict']))
ok(hm['檸檬'][1] == '約 4 顆', f'手算 檸檬 3.17 顆 → 約 4 顆：{hm["檸檬"]}')
ok(hm['雞蛋'][1] == '6 顆', f'手算 雞蛋 1＋5 → 6 顆：{hm["雞蛋"]}')
ok(hm['蒜'][1] == '約 87 瓣', f'手算 蒜 86.33 瓣 → 約 87 瓣：{hm["蒜"]}')
ok('檸檬汁' not in hm and '檸檬皮' not in hm and '檸檬片' not in hm and '蛋黃' not in hm, f'檸檬、雞蛋的各種形態應合成一行，不該還有：{[n_ for n_ in ("檸檬汁", "檸檬皮", "檸檬片", "蛋黃") if n_ in hm]}')
hm1 = merge_cli(['xi_la_ning_meng_ji_tang'])
lem1 = [it for gp in hm1['groups'] for it in gp['items'] if it['name'] == '檸檬'][0]
ok(lem1['amt'] == '約 2 顆' and lem1['uses'] == '希臘檸檬雞湯：檸檬汁 24 公克、檸檬皮 10 公克、檸檬片 1 片', f'希臘檸檬雞湯：檸檬 約 2 顆，小字列出每種形態：{lem1["amt"]!r} {lem1["uses"]!r}')
# 少許／1 小把（換算後未滿 5 公克；未滿 5 毫升的新鮮香草）
ok(flatten_result(merge_cli(['si_gua_ge_li']))[0]['薑'][1] == '少許', '薑絲 3 公克 → 少許')
ok(flatten_result(merge_cli(['xi_xi_li_qie_zi_dun_cai']))[0]['九層塔'][1] == '1 小把', '九層塔 3 公克 → 1 小把')
ok(flatten_result(merge_cli(['mi_lu_chao_niu_rou']))[0]['香菜'][1] == '1 小把', '香菜 2 大匙＝2 公克 → 1 小把')
ok(flatten_result(merge_cli(['xi_xi_li_qie_zi_dun_cai', 'yi_shi_suan_xiang_bai_jiu_ge_li_yi_da_li_mian']))[0]['九層塔'][1] == '6 公克', '兩道各 3 公克加起來 6 公克（不到少許）')
sx = flatten_result(merge_cli(['xi_xi_li_qie_zi_dun_cai'], [], 2))[0]['九層塔'][1]
ok(sx in ('少許', '1 小把'), f'換算成 2 人份後九層塔不到 5 公克，應是 1 小把，實際 {sx!r}')
# 邊界：剛好 5 公克不是少許，4.9 才是。改內嵌資料裡薑絲那一行的量來測
def with_ginger(g_amount):
    d2 = json.loads(json.dumps(data))
    dd = next(x for x in d2['dishes'] if x['s'] == 'si_gua_ge_li')
    ln = next(l for l in dd['l'] if d2['con'][l[0]]['k'] == 'ing/ginger')
    ln[1] = g_amount
    if len(ln) > 5: ln[5] = g_amount
    f = Path('/tmp/zd_shop_data_edge.json'); f.write_text(json.dumps(d2, ensure_ascii=False), encoding='utf-8')
    o = subprocess.run(['node', str(ROOT / 'tests/shopping_merge_cli.js'), str(f), json.dumps(['si_gua_ge_li']), '[]', '0'], capture_output=True, text=True)
    return {it['name']: it['amt'] for gp in json.loads(o.stdout)['groups'] for it in gp['items']}['薑']
ok(with_ginger(4.9) == '少許', f'4.9 公克應顯示少許：{with_ginger(4.9)!r}')
ok(with_ginger(5) == '5 公克', f'剛好 5 公克不是少許，應顯示 5 公克：{with_ginger(5)!r}')
ok(with_ginger(5.4) == '約 5 公克', f'5.4 公克不是少許：{with_ginger(5.4)!r}')
# 全部菜：少許／1 小把只出現在香草、香料名單裡的材料；其他材料不會被改成少許
allfew = {}
for d in data['dishes']:
    for gp in merge_cli([d['s']])['groups']:
        for it in gp['items']:
            if it['amt'] in ('少許', '1 小把'): allfew.setdefault(it['name'], set()).add(it['amt'])
okn = {B.VZH.get(c) or c for c in SMALL.get('handful', []) + SMALL.get('pinch', [])}
ok(allfew and set(allfew) <= okn, f'少許／1 小把出現在名單以外的材料：{sorted(set(allfew) - okn)}')
ok(all(v == {SMALL['handful_text']} for k, v in allfew.items() if k in {B.VZH.get(c) or c for c in SMALL['handful']}) , '葉菜類香草只能顯示「1 小把」')
print('  少許／1 小把的材料：', {k: sorted(v) for k, v in sorted(allfew.items())})


# ---------- B4 「1 把」「1 塊」的重量（vocab/unit_estimates.yaml）與新鮮香草的大匙 ----------
print('== B4 沒有重量的量補上重量、香草顯示大匙')
ok(all(e_.get('basis') and float(e_['g']) > 0 and e_.get('precision') in ('estimate', 'usda') for e_ in EST['per_ingredient']), '每一條重量都要有依據（basis）、大於 0、精度是 estimate 或 usda')
ok(all(d_.get('basis') and d_['concepts'] and d_['ml_per_unit'] == 15 and d_['small_ml_per_unit'] == 5 for d_ in EST['display']), '大匙＝15 毫升、小匙＝5 毫升，要有依據')
ok(HERBS <= set(CON), f'香草名單裡有網站沒有的食材：{sorted(HERBS - set(CON))}')
ok(all(BASE[c_] == 'ml' for c_ in HERBS if c_ in BASE), '香草名單的食材基準單位應是毫升')
est_basis = [e_['basis'] for e_ in EST['per_ingredient']] + [d_['basis'] for d_ in EST['display']]
ok(est_basis and not any(b_ in html for b_ in est_basis), '重量的依據不該出現在買菜頁')
ok(not any(w_ in html for w_ in ('unit_estimates', 'ml_per_unit', 'precision')), '買菜頁不該有對照檔的欄位名稱')
# 以前換不了重量的 18 行（掃描資料得來）：現在每一行不是換成重量／數量，就是明確列在 left_as_text 留文字
ESTIMATED = [
    ('ba_bao_dong_gua_zhong', 'ing/jinhua_ham'), ('bi_feng_tang_chao_xie', 'ing/bird_chili'), ('chang_yu_mi_fen', 'ing/celery'),
    ('deng_ying_niu_rou', 'ing/beef_tenderloin'), ('fan_qie_hong_jiang_yi_da_li_mian', 'ing/basil'), ('jia_xiang_niang_ling_yu', 'ing/water_chestnut'),
    ('ke_jia_pen_cai', 'ing/bamboo_shoot'), ('ma_ling_shu_ni', 'ing/bacon'), ('shou_xi_shao', 'ing/scallion'), ('shui_zhu_niu_rou', 'ing/a_choy'),
    ('tai_zhou_shi_bing_tong', 'ing/scallion'), ('wei_tuo_xiao_niu_rou', 'ing/beef'), ('xi_ban_ya_hai_xian_fan', 'ing/chive'),
    ('xi_la_dou_tang', 'ing/parsley'), ('xi_la_kao_yang_pai', 'ing/fresh_rosemary'), ('xia_pidan_shourou_zhou', 'ing/bok_choy'),
    ('zhu_xiang_nan_ri_bao', 'ing/abalone'), ('wei_ye_na_niu_rou_tang_zhu_niu_rou', 'ing/parsley_root')]
LEFT = {(e_['dish'], e_['concept']) for e_ in EST['left_as_text']}
still = set()
for m_ in models.values():
    for c_, i_ in lines_of(m_):
        if cat_mode[item[c_]['category']] != '列量' or c_ not in BASE: continue
        v_, u_ = qv(i_)
        if v_ is not None and to_base(c_, u_, v_)[0] is None: still.add((m_['slug'], c_))
ok(still == LEFT, f'換不了的行應該剛好是 left_as_text 列的：多出 {sorted(still - LEFT)}、列了但其實換得了 {sorted(LEFT - still)}')
for sl_, c_ in ESTIMATED:
    dd_ = next(x for x in data['dishes'] if x['s'] == sl_)
    lns = [l for l in dd_['l'] if data['con'][l[0]]['k'] == c_]
    if (sl_, c_) in LEFT:
        ok(lns and all(l[1] is None and l[3] for l in lns), f'{sl_} {c_}：應留文字不加總：{lns}')
    else:
        ok(lns and all(l[1] is not None and l[1] > 0 for l in lns), f'{sl_} {c_}：應換成重量／數量：{lns}')
# 手算（照食譜原文與 unit_estimates.yaml）
def one(slug, name):
    return flatten_result(merge_cli([slug]))[0][name][1]
ok(one('chang_yu_mi_fen', '芹菜') == '1 把（約 100 公克）', f'芹菜 1 把＝100 公克 → 1 把（約 100 公克）：{one("chang_yu_mi_fen", "芹菜")!r}')
ok(one('xi_la_dou_tang', '巴西里') == '約 8 大匙', f'平葉巴西里 1 小把＝30 公克 ÷（3.8 公克／大匙）≈ 7.9 大匙 → 約 8 大匙：{one("xi_la_dou_tang", "巴西里")!r}')
ok(one('zhu_xiang_nan_ri_bao', '南日鮑') == '4 隻（約 120 公克）', f'南日鮑 4 隻×30 公克 → 4 隻（約 120 公克）：{one("zhu_xiang_nan_ri_bao", "南日鮑")!r}')
ok(one('ba_bao_dong_gua_zhong', '金華火腿') == '約 15 公克', f'金華火腿 1/8 杯×135 公克＝16.9 → 約 15 公克：{one("ba_bao_dong_gua_zhong", "金華火腿")!r}')
ok(one('shou_xi_shao', '蔥') == '4 根', f'蔥 1 包＝4 根：{one("shou_xi_shao", "蔥")!r}')
ok(one('tai_zhou_shi_bing_tong', '蔥') == '2 根', f'蔥 1 小把＝2 根：{one("tai_zhou_shi_bing_tong", "蔥")!r}')
ok(one('fan_qie_hong_jiang_yi_da_li_mian', '新鮮羅勒葉') == '1 小把', '羅勒葉 8 片×0.5 公克＝4 公克 → 1 小把')
ok(one('xi_ban_ya_hai_xian_fan', '細香蔥') == '約 2 大匙', f'細香蔥 5 公克 ÷（3 公克／大匙）＝1.67 大匙 → 約 2 大匙：{one("xi_ban_ya_hai_xian_fan", "細香蔥")!r}')
ok(one('xi_la_kao_yang_pai', B.VZH['ing/fresh_rosemary']) == '約 1 大匙', '迷迭香 2 枝＝2 公克 ÷（1.7 公克／大匙）＝1.2 大匙 → 約 1 大匙')
# 全部菜：每一道單獨挑出來，清單和另一套算法逐行一致；新鮮香草沒有毫升；頁面沒有「估算」
b4_bad, b4_rows, b4_ml = 0, 0, []
for d in data['dishes']:
    got = sorted((n_, v_[1]) for n_, v_ in flatten_result(merge_cli([d['s']]))[0].items())
    exp_ = sorted((v_[1], v_[2]) for c_, v_ in expected([d['s']]).items())
    b4_rows += len(exp_)
    if got != exp_:
        b4_bad += 1
        if b4_bad <= 5: print('  不一致', d['s'], [x for x in got if x not in exp_][:3], [x for x in exp_ if x not in got][:3])
    for n_, t_ in got:
        if n_ in {B.VZH.get(c_) or c_ for c_ in HERBS} and ('毫升' in t_ or '公升' in t_): b4_ml.append((d['s'], n_, t_))
ok(b4_bad == 0, f'有 {b4_bad} 道菜單獨挑時，清單和另一套算法不一致')
ok(not b4_ml, f'新鮮香草不該出現毫升：{b4_ml[:5]}')
big_h = merge_cli([s_ for s_ in models if any(c_ in HERBS for c_, _ in lines_of(models[s_]))])
ok(not any(('毫升' in it['amt'] or '公升' in it['amt']) for gp in big_h['groups'] for it in gp['items'] if it['name'] in {B.VZH.get(c_) or c_ for c_ in HERBS}), '用到香草的全部菜一起挑：香草也不該出現毫升')
print(f'  逐道比對 {len(data["dishes"])} 道菜、{b4_rows} 行；補了重量的行 {len(ESTIMATED) - len(LEFT)}；留文字 {len(LEFT)}')


# ---------- B5 沒有小數、粉類不顯示毫升、數量加重量、薑計數、不到 1 寫 1 ----------
print('== B5 數量文字規則')
def scan_all(n_):
    o = subprocess.run(['node', str(ROOT / 'tests/shopping_scan_cli.js'), str(DATAFILE), str(n_)], capture_output=True, text=True)
    assert o.returncode == 0, o.stderr
    return json.loads(o.stdout)
SC0, SC2 = scan_all(0), scan_all(2)
LIQN = {B.VZH.get(c_) or c_ for c_ in LIQ}
bad_dec, bad_ml, bad_zero, rows5 = [], [], [], 0
for tag_, sc_ in (('一般', SC0), ('2 人份', SC2)):
    for sl_, o_ in sc_.items():
        for nm_, a_, u_ in o_['rows']:
            rows5 += 1
            if re.search(r'\d\.\d', nm_ + a_ + u_): bad_dec.append((tag_, sl_, nm_, a_, u_))
            if ('毫升' in a_ or '公升' in a_) and nm_ not in LIQN: bad_ml.append((tag_, sl_, nm_, a_))
            if re.search(r'(?<![\d/.])0 \S', a_) or '0 ' == a_[:2]: bad_zero.append((tag_, sl_, nm_, a_))
        if re.search(r'\d\.\d', o_['text']): bad_dec.append((tag_, sl_, '可複製文字', re.search(r'.*\d\.\d.*', o_['text']).group(0)))
ok(not bad_dec, f'清單上有小數點：{bad_dec[:6]}（共 {len(bad_dec)} 處）')
ok(not bad_ml, f'粉類、醬料、香草等不是液體的材料出現毫升／公升：{bad_ml[:6]}')
ok(not bad_zero, f'出現「0 個」之類不到 1 的數量：{bad_zero[:6]}')
# 全部菜一起挑（含勾選常備），含換算 2、3 人份：也沒有小數、非液體沒有毫升
allslugs = [d['s'] for d in data['dishes']]
stap_all = [i_ for i_, c_ in enumerate(data['con']) if c_['s']]
for ppl_ in (0, 2, 3):
    rr_ = merge_cli(allslugs, stap_all, ppl_)
    its_ = [it for gp in rr_['groups'] for it in gp['items']]
    ok(not any(re.search(r'\d\.\d', it['amt'] + it['uses']) for it in its_) and not re.search(r'\d\.\d', rr_['text']), f'全部 {len(allslugs)} 道菜一起挑（{ppl_ or "不換算"}）：清單或可複製文字有小數')
    ok(not any(('毫升' in it['amt'] or '公升' in it['amt']) and it['name'] not in LIQN for it in its_), f'全部菜一起挑（{ppl_ or "不換算"}）：非液體出現毫升')
# 基準是毫升的材料都分好類：液體（維持毫升）、香草（只用匙）、其餘（粉類、醬料：匙，量大改公克）
ml_c = sorted(c_ for c_ in BASE if BASE[c_] == 'ml' and c_ in CON)
ok(LIQ <= set(ml_c) and HERBS <= set(ml_c) | set(), f'液體／香草名單的食材應都是基準毫升：{sorted((LIQ | HERBS) - set(ml_c))}')
print(f'  基準毫升的食材 {len(ml_c)} 個：液體 {len(LIQ)}、香草 {len(HERBS & set(ml_c))}、粉類醬料 {len(set(ml_c) - LIQ - HERBS)}：', sorted(B.VZH.get(c_) or c_ for c_ in set(ml_c) - LIQ - HERBS))
for c_ in ml_c:
    if c_ in LIQ: continue
    en_ = data['con'][CON[c_]]
    ok(en_.get('du') is not None, f'{c_}：不是液體，應有匙／公克的顯示設定')
for c_ in LIQ:
    ok(data['con'][CON[c_]].get('du') is None, f'{c_}：液體不該有匙的顯示設定')
# 粉類：太白粉 20 毫升 → 約 1 大匙；改內嵌資料裡該行的量
def with_amount(slug, conc, new_amount, menu=None, people=0):
    d2 = json.loads(json.dumps(data))
    dd = next(x for x in d2['dishes'] if x['s'] == slug)
    ln = next(l for l in dd['l'] if d2['con'][l[0]]['k'] == conc)
    ln[1] = new_amount
    f = Path('/tmp/zd_shop_data_edge2.json'); f.write_text(json.dumps(d2, ensure_ascii=False), encoding='utf-8')
    o = subprocess.run(['node', str(ROOT / 'tests/shopping_merge_cli.js'), str(f), json.dumps(menu or [slug]), '[]', str(people)], capture_output=True, text=True)
    return {it['name']: it['amt'] for gp in json.loads(o.stdout)['groups'] for it in gp['items']}
ok(with_amount('xiaohuanggua_chao_jiding', 'ing/potato_starch', 20)['太白粉'] == '約 1 大匙', f'太白粉 20 毫升 → 約 1 大匙：{with_amount("xiaohuanggua_chao_jiding", "ing/potato_starch", 20)["太白粉"]!r}')
ok(with_amount('xiaohuanggua_chao_jiding', 'ing/potato_starch', 5)['太白粉'] == '1 小匙', '太白粉 5 毫升 → 1 小匙')
ok(with_amount('xiaohuanggua_chao_jiding', 'ing/potato_starch', 2.5)['太白粉'] == '1 小匙', '太白粉 2.5 毫升（不到 1 小匙）→ 1 小匙')
tg_ = with_amount('xiaohuanggua_chao_jiding', 'ing/potato_starch', 150)['太白粉']
ok('公克' in tg_ and '毫升' not in tg_, f'太白粉 150 毫升 → 改公克：{tg_!r}')
# 手算
#  南日鮑：食譜 4 個（隻）、1 隻約 30 公克 → 4 隻（約 120 公克）；份量 2 → 換成 3 人份：6 隻（約 180 公克）
ok(one('zhu_xiang_nan_ri_bao', '南日鮑') == '4 隻（約 120 公克）', f'南日鮑：{one("zhu_xiang_nan_ri_bao", "南日鮑")!r}')
ok(flatten_result(merge_cli(['zhu_xiang_nan_ri_bao'], [], 3))[0]['南日鮑'][1] == '6 隻（約 180 公克）', '南日鮑 3 人份：6 隻（約 180 公克）')
#  薑：竹香南日鮑 薑片 3 片 → 3 片（不是 6.6 公克）；青蒸魚 薑 3 片；兩道一起 6 片；酸菜肚片湯 薑絲 50 公克＋薑片 2 片 → 混合，不能加成片數 → 約 55 公克
ok(flatten_result(merge_cli(['zhu_xiang_nan_ri_bao']))[0]['薑'][1] == '3 片', '薑片 3 片 → 3 片')
ok(flatten_result(merge_cli(['zhu_xiang_nan_ri_bao', 'qingzheng_yu']))[0]['薑'][1] == '6 片', '兩道各 3 片 → 6 片')
ok(flatten_result(merge_cli(['suancai_dupian_tang']))[0]['薑'][1] == '約 55 公克', '薑絲 50 公克＋薑片 2 片（2.2 公克／片）＝54.4 → 約 55 公克')
ok(flatten_result(merge_cli(['zhu_xiang_nan_ri_bao', 'qingzheng_yu'], [], 2))[0]['薑'][1] in ('2 片', '3 片', '約 3 片', '約 2 片', '4 片', '約 4 片', '5 片', '約 5 片'), '換算 2 人份後薑還是片數')
#  大白菜：壽喜燒 1 顆（3 人份）＋鯧魚米粉 1 顆（4 人份）；1 顆 1500 公克（對照檔）→ 2 顆（約 3 公斤）
dc_ = flatten_result(merge_cli(['shou_xi_shao', 'chang_yu_mi_fen']))[0]['大白菜'][1]
ok(dc_ == '2 顆（約 3 公斤）', f'大白菜：1 顆＋1 顆＝2 顆、1500×2＝3000 公克：{dc_!r}')
#  換成 2 人份：壽喜燒 ×2/3＝0.667 顆（1000 公克）、鯧魚米粉 ×2/4＝0.5 顆（750 公克）→ 1.17 顆往上取 2 顆、1750 公克 → 約 1 公斤 800 公克
dc2_ = flatten_result(merge_cli(['shou_xi_shao', 'chang_yu_mi_fen'], [], 2))[0]['大白菜'][1]
ok(dc2_ == '約 2 顆（約 1 公斤 800 公克）', f'大白菜 2 人份：{dc2_!r}')
# 不到 1 寫 1：培根碎 1 小匙＝約 0.1 片 → 1 片；檸檬鴨 3 片檸檬＝0.25 顆 → 1 顆
ok(one('ma_ling_shu_ni', '培根片') == '1 片', f'培根 不到 1 片 → 1 片：{one("ma_ling_shu_ni", "培根片")!r}')
ok(flatten_result(merge_cli(['ningmeng_ya']))[0]['檸檬'][1] == '1 顆', '檸檬 0.25 顆 → 1 顆')
# 食譜原文裡的小數（0.25 小匙、1/8 杯）在小字裡改寫成分數
ok(any('1/4' in o_['text'] or '1/2' in o_['text'] or '1/8' in o_['text'] for o_ in SC0.values()), '小字裡的小數應改寫成分數（1/4、1/2…）')
print(f'  逐行掃描 {rows5} 行（不換算＋2 人份）、可複製文字 {len(SC0) + len(SC2)} 份：沒有小數點；{sum(len(o_["rows"]) for o_ in SC0.values())} 行不換算')


# ---------- B6 食材資料更正：迷迭香名稱、歐芹根不是巴西里（振達核准 2026-12-09）----------
print('== B6 迷迭香、歐芹根')
ING = yaml.safe_load((ROOT / 'vocab/ingredients.yaml').read_text(encoding='utf-8'))
ing_zh = {e_['id']: e_['zh'] for e_ in ING['concepts']}
ok(ing_zh.get('ing/fresh_rosemary') == '迷迭香', f'迷迭香的名稱：{ing_zh.get("ing/fresh_rosemary")!r}')
ok(B.VZH.get('ing/fresh_rosemary') == '迷迭香' and data['con'][CON['ing/fresh_rosemary']]['n'] == '迷迭香', '買菜清單上迷迭香的名稱')
ok(ing_zh.get('ing/parsley_root') == '歐芹根' and ing_zh.get('ing/parsley') == '巴西里', '歐芹根是自己的食材，巴西里維持原名')
ok(item.get('ing/parsley_root', {}).get('category') == '蔬菜', '歐芹根要有買菜分區（蔬菜）')
bad_html = [p_.name for p_ in DOCS.rglob('*.html') if '迷迭月桂' in p_.read_text(encoding='utf-8')]
ok(not bad_html, f'還有頁面寫「迷迭月桂葉」：{bad_html[:5]}')
ok(not any('迷迭月桂' in p_.read_text(encoding='utf-8') for p_ in (ROOT / 'vocab').glob('*.yaml') if p_.name != 'tw_terms.yaml'), '資料檔裡還有「迷迭月桂葉」')
# 歐芹根不在任何香草、少許、合併、有疑問的名單，也沒有被當成巴西里
pr_ = 'ing/parsley_root'
ok(pr_ not in HERBS and pr_ not in SMALL.get('handful', []) and pr_ not in SMALL.get('pinch', []) and pr_ not in MGROUP and pr_ not in amb_all, '歐芹根不該在香草、少許、合併、有疑問的名單裡')
ok(not any(c_ == 'ing/parsley' for c_, i_ in lines_of(models['wei_ye_na_niu_rou_tang_zhu_niu_rou'])), '維也納牛肉湯不該再有巴西里（ing/parsley）這個概念')
ok(sum(1 for m_ in models.values() for c_, _ in lines_of(m_) if c_ == pr_) == 1, '歐芹根只有一道菜用到')
w1_ = flatten_result(merge_cli(['wei_ye_na_niu_rou_tang_zhu_niu_rou']))[0]
ok(w1_.get('歐芹根', (0, 0))[1] == '1 個' and '巴西里' not in w1_, f'維也納牛肉湯：歐芹根 1 個、沒有巴西里：{w1_.get("歐芹根")} {"巴西里" in w1_}')
w2_ = merge_cli(['wei_ye_na_niu_rou_tang_zhu_niu_rou', 'xi_la_dou_tang'])
w2d_ = {it['name']: it for gp in w2_['groups'] for it in gp['items']}
ok(w2d_['巴西里']['amt'] == '約 8 大匙' and w2d_['巴西里']['dishes'] == ['希臘豆湯'] and w2d_['歐芹根']['amt'] == '1 個', f'兩道菜一起挑，歐芹根和巴西里各自一行：{w2d_["巴西里"]["amt"]!r} {w2d_["巴西里"]["dishes"]} {w2d_["歐芹根"]["amt"]!r}')
# 迷迭香：英式牧羊人派、希臘烤羊排的清單行
ok(flatten_result(merge_cli(['xi_la_kao_yang_pai']))[0].get('迷迭香', (0, ''))[1] == '約 1 大匙', '希臘烤羊排：迷迭香 2 枝 → 約 1 大匙')
ok('迷迭香' in flatten_result(merge_cli(['ying_shi_mu_yang_ren_pai']))[0], '英式牧羊人派清單有迷迭香')
# 每道用到這兩樣食材的菜，頁面上的食材名稱（食譜寫的 label）還在
for sl_, nm_ in (('wei_ye_na_niu_rou_tang_zhu_niu_rou', '歐芹根'), ('xi_la_kao_yang_pai', '迷迭香'), ('ying_shi_mu_yang_ren_pai', '迷迭香')):
    pg_ = DOCS / 'recipes' / f'{sl_}.html'
    ok(pg_.exists() and nm_ in pg_.read_text(encoding='utf-8'), f'{sl_} 頁面應有「{nm_}」')


# ---------- B7 迷迭香兩個食材不合併；食譜直接寫公克不加「約」 ----------
print('== B7 迷迭香分開、公克照寫')
def rows_ci(menu, staples_on=(), n_=0):
    r_ = merge_cli(menu, staples_on, n_)
    out_ = []
    for gp in r_['groups']:
        for it in gp['items']:
            out_.append((data['con'][it['ci']]['k'], gp['cat'], it['name'], it['amt']))
    return out_
rm_ = rows_ci(['xi_la_kao_yang_pai', 'ying_shi_mu_yang_ren_pai', 'pu_luo_wang_si_dun_cai', 'yi_shi_dun_niu_rou'])
rs_ = [x for x in rm_ if x[0] in ('ing/fresh_rosemary', 'ing/rosemary')]
ok(len(rs_) == 2 and {x[0] for x in rs_} == {'ing/fresh_rosemary', 'ing/rosemary'}, f'新鮮迷迭香與乾燥迷迭香應各自一行：{rs_}')
ok(all(x[2] == '迷迭香' for x in rs_), f'兩行名稱都是「迷迭香」：{rs_}')
ok({x[0]: x[1] for x in rs_} == {'ing/fresh_rosemary': '蔬菜', 'ing/rosemary': '香辛料'}, f'新鮮在蔬菜、乾燥在香辛料：{rs_}')
ok(not any(g_['key'] in ('rosemary', 'fresh_rosemary') or any(m_['concept'] in ('ing/rosemary', 'ing/fresh_rosemary') for m_ in g_['members']) for g_ in MG['groups']), '迷迭香不該在形態合併組裡')
# 食譜直接寫公克／公斤的行：清單照寫、不加「約」。從食譜原文判斷：列量分區、單位是公克／公斤、基準是毫升
direct = []
for m_ in models.values():
    per_c = {}
    for c_, i_ in lines_of(m_):
        if cat_mode[item[c_]['category']] != '列量' or BASE.get(c_) != 'ml' or c_ in HERBS: continue
        v_, u_ = qv(i_)
        per_c.setdefault(c_, []).append(u_ if v_ is not None else None)
    for c_, us_ in per_c.items():
        if us_ and all(u_ in D.MASS or u_ == 'liang' for u_ in us_): direct.append((m_['slug'], c_))
bad_g, n_g = [], 0
for sl_, c_ in direct:
    rr_ = [x for x in rows_ci([sl_]) if x[0] == c_]
    for x in rr_:
        n_g += 1
        if x[3].startswith('約') or '公克' not in x[3] and '公斤' not in x[3]: bad_g.append((sl_, c_, x[3]))
ok(direct and not bad_g, f'食譜直接寫公克的 {len(direct)} 行有 {len(bad_g)} 行寫了「約」或不是公克：{bad_g[:5]}')
# 反例：食譜寫的是杯、匙（換算來的）就要寫「約」：太白粉 2 大匙
ok(one('hezai_mianxian', '太白粉') == '2 大匙', '太白粉 2 大匙照寫')
ok(one('an_qing_shan_fen_yuan_zi_shao_rou', '地瓜粉') == '300 公克', f'安慶山粉圓子燒肉：地瓜粉 300 公克照寫，不加約：{one("an_qing_shan_fen_yuan_zi_shao_rou", "地瓜粉")!r}')
ok(one('yan_tai_men_zi', '地瓜粉') == '100 公克', '煙台燜子：地瓜粉 100 公克')
g2_ = [x for x in rows_ci(['an_qing_shan_fen_yuan_zi_shao_rou'], [], 2) if x[0] == 'ing/sweet_potato_starch']
sv_ = sv_of('an_qing_shan_fen_yuan_zi_shao_rou')
print(f'  食譜直接寫公克的行 {len(direct)} 行；2 人份（食譜 {sv_} 人）地瓜粉 {g2_}')

# ---------- B2 換算人數 ----------
print('== B2 換算人數')
SV1 = sorted(s for s in models if sv_of(s) == 1)[:3]
ok('xi_la_ning_meng_ji_tang' in models and sv_of('xi_la_ning_meng_ji_tang') == 1, '希臘檸檬雞湯應是 1 人份')
ok(all((d['sv'] or 0) == (sv_of(d['s']) or 0) for d in data['dishes']), '買菜資料的份量和食譜不同')
SCALE_MENUS = MENUS + [['xi_la_ning_meng_ji_tang', 'sanbei_ji', 'chao_kongxincai'], SV1 + ['sanbei_ji'], [s for s in models if sv_of(s) == 4][:2] + [s for s in models if sv_of(s) == 6][:1]]
n_scaled_rows = 0; sc_checked = 0
for k, menu in enumerate(SCALE_MENUS, 1):
    for people in (2, 4):
        exp = expected(menu, set(), people)
        res = merge_cli(menu, [], people)
        got, _ = flatten_result(res)
        want = {v[1]: (v[0], v[2], v[3]) for v in exp.values()}
        ok(set(got) == set(want), f'換算 {k}（{people} 人）：材料名稱不同')
        bad_amt = [n for n in set(got) & set(want) if got[n][1] != want[n][1]]
        ok(not bad_amt, f'換算 {k}（{people} 人）：{len(bad_amt)} 項數量和獨立重算不同，例 {[(n, got[n][1], want[n][1]) for n in bad_amt[:3]]}')
        sc_checked += len(want)
        need = any(factor(s, people) != 1 for s in menu)
        ok(res['scaled'] == need, f'換算 {k}（{people} 人）：有沒有換算的旗標不對')
        ok(('已換算成 %d 人份' % people in res['text']) == need, f'換算 {k}（{people} 人）：複製文字的「已換算成 N 人份」不對')
        scaled_names = {v[1] for v in exp.values() if v[4]}
        for n_, (_, amt, _) in got.items():
            ok(not re.search(r'\d\.\d\d', amt) and not re.search(r'(?<![\d.])0 ', amt), f'換算 {k}：{n_} 數量有怪小數或 0：{amt!r}')
            if n_ in scaled_names and re.search(r'[個顆隻尾根片塊朵罐盒包碗把瓣付]$', amt.split(' ＋ ')[0]):
                ok(re.match(r'^(約 )?\d+(–\d+)? ', amt.split(' ＋ ')[0]) is not None, f'換算 {k}：{n_} 個數單位沒取整數：{amt!r}')
ok(sc_checked > 300, f'換算比對的項目太少 {sc_checked}')
# 不換算（沒帶人數）時，結果和以前完全一樣
ok(merge_cli(['sanbei_ji', 'chao_kongxincai'])['scaled'] is False and '已換算' not in merge_cli(['sanbei_ji'])['text'], '沒帶人數時不該換算')
# 人工抽查：希臘檸檬雞湯 1 人份 → 2 人份，每樣分量剛好 ×2（用食譜原文）
gr0 = flatten_result(merge_cli(['xi_la_ning_meng_ji_tang']))[0]; gr2 = flatten_result(merge_cli(['xi_la_ning_meng_ji_tang'], [], 2))[0]
chk = 0
for n_, (_, a0, _) in gr0.items():
    m0 = re.match(r'^(?:約 )?([\d.]+) (\S+)$', a0)
    if m0:
        m2 = re.match(r'^(?:約 )?([\d.]+) (\S+)$', gr2[n_][1])
        ok(m2 is not None, f'希臘檸檬雞湯 {n_}：2 人份沒有數量 {gr2[n_][1]!r}')
        if not m2: continue
        v0, v2 = float(m0.group(1)), float(m2.group(1)) * (1000 if m2.group(2) in ('公斤', '公升') else 1)
        if v0 == 1 and v2 == 1 and m0.group(2) not in ('公克', '毫升'): continue      # 不到 1 就寫 1，這種不會剛好兩倍
        ok(abs(v2 - 2 * v0) <= (max(5, 0.06 * 2 * v0) if m0.group(2) in ('公克', '毫升') else 0.01), f'希臘檸檬雞湯 {n_}：1 人份 {a0} → 2 人份 {gr2[n_][1]} 不是兩倍'); chk += 1
ok(chk >= 2, f'希臘檸檬雞湯抽查的項目太少 {chk}')   # 檸檬汁、檸檬皮、檸檬片合成 1 行後，有數字的項目由 5 個變 3 個
print(f'  換算比對 {sc_checked} 個項目；希臘檸檬雞湯抽查 {chk} 項')
# 份量 3 → 2：每樣是原本的 2/3（舉三杯雞若份量為 3）
for slug in [s for s in models if sv_of(s) == 3][:1]:
    a0 = flatten_result(merge_cli([slug]))[0]; a2 = flatten_result(merge_cli([slug], [], 2))[0]
    for n_, (_, x0, _) in a0.items():
        mm = re.match(r'^(?:約 )?([\d.]+) (公克|毫升)$', x0); m2 = re.match(r'^(?:約 )?([\d.]+) (公克|毫升)$', a2[n_][1])
        if mm and m2: ok(abs(float(m2.group(1)) - float(mm.group(1)) * 2 / 3) <= max(5, 0.08 * float(mm.group(1))), f'{slug} {n_} 3 人份 {x0} → 2 人份 {a2[n_][1]} 不是 2/3')

# ---------- C 人工抽查（照食譜原文手算）----------
print('== C 人工抽查')
# 抽查 1：三杯雞＋蒜炒空心菜＋乾煸四季豆
#   空心菜原文 225 公克；四季豆 250；九層塔 40；薑 40 公克（三杯雞）＋2（空心菜，由別的單位換算，所以寫約）；豬肉 50
#   油、鹽、醬油、米酒、冰糖、雞粉、味精都是常備，預設不列
g, _ = flatten_result(merge_cli(MENUS[0]))
ok(g['四季豆'][1] == '250 公克', f'抽查1 四季豆 {g["四季豆"]}')
ok(g['九層塔'][1] == '40 公克', f'抽查1 九層塔 {g["九層塔"]}')
ok(g['空心菜'][1] == '225 公克', f'抽查1 空心菜 {g["空心菜"]}')
ok(g['豬肉'][1] == '50 公克', f'抽查1 豬肉 {g["豬肉"]}')
ok(g['帶骨雞腿塊'][1] == '2 包', f'抽查1 帶骨雞腿塊 {g["帶骨雞腿塊"]}')
ok(g['薑'][1] == '40 公克', f'抽查1 薑只有三杯雞的 40 公克，空心菜的「薑絲少許」不加總：{g["薑"]}')
ok('醬油' not in g and '鹽' not in g and '食用油' not in g, '抽查1 常備材料被列進去了')
ok(g['醬油膏'][1] == '' and g['麻油（黑麻油）'][1] == '', '抽查1 只列名稱的材料不該有數量')
ok(g['新鮮辣椒'] == ('蔬菜', '適量', True), f'抽查1 新鮮辣椒「少許、可省」只列名稱：{g["新鮮辣椒"]}')
# 抽查 2：兩道菜都用到同一種材料時要加總
two = merge_cli(['sanbei_ji', 'chao_kongxincai'])
tg, _ = flatten_result(two)
ok(tg['蒜'][1] == '約 16 瓣', f'抽查2 蒜 13⅓ 瓣＋2 瓣 ≈ 15.3 瓣，購買單位「瓣」往上取整數 → 約 16 瓣：{tg["蒜"]}')
one = flatten_result(merge_cli(['sanbei_ji']))[0]
ok(one['蒜'][1] == '約 14 瓣', f'抽查2 單獨三杯雞蒜 40 公克 ≈ 13.3 瓣，往上取整數 → 約 14 瓣：{one["蒜"]}')
# 抽查 3：義大利麵三道，看有沒有把油、鹽、水、黑胡椒（常備）和水排除
pg, _ = flatten_result(merge_cli(MENUS[1]))
ok(not any(n in pg for n in ('水', '食用油', '鹽', '海鹽', '粗鹽', '黑胡椒')), f'抽查3 常備材料沒有排除：{[n for n in ("水", "食用油", "鹽", "海鹽", "粗鹽", "黑胡椒") if n in pg]}')
for must in ('蒜',):
    ok(must in pg, f'抽查3 缺 {must}')
print('  抽查3 義大利麵清單：', {k: v[1] for k, v in pg.items()})

# ---------- D 點擊測試 ----------
print('== D 點擊')
URL = (DOCS / 'shopping.html').resolve().as_uri()
CHROME = os.environ.get('CHROME_BIN') or '/usr/bin/google-chrome'
M1 = MENUS[0]
M1_EXP = {v[1]: v for v in expected(M1).values()}

def rows(pg):
    return pg.evaluate("() => [...document.querySelectorAll('#sl-list .sl-row')].map(li => ({n: li.querySelector('.sl-nm').textContent, a: (li.querySelector('.sl-amt') || {}).textContent || '', g: li.closest('.shop-g').querySelector('h3').textContent}))")

SLUG = {'三杯雞': 'sanbei_ji', '蒜炒空心菜': 'chao_kongxincai', '乾煸四季豆': 'ganbian_sijidou'}

def search_add(pg, term, name):
    """F4b：用首頁的找菜搜尋框找菜，再按卡片上的「加入」。"""
    pg.fill('#q', term); pg.wait_for_timeout(300)
    btn = pg.locator(f'#dish-grid li[data-slug="{SLUG[name]}"]:not([hidden]) .sl-pick')
    ok(btn.count() == 1, f'搜尋「{term}」找不到「{name}」')
    btn.click()

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=CHROME, args=['--no-sandbox'])
    for label, vw, vh in (('桌機 1280', 1280, 900), ('手機 390', 390, 844)):
        ctx = b.new_context(viewport={'width': vw, 'height': vh}, locale='zh-TW', permissions=['clipboard-read', 'clipboard-write'])
        pg = ctx.new_page(); errs = []
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' and 'pinyin' not in m.text and 'Failed to load resource' not in m.text else None)   # 直接開檔案時讀音表載不到是已知現象
        pg.goto(URL); pg.wait_for_load_state('load')
        ok(pg.locator('#sl-app').is_visible(), f'{label}: 有開啟互動功能時頁面要顯示')
        ok(not pg.locator('#sl-listbox').is_visible(), f'{label}: 沒選菜時不該有清單')
        ok('還沒選菜' in pg.locator('#sl-selempty').inner_text(), f'{label}: 空狀態說明不見了')
        # 搜尋與加入
        search_add(pg, '三杯雞', '三杯雞')
        ok(pg.locator('#sl-chips li').count() == 1 and '三杯雞' in pg.locator('#sl-chips').inner_text(), f'{label}: 加入後沒出現在已選的菜')
        cbtn = pg.locator('.sl-pick[data-s="sanbei_ji"]')
        ok(cbtn.inner_text() == '已加入' and cbtn.get_attribute('aria-pressed') == 'true', f'{label}: 已加入的菜卡片按鈕應顯示「已加入」')
        ok(pg.locator('#sl-listbox').is_visible(), f'{label}: 選了菜要出現清單')
        n1 = len(rows(pg))
        search_add(pg, '空心菜', '蒜炒空心菜'); n2 = len(rows(pg))
        search_add(pg, '四季豆', '乾煸四季豆'); n3 = len(rows(pg))
        ok(n1 < n3, f'{label}: 加菜後清單沒變多（{n1}→{n2}→{n3}）')
        ok(pg.locator('#sl-chips li').count() == 3, f'{label}: 應已選 3 道')
        ok('3 道' in pg.locator('#sl-seln').inner_text(), f'{label}: 已選道數沒更新')
        # 清單內容 = 預期
        ui = {r['n'].replace('（可省）', ''): r for r in rows(pg)}
        for nme, v in M1_EXP.items():
            if nme in ui:
                ok(ui[nme]['a'] == v[2] and ui[nme]['g'] == v[0], f'{label}: {nme} 畫面 {ui[nme]["a"]!r}/{ui[nme]["g"]} ≠ 預期 {v[2]!r}/{v[0]}')
        ok(set(ui) == set(M1_EXP), f'{label}: 畫面材料和預期不同 {sorted(set(ui) ^ set(M1_EXP))}')
        ok(any(r['n'] == '蒜' for r in rows(pg)) and sum(1 for r in rows(pg) if r['n'] == '蒜') == 1, f'{label}: 蒜應合併成 1 行')
        # 常備材料：預設不列、勾了才加入
        ok('醬油' not in ui and '食用油' not in ui, f'{label}: 預設就列了常備材料')
        ok(pg.locator('#sl-stapbox').is_visible() and not pg.locator('#sl-stapbox').evaluate('e => e.open'), f'{label}: 常備區應預設收合')
        pg.locator('#sl-stapbox summary').click()
        ok(pg.locator('#sl-stapbox').evaluate('e => e.open'), f'{label}: 點開常備區沒展開')
        sn = pg.locator('.sl-stap').count()
        ok(sn >= 5, f'{label}: 常備區項目太少 {sn}')
        before = len(rows(pg))
        pg.locator('.sl-stap').first.check()
        after = len(rows(pg))
        ok(after == before + 1, f'{label}: 勾常備材料後清單沒加一行 {before}→{after}')
        picked_ci = pg.locator('.sl-stap:checked').first.get_attribute('data-ci')
        picked_name = pg.locator('.sl-stap:checked').first.evaluate("e => e.closest('li').querySelector('.sl-nm').textContent")
        ok(any(r['n'] == picked_name for r in rows(pg)), f'{label}: 勾的常備材料「{picked_name}」沒出現在清單')
        ok(pg.locator('.sl-stap:checked').count() == 1, f'{label}: 重畫後勾選狀態沒保留')
        pg.locator(f'.sl-stap[data-ci="{picked_ci}"]').uncheck()
        ok(len(rows(pg)) == before, f'{label}: 取消勾選後清單沒回復')
        # 已買 + 複製
        pg.locator('#sl-list .sl-row input').first.check()
        bought_name = pg.locator('#sl-list .sl-row').first.locator('.sl-nm').inner_text()
        pg.locator('#sl-copy').click(); pg.wait_for_timeout(200)
        clip = pg.evaluate('navigator.clipboard.readText()')
        ok('已複製' in pg.locator('#sl-copymsg').inner_text(), f'{label}: 複製後沒有提示')
        ok(clip.startswith('買菜清單（3 道菜）：三杯雞、蒜炒空心菜、乾煸四季豆'), f'{label}: 複製內容開頭不對：{clip[:40]!r}')
        ok(bought_name not in clip, f'{label}: 已買的「{bought_name}」不該在複製內容裡')
        ok('□ 四季豆　250 公克' in clip and '【蔬菜】' in clip and '【肉品】' in clip, f'{label}: 複製內容缺分區或品項')
        # 網址帶菜單、重新整理後還在
        ok('#d=sanbei_ji,chao_kongxincai,ganbian_sijidou' in pg.url, f'{label}: 網址沒帶菜單 {pg.url[-60:]}')
        pg.reload(); pg.wait_for_load_state('load')
        ok(pg.locator('#sl-chips li').count() == 3 and len(rows(pg)) == before, f'{label}: 重新整理後沒還原')
        # 移除
        pg.locator('#sl-chips .sl-rm[aria-label="移除 乾煸四季豆"]').click()
        ok(pg.locator('#sl-chips li').count() == 2 and '四季豆' not in {r['n'] for r in rows(pg)}, f'{label}: 移除後清單沒更新')
        ok('已移除' in pg.locator('#sl-status').inner_text(), f'{label}: 移除後沒有提示')
        # 沒有結果
        pg.fill('#q', 'ㄅㄆㄇㄈ嗡嗡嗡'); pg.wait_for_timeout(300)
        ok(pg.locator('.none-hit').is_visible() and pg.locator('#dish-grid li:not([hidden])').count() == 0, f'{label}: 搜尋不到時沒有說明')
        pg.locator('#finder .search-clear').click(); pg.wait_for_timeout(300)
        ok(pg.locator('#q').input_value() == '' and pg.locator('#dish-grid li:not([hidden])').count() == 386, f'{label}: 清除搜尋沒有清掉結果')
        # 全部清空
        pg.locator('#sl-clear').click()
        ok(pg.locator('#sl-chips li').count() == 0 and not pg.locator('#sl-listbox').is_visible() and '#d=' not in pg.url, f'{label}: 全部清空沒清乾淨')
        # 直接用網址帶入
        pg.goto(URL + '#d=pasta_bianca,qing_jiang_yi_da_li_mian,不存在的菜'); pg.reload(); pg.wait_for_load_state('load')
        ok(pg.locator('#sl-chips li').count() == 2, f'{label}: 網址帶菜單應只收有效的菜，實際 {pg.locator("#sl-chips li").count()}')
        uig = {r['n'].replace('（可省）', ''): r for r in rows(pg)}
        ew = {v[1]: v for v in expected(['pasta_bianca', 'qing_jiang_yi_da_li_mian']).values()}
        ok(set(uig) == set(ew) and all(uig[n]['a'] == ew[n][2] for n in ew if n in uig), f'{label}: 網址帶入的清單和預期不同')
        # 換算人數：網址帶 &n=2（一週菜單頁「全部加入」會帶）→ 顯示「已換算成 2 人份」，數量照獨立算法換算；加減菜保留；沒帶就不換算
        SM = ['xi_la_ning_meng_ji_tang', 'sanbei_ji', 'chao_kongxincai']
        pg.goto(URL + '#d=' + ','.join(SM) + '&n=2'); pg.reload(); pg.wait_for_load_state('load')
        ok(pg.locator('#sl-scale').is_visible() and pg.locator('#sl-scale').inner_text() == '已換算成 2 人份', f'{label}: 帶 &n=2 應顯示「已換算成 2 人份」')
        ok(pg.locator('#sl-chips li').count() == 3, f'{label}: 帶 &n=2 的菜單應有 3 道')
        ui2 = {r['n'].replace('（可省）', ''): r for r in rows(pg)}; ew2 = {v[1]: v for v in expected(SM, set(), 2).values()}
        ok(set(ui2) == set(ew2) and all(ui2[n_]['a'] == ew2[n_][2] for n_ in ew2 if n_ in ui2), f'{label}: 換算後的清單和獨立算法不同 {[(n_, ui2[n_]["a"], ew2[n_][2]) for n_ in ew2 if n_ in ui2 and ui2[n_]["a"] != ew2[n_][2]][:3]}')
        ok(pg.evaluate('location.hash').endswith('&n=2'), f'{label}: 網址沒留住 &n=2：{pg.evaluate("location.hash")}')
        pg.locator('#sl-chips .sl-rm[aria-label="移除 蒜炒空心菜"]').click()
        ok(pg.locator('#sl-chips li').count() == 2 and pg.evaluate('location.hash').endswith('&n=2') and pg.locator('#sl-scale').is_visible(), f'{label}: 移除一道後應保留 &n=2 與換算說明')
        pg.locator('#sl-copy').click(); pg.wait_for_timeout(200)
        ok('已換算成 2 人份' in pg.evaluate('navigator.clipboard.readText()'), f'{label}: 複製內容少了「已換算成 2 人份」')
        pg.goto(URL + '#d=' + ','.join(SM)); pg.reload(); pg.wait_for_load_state('load')
        ok(not pg.locator('#sl-scale').is_visible(), f'{label}: 沒帶人數就不該顯示換算說明')
        pg.goto(URL + '#d=sanbei_ji&n=abc'); pg.reload(); pg.wait_for_load_state('load')
        ok(not pg.locator('#sl-scale').is_visible() and pg.locator('#sl-chips li').count() == 1, f'{label}: 壞的人數應被忽略')
        # 形態合併與少許：畫面、小字、行數、已買、複製、換算、加減菜
        HM = ['xi_la_ning_meng_ji_tang', 'ningmeng_ya', 'tangcu_paigu', 'eggs_benedict']
        pg.goto(URL + '#d=' + ','.join(HM)); pg.reload(); pg.wait_for_load_state('load')
        def uses_of(nm):
            return pg.evaluate("(nm) => { const li = [...document.querySelectorAll('#sl-list .sl-row')].find(l => l.querySelector('.sl-nm').textContent.replace('（可省）','') === nm); return li ? ((li.querySelector('.sl-uses') || {}).textContent || '') : null }", nm)
        ui4 = {r['n'].replace('（可省）', ''): r for r in rows(pg)}; ex4 = {v[1]: v for v in expected(HM).values()}
        ok(set(ui4) == set(ex4) and all(ui4[n_]['a'] == ex4[n_][2] for n_ in ex4), f'{label}: 形態合併後的清單和獨立算法不同 {[(n_, ui4.get(n_, {}).get("a"), ex4[n_][2]) for n_ in ex4 if ui4.get(n_, {}).get("a") != ex4[n_][2]][:3]}')
        ok(ui4['檸檬']['a'] == '約 4 顆' and sum(1 for r in rows(pg) if r['n'] == '檸檬') == 1, f'{label}: 檸檬應合成一行「約 4 顆」：{ui4["檸檬"]}')
        ok('鹹檸檬' in ui4, f'{label}: 鹹檸檬（有疑問）應自己一行')
        up = expected.uses
        want_uses = {MGROUP[par][0]['buy']: '；'.join(f'{dn}：' + '、'.join(fs) for dn, fs in lst) for par, lst in up.items()}
        ut = uses_of('檸檬')
        ok(ut == want_uses['檸檬'] and '希臘檸檬雞湯：檸檬汁 24 公克、檸檬皮 10 公克、檸檬片 1 片' in ut and '檸檬鴨：檸檬片 3 片' in ut, f'{label}: 檸檬行底下的小字不對：{ut!r}')
        ok(all('估算' not in (uses_of(n_) or '') for n_ in ui4), f'{label}: 小字不該寫估算')
        ok(pg.locator('#sl-listn').inner_text() == f'（{len(rows(pg))} 種）', f'{label}: 行數「{pg.locator("#sl-listn").inner_text()}」≠ 實際 {len(rows(pg))} 行')
        # 已買（以合併行的編號記錄）：勾檸檬 → 複製內容不含檸檬、重畫（勾常備）後仍勾著
        lem_cb = pg.locator('#sl-list .sl-row', has=pg.locator('.sl-nm', has_text='檸檬')).first.locator('input')
        pg.locator('#sl-copy').click(); pg.wait_for_timeout(200)
        clip4 = pg.evaluate('navigator.clipboard.readText()')
        ok('□ 檸檬　約 4 顆' in clip4 and '　・希臘檸檬雞湯：檸檬汁 24 公克、檸檬皮 10 公克、檸檬片 1 片' in clip4 and '□ 雞蛋　6 顆' in clip4, f'{label}: 複製內容少了合併行或小字：{clip4[:200]!r}')
        ok(clip4.count('□ 檸檬') == 1 and '□ 鹹檸檬' in clip4, f'{label}: 複製內容裡檸檬應只有 1 行，鹹檸檬另列')
        lem_cb.check()
        pg.locator('#sl-stapbox summary').click(); pg.locator('.sl-stap').first.check(); pg.locator('.sl-stap').first.uncheck()
        ok(pg.locator('#sl-list .sl-row', has=pg.locator('.sl-nm', has_text='檸檬')).first.locator('input').is_checked(), f'{label}: 重畫後合併行的「已買」勾選沒保留')
        pg.locator('#sl-copy').click(); pg.wait_for_timeout(200)
        clip5 = pg.evaluate('navigator.clipboard.readText()')
        ok('□ 檸檬　' not in clip5 and '□ 鹹檸檬' in clip5 and '希臘檸檬雞湯：檸檬汁' not in clip5, f'{label}: 勾了已買的檸檬不該在複製內容裡（鹹檸檬不受影響）')
        # 減一道菜：合併行重算；&n=2：和獨立算法相同，且網址、說明保留（一週菜單「全部加入」就是帶 &n=2 進來）
        pg.locator('#sl-chips .sl-rm[aria-label="移除 糖醋排骨"]').click()
        HM3 = [s_ for s_ in HM if s_ != 'tangcu_paigu']
        ui5 = {r['n'].replace('（可省）', ''): r for r in rows(pg)}; ex5 = {v[1]: v for v in expected(HM3).values()}
        ok(set(ui5) == set(ex5) and all(ui5[n_]['a'] == ex5[n_][2] for n_ in ex5), f'{label}: 移除一道菜後合併行沒有重算 {[(n_, ui5.get(n_, {}).get("a"), ex5[n_][2]) for n_ in ex5 if ui5.get(n_, {}).get("a") != ex5[n_][2]][:3]}')
        ok('糖醋排骨' not in uses_of('檸檬'), f'{label}: 移除的菜不該還在小字裡')
        pg.goto(URL + '#d=' + ','.join(HM) + '&n=2'); pg.reload(); pg.wait_for_load_state('load')
        ui6 = {r['n'].replace('（可省）', ''): r for r in rows(pg)}; ex6 = {v[1]: v for v in expected(HM, set(), 2).values()}
        ok(set(ui6) == set(ex6) and all(ui6[n_]['a'] == ex6[n_][2] for n_ in ex6), f'{label}: &n=2 合併後和獨立算法不同 {[(n_, ui6.get(n_, {}).get("a"), ex6[n_][2]) for n_ in ex6 if ui6.get(n_, {}).get("a") != ex6[n_][2]][:3]}')
        ok(pg.locator('#sl-scale').inner_text() == '已換算成 2 人份' and pg.locator('#sl-listn').inner_text() == f'（{len(rows(pg))} 種）', f'{label}: &n=2 的說明或行數不對')
        # 少許：菜單 絲瓜蛤蜊＋西西里茄子燉菜＋蜜露炒牛肉（九層塔、香菜、薑都不到 5 公克）
        SMN = ['si_gua_ge_li', 'xi_xi_li_qie_zi_dun_cai', 'mi_lu_chao_niu_rou']
        pg.goto(URL + '#d=' + ','.join(SMN)); pg.reload(); pg.wait_for_load_state('load')
        ui7 = {r['n'].replace('（可省）', ''): r['a'] for r in rows(pg)}
        ok(ui7.get('薑') == '少許' and ui7.get('九層塔') == '1 小把' and ui7.get('香菜') == '1 小把', f'{label}: 少許／1 小把沒有顯示 {ui7.get("薑")} {ui7.get("九層塔")} {ui7.get("香菜")}')
        pg.locator('#sl-copy').click(); pg.wait_for_timeout(200)
        clip7 = pg.evaluate('navigator.clipboard.readText()')
        ok('□ 薑　少許' in clip7 and '□ 九層塔　1 小把' in clip7 and '□ 香菜　1 小把' in clip7, f'{label}: 複製內容少了少許／1 小把：{clip7[:160]!r}')
        ok(not re.search(r'(薑|九層塔|香菜)　(約 )?[0-4](\.\d)? 公克', clip7), f'{label}: 還有「1.5 公克」這類不好買的量')
        # 版面
        ok(pg.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1'), f'{label}: 頁面橫向溢出')
        hh = pg.locator('.sl-pick').first.evaluate('e => e.getBoundingClientRect().height'); ok(hh >= 44, f'{label}: 加入按鈕高度 {hh}')
        ok(pg.locator('#sl-chips .sl-rm').first.evaluate('e => e.getBoundingClientRect().height') >= 40, f'{label}: 移除按鈕太小')
        ok(pg.locator('#sl-list .sl-row label').first.evaluate('e => e.getBoundingClientRect().height') >= 44, f'{label}: 清單列太矮')
        ok(not errs, f'{label}: 有錯誤訊息 {errs[:2]}')
        ctx.close()
    # 沒有 JavaScript
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, java_script_enabled=False, locale='zh-TW'); pg = ctx.new_page()
    pg.goto(URL); pg.wait_for_load_state('load')
    ok(not pg.locator('#sl-app').is_visible() and '互動功能' in pg.locator('main').inner_text(), '沒有 JavaScript 時要顯示說明並引導到各道菜頁面')
    ctx.close()
    # 導覽
    for label, vw, vh in (('桌機 1280', 1280, 900), ('手機 390', 390, 844)):
        ctx = b.new_context(viewport={'width': vw, 'height': vh}, locale='zh-TW'); pg = ctx.new_page()
        for other in ('index.html', 'seasonings.html', 'conversions.html', 'new.html', 'cuisine-report.html', 'recipes/sanbei_ji.html', 'shopping.html'):
            pg.goto((DOCS / other).resolve().as_uri())
            ln = pg.locator('header.top a.top-conv', has_text='買菜清單')
            ok(ln.count() == 1, f'{label}: {other} 導覽列「買菜清單」應有 1 個，實際 {ln.count()}')
            if other == 'index.html':
                ok(pg.locator('header.top a.top-conv').count() == 7, f'{label}: 首頁導覽按鈕應為 7 個，實際 {pg.locator("header.top a.top-conv").count()}')
            hh = pg.evaluate("document.querySelector('header.top').getBoundingClientRect().height")
            ok(hh <= (114 if vw == 390 else 70) + 1, f'{label}: {other} 導覽列變高了（{hh}px）')
            if other != 'shopping.html':
                ln.first.click(); pg.wait_for_load_state('load')
                ok(pg.url.endswith('shopping.html'), f'{label}: 從 {other} 點「買菜清單」沒進頁面')
        ctx.close()
    b.close()

print(f'檢查 {checked} 項，失敗 {len(fails)} 項')
sys.exit(1 if fails else 0)
