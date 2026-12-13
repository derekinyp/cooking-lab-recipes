import {
  clearSessionCookieHeader,
  consumeRegistrationInvite,
  createSession,
  deriveAuthMethod,
  ensureHouseholdDefaults,
  generateInviteCode,
  getCookie,
  hashPassword,
  isGoogleEnabled,
  isRegistrationEnabled,
  isSuperAdminIdentity,
  isValidEmail,
  normalizeEmail,
  promoteSuperAdminIfNeeded,
  randomId,
  revokeSession,
  rollbackRegistrationInvite,
  SESSION_COOKIE,
  sessionCookieHeader,
  verifyPassword,
} from '../lib/auth.ts';
import { nowIso } from '../lib/escape.ts';
import { json, readBody, type Router } from '../lib/router.ts';
import type { AuthContext, Env, UserRole, UserStatus } from '../types.ts';

export async function queryAuthPayload(env: Env, auth: AuthContext | null) {
  const [registrationEnabled, googleEnabled] = [await isRegistrationEnabled(env), isGoogleEnabled(env)];

  if (!auth || auth.user.status === 'disabled') {
    const userCount = await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first<{ n: number }>();
    return {
      authenticated: false as const,
      hasUsers: (userCount?.n || 0) > 0,
      registrationEnabled,
      googleEnabled,
      googleLinked: false,
      googleEmail: null as string | null,
    };
  }

  let members: unknown[] = [];
  if (auth.user.status === 'active' && auth.household) {
    const res = await env.DB.prepare(
      `SELECT u.id, u.username, u.display_name, hm.role, hm.joined_at
       FROM household_members hm
       JOIN users u ON u.id = hm.user_id
       WHERE hm.household_id = ?
       ORDER BY hm.joined_at ASC`
    )
      .bind(auth.household.id)
      .all();
    members = res.results || [];
  }

  const googleLinked = Boolean(auth.user.has_google);
  const googleEmail = googleLinked ? auth.user.email : null;

  return {
    authenticated: true as const,
    user: {
      ...auth.user,
      auth_method: deriveAuthMethod(auth.user.has_password, auth.user.has_google),
      googleLinked,
    },
    household: auth.user.status === 'active' ? auth.household : null,
    households: auth.user.status === 'active' ? auth.households : [],
    members,
    registrationEnabled,
    googleEnabled,
    googleLinked,
    googleEmail,
  };
}

export function registerAuthRoutes(router: Router): void {
  router.get('/api/auth/me', async ({ request, env, auth }) => {
    const extra = auth && auth.user.status === 'disabled' ? { 'set-cookie': clearSessionCookieHeader(request) } : undefined;
    return json(await queryAuthPayload(env, auth), 200, extra);
  });

  router.post('/api/auth/register', async ({ request, env }) => {
    const regOpen = await isRegistrationEnabled(env);
    if (!regOpen) {
      return json({ error: '目前暫停開放註冊。', code: 'REGISTRATION_CLOSED' }, 403);
    }

    const body = await readBody<{
      username?: string;
      display_name?: string;
      email?: string;
      password?: string;
      registration_invite?: string;
      invite_code?: string;
    }>(request);

    const username = String(body.username || '').trim().toLowerCase();
    const displayName = String(body.display_name || '').trim() || username;
    const email = normalizeEmail(body.email);
    const password = String(body.password || '');
    const rawInvite = String(body.registration_invite ?? body.invite_code ?? '').trim();

    if (!/^[a-z0-9_.-]{2,32}$/.test(username)) {
      return json({ error: '帳號需為 2–32 字元的英文、數字、底線或點號。', code: 'INVALID_USERNAME' }, 400);
    }
    if (!isValidEmail(email)) {
      return json({ error: '請輸入正確格式的 Email 電子郵件。', code: 'INVALID_EMAIL' }, 400);
    }
    if (password.length < 6) {
      return json({ error: '密碼至少需要 6 個字元。', code: 'WEAK_PASSWORD' }, 400);
    }

    const existingUser = await env.DB.prepare('SELECT id FROM users WHERE LOWER(username) = ?').bind(username).first();
    if (existingUser) {
      return json({ error: '這個帳號已經被註冊過了。', code: 'USERNAME_EXISTS' }, 409);
    }
    const existingEmail = await env.DB.prepare('SELECT id FROM users WHERE LOWER(email) = ?').bind(email).first();
    if (existingEmail) {
      return json({ error: '這個 Email 已經被註冊過了。', code: 'EMAIL_EXISTS' }, 409);
    }

    const isSuper = isSuperAdminIdentity(env, email, username);
    let role: UserRole = isSuper ? 'super_admin' : 'user';
    let status: UserStatus = isSuper ? 'active' : 'pending';
    const now = nowIso();
    let approvedAt: string | null = isSuper ? now : null;
    let approvedBy: string | null = isSuper ? 'super_admin_env' : null;
    let consumedInvite: string | null = null;

    if (rawInvite) {
      const invRes = await consumeRegistrationInvite(env, rawInvite);
      if (!invRes.ok) {
        return json({ error: invRes.error, code: 'INVITE_INVALID' }, 400);
      }
      consumedInvite = invRes.code;
      status = 'active';
      approvedAt = now;
      approvedBy = isSuper ? 'super_admin_env' : `invite:${invRes.code}`;
    }

    const userId = randomId(12);
    const pwHash = await hashPassword(password);

    try {
      await env.DB.prepare(
        `INSERT INTO users (id, username, display_name, email, password_hash, role, status, active_household_id, created_at, approved_at, approved_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`
      )
        .bind(userId, username, displayName, email, pwHash, role, status, now, approvedAt, approvedBy)
        .run();
    } catch (err) {
      if (consumedInvite) {
        await rollbackRegistrationInvite(env, consumedInvite).catch(() => {});
      }
      const msg = err instanceof Error ? err.message : '';
      if (msg.includes('UNIQUE')) {
        return json({ error: '帳號或 Email 已被註冊，請重新確認。', code: 'CONFLICT' }, 409);
      }
      throw err;
    }

    const token = await createSession(env, userId);
    return json(
      {
        ok: true,
        user: { id: userId, username, display_name: displayName, email, role, status },
      },
      201,
      { 'set-cookie': sessionCookieHeader(token, request) }
    );
  });

  router.post('/api/auth/login', async ({ request, env }) => {
    const body = await readBody<{ identifier?: string; username?: string; email?: string; password?: string }>(request);
    const ident = String(body.identifier ?? body.username ?? body.email ?? '')
      .trim()
      .toLowerCase();
    const password = String(body.password || '');

    if (!ident || !password) {
      return json({ error: '請輸入帳號／Email 與密碼。', code: 'INVALID_CREDENTIALS' }, 400);
    }

    const row = await env.DB.prepare(
      `SELECT id, username, display_name, email, password_hash, role, status
       FROM users
       WHERE LOWER(username) = ? OR LOWER(email) = ?
       LIMIT 1`
    )
      .bind(ident, ident)
      .first<{
        id: string;
        username: string;
        display_name: string;
        email: string | null;
        password_hash: string;
        role: string;
        status: string;
      }>();

    if (!row || !(await verifyPassword(password, row.password_hash))) {
      return json({ error: '帳號／Email 或密碼錯誤。', code: 'INVALID_CREDENTIALS' }, 401);
    }

    const promoted = await promoteSuperAdminIfNeeded(env, row);
    if (promoted.status === 'disabled') {
      return json({ error: '此帳號已停用，請聯絡管理員。', code: 'ACCOUNT_DISABLED' }, 403);
    }

    const token = await createSession(env, row.id);
    return json(
      {
        ok: true,
        user: {
          id: row.id,
          username: row.username,
          display_name: row.display_name,
          email: row.email,
          role: promoted.role,
          status: promoted.status,
        },
      },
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
    if (!auth) return json({ error: '請先登入。', code: 'AUTH_REQUIRED' }, 401);
    if (auth.user.status !== 'active') return json({ error: '帳號等待管理員審核開通。', code: 'ACCOUNT_PENDING' }, 403);
    const body = await readBody<{ invite_code?: string }>(request);
    const code = String(body.invite_code || '').trim().toUpperCase();
    const hh = await env.DB.prepare('SELECT id, name FROM households WHERE invite_code = ?')
      .bind(code)
      .first<{ id: string; name: string }>();
    if (!hh) return json({ error: '家庭邀請碼無效，找不到對應的家庭群組。', code: 'HOUSEHOLD_NOT_FOUND' }, 404);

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
    if (!auth) return json({ error: '請先登入。', code: 'AUTH_REQUIRED' }, 401);
    if (auth.user.status !== 'active') return json({ error: '帳號等待管理員審核開通。', code: 'ACCOUNT_PENDING' }, 403);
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
    if (!auth) return json({ error: '請先登入。', code: 'AUTH_REQUIRED' }, 401);
    if (auth.user.status !== 'active') return json({ error: '帳號等待管理員審核開通。', code: 'ACCOUNT_PENDING' }, 403);
    if (!auth.household) return json({ error: '請先建立或加入家庭群組。', code: 'FAMILY_REQUIRED' }, 409);
    const body = await readBody<{ household_id?: string }>(request);
    const hhId = String(body.household_id || '');
    const member = auth.households.find((h) => h.id === hhId);
    if (!member) return json({ error: '你不屬於該家庭群組。' }, 403);
    await env.DB.prepare('UPDATE users SET active_household_id = ? WHERE id = ?').bind(hhId, auth.user.id).run();
    return json({ ok: true, household: member });
  });

  router.post('/api/household/rotate-invite', async ({ env, auth }) => {
    if (!auth) return json({ error: '請先登入。', code: 'AUTH_REQUIRED' }, 401);
    if (auth.user.status !== 'active') return json({ error: '帳號等待管理員審核開通。', code: 'ACCOUNT_PENDING' }, 403);
    if (!auth.household) return json({ error: '請先建立或加入家庭群組。', code: 'FAMILY_REQUIRED' }, 409);
    if (auth.household.role !== 'owner') return json({ error: '只有家庭群組建立者可以重新產生邀請碼。' }, 403);
    const nextCode = generateInviteCode();
    await env.DB.prepare('UPDATE households SET invite_code = ? WHERE id = ?')
      .bind(nextCode, auth.household.id)
      .run();
    return json({ ok: true, invite_code: nextCode });
  });
}
