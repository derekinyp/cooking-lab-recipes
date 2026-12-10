#!/usr/bin/env python3
"""掃描已建置網站（build/static-site/*.html）上讀者看得到的字，擋下不該出現的廚具、溫度、補寫說明與家庭口吻。
參考食譜的原題（src-list）不計。結束代碼：0 通過、1 失敗。"""
import html, re, sys
from pathlib import Path
ROOT = Path(__file__).resolve().parent.parent
DOCS = ROOT / 'build' / 'static-site'
SKIP = re.compile(r'<(script|style)[^>]*>.*?</\1>|<ol class="(?:card )?src-list">.*?</ol>', re.S)
EQUIP = re.compile(r'烤箱|氣炸鍋|蒸籠|上屜|溫度計|tabletop burner')
# 「秤」只在叫人去用秤時算；「不用秤」「沒有秤也能」「無秤」是核准寫法
SCALE_USE = re.compile(r'(?<!不)(?<!不用)(?<!沒有)(?<!無)秤(?!也能)')
TEMP = re.compile(r'°C|℃|ºC')
NOTE_START = re.compile(r'(?:^|[。；\n])[「（(]*?(來源寫|原食譜|補寫)')
# 描述家裡設備的說法；教人同時用兩口爐（另一口爐、兩口爐並用、兩口爐剛好）可以
HOME_EQ = re.compile(r'我家兩口爐|我家的兩口爐|我家沒有|家裡沒有烤箱|家裡沒有蒸籠|家裡沒有溫度計|家裡沒有秤|太太不吃')
fails = []

def visible(raw):
    t = SKIP.sub(' ', raw)
    return html.unescape(re.sub(r'<[^>]+>', ' ', t))

def ctx(text, m, n=24):
    return re.sub(r'\s+', ' ', text[max(0, m.start()-n):m.end()+n]).strip()

pages = sorted(DOCS.rglob('*.html'))
if len(pages) < 45:
    fails.append(f'頁數太少：{len(pages)}')

for p in pages:
    rel = str(p.relative_to(DOCS))
    raw = p.read_text(encoding='utf-8')
    vis = visible(raw)
    for rx, kind in ((EQUIP, '禁廚具'), (SCALE_USE, '秤'), (TEMP, '攝氏溫度'), (HOME_EQ, '家庭設備口吻')):
        for m in rx.finditer(vis):
            fails.append(f'{rel}: {kind}「{m.group(0)}」…{ctx(vis, m)}')
    for m in NOTE_START.finditer(vis):
        fails.append(f'{rel}: 補寫／來源說明出現在頁面…{ctx(vis, m)}')
    # 電鍋步驟若寫了爐火檔位。「電鍋按下開關，無火力檔位」是核准寫法，不算。
    HEAT_LV = re.compile(r'大火|中火|小火|旺火|文火|微火|猛火|中小火|中大火')
    for ch in re.split(r'(?=<div class="step\b)', raw):
        tool = re.search(r'用什麼</dt>\s*<dd>([^<]+)', ch)
        heat = re.search(r'火候</dt>\s*<dd>([^<]+)', ch)
        if tool and heat and '電鍋' in tool.group(1) and HEAT_LV.search(heat.group(1)):
            fails.append(f'{rel}: 電鍋步驟寫了火候「{heat.group(1).strip()}」')


if fails:
    print(f'失敗 {len(fails)} 項（公開頁檢查）：')
    for x in fails[:80]:
        print('  ' + x)
    if len(fails) > 80:
        print(f'  …另有 {len(fails)-80} 項')
    sys.exit(1)
print(f'公開頁檢查：掃描 {len(pages)} 頁，禁廚具／電鍋火候／攝氏／補寫說明／家庭設備口吻 全部通過')
