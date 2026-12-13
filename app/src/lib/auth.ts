import type { AuthContext, Env, HouseholdRecord, UserRecord, UserRole, UserStatus } from '../types.ts';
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

export function generateRegistrationInviteCode(): string {
  return `ZD-${generateInviteCode()}`;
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
  if (!password || !stored) return false;
  const parts = stored.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;
  const iter = Number(parts[1]);
  if (!Number.isFinite(iter) || iter <= 0) return false;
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
    if (k === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return part.slice(idx + 1).trim();
      }
    }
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

export function normalizeEmail(raw: unknown): string {
  return String(raw || '').trim().toLowerCase();
}

export function isValidEmail(email: string): boolean {
  if (!email || email.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email);
}

export function parseSuperAdminEmails(env: Env): string[] {
  const raw = String(env.SUPER_ADMIN_EMAIL || '');
  if (!raw.trim()) return [];
  return raw
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export function isSuperAdminIdentity(env: Env, email?: string | null, username?: string | null): boolean {
  const list = parseSuperAdminEmails(env);
  if (!list.length) return false;
  const e = (email || '').trim().toLowerCase();
  const u = (username || '').trim().toLowerCase();
  return Boolean((e && list.includes(e)) || (u && list.includes(u)));
}

export function normalizeRole(raw: string | null | undefined): UserRole {
  return raw === 'super_admin' ? 'super_admin' : 'user';
}

export function normalizeStatus(raw: string | null | undefined): UserStatus {
  if (raw === 'pending' || raw === 'disabled' || raw === 'active') return raw;
  return 'active';
}

export function deriveAuthMethod(hasPassword: boolean, hasGoogle: boolean): 'password' | 'google' | 'both' {
  if (hasPassword && hasGoogle) return 'both';
  if (hasGoogle) return 'google';
  return 'password';
}

export async function promoteSuperAdminIfNeeded(
  env: Env,
  row: { id: string; email?: string | null; username?: string | null; role: string; status: string }
): Promise<{ role: UserRole; status: UserStatus }> {
  const role = normalizeRole(row.role);
  const status = normalizeStatus(row.status);
  if (isSuperAdminIdentity(env, row.email, row.username) && (role !== 'super_admin' || status !== 'active')) {
    const now = nowIso();
    await env.DB.prepare(
      "UPDATE users SET role = 'super_admin', status = 'active', approved_at = COALESCE(approved_at, ?), approved_by = COALESCE(approved_by, 'super_admin_env') WHERE id = ?"
    )
      .bind(now, row.id)
      .run();
    return { role: 'super_admin', status: 'active' };
  }
  return { role, status };
}

export async function isRegistrationEnabled(env: Env): Promise<boolean> {
  const row = await env.DB.prepare("SELECT value FROM site_settings WHERE key = 'registration_enabled'").first<{
    value: string;
  }>();
  if (!row) return true;
  return row.value !== '0' && row.value.toLowerCase() !== 'false';
}

export function isGoogleEnabled(env: Env): boolean {
  return Boolean(String(env.GOOGLE_CLIENT_ID || '').trim() && String(env.GOOGLE_CLIENT_SECRET || '').trim());
}

/**
 * 單一條件式 UPDATE 原子扣抵註冊邀請碼（避免併發超用）。
 */
export async function consumeRegistrationInvite(
  env: Env,
  rawCode: string
): Promise<{ ok: true; code: string } | { ok: false; error: string }> {
  const code = String(rawCode || '').trim().toUpperCase();
  if (!code) return { ok: false, error: '請輸入註冊邀請碼。' };
  const now = nowIso();
  const res = await env.DB.prepare(
    `UPDATE registration_invites
     SET used_count = used_count + 1
     WHERE code = ?
       AND revoked_at IS NULL
       AND (expires_at IS NULL OR expires_at > ?)
       AND used_count < max_uses`
  )
    .bind(code, now)
    .run();

  const changes = Number(res.meta?.changes ?? 0);
  if (changes === 1) {
    return { ok: true, code };
  }

  const inv = await env.DB.prepare(
    'SELECT code, max_uses, used_count, expires_at, revoked_at FROM registration_invites WHERE code = ?'
  )
    .bind(code)
    .first<{ code: string; max_uses: number; used_count: number; expires_at: string | null; revoked_at: string | null }>();

  if (!inv) return { ok: false, error: '找不到這個註冊邀請碼，請確認輸入是否正確。' };
  if (inv.revoked_at) return { ok: false, error: '這個註冊邀請碼已被作廢。' };
  if (inv.expires_at && inv.expires_at <= now) return { ok: false, error: '這個註冊邀請碼已過期。' };
  if (inv.used_count >= inv.max_uses) return { ok: false, error: '這個註冊邀請碼已達使用次數上限。' };
  return { ok: false, error: '這個註冊邀請碼目前無法使用。' };
}

export async function rollbackRegistrationInvite(env: Env, code: string): Promise<void> {
  await env.DB.prepare('UPDATE registration_invites SET used_count = MAX(0, used_count - 1) WHERE code = ?')
    .bind(code)
    .run();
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

interface SessionUserRow {
  id: string;
  username: string;
  display_name: string;
  email: string | null;
  password_hash: string;
  google_sub: string | null;
  role: string;
  status: string;
  active_household_id: string | null;
  created_at: string;
  expires_at: string;
}

export async function getAuthContext(request: Request, env: Env): Promise<AuthContext | null> {
  const token = getCookie(request, SESSION_COOKIE);
  if (!token) return null;
  const tokenHash = await sha256Hex(token);
  const row = await env.DB.prepare(
    `SELECT u.id, u.username, u.display_name, u.email, u.password_hash, u.google_sub,
            u.role, u.status, u.active_household_id, u.created_at, s.expires_at
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ?`
  )
    .bind(tokenHash)
    .first<SessionUserRow>();

  if (!row) return null;
  if (row.expires_at < nowIso()) {
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
    return null;
  }

  const promoted = await promoteSuperAdminIfNeeded(env, row);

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
  const active: HouseholdRecord | null =
    households.find((h) => h.id === row.active_household_id) || households[0] || null;

  const user: UserRecord = {
    id: row.id,
    username: row.username,
    display_name: row.display_name,
    email: row.email || null,
    role: promoted.role,
    status: promoted.status,
    has_password: Boolean(row.password_hash && row.password_hash.trim() !== ''),
    has_google: Boolean(row.google_sub && row.google_sub.trim() !== ''),
    active_household_id: active ? active.id : null,
    created_at: row.created_at,
  };

  return { user, household: active, households };
}
