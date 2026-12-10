-- Taxonomy v2：正交多軸菜品分類（菜型／核心技法／家庭改法／風味輪廓／三段時間）、
-- 統一食材分類維度表、以及 121 道未上架變化形結構化索引（供搜尋直達代表菜，且嚴格與統計分析隔離）。
-- 全部採用 CREATE TABLE IF NOT EXISTS（不修改既有使用者與食譜表結構），本地與遠端 D1 皆可安全重跑。

CREATE TABLE IF NOT EXISTS recipe_taxonomy (
  recipe_slug TEXT PRIMARY KEY,
  course TEXT NOT NULL DEFAULT '主菜',
  primary_method TEXT NOT NULL DEFAULT '',
  adapted_from TEXT NOT NULL DEFAULT '',
  flavor_tags_json TEXT NOT NULL DEFAULT '[]',
  collection_tags_json TEXT NOT NULL DEFAULT '[]',
  active_prep_min INTEGER,
  active_cook_min INTEGER,
  passive_wait_min INTEGER,
  hands_on_min INTEGER,
  variant_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rt_course ON recipe_taxonomy (course, primary_method);
CREATE INDEX IF NOT EXISTS idx_rt_hands ON recipe_taxonomy (hands_on_min);

CREATE TABLE IF NOT EXISTS recipe_variants (
  slug TEXT PRIMARY KEY,
  recipe_id TEXT NOT NULL,
  name TEXT NOT NULL,
  canonical_slug TEXT,
  status TEXT NOT NULL DEFAULT 'merged_variant',
  cuisine_id TEXT DEFAULT '',
  diff_note TEXT DEFAULT '',
  key_ingredients_json TEXT NOT NULL DEFAULT '[]',
  search_blob TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rv_canonical ON recipe_variants (canonical_slug, status);
CREATE INDEX IF NOT EXISTS idx_rv_status ON recipe_variants (status);

CREATE TABLE IF NOT EXISTS dim_ingredients_taxonomy (
  ingredient_id TEXT PRIMARY KEY,
  taxon_l1 TEXT NOT NULL DEFAULT '其他',
  taxon_l2 TEXT NOT NULL DEFAULT '其他',
  updated_at TEXT NOT NULL
);
