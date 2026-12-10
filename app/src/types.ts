export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  run<T = Record<string, unknown>>(): Promise<{ success: boolean; results?: T[]; meta?: Record<string, unknown> }>;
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
  REGISTRATION_CODE?: string;
}

export interface UserRecord {
  id: string;
  username: string;
  display_name: string;
  role: string;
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
  household: HouseholdRecord;
  households: HouseholdRecord[];
}
