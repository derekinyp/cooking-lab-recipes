import { sanitizeNextPath } from '../lib/access.ts';
import {
  clearSessionCookieHeader,
  consumeRegistrationInvite,
  createSession,
  getCookie,
  isGoogleEnabled,
  isRegistrationEnabled,
  isSuperAdminIdentity,
  normalizeEmail,
  promoteSuperAdminIfNeeded,
  randomId,
  rollbackRegistrationInvite,
  sessionCookieHeader,
} from '../lib/auth.ts';
import { nowIso } from '../lib/escape.ts';
import { NO_STORE_HEADERS } from '../lib/layout.ts';
import type { Router } from '../lib/router.ts';
import type { Env, UserRole, UserStatus } from '../types.ts';

export const GOOGLE_OAUTH_COOKIE = 'zd_google_oauth';
const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';

interface OAuthCookieState {
  state: string;
  next: string;
  invite: string;
  mode?: 'login' | 'link';
  user_id?: string;
}

function encodeBase64Url(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function decodeBase64Url(input: string): string | null {
  try {
    const padded = input.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((input.length + 3) % 4);
    const bin = atob(padded);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

function oauthCookieHeader(val: string, request: Request, maxAgeSec = 600): string {
  const isHttps = request.url.startsWith('https://');
  return `${GOOGLE_OAUTH_COOKIE}=${encodeURIComponent(val)}; Path=/api/auth/google; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${isHttps ? '; Secure' : ''}`;
}

function clearOAuthCookieHeader(request: Request): string {
  return oauthCookieHeader('', request, 0);
}

function oauthRedirect(location: string, cookies: string[] = []): Response {
  const headers = new Headers({
    location,
    ...NO_STORE_HEADERS,
  });
  for (const c of cookies) headers.append('set-cookie', c);
  return new Response(null, { status: 302, headers });
}

function buildRedirectUri(env: Env, url: URL): string {
  const custom = String(env.GOOGLE_REDIRECT_URI || '').trim();
  return custom || `${url.origin}/api/auth/google/callback`;
}

async function generateUniqueUsername(env: Env, email: string): Promise<string> {
  const rawPrefix = (email.split('@')[0] || 'member')
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, '_')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 20);
  const base = rawPrefix.length >= 2 ? rawPrefix : 'member';

  for (let i = 0; i < 6; i++) {
    const suffix = randomId(3); // 6 hex chars
    const candidate = `${base}_${suffix}`.slice(0, 32);
    const hit = await env.DB.prepare('SELECT id FROM users WHERE LOWER(username) = ?').bind(candidate).first();
    if (!hit) return candidate;
  }
  return `u_${randomId(6)}`;
}

export function registerGoogleAuthRoutes(router: Router): void {
  router.get('/api/auth/google/start', async ({ request, env, url, auth }) => {
    if (!isGoogleEnabled(env)) {
      return oauthRedirect('/account?google=disabled');
    }

    const isLinkMode = url.searchParams.get('mode') === 'link';
    let payload: OAuthCookieState;
    const state = randomId(24);

    if (isLinkMode) {
      if (!auth) {
        return oauthRedirect('/account?reason=login&next=/account');
      }
      if (auth.user.status === 'disabled') {
        return oauthRedirect('/account?reason=disabled', [clearSessionCookieHeader(request)]);
      }
      payload = {
        state,
        next: '/account',
        invite: '',
        mode: 'link',
        user_id: auth.user.id,
      };
    } else {
      const next = sanitizeNextPath(url.searchParams.get('next'), '/account');
      const invite = String(url.searchParams.get('invite') || '').trim().toUpperCase();
      payload = { state, next, invite, mode: 'login' };
    }

    const encoded = encodeBase64Url(JSON.stringify(payload));

    const redirectUri = buildRedirectUri(env, url);
    const authUrl = new URL(GOOGLE_AUTH_URL);
    authUrl.searchParams.set('client_id', String(env.GOOGLE_CLIENT_ID).trim());
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('scope', 'openid email profile');
    authUrl.searchParams.set('state', state);
    authUrl.searchParams.set('prompt', 'select_account');

    return oauthRedirect(authUrl.toString(), [oauthCookieHeader(encoded, request, 600)]);
  });

  router.get('/api/auth/google/callback', async ({ request, env, url, auth }) => {
    const clearCookie = clearOAuthCookieHeader(request);

    if (!isGoogleEnabled(env)) {
      return oauthRedirect('/account?google=disabled', [clearCookie]);
    }

    if (url.searchParams.get('error')) {
      return oauthRedirect('/account?google=error&reason=denied', [clearCookie]);
    }

    const code = String(url.searchParams.get('code') || '').trim();
    const state = String(url.searchParams.get('state') || '').trim();
    const rawCookie = getCookie(request, GOOGLE_OAUTH_COOKIE);
    let stored: OAuthCookieState | null = null;
    if (rawCookie) {
      const decoded = decodeBase64Url(rawCookie);
      if (decoded) {
        try {
          stored = JSON.parse(decoded) as OAuthCookieState;
        } catch {
          stored = null;
        }
      }
    }

    if (!code || !state || !stored || !stored.state || stored.state !== state) {
      return oauthRedirect('/account?google=error&reason=state', [clearCookie]);
    }

    const isLinkMode = stored.mode === 'link';
    if (isLinkMode) {
      if (!stored.user_id || !auth || auth.user.id !== stored.user_id) {
        return oauthRedirect('/account?google=error&reason=link_session', [clearCookie]);
      }
      if (auth.user.status === 'disabled') {
        return oauthRedirect('/account?reason=disabled', [clearCookie, clearSessionCookieHeader(request)]);
      }
    }

    const fetcher = env.__fetch || fetch;
    const redirectUri = buildRedirectUri(env, url);

    let accessToken = '';
    try {
      const tokenBody = new URLSearchParams({
        code,
        client_id: String(env.GOOGLE_CLIENT_ID).trim(),
        client_secret: String(env.GOOGLE_CLIENT_SECRET).trim(),
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      });
      const tokenRes = await fetcher(GOOGLE_TOKEN_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: tokenBody.toString(),
      });
      if (!tokenRes.ok) {
        return oauthRedirect('/account?google=error&reason=token', [clearCookie]);
      }
      const tokenJson = (await tokenRes.json()) as { access_token?: string };
      accessToken = String(tokenJson.access_token || '').trim();
    } catch {
      return oauthRedirect('/account?google=error&reason=token', [clearCookie]);
    }

    if (!accessToken) {
      return oauthRedirect('/account?google=error&reason=token', [clearCookie]);
    }

    let sub = '';
    let email = '';
    let emailVerified = false;
    let displayName = '';
    try {
      const infoRes = await fetcher(GOOGLE_USERINFO_URL, {
        headers: { authorization: `Bearer ${accessToken}` },
      });
      if (!infoRes.ok) {
        return oauthRedirect('/account?google=error&reason=userinfo', [clearCookie]);
      }
      const info = (await infoRes.json()) as {
        sub?: string;
        email?: string;
        email_verified?: boolean;
        name?: string;
      };
      sub = String(info.sub || '').trim();
      email = normalizeEmail(info.email);
      emailVerified = info.email_verified === true;
      displayName = String(info.name || '').trim().slice(0, 40);
    } catch {
      return oauthRedirect('/account?google=error&reason=userinfo', [clearCookie]);
    }

    if (!sub || !email || !emailVerified) {
      return oauthRedirect('/account?google=error&reason=email_unverified', [clearCookie]);
    }

    if (isLinkMode) {
      const currentUser = auth!.user;
      const subConflict = await env.DB.prepare('SELECT id FROM users WHERE google_sub = ? AND id != ? LIMIT 1')
        .bind(sub, currentUser.id)
        .first<{ id: string }>();
      if (subConflict) {
        return oauthRedirect('/account?google=error&reason=link_conflict', [clearCookie]);
      }

      const emailConflict = await env.DB.prepare('SELECT id FROM users WHERE LOWER(email) = ? AND id != ? LIMIT 1')
        .bind(email, currentUser.id)
        .first<{ id: string }>();
      if (emailConflict) {
        return oauthRedirect('/account?google=error&reason=link_conflict', [clearCookie]);
      }

      try {
        await env.DB.prepare('UPDATE users SET google_sub = ?, email = ? WHERE id = ?')
          .bind(sub, email, currentUser.id)
          .run();
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (msg.includes('UNIQUE')) {
          return oauthRedirect('/account?google=error&reason=link_conflict', [clearCookie]);
        }
        throw err;
      }

      await promoteSuperAdminIfNeeded(env, {
        id: currentUser.id,
        email,
        username: currentUser.username,
        role: currentUser.role,
        status: currentUser.status,
      });

      return oauthRedirect('/account?google=linked', [clearCookie]);
    }

    if (!displayName) {
      displayName = (email.split('@')[0] || '廚房成員').slice(0, 40);
    }

    type ExistingUser = {
      id: string;
      username: string;
      email: string | null;
      google_sub: string | null;
      role: string;
      status: string;
    };

    // 1) 先比對 google_sub，2) 再比對同 Email 既有帳號並自動綁定
    let existing = await env.DB.prepare(
      'SELECT id, username, email, google_sub, role, status FROM users WHERE google_sub = ? LIMIT 1'
    )
      .bind(sub)
      .first<ExistingUser>();

    if (!existing) {
      existing = await env.DB.prepare(
        'SELECT id, username, email, google_sub, role, status FROM users WHERE LOWER(email) = ? LIMIT 1'
      )
        .bind(email)
        .first<ExistingUser>();
    }

    let userId: string;
    let finalStatus: UserStatus;

    if (existing) {
      const promoted = await promoteSuperAdminIfNeeded(env, {
        id: existing.id,
        email: existing.email || email,
        username: existing.username,
        role: existing.role,
        status: existing.status,
      });
      if (promoted.status === 'disabled') {
        return oauthRedirect('/account?reason=disabled', [clearCookie]);
      }
      // 補綁 google_sub 或 email（僅在缺漏時寫入）
      if (!existing.google_sub || !existing.email) {
        await env.DB.prepare(
          'UPDATE users SET google_sub = COALESCE(google_sub, ?), email = COALESCE(email, ?) WHERE id = ?'
        )
          .bind(sub, email, existing.id)
          .run();
      }
      userId = existing.id;
      finalStatus = promoted.status;
    } else {
      // 新帳號建立：嚴格遵守全站註冊開關、邀請碼與 SUPER_ADMIN_EMAIL 規則
      const regOpen = await isRegistrationEnabled(env);
      if (!regOpen) {
        return oauthRedirect('/account?google=error&reason=registration_closed', [clearCookie]);
      }

      const now = nowIso();
      const isSuper = isSuperAdminIdentity(env, email, null);
      const role: UserRole = isSuper ? 'super_admin' : 'user';
      let status: UserStatus = isSuper ? 'active' : 'pending';
      let approvedAt: string | null = isSuper ? now : null;
      let approvedBy: string | null = isSuper ? 'super_admin_env' : null;
      let consumedInvite: string | null = null;

      if (stored.invite) {
        const invRes = await consumeRegistrationInvite(env, stored.invite);
        if (!invRes.ok) {
          return oauthRedirect('/account?google=error&reason=invite_invalid', [clearCookie]);
        }
        consumedInvite = invRes.code;
        status = 'active';
        approvedAt = now;
        approvedBy = isSuper ? 'super_admin_env' : `invite:${invRes.code}`;
      }

      userId = randomId(12);
      const username = await generateUniqueUsername(env, email);

      try {
        await env.DB.prepare(
          `INSERT INTO users (id, username, display_name, email, password_hash, google_sub, role, status, active_household_id, created_at, approved_at, approved_by)
           VALUES (?, ?, ?, ?, '', ?, ?, ?, NULL, ?, ?, ?)`
        )
          .bind(userId, username, displayName, email, sub, role, status, now, approvedAt, approvedBy)
          .run();
      } catch (err) {
        if (consumedInvite) {
          await rollbackRegistrationInvite(env, consumedInvite).catch(() => {});
        }
        throw err;
      }

      finalStatus = status;
    }

    const token = await createSession(env, userId);
    const safeNext = sanitizeNextPath(stored.next, '/account');
    const target = finalStatus === 'pending' ? '/account?reason=pending' : safeNext;
    return oauthRedirect(target, [sessionCookieHeader(token, request), clearCookie]);
  });
}
