import { randomId } from '../lib/auth.ts';
import { nowIso, parseJson } from '../lib/escape.ts';
import { json, readBody, type Router } from '../lib/router.ts';
import type { AuthContext, Env } from '../types.ts';

export async function queryUserFavorites(env: Env, auth: AuthContext | null): Promise<string[]> {
  if (!auth || auth.user.status !== 'active') return [];
  const res = await env.DB.prepare('SELECT recipe_slug FROM user_recipe_state WHERE user_id = ? AND is_favorite = 1 ORDER BY updated_at DESC')
    .bind(auth.user.id)
    .all<{ recipe_slug: string }>();
  return (res.results || []).map((r) => r.recipe_slug);
}

interface RecipeListRow {
  slug: string;
  name: string;
  region_label: string;
  card_text: string;
  card_meta: string;
  time_tag: string;
  total_min: number | null;
  servings: number | null;
  spice_mode: string;
  has_photo: number;
  thumb_file: string;
  order_idx: number;
  facets_json: string;
  search_json: string;
  search_blob: string;
  course: string | null;
  primary_method: string | null;
  adapted_from: string | null;
  hands_on_min: number | null;
  variant_count: number | null;
}

interface SearchRec {
  s: string;
  n: string;
  a?: string[];
  ax?: string[];
  z?: string[];
  zt?: string[];
  v?: Array<{ s: string; n: string; d?: string }>;
  i?: string[];
  ia?: string[];
  iz?: string[];
  mi?: string[];
  p?: string[];
  pi?: string[];
}

const FACET_KEYS = ['ing', 'course', 'grp', 'tech', 'flavor', 'time', 'col'] as const;

// 網址參數名稱：收錄標籤（col）對外叫 collection（保留舊網址相容）
const FACET_PARAM: Record<string, string> = { col: 'collection' };

/**
 * 「30 分鐘上桌」判斷條件：嚴格以總時間 total_min <= 30 判斷（total_min 為空不算入）。
 * 實查資料庫（465 道上架家常菜）：total_min 覆蓋率 465 / 465（100%），
 * total_min <= 30 共 159 道（先前以動手時間 hands_on_min <= 30 計為 323 道，會混入久燉菜）。
 */
function isQuickRecipe(r: { total_min: number | null }, maxMin = 30): boolean {
  return r.total_min !== null && r.total_min <= maxMin;
}

function splitParam(url: URL, key: string): string[] {
  const out: string[] = [];
  for (const raw of url.searchParams.getAll(key)) {
    for (const part of raw.split(',')) {
      const t = part.trim();
      if (t) out.push(t);
    }
  }
  return Array.from(new Set(out));
}

function matchFacet(facets: Record<string, string[]>, sel: Record<string, string[]>, skip?: string): boolean {
  for (const k of FACET_KEYS) {
    if (k === skip || !sel[k]?.length) continue;
    const vals = facets[k] || [];
    if (!sel[k].some((x) => vals.includes(x))) return false;
  }
  return true;
}

function scoreMatch(rec: SearchRec, qRaw: string): { tier: number; why: string } | null {
  const q = qRaw.trim().toLowerCase().replace(/\s+/g, '');
  if (!q) return { tier: 0, why: '' };
  const nameL = rec.n.toLowerCase();
  if (nameL.includes(q)) return { tier: 0, why: '' };

  // 變化形直達代表菜（117 道高度相近的菜併入頁底「也可以這樣做」，可搜到但不獨立計入分析）
  for (const v of rec.v || []) {
    if (v.n.toLowerCase().includes(q)) {
      return { tier: 1, why: `變化形「${v.n}」（見頁底「也可以這樣做」）` };
    }
  }
  for (let k = 0; k < (rec.z || []).length; k++) {
    if (rec.z![k].toLowerCase().includes(q)) {
      const orig = rec.zt?.[k] || rec.n;
      const isName = orig === rec.n || rec.n.startsWith(orig);
      return { tier: isName ? 0 : 1, why: isName || !(rec.a || []).includes(orig) ? '' : `也叫「${orig}」` };
    }
  }
  for (const a of rec.a || []) {
    if (a.toLowerCase().includes(q)) {
      return { tier: 1, why: a === rec.n || rec.n.startsWith(a) ? '' : `也叫「${a}」` };
    }
  }
  for (const ax of rec.ax || []) {
    if (ax.toLowerCase().includes(q)) return { tier: 1, why: '' }; // 大陸說法可搜到但不顯示
  }
  for (const mi of rec.mi || []) {
    if (mi.toLowerCase().includes(q)) {
      // 2026-12-14 振達指示：石膏豆腐改稱板豆腐；原名只作隱藏搜尋別名，命中理由一律顯示板豆腐
      const shown = mi === '石膏豆腐' || mi === '石膏板豆腐' ? '板豆腐' : mi;
      return { tier: 1, why: `主要材料有「${shown}」` };
    }
  }
  for (const ing of rec.i || []) {
    if (ing.toLowerCase().includes(q)) return { tier: 3, why: `材料有「${ing}」` };
  }
  for (let k = 0; k < (rec.ia || []).length; k++) {
    if (rec.ia![k].toLowerCase().includes(q)) {
      const tw = rec.iz?.[k] || '';
      return { tier: 3, why: tw ? `材料有「${tw}」` : '' };
    }
  }
  for (const p of rec.p || []) {
    if (p.toLowerCase().includes(q)) return { tier: 2, why: `讀音相近：${rec.n}` };
  }
  for (let k = 0; k < (rec.pi || []).length; k++) {
    if (rec.pi![k].toLowerCase().includes(q)) {
      const ing = rec.i?.[k] || '';
      return { tier: 3, why: ing ? `材料讀音相近：${ing}` : '' };
    }
  }
  // 簡體或拼音命中變化形（SQL search_blob 已命中但繁體原字沒對上時）
  if ((rec.v || []).length > 0) {
    return { tier: 2, why: `含相關變化做法（見頁底「也可以這樣做」）` };
  }
  return null;
}

export function registerRecipeRoutes(router: Router): void {
  // 動態首頁找菜 API（支援關鍵字、別名、變化形、簡體、拼音、六軸篩選、30 分鐘上桌、基礎構成篩選、排序、收藏與捲動分頁）
  router.get('/api/recipes', async ({ url, env, auth }) => {
    const q = (url.searchParams.get('q') || '').trim();
    const sel: Record<string, string[]> = {};
    for (const k of FACET_KEYS) sel[k] = splitParam(url, FACET_PARAM[k] || k);
    const favOnly = url.searchParams.get('fav') === '1';
    const quickRaw = url.searchParams.get('quick') || url.searchParams.get('maxHandsOn') || '';
    const maxTotalMin =
      quickRaw === '1' || quickRaw === 'true'
        ? 30
        : Number(quickRaw) > 0
          ? Math.min(180, Math.round(Number(quickRaw)))
          : 0;
    const ingParam = (url.searchParams.get('ingredient') || '').trim();
    const seaParam = (url.searchParams.get('seasoning') || '').trim();
    const techParam = (url.searchParams.get('technique') || '').trim();

    const sort = url.searchParams.get('sort') || 'default';
    const page = Math.max(1, Number(url.searchParams.get('page') || 1) || 1);
    const pageSize = Math.min(60, Math.max(6, Number(url.searchParams.get('pageSize') || 24) || 24));

    // slugs=a,b,c：只取指定的幾道菜的卡片資料（菜單卡、清冰箱、本機收藏篩選用），順序照給的順序
    const slugList = splitParam(url, 'slugs').slice(0, 60);
    const bySlugsOnly = url.searchParams.has('slugs');

    const whereParts = ['r.is_published = 1', 'r.is_dish = 1'];
    const binds: unknown[] = [];
    const appliedFilters: Array<{ type: 'ingredient' | 'seasoning' | 'technique'; value: string; label: string }> = [];

    if (bySlugsOnly) {
      if (!slugList.length) whereParts.push('1 = 0');
      else {
        whereParts.push(`r.slug IN (${slugList.map(() => '?').join(',')})`);
        binds.push(...slugList);
      }
    }

    if (q) {
      const qNoSpace = q.toLowerCase().replace(/\s+/g, '');
      whereParts.push('(LOWER(r.name) LIKE ? OR r.search_blob LIKE ?)');
      binds.push(`%${qNoSpace}%`, `%${qNoSpace}%`);
    }

    // 來自 /explore/basics 的精準篩選：ingredient / seasoning（對齊 dim_ingredients 與 recipe_ingredients；支援逗號分隔多 id 取 OR 聯集）
    async function addIngredientFilter(type: 'ingredient' | 'seasoning', val: string) {
      if (!val) return;
      const parts = Array.from(new Set(val.split(',').map((s) => s.trim()).filter(Boolean)));
      if (!parts.length) return;
      if (parts.length === 1) {
        const single = parts[0];
        const dim = await env.DB.prepare(
          `SELECT id, zh FROM dim_ingredients WHERE (id = ? OR zh = ?) AND alias_of IS NULL LIMIT 1`
        )
          .bind(single, single)
          .first<{ id: string; zh: string }>();
        if (dim) {
          whereParts.push(
            `EXISTS (SELECT 1 FROM recipe_ingredients ri WHERE ri.recipe_slug = r.slug AND ri.concept_id = ?)`
          );
          binds.push(dim.id);
          appliedFilters.push({ type, value: dim.id, label: dim.zh });
        } else {
          // 若直接傳文字且未對上 dim_ingredients，退回比對 recipe_ingredients.label
          whereParts.push(
            `EXISTS (SELECT 1 FROM recipe_ingredients ri WHERE ri.recipe_slug = r.slug AND (ri.concept_id = ? OR ri.label LIKE ?))`
          );
          binds.push(single, `%${single}%`);
          appliedFilters.push({ type, value: single, label: single });
        }
        return;
      }

      const resolvedIds: string[] = [];
      const labels: string[] = [];
      for (const part of parts) {
        const dim = await env.DB.prepare(
          `SELECT id, zh FROM dim_ingredients WHERE (id = ? OR zh = ?) AND alias_of IS NULL LIMIT 1`
        )
          .bind(part, part)
          .first<{ id: string; zh: string }>();
        if (dim) {
          if (!resolvedIds.includes(dim.id)) resolvedIds.push(dim.id);
          if (!labels.includes(dim.zh)) labels.push(dim.zh);
        } else {
          if (!resolvedIds.includes(part)) resolvedIds.push(part);
          if (!labels.includes(part)) labels.push(part);
        }
      }
      if (resolvedIds.length) {
        whereParts.push(
          `EXISTS (SELECT 1 FROM recipe_ingredients ri WHERE ri.recipe_slug = r.slug AND ri.concept_id IN (${resolvedIds.map(() => '?').join(',')}))`
        );
        binds.push(...resolvedIds);
        appliedFilters.push({
          type,
          value: resolvedIds.join(','),
          label: labels.join('、'),
        });
      }
    }

    if (ingParam) await addIngredientFilter('ingredient', ingParam);
    if (seaParam) await addIngredientFilter('seasoning', seaParam);

    if (techParam) {
      const dimT = await env.DB.prepare(
        `SELECT id, zh FROM dim_techniques WHERE id = ? OR zh = ? LIMIT 1`
      )
        .bind(techParam, techParam)
        .first<{ id: string; zh: string }>();
      if (dimT) {
        whereParts.push(
          `EXISTS (SELECT 1 FROM recipe_steps rs WHERE rs.recipe_slug = r.slug AND rs.technique_id = ?)`
        );
        binds.push(dimT.id);
        appliedFilters.push({ type: 'technique', value: dimT.id, label: dimT.zh });
      } else {
        whereParts.push(
          `EXISTS (SELECT 1 FROM recipe_steps rs WHERE rs.recipe_slug = r.slug AND rs.technique_id = ?)`
        );
        binds.push(techParam);
        appliedFilters.push({ type: 'technique', value: techParam, label: techParam });
      }
    }

    const sql = `SELECT r.slug, r.name, r.region_label, r.card_text, r.card_meta, r.time_tag, r.total_min, r.servings,
                        r.spice_mode, r.has_photo, r.thumb_file, r.order_idx, r.facets_json, r.search_json, r.search_blob,
                        rt.course, rt.primary_method, rt.adapted_from, rt.hands_on_min, rt.variant_count
                 FROM recipes r
                 LEFT JOIN recipe_taxonomy rt ON rt.recipe_slug = r.slug
                 WHERE ${whereParts.join(' AND ')}
                 ORDER BY r.order_idx ASC`;

    const res = await env.DB.prepare(sql).bind(...binds).all<RecipeListRow>();
    const allRows = res.results || [];

    // 載入個人收藏與煮過次數（僅限已開通登入者）
    const favSet = new Set<string>();
    const cookCounts = new Map<string, number>();
    if (auth && auth.user.status === 'active') {
      const [favRes, logRes] = await Promise.all([
        env.DB.prepare('SELECT recipe_slug FROM user_recipe_state WHERE user_id = ? AND is_favorite = 1')
          .bind(auth.user.id)
          .all<{ recipe_slug: string }>(),
        env.DB.prepare('SELECT recipe_slug, COUNT(*) AS cnt FROM cook_logs WHERE user_id = ? GROUP BY recipe_slug')
          .bind(auth.user.id)
          .all<{ recipe_slug: string; cnt: number }>(),
      ]);
      for (const r of favRes.results || []) favSet.add(r.recipe_slug);
      for (const r of logRes.results || []) cookCounts.set(r.recipe_slug, r.cnt);
    }

    // 計算每個項目的搜尋分層與 facets
    const baseParsed = allRows
      .map((r) => {
        const facets = parseJson<Record<string, string[]>>(r.facets_json, {});
        const rec = parseJson<SearchRec>(r.search_json, { s: r.slug, n: r.name });
        const hit = q ? scoreMatch(rec, q) : { tier: 0, why: '' };
        if (q && !hit) return null;
        if (favOnly && !favSet.has(r.slug)) return null;
        return { r, facets, hit: hit! };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);

    // 與目前搜尋／分類／收藏條件連動的「30 分鐘上桌」符合道數（嚴格以 total_min <= 30 計算）
    const quickCount = baseParsed.filter((item) => matchFacet(item.facets, sel) && isQuickRecipe(item.r, 30)).length;

    const parsed = maxTotalMin > 0 ? baseParsed.filter((item) => isQuickRecipe(item.r, maxTotalMin)) : baseParsed;

    // 動態計算各分類選項的即時件數（電商式 cross-facet counts）
    const facetCounts: Record<string, Record<string, number>> = {};
    for (const k of FACET_KEYS) facetCounts[k] = {};
    for (const k of FACET_KEYS) {
      for (const item of parsed) {
        if (!matchFacet(item.facets, sel, k)) continue;
        for (const v of item.facets[k] || []) {
          facetCounts[k][v] = (facetCounts[k][v] || 0) + 1;
        }
      }
    }

    const filtered = parsed.filter((item) => matchFacet(item.facets, sel));

    if (q) {
      filtered.sort((a, b) => a.hit.tier - b.hit.tier || a.r.order_idx - b.r.order_idx);
    } else if (sort === 'hands_asc') {
      filtered.sort(
        (a, b) => (a.r.hands_on_min ?? a.r.total_min ?? 9999) - (b.r.hands_on_min ?? b.r.total_min ?? 9999) || a.r.order_idx - b.r.order_idx
      );
    } else if (sort === 'time_asc') {
      filtered.sort((a, b) => (a.r.total_min ?? 9999) - (b.r.total_min ?? 9999) || a.r.order_idx - b.r.order_idx);
    } else if (sort === 'time_desc') {
      filtered.sort((a, b) => (b.r.total_min ?? 0) - (a.r.total_min ?? 0) || a.r.order_idx - b.r.order_idx);
    } else if (sort === 'cooked') {
      filtered.sort((a, b) => (cookCounts.get(b.r.slug) || 0) - (cookCounts.get(a.r.slug) || 0) || a.r.order_idx - b.r.order_idx);
    }

    if (bySlugsOnly) {
      const order = new Map(slugList.map((sl, i) => [sl, i] as const));
      filtered.sort((a, b) => (order.get(a.r.slug) ?? 0) - (order.get(b.r.slug) ?? 0));
    }

    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(page, totalPages);
    const start = (safePage - 1) * pageSize;
    const items = filtered.slice(start, start + pageSize).map(({ r, hit, facets }) => ({
      slug: r.slug,
      name: r.name,
      region_label: r.region_label,
      course: r.course || '',
      primary_method: r.primary_method || '',
      adapted_from: r.adapted_from || '',
      hands_on_min: r.hands_on_min,
      variant_count: r.variant_count || 0,
      card_text: r.card_text,
      card_meta: r.card_meta,
      time_tag: r.time_tag,
      total_min: r.total_min,
      servings: r.servings,
      spice_mode: r.spice_mode,
      has_photo: Boolean(r.has_photo),
      thumb_url: r.thumb_file ? `/assets/photos/${r.thumb_file}` : '',
      why: hit.why,
      collections: facets.col || [],
      is_favorite: favSet.has(r.slug),
      cook_count: cookCounts.get(r.slug) || 0,
    }));

    return json({
      total,
      quickCount,
      page: safePage,
      pageSize,
      totalPages,
      hasMore: start + items.length < total,
      appliedFilters,
      items,
      facetCounts,
    });
  });

  // 取得個人在某道食譜的狀態與做菜紀錄（個人私密，依 user_id 隔離；門禁已要求 active）
  router.get('/api/recipes/:slug/state', async ({ params, env, auth }) => {
    if (!auth) return json({ error: '請先登入。', code: 'AUTH_REQUIRED' }, 401);
    if (auth.user.status !== 'active') return json({ error: '帳號等待管理員審核開通。', code: 'ACCOUNT_PENDING' }, 403);
    const slug = params.slug;
    const [st, logsRes] = await Promise.all([
      env.DB.prepare(
        'SELECT scale, checked_steps_json, personal_note, is_favorite, updated_at FROM user_recipe_state WHERE user_id = ? AND recipe_slug = ?'
      )
        .bind(auth.user.id, slug)
        .first<{
          scale: number;
          checked_steps_json: string;
          personal_note: string;
          is_favorite: number;
          updated_at: string;
        }>(),
      env.DB.prepare(
        'SELECT id, cooked_date, rating, notes, servings_used, created_at FROM cook_logs WHERE user_id = ? AND recipe_slug = ? ORDER BY cooked_date DESC, created_at DESC LIMIT 30'
      )
        .bind(auth.user.id, slug)
        .all(),
    ]);

    return json({
      authenticated: true,
      state: st
        ? {
            scale: st.scale,
            checked_steps: parseJson<number[]>(st.checked_steps_json, []),
            personal_note: st.personal_note || '',
            is_favorite: Boolean(st.is_favorite),
            updated_at: st.updated_at,
          }
        : { scale: 1, checked_steps: [], personal_note: '', is_favorite: false },
      logs: logsRes.results || [],
    });
  });

  // 儲存個人食譜狀態（份量、步驟勾選、個人常駐備註、收藏）
  router.put('/api/recipes/:slug/state', async ({ params, request, env, auth }) => {
    if (!auth) return json({ error: '請先登入以跨裝置同步個人食譜狀態。', code: 'AUTH_REQUIRED' }, 401);
    if (auth.user.status !== 'active') return json({ error: '帳號等待管理員審核開通。', code: 'ACCOUNT_PENDING' }, 403);
    const slug = params.slug;
    const body = await readBody<{
      scale?: number;
      checked_steps?: number[];
      personal_note?: string;
      is_favorite?: boolean;
    }>(request);

    const existing = await env.DB.prepare(
      'SELECT scale, checked_steps_json, personal_note, is_favorite FROM user_recipe_state WHERE user_id = ? AND recipe_slug = ?'
    )
      .bind(auth.user.id, slug)
      .first<{ scale: number; checked_steps_json: string; personal_note: string; is_favorite: number }>();

    const scale = typeof body.scale === 'number' && body.scale > 0 && body.scale <= 10 ? body.scale : existing?.scale ?? 1;
    const checkedSteps = Array.isArray(body.checked_steps)
      ? body.checked_steps.map(Number).filter((n) => Number.isFinite(n))
      : parseJson<number[]>(existing?.checked_steps_json, []);
    const personalNote =
      typeof body.personal_note === 'string' ? body.personal_note.slice(0, 2000) : existing?.personal_note ?? '';
    const isFav =
      typeof body.is_favorite === 'boolean' ? (body.is_favorite ? 1 : 0) : existing?.is_favorite ?? 0;
    const now = nowIso();

    await env.DB.prepare(
      `INSERT INTO user_recipe_state (user_id, recipe_slug, scale, checked_steps_json, personal_note, is_favorite, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, recipe_slug) DO UPDATE SET
         scale = excluded.scale,
         checked_steps_json = excluded.checked_steps_json,
         personal_note = excluded.personal_note,
         is_favorite = excluded.is_favorite,
         updated_at = excluded.updated_at`
    )
      .bind(auth.user.id, slug, scale, JSON.stringify(checkedSteps), personalNote, isFav, now)
      .run();

    return json({
      ok: true,
      state: { scale, checked_steps: checkedSteps, personal_note: personalNote, is_favorite: Boolean(isFav), updated_at: now },
    });
  });

  // 新增個人做菜紀錄
  router.post('/api/recipes/:slug/logs', async ({ params, request, env, auth }) => {
    if (!auth) return json({ error: '請先登入以記錄個人做菜日誌。', code: 'AUTH_REQUIRED' }, 401);
    if (auth.user.status !== 'active') return json({ error: '帳號等待管理員審核開通。', code: 'ACCOUNT_PENDING' }, 403);
    const slug = params.slug;
    const body = await readBody<{
      cooked_date?: string;
      rating?: number | null;
      notes?: string;
      servings_used?: number | null;
    }>(request);

    const id = randomId(12);
    const cookedDate =
      typeof body.cooked_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.cooked_date)
        ? body.cooked_date
        : new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
    const rating =
      typeof body.rating === 'number' && body.rating >= 1 && body.rating <= 5 ? Math.round(body.rating) : null;
    const notes = String(body.notes || '').trim().slice(0, 2000);
    const servingsUsed =
      typeof body.servings_used === 'number' && body.servings_used > 0 ? body.servings_used : null;
    const now = nowIso();

    await env.DB.prepare(
      `INSERT INTO cook_logs (id, user_id, recipe_slug, cooked_date, rating, notes, servings_used, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
      .bind(id, auth.user.id, slug, cookedDate, rating, notes, servingsUsed, now, now)
      .run();

    return json({ ok: true, log: { id, cooked_date: cookedDate, rating, notes, servings_used: servingsUsed, created_at: now } }, 201);
  });

  router.delete('/api/cook-logs/:id', async ({ params, env, auth }) => {
    if (!auth) return json({ error: '請先登入。', code: 'AUTH_REQUIRED' }, 401);
    if (auth.user.status !== 'active') return json({ error: '帳號等待管理員審核開通。', code: 'ACCOUNT_PENDING' }, 403);
    await env.DB.prepare('DELETE FROM cook_logs WHERE id = ? AND user_id = ?')
      .bind(params.id, auth.user.id)
      .run();
    return json({ ok: true });
  });
}
