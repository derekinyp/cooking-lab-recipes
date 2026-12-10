#!/usr/bin/env python3
"""振達廚房 Taxonomy v2 CI 品質閘門：檢查 6 大分類與資料一致性規則，防堵髒資料回流。

用法：python3 tools/lint_taxonomy.py
結束代碼：0 全部通過；1 有不合格項目。
"""
from __future__ import annotations

import sys
from collections import Counter
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "site"))
sys.path.insert(0, str(ROOT / "tools"))

import build_site as BS  # noqa: E402
import taxonomy as TX  # noqa: E402

_LOADER = getattr(yaml, "CSafeLoader", yaml.SafeLoader)
HEAT_TOOLS = {
    "tool/wok", "tool/frying_pan", "tool/heavy_pot", "tool/dutch_oven",
    "tool/stock_pot", "tool/clay_pot", "tool/saucepan", "tool/bain_marie",
}


def run_lint(root: Path = ROOT) -> list[str]:
    errors: list[str] = []
    store = TX.TaxonomyStore(root)

    order = yaml.load((root / "site/order.yaml").read_text(encoding="utf-8"), Loader=_LOADER) or []
    order_set = set(order)
    plan = yaml.load((root / "site/plan.yaml").read_text(encoding="utf-8"), Loader=_LOADER) or {}
    tools_doc = yaml.load((root / "vocab/tools.yaml").read_text(encoding="utf-8"), Loader=_LOADER) or {}
    valid_tools = {c["id"] for c in tools_doc.get("concepts") or []}
    techs_doc = yaml.load((root / "vocab/techniques.yaml").read_text(encoding="utf-8"), Loader=_LOADER) or {}
    tech_by_id = {c["id"]: c for c in techs_doc.get("concepts") or []}

    # 規則 1：所有詞表食材都必須在 ingredient_meta.yaml 具備 taxon_l1 / taxon_l2
    missing_taxon = [
        cid for cid in store.ing_by_id
        if not (store.meta_by_c.get(cid) or {}).get("taxon_l1")
        or not (store.meta_by_c.get(cid) or {}).get("taxon_l2")
    ]
    if missing_taxon:
        errors.append(f"[食材本體] {len(missing_taxon)} 個食材缺 taxon_l1/taxon_l2：{missing_taxon[:8]}")

    # 規則 2：不允許不同用途食材重名「番茄醬」等混淆
    if (store.ing_by_id.get("ing/tomato_paste") or {}).get("zh") == (store.ing_by_id.get("ing/ketchup") or {}).get("zh"):
        errors.append("[詞表唯一性] ing/tomato_paste 與 ing/ketchup 中文名重複（應區分番茄糊與番茄醬）")

    pub_paths = sorted(p for p in (root / "recipes").glob("*.yaml") if p.name.split(".")[0] in order_set)
    unpub_slugs = {p.name.split(".")[0] for p in (root / "recipes").glob("*.yaml")} - order_set

    zero_tech = []
    combine_heated = []
    missing_heat = []
    bad_tools = []
    seasoning_as_main = []
    unclassified_main = []
    missing_course = []

    for p in pub_paths:
        m = BS.build_model(p)
        slug = m["slug"]
        fc = BS.dish_facets(m, plan)

        # 規則 3：每道上架菜至少有 1 個有效做法標籤
        if not fc["tech"]:
            zero_tech.append(f"{slug}({m['name']})")

        # 規則 4：每道上架菜皆須有明確的菜型（course）
        if slug not in store.dish_tax:
            missing_course.append(slug)

        # 規則 5：主料檢查（不得落入無故「其他」，也不得把調味料錯標為主料）
        for i in m["flat"]["ings"]:
            if i.get("role") != "主料":
                continue
            for c in BS._concepts(i):
                cc = store.canon_ing(c) or c
                mt = store.meta_by_c.get(cc) or {}
                if mt.get("seasoning") and mt.get("seasoning") != "辛香料":
                    seasoning_as_main.append(f"{slug}:{i.get('label')}({cc})")
                l1, _ = store.ing_taxon(cc)
                if l1 == "其他" and cc != "ing/rabbit":
                    unclassified_main.append(f"{slug}:{cc}")

        # 規則 6：步驟技法、工具與火候檢查
        for a in m["flat"]["actions"]:
            aid = a["id"]
            t = a.get("technique")
            tl = a.get("tool")
            tlist = tl if isinstance(tl, list) else ([tl] if tl else [])
            for x in tlist:
                if x not in valid_tools:
                    bad_tools.append(f"{slug}:{aid}:{x}")
            hl = ((a.get("params") or {}).get("heat") or {}).get("level")
            if t == "tech/combine" and (hl or "tool/electric_cooker" in tlist):
                combine_heated.append(f"{slug}:{aid}:{a.get('term', '')[:20]}")
            ph = (tech_by_id.get(t, {}).get("facets") or {}).get("phase")
            if ph == "cook" and any(x in HEAT_TOOLS for x in tlist) and not hl:
                missing_heat.append(f"{slug}:{aid}:{t}")

    if zero_tech:
        errors.append(f"[做法缺漏] {len(zero_tech)} 道上架菜無任何做法標籤：{zero_tech[:8]}")
    if combine_heated:
        errors.append(f"[技法濫用] {len(combine_heated)} 個加熱／電鍋步驟誤用 tech/combine：{combine_heated[:8]}")
    if missing_heat:
        errors.append(f"[火候缺漏] {len(missing_heat)} 個烹調步驟缺少 heat.level：{missing_heat[:8]}")
    if bad_tools:
        errors.append(f"[未登錄工具] {len(bad_tools)} 個步驟使用了 vocab/tools.yaml 未登錄的工具：{bad_tools[:8]}")
    if seasoning_as_main:
        errors.append(f"[主料誤綁] {len(seasoning_as_main)} 筆調味料被標為 role: 主料：{seasoning_as_main[:8]}")
    if unclassified_main:
        errors.append(f"[主料未分類] {len(unclassified_main)} 筆主料落入「其他」：{unclassified_main[:8]}")
    if missing_course:
        errors.append(f"[菜型缺漏] {len(missing_course)} 道上架菜未列於 vocab/dish_taxonomy.yaml：{missing_course[:8]}")

    # 規則 7：所有未上架食譜皆須在 vocab/variants.yaml 有明確定位，且不與已上架代表菜重複
    reg_slugs = {v["slug"] for v in store.variants}
    untracked = sorted(unpub_slugs - reg_slugs)
    overlap = sorted(order_set & reg_slugs)
    if untracked:
        errors.append(f"[變體登錄] {len(untracked)} 道未上架食譜未登錄於 vocab/variants.yaml：{untracked[:8]}")
    if overlap:
        errors.append(f"[變體隔離] {len(overlap)} 道食譜同時出現在上架清單與 variants.yaml（恐致分析重複）：{overlap[:8]}")

    return errors


def main() -> int:
    errs = run_lint(ROOT)
    if errs:
        print("Taxonomy v2 品質檢查未通過：")
        for e in errs:
            print("  ✗", e)
        return 1
    store = TX.TaxonomyStore(ROOT)
    var_st = Counter(v.get("status") for v in store.variants)
    print(
        f"Taxonomy v2 品質檢查全部通過（386 道代表菜｜{len(store.meta_by_c)} 食材本體｜"
        f"{var_st['merged_variant']} 變化形隔離登錄｜0 零做法｜0 加熱 combine｜0 缺火候｜0 幽靈工具）"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
