#!/usr/bin/env python3
"""「你可能也想做」（F13 上網站）測試。
一、規則檢查（不開瀏覽器）：
  - 每一筆推薦都指向網站上有的食譜頁（build/static-site/recipes/<slug>.html）；不推薦自己；最多 5 道；不重複。
  - 不推薦甲魚、田雞、蟲類。
  - 總菜單 120 道裡有相近菜的菜（主要層）：每筆推薦相似度 ≥ 4（做法 3＋味型 2＋主料 2），推薦的也在總菜單裡。
  - 總菜單裡單獨一格的 22 道（沒有任何 ≥4 分的相近菜），和其他已上架的菜（補充層）：每筆推薦和這道菜在補充層同一群、補充層相似度 ≥ 0.30；推薦可以是總菜單裡的菜（跨層）。
  - 頁面上的卡片和對照檔一致：卡片數＝推薦數；沒有推薦的頁不放這一節。
二、點擊測試（1280 與 390）：抽至少 30 道食譜頁，點每一個推薦連結，確認 200（本機檔存在）且目標頁標題＝卡片上的菜名；
  頁首高度上限 70（1280）／114（390）；沒有 console 錯誤、沒有載入失敗的請求。
用法：先 python3 site/build_site.py，再 python3 tests/test_also_like.py。結束代碼：0 通過、1 失敗。"""
import json, os, sys, functools, random, re
sys.stdout.reconfigure(line_buffering=True)
print = functools.partial(print, flush=True)
from pathlib import Path
from urllib.parse import urlparse, unquote
import yaml
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
F13 = Path('/workspace/cooking-system/plans/extensions/f13')
DOCS = ROOT / 'build' / 'static-site'
CHROME = os.environ.get('CHROME_BIN') or '/usr/bin/google-chrome'
FORBIDDEN = ('甲魚', '鱉', '田雞', '青蛙', '蟲', '蠶蛹', '蟬', '蝗')
fails, checked = [], 0

def ok(cond, msg):
    global checked
    checked += 1
    if not cond: fails.append(msg)

def local_file_missing(url):
    if not url.startswith('file:'): return False
    return not Path(unquote(urlparse(url).path)).is_file()

def on_failed(r, bad):
    if '/assets/icons/' in r.url: return
    if (r.failure or '') == 'net::ERR_ABORTED' and not local_file_missing(r.url): return
    bad.append(f'{r.failure} {r.url}')

AL = yaml.safe_load((ROOT / 'vocab' / 'also_like.yaml').read_text(encoding='utf-8'))['dishes']
order = yaml.safe_load((ROOT / 'site/order.yaml').read_text(encoding='utf-8'))
sys.path.insert(0, str(ROOT / 'site'))
import build_site as B
pub = {}
for p in sorted((ROOT / 'recipes').glob('*.yaml')):
    if p.name.split('.')[0] not in order: continue
    m = B.build_model(p)
    if (m['r'].get('kind') or 'dish') != 'dish': continue
    pub[m['slug']] = m['name']

# 主要層／補充層的核對資料寫在對照檔裡（tools/f13/make_also_like.py 產生）：
#   主要層 main_sim：這道菜對總菜單其他已上架菜的相似度（做法 3＋味型 2＋主料 2）
#   補充層 group：補充層分群的群編號
menu_slugs = {s for s, e in AL.items() if 'main_sim' in e}      # 總菜單 120 道裡有網頁的菜
def expected_layer(s):
    e = AL[s]
    if s not in menu_slugs: return 'supplementary'
    return 'main' if any(v >= 4 for v in e['main_sim'].values()) else 'main_isolated'   # 單獨一格的菜改用補充層（秘書 2026-12-09）
main_slugs = {s for s in AL if expected_layer(s) == 'main'}   # 用主要層（做法 3＋味型 2＋主料 2，≥4 分）的菜

# ── 一、規則檢查
stats = {}
n_links = 0
ok(set(AL) <= set(pub), f'對照檔有不在網站上的菜：{sorted(set(AL) - set(pub))[:5]}')
ok(set(pub) <= set(AL), f'有上架的菜沒有列在對照檔：{sorted(set(pub) - set(AL))[:5]}')
for s, e in AL.items():
    recs = [r['slug'] for r in e.get('recs') or []]
    layer = expected_layer(s)
    ok(e.get('layer') == layer, f'{s} 層別應為 {layer}，對照檔寫 {e.get("layer")}')
    ok(len(recs) <= 5, f'{s} 推薦超過 5 道')
    ok(len(set(recs)) == len(recs), f'{s} 推薦重複')
    ok(s not in recs, f'{s} 推薦了自己')
    for t in recs:
        n_links += 1
        ok(t in pub and (DOCS / 'recipes' / f'{t}.html').is_file(), f'{s} → {t}：網站上沒有這一頁')
        ok(not any(w in pub.get(t, t) for w in FORBIDDEN), f'{s} → {t}：推薦了甲魚、田雞或蟲類（{pub.get(t)}）')
        if layer == 'main':
            ok(t in menu_slugs, f'{s} → {t}：主要層的推薦不在總菜單 120 道裡')
            v = (e.get('main_sim') or {}).get(t)
            ok(v is not None and v >= 4, f'{s} → {t}：主要層相似度 {v} < 4')
        else:
            ok(e.get('recs') is not None and all(r['score'] >= 0.30 for r in e['recs']), f'{s} → {t}：補充層相似度低於 0.30')
            ok('group' in e and e.get('group') is not None and e.get('group') == (AL.get(t) or {}).get('group'),
               f'{s} → {t}：補充層不同群（{e.get("group")} / {(AL.get(t) or {}).get("group")}）')
    stats.setdefault(layer, {}).setdefault(len(recs), 0)
    stats[layer][len(recs)] += 1
    # 頁面上的卡片
    page = DOCS / 'recipes' / f'{s}.html'
    html = page.read_text(encoding='utf-8')
    i = html.find('<section class="block also-like"')
    if not recs:
        ok(i < 0, f'{s}：沒有推薦卻放了「你可能也想做」')
        continue
    ok(i >= 0, f'{s}：有推薦但頁面沒有「你可能也想做」')
    if i >= 0:
        sec = html[i:html.find('</section>', i)]
        cards = re.findall(r'<li class="dish-card[^"]*" data-slug="([^"]+)"', sec)
        ok(cards == recs, f'{s}：頁面卡片 {cards} 和對照檔 {recs} 不一致')
        ok('你可能也想做' in sec, f'{s}：標題不是「你可能也想做」')
# 單獨一格的菜（總菜單 22 道）：不用主要層的推薦
iso = [s for s in AL if AL[s]['layer'] == 'main_isolated']
ok(len(iso) == 22, f'總菜單單獨一格的菜應有 22 道，實際 {len(iso)}')
for s in iso:
    ok(all(v < 4 for v in AL[s]['main_sim'].values()), f'{s}：單獨一格的菜在總菜單裡卻有 ≥4 分的相近菜')
print('規則檢查完成；每道菜的推薦數分布：', json.dumps(stats, ensure_ascii=False))

# ── 二、點擊測試
pages_with = [s for s, e in AL.items() if e.get('recs')]
rnd = random.Random(20261209)
main_pages = [s for s in pages_with if AL[s]['layer'] == 'main']; iso_pages = [s for s in pages_with if AL[s]['layer'] == 'main_isolated']; supp_pages = [s for s in pages_with if AL[s]['layer'] == 'supplementary']
sample = rnd.sample(main_pages, 12) + rnd.sample(iso_pages, 6) + rnd.sample(supp_pages, 12)
clicks = {1280: 0, 390: 0}
CAP = {1280: 70, 390: 114}
with sync_playwright() as pw:
    br = pw.chromium.launch(executable_path=CHROME)
    for w, h in ((1280, 900), (390, 844)):
        ctx = br.new_context(viewport={'width': w, 'height': h})
        for s in sample:
            pg = ctx.new_page(); errs = []; bad = []
            pg.on('console', lambda m, errs=errs: errs.append(m.text) if m.type == 'error' else None)
            pg.on('pageerror', lambda e, errs=errs: errs.append(str(e)))
            pg.on('requestfailed', lambda r, bad=bad: on_failed(r, bad))
            pg.on('response', lambda r, bad=bad: bad.append(f'HTTP {r.status} {r.url}') if r.status >= 400 else None)
            pg.goto((DOCS / 'recipes' / f'{s}.html').resolve().as_uri())
            pg.wait_for_load_state('load')
            hdr = pg.evaluate("(()=>{const h=document.querySelector('header.zd-header, .zd-header, header');return h?Math.round(h.getBoundingClientRect().height):null})()")
            ok(hdr is not None and hdr <= CAP[w], f'{w} {s}：頁首高度 {hdr} 超過 {CAP[w]}')
            links = pg.locator('section.also-like a[href]')
            n = links.count()
            ok(n == len(AL[s]['recs']), f'{w} {s}：頁面上的推薦連結 {n} 個，對照檔 {len(AL[s]["recs"])} 個')
            for k in range(n):
                a = links.nth(k)
                card_name = (a.locator('.dc-name').inner_text() or '').strip()
                href = a.get_attribute('href')
                ok((DOCS / 'recipes' / href.split('/')[-1]).is_file(), f'{w} {s} → {href}：目標檔不存在')
                a.scroll_into_view_if_needed()
                a.click()
                pg.wait_for_load_state('load')
                title = (pg.locator('h1.dish-name').first.inner_text() or '').strip()
                ok(title == card_name, f'{w} {s} → {href}：目標頁標題「{title}」≠ 卡片「{card_name}」')
                clicks[w] += 1
                pg.go_back(); pg.wait_for_load_state('load')
                links = pg.locator('section.also-like a[href]')
            ok(not errs, f'{w} {s}：console 錯誤 {errs[:3]}')
            ok(not bad, f'{w} {s}：請求失敗 {bad[:3]}')
            pg.close()
    br.close()

print(f'點擊測試：抽 {len(sample)} 道食譜頁（主要層 12、單獨一格 6、其他 12）；點擊推薦連結 1280：{clicks[1280]} 次、390：{clicks[390]} 次')
print(f'檢查 {checked} 項，失敗 {len(fails)} 項')
for f in fails[:40]: print(' ✗', f)
sys.exit(1 if fails else 0)
