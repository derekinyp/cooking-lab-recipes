#!/usr/bin/env python3
"""分析頁「調味料要備哪些」區塊的兩張圖：含辛香料版、不含辛香料版各一張（各自的累計曲線、每步多出來的菜、轉折點）。
數字只讀同資料夾的 f14_seasoning.json（由 plans/extensions/f14/build_f14_json.py 產生）。
用法：/workspace/cooking-system/plans/extensions/f14/.venv/bin/python site/report/make_f14_figs.py
輸出：site/static/report/f14-with-aromatics.png、f14-no-aromatics.png。配色與畫法沿用 make_figs.py（工坊風格，強烈對比）。"""
import json, os
import numpy as np
import matplotlib; matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib import font_manager as fm
HERE = os.path.dirname(os.path.abspath(__file__))
for p in ['/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc', '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc']:
    if os.path.exists(p): fm.fontManager.addfont(p)
plt.rcParams.update({'font.family': ['Noto Sans CJK TC', 'sans-serif'], 'axes.unicode_minus': False, 'font.size': 13,
                     'axes.titlesize': 15, 'axes.labelsize': 13, 'xtick.labelsize': 13, 'ytick.labelsize': 13, 'legend.fontsize': 12.5,
                     'axes.spines.top': False, 'axes.spines.right': False})
RED, BLUE = '#e6194b', '#0044ff'
DPI = 200
D = json.load(open(os.path.join(HERE, 'f14_seasoning.json'), encoding='utf-8'))
N = D['total']; STEPS = 15

def overlaps(fig, texts, name):
    """文字框不可壓到任何線（曲線、參考線、轉折點虛線）或其他文字。"""
    fig.canvas.draw(); r = fig.canvas.get_renderer(); bad = []
    boxes = [(t, t.get_window_extent(r).expanded(1.03, 1.10)) for t in texts]
    for ax in fig.axes:
        for line in ax.get_lines():
            xy = np.asarray(line.get_xydata())
            if len(xy) < 2: continue
            pts = [xy[0]]
            for a, b in zip(xy[:-1], xy[1:]):
                for u in np.linspace(0, 1, 60): pts.append(a + (b - a) * u)
            px = ax.transData.transform(pts)
            for t, bb in boxes:
                if ((px[:, 0] >= bb.x0) & (px[:, 0] <= bb.x1) & (px[:, 1] >= bb.y0) & (px[:, 1] <= bb.y1)).any():
                    bad.append((t.get_text().split('\n')[0], '壓到線'))
    for i, (t, bb) in enumerate(boxes):
        for t2, bb2 in boxes[i + 1:]:
            if bb.overlaps(bb2): bad.append((t.get_text()[:8], t2.get_text()[:8]))
    assert not bad, (name, bad)


KNEE_TEXT = {'with': ((10.0, 62), (8.3, 94)), 'no': ((7.6, 66), (5.15, 97))}   # 文字位置、箭頭指向（轉折點）
REF_TEXT = {'with': (15.3, 8), 'no': (15.3, 8)}
SPECS = {'with': ('含辛香料版：蔥、薑、蒜、辣椒也算要備的調味料', RED, 'o', '-', 'with-aromatics'),
         'no': ('不含辛香料版：蔥、薑、蒜、辣椒當作家裡本來就有', BLUE, 's', '--', 'no-aromatics')}

def draw(key):
    title, col, mk, ls, fn = SPECS[key]
    v = D['variants'][key]; k = v['knee_step']
    steps = [s for s in v['steps'] if s['n'] <= STEPS]
    xs = [0] + [s['n'] for s in steps]; ys = [v['start_cum']] + [s['cum'] for s in steps]
    fig, (a1, a2) = plt.subplots(2, 1, figsize=(5.4, 9.2), sharex=True, gridspec_kw={'height_ratios': [1.15, 1]})
    a1.set_ylim(0, 260); a1.set_xlim(-0.6, STEPS + 0.6)
    a1.plot(xs, ys, ls, marker=mk, color=col, lw=2.6, ms=7, zorder=3)
    kc = v['knee_cum']
    a1.plot([k, k], [0, kc], ':', color=col, lw=1.8, zorder=2)
    a1.plot([k], [kc], 'o', ms=17, mfc='none', mec=col, mew=2.8, zorder=4)
    a1.plot([3], [v['common_cum']], 'D', ms=11, mfc='white', mec='black', mew=2.2, zorder=5)
    from matplotlib.lines import Line2D
    a1.legend(handles=[Line2D([], [], color=col, ls=ls, marker=mk, lw=2.6, label='每多一種調味料後，累計能做的菜'),
                       Line2D([], [], color='black', ls='none', marker='D', ms=10, mfc='white', mew=2, label='常見家裡一組（鹽糖油醬油＋米酒、醋、蠔油）')],
              loc='upper left', frameon=False)
    a1.set_ylabel(f'累計能做的菜數（共 {N} 道）')
    a1.set_title(title, loc='left', fontweight='bold')
    tpos, xyt = KNEE_TEXT[key]
    a1.annotate(f'轉折點：第 {k} 種（{steps[k-1]["name"]}）\n累計能做 {kc} 道', xy=xyt, xytext=tpos, color=col,
                fontsize=13, fontweight='bold', va='center', ha='left', arrowprops=dict(arrowstyle='-', color=col, lw=1.6, shrinkB=13))
    a1.text(*REF_TEXT[key], f'◇ 常見家裡一組\n　只能做 {v["common_cum"]} 道', fontsize=12.5, ha='right', va='bottom', multialignment='left')
    bars = a2.bar([s['n'] for s in steps], [s['new'] for s in steps], 0.64, color=col, edgecolor='white', zorder=3)
    bars[k - 1].set_edgecolor('black'); bars[k - 1].set_linewidth(2.6)
    for s in steps:
        a2.text(s['n'], s['new'] + 0.5, str(s['new']), ha='center', va='bottom', fontsize=11, color=col, fontweight='bold' if s['n'] == k else 'normal')
    a2.set_xticks([s['n'] for s in steps])
    a2.set_xticklabels([f"{s['n']} {s['name']}" for s in steps], rotation=60, ha='right', rotation_mode='anchor')
    a2.set_ylabel('這一步多出來能做的菜數'); a2.set_xlabel(f'依序加入的調味料（第 {k} 種是轉折點，黑框長條）', fontsize=12)
    a2.set_ylim(0, max(s['new'] for s in steps) * 1.16)
    a1.grid(axis='y', color='#e4e4e4', lw=.8, zorder=0); a2.grid(axis='y', color='#e4e4e4', lw=.8, zorder=0)
    overlaps(fig, [t for t in a1.texts], key)
    fig.tight_layout()
    out = os.path.join(HERE, '..', 'static', 'report', f'f14-{fn}.png')
    fig.savefig(out, dpi=DPI, facecolor='white', bbox_inches='tight', pad_inches=0.12); plt.close(fig); print('畫好', out)

for key in ('with', 'no'):
    draw(key)

# ---------- 手機版（直式）：調味料由上往下依加入順序，一列一種。長條＝這一步多出來的菜數；右側大字＝累計能做的菜數。
# 圖寬固定 3.7 吋（740 px），在 390 寬的手機上約縮成 340 CSS px：字級 13pt ≈ 13px。
MOBILE_STEPS = 15
MW = 3.7
PT = 14          # 主要文字

def draw_mobile(key):
    title, col, mk, ls, fn = SPECS[key]
    v = D['variants'][key]; k = v['knee_step']
    steps = [s for s in v['steps'] if s['n'] <= MOBILE_STEPS]
    rows = [{'label': '起點 鹽糖油醬油', 'new': None, 'cum': v['start_cum'], 'n': 0}] + \
           [{'label': f"{s['n']} {s['name']}", 'new': s['new'], 'cum': s['cum'], 'n': s['n']} for s in steps]
    nr = len(rows)
    fig = plt.figure(figsize=(MW, 0.40 * nr + 2.6))
    ax = fig.add_axes([0.36, 0.13, 0.42, 0.70])          # 長條區
    mx = max(s['new'] for s in steps)
    for i, r in enumerate(rows):
        knee = r['n'] == k
        weight = 'bold' if knee else 'normal'
        # 名稱（圖座標）
        yy = 0.13 + 0.70 * (1 - (i + 0.5) / nr)
        fig.text(0.025, yy, r['label'], va='center', ha='left', fontsize=PT + 1, fontweight=weight)
        if r['new'] is not None:
            ax.barh(i, r['new'], 0.64, color=col, edgecolor='black' if knee else 'white', linewidth=2.6 if knee else 0.8, zorder=3)
            ax.text(r['new'] + mx * 0.05, i, f"+{r['new']}", va='center', ha='left', fontsize=PT, color=col, fontweight='bold')
        fig.text(0.975, yy, f"{r['cum']} 道", va='center', ha='right', fontsize=PT + 1, fontweight='bold', color=col if r['n'] else '#444444')
    ax.set_xlim(0, mx * 1.45); ax.set_ylim(nr - 0.5, -0.5)
    ax.set_xticks([]); ax.set_yticks([])
    for sp in ax.spines.values(): sp.set_visible(False)
    ax.axvline(0, color='#999999', lw=1, zorder=1)
    # 欄標題
    hy = 0.13 + 0.70 + 0.012
    fig.text(0.025, hy, '依序加入', va='bottom', ha='left', fontsize=13, color='#333333', fontweight='bold')
    fig.text(0.36, hy, '這一步多出來的菜', va='bottom', ha='left', fontsize=13, color='#333333', fontweight='bold')
    fig.text(0.975, hy, '累計能做', va='bottom', ha='right', fontsize=13, color='#333333', fontweight='bold')
    fig.text(0.025, 0.985, title.replace('：', '\n', 1), va='top', ha='left', fontsize=16, fontweight='bold', linespacing=1.3)
    fig.text(0.025, 0.012, f"黑框＝轉折點（第 {k} 種：{steps[k-1]['name']}）\n◇ 常見家裡一組：鹽糖油醬油\n　＋米酒、醋、蠔油，只能做 {v['common_cum']} 道",
             fontsize=13, ha='left', va='bottom', linespacing=1.35)
    out = os.path.join(HERE, '..', 'static', 'report', f'f14-{fn}-mobile.png')
    fig.savefig(out, dpi=DPI, facecolor='white'); plt.close(fig); print('畫好', out)

for key in ('with', 'no'):
    draw_mobile(key)
