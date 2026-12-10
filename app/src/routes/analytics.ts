import { json, type Router } from '../lib/router.ts';

export function registerAnalyticsRoutes(router: Router): void {
  // 即時查詢 D1 產生全站菜系分析數據（每新增或更新食譜立即反映）
  router.get('/api/analytics', async ({ env }) => {
    const [
      overview,
      byFamily,
      byRegion,
      techByFamily,
      seasoningsByFamily,
      timeBuckets,
      spiceByFamily,
      topIngredients,
      syncMetaRes,
    ] = await Promise.all([
      env.DB.prepare(
        `SELECT COUNT(*) AS total_recipes,
                COUNT(DISTINCT cuisine_family) AS n_families,
                ROUND(AVG(total_min), 1) AS avg_min,
                SUM(CASE WHEN total_min <= 30 THEN 1 ELSE 0 END) AS quick_count,
                SUM(CASE WHEN spice_mode = 'none' THEN 1 ELSE 0 END) AS mild_count
         FROM recipes WHERE is_published = 1 AND is_dish = 1`
      ).first(),
      env.DB.prepare(
        `SELECT cuisine_family AS family,
                COUNT(*) AS count,
                ROUND(AVG(total_min), 1) AS avg_min,
                MIN(total_min) AS min_time,
                MAX(total_min) AS max_time
         FROM recipes
         WHERE is_published = 1 AND is_dish = 1
         GROUP BY cuisine_family
         ORDER BY count DESC`
      ).all(),
      env.DB.prepare(
        `SELECT region_group, region_label, COUNT(*) AS count, ROUND(AVG(total_min), 1) AS avg_min
         FROM recipes
         WHERE is_published = 1 AND is_dish = 1
         GROUP BY region_group, region_label
         ORDER BY count DESC, region_label ASC`
      ).all(),
      env.DB.prepare(
        `SELECT r.cuisine_family AS family, s.tech_group AS technique, COUNT(DISTINCT r.slug) AS count
         FROM recipe_steps s
         JOIN recipes r ON r.slug = s.recipe_slug
         WHERE r.is_published = 1 AND r.is_dish = 1 AND s.tech_group IS NOT NULL AND s.tech_group <> ''
         GROUP BY r.cuisine_family, s.tech_group
         ORDER BY r.cuisine_family, count DESC`
      ).all(),
      env.DB.prepare(
        `SELECT r.cuisine_family AS family,
                COALESCE(d.zh, i.concept_canonical) AS ingredient,
                i.concept_canonical AS concept,
                COUNT(DISTINCT r.slug) AS count
         FROM recipe_ingredients i
         JOIN recipes r ON r.slug = i.recipe_slug
         LEFT JOIN dim_ingredients d ON d.id = i.concept_canonical
         WHERE r.is_published = 1 AND r.is_dish = 1
           AND i.role IN ('調料', '香料')
           AND i.concept_canonical IS NOT NULL
           AND i.concept_canonical NOT IN ('ing/water', 'ing/salt', 'ing/cooking_oil')
         GROUP BY r.cuisine_family, i.concept_canonical
         ORDER BY r.cuisine_family, count DESC`
      ).all(),
      env.DB.prepare(
        `SELECT CASE
                  WHEN total_min <= 20 THEN '20 分鐘內'
                  WHEN total_min <= 30 THEN '21–30 分鐘'
                  WHEN total_min <= 60 THEN '31–60 分鐘'
                  WHEN total_min <= 120 THEN '1–2 小時'
                  ELSE '2 小時以上'
                END AS bucket,
                COUNT(*) AS count
         FROM recipes
         WHERE is_published = 1 AND is_dish = 1 AND total_min IS NOT NULL
         GROUP BY bucket`
      ).all(),
      env.DB.prepare(
        `SELECT cuisine_family AS family, spice_mode, COUNT(*) AS count
         FROM recipes
         WHERE is_published = 1 AND is_dish = 1
         GROUP BY cuisine_family, spice_mode`
      ).all(),
      env.DB.prepare(
        `SELECT COALESCE(d.zh, i.concept_canonical) AS ingredient,
                i.concept_canonical AS concept,
                COUNT(DISTINCT r.slug) AS count
         FROM recipe_ingredients i
         JOIN recipes r ON r.slug = i.recipe_slug
         LEFT JOIN dim_ingredients d ON d.id = i.concept_canonical
         WHERE r.is_published = 1 AND r.is_dish = 1
           AND i.role = '主料'
           AND i.concept_canonical IS NOT NULL
         GROUP BY i.concept_canonical
         ORDER BY count DESC
         LIMIT 15`
      ).all(),
      env.DB.prepare('SELECT key, value FROM sync_meta').all<{ key: string; value: string }>(),
    ]);

    const syncMeta: Record<string, string> = {};
    for (const m of syncMetaRes.results || []) syncMeta[m.key] = m.value;

    // 整理每個菜系家族 Top 10 調味料
    const familyTotals: Record<string, number> = {};
    for (const f of (byFamily.results || []) as Array<{ family: string; count: number }>) {
      familyTotals[f.family] = f.count;
    }

    const topSeasonings: Record<string, Array<{ ingredient: string; count: number; pct: number }>> = {};
    for (const row of (seasoningsByFamily.results || []) as Array<{ family: string; ingredient: string; count: number }>) {
      const arr = (topSeasonings[row.family] ||= []);
      if (arr.length < 10) {
        const tot = familyTotals[row.family] || 1;
        arr.push({ ingredient: row.ingredient, count: row.count, pct: Math.round((row.count * 1000) / tot) / 10 });
      }
    }

    const techMatrix: Record<string, Array<{ technique: string; count: number; pct: number }>> = {};
    for (const row of (techByFamily.results || []) as Array<{ family: string; technique: string; count: number }>) {
      const arr = (techMatrix[row.family] ||= []);
      const tot = familyTotals[row.family] || 1;
      arr.push({ technique: row.technique, count: row.count, pct: Math.round((row.count * 1000) / tot) / 10 });
    }

    const bucketOrder = ['20 分鐘內', '21–30 分鐘', '31–60 分鐘', '1–2 小時', '2 小時以上'];
    const bucketMap = new Map(
      ((timeBuckets.results || []) as Array<{ bucket: string; count: number }>).map((b) => [b.bucket, b.count])
    );

    return json(
      {
        syncMeta,
        overview,
        byFamily: byFamily.results || [],
        byRegion: byRegion.results || [],
        techMatrix,
        topSeasonings,
        timeDistribution: bucketOrder.map((b) => ({ bucket: b, count: bucketMap.get(b) || 0 })),
        spiceByFamily: spiceByFamily.results || [],
        topMainIngredients: topIngredients.results || [],
      },
      200,
      { 'cache-control': 'public, max-age=120' }
    );
  });
  // 菜系分析快照：sync_d1.py 同步時已從全部上架食譜重算好，這裡只讀出來（頁面載入不做重運算）
  router.get('/api/analytics/snapshot', async ({ env, url }) => {
    const want = (url.searchParams.get('keys') || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const res = await env.DB.prepare(
      'SELECT key, part, json, repo_sha, generated_at FROM analytics_snapshots ORDER BY key, part'
    ).all<{ key: string; part: number; json: string; repo_sha: string; generated_at: string }>();
    const rows = res.results || [];
    if (!rows.length) {
      return json({ error: '分析資料還沒準備好，請稍後再試。' }, 503);
    }
    const parts: Record<string, string[]> = {};
    let generatedAt = '';
    let repoSha = '';
    for (const r of rows) {
      if (want.length && !want.includes(r.key)) continue;
      (parts[r.key] ||= []).push(r.json);
      if (r.generated_at > generatedAt) {
        generatedAt = r.generated_at;
        repoSha = r.repo_sha;
      }
    }
    const out: Record<string, unknown> = {};
    for (const [k, list] of Object.entries(parts)) {
      try {
        out[k] = JSON.parse(list.join(''));
      } catch {
        return json({ error: '分析資料讀取失敗，請稍後再試。' }, 500);
      }
    }
    return json(
      { meta: { generated_at: generatedAt, repo_sha: repoSha, keys: Object.keys(out) }, ...out },
      200,
      { 'cache-control': 'public, max-age=300' }
    );
  });
}
