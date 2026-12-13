import { nowIso, parseJson } from '../lib/escape.ts';
import { normalizeFridgeName, normalizeFridgeNames, transformFridgeData } from '../lib/fridge_display.ts';
import { json, readBody, type Router } from '../lib/router.ts';
import type { AuthContext, Env } from '../types.ts';

interface FridgeData {
  con: Array<{ k: string; n: string }>;
  // 食材、主料需求都用穩定鍵（ing/xxx；需求鍵是擇一食材代號以「|」串起來），不用排序位置編號
  needs: Record<string, { c: string[]; l: string }>;
  entries: Array<{ n: string; a: string[]; cv: string[]; p: number }>;
  quick?: number[];
  dishes: Array<{ s: string; n: string; N: string[] }>;
}

async function loadFridgeData(env: Env): Promise<FridgeData | null> {
  const row = await env.DB.prepare("SELECT json FROM app_blobs WHERE key = 'fridge_data'").first<{ json: string }>();
  const parsed = row ? parseJson<FridgeData | null>(row.json, null) : null;
  return parsed ? transformFridgeData(parsed) : null;
}

async function loadItemsWithTime(env: Env, householdId: string): Promise<Array<{ entry_name: string; added_at: string }>> {
  const res = await env.DB.prepare('SELECT entry_name, added_at FROM fridge_items WHERE household_id = ? ORDER BY added_at ASC, rowid ASC')
    .bind(householdId)
    .all<{ entry_name: string; added_at: string }>();
  return res.results || [];
}

async function loadItems(env: Env, householdId: string): Promise<string[]> {
  const rows = await loadItemsWithTime(env, householdId);
  return normalizeFridgeNames(rows.map((r) => r.entry_name));
}

async function saveItems(env: Env, householdId: string, displayName: string, items: string[]) {
  const normalized = normalizeFridgeNames(items);
  const prevRows = await loadItemsWithTime(env, householdId);
  const prevTime = new Map<string, string>();
  for (const r of prevRows) {
    const nm = normalizeFridgeName(r.entry_name);
    if (nm && r.added_at && !prevTime.has(nm)) prevTime.set(nm, r.added_at);
  }
  const baseMs = Date.now();
  const stmts = [env.DB.prepare('DELETE FROM fridge_items WHERE household_id = ?').bind(householdId)];
  normalized.forEach((name, idx) => {
    const ts = prevTime.get(name) || new Date(baseMs + idx).toISOString();
    stmts.push(
      env.DB.prepare('INSERT INTO fridge_items (household_id, entry_name, added_by, added_at) VALUES (?, ?, ?, ?)').bind(
        householdId,
        name,
        displayName,
        ts
      )
    );
  });
  await env.DB.batch(stmts);
}

// 材料鍵（例如 ing/beef）→ 冰箱找菜的食材選項名稱：名稱完全相同的優先，否則選涵蓋範圍最小（最具體）的那一項
export function entryForKey(data: FridgeData, key: string): string | null {
  const con = data.con.find((c) => c.k === key);
  if (!con) return null;
  const cands = data.entries.filter((e) => e.cv.includes(key));
  if (!cands.length) return null;
  const exact = cands.find((e) => e.n === con.n);
  if (exact) return exact.n;
  cands.sort((a, b) => a.cv.length - b.cv.length || b.p - a.p);
  return cands[0].n;
}

// 這道菜的主料裡，家裡冰箱已經有的那幾樣（做完可以一鍵從冰箱移除）
export function fridgeItemsUsedBy(data: FridgeData, slug: string, items: string[]): string[] {
  const dish = data.dishes.find((d) => d.s === slug);
  if (!dish) return [];
  const need = new Set<string>();
  for (const ni of dish.N) for (const c of data.needs[ni]?.c || []) need.add(c);
  return normalizeFridgeNames(items).filter((name) => {
    const e = data.entries.find((x) => x.n === name);
    return Boolean(e && e.cv.some((c) => need.has(c)));
  });
}

export async function queryFridgeUserState(env: Env, auth: AuthContext | null) {
  const items: string[] = [];
  const seen = new Set<string>();
  const item_times: Record<string, string> = {};
  if (auth && auth.user.status === 'active' && auth.household) {
    const rows = await loadItemsWithTime(env, auth.household.id);
    for (const r of rows) {
      const nm = normalizeFridgeName(r.entry_name);
      if (!nm) continue;
      if (!seen.has(nm)) {
        seen.add(nm);
        items.push(nm);
      }
      if (r.added_at && !item_times[nm]) item_times[nm] = r.added_at;
    }
  }
  return { items, item_times };
}

export function registerFridgeRoutes(router: Router): void {
  router.get('/api/fridge/state', async ({ env, auth }) => {
    if (!auth) return json({ error: '請先登入。', code: 'AUTH_REQUIRED' }, 401);
    if (!auth.household) return json({ error: '請先建立或加入家庭群組。', code: 'FAMILY_REQUIRED' }, 409);
    const [blobRow, userState] = await Promise.all([
      env.DB.prepare("SELECT json FROM app_blobs WHERE key = 'fridge_data'").first<{ json: string }>(),
      queryFridgeUserState(env, auth),
    ]);
    if (!blobRow) return json({ error: '尚未同步冰箱找菜資料。' }, 503);

    const parsed = parseJson<FridgeData | Record<string, never>>(blobRow.json, {});
    return json({
      authenticated: true,
      items: userState.items,
      item_times: userState.item_times,
      data: transformFridgeData(parsed),
    });
  });

  router.put('/api/fridge/state', async ({ request, env, auth }) => {
    if (!auth) return json({ error: '請先登入以跨裝置保存冰箱庫存。', code: 'AUTH_REQUIRED' }, 401);
    if (!auth.household) return json({ error: '請先建立或加入家庭群組。', code: 'FAMILY_REQUIRED' }, 409);
    const body = await readBody<{ items?: string[] }>(request);
    const items = normalizeFridgeNames(body.items).slice(0, 80);
    const now = nowIso();
    await saveItems(env, auth.household.id, auth.user.display_name, items);
    return json({ ok: true, items, updated_at: now });
  });

  // 採買回補：把這次買到的生鮮主料（材料鍵）加進家庭冰箱，已經有的不重複
  router.post('/api/fridge/restock', async ({ request, env, auth }) => {
    if (!auth) return json({ error: '請先登入，才能同步家庭冰箱。', code: 'AUTH_REQUIRED' }, 401);
    if (!auth.household) return json({ error: '請先建立或加入家庭群組。', code: 'FAMILY_REQUIRED' }, 409);
    const body = await readBody<{ keys?: string[] }>(request);
    const keys = Array.isArray(body.keys) ? body.keys.map(String).slice(0, 200) : [];
    const data = await loadFridgeData(env);
    if (!data) return json({ error: '尚未同步冰箱找菜資料。' }, 503);
    const items = await loadItems(env, auth.household.id);
    const added: string[] = [];
    for (const k of keys) {
      const name = entryForKey(data, k);
      if (name && !items.includes(name) && !added.includes(name)) added.push(name);
    }
    const next = [...items, ...added].slice(0, 80);
    if (added.length) await saveItems(env, auth.household.id, auth.user.display_name, next);
    return json({ ok: true, added, items: next });
  });

  // 做完菜：把用完的主料從冰箱移除
  router.post('/api/fridge/remove', async ({ request, env, auth }) => {
    if (!auth) return json({ error: '請先登入，才能同步家庭冰箱。', code: 'AUTH_REQUIRED' }, 401);
    if (!auth.household) return json({ error: '請先建立或加入家庭群組。', code: 'FAMILY_REQUIRED' }, 409);
    const body = await readBody<{ items?: string[] }>(request);
    const drop = new Set(normalizeFridgeNames(body.items));
    const items = await loadItems(env, auth.household.id);
    const next = items.filter((x) => !drop.has(x));
    const removed = items.filter((x) => drop.has(x));
    if (removed.length) await saveItems(env, auth.household.id, auth.user.display_name, next);
    return json({ ok: true, removed, items: next });
  });

  // 食譜頁用：這道菜的主料裡，冰箱現在有哪幾樣
  router.get('/api/fridge/for-recipe/:slug', async ({ params, env, auth }) => {
    if (!auth) return json({ error: '請先登入。', code: 'AUTH_REQUIRED' }, 401);
    if (!auth.household) return json({ error: '請先建立或加入家庭群組。', code: 'FAMILY_REQUIRED' }, 409);
    const data = await loadFridgeData(env);
    if (!data) return json({ authenticated: true, items: [] });
    const items = await loadItems(env, auth.household.id);
    return json({ authenticated: true, items: fridgeItemsUsedBy(data, params.slug, items) });
  });
}
