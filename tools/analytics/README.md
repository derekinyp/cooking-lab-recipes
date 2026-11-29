# 食譜分析資料庫匯出

把 `recipes/*.yaml` 與 `vocab/` 整理成可查詢的資料庫，方便以後比較不同菜系。這套工具**只讀取**食譜和詞表，不會改它們，也不會改網站建置程式的行為。

資料庫檔與報告寫在網站倉庫外面，**不要提交到 git，也不要發到公開網站**：

- 資料庫：`/workspace/cooking-system/analytics/recipes.duckdb`
- 一致性報告：`/workspace/cooking-system/analytics/consistency-report.md`
- 示範查詢結果：`/workspace/cooking-system/analytics/demo-queries.md`

YAML 仍是唯一的原始資料。每次重新匯出都會整庫重寫，所以不會跟食譜檔不同步。

## 怎麼重新匯出

需要 Python 3、PyYAML，以及 DuckDB（裝得成就用 DuckDB；否則程式會改寫成 SQLite，副檔名改成 `.sqlite`）。

建議用獨立虛擬環境（不要裝進系統 Python）：

```bash
python3 -m venv /workspace/cooking-system/analytics/.venv
/workspace/cooking-system/analytics/.venv/bin/pip install -r tools/analytics/requirements.txt
```

在 `cooking-lab-recipes` 倉庫根目錄執行：

```bash
/workspace/cooking-system/analytics/.venv/bin/python tools/analytics/export_db.py
```

常用參數：

- `--root` 倉庫根目錄（預設為本工具往上兩層）
- `--db` 資料庫路徑
- `--system-vocab` 流程端詞表目錄（預設 `/workspace/cooking-system/vocab`），用來比對兩份詞表
- `--report`、`--demo-out` 報告路徑
- `--no-demo` 只匯出、不跑示範查詢

查詢時：

```bash
/workspace/cooking-system/analytics/.venv/bin/python -c '
import duckdb
con = duckdb.connect("/workspace/cooking-system/analytics/recipes.duckdb", read_only=True)
print(con.execute("SELECT cuisine_family, COUNT(*) FROM recipes WHERE is_published GROUP BY 1").fetchall())
'
```

示範 SQL 也寫在同目錄的 `queries.sql`。

### 可選：建置完再匯出

不要改 `site/build_site.py`。若希望建置完自動匯出一次，用：

```bash
tools/analytics/build_and_export.sh
```

它會先跑 `site/build_site.py`，再額外匯出。**匯出失敗不會讓建置失敗**。

## 有哪些表

### 維度表（來自 `vocab/`）

| 表 | 內容 |
|---|---|
| `dim_ingredients` | 食材代號、中文名、別名、上層代號（`broader`） |
| `dim_techniques` | 技法，含 facets |
| `dim_cuts` | 刀工 |
| `dim_heat` | 火候與油溫成數（`kind` 為 `level` 或 `oil_level`） |
| `dim_flavor_templates` | 味型／醬汁範本 |
| `dim_cuisines` | 菜系（`axis=tradition`）與地區（`axis=region`） |
| `dim_units` | 單位 |
| `dim_tools` | 工具 |
| `technique_groups` | `site/facets.yaml` 裡的做法大類（原始對照，只含直接列出的代號） |
| `technique_ignore` | 不算進做法分類的準備／收尾技法 |
| `technique_group_resolved` | 每個技法對到的做法大類（與網站相同：只算烹調或收尾，並沿 `broader` 歸類，例如紅燒→燉滷燒燜）。分析烹法請用這張表 |

### 事實表（來自 `recipes/*.yaml`，子食譜會攤平並保留階層）

| 表 | 內容 |
|---|---|
| `recipes` | 一道菜一列：菜名、主要菜系與地區、`cuisine_family`（中式／歐美經典／日本／韓國）、是否已上架、份數、總時間、辣度（來自說明檔）、食材與步驟計數 |
| `recipe_cuisines` | 菜系與地區掛載（可多值） |
| `recipe_sources` | 來源書目 |
| `recipe_components` | 醬汁、醃料等子食譜，含 `parent_component_id`、`depth`、`call_ref` |
| `recipe_ingredients` | 食材列：量、單位、角色（主料／輔料／調料／香料／油脂／芡粉／液體）、`status`。若 `concept` 是「或選」清單，會展開成多列，並標 `is_or_choice`、`or_index` |
| `recipe_states` | 中間產物 |
| `recipe_steps` | 步驟：技法、工具、火候、時間、刀工、溫度 |
| `recipe_step_io` | 步驟的輸入／輸出（食材或中間產物代號） |
| `recipe_step_completions` | 完成樣貌 |
| `export_meta` | 這一次匯出的時間、git 版本、檔案數 |
| `v_published_recipes` | 檢視表：只含已上架食譜 |

已上架與否看 `site/order.yaml`（與網站建置相同）。辣度來自 `site/content/*.yaml` 的 `spice.mode`。

`cuisine_family` 的規則：主要菜系屬於 `site/plan.yaml` 的歐美菜系（或詞表 `group: 西菜`）→ 歐美經典；日本、韓國各自成組；其餘歸中式。

## 分析時怎麼過濾

- 預設請加 `WHERE is_published`，把停放、尚未上架的檔排除（例如資料不足的榨菜肉絲湯）。
- 早期歐美示範菜（班尼迪克蛋、胡椒牛排等）是已上架的合法食譜，留在庫裡，用 `cuisine_family = '歐美經典'` 分開看即可。
- 食材相似度若含水，湯類會被拉得很近，示範查詢已排除 `ing/water`。
- 現在樣本還少，尤其是日本、韓國、歐美，百分比波動會很大。等大約 100 道再做分析頁。

一致性報告每次匯出都會重寫，只給建議、不改檔。
