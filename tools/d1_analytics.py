#!/usr/bin/env python3
"""菜系分析快照（給動態網站「菜系分析」頁）：每次 tools/sync_d1.py 同步時，從全部上架食譜重新計算，結果寫進 D1 的 analytics_snapshots 表。

重算的內容（頁面上的數字全部來自這裡，沒有寫死的數字）：
  overview  先講結論：總道數、菜系分布、中西差異、八大相似、調味料里程碑、相近群組（含白話結論句）
  groups    各菜系／大類的底層特徵：主做法、工具、火候、時間、刀工、辣麻、做菜順序、常用食材與調味料
  cnwest    中式對西方：差得比較明顯的食材與調味（道數、倍數、統計檢定）
  heatmap   八大菜系兩兩相似度（食材＋做法的出現比例做餘弦相似），每格附共通特徵與代表菜
  profiles  12 個菜系與主要國家剖面：代表技法、代表調料、代表工序、代表菜
  f14       調味料覆蓋率曲線（含蔥薑蒜辣椒／家裡本來就有蔥薑蒜辣椒）：每一步多做幾道、累計、解鎖哪些菜
  f13       相近菜餚群組（做法相同、主料同類）、做法 × 主料組合表、常見調味組合與做菜順序
  dishes    菜名索引（slug → 菜名、菜系），讓前端把 slug 換成可點的菜名

只讀食譜與詞表，不改任何食譜。所有門檻寫在下面的常數，方便日後調整。"""
from __future__ import annotations

import collections
import itertools
import math
import statistics
from pathlib import Path

import yaml

GROUP12 = ["川菜", "魯菜", "粵菜", "蘇菜", "浙菜", "閩菜", "湘菜", "徽菜", "台灣家常", "義大利", "法國", "美洲"]
EIGHT = GROUP12[:8]
WEST3 = ["義大利", "法國", "美洲"]
SHORT = {"川菜": "川", "魯菜": "魯", "粵菜": "粵", "蘇菜": "蘇", "浙菜": "浙", "閩菜": "閩", "湘菜": "湘", "徽菜": "徽"}
METHODS = ["炒", "煎", "燉滷燒燜", "煮", "蒸", "炸", "涼拌", "烤"]
OTHER_METHOD = "其他"
TOOLS = [("wok", "炒鍋"), ("pan", "平底鍋"), ("pot", "湯鍋"), ("cooker", "電鍋")]
HEAT = [("heat/high", "大火"), ("heat/medium_high", "中大火"), ("heat/medium", "中火"), ("heat/medium_low", "中小火"), ("heat/low", "小火")]
HIGH_HEAT = {"heat/high", "heat/medium_high"}
EXCLUDE_ING = {"ing/water", "ing/salt", "ing/cooking_oil"}
MAIN_CLASS_ORDER = ["豬肉", "雞肉", "鴨鵝", "牛肉", "羊肉", "魚蝦海鮮", "蛋", "豆腐豆乾", "蔬菜", "米飯", "麵食麵包", "起司乳品"]
PREP_FEATURES = [("tech/marinate", "醃漬"), ("tech/coat_slurry", "上漿"), ("tech/batter", "掛糊"), ("tech/dredge", "拍粉"),
                 ("tech/blanch", "汆燙"), ("tech/pass_through_oil", "過油"), ("tech/wash_soak", "浸泡")]
TIME_BUCKETS = [(20, "20 分鐘內"), (30, "21–30 分鐘"), (60, "31–60 分鐘"), (120, "1–2 小時"), (10 ** 9, "2 小時以上")]
F14_START = ["ing/salt", "ing/white_sugar", "ing/cooking_oil", "ing/soy_sauce"]
F14_START_NAMES = ["鹽", "糖", "油", "醬油"]
F14_COMMON = F14_START + ["ing/cooking_wine", "ing/vinegar", "ing/oyster_sauce"]
F14_COMMON_NAMES = F14_START_NAMES + ["米酒", "醋", "蠔油"]
F14_MAX_STEPS = 40
KNEE_WINDOW, KNEE_FRAC = 3, 0.5
P_STRONG = 0.01      # 中西對比：差得比較明顯
P_SIG = 0.05         # 菜系剖面：明顯較常／較少
F13_GROUP_MIN = 4    # 做法相同、主料同類，至少幾道才算一群
COMBO_MIN = 12       # 常見調味組合：至少幾道菜同時用到


# ───────────────────────── 小工具 ─────────────────────────
def pct(a, n):
    return round(a * 100.0 / n, 1) if n else 0.0


def median(xs):
    xs = [x for x in xs if x is not None]
    return round(statistics.median(xs), 1) if xs else None


def _lchoose(n, k):
    return math.lgamma(n + 1) - math.lgamma(k + 1) - math.lgamma(n - k + 1)


def fisher_p(a, b, c, d):
    """2×2 表的 Fisher 精確檢定（雙尾）：a,b＝第一組有／沒有；c,d＝第二組有／沒有。"""
    n1, n2, m1 = a + b, c + d, a + c
    n = n1 + n2
    lo, hi = max(0, m1 - n2), min(m1, n1)
    base = _lchoose(n, m1)

    def lp(x):
        return _lchoose(n1, x) + _lchoose(n2, m1 - x) - base

    p0 = lp(a)
    tot = 0.0
    for x in range(lo, hi + 1):
        v = lp(x)
        if v <= p0 + 1e-9:
            tot += math.exp(v)
    return min(1.0, tot)


def lift(a, na, b, nb):
    return ((a + 0.5) / (na + 1)) / ((b + 0.5) / (nb + 1))


def cosine(u: dict, v: dict) -> float:
    dot = sum(u[k] * v.get(k, 0.0) for k in u)
    nu = math.sqrt(sum(x * x for x in u.values()))
    nv = math.sqrt(sum(x * x for x in v.values()))
    return dot / (nu * nv) if nu and nv else 0.0


def cn_ratio(a, n):
    """白話比例：約三成、約一半、三分之一……（台灣用語）。"""
    if not n:
        return ""
    r = a / n
    if a == 0:
        return "一道都沒有"
    if abs(r - 0.5) < 0.03:
        return "約一半"
    if abs(r - 1 / 3) < 0.012:
        return "三分之一"
    if r < 0.075:
        return f"約 {round(r * 100)}%"
    t = round(r * 10)
    if t >= 10:
        return "幾乎全部"
    nums = "零一二三四五六七八九十"
    return f"約{nums[t]}成"


# ───────────────────────── 讀每道菜的特徵 ─────────────────────────
class Ctx:
    def __init__(self, BS, WK, root: Path, plan, canon, ing_zh, meta_by_c, weekly_rows, facets_by_slug, family_by_slug):
        self.BS, self.WK, self.root, self.plan = BS, WK, root, plan
        self.canon, self.ing_zh, self.meta_by_c = canon, ing_zh, meta_by_c
        self.weekly_rows, self.facets_by_slug, self.family_by_slug = weekly_rows, facets_by_slug, family_by_slug
        self.rules = WK.load_rules()
        self.eqmap = self.rules["equipment_class"]
        self.sp = {canon(c) for c in self.rules["spicy_concepts"]}
        self.nb = {canon(c) for c in self.rules["numbing_concepts"]}
        cuts = yaml.safe_load((root / "vocab" / "cuts.yaml").read_text(encoding="utf-8")) or {}
        cut_by = {c["id"]: c for c in cuts.get("concepts") or []}

        def root_zh(cid):
            cur, seen = cid, set()
            while cur in cut_by and cut_by[cur].get("broader") and cur not in seen:
                seen.add(cur)
                cur = cut_by[cur]["broader"]
            z = (cut_by.get(cur) or {}).get("zh") or ""
            return {"茸": "泥", "菊花花刀": "花刀", "梳子花刀": "花刀", "整隻／原形": "整塊不切"}.get(z, z)

        self.cut_root = {cid: root_zh(cid) for cid in cut_by}
        terms = []
        for cid, c in cut_by.items():
            if cid == "cut/whole":
                continue
            for t in [c.get("zh")] + list(c.get("alt") or []):
                if t and len(t) >= 1:
                    terms.append((t, self.cut_root[cid]))
        terms += [("泥", "泥"), ("碎", "末"), ("剁", "末")]
        self.cut_terms = sorted(set(terms), key=lambda x: (-len(x[0]), x[0], x[1]))
        pg_path = root / "vocab" / "seasoning_purchase_groups.yaml"
        pg = yaml.safe_load(pg_path.read_text(encoding="utf-8")) if pg_path.exists() else {"groups": [], "bundles": []}
        self.merge = {m["code"]: g["group"] for g in pg.get("groups") or [] for m in g.get("members") or []}
        self.expand = {b["code"]: b["expand_to"] for b in pg.get("bundles") or []}

    def zh(self, cid):
        z = self.ing_zh.get(cid) or cid.split("/")[-1]
        return self.BS.strip_paren(z) or z

    def seasoning_type(self, cid):
        m = self.meta_by_c.get(cid) or {}
        return m.get("seasoning")


def tech_of(BS, a):
    t = a.get("technique")
    phase = (BS.VFACET.get(t) or {}).get("phase") if t else None
    return t, phase


def cut_shape(ctx: Ctx, m, a):
    p = a.get("params") or {}
    sh = (p.get("cut") or {}).get("shape")
    if sh and sh in ctx.cut_root:
        return ctx.cut_root[sh]
    states = m["flat"].get("states") or {}
    text = (a.get("term") or "") + "".join((states.get(o) or {}).get("label", "") for o in (a.get("outputs") or []) if isinstance(states, dict))
    for t, rz in ctx.cut_terms:
        if t in text:
            return rz
    return None


def dish_features(ctx: Ctx, m) -> dict:
    BS, WK = ctx.BS, ctx.WK
    slug = m["slug"]
    g, sub = BS.region_parts(m, ctx.plan)
    if g == "中華八大菜系" and sub in EIGHT:
        key12 = sub
    elif g == "台灣家常":
        key12 = "台灣家常"
    elif g == "西式／異國料理" and sub in WEST3:
        key12 = sub
    else:
        key12 = None
    ings_all, ings_req, seas = set(), set(), {}
    f14_req = set()
    for i in m["flat"]["ings"]:
        cs = BS._concepts(i) or []
        for c in cs:
            cc = ctx.canon(c)
            if not cc or cc in EXCLUDE_ING:
                pass
            else:
                ings_all.add(cc)
                if not i.get("optional"):
                    ings_req.add(cc)
                st = ctx.seasoning_type(cc) or ctx.seasoning_type(c)
                if st:
                    seas[cc] = st
            # F14：採買層級合併（同一樣要買的東西算一種）
            if not i.get("optional"):
                for x0 in ctx.expand.get(c, [c]):
                    x = ctx.canon(x0) or x0
                    x = ctx.merge.get(x, x)
                    t = ctx.seasoning_type(x)
                    if t:
                        f14_req.add((x, t))
    # 做法、工具、火候、刀工、順序
    wsum = collections.Counter()
    first_pos = {}
    seq = []
    tools = set()
    heat_levels = []
    cuts = set()
    prep = set()
    for pos, a in enumerate(m["order"]):
        t, phase = tech_of(BS, a)
        tl = a.get("tool")
        for x in (tl if isinstance(tl, list) else [tl]):
            if x and x in ctx.eqmap:
                tools.add(ctx.eqmap[x])
        lv = ((a.get("params") or {}).get("heat") or {}).get("level")
        if lv in dict(HEAT):
            heat_levels.append(lv)
        if not t:
            continue
        chain = BS._chain(t)
        if phase == "prep":
            if "tech/cut" in chain:
                sh = cut_shape(ctx, m, a)
                if sh:
                    cuts.add(sh)
            for pid, pzh in PREP_FEATURES:
                if pid in chain:
                    prep.add(pzh)
        if phase in ("cook", "finish"):
            tg = BS.tech_group(t)
            if tg:
                du = (a.get("params") or {}).get("duration") or {}
                w = du.get("max_s") or du.get("min_s") or 60
                wsum[tg] += w
                first_pos.setdefault(tg, pos)
                if not seq or seq[-1] != tg:
                    seq.append(tg)
    if wsum:
        main = max(wsum, key=lambda k: (wsum[k], first_pos[k]))
    else:
        main = OTHER_METHOD
    trans = sorted({f"{x}→{y}" for x, y in zip(seq, seq[1:])})
    wr = ctx.weekly_rows.get(slug) or {}
    hh = [h for h in heat_levels]
    high_share = (sum(1 for h in hh if h in HIGH_HEAT) / len(hh)) if hh else None
    mode = WK.spice_mode(m)
    any_sp = any(c in ctx.sp for c in ings_all)
    any_nb = any(c in ctx.nb for c in ings_all)
    req_sp = any(c in ctx.sp for c in ings_req) or mode == "separate"
    req_nb = any(c in ctx.nb for c in ings_req)
    fc = ctx.facets_by_slug.get(slug) or {}
    cls_vals = [v for v in MAIN_CLASS_ORDER if v in (fc.get("ing") or [])]
    main_class = cls_vals[0] if cls_vals else "其他"
    course = (fc.get("course") or ["主菜"])[0]
    flavors = list(fc.get("flavor") or ["清鮮原味"])
    return {
        "slug": slug, "name": m["name"], "grp": g, "sub": sub or "", "key12": key12,
        "family": ctx.family_by_slug.get(slug, "中式"),
        "ings": ings_all, "ings_req": ings_req, "seas": seas, "f14": f14_req,
        "methods": set(wsum), "main": main, "seq": seq, "trans": trans, "finish": seq[-1] if seq else None,
        "tools": tools, "heat": heat_levels, "high_share": high_share, "cuts": cuts, "prep": prep,
        "spicy_any": bool(any_sp or mode == "separate"), "spicy_req": bool(req_sp),
        "numb_any": bool(any_nb), "numb_req": bool(req_nb),
        "total": BS.total_min(m), "hands": wr.get("h"), "main_class": main_class,
        "course": course, "flavors": flavors,
    }


# ───────────────────────── 各組統計 ─────────────────────────
def group_defs(D):
    defs = [
        ("中式全體", "中式全體", [d for d in D if d["family"] == "中式"]),
        ("中華八大菜系", "中華八大菜系", [d for d in D if d["grp"] == "中華八大菜系"]),
        ("中式地方菜", "中式地方菜", [d for d in D if d["grp"] == "中式地方菜"]),
        ("西式／異國料理", "西式／異國料理", [d for d in D if d["family"] == "歐美經典"]),
    ]
    for k in GROUP12:
        defs.append((k, k, [d for d in D if d["key12"] == k]))
    defs.append(("日式料理", "日式料理", [d for d in D if d["grp"] == "日式料理"]))
    defs.append(("韓國料理", "韓國料理", [d for d in D if d["grp"] == "韓國料理"]))
    return [(i, lab, mem) for i, lab, mem in defs if mem]


def top_counts(counter, n, k, names=None):
    out = []
    for key, c in sorted(counter.items(), key=lambda kv: (-kv[1], kv[0]))[:k]:
        out.append({"id": key, "name": names(key) if names else key, "count": c, "pct": pct(c, n)})
    return out


def group_stats(ctx, mem):
    n = len(mem)
    main = collections.Counter(d["main"] for d in mem)
    anym = collections.Counter(x for d in mem for x in d["methods"])
    tools = collections.Counter(x for d in mem for x in d["tools"])
    heat_steps = collections.Counter(x for d in mem for x in d["heat"])
    hs_tot = sum(heat_steps.values())
    cuts = collections.Counter(x for d in mem for x in d["cuts"])
    n_cut = sum(1 for d in mem if d["cuts"])
    prep = collections.Counter(x for d in mem for x in d["prep"])
    trans = collections.Counter(x for d in mem for x in d["trans"])
    finish = collections.Counter(d["finish"] for d in mem if d["finish"])
    stages = [len(d["seq"]) for d in mem if d["seq"]]
    ing_c = collections.Counter(c for d in mem for c in d["ings"] if c not in d["seas"])
    sea_c = collections.Counter(c for d in mem for c in d["seas"])
    course_c = collections.Counter(d["course"] for d in mem)
    flavor_c = collections.Counter(fl for d in mem for fl in d["flavors"])
    totals = [d["total"] for d in mem if d["total"]]
    buckets = collections.Counter()
    for t in totals:
        for lim, lab in TIME_BUCKETS:
            if t <= lim:
                buckets[lab] += 1
                break
    hands = [d["hands"] for d in mem if d["hands"]]
    hshare = [d["high_share"] for d in mem if d["high_share"] is not None]
    return {
        "n": n,
        "main": [{"name": k, "count": main.get(k, 0), "pct": pct(main.get(k, 0), n)} for k in METHODS + [OTHER_METHOD]],
        "methods_any": [{"name": k, "count": anym.get(k, 0), "pct": pct(anym.get(k, 0), n)} for k in METHODS],
        "courses": top_counts(course_c, n, 8),
        "flavors": top_counts(flavor_c, n, 10),
        "tools": [{"name": zh, "count": tools.get(k, 0), "pct": pct(tools.get(k, 0), n)} for k, zh in TOOLS],
        "heat": {
            "high_median_pct": round(median(hshare) * 100) if hshare else None,
            "n_with_heat": len(hshare),
            "levels": [{"name": zh, "count": heat_steps.get(k, 0), "pct": pct(heat_steps.get(k, 0), hs_tot)} for k, zh in HEAT],
        },
        "time": {
            "median_total": median(totals), "n_total": len(totals),
            "median_hands": median(hands), "n_hands": len(hands),
            "buckets": [{"name": lab, "count": buckets.get(lab, 0), "pct": pct(buckets.get(lab, 0), len(totals))} for _, lab in TIME_BUCKETS],
        },
        "cuts": {"n_with": n_cut, "items": top_counts(cuts, n_cut or 1, 10)},
        "spice": {"any": sum(d["spicy_any"] for d in mem), "req": sum(d["spicy_req"] for d in mem),
                  "numb_any": sum(d["numb_any"] for d in mem), "numb_req": sum(d["numb_req"] for d in mem)},
        "seq": {"median_stages": median(stages), "n_with": len(stages),
                "trans": top_counts(trans, n, 8), "finish": top_counts(finish, n, 6),
                "prep": [{"name": zh, "count": prep.get(zh, 0), "pct": pct(prep.get(zh, 0), n)} for _, zh in PREP_FEATURES]},
        "top_ings": top_counts(ing_c, n, 12, ctx.zh),
        "top_seas": top_counts(sea_c, n, 12, ctx.zh),
    }


# ───────────────────────── 對比與剖面 ─────────────────────────
def feature_sets(d):
    """剖面與相似度用的特徵：食材（含調味料）＋做法。"""
    return set(d["ings"]) | {"m:" + x for x in d["methods"]}


def feat_name(ctx, f):
    return ("做法：" + f[2:]) if f.startswith("m:") else ctx.zh(f)


def feat_phrase(ctx, f):
    """放進句子裡的說法：做法寫成「燉滷燒燜這類做法」，食材直接寫名稱。"""
    return (f"「{f[2:]}」這類做法") if f.startswith("m:") else ctx.zh(f)


def have_phrase(label, b, nb):
    return f"{label}一道都沒有" if b == 0 else f"{label}只有 {b} 道（{cn_ratio(b, nb)}）"


def contrast(ctx, A, B, min_total=3, p_max=P_SIG, key=feature_sets):
    na, nb = len(A), len(B)
    ca = collections.Counter(f for d in A for f in key(d))
    cb = collections.Counter(f for d in B for f in key(d))
    out = []
    for f in sorted(set(ca) | set(cb)):
        a, b = ca.get(f, 0), cb.get(f, 0)
        if a + b < min_total:
            continue
        p = fisher_p(a, na - a, b, nb - b)
        if p > p_max:
            continue
        out.append({"id": f, "name": feat_name(ctx, f), "a": a, "na": na, "b": b, "nb": nb,
                    "lift": round(lift(a, na, b, nb), 2), "p": round(p, 5)})
    return out


def loo_accuracy(D, labels_of, feats_of):
    """每次拿掉一道菜、用其餘的菜算各組的平均特徵，再看這道菜最像哪一組（猜對的比例）。"""
    by = collections.defaultdict(list)
    for d in D:
        by[labels_of(d)].append(d)
    sums = {k: collections.Counter(f for d in v for f in feats_of(d)) for k, v in by.items()}
    ok = 0
    for d in D:
        fs = feats_of(d)
        best, bestv = None, -1.0
        for k, v in by.items():
            n = len(v) - (1 if labels_of(d) == k else 0)
            if n <= 0:
                continue
            cnt = sums[k].copy()
            if labels_of(d) == k:
                cnt.subtract(fs)
            cen = {f: c / n for f, c in cnt.items() if c > 0}
            s = cosine({f: 1.0 for f in fs}, cen)
            if s > bestv:
                best, bestv = k, s
        ok += best == labels_of(d)
    return round(ok * 100.0 / len(D), 1) if D else 0.0


def build_heatmap(ctx, by12):
    vec, cnt = {}, {}
    for k in EIGHT:
        mem = by12.get(k) or []
        c = collections.Counter(f for d in mem for f in feature_sets(d))
        cnt[k] = c
        vec[k] = {f: v / len(mem) for f, v in c.items()} if mem else {}
    cells = []
    for a in EIGHT:
        for b in EIGHT:
            na, nb = len(by12.get(a) or []), len(by12.get(b) or [])
            if a == b:
                cells.append({"a": a, "b": b, "score": 100, "shared": [], "dishes_a": [], "dishes_b": []})
                continue
            score = round(cosine(vec[a], vec[b]) * 100)
            shared = sorted(((min(vec[a][f], vec[b].get(f, 0)), f) for f in vec[a] if f in vec[b]), key=lambda t: (-t[0], t[1]))[:6]
            sh_ids = [f for _, f in shared]
            sh = [{"name": feat_name(ctx, f), "a": cnt[a][f], "na": na, "b": cnt[b][f], "nb": nb} for f in sh_ids]

            def reps(mem):
                sc = sorted(((len(feature_sets(d) & set(sh_ids)), d["slug"]) for d in mem), key=lambda t: (-t[0], t[1]))
                return [s for k_, s in sc if k_ > 0][:5]

            cells.append({"a": a, "b": b, "score": score, "shared": sh, "dishes_a": reps(by12[a]), "dishes_b": reps(by12[b])})
    off = [c for c in cells if c["a"] < c["b"] and c["a"] != c["b"]]
    pairs = sorted(({"a": c["a"], "b": c["b"], "score": c["score"]} for c in cells if EIGHT.index(c["a"]) < EIGHT.index(c["b"])), key=lambda x: -x["score"])
    avg = {k: round(statistics.mean(c["score"] for c in cells if c["a"] == k and c["b"] != k)) for k in EIGHT}
    del off
    return {"order": EIGHT, "n": {k: len(by12.get(k) or []) for k in EIGHT}, "cells": cells,
            "most": pairs[:3], "least": pairs[-3:][::-1], "avg": avg,
            "score_min": min(p["score"] for p in pairs), "score_max": max(p["score"] for p in pairs)}


def build_profiles(ctx, D, by12, stats_by):
    out = {}
    eight = [d for d in D if d["key12"] in EIGHT]
    west = [d for d in D if d["family"] == "歐美經典"]
    for k in GROUP12:
        mem = by12.get(k) or []
        if not mem:
            continue
        if k in EIGHT:
            comp, comp_label = [d for d in eight if d["key12"] != k], "其他七大"
        elif k == "台灣家常":
            comp, comp_label = eight, "中華八大菜系"
        else:
            comp, comp_label = [d for d in west if d["key12"] != k], "其他西式／異國料理"
        cs = contrast(ctx, mem, comp)
        more = sorted([c for c in cs if c["lift"] > 1 and c["a"] >= 3], key=lambda c: (c["p"], -c["a"], c["id"]))[:6]
        less = sorted([c for c in cs if c["lift"] < 1 and c["b"] * 1.0 / max(1, c["nb"]) >= 0.2], key=lambda c: (c["p"], -c["b"], c["id"]))[:3]
        n, nc = len(mem), len(comp)
        st, sc = stats_by[k], group_stats(ctx, comp)

        def side(lst_a, lst_b, key="name"):
            mb = {x[key]: x for x in lst_b}
            return [dict(x, comp_count=mb.get(x[key], {}).get("count", 0), comp_pct=mb.get(x[key], {}).get("pct", 0.0)) for x in lst_a]

        tech = sorted(side(st["methods_any"], sc["methods_any"]), key=lambda x: -x["count"])
        tech = [t for t in tech if t["count"] > 0][:6]
        seas = side(st["top_seas"][:8], [{"name": x["name"], "count": x["count"], "pct": x["pct"]} for x in group_stats(ctx, comp)["top_seas"]])
        # 調味料在對照組的比例（直接數，避免 top 12 外的漏算）
        cmp_cnt = collections.Counter(c for d in comp for c in d["seas"])
        for x in seas:
            x["comp_count"] = cmp_cnt.get(x["id"], 0)
            x["comp_pct"] = pct(x["comp_count"], nc)
        tr_cmp = collections.Counter(t for d in comp for t in d["trans"])
        fin_cmp = collections.Counter(d["finish"] for d in comp if d["finish"])
        prep_cmp = collections.Counter(p for d in comp for p in d["prep"])
        steps = []
        for t in st["seq"]["trans"][:4]:
            steps.append({"kind": "順序", "name": t["name"].replace("→", " → "), "count": t["count"], "pct": t["pct"],
                          "comp_count": tr_cmp.get(t["id"], 0), "comp_pct": pct(tr_cmp.get(t["id"], 0), nc)})
        for t in st["seq"]["finish"][:2]:
            steps.append({"kind": "收尾", "name": "收尾是" + t["name"], "count": t["count"], "pct": t["pct"],
                          "comp_count": fin_cmp.get(t["id"], 0), "comp_pct": pct(fin_cmp.get(t["id"], 0), nc)})
        for t in sorted(st["seq"]["prep"], key=lambda x: -x["count"])[:3]:
            if t["count"]:
                steps.append({"kind": "前處理", "name": "有" + t["name"], "count": t["count"], "pct": t["pct"],
                              "comp_count": prep_cmp.get(t["name"], 0), "comp_pct": pct(prep_cmp.get(t["name"], 0), nc)})
        key_feats = {c["id"] for c in more}
        top_sea_ids = {x["id"] for x in seas[:5]}

        def typ(d):
            fs = feature_sets(d)
            return len(fs & key_feats) * 2 + len(set(d["seas"]) & top_sea_ids)

        reps = [d["slug"] for d in sorted(mem, key=lambda d: (-typ(d), d["order"]))][:6]
        # 白話摘要
        lines = []
        if more:
            x = more[0]
            lines.append(f"和{comp_label} {nc} 道比，{k}明顯較常用{feat_phrase(ctx, x['id'])}：{n} 道裡有 {x['a']} 道（{cn_ratio(x['a'], n)}），{have_phrase(comp_label, x['b'], nc)}。")
            if len(more) > 1:
                lines.append("其他也較常見：" + "、".join(f"{c['name']}（{c['a']}/{n}）" for c in more[1:4]) + "。")
        else:
            lines.append(f"和{comp_label} {nc} 道比，在這批食譜裡還沒看出哪一味食材或做法特別突出。")
        if less:
            x = less[0]
            lines.append(f"較少用{feat_phrase(ctx, x['id'])}：{n} 道裡 {x['a']} 道，{comp_label}{cn_ratio(x['b'], nc)}。")
        spc = st["spice"]
        if spc["any"]:
            lines.append(f"把可加可不加的也算進去，辣的有 {spc['any']}/{n} 道；只算一定要放的是 {spc['req']} 道。")
        if n < 20:
            lines.append(f"只有 {n} 道，這些傾向僅供參考。")
        out[k] = {"key": k, "n": n, "comp_label": comp_label, "comp_n": nc,
                  "more": more, "less": less, "tech": tech, "seas": seas, "steps": steps,
                  "time": {"median_total": st["time"]["median_total"], "comp_median_total": sc["time"]["median_total"]},
                  "spice": spc, "reps": reps, "all": [d["slug"] for d in sorted(mem, key=lambda d: d["order"])], "summary": lines}
    return out


# ───────────────────────── F14 調味料覆蓋 ─────────────────────────
def f14_variant(D, drop_aromatics):
    need = {d["slug"]: {x for x, t in d["f14"] if not (drop_aromatics and t == "辛香料")} for d in D}
    cuis = {d["slug"]: (d["key12"] or d["grp"]) for d in D}
    order = {d["slug"]: d["order"] for d in D}

    def can(have):
        return {s for s, nd in need.items() if nd <= have}

    have = set(F14_START)
    base = can(have)
    rows = [{"n": 0, "id": None, "cum": len(base), "new": 0, "new_slugs": sorted(base, key=order.get)}]
    seen_c = {cuis[s] for s in base}
    made = set(base)
    for step in range(1, F14_MAX_STEPS + 1):
        cands = set()
        for s, nd in need.items():
            if s not in made:
                cands |= nd - have
        best = None
        for c in sorted(cands):
            new = {s for s, nd in need.items() if s not in made and nd <= have | {c}}
            nc = {cuis[s] for s in new} - seen_c
            k = (len(new), len(nc), len({cuis[s] for s in new}))
            if best is None or k > best[0]:
                best = (k, c, new)
        if best is None or not best[2]:
            break
        _, c, new = best
        have.add(c)
        made |= new
        seen_c |= {cuis[s] for s in new}
        rows.append({"n": step, "id": c, "cum": len(made), "new": len(new), "new_slugs": sorted(new, key=order.get), "have": set(have)})
    g = [r["new"] for r in rows[1:]]
    av = [sum(g[i:i + KNEE_WINDOW]) / KNEE_WINDOW for i in range(len(g) - KNEE_WINDOW + 1)]
    knee = None
    if av:
        pk = max(range(len(av)), key=lambda i: av[i])
        for i in range(pk, len(av)):
            if av[i] < KNEE_FRAC * av[pk]:
                knee = i
                break

    def one_short(hv, k=6):
        res = collections.defaultdict(list)
        for s, nd in need.items():
            miss = nd - hv
            if len(miss) == 1:
                res[next(iter(miss))].append(s)
        return sorted(res.items(), key=lambda kv: (-len(kv[1]), kv[0]))[:k]

    common_ok = can(set(F14_COMMON))
    knee_have = rows[knee]["have"] if knee else set(F14_START)
    return rows, knee, common_ok, {"start": one_short(set(F14_START)), "knee": one_short(knee_have), "common": one_short(set(F14_COMMON))}


def build_f14(ctx, D):
    N = len(D)
    out = {"total": N, "start": F14_START_NAMES, "common": F14_COMMON_NAMES, "variants": {}}
    order = {d["slug"]: d["order"] for d in D}
    for key, drop, label in (("with", False, "含蔥薑蒜辣椒"), ("no", True, "家裡本來就有蔥薑蒜辣椒")):
        rows, knee, cok, os_ = f14_variant(D, drop)
        steps = [{"n": r["n"], "name": ctx.zh(r["id"]) if r["id"] else "起點", "cum": r["cum"], "new": r["new"],
                  "pct": pct(r["cum"], N), "slugs": r["new_slugs"]} for r in rows]
        out["variants"][key] = {
            "label": label, "start_cum": rows[0]["cum"], "knee_step": knee, "knee_cum": rows[knee]["cum"] if knee else None,
            "knee_items": len(F14_START) + (knee or 0), "common_cum": len(cok), "common_slugs": sorted(cok, key=order.get),
            "steps": steps,
            "one_short": {t: [{"name": ctx.zh(c), "count": len(ss), "slugs": sorted(ss, key=order.get)} for c, ss in v] for t, v in os_.items()},
        }
    return out


# ───────────────────────── F13 相近群組與常見組合 ─────────────────────────
def build_f13(ctx, D):
    cells = collections.defaultdict(list)
    for d in D:
        cells[(d["main"], d["main_class"])].append(d)
    methods = [m for m in METHODS + [OTHER_METHOD] if any(k[0] == m for k in cells)]
    classes = [c for c in MAIN_CLASS_ORDER + ["其他"] if any(k[1] == c for k in cells)]
    mt = collections.Counter(d["main"] for d in D)
    ct = collections.Counter(d["main_class"] for d in D)
    matrix = []
    for m in methods:
        for c in classes:
            mem = sorted(cells.get((m, c), []), key=lambda d: d["order"])
            matrix.append({"method": m, "cls": c, "count": len(mem), "slugs": [d["slug"] for d in mem],
                           "gap": (not mem) and mt[m] >= 5 and ct[c] >= 5 and m != OTHER_METHOD and c != "其他"})
    groups = []
    for (m, c), mem in cells.items():
        if len(mem) < F13_GROUP_MIN or m == OTHER_METHOD:
            continue
        sc = collections.Counter(s for d in mem for s in d["seas"])
        common = [s for s, k in sorted(sc.items(), key=lambda kv: (-kv[1], kv[0])) if k / len(mem) >= 0.4][:5]
        cset = set(common)

        def jac(a, b):
            u = a["ings"] | b["ings"]
            return len(a["ings"] & b["ings"]) / len(u) if u else 0.0

        pairs = sorted(((jac(a, b), a["slug"], b["slug"]) for a, b in itertools.combinations(mem, 2)), key=lambda t: (-t[0], t[1], t[2]))[:3]
        ordered = sorted(mem, key=lambda d: (-len(set(d["seas"]) & cset), d["order"]))
        groups.append({"id": f"{m}|{c}", "method": m, "cls": c, "label": f"{'其他主料' if c == '其他' else c}・{m}", "size": len(mem),
                       "common_seas": [ctx.zh(s) for s in common], "slugs": [d["slug"] for d in ordered],
                       "pairs": [{"a": a, "b": b, "score": round(s * 100)} for s, a, b in pairs]})
    groups.sort(key=lambda g: (-g["size"], g["label"]))
    # 常見調味組合（兩兩同時出現）：中式、歐美分開算，各取最常見的幾組
    N = len(D)

    def combos_of(mem, k_top=6):
        n = len(mem)
        sc = collections.Counter(s for d in mem for s in d["seas"])
        pairc = collections.Counter()
        for d in mem:
            for a, b in itertools.combinations(sorted(d["seas"]), 2):
                pairc[(a, b)] += 1
        res = []
        min_k = max(5, min(COMBO_MIN, round(n * 0.08)))
        for (a, b), k in pairc.items():
            if k < min_k:
                continue
            lf = k * n / (sc[a] * sc[b])
            if lf < 1.2:
                continue
            sl = [d["slug"] for d in sorted(mem, key=lambda d: d["order"]) if a in d["seas"] and b in d["seas"]]
            res.append({"items": [ctx.zh(a), ctx.zh(b)], "count": k, "n": n, "pct": pct(k, n), "lift": round(lf, 1), "slugs": sl})
        res.sort(key=lambda x: (-x["count"], -x["lift"], x["items"]))
        return res[:k_top]

    combos = []
    for fam, lab in (("中式", "中式"), ("歐美經典", "西式／異國料理")):
        mem = [d for d in D if d["family"] == fam]
        for c in combos_of(mem):
            combos.append(dict(c, where=lab))
    seqs = collections.Counter(t for d in D for t in d["trans"])
    seq_list = []
    for t, k in sorted(seqs.items(), key=lambda kv: (-kv[1], kv[0]))[:8]:
        sl = [d["slug"] for d in sorted(D, key=lambda d: d["order"]) if t in d["trans"]]
        seq_list.append({"name": t.replace("→", " → "), "count": k, "pct": pct(k, N), "slugs": sl})
    return {"methods": methods, "classes": classes, "matrix": matrix, "groups": groups,
            "combos": combos, "seqs": seq_list, "n": N,
            "gaps": [{"method": x["method"], "cls": x["cls"]} for x in sorted((x for x in matrix if x["gap"]), key=lambda x: -(mt[x["method"]] * ct[x["cls"]]))]}


# ───────────────────────── 中西對比 ─────────────────────────
def build_cnwest(ctx, D):
    cn = [d for d in D if d["family"] == "中式"]
    west = [d for d in D if d["family"] == "歐美經典"]
    cs = contrast(ctx, cn, west, min_total=8, p_max=P_STRONG, key=lambda d: d["ings"])
    more_cn = sorted([c for c in cs if c["lift"] > 1], key=lambda c: (-c["lift"], c["id"]))[:10]
    more_w = sorted([c for c in cs if c["lift"] < 1], key=lambda c: (c["lift"], c["id"]))[:10]

    def pairs(mem):
        pc = collections.Counter()
        for d in mem:
            for a, b in itertools.combinations(sorted(d["seas"]), 2):
                pc[(a, b)] += 1
        top = sorted(pc.items(), key=lambda kv: (-kv[1], kv[0]))[:3]
        return [{"items": [ctx.zh(a), ctx.zh(b)], "count": k, "pct": pct(k, len(mem))} for (a, b), k in top]

    return {"a": "中式全體", "b": "西式／異國料理", "na": len(cn), "nb": len(west), "more_a": more_cn, "more_b": more_w,
            "pairs_a": pairs(cn), "pairs_b": pairs(west)}


# ───────────────────────── 結論 ─────────────────────────
def build_overview(ctx, D, stats_by, cnwest, heat, f14, f13, acc):
    N = len(D)
    fam = collections.Counter(d["family"] for d in D)
    g12 = [{"key": k, "n": stats_by[k]["n"]} for k in GROUP12 if k in stats_by]
    cnn, wn = fam.get("中式", 0), fam.get("歐美經典", 0)
    sc, sw = stats_by.get("中式全體"), stats_by.get("西式／異國料理")
    var_path = ctx.root / "vocab" / "variants.yaml"
    var_doc = yaml.safe_load(var_path.read_text(encoding="utf-8")) if var_path.exists() else {}
    var_list = (var_doc or {}).get("variants") or []
    n_merged = sum(1 for v in var_list if v.get("status") == "merged_variant")
    n_dessert = sum(1 for v in var_list if v.get("status") == "archived_dessert")
    n_draft = sum(1 for v in var_list if v.get("status") == "unverified_draft")
    local_n = stats_by.get("中式地方菜", {}).get("n", 0)
    findings = []
    findings.append({"id": "total", "title": f"目前分析 {N} 道代表菜（另有 {n_merged} 道變化形不重複計入）",
                     "text": f"中式 {cnn} 道（八大菜系各 {min(stats_by[k]['n'] for k in EIGHT)} 到 {max(stats_by[k]['n'] for k in EIGHT)} 道、台灣家常 {stats_by.get('台灣家常', {}).get('n', 0)} 道、中式地方菜 {local_n} 道）、"
                             f"歐美 {wn} 道、日本 {fam.get('日本', 0)} 道、韓國 {fam.get('韓國', 0)} 道。"
                             f"高度重複的 {n_merged} 道變化形歸併至代表菜頁底「也可以這樣做」，可搜尋直達但不列入統計，避免菜系與食材比例失真。",
                     "href": "#an-mod-compare"})
    if cnwest["more_a"] and cnwest["more_b"]:
        a1, b1 = cnwest["more_a"][0], cnwest["more_b"][0]
        findings.append({"id": "cnwest", "title": f"中式和西方分得開（只看食材就能猜對 {acc['cnwest']}%）",
                         "text": f"最明顯的差別：{a1['name']} 中式 {a1['a']}/{a1['na']} 道對西方 {a1['b']}/{a1['nb']} 道；"
                                 f"{b1['name']} 中式 {b1['a']}/{b1['na']} 道對西方 {b1['b']}/{b1['nb']} 道。",
                         "href": "#an-mod-compare"})
    if sc and sw:
        tw = {x["name"]: x for x in sc["tools"]}
        tww = {x["name"]: x for x in sw["tools"]}
        findings.append({"id": "method", "title": "做法和鍋具也不一樣",
                         "text": f"用炒鍋的菜：中式 {tw['炒鍋']['pct']:.0f}%、西方 {tww['炒鍋']['pct']:.0f}%；用平底鍋：中式 {tw['平底鍋']['pct']:.0f}%、西方 {tww['平底鍋']['pct']:.0f}%。"
                                 f"總時間中位數 {sc['time']['median_total']:g} 分對 {sw['time']['median_total']:g} 分。",
                         "href": "#an-mod-compare"})
    m1 = heat["most"][0]
    l1 = heat["least"][0]
    findings.append({"id": "eight", "title": f"八大菜系之間分不太開（猜對 {acc['eight']}%，隨便猜是 12.5%）",
                     "text": f"最相近的是{m1['a']}和{m1['b']}（相似度 {m1['score']}），差最多的是{l1['a']}和{l1['b']}（{l1['score']}）；"
                             f"八大兩兩相似度都在 {heat['score_min']} 到 {heat['score_max']} 之間。",
                     "href": "#an-mod-heatmap"})
    vw, vn = f14["variants"]["with"], f14["variants"]["no"]
    if vw["knee_step"] and vn["knee_step"]:
        findings.append({"id": "f14", "title": f"備 {vn['knee_items']} 種調味料就能做 {vn['knee_cum']} 道",
                         "text": f"蔥薑蒜辣椒家裡本來就有的話，從鹽、糖、油、醬油開始依序補到{vn['steps'][vn['knee_step']]['name']}，能做 {vn['knee_cum']} 道；"
                                 f"蔥薑蒜辣椒也要另外備的話，補到{vw['steps'][vw['knee_step']]['name']}共 {vw['knee_items']} 種，能做 {vw['knee_cum']} 道。",
                         "href": "#an-mod-f14"})
    if f13["groups"]:
        g = f13["groups"][0]
        findings.append({"id": "f13", "title": f"最大的一群相近菜：{g['label']}（{g['size']} 道）",
                         "text": f"做法相同、主料同類的菜共分成 {len(f13['groups'])} 群；同一群的菜換著做，口感和流程最接近。"
                                 + (f"還沒有菜的組合例如：{'、'.join(x['cls'] + '×' + x['method'] for x in f13['gaps'][:3])}。" if f13["gaps"] else ""),
                         "href": "#an-mod-f13"})
    return {
        "total": N,
        "family": [{"name": k, "n": v} for k, v in sorted(fam.items(), key=lambda kv: (-kv[1], kv[0]))],
        "groups12": g12,
        "variants": {
            "canonical": N,
            "merged": n_merged,
            "archived_dessert": n_dessert,
            "unverified_draft": n_draft,
        },
        "accuracy": acc,
        "findings": findings,
    }


# ───────────────────────── 入口 ─────────────────────────
def build_analytics(ctx: Ctx, dishes, order_idx) -> dict:
    D = []
    for m in dishes:
        f = dish_features(ctx, m)
        f["order"] = order_idx[m["slug"]]
        D.append(f)
    by12 = collections.defaultdict(list)
    for d in D:
        if d["key12"]:
            by12[d["key12"]].append(d)
    defs = group_defs(D)
    stats_by = {gid: group_stats(ctx, mem) for gid, _, mem in defs}
    groups = {"order": [gid for gid, _, _ in defs], "labels": {gid: lab for gid, lab, _ in defs}, "stats": stats_by}
    cnwest = build_cnwest(ctx, D)
    heat = build_heatmap(ctx, by12)
    profiles = build_profiles(ctx, D, by12, stats_by)
    f14 = build_f14(ctx, D)
    f13 = build_f13(ctx, D)
    cw = [d for d in D if d["family"] in ("中式", "歐美經典")]
    e8 = [d for d in D if d["key12"] in EIGHT]
    acc = {"cnwest": loo_accuracy(cw, lambda d: d["family"], lambda d: d["ings"]),
           "eight": loo_accuracy(e8, lambda d: d["key12"], lambda d: d["ings"]),
           "n_cnwest": len(cw), "n_eight": len(e8)}
    overview = build_overview(ctx, D, stats_by, cnwest, heat, f14, f13, acc)
    dishes_idx = {d["slug"]: [d["name"], d["key12"] or d["sub"] or d["grp"]] for d in D}
    return {"overview": overview, "groups": groups, "cnwest": cnwest, "heatmap": heat,
            "profiles": profiles, "f14": f14, "f13": f13, "dishes": dishes_idx}
