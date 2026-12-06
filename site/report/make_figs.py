#!/usr/bin/env python3
"""菜系資料探勘報告頁用的圖：全部由 p2/results、p1/results_p1 的資料表重畫（數字不手填）。
用法：/workspace/cooking-system/research/cuisine-mining/venv/bin/python site/report/make_figs.py
輸出：site/static/report/*.png。多條線／多組並列的圖一律用強烈對比色，再加底紋或標記，印成黑白也分得出來。"""
import os, sys, math
import numpy as np, pandas as pd
MINING = os.environ.get('MINING_DIR', '/workspace/cooking-system/research/cuisine-mining')
sys.path.insert(0, f'{MINING}/p2'); sys.path.insert(0, MINING)
import matplotlib; matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib import font_manager as fm
from matplotlib.patches import Patch
for p in ['/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc', '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc']:
    if os.path.exists(p): fm.fontManager.addfont(p)
plt.rcParams.update({'font.family': ['Noto Sans CJK TC', 'sans-serif'], 'axes.unicode_minus': False, 'font.size': 11,
                     'axes.titlesize': 12, 'axes.labelsize': 11, 'xtick.labelsize': 10.5, 'ytick.labelsize': 10.5, 'legend.fontsize': 10.5,
                     'hatch.linewidth': 1.2, 'axes.spines.top': False, 'axes.spines.right': False})
RES = f'{MINING}/p2/results'; OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'static', 'report'); os.makedirs(OUT, exist_ok=True)
RED, BLUE, GREEN, ORANGE, PURPLE, BLACK, GRAY = '#e6194b', '#0044ff', '#00a650', '#ff8c00', '#8a2be2', '#000000', '#808080'
DPI = 200
def save(fig, name): fig.savefig(f'{OUT}/{name}.png', dpi=DPI, facecolor='white', bbox_inches='tight', pad_inches=0.15); plt.close(fig); print('畫好', name)
def mult_ticks(ax, vals):
    ax.set_xticks(vals); ax.set_xticklabels(['1 倍' if v == 0 else f'{2**abs(v):g} 倍' for v in vals])

# 工坊規範：並列比較用高對比色（line-4 玫紅、line-1 藍），再加底紋，印成黑白也分得出來。
CN_C, WEST_C = '#C2185B', '#1F5FBF'
WALNUT, CREAM = '#6B4A2E', '#F8F1E9'

def cheng_ticks(ax, vmax=100):
    ticks = [0, 20, 40, 60, 80, 100]
    ticks = [t for t in ticks if t <= vmax]
    ax.set_xticks(ticks)
    ax.set_xticklabels(['0', '兩成', '四成', '六成', '八成', '十成'][:len(ticks)], fontsize=11)

# ---------- 1 中式全體對西方（含選用，概念層）：項目與排序與原圖相同，改畫各組用到的比例
inc = pd.read_csv(f'{RES}/P2-1_concept_含選用.csv')
d = inc[(inc['cmp'] == '中式全體vs西方') & (inc.verdict == '站得住')].copy(); d['l2'] = np.log2(d.lift)
top = pd.concat([d.sort_values('l2').head(10), d.sort_values('l2').tail(14)]).drop_duplicates('feature').sort_values('l2')
fig, ax = plt.subplots(figsize=(4.9, 0.42 * len(top) + 1.6))
y = np.arange(len(top))
cn = top.share_in.values * 100; west = top.share_out.values * 100
ax.barh(y - 0.18, cn, 0.36, color=CN_C, edgecolor='white', label='中式 269 道')
ax.barh(y + 0.18, west, 0.36, color=WEST_C, hatch='//', edgecolor='white', label='西方 100 道')
ax.set_yticks(y)
ax.set_yticklabels([f'{r.name}（中式 {int(r.a)}、西方 {int(r.b)}）' for r in top.itertuples()], fontsize=9.5)
ax.invert_yaxis()
cheng_ticks(ax); ax.set_xlim(0, 100)
ax.set_xlabel('幾成的菜用到', fontsize=11)
ax.legend(frameon=False, fontsize=10.5, loc='lower right')
save(fig, 'cn-vs-west')

# ---------- 2 中式與西方、台式家常：主烹法
T = pd.read_csv(f'{RES}/P2-5_dish_table.csv')
groups = [('八大（171 道）', T[T.macro == '八大']), ('西方（100 道）', T[T.macro == '西方']), ('台式家常（67 道）', T[T.grp == '台式家常'])]
cats = [('炒', RED, ''), ('煎', BLUE, '//'), ('燜燉滷', GREEN, '\\\\'), ('燒', ORANGE, 'xx'), ('汆燙', PURPLE, '..'), ('煮', BLACK, ''), ('蒸與其他', GRAY, '++')]
def pct(x):
    vc = x.main.value_counts(); n = len(x); out = [vc.get(c, 0) / n * 100 for c, _, _ in cats[:-1]]; out.append(100 - sum(out)); return out
fig, ax = plt.subplots(figsize=(4.8, 4.3)); lefts = np.zeros(3)
vals = [pct(g) for _, g in groups]
for i, (c, col, h) in enumerate(cats):
    w = np.array([v[i] for v in vals]); ax.barh(range(3), w, left=lefts, color=col, hatch=h, edgecolor='white', linewidth=1.2, label=c)
    for y in range(3):
        if w[y] >= 6: ax.text(lefts[y] + w[y] / 2, y, f'{w[y]:.0f}%', ha='center', va='center', color='white', fontweight='bold', fontsize=10,
                              bbox=dict(boxstyle='round,pad=0.12', fc=col if col != GRAY else '#555555', ec='none', alpha=.9))
    lefts += w
ax.set_yticks(range(3)); ax.set_yticklabels([g.replace('（', '\n（') for g, _ in groups], fontsize=10); ax.invert_yaxis(); ax.set_xlim(0, 100); ax.set_xlabel('各主烹法占該組菜的比例（%）')
ax.legend(ncol=4, loc='upper center', bbox_to_anchor=(0.4, -0.17), frameon=False, fontsize=10, columnspacing=1.0, handlelength=1.4)
save(fig, 'methods-main')

# ---------- 3 工具
tools = [('炒鍋', 'tool_炒鍋'), ('平底鍋', 'tool_平底鍋'), ('湯鍋類', 'tool_湯鍋類'), ('電鍋', 'tool_電鍋')]
style = [(RED, ''), (BLUE, '//'), (ORANGE, 'xx')]
fig, ax = plt.subplots(figsize=(4.8, 4.2)); w = 0.26
for k, ((gname, g), (col, h)) in enumerate(zip(groups, style)):
    v = [g[c].mean() * 100 for _, c in tools]; xs = np.arange(4) + (k - 1) * w
    ax.bar(xs, v, w, color=col, hatch=h, edgecolor='white', linewidth=1, label=gname)
    for x, y in zip(xs, v): ax.text(x, y + 1.2, f'{y:.0f}', ha='center', va='bottom', fontsize=10, fontweight='bold')
ax.set_xticks(range(4)); ax.set_xticklabels([t for t, _ in tools]); ax.set_ylim(0, 92); ax.set_ylabel('用到該工具的菜占比（%）')
ax.legend(loc='upper center', bbox_to_anchor=(0.5, -0.1), ncol=1, frameon=False, fontsize=10.5)
save(fig, 'tools')

# ---------- 4 刀工形狀（八大 vs 西方，★＝q<0.05）
tt = pd.read_csv(f'{RES}/P2-5_tests.csv'); cut = tt[(tt.facet == '刀工形狀') & (tt['cmp'] == '八大vs西方')].copy()
cut = cut.sort_values('share_a', ascending=True)
fig, ax = plt.subplots(figsize=(4.8, 6.0)); y = np.arange(len(cut)); h = 0.38
ax.barh(y + h / 2, cut.share_a * 100, h, color=RED, edgecolor='white', label='八大（165 道有刀工紀錄）')
ax.barh(y - h / 2, cut.share_b * 100, h, color=BLUE, hatch='//', edgecolor='white', label='西方（79 道有刀工紀錄）')
ax.set_yticks(y); ax.set_yticklabels([('★ ' if q < 0.05 else '') + m for m, q in zip(cut.metric, cut.q)]); ax.set_xlabel('含該刀工的菜占比（%）；★＝差異站得住', fontsize=10)
for yy, a, b in zip(y, cut.share_a, cut.share_b):
    ax.text(a * 100 + 0.8, yy + h / 2, f'{a*100:.0f}', va='center', fontsize=9.5); ax.text(b * 100 + 0.8, yy - h / 2, f'{b*100:.0f}', va='center', fontsize=9.5)
ax.legend(loc='lower right', frameon=False, fontsize=10)
save(fig, 'cuts')

# ---------- 5 火候動作占比（箱形圖）、總時間（箱形圖）、時間拆分
def boxes(series, labels, ylabel, name, log=False, fmt='{:.2f}'):
    fig, ax = plt.subplots(figsize=(4.4, 4.5))
    bp = ax.boxplot(series, positions=range(len(series)), widths=0.55, patch_artist=True, showfliers=False, medianprops=dict(color='black', lw=2.4), whiskerprops=dict(lw=1.4), capprops=dict(lw=1.4))
    for patch, (col, hh) in zip(bp['boxes'], style): patch.set_facecolor(col); patch.set_hatch(hh); patch.set_edgecolor('black'); patch.set_alpha(.85)
    ax.set_xticks(range(len(series))); ax.set_xticklabels([f'{l}\n{len(s)} 道\n中位數 {fmt.format(np.median(s))}' for l, s in zip(labels, series)], fontsize=10)
    ax.set_ylabel(ylabel)
    if log: ax.set_yscale('log'); ax.set_yticks([10, 30, 100, 300]); ax.set_yticklabels(['10', '30', '100', '300'])
    save(fig, name)
lab3 = ['八大', '西方', '台式家常']
boxes([g.share_high.dropna().values for _, g in groups], lab3, '大火動作占全部火候動作的比例', 'heat-share')
boxes([g.total_min.dropna().values for _, g in groups], lab3, '總時間（分鐘，刻度為對數）', 'total-time', log=True, fmt='{:.0f} 分')
fig, ax = plt.subplots(figsize=(4.4, 4.5)); bot = np.zeros(3); parts = [('備料', 'prep_min', RED, ''), ('等待', 'wait_min', BLUE, '//'), ('長時間加熱', 'long_heat_min', GREEN, '\\\\'), ('動手', 'hands_on_min', ORANGE, 'xx')]
rec = [g[g.reconciled == True] for _, g in groups]
for lab, col, c, hh in parts:
    v = np.array([r[col].mean() for r in rec]); ax.bar(range(3), v, 0.6, bottom=bot, color=c, hatch=hh, edgecolor='white', linewidth=1.2, label=lab)
    for x in range(3):
        if v[x] >= 6: ax.text(x, bot[x] + v[x] / 2, f'{v[x]:.0f}', ha='center', va='center', color='white', fontweight='bold', fontsize=10, bbox=dict(boxstyle='round,pad=0.1', fc=c, ec='none', alpha=.9))
    bot += v
ax.set_xticks(range(3)); ax.set_xticklabels([f'{l}\n{len(r)} 道' for l, r in zip(lab3, rec)], fontsize=10); ax.set_ylabel('平均分鐘數'); ax.legend(frameon=False, fontsize=10, loc='upper right')
save(fig, 'time-split')

# ---------- 6 做菜階段轉移圖與序列特徵
E_ = pd.read_csv(f'{RES}/P2-6_graph_edges.csv'); N_ = pd.read_csv(f'{RES}/P2-6_graph_nodes.csv'); SEQ = pd.read_csv(f'{RES}/P2-6_ngram_tests.csv')
stages = N_[N_.n_dishes >= 15].stage.unique().tolist(); stages = [s for s in ['炒', '煎', '燒', '燜燉滷', '煮', '汆燙', '爆香', '煸', '過油', '收汁勾芡', '溜燴羹扒', '蒸', '炸', '涼拌拌合', '烤焗燻'] if s in stages]
pos = {s: (math.cos(2 * math.pi * i / len(stages) + math.pi / 2), math.sin(2 * math.pi * i / len(stages) + math.pi / 2)) for i, s in enumerate(stages)}
from matplotlib.patches import FancyArrowPatch
for g, col, nm, ttl in [('八大', RED, 'seq-eight', '八大'), ('西方', BLUE, 'seq-west', '西方')]:
    fig, ax = plt.subplots(figsize=(4.6, 4.6)); nn = N_[N_.group == g].set_index('stage')
    d = E_[(E_.group == g) & (E_.share_of_dishes >= .05) & E_.src.isin(stages) & E_.dst.isin(stages)]
    for r in d.itertuples():
        (x1, y1), (x2, y2) = pos[r.src], pos[r.dst]
        ax.add_patch(FancyArrowPatch((x1, y1), (x2, y2), connectionstyle='arc3,rad=0.18', arrowstyle='-|>', mutation_scale=16, lw=1.2 + 32 * r.share_of_dishes, color='#333333', alpha=.55, shrinkA=20, shrinkB=22, zorder=1))
    for s in stages:
        sh = nn.share.get(s, 0); ax.scatter(*pos[s], s=500 + 2600 * sh, color=col, edgecolors='black', linewidths=1.2, zorder=2, alpha=.9)
        ax.text(*pos[s], s, ha='center', va='center', fontsize=10.5, fontweight='bold', zorder=4, bbox=dict(boxstyle='round,pad=0.18', fc='white', ec='black', lw=.8))
    ax.set_xlim(-1.45, 1.45); ax.set_ylim(-1.4, 1.4); ax.set_aspect('equal'); ax.axis('off'); ax.set_title(f'{ttl}（{int(round(E_[E_.group == g].eval("n_dishes / share_of_dishes").iloc[0]))} 道有兩個以上階段）', fontsize=12, color=col, fontweight='bold')
    save(fig, nm)
def seq_plain_label(gram, name, a, b):
    # 只改列標籤用語，項目與道數不變
    counts = f'（八大 {int(a)}、西方 {int(b)}）'
    if gram == '收尾':
        return f'最後一步用{name.replace("收尾:", "")}{counts}'
    if gram == '起手':
        return f'第一步就{name.replace("起手:", "")}{counts}'
    if gram == '1元':
        return f'有{name}這個步驟{counts}'
    if gram == '2元':
        parts = [p.strip() for p in name.split('→')]
        if len(parts) == 2:
            return f'先{parts[0]}再{parts[1]}{counts}'
    raise ValueError(f'未對應的順序標籤：{gram} {name}')

t = SEQ[(SEQ['cmp'] == '八大vs西方') & (SEQ.q < .05)].copy(); t['l2'] = np.log2(t.lift); t = t.sort_values('l2')
fig, ax = plt.subplots(figsize=(4.9, 5.2))
y = np.arange(len(t))
eight_p = t.share_in.values * 100; west_p = t.share_out.values * 100
ax.barh(y - 0.18, eight_p, 0.36, color=CN_C, edgecolor='white', label='八大 167 道')
ax.barh(y + 0.18, west_p, 0.36, color=WEST_C, hatch='//', edgecolor='white', label='西方 97 道')
ax.set_yticks(y)
ax.set_yticklabels([seq_plain_label(r.gram, r.name, r.a, r.b) for r in t.itertuples()], fontsize=9.5)
ax.invert_yaxis()
cheng_ticks(ax); ax.set_xlim(0, 100)
ax.set_xlabel('幾成的菜有這個步驟', fontsize=11)
ax.legend(frameon=False, fontsize=10.5, loc='lower right')
save(fig, 'seq-features')

# ---------- 7 八大熱圖（含選用）：沿用原分析的選取邏輯，格內占比由原始食材矩陣重算
from p2_common import *   # noqa
R, I = dishes(); g_ = R.set_index('slug').grp
feat = []
for e in EIGHT_LIST:
    df = inc[(inc['cmp'] == f'八大內:{e}vs其餘七大') & (inc.lift > 1)].copy()
    df['o'] = (df.verdict != '站得住').astype(int); feat += df.sort_values(['o', 'lift'], ascending=[True, False]).head(4).feature.tolist()
feat = list(dict.fromkeys(feat))
Qm = pd.DataFrame({e: inc[inc['cmp'] == f'八大內:{e}vs其餘七大'].set_index('feature')['q'] for e in EIGHT_LIST}).reindex(feat)
X = ing_rows(R, I); slugs = R.slug.tolist(); M = matrix(X, slugs); M.index = slugs
pool = g_.reindex(slugs).isin(EIGHT_LIST).values; Mp = M[pool]; gg = g_.reindex(slugs)[pool]
share = pd.DataFrame({e: Mp.loc[(gg == e).values, feat].mean() for e in EIGHT_LIST})
from matplotlib.colors import LinearSegmentedColormap
cmap = LinearSegmentedColormap.from_list('workshop', [CREAM, '#D4B48A', WALNUT])
fig, ax = plt.subplots(figsize=(4.9, 0.30 * len(feat) + 1.9)); im = ax.imshow(share.values, cmap=cmap, vmin=0, vmax=1, aspect='auto')
ax.set_xticks(range(8)); ax.set_xticklabels([f'{e}\n{int((g_ == e).sum())} 道' for e in EIGHT_LIST], fontsize=9); ax.xaxis.tick_top()
ax.set_yticks(range(len(feat))); ax.set_yticklabels([ZH[f].replace('（台式／中式）', '') for f in feat], fontsize=9.5)
for s in ax.spines.values(): s.set_visible(False)
for i in range(len(feat)):
    for j, e in enumerate(EIGHT_LIST):
        s = share.iloc[i, j]
        ax.text(j, i, f'{s:.0%}', ha='center', va='center', fontsize=8, color='white' if s >= 0.45 else '#1C1917')
cb = plt.colorbar(im, ax=ax, orientation='horizontal', fraction=0.03, pad=0.03, aspect=30, ticks=[0, 0.2, 0.4, 0.6, 0.8, 1.0])
cb.ax.set_xticklabels(['0', '兩成', '四成', '六成', '八成', '十成'], fontsize=8.5)
cb.set_label('幾成的菜用到', fontsize=9.5)
save(fig, 'eight-heatmap')

# ---------- 8 辣與麻：含選用 vs 必放（組內占比；台式家常不在檢定表內，由同一份旗標檔直接算）
SP = pd.read_csv(f'{RES}/P2-1_spice_two_versions.csv'); labs = ['川', '魯', '粵', '蘇', '浙', '閩', '湘', '徽', '義大利', '法國', '美國', '台式家常']
FL = pd.read_csv(f'{DIC}/spice_flags.csv'); FL['grp'] = FL.slug.map(R.set_index('slug').grp)
FL['辣含選用'] = FL.spicy.isin(['必放', '可選']); FL['辣必放'] = FL.spicy.eq('必放'); FL['麻含選用'] = FL.mala.isin(['必放', '可選']); FL['麻必放'] = FL.mala.eq('必放')
def val(m, k):
    x = FL[FL.grp == k]; return (x[m].mean() * 100, len(x), int(x[m].sum()))
# 檢查：與檢定表裡的道數一致
for k in labs[:-1] + []:
    for m in ('辣含選用', '辣必放', '麻含選用', '麻必放'):
        r = SP[(SP.group == k) & (SP.metric == m)].iloc[0]; assert (int(r['count']), int(r['n'])) == (val(m, k)[2], val(m, k)[1]), (k, m)
fig, axs = plt.subplots(2, 1, figsize=(4.8, 8.4), sharex=True)
for ax, (ttl, m1, m2) in zip(axs, [('辣（辣椒類）', '辣含選用', '辣必放'), ('麻（花椒類）', '麻含選用', '麻必放')]):
    a = [val(m1, k) for k in labs]; b = [val(m2, k) for k in labs]; y = np.arange(len(labs))
    ax.barh(y - .2, [v[0] for v in a], .4, color=ORANGE, edgecolor='white'); ax.barh(y + .2, [v[0] for v in b], .4, color=BLACK, hatch='//', edgecolor='white')
    for yy, v in zip(y - .2, a):
        if v[0] > 0: ax.text(v[0] + 1.2, yy, f'{v[0]:.0f}', va='center', fontsize=9.5, fontweight='bold')
    for yy, v in zip(y + .2, b):
        if v[0] > 0: ax.text(v[0] + 1.2, yy, f'{v[0]:.0f}', va='center', fontsize=9.5)
    ax.set_xlim(0, 100); ax.set_xlabel('占該組菜的比例（%）', fontsize=10); ax.set_title(ttl, loc='left', fontweight='bold'); ax.invert_yaxis()
    ax.set_yticks(y); ax.set_yticklabels([f'{k}（{val(m1, k)[1]} 道）' for k in labs], fontsize=10); ax.xaxis.set_tick_params(labelbottom=True)
fig.legend(handles=[Patch(fc=ORANGE, label='含選用（可不加的也算）'), Patch(fc=BLACK, hatch='//', ec='white', label='不含選用（必放）')], loc='upper center', ncol=1, frameon=False, fontsize=10.5, bbox_to_anchor=(0.55, 1.0))
fig.subplots_adjust(top=0.9, hspace=0.35)
save(fig, 'spice')
