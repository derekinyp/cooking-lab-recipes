"""一週菜單頁（F5）：幫振達排一週七天的晚餐，平日快、週末可以慢，太太不吃辣不吃麻。
規則全放 vocab/weekly_menu_rules.yaml（不動食譜、不加食譜欄位）。這支程式做三件事：
  1. 判斷每道菜能不能排（辣麻、工具、禁用食材、時間）。
  2. 算出每道菜的「主料家族」，給頁面避免連兩天吃同一種主料（沿用 F7 的家族表 vocab/fridge_groups.yaml）。
  3. 產生頁面與嵌進頁面的資料（直接開檔案也能用）。
辣麻的判斷不只看菜的辣度標記：標記是「辣」的不排；標記是不辣或可另外加辣，但食材表裡有
「不可省略」的辣椒、豆瓣醬、花椒這類食材，也不排（資料不一致，列在稽核清單）。"""
import json
import re
from pathlib import Path
import yaml

from fridge import Vocab, dish_needs, strip_paren

ROOT = Path(__file__).resolve().parent.parent
WEEK_HREF = 'week-menu.html'
WEEK_TITLE = '一週菜單'
_Y = getattr(yaml, 'CSafeLoader', yaml.SafeLoader)

# 食材標籤（沒有詞表代號時）出現這些字，也當作辣或麻的線索（只用在稽核）
_TEXT_SPICY = re.compile(r'辣椒|辣油|辣醬|(?<!豌)豆瓣|朝天椒|剁椒|泡椒|辣粉|辣味|辣')
_TEXT_NUMB = re.compile(r'花椒|麻椒|藤椒')
_TEXT_FALSE = re.compile(r'甜不辣|不辣|胡椒|梅林辣醬油|辣根|不加辣')


def load_rules():
    return yaml.load((ROOT / 'vocab' / 'weekly_menu_rules.yaml').read_text(encoding='utf-8'), Loader=_Y)


def load_waits():
    """備料裡的等待時間對照檔（vocab/weekly_prep_wait.yaml）：{slug: {before_min, before_label, after_min, after_label, ...}}。"""
    f = ROOT / 'vocab' / 'weekly_prep_wait.yaml'
    return (yaml.load(f.read_text(encoding='utf-8'), Loader=_Y) or {}).get('dishes', {}) if f.exists() else {}


def spice_mode(m):
    return (m['ov'].get('spice') or {}).get('mode', 'none')


def total_min_of(m):
    v = (m['d'].get('notes') or {}).get('total_min')
    return int(v) if v else None


def heat_hits(m, V, rules, concepts_of):
    """食材表裡「不可省略」的辣或麻食材：[(種類, 食材標籤), ...]。種類：辣、麻。"""
    sp = {V.canon.get(c, c) for c in rules['spicy_concepts']}
    nb = {V.canon.get(c, c) for c in rules['numbing_concepts']}
    hits = []
    for i in m['flat']['ings']:
        if i.get('optional'):
            continue
        cs = [V.canon.get(c, c) for c in concepts_of(i)]
        label = i.get('label') or ''
        if any(c in sp for c in cs):
            hits.append(('辣', label))
        if any(c in nb for c in cs):
            hits.append(('麻', label))
        if not cs or not any(c in sp | nb for c in cs):               # 沒有詞表代號或代號不在清單：看標籤文字
            if not _TEXT_FALSE.search(label):
                if _TEXT_NUMB.search(label):
                    hits.append(('麻', label))
                elif _TEXT_SPICY.search(label):
                    hits.append(('辣', label))
    return hits


def spicy_by_nature(m, V, rules, concepts_of):
    """本來就是辣的菜：菜名帶辣麻字眼，或「可另外加辣」的菜裡有可省略的乾辣椒、花椒、豆瓣醬這類核心辣麻食材。"""
    if any(t in m['name'] for t in rules['spicy_name_terms']):
        return True
    if spice_mode(m) != 'addon':
        return False
    core = {V.canon.get(c, c) for c in rules['defining_heat_concepts']}
    for i in m['flat']['ings']:
        if i.get('optional') and any(V.canon.get(c, c) in core for c in concepts_of(i)):
            return True
    return False


def ineligible_reasons(m, V, rules, concepts_of):
    """不能排進一週菜單的原因（空清單＝可以排）。原因代碼固定，測試用。"""
    why = []
    mode = spice_mode(m)
    if mode == 'separate':
        why.append('spice_separate')
    if mode != 'separate' and heat_hits(m, V, rules, concepts_of):
        why.append('spice_conflict')            # 標記不辣或可另外加辣，食材卻有不可省略的辣麻
    if rules.get('exclude_spicy_by_nature') and mode != 'separate' and spicy_by_nature(m, V, rules, concepts_of):
        why.append('spicy_by_nature')
    bad = rules['forbidden_name_terms']
    text = m['name'] + ''.join((i.get('label') or '') for i in m['flat']['ings'])
    if any(t in text for t in bad):
        why.append('forbidden')
    ok = set(rules['allowed_tools'])
    used = set()
    for a in m['flat']['actions']:
        t = a.get('tool')
        for x in (t if isinstance(t, list) else [t]):
            if x:
                used.add(x)
    if used - ok:
        why.append('tool:' + ','.join(sorted(used - ok)))
    if total_min_of(m) is None:
        why.append('no_time')
    elif total_min_of(m) > rules['weekend_max_min']:
        why.append('too_long')
    return why


def audit_spice(models, V, rules, concepts_of):
    """辣度標記和食材不一致的菜（給回報用，不修）。"""
    out = []
    for m in models:
        mode = spice_mode(m)
        hits = heat_hits(m, V, rules, concepts_of)
        nm = re.search(r'辣|麻(?!油|糬|醬|薯|婆)|花椒|剁椒', m['name'])
        if mode != 'separate' and hits:
            out.append((m['slug'], m['name'], mode, '、'.join(sorted({h[1] for h in hits}))))
        elif mode == 'none' and nm:
            out.append((m['slug'], m['name'], mode, '菜名有辣或麻字，標記卻是不辣'))
    return out


def main_families(m, V, concepts_of):
    """一道菜的主料家族鍵（主料、不可省略；有家族的用家族名，沒有的用食材名）。擇一的食材全部算進去（保守）。"""
    gmem = {}
    for g in V.groups:
        for x in g['members']:
            gmem[V.canon.get(x, x)] = g['name']
        for x in g['generic']:
            gmem[V.canon.get(x, x)] = g['name']
    keys = set()
    for need in dish_needs(m, V, concepts_of):
        for c in need:
            keys.add(gmem.get(c) or strip_paren(V.voc.get(c, {}).get('zh', '')) or c)
    return sorted(keys)


EQ = ['wok', 'pan', 'pot', 'cooker']          # 資料裡用編號：0 炒鍋、1 平底鍋、2 湯鍋、3 電鍋


def is_soup(m, rules):
    return (m['slug'] not in rules['soup_exclude_slugs']) and any(t in m['name'] for t in rules['soup_name_terms'])


def profile(m, rules, waits=None):
    """一道菜的做法拆解：備料幾分鐘（只有手）＋上爐／進電鍋的幾段（鍋具、分鐘）。總和等於食譜的總時間。
    依食譜每個步驟用的工具與時間；某一段沒寫時間，用中位數估；全都沒寫就用總時間的一半平分。"""
    T = total_min_of(m)
    eqmap = rules['equipment_class']
    raw = []
    for a in m['flat']['actions']:
        t = a.get('tool')
        eq = next((eqmap[x] for x in (t if isinstance(t, list) else [t]) if x in eqmap), None)
        if not eq:
            continue
        d = (a.get('params') or {}).get('duration')
        mid = None
        if d and d.get('min_s') is not None:
            mid = (d['min_s'] + (d.get('max_s') if d.get('max_s') is not None else d['min_s'])) / 2 / 60
        if raw and raw[-1][0] == eq:
            # 同一個鍋具連續幾步合成一段：有寫時間的相加；沒寫時間的步驟（例如「放進電鍋」）算 0，全都沒寫才是未知
            a_, b_ = raw[-1][1], mid
            raw[-1][1] = None if (a_ is None and b_ is None) else (a_ or 0) + (b_ or 0)
        else:
            raw.append([eq, mid])
    if not raw:
        return _split_wait({'p': T, 'g': []}, m, waits)
    known = sorted(x for _, x in raw if x is not None)
    if known:
        med = known[len(known) // 2]
        mins = [x if x is not None else med for _, x in raw]
    else:
        mins = [rules['heat_fallback_share'] * T / len(raw)] * len(raw)
    mins = [max(1, int(round(x))) for x in mins]
    while sum(mins) > T and max(mins) > 1:
        mins[mins.index(max(mins))] -= 1
    segs = [[EQ.index(raw[k][0]), mins[k]] for k in range(len(raw))]
    return _split_wait({'p': max(0, T - sum(mins)), 'g': segs}, m, waits)


def _split_wait(pf, m, waits):
    """備料 p ＝ 動手 ＋ 等待（醃、泡、靜置、冷藏、放涼…）。等待由對照檔給（依據在檔裡，頁面不顯示）；等待不算「人要顧」。"""
    e = (waits or {}).get(m['slug'])
    wb = wa = 0; lb = la = ''
    if e:
        wb, wa = int(e.get('before_min') or 0), int(e.get('after_min') or 0)
        lb, la = e.get('before_label') or '等待', e.get('after_label') or '等待'
        if wb + wa > pf['p']:                        # 對照檔不可超過備料總分鐘
            raise ValueError(f"{m['slug']} 等待 {wb + wa} 分鐘超過備料 {pf['p']} 分鐘")
    return {'p': pf['p'] - wb - wa, 'g': pf['g'], 'wb': wb, 'wa': wa, 'wbl': lb if wb else '', 'wal': la if wa else ''}


def build_weekly_data(dishes, region_label, rules=None, concepts_of=None, waits=None):
    """可排進一週菜單的菜（已過濾）與排菜設定。回傳 (嵌進頁面的資料, 被排除的菜 {slug: 原因}, 可排的菜 models)。"""
    rules = rules or load_rules()
    V = Vocab()
    elig, out_why = [], {}
    for m in dishes:
        why = ineligible_reasons(m, V, rules, concepts_of)
        if why:
            out_why[m['slug']] = why
        else:
            elig.append(m)
    fams = {}
    rows = []
    waits = load_waits() if waits is None else waits
    fav = set(rules.get('favorites') or [])
    for m in elig:
        fk = main_families(m, V, concepts_of)
        for k in fk:
            fams.setdefault(k, len(fams))
        pf = profile(m, rules, waits)
        soup = is_soup(m, rules)
        staple = any(t in m['name'] for t in rules['staple_name_terms'])
        row = {'s': m['slug'], 'n': m['name'], 't': total_min_of(m), 'f': list(fk),   # 主料家族用名稱（穩定鍵），不用出現順序編號
               'r': region_label(m), 'fav': 1 if m['slug'] in fav else 0, 'k': 's' if soup else 'd',
               'p': pf['p'], 'g': pf['g'], 'st': 1 if (staple and not soup) else 0,
               'wb': pf['wb'], 'wa': pf['wa'], 'wbl': pf['wbl'], 'wal': pf['wal'],
               'sv': (m['r'].get('servings') or {}).get('value')}
        heat = sum(x for _, x in pf['g'])
        row['q'] = 1 if (soup and (any(e == 3 for e, _ in pf['g']) or heat <= rules['soup_quick_heat_min'])) else 0
        att = [EQ.index(x) for x in rules['attended_equipment']]
        row['h'] = pf['p'] + sum(x for e, x in pf['g'] if e in att)          # 你動手的分鐘數：備料＋要一直顧的炒鍋、平底鍋
        row['rc'] = 1 if (soup and any(e == 3 for e, _ in pf['g'])) else 0    # 有用到電鍋的湯（一晚最多一道）
        row['ec'] = 1 if (soup and pf['g'] and all(e == 3 for e, _ in pf['g'])) else 0   # 每一步都在電鍋（逐步看工具）：才可能提早下鍋
        rows.append(row)
    for key in ('dinner_time', 'earliest_start', 'weekend_earliest_start'):                       # 鐘點格式要對，而且最早開工要早於開飯
        if not re.fullmatch(r'([01]\d|2[0-3]):[0-5]\d', str(rules[key])): raise ValueError(f'規則檔 {key} 不是 HH:MM：{rules[key]!r}')
    _m = lambda s: int(s[:2]) * 60 + int(s[3:])
    for key in ('earliest_start', 'weekend_earliest_start'):
        if _m(str(rules[key])) >= _m(str(rules['dinner_time'])): raise ValueError(f'規則檔 {key} 要早於 dinner_time')
    days = rules['days']
    wk = [d for d in days if d not in rules['weekend_days']]
    nd, ns = int(rules['weeknight_dishes']), int(rules['weeknight_soups'])
    ed, es = int(rules['weekend_dishes']), int(rules['weekend_soups'])
    slots = [['d'] * nd + ['s'] * ns if d in wk else ['d'] * ed + ['s'] * es for d in days]
    cfg = {'days': days, 'weekend': [days.index(d) for d in rules['weekend_days']], 'slots': slots,
           'preferLong': bool(rules['weekend_prefer_long']), 'wdMax': int(rules['weekday_max_min']),
           'weMax': int(rules['weekend_max_min']), 'nightMax': int(rules['weeknight_total_max_min']),
           'oneWok': bool(rules['one_wok_per_night']), 'burners': int(rules['burners']),
           'rice': rules['rice_mode'], 'riceMin': int(rules['rice_cooker_min']),
           'early': bool(rules['early_cooker_soup']), 'dinner': str(rules['dinner_time']),
           'earliest': str(rules['earliest_start']), 'earlyHands': int(rules['early_cooker_hands_max_min']),
           'weHands': int(rules['weekend_night_hands_max_min']), 'weEarliest': str(rules['weekend_earliest_start']),
           'wkExclude': sorted(rules.get('weeknight_exclude_slugs') or []), 'servings': int(rules['menu_servings']),
           'attended': [EQ.index(x) for x in rules['attended_equipment']],
           'favBoost': rules['favorite_boost'], 'longBoost': rules['weekend_long_boost'],
           'soupBoost': rules['soup_quick_boost'], 'stapleW': rules['staple_weight'],
           'eq': ['炒鍋', '平底鍋', '湯鍋', '電鍋']}
    data = {'cfg': cfg, 'fam': [k for k, _ in sorted(fams.items(), key=lambda kv: kv[1])], 'dishes': rows}
    return data, out_why, elig


def week_page(data, pool_html, head, topbar, FOOT, E, asset_href):
    blob = json.dumps(data, ensure_ascii=False, separators=(',', ':')).replace('</', '<\\/')
    c = data['cfg']
    body = f'''{topbar('')}
<main class="wrap">
<header class="hero card"><p class="zd-kicker">{WEEK_TITLE}</p><h1 class="dish-name">這週晚餐吃什麼？</h1>
<p class="intro">幫你排好一週七天的晚餐。每天晚上兩道菜加一道湯配飯。平日每一樣你動手 {c['wdMax']} 分鐘內，整晚你動手約 {c['nightMax']} 分鐘內；週末每一樣 {c['weMax']} 分鐘內，整晚你動手約 {c['weHands']} 分鐘內，最早 {c['weEarliest']} 開始，可以慢慢做。醃、泡、靜置這類等著的時間會寫成「等待」，不算你動手的時間。飯事先煮好，電鍋空著；全程在電鍋、你只動手一下的湯可以提早下電鍋，會寫開飯前幾分鐘要先下；每晚標出「人要顧約幾分鐘」和「從幾點開始」。菜都不辣不麻（或辣和麻可以不放），連兩天不會用到同一種主料。不喜歡就按「換一道」。</p></header>
<noscript><p class="card wk-card">這一頁需要瀏覽器的互動功能才能排菜單，目前好像被關掉了。回到<a href="index.html">全部菜色</a>自己挑菜也可以。</p></noscript>
<div id="wk-app" hidden>
<section class="card wk-card" aria-label="操作">
<div class="shop-actions wk-actions"><button type="button" class="zd-btn zd-btn--primary" id="wk-reroll">重排一週</button>
<a class="zd-btn zd-btn--secondary" id="wk-shop" href="shopping.html">全部加入買菜清單<span id="wk-shopn"></span></a></div>
<p class="finder-tip" id="wk-scale" hidden>已換算成 {c['servings']} 人份</p>
<p class="finder-tip" id="wk-status" role="status" aria-live="polite"></p>
</section>
<ol class="wk-days" id="wk-days" aria-label="一週菜單"></ol>
</div>
</main>
{FOOT}
<ul id="wk-pool" hidden>{pool_html}</ul>
<script type="application/json" id="week-data">{blob}</script>
<script src="{asset_href('', 'weekly.js')}"></script>
</body></html>'''
    return head(f'{WEEK_TITLE}｜振達廚房', '', page=WEEK_HREF) + body
