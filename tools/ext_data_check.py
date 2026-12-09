#!/usr/bin/env python3
"""延伸功能資料底座的唯讀檢查（只讀 recipes/、vocab/、site/conversions.yaml，不寫任何檔、不改任何頁面）。

  python3 tools/ext_data_check.py          印出覆蓋率與換算統計，不合格就以結束代碼 1 結束
  python3 tools/ext_data_check.py --list   另外列出換算不到的行（調整換算表時用）

檢查的資料：
  vocab/ingredient_meta.yaml  每個食材概念的採買分區（蔬菜、肉品…）與列量方式
  vocab/unit_conv.yaml        單位換算（大匙／小匙／杯／兩，以及各食材的每個、每大匙幾克）
"""
import glob, sys
from collections import Counter, defaultdict
from pathlib import Path
import yaml

ROOT = Path(__file__).resolve().parent.parent
RESOLVED_MIN = 0.95     # 列量食材的有量行，至少這個比例要能併進同一個合計
MASS = {'g': 1.0, 'kg': 1000.0}
VOL = {'ml': 1.0, 'l': 1000.0}          # 其餘容量單位（tsp/tbsp/cup）查 unit_conv.yaml 的 generic
VOLUME_UNITS = {'tsp', 'tbsp', 'cup', 'ml', 'l'}
NOT_AMOUNT = {'mm', 'cm', 'c', 's', 'min'}   # 長度、溫度、時間，不是食材份量
PRECISIONS = {'standard', 'usda', 'derived', 'estimate'}
SEASONING_TYPES = {'醬料', '香料', '酒醋', '辛香料', '基礎調味'}
FRESH_CATS = {'蔬菜', '水果', '肉品', '海鮮', '蛋與乳製品', '豆製品', '米麵與澱粉', '乾貨', '冷凍'}
SEASONING_CATS = {'調味料', '香辛料', '油品', '酒與飲品'}   # 這四個分區的食材一定要明確標「是調味料（哪一類）」或「不是調味料」


_LOADER = getattr(yaml, 'CSafeLoader', yaml.SafeLoader)


def _y(p):
    return yaml.load(Path(p).read_text(encoding='utf-8'), Loader=_LOADER)


def first_concept(c):
    return c[0] if isinstance(c, list) and c else c


def load(root=ROOT):
    root = Path(root)
    vocab = {c['id']: c for c in _y(root / 'vocab/ingredients.yaml')['concepts']}
    units = {u['id'] for u in _y(root / 'vocab/units.yaml')['units']}
    meta = _y(root / 'vocab/ingredient_meta.yaml')
    conv = _y(root / 'vocab/unit_conv.yaml')
    seeds = _y(root / 'site/conversions.yaml')
    lines = []   # (recipe, concept, value, unit, qualitative)
    for f in sorted(glob.glob(str(root / 'recipes/*.yaml'))):
        d = _y(f)
        for i in d.get('ingredients') or []:
            q = i.get('qty') or {}
            c = first_concept(i.get('concept'))
            if c:
                lines.append((Path(f).stem, c, q.get('value'), q.get('unit'), bool(q.get('qualitative'))))
    return vocab, units, meta, conv, seeds, lines


class Conv:
    """單位換算：全部從 unit_conv.yaml 讀，沒寫的就換不了。"""
    def __init__(self, conv):
        self.generic = conv.get('generic') or []
        self.per = defaultdict(dict)     # concept -> unit -> g（每 1 單位幾克）
        for e in conv.get('per_ingredient') or []:
            self.per[e['concept']][e['unit']] = float(e['g'])

    def ml_per(self, unit, concept):
        if unit in VOL:
            return VOL[unit]
        best = None
        for g in self.generic:
            if g['unit'] == unit and g.get('to') == 'ml':
                if concept in (g.get('only_concepts') or []):
                    return float(g['value'])
                if not g.get('only_concepts'):
                    best = float(g['value'])
        return best

    def liang(self):
        for g in self.generic:
            if g['unit'] == 'liang' and g.get('to') == 'g':
                return float(g['value'])

    def density(self, concept):          # 每毫升幾克；由該食材任一個容量單位的條目推得
        for u, g in self.per.get(concept, {}).items():
            if u in VOLUME_UNITS:
                m = self.ml_per(u, concept)
                if m:
                    return g / m
        return None

    def grams(self, concept, unit, value):
        """這一行約幾克；算不出來回 None。"""
        if unit in MASS:
            return value * MASS[unit]
        if unit == 'liang':
            l = self.liang()
            return value * l if l else None
        ent = self.per.get(concept, {})
        if unit in ent:
            return value * ent[unit]
        if unit in VOLUME_UNITS:
            m = self.ml_per(unit, concept); d = self.density(concept)
            return value * m * d if m and d else None
        return None

    def ml(self, concept, unit, value):
        if unit in VOLUME_UNITS:
            m = self.ml_per(unit, concept)
            return value * m if m else None
        g = self.grams(concept, unit, value); d = self.density(concept)
        return g / d if g is not None and d else None


def family(unit):
    if unit in MASS or unit == 'liang':
        return 'g'
    if unit in VOLUME_UNITS:
        return 'ml'
    return unit


def analyse(root=ROOT, drop_estimates=False, meta=None, conv=None, seeds=None):
    """meta／conv／seeds 可傳入記憶體中的替代內容（測試用，不寫檔）。"""
    vocab, units, _m, _c, _s, lines = load(root)
    meta = meta if meta is not None else _m
    conv = conv if conv is not None else _c
    seeds = seeds if seeds is not None else _s
    if drop_estimates:   # 假設不採用任何估計值時的覆蓋率（只看有出處的換算）
        conv = dict(conv); conv['per_ingredient'] = [e for e in conv.get('per_ingredient') or [] if e.get('source') != 'estimate']
    cat_of = {i['concept']: i['category'] for i in meta['items']}
    mode_of = {c['name']: c['list_mode'] for c in meta['categories']}
    cv = Conv(conv)
    used = sorted({c for _, c, *_ in lines})
    r = {'vocab': vocab, 'units': units, 'meta': meta, 'conv': conv, 'seeds': seeds, 'cat_of': cat_of, 'mode_of': mode_of,
         'used': used, 'lines': len(lines)}
    r['used_without_category'] = [c for c in used if c not in cat_of]
    r['vocab_without_category'] = [c for c in vocab if c not in cat_of]
    # 有量的行：有數字、單位是份量單位
    qlines = [(rc, c, v, u) for rc, c, v, u, ql in lines
              if isinstance(v, (int, float)) and not isinstance(v, bool) and v > 0 and u and u not in NOT_AMOUNT]
    r['quantified'] = len(qlines)
    r['unquantified'] = len(lines) - len(qlines)
    qty_lines = [x for x in qlines if mode_of.get(cat_of.get(x[1])) == '列量']
    name_lines = [x for x in qlines if mode_of.get(cat_of.get(x[1])) == '只列名稱']
    r['qty_lines'] = len(qty_lines); r['name_only_lines'] = len(name_lines)
    # 每個食材的基準單位：該食材最常用的單位（質量併成 g、容量併成 ml）
    fam = defaultdict(Counter)
    for _, c, v, u in qty_lines:
        fam[c][family(u)] += 1
    base = {c: k.most_common(1)[0][0] for c, k in fam.items()}
    resolved = Counter(); unresolved = []; gram_ok = 0
    for rc, c, v, u in qty_lines:
        b = base[c]; f = family(u)
        g = cv.grams(c, u, v)
        if g is not None:
            gram_ok += 1
        if f == b:
            resolved['same'] += 1; continue
        if b == 'g':
            ok = g is not None
        elif b == 'ml':
            ok = cv.ml(c, u, v) is not None
        else:  # 基準是某個個數單位
            per_b = cv.per.get(c, {}).get(b)
            ok = g is not None and per_b is not None
        if ok:
            resolved['converted'] += 1
        else:
            unresolved.append((rc, c, v, u, b))
    r['resolved_same'] = resolved['same']; r['resolved_converted'] = resolved['converted']
    r['resolved'] = resolved['same'] + resolved['converted']
    r['resolved_pct'] = r['resolved'] / len(qty_lines) if qty_lines else 1.0
    r['gram_ok'] = gram_ok; r['gram_pct'] = gram_ok / len(qty_lines) if qty_lines else 1.0
    r['unresolved'] = unresolved
    r['base'] = base
    gen = conv.get('generic') or []; per = conv.get('per_ingredient') or []
    r['conv_total'] = len(gen) + len(per)
    r['conv_sourced'] = sum(1 for e in gen + per if e.get('source') not in (None, 'estimate'))
    r['conv_estimate'] = sum(1 for e in gen + per if e.get('source') == 'estimate')
    return r


def problems(r):
    """回傳不合格項目清單（空＝合格）。"""
    p = []
    vocab, units, conv = r['vocab'], r['units'], r['conv']
    cat_of, mode_of = r['cat_of'], r['mode_of']
    if r['used_without_category']:
        p.append(f"{len(r['used_without_category'])} 個食譜用到的食材沒有採買分區：{r['used_without_category'][:8]}")
    if r['vocab_without_category']:
        p.append(f"{len(r['vocab_without_category'])} 個詞表食材沒有採買分區：{r['vocab_without_category'][:8]}")
    for i in r['meta']['items']:
        if i['concept'] not in vocab:
            p.append(f"ingredient_meta 有詞表沒有的食材：{i['concept']}")
        if i['category'] not in mode_of:
            p.append(f"ingredient_meta 分區不在分區表內：{i['concept']} → {i['category']}")
    for i in r['meta']['items']:
        t = i.get('seasoning'); ns = i.get('non_seasoning')
        if t is not None and t not in SEASONING_TYPES:
            p.append(f"調味料類型不在允許清單內：{i['concept']} → {t}")
        if t is not None and ns:
            p.append(f"同時標了調味料與非調味料：{i['concept']}")
        if i['category'] in SEASONING_CATS and t is None and not ns:
            p.append(f"調味料分區的食材沒有明確標類型或「非調味料」：{i['concept']}")
        if t is None and (i.get('compound') or i.get('staple')):
            p.append(f"非調味料不能標 compound／staple：{i['concept']}")
        if t is not None and i['category'] in FRESH_CATS and t != '辛香料':
            p.append(f"蔬菜、肉品等生鮮分區只有辛香料（蔥薑蒜辣椒）可以標類型：{i['concept']} → {t}")
    dup = [k for k, n in Counter(i['concept'] for i in r['meta']['items']).items() if n > 1]
    if dup:
        p.append(f'ingredient_meta 食材重複：{dup[:8]}')
    srcs = conv.get('sources') or {}
    seen = set()
    for e in (conv.get('generic') or []) + (conv.get('per_ingredient') or []):
        tag = f"{e.get('concept', '通用')}/{e.get('unit')}"
        if e.get('source') not in srcs:
            p.append(f'換算沒有出處（沒有出處就不換算）：{tag}')
        if e.get('precision') not in PRECISIONS:
            p.append(f'換算沒有標精度：{tag}')
        if e.get('unit') not in units:
            p.append(f'換算用了詞表沒有的單位：{tag}')
        if e.get('concept') and e['concept'] not in vocab:
            p.append(f'換算用了詞表沒有的食材：{tag}')
        if e.get('source') == 'estimate' and (e.get('precision') != 'estimate' or not e.get('basis')):
            p.append(f'估計值必須標 precision: estimate 並寫依據：{tag}')
        if e.get('precision') == 'usda' and not e.get('fdc'):
            p.append(f'usda 精度必須附 fdc 編號：{tag}')
        v = e.get('g', e.get('value'))
        if not isinstance(v, (int, float)) or v <= 0:
            p.append(f'換算數值不是正數：{tag}')
        key = (e.get('concept'), e.get('unit'), tuple(e.get('only_concepts') or []))
        if key in seen:
            p.append(f'換算重複：{tag}')
        seen.add(key)
    # 與網頁顯示用換算表（site/conversions.yaml）不得矛盾
    per = {(e['concept'], e['unit']): e for e in conv.get('per_ingredient') or []}
    for it in r['seeds'].get('items') or []:
        for c in it.get('concepts') or []:
            if 'g_per_tbsp' in it:
                e = per.get((c, 'tbsp'))
                if not e or abs(e['g'] - it['g_per_tbsp']) > 1e-6:
                    p.append(f'與 site/conversions.yaml 不一致（每大匙）：{c}')
            if 'g_per_piece' in it:
                pu = 'clove' if c == 'ing/garlic' else 'slice' if c == 'ing/ginger' else 'piece'
                e = per.get((c, pu))
                if not e or abs(e['g'] - it['g_per_piece']) > 1e-6:
                    p.append(f'與 site/conversions.yaml 不一致（每個）：{c}')
    if r['resolved_pct'] < RESOLVED_MIN:
        p.append(f"列量食材有量的行只有 {r['resolved_pct']:.1%} 能併成同一個合計（下限 {RESOLVED_MIN:.0%}）")
    return p


def report(r):
    n = len(r['used'])
    print(f"食譜用到的食材概念 {n} 個，有採買分區 {n - len(r['used_without_category'])} 個（{(n - len(r['used_without_category'])) / n:.1%}）；詞表全部 {len(r['vocab'])} 個，有分區 {len(r['vocab']) - len(r['vocab_without_category'])} 個")
    print(f"食材行 {r['lines']} 行：有數量 {r['quantified']}、適量／少許等沒數量 {r['unquantified']}")
    print(f"  列量分區的有量行 {r['qty_lines']} 行；只列名稱分區的有量行 {r['name_only_lines']} 行（標為不列量）")
    print(f"  列量有量行能併成同一個合計：{r['resolved']}／{r['qty_lines']} = {r['resolved_pct']:.1%}（本來同單位 {r['resolved_same']}、靠換算 {r['resolved_converted']}）；其中能換成公克 {r['gram_ok']} 行（{r['gram_pct']:.1%}）")
    tg = [i for i in r['meta']['items'] if i.get('seasoning')]
    usedset = set(r['used'])
    bt = Counter(i['seasoning'] for i in tg)
    print(f"調味料標記：{len(tg)} 個食材（食譜用到 {sum(1 for i in tg if i['concept'] in usedset)} 個）；"
          + '、'.join(f'{k} {v}' for k, v in bt.most_common())
          + f"；複合醬料／綜合香料 {sum(1 for i in tg if i.get('compound'))}、基本款（鹽糖油醬油等，一樣列入）{sum(1 for i in tg if i.get('staple'))}")
    print(f"換算條目 {r['conv_total']} 筆：有出處 {r['conv_sourced']}、估計值 {r['conv_estimate']}")
    s = analyse(drop_estimates=True)
    print(f"  若不採用任何估計值，只靠有出處的換算：能併成同一個合計 {s['resolved']}／{s['qty_lines']} = {s['resolved_pct']:.1%}；能換成公克 {s['gram_ok']} 行（{s['gram_pct']:.1%}）")


def main(argv):
    r = analyse()
    report(r)
    if '--list' in argv:
        c = Counter((x[1], x[3], x[4]) for x in r['unresolved'])
        print(f"換算不到的行 {len(r['unresolved'])} 行：")
        for (cc, u, b), n in c.most_common():
            print(f"  {n:3d}  {cc} {u}（基準 {b}）")
    pr = problems(r)
    for x in pr:
        print('不合格：' + x)
    return 1 if pr else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
