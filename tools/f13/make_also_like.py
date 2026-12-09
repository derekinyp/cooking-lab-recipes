#!/usr/bin/env python3
"""產生「你可能也想做」對照檔 vocab/also_like.yaml（F13 上網站）。
規則（秘書 2026-12-09 轉達，振達核准 F13 上網站）：
- 總菜單 120 道裡的菜：用主要層的相似度（做法 3＋味型 2＋主料 2，滿分 7），只收 4 分以上；同分時依味型大類、工具、時間、地區排先後。
- 其他已上架的菜：用補充層（主料、食材、烹法、工具），而且只推薦同一群的菜（補充層分群不穩，不跨群），補充層相似度要 ≥0.30。
- 總菜單裡「一道 ≥4 分的相近菜都沒有」的菜（單獨一格）：改用補充層，規則和其他已上架的菜相同（同群、≥0.30）。秘書 2026-12-09 19:45 決定。
- 補充層的推薦可以包含總菜單裡的菜（跨層，只要同群）。秘書 2026-12-09 19:45 決定。
- 只連到網站上有的菜；不收甲魚、田雞、蟲類；最多 5 道，不夠就少列，一道都沒有就不放這一節。
用法：/workspace/cooking-system/plans/extensions/f13/.venv/bin/python tools/f13/make_also_like.py
資料來源：plans/tools/menu120.yaml、F13 補充層分群 plans/extensions/f13/out/b_results.json、已上架食譜（唯讀）。不改食譜 YAML。"""
import collections, json, sys
from pathlib import Path
import yaml

ROOT = Path(__file__).resolve().parents[2]
F13 = Path('/workspace/cooking-system/plans/extensions/f13')
sys.path.insert(0, str(F13)); sys.path.insert(0, str(ROOT / 'site')); sys.path.insert(0, str(ROOT / 'tools'))
from f13_lib import load_a, sim_a, FORBIDDEN          # noqa: E402
import f13_b                                          # noqa: E402  （讀補充層的相似度算法；會重寫 f13/out/b_results.json，內容相同）

TOP = 5
THRESHOLD = 4
SUPP_MIN = 0.30   # 補充層：和補充層連線用的最低相似度相同；同群但相似度低於這個的不列（不拿不相近的菜湊數）

order = yaml.safe_load((ROOT / 'site/order.yaml').read_text(encoding='utf-8'))
import build_site as B                                 # noqa: E402
pub = {}
for p in sorted((ROOT / 'recipes').glob('*.yaml')):
    if p.name.split('.')[0] not in order: continue
    m = B.build_model(p)
    if (m['r'].get('kind') or 'dish') != 'dish': continue
    pub[m['slug']] = m['name']

_, nodes = load_a()
# 總菜單 → 網站 slug：先用菜單記的 slug，再用菜名
menu_slug = {}
for n in nodes:
    if n.get('slug') and n['slug'] in pub: menu_slug[n['name']] = n['slug']
    else:
        hit = [s for s, nm in pub.items() if nm == n['name']]
        if hit: menu_slug[n['name']] = hit[0]
main_slugs = set(menu_slug.values())

def forbidden(name): return any(w in name for w in FORBIDDEN)

def tiebreak(a, b):
    return 0.5 * (a['flavor_family'] == b['flavor_family']) + 0.3 * (a['tool'] == b['tool']) + 0.2 * (a['time'] == b['time']) + 0.1 * (a['region'] == b['region'])

out = {}
stats = collections.Counter()
bres = json.loads((F13 / 'out' / 'b_results.json').read_text(encoding='utf-8'))
part = bres['partition']
bslug = bres['dish_slug']                      # 補充層菜名（網站菜名）→ slug
feats = {f['slug']: f for f in f13_b.feats}

def supp_recs(s, nm):
    """補充層：同一群、補充層相似度 ≥ SUPP_MIN、最多 TOP 道（可含總菜單裡的菜）。"""
    g = part.get(nm)
    if g is None or s not in feats: return g, []
    same = [x for x, xn in bslug.items() if part.get(x) == g and x != nm and xn in pub and not forbidden(x)]
    ranked = sorted(((f13_b.score(feats[s], feats[bslug[x]]), bslug[x], x) for x in same), key=lambda t: (-t[0], t[1]))
    return g, [{'slug': sl, 'score': round(sc, 3)} for sc, sl, x in ranked if sc >= SUPP_MIN][:TOP]

# 主要層
for a in nodes:
    if a['name'] not in menu_slug: continue
    cands = sorted(((sim_a(a, b), tiebreak(a, b), b['name']) for b in nodes if b is not a and sim_a(a, b) >= THRESHOLD),
                   key=lambda t: (-t[0], -t[1], t[2]))
    recs = []
    for s, tb, nm in cands:
        if nm not in menu_slug or forbidden(nm): continue
        recs.append({'slug': menu_slug[nm], 'score': s})
        if len(recs) == TOP: break
    others = {}
    for b in nodes:
        if b is not a and b['name'] in menu_slug: others[menu_slug[b['name']]] = sim_a(a, b)
    slug = menu_slug[a['name']]
    isolated = not cands          # 總菜單裡一道 ≥4 分的相近菜都沒有（單獨一格）
    if isolated:
        # 秘書 2026-12-09 19:45：總菜單裡單獨的菜改用補充層（同群、同一個下限）
        g, recs = supp_recs(slug, pub[slug])
        out[slug] = {'layer': 'main_isolated', 'group': g, 'main_sim': {k: others[k] for k in sorted(others)}, 'recs': recs}
        stats[('main_isolated→補充層', len(recs))] += 1
        continue
    out[slug] = {'layer': 'main', 'group': part.get(pub[slug]), 'main_sim': {k: others[k] for k in sorted(others)}, 'recs': recs}   # group 以網站菜名當鍵（補充層）
    stats[('main', len(recs))] += 1

# 補充層：同群
for s, nm in sorted(pub.items()):
    if s in main_slugs: continue
    g, recs = supp_recs(s, nm)
    out[s] = {'layer': 'supplementary', 'group': g, 'recs': recs}
    stats[( 'supplementary', len(recs))] += 1

groups = collections.defaultdict(list)
for nm, g in part.items(): groups[g].append(bslug.get(nm, nm))

doc = {
    'scheme': 'also_like',
    'version': '1.0',
    'generated_by': 'tools/f13/make_also_like.py',
    'note': '「你可能也想做」對照檔：每道已上架的菜列出最多 5 道相近的菜。main_sim＝主要層這道菜對總菜單其他已上架菜的相似度；group＝補充層的群。兩者只給測試核對規則用，頁面不顯示。主要層＝總菜單 120 道（做法 3＋味型 2＋主料 2，4 分以上）；總菜單裡一道相近菜都沒有的（layer: main_isolated）和其他已上架的菜（layer: supplementary）一樣用補充層，只推同一群、補充層相似度 0.30 以上；補充層的推薦可以包含總菜單裡的菜。只連網站上有的菜；不收甲魚、田雞、蟲類。不改任何食譜。',
    'dishes': {k: out[k] for k in sorted(out)},
}
(ROOT / 'vocab' / 'also_like.yaml').write_text(yaml.safe_dump(doc, allow_unicode=True, sort_keys=False), encoding='utf-8')
for k in sorted(stats): print(k, stats[k])
print('寫好', ROOT / 'vocab' / 'also_like.yaml', len(out))
