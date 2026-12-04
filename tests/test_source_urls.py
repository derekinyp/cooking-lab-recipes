#!/usr/bin/env python3
"""來源網址檢查（2026-12-04 19:11 振達新規定後改為「逐字相符」）：
- 清單上的來源（catalog.yaml 的 sources；沒有就用各批菜單 runs-b*/menu-batch-*.yaml 的 sources）是唯一來源。
  已上架的食譜檔（recipes/*.yaml）與頁面（docs/recipes/*.html）列的來源網址集合，必須與清單**完全相同**：
  不可多、不可少、不可換（舊版只擋「多出清單外」）。
- 清單沒有列網址的菜（早期批次，目前 295 道）無從比對，只擋假短網址。
- tests/source_exceptions.yaml：2026-12-04 19:11 查出的、已上線但來源與清單不符的菜（待振達決定）。
  例外只在「該菜目前網址集合＝檔內凍結的集合」時有效；一動就失敗，也不可新增（新增＝改關卡，要記進 CHANGELOG）。
- 一律拒絕 shturl.cc 這類假短網址。
結束代碼：0 通過、1 失敗。"""
import glob, os, re, sys, yaml
from pathlib import Path
from urllib.parse import urlparse, urlunparse
ROOT = Path(__file__).resolve().parent.parent
DOCS = ROOT / 'docs'
CATALOG = Path(os.environ.get('RECIPE_CATALOG') or '/workspace/cooking-system/plans/recipe-batches/catalog.yaml')
BAD_HOSTS = {'shturl.cc', 'www.shturl.cc'}
fails = []

def norm(u):
    if not u: return ''
    p = urlparse(u.strip())
    path = p.path.rstrip('/') or '/'
    return urlunparse((p.scheme, p.netloc.lower(), path, '', '', ''))

allow = {}
menu_files = [f for f in sorted(glob.glob('/workspace/cooking-system/runs-b*/menu-batch-*.yaml'))
              if not re.search(r'raw|bak|query', os.path.basename(f))]
menu_files += glob.glob('/workspace/cooking-system/runs-b4/menu-jia_xiang.yaml')
def srclist(srcs):
    urls = [norm(x) if isinstance(x, str) else norm((x or {}).get('url')) for x in (srcs or [])]
    return frozenset(u for u in urls if u)
menu_lists = {}   # slug -> [frozenset,...]（各批菜單；同一道在多個菜單檔時任一份相符即可）
for f in menu_files:
    d = yaml.safe_load(open(f, encoding='utf-8')) or []
    lst = d if isinstance(d, list) else (d.get('dishes') or d.get('menu') or [])
    for x in lst:
        if isinstance(x, dict) and x.get('slug') and x.get('sources'):
            menu_lists.setdefault(x['slug'], []).append(srclist(x['sources']))
cat_lists = {}
if CATALOG.exists():
    data = yaml.safe_load(CATALOG.read_text(encoding='utf-8')) or {}
    for d in data.get('dishes') or []:
        s = srclist(d.get('sources'))
        if s and d.get('slug'):
            cat_lists[d['slug']] = [s]
else:
    print(f'（找不到 {CATALOG}，只檢查假短網址）')
for slug, v in menu_lists.items():
    allow[slug] = v
allow.update(cat_lists)   # catalog 有列的以 catalog 為準
EXC = {}
_exc = ROOT / 'tests' / 'source_exceptions.yaml'
if _exc.exists():
    for k, v in (yaml.safe_load(_exc.read_text(encoding='utf-8')) or {}).items():
        EXC[k] = frozenset(norm(u) for u in v)

def check(slug, urls, kind):
    got = frozenset(norm(u) for u in urls)
    if not got or slug not in allow:
        return
    if any(got == l for l in allow[slug]):
        return
    if slug in EXC and got == EXC[slug]:
        return
    want = ' ｜ '.join('、'.join(sorted(l)) for l in allow[slug])
    fails.append(f'{slug}: {kind}來源與清單不相符：{"、".join(sorted(got))}（清單：{want}）')

def urls_in_html(path):
    raw = path.read_text(encoding='utf-8')
    m = re.search(r'<ol class="(?:card )?src-list">(.*?)</ol>', raw, re.S)
    if not m: return []
    return re.findall(r'href="([^"]+)"', m.group(1))

def urls_in_yaml(path):
    d = yaml.safe_load(path.read_text(encoding='utf-8')) or {}
    out = []
    for s in ((d.get('recipe') or {}).get('sources') or []):
        if isinstance(s, dict) and s.get('url'):
            out.append(s['url'])
        elif isinstance(s, str) and s.startswith('http'):
            out.append(s)
    return out

# html pages
for p in sorted((DOCS / 'recipes').glob('*.html')):
    slug = p.stem
    us = urls_in_html(p)
    for u in us:
        host = urlparse(u).netloc.lower()
        if host in BAD_HOSTS or host.endswith('.shturl.cc'):
            fails.append(f'{slug}: 頁面來源是假短網址 {u}')
    check(slug, us, '頁面')

# recipe yaml (same rule)
for p in sorted((ROOT / 'recipes').glob('*.yaml')):
    slug = p.name.split('.')[0]
    us = urls_in_yaml(p)
    for u in us:
        host = urlparse(u).netloc.lower()
        if host in BAD_HOSTS or host.endswith('.shturl.cc'):
            fails.append(f'{slug}: 食譜檔來源是假短網址 {u}')
    check(slug, us, '食譜檔')

if fails:
    print(f'失敗 {len(fails)} 項（來源網址）：')
    for x in fails[:80]:
        print('  ' + x)
    sys.exit(1)
print(f'來源網址檢查：通過（清單列了網址的菜 {len(allow)} 道，逐字相符；待決定例外 {len(EXC)} 道；已擋 shturl.cc）')
