# 振達廚房 — 方案 A 動態網站部署指南（Cloudflare Free \$0／月）

本目錄 `app/` 是「振達廚房」的動態網站（**Cloudflare Workers + Static Assets + D1 SQLite**），與原有的 `recipes/`、`site/`、`vocab/`、`tests/` 完全共存、互不干擾。

## 架構總覽

- **食譜與詞表（內容主檔）**：維持在 Git 的 `recipes/*.yaml`、`site/content/*.yaml`、`vocab/*.yaml`，繼續沿用原本 17 道品質測試關卡。
- **增量同步管線**：`tools/sync_d1.py` 讀取 YAML，只針對**有變動**的食譜產生 SQL 寫入 Cloudflare D1（絕不覆蓋使用者與家庭資料表）。
- **圖片與字型**：`app/scripts/prepare-assets.mjs` 直接從 `site/static/` 複製進 Workers Static Assets 免費託管（靜態請求免費無上限、免開 R2、免綁信用卡）。
- **多帳號與家庭群組**：
  - **家庭共享**（同一個家庭邀請碼的成員即時同步）：買菜清單（含手動日用品）、一週菜單（含週次存檔、鎖定天數、避開上週）、家庭排菜與廚房規則、冰箱庫存。
  - **個人私密**（依帳號完全隔離）：食譜做菜日誌、星級評分、常駐個人備註、個人收藏、步驟勾選與份量倍數。

---

## 首次上線步驟（約 5 分鐘，全程 \$0）

### 步驟 1：建立 Cloudflare D1 資料庫

在本機進入 `app/` 目錄並登入 Cloudflare：

```bash
cd app
npm install
npx wrangler login
npx wrangler d1 create cooking-lab-db
```

指令會印出一段包含 `database_id` 的設定，把它貼進 `app/wrangler.jsonc` 的 `REPLACE_WITH_YOUR_D1_DATABASE_ID`。

### 步驟 2：套用資料表結構並做第一次全量同步

```bash
# 1. 建立 D1 資料表
npx wrangler d1 migrations apply cooking-lab-db --remote

# 2. 從倉庫根目錄把目前所有上架食譜同步進 D1
cd ..
python3 tools/sync_d1.py --d1-remote --full

# 3. 打包靜態資源並部署 Worker
cd app
npm run deploy
```

部署成功後會得到免費網址 `https://cooking-lab-recipes.<你的子網域>.workers.dev`！

### 步驟 3：（選填但建議）設定隱私鎖與註冊碼

在 Cloudflare 後台 → **Workers & Pages → cooking-lab-recipes → Settings → Variables and Secrets**：
- `REGISTRATION_CODE`（Secret）：設定一組家庭註冊通關碼（例如 `chenta2026`），避免陌生人註冊帳號。
- `REQUIRE_LOGIN`（Text）：若想讓未登入者完全看不到食譜（連首頁都要登入），把預設的 `false` 改成 `true`。

### 步驟 4：設定 GitHub Actions 全自動同步（以後只需 `git push`）

在 GitHub 倉庫 **Settings → Secrets and variables → Actions** 新增兩個 Secret：
1. `CLOUDFLARE_ACCOUNT_ID`：Cloudflare 後台首頁右側的 Account ID
2. `CLOUDFLARE_API_TOKEN`：在 Cloudflare **My Profile → API Tokens** 建立 Token（選「Edit Cloudflare Workers」範本，並加上 **Account → D1 → Edit** 權限）

之後只要修改 `recipes/`、`site/` 或 `vocab/` 並推上 `main`，GitHub Actions 會自動增量更新 D1 並重新部署！

---

## 本地開發與測試

```bash
# 1. 產生本地測試用 SQLite 資料庫
python3 tools/sync_d1.py --sqlite-db app/.sync-cache/test.sqlite --full

# 2. 打包靜態資源
cd app
npm run prepare:assets

# 3. 跑端到端整合測試（Node 22 內建 SQLite，測試全套帳號、家庭同步、搜尋、分析 API）
npm test

# 4. 或用 Wrangler 啟動本地開發伺服器
npm run db:migrate:local
python3 ../tools/sync_d1.py --d1-local --full
npm run dev
```

---

## 菜系分析頁（`/analytics`，舊網址 `/cuisine-report` 也能開）

- **重運算在同步時做完**：`tools/sync_d1.py` 每次同步都會呼叫 `tools/d1_analytics.py`，從全部上架食譜重算 8 組分析資料，寫進 D1 的 `analytics_snapshots` 表（`app/migrations/0002_analytics_snapshots.sql` 建立）：
  - `overview`（先講結論）、`groups`（各菜系底層特徵）、`cnwest`（中式對西方）、`heatmap`（八大相似度）
  - `profiles`（12 菜系剖面）、`f14`（調味料覆蓋率曲線，兩種模式）、`f13`（相近菜群組與常見組合）、`dishes`（菜名索引）
- **只寫有變動的部分**：每組資料算雜湊，和上次同步一樣就不寫；太長的 JSON 切成多段（每段 ≤ 60 KB），避開 D1 單一 SQL 敘述 100 KB 的上限。結果與執行順序無關，重跑結果一樣。
- **Worker 只讀不算**：`GET /api/analytics/snapshot`（可加 `?keys=overview,f14` 只拿部分），頁面載入只查一次表。
- **調味料採買合併**：F14 用 `vocab/seasoning_purchase_groups.yaml`（同一樣要買的東西算一種）。
- 推上 `main` 後，GitHub Actions 會先套用新 migration，再跑 `sync_d1.py`（含分析重算），不用另外設定。

本地驗證：

```bash
# SQLite（npm test 與本地預覽用）：會依序套用 app/migrations/*.sql
python3 tools/sync_d1.py --sqlite-db app/.sync-cache/test.sqlite --full
cd app && npm run prepare:assets && npm test
PORT=8799 node --experimental-strip-types scripts/local-preview.ts   # http://localhost:8799/analytics

# 本地 D1（Wrangler）
npm run db:migrate:local
cd .. && python3 tools/sync_d1.py --d1-local --full && cd app && npx wrangler dev
```

---

## 一週菜單 ↔ 冰箱 ↔ 買菜清單 ↔ 食譜頁（v2）

- **新資料表**（`app/migrations/0003_weekly_day_flex.sql`，只新增表、全部 `IF NOT EXISTS`，可重跑）：
  - `meal_plan_days`：一週菜單每一天的「不開火（留空）」、單日人數（空值＝沿用全週）、單日加菜；只存和預設不同的日子。
  - `shopping_state_ext`：買菜清單每道菜的人數（依各天人數加總）、比對冰箱後「先不買」的材料。
- **新 API**：
  - `PUT /api/weekly/plan` 多收 `day_meta`（7 天的 `{off, people, extra}`）；`GET /api/weekly/state` 會帶回 `plan.day_meta` 與不在菜池的加菜資料 `extra_dishes`。
  - `POST /api/weekly/add-dish`（食譜頁「排進本週某一天」）、`GET /api/weekly/dishes?slugs=`（加菜時補抓排菜資料）。
  - `POST /api/weekly/push-shopping` 多收 `dish_people`、`skip`、`staples_on`；`merge=false` 取代清單、`true` 合併。
  - `POST /api/fridge/restock`（買好的生鮮放進冰箱）、`POST /api/fridge/remove`（做完把主料從冰箱移除）、`GET /api/fridge/for-recipe/:slug`。
- **「最新食譜」已移除**：`/new`、`/new.html` 轉回首頁（301）。
- 測試：`npm test` 第 10 段涵蓋留空日跳過、單日人數換算、比對冰箱先不買、採買回補、食譜頁插隊；瀏覽器點擊實測腳本在 `/workspace/cooking-system/plans/dynamic-v2/tools/click_test_v2.py`。
