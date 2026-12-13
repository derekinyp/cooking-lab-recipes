# 振達廚房 — 動態網站部署指南（Cloudflare Free \$0／月）

本目錄 `app/` 是「振達廚房」的動態網站（**Cloudflare Workers + Static Assets + D1 SQLite**），與原有的 `recipes/`、`site/`、`vocab/`、`tests/` 完全共存、互不干擾。

## 架構總覽

- **食譜與詞表（內容主檔）**：維持在 Git 的 `recipes/*.yaml`、`site/content/*.yaml`、`vocab/*.yaml`，繼續沿用原本品質測試關卡。
- **增量同步管線**：`tools/sync_d1.py` 讀取 YAML，只針對**有變動**的食譜產生 SQL 寫入 Cloudflare D1（絕不覆蓋使用者與家庭資料表）。
- **圖片與字型**：`app/scripts/prepare-assets.mjs` 直接從 `site/static/` 複製進 Workers Static Assets 免費託管（靜態請求免費無上限、免開 R2、免綁信用卡）。
- **四主入口（v2 精簡聚焦改版）**：
  - **首頁（`/`）**：全站唯一逛菜挑菜入口，支援關鍵字、別名、變化做法、分類篩選、家常精選、收藏與分頁。
  - **冰箱出菜（`/fridge`）**：維護「我的冰箱」食材資料表，按下「發動配適搜尋」比對可直接開煮／缺 1 樣／缺 2 樣的菜色。
  - **菜單卡（`/menu`）**：像購物車一樣管理已挑菜色與各自份數，自動合併依賣場分區的採買清單；沿用 `shopping_state`／`shopping_state_ext` 與 `shopping_custom_items`（未登入存在 `localStorage`）。舊網址 `/shopping`、`/shopping.html`、`/week-menu`、`/week-menu.html` 均 301 轉址至此。
  - **菜餚的秘密（`/explore/`）**：兩層分頁列整合「1. 總覽」（前導總覽、中華八大、世界二十大三靜態頁，由 `scripts/explore-pages.ts` 同步頂欄）與「2. 基礎構成」（`/explore/basics`，D1 只讀呈現食材大類、調味料與刀工基本做法）。舊網址 `/seasonings`、`/seasonings.html` 301 轉址至 `/explore/basics#seasonings`。
  - **食譜詳頁（`/recipes/:slug`）**：純動態套版（`src/lib/recipe_detail.ts`），附 900px 斷點三鍵廚房工具列（螢幕恆亮／收藏／加入菜單卡）、量匙換算彈窗（`/conversions` 保留直連）、單菜購物清單、流程圖、步驟計時器與個人做菜日誌。
- **多帳號與家庭群組**：
  - **家庭共享**（同一個家庭邀請碼的成員即時同步）：菜單卡（含採買清單與自訂項目）、冰箱庫存。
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

# 2. 同步 /explore/ 靜態三頁頂欄並打包靜態資源
node --experimental-strip-types app/scripts/explore-pages.ts
npm --prefix app run prepare:assets

# 3. 跑 TypeScript 檢查與端到端整合測試（Node 22 內建 SQLite）
npx --prefix app tsc --noEmit -p app
npm --prefix app test

# 4. 啟動本地預覽伺服器或執行瀏覽器實測
PORT=8799 node --experimental-strip-types app/scripts/local-preview.ts
python3 tests/pw_site_v2.py
```
