#!/usr/bin/env python3
"""/explore/ 三頁資料檢查：所有已點亮的食譜連結代號，100% 要存在於 recipes/ 與建置後的頁面（0 個 404）；
各菜系的已收錄／待補數字要和卡片清單、總覽的館藏統計對得上；全站不可再有「歐美料理」字樣。
需先跑過 python3 site/build_site.py（tests/run.sh 已安排在前面）。"""
import json, sys, re
from pathlib import Path
ROOT = Path(__file__).resolve().parent.parent
D = ROOT / 'app/public/explore/data'
PAGES = ROOT / 'build/static-site/recipes'
fails = []
def ok(c, m):
    if not c: fails.append(m)

def load(n): return json.load(open(D / (n + '.json'), encoding='utf-8'))
cn8, west, ov, rc = load('cn8'), load('west20'), load('overview'), load('overview-recipes')

def walk(o, out):
    if isinstance(o, dict):
        for k, v in o.items():
            if k == 'slug' and isinstance(v, str): out.add(v)
            elif k in ('slugs', 'startSlugs') and isinstance(v, list): out.update(x for x in v if isinstance(x, str))
            elif k == 'names' and isinstance(v, dict): out.update(v.keys())
            elif k == 'cells' and isinstance(v, list) and v and isinstance(v[0], list):
                for c in v: out.update(c[3])
            else: walk(v, out)
    elif isinstance(o, list):
        for x in o: walk(x, out)
linked = set()
for o in (cn8, west, rc): walk(o, linked)
recipe_slugs = {p.name.split('.')[0] for p in (ROOT / 'recipes').glob('*.yaml')}
page_slugs = {p.stem for p in PAGES.glob('*.html')}
ok(len(page_slugs) > 0, '找不到建置後的食譜頁，請先跑 python3 site/build_site.py')
missing_yaml = sorted(s for s in linked if s not in recipe_slugs)
missing_page = sorted(s for s in linked if s not in page_slugs)
ok(not missing_yaml, f'recipes/ 找不到：{missing_yaml[:8]}')
ok(not missing_page, f'建置後頁面找不到（會 404）：{missing_page[:8]}')

# 代表菜：已點亮／待補
lit_cn = [d for c in cn8['cuisines'].values() for d in c['dishes'] if d.get('slug')]
pend_cn = sorted(d['n'] for c in cn8['cuisines'].values() for d in c['dishes'] if d.get('pending'))
lit_w = [d for c in west['cards'].values() for d in c['dishes'] if d.get('slug')]
pend_w = [d['zh'] for c in west['cards'].values() for d in c['dishes'] if d.get('pending')]
ok(all(bool(d.get('slug')) != bool(d.get('pending')) for c in cn8['cuisines'].values() for d in c['dishes']), 'cn8 有菜同時（或都沒有）slug 與 pending')
ok(all(bool(d.get('slug')) != bool(d.get('pending')) for c in west['cards'].values() for d in c['dishes']), 'west20 有菜同時（或都沒有）slug 與 pending')
ok(pend_cn == ['徽州臭鱖魚', '淡糟香螺片'], f'八大待補應只剩徽州臭鱖魚、淡糟香螺片：{pend_cn}')
ok(not pend_w, f'世界二十大不應有待補：{pend_w}')
MAP = {('希臘優格黃瓜醬', 'xi_la_you_ge_huang_gua_jiang'),
       ('巴伊亞椰奶紅棕櫚油海鮮煲', 'ba_yi_ya_ye_nai_hong_zong_lu_you_hai_xian_guo'),
       ('匈牙利牧羊人燉牛肉湯', 'xiong_ya_li_hong_jiao_dun_niu_rou_tang'),
       ('匈牙利紅椒燉牛肉湯', 'xiong_ya_li_hong_jiao_dun_niu_rou_tang')}
got = {(d['zh'], d['slug']) for d in lit_w}
ok(MAP <= got, f'名稱對應不對：{sorted(MAP - got)}')
for s in ('guang_dong_cui_pi_shao_e', 'tang_cu_huang_he_li_yu', 'qing_dun_xie_fen_shi_zi_tou', 'qian_cai_men_rou', 'hui_zhou_mao_dou_fu', 'shi_er_dun_tu_ji', 'zui_zao_ji'):
    ok(s in {d['slug'] for d in lit_cn}, f'八大補齊的 {s} 沒點亮')

# 統計對得上
lib = ov['library']
idx_n = len(re.findall(r'data-grp="', (ROOT / 'build/static-site/index.html').read_text(encoding='utf-8')))
ok(lib['total'] == idx_n == rc['total'], f"館藏總數對不上：總覽 {lib['total']}／首頁卡片 {idx_n}／分析 {rc['total']}")
ok(sum(g['n'] for g in lib['groups']) == lib['total'], '各大類加總 ≠ 總數')
for g in lib['groups']:
    if g['subs']: ok(sum(n for _, n in g['subs']) == g['n'], f"{g['name']} 子類加總 ≠ {g['n']}")
names = {g['name']: g['n'] for g in lib['groups']}
ok(names.get('中華八大菜系') == 173 and names.get('西式／異國料理') == 173, f'大類數字不對：{names}')
# 歐美料理 殘留
bad = [str(p.relative_to(ROOT)) for p in (ROOT / 'app/public/explore').rglob('*') if p.is_file() and p.suffix in ('.json', '.js', '.html', '.css') and '歐美料理' in p.read_text(encoding='utf-8')]
ok(not bad, f'/explore/ 仍有「歐美料理」：{bad}')
print(f'/explore/ 連結 {len(linked)} 個代號；八大點亮 {len(lit_cn)}／待補 {len(pend_cn)}；世界二十大點亮 {len(lit_w)}／待補 {len(pend_w)}；館藏 {lib["total"]} 道')
if fails:
    print('失敗：'); [print(' -', f) for f in fails]; sys.exit(1)
print('通過')
