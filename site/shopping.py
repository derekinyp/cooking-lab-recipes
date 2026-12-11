"""買菜清單頁（F4）：選幾道菜，把相同食材合併成一張採買清單。
資料全部在建站時由食譜算好、嵌進頁面（不另外載入檔案，直接開檔案也能用）：
  - 食材分區、列量方式、家裡常備：vocab/ingredient_meta.yaml（D1）
  - 單位換算與精度：vocab/unit_conv.yaml（D1），換算引擎與 tools/ext_data_check.py 共用同一份
  - 每道菜的食材行：從 build_model 攤平後的食譜取（含「醬汁、配料」元件裡的食材），和該菜食譜頁的購物清單同一批
每道菜的食材行、形態合併、少量名單都用穩定的食材代號（ing/xxx）指向 con（con 依分區、名稱排序，只供顯示順序），
詞表新增一個食材時，只有用到它的菜資料會變。
不改任何食譜、不加任何欄位。由 build_site.py 匯入：build_shopping_data(...)、shopping_page(...)。
"""
import json, sys
from collections import Counter, defaultdict
from pathlib import Path
import yaml

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'tools'))
import ext_data_check as D   # Conv、family、單位集合：和資料底座檢查同一套

SHOPPING_HREF = 'shopping.html'
SHOPPING_TITLE = '買菜清單'
UNIT_FALLBACK = {'whole_bird': '隻', 'whole_bird_piece': '隻', 'can': '罐', 'bicchiere': '杯', 'cucchiaio': '匙'}   # unit_word 沒有中文說法的單位
SKIP_CONCEPTS = {'ing/water', 'ing/pan_fond'}          # 和食譜頁購物清單一致：水、鍋底精華不列

_Y = getattr(yaml, 'CSafeLoader', yaml.SafeLoader)


def _load(name):
    return yaml.load((ROOT / 'vocab' / name).read_text(encoding='utf-8'), Loader=_Y)


COUNT_WORDS = '個顆隻尾根片塊朵罐盒包碗把瓣付條枝棵粒'      # 買得到、數得出來的單位字（和 shopping.js 的 COUNT 相同）
_FRAC = [(0, ''), (1 / 8, '1/8'), (1 / 4, '1/4'), (1 / 3, '1/3'), (3 / 8, '3/8'), (1 / 2, '1/2'), (5 / 8, '5/8'), (2 / 3, '2/3'), (3 / 4, '3/4'), (7 / 8, '7/8'), (1, '')]


def fr(x):
    """清單上的數字一律不帶小數點：5 以上取整數，5 以下用整數或分數（1/4、1/2、1 1/2…）。"""
    if x >= 5:
        return str(int(x + 0.5))
    w = int(x + 1e-9); f = x - w
    best = min(_FRAC, key=lambda t: abs(t[0] - f))
    if best[0] == 1:
        w, lab = w + 1, ''
    else:
        lab = best[1]
    if w == 0 and not lab:
        lab = '1/4'
    return (str(w) + ' ' + lab).strip() if w and lab else (str(w) if w else lab)


def first_concept(c):
    return D.first_concept(c)


def dish_lines(m):
    """一道菜的食材行（含元件內食材），略過水與鍋底；回傳 [(concept, ing)]。"""
    out = []
    for i in m['flat']['ings']:
        c = first_concept(i.get('concept'))
        if not c or c in SKIP_CONCEPTS:
            continue
        out.append((c, i))
    return out


def _q(i):
    q = i.get('qty') or {}
    v = q.get('value')
    if q.get('qualitative'):
        return q, None, None          # 「少許」「適量」：食譜裡附的估計數字只供做菜參考，不加總，清單只列名稱
    ok = isinstance(v, (int, float)) and not isinstance(v, bool) and v > 0 and q.get('unit') and q['unit'] not in D.NOT_AMOUNT
    return q, (v if ok else None), q.get('unit')


def build_shopping_data(dishes, vzh, unit_word, search_record, region_label):
    meta = _load('ingredient_meta.yaml')
    conv = _load('unit_conv.yaml')
    cv = D.Conv(conv)
    est = _load('unit_estimates.yaml') if (ROOT / 'vocab' / 'unit_estimates.yaml').exists() else {}
    for e in est.get('per_ingredient') or []:          # 沒有重量的「1 把」「1 塊」：補每單位幾克（unit_conv 已有的不覆蓋）
        cv.per[e['concept']].setdefault(e['unit'], float(e['g']))
    herbs = {c for d in est.get('display') or [] for c in d['concepts']}      # 新鮮香草：只用匙，不轉毫升也不轉公克
    liquids = set(est.get('liquid_ml') or [])                                  # 真的是液體：維持毫升
    count_word = est.get('count_word') or {}                                   # 數量字（例如鮑魚寫「隻」）
    mg = _load('shopping_merge.yaml') if (ROOT / 'vocab' / 'shopping_merge.yaml').exists() else {}
    cat_names = [c['name'] for c in meta['categories']]
    cat_idx = {n: k for k, n in enumerate(cat_names)}
    mode_of = {c['name']: c['list_mode'] for c in meta['categories']}
    item = {i['concept']: i for i in meta['items']}
    per_dish = [(m, dish_lines(m)) for m in dishes]
    # 每個食材的基準單位：在列量分區裡，該食材最常見的單位族（質量併成 g、容量併成 ml、其餘照原單位）
    fam = defaultdict(Counter)
    for m, ls in per_dish:
        for c, i in ls:
            if mode_of.get(item[c]['category']) != '列量':
                continue
            q, v, u = _q(i)
            if v is not None:
                fam[c][D.family(u)] += 1
    base = {c: sorted(k.items(), key=lambda t: (-t[1], t[0]))[0][0] for c, k in fam.items()}
    label_of = {}
    for m, ls in per_dish:
        for c, i in ls:
            label_of.setdefault(c, i.get('label') or '')
    used = sorted({c for _, ls in per_dish for c, _ in ls}, key=lambda c: (cat_idx[item[c]['category']], vzh.get(c) or c))
    con_idx = {c: k for k, c in enumerate(used)}
    con = []
    for c in used:
        it = item[c]; b = base.get(c)
        w = ''
        if b == 'g':
            w = '公克'
        elif b == 'ml':
            w = '毫升'
        elif b:
            w = unit_word(b, label_of.get(c, '') + (vzh.get(c) or '')) or UNIT_FALLBACK.get(b, b)
        e = {'k': c, 'n': vzh.get(c) or label_of.get(c) or c, 'c': cat_idx[it['category']], 's': 1 if it.get('staple') else 0}
        if b:
            e['b'] = b; e['w'] = w
            if b == 'ml' and c not in liquids:
                dens = cv.density(c)         # 粉類、醬料、香草：不顯示毫升，改大匙／小匙（量大時改公克）
                e['du'] = {'h': 1 if c in herbs else 0, 'd': round(dens, 4) if dens else 0}
        con.append(e)

    def to_base(c, u, v):
        """換成基準單位：回傳 (數值, 是不是「約」)；換不了回傳 (None, None)。
        同一族單位互換（公克、公斤、台兩；毫升、公升、匙、杯）是度量衡定義，不算約；
        要靠各食材的每個幾克、密度才換得出來的，才算約。"""
        b = base.get(c)
        if not b:
            return None, None
        if D.family(u) == b:
            if b == 'g':
                return v * (cv.liang() if u == 'liang' else D.MASS[u]), False
            if b == 'ml':
                ml = cv.ml(c, u, v)
                return (ml, False) if ml is not None else (None, None)
            return v, False
        if b == 'g':
            g = cv.grams(c, u, v)
            return (g, True) if g is not None else (None, None)
        if b == 'ml':
            ml = cv.ml(c, u, v)
            return (ml, True) if ml is not None else (None, None)
        g = cv.grams(c, u, v); per_b = cv.per.get(c, {}).get(b)
        return (g / per_b, True) if g is not None and per_b else (None, None)

    # 形態合併：成員概念 → 組；合併組成員的行多帶第 5、6 格 [形態說法, 換成購買單位的量]
    grp_of = {}
    for g in mg.get('groups') or []:
        for mem in g['members']:
            grp_of[mem['concept']] = (g, mem)

    def form_of(mem, label):
        for f in mem.get('forms') or []:
            if f['contains'] in label:
                return f['form']
        return mem['form']

    def buy_amount(g, c, u, v, label):
        """把這一行換成這一組的購買單位；換不了回傳 None。挑「概念＋單位＋名稱條件」最明確的那一條換算。"""
        best = None
        for e in g.get('conv') or []:
            if e['unit'] != u: continue
            if e.get('concept') and e['concept'] != c: continue
            if e.get('when_label_contains') and e['when_label_contains'] not in label: continue
            spec = (1 if e.get('concept') else 0) + (1 if e.get('when_label_contains') else 0)
            if best is None or spec > best[0]: best = (spec, float(e['buy_per_unit']))
        return v * best[1] if best else None

    out_dishes = []
    for m, ls in per_dish:
        lines = []
        for c, i in ls:
            ci = c          # 材料用穩定的食材代號（ing/xxx），不用排序位置編號：詞表新增食材時其他菜的資料不會跟著變
            q, v, u = _q(i)
            flags = 1 if i.get('optional') else 0
            n0 = len(lines)
            is_list = mode_of.get(item[c]['category']) == '列量'
            if v is None:
                mn, mx = q.get('min'), q.get('max')
                if is_list and (mn is not None or mx is not None) and q.get('unit') and q['unit'] not in D.NOT_AMOUNT:
                    w = unit_word(q['unit'], i.get('label') or '') or UNIT_FALLBACK.get(q['unit'], q['unit'])
                    a = (fr(mn) if mn is not None else '')
                    b_ = (fr(mx) if mx is not None else '')
                    lines.append([ci, None, flags, f'{a}–{b_} {w}'.strip() if a and b_ else f'{a or b_} {w}'.strip()])
                else:
                    lines.append([ci, None, flags, None])        # 適量、少許、沒寫量：只列名稱
            elif not is_list:
                lines.append([ci, None, flags, None])            # 調味料、油、酒、湯底：只列名稱，不加總
            else:
                nv, approx = to_base(c, u, v)
                if nv is None:
                    w = unit_word(u, i.get('label') or '') or UNIT_FALLBACK.get(u, u)
                    lines.append([ci, None, flags, fr(v) + ' ' + w])
                else:
                    if approx:
                        flags |= 2
                    lines.append([ci, round(nv, 3), flags, None])
            cinfo = None       # 數得出來的單位（隻、片、把…）：[食譜寫的數量, 數量字]，清單顯示「4 隻（約 120 公克）」「薑 3 片」
            if len(lines) > n0 and v is not None and lines[-1][1] is not None and u not in D.MASS and u != 'liang' and u not in D.VOLUME_UNITS:
                cw_ = (count_word.get(c) if u == 'piece' else None) or unit_word(u, i.get('label') or '') or UNIT_FALLBACK.get(u, u)
                if len(cw_) == 1 and cw_ in COUNT_WORDS:
                    cinfo = [v, cw_]
            gdirect = None     # 基準是毫升、但食譜直接寫公克／公斤：留下原本的公克數，清單直接寫公克、不加「約」
            if len(lines) > n0 and v is not None and base.get(c) == 'ml' and (u in D.MASS or u == 'liang'):
                gdirect = round(v * (cv.liang() if u == 'liang' else D.MASS[u]), 3)
            if c in grp_of and len(lines) > n0:
                g_, mem_ = grp_of[c]
                label_ = i.get('label') or ''
                ba = buy_amount(g_, c, u, v, label_) if v is not None else None
                # 第 7 格：小字裡「這道菜怎麼用」的份量（照食譜寫的數字與單位，換算人數時在網頁裡按比例乘）
                nt = None
                if v is not None:
                    w_ = (count_word.get(c) if u == 'piece' else None) or unit_word(u, label_) or UNIT_FALLBACK.get(u, u)
                    nt = f'{fr(v)} {w_}'.strip()
                elif lines[-1][3]:
                    nt = lines[-1][3]
                elif q.get('qualitative'):
                    nt = str(q['qualitative'])
                if ba is not None and u != g_['unit'] and not (g_['unit'] == 'g' and (u in D.MASS or u == 'liang')):
                    lines[-1][2] |= 4          # 這一行是用常見重量換成購買單位的（不是食譜直接寫的單位）→ 合併後的量寫「約」
                lines[-1] = lines[-1][:4] + [form_of(mem_, label_), round(ba, 4) if ba is not None else None, nt] + (cinfo or [])
            elif cinfo and base.get(c) == 'g' and len(lines) > n0:
                lines[-1] = lines[-1] + [None, None, None] + cinfo
            if gdirect is not None and len(lines) > n0:
                while len(lines[-1]) < 9: lines[-1].append(None)
                lines[-1].append(gdirect)
        rec = search_record(m)
        sv = (m['r'].get('servings') or {}).get('value')
        out_dishes.append({'s': m['slug'], 'n': m['name'], 'r': region_label(m), 'l': lines, 'q': rec,
                           'sv': (int(sv) if float(sv) == int(sv) else sv) if sv else None})
    merge_out = []
    for g in mg.get('groups') or []:
        mem = [x['concept'] for x in g['members'] if x['concept'] in con_idx]
        if len(mem) < 2: continue
        parent = g['members'][0]['concept'] if g['members'][0]['concept'] in con_idx else None
        merge_out.append({'k': g['key'], 'n': g['buy'], 'w': g['unit_word'], 'u': g['unit'], 'within': g.get('within_dish', 'sum'), 'p': parent, 'm': mem})
    small = mg.get('small_amount') or {}
    small_out = {'g': small.get('under_g', 5), 'ml': small.get('under_ml', 5), 'few': small.get('default_text', '少許'), 'hand': small.get('handful_text', '1 小把'),
                 'handful': [c for c in small.get('handful') or [] if c in con_idx],
                 'pinch': [c for c in small.get('pinch') or [] if c in con_idx]}
    return {'cats': [{'n': c['name'], 'm': 0 if c['list_mode'] == '列量' else 1} for c in meta['categories']],
            'con': con, 'dishes': out_dishes, 'merge': merge_out, 'small': small_out}


def shopping_page(data, head, topbar, FOOT, E, asset_href, pick_html='', cards_html=''):
    """買菜清單頁。沒有 JavaScript 時只顯示說明，並引導到各道菜自己的購物清單。"""
    blob = json.dumps(data, ensure_ascii=False, separators=(',', ':')).replace('</', '<\\/')
    n = len(data['dishes'])
    body = f'''{topbar('')}
<main class="wrap sl-main">
<header class="hero card"><p class="zd-kicker">買菜清單</p><h1 class="dish-name">挑幾道菜，一次買齊</h1>
<p class="intro">把這幾天想做的菜選進來，相同的材料會合併成一張清單，照分區去買就不會漏。油、鹽、醬油這類家裡常備的先不列，需要再自己加。</p></header>
<noscript><p class="card sl-card">這一頁需要瀏覽器的互動功能才能挑菜，目前好像被關掉了。改用各道菜的頁面也行，上面都有自己的購物清單。</p></noscript>
<div id="sl-app" hidden>
{pick_html}
<p class="none-hit card" hidden>找不到相符的菜，試試少打幾個字，或清除篩選。</p>
<ul class="dish-grid sl-grid" id="dish-grid">{cards_html}</ul>
<section class="card sl-card" id="sl-selbox" aria-labelledby="sl-sel-h">
<h2 class="finder-h" id="sl-sel-h">已選的菜<span class="sl-n" id="sl-seln"></span></h2>
<p class="finder-tip" id="sl-selempty">還沒選菜。在上面搜尋或用分類找，按卡片上的「加入」。</p>
<ul class="sl-chips" id="sl-chips" aria-label="已選的菜"></ul>
<div class="shop-actions"><button type="button" class="zd-btn zd-btn--secondary" id="sl-clear" hidden>全部清空</button><span class="shop-msg" id="sl-status" role="status" aria-live="polite"></span></div>
</section>
<section class="card sl-card" id="sl-listbox" aria-labelledby="sl-list-h" hidden>
<h2 class="finder-h" id="sl-list-h">要買的材料<span class="sl-n" id="sl-listn"></span></h2>
<p class="finder-tip" id="sl-scale" hidden></p>
<div id="sl-list"></div>
<details class="sl-staples" id="sl-stapbox" hidden><summary class="fbox-s"><span>家裡常備的先不列</span><span class="fbox-n" id="sl-stapn"></span></summary>
<p class="finder-tip">這幾道菜用到、但家裡通常都有的材料。需要買的打勾，就會加進上面的清單。</p>
<ul class="shop-list" id="sl-staplist"></ul></details>
<div class="shop-actions"><button type="button" class="zd-btn zd-btn--secondary" id="sl-copy">複製清單</button><span class="shop-msg" id="sl-copymsg" role="status" aria-live="polite"></span></div>
<p class="zd-small">寫「約」的是用常見重量換算的，買的時候抓個大約就好。標「適量」「少許」的材料只列名稱，不加總。肉、魚請攤商或看包裝上的重量，不用秤。</p>
</section>
</div>
<button type="button" class="zd-btn zd-btn--primary sl-fab" id="sl-fab" hidden>看清單（0 道）</button>
</main>
{FOOT}
<script type="application/json" id="shop-data">{blob}</script>
<script src="assets/fuse.min.js"></script>
<script src="{asset_href('', 'find.js')}"></script>
<script src="{asset_href('', 'site.js')}"></script>
<script src="{asset_href('', 'shopping.js')}"></script>
</body></html>'''
    return head('買菜清單｜振達廚房', '', page=SHOPPING_HREF) + body
