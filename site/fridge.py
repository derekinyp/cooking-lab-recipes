"""冰箱找菜頁（F7）：輸入手邊的食材，列出可以做的菜和還缺的主要材料。
先做「主料命中」版：只比對每道菜標為主料的食材。
  - 食材同義：vocab/ingredients.yaml 的 alt（別名）、alias_of（已合併）、broader（上下位）。
  - 食材家族：vocab/fridge_groups.yaml（例如有「豬肉」就當五花肉、里肌肉都有；食譜只寫「雞肉」時，有雞腿也算）。
  - 調味料、油、酒、湯底和 D1 標為家裡常備的食材，不當作要輸入的材料。
  - 食譜裡標為可省略（optional）的主料不算缺。食材欄位寫成清單的（例如「雞腿或雞胸」）代表擇一，有任何一種都算。
資料在建站時算好、嵌進頁面（直接開檔案也能用）。不改食譜、不加食譜欄位。"""
import json
from collections import defaultdict
from pathlib import Path
import yaml

ROOT = Path(__file__).resolve().parent.parent
FRIDGE_HREF = 'fridge.html'
FRIDGE_TITLE = '冰箱找菜'
_Y = getattr(yaml, 'CSafeLoader', yaml.SafeLoader)


def _load(name):
    return yaml.load((ROOT / 'vocab' / name).read_text(encoding='utf-8'), Loader=_Y)


class Vocab:
    """詞表關係：合併別名、上下位、食材家族。測試用另一套寫法重算同一件事。"""
    def __init__(self):
        self.voc = {c['id']: c for c in _load('ingredients.yaml')['concepts']}
        meta = _load('ingredient_meta.yaml')
        self.mode = {c['name']: c['list_mode'] for c in meta['categories']}
        self.item = {i['concept']: i for i in meta['items']}
        fg = _load('fridge_groups.yaml')
        self.groups = fg['groups']
        self.equiv = fg.get('equivalents') or []
        self.canon = {}
        for cid, c in self.voc.items():
            t = cid
            while self.voc.get(t, {}).get('alias_of'):
                t = self.voc[t]['alias_of']
            self.canon[cid] = t
        self.parent = {cid: self.canon.get(c['broader'], c['broader']) for cid, c in self.voc.items() if c.get('broader')}
        self.children = defaultdict(set)
        for ch, pa in self.parent.items():
            self.children[pa].add(self.canon.get(ch, ch))
        self.same = defaultdict(set)                     # 同一個食材的各種代號
        for cid, t in self.canon.items():
            self.same[t].add(cid)

    def skip(self, c):
        """不當作「要輸入的食材」：調味料、油、酒、湯底、水、耗材，或 D1 標為家裡常備。"""
        it = self.item.get(c)
        if it is None:
            return False
        return bool(it.get('staple')) or self.mode.get(it['category']) != '列量'

    def up(self, c):
        out, seen = [], set()
        while c in self.parent and c not in seen:
            seen.add(c); c = self.parent[c]; out.append(c)
        return out

    def down(self, c):
        out, stack = set(), [c]
        while stack:
            x = stack.pop()
            for y in self.children.get(x, ()):
                if y not in out:
                    out.add(y); stack.append(y)
        return out

    def cover_concept(self, c):
        """手上有這個具體食材，會算符合哪些食材代號。"""
        c = self.canon.get(c, c)
        s = {c} | self.down(c) | set(self.up(c))
        for g in self.groups:
            if c in {self.canon.get(m, m) for m in g['members']}:
                s |= {self.canon.get(x, x) for x in g['generic']}
        for e in self.equiv:
            if c in {self.canon.get(m, m) for m in e}:
                s |= {self.canon.get(m, m) for m in e}
        out = set()
        for x in s:
            out |= self.same.get(x, {x}) | {x}
        return out

    def cover_group(self, g):
        s = set()
        for m in g['members']:
            s |= self.cover_concept(m)
        return s


def strip_paren(s):
    import re
    return re.sub(r'[（(][^）)]*[）)]', '', s or '').strip()


def dish_needs(m, V, concepts_of):
    """一道菜的必備主料：[ [代號, ...擇一 ], ... ]。"""
    needs, seen = [], set()
    for i in m['flat']['ings']:
        if i.get('role') != '主料' or i.get('optional'):
            continue
        cs = [V.canon.get(c, c) for c in concepts_of(i)]
        cs = [c for c in cs if not V.skip(c)]
        if not cs:
            continue
        key = tuple(sorted(set(cs)))
        if key not in seen:
            seen.add(key); needs.append(list(key))
    return needs


def build_fridge_data(dishes, vzh, valt, concepts_of, region_label, card_meta, s2t):
    V = Vocab()
    dn = [(m, dish_needs(m, V, concepts_of)) for m in dishes]
    used = sorted({c for _, ns in dn for n in ns for c in n})
    cidx = {c: k for k, c in enumerate(used)}
    pop = defaultdict(int)
    for _, ns in dn:
        for n in ns:
            for c in n:
                pop[c] += 1

    def name_of(c):
        return strip_paren(vzh.get(c, '')) or vzh.get(c, c)

    # 主料需求用穩定的鍵：擇一的食材代號以「|」串起來（例如 ing/chicken_breast|ing/chicken_thigh），
    # 食材、需求都不用排序位置編號，詞表新增食材時只有用到它的菜資料會變。
    needs = {}
    dish_out = []
    for m, ns in dn:
        ids = []
        for n in ns:
            key = '|'.join(n)
            if key not in needs:
                label = '或'.join(dict.fromkeys(name_of(c) for c in n[:3])) + ('等' if len(n) > 3 else '')
                needs[key] = {'c': list(n), 'l': label}
            ids.append(key)
        if ids:
            dish_out.append({'s': m['slug'], 'n': m['name'], 'r': region_label(m), 'm': card_meta(m), 'N': ids})

    def cov(s):
        return sorted(c for c in s if c in cidx)

    entries, taken = [], {}
    gnames = {g['name'] for g in V.groups}
    for g in V.groups:
        c = cov(V.cover_group(g))
        if not c:
            continue
        entries.append({'n': g['name'], 'a': [], 'cv': c, 'p': sum(pop[x] for x in c)})
        taken[g['name']] = len(entries) - 1
    for c in used:
        nm = name_of(c)
        alts = []                                          # 別名：這個食材和併入它的各個代號的名稱與別名
        for x in sorted(V.same.get(c, {c}) | {c}):
            alts += [V.voc.get(x, {}).get('zh') or ''] + list(V.voc.get(x, {}).get('alt') or [])
        alts = list(dict.fromkeys(s2t(a) for a in alts if a and strip_paren(a) != nm))
        if nm in gnames:
            e = entries[taken[nm]]
            e['a'] = list(dict.fromkeys(e['a'] + alts))
            continue
        if nm in taken:                                   # 兩個代號同名：併成同一個選項
            e = entries[taken[nm]]
            e['cv'] = sorted(set(e['cv']) | set(cov(V.cover_concept(c))))
            e['a'] = list(dict.fromkeys(e['a'] + alts))
            e['p'] += pop[c]
            continue
        entries.append({'n': nm, 'a': alts, 'cv': cov(V.cover_concept(c)), 'p': pop[c]})
        taken[nm] = len(entries) - 1
    for e in entries:                                      # 選項用詞：別名裡和名稱相同的拿掉
        e['a'] = [a for a in e['a'] if a != e['n']]
    quick = [k for k, _ in sorted(enumerate(entries), key=lambda t: (-t[1]['p'], t[1]['n']))][:24]
    return {'con': [{'k': c, 'n': name_of(c)} for c in used], 'needs': needs, 'entries': entries, 'quick': quick, 'dishes': dish_out}


def fridge_page(data, head, topbar, FOOT, E, asset_href):
    blob = json.dumps(data, ensure_ascii=False, separators=(',', ':')).replace('</', '<\\/')
    body = f'''{topbar('')}
<main class="wrap">
<header class="hero card"><p class="zd-kicker">冰箱找菜</p><h1 class="dish-name">冰箱裡有什麼？</h1>
<p class="intro">把手邊的肉、魚、蛋、豆腐、主食和主要蔬菜加進來，這裡會列出現在就能做的菜，和只差一兩樣的菜。蔥、薑、蒜和油鹽醬油這類配料不用輸入。</p></header>
<noscript><p class="card fr-card">這一頁需要瀏覽器的互動功能才能找菜，目前好像被關掉了。回到<a href="index.html">全部菜色</a>用搜尋也能找到菜。</p></noscript>
<div id="fr-app" hidden>
<section class="card fr-card" aria-labelledby="fr-in-h">
<h2 class="finder-h" id="fr-in-h"><label for="fr-q">加入手邊的食材</label></h2>
<div class="search-row"><input id="fr-q" class="search-in" type="search" autocomplete="off" enterkeyhint="done" placeholder="輸入食材，例如：雞腿、番茄、豆腐" aria-controls="fr-sug">
<button type="button" class="search-clear" id="fr-qclear" hidden>清除</button></div>
<ul class="fr-sug" id="fr-sug" aria-label="符合的食材"></ul>
<p class="finder-tip" id="fr-msg" role="status" aria-live="polite"></p>
<p class="fr-quick-h">常用食材，點一下就加入</p>
<ul class="fr-quick" id="fr-quick"></ul>
</section>
<section class="card fr-card" aria-labelledby="fr-have-h">
<h2 class="finder-h" id="fr-have-h">手邊有<span class="fr-n" id="fr-haven"></span></h2>
<p class="finder-tip" id="fr-haveempty">還沒加入食材。</p>
<ul class="fr-chiplist" id="fr-chips" aria-label="手邊有的食材"></ul>
<div class="shop-actions"><button type="button" class="zd-btn zd-btn--secondary" id="fr-clear" hidden>全部清空</button></div>
</section>
<section id="fr-out" aria-live="polite"></section>
</div>
</main>
{FOOT}
<script type="application/json" id="fridge-data">{blob}</script>
<script src="{asset_href('', 'fridge.js')}"></script>
</body></html>'''
    return head('冰箱找菜｜振達廚房', '', page=FRIDGE_HREF) + body
