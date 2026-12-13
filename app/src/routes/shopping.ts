import { randomId } from '../lib/auth.ts';
import { nowIso, parseJson } from '../lib/escape.ts';
import { json, readBody, type Router } from '../lib/router.ts';
import type { AuthContext, Env } from '../types.ts';

async function loadExt(env: Env, householdId: string) {
  const row = await env.DB.prepare('SELECT dish_people_json, skip_json FROM shopping_state_ext WHERE household_id = ?')
    .bind(householdId)
    .first<{ dish_people_json: string; skip_json: string }>();
  return {
    dish_people: parseJson<Record<string, number>>(row?.dish_people_json, {}),
    skip: parseJson<Record<string, boolean>>(row?.skip_json, {}),
  };
}

function cleanDishPeople(raw: unknown, selected: string[]): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [s, n] of Object.entries(raw as Record<string, unknown>)) {
    const v = Number(n);
    if (selected.includes(s) && Number.isFinite(v) && v >= 1) out[s] = Math.min(60, Math.round(v));
  }
  return out;
}

function cleanFlags(raw: unknown): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>).slice(0, 300)) if (v) out[String(k).slice(0, 80)] = true;
  return out;
}

async function loadShoppingDishes(env: Env, slugs: string[]): Promise<unknown[]> {
  if (!slugs.length) return [];
  const clean = Array.from(new Set(slugs.filter((s) => typeof s === 'string' && s.length > 0))).slice(0, 80);
  if (!clean.length) return [];
  const placeholders = clean.map(() => '?').join(',');
  const res = await env.DB.prepare(
    `SELECT slug, shopping_json FROM recipes WHERE is_published = 1 AND shopping_json IS NOT NULL AND slug IN (${placeholders})`
  )
    .bind(...clean)
    .all<{ slug: string; shopping_json: string }>();
  const bySlug = new Map<string, unknown>();
  for (const r of res.results || []) {
    bySlug.set(r.slug, parseJson(r.shopping_json, null));
  }
  return clean.map((s) => bySlug.get(s)).filter(Boolean);
}


export async function queryShoppingState(env: Env, auth: AuthContext | null) {
  if (!auth || auth.user.status !== 'active' || !auth.household) {
    return {
      authenticated: false,
      state: { selected_slugs: [] as string[], people: 2, staples_on: {}, bought: {}, dish_people: {}, skip: {}, version: 0 },
      dishes: [] as unknown[],
      custom_items: [] as unknown[],
    };
  }
  const hh = auth.household;

  const [st, customRes, ext] = await Promise.all([
    env.DB.prepare(
      'SELECT selected_slugs_json, people, staples_on_json, bought_json, version, updated_by, updated_at FROM shopping_state WHERE household_id = ?'
    )
      .bind(hh.id)
      .first<{
        selected_slugs_json: string;
        people: number;
        staples_on_json: string;
        bought_json: string;
        version: number;
        updated_by: string | null;
        updated_at: string;
      }>(),
    env.DB.prepare(
      'SELECT id, name, category, qty, checked, added_by, updated_at FROM shopping_custom_items WHERE household_id = ? ORDER BY checked ASC, created_at ASC'
    )
      .bind(hh.id)
      .all(),
    loadExt(env, hh.id),
  ]);

  const selected = parseJson<string[]>(st?.selected_slugs_json, []);
  const dishes = await loadShoppingDishes(env, selected);

  return {
    authenticated: true,
    household: { id: hh.id, name: hh.name },
    state: {
      selected_slugs: selected,
      people: st?.people ?? 2,
      staples_on: parseJson<Record<string, boolean>>(st?.staples_on_json, {}),
      bought: parseJson<Record<string, boolean>>(st?.bought_json, {}),
      dish_people: ext.dish_people,
      skip: ext.skip,
      version: st?.version ?? 1,
      updated_by: st?.updated_by || '',
      updated_at: st?.updated_at || '',
    },
    dishes,
    custom_items: customRes.results || [],
  };
}

export function registerShoppingRoutes(router: Router): void {
  // 買菜共用字典（cats, con, merge, small；不含全部 386 道菜，大幅縮減載入體積）
  router.get('/api/shopping/meta', async ({ env }) => {
    const row = await env.DB.prepare("SELECT json FROM app_blobs WHERE key = 'shopping_meta'").first<{ json: string }>();
    if (!row) return json({ error: '尚未同步買菜清單資料。' }, 503);
    return new Response(row.json, {
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      },
    });
  });

  // 依指定 slugs 取得買菜清單所需的單菜資料（供未登入模式或動態加入新菜時即時抓單筆）
  router.get('/api/shopping/dishes', async ({ url, env }) => {
    const slugs = (url.searchParams.get('slugs') || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const dishes = await loadShoppingDishes(env, slugs);
    return json({ dishes });
  });

  // 取得家庭共享買菜清單狀態 + 對應已選食譜資料 + 手動新增日用品
  router.get('/api/shopping/state', async ({ env, auth }) => {
    if (!auth) return json({ error: '請先登入。', code: 'AUTH_REQUIRED' }, 401);
    if (!auth.household) return json({ error: '請先建立或加入家庭群組。', code: 'FAMILY_REQUIRED' }, 409);
    return json(await queryShoppingState(env, auth));
  });

  // 更新家庭共享買菜清單狀態
  router.put('/api/shopping/state', async ({ request, env, auth }) => {
    if (!auth) return json({ error: '請先登入以同步家庭買菜清單。', code: 'AUTH_REQUIRED' }, 401);
    if (!auth.household) return json({ error: '請先建立或加入家庭群組。', code: 'FAMILY_REQUIRED' }, 409);
    const hhId = auth.household.id;
    const body = await readBody<{
      selected_slugs?: string[];
      people?: number;
      staples_on?: Record<string, boolean>;
      bought?: Record<string, boolean>;
      dish_people?: Record<string, number>;
      skip?: Record<string, boolean>;
    }>(request);

    const cur = await env.DB.prepare(
      'SELECT selected_slugs_json, people, staples_on_json, bought_json, version FROM shopping_state WHERE household_id = ?'
    )
      .bind(hhId)
      .first<{
        selected_slugs_json: string;
        people: number;
        staples_on_json: string;
        bought_json: string;
        version: number;
      }>();

    const selected = Array.isArray(body.selected_slugs)
      ? Array.from(new Set(body.selected_slugs.map(String).filter(Boolean))).slice(0, 60)
      : parseJson<string[]>(cur?.selected_slugs_json, []);
    const people =
      typeof body.people === 'number' && body.people >= 0 && body.people <= 12 ? Math.round(body.people) : cur?.people ?? 2;
    const staplesOn =
      body.staples_on && typeof body.staples_on === 'object'
        ? body.staples_on
        : parseJson<Record<string, boolean>>(cur?.staples_on_json, {});
    const bought =
      body.bought && typeof body.bought === 'object'
        ? body.bought
        : parseJson<Record<string, boolean>>(cur?.bought_json, {});
    const nextVer = (cur?.version || 0) + 1;
    const now = nowIso();
    const ext = await loadExt(env, hhId);
    const dishPeople = cleanDishPeople(body.dish_people !== undefined ? body.dish_people : ext.dish_people, selected);
    const skip = body.skip !== undefined ? cleanFlags(body.skip) : ext.skip;

    await env.DB.prepare(
      `INSERT INTO shopping_state_ext (household_id, dish_people_json, skip_json, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(household_id) DO UPDATE SET
         dish_people_json = excluded.dish_people_json,
         skip_json = excluded.skip_json,
         updated_at = excluded.updated_at`
    )
      .bind(hhId, JSON.stringify(dishPeople), JSON.stringify(skip), now)
      .run();

    await env.DB.prepare(
      `INSERT INTO shopping_state (household_id, selected_slugs_json, people, staples_on_json, bought_json, version, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(household_id) DO UPDATE SET
         selected_slugs_json = excluded.selected_slugs_json,
         people = excluded.people,
         staples_on_json = excluded.staples_on_json,
         bought_json = excluded.bought_json,
         version = excluded.version,
         updated_by = excluded.updated_by,
         updated_at = excluded.updated_at`
    )
      .bind(
        hhId,
        JSON.stringify(selected),
        people,
        JSON.stringify(staplesOn),
        JSON.stringify(bought),
        nextVer,
        auth.user.display_name,
        now
      )
      .run();

    const dishes = await loadShoppingDishes(env, selected);
    return json({
      ok: true,
      state: {
        selected_slugs: selected,
        people,
        staples_on: staplesOn,
        bought,
        dish_people: dishPeople,
        skip,
        version: nextVer,
        updated_by: auth.user.display_name,
        updated_at: now,
      },
      dishes,
    });
  });

  // 手動新增非食譜採買項目（牛奶、水果、衛生紙等）
  router.post('/api/shopping/custom', async ({ request, env, auth }) => {
    if (!auth) return json({ error: '請先登入。', code: 'AUTH_REQUIRED' }, 401);
    if (!auth.household) return json({ error: '請先建立或加入家庭群組。', code: 'FAMILY_REQUIRED' }, 409);
    const hhId = auth.household.id;
    const body = await readBody<{ name?: string; qty?: string; category?: string }>(request);
    const name = String(body.name || '').trim().slice(0, 80);
    if (!name) return json({ error: '請輸入要買的項目名稱。' }, 400);
    const qty = String(body.qty || '').trim().slice(0, 40);
    const category = String(body.category || '').trim().slice(0, 30) || '其他日用品';
    const id = randomId(12);
    const now = nowIso();

    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO shopping_custom_items (id, household_id, name, category, qty, checked, added_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)`
      ).bind(id, hhId, name, category, qty, auth.user.display_name, now, now),
      env.DB.prepare('UPDATE shopping_state SET version = version + 1, updated_by = ?, updated_at = ? WHERE household_id = ?').bind(
        auth.user.display_name,
        now,
        hhId
      ),
    ]);

    return json({ ok: true, item: { id, name, category, qty, checked: 0, added_by: auth.user.display_name, updated_at: now } }, 201);
  });

  router.patch('/api/shopping/custom/:id', async ({ params, request, env, auth }) => {
    if (!auth) return json({ error: '請先登入。', code: 'AUTH_REQUIRED' }, 401);
    if (!auth.household) return json({ error: '請先建立或加入家庭群組。', code: 'FAMILY_REQUIRED' }, 409);
    const hhId = auth.household.id;
    const body = await readBody<{ checked?: boolean; name?: string; qty?: string }>(request);
    const cur = await env.DB.prepare('SELECT id, name, qty, checked FROM shopping_custom_items WHERE id = ? AND household_id = ?')
      .bind(params.id, hhId)
      .first<{ id: string; name: string; qty: string; checked: number }>();
    if (!cur) return json({ error: '找不到這個項目。' }, 404);

    const checked = typeof body.checked === 'boolean' ? (body.checked ? 1 : 0) : cur.checked;
    const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 80) : cur.name;
    const qty = typeof body.qty === 'string' ? body.qty.trim().slice(0, 40) : cur.qty;
    const now = nowIso();

    await env.DB.batch([
      env.DB.prepare(
        'UPDATE shopping_custom_items SET name = ?, qty = ?, checked = ?, updated_at = ? WHERE id = ? AND household_id = ?'
      ).bind(name, qty, checked, now, params.id, hhId),
      env.DB.prepare('UPDATE shopping_state SET version = version + 1, updated_by = ?, updated_at = ? WHERE household_id = ?').bind(
        auth.user.display_name,
        now,
        hhId
      ),
    ]);

    return json({ ok: true, item: { id: params.id, name, qty, checked, updated_at: now } });
  });

  router.delete('/api/shopping/custom/:id', async ({ params, env, auth }) => {
    if (!auth) return json({ error: '請先登入。', code: 'AUTH_REQUIRED' }, 401);
    if (!auth.household) return json({ error: '請先建立或加入家庭群組。', code: 'FAMILY_REQUIRED' }, 409);
    const hhId = auth.household.id;
    const now = nowIso();
    await env.DB.batch([
      env.DB.prepare('DELETE FROM shopping_custom_items WHERE id = ? AND household_id = ?').bind(
        params.id,
        hhId
      ),
      env.DB.prepare('UPDATE shopping_state SET version = version + 1, updated_by = ?, updated_at = ? WHERE household_id = ?').bind(
        auth.user.display_name,
        now,
        hhId
      ),
    ]);
    return json({ ok: true });
  });

  // 一鍵清除已買的自訂項目與已勾選標記（保留「冰箱已有但手動取消勾選」的 false 覆寫記錄）
  router.post('/api/shopping/clear-bought', async ({ env, auth }) => {
    if (!auth) return json({ error: '請先登入。', code: 'AUTH_REQUIRED' }, 401);
    if (!auth.household) return json({ error: '請先建立或加入家庭群組。', code: 'FAMILY_REQUIRED' }, 409);
    const hhId = auth.household.id;
    const now = nowIso();
    const cur = await env.DB.prepare('SELECT bought_json FROM shopping_state WHERE household_id = ?')
      .bind(hhId)
      .first<{ bought_json: string }>();
    const prevBought = parseJson<Record<string, boolean>>(cur?.bought_json, {});
    const keepOverrides: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(prevBought)) {
      if (v === false) keepOverrides[k] = false;
    }
    await env.DB.batch([
      env.DB.prepare('DELETE FROM shopping_custom_items WHERE household_id = ? AND checked = 1').bind(hhId),
      env.DB.prepare(
        'UPDATE shopping_state SET bought_json = ?, version = version + 1, updated_by = ?, updated_at = ? WHERE household_id = ?'
      ).bind(JSON.stringify(keepOverrides), auth.user.display_name, now, hhId),
    ]);
    return json({ ok: true });
  });
}
