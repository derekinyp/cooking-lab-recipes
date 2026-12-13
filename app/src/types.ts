export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  run<T = Record<string, unknown>>(): Promise<{ success: boolean; results?: T[]; meta?: { changes?: number; [key: string]: unknown } }>;
  all<T = Record<string, unknown>>(): Promise<{ success: boolean; results: T[]; meta?: Record<string, unknown> }>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]): Promise<Array<{ success: boolean; results: T[] }>>;
  exec(query: string): Promise<unknown>;
}

export interface Fetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface Env {
  DB: D1Database;
  ASSETS?: Fetcher;
  SITE_NAME?: string;
  SITE_SLOGAN?: string;
  REQUIRE_LOGIN?: string;
  SUPER_ADMIN_EMAIL?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_REDIRECT_URI?: string;
  /** 僅供自動化測試注入 mock fetch（驗證 Google OAuth 流程，不發真實對外請求） */
  __fetch?: typeof fetch;
}

export type UserRole = 'user' | 'super_admin';
export type UserStatus = 'pending' | 'active' | 'disabled';

export interface UserRecord {
  id: string;
  username: string;
  display_name: string;
  email: string | null;
  role: UserRole;
  status: UserStatus;
  has_password: boolean;
  has_google: boolean;
  active_household_id: string | null;
  created_at: string;
}

export interface HouseholdRecord {
  id: string;
  name: string;
  invite_code: string;
  role: string;
  created_by: string;
}

export interface AuthContext {
  user: UserRecord;
  household: HouseholdRecord | null;
  households: HouseholdRecord[];
}
