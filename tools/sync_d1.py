#!/usr/bin/env python3
"""振達廚房 Plan A：Git YAML → Cloudflare D1 (SQLite) 增量同步工具。

特色：
  1. 直接重用 site/build_site.py、site/shopping.py、site/fridge.py、site/weekly.py 的邏輯，
     確保動態網站與靜態站規則、文案、換算、流程圖 100% 一致。
  2. 只寫入內容與分析表（recipes、dim_*、recipe_*、app_blobs、analytics_snapshots、sync_meta），
     絕不覆蓋或刪除任何使用者／家庭動態資料表（users、meal_plans、shopping_state、cook_logs 等）。
  3. 支援雜湊增量同步（預設；--full 才全量），省下 Cloudflare D1 免費版每日 10 萬列寫入額度：
     - 食譜：content_hash 沒變就不寫；買菜／冰箱／一週菜單 JSON 一律用穩定食材代號（ing/xxx）與名稱鍵，
       詞表新增一個食材時只有用到它的菜會重寫（2026-12-12 修正：先前用排序位置編號，新增一個食材 386 道全變）。
     - 維度表（dim_*、recipe_variants）：逐列雜湊差異更新，只寫新增／變更的列、只刪消失的列。
     - 每次印出 SQL 寫入語句數與維度表逐表寫入列數；套用本地 SQLite 時另印實際寫入列數。
  4. 每次同步都用 tools/d1_analytics.py 從全部上架食譜重算「菜系分析」快照（中西對比、八大相似度、
     12 菜系剖面、調味料覆蓋率、相近菜群組），有變動才寫進 analytics_snapshots，頁面載入只讀快照。

用法：
  python3 tools/sync_d1.py --out-dir app/.sync-cache/sql --full
  python3 tools/sync_d1.py --sqlite-db app/.sync-cache/local.sqlite --full
  python3 tools/sync_d1.py --d1-remote --incremental
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import sqlite3
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
SITE_DIR = ROOT / "site"
APP_DIR = ROOT / "app"
sys.path.insert(0, str(SITE_DIR))
sys.path.insert(0, str(ROOT / "tools"))

import build_site as BS  # noqa: E402
import d1_analytics as AN  # noqa: E402
import fridge as FR  # noqa: E402
import shopping as SH  # noqa: E402
import taxonomy as TX  # noqa: E402
import weekly as WK  # noqa: E402
import recipe_detail_data as RD  # noqa: E402


def now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def git_sha() -> str:
    try:
        return subprocess.check_output(
            ["git", "rev-parse", "--short", "HEAD"], cwd=ROOT, text=True, stderr=subprocess.DEVNULL
        ).strip()
    except Exception:
        return "local"


def sql_val(v) -> str:
    if v is None:
        return "NULL"
    if isinstance(v, bool):
        return "1" if v else "0"
    if isinstance(v, (int, float)):
        return str(v)
    s = str(v).replace("'", "''")
    return f"'{s}'"


def sha256_obj(obj) -> str:
    raw = json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:24]


# 驗證用：設 ZD_DETAIL_DUMP=檔案路徑 時，順便輸出 recipe_page() 舊版 HTML 供 tools/check_detail_render 逐字比對
import os as _os  # noqa: E402
DETAIL_DUMP: list | None = [] if _os.environ.get("ZD_DETAIL_DUMP") else None


def rewrite_detail_html(full_html: str) -> str:
    """從 build_site.recipe_page() 抽出 <main>...</main> 內容並轉成動態路由路徑。"""
    m = re.search(r"<main\b[^>]*>(.*)</main>", full_html, re.S)
    body = m.group(1).strip() if m else full_html
    # 路徑正規化：../assets/ -> /assets/、../conversions.html -> /conversions、recipes/xxx.html -> /recipes/xxx
    body = body.replace('src="../assets/', 'src="/assets/')
    body = body.replace('href="../assets/', 'href="/assets/')
    body = body.replace('href="../conversions.html"', 'href="/conversions"')
    body = body.replace('href="../seasonings.html"', 'href="/seasonings"')
    body = body.replace('href="../index.html"', 'href="/"')
    body = re.sub(r'href="(?:\.\./)?recipes/([A-Za-z0-9_-]+)\.html"', r'href="/recipes/\1"', body)
    return body


def resolve_cuisine_family(m: dict, plan: dict, cuisines_by_id: dict) -> str:
    west = set(plan.get("west_cuisines") or [])
    cuis = [
        c["id"]
        for c in (m["r"].get("cuisine") or [])
        if isinstance(c, dict) and str(c.get("id", "")).startswith("cuisine/")
    ]
    cid = cuis[0] if cuis else None
    if not cid:
        return "中式"
    cur = cid
    seen = set()
    while cur and cur not in seen:
        seen.add(cur)
        entry = cuisines_by_id.get(cur) or {}
        if cur in west or entry.get("group") == "西菜":
            return "歐美經典"
        if cur.startswith("cuisine/japanese"):
            return "日本"
        if cur.startswith("cuisine/korean"):
            return "韓國"
        cur = entry.get("broader")
    return "中式"


def build_all_weekly_rows(dishes, plan, rules, waits):
    """為每一道上架菜建立完整排菜中繼資料（包含辣度／廚具標記，讓家庭設定面板可動態覆蓋規則）。"""
    V = FR.Vocab()
    fams: dict[str, int] = {}
    rows: dict[str, dict] = {}
    fav_default = set(rules.get("favorites") or [])
    eqmap = rules["equipment_class"]
    att = [WK.EQ.index(x) for x in rules["attended_equipment"]]
    forbidden_terms = rules["forbidden_name_terms"]

    for m in dishes:
        fk = WK.main_families(m, V, BS._concepts)
        for k in fk:
            fams.setdefault(k, len(fams))
        t = WK.total_min_of(m)
        if t is None:
            continue
        pf = WK.profile(m, rules, waits)
        soup = WK.is_soup(m, rules)
        staple = any(term in m["name"] for term in rules["staple_name_terms"])
        sp_mode = WK.spice_mode(m)
        heat_hits = WK.heat_hits(m, V, rules, BS._concepts)
        sp_nature = WK.spicy_by_nature(m, V, rules, BS._concepts)
        text = m["name"] + "".join((i.get("label") or "") for i in m["flat"]["ings"])
        is_forbidden = any(term in text for term in forbidden_terms)

        used_tools = set()
        used_eq = set()
        for a in m["flat"]["actions"]:
            tl = a.get("tool")
            for x in (tl if isinstance(tl, list) else [tl]):
                if x:
                    used_tools.add(x)
                    if x in eqmap:
                        used_eq.add(eqmap[x])
        allowed_set = set(rules["allowed_tools"])
        disallowed_tools = sorted(used_tools - allowed_set)

        heat = sum(x for _, x in pf["g"])
        sv = (m["r"].get("servings") or {}).get("value")
        rows[m["slug"]] = {
            "s": m["slug"],
            "n": m["name"],
            "t": t,
            "f": list(fk),  # 主料家族用名稱當穩定鍵（不用出現順序編號，新增食材不牽動其他菜）
            "r": BS.region_label(m, plan),
            "fav": 1 if m["slug"] in fav_default else 0,
            "k": "s" if soup else "d",
            "p": pf["p"],
            "g": pf["g"],
            "st": 1 if (staple and not soup) else 0,
            "wb": pf["wb"],
            "wa": pf["wa"],
            "wbl": pf["wbl"],
            "wal": pf["wal"],
            "sv": (int(sv) if sv and float(sv) == int(sv) else sv) if sv else None,
            "q": 1 if (soup and (any(e == 3 for e, _ in pf["g"]) or heat <= rules["soup_quick_heat_min"])) else 0,
            "h": pf["p"] + sum(x for e, x in pf["g"] if e in att),
            "rc": 1 if (soup and any(e == 3 for e, _ in pf["g"])) else 0,
            "ec": 1 if (soup and pf["g"] and all(e == 3 for e, _ in pf["g"])) else 0,
            # 動態規則覆蓋用欄位
            "sp": sp_mode,
            "sh": 1 if heat_hits else 0,
            "sn": 1 if sp_nature else 0,
            "fb": 1 if is_forbidden else 0,
            "dt": disallowed_tools,
            "eq": sorted(used_eq),
            "th": (BS.dish_photo(m["slug"]) or {}).get("thumb", ""),
            "cm": BS.card_meta(m),
            "tag": m["tag"],
        }

    fam_list = [k for k, _ in sorted(fams.items(), key=lambda kv: kv[1])]
    return rows, fam_list


def collect_dataset() -> dict:
    """讀取全站 YAML 並整理成準備寫入 D1 的結構化資料集。"""
    order_pref = yaml.safe_load((SITE_DIR / "order.yaml").read_text(encoding="utf-8")) or []
    plan = yaml.safe_load((SITE_DIR / "plan.yaml").read_text(encoding="utf-8")) or {}
    al = BS.load_aliases()
    weeklies = BS.load_weekly()

    # 載入詞表原檔做維度表
    ing_vocab = yaml.safe_load((ROOT / "vocab" / "ingredients.yaml").read_text(encoding="utf-8")) or {}
    tech_vocab = yaml.safe_load((ROOT / "vocab" / "techniques.yaml").read_text(encoding="utf-8")) or {}
    cuis_vocab = yaml.safe_load((ROOT / "vocab" / "cuisines.yaml").read_text(encoding="utf-8")) or {}
    ing_meta = yaml.safe_load((ROOT / "vocab" / "ingredient_meta.yaml").read_text(encoding="utf-8")) or {}
    meta_by_c = {i["concept"]: i for i in ing_meta.get("items") or []}
    cat_mode = {c["name"]: c["list_mode"] for c in ing_meta.get("categories") or []}

    ing_by_id = {c["id"]: c for c in ing_vocab.get("concepts") or []}
    trad_concepts = (cuis_vocab.get("tradition") or {}).get("concepts") or []
    reg_concepts = (cuis_vocab.get("region") or {}).get("concepts") or []
    cuis_by_id = {c["id"]: c for c in trad_concepts + reg_concepts}

    def canon_ing(cid: str | None) -> str | None:
        if not cid:
            return None
        cur, seen = cid, set()
        while cur and cur not in seen:
            seen.add(cur)
            nxt = (ing_by_id.get(cur) or {}).get("alias_of")
            if not nxt or nxt == cur:
                return cur
            cur = nxt
        return cid

    # 建置所有上架食譜模型（與 build_site.py 完全一致）
    paths = [p for p in sorted((ROOT / "recipes").glob("*.yaml")) if p.name.split(".")[0] in order_pref]
    models = [BS.build_model(p) for p in paths]
    models.sort(key=lambda m: (order_pref.index(m["slug"]) if m["slug"] in order_pref else 9999, m["slug"]))
    dishes = [m for m in models if (m["r"].get("kind") or "dish") == "dish"]
    by_slug = {m["slug"]: m for m in dishes}

    # 填入 ALSO_LIKE_MODELS 讓 recipe_page() 正確輸出「你可能也想做」
    BS.ALSO_LIKE_MODELS.clear()
    BS.ALSO_LIKE_MODELS.update(by_slug)
    BS.ALSO_LIKE_PLAN.clear()
    BS.ALSO_LIKE_PLAN.update(plan)
    if weeklies:
        BS.WEEKLY_HREF = "new.html"

    # 重用現有模組算出買菜清單、冰箱找菜、一週菜單資料
    shop_data = SH.build_shopping_data(
        dishes, BS.VZH, BS.unit_word, lambda m: BS.search_record(m, al), lambda m: BS.region_label(m, plan)
    )
    shop_by_slug = {d["s"]: d for d in shop_data["dishes"]}

    fridge_data = FR.build_fridge_data(
        dishes, BS.VZH, BS.VALT, BS._concepts, lambda m: BS.region_label(m, plan), BS.card_meta, BS.s2t
    )
    fridge_by_slug = {d["s"]: d for d in fridge_data["dishes"]}

    rules = WK.load_rules()
    waits = WK.load_waits()
    weekly_rows, weekly_fams = build_all_weekly_rows(dishes, plan, rules, waits)

    tx_store = TX.get_store(ROOT)
    # 統計 facets 結構
    BS.GRP_SUBS.clear()
    BS.CUIS_N.clear()
    BS.CUIS_WEST.clear()
    facets_by_slug = {}
    for m in dishes:
        facets_by_slug[m["slug"]] = BS.dish_facets(m, plan)

    facet_groups = []
    for key, label in BS.FACET_GROUPS:
        if key == "grp":
            local_present = [c for c in BS.LOCAL_SUBS if BS.GRP_SUBS.get(BS.GRP_LOCAL, {}).get(c)]
            subs = {
                BS.GRP_EIGHT: BS.EIGHT,
                BS.GRP_LOCAL: local_present,
                BS.GRP_WEST: sorted(
                    BS.GRP_SUBS.get(BS.GRP_WEST, {}), key=lambda c: (-BS.GRP_SUBS[BS.GRP_WEST][c], c)
                ),
            }
            facet_groups.append(
                {
                    "key": key,
                    "label": label,
                    "top": [
                        {"value": g, "label": g, "count": sum(1 for fc in facets_by_slug.values() if g in fc[key])}
                        for g in BS.GRP_TOP
                    ],
                    "subs": {
                        g: [
                            {
                                "value": f"{g}/{c}",
                                "label": c,
                                "count": sum(1 for fc in facets_by_slug.values() if f"{g}/{c}" in fc[key]),
                            }
                            for c in subs[g]
                        ]
                        for g in (BS.GRP_EIGHT, BS.GRP_LOCAL, BS.GRP_WEST)
                        if subs[g]
                    },
                }
            )
        else:
            vals = BS.facet_order(key, {v for fc in facets_by_slug.values() for v in fc[key]})
            facet_groups.append(
                {
                    "key": key,
                    "label": label,
                    "options": [
                        {"value": v, "label": v, "count": sum(1 for fc in facets_by_slug.values() if v in fc[key])}
                        for v in vals
                    ],
                }
            )

    ts = now_iso()
    recipes_out = []

    for idx, m in enumerate(dishes):
        slug = m["slug"]
        fc = facets_by_slug[slug]
        rec = BS.search_record(m, al)
        g_name, g_sub = BS.region_parts(m, plan)
        photo = BS.dish_photo(slug)
        ov = m["ov"]
        r = m["r"]
        card_text = (
            BS.pub_ok(ov.get("card"), m["rid"] + " card")
            or BS.pub_ok(m["clean"](r.get("summary") or ""), m["rid"] + " summary")
            or ""
        )
        intro = (
            BS.pub_ok(ov.get("intro"), m["rid"] + " intro")
            or BS.pub_ok(m["clean"](r.get("summary") or ""), m["rid"] + " summary")
            or ""
        )
        variant = BS.pub_ok(ov.get("variant"), m["rid"] + " variant") or (
            BS.pub_ok(m["clean"](r.get("variant")), m["rid"] + " variant") if r.get("variant") else ""
        )
        sv = (r.get("servings") or {}).get("value")
        spm = (ov.get("spice") or {}).get("mode", "none")

        # 併入此代表菜的變化形（供動態站搜尋直達代表菜頁底「也可以這樣做」，嚴格不獨立建菜、不污染分析）
        merged_vars = tx_store.variants_by_canonical.get(slug, [])
        if merged_vars:
            rec["v"] = [{"s": v["slug"], "n": v["name"], "d": v.get("diff_note") or ""} for v in merged_vars]
            var_tokens = []
            for v in merged_vars:
                vn = v["name"]
                var_tokens.append(vn)
                vz = BS._t2s(vn)
                if vz != vn:
                    var_tokens.append(vz)
                vpy = BS.to_py(vn)
                if vpy:
                    var_tokens.append(vpy)
                    var_tokens.append(vpy.replace(" ", ""))
        else:
            var_tokens = []

        # 組合可快速 SQL LIKE 搜尋的文字欄（繁體、簡體、別名、大陸別名、變化形、食材、食材別名、拼音）
        blob_tokens = (
            [rec["n"]]
            + rec.get("a", [])
            + rec.get("ax", [])
            + rec.get("z", [])
            + var_tokens
            + rec.get("i", [])
            + rec.get("ia", [])
            + rec.get("mi", [])
            + rec.get("p", [])
            + rec.get("pi", [])
        )
        search_blob = " ".join(dict.fromkeys(str(x).lower() for x in blob_tokens if x))

        # Taxonomy v2 結構化屬性（菜型、核心做法、家庭改法、風味輪廓、三段時間、變化形數量）
        tb = tx_store.time_breakdown(m, waits, rules, WK.profile)
        norm_tax = {
            "course": (fc.get("course") or ["主菜"])[0],
            "primary_method": tx_store.primary_method(m, BS.tech_group, BS.VFACET),
            "adapted_from": tx_store.adapted_from(slug, m["name"], set(fc.get("tech") or [])),
            "flavor_tags_json": json.dumps(fc.get("flavor") or ["清鮮原味"], ensure_ascii=False, separators=(",", ":")),
            "collection_tags_json": json.dumps(fc.get("col") or [], ensure_ascii=False, separators=(",", ":")),
            "active_prep_min": tb["active_prep_min"],
            "active_cook_min": tb["active_cook_min"],
            "passive_wait_min": tb["passive_wait_min"],
            "hands_on_min": tb["hands_on_min"],
            "variant_count": len(merged_vars),
        }

        # 抽出食譜步驟計時中繼資料
        steps_meta = []
        for a in m["order"]:
            aid = a["id"]
            step_no = m["num"][aid]
            du = (a.get("params") or {}).get("duration") or {}
            min_s = du.get("min_s")
            max_s = du.get("max_s")
            if min_s is not None or max_s is not None:
                steps_meta.append(
                    {
                        "step": step_no,
                        "actionId": aid,
                        "title": BS.step_title(a, m),
                        "min_s": min_s,
                        "max_s": max_s,
                        "raw": du.get("raw") or BS.fmt_dur(du) or "",
                    }
                )

        # 你可能也想做清單
        also_like = []
        for al_item in (BS.ALSO_LIKE.get(slug) or {}).get("recs") or []:
            rm = by_slug.get(al_item["slug"])
            if not rm or rm["slug"] == slug:
                continue
            also_like.append(
                {
                    "slug": rm["slug"],
                    "name": rm["name"],
                    "region": BS.region_label(rm, plan),
                    "meta": BS.card_meta(rm),
                    "tag": rm["tag"],
                    "thumb": (BS.dish_photo(rm["slug"]) or {}).get("thumb", ""),
                }
            )

        # 單道菜頁純結構化資料（不含 HTML／CSS class）；頁面由 Worker 的 app/src/lib/recipe_detail.ts 即時渲染，
        # 改版面只動 Worker，這裡的 JSON 與 content_hash 不變 → D1 零寫入
        detail_obj = RD.detail_data(m, by_slug, plan)
        detail_json = json.dumps(detail_obj, ensure_ascii=False, separators=(",", ":"))
        if DETAIL_DUMP is not None:
            DETAIL_DUMP.append({"slug": slug, "json": detail_json, "html": rewrite_detail_html(BS.recipe_page(m))})

        # 正規化食材與步驟（供動態菜系分析與 SQL 查詢）
        norm_ings = []
        for ing in m["flat"]["ings"]:
            cs = BS._concepts(ing)
            primary_c = cs[0] if cs else None
            q = ing.get("qty") or {}
            val = q.get("value")
            if isinstance(val, bool) or not isinstance(val, (int, float)):
                val = None
            norm_ings.append(
                {
                    "concept_id": primary_c,
                    "concept_canonical": canon_ing(primary_c),
                    "label": BS.s2t(ing.get("label") or ""),
                    "role": ing.get("role") or "",
                    "optional": 1 if ing.get("optional") else 0,
                    "qty_value": val,
                    "qty_unit": q.get("unit"),
                    "qty_qualitative": q.get("qualitative"),
                }
            )

        norm_steps = []
        for seq_i, a in enumerate(m["order"], start=1):
            tid = a.get("technique")
            tg = BS.tech_group(tid) if tid and (BS.VFACET.get(tid) or {}).get("phase") in ("cook", "finish") else None
            p = a.get("params") or {}
            du = p.get("duration") or {}
            tl = a.get("tool")
            tool_id = tl[0] if isinstance(tl, list) and tl else (tl if isinstance(tl, str) else None)
            norm_steps.append(
                {
                    "action_id": a["id"],
                    "seq": seq_i,
                    "technique_id": tid,
                    "tech_group": tg,
                    "tool_id": tool_id,
                    "heat_level": (p.get("heat") or {}).get("level"),
                    "duration_min_s": du.get("min_s"),
                    "duration_max_s": du.get("max_s"),
                }
            )

        norm_cuis = []
        for c in r.get("cuisine") or []:
            if isinstance(c, dict) and c.get("id"):
                norm_cuis.append(
                    {
                        "cuisine_id": c["id"],
                        "is_primary": 1 if c.get("claim") == "primary" else 0,
                    }
                )

        row_core = {
            "slug": slug,
            "recipe_id": m["rid"],
            "name": m["name"],
            "variant": variant or "",
            "summary": BS.pub_ok(m["clean"](r.get("summary") or ""), m["rid"] + " summary") or "",
            "card_text": card_text,
            "intro": intro,
            "region_label": BS.region_label(m, plan),
            "region_group": g_name,
            "region_sub": g_sub or "",
            "cuisine_family": resolve_cuisine_family(m, plan, cuis_by_id),
            "time_tag": m["tag"],
            "total_min": BS.total_min(m),
            "servings": float(sv) if sv is not None else None,
            "servings_text": BS.servings_text(m),
            "spice_mode": spm,
            "card_meta": BS.card_meta(m),
            "has_photo": 1 if photo else 0,
            "thumb_file": photo["thumb"] if photo else "",
            "photo_file": photo["full"] if photo else "",
            "order_idx": idx,
            "is_published": 1,
            "is_dish": 1,
            "facets_json": json.dumps(fc, ensure_ascii=False, separators=(",", ":")),
            "search_json": json.dumps(rec, ensure_ascii=False, separators=(",", ":")),
            "search_blob": search_blob,
            "shopping_json": json.dumps(shop_by_slug[slug], ensure_ascii=False, separators=(",", ":"))
            if slug in shop_by_slug
            else None,
            "fridge_json": json.dumps(fridge_by_slug[slug], ensure_ascii=False, separators=(",", ":"))
            if slug in fridge_by_slug
            else None,
            "weekly_json": json.dumps(weekly_rows[slug], ensure_ascii=False, separators=(",", ":"))
            if slug in weekly_rows
            else None,
            "detail_html": "",
            "detail_json": detail_json,
            "steps_meta_json": json.dumps(steps_meta, ensure_ascii=False, separators=(",", ":")),
            "also_like_json": json.dumps(also_like, ensure_ascii=False, separators=(",", ":")),
            "norm_ings": norm_ings,
            "norm_steps": norm_steps,
            "norm_cuis": norm_cuis,
            "norm_tax": norm_tax,
        }
        row_core["content_hash"] = sha256_obj(row_core)
        row_core["updated_at"] = ts
        recipes_out.append(row_core)

    # 維度表資料
    dim_ingredients = []
    dim_ingredients_taxonomy = []
    for c in ing_vocab.get("concepts") or []:
        cid = c["id"]
        mt = meta_by_c.get(cid) or {}
        cat = mt.get("category") or ""
        l1, l2 = tx_store.ing_taxon(cid)
        dim_ingredients.append(
            {
                "id": cid,
                "zh": BS.s2t(c.get("zh") or cid),
                "alt_json": json.dumps([BS.s2t(x) for x in (c.get("alt") or [])], ensure_ascii=False),
                "broader": c.get("broader"),
                "alias_of": c.get("alias_of"),
                "category": cat,
                "list_mode": cat_mode.get(cat, ""),
                "is_staple": 1 if mt.get("staple") else 0,
            }
        )
        dim_ingredients_taxonomy.append(
            {
                "ingredient_id": cid,
                "taxon_l1": l1,
                "taxon_l2": l2,
            }
        )

    # 121 道未上架食譜（117 變化形 + 3 甜品封存 + 1 待核草稿）
    recipe_variants = []
    for v in tx_store.variants:
        vn = v["name"]
        vt = [vn]
        vz = BS._t2s(vn)
        if vz != vn:
            vt.append(vz)
        vpy = BS.to_py(vn)
        if vpy:
            vt.append(vpy)
            vt.append(vpy.replace(" ", ""))
        vt.extend(v.get("key_ingredients") or [])
        recipe_variants.append(
            {
                "slug": v["slug"],
                "recipe_id": v["recipe_id"],
                "name": vn,
                "canonical_slug": v.get("canonical_slug"),
                "status": v.get("status") or "merged_variant",
                "cuisine_id": v.get("cuisine_id") or "",
                "diff_note": v.get("diff_note") or "",
                "key_ingredients_json": json.dumps(v.get("key_ingredients") or [], ensure_ascii=False, separators=(",", ":")),
                "search_blob": " ".join(dict.fromkeys(str(x).lower() for x in vt if x)),
            }
        )

    dim_techniques = []
    for c in tech_vocab.get("concepts") or []:
        cid = c["id"]
        phase = (c.get("facets") or {}).get("phase") or ""
        tg = BS.tech_group(cid) if phase in ("cook", "finish") else ""
        dim_techniques.append(
            {
                "id": cid,
                "zh": BS.s2t(c.get("zh") or cid),
                "broader": c.get("broader"),
                "phase": phase,
                "tech_group": tg or "",
            }
        )

    dim_cuisines = []
    for c in trad_concepts:
        dim_cuisines.append(
            {"id": c["id"], "zh": BS.s2t(c.get("zh") or c["id"]), "axis": "tradition", "cuisine_group": c.get("group") or ""}
        )
    for c in reg_concepts:
        dim_cuisines.append(
            {"id": c["id"], "zh": BS.s2t(c.get("zh") or c["id"]), "axis": "region", "cuisine_group": c.get("group") or ""}
        )

    # 最新食譜分組
    new_groups = []
    for stem, wk in reversed(weeklies):
        items = []
        for it in list(wk.get("dishes") or []) + list(wk.get("west") or []):
            m = by_slug.get(it["slug"])
            if not m:
                continue
            items.append(
                {
                    "slug": m["slug"],
                    "name": m["name"],
                    "total_min": BS.total_min(m),
                    "tag": m["tag"],
                    "region": BS.region_label(m, plan),
                }
            )
        if items:
            new_groups.append({"stem": stem, "label": "最新加入" if not new_groups else "先前加入", "items": items})

    redirects_raw = (
        yaml.safe_load((SITE_DIR / "redirects.yaml").read_text(encoding="utf-8")) or {}
        if (SITE_DIR / "redirects.yaml").exists()
        else {}
    )

    # 共用查表 blobs（與食譜本體分離，讓 Worker 1 次查詢拿完共用字典）
    blobs = {
        "facets_meta": {"groups": facet_groups, "total": len(recipes_out), "tags": BS.TAGS},
        "shopping_meta": {
            "cats": shop_data["cats"],
            "con": shop_data["con"],
            "merge": shop_data["merge"],
            "small": shop_data["small"],
        },
        "fridge_data": fridge_data,
        "weekly_meta": {
            "fam": weekly_fams,
            "defaults": {
                "days": rules["days"],
                "weekend": [rules["days"].index(d) for d in rules["weekend_days"]],
                "weeknight_dishes": int(rules["weeknight_dishes"]),
                "weeknight_soups": int(rules["weeknight_soups"]),
                "weekend_dishes": int(rules["weekend_dishes"]),
                "weekend_soups": int(rules["weekend_soups"]),
                "weekday_max_min": int(rules["weekday_max_min"]),
                "weeknight_total_max_min": int(rules["weeknight_total_max_min"]),
                "weekend_max_min": int(rules["weekend_max_min"]),
                "weekend_night_hands_max_min": int(rules["weekend_night_hands_max_min"]),
                "dinner_time": str(rules["dinner_time"]),
                "earliest_start": str(rules["earliest_start"]),
                "weekend_earliest_start": str(rules["weekend_earliest_start"]),
                "menu_servings": int(rules["menu_servings"]),
                "rice_mode": rules["rice_mode"],
                "rice_cooker_min": int(rules["rice_cooker_min"]),
                "burners": int(rules["burners"]),
                "one_wok_per_night": bool(rules["one_wok_per_night"]),
                "early_cooker_soup": bool(rules["early_cooker_soup"]),
                "early_cooker_hands_max_min": int(rules["early_cooker_hands_max_min"]),
                "weekend_prefer_long": bool(rules["weekend_prefer_long"]),
                "favorite_boost": rules["favorite_boost"],
                "weekend_long_boost": rules["weekend_long_boost"],
                "soup_quick_boost": rules["soup_quick_boost"],
                "staple_weight": rules["staple_weight"],
                "attended": [WK.EQ.index(x) for x in rules["attended_equipment"]],
                "eq": ["炒鍋", "平底鍋", "湯鍋", "電鍋"],
                "favorites": list(rules.get("favorites") or []),
                "wkExclude": sorted(rules.get("weeknight_exclude_slugs") or []),
            },
        },
        "conversions": BS.CONV,
        "conv_client": [[it.get("g_per_tbsp"), it.get("g_per_piece"), it.get("piece")] for it in BS.CONV["items"]],
        "seasonings": BS.SEASONINGS,
        "new_recipes": {"total": len(recipes_out), "groups": new_groups},
        "redirects": redirects_raw,
    }

    # 菜系分析快照（跨菜探勘重運算在同步時做完，Worker 只讀結果）
    an_ctx = AN.Ctx(
        BS,
        WK,
        ROOT,
        plan,
        canon_ing,
        {c["id"]: BS.s2t(c.get("zh") or c["id"]) for c in ing_vocab.get("concepts") or []},
        meta_by_c,
        weekly_rows,
        facets_by_slug,
        {r["slug"]: r["cuisine_family"] for r in recipes_out},
    )
    analytics = AN.build_analytics(an_ctx, dishes, {r["slug"]: r["order_idx"] for r in recipes_out})

    return {
        "generated_at": ts,
        "repo_sha": git_sha(),
        "analytics": analytics,
        "recipes": recipes_out,
        "dim_ingredients": dim_ingredients,
        "dim_ingredients_taxonomy": dim_ingredients_taxonomy,
        "recipe_variants": recipe_variants,
        "dim_techniques": dim_techniques,
        "dim_cuisines": dim_cuisines,
        "blobs": blobs,
    }


SNAPSHOT_PART_BYTES = 60_000  # D1 單一 SQL 敘述上限 100 KB，快照每段留在 60 KB 內


def split_utf8(s: str, max_bytes: int, sql_escape: bool = False) -> list[str]:
    """把字串切成每段 UTF-8 不超過 max_bytes 的片段（不切斷字元）。

    sql_escape=True 時以「寫進 SQL 字串後」的長度計算（sql_val 會把每個 ' 變成 ''，多 1 byte），
    因此切開點只會落在字元之間，不會把 SQL 跳脫的 '' 拆成兩段。
    """
    out, cur, size = [], [], 0
    for ch in s:
        b = len(ch.encode("utf-8")) + (1 if sql_escape and ch == "'" else 0)
        if size + b > max_bytes and cur:
            out.append("".join(cur))
            cur, size = [], 0
        cur.append(ch)
        size += b
    if cur or not out:
        out.append("".join(cur))
    return out


def blob_upsert_statements(k: str, j: str, h: str, ts: str) -> list[str]:
    """寫入一個 app_blobs 共用資料。

    單句不超過 SNAPSHOT_PART_BYTES 就照舊一句 INSERT OR REPLACE；超過時拆成多句：
    第一句 INSERT OR REPLACE 寫入第一段（同時蓋掉舊值），之後每段用 UPDATE … json = json || '<片段>' 依序串接，
    最後資料庫裡仍是完整 JSON，讀取端不用改。2026-12-12：穩定食材代號讓 fridge_data 單句達 113,173 bytes，
    超過 D1 單一敘述 100 KB 上限（SQLITE_TOOBIG）。
    """
    insert = (
        f"INSERT OR REPLACE INTO app_blobs (key, json, content_hash, updated_at) VALUES "
        f"({sql_val(k)}, {sql_val(j)}, {sql_val(h)}, {sql_val(ts)});"
    )
    if len(insert.encode("utf-8")) <= SNAPSHOT_PART_BYTES:
        return [insert]
    head = "INSERT OR REPLACE INTO app_blobs (key, json, content_hash, updated_at) VALUES ("
    tail = f", {sql_val(h)}, {sql_val(ts)});"
    first_fixed = len((head + f"{sql_val(k)}, ''" + tail).encode("utf-8"))  # 不含 JSON 內容的固定部分
    upd_head = "UPDATE app_blobs SET json = json || "
    upd_tail = f" WHERE key = {sql_val(k)};"
    upd_fixed = len((upd_head + "''" + upd_tail).encode("utf-8"))
    budget = SNAPSHOT_PART_BYTES - max(first_fixed, upd_fixed)
    pieces = split_utf8(j, budget, sql_escape=True)
    out = [head + f"{sql_val(k)}, {sql_val(pieces[0])}" + tail]
    for piece in pieces[1:]:
        out.append(upd_head + sql_val(piece) + upd_tail)
    return out


def iter_statements(sql: str):
    """把一個 SQL 檔拆成單句（字串值裡可能有換行，用 sqlite3.complete_statement 湊滿一句）。"""
    buf = ""
    for line in sql.split("\n"):
        buf = buf + "\n" + line if buf else line
        if sqlite3.complete_statement(buf):
            if buf.strip():
                yield buf.strip()
            buf = ""
    if buf.strip():
        yield buf.strip()


def oversized_statements(chunks: list[str], limit: int = SNAPSHOT_PART_BYTES) -> list[tuple[int, int, int, str]]:
    """找出超過安全大小的單句，回傳 (chunk 序號, 句序號, bytes, 開頭摘要)。"""
    bad = []
    for ci, ch in enumerate(chunks, start=1):
        for si, st in enumerate(iter_statements(ch), start=1):
            n = len(st.encode("utf-8"))
            if n > limit:
                bad.append((ci, si, n, st[:120].replace("\n", " ")))
    return bad


# 維度表：資料集鍵、主鍵、欄位（依序寫入）、有沒有 updated_at 欄
DIM_TABLES = [
    {"key": "dim_ingredients", "table": "dim_ingredients", "pk": "id",
     "cols": ["id", "zh", "alt_json", "broader", "alias_of", "category", "list_mode", "is_staple"], "ts": False},
    {"key": "dim_ingredients_taxonomy", "table": "dim_ingredients_taxonomy", "pk": "ingredient_id",
     "cols": ["ingredient_id", "taxon_l1", "taxon_l2"], "ts": True},
    {"key": "recipe_variants", "table": "recipe_variants", "pk": "slug",
     "cols": ["slug", "recipe_id", "name", "canonical_slug", "status", "cuisine_id", "diff_note", "key_ingredients_json", "search_blob"], "ts": True},
    {"key": "dim_techniques", "table": "dim_techniques", "pk": "id",
     "cols": ["id", "zh", "broader", "phase", "tech_group"], "ts": False},
    {"key": "dim_cuisines", "table": "dim_cuisines", "pk": "id",
     "cols": ["id", "zh", "axis", "cuisine_group"], "ts": False},
]


def count_writes(chunks: list[str]) -> dict:
    """數一數 SQL 寫入語句：INSERT／UPDATE 各寫 1 列；DELETE … WHERE 以主鍵刪 1 列、子表刪除列數依現況（另計）。"""
    out = {"statements": 0, "insert": 0, "delete": 0, "delete_all": 0}
    for ch in chunks:
        buf = ""
        for line in ch.split("\n"):
            buf = buf + "\n" + line if buf else line
            if not sqlite3.complete_statement(buf):      # 字串值裡可能有換行（例如食譜頁 HTML），湊滿一句再算
                continue
            s, buf = buf.strip(), ""
            if not s or s in ("BEGIN;", "COMMIT;"):
                continue
            out["statements"] += 1
            if s.startswith("INSERT") or s.startswith("UPDATE"):
                out["insert"] += 1
            elif s.startswith("DELETE"):
                out["delete"] += 1
                if " WHERE " not in s:
                    out["delete_all"] += 1
    return out


def generate_sql_chunks(dataset: dict, prev_state: dict | None, chunk_size: int = 25) -> tuple[list[str], dict, dict]:
    """產生 D1 SQL（可為全量或依 content_hash 增量），絕不碰使用者資料表。"""
    prev_recipes = (prev_state or {}).get("recipes") or {}
    prev_blobs = (prev_state or {}).get("blobs") or {}

    new_state = {
        "recipes": {r["slug"]: r["content_hash"] for r in dataset["recipes"]},
        "blobs": {},
        "dims": {},
    }

    stats = {
        "recipes_upserted": 0,
        "recipes_deleted": 0,
        "blobs_upserted": 0,
        "dims_updated": False,
        "dims_mode": "none",
        "dim_rows_upserted": {},
        "dim_rows_deleted": {},
        "analytics_upserted": 0,
    }
    chunks: list[str] = []

    # 1. 刪除已下架食譜
    cur_slugs = set(new_state["recipes"].keys())
    removed = sorted(set(prev_recipes.keys()) - cur_slugs)
    if removed:
        stmts = []
        for s in removed:
            stmts.append(f"DELETE FROM recipe_taxonomy WHERE recipe_slug = {sql_val(s)};")
            stmts.append(f"DELETE FROM recipe_ingredients WHERE recipe_slug = {sql_val(s)};")
            stmts.append(f"DELETE FROM recipe_steps WHERE recipe_slug = {sql_val(s)};")
            stmts.append(f"DELETE FROM recipe_cuisines WHERE recipe_slug = {sql_val(s)};")
            stmts.append(f"DELETE FROM recipes WHERE slug = {sql_val(s)};")
        chunks.append("\n".join(stmts))
        stats["recipes_deleted"] = len(removed)

    # 2. 維度表與變化形表：逐列差異更新（振達 2026-12-12 裁決）
    #    每列依主鍵記一個內容雜湊（不含 updated_at），只對新增／內容變了的列 INSERT OR REPLACE、只對消失的列 DELETE，
    #    沒變的列完全不寫。舊版快取沒有逐列雜湊（或 --full）時才整表重寫一次。
    ts = dataset["generated_at"]
    prev_dims = (prev_state or {}).get("dims")
    dim_full = not isinstance(prev_dims, dict)
    dim_stmts = []
    for spec in DIM_TABLES:
        table, pk, cols = spec["table"], spec["pk"], spec["cols"]
        rows = dataset[spec["key"]]
        cur = {str(d[pk]): sha256_obj({c: d.get(c) for c in cols}) for d in rows}
        new_state["dims"][table] = cur
        old = {} if dim_full else (prev_dims.get(table) or {})
        if dim_full:
            dim_stmts.append(f"DELETE FROM {table};")
            stats["dim_rows_deleted"][table] = -1          # 整表清空（列數依資料庫現況）
        changed = [d for d in rows if old.get(str(d[pk])) != cur[str(d[pk])]]
        gone = sorted(set(old) - set(cur))
        all_cols = cols + (["updated_at"] if spec["ts"] else [])
        for d in changed:
            vals = [d.get(c) for c in cols] + ([ts] if spec["ts"] else [])
            verb = "INSERT" if dim_full else "INSERT OR REPLACE"
            dim_stmts.append(
                f"{verb} INTO {table} ({', '.join(all_cols)}) VALUES (" + ", ".join(sql_val(v) for v in vals) + ");"
            )
        for k in gone:
            dim_stmts.append(f"DELETE FROM {table} WHERE {pk} = {sql_val(k)};")
        stats["dim_rows_upserted"][table] = len(changed)
        if not dim_full:
            stats["dim_rows_deleted"][table] = len(gone)
    if dim_stmts:
        stats["dims_updated"] = True
        stats["dims_mode"] = "full" if dim_full else "diff"
        # 切塊避免單一 SQL 檔過大（D1 單檔建議 < 1MB）
        for i in range(0, len(dim_stmts), 250):
            chunks.append("\n".join(dim_stmts[i : i + 250]))

    # 3. 變更的食譜（分塊每塊 chunk_size 道，避免超過 D1 單次請求大小限制）
    changed_recipes = [r for r in dataset["recipes"] if prev_recipes.get(r["slug"]) != r["content_hash"]]
    recipe_cols = (
        "slug",
        "recipe_id",
        "name",
        "variant",
        "summary",
        "card_text",
        "intro",
        "region_label",
        "region_group",
        "region_sub",
        "cuisine_family",
        "time_tag",
        "total_min",
        "servings",
        "servings_text",
        "spice_mode",
        "card_meta",
        "has_photo",
        "thumb_file",
        "photo_file",
        "order_idx",
        "is_published",
        "is_dish",
        "facets_json",
        "search_json",
        "search_blob",
        "shopping_json",
        "fridge_json",
        "weekly_json",
        "detail_html",
        "detail_json",
        "steps_meta_json",
        "also_like_json",
        "content_hash",
        "updated_at",
    )
    cols_sql = ", ".join(recipe_cols)

    for i in range(0, len(changed_recipes), chunk_size):
        batch = changed_recipes[i : i + chunk_size]
        stmts = []
        for r in batch:
            vals = ", ".join(sql_val(r[c]) for c in recipe_cols)
            stmts.append(f"INSERT OR REPLACE INTO recipes ({cols_sql}) VALUES ({vals});")
            tx = r["norm_tax"]
            stmts.append(
                "INSERT OR REPLACE INTO recipe_taxonomy "
                "(recipe_slug, course, primary_method, adapted_from, flavor_tags_json, collection_tags_json, "
                "active_prep_min, active_cook_min, passive_wait_min, hands_on_min, variant_count, updated_at) VALUES ("
                + ", ".join(
                    [
                        sql_val(r["slug"]),
                        sql_val(tx["course"]),
                        sql_val(tx["primary_method"]),
                        sql_val(tx["adapted_from"]),
                        sql_val(tx["flavor_tags_json"]),
                        sql_val(tx["collection_tags_json"]),
                        sql_val(tx["active_prep_min"]),
                        sql_val(tx["active_cook_min"]),
                        sql_val(tx["passive_wait_min"]),
                        sql_val(tx["hands_on_min"]),
                        sql_val(tx["variant_count"]),
                        sql_val(r["updated_at"]),
                    ]
                )
                + ");"
            )
            stmts.append(f"DELETE FROM recipe_ingredients WHERE recipe_slug = {sql_val(r['slug'])};")
            for ing in r["norm_ings"]:
                stmts.append(
                    "INSERT INTO recipe_ingredients (recipe_slug, concept_id, concept_canonical, label, role, optional, qty_value, qty_unit, qty_qualitative) VALUES ("
                    + ", ".join(
                        [
                            sql_val(r["slug"]),
                            sql_val(ing["concept_id"]),
                            sql_val(ing["concept_canonical"]),
                            sql_val(ing["label"]),
                            sql_val(ing["role"]),
                            sql_val(ing["optional"]),
                            sql_val(ing["qty_value"]),
                            sql_val(ing["qty_unit"]),
                            sql_val(ing["qty_qualitative"]),
                        ]
                    )
                    + ");"
                )
            stmts.append(f"DELETE FROM recipe_steps WHERE recipe_slug = {sql_val(r['slug'])};")
            for st in r["norm_steps"]:
                stmts.append(
                    "INSERT INTO recipe_steps (recipe_slug, action_id, seq, technique_id, tech_group, tool_id, heat_level, duration_min_s, duration_max_s) VALUES ("
                    + ", ".join(
                        [
                            sql_val(r["slug"]),
                            sql_val(st["action_id"]),
                            sql_val(st["seq"]),
                            sql_val(st["technique_id"]),
                            sql_val(st["tech_group"]),
                            sql_val(st["tool_id"]),
                            sql_val(st["heat_level"]),
                            sql_val(st["duration_min_s"]),
                            sql_val(st["duration_max_s"]),
                        ]
                    )
                    + ");"
                )
            stmts.append(f"DELETE FROM recipe_cuisines WHERE recipe_slug = {sql_val(r['slug'])};")
            for cu in r["norm_cuis"]:
                stmts.append(
                    "INSERT INTO recipe_cuisines (recipe_slug, cuisine_id, is_primary) VALUES ("
                    + ", ".join([sql_val(r["slug"]), sql_val(cu["cuisine_id"]), sql_val(cu["is_primary"])])
                    + ");"
                )
        chunks.append("\n".join(stmts))
        stats["recipes_upserted"] += len(batch)

    # 4. 共用查表 blobs
    blob_stmts = []
    for k, v in dataset["blobs"].items():
        h = sha256_obj(v)
        new_state["blobs"][k] = h
        if prev_blobs.get(k) != h:
            j = json.dumps(v, ensure_ascii=False, separators=(",", ":"))
            blob_stmts.extend(blob_upsert_statements(k, j, h, dataset["generated_at"]))
            stats["blobs_upserted"] += 1
    if blob_stmts:
        chunks.append("\n".join(blob_stmts))

    # 5. 菜系分析快照（依 key 比對雜湊，有變動才整組換掉；長 JSON 切成多段，避免單一 SQL 敘述超過 D1 上限）
    prev_an = (prev_state or {}).get("analytics") or {}
    new_state["analytics"] = {}
    an_stmts = []
    for k, v in (dataset.get("analytics") or {}).items():
        h = sha256_obj(v)
        new_state["analytics"][k] = h
        if prev_an.get(k) == h:
            continue
        an_stmts.append(f"DELETE FROM analytics_snapshots WHERE key = {sql_val(k)};")
        payload = json.dumps(v, ensure_ascii=False, separators=(",", ":"))
        # 以前只限制片段本身 ≤ 60,000 bytes，加上 INSERT 固定部分後單句可到 60,176 bytes；改成連固定部分一起算，確保單句 ≤ 60,000
        snap_fixed = len((
            "INSERT INTO analytics_snapshots (key, part, json, content_hash, repo_sha, generated_at) VALUES ("
            + ", ".join(sql_val(x) for x in (k, 9999, "", h, dataset["repo_sha"], dataset["generated_at"]))
            + ");"
        ).encode("utf-8"))
        for part, piece in enumerate(split_utf8(payload, SNAPSHOT_PART_BYTES - snap_fixed, sql_escape=True)):
            an_stmts.append(
                "INSERT INTO analytics_snapshots (key, part, json, content_hash, repo_sha, generated_at) VALUES ("
                + ", ".join(sql_val(x) for x in (k, part, piece, h, dataset["repo_sha"], dataset["generated_at"]))
                + ");"
            )
        stats["analytics_upserted"] += 1
    for k in sorted(set(prev_an) - set(new_state["analytics"])):
        an_stmts.append(f"DELETE FROM analytics_snapshots WHERE key = {sql_val(k)};")
    if an_stmts:
        an_stmts.append(
            f"INSERT OR REPLACE INTO sync_meta (key, value, updated_at) VALUES ('analytics_at', {sql_val(dataset['generated_at'])}, {sql_val(dataset['generated_at'])});"
        )
        chunks.append("\n".join(an_stmts))

    # 6. sync_meta
    if chunks:
        meta_stmts = [
            f"INSERT OR REPLACE INTO sync_meta (key, value, updated_at) VALUES ('repo_sha', {sql_val(dataset['repo_sha'])}, {sql_val(dataset['generated_at'])});",
            f"INSERT OR REPLACE INTO sync_meta (key, value, updated_at) VALUES ('published_count', {sql_val(str(len(dataset['recipes'])))}, {sql_val(dataset['generated_at'])});",
            f"INSERT OR REPLACE INTO sync_meta (key, value, updated_at) VALUES ('last_sync_at', {sql_val(dataset['generated_at'])}, {sql_val(dataset['generated_at'])});",
        ]
        chunks.append("\n".join(meta_stmts))

    return chunks, new_state, stats


def main():
    ap = argparse.ArgumentParser(description="將 Git YAML 食譜與詞表增量同步至 Cloudflare D1 / SQLite")
    ap.add_argument("--out-dir", type=Path, default=APP_DIR / ".sync-cache" / "sql", help="輸出 SQL 檔目錄")
    ap.add_argument("--state-file", type=Path, default=APP_DIR / ".sync-cache" / "sync_state.json", help="增量雜湊快取檔")
    ap.add_argument("--full", action="store_true", help="忽略快取，輸出全量同步 SQL")
    ap.add_argument("--chunk-size", type=int, default=20, help="每個 SQL 檔最多包含幾道食譜（預設 20）")
    ap.add_argument("--sqlite-db", type=Path, help="直接套用至本地 SQLite 資料庫檔（測試用）")
    ap.add_argument("--d1-local", action="store_true", help="透過 wrangler d1 execute --local 套用至本地 D1")
    ap.add_argument("--d1-remote", action="store_true", help="透過 wrangler d1 execute --remote 套用至線上 D1")
    ap.add_argument("--db-name", default="cooking-lab-db", help="Cloudflare D1 資料庫名稱")
    args = ap.parse_args()

    prev_state = None
    if not args.full and args.state_file.exists():
        try:
            prev_state = json.loads(args.state_file.read_text(encoding="utf-8"))
        except Exception:
            prev_state = None

    print("[sync_d1] 正在讀取 recipes/*.yaml、site/content/*.yaml 與 vocab/*.yaml...")
    dataset = collect_dataset()
    chunks, new_state, stats = generate_sql_chunks(dataset, prev_state, chunk_size=args.chunk_size)
    if DETAIL_DUMP is not None:
        Path(_os.environ["ZD_DETAIL_DUMP"]).write_text("\n".join(json.dumps(x, ensure_ascii=False) for x in DETAIL_DUMP) + "\n", encoding="utf-8")
        print(f"[sync_d1] 已輸出 {len(DETAIL_DUMP)} 道 detail 比對檔：{_os.environ['ZD_DETAIL_DUMP']}")

    # 安全檢查：任何單句超過 SNAPSHOT_PART_BYTES（60,000 bytes，D1 上限 100 KB）就在寫檔與套用前停止，並指出是哪一句
    too_big = oversized_statements(chunks)
    if too_big:
        for ci, si, n, head in too_big:
            print(f"[sync_d1] 錯誤：chunk_{ci:03d}.sql 第 {si} 句 {n} bytes，超過單句安全上限 {SNAPSHOT_PART_BYTES} bytes：{head}", file=sys.stderr)
        print("[sync_d1] 已停止：沒有寫出 SQL 檔、沒有套用任何資料庫、沒有更新同步狀態。", file=sys.stderr)
        sys.exit(2)

    args.out_dir.mkdir(parents=True, exist_ok=True)
    for old in args.out_dir.glob("chunk_*.sql"):
        old.unlink()

    chunk_files: list[Path] = []
    for idx, sql in enumerate(chunks, start=1):
        p = args.out_dir / f"chunk_{idx:03d}.sql"
        p.write_text(sql + "\n", encoding="utf-8")
        chunk_files.append(p)

    wc = count_writes(chunks)
    dim_up = sum(stats["dim_rows_upserted"].values())
    dim_del = sum(v for v in stats["dim_rows_deleted"].values() if v > 0)
    print(
        f"[sync_d1] 上架食譜 {len(dataset['recipes'])} 道 | 本次更新：{stats['recipes_upserted']} 道食譜、"
        f"刪除 {stats['recipes_deleted']} 道、更新 {stats['blobs_upserted']} 個共用設定、維度表更新={stats['dims_updated']}"
        f"（{stats['dims_mode']}：寫入 {dim_up} 列、刪除 {dim_del} 列）、"
        f"分析快照更新 {stats['analytics_upserted']} 項 | "
        f"產生 {len(chunk_files)} 個 SQL 檔"
    )
    detail = "、".join(
        f"{k} +{stats['dim_rows_upserted'][k]}/-{('全表' if stats['dim_rows_deleted'].get(k) == -1 else stats['dim_rows_deleted'].get(k, 0))}"
        for k in stats["dim_rows_upserted"]
        if stats["dim_rows_upserted"][k] or stats["dim_rows_deleted"].get(k)
    )
    print(
        f"[sync_d1] 寫入量：SQL 語句 {wc['statements']} 句（INSERT/UPDATE {wc['insert']}、DELETE {wc['delete']}，其中整表 DELETE {wc['delete_all']}）"
        + (f" | 維度表逐表：{detail}" if detail else "")
    )

    if args.sqlite_db:
        args.sqlite_db.parent.mkdir(parents=True, exist_ok=True)
        con = sqlite3.connect(str(args.sqlite_db))
        try:
            con.execute("PRAGMA synchronous = NORMAL;")
            # 依序套用全部 migration（皆為 IF NOT EXISTS，可重複執行）
            for migration in sorted((APP_DIR / "migrations").glob("*.sql")):
                try:
                    con.executescript(migration.read_text(encoding="utf-8"))
                except sqlite3.OperationalError as e:
                    # ALTER TABLE ADD COLUMN 沒有 IF NOT EXISTS：已加過欄位就略過（遠端 D1 由 wrangler migrations 記錄只跑一次）
                    if "duplicate column name" not in str(e):
                        raise
            before = con.total_changes
            for p in chunk_files:
                con.executescript("BEGIN;\n" + p.read_text(encoding="utf-8") + "\nCOMMIT;\n")
            con.commit()
            rows_written = con.total_changes - before
        finally:
            con.close()
        print(f"[sync_d1] 已套用至本地 SQLite：{args.sqlite_db}（實際寫入／刪除 {rows_written} 列，近似 D1 rows_written）")

    if args.d1_local or args.d1_remote:
        flag = "--remote" if args.d1_remote else "--local"
        for p in chunk_files:
            cmd = ["npx", "wrangler", "d1", "execute", args.db_name, flag, "--yes", f"--file={p.resolve()}"]
            print(f"[sync_d1] 執行：{' '.join(cmd)}")
            subprocess.run(cmd, cwd=APP_DIR, check=True)
        print(f"[sync_d1] D1 同步完成（{flag}）")

    args.state_file.parent.mkdir(parents=True, exist_ok=True)
    args.state_file.write_text(json.dumps(new_state, ensure_ascii=False, indent=2), encoding="utf-8")


if __name__ == "__main__":
    main()
