#!/usr/bin/env python3
"""來源網址檢查：
- 若 catalog.yaml（或環境變數 RECIPE_CATALOG）為該菜列了來源網址，頁面與食譜檔只能用清單上的網址。
- 一律拒絕 shturl.cc 這類假短網址（先前模型曾輸出假的 .php 連結）。
結束代碼：0 通過、1 失敗。清單沒列網址的菜不因此失敗。"""
import os, re, sys, yaml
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
if CATALOG.exists():
    data = yaml.safe_load(CATALOG.read_text(encoding='utf-8')) or {}
    for d in data.get('dishes') or []:
        srcs = d.get('sources') or []
        urls = [norm(x) if isinstance(x, str) else norm((x or {}).get('url')) for x in srcs]
        urls = [u for u in urls if u]
        if urls and d.get('slug'):
            allow[d['slug']] = set(urls)
else:
    print(f'（找不到 {CATALOG}，只檢查假短網址）')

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
    for u in urls_in_html(p):
        host = urlparse(u).netloc.lower()
        if host in BAD_HOSTS or host.endswith('.shturl.cc'):
            fails.append(f'{slug}: 頁面來源是假短網址 {u}')
        if slug in allow and norm(u) not in allow[slug]:
            fails.append(f'{slug}: 頁面來源不在清單中 {u}（清單：{"、".join(sorted(allow[slug]))}）')

# recipe yaml (same rule)
for p in sorted((ROOT / 'recipes').glob('*.yaml')):
    slug = p.name.split('.')[0]
    for u in urls_in_yaml(p):
        host = urlparse(u).netloc.lower()
        if host in BAD_HOSTS or host.endswith('.shturl.cc'):
            fails.append(f'{slug}: 食譜檔來源是假短網址 {u}')
        if slug in allow and norm(u) not in allow[slug]:
            fails.append(f'{slug}: 食譜檔來源不在清單中 {u}（清單：{"、".join(sorted(allow[slug]))}）')

if fails:
    print(f'失敗 {len(fails)} 項（來源網址）：')
    for x in fails[:80]:
        print('  ' + x)
    sys.exit(1)
print(f'來源網址檢查：通過（清單列了網址的菜 {len(allow)} 道；已擋 shturl.cc）')
