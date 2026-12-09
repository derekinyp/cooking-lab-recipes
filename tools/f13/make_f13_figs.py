#!/usr/bin/env python3
"""菜系分析頁「哪些菜彼此相近」一節的圖（F13 上網站）。
- f13-groups.png（桌機，兩欄）／f13-groups-mobile.png（手機，直式一欄）：總菜單 120 道分成的幾群。
  每一格是一群：同一格裡的菜做法、口味或主料相近；格內的線＝兩道菜相近。同一顏色、同一形狀＝同一群。
- f13-combos.png／f13-combos-mobile.png：做法 × 主料，每格幾道菜；框起來的空白格＝這種組合還沒有菜。
資料：plans/tools/menu120.yaml、F13 分析結果 plans/extensions/f13/out/a_results.json（分群）。
用法：/workspace/cooking-system/plans/extensions/f13/.venv/bin/python tools/f13/make_f13_figs.py
圖上不寫權重、門檻、分數。"""
import collections, itertools, json, math, sys
from pathlib import Path
import matplotlib; matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib import font_manager as fm
from matplotlib.lines import Line2D
from matplotlib.patches import FancyBboxPatch, Rectangle
import networkx as nx

ROOT = Path(__file__).resolve().parents[2]
F13 = Path('/workspace/cooking-system/plans/extensions/f13')
sys.path.insert(0, str(F13))
from f13_lib import load_a, sim_a, cname          # noqa: E402
for p in ('/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc', '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc'):
    fm.fontManager.addfont(p)
plt.rcParams['font.family'] = 'Noto Sans CJK TC'; plt.rcParams['axes.unicode_minus'] = False
OUT = ROOT / 'site' / 'static' / 'report'
DPI = 200

# 10 種群顏色：兩兩色差（含綠色盲模擬）最小 17；另用形狀區分
PAL = ['#604E97', '#F38400', '#654522', '#E68FAC', '#222222', '#F99379', '#007C7A', '#0033A0', '#008856', '#E25822']
MARK = ['o', 's', '^', 'D', 'P', 'v', 'X', 'h', '*', 'p']
GREY = '#9a9a9a'

m, nodes = load_a()
A = json.loads((F13 / 'out' / 'a_results.json').read_text(encoding='utf-8'))
base = A['by_threshold']['4']; part = base['partition']
size = collections.Counter(part.values())
BIG = [i for i, c in sorted(size.items(), key=lambda t: (-t[1], t[0])) if c >= 3]
color = {i: PAL[k % len(PAL)] for k, i in enumerate(BIG)}
marker = {i: MARK[k % len(MARK)] for k, i in enumerate(BIG)}
cinfo = {c['id']: c for c in base['communities']}
gname = {i: cname(cinfo[i]) for i in BIG}

G = nx.Graph()
for n in nodes: G.add_node(n['name'])
for a, b in itertools.combinations(nodes, 2):
    if sim_a(a, b) >= 4: G.add_edge(a['name'], b['name'])
rest = sorted(n for n in G if part[n] not in BIG)


def draw_groups(mobile):
    groups = [(i, sorted(n for n in G if part[n] == i)) for i in BIG]
    groups.append(('rest', rest))
    if mobile:
        W = 3.7; cols = 1; panel_w = 3.4; head = 1.15; fs = 13; title_fs = 15; ncol_names = 2
    else:
        W = 6.0; cols = 2; panel_w = 2.8; head = 0.8; fs = 12; title_fs = 14; ncol_names = 2
    gap_x = (W - cols * panel_w) / (cols + 1)
    gap_y = 0.2
    unit_h = 0.33
    char_in = fs / 72 * 1.02          # 一個中文字大約的寬度（吋）
    colw = (panel_w - 0.3) / ncol_names
    max_chars = int((colw - 0.14) / char_in)

    def layout_names(mem):
        """由左到右排；名字太長、一欄放不下就獨占一整列。回傳 [(name, row, x_offset_cols, span)] 與列數。"""
        out = []; r = 0; c = 0
        for n in mem:
            if len(n) > max_chars:
                if c != 0: r += 1; c = 0
                out.append((n, r, 0, ncol_names)); r += 1
            else:
                out.append((n, r, c, 1)); c += 1
                if c == ncol_names: r += 1; c = 0
        nrows = r + (1 if c else 0)
        return out, nrows
    lays = {k: layout_names(groups[k][1]) for k in range(len(groups))}
    rows = math.ceil(len(groups) / cols)

    # 標題：每個群的字級一律相同（title_fs）；放不下就改成兩行（群名一行、「N 道」一行），不縮字
    _mf = plt.figure(figsize=(W, 1)); _r = _mf.canvas.get_renderer()
    def text_w(t):
        tt = _mf.text(0, 0, t, fontsize=title_fs, fontweight='bold'); w = tt.get_window_extent(_r).width / _mf.dpi; tt.remove(); return w
    avail = panel_w - 0.33 - 0.15
    titles = {}
    for k, (i, mem) in enumerate(groups):
        nm = '單獨或只有一道相近的菜' if i == 'rest' else gname[i]
        one = f'{nm}（{len(mem)} 道）'
        titles[k] = [one] if text_w(one) <= avail else [nm, f'{len(mem)} 道']
        assert all(text_w(t) <= avail for t in titles[k]), f'標題太長放不下：{titles[k]}'
    plt.close(_mf)
    row_extra = []      # 這一列標題若有兩行，整列的菜名往下挪同一段距離，同列的菜名才對齊
    row_h = []
    for r in range(rows):
        ks = range(r * cols, min(len(groups), (r + 1) * cols))
        extra = 0.3 if any(len(titles[k]) == 2 for k in ks) else 0.0
        row_extra.append(extra)
        mx = max(lays[k][1] for k in ks)
        row_h.append(0.5 + extra + unit_h * mx + 0.12)
    H = head + sum(row_h) + gap_y * (rows + 1)
    fig = plt.figure(figsize=(W, H))
    if mobile:
        fig.text(0.05, 1 - 0.18 / H, '總菜單 120 道：\n相近的菜分成這幾群', fontsize=19, fontweight='bold', va='top', linespacing=1.3)
    else:
        fig.text(0.5, 1 - 0.18 / H, '總菜單 120 道：相近的菜分成這幾群', fontsize=20, fontweight='bold', va='top', ha='center')
    y_top = H - head - gap_y
    for r in range(rows):
        h = row_h[r]
        for c in range(cols):
            k = r * cols + c
            if k >= len(groups): break
            i, mem = groups[k]
            x0 = gap_x + c * (panel_w + gap_x)
            y0 = y_top - h
            col = GREY if i == 'rest' else color[i]
            mk = 'o' if i == 'rest' else marker[i]
            fig.patches.append(FancyBboxPatch((x0 / W, y0 / H), panel_w / W, h / H, boxstyle='round,pad=0.003,rounding_size=0.012',
                                              transform=fig.transFigure, fc='#fbfaf7', ec=col, lw=2.4))
            hy = y_top - 0.27
            fig.add_artist(Line2D([(x0 + 0.17) / W], [hy / H], marker=mk, ls='', color=col, markersize=13, transform=fig.transFigure))
            for li, line in enumerate(titles[k]):
                fig.text((x0 + 0.33) / W, (hy - 0.3 * li) / H, line, fontsize=title_fs, fontweight='bold', va='center', color='#222')
            for n, rr, cc, span in lays[k][0]:
                yy = y_top - 0.66 - row_extra[r] - unit_h * rr
                xx = x0 + 0.16 + cc * colw
                fig.add_artist(Line2D([xx / W], [yy / H], marker=mk, ls='', color=col, markersize=6, transform=fig.transFigure))
                fig.text((xx + 0.1) / W, yy / H, n, fontsize=fs, va='center', color='#333' if i == 'rest' else '#222')
        y_top -= h + gap_y
    name = 'f13-groups-mobile.png' if mobile else 'f13-groups.png'
    fig.savefig(OUT / name, dpi=DPI, facecolor='white'); plt.close(fig)
    print('畫好', name, round(W, 2), 'x', round(H, 2), '吋')


draw_groups(False)
draw_groups(True)

# ───────── 做法 × 主料 ─────────
TECH_LABEL = {'主食:麵點': '麵點', '主食:飯粥': '飯粥', '主食:麵': '麵', '主食:炒麵飯': '炒麵飯'}
techs = [t for t, _ in collections.Counter(n['tech'] for n in nodes).most_common()]
mains = [t for t, _ in collections.Counter(n['main'] for n in nodes).most_common()]
cell = collections.Counter((n['tech'], n['main']) for n in nodes)
hi_tech = {t for t in techs if sum(cell[(t, mn)] for mn in mains) >= 5}
hi_main = {mn for mn in mains if sum(cell[(t, mn)] for t in techs) >= 5}
FOCUS = [('燒燜', '蔬菜'), ('炒爆', '豆腐'), ('炒爆', '魚'), ('汆湯鍋物', '蔬菜'), ('燉湯', '蔬菜')]   # F13 報告第六節列出的 5 個空白組合

def draw_combos(mobile, transpose=False):
    """transpose=True：主料當列（左邊橫寫）、做法當欄（上方直排），手機用。"""
    if transpose: cols, rows = techs, mains
    else:         cols, rows = mains, techs
    collab = (lambda t: TECH_LABEL.get(t, t)) if transpose else (lambda m: m)
    rowlab = (lambda m: m) if transpose else (lambda t: TECH_LABEL.get(t, t))
    val = (lambda r, c: cell[(c, r)]) if transpose else (lambda r, c: cell[(r, c)])
    focus = (lambda r, c: (c, r) in FOCUS) if transpose else (lambda r, c: (r, c) in FOCUS)
    if mobile:
        W = 3.7; fs = 12; lab_fs = 13; left = 0.72 if transpose else 0.95; top = 2.35 if transpose else 1.6; bottom = 1.45
    else:
        W = 6.0; fs = 12; lab_fs = 13; left = 1.05; top = 1.05; bottom = 1.2
    ch = 0.36
    H = top + ch * len(rows) + bottom
    fig = plt.figure(figsize=(W, H))
    ax = fig.add_axes([left / W, bottom / H, (W - left - 0.15) / W, ch * len(rows) / H])
    cmap = matplotlib.colors.LinearSegmentedColormap.from_list('warm', ['#fffdf5', '#f6c453', '#c8641b', '#7a2e0e'])
    for i, r in enumerate(rows):
        for j, c in enumerate(cols):
            v = val(r, c)
            fc = cmap(min(v, 8) / 8) if v else '#ffffff'
            ax.add_patch(Rectangle((j, i), 1, 1, fc=fc, ec='#d9d4c8', lw=0.8))
            if v:
                ax.text(j + 0.5, i + 0.5, str(v), ha='center', va='center', fontsize=fs, color='white' if v >= 5 else '#222', fontweight='bold' if v >= 4 else 'normal')
            elif focus(r, c):
                ax.add_patch(Rectangle((j + 0.06, i + 0.06), 0.88, 0.88, fc='#e8f1fb', ec='#0033A0', lw=2.2, ls='--'))
    ax.set_xlim(0, len(cols)); ax.set_ylim(len(rows), 0)
    ax.set_xticks([])
    if transpose:
        for j, c in enumerate(cols):
            ax.text(j + 0.5, -0.15, '\n'.join(collab(c)), ha='center', va='bottom', fontsize=lab_fs, linespacing=1.0)
    else:
        ax.set_xticks([j + 0.5 for j in range(len(cols))])
        ax.set_xticklabels([collab(c) for c in cols], fontsize=lab_fs)
        ax.xaxis.set_ticks_position('top')
    ax.set_yticks([i + 0.5 for i in range(len(rows))]); ax.set_yticklabels([rowlab(r) for r in rows], fontsize=lab_fs)
    for sp in ax.spines.values(): sp.set_visible(False)
    ax.tick_params(length=0)
    title = '做法 × 主料：每格幾道菜'
    if mobile:
        fig.text(0.04, 1 - 0.15 / H, '做法 × 主料：\n每格幾道菜', fontsize=19, fontweight='bold', va='top', linespacing=1.3)
    else:
        fig.text(0.5, 1 - 0.15 / H, title, fontsize=20, fontweight='bold', va='top', ha='center')
    leg_y = (bottom - 0.35) / H
    fig.patches.append(Rectangle((0.05, leg_y - 0.004), 0.05, 0.016, transform=fig.transFigure, fc='#e8f1fb', ec='#0033A0', lw=2, ls='--'))
    fig.text(0.11, (bottom - 0.4) / H, '藍框＝這種做法配這種主料，目前還沒有菜', fontsize=12.5, va='center')
    fig.text(0.05, (bottom - 0.85) / H, '數字＝這個組合在總菜單裡有幾道菜；顏色越深＝菜越多', fontsize=12.5, va='center', color='#444')
    name = 'f13-combos-mobile.png' if mobile else 'f13-combos.png'
    fig.savefig(OUT / name, dpi=DPI, facecolor='white'); plt.close(fig)
    print('畫好', name, W, 'x', round(H, 2))

draw_combos(False)


def draw_combos_mobile_list():
    """手機直式：一種做法一塊，列出這種做法做過的主料（幾道）和目前還沒有菜的主料（藍框）。"""
    W = 3.7; fs = 13.5; head = 1.25; bottom = 1.25
    blocks = []
    for t in techs:
        have = [(mn, cell[(t, mn)]) for mn in mains if cell[(t, mn)]]
        miss = [mn for (tt, mn) in FOCUS if tt == t]
        blocks.append((t, have, miss))
    line_h = 0.34
    def block_lines(have, miss):
        # 每列放兩個「主料 幾道」
        return math.ceil(len(have) / 2) + (1 if miss else 0)
    heights = [0.46 + line_h * block_lines(h, m) + 0.1 for _, h, m in blocks]
    H = head + sum(heights) + 0.12 * len(blocks) + bottom + 0.5
    fig = plt.figure(figsize=(W, H))
    fig.text(0.05, 1 - 0.15 / H, '做法 × 主料：\n每種做法配哪些主料', fontsize=19, fontweight='bold', va='top', linespacing=1.3)
    y = H - head
    x0, pw = 0.12, W - 0.24
    cmap = matplotlib.colors.LinearSegmentedColormap.from_list('warm', ['#fffdf5', '#f6c453', '#c8641b', '#7a2e0e'])
    for (t, have, miss), bh in zip(blocks, heights):
        y0 = y - bh
        fig.patches.append(FancyBboxPatch((x0 / W, y0 / H), pw / W, bh / H, boxstyle='round,pad=0.003,rounding_size=0.012',
                                          transform=fig.transFigure, fc='#fbfaf7', ec='#b9ad98', lw=1.6))
        fig.text((x0 + 0.14) / W, (y - 0.25) / H, TECH_LABEL.get(t, t), fontsize=16, fontweight='bold', va='center')
        colw = (pw - 0.3) / 2
        for k, (mn, v) in enumerate(have):
            rr, cc = divmod(k, 2)
            xx = x0 + 0.16 + cc * colw
            yy = y - 0.62 - line_h * rr
            fig.patches.append(Rectangle(((xx) / W, (yy - 0.13) / H), 0.26 / W, 0.26 / H, transform=fig.transFigure,
                                         fc=cmap(min(v, 8) / 8), ec='#d9d4c8', lw=0.6))
            fig.text((xx + 0.13) / W, yy / H, str(v), ha='center', va='center', fontsize=12, color='white' if v >= 5 else '#222')
            fig.text((xx + 0.34) / W, yy / H, mn, va='center', fontsize=fs)
        if miss:
            rr = math.ceil(len(have) / 2)
            yy = y - 0.62 - line_h * rr
            txt = '還沒有菜：' + '、'.join(miss)
            fig.patches.append(FancyBboxPatch(((x0 + 0.14) / W, (yy - 0.14) / H), (0.1 + len(txt) * fs / 72 * 1.02 + 0.12) / W, 0.28 / H,
                                              boxstyle='round,pad=0.002,rounding_size=0.006', transform=fig.transFigure,
                                              fc='#e8f1fb', ec='#0033A0', lw=1.8, ls='--'))
            fig.text((x0 + 0.26) / W, yy / H, txt, va='center', fontsize=fs, color='#0033A0')
        y = y0 - 0.12
    leg_y = (bottom + 0.25) / H
    fig.patches.append(Rectangle((0.05, leg_y - 0.006), 0.05, 0.012, transform=fig.transFigure, fc='#e8f1fb', ec='#0033A0', lw=2, ls='--'))
    fig.text(0.12, leg_y, '藍框＝這種做法配這種主料，\n目前還沒有菜', fontsize=12.5, va='center', linespacing=1.3)
    fig.text(0.05, (bottom - 0.45) / H, '數字＝這個組合在總菜單裡有幾道菜；\n顏色越深＝菜越多', fontsize=12.5, va='center', color='#444', linespacing=1.3)
    fig.savefig(OUT / 'f13-combos-mobile.png', dpi=DPI, facecolor='white'); plt.close(fig)
    print('畫好 f13-combos-mobile.png（直式清單）', W, 'x', round(H, 2))

draw_combos_mobile_list()
