import { nowIso, parseJson } from '../lib/escape.ts';
import { json, readBody, type Router } from '../lib/router.ts';

export function registerFridgeRoutes(router: Router): void {
  router.get('/api/fridge/state', async ({ env, auth }) => {
    const blobRow = await env.DB.prepare("SELECT json FROM app_blobs WHERE key = 'fridge_data'").first<{ json: string }>();
    if (!blobRow) return json({ error: '尚未同步冰箱找菜資料。' }, 503);

    let items: string[] = [];
    if (auth) {
      const res = await env.DB.prepare('SELECT entry_name FROM fridge_items WHERE household_id = ? ORDER BY added_at ASC, rowid ASC')
        .bind(auth.household.id)
        .all<{ entry_name: string }>();
      items = (res.results || []).map((r) => r.entry_name);
    }

    return json({
      authenticated: Boolean(auth),
      items,
      data: parseJson(blobRow.json, {}),
    });
  });

  router.put('/api/fridge/state', async ({ request, env, auth }) => {
    if (!auth) return json({ error: '請先登入以跨裝置保存冰箱庫存。' }, 401);
    const body = await readBody<{ items?: string[] }>(request);
    const items = Array.isArray(body.items)
      ? Array.from(new Set(body.items.map((x) => String(x).trim()).filter(Boolean))).slice(0, 80)
      : [];
    const baseMs = Date.now();
    const now = nowIso();

    const stmts = [env.DB.prepare('DELETE FROM fridge_items WHERE household_id = ?').bind(auth.household.id)];
    items.forEach((name, idx) => {
      const ts = new Date(baseMs + idx).toISOString();
      stmts.push(
        env.DB.prepare(
          'INSERT INTO fridge_items (household_id, entry_name, added_by, added_at) VALUES (?, ?, ?, ?)'
        ).bind(auth.household.id, name, auth.user.display_name, ts)
      );
    });
    await env.DB.batch(stmts);
    return json({ ok: true, items, updated_at: now });
  });
}
