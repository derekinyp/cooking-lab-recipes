#!/usr/bin/env python3
"""延伸功能資料底座（採買分區＋單位換算）的唯讀檢查。

只讀 recipes/、vocab/、site/conversions.yaml；不寫任何檔、不改任何頁面。
通過條件：每個食材都有採買分區；列量食材的有量行 95% 以上能併成同一個合計；
每筆換算都有出處與精度標示；與網頁換算表（site/conversions.yaml）不矛盾。
另外用「故意弄壞」的記憶體副本確認這些檢查真的抓得到錯。"""
import copy, hashlib, sys
from pathlib import Path
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'tools'))
import ext_data_check as X
import yaml

n = 0; fails = []
def ok(c, m):
    global n
    n += 1
    if not c:
        fails.append(m); print('失敗　' + m)

def digest(paths):
    h = hashlib.sha256()
    for p in sorted(paths):
        h.update(str(p).encode()); h.update(Path(p).read_bytes())
    return h.hexdigest()

watch = list((ROOT / 'recipes').glob('*.yaml')) + [ROOT / 'vocab/ingredients.yaml', ROOT / 'vocab/units.yaml', ROOT / 'site/conversions.yaml']
docs_before = sorted((str(p.relative_to(ROOT)), p.stat().st_size, p.stat().st_mtime_ns) for p in (ROOT / 'build' / 'static-site').rglob('*') if p.is_file()) if (ROOT / 'build' / 'static-site').exists() else []
before = digest(watch)

r = X.analyse()
ok(not X.problems(r), '資料檢查沒有不合格項目：' + '；'.join(X.problems(r))[:300])
ok(len(r['used']) > 700, f"食譜用到的食材概念數合理（{len(r['used'])}）")
ok(not r['used_without_category'], f"食譜用到的食材都有採買分區（缺 {len(r['used_without_category'])}）")
ok(not r['vocab_without_category'], f"詞表全部食材都有採買分區（缺 {len(r['vocab_without_category'])}）")
ok(r['resolved_pct'] >= X.RESOLVED_MIN, f"列量有量行能併成同一個合計 {r['resolved_pct']:.1%}（下限 {X.RESOLVED_MIN:.0%}）")
ok(r['conv_total'] == r['conv_sourced'] + r['conv_estimate'], '每筆換算不是「有出處」就是「估計值」')
ok(all(e.get('basis') for e in r['conv']['per_ingredient']), '每筆食材換算都寫了依據')

# 已定案的通用換算
cv = X.Conv(r['conv'])
ok(cv.ml_per('tbsp', 'ing/salt') == 15 and cv.ml_per('tsp', 'ing/salt') == 5, '1 大匙＝15 毫升、1 小匙＝5 毫升')
ok(cv.ml_per('cup', 'ing/milk') == 240, '一般 1 杯＝240 毫升')
ok(cv.ml_per('cup', 'ing/rice_raw') == 180 and cv.ml_per('cup', 'ing/glutinous_rice') == 180, '白米、糯米 1 杯＝180 毫升（電鍋量米杯）')
ok(cv.liang() == 37.5, '1 台兩＝37.5 公克')
ok(abs(cv.grams('ing/salt', 'tbsp', 2) - 36) < 1e-6, '鹽 2 大匙＝36 公克（與網頁換算表相同）')
ok(abs(cv.grams('ing/rice_raw', 'cup', 1) - 11.7 * 12) < 1e-6, '白米 1 杯（180 毫升）＝140.4 公克')
ok(abs(cv.grams('ing/scallion', 'stalk', 4) - 100) < 1e-6, '蔥 4 根＝100 公克')
ok(cv.grams('ing/salt', 'handful', 1) is None, '「一把」沒有出處，不換算')
ok(cv.grams('ing/salt', 'pinch', 1) is None, '「一撮」沒有出處，不換算')

# 故意弄壞：檢查要抓得到
def broken(**kw):
    meta = copy.deepcopy(r['meta']); conv = copy.deepcopy(r['conv']); seeds = copy.deepcopy(r['seeds'])
    kw['f'](meta, conv, seeds)
    return X.problems(X.analyse(meta=meta, conv=conv, seeds=seeds))
def has(pr, key): return any(key in x for x in pr)

pr = broken(f=lambda m, c, s: m['items'].pop(0))
ok(has(pr, '沒有採買分區'), '拿掉一個食材的分區 → 抓得到')
pr = broken(f=lambda m, c, s: m['items'][0].update(category='不存在的分區'))
ok(has(pr, '分區不在分區表內'), '分區名稱打錯 → 抓得到')
pr = broken(f=lambda m, c, s: c['per_ingredient'][0].pop('source'))
ok(has(pr, '沒有出處'), '換算拿掉出處 → 抓得到')
pr = broken(f=lambda m, c, s: c['per_ingredient'][0].update(source='不存在的出處'))
ok(has(pr, '沒有出處'), '換算出處不在出處表 → 抓得到')
pr = broken(f=lambda m, c, s: c['per_ingredient'][0].pop('precision'))
ok(has(pr, '沒有標精度'), '換算拿掉精度 → 抓得到')
def drop_basis(m, c, s):
    for e in c['per_ingredient']:
        if e['source'] == 'estimate':
            e.pop('basis'); break
pr = broken(f=drop_basis)
ok(has(pr, '估計值必須'), '估計值沒寫依據 → 抓得到')
def usda_no_fdc(m, c, s):
    for e in c['per_ingredient']:
        if e['precision'] == 'usda':
            e.pop('fdc'); break
ok(has(broken(f=usda_no_fdc), 'fdc'), 'usda 精度沒附編號 → 抓得到')
def drift(m, c, s):
    for e in c['per_ingredient']:
        if e['concept'] == 'ing/salt' and e['unit'] == 'tbsp':
            e['g'] = 17
ok(has(broken(f=drift), '不一致'), '與網頁換算表數值不一致 → 抓得到')
def strip_all(m, c, s): c['per_ingredient'] = []; c['generic'] = c['generic'][:3]
ok(has(broken(f=strip_all), '能併成同一個合計'), '換算表被清空 → 覆蓋率不足抓得到')
def bad_concept(m, c, s): c['per_ingredient'].append({'concept': 'ing/no_such', 'unit': 'piece', 'g': 1, 'precision': 'estimate', 'source': 'estimate', 'basis': 'x'})
ok(has(broken(f=bad_concept), '詞表沒有的食材'), '換算用了詞表沒有的食材 → 抓得到')
def bad_unit(m, c, s): c['per_ingredient'][0]['unit'] = 'no_such_unit'
ok(has(broken(f=bad_unit), '詞表沒有的單位'), '換算用了詞表沒有的單位 → 抓得到')
def neg(m, c, s): c['per_ingredient'][0]['g'] = -1
ok(has(broken(f=neg), '不是正數'), '換算數值非正數 → 抓得到')
def dup(m, c, s): c['per_ingredient'].append(dict(c['per_ingredient'][0]))
ok(has(broken(f=dup), '換算重複'), '換算重複 → 抓得到')

# 調味料標記
tg = {i['concept']: i for i in r['meta']['items'] if i.get('seasoning')}
for c, t in [('ing/shacha_sauce', '醬料'), ('ing/oyster_sauce', '醬料'), ('ing/pixian_doubanjiang', '醬料'), ('ing/salt', '基礎調味'), ('ing/cooking_oil', '基礎調味'),
             ('ing/soy_sauce', '醬料'), ('ing/rice_vinegar', '酒醋'), ('ing/shaoxing_wine', '酒醋'), ('ing/star_anise', '香料'), ('ing/garlic', '辛香料'), ('ing/scallion', '辛香料')]:
    ok(tg.get(c, {}).get('seasoning') == t, f'{c} 標為 {t}')
ok(all(tg[c].get('compound') for c in ('ing/shacha_sauce', 'ing/oyster_sauce', 'ing/pixian_doubanjiang')), '沙茶醬、蠔油、豆瓣醬整瓶算一項（compound）')
ok(all(tg[c].get('staple') for c in ('ing/salt', 'ing/white_sugar', 'ing/cooking_oil', 'ing/soy_sauce')), '鹽、糖、油、醬油標為基本款但一樣列入調味料')
ok('ing/baking_soda' not in tg and 'ing/cola' not in tg, '小蘇打、可樂不是調味料')
pr = broken(f=lambda m, c, s: m['items'][[i['concept'] for i in m['items']].index('ing/salt')].pop('seasoning'))
ok(has(pr, '沒有明確標類型'), '調味料分區拿掉類型標記 → 抓得到')
pr = broken(f=lambda m, c, s: m['items'][[i['concept'] for i in m['items']].index('ing/salt')].update(seasoning='亂寫'))
ok(has(pr, '類型不在允許清單'), '調味料類型亂寫 → 抓得到')
pr = broken(f=lambda m, c, s: m['items'][[i['concept'] for i in m['items']].index('ing/carrot')].update(seasoning='醬料'))
ok(has(pr, '只有辛香料'), '蔬菜被標成醬料 → 抓得到')

# 與 build_site 詞表掃描相容：新檔裡不能有同時帶 id 與 zh 的詞條
def walk(o, hits):
    if isinstance(o, dict):
        if isinstance(o.get('id'), str) and 'zh' in o: hits.append(o)
        for v in o.values(): walk(v, hits)
    elif isinstance(o, list):
        for v in o: walk(v, hits)
for f in ('vocab/ingredient_meta.yaml', 'vocab/unit_conv.yaml'):
    hits = []; walk(yaml.safe_load((ROOT / f).read_text(encoding='utf-8')), hits)
    ok(not hits, f'{f} 沒有會被詞表掃描誤認的詞條')

# 唯讀：跑完檢查後，食譜、詞表、網頁換算表都沒變，build/static-site 也沒動
ok(digest(watch) == before, '檢查前後 recipes／ingredients／units／conversions 內容完全相同')
docs_after = sorted((str(p.relative_to(ROOT)), p.stat().st_size, p.stat().st_mtime_ns) for p in (ROOT / 'build' / 'static-site').rglob('*') if p.is_file()) if (ROOT / 'build' / 'static-site').exists() else []
ok(docs_before == docs_after, '檢查前後 docs 沒有任何檔案變動')

if fails:
    print(f'失敗 {len(fails)} 項（資料底座檢查，共 {n} 項）'); sys.exit(1)
print(f'資料底座檢查：{n} 項全部通過（食材分區 {len(r["used"])}／{len(r["used"])}、列量有量行可合計 {r["resolved_pct"]:.1%}、換算 {r["conv_total"]} 筆）')
