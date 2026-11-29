#!/usr/bin/env python3
"""把 recipes/*.yaml 與 vocab/ 匯出成可查詢的 DuckDB（必要時改用 SQLite）。

只讀取食譜與詞表，絕不修改它們，也不改既有建置流程。
資料庫檔預設寫到倉庫外：/workspace/cooking-system/analytics/recipes.duckdb
（不要提交到 git，也不要發布到公開網站）。
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
from collections import defaultdict
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import yaml

TAIPEI = ZoneInfo("Asia/Taipei")
DEFAULT_DB = Path("/workspace/cooking-system/analytics/recipes.duckdb")
DEFAULT_SYSTEM_VOCAB = Path("/workspace/cooking-system/vocab")
WEST_FALLBACK = [
    "cuisine/italian", "cuisine/french", "cuisine/american", "cuisine/spanish",
    "cuisine/british", "cuisine/german", "cuisine/greek", "cuisine/portuguese",
]
# 這些前綴沒有獨立詞表是預期行為，不列為「缺詞條」。
EXPECTED_MISSING_PREFIXES = ("dish/",)
# 示範查詢排除的液體（水本身幾乎每道湯都會有，會把相似度拉高）。
JACCARD_EXCLUDE = {"ing/water"}


def repo_root() -> Path:
    return Path(__file__).resolve().parent.parent.parent


def now_label() -> str:
    return datetime.now(TAIPEI).strftime("%Y-%m-%d %H:%M") + "（台北時間）"


def load_yaml(path: Path):
    return yaml.safe_load(path.read_text(encoding="utf-8"))


def as_list(v):
    if v is None:
        return []
    if isinstance(v, list):
        return v
    return [v]


def dumps(v) -> str | None:
    if v is None:
        return None
    return json.dumps(v, ensure_ascii=False, default=str)


def to_int(v):
    if v is None or v == "":
        return None
    try:
        return int(float(v))
    except (TypeError, ValueError):
        return None


def to_float(v):
    if v is None or v == "":
        return None
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def git_sha(root: Path) -> str | None:
    try:
        return subprocess.check_output(
            ["git", "rev-parse", "HEAD"], cwd=root, text=True
        ).strip()
    except Exception:
        return None


def walk_vocab_entries(obj, bucket: dict):
    if isinstance(obj, dict):
        if isinstance(obj.get("id"), str) and ("zh" in obj or "dim" in obj or "kind" in obj):
            bucket[obj["id"]] = obj
        for v in obj.values():
            walk_vocab_entries(v, bucket)
    elif isinstance(obj, list):
        for v in obj:
            walk_vocab_entries(v, bucket)


def load_site_vocab(vocab_dir: Path) -> dict:
    """回傳 {filename: raw, all_ids: {id: entry}, tables...}"""
    out = {"files": {}, "all": {}}
    for path in sorted(vocab_dir.glob("*.yaml")):
        data = load_yaml(path)
        out["files"][path.name] = data
        walk_vocab_entries(data, out["all"])
    return out


def dim_rows_from_concepts(concepts, extra_keys=None):
    rows = []
    extra_keys = extra_keys or []
    for c in concepts or []:
        row = {
            "id": c.get("id"),
            "zh": c.get("zh"),
            "alt": dumps(c.get("alt") or []),
            "en": c.get("en"),
            "broader": c.get("broader"),
            "note": c.get("note"),
            "source": c.get("source") if not isinstance(c.get("source"), (list, dict)) else dumps(c.get("source")),
            "alias_of": c.get("alias_of"),
            "extra_json": dumps({k: c[k] for k in c if k not in {
                "id", "zh", "alt", "en", "broader", "note", "source", "alias_of", *extra_keys
            }}),
        }
        for k in extra_keys:
            val = c.get(k)
            row[k] = dumps(val) if isinstance(val, (list, dict)) else val
        rows.append(row)
    return rows



def resolve_alias(cid, by_id: dict):
    """沿 alias_of 走到主代號；沒有或成環就回傳原值。"""
    if not cid:
        return cid
    seen = set()
    cur = cid
    while cur and cur not in seen:
        seen.add(cur)
        nxt = (by_id.get(cur) or {}).get("alias_of")
        if not nxt or nxt == cur:
            return cur
        cur = nxt
    return cid


def cuisine_family(cuisine_id: str | None, west: set[str], cuisines_by_id: dict) -> str:
    if not cuisine_id:
        return "未標菜系"
    cid = cuisine_id
    seen = set()
    while cid and cid not in seen:
        seen.add(cid)
        entry = cuisines_by_id.get(cid) or {}
        group = entry.get("group")
        if cid in west or group == "西菜":
            return "歐美經典"
        if cid.startswith("cuisine/japanese") or cid == "cuisine/japanese":
            return "日本"
        if cid.startswith("cuisine/korean") or cid == "cuisine/korean":
            return "韓國"
        if entry.get("broader"):
            cid = entry["broader"]
            continue
        break
    if cuisine_id.startswith("cuisine/japanese"):
        return "日本"
    if cuisine_id.startswith("cuisine/korean"):
        return "韓國"
    return "中式"


def cuisine_label(zh: str | None, labels: dict) -> str | None:
    if not zh:
        return zh
    return labels.get(zh, zh)


def topo_actions(actions: list[dict]) -> list[dict]:
    """與 site/build_site.py 相同的拓樸排序；若有迴圈就退回檔案順序。"""
    if not actions:
        return []
    idx = {a["id"]: n for n, a in enumerate(actions)}
    prod = {}
    for a in actions:
        for o in a.get("outputs") or []:
            prod[o] = a["id"]
    deps = {a["id"]: set() for a in actions}
    for a in actions:
        for x in (a.get("inputs") or []) + (a.get("requires_state") or []):
            if x in prod and prod[x] != a["id"]:
                deps[a["id"]].add(prod[x])
        for b in a.get("must_finish_before") or []:
            if b in deps:
                deps[b].add(a["id"])
    order, done = [], set()
    while len(order) < len(actions):
        ready = [a for a in actions if a["id"] not in done and deps[a["id"]] <= done]
        if not ready:
            return list(actions)
        nxt = min(ready, key=lambda a: idx[a["id"]])
        order.append(nxt)
        done.add(nxt["id"])
    return order


def flatten_recipe(d: dict):
    """遞迴展開 components，保留階層。"""
    comps, ings, states, actions = [], [], [], []

    def walk(obj, parent_comp=None, depth=0, comp_info=None):
        rec = obj.get("recipe") or {}
        cid = None if comp_info is None else comp_info["component_id"]
        if comp_info is not None:
            comps.append(comp_info)
        for i in obj.get("ingredients") or []:
            ings.append({**i, "_component_id": cid})
        for s in obj.get("states") or []:
            states.append({**s, "_component_id": cid})
        for a in obj.get("actions") or []:
            actions.append({**a, "_component_id": cid})
        for c in obj.get("components") or []:
            df = c.get("definition") or {}
            df_rec = df.get("recipe") or {}
            name = ((df_rec.get("name") or {}).get("zh_hant")
                    or (df_rec.get("name") or {}).get("en")
                    or c.get("id"))
            call = c.get("call") or {}
            child = {
                "component_id": c.get("id"),
                "parent_component_id": cid,
                "depth": depth + 1,
                "name_zh": name,
                "kind": df_rec.get("kind"),
                "definition_recipe_id": df_rec.get("id"),
                "output_as": c.get("output_as"),
                "make_ahead": bool(c.get("make_ahead")),
                "shelf_life": c.get("shelf_life"),
                "call_ref": call.get("ref"),
                "call_version": call.get("version"),
                "scale": to_float(call.get("scale")),
                "servings": ((df_rec.get("servings") or {}).get("value")
                             if isinstance(df_rec.get("servings"), dict)
                             else df_rec.get("servings")),
                "note": c.get("note"),
            }
            walk(df, cid, depth + 1, child)

    walk(d)
    return comps, ings, states, actions


def primary_axis(items, prefix):
    chosen = None
    for c in items or []:
        cid = (c or {}).get("id")
        if not cid or not cid.startswith(prefix):
            continue
        if (c.get("claim") == "primary") or chosen is None:
            chosen = c
            if c.get("claim") == "primary":
                break
    return chosen


def looks_qualitative(raw) -> bool:
    if not raw:
        return False
    s = str(raw)
    keys = (
        "適量", "少許", "一些", "少许", "适量", "一撮", "小撮", "一小撮",
        "一把", "小把", "一小把", "一小碗", "小碗", "一大鍋", "按需",
        "to taste", "as needed", "pinch",
    )
    return any(k in s for k in keys)


def broader_chain(cid, broader_map: dict) -> list[str]:
    seen, out = set(), []
    while cid and cid not in seen:
        seen.add(cid)
        out.append(cid)
        cid = broader_map.get(cid)
    return out


def resolve_technique_group(technique_id, broader_map, facets_by_id, groups, ignore):
    """與 site/build_site.py 的 tech_group 一致：沿 broader 找分類；只把 phase 為 cook／finish 的算進做法。"""
    if not technique_id:
        return None
    phase = (facets_by_id.get(technique_id) or {}).get("phase")
    if phase not in ("cook", "finish"):
        return None
    for cid in broader_chain(technique_id, broader_map):
        if cid in ignore:
            return None
        for name, match in groups:
            if cid in match:
                return name
    return None


class Report:
    def __init__(self):
        self.missing_vocab = []          # (kind, id, recipes)
        self.missing_qty = []            # dicts
        self.qualitative_in_raw_only = []
        self.schema_issues = []          # (category, detail, recipes or count)
        self.synonyms = []
        self.vocab_diff = []
        self.inclusion = []
        self.parse_errors = []
        self.notes = []

    def add_schema(self, category, detail, where=None):
        self.schema_issues.append({"category": category, "detail": detail, "where": where})


def collect_used_ids(d: dict) -> dict[str, list[str]]:
    used = defaultdict(list)

    def add(iid, where):
        if iid:
            used[iid].append(where)

    def walk(obj, loc):
        r = obj.get("recipe") or {}
        for c in r.get("cuisine") or []:
            add(c.get("id"), loc + " cuisine")
        ft = r.get("flavor_template")
        if isinstance(ft, dict):
            add(ft.get("ref"), loc + " flavor")
        add(r.get("dish_concept"), loc + " dish_concept")
        for i in obj.get("ingredients") or []:
            for c in as_list(i.get("concept")):
                add(c, f"{loc} ing {i.get('id')}")
        for a in obj.get("actions") or []:
            add(a.get("technique"), f"{loc} {a.get('id')} tech")
            add(a.get("tool"), f"{loc} {a.get('id')} tool")
            p = a.get("params") or {}
            h = p.get("heat") or {}
            if isinstance(h, dict):
                add(h.get("level"), f"{loc} {a.get('id')} heat")
            cs = p.get("cut_shape") or p.get("cut") or {}
            if isinstance(cs, dict):
                add(cs.get("shape") or cs.get("id"), f"{loc} {a.get('id')} cut")
        for c in obj.get("components") or []:
            walk(c.get("definition") or {}, loc + "/" + str(c.get("id")))

    walk(d, "root")
    return used


def connect_db(db_path: Path):
    db_path.parent.mkdir(parents=True, exist_ok=True)
    try:
        import duckdb
    except ImportError:
        import sqlite3
        if db_path.suffix.lower() == ".duckdb":
            db_path = db_path.with_suffix(".sqlite")
        if db_path.exists():
            db_path.unlink()
        con = sqlite3.connect(str(db_path))
        return con, "sqlite", db_path
    if db_path.exists():
        db_path.unlink()
    return duckdb.connect(str(db_path)), "duckdb", db_path


def exec_sql(con, engine, sql):
    return con.execute(sql)


def create_tables(con, engine):
    # DuckDB and SQLite share this subset of SQL.
    stmts = [
        """CREATE TABLE dim_ingredients (
            id VARCHAR PRIMARY KEY, zh VARCHAR, alt VARCHAR, en VARCHAR,
            broader VARCHAR, alias_of VARCHAR, note VARCHAR, source VARCHAR, extra_json VARCHAR
        )""",
        """CREATE TABLE dim_techniques (
            id VARCHAR PRIMARY KEY, zh VARCHAR, alt VARCHAR, en VARCHAR,
            broader VARCHAR, phase VARCHAR, facets VARCHAR, def VARCHAR,
            source VARCHAR, extra_json VARCHAR
        )""",
        """CREATE TABLE dim_cuts (
            id VARCHAR PRIMARY KEY, zh VARCHAR, alt VARCHAR, en VARCHAR,
            size_mm VARCHAR, example VARCHAR, source VARCHAR, extra_json VARCHAR
        )""",
        """CREATE TABLE dim_heat (
            id VARCHAR PRIMARY KEY, kind VARCHAR, zh VARCHAR, alt VARCHAR, en VARCHAR,
            "order" INTEGER, readings VARCHAR, note VARCHAR, source VARCHAR
        )""",
        """CREATE TABLE dim_flavor_templates (
            id VARCHAR PRIMARY KEY, zh VARCHAR, kind VARCHAR, cuisines VARCHAR,
            main VARCHAR, required VARCHAR, common VARCHAR, "order" VARCHAR,
            example_dishes VARCHAR, ratios VARCHAR, source VARCHAR
        )""",
        """CREATE TABLE dim_cuisines (
            id VARCHAR PRIMARY KEY, axis VARCHAR, zh VARCHAR, alt VARCHAR, en VARCHAR,
            "group" VARCHAR, broader VARCHAR, note VARCHAR, source VARCHAR
        )""",
        """CREATE TABLE dim_units (
            id VARCHAR PRIMARY KEY, zh VARCHAR, dim VARCHAR, conv VARCHAR, note VARCHAR
        )""",
        """CREATE TABLE dim_tools (
            id VARCHAR PRIMARY KEY, zh VARCHAR, alt VARCHAR, en VARCHAR, note VARCHAR, extra_json VARCHAR
        )""",
        """CREATE TABLE technique_groups (
            technique_id VARCHAR, group_name VARCHAR
        )""",
        """CREATE TABLE technique_ignore (
            technique_id VARCHAR
        )""",
        """CREATE TABLE technique_group_resolved (
            technique_id VARCHAR PRIMARY KEY,
            group_name VARCHAR
        )""",
        """CREATE TABLE recipes (
            recipe_id VARCHAR PRIMARY KEY,
            slug VARCHAR,
            file_name VARCHAR,
            schema_version VARCHAR,
            version VARCHAR,
            kind VARCHAR,
            dish_concept VARCHAR,
            name_zh VARCHAR,
            name_zh_hans VARCHAR,
            name_en VARCHAR,
            variant VARCHAR,
            summary VARCHAR,
            primary_cuisine_id VARCHAR,
            primary_cuisine_zh VARCHAR,
            primary_region_id VARCHAR,
            primary_region_zh VARCHAR,
            cuisine_family VARCHAR,
            flavor_template_id VARCHAR,
            servings DOUBLE,
            servings_status VARCHAR,
            servings_note VARCHAR,
            status VARCHAR,
            extracted_by VARCHAR,
            is_published BOOLEAN,
            total_min INTEGER,
            time_basis VARCHAR,
            spice_mode VARCHAR,
            n_ingredient_rows INTEGER,
            n_ingredient_concepts INTEGER,
            n_steps INTEGER,
            n_components INTEGER,
            has_flavor_template_key BOOLEAN
        )""",
        """CREATE TABLE recipe_cuisines (
            recipe_id VARCHAR, cuisine_id VARCHAR, axis VARCHAR, claim VARCHAR,
            basis VARCHAR, evidence VARCHAR, is_primary BOOLEAN
        )""",
        """CREATE TABLE recipe_sources (
            recipe_id VARCHAR, source_id VARCHAR, title VARCHAR, url VARCHAR,
            level VARCHAR, type VARCHAR, accessed VARCHAR, note VARCHAR
        )""",
        """CREATE TABLE recipe_components (
            recipe_id VARCHAR, component_id VARCHAR, parent_component_id VARCHAR,
            depth INTEGER, name_zh VARCHAR, kind VARCHAR, definition_recipe_id VARCHAR,
            output_as VARCHAR, make_ahead BOOLEAN, shelf_life VARCHAR,
            call_ref VARCHAR, call_version VARCHAR, scale DOUBLE, servings DOUBLE, note VARCHAR
        )""",
        """CREATE TABLE recipe_ingredients (
            recipe_id VARCHAR, component_id VARCHAR, ingredient_row_id VARCHAR,
            concept_id VARCHAR, concept_canonical VARCHAR, is_or_choice BOOLEAN, or_index INTEGER,
            label VARCHAR, role VARCHAR, form VARCHAR, product BOOLEAN,
            qty_value DOUBLE, qty_min DOUBLE, qty_max DOUBLE, qty_unit VARCHAR,
            qty_raw_text VARCHAR, qty_qualitative VARCHAR, qty_status VARCHAR,
            qty_evidence VARCHAR, qty_note VARCHAR, note VARCHAR
        )""",
        """CREATE TABLE recipe_states (
            recipe_id VARCHAR, component_id VARCHAR, state_id VARCHAR,
            label VARCHAR, role VARCHAR
        )""",
        """CREATE TABLE recipe_steps (
            recipe_id VARCHAR, component_id VARCHAR, action_id VARCHAR,
            seq_in_file INTEGER, seq_global INTEGER,
            technique_id VARCHAR, term VARCHAR, tool_id VARCHAR,
            heat_level VARCHAR, heat_raw VARCHAR, heat_evidence VARCHAR,
            duration_min_s DOUBLE, duration_max_s DOUBLE, duration_raw VARCHAR,
            duration_is_guide BOOLEAN, duration_status VARCHAR, duration_evidence VARCHAR,
            cut_id VARCHAR, cut_size_mm VARCHAR, cut_raw VARCHAR,
            temperature_raw VARCHAR, temp_min_c DOUBLE, temp_max_c DOUBLE,
            note VARCHAR, inputs_json VARCHAR, outputs_json VARCHAR
        )""",
        """CREATE TABLE recipe_step_io (
            recipe_id VARCHAR, action_id VARCHAR, direction VARCHAR, ref_id VARCHAR
        )""",
        """CREATE TABLE recipe_step_completions (
            recipe_id VARCHAR, action_id VARCHAR, seq INTEGER,
            observe VARCHAR, target VARCHAR, method VARCHAR, evidence VARCHAR, note VARCHAR
        )""",
        """CREATE TABLE export_meta (
            exported_at VARCHAR, engine VARCHAR, db_path VARCHAR,
            repo_sha VARCHAR, n_recipe_files INTEGER, n_published INTEGER,
            recipes_root VARCHAR, vocab_root VARCHAR
        )""",
    ]
    for s in stmts:
        con.execute(s)


def insert_rows(con, engine, table, rows, columns):
    if not rows:
        return
    placeholders = ", ".join(["?"] * len(columns))
    cols = ", ".join(f'"{c}"' if c in {"order", "group"} else c for c in columns)
    sql = f"INSERT INTO {table} ({cols}) VALUES ({placeholders})"
    data = []
    for r in rows:
        data.append(tuple(r.get(c) for c in columns))
    if engine == "duckdb":
        con.executemany(sql, data)
    else:
        con.executemany(sql, data)


def find_synonyms(ingredients: list[dict]) -> list[dict]:
    issues = []
    # 已標 alias_of 的舊代號是刻意保留的導向，不算「同名異碼」問題
    live = [c for c in ingredients if not c.get("alias_of")]
    alias_ids = {c["id"] for c in ingredients if c.get("alias_of")}
    by_zh = defaultdict(list)
    for c in live:
        by_zh[c.get("zh")].append(c)
    for zh, items in by_zh.items():
        if zh and len(items) > 1:
            issues.append({
                "type": "相同中文名、不同代號",
                "zh": zh,
                "ids": [c["id"] for c in items],
                "broader": [c.get("broader") for c in items],
                "suggest": "若其實是同一樣東西，應合併或用 broader 標出從屬；若有差異（例如豬大腸／豬小腸），中文名應寫清楚以免分析時被算成同一食材。",
            })
    id_by_zh = {c["zh"]: c["id"] for c in live if c.get("zh")}
    for c in live:
        for a in c.get("alt") or []:
            if a in id_by_zh and id_by_zh[a] != c["id"]:
                issues.append({
                    "type": "別名等於另一條的主名",
                    "id": c["id"],
                    "zh": c.get("zh"),
                    "alt": a,
                    "other_id": id_by_zh[a],
                    "suggest": f"「{a}」同時是 {id_by_zh[a]} 的主名、也是 {c['id']} 的別名。分析或搜尋時會混淆，建議調整別名或補 broader。",
                })
    alt_owners = defaultdict(list)
    for c in live:
        for a in c.get("alt") or []:
            alt_owners[a].append(c["id"])
    for a, ids in alt_owners.items():
        if len(set(ids)) > 1:
            issues.append({
                "type": "多條共用同一個別名",
                "alt": a,
                "ids": ids,
                "suggest": "同一個別名指向多個代號時，搜尋與統計會算錯。應只留給真正同義的那一條，或寫成較具體的別名。",
            })
    return issues


def vocab_diff_section(site_vocab: dict, system_dir: Path) -> list[dict]:
    if not system_dir.is_dir():
        return [{"file": "（找不到 cooking-system/vocab）", "status": "missing_dir"}]
    out = []
    site_files = set(site_vocab["files"])
    sys_files = {p.name for p in system_dir.glob("*.yaml")}
    for name in sorted(site_files - sys_files):
        out.append({"file": name, "status": "only_site", "note": "網站詞表才有（例如台灣用語表、補寫常識表），這是預期差異。"})
    for name in sorted(sys_files - site_files):
        out.append({"file": name, "status": "only_system"})
    for name in sorted(site_files & sys_files):
        site_data = site_vocab["files"][name]
        sys_data = load_yaml(system_dir / name)
        if site_data == sys_data:
            out.append({"file": name, "status": "identical"})
            continue
        sa, sb = {}, {}
        walk_vocab_entries(site_data, sa)
        walk_vocab_entries(sys_data, sb)
        only_site = sorted(set(sa) - set(sb))
        only_sys = sorted(set(sb) - set(sa))
        changed = []
        for i in sorted(set(sa) & set(sb)):
            if sa[i] != sb[i]:
                keys = set(sa[i]) | set(sb[i])
                diffs = {k: {"site": sa[i].get(k), "system": sb[i].get(k)}
                         for k in keys if sa[i].get(k) != sb[i].get(k)}
                changed.append({"id": i, "diffs": diffs})
        out.append({
            "file": name,
            "status": "different",
            "only_site": only_site,
            "only_system": only_sys,
            "changed": changed,
        })
    return out


def build_report_md(rep: Report, meta: dict, inclusion: dict) -> str:
    lines = []
    a = lines.append
    a("# 食譜資料一致性報告")
    a("")
    a(f"- 產生時間：{meta['exported_at']}")
    a(f"- 網站倉庫 git：`{meta.get('repo_sha') or '（無）'}`")
    a(f"- 讀取食譜：{meta['n_recipe_files']} 個 YAML；已上架（在 `site/order.yaml`）：{meta['n_published']} 道")
    a("- 本報告只列出問題與建議，**沒有改任何食譜或詞表**。")
    a("- 匯出以網站倉庫的 `vocab/` 為準（對外頁面用的台灣用語）。")
    a("")

    a("## 1. 食譜使用了、但詞表裡沒有的代號")
    a("")
    if not rep.missing_vocab:
        a("沒有。所有實際用到的食材、技法、工具、火候、單位、菜系、味型代號都在網站詞表裡（菜名 `dish/…` 本身沒有獨立詞表，不列入）。")
    else:
        a("下列代號出現在食譜裡，但網站 `vocab/` 對應表沒有這一條。建置網站時多半只會警告或顯示原文，分析時也對不到中文名。")
        a("")
        a("| 種類 | 代號 | 出現食譜 | 建議 |")
        a("|---|---|---|---|")
        suggest_by_id = {
            "ing/sugar": "食譜改用已有的 `ing/white_sugar`（砂糖），或若要保留通用「糖」就補進詞表並設 broader。",
            "ing/tomato_paste": "若是普通番茄膏，補進詞表；若其實是雙倍濃縮，改用已有的 `ing/tomato_paste_double`。",
            "ing/coix_seed": "補進詞表（薏仁），這是四神湯的主料之一。",
            "ing/euryale_seed": "補進詞表（芡實），這是四神湯的主料之一。",
            "ing/huai_shan": "補進詞表（淮山／山藥），這是四神湯的主料之一。",
            "ing/lotus_seed": "補進詞表（蓮子），這是四神湯的主料之一。",
            "ing/poria_cocos": "補進詞表（茯苓），這是四神湯的主料之一。",
            "ing/garlic_crisp": "補進詞表（蒜酥／炸蒜），或改為現有蒜與油的組合並在步驟說明。",
            "tech/mix": "若只是把材料拌勻，改用 `tech/combine` 或 `tech/toss`；若是獨立技法就補進詞表。",
            "tech/portion": "若只是分裝／盛出，改用 `tech/plate` 或 `tech/combine`；否則補進詞表。",
            "tech/soak": "若是洗切前浸泡，改用已有的 `tech/wash_soak`；否則補進詞表。",
            "tool/pot": "改成較具體的既有工具（`tool/stock_pot`、`tool/heavy_pot` 或 `tool/saucepan`），避免「鍋」太寬。",
            "tool/board": "若是砧板，補進 `vocab/tools.yaml`（例如 `tool/cutting_board`），不要與 `tool/knife` 混用。",
            "bunch": "若指「一把」，改用已有單位 `handful`；若只是約略描述，改放 `qty.qualitative`。",
            "pinch": "「一撮」建議改放 `qty.qualitative`，不必自創單位；若要保留計量單位，再補進 `vocab/units.yaml`。",
        }
        suggest_by_kind = {
            "ing": "補進 `vocab/ingredients.yaml`，或改食譜改用已有的近義代號。先核對是不是同一樣東西再合併。",
            "tech": "補進 `vocab/techniques.yaml`，或改成現有技法。",
            "tool": "補進 `vocab/tools.yaml`，或改成較具體的既有工具。",
            "unit": "補進 `vocab/units.yaml`。若其實是「少許／一把」這類描述，應改放 `qty.qualitative`，不要自創單位。",
            "heat": "補進 `vocab/heat.yaml`，或改用既有火候層級。",
            "cut": "補進 `vocab/cuts.yaml`，或改用既有刀工。",
            "cuisine": "補進 `vocab/cuisines.yaml`。",
            "region": "補進 `vocab/cuisines.yaml` 的 region 軸。",
            "flavor": "補進 `vocab/flavor_templates.yaml`，或把 `flavor_template.ref` 改成現有味型。",
        }
        for item in rep.missing_vocab:
            kind = item["id"].split("/")[0] if "/" in item["id"] else item.get("kind", "")
            recs = "、".join(item["recipes"][:8]) + ("…" if len(item["recipes"]) > 8 else "")
            rec = suggest_by_id.get(item["id"]) or suggest_by_kind.get(kind, "補進對應詞表，或改用已有代號。")
            a(f"| {kind} | `{item['id']}` | {recs}（{len(item['recipes'])}） | {rec} |")
    a("")

    a("## 2. 缺單位或缺量的食材")
    a("")
    if not rep.missing_qty and not rep.qualitative_in_raw_only:
        a("沒有。")
    else:
        if rep.missing_qty:
            a("以下列項沒有數值（`value`／`min`／`max`），也沒有 `qualitative`（適量、少許等）。部分已在 `status: missing` 標明來源沒寫，這是合理的；有些則是來源寫了「少許／適量」，但沒填入 `qualitative` 欄。")
            a("")
            a("| 食譜 | 列 | 名稱 | 狀態 | 原文 | 所屬子食譜 | 建議 |")
            a("|---|---|---|---|---|---|---|")
            for x in rep.missing_qty:
                rec = "若來源確實沒寫量，維持 `status: missing` 即可，不必編造數字。若原文是「少許／適量／一些」，請把這句放進 `qty.qualitative`，分析時才能把「有用到但未計量」與「欄位缺漏」分開。"
                raw = (x.get("raw") or "").replace("|", "／")
                a(f"| {x['slug']} | `{x['row_id']}` | {x['label']} | {x.get('status') or ''} | {raw} | {x.get('comp') or '（主食譜）'} | {rec} |")
            a("")
        if rep.qualitative_in_raw_only:
            a("以下列項的 `raw_text` 看起來是「少許／適量」之類，但 `qualitative` 是空的，也沒有數值：")
            a("")
            for x in rep.qualitative_in_raw_only:
                a(f"- {x['slug']} `{x['row_id']}` {x['label']}：`{x['raw']}`")
            a("")
            a("建議：把描述移到或同步寫進 `qty.qualitative`，不要只留在原文裡。")
    a("")

    a("## 3. 各檔欄位格式不一致之處")
    a("")
    if not rep.schema_issues:
        a("沒有明顯的結構衝突。")
    else:
        grouped = defaultdict(list)
        for it in rep.schema_issues:
            grouped[it["category"]].append(it)
        for cat, items in grouped.items():
            a(f"### {cat}")
            a("")
            for it in items:
                where = f"（{it['where']}）" if it.get("where") else ""
                a(f"- {it['detail']}{where}")
            a("")

    a("## 4. 重複或同義的詞表條目")
    a("")
    if not rep.synonyms:
        a("沒有發現中文主名重複或別名衝突。")
    else:
        a("下列是網站 `vocab/ingredients.yaml` 裡看起來容易混用的條目。**請先人工確認是不是同一樣東西**，不要直接合併（豬大腸與豬小腸就必須分開）。")
        a("")
        for it in rep.synonyms:
            if it["type"] == "相同中文名、不同代號":
                ids = "、".join(f"`{i}`" for i in it["ids"])
                a(f"- **{it['zh']}** 同時是 {ids} 的主名。{it['suggest']}")
            elif it["type"] == "別名等於另一條的主名":
                a(f"- `{it['id']}`（{it['zh']}）的別名「{it['alt']}」正好是 `{it['other_id']}` 的主名。{it['suggest']}")
            elif it["type"] == "多條共用同一個別名":
                ids = "、".join(f"`{i}`" for i in it["ids"])
                a(f"- 別名「{it['alt']}」同時出現在 {ids}。{it['suggest']}")
        a("")

    a("## 5. 兩份詞表的差異（網站 `vocab/` 與 `cooking-system/vocab/`）")
    a("")
    a("匯出與網站都以網站倉庫的詞表為準。`cooking-system/vocab/` 是流程端的一份複本，目前並非完全同步。")
    a("")
    for it in rep.vocab_diff:
        st = it["status"]
        if st == "identical":
            a(f"- `{it['file']}`：兩份相同。")
        elif st == "only_site":
            a(f"- `{it['file']}`：只存在網站詞表。{it.get('note') or ''} 建議：不必強行複製到流程端，除非流程也要用。")
        elif st == "only_system":
            a(f"- `{it['file']}`：只存在 cooking-system 詞表。建議：確認是不是過期檔，或應同步到網站。")
        elif st == "missing_dir":
            a("- 找不到 `/workspace/cooking-system/vocab`，這一段略過。")
        elif st == "different":
            a(f"- `{it['file']}`：**內容不同**。網站獨有代號 {len(it.get('only_site') or [])} 個，流程端獨有 {len(it.get('only_system') or [])} 個，同一代號但欄位不同 {len(it.get('changed') or [])} 個。")
            if it.get("only_site"):
                a("  - 只在網站：" + "、".join(f"`{x}`" for x in it["only_site"][:20]))
            if it.get("only_system"):
                a("  - 只在流程端：" + "、".join(f"`{x}`" for x in it["only_system"][:20]))
            for ch in (it.get("changed") or [])[:20]:
                bits = []
                for k, v in ch["diffs"].items():
                    bits.append(f"{k}：網站 {v['site']!r}／流程端 {v['system']!r}")
                a(f"  - `{ch['id']}`：" + "；".join(bits))
            if it.get("changed") and all("zh" in (ch.get("diffs") or {}) or "alt" in (ch.get("diffs") or {}) for ch in it["changed"][:3]):
                a("  - 建議：以網站詞表的台灣用語為主名（例如米酒、汆燙、盛盤），流程端若還停在大陸用語，應對齊網站，或明白標示「流程端是未套用台灣用語的底稿」，避免兩邊越差越遠。新增食材時兩份要一起改。")
    a("")

    a("## 6. 未上架或示範檔是否應排除")
    a("")
    a("資料庫收錄 `recipes/` 裡的**全部** YAML，用欄位區分，不刪檔。示範查詢預設只看 `is_published = TRUE`。")
    a("")
    parked = inclusion.get("unpublished") or []
    western = inclusion.get("western_published") or []
    a(f"- **未上架**（檔案在 `recipes/`，但不在 `site/order.yaml`，網站不會列出）：{len(parked)} 道。目前：{('、'.join(parked) if parked else '無')}。")
    if parked:
        a("  - 建議：留在資料庫並維持 `is_published = FALSE`。像榨菜肉絲湯這種因資料不足而停放的，不要拿來算菜系平均值。等補齊並寫進 `order.yaml` 再納入分析。")
    a(f"- **已上架的歐美經典菜**（目前都是早期試做／教材示範，不是後來 380 道清單那一批）：{len(western)} 道。目前：{('、'.join(western) if western else '無')}。")
    a("  - 建議：**不要從資料庫拿掉**，它們是合法、已上架的食譜，也是以後做中西比較的種子資料。分析菜系差異時，用 `cuisine_family` 分開看即可。現在歐美、日本、韓國的樣本都還少，等到大約 100 道再做分析頁比較穩妥（這與先前對你說的一致）。")
    a("- 班尼迪克蛋有遞迴子食譜（澄清奶油 → 荷蘭醬 → 組裝），適合用來檢查階層有沒有匯出正確，不應排除。")
    a("- 之後若要更細的分批（例如「試跑 50 道」對上「清單新上架」），建議另加手動的 `cohort` 標籤，不要只靠檔名猜測。")
    a("")

    a("## 建議彙整（都不執行，等你點頭）")
    a("")
    a("1. 把缺漏的食材、技法、工具、單位補進網站 `vocab/`，或把食譜改成已有代號；先核對再合併。")
    a("2. 來源寫「少許／適量」的，補上 `qty.qualitative`；來源真的沒寫量的，維持 `status: missing`，不要編造。")
    a("3. 統一少數不一致：`role: 配料` 改為 `輔料`（若語意相同）；`flavor_template` 新菜要不要填，訂一個規則（現在約一半的檔沒有這個欄位）。")
    a("4. 清理同名異碼的食材（米酒、醬油、紅蘿蔔、酸菜等），用 `broader` 表達從屬，主名不要重複。")
    a("5. 決定兩份詞表的關係：以網站為準、流程端定期同步，或明白標示流程端是未轉換用語的底稿。")
    a("6. 分析時過濾 `is_published`；歐美示範菜保留在庫，用 `cuisine_family` 分組，先不要做分析頁。")
    a("")
    return "\n".join(lines) + "\n"


def format_table(headers, rows) -> str:
    if not rows:
        return "（沒有列）\n"
    cols = list(headers)
    data = [tuple("" if r[c] is None else str(r[c]) for c in cols) for r in rows]
    widths = [max(len(str(c)), max((len(row[i]) for row in data), default=0)) for i, c in enumerate(cols)]
    def fmt(vals):
        return "| " + " | ".join(str(v).ljust(widths[i]) for i, v in enumerate(vals)) + " |"
    lines = [fmt(cols), "| " + " | ".join("-" * widths[i] for i in range(len(cols))) + " |"]
    for row in data:
        lines.append(fmt(row))
    return "\n".join(lines) + "\n"


def rows_from_cursor(con, engine, sql):
    cur = con.execute(sql)
    desc = cur.description or []
    cols = [d[0] for d in desc]
    out = []
    for tup in cur.fetchall():
        out.append({cols[i]: tup[i] for i in range(len(cols))})
    return cols, out


def run_demo_queries(con, engine, out_path: Path, meta: dict):
    sections = []
    sections.append("# 示範查詢結果")
    sections.append("")
    sections.append(f"- 產生時間：{meta['exported_at']}")
    sections.append(f"- 資料庫：`{meta['db_path']}`")
    sections.append(f"- 範圍：已上架食譜（`is_published = TRUE`），當時共 {meta['n_published']} 道。")
    sections.append("- 食材相似度排除 `ing/water`；同一列若有「或選」多個代號，只取第一個。")
    sections.append("- 樣本少的菜系百分比波動會很大，這份只是示範，不是分析頁。")
    sections.append("")

    queries = [
        ("Q1 各菜系家族的烹法占比",
         "一道菜若用到該類的任一技法就計入，因此各列百分比加總可以超過 100%。分組規則與網站「找菜」相同：只算烹調或收尾技法（不含切配、清洗、醃漬），並沿 broader 對到大類（例如紅燒算進燉滷燒燜）。",
         """
WITH pub AS (SELECT * FROM recipes WHERE is_published),
mapped AS (
  SELECT DISTINCT s.recipe_id, p.cuisine_family, g.group_name AS technique_group
  FROM recipe_steps s
  JOIN pub p ON p.recipe_id = s.recipe_id
  JOIN technique_group_resolved g ON g.technique_id = s.technique_id
),
tot AS (SELECT cuisine_family, COUNT(*) AS n_recipes FROM pub GROUP BY 1)
SELECT m.cuisine_family AS "菜系家族", m.technique_group AS "做法",
       COUNT(DISTINCT m.recipe_id) AS "道數", t.n_recipes AS "家族總道數",
       ROUND(100.0 * COUNT(DISTINCT m.recipe_id) / t.n_recipes, 1) AS "占比%"
FROM mapped m
JOIN tot t ON t.cuisine_family = m.cuisine_family
GROUP BY 1, 2, 4
ORDER BY t.n_recipes DESC, m.cuisine_family, 5 DESC, m.technique_group
         """),
        ("Q2 各主要菜系的烹法占比",
         "依 `primary_cuisine` 細分。道數很少的菜系（例如只有 1 道）百分比不要當成穩定結論。",
         """
WITH pub AS (SELECT * FROM recipes WHERE is_published),
mapped AS (
  SELECT DISTINCT s.recipe_id, p.primary_cuisine_id, p.primary_cuisine_zh, g.group_name AS technique_group
  FROM recipe_steps s
  JOIN pub p ON p.recipe_id = s.recipe_id
  JOIN technique_group_resolved g ON g.technique_id = s.technique_id
),
tot AS (SELECT primary_cuisine_id, COUNT(*) AS n_recipes FROM pub GROUP BY 1)
SELECT m.primary_cuisine_zh AS "菜系", m.technique_group AS "做法",
       COUNT(DISTINCT m.recipe_id) AS "道數", t.n_recipes AS "該菜系總道數",
       ROUND(100.0 * COUNT(DISTINCT m.recipe_id) / t.n_recipes, 1) AS "占比%"
FROM mapped m
JOIN tot t ON t.primary_cuisine_id = m.primary_cuisine_id
GROUP BY 1, 2, 4, m.primary_cuisine_id
ORDER BY t.n_recipes DESC, m.primary_cuisine_zh, 5 DESC
         """),
        ("Q3 各菜系家族最常用的調味料",
         "角色為「調料」或「香料」；同一道菜同一個代號只算一次。每個家族列出前 8 名。",
         """
WITH pub AS (SELECT * FROM recipes WHERE is_published),
used AS (
  SELECT DISTINCT i.recipe_id, p.cuisine_family, COALESCE(i.concept_canonical, i.concept_id) AS concept_id
  FROM recipe_ingredients i
  JOIN pub p ON p.recipe_id = i.recipe_id
  WHERE i.role IN ('調料', '香料') AND i.concept_id IS NOT NULL AND i.or_index = 0
),
ranked AS (
  SELECT u.cuisine_family, u.concept_id, COALESCE(d.zh, u.concept_id) AS ingredient_zh,
         COUNT(*) AS n_recipes,
         ROW_NUMBER() OVER (PARTITION BY u.cuisine_family ORDER BY COUNT(*) DESC, u.concept_id) AS rk
  FROM used u
  LEFT JOIN dim_ingredients d ON d.id = u.concept_id
  GROUP BY 1, 2, 3
)
SELECT cuisine_family AS "菜系家族", rk AS "名次", ingredient_zh AS "調味料",
       concept_id AS "代號", n_recipes AS "出現道數"
FROM ranked
WHERE rk <= 8
ORDER BY cuisine_family, rk
         """),
        ("Q4 各菜系家族的平均食材數",
         "`平均獨特食材` 不含水，並把同一道菜重複出現的代號算一次。`平均列數` 是食譜裡的食材列數（含水、含子食譜）。",
         """
SELECT cuisine_family AS "菜系家族", COUNT(*) AS "道數",
       ROUND(AVG(n_ingredient_rows), 1) AS "平均列數",
       ROUND(AVG(n_ingredient_concepts), 1) AS "平均獨特食材（不含水）",
       MIN(n_ingredient_concepts) AS "最少",
       MAX(n_ingredient_concepts) AS "最多",
       ROUND(AVG(total_min), 1) AS "平均總時間（分）"
FROM recipes
WHERE is_published
GROUP BY 1
ORDER BY 2 DESC, 1
         """),
        ("Q4b 各主要菜系的平均食材數",
         "",
         """
SELECT primary_cuisine_zh AS "菜系", COUNT(*) AS "道數",
       ROUND(AVG(n_ingredient_concepts), 1) AS "平均獨特食材（不含水）",
       ROUND(AVG(total_min), 1) AS "平均總時間（分）"
FROM recipes
WHERE is_published
GROUP BY 1
ORDER BY 2 DESC, 1
         """),
        ("Q5 兩道菜的食材 Jaccard 相似度前 10 名",
         "Jaccard = 交集 ÷ 聯集。排除水；或選食材只取第一個代號。數值接近 1 表示用料高度重疊。",
         """
WITH base AS (
  SELECT DISTINCT r.recipe_id, r.name_zh, r.cuisine_family, COALESCE(i.concept_canonical, i.concept_id) AS concept_id
  FROM recipes r
  JOIN recipe_ingredients i ON i.recipe_id = r.recipe_id
  WHERE r.is_published AND COALESCE(i.concept_canonical, i.concept_id) IS NOT NULL
    AND COALESCE(i.concept_canonical, i.concept_id) <> 'ing/water' AND i.or_index = 0
),
sizes AS (SELECT recipe_id, COUNT(*) AS n FROM base GROUP BY 1),
pairs AS (
  SELECT a.recipe_id AS a_id, b.recipe_id AS b_id, COUNT(*) AS intersection
  FROM base a
  JOIN base b ON a.concept_id = b.concept_id AND a.recipe_id < b.recipe_id
  GROUP BY 1, 2
)
SELECT a.name_zh AS "菜A", b.name_zh AS "菜B",
       a.cuisine_family AS "家族A", b.cuisine_family AS "家族B",
       p.intersection AS "交集",
       sa.n + sb.n - p.intersection AS "聯集",
       ROUND(p.intersection * 1.0 / (sa.n + sb.n - p.intersection), 3) AS "Jaccard"
FROM pairs p
JOIN recipes a ON a.recipe_id = p.a_id
JOIN recipes b ON b.recipe_id = p.b_id
JOIN sizes sa ON sa.recipe_id = p.a_id
JOIN sizes sb ON sb.recipe_id = p.b_id
ORDER BY 7 DESC, 1, 2
LIMIT 10
         """),
    ]

    for title, note, sql in queries:
        sections.append(f"## {title}")
        sections.append("")
        if note:
            sections.append(note)
            sections.append("")
        try:
            cols, rows = rows_from_cursor(con, engine, sql)
            sections.append(format_table(cols, rows))
        except Exception as e:
            sections.append(f"查詢失敗：{e}\n")
        sections.append("")

    text = "\n".join(sections)
    out_path.write_text(text, encoding="utf-8")
    return text


def main(argv=None):
    ap = argparse.ArgumentParser(description="匯出食譜分析資料庫（不修改食譜）")
    ap.add_argument("--root", type=Path, default=repo_root(), help="cooking-lab-recipes 倉庫根目錄")
    ap.add_argument("--db", type=Path, default=DEFAULT_DB, help="資料庫輸出路徑")
    ap.add_argument("--system-vocab", type=Path, default=DEFAULT_SYSTEM_VOCAB)
    ap.add_argument("--report", type=Path, default=None, help="一致性報告路徑（預設與資料庫同目錄）")
    ap.add_argument("--demo-out", type=Path, default=None, help="示範查詢結果路徑")
    ap.add_argument("--no-demo", action="store_true")
    args = ap.parse_args(argv)

    root = args.root.resolve()
    recipes_dir = root / "recipes"
    vocab_dir = root / "vocab"
    if not recipes_dir.is_dir() or not vocab_dir.is_dir():
        print(f"找不到 recipes/ 或 vocab/：{root}", file=sys.stderr)
        return 2

    site_vocab = load_site_vocab(vocab_dir)
    ings_vocab = (site_vocab["files"].get("ingredients.yaml") or {}).get("concepts") or []
    ings_by_id = {c["id"]: c for c in ings_vocab if c.get("id")}
    techs_vocab = (site_vocab["files"].get("techniques.yaml") or {}).get("concepts") or []
    cuts_vocab = (site_vocab["files"].get("cuts.yaml") or {}).get("concepts") or []
    tools_vocab = (site_vocab["files"].get("tools.yaml") or {}).get("concepts") or []
    units_vocab = (site_vocab["files"].get("units.yaml") or {}).get("units") or []
    heat_vocab = site_vocab["files"].get("heat.yaml") or {}
    flavor_vocab = (site_vocab["files"].get("flavor_templates.yaml") or {}).get("templates") or []
    cui_vocab = site_vocab["files"].get("cuisines.yaml") or {}
    cuisines_by_id = {}
    walk_vocab_entries(cui_vocab, cuisines_by_id)

    plan = load_yaml(root / "site" / "plan.yaml") or {}
    west = set(plan.get("west_cuisines") or WEST_FALLBACK)
    facets = load_yaml(root / "site" / "facets.yaml") or {}
    cuisine_labels = facets.get("cuisine_labels") or {}
    order = load_yaml(root / "site" / "order.yaml") or []
    published_slugs = set(order)

    content_by_id = {}
    content_dir = root / "site" / "content"
    if content_dir.is_dir():
        for p in content_dir.glob("*.yaml"):
            content_by_id[p.name[: -len(".yaml")]] = load_yaml(p) or {}

    unit_ids = {u["id"] for u in units_vocab}
    vocab_ids = set(site_vocab["all"]) | unit_ids

    rep = Report()
    rep.synonyms = find_synonyms(ings_vocab)
    rep.vocab_diff = vocab_diff_section(site_vocab, args.system_vocab)

    # schema: synonym-like already; also technique duplicate zh
    t_by_zh = defaultdict(list)
    for t in techs_vocab:
        t_by_zh[t.get("zh")].append(t["id"])
    for zh, ids in t_by_zh.items():
        if zh and len(ids) > 1:
            rep.synonyms.append({
                "type": "相同中文名、不同代號",
                "zh": zh,
                "ids": ids,
                "broader": [],
                "suggest": "技法主名重複時，步驟統計會混在一起，應分開命名或合併代號。",
            })

    flavor_key_missing = []
    flavor_null = []
    no_variant = []
    no_zh_hans = []
    no_total_min = []
    role_peiliao = []
    list_concepts = []
    unknown_units = defaultdict(list)
    used_missing = defaultdict(set)
    unpublished = []
    western_published = []

    recipe_rows = []
    cuisine_rows = []
    source_rows = []
    component_rows = []
    ingredient_rows = []
    state_rows = []
    step_rows = []
    io_rows = []
    completion_rows = []

    files = sorted(recipes_dir.glob("*.yaml"))
    for path in files:
        try:
            d = load_yaml(path)
        except Exception as e:
            rep.parse_errors.append((path.name, str(e)))
            continue
        if not isinstance(d, dict) or "recipe" not in d:
            rep.parse_errors.append((path.name, "不是預期的食譜 YAML"))
            continue
        r = d["recipe"]
        rid = r.get("id") or path.stem
        slug = rid.split(".")[0]
        name = r.get("name") or {}
        notes = d.get("notes") if isinstance(d.get("notes"), dict) else {}
        servings = r.get("servings") if isinstance(r.get("servings"), dict) else {"value": r.get("servings")}
        cuisine_items = r.get("cuisine") or []
        prim_c = primary_axis(cuisine_items, "cuisine/")
        prim_reg = primary_axis(cuisine_items, "region/")
        prim_cid = (prim_c or {}).get("id")
        prim_rid = (prim_reg or {}).get("id")
        family = cuisine_family(prim_cid, west, cuisines_by_id)
        is_pub = slug in published_slugs
        if not is_pub:
            unpublished.append(f"{slug}（{name.get('zh_hant') or rid}）")
        if is_pub and family == "歐美經典":
            western_published.append(f"{name.get('zh_hant') or slug}")

        ft = r.get("flavor_template")
        has_ft_key = "flavor_template" in r
        if not has_ft_key:
            flavor_key_missing.append(slug)
        elif not ft:
            flavor_null.append(slug)
        ft_id = ft.get("ref") if isinstance(ft, dict) else (ft if isinstance(ft, str) else None)
        if not r.get("variant"):
            no_variant.append(slug)
        if "zh_hans" not in name:
            no_zh_hans.append(slug)
        if notes.get("total_min") in (None, ""):
            no_total_min.append(slug)

        ov = content_by_id.get(rid) or {}
        spice_mode = (ov.get("spice") or {}).get("mode")

        comps, ings, states, actions = flatten_recipe(d)
        # counts
        n_rows = 0
        concepts = set()
        for ing in ings:
            n_rows += 1
            clist = as_list(ing.get("concept"))
            if len(clist) > 1:
                list_concepts.append((slug, ing.get("id"), ing.get("label"), clist))
            for idx, cpt in enumerate(clist or [None]):
                if idx == 0 and cpt and cpt not in JACCARD_EXCLUDE:
                    concepts.add(cpt)
            if ing.get("role") == "配料":
                role_peiliao.append(f"{slug} {ing.get('id')} {ing.get('label')}")
            q = ing.get("qty") if isinstance(ing.get("qty"), dict) else {}
            unit = q.get("unit")
            if unit and unit not in unit_ids:
                unknown_units[unit].append(slug)
            has_amt = q.get("value") is not None or q.get("min") is not None or q.get("max") is not None
            if not has_amt and not q.get("qualitative"):
                rec = {
                    "slug": slug, "row_id": ing.get("id"), "label": ing.get("label"),
                    "status": q.get("status"), "raw": q.get("raw_text"),
                    "comp": ing.get("_component_id"),
                }
                rep.missing_qty.append(rec)
                if looks_qualitative(q.get("raw_text")):
                    rep.qualitative_in_raw_only.append(rec)

        ordered = topo_actions(actions)
        global_seq = {a["id"]: i + 1 for i, a in enumerate(ordered)}

        recipe_rows.append({
            "recipe_id": rid,
            "slug": slug,
            "file_name": path.name,
            "schema_version": d.get("schema_version"),
            "version": r.get("version"),
            "kind": r.get("kind"),
            "dish_concept": r.get("dish_concept"),
            "name_zh": name.get("zh_hant"),
            "name_zh_hans": name.get("zh_hans"),
            "name_en": name.get("en"),
            "variant": r.get("variant"),
            "summary": r.get("summary"),
            "primary_cuisine_id": prim_cid,
            "primary_cuisine_zh": cuisine_label((cuisines_by_id.get(prim_cid) or {}).get("zh"), cuisine_labels) if prim_cid else None,
            "primary_region_id": prim_rid,
            "primary_region_zh": (cuisines_by_id.get(prim_rid) or {}).get("zh") if prim_rid else None,
            "cuisine_family": family,
            "flavor_template_id": ft_id,
            "servings": to_float(servings.get("value")),
            "servings_status": servings.get("status"),
            "servings_note": servings.get("note") or servings.get("raw_text"),
            "status": r.get("status"),
            "extracted_by": dumps(r.get("extracted_by") or []),
            "is_published": is_pub,
            "total_min": to_int(notes.get("total_min")),
            "time_basis": notes.get("time_basis"),
            "spice_mode": spice_mode,
            "n_ingredient_rows": n_rows,
            "n_ingredient_concepts": len(concepts),
            "n_steps": len(actions),
            "n_components": len(comps),
            "has_flavor_template_key": has_ft_key,
        })

        for c in cuisine_items:
            cid = c.get("id")
            axis = "region" if (cid or "").startswith("region/") else "cuisine"
            is_pri = (axis == "cuisine" and cid == prim_cid) or (axis == "region" and cid == prim_rid)
            cuisine_rows.append({
                "recipe_id": rid, "cuisine_id": cid, "axis": axis,
                "claim": c.get("claim"), "basis": c.get("basis"),
                "evidence": c.get("evidence"), "is_primary": bool(is_pri),
            })
        seen_src = set()
        def walk_sources(obj):
            rec = obj.get("recipe") or {}
            for s in rec.get("sources") or []:
                sid = s.get("id")
                if sid in seen_src:
                    continue
                seen_src.add(sid)
                source_rows.append({
                    "recipe_id": rid, "source_id": sid, "title": s.get("title"),
                    "url": s.get("url"), "level": s.get("level"), "type": s.get("type"),
                    "accessed": s.get("accessed"), "note": s.get("note"),
                })
            for c in obj.get("components") or []:
                walk_sources(c.get("definition") or {})
        walk_sources(d)

        for c in comps:
            component_rows.append({"recipe_id": rid, **c})

        for ing in ings:
            clist = as_list(ing.get("concept")) or [None]
            q = ing.get("qty") if isinstance(ing.get("qty"), dict) else {}
            is_or = len(clist) > 1
            for idx, cpt in enumerate(clist):
                ingredient_rows.append({
                    "recipe_id": rid,
                    "component_id": ing.get("_component_id"),
                    "ingredient_row_id": ing.get("id"),
                    "concept_id": cpt,
                    "concept_canonical": resolve_alias(cpt, ings_by_id),
                    "is_or_choice": is_or,
                    "or_index": idx,
                    "label": ing.get("label"),
                    "role": ing.get("role"),
                    "form": ing.get("form"),
                    "product": bool(ing.get("product")) if ing.get("product") is not None else None,
                    "qty_value": to_float(q.get("value")),
                    "qty_min": to_float(q.get("min")),
                    "qty_max": to_float(q.get("max")),
                    "qty_unit": q.get("unit"),
                    "qty_raw_text": q.get("raw_text"),
                    "qty_qualitative": q.get("qualitative"),
                    "qty_status": q.get("status"),
                    "qty_evidence": q.get("evidence"),
                    "qty_note": q.get("note"),
                    "note": ing.get("note"),
                })

        for s in states:
            state_rows.append({
                "recipe_id": rid, "component_id": s.get("_component_id"),
                "state_id": s.get("id"), "label": s.get("label"), "role": s.get("role"),
            })

        file_seq_by_comp = defaultdict(int)
        for a in actions:
            comp = a.get("_component_id")
            file_seq_by_comp[comp] += 1
            p = a.get("params") or {}
            heat = p.get("heat") if isinstance(p.get("heat"), dict) else {}
            dur = p.get("duration") if isinstance(p.get("duration"), dict) else {}
            cs = p.get("cut_shape") or p.get("cut")
            cs = cs if isinstance(cs, dict) else {}
            temp = p.get("temperature") if isinstance(p.get("temperature"), dict) else {}
            step_rows.append({
                "recipe_id": rid,
                "component_id": comp,
                "action_id": a.get("id"),
                "seq_in_file": file_seq_by_comp[comp],
                "seq_global": global_seq.get(a.get("id")),
                "technique_id": a.get("technique"),
                "term": a.get("term"),
                "tool_id": a.get("tool"),
                "heat_level": heat.get("level"),
                "heat_raw": heat.get("raw"),
                "heat_evidence": heat.get("evidence"),
                "duration_min_s": to_float(dur.get("min_s")),
                "duration_max_s": to_float(dur.get("max_s")),
                "duration_raw": dur.get("raw"),
                "duration_is_guide": dur.get("is_guide"),
                "duration_status": dur.get("status"),
                "duration_evidence": dur.get("evidence"),
                "cut_id": cs.get("shape") or cs.get("id"),
                "cut_size_mm": dumps(cs.get("size_mm")) if isinstance(cs.get("size_mm"), (list, dict)) else cs.get("size_mm"),
                "cut_raw": cs.get("raw") or cs.get("raw_text"),
                "temperature_raw": temp.get("raw"),
                "temp_min_c": to_float(temp.get("min_c")),
                "temp_max_c": to_float(temp.get("max_c")),
                "note": a.get("note"),
                "inputs_json": dumps(a.get("inputs") or []),
                "outputs_json": dumps(a.get("outputs") or []),
            })
            for ref in a.get("inputs") or []:
                io_rows.append({"recipe_id": rid, "action_id": a.get("id"), "direction": "input", "ref_id": ref})
            for ref in a.get("outputs") or []:
                io_rows.append({"recipe_id": rid, "action_id": a.get("id"), "direction": "output", "ref_id": ref})
            for i, c in enumerate(a.get("completion") or []):
                completion_rows.append({
                    "recipe_id": rid, "action_id": a.get("id"), "seq": i + 1,
                    "observe": c.get("observe"), "target": c.get("target"),
                    "method": c.get("method"), "evidence": c.get("evidence"), "note": c.get("note"),
                })

        for iid, wheres in collect_used_ids(d).items():
            if iid in vocab_ids:
                continue
            if any(iid.startswith(p) for p in EXPECTED_MISSING_PREFIXES):
                continue
            # units used as bare ids (g, tbsp) already handled; skip dish
            used_missing[iid].add(slug)

    # units used but not in vocab already in unknown_units; also add to missing_vocab
    for unit, slugs in unknown_units.items():
        used_missing[unit] |= set(slugs)

    for iid, slugs in sorted(used_missing.items(), key=lambda x: x[0]):
        kind = iid.split("/")[0] if "/" in iid else "unit"
        rep.missing_vocab.append({"id": iid, "kind": kind, "recipes": sorted(slugs)})

    # schema issues summary
    n_files = len(files)
    if flavor_key_missing:
        rep.add_schema(
            "flavor_template 欄位",
            f"{len(flavor_key_missing)}／{n_files} 個檔沒有 `recipe.flavor_template` 這個欄位（多半是後來的家常菜批次）。另有 {len(flavor_null)} 個檔明確寫了 `flavor_template: null`。建議：新菜要嘛對照詞表填味型，要嘛統一寫 null，不要有的檔連欄位都沒有。",
            "例如：" + "、".join(flavor_key_missing[:8]) + ("…" if len(flavor_key_missing) > 8 else ""),
        )
    if no_variant:
        rep.add_schema("variant", f"{len(no_variant)} 個檔沒有 `recipe.variant`：{('、'.join(no_variant))}。建議補上版本說明（例如「義式教材版」），與其他檔一致。")
    if no_zh_hans:
        rep.add_schema("菜名語言欄", f"{len(no_zh_hans)} 個檔的 `name` 沒有 `zh_hans`（有的有英文、義大利文或法文）。網站用的是 `zh_hant`，不影響上架。建議：不是必須補簡體，但應在規格裡寫清楚哪些語言欄是必要的。", "、".join(no_zh_hans))
    if no_total_min:
        rep.add_schema("notes.total_min", f"{len(no_total_min)} 個檔沒有總時間：{('、'.join(no_total_min))}。網站建置會因此拒收（除非開發開關）。未上架的停放檔可以暫時沒有；要上架就必須補。")
    if role_peiliao:
        rep.add_schema("ingredients.role", f"{len(role_peiliao)} 列用了 `配料`，其他檔用的是 `輔料`。建議若語意相同就改成 `輔料`，否則在規格裡正式承認「配料」並寫進檢查器。", "、".join(role_peiliao))
    if list_concepts:
        examples = "；".join(f"{s} `{i}` {lab} → {c}" for s, i, lab, c in list_concepts)
        rep.add_schema(
            "ingredients.concept 型別",
            f"{len(list_concepts)} 列的 `concept` 是清單（表示「或選」），其餘都是單一代號。資料庫已展開成多列，並標 `is_or_choice`。建議在規格裡正式允許這種寫法，或改成明確的 or 欄位。",
            examples,
        )
    rep.add_schema(
        "其他歷史欄位（不一定要改）",
        "部分早期檔有 `changelog`、`catalog`（中國烹飪協會名錄），後來的家常菜批次多半沒有；`notes` 底下還有許多僅出現一两次的說明欄（例如 hollandaise_holding_home）。建議保持彈性，分析時不要假設每道菜都有這些欄。辣度寫在 `site/content/*.yaml` 的 `spice.mode`，不在食譜 YAML，匯出時已一併讀入 `recipes.spice_mode`。",
    )
    if rep.parse_errors:
        rep.add_schema("無法解析的檔案", "、".join(f"{n}：{e}" for n, e in rep.parse_errors) + "。這次匯出已跳過這些檔，沒有改檔。")

    # write db
    con, engine, db_path = connect_db(args.db)
    create_tables(con, engine)

    dim_ing = dim_rows_from_concepts(ings_vocab)
    dim_tech = dim_rows_from_concepts(techs_vocab, extra_keys=["facets", "def"])
    phase_by_id = {t["id"]: (t.get("facets") or {}).get("phase") for t in techs_vocab if t.get("id")}
    for row in dim_tech:
        row["phase"] = phase_by_id.get(row["id"])
    dim_cut = dim_rows_from_concepts(cuts_vocab, extra_keys=["size_mm", "example"])
    dim_tool = dim_rows_from_concepts(tools_vocab)

    heat_rows = []
    for kind, key in (("level", "levels"), ("oil_level", "oil_levels")):
        for h in heat_vocab.get(key) or []:
            heat_rows.append({
                "id": h.get("id"), "kind": kind, "zh": h.get("zh"), "alt": dumps(h.get("alt") or []),
                "en": h.get("en"), "order": to_int(h.get("order")),
                "readings": dumps(h.get("readings")) if h.get("readings") is not None else None,
                "note": h.get("note"), "source": h.get("source"),
            })
    flavor_rows = []
    for t in flavor_vocab:
        flavor_rows.append({
            "id": t.get("id"), "zh": t.get("zh"), "kind": t.get("kind"),
            "cuisines": dumps(t.get("cuisines")), "main": dumps(t.get("main")),
            "required": dumps(t.get("required")), "common": dumps(t.get("common")),
            "order": dumps(t.get("order")), "example_dishes": dumps(t.get("example_dishes")),
            "ratios": dumps(t.get("ratios")), "source": t.get("source") if not isinstance(t.get("source"), (list, dict)) else dumps(t.get("source")),
        })
    cui_rows = []
    for axis, key in (("tradition", "tradition"), ("region", "region")):
        block = cui_vocab.get(key) or {}
        for c in block.get("concepts") or []:
            cui_rows.append({
                "id": c.get("id"), "axis": axis, "zh": c.get("zh"), "alt": dumps(c.get("alt") or []),
                "en": c.get("en"), "group": c.get("group"), "broader": c.get("broader"),
                "note": c.get("note"), "source": c.get("source"),
            })
    unit_rows = []
    for u in units_vocab:
        unit_rows.append({
            "id": u.get("id"), "zh": u.get("zh"), "dim": u.get("dim"),
            "conv": dumps(u.get("conv")), "note": u.get("note"),
        })

    tg_rows, ti_rows = [], []
    for g in facets.get("technique_groups") or []:
        for mid in g.get("match") or []:
            tg_rows.append({"technique_id": mid, "group_name": g.get("name")})
    for tid in facets.get("technique_ignore") or []:
        ti_rows.append({"technique_id": tid})

    insert_rows(con, engine, "dim_ingredients", dim_ing, ["id","zh","alt","en","broader","alias_of","note","source","extra_json"])
    insert_rows(con, engine, "dim_techniques", dim_tech, ["id","zh","alt","en","broader","phase","facets","def","source","extra_json"])
    insert_rows(con, engine, "dim_cuts", dim_cut, ["id","zh","alt","en","size_mm","example","source","extra_json"])
    insert_rows(con, engine, "dim_heat", heat_rows, ["id","kind","zh","alt","en","order","readings","note","source"])
    insert_rows(con, engine, "dim_flavor_templates", flavor_rows, ["id","zh","kind","cuisines","main","required","common","order","example_dishes","ratios","source"])
    insert_rows(con, engine, "dim_cuisines", cui_rows, ["id","axis","zh","alt","en","group","broader","note","source"])
    insert_rows(con, engine, "dim_units", unit_rows, ["id","zh","dim","conv","note"])
    insert_rows(con, engine, "dim_tools", dim_tool, ["id","zh","alt","en","note","extra_json"])
    insert_rows(con, engine, "technique_groups", tg_rows, ["technique_id","group_name"])
    insert_rows(con, engine, "technique_ignore", ti_rows, ["technique_id"])

    broader_map = {t["id"]: t.get("broader") for t in techs_vocab if t.get("id")}
    facets_by_id = {t["id"]: (t.get("facets") or {}) for t in techs_vocab if t.get("id")}
    group_pairs = [(g.get("name"), g.get("match") or []) for g in facets.get("technique_groups") or []]
    ignore_set = set(facets.get("technique_ignore") or [])
    resolved_rows = []
    for t in techs_vocab:
        tid = t.get("id")
        name = resolve_technique_group(tid, broader_map, facets_by_id, group_pairs, ignore_set)
        if name:
            resolved_rows.append({"technique_id": tid, "group_name": name})
    # 食譜用到、但不在詞表的技法（如 tech/mix）無法沿 broader 歸類，不列入
    insert_rows(con, engine, "technique_group_resolved", resolved_rows, ["technique_id", "group_name"])

    insert_rows(con, engine, "recipes", recipe_rows, [
        "recipe_id","slug","file_name","schema_version","version","kind","dish_concept",
        "name_zh","name_zh_hans","name_en","variant","summary",
        "primary_cuisine_id","primary_cuisine_zh","primary_region_id","primary_region_zh",
        "cuisine_family","flavor_template_id","servings","servings_status","servings_note",
        "status","extracted_by","is_published","total_min","time_basis","spice_mode",
        "n_ingredient_rows","n_ingredient_concepts","n_steps","n_components","has_flavor_template_key",
    ])
    insert_rows(con, engine, "recipe_cuisines", cuisine_rows, ["recipe_id","cuisine_id","axis","claim","basis","evidence","is_primary"])
    insert_rows(con, engine, "recipe_sources", source_rows, ["recipe_id","source_id","title","url","level","type","accessed","note"])
    insert_rows(con, engine, "recipe_components", component_rows, [
        "recipe_id","component_id","parent_component_id","depth","name_zh","kind",
        "definition_recipe_id","output_as","make_ahead","shelf_life","call_ref","call_version","scale","servings","note",
    ])
    insert_rows(con, engine, "recipe_ingredients", ingredient_rows, [
        "recipe_id","component_id","ingredient_row_id","concept_id","concept_canonical","is_or_choice","or_index",
        "label","role","form","product","qty_value","qty_min","qty_max","qty_unit",
        "qty_raw_text","qty_qualitative","qty_status","qty_evidence","qty_note","note",
    ])
    insert_rows(con, engine, "recipe_states", state_rows, ["recipe_id","component_id","state_id","label","role"])
    insert_rows(con, engine, "recipe_steps", step_rows, [
        "recipe_id","component_id","action_id","seq_in_file","seq_global","technique_id","term","tool_id",
        "heat_level","heat_raw","heat_evidence","duration_min_s","duration_max_s","duration_raw",
        "duration_is_guide","duration_status","duration_evidence","cut_id","cut_size_mm","cut_raw",
        "temperature_raw","temp_min_c","temp_max_c","note","inputs_json","outputs_json",
    ])
    insert_rows(con, engine, "recipe_step_io", io_rows, ["recipe_id","action_id","direction","ref_id"])
    insert_rows(con, engine, "recipe_step_completions", completion_rows, [
        "recipe_id","action_id","seq","observe","target","method","evidence","note",
    ])

    n_pub = sum(1 for r in recipe_rows if r["is_published"])
    meta = {
        "exported_at": now_label(),
        "engine": engine,
        "db_path": str(db_path),
        "repo_sha": git_sha(root),
        "n_recipe_files": len(recipe_rows),
        "n_published": n_pub,
        "recipes_root": str(recipes_dir),
        "vocab_root": str(vocab_dir),
    }
    insert_rows(con, engine, "export_meta", [meta], list(meta.keys()))
    con.execute("CREATE VIEW v_published_recipes AS SELECT * FROM recipes WHERE is_published")
    try:
        con.commit()
    except Exception:
        pass

    # table counts
    count_tables = [
        "recipes", "recipe_cuisines", "recipe_sources", "recipe_components",
        "recipe_ingredients", "recipe_states", "recipe_steps", "recipe_step_io",
        "recipe_step_completions", "dim_ingredients", "dim_techniques", "dim_cuts",
        "dim_heat", "dim_flavor_templates", "dim_cuisines", "dim_units", "dim_tools",
        "technique_groups", "technique_ignore", "technique_group_resolved", "export_meta",
    ]
    counts = {}
    for t in count_tables:
        cur = con.execute(f"SELECT COUNT(*) FROM {t}")
        counts[t] = cur.fetchone()[0]

    report_dir = db_path.parent
    report_path = args.report or (report_dir / "consistency-report.md")
    inclusion = {"unpublished": unpublished, "western_published": western_published}
    report_path.write_text(build_report_md(rep, meta, inclusion), encoding="utf-8")

    demo_text = None
    demo_path = args.demo_out or (report_dir / "demo-queries.md")
    if not args.no_demo:
        demo_text = run_demo_queries(con, engine, demo_path, meta)

    con.close()

    print(f"引擎：{engine}")
    print(f"資料庫：{db_path}")
    print(f"一致性報告：{report_path}")
    if not args.no_demo:
        print(f"示範查詢：{demo_path}")
    print(f"食譜檔 {meta['n_recipe_files']}（已上架 {meta['n_published']}）")
    print("各表列數：")
    for t, n in counts.items():
        print(f"  {t}: {n}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
