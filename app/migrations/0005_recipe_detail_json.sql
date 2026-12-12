-- 單道菜頁改為 Worker 純動態套版：D1 只存純結構化食譜資料（detail_json），不再存預烤 HTML（detail_html 留空保相容）。
-- 遠端 D1 由 wrangler d1 migrations apply 記錄只套用一次；本地 sync_d1.py --sqlite-db 遇到欄位已存在會略過。
ALTER TABLE recipes ADD COLUMN detail_json TEXT NOT NULL DEFAULT '';
