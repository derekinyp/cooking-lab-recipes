-- 振達廚房 Plan A：Cloudflare D1 (SQLite) 資料庫結構
-- 分為兩大區塊：
--   1) 內容與分析表（由 tools/sync_d1.py 從 Git YAML 增量同步，線上唯讀）
--   2) 使用者、家庭群組與互動狀態表（由網頁即時讀寫，同步腳本絕不覆蓋）

-- ============================================================================
-- 1. 內容與分析表（Git YAML -> D1）
-- ============================================================================

CREATE TABLE IF NOT EXISTS sync_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS recipes (
  slug TEXT PRIMARY KEY,
  recipe_id TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  variant TEXT DEFAULT '',
  summary TEXT DEFAULT '',
  card_text TEXT DEFAULT '',
  intro TEXT DEFAULT '',
  region_label TEXT NOT NULL DEFAULT '',
  region_group TEXT NOT NULL DEFAULT '',
  region_sub TEXT DEFAULT '',
  cuisine_family TEXT NOT NULL DEFAULT '中式',
  time_tag TEXT NOT NULL DEFAULT 'long',
  total_min INTEGER,
  servings REAL,
  servings_text TEXT DEFAULT '',
  spice_mode TEXT NOT NULL DEFAULT 'none',
  card_meta TEXT DEFAULT '',
  has_photo INTEGER NOT NULL DEFAULT 0,
  thumb_file TEXT DEFAULT '',
  photo_file TEXT DEFAULT '',
  order_idx INTEGER NOT NULL DEFAULT 999999,
  is_published INTEGER NOT NULL DEFAULT 0,
  is_dish INTEGER NOT NULL DEFAULT 1,
  facets_json TEXT NOT NULL DEFAULT '{}',
  search_json TEXT NOT NULL DEFAULT '{}',
  search_blob TEXT NOT NULL DEFAULT '',
  shopping_json TEXT,
  fridge_json TEXT,
  weekly_json TEXT,
  detail_html TEXT NOT NULL DEFAULT '',
  steps_meta_json TEXT NOT NULL DEFAULT '[]',
  also_like_json TEXT NOT NULL DEFAULT '[]',
  content_hash TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_recipes_pub_order ON recipes (is_published, is_dish, order_idx);
CREATE INDEX IF NOT EXISTS idx_recipes_region ON recipes (is_published, is_dish, region_group, region_sub);
CREATE INDEX IF NOT EXISTS idx_recipes_time ON recipes (is_published, is_dish, time_tag, total_min);
CREATE INDEX IF NOT EXISTS idx_recipes_family ON recipes (is_published, is_dish, cuisine_family);

CREATE TABLE IF NOT EXISTS dim_ingredients (
  id TEXT PRIMARY KEY,
  zh TEXT NOT NULL,
  alt_json TEXT NOT NULL DEFAULT '[]',
  broader TEXT,
  alias_of TEXT,
  category TEXT DEFAULT '',
  list_mode TEXT DEFAULT '',
  is_staple INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS dim_techniques (
  id TEXT PRIMARY KEY,
  zh TEXT NOT NULL,
  broader TEXT,
  phase TEXT DEFAULT '',
  tech_group TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS dim_cuisines (
  id TEXT PRIMARY KEY,
  zh TEXT NOT NULL,
  axis TEXT DEFAULT '',
  cuisine_group TEXT DEFAULT ''
);

CREATE TABLE IF NOT EXISTS recipe_ingredients (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  recipe_slug TEXT NOT NULL,
  concept_id TEXT,
  concept_canonical TEXT,
  label TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '',
  optional INTEGER NOT NULL DEFAULT 0,
  qty_value REAL,
  qty_unit TEXT,
  qty_qualitative TEXT
);

CREATE INDEX IF NOT EXISTS idx_ri_slug ON recipe_ingredients (recipe_slug);
CREATE INDEX IF NOT EXISTS idx_ri_concept ON recipe_ingredients (concept_canonical, role);

CREATE TABLE IF NOT EXISTS recipe_steps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  recipe_slug TEXT NOT NULL,
  action_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  technique_id TEXT,
  tech_group TEXT,
  tool_id TEXT,
  heat_level TEXT,
  duration_min_s REAL,
  duration_max_s REAL
);

CREATE INDEX IF NOT EXISTS idx_rs_slug ON recipe_steps (recipe_slug);
CREATE INDEX IF NOT EXISTS idx_rs_tech ON recipe_steps (tech_group);

CREATE TABLE IF NOT EXISTS recipe_cuisines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  recipe_slug TEXT NOT NULL,
  cuisine_id TEXT NOT NULL,
  is_primary INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_rc_slug ON recipe_cuisines (recipe_slug);

CREATE TABLE IF NOT EXISTS app_blobs (
  key TEXT PRIMARY KEY,
  json TEXT NOT NULL,
  content_hash TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

-- ============================================================================
-- 2. 多使用者帳號、家庭群組與動態個人／家庭狀態表
-- ============================================================================

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  active_household_id TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_exp ON sessions (expires_at);

CREATE TABLE IF NOT EXISTS households (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  invite_code TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS household_members (
  household_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  joined_at TEXT NOT NULL,
  PRIMARY KEY (household_id, user_id),
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_hm_user ON household_members (user_id);

-- 家庭廚房設定（可線上覆蓋 vocab/weekly_menu_rules.yaml 的個人化規則）
CREATE TABLE IF NOT EXISTS household_preferences (
  household_id TEXT PRIMARY KEY,
  dinner_time TEXT NOT NULL DEFAULT '20:00',
  earliest_start TEXT NOT NULL DEFAULT '17:30',
  weekend_earliest_start TEXT NOT NULL DEFAULT '16:30',
  weekday_max_min INTEGER NOT NULL DEFAULT 20,
  weeknight_total_max_min INTEGER NOT NULL DEFAULT 30,
  weekend_max_min INTEGER NOT NULL DEFAULT 120,
  weekend_night_hands_max_min INTEGER NOT NULL DEFAULT 120,
  weeknight_dishes INTEGER NOT NULL DEFAULT 2,
  weeknight_soups INTEGER NOT NULL DEFAULT 1,
  weekend_dishes INTEGER NOT NULL DEFAULT 2,
  weekend_soups INTEGER NOT NULL DEFAULT 1,
  menu_servings INTEGER NOT NULL DEFAULT 2,
  allow_spicy INTEGER NOT NULL DEFAULT 0,
  allow_spicy_addon INTEGER NOT NULL DEFAULT 1,
  rice_mode TEXT NOT NULL DEFAULT 'ready',
  burners INTEGER NOT NULL DEFAULT 2,
  allowed_tools_json TEXT NOT NULL DEFAULT '["wok","pan","pot","cooker"]',
  excluded_slugs_json TEXT NOT NULL DEFAULT '["shen_ji_tang"]',
  favorite_slugs_json TEXT NOT NULL DEFAULT '["yanduxian","pasta_bianca","ganbian_sijidou"]',
  avoid_recent_weeks INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE CASCADE
);

-- 持久化一週菜單（依 ISO 週次存檔，支援鎖定天數與歷史回顧）
CREATE TABLE IF NOT EXISTS meal_plans (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL,
  week_key TEXT NOT NULL,
  days_json TEXT NOT NULL,
  locked_json TEXT NOT NULL DEFAULT '{}',
  servings INTEGER NOT NULL DEFAULT 2,
  updated_by TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE (household_id, week_key),
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_meal_plans_hh ON meal_plans (household_id, week_key DESC);

-- 家庭共享買菜清單狀態（即時打勾同步）
CREATE TABLE IF NOT EXISTS shopping_state (
  household_id TEXT PRIMARY KEY,
  selected_slugs_json TEXT NOT NULL DEFAULT '[]',
  people INTEGER NOT NULL DEFAULT 2,
  staples_on_json TEXT NOT NULL DEFAULT '{}',
  bought_json TEXT NOT NULL DEFAULT '{}',
  version INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE CASCADE
);

-- 家庭買菜清單：手動新增非食譜項目（例如鮮奶、衛生紙、水果）
CREATE TABLE IF NOT EXISTS shopping_custom_items (
  id TEXT PRIMARY KEY,
  household_id TEXT NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '其他日用品',
  qty TEXT NOT NULL DEFAULT '',
  checked INTEGER NOT NULL DEFAULT 0,
  added_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sci_hh ON shopping_custom_items (household_id, checked, created_at);

-- 家庭共享冰箱庫存
CREATE TABLE IF NOT EXISTS fridge_items (
  household_id TEXT NOT NULL,
  entry_name TEXT NOT NULL,
  added_by TEXT,
  added_at TEXT NOT NULL,
  PRIMARY KEY (household_id, entry_name),
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE CASCADE
);

-- 個人做菜紀錄與評分（依使用者分開，各自私密）
CREATE TABLE IF NOT EXISTS cook_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  recipe_slug TEXT NOT NULL,
  cooked_date TEXT NOT NULL,
  rating INTEGER,
  notes TEXT NOT NULL DEFAULT '',
  servings_used REAL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_cook_logs_user_recipe ON cook_logs (user_id, recipe_slug, cooked_date DESC);

-- 個人食譜狀態（跨裝置同步步驟勾選、常用份量倍數、個人備註、個人收藏）
CREATE TABLE IF NOT EXISTS user_recipe_state (
  user_id TEXT NOT NULL,
  recipe_slug TEXT NOT NULL,
  scale REAL NOT NULL DEFAULT 1,
  checked_steps_json TEXT NOT NULL DEFAULT '[]',
  personal_note TEXT NOT NULL DEFAULT '',
  is_favorite INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, recipe_slug),
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_urs_fav ON user_recipe_state (user_id, is_favorite);
