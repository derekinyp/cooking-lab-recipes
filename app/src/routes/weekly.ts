import { randomId } from '../lib/auth.ts';
import { currentIsoWeek, nowIso, parseJson, prevIsoWeek } from '../lib/escape.ts';
import { json, readBody, type Router } from '../lib/router.ts';

interface HouseholdPrefRow {
  household_id: string;
  dinner_time: string;
  earliest_start: string;
  weekend_earliest_start: string;
  weekday_max_min: number;
  weeknight_total_max_min: number;
  weekend_max_min: number;
  weekend_night_hands_max_min: number;
  weeknight_dishes: number;
  weeknight_soups: number;
  weekend_dishes: number;
  weekend_soups: number;
  menu_servings: number;
  allow_spicy: number;
  allow_spicy_addon: number;
  rice_mode: string;
  burners: number;
  allowed_tools_json: string;
  excluded_slugs_json: string;
  favorite_slugs_json: string;
  avoid_recent_weeks: number;
}

interface WeeklyDishRaw {
  s: string;
  n: string;
  t: number;
  f: number[];
  r: string;
  fav: number;
  k: 's' | 'd';
  p: number;
  g: [number, number][];
  st: number;
  wb: number;
  wa: number;
  wbl: string;
  wal: string;
  sv: number | null;
  q: number;
  h: number;
  rc: number;
  ec: number;
  sp: string;
  sh: number;
  sn: number;
  fb: number;
  dt: string[];
  eq: string[];
  th: string;
  cm: string;
  tag: string;
}

const VALID_HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

function buildWeeklyPayload(
  allDishes: WeeklyDishRaw[],
  meta: { fam: string[]; defaults: Record<string, unknown> },
  pref: HouseholdPrefRow | null,
  recentSlugs: Set<string>
) {
  const def = meta.defaults;
  const dinner = pref?.dinner_time || String(def.dinner_time || '20:00');
  const earliest = pref?.earliest_start || String(def.earliest_start || '17:30');
  const weEarliest = pref?.weekend_earliest_start || String(def.weekend_earliest_start || '16:30');
  const wdMax = pref?.weekday_max_min ?? Number(def.weekday_max_min || 20);
  const nightMax = pref?.weeknight_total_max_min ?? Number(def.weeknight_total_max_min || 30);
  const weMax = pref?.weekend_max_min ?? Number(def.weekend_max_min || 120);
  const weHands = pref?.weekend_night_hands_max_min ?? Number(def.weekend_night_hands_max_min || 120);
  const wdD = pref?.weeknight_dishes ?? Number(def.weeknight_dishes || 2);
  const wdS = pref?.weeknight_soups ?? Number(def.weeknight_soups || 1);
  const weD = pref?.weekend_dishes ?? Number(def.weekend_dishes || 2);
  const weS = pref?.weekend_soups ?? Number(def.weekend_soups || 1);
  const servings = pref?.menu_servings ?? Number(def.menu_servings || 2);
  const allowSpicy = Boolean(pref?.allow_spicy ?? 0);
  const allowSpicyAddon = pref ? Boolean(pref.allow_spicy_addon) : true;
  const riceMode = pref?.rice_mode === 'cooker' ? 'cooker' : 'ready';
  const burners = pref?.burners ?? Number(def.burners || 2);
  const allowedEq = new Set(parseJson<string[]>(pref?.allowed_tools_json, ['wok', 'pan', 'pot', 'cooker']));
  const excludedSet = new Set(
    parseJson<string[]>(pref?.excluded_slugs_json, (def.wkExclude as string[]) || ['shen_ji_tang'])
  );
  const favoriteSet = new Set(
    parseJson<string[]>(pref?.favorite_slugs_json, (def.favorites as string[]) || [])
  );
  const avoidRecent = pref ? Boolean(pref.avoid_recent_weeks) : true;

  // 動態依家庭偏好過濾可排入菜單的菜色池
  const eligible = allDishes
    .filter((d) => {
      if (d.fb) return false; // 禁用食材
      if (d.dt && d.dt.length > 0) return false; // 超出標準家庭廚具
      if (d.eq && d.eq.some((e) => !allowedEq.has(e))) return false; // 家庭設定關掉特定鍋具
      if (d.t > weMax) return false;
      if (!allowSpicy) {
        if (d.sp === 'separate' || d.sh) return false;
        if (d.sn) return false; // 本質是辣的菜
        if (!allowSpicyAddon && d.sp === 'addon') return false;
      }
      return true;
    })
    .map((d) => ({
      ...d,
      fav: favoriteSet.has(d.s) ? 1 : 0,
      recent: avoidRecent && recentSlugs.has(d.s) ? 1 : 0,
    }));

  const days = (def.days as string[]) || ['週一', '週二', '週三', '週四', '週五', '週六', '週日'];
  const weekend = (def.weekend as number[]) || [5, 6];
  const slots = days.map((_, idx) =>
    weekend.includes(idx)
      ? [...Array(weD).fill('d'), ...Array(weS).fill('s')]
      : [...Array(wdD).fill('d'), ...Array(wdS).fill('s')]
  );

  const cfg = {
    days,
    weekend,
    slots,
    preferLong: Boolean(def.weekend_prefer_long ?? true),
    wdMax,
    weMax,
    nightMax,
    oneWok: Boolean(def.one_wok_per_night ?? true),
    burners,
    rice: riceMode,
    riceMin: Number(def.rice_cooker_min || 25),
    early: Boolean(def.early_cooker_soup ?? true),
    dinner,
    earliest,
    earlyHands: Number(def.early_cooker_hands_max_min || 10),
    weHands,
    weEarliest,
    wkExclude: Array.from(excludedSet),
    servings,
    attended: (def.attended as number[]) || [0, 1],
    favBoost: Number(def.favorite_boost || 3),
    longBoost: Number(def.weekend_long_boost || 3),
    soupBoost: Number(def.soup_quick_boost || 3),
    stapleW: Number(def.staple_weight || 0.25),
    eq: (def.eq as string[]) || ['炒鍋', '平底鍋', '湯鍋', '電鍋'],
  };

  const preferences = {
    dinner_time: dinner,
    earliest_start: earliest,
    weekend_earliest_start: weEarliest,
    weekday_max_min: wdMax,
    weeknight_total_max_min: nightMax,
    weekend_max_min: weMax,
    weekend_night_hands_max_min: weHands,
    weeknight_dishes: wdD,
    weeknight_soups: wdS,
    weekend_dishes: weD,
    weekend_soups: weS,
    menu_servings: servings,
    allow_spicy: allowSpicy,
    allow_spicy_addon: allowSpicyAddon,
    rice_mode: riceMode,
    burners,
    allowed_tools: Array.from(allowedEq),
    excluded_slugs: Array.from(excludedSet),
    favorite_slugs: Array.from(favoriteSet),
    avoid_recent_weeks: avoidRecent,
  };

  return { cfg, fam: meta.fam, dishes: eligible, preferences };
}

export function registerWeeklyRoutes(router: Router): void {
  router.get('/api/weekly/state', async ({ url, env, auth }) => {
    const reqWeek = (url.searchParams.get('week') || '').trim();
    const weekKey = /^\d{4}-W\d{2}$/.test(reqWeek) ? reqWeek : currentIsoWeek(0);

    const [metaRow, dishRows] = await Promise.all([
      env.DB.prepare("SELECT json FROM app_blobs WHERE key = 'weekly_meta'").first<{ json: string }>(),
      env.DB.prepare(
        'SELECT weekly_json FROM recipes WHERE is_published = 1 AND is_dish = 1 AND weekly_json IS NOT NULL ORDER BY order_idx ASC'
      ).all<{ weekly_json: string }>(),
    ]);

    if (!metaRow) return json({ error: '尚未同步一週菜單資料。' }, 503);
    const meta = parseJson<{ fam: string[]; defaults: Record<string, unknown> }>(metaRow.json, {
      fam: [],
      defaults: {},
    });
    const allDishes = (dishRows.results || [])
      .map((r) => parseJson<WeeklyDishRaw | null>(r.weekly_json, null))
      .filter((x): x is WeeklyDishRaw => x !== null);

    let pref: HouseholdPrefRow | null = null;
    let savedPlan: { days: string[][]; locked: Record<string, boolean>; servings: number; updated_by: string; updated_at: string } | null =
      null;
    let savedWeeks: string[] = [];
    const recentSlugs = new Set<string>();

    if (auth) {
      const prev1 = prevIsoWeek(weekKey, 1);
      const [prefRow, planRow, recentRows, weeksRes] = await Promise.all([
        env.DB.prepare('SELECT * FROM household_preferences WHERE household_id = ?')
          .bind(auth.household.id)
          .first<HouseholdPrefRow>(),
        env.DB.prepare(
          'SELECT days_json, locked_json, servings, updated_by, updated_at FROM meal_plans WHERE household_id = ? AND week_key = ?'
        )
          .bind(auth.household.id, weekKey)
          .first<{ days_json: string; locked_json: string; servings: number; updated_by: string; updated_at: string }>(),
        env.DB.prepare('SELECT days_json FROM meal_plans WHERE household_id = ? AND week_key = ?')
          .bind(auth.household.id, prev1)
          .first<{ days_json: string }>(),
        env.DB.prepare('SELECT week_key FROM meal_plans WHERE household_id = ? ORDER BY week_key DESC LIMIT 12')
          .bind(auth.household.id)
          .all<{ week_key: string }>(),
      ]);
      pref = prefRow;
      if (planRow) {
        savedPlan = {
          days: parseJson<string[][]>(planRow.days_json, []),
          locked: parseJson<Record<string, boolean>>(planRow.locked_json, {}),
          servings: planRow.servings,
          updated_by: planRow.updated_by || '',
          updated_at: planRow.updated_at,
        };
      }
      if (recentRows) {
        const prevDays = parseJson<string[][]>(recentRows.days_json, []);
        for (const day of prevDays) for (const s of day) recentSlugs.add(s);
      }
      savedWeeks = (weeksRes.results || []).map((r) => r.week_key);
    }

    const data = buildWeeklyPayload(allDishes, meta, pref, recentSlugs);
    return json({
      authenticated: Boolean(auth),
      week_key: weekKey,
      current_week: currentIsoWeek(0),
      next_week: currentIsoWeek(1),
      saved_weeks: savedWeeks,
      recent_slugs: Array.from(recentSlugs),
      plan: savedPlan,
      data: { cfg: data.cfg, fam: data.fam, dishes: data.dishes },
      preferences: data.preferences,
    });
  });

  // 儲存該週菜單與鎖定狀態
  router.put('/api/weekly/plan', async ({ request, env, auth }) => {
    if (!auth) return json({ error: '請先登入以儲存一週菜單。' }, 401);
    const body = await readBody<{
      week_key?: string;
      days?: string[][];
      locked?: Record<string, boolean>;
      servings?: number;
    }>(request);

    const weekKey = typeof body.week_key === 'string' && /^\d{4}-W\d{2}$/.test(body.week_key) ? body.week_key : currentIsoWeek(0);
    if (!Array.isArray(body.days) || body.days.length !== 7) {
      return json({ error: '菜單格式不正確（需包含 7 天）。' }, 400);
    }
    const locked = body.locked && typeof body.locked === 'object' ? body.locked : {};
    const servings = typeof body.servings === 'number' && body.servings >= 1 && body.servings <= 12 ? Math.round(body.servings) : 2;
    const now = nowIso();

    await env.DB.prepare(
      `INSERT INTO meal_plans (id, household_id, week_key, days_json, locked_json, servings, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(household_id, week_key) DO UPDATE SET
         days_json = excluded.days_json,
         locked_json = excluded.locked_json,
         servings = excluded.servings,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at`
    )
      .bind(
        randomId(12),
        auth.household.id,
        weekKey,
        JSON.stringify(body.days),
        JSON.stringify(locked),
        servings,
        auth.user.display_name,
        now
      )
      .run();

    return json({ ok: true, week_key: weekKey, updated_at: now });
  });

  // 更新家庭排菜設定（取代手動修改 vocab/weekly_menu_rules.yaml）
  router.put('/api/weekly/preferences', async ({ request, env, auth }) => {
    if (!auth) return json({ error: '請先登入以儲存家庭廚房設定。' }, 401);
    const b = await readBody<Record<string, unknown>>(request);

    const dinner = VALID_HHMM.test(String(b.dinner_time || '')) ? String(b.dinner_time) : '20:00';
    const earliest = VALID_HHMM.test(String(b.earliest_start || '')) ? String(b.earliest_start) : '17:30';
    const weEarliest = VALID_HHMM.test(String(b.weekend_earliest_start || '')) ? String(b.weekend_earliest_start) : '16:30';
    const clamp = (v: unknown, lo: number, hi: number, fb: number) => {
      const n = Number(v);
      return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : fb;
    };
    const tools = Array.isArray(b.allowed_tools)
      ? b.allowed_tools.map(String).filter((x) => ['wok', 'pan', 'pot', 'cooker'].includes(x))
      : ['wok', 'pan', 'pot', 'cooker'];
    const excluded = Array.isArray(b.excluded_slugs) ? b.excluded_slugs.map(String).filter(Boolean).slice(0, 100) : [];
    const favorites = Array.isArray(b.favorite_slugs) ? b.favorite_slugs.map(String).filter(Boolean).slice(0, 100) : [];
    const now = nowIso();

    await env.DB.prepare(
      `INSERT INTO household_preferences (
        household_id, dinner_time, earliest_start, weekend_earliest_start,
        weekday_max_min, weeknight_total_max_min, weekend_max_min, weekend_night_hands_max_min,
        weeknight_dishes, weeknight_soups, weekend_dishes, weekend_soups,
        menu_servings, allow_spicy, allow_spicy_addon, rice_mode, burners,
        allowed_tools_json, excluded_slugs_json, favorite_slugs_json, avoid_recent_weeks, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(household_id) DO UPDATE SET
        dinner_time = excluded.dinner_time,
        earliest_start = excluded.earliest_start,
        weekend_earliest_start = excluded.weekend_earliest_start,
        weekday_max_min = excluded.weekday_max_min,
        weeknight_total_max_min = excluded.weeknight_total_max_min,
        weekend_max_min = excluded.weekend_max_min,
        weekend_night_hands_max_min = excluded.weekend_night_hands_max_min,
        weeknight_dishes = excluded.weeknight_dishes,
        weeknight_soups = excluded.weeknight_soups,
        weekend_dishes = excluded.weekend_dishes,
        weekend_soups = excluded.weekend_soups,
        menu_servings = excluded.menu_servings,
        allow_spicy = excluded.allow_spicy,
        allow_spicy_addon = excluded.allow_spicy_addon,
        rice_mode = excluded.rice_mode,
        burners = excluded.burners,
        allowed_tools_json = excluded.allowed_tools_json,
        excluded_slugs_json = excluded.excluded_slugs_json,
        favorite_slugs_json = excluded.favorite_slugs_json,
        avoid_recent_weeks = excluded.avoid_recent_weeks,
        updated_at = excluded.updated_at`
    )
      .bind(
        auth.household.id,
        dinner,
        earliest,
        weEarliest,
        clamp(b.weekday_max_min, 10, 90, 20),
        clamp(b.weeknight_total_max_min, 15, 120, 30),
        clamp(b.weekend_max_min, 20, 360, 120),
        clamp(b.weekend_night_hands_max_min, 20, 240, 120),
        clamp(b.weeknight_dishes, 1, 4, 2),
        clamp(b.weeknight_soups, 0, 2, 1),
        clamp(b.weekend_dishes, 1, 4, 2),
        clamp(b.weekend_soups, 0, 2, 1),
        clamp(b.menu_servings, 1, 12, 2),
        b.allow_spicy ? 1 : 0,
        b.allow_spicy_addon === false ? 0 : 1,
        b.rice_mode === 'cooker' ? 'cooker' : 'ready',
        clamp(b.burners, 1, 4, 2),
        JSON.stringify(tools.length ? tools : ['wok', 'pan', 'pot', 'cooker']),
        JSON.stringify(excluded),
        JSON.stringify(favorites),
        b.avoid_recent_weeks === false ? 0 : 1,
        now
      )
      .run();

    return json({ ok: true, updated_at: now });
  });

  // 一鍵把本週菜單全部送進家庭共享買菜清單
  router.post('/api/weekly/push-shopping', async ({ request, env, auth }) => {
    if (!auth) return json({ error: '請先登入。' }, 401);
    const body = await readBody<{ slugs?: string[]; people?: number; merge?: boolean }>(request);
    const incoming = Array.isArray(body.slugs) ? body.slugs.map(String).filter(Boolean) : [];
    if (!incoming.length) return json({ error: '沒有可加入的菜色。' }, 400);

    const cur = await env.DB.prepare('SELECT selected_slugs_json, version FROM shopping_state WHERE household_id = ?')
      .bind(auth.household.id)
      .first<{ selected_slugs_json: string; version: number }>();

    const base = body.merge ? parseJson<string[]>(cur?.selected_slugs_json, []) : [];
    const nextSlugs = Array.from(new Set([...base, ...incoming])).slice(0, 60);
    const people = typeof body.people === 'number' && body.people >= 1 && body.people <= 12 ? Math.round(body.people) : 2;
    const now = nowIso();

    await env.DB.prepare(
      `INSERT INTO shopping_state (household_id, selected_slugs_json, people, staples_on_json, bought_json, version, updated_by, updated_at)
       VALUES (?, ?, ?, '{}', '{}', 1, ?, ?)
       ON CONFLICT(household_id) DO UPDATE SET
         selected_slugs_json = excluded.selected_slugs_json,
         people = excluded.people,
         version = shopping_state.version + 1,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at`
    )
      .bind(auth.household.id, JSON.stringify(nextSlugs), people, auth.user.display_name, now)
      .run();

    return json({ ok: true, count: nextSlugs.length });
  });
}
