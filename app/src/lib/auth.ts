import type { AuthContext, Env, HouseholdRecord, UserRecord } from '../types.ts';
import { nowIso } from './escape.ts';

export const SESSION_COOKIE = 'zd_session';
const SESSION_TTL_MS = 30 * 24 * 3600 * 1000; // 30 天
const PBKDF2_ITER = 100_000;

function toHex(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function randomId(bytes = 16): string {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return toHex(arr);
}

export function generateInviteCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const arr = new Uint8Array(8);
  crypto.getRandomValues(arr);
  let code = '';
  for (let i = 0; i < 8; i++) {
    if (i === 4) code += '-';
    code += chars[arr[i] % chars.length];
  }
  return code;
}

export async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return toHex(digest);
}

export async function hashPassword(password: string): Promise<string> {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: PBKDF2_ITER, hash: 'SHA-256' },
    key,
    256
  );
  return `pbkdf2$${PBKDF2_ITER}$${toHex(salt)}$${toHex(bits)}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;
  const iter = Number(parts[1]);
  const salt = fromHex(parts[2]);
  const expected = parts[3];
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' },
    key,
    256
  );
  const actual = toHex(bits);
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i++) {
    diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

export function getCookie(request: Request, name: string): string | null {
  const raw = request.headers.get('cookie') || '';
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return null;
}

export function sessionCookieHeader(token: string, request: Request, maxAgeSec = 30 * 24 * 3600): string {
  const isHttps = request.url.startsWith('https://');
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${isHttps ? '; Secure' : ''}`;
}

export function clearSessionCookieHeader(request: Request): string {
  const isHttps = request.url.startsWith('https://');
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${isHttps ? '; Secure' : ''}`;
}

export async function createSession(env: Env, userId: string): Promise<string> {
  const token = randomId(32);
  const tokenHash = await sha256Hex(token);
  const now = nowIso();
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  await env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .bind(tokenHash, userId, expiresAt, now)
    .run();
  return token;
}

export async function revokeSession(env: Env, token: string): Promise<void> {
  const tokenHash = await sha256Hex(token);
  await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
}

export async function ensureHouseholdDefaults(env: Env, householdId: string): Promise<void> {
  const now = nowIso();
  await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO household_preferences (household_id, updated_at) VALUES (?, ?)').bind(
      householdId,
      now
    ),
    env.DB.prepare('INSERT OR IGNORE INTO shopping_state (household_id, updated_at) VALUES (?, ?)').bind(
      householdId,
      now
    ),
  ]);
}

export async function getAuthContext(request: Request, env: Env): Promise<AuthContext | null> {
  const token = getCookie(request, SESSION_COOKIE);
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  const row = await env.DB.prepare(
    `SELECT u.id, u.username, u.display_name, u.role, u.active_household_id, u.created_at, s.expires_at
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ?`
  )
    .bind(tokenHash)
    .first<UserRecord & { expires_at: string }>();

  if (!row) return null;
  if (row.expires_at < nowIso()) {
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
    return null;
  }

  const hhRes = await env.DB.prepare(
    `SELECT h.id, h.name, h.invite_code, h.created_by, hm.role
     FROM household_members hm
     JOIN households h ON h.id = hm.household_id
     WHERE hm.user_id = ?
     ORDER BY hm.joined_at ASC`
  )
    .bind(row.id)
    .all<HouseholdRecord>();

  const households = hhRes.results || [];
  let active = households.find((h) => h.id === row.active_household_id) || households[0];

  if (!active) {
    // 備援：若帳號沒有任何家庭群組，自動建立個人家庭空間
    const hhId = randomId(12);
    const inv = generateInviteCode();
    const now = nowIso();
    await env.DB.batch([
      env.DB.prepare('INSERT INTO households (id, name, invite_code, created_by, created_at) VALUES (?, ?, ?, ?, ?)').bind(
        hhId,
        `${row.display_name}的家`,
        inv,
        row.id,
        now
      ),
      env.DB.prepare(
        'INSERT INTO household_members (household_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)'
      ).bind(hhId, row.id, 'owner', now),
      env.DB.prepare('UPDATE users SET active_household_id = ? WHERE id = ?').bind(hhId, row.id),
    ]);
    await ensureHouseholdDefaults(env, hhId);
    active = { id: hhId, name: `${row.display_name}的家`, invite_code: inv, created_by: row.id, role: 'owner' };
    households.push(active);
  }

  const user: UserRecord = {
    id: row.id,
    username: row.username,
    display_name: row.display_name,
    role: row.role,
    active_household_id: active.id,
    created_at: row.created_at,
  };

  return { user, household: active, households };
}
