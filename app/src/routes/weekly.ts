import { randomId } from '../lib/auth.ts';
import { currentIsoWeek, nowIso, parseJson, prevIsoWeek } from '../lib/escape.ts';
import { json, readBody, type Router } from '../lib/router.ts';
import type { Env } from '../types.ts';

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
const VALID_WEEK = /^\d{4}-W\d{2}$/;
const VALID_SLUG = /^[a-z0-9_]{1,80}$/;

export interface DayMeta {
  off: boolean;
  people: number | null;
  extra: string[];
}

function cleanSlugList(v: unknown, max: number): string[] {
  if (!Array.isArray(v)) return [];
  return v.map(String).filter((s) => VALID_SLUG.test(s)).slice(0, max);
}

// 把前端送來的單日設定整理成 7 天：留空（不開火）、單日人數（null＝沿用全週）、單日加菜
export function normalizeDayMeta(raw: unknown): DayMeta[] {
  const arr = Array.isArray(raw) ? raw : [];
  return Array.from({ length: 7 }, (_, i) => {
    const m = (arr[i] && typeof arr[i] === 'object' ? arr[i] : {}) as Record<string, unknown>;
    const p = Number(m.people);
    return {
      off: Boolean(m.off),
      people: m.people === null || m.people === undefined || m.people === '' || !Number.isFinite(p) ? null : Math.min(20, Math.max(1, Math.round(p))),
      extra: Array.from(new Set(cleanSlugList(m.extra, 12))),
    };
  });
}

function isDefaultMeta(m: DayMeta): boolean {
  return !m.off && m.people === null && m.extra.length === 0;
}

async function loadDayMeta(env: Env, householdId: string, weekKey: string): Promise<DayMeta[]> {
  const res = await env.DB.prepare(
    'SELECT day_idx, is_off, people, extra_json FROM meal_plan_days WHERE household_id = ? AND week_key = ? ORDER BY day_idx ASC'
  )
    .bind(householdId, weekKey)
    .all<{ day_idx: number; is_off: number; people: number | null; extra_json: string }>();
  const out = normalizeDayMeta([]);
  for (const r of res.results || []) {
    if (r.day_idx < 0 || r.day_idx > 6) continue;
    out[r.day_idx] = {
      off: Boolean(r.is_off),
      people: r.people ?? null,
      extra: parseJson<string[]>(r.extra_json, []),
    };
  }
  return out;
}

function dayMetaStatements(env: Env, householdId: string, weekKey: string, meta: DayMeta[], by: string, now: string) {
  const stmts = [env.DB.prepare('DELETE FROM meal_plan_days WHERE household_id = ? AND week_key = ?').bind(householdId, weekKey)];
  meta.forEach((m, i) => {
    if (isDefaultMeta(m)) return;
    stmts.push(
      env.DB.prepare(
        'INSERT INTO meal_plan_days (household_id, week_key, day_idx, is_off, people, extra_json, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      ).bind(householdId, weekKey, i, m.off ? 1 : 0, m.people, JSON.stringify(m.extra), by, now)
    );
  });
  return stmts;
}

function upsertPlanStatement(
  env: Env,
  householdId: string,
  weekKey: string,
  days: string[][],
  locked: Record<string, boolean>,
  servings: number,
  by: string,
  now: string
) {
  return env.DB.prepare(
    `INSERT INTO meal_plans (id, household_id, week_key, days_json, locked_json, servings, updated_by, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(household_id, week_key) DO UPDATE SET
       days_json = excluded.days_json,
       locked_json = excluded.locked_json,
       servings = excluded.servings,
       updated_by = excluded.updated_by,
       updated_at = excluded.updated_at`
  ).bind(randomId(12), householdId, weekKey, JSON.stringify(days), JSON.stringify(locked), servings, by, now);
}

function cleanDays(raw: unknown): string[][] | null {
  if (!Array.isArray(raw) || raw.length !== 7) return null;
  return raw.map((l) => cleanSlugList(l, 12));
}

// 每道菜要買幾人份：依各天實際人數加總（留空的日子不算）
export function dishPeopleFromPlan(days: string[][], meta: DayMeta[], weekServings: number): Record<string, number> {
  const out: Record<string, number> = {};
  days.forEach((l, i) => {
    const m = meta[i];
    if (m && m.off) return;
    const ppl = m && m.people ? m.people : weekServings;
    for (const s of [...l, ...(m ? m.extra : [])]) out[s] = (out[s] || 0) + ppl;
  });
  return out;
}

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
    let savedPlan: {
      days: string[][];
      locked: Record<string, boolean>;
      servings: number;
      updated_by: string;
      updated_at: string;
      day_meta: DayMeta[];
    } | null = null;
    let savedWeeks: string[] = [];
    const recentSlugs = new Set<string>();

    if (auth) {
      const prev1 = prevIsoWeek(weekKey, 1);
      const [prefRow, planRow, recentRows, weeksRes, dayMeta] = await Promise.all([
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
        loadDayMeta(env, auth.household.id, weekKey),
      ]);
      pref = prefRow;
      if (planRow) {
        savedPlan = {
          days: parseJson<string[][]>(planRow.days_json, []),
          locked: parseJson<Record<string, boolean>>(planRow.locked_json, {}),
          servings: planRow.servings,
          updated_by: planRow.updated_by || '',
          updated_at: planRow.updated_at,
          day_meta: dayMeta,
        };
      }
      if (recentRows) {
        const prevDays = parseJson<string[][]>(recentRows.days_json, []);
        for (const day of prevDays) for (const s of day) recentSlugs.add(s);
      }
      savedWeeks = (weeksRes.results || []).map((r) => r.week_key);
    }

    const data = buildWeeklyPayload(allDishes, meta, pref, recentSlugs);
    // 菜單裡有、但不在自動排菜菜池的菜（手動加菜、從食譜頁排進來、或改過家庭規則）：另外附上資料，畫面才排得出來
    const eligibleSet = new Set(data.dishes.map((d) => d.s));
    const referenced = new Set<string>();
    if (savedPlan) {
      for (const l of savedPlan.days) for (const s of l) referenced.add(s);
      for (const m of savedPlan.day_meta) for (const s of m.extra) referenced.add(s);
    }
    const extraDishes = allDishes.filter((d) => referenced.has(d.s) && !eligibleSet.has(d.s));
    return json({
      extra_dishes: extraDishes,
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
      day_meta?: unknown;
    }>(request);

    const weekKey = typeof body.week_key === 'string' && VALID_WEEK.test(body.week_key) ? body.week_key : currentIsoWeek(0);
    const days = cleanDays(body.days);
    if (!days) {
      return json({ error: '菜單格式不正確（需包含 7 天）。' }, 400);
    }
    const dayMeta = normalizeDayMeta(body.day_meta);
    const locked = body.locked && typeof body.locked === 'object' ? body.locked : {};
    const servings = typeof body.servings === 'number' && body.servings >= 1 && body.servings <= 12 ? Math.round(body.servings) : 2;
    const now = nowIso();

    await env.DB.batch([
      upsertPlanStatement(env, auth.household.id, weekKey, days, locked, servings, auth.user.display_name, now),
      ...dayMetaStatements(env, auth.household.id, weekKey, dayMeta, auth.user.display_name, now),
    ]);

    return json({ ok: true, week_key: weekKey, updated_at: now, day_meta: dayMeta });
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

  // 一週菜單送進家庭共享買菜清單：
  //   merge=false 取代目前清單；merge=true 和目前清單合併。
  //   dish_people：每道菜要買幾人份（依各天人數加總）；skip：比對冰箱後「先不買」的材料（材料鍵）；staples_on：常備料裡這次要買的。
  router.post('/api/weekly/push-shopping', async ({ request, env, auth }) => {
    if (!auth) return json({ error: '請先登入。' }, 401);
    const body = await readBody<{
      slugs?: string[];
      people?: number;
      merge?: boolean;
      dish_people?: Record<string, number>;
      skip?: string[];
      staples_on?: Record<string, boolean>;
    }>(request);
    const incoming = cleanSlugList(body.slugs, 60);
    if (!incoming.length) return json({ error: '沒有可加入的菜色。' }, 400);
    const merge = Boolean(body.merge);

    const [cur, ext] = await Promise.all([
      env.DB.prepare('SELECT selected_slugs_json, people, staples_on_json, bought_json FROM shopping_state WHERE household_id = ?')
        .bind(auth.household.id)
        .first<{ selected_slugs_json: string; people: number; staples_on_json: string; bought_json: string }>(),
      env.DB.prepare('SELECT dish_people_json, skip_json FROM shopping_state_ext WHERE household_id = ?')
        .bind(auth.household.id)
        .first<{ dish_people_json: string; skip_json: string }>(),
    ]);

    const base = merge ? parseJson<string[]>(cur?.selected_slugs_json, []) : [];
    const nextSlugs = Array.from(new Set([...base, ...incoming])).slice(0, 60);
    const hasPeople = typeof body.people === 'number' && body.people >= 1 && body.people <= 12;
    const people = hasPeople ? Math.round(body.people as number) : merge && cur ? cur.people : 2;

    const dishPeople: Record<string, number> = merge ? parseJson<Record<string, number>>(ext?.dish_people_json, {}) : {};
    if (body.dish_people && typeof body.dish_people === 'object') {
      for (const [s, n] of Object.entries(body.dish_people)) {
        const v = Number(n);
        if (VALID_SLUG.test(s) && incoming.includes(s) && Number.isFinite(v) && v >= 1) dishPeople[s] = Math.min(60, Math.round(v));
      }
    }
    for (const s of Object.keys(dishPeople)) if (!nextSlugs.includes(s)) delete dishPeople[s];

    const skip: Record<string, boolean> = merge ? parseJson<Record<string, boolean>>(ext?.skip_json, {}) : {};
    if (Array.isArray(body.skip)) for (const k of body.skip.map(String).slice(0, 300)) if (k) skip[k.slice(0, 80)] = true;

    const staplesOn: Record<string, boolean> = merge ? parseJson<Record<string, boolean>>(cur?.staples_on_json, {}) : {};
    if (body.staples_on && typeof body.staples_on === 'object') {
      for (const [k, v] of Object.entries(body.staples_on)) if (v) staplesOn[String(k).slice(0, 80)] = true;   // 鍵是食材代號（ing/xxx）
    }
    const bought = merge ? parseJson<Record<string, boolean>>(cur?.bought_json, {}) : {};
    const now = nowIso();

    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO shopping_state (household_id, selected_slugs_json, people, staples_on_json, bought_json, version, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?)
         ON CONFLICT(household_id) DO UPDATE SET
           selected_slugs_json = excluded.selected_slugs_json,
           people = excluded.people,
           staples_on_json = excluded.staples_on_json,
           bought_json = excluded.bought_json,
           version = shopping_state.version + 1,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`
      ).bind(
        auth.household.id,
        JSON.stringify(nextSlugs),
        people,
        JSON.stringify(staplesOn),
        JSON.stringify(bought),
        auth.user.display_name,
        now
      ),
      env.DB.prepare(
        `INSERT INTO shopping_state_ext (household_id, dish_people_json, skip_json, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(household_id) DO UPDATE SET
           dish_people_json = excluded.dish_people_json,
           skip_json = excluded.skip_json,
           updated_at = excluded.updated_at`
      ).bind(auth.household.id, JSON.stringify(dishPeople), JSON.stringify(skip), now),
    ]);

    return json({ ok: true, count: nextSlugs.length, skipped: Object.keys(skip).length, dish_people: dishPeople });
  });

  // 食譜頁「排進本週某一天」：加到那一天的加菜（不受每天道數上限限制）；那天原本留空的話改回要煮
  router.post('/api/weekly/add-dish', async ({ request, env, auth }) => {
    if (!auth) return json({ error: '請先登入，才能把菜排進家庭的一週菜單。' }, 401);
    const body = await readBody<{ slug?: string; day?: number; week_key?: string }>(request);
    const slug = String(body.slug || '');
    const day = Number(body.day);
    if (!VALID_SLUG.test(slug)) return json({ error: '食譜代號不正確。' }, 400);
    if (!Number.isInteger(day) || day < 0 || day > 6) return json({ error: '請選週一到週日其中一天。' }, 400);
    const weekKey = typeof body.week_key === 'string' && VALID_WEEK.test(body.week_key) ? body.week_key : currentIsoWeek(0);

    const recipe = await env.DB.prepare('SELECT name FROM recipes WHERE slug = ? AND is_published = 1 AND is_dish = 1')
      .bind(slug)
      .first<{ name: string }>();
    if (!recipe) return json({ error: '找不到這道食譜。' }, 404);

    const [planRow, pref, meta] = await Promise.all([
      env.DB.prepare('SELECT days_json, locked_json, servings FROM meal_plans WHERE household_id = ? AND week_key = ?')
        .bind(auth.household.id, weekKey)
        .first<{ days_json: string; locked_json: string; servings: number }>(),
      env.DB.prepare('SELECT menu_servings FROM household_preferences WHERE household_id = ?')
        .bind(auth.household.id)
        .first<{ menu_servings: number }>(),
      loadDayMeta(env, auth.household.id, weekKey),
    ]);
    const days = cleanDays(parseJson<unknown>(planRow?.days_json, null)) || Array.from({ length: 7 }, () => [] as string[]);
    const locked = parseJson<Record<string, boolean>>(planRow?.locked_json, {});
    const servings = planRow?.servings || pref?.menu_servings || 2;

    const already = days[day].includes(slug) || meta[day].extra.includes(slug);
    const wasOff = meta[day].off;
    if (!already) meta[day].extra.push(slug);
    meta[day].off = false;
    const now = nowIso();
    await env.DB.batch([
      upsertPlanStatement(env, auth.household.id, weekKey, days, locked, servings, auth.user.display_name, now),
      ...dayMetaStatements(env, auth.household.id, weekKey, meta, auth.user.display_name, now),
    ]);
    return json({ ok: true, week_key: weekKey, day, already, was_off: wasOff, name: recipe.name });
  });

  // 手動加菜時補抓排菜資料（不在自動排菜菜池裡的菜也可以加）
  router.get('/api/weekly/dishes', async ({ url, env }) => {
    const slugs = cleanSlugList((url.searchParams.get('slugs') || '').split(','), 40);
    if (!slugs.length) return json({ dishes: [] });
    const res = await env.DB.prepare(
      `SELECT weekly_json FROM recipes WHERE is_published = 1 AND is_dish = 1 AND weekly_json IS NOT NULL AND slug IN (${slugs.map(() => '?').join(',')})`
    )
      .bind(...slugs)
      .all<{ weekly_json: string }>();
    const dishes = (res.results || []).map((r) => parseJson<WeeklyDishRaw | null>(r.weekly_json, null)).filter(Boolean);
    return json({ dishes });
  });
}
