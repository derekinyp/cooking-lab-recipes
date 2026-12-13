#!/usr/bin/env python3
"""食譜網站產生器：recipes/*.yaml（數字唯一來源）＋ site/content/*.yaml（白話說明，不含新數字）→ build/static-site/ 靜態網站（本機測試用）。
用法：python3 site/build_site.py            # 產生 build/static-site/
      python3 site/build_site.py --fonts    # 另外重做字型子集（需要設計規範原始字型）
"""
import hashlib, html, json, math, os, re, shutil, sys
from pathlib import Path
import yaml
sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'tools'))
import taxonomy as TX
from report_page import report_page, REPORT_HREF
from shopping import shopping_page, build_shopping_data, SHOPPING_HREF, SHOPPING_TITLE
from fridge import fridge_page, build_fridge_data, FRIDGE_HREF, FRIDGE_TITLE
from weekly import week_page, build_weekly_data, WEEK_HREF, WEEK_TITLE

ROOT = Path(__file__).resolve().parent.parent
SITE = ROOT / 'site'
OUT = ROOT / 'build' / 'static-site'  # 舊靜態網站只供本機測試用（不進 git、不發布）；線上是 app/ 的 Cloudflare 動態版
ASSET_VER = 'zd-1.2.1'
E = lambda s: html.escape(str(s), quote=True)

def asset_href(depth, name):
    """靜態檔加上內容雜湊，避免瀏覽器沿用上一版 site.js（篩選欄位改名後舊腳本會讓勾選失效）。"""
    p = SITE / 'static' / name
    if not p.exists():
        return f'{depth}assets/{name}'
    v = hashlib.sha1(p.read_bytes()).hexdigest()[:10]
    return f'{depth}assets/{name}?v={v}'


try:
    import opencc
    _cc = opencc.OpenCC('s2tw')
    # 繁簡同形、會被誤轉的字（例：干二流芡→幹、一面→一麵），不拿來判斷「這句是簡體」
    _AMBIG = set('干台只面后里才余云准几布松占当着征斗冲借制系历丑咸签卷向苏范钟致游注采术朴姜升合谷了志郁据弦恶')
    def s2t(s):
        s = str(s).replace('分钟', '分鐘').replace('小时', '小時')
        if any(c not in _AMBIG and _cc.convert(c) != c for c in s):
            s = _cc.convert(s)
        return s.replace('臺', '台')
except Exception:  # 沒有 opencc 就不轉
    s2t = lambda s: s

# ------------------------------------------------------------------ 詞表
def load_vocab():
    zh, facets = {}, {}
    def walk(o):
        if isinstance(o, dict):
            if isinstance(o.get('id'), str) and 'zh' in o:
                zh[o['id']] = o['zh']
                if 'facets' in o: facets[o['id']] = o['facets']
                if o.get('alt'): VALT[o['id']] = [str(x) for x in o['alt']]
                if o.get('broader'): VBROADER[o['id']] = o['broader']
            for v in o.values(): walk(v)
        elif isinstance(o, list):
            for v in o: walk(v)
    for f in sorted((ROOT / 'vocab').glob('*.yaml')):
        walk(yaml.safe_load(f.read_text(encoding='utf-8')))
    return zh, facets
VALT, VBROADER = {}, {}
VZH, VFACET = load_vocab()

UNIT = {'g': '公克', 'kg': '公斤', 'ml': '毫升', 'l': '公升', 'piece': '個', 'clove': '瓣', 'slice': '片', 'stalk': '根',
        'bicchiere': '杯', 'cucchiaio': '匙', 'tbsp': '大匙', 'tsp': '小匙', 'cup': '杯', 'pack': '包', 'mm': '毫米', 'cm': '公分',
        'whole_bird_piece': '隻', 'bowl': '碗', 'pair': '付', 'box': '盒', 'handful': '把', 'pinch': '撮'}
SPOONISH = {'piece', 'clove', 'slice', 'stalk', 'bicchiere', 'cucchiaio', 'tbsp', 'tsp', 'cup', 'pack'}
PIECE_WORD = [('蛋', '顆'), ('洋蔥', '顆'), ('番茄', '顆'), ('甜椒', '顆'), ('青椒', '顆'), ('紅蔥頭', '顆'), ('檸檬', '顆'),
              ('魚', '尾'), ('瑪芬', '個'), ('牛', '塊'), ('蔥', '根'), ('胡椒粒', '粒'), ('香菇', '朵')]
BURNER_TOOLS = {'tool/wok', 'tool/frying_pan', 'tool/heavy_pot', 'tool/dutch_oven', 'tool/stock_pot', 'tool/clay_pot',
                'tool/saucepan', 'tool/bain_marie'}
LEVEL = {'A': '官方或教科書', 'B': '出版食譜', 'C': '網路食譜'}
CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳'
TAGS = {'quick': ('平日可做（30 分鐘內）', 'ok'), 'mid': ('30–60 分鐘', 'na'), 'long': ('1 小時以上', 'na')}
TW = yaml.safe_load((ROOT / 'vocab' / 'tw_terms.yaml').read_text(encoding='utf-8'))
FORB_RX = re.compile('|'.join(map(re.escape, TW['forbidden_phrases'])) + r'|沒寫|未寫|未註明|未給|來源[①-⑳]')
PUB_DROPPED = []
CN_RX = re.compile('|'.join(t.get('rx') or re.escape(t['cn']) for t in TW['terms']))
def has_cn(s):
    """是不是大陸用語（只能當搜尋別名，不能顯示）。"""
    return bool(CN_RX.search(s2t(str(s))))
# 估算依據、來源缺漏這類「對做菜沒用」的說明：依據留在食譜資料檔（recipes/*.yaml 的 note、status、basis，給 K4b 核對），頁面不顯示。
# 先把「來源建議／照來源的做法」這類開頭拿掉、留下有用的內容；再把整個小句都在講來源或估算依據的刪掉。
BASIS_LEAD = re.compile(r'來源寫[^，；。]{1,12}，就是[^，；。]{1,8}[。；]?|（來源建議）|[照依按]來源的(?:替代)?做法|來源(?:也)?建議|原食譜也寫')
BASIS_CLAUSE = re.compile(
    r'補寫|估算|原文|草稿|存檔|無法核實|家庭改法|推論|'
    r'(?<![味氣要])來源(?:只|也|還)?(?:寫|用|使用|建議|沒|未|標|說|有|提|註|照|的|是|為|以)|'
    r'原食譜.{0,6}沒有|沒給|未給|沒有給|沒寫|未寫|未註明|沒有註明|未標|沒標|這裡以.{1,8}顯示')
PUB_SCRUBBED = []
def scrub_basis(t):
    """回傳拿掉估算依據／來源缺漏說明後的文字；整句都是這類說明就回傳 None。"""
    if not isinstance(t, str) or not t: return t
    x = BASIS_LEAD.sub('', t)
    outs = []
    for sent in x.split('。'):
        parts = re.split(r'([，；])', sent)
        keep = []   # (小句, 它後面原本的標點)
        for i in range(0, len(parts), 2):
            c = parts[i]
            if c.strip() and not BASIS_CLAUSE.search(c): keep.append((c.strip(), parts[i + 1] if i + 1 < len(parts) else ''))
        if keep: outs.append(''.join(c + (sp if j < len(keep) - 1 else '') for j, (c, sp) in enumerate(keep)))
    res = '。'.join(outs) + ('。' if t.endswith('。') and outs else '')
    return res if len(res) >= 2 else None

def pub_ok(t, where=''):
    """說明文字裡有過程用語就整句不顯示（資料該補寫，不是把「沒有」寫給讀者看）。"""
    if isinstance(t, str) and t and not FORB_RX.search(t):   # 原本整句就被擋的照舊整句不顯示，不拿來拆
        t2 = scrub_basis(t)
        if t2 != t and (where, t) not in [(w, o) for w, o, _ in PUB_SCRUBBED]: PUB_SCRUBBED.append((where, t, t2))
        t = t2
    if t and FORB_RX.search(str(t)):
        PUB_DROPPED.append(f'{where}: {t}'); return None
    return t
def pub_list(xs, where=''):
    return [x for x in (pub_ok(x, where) for x in xs or []) if x]
SPICE_LABEL = {'none': '不辣', 'addon': '可另外加辣', 'separate': '辣'}
ALLOW_INCOMPLETE = bool(os.environ.get('ZD_ALLOW_INCOMPLETE'))   # 只在開發中用；正式建置缺總時間就停下來

def total_min(m):
    v = (m['d'].get('notes') or {}).get('total_min')
    try: return int(float(v))
    except (TypeError, ValueError): return None

def time_tag(m):
    t = total_min(m)
    if t is None: return 'long'
    return 'quick' if t <= 30 else 'mid' if t <= 60 else 'long'

def fmt_min(t):
    if t < 60: return f'{t} 分鐘'
    h, r = divmod(t, 60)
    return f'{h} 小時' + (f' {r} 分鐘' if r else '')

def fmt_dur(du):
    """步驟時間：有明確寫法就用，沒有就由 min_s／max_s 算出「約 N 分鐘」。"""
    lo, hi = du.get('min_s'), du.get('max_s')
    if lo is None and hi is None: return None
    def one(x):
        x = float(x)
        if x < 90: return f'{int(round(x))} 秒'
        mi = x / 60
        if mi < 90: return f'{int(round(mi))} 分鐘'
        return f'{int(mi // 60)} 小時' + (f' {int(round(mi % 60))} 分鐘' if round(mi % 60) else '')
    a, b = (lo if lo is not None else hi), (hi if hi is not None else lo)
    if a == b: return '約 ' + one(a)
    ua, ub = one(a), one(b)
    if ua.split(' ')[-1] == ub.split(' ')[-1] and len(ua.split(' ')) == 2 and len(ub.split(' ')) == 2:
        return f'{ua.split(" ")[0]}–{ub}'
    return f'{ua}–{ub}'

FRAC = {0: '', 1/6: '⅙', 1/4: '¼', 1/3: '⅓', 1/2: '½', 2/3: '⅔', 3/4: '¾', 5/6: '⅚'}
def fmt_num(v, unit):
    """數字格式：匙、個這類用分數；克、毫升用整數或一位小數。"""
    if v is None: return None
    if unit in SPOONISH:
        whole = math.floor(v + 1e-9); rest = v - whole
        for f, g in FRAC.items():
            if abs(rest - f) < 0.02:
                if whole and g: return f'{whole}{g}'
                return g or str(whole)
            if abs(rest - 1) < 0.02: return str(whole + 1)
        return f'{v:.2f}'.rstrip('0').rstrip('.')
    if v >= 10: return str(int(round(v)))
    s = f'{v:.1f}'.rstrip('0').rstrip('.')
    return s

def unit_word(unit, label=''):
    if unit == 'piece':
        for k, w in PIECE_WORD:
            if k in label: return w
    return UNIT.get(unit, '')

# ------------------------------------------------------------------ 文字清理
LATIN_PAREN = re.compile(r'[（(][^（）()]*[A-Za-z][^（）()]*[）)]')
def make_cleaner(srcmap):
    code_re = re.compile(r'(?<![A-Za-z0-9])(' + '|'.join(sorted(map(re.escape, srcmap), key=len, reverse=True)) + r')(?![A-Za-z0-9])') if srcmap else None
    def clean(s):
        if s is None: return None
        s = s2t(str(s))
        s = LATIN_PAREN.sub('', s)
        if code_re:
            s = re.sub(r'[（(][^（）()]*?' + code_re.pattern + r'[^（）()]*?[）)]', '', s)
            s = code_re.sub('', s)
        s = s.replace('℃', '°C')
        s = re.sub(r'(?<=[\d\s])cm\b', '公分', s); s = re.sub(r'(?<=[\d\s])mm\b', '毫米', s); s = re.sub(r'(?<=[\d\s])m[lL]\b', '毫升', s)
        s = re.sub(r'\s+(?=[公毫])', ' ', s)
        s = re.sub(r'(公分|毫米|毫升) (?=[\u4e00-\u9fff])', r'\1', s)
        s = re.sub(r'(?:見)?(?:表|附錄) ?[A-Z]?\.?\d+(?:\.\d+)*(?: ?注 ?[a-z])?(?:[／/] ?注 ?[a-z])*', '', s)
        s = re.sub(r'(?:見)?標準 ?\d+(?:\.\d+)+', '', s)
        s = re.sub(r'[（(]\s*[）)]', '', s)
        s = re.sub(r'([，、；：])\1+', r'\1', s)
        s = re.sub(r'[ 　]{2,}', ' ', s)
        return s.strip()
    return clean

# ------------------------------------------------------------------ 食譜攤平
def flatten(d, comp=None, depth=0, out=None):
    if out is None: out = dict(actions=[], ings=[], states={}, comps=[], sources=[])
    out['sources'] += (d.get('recipe') or {}).get('sources') or []
    for c in d.get('components') or []:
        df = c.get('definition')
        if not df: continue
        info = dict(id=c['id'], name=s2t(df['recipe']['name']['zh_hant']), make_ahead=bool(c.get('make_ahead')),
                    parent=comp, depth=depth + 1, output=c['output_as'], shelf=c.get('shelf_life'))
        out['comps'].append(info)
        flatten(df, info, depth + 1, out)
    for i in d.get('ingredients') or []: out['ings'].append(dict(i, _comp=comp))
    for s in d.get('states') or []: out['states'][s['id']] = s
    for a in d.get('actions') or []: out['actions'].append(dict(a, _comp=comp))
    return out

def topo(actions):
    idx = {a['id']: n for n, a in enumerate(actions)}
    prod = {}
    for a in actions:
        for o in a.get('outputs') or []: prod[o] = a['id']
    deps = {a['id']: set() for a in actions}
    for a in actions:
        for x in (a.get('inputs') or []) + (a.get('requires_state') or []):
            if x in prod and prod[x] != a['id']: deps[a['id']].add(prod[x])
        for b in a.get('must_finish_before') or []:
            if b in deps: deps[b].add(a['id'])
    order, done = [], set()
    while len(order) < len(actions):
        ready = [a for a in actions if a['id'] not in done and deps[a['id']] <= done]
        if not ready: raise SystemExit('流程有迴圈')
        nxt = min(ready, key=lambda a: idx[a['id']])
        order.append(nxt); done.add(nxt['id'])
    return order, deps, prod

# ------------------------------------------------------------------ 換算
CONV = yaml.safe_load((SITE / 'conversions.yaml').read_text(encoding='utf-8'))
SEASONINGS = yaml.safe_load((SITE / 'seasonings.yaml').read_text(encoding='utf-8'))
def conv_for(ing):
    q = ing['qty']
    if q.get('unit') != 'g' or q.get('value') is None: return None
    for it in CONV['items']:
        if ing['concept'] in it['concepts']:
            if it.get('only_labels') and not any(l in ing['label'] for l in it['only_labels']): return None
            return it
    return None

def conv_text(grams, it):
    if 'g_per_piece' in it:
        n = grams / it['g_per_piece']
        n = round(n * 2) / 2 if n < 20 else round(n)
        return f'約 {fmt_num(max(n, 0.5), "piece")} {it["piece"]}'
    tb = grams / it['g_per_tbsp']
    if tb >= 8:
        cup = round(tb / 16 * 4) / 4
        return f'約 {fmt_num(cup, "cup")} 杯（量杯）' if cup >= 0.25 else f'約 {fmt_num(round(tb*2)/2, "tbsp")} 大匙'
    if tb >= 1: return f'約 {fmt_num(round(tb * 2) / 2, "tbsp")} 大匙'
    tsp = tb * 3
    if tsp >= 0.25 - 1e-9: return f'約 {fmt_num(max(round(tsp * 4) / 4, 0.25), "tsp")} 小匙'
    return '不到 ¼ 小匙'

# ------------------------------------------------------------------ 一道菜的資料模型
def strip_paren(s):
    return re.sub(r'[（(][^）)]*[）)]', '', s).strip()

def build_model(path):
    d = yaml.safe_load(path.read_text(encoding='utf-8'))
    r = d['recipe']; rid = r['id']
    ov_path = SITE / 'content' / f'{rid}.yaml'
    ov = yaml.safe_load(ov_path.read_text(encoding='utf-8')) if ov_path.exists() else {}
    ov = ov or {}
    flat = flatten(d)
    # 來源編號（同 id 只留一筆）
    srcs, seen = [], set()
    for s in flat['sources']:
        if s['id'] in seen: continue
        seen.add(s['id']); srcs.append(s)
    srcmap = {s['id']: CIRCLED[n] for n, s in enumerate(srcs)}
    clean = make_cleaner(srcmap)
    order, deps, prod = topo(flat['actions'])
    num = {a['id']: n + 1 for n, a in enumerate(order)}
    ings = {i['id']: i for i in flat['ings']}
    comps = {c['id']: c for c in flat['comps']}
    model = dict(d=d, r=r, rid=rid, ov=ov, flat=flat, srcs=srcs, srcmap=srcmap, clean=clean, order=order, deps=deps,
                prod=prod, num=num, ings=ings, comps=comps, name=s2t(r['name']['zh_hant']), slug=rid.split('.')[0])
    model['tag'] = time_tag(model)
    return model


def range_html(q, label):
    mn, mx, u = q.get('min'), q.get('max'), q.get('unit')
    uw = unit_word(u, label)
    a = f'<span class="q" data-v="{mn}" data-u="{u}" data-w="">{fmt_num(mn, u)}</span>' if mn is not None else ''
    b = f'<span class="q" data-v="{mx}" data-u="{u}" data-w="{E(uw)}">{fmt_num(mx, u)} {E(uw)}</span>' if mx is not None else ''
    return a + ('–' if a and b else '') + b

def sug_html(iid, m):
    """目測量：公克數旁邊附「約幾片、幾大匙」，不用標示來源。"""
    o = (m['ov'].get('ing') or {}).get(iid) or {}
    t = o.get('confirmed') or o.get('suggest')
    t = pub_ok(t, iid + ' 目測量') if t else None
    return f'<span class="sug">{E(t)}</span>' if t else ''

def qty_html(ing, m):
    return qty_html0(ing, m) + sug_html(ing['id'], m)

def qty_html0(ing, m):
    q = ing['qty']; v = q.get('value'); u = q.get('unit')
    if v is None and (q.get('min') is not None or q.get('max') is not None):
        return range_html(q, ing['label'])
    if v is not None:
        uw = unit_word(u, ing['label'])
        note = '（義式食譜的杯，沒有固定容量）' if u == 'bicchiere' else '（義式食譜的匙，沒有固定容量）' if u == 'cucchiaio' else ''
        s = f'<span class="q" data-v="{v}" data-u="{u}" data-w="{E(uw)}">{fmt_num(v, u)} {E(uw)}</span>{note}'
        it = conv_for(ing)
        if it:
            s += (f'<span class="cv" data-g="{v}" data-k="{CONV["items"].index(it)}">{E(conv_text(v, it))}</span>')
        return s
    if q.get('qualitative'):
        return f'<span class="qual">{E(m["clean"](q["qualitative"]))}</span>'
    return '<span class="qual">適量</span>'

def step_tool(a, m=None):
    t = a.get('tool') or ''
    so = ((m or {}).get('ov', {}).get('steps') or {}).get(a.get('id')) or {} if m else {}
    if so.get('tool'): return so['tool']
    if m and t in (m['ov'].get('tools') or {}): return m['ov']['tools'][t]
    return VZH.get(t, '')

def pot_name(a, m):
    return re.sub(r'（.*', '', step_tool(a, m))

def uses_burner(a):
    t = a.get('tool')
    if t not in BURNER_TOOLS: return False
    med = (VFACET.get(a.get('technique'), {}) or {}).get('medium')
    return med != 'none'

def lanes(m):
    """爐口分配：同一種鍋視為同一只鍋；只有標了『可同時』的步驟才會同時開火。"""
    order = m['order']
    over = {a['id']: set(a.get('can_overlap') or []) for a in order}
    for a in order:
        for b in list(over[a['id']]):
            if b in over: over[b].add(a['id'])
    pot = {a['id']: pot_name(a, m) for a in order if uses_burner(a)}
    co = {}
    for a, p in pot.items():
        for b in over[a]:
            if b in pot and pot[b] != p:
                co.setdefault(p, set()).add(pot[b]); co.setdefault(pot[b], set()).add(p)
    lane, first = {}, []
    for a in order:
        p = pot.get(a['id'])
        if p and p not in first: first.append(p)
    for p in first:
        used = {lane[q] for q in co.get(p, ()) if q in lane}
        lane[p] = next(n for n in range(1, 9) if n not in used)
    maxc = 0
    for a, p in pot.items():
        s = {p} | {pot[b] for b in over[a] if b in pot}
        maxc = max(maxc, len(s))
    if pot and maxc == 0: maxc = 1
    step_lane = {}
    for a in order:
        if a['id'] in pot: step_lane[a['id']] = ('burner', lane[pot[a['id']]], pot[a['id']])
        elif a.get('tool') == 'tool/electric_cooker': step_lane[a['id']] = ('cooker', 0, '電鍋')
        else: step_lane[a['id']] = ('none', 0, '')
    return step_lane, maxc, over

def lane_badge(l):
    kind, n, tool = l
    if kind == 'burner': return f'<span class="lane lane-b{n}">爐口 {n}・{E(tool)}</span>'
    if kind == 'cooker': return '<span class="lane lane-c">電鍋（不佔爐口）</span>'
    return '<span class="lane lane-n">不用開火</span>'

# ------------------------------------------------------------------ 流程圖
COLW, NODEW, NODEH, ROWH, TOP = 190, 168, 58, 100, 20
def trunc(s, n):
    return s if len(s) <= n else s[:n - 1] + '…'

def step_title(a, m):
    o = (m['ov'].get('steps') or {}).get(a['id']) or {}
    return o.get('title') or m['clean'](a['term'])

def flow_svg(m):
    order, deps, num = m['order'], m['deps'], m['num']
    ids = [a['id'] for a in order]; A = {a['id']: a for a in order}
    row, col, continued, ncol = {}, {}, set(), 0
    for a in order:
        i = a['id']
        row[i] = 1 + max([row[p] for p in deps[i]], default=-1)
        c = None
        for p in sorted(deps[i], key=lambda p: (-row[p], num[p])):
            if p not in continued: c = col[p]; continued.add(p); break
        if c is None: c = ncol; ncol += 1
        col[i] = c
    last = order[-1]['id']
    fin_row = row[last] + 1
    W = ncol * COLW + 20
    H = TOP + (fin_row + 1) * ROWH + 10
    X = lambda c: 10 + c * COLW + COLW / 2
    Y = lambda r: TOP + 26 + r * ROWH
    o = [f'<svg viewBox="0 0 {W} {H}" width="{W}" height="{H}" role="img" aria-labelledby="flow-t" xmlns="http://www.w3.org/2000/svg" style="--fw:{W}">',
         f'<title id="flow-t">{E(m["name"])}流程圖：由上往下，每個方塊是一個步驟，線表示做好的東西交給下一步</title>',
         '<defs><marker id="ah" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" class="fl-ah"/></marker></defs>']
    # 子食譜框
    for c in m['flat']['comps']:
        mem = [i for i in ids if A[i]['_comp'] and (A[i]['_comp']['id'] == c['id'] or (A[i]['_comp'].get('parent') or {}).get('id') == c['id'])]
        if not mem or c['depth'] > 1: continue  # 只畫最外層的醬料框，內層框會和外層標題疊在一起
        c0, c1 = min(col[i] for i in mem), max(col[i] for i in mem)
        r0, r1 = min(row[i] for i in mem), max(row[i] for i in mem)
        inside = [i for i in ids if c0 <= col[i] <= c1 and r0 <= row[i] <= r1 and i not in mem]
        if inside: continue
        pad = 8 + 6 * (2 - min(c['depth'], 2))
        x = 10 + c0 * COLW + pad - 4; y = Y(r0) - 30 - (2 - min(c['depth'], 2)) * 4
        w = (c1 - c0 + 1) * COLW - 2 * pad + 8; h = Y(r1) + NODEH + 12 - y
        o.append(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="14" class="fl-group"/>')
        o.append(f'<text x="{x + 10}" y="{y + 18}" class="fl-glabel">{E(trunc("醬料或配料：" + c["name"] if c["depth"] == 1 else c["name"], int(w / 13)))}</text>')
    # 線
    def edge(x1, y1, x2, y2, chan):
        if abs(x1 - x2) < 1 and chan is None: return f'M{x1},{y1} V{y2 - 2}'
        if chan is None: return f'M{x1},{y1} V{y2 - 16} H{x2} V{y2 - 2}'
        return f'M{x1},{y1} V{y1 + 12} H{chan} V{y2 - 16} H{x2} V{y2 - 2}'
    for i in ids:
        ps = sorted(deps[i], key=lambda p: (col[p], num[p]))
        for k, p in enumerate(ps):
            x1, y1 = X(col[p]), Y(row[p]) + NODEH
            dx = 0 if len(ps) == 1 else (-30 + 60 * k / (len(ps) - 1))
            x2, y2 = X(col[i]) + dx, Y(row[i])
            between = [j for j in ids if j not in (p, i) and row[p] < row[j] < row[i] and (col[j] == col[p] or col[j] == col[i])]
            if col[p] == col[i] and not between: d = edge(x1, y1, x2, y2, None)
            elif row[i] == row[p] + 1 and not between: d = edge(x1, y1, x2, y2, None)
            else:
                side = 1 if col[i] >= col[p] else -1
                chan = X(col[p]) + side * COLW / 2
                d = edge(x1, y1, x2, y2, chan)
            cls = 'fl-edge is-sub' if A[p]['_comp'] else 'fl-edge'
            o.append(f'<path d="{d}" class="{cls}" marker-end="url(#ah)"/>')
    # 方塊
    for i in ids:
        a = A[i]; x = X(col[i]) - NODEW / 2; y = Y(row[i])
        t = step_title(a, m)
        l1 = t if len(t) <= 7 else ((m['ov'].get('steps') or {}).get(i) or {}).get('flow') or VZH.get(a['technique'], trunc(t, 7))
        names = [strip_paren(s2t(m['ings'][x_]['label'])) for x_ in a.get('inputs') or [] if x_ in m['ings']]
        l2 = '、'.join(names) if names else step_tool(a, m)
        kind = 'fl-sub' if a['_comp'] else 'fl-step'
        o.append(f'<a href="#s{num[i]}" class="fl-link"><g class="fl-node {kind}"><rect x="{x}" y="{y}" width="{NODEW}" height="{NODEH}" rx="12"/>'
                 f'<circle cx="{x + 18}" cy="{y + 20}" r="13" class="fl-num"/><text x="{x + 18}" y="{y + 25}" text-anchor="middle" class="fl-numt">{num[i]}</text>'
                 f'<text x="{x + 38}" y="{y + 26}" class="fl-t1">{E(trunc(l1, 8))}</text>'
                 f'<text x="{x + 12}" y="{y + 48}" class="fl-t2">{E(trunc(l2, 11))}</text></g></a>')
    fx, fy = max(X(col[last]), 100), Y(fin_row)
    o.append(f'<path d="M{X(col[last])},{Y(row[last]) + NODEH} V{fy - 16} H{fx} V{fy - 2}" class="fl-edge" marker-end="url(#ah)"/>')
    o.append(f'<g class="fl-node fl-final"><rect x="{fx - 90}" y="{fy}" width="180" height="{NODEH}" rx="12"/>'
             f'<text x="{fx}" y="{fy + 35}" text-anchor="middle" class="fl-t1">{E(trunc("完成：" + m["name"], 12))}</text></g>')
    o.append('</svg>')
    return '\n'.join(o), W

# ------------------------------------------------------------------ 步驟
NO_THERMO = '沒有溫度計時，請照「好了的樣子」判斷。'
def fact(label, val, cls=''):
    if not val or (cls != 'fact-done' and FORB_RX.search(val)): return ''
    return f'<div class="fact {cls}"><dt>{label}</dt><dd>{val}</dd></div>'

DROPPED = []
def zh_only(s, m, where):
    """原文是外文時，改用括號裡的中文說明；沒有中文說明就記下來，要在白話說明檔補。"""
    if not s: return None
    t = m['clean'](s)
    if t and FORB_RX.search(t): return None
    if t and not re.search(r'[A-Za-z]{3,}', t): return t
    zh = re.findall(r'[（(]([^（）()]*)[）)]', s2t(str(s)))
    zh = [z for z in zh if z and not re.search(r'[A-Za-z]{3,}', z)]
    if zh: return '；'.join(zh)
    if not where.endswith((' 火候', ' 時間')): DROPPED.append(f'{m["rid"]} {where}: {s}')   # 火候與時間缺的由補寫處理，不擋建置
    return None

def raw_or_none(s, m, where=''):
    t = zh_only(s, m, where)
    return E(t) if t else None

def state_label(x, m):
    if x in (m['ov'].get('states') or {}): return m['ov']['states'][x]
    st = m['flat']['states'].get(x) or {}
    if st.get('label'): return m['clean'](st['label'])
    for c in m['flat']['comps']:
        if c['output'] == x: return c['name']
    return step_title({a['id']: a for a in m['order']}[m['prod'][x]], m)

def is_heat_step(a):
    return uses_burner(a) or a.get('tool') == 'tool/electric_cooker'

def steps_html(m, step_lane, over):
    out = {}; num = m['num']; ovs = m['ov'].get('steps') or {}
    for a in m['order']:
        i = a['id']; n = num[i]; o = ovs.get(i) or {}; p = a.get('params') or {}
        title = step_title(a, m)
        # 放進去的東西
        ins = []
        for x in a.get('inputs') or []:
            if x in m['ings']:
                ing = m['ings'][x]
                ins.append(f'<li><span class="ing-name">{E(m['clean'](ing["label"]))}</span><span class="ing-qty">{qty_html(ing, m)}</span></li>')
            elif x in m['prod']:
                ins.append(f'<li><span class="ing-name">第 {num[m["prod"][x]]} 步做好的{E(state_label(x, m))}</span><span class="ing-qty"></span></li>')
        heat = pub_ok(o.get('heat'), i + ' 火候') or raw_or_none((p.get('heat') or {}).get('raw'), m, i + ' 火候') or (VZH.get((p.get('heat') or {}).get('level') or '', None))
        dur = pub_ok(o.get('time'), i + ' 時間') or raw_or_none((p.get('duration') or {}).get('raw'), m, i + ' 時間') or fmt_dur(p.get('duration') or {})
        temp = None
        tp = p.get('temperature')
        if tp:
            temp = pub_ok(o.get('temp'), i + ' 溫度') or zh_only(tp.get('raw'), m, i + ' 溫度') or ''
            if tp.get('min_c') is not None or tp.get('max_c') is not None: temp = (temp + '。' if temp else '') + NO_THERMO
        done = pub_list(o.get('done'), i + ' done') if o.get('done') is not None else None
        if done is None:
            done = []
            if o.get('done_extra'): pass
            for c in a.get('completion') or []:
                t = zh_only(c.get('target'), m, i + ' 好了的樣子')
                if t: done.append(f'{m["clean"](c["observe"])}：{t}')
        done = list(done) + pub_list(o.get('done_extra'), i + ' done_extra')
        done_html = '<ul class="done-list">' + ''.join(f'<li>{E(x)}</li>' for x in done) + '</ul>' if done else None
        tips = []
        for k in ('risk', 'constraint', 'control'):
            if a.get(k) and not o.get('hide_' + k):
                t = zh_only(a[k], m, i + ' ' + k)
                if t: tips.append(t)
        ob = a.get('optional_branch')
        if ob and not o.get('hide_branch'):
            t_ = pub_ok(f'可以選擇做（{m["clean"](ob.get("at", ""))}）：{m["clean"](ob.get("action", ""))}', i + ' branch')
            if t_: tips.append(t_)
        tips += pub_list(o.get('tips'), i + ' tips')
        ov_ = sorted(num[b] for b in over.get(i, ()) if b in num)
        par = f'<span class="badge badge-par">可和第 {"、".join(map(str, ov_))} 步同時做</span>' if ov_ else ''
        sub = f'<span class="badge badge-sub">{E(a["_comp"]["name"])}</span>' if a['_comp'] else ''
        tool = step_tool(a, m)
        alt = '' if o.get('tool') else ((m['ov'].get('tool_alts') or {}).get(a.get('tool') or '') or '')
        tool_h = E(tool) + (f'<br><span class="zd-small tool-alt">替代做法：{E(alt)}</span>' if alt else '')
        out[i] = f'''<li class="step{' step-sub' if a['_comp'] else ''}" id="s{n}">
  <label class="step-check"><input type="checkbox" data-step="{n}"><span class="box" aria-hidden="true"></span><span class="zd-visually-hidden">完成第 {n} 步</span></label>
  <div class="step-body">
    <h3 class="step-h"><button type="button" class="step-tog" aria-expanded="true" aria-controls="sd{n}"><span class="step-no">{n}</span><span class="step-t">{E(title)}</span><span class="step-caret" aria-hidden="true"></span></button></h3>
    <p class="step-badges">{lane_badge(step_lane[i])}{sub}{par}</p>
    <div class="step-detail" id="sd{n}">
    {('<ul class="ing-list step-ins">' + ''.join(ins) + '</ul>') if ins else ''}
    <dl class="facts">{fact('用什麼', tool_h) if tool else ''}{fact('火候', heat) if (heat or is_heat_step(a)) else ''}{fact('時間', dur) if (dur or is_heat_step(a) or p.get('duration')) else ''}{fact('溫度', E(temp)) if temp else ''}{fact('好了的樣子', done_html, 'fact-done')}</dl>
    {''.join(f'<p class="tip">{E(t)}</p>' for t in tips)}
    </div>
  </div>
</li>'''
    return out

# ------------------------------------------------------------------ 做菜步驟（時間安排與一步一步做合併）
def phases(m):
    """把步驟分成「可以先做好／先備好／開火做」三段（段內照步驟編號）。"""
    order, deps = m['order'], m['deps']
    anc_burner = {}
    for a in order:
        anc_burner[a['id']] = uses_burner(a) or a.get('tool') == 'tool/electric_cooker' or any(anc_burner[p] for p in deps[a['id']])
    def ahead(a):
        c = a['_comp']
        while c:
            if c['make_ahead']: return c
            c = c.get('parent')
        return None
    prep, early, fire = [], {}, []
    for a in order:
        c = ahead(a)
        if c: early.setdefault(c['name'], []).append(a)
        elif not anc_burner[a['id']]: prep.append(a)
        else: fire.append(a)
    ph = []
    for name, acts in early.items():
        ph.append(('可以先做好', f'{name}：前一天或開火前做好放著', acts))
    if prep: ph.append(('先備好', '不用開火，順序不拘，可以先做', prep))
    if fire: ph.append(('開火做', '照順序做；標「可同時」的才一起做', fire))
    return ph

def cook_html(m, step_lane, maxc, over):
    lis = steps_html(m, step_lane, over)
    burn = m['ov'].get('burners')
    cooker = any(v[0] == 'cooker' for v in step_lane.values())
    summ = f'這道菜同時最多用 <b>{maxc} 口爐</b>' + ('，電鍋不佔爐口' if cooker else '') + '。' if maxc else '這道菜不用開火。'
    body = ''.join(
        f'<li class="cook-phase"><div class="tl-h"><span class="tl-name">{E(a)}</span><span class="tl-sub">{E(b)}</span></div>'
        f'<ol class="steps">{"".join(lis[x["id"]] for x in acts)}</ol></li>' for a, b, acts in phases(m))
    return (f'<p class="burner-sum">{summ}{(" " + E(burn)) if burn else ""}</p>'
            f'<div class="steps-bar"><span class="progress">已完成 0 / {len(m["order"])}</span><button type="button" class="zd-btn zd-btn--quiet reset">清除勾選</button></div>'
            f'<ol class="cook-phases">{body}</ol>')

# ------------------------------------------------------------------ 材料與購物清單
SKIP_SHOP = {'ing/water', 'ing/pan_fond'}
SEASON_ROLES = {'調料', '香料', '油脂', '芡粉', '液體'}
def ing_li(ing, m):
    opt = '（可省）' if ing.get('optional') and '可省' not in ing['label'] else ''
    buy = '（買現成的）' if ing.get('product') and '市售' not in ing['label'] and '購買' not in ing['label'] else ''
    note = pub_ok(((m['ov'].get('ing') or {}).get(ing['id']) or {}).get('note'), m['rid'] + ' ' + ing['id'] + ' note')
    nt = f'<span class="ing-note">{E(note)}</span>' if note else ''
    return f'<li><span class="ing-name">{E(m['clean'](ing["label"]))}{opt}{buy}{nt}</span><span class="ing-qty">{qty_html(ing, m)}</span></li>'

def ingredients_html(m):
    main = [i for i in m['flat']['ings'] if i['_comp'] is None]
    cards = [f'<div class="card ing-col"><h3 class="ing-h">主菜</h3><ul class="ing-list">{"".join(ing_li(i, m) for i in main)}</ul></div>']
    for c in m['flat']['comps']:
        its = [i for i in m['flat']['ings'] if i['_comp'] and i['_comp']['id'] == c['id']]
        if not its: continue
        tag = '可以先做' if c['make_ahead'] else '做菜時一起做'
        parent = f'（{c["parent"]["name"]}裡的一部分）' if c.get('parent') else ''
        cards.append(f'<div class="card ing-col sub-card"><h3 class="ing-h"><span class="sub-dot" aria-hidden="true"></span>{E(c["name"])}</h3>'
                     f'<p class="sub-tag">{tag}{E(parent)}</p><ul class="ing-list">{"".join(ing_li(i, m) for i in its)}</ul></div>')
    return '<div class="ing-grid">' + ''.join(cards) + '</div>'

F14_PATH = SITE / 'report' / 'f14_seasoning.json'
PURCHASE_GROUPS_PATH = ROOT / 'vocab' / 'seasoning_purchase_groups.yaml'
F14_START_IDS = {'鹽': 'ing/salt', '糖': 'ing/white_sugar', '油': 'ing/cooking_oil', '醬油': 'ing/soy_sauce'}
def load_family_staples():
    """家庭常備＝菜系分析「調味料要先備哪些」含蔥薑蒜辣椒版：起點（鹽、糖、油、醬油）加上依序補到轉折點為止的調味料。
    回傳（常備的食材代號集合, 組合代號拆解表）；同一採買品項的別名與等級（seasoning_purchase_groups）一併算常備。"""
    if not F14_PATH.exists(): return set(), {}
    f14 = json.loads(F14_PATH.read_text(encoding='utf-8'))
    v = f14['variants']['with']; k = v.get('knee_step') or 0
    names = set(f14.get('start') or []) | {x['name'] for x in v['steps'][:k]}
    pg = yaml.safe_load(PURCHASE_GROUPS_PATH.read_text(encoding='utf-8')) if PURCHASE_GROUPS_PATH.exists() else {}
    ids = {F14_START_IDS[n] for n in names if n in F14_START_IDS}
    for cid, zh in VZH.items():
        if cid.startswith('ing/') and zh and (strip_paren(zh) or zh) in names: ids.add(cid)
    for g in (pg or {}).get('groups') or []:
        if g['group'] in ids or g.get('name') in names:
            ids.add(g['group']); ids |= {x['code'] for x in g.get('members') or []}
    bundles = {b['code']: b['expand_to'] for b in (pg or {}).get('bundles') or []}
    return ids, bundles
FAMILY_STAPLES, STAPLE_BUNDLES = load_family_staples()
FAMILY_GROUP = '家庭常備'

def is_family_staple(i):
    cs = [i['concept']] if isinstance(i['concept'], str) else list(i['concept'] or [])
    xs = [y for c in cs for y in STAPLE_BUNDLES.get(c, [c])]
    return bool(xs) and all(x in FAMILY_STAPLES for x in xs)

def shopping_html(m):
    groups = {'生鮮與主料': {}, '調味料與乾貨': {}, FAMILY_GROUP: {}}
    for i in m['flat']['ings']:
        con = i['concept'] if isinstance(i['concept'], str) else '+'.join(i['concept'])
        if con in SKIP_SHOP: continue
        g = FAMILY_GROUP if is_family_staple(i) else ('調味料與乾貨' if i['role'] in SEASON_ROLES else '生鮮與主料')
        name = VZH.get(con) or strip_paren(s2t(i['label']))
        if '辣椒油' in i['label']: name = '辣椒油（市售）'
        q = i['qty']; key = (name, q.get('unit') if q.get('value') is not None else None)
        e = groups[g].setdefault(key, dict(name=name, v=0.0, u=q.get('unit'), has=False, qual=[], miss=False, opt=True, label=s2t(i['label']), ids=[]))
        e['ids'].append(i['id'])
        e['opt'] = e['opt'] and bool(i.get('optional'))
        if q.get('value') is not None: e['v'] += q['value']; e['has'] = True
        elif q.get('min') is not None or q.get('max') is not None: e.setdefault('rng', []).append(range_html(q, i['label']))
        elif q.get('qualitative'): e['qual'].append(m['clean'](q['qualitative']))
        else: e['miss'] = True
    out = []
    for g, items in groups.items():
        if not items: continue
        lis = []
        for e in items.values():
            if e['has']:
                uw = unit_word(e['u'], e['label'])
                qty = f'<span class="q" data-v="{round(e["v"], 4)}" data-u="{e["u"]}" data-w="{E(uw)}">{fmt_num(e["v"], e["u"])} {E(uw)}</span>'
            elif e.get('rng'): qty = '、'.join(e['rng'])
            elif e['qual']: qty = E('、'.join(dict.fromkeys(e['qual'])))
            else: qty = '<span class="qual">適量</span>'
            qty += ''.join(dict.fromkeys(sug_html(x, m) for x in e['ids']))
            opt = '（可省）' if e['opt'] else ''
            ck = ' checked' if g == FAMILY_GROUP else ''
            lis.append(f'<li><label><input type="checkbox"{ck}><span>{E(e["name"])}{opt}</span></label><span class="ing-qty">{qty}</span></li>')
        fam = g == FAMILY_GROUP
        note = '<p class="zd-small shop-g-note">家裡通常都有，已先打勾；用完了再取消勾選。</p>' if fam else ''
        out.append(f'<div class="shop-g{" shop-g-family" if fam else ""}"><h3 class="ing-h">{g}</h3>{note}<ul class="shop-list">{"".join(lis)}</ul></div>')
    return ('<div class="card shop"><div class="shop-groups">' + ''.join(out) + '</div>' +
            '<div class="shop-actions"><button type="button" class="zd-btn zd-btn--secondary copy-shop">複製清單</button><span class="shop-msg" role="status" aria-live="polite"></span></div>'
            '<p class="zd-small">同一樣材料在不同步驟用到的量已經加總；選幾人份也會一起換算。複製清單只會帶走還沒打勾的項目。肉、魚請攤商或看包裝上的重量，不用秤。</p></div>')

# ------------------------------------------------------------------ 頁面
SITE_BASE = 'https://derekinyp.github.io/cooking-lab-recipes'
SLOGAN = '成就一桌好菜，溫暖全家的胃'
OG_IMAGE_DEFAULT = f'{SITE_BASE}/assets/icons/og-image.png'
CANVAS_RGB = (0xF6, 0xF1, 0xE7)

def abs_url(page=''):
    page = (page or '').lstrip('/')
    if page in ('', 'index.html'):
        return SITE_BASE + '/'
    return f'{SITE_BASE}/{page}'

def head(title, depth='', *, description=None, page='', image=None, image_alt=None):
    a = f'{depth}assets/{ASSET_VER}'
    icons = f'{depth}assets/icons'
    desc = description or SLOGAN
    canon = abs_url(page)
    img = image or OG_IMAGE_DEFAULT
    if not img.startswith('http'):
        img = f'{SITE_BASE}/{img.lstrip("/")}'
    alt = image_alt or title
    img_type = 'jpeg' if img.endswith(('.jpg', '.jpeg')) else 'png'
    return f'''<!doctype html>
<html lang="zh-Hant-TW"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#203C35">
<meta name="robots" content="noindex,nofollow">
<title>{E(title)}</title>
<meta name="description" content="{E(desc)}">
<link rel="canonical" href="{E(canon)}">
<link rel="icon" href="{icons}/favicon.svg?v=2" type="image/svg+xml">
<link rel="icon" href="{icons}/favicon-32.png?v=2" type="image/png" sizes="32x32">
<link rel="apple-touch-icon" href="{icons}/apple-touch-icon.png?v=2" sizes="180x180">
<meta property="og:type" content="website">
<meta property="og:locale" content="zh_TW">
<meta property="og:site_name" content="振達廚房">
<meta property="og:title" content="{E(title)}">
<meta property="og:description" content="{E(desc)}">
<meta property="og:url" content="{E(canon)}">
<meta property="og:image" content="{E(img)}">
<meta property="og:image:type" content="image/{img_type}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="{E(alt)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="{E(title)}">
<meta name="twitter:description" content="{E(desc)}">
<meta name="twitter:image" content="{E(img)}">
<link rel="stylesheet" href="{a}/fonts/fonts.css">
<link rel="stylesheet" href="{a}/tokens.css">
<link rel="stylesheet" href="{a}/components.css">
<link rel="stylesheet" href="{asset_href(depth, 'site.css')}">
</head>
<body class="zd">'''


# 品牌圖示：炒鍋、蒸籠包子、茶杯線稿（currentColor，顏色由 CSS 指定）
BRAND_MARK = (
    '<svg class="brand-mark" viewBox="0 0 120 88" aria-hidden="true" focusable="false" xmlns="http://www.w3.org/2000/svg">'
    '<g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">'
    '<g transform="rotate(-20 62 30)">'
    '<ellipse cx="62" cy="28" rx="26" ry="6.5"/>'
    '<path d="M36 28c2 20 50 20 52 0"/>'
    '<path d="M38 26L12 8"/>'
    '<path d="M12 8l-4 6"/>'
    '<path d="M88 28h8"/>'
    '<path d="M74 16l6-9" stroke-width="1.6"/>'
    '<path d="M82 18l7-8" stroke-width="1.6"/>'
    '</g>'
    '<path d="M32 48q10-8 20 0"/>'
    '<circle cx="42" cy="42.5" r="2.2"/>'
    '<path d="M24 48h36"/>'
    '<rect x="24" y="48" width="36" height="12" rx="1.2"/>'
    '<path d="M30 56q4-6 8 0M40 56q4-6.5 8 0M50 56q4-6 8 0"/>'
    '<rect x="21" y="60" width="42" height="14" rx="1.2"/>'
    '<path d="M27 65h30M27 70h30" stroke-width="1.5"/>'
    '<path d="M86 50c-2-4 3-6 1-10" stroke-width="1.5"/>'
    '<path d="M94 50c-2-4 3-6 1-9" stroke-width="1.5"/>'
    '<path d="M78 58h28l-4 14q-10 3-20 0z"/>'
    '<path d="M106 61q8 4 0 10"/>'
    '<ellipse cx="92" cy="74" rx="18" ry="3.2"/>'
    '</g></svg>'
)
def topbar(depth='', back=True):
    nav = f'<a class="top-back" href="{depth}index.html">← 全部菜色</a>' if back else ''
    wk = f'<a class="top-conv" href="{depth}{WEEKLY_HREF}">最新食譜</a>' if WEEKLY_HREF else ''
    sea = f'<a class="top-conv" href="{depth}seasonings.html">調味料</a>'
    conv = f'<a class="top-conv" href="{depth}conversions.html">量匙換算</a>'
    rep = f'<a class="top-conv" href="{depth}{REPORT_HREF}">菜系分析</a>'
    shp = f'<a class="top-conv" href="{depth}{SHOPPING_HREF}">{SHOPPING_TITLE}</a>'
    frg = f'<a class="top-conv" href="{depth}{FRIDGE_HREF}">{FRIDGE_TITLE}</a>'
    wkm = f'<a class="top-conv" href="{depth}{WEEK_HREF}">{WEEK_TITLE}</a>'
    links = f'{nav}<div class="top-navwrap"><nav class="top-nav" aria-label="主選單">{wk}{wkm}{shp}{frg}{sea}{conv}{rep}</nav></div><script src="{asset_href(depth, "nav.js")}" defer></script>'
    lockup = (
        f'<a class="brand-lockup" href="{depth}index.html">'
        f'{BRAND_MARK}'
        '<span class="brand-text">'
        '<span class="brand-name">振達廚房</span>'
        '<span class="brand-en">ChenTa&#39;s Kitchen</span>'
        '</span></a>'
    )
    return f'<header class="top"><div class="top-in">{lockup}{links}</div></header>'

WEEKLY_HREF = ''  # 最新一週「每週新增」頁（main() 設定）
FOOT = '<footer class="zd-footer">振達廚房・食譜｜食譜整理自公開來源，各頁底部附參考連結</footer>'

def tag_badge(tag):
    t, cls = TAGS[tag]
    return f'<span class="zd-signal zd-signal--{cls} tag">{t}</span>'

def serving_html(m):
    sv = m['d'].get('serving') or {}
    ovs = m['ov'].get('serving')
    lis = []
    if ovs is not None: lis = pub_list(ovs, m['rid'] + ' serving')
    else:
        for c in sv.get('completion') or []:
            t = m['clean'](c.get('target'))
            if t and not re.search(r'[A-Za-z]{3,}', t):
                lis.append(f'{m["clean"](c["observe"])}：{t}')
    st = sv.get('sensory_target') or {}
    for k, lab in (('color', '顏色'), ('taste', '味道'), ('texture', '口感')):
        if st.get(k):
            t = m['clean'](st[k])
            if not re.search(r'[A-Za-z]{3,}', t): lis.append(f'{lab}：{t}')
    lis = [x for x in (scrub_basis(x) for x in lis) if x and not FORB_RX.search(x)]
    if not lis: return ''
    return f'<section class="block" aria-labelledby="sv-h"><h2 class="h2" id="sv-h">上桌：成品該有的樣子</h2><ul class="card plain-list">{"".join(f"<li>{E(x)}</li>" for x in lis)}</ul></section>'

def sources_html(m):
    lis = []
    for s in m['srcs']:
        if s.get("url"):
            lis.append(f'<li><a href="{E(s["url"])}" target="_blank" rel="noopener noreferrer">{E(s2t(s["title"]))}</a></li>')
        else:
            lis.append(f'<li>{E(s2t(s["title"]))}</li>')
    return '<ol class="src-list">' + ''.join(lis) + '</ol>'

def notes_html(m):
    ov = m['ov']; parts = []; rid = m['rid']
    for key, ttl in (('notes', '做之前先知道'), ('compare', '和別的做法有什麼不同')):
        xs = pub_list(ov.get(key), f'{rid} {key}')
        if xs: parts.append(f'<div class="note-block"><h3 class="h3">{ttl}</h3><ul>' + ''.join(f'<li>{E(x)}</li>' for x in xs) + '</ul></div>')
    return ''.join(parts)

# ------------------------------------------------------------------ 你可能也想做（F13）
ALSO_LIKE_PATH = ROOT / 'vocab' / 'also_like.yaml'
ALSO_LIKE = (yaml.safe_load(ALSO_LIKE_PATH.read_text(encoding='utf-8')) or {}).get('dishes') or {} if ALSO_LIKE_PATH.exists() else {}
ALSO_LIKE_MODELS = {}     # slug → model（main() 建好 models 後填入）
ALSO_LIKE_PLAN = {}

def also_like_html(m):
    """食譜頁最下方的「你可能也想做」：對照檔 vocab/also_like.yaml 列出的相近菜，用首頁同一種卡片（有圖、可點）。沒有相近的菜就不放這一節。"""
    e = ALSO_LIKE.get(m['slug']) or {}
    cards = []
    for r in e.get('recs') or []:
        rm = ALSO_LIKE_MODELS.get(r['slug'])
        if rm is None or r['slug'] == m['slug']: continue
        cards.append(dish_card_html(rm, ALSO_LIKE_PLAN, dish_facets(rm, ALSO_LIKE_PLAN), base='../'))
    if not cards: return ''
    return ('\n<section class="block also-like" aria-labelledby="like-h"><h2 class="h2" id="like-h">你可能也想做</h2>'
            '<p class="lead">做法、口味或主料相近的菜。</p>'
            f'<ul class="dish-grid like-grid">{"".join(cards)}</ul></section>')

def also_html(m):
    """代表菜頁面最下方的「也可以這樣做」：只換主食材的變體不另做頁，在這裡用一兩句寫換什麼、要調整什麼。
    資料來自說明檔 site/content/<rid>.yaml 的 also: [{name, text}]；文字過 pub_ok（過程用語整句不顯示）。"""
    rows = []
    for x in m['ov'].get('also') or []:
        name, text = pub_ok(x.get('name'), m['rid'] + ' also.name'), pub_ok(x.get('text'), m['rid'] + ' also.text')
        if name and text: rows.append(f'<li><b>{E(name)}</b>：{E(text)}</li>')
    if not rows: return ''
    return ('\n<section class="block" aria-labelledby="also-h"><h2 class="h2" id="also-h">也可以這樣做</h2>'
            f'<div class="card notes"><ul class="also">{"".join(rows)}</ul></div></section>')

def two_html(m):
    t = m['ov'].get('two_serving')
    if not t: return ''
    rows = []
    for r in t['rows']:
        two = pub_ok(r.get('two'), m['rid'] + ' two')
        if not two: continue
        rows.append(f'<tr><td>{E(r["item"])}</td><td>{E(r["orig"])}</td><td>{E(two)}</td></tr>')
    if not rows: return ''
    return (f'<section class="block" aria-labelledby="two-h"><h2 class="h2" id="two-h">{E(t.get("title", "兩人份怎麼抓"))}</h2>'
            f'<p class="lead">{E(pub_ok(t.get("intro", ""), m["rid"] + " two.intro") or "")}</p>'
            '<div class="zd-table-wrap card"><table class="zd-table"><thead><tr><th>材料</th><th>食譜寫的</th><th>兩人份</th></tr></thead>'
            f'<tbody>{"".join(rows)}</tbody></table></div></section>')

SCALE_STEPS = (0.5, 1, 1.5, 2)
def fmt_people(v):
    r = round(float(v), 2)
    return str(int(r)) if r == int(r) else f'{r:g}'

def scale_options(m):
    """份量按鈕：依這道菜的基準人數直接寫幾人份（4 人份的菜→2／4／6／8 人份）；沒寫人數才用倍數。"""
    sv = (m['r'].get('servings') or {}).get('value')
    try: base = float(sv) if sv else 0
    except (TypeError, ValueError): base = 0
    if base <= 0: return list(zip(SCALE_STEPS, ('半份', '原份量', '1.5 倍', '2 倍')))
    return [(s, f'{fmt_people(base * s)}人份') for s in SCALE_STEPS]

def servings_text(m):
    sv = m['r'].get('servings') or {}
    if sv.get('value'): return f'{fmt_num(sv["value"], "piece")} 人份'
    return ''


def dish_photo(slug):
    """若 site/static/photos/{slug}.webp 存在就回傳檔名，否則 None。"""
    full = SITE / 'static' / 'photos' / f'{slug}.webp'
    if not full.exists():
        return None
    thumb = f'{slug}.thumb.webp'
    if not (SITE / 'static' / 'photos' / thumb).exists():
        thumb = f'{slug}.webp'
    return {'full': f'{slug}.webp', 'thumb': thumb}

def share_description(m):
    """食譜分享說明：優先用卡片一句話或導言，沒有就用全站標語。"""
    ov = m['ov']
    t = (pub_ok(ov.get('card'), m['rid'] + ' card')
         or pub_ok(ov.get('intro'), m['rid'] + ' intro')
         or pub_ok(m['clean'](m['r'].get('summary') or ''), m['rid'] + ' summary')
         or SLOGAN)
    return re.sub(r'\s+', ' ', str(t)).strip() or SLOGAN

def write_dish_og(slug, dest_dir):
    """把菜色照片做成 1200×630 JPEG，主體置中，方便 LINE 小卡方形裁切。"""
    src = SITE / 'static' / 'photos' / f'{slug}.webp'
    if not src.exists():
        return
    try:
        from PIL import Image
    except ImportError:
        return
    im = Image.open(src).convert('RGB')
    W, H = 1200, 630
    canvas = Image.new('RGB', (W, H), CANVAS_RGB)
    box = 630
    scale = max(box / im.width, box / im.height)
    nw, nh = int(round(im.width * scale)), int(round(im.height * scale))
    im = im.resize((nw, nh), Image.Resampling.LANCZOS)
    left = max(0, (nw - box) // 2)
    top = max(0, (nh - box) // 2)
    im = im.crop((left, top, left + box, top + box))
    canvas.paste(im, ((W - box) // 2, 0))
    dest_dir.mkdir(parents=True, exist_ok=True)
    canvas.save(dest_dir / f'{slug}.og.jpg', 'JPEG', quality=82, optimize=True)

def recipe_page(m):
    ov = m['ov']; r = m['r']
    step_lane, maxc, over = lanes(m)
    svg, W = flow_svg(m)
    cuis = region_label(m)
    variant = pub_ok(ov.get('variant'), m['rid'] + ' variant') or (pub_ok(m['clean'](r.get('variant')), m['rid'] + ' variant') if r.get('variant') else '')
    prep_ahead = pub_ok((m['d'].get('notes') or {}).get('prep_ahead'), m['rid'] + ' prep_ahead')
    store = TX.get_store(ROOT)
    adapted = store.adapted_from(m['slug'], m['name'])
    adapted_note = f'原為{adapted}，家庭版改少油煎' if adapted == '炸' else ''
    photo = dish_photo(m['slug'])
    photo_html = ''
    if photo:
        photo_html = (
            f'<figure class="dish-photo">'
            f'<img src="../assets/photos/{photo["full"]}" width="1152" height="864" '
            f'alt="{E(m["name"])}" decoding="async" fetchpriority="high">'
            f'</figure>'
        )
    body = f'''{topbar('../')}
<main class="wrap">
{photo_html}<header class="hero card">
  <p class="zd-kicker">{E(cuis)}</p>
  <h1 class="dish-name">{E(m['name'])}</h1>
  <p class="tagline">{tag_badge(m['tag'])}{f'<span class="variant">{E(variant)}</span>' if variant else ''}{f'<span class="variant">{E(adapted_note)}</span>' if adapted_note else ''}</p>
  {f'<p class="prep"><b>先準備：</b>{E(prep_ahead)}</p>' if prep_ahead else ''}
  <nav class="jump" aria-label="跳到">{''.join(f'<a href="#{a}">{b}</a>' for a, b in (('ing-h','材料'),('shop-h','購物清單'),('flow-h','流程圖'),('steps-h','做菜步驟'),('src-h','參考食譜')))}</nav>
</header>
<section class="block" aria-labelledby="ing-h"><h2 class="h2" id="ing-h">準備材料</h2>
  <div class="scale" role="group" aria-label="要做幾人份"><span class="scale-k">份量</span>{''.join(f'<button type="button" class="scale-btn" data-s="{s}" aria-pressed="{"true" if s == 1 else "false"}">{lab}</button>' for s, lab in scale_options(m))}</div>
  <p class="zd-small scale-note">選幾人份會一起換算材料和購物清單；火候和時間不變，份量變多時記得換大一點的鍋。公克數旁的「約…」是不用秤也能抓的目測量，<a href="../conversions.html">看量匙換算</a>。</p>
  {ingredients_html(m)}
</section>
{two_html(m)}
<section class="block" aria-labelledby="shop-h"><h2 class="h2" id="shop-h">購物清單</h2>{shopping_html(m)}</section>
<section class="block" aria-labelledby="flow-h"><h2 class="h2" id="flow-h">流程圖：材料怎麼變成一道菜</h2>
  <p class="lead">由上往下看。每個方塊是一個步驟（點方塊可以跳到那一步），線表示做好的東西交給下一步。<span class="legend"><span class="lg lg-step">主菜步驟</span><span class="lg lg-sub">醬料或配料（子食譜）</span></span></p>
  <figure class="card flow"><p class="flow-hint">← 左右滑動看完整流程圖 →</p><div class="flow-scroll" style="--flow-min:{int(W)}px">{svg}</div></figure>
</section>
<section class="block" aria-labelledby="steps-h"><h2 class="h2" id="steps-h">做菜步驟：什麼先做、用哪口爐</h2>
  <p class="lead steps-lead">做完一步就打勾，下一步會自動展開；點步驟名稱可以展開或收起。</p>
  {cook_html(m, step_lane, maxc, over)}
</section>
{serving_html(m)}
{f'<section class="block" aria-labelledby="nt-h"><h2 class="h2" id="nt-h">小提醒</h2><div class="card notes">{notes_html(m)}</div></section>' if notes_html(m) else ''}
<section class="block" aria-labelledby="src-h"><h2 class="h2" id="src-h">參考食譜</h2><div class="card notes">{sources_html(m)}<p class="zd-small">本頁做法整理自以上公開食譜，份量與時間已依家庭廚房調整。</p></div></section>
{also_html(m)}{also_like_html(m)}</main>
{FOOT}
<script>window.ZD_CONV={json.dumps([[it.get('g_per_tbsp'), it.get('g_per_piece'), it.get('piece')] for it in CONV['items']], ensure_ascii=False)};window.ZD_KEY={json.dumps(m['slug'])};</script>
<script src="{asset_href('../', 'site.js')}"></script>
</body></html>'''
    desc = share_description(m)
    og = f'assets/photos/{m["slug"]}.og.jpg' if photo else None
    return head(f'{m["name"]}｜振達廚房', '../', description=desc, page=f'recipes/{m["slug"]}.html', image=og, image_alt=m['name']) + body

# ------------------------------------------------------------------ 首頁找菜：分類與搜尋資料（Taxonomy v2）
FACETS = yaml.safe_load((SITE / 'facets.yaml').read_text(encoding='utf-8'))
FACET_WARN = []
def _chain(cid):
    seen = []
    while cid and cid not in seen:
        seen.append(cid); cid = VBROADER.get(cid)
    return seen

def ing_group(concept):
    l1, _ = TX.get_store(ROOT).ing_taxon(concept)
    if l1 == '其他' and concept != 'ing/rabbit':
        FACET_WARN.append(f'材料「{VZH.get(concept, concept)}」還沒歸到主要材料分類（vocab/ingredient_meta.yaml taxon_l1）')
    return l1

def tech_group(t):
    for c in _chain(t):
        if c in FACETS['technique_ignore']: return None
        for g in FACETS['technique_groups']:
            if c in g['match']: return g['name']
    FACET_WARN.append(f'做法「{VZH.get(t, t)}」還沒歸類（site/facets.yaml）')
    return None

def load_aliases():
    al = {}
    for fn in ('aliases.yaml', 'aliases_extra.yaml'):
        p = SITE / fn
        if p.exists():
            for k, v in (yaml.safe_load(p.read_text(encoding='utf-8')) or {}).items():
                al.setdefault(strip_paren(str(k)), []).extend(str(x) for x in v or [])
    return al

def _concepts(i):
    c = i.get('concept')
    return [x for x in (c if isinstance(c, list) else [c]) if isinstance(x, str)]

CUIS_N, CUIS_WEST = {}, {}
LINE_HOME, LINE_WEST = '中式家常', '歐美經典'
def dish_facets(m, plan):
    """一道菜的分類（Taxonomy v2：全部從單一真相來源算出來）。"""
    store = TX.get_store(ROOT)
    comp_ok = set(FACETS['component_groups'])
    ings = []
    for i in m['flat']['ings']:
        if i.get('role') != '主料' or not i.get('concept'): continue
        for c in _concepts(i):
            g = ing_group(c)
            if i.get('_comp') and g not in comp_ok: continue
            ings.append(g)
    techs = [tech_group(a['technique']) for a in m['flat']['actions']
             if a.get('technique') and (VFACET.get(a['technique']) or {}).get('phase') in ('cook', 'finish')]
    tech_list = list(dict.fromkeys(t for t in techs if t))
    cuis = [FACETS.get('cuisine_labels', {}).get(VZH[c['id']], VZH[c['id']]) for c in m['r'].get('cuisine') or [] if c['id'].startswith('cuisine/') and VZH.get(c['id'])]
    for c in cuis:
        CUIS_N[c] = CUIS_N.get(c, 0) + 1; CUIS_WEST[c] = int(is_west(m, plan))
    crs = store.dish_course(m['slug'], m['name'], set(ings), set(tech_list))
    flavors = store.derive_flavors(m, _concepts)
    cols = store.collection_tags(m['slug'])
    return {'line': [LINE_WEST if is_west(m, plan) else LINE_HOME],
            'ing': list(dict.fromkeys(ings)),
            'course': [crs],
            'tech': tech_list,
            'flavor': flavors,
            'col': cols,
            'cuis': list(dict.fromkeys(cuis)) or ['其他'],
            'grp': region_group(m, plan, cuis),
            'time': [TAGS[m['tag']][0]]}

# 「菜系或地區」篩選（Taxonomy v2）：直接依 recipes/*.yaml 的 recipe.cuisine 與 vocab/cuisines.yaml 階層，
# 不再用收錄階段 phases.yaml 覆蓋真實菜系（41 道川／粵／本幫／東北等名菜回歸原菜系）。
GRP_HOME, GRP_EIGHT, GRP_LOCAL, GRP_JP, GRP_KR, GRP_WEST = (
    TX.GRP_HOME, TX.GRP_EIGHT, TX.GRP_LOCAL, TX.GRP_JP, TX.GRP_KR, TX.GRP_WEST
)
GRP_TOP = list(TX.GRP_TOP)
EIGHT = list(TX.EIGHT)
LOCAL_SUBS = list(TX.LOCAL_SUB_ORDER)
PHASES = yaml.safe_load((SITE / 'phases.yaml').read_text(encoding='utf-8')) if (SITE / 'phases.yaml').exists() else {}
PHASE_WARN = []
GRP_SUBS = {}   # 組 → {細分: 道數}
WEST_OTHER_NAME = '其他歐洲'
MERGE_WEST_OTHER = bool(FACETS.get('merge_west_other_europe'))
WEST_OTHER = set(FACETS.get('west_other_europe') or [])
WEST_AMERICAS_NAME = FACETS.get('west_americas_name') or '美洲'
WEST_AMERICAS = set(FACETS.get('west_americas') or [])
def _nocai(x): return x[:-1] if x.endswith('菜') and len(x) > 2 else x
def region_parts(m, plan=None, labels=None):
    """回傳 (組名, 細分或 None)。唯一來源為 recipes/*.yaml 的 recipe.cuisine 與 vocab/cuisines.yaml。"""
    return TX.get_store(ROOT).resolve_cuisine(m['r'])
def region_group(m, plan, labels):
    """回傳篩選用的標記：組名，和（有細分的組）『組名/細分』。"""
    g, sub = region_parts(m, plan, labels)
    if not sub: return [g]
    GRP_SUBS.setdefault(g, {})[sub] = GRP_SUBS.get(g, {}).get(sub, 0) + 1
    return [g, f'{g}/{sub}']
def region_label(m, plan=None, labels=None):
    """卡片與食譜頁抬頭：台灣家常／川菜／上海本幫菜／日式料理／義大利／其他歐洲／美洲。"""
    g, sub = region_parts(m, plan, labels)
    return sub or g

FACET_GROUPS = [
    ('ing', '主要食材'),
    ('course', '菜型'),
    ('grp', '菜系或地區'),
    ('tech', '做法'),
    ('flavor', '風味'),
    ('time', '要花多少時間'),
]
def facet_order(key, values):
    if key == 'ing': pref = [g['name'] for g in FACETS['ingredient_groups']] + ['其他']
    elif key == 'course': pref = list(FACETS.get('course_order') or TX.COURSE_ORDER)
    elif key == 'tech': pref = [g['name'] for g in FACETS['technique_groups']]
    elif key == 'flavor': pref = list(FACETS.get('flavor_order') or TX.FLAVOR_ORDER)
    elif key == 'time': pref = [TAGS[k][0] for k in TAGS]
    else: pref = []
    if key == 'cuis':  # 中式在前、歐美在後，各自依道數多到少
        return sorted(values, key=lambda v: (CUIS_WEST.get(v, 0), -CUIS_N.get(v, 0), v))
    return sorted(values, key=lambda v: (pref.index(v) if v in pref else len(pref), v))

PINYIN = {c: k for k, v in json.loads((SITE / 'static' / 'pinyin.json').read_text(encoding='utf-8')).items() for c in v}
def to_py(s):
    """讀音字串：每個字一個讀音，用空白隔開；讀音表沒有的字略過。"""
    return ' '.join(PINYIN[c] for c in s if c in PINYIN)

try:
    _t2s = opencc.OpenCC('t2s').convert
except Exception:
    _t2s = lambda s: s

def search_record(m, al):
    name = m['name']; base = strip_paren(name)
    alias_all = list(dict.fromkeys(a for a in al.get(base, []) + al.get(name, []) if a != name))
    alias = [a for a in alias_all if not has_cn(a)]          # 可以顯示的別名
    alias_hid = [a for a in alias_all if has_cn(a)]          # 大陸說法：只拿來搜尋，不顯示
    ings = []; mains = []; ing_alt = []
    for i in m['flat']['ings']:
        if i.get('role') == '主料' and i.get('concept'):
            mains += [strip_paren(i.get('label') or '')] + [strip_paren(VZH.get(c, '')) for c in _concepts(i)] + [a for c in _concepts(i) for a in VALT.get(c, [])]
        if i.get('role') not in ('主料', '輔料') or not i.get('concept'): continue
        if i.get('_comp') and i.get('role') != '主料': continue
        ings += [strip_paren(i.get('label') or '')] + re.findall(r'[（(]([^）)]+)[）)]', i.get('label') or '')
        for c in _concepts(i):
            ings += [strip_paren(VZH.get(c, ''))]
            for a_ in VALT.get(c, []):
                if strip_paren(VZH.get(c, '')): ing_alt.append((s2t(a_), strip_paren(VZH.get(c, ''))))
    ings = [s2t(x) for x in dict.fromkeys(x for x in ings if x and re.search(r'[\u4e00-\u9fff]', x))]
    mains = [s2t(x) for x in dict.fromkeys(x for x in mains if x and re.search(r'[\u4e00-\u9fff]', x))]
    ing_alt = [(a, d) for a, d in dict.fromkeys(ing_alt) if a not in ings and d]
    names = [name, base] + alias + alias_hid
    zpair = {}
    for n in names:
        z = _t2s(n)
        if z not in names and z not in zpair: zpair[z] = n
    py = list(dict.fromkeys(to_py(n) for n in names if to_py(n)))
    return {'s': m['slug'], 'n': name, 'a': alias, 'ax': alias_hid, 'z': list(zpair), 'zt': list(zpair.values()), 'i': ings, 'ia': [a for a, d in ing_alt], 'iz': [d for a, d in ing_alt], 'mi': mains,
            'p': py + [p.replace(' ', '') for p in py], 'pi': [to_py(x) for x in ings]}

def card_meta(m):
    t = total_min(m); spm = (m['ov'].get('spice') or {}).get('mode', 'none')
    return '・'.join(x for x in (f'約 {fmt_min(t)}' if t else '', servings_text(m), SPICE_LABEL[spm]) if x)

def dish_card_html(m, plan, fc, pick=False, base=''):
    """一張菜餚卡片（首頁、買菜清單、一週菜單共用）。pick=True 時多一個「加入」按鈕。"""
    ov = m['ov']
    btn = (f'<button type="button" class="zd-btn zd-btn--primary sl-pick" data-s="{m["slug"]}" aria-pressed="false" aria-label="加入 {E(m["name"])}">加入</button>' if pick else '')
    cuis = region_label(m, plan)
    data = ' '.join(f'data-{k}="{E("|".join(fc[k]))}"' for k, _ in FACET_GROUPS)
    photo = dish_photo(m['slug'])
    thumb = ''
    if photo:
        thumb = (
            f'<img class="dc-photo" src="{base}assets/photos/{photo["thumb"]}" width="640" height="480" '
            f'alt="{E(m["name"])}" decoding="async" loading="lazy">'
        )
    return f'''<li class="dish-card card{' has-photo' if photo else ''}" data-slug="{m['slug']}" {data}><a href="{base}recipes/{m['slug']}.html">
{thumb}<p class="zd-kicker">{E(cuis)}</p><h2 class="h2 dc-name">{E(m['name'])}</h2>
<p class="dc-tag">{tag_badge(m['tag'])}</p>
<p class="dc-intro">{E(pub_ok(ov.get('card'), m['rid'] + ' card') or pub_ok(m['clean'](m['r'].get('summary') or ''), m['rid'] + ' summary') or '')}</p>
<p class="zd-small dc-meta">{E(card_meta(m))}</p>
<p class="zd-small dc-hit" hidden></p></a>{btn}</li>'''

def finder_block(models, plan, pick=False):
    """首頁的「找菜」（搜尋＋用分類找）與菜餚卡片格。買菜清單頁（pick=True）沿用同一份，只在每張卡片多一個「加入／已加入」按鈕。"""
    al = load_aliases()
    cards, facets, recs = [], {}, []
    for m in models:
        fc = dish_facets(m, plan); facets[m['slug']] = fc
        recs.append(search_record(m, al))
        cards.append(dish_card_html(m, plan, fc, pick))
    groups = []
    def pill(key, v, shown=None):
        return (f'<label class="fopt"><input type="checkbox" name="{key}" value="{E(v)}"><span class="fopt-t">{E(shown or v)}</span>'
                f'<span class="fopt-n">{sum(1 for fc in facets.values() if v in fc[key])}</span></label>')
    for key, label in FACET_GROUPS:
        if key == 'grp':
            local_present = [c for c in LOCAL_SUBS if GRP_SUBS.get(GRP_LOCAL, {}).get(c)]
            subs = {
                GRP_EIGHT: EIGHT,
                GRP_LOCAL: local_present,
                GRP_WEST: sorted(GRP_SUBS.get(GRP_WEST, {}), key=lambda c: (-GRP_SUBS[GRP_WEST][c], c)),
            }
            body = '<div class="fopts">' + ''.join(pill(key, g) for g in GRP_TOP) + '</div>'
            for g in (GRP_EIGHT, GRP_LOCAL, GRP_WEST):
                if not subs[g]: continue
                body += (f'<details class="fsub"><summary class="fsub-s">{E(g)}：展開細分</summary><div class="fopts">'
                         + ''.join(pill(key, f'{g}/{c}', c) for c in subs[g]) + '</div></details>')
            groups.append(f'<fieldset class="fgroup"><legend class="fgroup-h">{E(label)}</legend>{body}</fieldset>')
            continue
        vals = facet_order(key, {v for fc in facets.values() for v in fc[key]})
        opts = ''.join(f'<label class="fopt"><input type="checkbox" name="{key}" value="{E(v)}"><span class="fopt-t">{E(v)}</span>'
                       f'<span class="fopt-n">{sum(1 for fc in facets.values() if v in fc[key])}</span></label>' for v in vals)
        groups.append(f'<fieldset class="fgroup"><legend class="fgroup-h">{E(label)}</legend><div class="fopts">{opts}</div></fieldset>')
    data = json.dumps(recs, ensure_ascii=False, separators=(',', ':')).replace('</', '<\\/')
    finder = f'''<section class="finder card" id="finder" hidden aria-label="找菜">
<label class="finder-h" for="q">找菜</label>
<div class="search-row"><input id="q" class="search-in" type="search" autocomplete="off" enterkeyhint="search" placeholder="輸入菜名或食材，例如：高麗菜、雞腿、蘿蔔乾">
<button type="button" class="search-clear" hidden>清除</button></div>
<details class="fbox"><summary class="fbox-s"><span>用分類找</span><span class="fbox-n"></span></summary>
{''.join(groups)}
<div class="f-acts"><button type="button" class="zd-btn zd-btn--primary f-go">看結果</button><button type="button" class="zd-btn zd-btn--secondary f-reset">清除全部條件</button></div>
</details>
<p class="result-n" aria-live="polite">共 {len(models)} 道</p>
</section>
<script type="application/json" id="dish-index">{data}</script>'''
    return finder, ''.join(cards)

def index_page(models, plan):
    finder, cards_html = finder_block(models, plan)
    body = f'''{topbar('', back=False)}
<main class="wrap">
<header class="hero card home-hero">
  <p class="zd-kicker">{len(models)} 道家常菜</p>
  <h1 class="dish-name">今天做哪一道？</h1>
  <p class="intro">台灣家庭的日常菜，從白菜滷、三杯雞到義大利麵。每道都有材料、購物清單和一步一步的做法。</p>
</header>
{finder}
<p class="none-hit card" hidden>找不到相符的菜，試試少打幾個字，或清除篩選。</p>
<ul class="dish-grid" id="dish-grid">{cards_html}</ul>
</main>
{FOOT}
<script src="assets/fuse.min.js"></script>
<script src="{asset_href('', 'find.js')}"></script>
<script src="{asset_href('', 'site.js')}"></script>
</body></html>'''
    return head("振達廚房｜ChenTa's Kitchen", '', page='index.html') + body

def conversions_page():
    rows = []
    for it in CONV['items']:
        if 'g_per_tbsp' in it:
            val = f'1 大匙 ≈ {fmt_num(it["g_per_tbsp"], "g")} 公克'
        else:
            val = f'1 {it["piece"]} ≈ {it["g_per_piece"]} 公克'
        rows.append(f'<tr><td>{E(it["name"])}</td><td>{E(val)}</td><td><a href="https://fdc.nal.usda.gov/food-details/{it["fdc"]}/nutrients" target="_blank" rel="noopener noreferrer">美國農業部資料第 {it["fdc"]} 號</a></td></tr>')
    s = CONV['sources']
    body = f'''{topbar('')}
<main class="wrap">
<header class="hero card"><p class="zd-kicker">量匙換算</p><h1 class="dish-name">湯匙與目測換算表</h1>
<p class="intro">食譜頁在公克數旁邊會寫「約幾大匙、幾瓣、幾片」，沒有秤也能做。下面是換算的方式和常見材料的對照。</p></header>
<section class="block"><h2 class="h2">換算規則</h2><ul class="card plain-list">
<li>1 大匙＝3 小匙＝15 毫升；1 杯（量杯）＝16 大匙＝240 毫升。</li>
<li>每樣材料 1 大匙或 1 個有多重，依下表的重量換算。</li>
<li>大匙四捨五入到半匙、小匙到 ¼ 匙，所以寫「約」。超過 4 大匙改用量杯。</li>
<li>只換算有可靠對照的材料；花椒、豆瓣醬、豆豉、醬油膏、冰糖、黑糖、太白粉水、味精沒有可靠數字，就不換算。</li>
<li>對照用的是美國的食材資料，和台灣買到的可能略有差別（例如醬油、米酒的濃淡），所以只是大約，味道以試吃為準。</li>
</ul></section>
<section class="block"><h2 class="h2">每樣材料的換算</h2><div class="zd-table-wrap card"><table class="zd-table"><thead><tr><th>材料</th><th>換算</th><th>資料來源</th></tr></thead><tbody>{''.join(rows)}</tbody></table></div></section>
<section class="block"><h2 class="h2">資料來源</h2><ol class="card src-list">
<li><a href="{E(s['usda']['url'])}" target="_blank" rel="noopener noreferrer">{E(s['usda']['title'])}</a></li>
<li><a href="{E(s['nist']['url'])}" target="_blank" rel="noopener noreferrer">{E(s['nist']['title'])}</a></li></ol></section>
</main>
{FOOT}
</body></html>'''
    return head('湯匙與目測換算表｜振達廚房', '', page='conversions.html') + body


def seasonings_page():
    data = SEASONINGS
    jump, sections = [], []
    for sec in data['sections']:
        jump.append(f'<a href="#{E(sec["id"])}">{E(sec["title"])}</a>')
        groups = []
        for g in sec['groups']:
            rows = []
            for it in g['items']:
                rows.append(
                    f'<tr><td>{E(it["name"])}</td>'
                    f'<td class="cn-eq">{E(it["cn"])}</td>'
                    f'<td>{E(it["composition"])}</td></tr>'
                )
            groups.append(
                f'<div class="season-g" id="{E(g["id"])}">'
                f'<h3 class="h3">{E(g["title"])}</h3>'
                f'<div class="zd-table-wrap card season-table-wrap"><table class="zd-table season-table">'
                f'<colgroup><col class="col-name"><col class="col-cn"><col class="col-comp"></colgroup>'
                f'<thead><tr><th>調味料名</th><th>中國說法</th><th>主成分</th></tr></thead>'
                f'<tbody>{"".join(rows)}</tbody></table></div></div>'
            )
        intro = f'<p class="lead">{E(sec["intro"])}</p>' if sec.get('intro') else ''
        sections.append(
            f'<section class="block" id="{E(sec["id"])}" aria-labelledby="{E(sec["id"])}-h">'
            f'<h2 class="h2" id="{E(sec["id"])}-h">{E(sec["title"])}</h2>'
            f'{intro}{"".join(groups)}</section>'
        )
    note = f'<p class="zd-small">{E(data["note"])}</p>' if data.get('note') else ''
    body = (
        f"{topbar('')}"
        '<main class="wrap">'
        '<header class="hero card"><p class="zd-kicker">調味料</p><h1 class="dish-name">常用與各國調味料</h1>'
        f'<p class="intro">{E(data["intro"])}</p>'
        f'<nav class="jump" aria-label="跳到">{"".join(jump)}</nav></header>'
        f'{"".join(sections)}'
        f'{note}'
        '</main>'
        f'{FOOT}'
        '</body></html>'
    )
    return head('常用與各國調味料｜振達廚房', '', page='seasonings.html') + body


# ------------------------------------------------------------------ 最新食譜
def load_weekly():
    d = SITE / 'weekly'
    return [(p.stem, yaml.safe_load(p.read_text(encoding='utf-8'))) for p in sorted(d.glob('*.yaml'))] if d.exists() else []

def is_west(m, plan):
    return any(x['id'] in plan.get('west_cuisines', []) for x in m['r'].get('cuisine') or [] if x['id'].startswith('cuisine/'))

def weekly_rows(items, by_slug):
    rows = []
    for it in items:
        m = by_slug.get(it['slug'])
        if not m: continue
        t = total_min(m)
        rows.append(f'<tr><td><a href="recipes/{m["slug"]}.html">{E(m["name"])}</a></td><td>{E("約 " + fmt_min(t) if t else "")}</td><td>{tag_badge(m["tag"])}</td></tr>')
    return ''.join(rows), len(rows)

def new_page(weeklies, by_slug):
    """最新食譜：單一頁面，新菜在最上面；不放每週名額、主題、日期區間。"""
    groups, total = [], 0
    for i, (stem, wk) in enumerate(reversed(weeklies)):
        rows, n = weekly_rows(list(wk['dishes']) + list(wk.get('west') or []), by_slug)
        if not n: continue
        total += n
        label = '最新加入' if not groups else '先前加入'
        groups.append(f'<section class="block"><h2 class="h2">{label}・{n} 道</h2><div class="zd-table-wrap card"><table class="zd-table"><thead><tr><th>菜名</th><th>總時間</th><th>適合什麼時候做</th></tr></thead><tbody>{rows}</tbody></table></div></section>')
    body = f'''{topbar('')}
<main class="wrap">
<header class="hero card"><p class="zd-kicker">最新食譜</p><h1 class="dish-name">最近新增的菜</h1><p class="zd-small">新菜上架後會出現在最上面，目前網站收錄 {len(by_slug)} 道食譜。想找其他菜，回到<a href="index.html">全部菜色</a>用搜尋或分類。</p></header>
{''.join(groups)}
</main>
{FOOT}
</body></html>'''
    return head('最新食譜｜振達廚房', '', page='new.html') + body

def redirect_page(target, title):
    return f'''<!doctype html>
<html lang="zh-Hant-TW"><head><meta charset="utf-8"><meta name="robots" content="noindex,nofollow">
<meta http-equiv="refresh" content="0; url={target}"><link rel="canonical" href="{target}"><title>{E(title)}</title></head>
<body class="zd"><p>這一頁已經換到 <a href="{target}">{E(title)}</a>。</p></body></html>'''

# ------------------------------------------------------------------ 檢查：白話、不補數字
VISIBLE_SKIP = re.compile(r'<(script|style)[^>]*>.*?</\1>|<ol class="(?:card )?src-list">.*?</ol>|<title[^>]*>.*?</title>', re.S)
ALLOWED_LATIN = {'AA', 'ChenTa', 'Kitchen'}  # 品牌英文名 ChenTa's Kitchen
BANNED = ['yaml', 'status', 'sourced', 'inferred', 'missing', 'cross_checked', 'tech/', 'tool/', 'ing/', 'schema', '詞表', '規格', 'Kimi', 'Codex', 'notes', 'research/']
CN_CELL = re.compile(r'<td class="cn-eq">.*?</td>', re.S)
def visible_text(page, strip_cn=False):
    t = VISIBLE_SKIP.sub(' ', page)
    if strip_cn:
        t = CN_CELL.sub(' ', t)
    t = re.sub(r'<[^>]+>', ' ', t)
    return html.unescape(t)

def lint(pages):
    problems = []
    for name, page in pages.items():
        t = visible_text(page)
        t_cn = visible_text(page, strip_cn=True)
        for w in sorted(set(re.findall(r'[A-Za-z][A-Za-z_./-]{1,}', t))):
            if w not in ALLOWED_LATIN: problems.append(f'{name}: 英文字「{w}」')
        for b in BANNED:
            if b.lower() in t.lower(): problems.append(f'{name}: 技術詞「{b}」')
        for ph in TW['forbidden_phrases']:
            if ph in t: problems.append(f'{name}: 過程用語「{ph}」')
        for tm in TW['terms']:
            if re.search(tm.get('rx') or re.escape(tm['cn']), t_cn): problems.append(f'{name}: 大陸用語「{tm["cn"]}」（應為{tm["tw"]}）')
        if 'name="robots" content="noindex,nofollow"' not in page: problems.append(f'{name}: 缺 noindex')
    return problems

NUM = re.compile(r'\d+(?:\.\d+)?')
def number_guard(m):
    """白話說明檔（site/content）裡出現的每個數字，都必須在原食譜檔裡找得到。"""
    p = SITE / 'content' / f'{m["rid"]}.yaml'
    if not p.exists(): return []
    src = (ROOT / 'recipes').glob(f'{m["rid"]}.yaml')
    raw = s2t(next(src).read_text(encoding='utf-8'))
    src_nums = set(NUM.findall(raw))
    bad = []
    for n in NUM.findall(p.read_text(encoding='utf-8')):
        if n not in src_nums and n not in ('1', '2'):  # 「1 口爐、2 口爐」「第 1 步」這類計數另由步驟號檢查
            bad.append(n)
    return [f'{p.name}: 數字 {n} 在原食譜檔找不到' for n in sorted(set(bad))]

# ------------------------------------------------------------------ 字型
def build_fonts(text, dest):
    from fontTools.ttLib import TTFont
    from fontTools.varLib import instancer
    from fontTools import subset
    ds = Path('/workspace/design-system')
    chars = set(text) | set(' 0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ.,:;!?()%°～—–-+/\'"←→↓✓●○◐◆▲①②③④⑤⑥⑦⑧⑨⑩¼½¾⅓⅔⅙⅚…・「」『』（）、，。：；！？')
    faces = ['/* 字型：Noto Sans TC、Figtree（SIL Open Font License 1.1），只收本站用到的字；由 site/build_site.py --fonts 產生 */']
    for w in (400, 700):
        f = TTFont(str(ds / 'fonts/src/NotoSansTC[wght].ttf'))
        f = instancer.instantiateVariableFont(f, {'wght': w})
        opts = subset.Options(); opts.flavor = 'woff2'; opts.layout_features = ['*']
        sub = subset.Subsetter(opts); sub.populate(text=''.join(sorted(chars))); sub.subset(f)
        f.flavor = 'woff2'; f.save(str(dest / f'noto-sans-tc-{w}-site.woff2'))
        faces.append(f'@font-face{{font-family:"Noto Sans TC";font-style:normal;font-weight:{w};font-display:swap;src:url("noto-sans-tc-{w}-site.woff2") format("woff2")}}')
    shutil.copy(ds / 'fonts/figtree-var-latin.woff2', dest / 'figtree-var-latin.woff2')
    faces.append('@font-face{font-family:"Figtree";font-style:normal;font-weight:300 900;font-display:swap;src:url("figtree-var-latin.woff2") format("woff2");unicode-range:U+0000-00FF,U+2000-206F,U+2190-2193,U+2212}')
    (dest / 'fonts.css').write_text('\n'.join(faces) + '\n', encoding='utf-8')

# ------------------------------------------------------------------ 主程式
def main():
    order_pref = yaml.safe_load((SITE / 'order.yaml').read_text(encoding='utf-8')) or []
    paths = [p for p in sorted((ROOT / 'recipes').glob('*.yaml')) if p.name.split('.')[0] in order_pref]
    skipped = [p.name for p in sorted((ROOT / 'recipes').glob('*.yaml')) if p.name.split('.')[0] not in order_pref]
    if skipped: print('不在網站清單、這次不上網站：', '、'.join(skipped))
    models = [build_model(p) for p in paths]
    notready = [m['rid'] for m in models if m['r'].get('status') not in ('machine_checked', 'cross_checked', 'spot_checked', 'tried', 'gold')]
    if notready: raise SystemExit(f'還沒兩邊比對過，不能上網站：{notready}')
    models.sort(key=lambda m: (order_pref.index(m['slug']) if m['slug'] in order_pref else 99, m['slug']))
    no_time = [m['rid'] for m in models if total_min(m) is None]
    if no_time and not ALLOW_INCOMPLETE: raise SystemExit(f'缺總時間（notes.total_min），請先補寫：{no_time}')
    no_serv = [m['rid'] for m in models if not (m['r'].get('servings') or {}).get('value')]
    if no_serv and not ALLOW_INCOMPLETE: raise SystemExit(f'缺份量，請先補寫：{no_serv}')
    global WEEKLY_HREF
    weeklies = load_weekly()
    # 防呆：基底（recipe.kind 不是 dish）不算「一道菜」：不進首頁清單、菜數、搜尋資料、最新食譜頁；頁面仍會產生，但沒有任何連結指向它
    dishes = [m for m in models if (m['r'].get('kind') or 'dish') == 'dish']
    by_slug = {m['slug']: m for m in dishes}
    ALSO_LIKE_MODELS.update(by_slug)
    if weeklies: WEEKLY_HREF = 'new.html'
    plan = yaml.safe_load((SITE / 'plan.yaml').read_text(encoding='utf-8'))
    ALSO_LIKE_PLAN.update(plan or {})
    pages = {'index.html': index_page(dishes, plan), 'conversions.html': conversions_page(), 'seasonings.html': seasonings_page(), 'progress.html': redirect_page('index.html', '振達廚房・食譜')}
    pages['new.html'] = new_page(weeklies, by_slug)
    _pf, _pc = finder_block(dishes, plan, pick=True)
    pages[SHOPPING_HREF] = shopping_page(build_shopping_data(dishes, VZH, unit_word, lambda m, _al=load_aliases(): search_record(m, _al), lambda m: region_label(m, plan)), head, topbar, FOOT, E, asset_href, _pf, _pc)
    pages[FRIDGE_HREF] = fridge_page(build_fridge_data(dishes, VZH, VALT, _concepts, lambda m: region_label(m, plan), card_meta, s2t), head, topbar, FOOT, E, asset_href)
    _wd, _wout, _wel = build_weekly_data(dishes, lambda m: region_label(m, plan), concepts_of=_concepts)
    pages[WEEK_HREF] = week_page(_wd, ''.join(dish_card_html(m, plan, dish_facets(m, plan)) for m in _wel), head, topbar, FOOT, E, asset_href)
    pages[REPORT_HREF] = report_page(head, topbar, FOOT, E, asset_href, SITE / 'static')
    # 舊網址（每週頁、本週菜單頁）一律轉到最新食譜
    for stem, wk in weeklies: pages[f'weekly-{stem}.html'] = redirect_page('new.html', '最新食譜')
    pages['menu-2026-W48.html'] = redirect_page('new.html', '最新食譜')
    for m in models: pages[f'recipes/{m["slug"]}.html'] = recipe_page(m)
    # 舊菜名網址：併入代表菜的變體導向代表菜；下架的菜導向首頁（對照表在 site/redirects.yaml）
    rdp = SITE / 'redirects.yaml'
    if rdp.exists():
        for old, r in (yaml.safe_load(rdp.read_text(encoding='utf-8')) or {}).items():
            key = f'recipes/{old}.html'
            if key in pages: continue
            if r.get('to') and f'recipes/{r["to"]}.html' not in pages: continue
            pages[key] = redirect_page(f'{r["to"]}.html' if r.get('to') else '../index.html', r['title'])
    existing_ogs = {}
    og_src_dir = SITE / 'static' / 'photos'
    if og_src_dir.exists():
        for og in og_src_dir.glob('*.og.jpg'):
            existing_ogs[og.name] = og.read_bytes()
    if OUT.exists(): shutil.rmtree(OUT)
    (OUT / 'recipes').mkdir(parents=True)
    vend = SITE / 'assets' / ASSET_VER
    if '--fonts' in sys.argv:
        (vend / 'fonts').mkdir(parents=True, exist_ok=True)
        allt = ''.join(html.unescape(re.sub(r'<[^>]+>', ' ', p) + ' '.join(re.findall(r'(?:placeholder|aria-label|title|alt)="([^"]*)"', p))) for p in pages.values()) + (SITE / 'static/site.js').read_text(encoding='utf-8') + (SITE / 'static/find.js').read_text(encoding='utf-8') + (SITE / 'static/shopping.js').read_text(encoding='utf-8') + (SITE / 'static/fridge.js').read_text(encoding='utf-8') + (SITE / 'static/weekly.js').read_text(encoding='utf-8')
        build_fonts(allt, vend / 'fonts')
    shutil.copytree(vend, OUT / 'assets' / ASSET_VER)
    shutil.copy(SITE / 'static/site.css', OUT / 'assets/site.css')
    shutil.copy(SITE / 'static/site.js', OUT / 'assets/site.js')
    shutil.copy(SITE / 'static/pinyin.json', OUT / 'assets/pinyin.json')
    shutil.copy(SITE / 'static/find.js', OUT / 'assets/find.js')
    shutil.copy(SITE / 'static/report.js', OUT / 'assets/report.js')
    shutil.copy(SITE / 'static/shopping.js', OUT / 'assets/shopping.js')
    shutil.copy(SITE / 'static/fridge.js', OUT / 'assets/fridge.js')
    shutil.copy(SITE / 'static/weekly.js', OUT / 'assets/weekly.js')
    shutil.copy(SITE / 'static/nav.js', OUT / 'assets/nav.js')
    if (SITE / 'static/report').exists(): shutil.copytree(SITE / 'static/report', OUT / 'assets/report')
    shutil.copy(SITE / 'vendor/fuse.min.js', OUT / 'assets/fuse.min.js')
    photos = SITE / 'static' / 'photos'
    if photos.exists():
        shutil.copytree(photos, OUT / 'assets' / 'photos')
        for og_name, og_bytes in existing_ogs.items():
            (OUT / 'assets' / 'photos' / og_name).write_bytes(og_bytes)
        for webp in photos.glob('*.webp'):
            if webp.name.endswith('.thumb.webp'):
                continue
            write_dish_og(webp.name[:-5], OUT / 'assets' / 'photos')
    icons = SITE / 'static' / 'icons'
    if icons.exists():
        shutil.copytree(icons, OUT / 'assets' / 'icons', ignore=shutil.ignore_patterns('.*', '.font-cache'))
    for name, page in pages.items(): (OUT / name).write_text(page, encoding='utf-8')
    (OUT / 'robots.txt').write_text('User-agent: *\nDisallow: /\n', encoding='utf-8')
    (OUT / '.nojekyll').write_text('', encoding='utf-8')
    probs = lint(pages) + ['外文原句沒有中文說明：' + x for x in DROPPED]
    if FACET_WARN:  # 只提醒、不擋：先歸「其他」或不列做法，補上 site/facets.yaml 後重跑即可
        print('找菜分類提醒：'); [print('  ' + p) for p in sorted(set(FACET_WARN))]
    if PHASE_WARN:  # 只提醒、不擋：跑 tools/sync_phases.py 補進 site/phases.yaml
        print('找菜「菜系或地區」分組提醒（總菜單裡查不到階段，暫時依食譜檔菜系歸組）：'); [print('  ' + p) for p in sorted(set(PHASE_WARN))]
    for m in models: probs += number_guard(m)
    # 字型涵蓋檢查
    fonts_dir = vend / 'fonts'
    print(f'產生 {len(pages)} 頁 → {OUT}；被擋掉的過程用語說明 {len(PUB_DROPPED)} 句；拿掉的估算依據說明 {len(PUB_SCRUBBED)} 處')
    if os.environ.get('ZD_SHOW_DROPPED'): [print('  擋掉：' + x) for x in PUB_DROPPED]
    if os.environ.get('ZD_SHOW_DROPPED'): [print(f'  不顯示依據：{w}: {o} → {n}') for w, o, n in PUB_SCRUBBED]
    if probs:
        print('需要處理：'); [print('  ' + p) for p in probs]
        sys.exit(1)
    print('白話檢查、數字來源檢查：通過')

if __name__ == '__main__':
    main()
