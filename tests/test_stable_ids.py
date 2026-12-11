#!/usr/bin/env python3
"""防雪崩測試（振達 2026-12-12 裁決）：詞表新增一個食材時，不能讓全部食譜的雜湊跟著變。
在暫存資料夾複製一份食譜與詞表（照片資料夾用連結，不複製），用 tools/sync_d1.py 的同一套程式算三次：
  基準 → 情境 A：只在詞表新增 1 個食材（沒有菜用到）→ 更新食譜 0 道，維度表只寫新增的那幾列
       → 情境 B：新增 1 個食材、只有 1 道菜當主料用到 → 更新食譜只有那 1 道，其餘菜的買菜／冰箱／一週菜單資料一字不差
並檢查買菜、冰箱、一週菜單的每道菜資料裡沒有排序位置編號（材料一律是 ing/xxx 代號）。
"""
import json, shutil, subprocess, sys, tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
fails = []
def ok(c, msg):
    if not c:
        fails.append(msg); print('  失敗：' + msg)

RECIPE = 'rui_shi_su_li_shi_xiao_niu_rou.switzerland.home.yaml'
NEW_ID = 'ing/zz_stable_id_probe'
PROBE = r'''
import json, sys
sys.path.insert(0, sys.argv[1] + '/tools')
import sync_d1 as S
ds = S.collect_dataset()
prev = json.load(open(sys.argv[2])) if sys.argv[2] != '-' else None
chunks, st, stats = S.generate_sql_chunks(ds, prev)
json.dump(st, open(sys.argv[3], 'w'))
per = {r['slug']: {k: r[k] for k in ('shopping_json', 'fridge_json', 'weekly_json')} for r in ds['recipes']}
json.dump({'stats': stats, 'writes': S.count_writes(chunks), 'per': per}, open(sys.argv[4], 'w'), ensure_ascii=False)
'''


def add_vocab(tmp):
    ing = tmp / 'vocab/ingredients.yaml'; meta = tmp / 'vocab/ingredient_meta.yaml'
    t = ing.read_text(encoding='utf-8')
    anchor = '  - {id: ing/veal, zh: 小牛肉,'
    assert anchor in t
    ing.write_text(t.replace(anchor, '  - {id: ' + NEW_ID + ', zh: 一號測試肉, note: "防雪崩測試"}\n' + anchor, 1), encoding='utf-8')
    m = meta.read_text(encoding='utf-8')
    anchor = '  - {concept: ing/veal, category: 肉品,'
    assert anchor in m
    meta.write_text(m.replace(anchor, '  - {concept: ' + NEW_ID + ', category: 肉品, taxon_l1: 牛肉, taxon_l2: 牛肉切塊與絞肉}\n' + anchor, 1), encoding='utf-8')


def use_in_recipe(tmp):
    r = tmp / 'recipes' / RECIPE
    x = r.read_text(encoding='utf-8')
    anchor = '- id: i_mushroom\n'
    assert anchor in x
    r.write_text(x.replace(anchor, '- id: i_probe\n  concept: ' + NEW_ID + '\n  label: 一號測試肉\n  role: 主料\n'
                            '  qty: {value: 100, unit: g, raw_text: 測試 100 g, evidence: S1, status: sourced}\n' + anchor, 1), encoding='utf-8')


with tempfile.TemporaryDirectory(prefix='stable_ids_') as td:
    tmp = Path(td)
    for d in ('tools', 'vocab', 'recipes'):
        shutil.copytree(ROOT / d, tmp / d)
    shutil.copytree(ROOT / 'site', tmp / 'site', ignore=lambda p, names: ['static'] if Path(p) == ROOT / 'site' else [])
    (tmp / 'site/static').symlink_to(ROOT / 'site/static')
    (tmp / 'probe.py').write_text(PROBE, encoding='utf-8')

    def probe(tag, prev):
        subprocess.run([sys.executable, str(tmp / 'probe.py'), str(tmp), prev, str(tmp / f'st_{tag}.json'), str(tmp / f'out_{tag}.json')],
                       check=True, cwd=tmp)
        return json.loads((tmp / f'out_{tag}.json').read_text(encoding='utf-8'))

    print('== 基準')
    base = probe('base', '-')
    # 每道菜的買菜／冰箱／一週菜單資料：材料一律是 ing/xxx 代號，不是位置編號
    bad = []
    for s, p in base['per'].items():
        sh = json.loads(p['shopping_json']) if p['shopping_json'] else None
        if sh and not all(isinstance(l[0], str) and l[0].startswith('ing/') for l in sh['l']):
            bad.append(('買菜', s))
        fr = json.loads(p['fridge_json']) if p['fridge_json'] else None
        if fr and not all(isinstance(n, str) and all(x.startswith('ing/') for x in n.split('|')) for n in fr['N']):
            bad.append(('冰箱', s))
        wk = json.loads(p['weekly_json']) if p['weekly_json'] else None
        if wk and not all(isinstance(f, str) for f in wk['f']):
            bad.append(('一週菜單', s))
    ok(not bad, f'每道菜資料裡還有位置編號：{bad[:5]}')

    print('== 情境 A：詞表只新增 1 個食材')
    add_vocab(tmp)
    a = probe('A', str(tmp / 'st_base.json'))
    print('  ', a['stats']['recipes_upserted'], '道食譜；維度表', a['stats']['dim_rows_upserted'], '；SQL', a['writes'])
    ok(a['stats']['recipes_upserted'] == 0, f"新增沒人用的食材卻更新了 {a['stats']['recipes_upserted']} 道食譜")
    ok(a['stats']['dims_mode'] == 'diff', '維度表應該是逐列差異更新')
    ok(sum(a['stats']['dim_rows_upserted'].values()) == 2, f"維度表應只寫 2 列（食材＋食材分類）：{a['stats']['dim_rows_upserted']}")
    ok(a['writes']['delete_all'] == 0, '不該有整表 DELETE')
    ok(a['writes']['statements'] <= 10, f"寫入語句太多：{a['writes']}")

    print('== 情境 B：新增 1 個食材，只有 1 道菜用到')
    use_in_recipe(tmp)
    b = probe('B', str(tmp / 'st_base.json'))
    print('  ', b['stats']['recipes_upserted'], '道食譜；維度表', b['stats']['dim_rows_upserted'], '；SQL', b['writes'])
    ok(b['stats']['recipes_upserted'] == 1, f"只有 1 道菜用到新食材，卻更新了 {b['stats']['recipes_upserted']} 道")
    slug = RECIPE.split('.')[0]
    changed = sorted(s for s in base['per'] if base['per'][s] != b['per'].get(s))
    ok(changed == [slug], f'買菜／冰箱／一週菜單資料有變的菜應只有 {slug}：{changed[:8]}')
    ok(b['writes']['delete_all'] == 0, '不該有整表 DELETE')
    ok(b['writes']['statements'] <= 200, f"寫入語句太多：{b['writes']}")

if fails:
    print(f'失敗 {len(fails)} 項'); sys.exit(1)
print('通過：新增食材不會造成全體食譜雜湊雪崩')
