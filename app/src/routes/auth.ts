import {
  clearSessionCookieHeader,
  createSession,
  ensureHouseholdDefaults,
  generateInviteCode,
  getCookie,
  hashPassword,
  randomId,
  revokeSession,
  SESSION_COOKIE,
  sessionCookieHeader,
  verifyPassword,
} from '../lib/auth.ts';
import { nowIso } from '../lib/escape.ts';
import { json, readBody, type Router } from '../lib/router.ts';

import type { AuthContext, Env } from '../types.ts';

export async function queryAuthPayload(env: Env, auth: AuthContext | null) {
  if (!auth) {
    const userCount = await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first<{ n: number }>();
    return {
      authenticated: false as const,
      hasUsers: (userCount?.n || 0) > 0,
      requireRegistrationCode: Boolean(env.REGISTRATION_CODE),
    };
  }
  const members = await env.DB.prepare(
    `SELECT u.id, u.username, u.display_name, hm.role, hm.joined_at
     FROM household_members hm
     JOIN users u ON u.id = hm.user_id
     WHERE hm.household_id = ?
     ORDER BY hm.joined_at ASC`
  )
    .bind(auth.household.id)
    .all();

  return {
    authenticated: true as const,
    user: auth.user,
    household: auth.household,
    households: auth.households,
    members: members.results || [],
  };
}

export function registerAuthRoutes(router: Router): void {
  router.get('/api/auth/me', async ({ env, auth }) => {
    return json(await queryAuthPayload(env, auth));
  });

  router.post('/api/auth/register', async ({ request, env }) => {
    const body = await readBody<{
      username?: string;
      display_name?: string;
      password?: string;
      household_name?: string;
      invite_code?: string;
      registration_code?: string;
    }>(request);

    if (env.REGISTRATION_CODE && body.registration_code !== env.REGISTRATION_CODE) {
      return json({ error: '註冊通關碼不正確，請向網站管理員確認。' }, 403);
    }

    const username = String(body.username || '').trim().toLowerCase();
    const displayName = String(body.display_name || '').trim() || username;
    const password = String(body.password || '');

    if (!/^[a-z0-9_.-]{2,32}$/.test(username)) {
      return json({ error: '帳號需為 2–32 字元的英文、數字、底線或點號。' }, 400);
    }
    if (password.length < 6) {
      return json({ error: '密碼至少需要 6 個字元。' }, 400);
    }

    const existing = await env.DB.prepare('SELECT id FROM users WHERE username = ?').bind(username).first();
    if (existing) {
      return json({ error: '這個帳號已經被註冊過了。' }, 409);
    }

    const countRow = await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first<{ n: number }>();
    const isFirst = (countRow?.n || 0) === 0;
    const userId = randomId(12);
    const pwHash = await hashPassword(password);
    const now = nowIso();

    let householdId: string;
    let householdRole = 'owner';

    const invite = String(body.invite_code || '').trim().toUpperCase();
    if (invite) {
      const hh = await env.DB.prepare('SELECT id, name FROM households WHERE invite_code = ?')
        .bind(invite)
        .first<{ id: string; name: string }>();
      if (!hh) {
        return json({ error: '找不到這個家庭邀請碼，請確認輸入是否正確。' }, 404);
      }
      householdId = hh.id;
      householdRole = 'member';
      await env.DB.batch([
        env.DB.prepare(
          'INSERT INTO users (id, username, display_name, password_hash, role, active_household_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
        ).bind(userId, username, displayName, pwHash, isFirst ? 'admin' : 'member', householdId, now),
        env.DB.prepare(
          'INSERT INTO household_members (household_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)'
        ).bind(householdId, userId, householdRole, now),
      ]);
    } else {
      householdId = randomId(12);
      const hhName = String(body.household_name || '').trim() || (isFirst ? '振達家' : `${displayName}的家`);
      const newInvite = generateInviteCode();
      await env.DB.batch([
        env.DB.prepare(
          'INSERT INTO users (id, username, display_name, password_hash, role, active_household_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
        ).bind(userId, username, displayName, pwHash, isFirst ? 'admin' : 'member', householdId, now),
        env.DB.prepare(
          'INSERT INTO households (id, name, invite_code, created_by, created_at) VALUES (?, ?, ?, ?, ?)'
        ).bind(householdId, hhName, newInvite, userId, now),
        env.DB.prepare(
          'INSERT INTO household_members (household_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)'
        ).bind(householdId, userId, 'owner', now),
      ]);
      await ensureHouseholdDefaults(env, householdId);
    }

    const token = await createSession(env, userId);
    return json(
      { ok: true, user: { id: userId, username, display_name: displayName } },
      201,
      { 'set-cookie': sessionCookieHeader(token, request) }
    );
  });

  router.post('/api/auth/login', async ({ request, env }) => {
    const body = await readBody<{ username?: string; password?: string }>(request);
    const username = String(body.username || '').trim().toLowerCase();
    const password = String(body.password || '');

    const row = await env.DB.prepare(
      'SELECT id, username, display_name, password_hash, role FROM users WHERE username = ?'
    )
      .bind(username)
      .first<{ id: string; username: string; display_name: string; password_hash: string; role: string }>();

    if (!row || !(await verifyPassword(password, row.password_hash))) {
      return json({ error: '帳號或密碼錯誤。' }, 401);
    }

    const token = await createSession(env, row.id);
    return json(
      { ok: true, user: { id: row.id, username: row.username, display_name: row.display_name } },
      200,
      { 'set-cookie': sessionCookieHeader(token, request) }
    );
  });

  router.post('/api/auth/logout', async ({ request, env }) => {
    const token = getCookie(request, SESSION_COOKIE);
    if (token) await revokeSession(env, token);
    return json({ ok: true }, 200, { 'set-cookie': clearSessionCookieHeader(request) });
  });

  router.post('/api/household/join', async ({ request, env, auth }) => {
    if (!auth) return json({ error: '請先登入。' }, 401);
    const body = await readBody<{ invite_code?: string }>(request);
    const code = String(body.invite_code || '').trim().toUpperCase();
    const hh = await env.DB.prepare('SELECT id, name FROM households WHERE invite_code = ?')
      .bind(code)
      .first<{ id: string; name: string }>();
    if (!hh) return json({ error: '邀請碼無效，找不到對應的家庭群組。' }, 404);

    const now = nowIso();
    await env.DB.batch([
      env.DB.prepare(
        'INSERT OR IGNORE INTO household_members (household_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)'
      ).bind(hh.id, auth.user.id, 'member', now),
      env.DB.prepare('UPDATE users SET active_household_id = ? WHERE id = ?').bind(hh.id, auth.user.id),
    ]);
    return json({ ok: true, household: hh });
  });

  router.post('/api/household/create', async ({ request, env, auth }) => {
    if (!auth) return json({ error: '請先登入。' }, 401);
    const body = await readBody<{ name?: string }>(request);
    const name = String(body.name || '').trim();
    if (!name || name.length > 40) return json({ error: '請輸入 1–40 字的家庭群組名稱。' }, 400);

    const hhId = randomId(12);
    const inv = generateInviteCode();
    const now = nowIso();
    await env.DB.batch([
      env.DB.prepare('INSERT INTO households (id, name, invite_code, created_by, created_at) VALUES (?, ?, ?, ?, ?)').bind(
        hhId,
        name,
        inv,
        auth.user.id,
        now
      ),
      env.DB.prepare(
        'INSERT INTO household_members (household_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)'
      ).bind(hhId, auth.user.id, 'owner', now),
      env.DB.prepare('UPDATE users SET active_household_id = ? WHERE id = ?').bind(hhId, auth.user.id),
    ]);
    await ensureHouseholdDefaults(env, hhId);
    return json({ ok: true, household: { id: hhId, name, invite_code: inv } }, 201);
  });

  router.post('/api/household/switch', async ({ request, env, auth }) => {
    if (!auth) return json({ error: '請先登入。' }, 401);
    const body = await readBody<{ household_id?: string }>(request);
    const hhId = String(body.household_id || '');
    const member = auth.households.find((h) => h.id === hhId);
    if (!member) return json({ error: '你不屬於該家庭群組。' }, 403);
    await env.DB.prepare('UPDATE users SET active_household_id = ? WHERE id = ?').bind(hhId, auth.user.id).run();
    return json({ ok: true, household: member });
  });

  router.post('/api/household/rotate-invite', async ({ env, auth }) => {
    if (!auth) return json({ error: '請先登入。' }, 401);
    if (auth.household.role !== 'owner') return json({ error: '只有家庭群組建立者可以重新產生邀請碼。' }, 403);
    const nextCode = generateInviteCode();
    await env.DB.prepare('UPDATE households SET invite_code = ? WHERE id = ?')
      .bind(nextCode, auth.household.id)
      .run();
    return json({ ok: true, invite_code: nextCode });
  });
}
