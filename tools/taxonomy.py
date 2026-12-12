#!/usr/bin/env python3
"""振達廚房 Taxonomy v2：單一真相來源的食材、菜系、菜型、風味、技法與變體推導引擎。

所有下游消費者（site/build_site.py、tools/sync_d1.py、tools/d1_analytics.py、tools/lint_taxonomy.py）
一律透過本模組推導分類，消除五表分裂與前綴比對失真：
  1. 食材分類（taxon_l1 / taxon_l2）：唯一來源 vocab/ingredient_meta.yaml + vocab/ingredients.yaml
  2. 菜系與地區樹：唯一來源 recipes/*.yaml 的 recipe.cuisine + vocab/cuisines.yaml（不再用收錄階段 phases.yaml 覆蓋菜系）
  3. 餐點定位（course）：vocab/dish_taxonomy.yaml（6 類正交枚舉：主菜/配菜/湯品/主食/涼菜/點心）
  4. 風味輪廓（flavor_tags）：從每道菜的調味料與辛香料自動推導，免手標
  5. 家庭化技法標記（primary_method / adapted_from）：保留「原為炸、家庭改煎」雙重語意
  6. 變體登錄（vocab/variants.yaml）：121 道未上架檔的結構化索引（117 變化形 + 3 甜品 + 1 待核草稿），
     供動態站搜尋直達代表菜頁底「也可以這樣做」，同時嚴格隔離於菜系分析之外，避免重複計數失真。
"""
from __future__ import annotations

from collections import Counter
from pathlib import Path
from typing import Any

import yaml

ROOT = Path(__file__).resolve().parent.parent
_LOADER = getattr(yaml, "CSafeLoader", yaml.SafeLoader)

MAIN_TAXON_ORDER = [
    "豬肉", "雞肉", "鴨鵝", "牛肉", "羊肉", "魚蝦海鮮",
    "蛋", "豆腐豆乾", "蔬菜", "米飯", "麵食麵包", "起司乳品", "其他",
]

COURSE_ORDER = ["主菜", "配菜", "湯品", "主食", "涼菜", "點心"]

FLAVOR_ORDER = [
    "紅燒醬香", "麻辣椒麻", "香辣開胃", "酸甜糖醋", "酒香麻油",
    "蒜香蔥油", "番茄酸香", "奶香起司", "香料咖哩", "清鮮原味",
]

GRP_HOME = "台灣家常"
GRP_EIGHT = "中華八大菜系"
GRP_LOCAL = "中式地方菜"
GRP_JP = "日式料理"
GRP_KR = "韓國料理"
GRP_WEST = "西式／異國料理"
GRP_TOP = [GRP_HOME, GRP_EIGHT, GRP_LOCAL, GRP_JP, GRP_KR, GRP_WEST]

EIGHT = ["川菜", "粵菜", "魯菜", "蘇菜", "浙菜", "閩菜", "湘菜", "徽菜"]

EIGHT_IDS = {
    "cuisine/chuan": "川菜",
    "cuisine/yue": "粵菜",
    "cuisine/lu": "魯菜",
    "cuisine/su": "蘇菜",
    "cuisine/zhe": "浙菜",
    "cuisine/min": "閩菜",
    "cuisine/xiang": "湘菜",
    "cuisine/hui": "徽菜",
}

LOCAL_SUB_MAP = {
    "cuisine/hu": "上海本幫菜",
    "cuisine/dongbei": "東北菜",
    "cuisine/jing": "北方與京菜",
    "cuisine/beifang": "北方與京菜",
    "cuisine/xibei": "西北與新疆",
    "cuisine/xinjiang": "西北與新疆",
    "cuisine/e": "華中與西南",
    "cuisine/gui": "華中與西南",
    "cuisine/qian": "華中與西南",
    "cuisine/gan": "華中與西南",
    "cuisine/jin": "北方與京菜",
    "cuisine/zhongguo_gedi": "各地家常",
}

LOCAL_SUB_ORDER = ["上海本幫菜", "北方與京菜", "東北菜", "西北與新疆", "華中與西南", "各地家常"]

WEST_OTHER_EUROPE = {
    "德國", "奧地利", "瑞士", "希臘", "葡萄牙", "荷蘭",
    "瑞典", "比利時", "俄羅斯", "波蘭", "匈牙利", "挪威",
}
WEST_AMERICAS = {"美國", "秘魯", "墨西哥", "巴西", "阿根廷", "加勒比海"}

# ── 風味輪廓推導規則（使用 canonical ingredient IDs）───────────────────────
_NUMB_INGS = {
    "ing/sichuan_pepper", "ing/sichuan_peppercorn", "ing/green_sichuan_pepper",
    "ing/sichuan_pepper_oil", "ing/sichuan_pepper_powder", "ing/huajiao",
}
_SPICY_INGS = {
    "ing/chili_fresh", "ing/chili_dried", "ing/chili_oil", "ing/chili_powder",
    "ing/chili_flake", "ing/chili_sauce", "ing/chili", "ing/pixian_doubanjiang",
    "ing/doubanjiang", "ing/pickled_chili", "ing/chopped_chili", "ing/gochujang",
    "ing/gochugaru", "ing/laoganma", "ing/tabasco", "ing/cayenne", "ing/chili_bean_paste",
    "ing/xo_sauce", "ing/hotpot_base",
}
_SOY_INGS = {"ing/soy_sauce", "ing/dark_soy_sauce", "ing/soy_paste", "ing/oyster_sauce", "ing/sweet_bean_sauce", "ing/chu_hou_sauce", "ing/hoisin_sauce", "ing/shacha_sauce", "ing/douchi", "ing/fermented_tofu", "ing/red_fermented_tofu", "ing/miso", "ing/doenjang"}
_BRAISE_SPICES = {"ing/star_anise", "ing/cinnamon", "ing/bay_leaf", "ing/five_spice", "ing/lu_spice_pack", "ing/rock_sugar", "ing/slab_sugar", "ing/dark_soy_sauce", "ing/chu_hou_sauce", "ing/sweet_bean_sauce", "ing/shacha_sauce", "ing/fermented_tofu", "ing/red_fermented_tofu", "ing/soy_paste", "ing/douchi"}
_SOUR_INGS = {"ing/rice_vinegar", "ing/black_vinegar", "ing/white_vinegar", "ing/vinegar", "ing/balsamic_vinegar", "ing/sweet_vinegar", "ing/lemon", "ing/lemon_juice", "ing/lime", "ing/lime_juice", "ing/ketchup", "ing/pineapple_fresh", "ing/candied_pineapple", "ing/apple_cider_vinegar", "ing/red_wine_vinegar", "ing/white_wine_vinegar", "ing/pickled_mustard", "ing/suancai", "ing/sauerkraut"}
_SWEET_INGS = {"ing/white_sugar", "ing/rock_sugar", "ing/brown_sugar", "ing/slab_sugar", "ing/honey", "ing/mirin", "ing/ketchup", "ing/sweet_vinegar", "ing/pineapple_fresh", "ing/candied_pineapple"}
_TOMATO_INGS = {"ing/tomato", "ing/tomato_paste", "ing/tomato_paste_double", "ing/canned_tomato", "ing/passata", "ing/cherry_tomato", "ing/tomato_sauce"}
_DAIRY_INGS = {"ing/heavy_cream", "ing/cream", "ing/milk", "ing/butter", "ing/unsalted_butter", "ing/cheddar", "ing/parmesan", "ing/parmesan_cheese", "ing/pecorino_romano", "ing/mozzarella", "ing/gruyere", "ing/vacherin", "ing/feta_cheese", "ing/cream_cheese", "ing/sour_cream", "ing/greek_yogurt", "ing/cheese", "ing/shredded_cheese", "ing/grated_cheese"}
_CURRY_SPICE_INGS = {"ing/curry_powder", "ing/curry_roux", "ing/turmeric", "ing/cumin_seed", "ing/cumin_powder", "ing/paprika", "ing/smoked_paprika", "ing/rosemary", "ing/fresh_rosemary", "ing/thyme", "ing/oregano", "ing/basil", "ing/italian_seasoning", "ing/thirteen_spice", "ing/nutmeg", "ing/nutmeg_powder", "ing/saffron", "ing/coriander_seed", "ing/clove", "ing/cardamom"}
_WINE_SESAME_INGS = {"ing/black_sesame_oil", "ing/sesame_oil", "ing/red_yeast_rice", "ing/red_vinasse", "ing/fermented_rice", "ing/huadiao_wine", "ing/rose_wine", "ing/sorghum_liquor"}
_AROMATIC_ALLIUM = {"ing/garlic", "ing/scallion", "ing/shallot", "ing/fried_shallot", "ing/garlic_crisp", "ing/garlic_sprout", "ing/chives"}


class TaxonomyStore:
    """快取載入詞表與菜品分類，避免重複讀檔。"""

    def __init__(self, root: Path = ROOT):
        self.root = Path(root)
        ing_doc = yaml.load((self.root / "vocab" / "ingredients.yaml").read_text(encoding="utf-8"), Loader=_LOADER) or {}
        self.ing_by_id = {c["id"]: c for c in ing_doc.get("concepts") or []}
        self.canon: dict[str, str] = {}
        for cid in self.ing_by_id:
            cur, seen = cid, set()
            while cur in self.ing_by_id and self.ing_by_id[cur].get("alias_of") and cur not in seen:
                seen.add(cur)
                cur = self.ing_by_id[cur]["alias_of"]
            self.canon[cid] = cur

        meta_doc = yaml.load((self.root / "vocab" / "ingredient_meta.yaml").read_text(encoding="utf-8"), Loader=_LOADER) or {}
        self.meta_by_c = {i["concept"]: i for i in meta_doc.get("items") or []}

        cuis_doc = yaml.load((self.root / "vocab" / "cuisines.yaml").read_text(encoding="utf-8"), Loader=_LOADER) or {}
        self.cuis_by_id = {
            c["id"]: c
            for c in ((cuis_doc.get("tradition") or {}).get("concepts") or [])
            + ((cuis_doc.get("region") or {}).get("concepts") or [])
        }

        dt_path = self.root / "vocab" / "dish_taxonomy.yaml"
        dt_doc = yaml.load(dt_path.read_text(encoding="utf-8"), Loader=_LOADER) if dt_path.exists() else {}
        self.dish_tax = (dt_doc or {}).get("dishes") or {}

        var_path = self.root / "vocab" / "variants.yaml"
        var_doc = yaml.load(var_path.read_text(encoding="utf-8"), Loader=_LOADER) if var_path.exists() else {}
        self.variants = (var_doc or {}).get("variants") or []
        self.variants_by_canonical: dict[str, list[dict]] = {}
        for v in self.variants:
            cs = v.get("canonical_slug")
            if cs and v.get("status") == "merged_variant":
                self.variants_by_canonical.setdefault(cs, []).append(v)

        ph_path = self.root / "site" / "phases.yaml"
        self.phases = yaml.load(ph_path.read_text(encoding="utf-8"), Loader=_LOADER) if ph_path.exists() else {}

        fc_path = self.root / "site" / "facets.yaml"
        self.facets_cfg = yaml.load(fc_path.read_text(encoding="utf-8"), Loader=_LOADER) if fc_path.exists() else {}

    def canon_ing(self, cid: str | None) -> str | None:
        if not cid:
            return None
        return self.canon.get(cid, cid)

    def ing_taxon(self, cid: str) -> tuple[str, str]:
        """從 vocab/ingredient_meta.yaml 唯一真相來源取得 (taxon_l1, taxon_l2)。"""
        c = self.canon_ing(cid) or cid
        it = self.meta_by_c.get(c) or self.meta_by_c.get(cid)
        if it and it.get("taxon_l1"):
            l1 = it["taxon_l1"]
            l2 = it.get("taxon_l2") or l1
            if l1 == "調味與其他":
                return ("其他", l2)
            return (l1, l2)
        # 往上位詞 broader 查找
        cur, seen = c, set()
        while cur in self.ing_by_id and self.ing_by_id[cur].get("broader") and cur not in seen:
            seen.add(cur)
            cur = self.canon_ing(self.ing_by_id[cur]["broader"]) or self.ing_by_id[cur]["broader"]
            it = self.meta_by_c.get(cur)
            if it and it.get("taxon_l1") and it["taxon_l1"] != "調味與其他":
                return (it["taxon_l1"], it.get("taxon_l2") or it["taxon_l1"])
        return ("其他", "其他")

    def resolve_cuisine(self, recipe_obj: dict) -> tuple[str, str | None]:
        """完全依 recipes/*.yaml 的 recipe.cuisine 與 vocab/cuisines.yaml 推導 (組名, 細分或 None)。"""
        cuis_entries = [
            c for c in (recipe_obj.get("cuisine") or [])
            if isinstance(c, dict) and str(c.get("id", "")).startswith("cuisine/")
        ]
        # 優先取 claim == primary，否則取第一個 cuisine/*
        primary = [c["id"] for c in cuis_entries if c.get("claim") == "primary"]
        cid = primary[0] if primary else (cuis_entries[0]["id"] if cuis_entries else None)
        if not cid:
            return (GRP_HOME, None)

        # 沿 broader 向上解析
        chain = []
        cur, seen = cid, set()
        while cur and cur not in seen:
            seen.add(cur)
            chain.append(cur)
            cur = (self.cuis_by_id.get(cur) or {}).get("broader")

        # 1. 中華八大菜系（含潮州菜→粵菜、東江菜→粵菜）
        for x in chain:
            if x in EIGHT_IDS:
                return (GRP_EIGHT, EIGHT_IDS[x])

        # 2. 台灣料理（台式家常 / 台菜 / 台灣客家菜）
        if any(x == "cuisine/taiwanese" or x.startswith("cuisine/taiwanese.") for x in chain):
            return (GRP_HOME, None)

        # 3. 日式 / 韓式
        if cid.startswith("cuisine/japanese"):
            return (GRP_JP, None)
        if cid.startswith("cuisine/korean"):
            return (GRP_KR, None)

        # 4. 西式／異國料理（group == 西菜）
        entry = self.cuis_by_id.get(cid) or {}
        if entry.get("group") == "西菜":
            zh = entry.get("zh") or cid.split("/")[-1]
            sub = zh[:-1] if zh.endswith("菜") and len(zh) > 2 else zh
            merge_eu = bool(self.facets_cfg.get("merge_west_other_europe", True))
            west_eu = set(self.facets_cfg.get("west_other_europe") or WEST_OTHER_EUROPE)
            west_am = set(self.facets_cfg.get("west_americas") or WEST_AMERICAS)
            am_name = self.facets_cfg.get("west_americas_name") or "美洲"
            if merge_eu and sub in west_eu:
                sub = "其他歐洲"
            elif sub in west_am:
                sub = am_name
            return (GRP_WEST, sub)

        # 5. 中式地方菜（上海本幫、東北、北方/京、西北/新疆、鄂/桂/黔/晉/贛、各地家常）
        for x in chain:
            if x in LOCAL_SUB_MAP:
                return (GRP_LOCAL, LOCAL_SUB_MAP[x])

        return (GRP_LOCAL, "各地家常")

    def collection_tags(self, slug: str) -> list[str]:
        """正交收錄標籤（與真實菜系解耦）：例如 phases.yaml 階段 ① 標為「家常精選」。"""
        ph = self.phases.get(slug) or {}
        if ph.get("階段") == "①":
            return ["家常精選"]
        return []

    def dish_course(self, slug: str, name: str = "", main_l1s: set[str] | None = None, tgs: set[str] | None = None) -> str:
        """回傳這道菜的餐點定位（主菜／配菜／湯品／主食／涼菜／點心）。"""
        ent = self.dish_tax.get(slug)
        if ent and ent.get("course") in COURSE_ORDER:
            return ent["course"]
        # Fallback 推導（給尚未寫進 dish_taxonomy.yaml 的新菜）
        if any(k in name for k in ("湯", "羹", "濃湯")):
            return "湯品"
        if any(k in name for k in ("涼拌", "沙拉", "泡菜")):
            return "涼菜"
        if any(k in name for k in ("飯", "麵", "粥", "米粉", "河粉", "麵線", "水餃", "抄手", "餅", "吐司", "土司", "千層麵", "通心粉", "燉飯", "麵疙瘩")):
            return "主食"
        if tgs == {"涼拌"}:
            return "涼菜"
        proteins = {"豬肉", "雞肉", "鴨鵝", "牛肉", "羊肉", "魚蝦海鮮"}
        if main_l1s and not (main_l1s & proteins) and (main_l1s <= {"蔬菜", "豆腐豆乾"}):
            return "配菜"
        return "主菜"

    def adapted_from(self, slug: str, name: str = "", tgs: set[str] | None = None) -> str:
        """若為家庭化改法（如原為油炸、家庭改少油煎），回傳原技法名稱，否則空字串。"""
        ent = self.dish_tax.get(slug)
        if ent and "adapted_from" in ent:
            return ent.get("adapted_from") or ""
        tgs = tgs or set()
        if "炸" in name and "炸" not in tgs and "煎" in tgs:
            return "炸"
        return ""

    def derive_flavors(self, m: dict, concepts_fn) -> list[str]:
        """從食材與調味料自動推導 1–2 個最貼切的風味輪廓標籤（無須手標）。"""
        name = m["name"]
        ings = m["flat"]["ings"]
        req_c = set()
        all_c = set()
        for i in ings:
            cs = [self.canon_ing(c) for c in (concepts_fn(i) or [])]
            cs = [c for c in cs if c]
            all_c.update(cs)
            if not i.get("optional"):
                req_c.update(cs)
        spm = ((m.get("ov") or {}).get("spice") or {}).get("mode", "none")

        scores: list[tuple[int, str]] = []

        # 1. 麻辣椒麻
        if (req_c & _NUMB_INGS) or any(k in name for k in ("麻辣", "椒麻", "麻婆", "水煮", "口水", "毛血旺")):
            scores.append((100, "麻辣椒麻"))
        # 2. 香辣開胃
        elif spm == "separate" or (req_c & _SPICY_INGS) or any(k in name for k in ("剁椒", "泡椒", "酸辣", "辣子", "香辣", "宮保", "魚香", "辣肉醬")):
            scores.append((95, "香辣開胃"))

        # 3. 酸甜糖醋
        has_sour = bool(req_c & _SOUR_INGS)
        has_sweet = bool(req_c & _SWEET_INGS)
        if any(k in name for k in ("糖醋", "醋魚", "咕咾", "魚香", "酸甜", "檸檬", "鳳梨", "梅汁", "茄汁")) or (
            has_sour and has_sweet and any(k in req_c for k in ("ing/rice_vinegar", "ing/black_vinegar", "ing/white_vinegar", "ing/ketchup", "ing/sweet_vinegar", "ing/lemon_juice", "ing/pineapple_fresh"))
        ):
            if "酸菜" not in name or "糖" in name:
                scores.append((88, "酸甜糖醋"))

        # 4. 番茄酸香
        if (req_c & _TOMATO_INGS) and (
            any(k in name for k in ("番茄", "蕃茄", "茄汁", "紅醬", "波隆那", "阿瑪翠斯", "羅宋", "普羅旺斯"))
            or len(req_c & _TOMATO_INGS) >= 2
            or any(c in req_c for c in ("ing/tomato_paste", "ing/tomato_paste_double", "ing/canned_tomato", "ing/passata", "ing/tomato_sauce"))
        ):
            scores.append((86, "番茄酸香"))

        # 5. 奶香起司
        if (req_c & _DAIRY_INGS) and (
            any(k in name for k in ("奶油", "起司", "起士", "乳酪", "白醬", "巧達", "濃湯", "焗烤", "培根蛋汁", "千層麵", "班尼迪克", "瑪芬"))
            or len(req_c & _DAIRY_INGS) >= 2
            or bool(req_c & {"ing/heavy_cream", "ing/cream", "ing/cheddar", "ing/parmesan", "ing/parmesan_cheese", "ing/pecorino_romano", "ing/mozzarella", "ing/gruyere", "ing/vacherin", "ing/feta_cheese", "ing/sour_cream"})
        ):
            scores.append((85, "奶香起司"))

        # 6. 香料咖哩
        if (req_c & _CURRY_SPICE_INGS) and (
            any(k in name for k in ("咖哩", "孜然", "迷迭香", "百里香", "紅椒", "沙茶", "香料", "燉", "烤", "海鮮飯", "米蘭"))
            or bool(req_c & {"ing/curry_powder", "ing/curry_roux", "ing/cumin_seed", "ing/cumin_powder", "ing/rosemary", "ing/fresh_rosemary", "ing/thyme", "ing/oregano", "ing/basil", "ing/saffron", "ing/thirteen_spice"})
        ):
            scores.append((82, "香料咖哩"))

        # 7. 酒香麻油
        if any(k in name for k in ("麻油", "三杯", "花雕", "酒", "紅糟", "淡糟", "醉", "酒釀")) or (
            "ing/black_sesame_oil" in req_c or "ing/red_yeast_rice" in req_c or "ing/red_vinasse" in req_c or "ing/fermented_rice" in req_c
        ):
            scores.append((80, "酒香麻油"))

        # 8. 紅燒醬香
        if any(k in name for k in ("紅燒", "滷", "醬", "豉油", "蠔油", "照燒", "腐乳", "柱侯", "東坡", "焢肉", "控肉", "叉燒", "烤麩", "梅干", "味噌", "大醬", "炸醬", "三杯", "乾燒", "蔥燒")) or (
            (req_c & _SOY_INGS) and (req_c & _BRAISE_SPICES)
        ):
            scores.append((78, "紅燒醬香"))

        # 9. 蒜香蔥油
        if any(k in name for k in ("蒜", "蔥油", "蔥爆", "椒鹽", "乾煸", "白灼", "塔香")) or (
            len(req_c & _AROMATIC_ALLIUM) >= 2 and not scores
        ):
            scores.append((70, "蒜香蔥油"))

        if not scores:
            return ["清鮮原味"]

        scores.sort(key=lambda x: (-x[0], FLAVOR_ORDER.index(x[1]) if x[1] in FLAVOR_ORDER else 99))
        # 最多回傳 2 個最具代表性的風味標籤
        out = []
        for _, fl in scores:
            if fl not in out:
                out.append(fl)
            if len(out) == 2:
                break
        return out

    def primary_method(self, m: dict, tech_group_fn, vfacet: dict) -> str:
        """依烹調時間加權算出這道菜的單一核心做法。"""
        wsum: Counter[str] = Counter()
        first_pos: dict[str, int] = {}
        for pos, a in enumerate(m["order"]):
            t = a.get("technique")
            if not t:
                continue
            ph = (vfacet.get(t) or {}).get("phase")
            if ph not in ("cook", "finish"):
                continue
            tg = tech_group_fn(t)
            if not tg:
                continue
            du = (a.get("params") or {}).get("duration") or {}
            w = du.get("max_s") or du.get("min_s") or 60
            wsum[tg] += w
            first_pos.setdefault(tg, pos)
        if not wsum:
            return ""
        return max(wsum, key=lambda k: (wsum[k], first_pos[k]))

    def time_breakdown(self, m: dict, waits: dict, rules: dict, profile_fn) -> dict[str, int | None]:
        """計算結構化三段時間：動手備料、開火烹調、等待（醃/泡/電鍋/冷藏）。"""
        v = (m["d"].get("notes") or {}).get("total_min")
        try:
            tot = int(float(v)) if v is not None else None
        except (TypeError, ValueError):
            tot = None
        if tot is None:
            return {
                "active_prep_min": None,
                "active_cook_min": None,
                "passive_wait_min": None,
                "hands_on_min": None,
                "total_min": None,
            }
        pf = profile_fn(m, rules, waits)
        att_eq = {idx for idx, eq in enumerate(["wok", "pan", "pot", "cooker"]) if eq in rules.get("attended_equipment", ["wok", "pan", "pot"])}
        active_prep = int(pf["p"])
        active_cook = int(sum(mins for eq_i, mins in pf["g"] if eq_i in att_eq))
        cooker_wait = int(sum(mins for eq_i, mins in pf["g"] if eq_i not in att_eq))
        passive_wait = int(pf["wb"]) + int(pf["wa"]) + cooker_wait
        return {
            "active_prep_min": active_prep,
            "active_cook_min": active_cook,
            "passive_wait_min": passive_wait,
            "hands_on_min": active_prep + active_cook,
            "total_min": tot,
        }


_DEFAULT_STORE: TaxonomyStore | None = None


def get_store(root: Path = ROOT) -> TaxonomyStore:
    global _DEFAULT_STORE
    if _DEFAULT_STORE is None or _DEFAULT_STORE.root != Path(root):
        _DEFAULT_STORE = TaxonomyStore(root)
    return _DEFAULT_STORE
