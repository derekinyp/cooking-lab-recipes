export function esc(s: unknown): string {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function safeJsonForScript(obj: unknown): string {
  return JSON.stringify(obj)
    .replace(/<\//g, '<\\/')
    .replace(/<!--/g, '<\\!--')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function nowIso(): string {
  return new Date().toISOString();
}

/** 回傳台北時間（UTC+8）的 ISO 週字串，例如 "2026-W50" */
export function currentIsoWeek(offsetWeeks = 0): string {
  const now = new Date(Date.now() + 8 * 3600 * 1000 + offsetWeeks * 7 * 86400 * 1000);
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

export function prevIsoWeek(weekKey: string, steps = 1): string {
  const m = /^(\d{4})-W(\d{2})$/.exec(weekKey);
  if (!m) return currentIsoWeek(-steps);
  const year = Number(m[1]);
  const week = Number(m[2]);
  // ISO 週一近似計算（以該年 1 月 4 日所在的週為第 1 週）
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const jan4Day = jan4.getUTCDay() || 7;
  const week1Mon = new Date(jan4.getTime() - (jan4Day - 1) * 86400000);
  const target = new Date(week1Mon.getTime() + (week - 1 - steps) * 7 * 86400000);
  const d = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), target.getUTCDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

export function fmtMin(t: number | null | undefined): string {
  if (!t || t <= 0) return '';
  if (t < 60) return `${t} 分鐘`;
  const h = Math.floor(t / 60);
  const r = t % 60;
  return r ? `${h} 小時 ${r} 分鐘` : `${h} 小時`;
}
