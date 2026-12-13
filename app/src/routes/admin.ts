import {
  deriveAuthMethod,
  generateRegistrationInviteCode,
  isGoogleEnabled,
  isRegistrationEnabled,
} from '../lib/auth.ts';
import { nowIso } from '../lib/escape.ts';
import { NO_STORE_HEADERS, renderPage } from '../lib/layout.ts';
import { html, json, readBody, type Router } from '../lib/router.ts';
import type { AuthContext, Env } from '../types.ts';
import { buildBootstrapPayload } from './bootstrap.ts';

function assertSuperAdmin(auth: AuthContext | null): Response | null {
  if (!auth) return json({ error: '請先登入。', code: 'AUTH_REQUIRED' }, 401);
  if (auth.user.status === 'disabled') return json({ error: '此帳號已停用。', code: 'ACCOUNT_DISABLED' }, 403);
  if (auth.user.status !== 'active') return json({ error: '帳號等待管理員審核開通。', code: 'ACCOUNT_PENDING' }, 403);
  if (auth.user.role !== 'super_admin') return json({ error: '只有超級管理員可以使用此功能。', code: 'FORBIDDEN' }, 403);
  return null;
}

interface AdminUserRow {
  id: string;
  username: string;
  display_name: string;
  email: string | null;
  password_hash: string;
  google_sub: string | null;
  role: string;
  status: string;
  created_at: string;
  approved_at: string | null;
  approved_by: string | null;
}

interface AdminInviteRow {
  code: string;
  max_uses: number;
  used_count: number;
  expires_at: string | null;
  revoked_at: string | null;
  created_by: string | null;
  created_at: string;
  note: string | null;
}

function inviteState(row: AdminInviteRow, now: string): 'active' | 'used_up' | 'expired' | 'revoked' {
  if (row.revoked_at) return 'revoked';
  if (row.expires_at && row.expires_at <= now) return 'expired';
  if (row.used_count >= row.max_uses) return 'used_up';
  return 'active';
}

/**
 * 刪除人員並清理該員全部工作階段與個人資料；
 * 若該員是某家庭群組的唯一成員，同步刪除該孤立家庭與其關聯資料，避免資料表殘留孤兒群組。
 */
async function deleteUserAndCleanup(env: Env, userId: string): Promise<void> {
  const soloRes = await env.DB.prepare(
    `SELECT household_id
     FROM household_members
     WHERE household_id IN (SELECT household_id FROM household_members WHERE user_id = ?)
     GROUP BY household_id
     HAVING COUNT(*) = 1`
  )
    .bind(userId)
    .all<{ household_id: string }>();

  const soloIds = (soloRes.results || []).map((r) => r.household_id);
  const stmts = [
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM cook_logs WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM user_recipe_state WHERE user_id = ?').bind(userId),
    env.DB.prepare('DELETE FROM household_members WHERE user_id = ?').bind(userId),
  ];

  for (const hhId of soloIds) {
    stmts.push(
      env.DB.prepare('DELETE FROM shopping_custom_items WHERE household_id = ?').bind(hhId),
      env.DB.prepare('DELETE FROM shopping_state_ext WHERE household_id = ?').bind(hhId),
      env.DB.prepare('DELETE FROM shopping_state WHERE household_id = ?').bind(hhId),
      env.DB.prepare('DELETE FROM fridge_items WHERE household_id = ?').bind(hhId),
      env.DB.prepare('DELETE FROM meal_plan_days WHERE household_id = ?').bind(hhId),
      env.DB.prepare('DELETE FROM meal_plans WHERE household_id = ?').bind(hhId),
      env.DB.prepare('DELETE FROM household_preferences WHERE household_id = ?').bind(hhId),
      env.DB.prepare('DELETE FROM households WHERE id = ?').bind(hhId)
    );
  }

  stmts.push(env.DB.prepare('DELETE FROM users WHERE id = ?').bind(userId));
  await env.DB.batch(stmts);
}

export function registerAdminRoutes(router: Router): void {
  router.get('/admin', async ({ env, auth }) => {
    const bootData = auth ? await buildBootstrapPayload(env, auth) : undefined;
    const body = `<main class="wrap adm-main">
<header class="hero card hero--compact">
  <div class="hero-compact-row">
    <div>
      <p class="zd-kicker">超級管理員後台</p>
      <h1 class="dish-name">帳號審核、成員與邀請碼管理</h1>
    </div>
    <p class="hero-sync-note"><a href="/account">回帳號頁面</a></p>
  </div>
</header>
<div id="admin-app" class="app-stack">
  <section class="card app-panel"><p class="zd-small">正在載入管理後台資料…</p></section>
</div>
</main>`;

    return html(
      renderPage({
        title: '管理後台｜振達廚房',
        activePath: '/admin',
        body,
        bootData,
        scripts: ['/app/admin-app.js'],
      }),
      200,
      NO_STORE_HEADERS
    );
  });

  router.get('/api/admin/overview', async ({ env, auth }) => {
    const denied = assertSuperAdmin(auth);
    if (denied) return denied;

    const now = nowIso();
    const [regEnabled, usersRes, hhMembersRes, invitesRes] = await Promise.all([
      isRegistrationEnabled(env),
      env.DB.prepare(
        `SELECT id, username, display_name, email, password_hash, google_sub, role, status, created_at, approved_at, approved_by
         FROM users
         ORDER BY CASE WHEN role = 'super_admin' THEN 0 ELSE 1 END, created_at ASC`
      ).all<AdminUserRow>(),
      env.DB.prepare(
        `SELECT hm.user_id, h.id AS household_id, h.name AS household_name, hm.role
         FROM household_members hm
         JOIN households h ON h.id = hm.household_id
         ORDER BY hm.joined_at ASC`
      ).all<{ user_id: string; household_id: string; household_name: string; role: string }>(),
      env.DB.prepare(
        `SELECT code, max_uses, used_count, expires_at, revoked_at, created_by, created_at, note
         FROM registration_invites
         ORDER BY created_at DESC`
      ).all<AdminInviteRow>(),
    ]);

    const hhByUser = new Map<string, Array<{ id: string; name: string; role: string }>>();
    for (const m of hhMembersRes.results || []) {
      if (!hhByUser.has(m.user_id)) hhByUser.set(m.user_id, []);
      hhByUser.get(m.user_id)!.push({ id: m.household_id, name: m.household_name, role: m.role });
    }

    const users = (usersRes.results || []).map((u) => {
      const hasPassword = Boolean(u.password_hash && u.password_hash.trim() !== '');
      const hasGoogle = Boolean(u.google_sub && u.google_sub.trim() !== '');
      return {
        id: u.id,
        username: u.username,
        display_name: u.display_name,
        email: u.email,
        role: u.role === 'super_admin' ? 'super_admin' : 'user',
        status: u.status,
        has_password: hasPassword,
        has_google: hasGoogle,
        auth_method: deriveAuthMethod(hasPassword, hasGoogle),
        households: hhByUser.get(u.id) || [],
        created_at: u.created_at,
        approved_at: u.approved_at,
        approved_by: u.approved_by,
      };
    });

    const pending = users.filter((u) => u.status === 'pending');

    const invites = (invitesRes.results || []).map((inv) => ({
      ...inv,
      state: inviteState(inv, now),
    }));

    return json({
      settings: {
        registration_enabled: regEnabled,
        google_enabled: isGoogleEnabled(env),
      },
      pending,
      users,
      invites,
    });
  });

  router.post('/api/admin/settings/registration', async ({ request, env, auth }) => {
    const denied = assertSuperAdmin(auth);
    if (denied) return denied;

    const body = await readBody<{ enabled?: boolean }>(request);
    if (typeof body.enabled !== 'boolean') {
      return json({ error: '請提供 enabled 布林值。' }, 400);
    }
    const now = nowIso();
    await env.DB.prepare(
      `INSERT INTO site_settings (key, value, updated_at) VALUES ('registration_enabled', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
      .bind(body.enabled ? '1' : '0', now)
      .run();

    return json({ ok: true, registration_enabled: body.enabled });
  });

  router.post('/api/admin/users/:id/approve', async ({ params, env, auth }) => {
    const denied = assertSuperAdmin(auth);
    if (denied) return denied;

    const target = await env.DB.prepare('SELECT id, role, status FROM users WHERE id = ?')
      .bind(params.id)
      .first<{ id: string; role: string; status: string }>();
    if (!target) return json({ error: '找不到這位使用者。' }, 404);

    const now = nowIso();
    await env.DB.prepare("UPDATE users SET status = 'active', approved_at = ?, approved_by = ? WHERE id = ?")
      .bind(now, auth!.user.id, target.id)
      .run();

    return json({ ok: true });
  });

  router.post('/api/admin/users/:id/reject', async ({ params, env, auth }) => {
    const denied = assertSuperAdmin(auth);
    if (denied) return denied;

    const target = await env.DB.prepare('SELECT id, role, status FROM users WHERE id = ?')
      .bind(params.id)
      .first<{ id: string; role: string; status: string }>();
    if (!target) return json({ error: '找不到這位使用者。' }, 404);
    if (target.role === 'super_admin' || target.id === auth!.user.id) {
      return json({ error: '超級管理員帳號不可拒絕或刪除。', code: 'PROTECTED_USER' }, 400);
    }
    if (target.status !== 'pending') {
      return json({ error: '只能拒絕待審核的帳號，已開通帳號請使用停用或刪除。' }, 400);
    }

    await deleteUserAndCleanup(env, target.id);
    return json({ ok: true });
  });

  router.post('/api/admin/users/:id/disable', async ({ params, env, auth }) => {
    const denied = assertSuperAdmin(auth);
    if (denied) return denied;

    const target = await env.DB.prepare('SELECT id, role, status FROM users WHERE id = ?')
      .bind(params.id)
      .first<{ id: string; role: string; status: string }>();
    if (!target) return json({ error: '找不到這位使用者。' }, 404);
    if (target.role === 'super_admin' || target.id === auth!.user.id) {
      return json({ error: '超級管理員與目前登入帳號不可停用。', code: 'PROTECTED_USER' }, 400);
    }

    await env.DB.batch([
      env.DB.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").bind(target.id),
      env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(target.id),
    ]);

    return json({ ok: true });
  });

  router.post('/api/admin/users/:id/enable', async ({ params, env, auth }) => {
    const denied = assertSuperAdmin(auth);
    if (denied) return denied;

    const target = await env.DB.prepare('SELECT id, role, status FROM users WHERE id = ?')
      .bind(params.id)
      .first<{ id: string; role: string; status: string }>();
    if (!target) return json({ error: '找不到這位使用者。' }, 404);

    const now = nowIso();
    await env.DB.prepare(
      "UPDATE users SET status = 'active', approved_at = COALESCE(approved_at, ?), approved_by = COALESCE(approved_by, ?) WHERE id = ?"
    )
      .bind(now, auth!.user.id, target.id)
      .run();

    return json({ ok: true });
  });

  router.delete('/api/admin/users/:id', async ({ params, env, auth }) => {
    const denied = assertSuperAdmin(auth);
    if (denied) return denied;

    const target = await env.DB.prepare('SELECT id, role, status FROM users WHERE id = ?')
      .bind(params.id)
      .first<{ id: string; role: string; status: string }>();
    if (!target) return json({ error: '找不到這位使用者。' }, 404);
    if (target.role === 'super_admin' || target.id === auth!.user.id) {
      return json({ error: '超級管理員與目前登入帳號不可刪除。', code: 'PROTECTED_USER' }, 400);
    }

    await deleteUserAndCleanup(env, target.id);
    return json({ ok: true });
  });

  router.post('/api/admin/invites', async ({ request, env, auth }) => {
    const denied = assertSuperAdmin(auth);
    if (denied) return denied;

    const body = await readBody<{ max_uses?: number | string; days?: number | string | null; note?: string }>(request);
    const maxUses = Math.round(Number(body.max_uses ?? 1));
    if (!Number.isFinite(maxUses) || maxUses < 1 || maxUses > 1000) {
      return json({ error: '使用次數上限需為 1–1000 的整數。' }, 400);
    }

    let expiresAt: string | null = null;
    if (body.days !== undefined && body.days !== null && String(body.days).trim() !== '') {
      const days = Number(body.days);
      if (!Number.isFinite(days) || days <= 0 || days > 3650) {
        return json({ error: '有效天數請填寫 1–3650，或留空代表無期限。' }, 400);
      }
      expiresAt = new Date(Date.now() + days * 24 * 3600 * 1000).toISOString();
    }

    const note = String(body.note || '').trim().slice(0, 80) || null;
    const now = nowIso();
    let code = '';
    for (let i = 0; i < 6; i++) {
      const candidate = generateRegistrationInviteCode();
      const hit = await env.DB.prepare('SELECT code FROM registration_invites WHERE code = ?').bind(candidate).first();
      if (!hit) {
        code = candidate;
        break;
      }
    }
    if (!code) return json({ error: '產生邀請碼失敗，請重試。' }, 500);

    await env.DB.prepare(
      `INSERT INTO registration_invites (code, max_uses, used_count, expires_at, revoked_at, created_by, created_at, note)
       VALUES (?, ?, 0, ?, NULL, ?, ?, ?)`
    )
      .bind(code, maxUses, expiresAt, auth!.user.id, now, note)
      .run();

    return json(
      {
        ok: true,
        invite: {
          code,
          max_uses: maxUses,
          used_count: 0,
          expires_at: expiresAt,
          revoked_at: null,
          created_by: auth!.user.id,
          created_at: now,
          note,
          state: 'active',
        },
      },
      201
    );
  });

  router.post('/api/admin/invites/:code/revoke', async ({ params, env, auth }) => {
    const denied = assertSuperAdmin(auth);
    if (denied) return denied;

    const code = String(params.code || '').trim().toUpperCase();
    const existing = await env.DB.prepare('SELECT code FROM registration_invites WHERE code = ?').bind(code).first();
    if (!existing) return json({ error: '找不到這組註冊邀請碼。' }, 404);

    const now = nowIso();
    await env.DB.prepare('UPDATE registration_invites SET revoked_at = COALESCE(revoked_at, ?) WHERE code = ?')
      .bind(now, code)
      .run();

    return json({ ok: true, code });
  });
}
