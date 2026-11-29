-- 示範查詢。export_db.py --demo 會執行同邏輯的查詢並寫出結果。
-- 預設只看已上架食譜（is_published = TRUE）。
-- 烹法分組沿用 site/facets.yaml 的 technique_groups；未列且非 ignore 的歸「其他」。

-- Q1 各菜系家族的烹法占比（一道菜可同時落入多個做法類）
WITH pub AS (
  SELECT * FROM recipes WHERE is_published
),
mapped AS (
  SELECT DISTINCT s.recipe_id, p.cuisine_family,
         COALESCE(g.group_name, CASE WHEN s.technique_id IN (SELECT technique_id FROM technique_ignore) THEN NULL ELSE '其他' END) AS technique_group
  FROM recipe_steps s
  JOIN pub p ON p.recipe_id = s.recipe_id
  LEFT JOIN technique_groups g ON g.technique_id = s.technique_id
  WHERE s.technique_id IS NOT NULL
),
tot AS (
  SELECT cuisine_family, COUNT(*) AS n_recipes FROM pub GROUP BY 1
)
SELECT m.cuisine_family,
       m.technique_group,
       COUNT(DISTINCT m.recipe_id) AS n_recipes,
       t.n_recipes AS family_total,
       ROUND(100.0 * COUNT(DISTINCT m.recipe_id) / t.n_recipes, 1) AS pct
FROM mapped m
JOIN tot t ON t.cuisine_family = m.cuisine_family
WHERE m.technique_group IS NOT NULL
GROUP BY 1, 2, 4
ORDER BY m.cuisine_family, pct DESC, m.technique_group;

-- Q2 各主要菜系的烹法占比
WITH pub AS (
  SELECT * FROM recipes WHERE is_published
),
mapped AS (
  SELECT DISTINCT s.recipe_id, p.primary_cuisine_id, p.primary_cuisine_zh,
         COALESCE(g.group_name, CASE WHEN s.technique_id IN (SELECT technique_id FROM technique_ignore) THEN NULL ELSE '其他' END) AS technique_group
  FROM recipe_steps s
  JOIN pub p ON p.recipe_id = s.recipe_id
  LEFT JOIN technique_groups g ON g.technique_id = s.technique_id
  WHERE s.technique_id IS NOT NULL
),
tot AS (
  SELECT primary_cuisine_id, COUNT(*) AS n_recipes FROM pub GROUP BY 1
)
SELECT m.primary_cuisine_zh,
       m.technique_group,
       COUNT(DISTINCT m.recipe_id) AS n_recipes,
       t.n_recipes AS cuisine_total,
       ROUND(100.0 * COUNT(DISTINCT m.recipe_id) / t.n_recipes, 1) AS pct
FROM mapped m
JOIN tot t ON t.primary_cuisine_id = m.primary_cuisine_id
WHERE m.technique_group IS NOT NULL
GROUP BY 1, 2, 4, m.primary_cuisine_id
ORDER BY t.n_recipes DESC, m.primary_cuisine_zh, pct DESC;

-- Q3 各菜系家族最常用的調味料（調料或香料；同一道菜同一代號只算一次）
WITH pub AS (
  SELECT * FROM recipes WHERE is_published
),
used AS (
  SELECT DISTINCT i.recipe_id, p.cuisine_family, i.concept_id
  FROM recipe_ingredients i
  JOIN pub p ON p.recipe_id = i.recipe_id
  WHERE i.role IN ('調料', '香料')
    AND i.concept_id IS NOT NULL
    AND i.or_index = 0
),
ranked AS (
  SELECT u.cuisine_family, u.concept_id,
         COALESCE(d.zh, u.concept_id) AS ingredient_zh,
         COUNT(*) AS n_recipes,
         ROW_NUMBER() OVER (PARTITION BY u.cuisine_family ORDER BY COUNT(*) DESC, u.concept_id) AS rk
  FROM used u
  LEFT JOIN dim_ingredients d ON d.id = u.concept_id
  GROUP BY 1, 2, 3
)
SELECT cuisine_family, rk, ingredient_zh, concept_id, n_recipes
FROM ranked
WHERE rk <= 8
ORDER BY cuisine_family, rk;

-- Q4 各菜系家族的平均食材數
SELECT cuisine_family,
       COUNT(*) AS n_recipes,
       ROUND(AVG(n_ingredient_rows), 1) AS avg_rows,
       ROUND(AVG(n_ingredient_concepts), 1) AS avg_concepts_excl_water,
       MIN(n_ingredient_concepts) AS min_concepts,
       MAX(n_ingredient_concepts) AS max_concepts,
       ROUND(AVG(total_min), 1) AS avg_total_min
FROM recipes
WHERE is_published
GROUP BY 1
ORDER BY n_recipes DESC, cuisine_family;

-- Q4b 各主要菜系
SELECT primary_cuisine_zh,
       COUNT(*) AS n_recipes,
       ROUND(AVG(n_ingredient_concepts), 1) AS avg_concepts_excl_water,
       ROUND(AVG(total_min), 1) AS avg_total_min
FROM recipes
WHERE is_published
GROUP BY 1
ORDER BY n_recipes DESC, primary_cuisine_zh;

-- Q5 已上架食譜兩兩食材 Jaccard 前 10（排除水；或選食材只取第一個代號）
WITH base AS (
  SELECT DISTINCT r.recipe_id, r.name_zh, r.cuisine_family, i.concept_id
  FROM recipes r
  JOIN recipe_ingredients i ON i.recipe_id = r.recipe_id
  WHERE r.is_published
    AND i.concept_id IS NOT NULL
    AND i.concept_id <> 'ing/water'
    AND i.or_index = 0
),
sizes AS (
  SELECT recipe_id, COUNT(*) AS n FROM base GROUP BY 1
),
pairs AS (
  SELECT a.recipe_id AS a_id, b.recipe_id AS b_id, COUNT(*) AS intersection
  FROM base a
  JOIN base b ON a.concept_id = b.concept_id AND a.recipe_id < b.recipe_id
  GROUP BY 1, 2
)
SELECT a.name_zh AS recipe_a,
       b.name_zh AS recipe_b,
       a.cuisine_family AS family_a,
       b.cuisine_family AS family_b,
       p.intersection,
       sa.n + sb.n - p.intersection AS union_n,
       ROUND(p.intersection * 1.0 / (sa.n + sb.n - p.intersection), 3) AS jaccard
FROM pairs p
JOIN recipes a ON a.recipe_id = p.a_id
JOIN recipes b ON b.recipe_id = p.b_id
JOIN sizes sa ON sa.recipe_id = p.a_id
JOIN sizes sb ON sb.recipe_id = p.b_id
ORDER BY jaccard DESC, recipe_a, recipe_b
LIMIT 10;
