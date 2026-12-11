#!/usr/bin/env python3
"""由總菜單（階段與分類）產生 site/phases.yaml：每道菜屬於哪個階段、細分類是什麼。
首頁「菜系或地區」篩選照這份檔分成五組：台灣家常（①）、八大菜系（②，細分八個菜系）、日本（④）、韓國（④）、西方國家（③，細分各國）。
分組以總菜單的階段為準，不看菜目前掛的菜系標籤。
用法：python3 tools/sync_phases.py --master <menu-all-final.md> [--catalog <catalog.yaml>]
  1. 菜名和總菜單相同（括號裡的說明不算） → 照總菜單的階段與細分類。
  2. 總菜單找不到同名（改名、換菜、電鍋版）→ 照批次清單 catalog 裡該菜的階段與菜系。
  3. 兩邊都沒有 → 不寫進檔案；建置時會列出來提醒，並暫時依食譜檔的菜系標籤歸組。"""
import argparse, re, sys, yaml
from pathlib import Path
ROOT = Path(__file__).resolve().parent.parent
ST = '①②③④'
EIGHT = {'川菜', '粵菜', '魯菜', '蘇菜', '浙菜', '閩菜', '湘菜', '徽菜'}

def parse_master(path):
    rows, stage, sec = [], None, None
    for l in Path(path).read_text(encoding='utf-8').split('\n'):
        if l.startswith('## 第') and l[4] in ST: stage, sec = l[4], None; continue
        if l.startswith('### '): sec = l[4:].strip(); continue
        if not (stage and re.match(r'\|\s*\d+\s*\|', l)): continue
        c = [x.strip() for x in l.strip().strip('|').split('|')]
        if stage == '①': name, sub = c[1], ''
        elif stage == '②': name, sub = c[1], sec
        elif stage == '③': name, sub = c[2], re.split(r'[（(]', c[1])[0]
        else: name, sub = c[1], re.sub(r'\s*\d+\s*道', '', sec or '')
        rows.append((name, stage, sub))
    return rows

def cat_sub(stage, e):
    if stage == '②': return (e.get('group') or '') + ('菜' if (e.get('group') or '') and not e['group'].endswith('菜') else '')
    if stage in '③④': return e.get('cuisine') or ''
    return ''

def main():
    ap = argparse.ArgumentParser(); ap.add_argument('--master', required=True); ap.add_argument('--catalog')
    a = ap.parse_args()
    def norm(n): return re.sub(r'[（(][^）)]*[）)]', '', n or '').strip()   # 去掉括號說明再比（白斬雞（白切雞）＝白斬雞）
    master = {}
    for n, s, sub in parse_master(a.master):
        master.setdefault(n, (s, sub)); master.setdefault(norm(n), (s, sub))
    cat = {}
    if a.catalog:
        for e in yaml.safe_load(Path(a.catalog).read_text(encoding='utf-8'))['dishes']: cat[e['slug']] = e
    # 要處理的菜：已上線的頁面（site/order.yaml）加上批次清單裡所有菜
    slugs = list(yaml.safe_load((ROOT / 'site/order.yaml').read_text(encoding='utf-8')))
    slugs += [s for s in cat if s not in slugs]
    # 振達核准的改標（依據含「核准改標」）保留，不被總菜單覆蓋
    old = yaml.safe_load((ROOT / 'site/phases.yaml').read_text(encoding='utf-8')) if (ROOT / 'site/phases.yaml').exists() else {}
    out, unk = {}, []
    for s in slugs:
        if '核准改標' in str(((old or {}).get(s) or {}).get('依據', '')): out[s] = old[s]; continue
        e = cat.get(s)
        name = (e or {}).get('name')
        if name in master or norm(name) in master: st, sub = master.get(name) or master[norm(name)]; src = '總菜單'
        elif e and e.get('stage') in ST: st, sub = e['stage'], cat_sub(e['stage'], e); src = '批次清單'
        else: unk.append(s); continue
        out[s] = {'階段': st, '細分': sub, '依據': src}
    hdr = ('# 每道菜屬於哪個階段（①台灣家常 ②八大菜系 ③西方國家 ④日本或韓國）與細分類。由 tools/sync_phases.py 從總菜單產生。\n'
           '# 首頁「菜系或地區」篩選照這份檔分組；新菜一上線就跑一次 sync_phases.py，沒在檔裡的菜建置時會提醒。\n')
    (ROOT / 'site/phases.yaml').write_text(hdr + yaml.safe_dump(out, allow_unicode=True, sort_keys=True), encoding='utf-8')
    print(f'寫入 site/phases.yaml：{len(out)} 道；兩邊都查不到：{unk}')
main()
