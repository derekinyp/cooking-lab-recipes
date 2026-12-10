-- ============================================================================
-- 0002：菜系分析快照表
-- tools/sync_d1.py 每次同步時呼叫 tools/d1_analytics.py，從全部上架食譜重算
-- 中西對比、八大相似度、12 菜系剖面、調味料覆蓋率、相近菜群組，結果以 JSON 寫進這張表。
-- Worker 的 /api/analytics/snapshot 只讀這張表，頁面載入不做重運算。
-- 一個 key 的 JSON 太長時切成多段（part 0、1、2…），讀取時依 part 順序接回。
-- 只放可由食譜重算的內容，不放任何使用者或家庭資料。
-- ============================================================================
CREATE TABLE IF NOT EXISTS analytics_snapshots (
  key TEXT NOT NULL,
  part INTEGER NOT NULL DEFAULT 0,
  json TEXT NOT NULL,
  content_hash TEXT NOT NULL DEFAULT '',
  repo_sha TEXT NOT NULL DEFAULT '',
  generated_at TEXT NOT NULL,
  PRIMARY KEY (key, part)
);
