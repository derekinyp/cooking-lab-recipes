-- 動態網站 v2：一週菜單單日彈性（留空／加菜／單日人數）與買菜清單各道人數、冰箱比對後先不買的材料
-- 全部用 IF NOT EXISTS 新增表格（不改舊表），本地 SQLite、本地 D1、線上 D1 都可以重跑。

-- 一週菜單每一天的設定（沒有資料列＝照預設：要煮、沿用全週人數、沒有加菜）
CREATE TABLE IF NOT EXISTS meal_plan_days (
  household_id TEXT NOT NULL,
  week_key TEXT NOT NULL,
  day_idx INTEGER NOT NULL,
  is_off INTEGER NOT NULL DEFAULT 0,
  people INTEGER,
  extra_json TEXT NOT NULL DEFAULT '[]',
  updated_by TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (household_id, week_key, day_idx),
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE CASCADE
);

-- 買菜清單的延伸狀態：每道菜各自的人數（依一週菜單各天人數加總）、冰箱已有先不買的材料
CREATE TABLE IF NOT EXISTS shopping_state_ext (
  household_id TEXT PRIMARY KEY,
  dish_people_json TEXT NOT NULL DEFAULT '{}',
  skip_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL,
  FOREIGN KEY (household_id) REFERENCES households(id) ON DELETE CASCADE
);
