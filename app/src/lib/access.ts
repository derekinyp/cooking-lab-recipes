import type { AuthContext, Env } from '../types.ts';
import { clearSessionCookieHeader } from './auth.ts';
import { NO_STORE_HEADERS, renderPage } from './layout.ts';
import { html, json } from './router.ts';

export type AccessLevel = 'public' | 'active' | 'active_family' | 'super_admin';

/**
 * 驗證並清理站內導回路徑（防止 open redirect）。
 * 只允許以單一 '/' 開頭的站內相對路徑（排除 '//'、'/\'、含反斜線或控制字元）。
 */
export function sanitizeNextPath(raw: string | null | undefined, fallback = '/account'): string {
  const s = String(raw || '').trim();
  if (!s) return fallback;
  if (!s.startsWith('/') || s.startsWith('//') || s.startsWith('/\\')) return fallback;
  if (/[\\\r\n\0]/.test(s)) return fallback;
  try {
    const parsed = new URL(s, 'https://kitchen.internal');
    if (parsed.origin !== 'https://kitchen.internal') return fallback;
    const cleaned = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    if (!cleaned.startsWith('/') || cleaned.startsWith('//')) return fallback;
    return cleaned;
  } catch {
    return fallback;
  }
}

function redirectNoStore(location: string, extraHeaders?: Record<string, string>): Response {
  return new Response(null, {
    status: 302,
    headers: {
      location,
      ...NO_STORE_HEADERS,
      ...(extraHeaders || {}),
    },
  });
}

function accountRedirectUrl(nextRaw: string, reason: 'login' | 'pending' | 'disabled' | 'family'): string {
  if (reason === 'disabled') {
    return '/account?reason=disabled';
  }
  const safeNext = sanitizeNextPath(nextRaw, '/');
  const params = new URLSearchParams();
  if (safeNext && safeNext !== '/account') params.set('next', safeNext);
  params.set('reason', reason);
  return `/account?${params.toString()}`;
}

function renderForbiddenAdminPage(): Response {
  const body = `<main class="wrap">
<section class="hero card">
  <p class="zd-kicker">權限不足（403）</p>
  <h1 class="dish-name">這個頁面僅供管理員使用</h1>
  <p class="intro">您目前的帳號沒有超級管理員權限，無法存取管理後台。</p>
  <div class="app-actions" style="margin-top:16px">
    <a class="zd-btn zd-btn--primary" href="/">回到食譜庫首頁</a>
    <a class="zd-btn zd-btn--secondary" href="/account">前往帳號頁面</a>
  </div>
</section>
</main>`;
  return html(
    renderPage({
      title: '權限不足｜振達廚房',
      body,
    }),
    403,
    NO_STORE_HEADERS
  );
}

/**
 * 集中判斷每一條路徑的存取等級（在任何 ASSETS.fetch 與 router 之前呼叫）。
 */
export function classifyAccess(method: string, pathname: string, env?: Env): AccessLevel {
  const m = method.toUpperCase();
  const isRead = m === 'GET' || m === 'HEAD';

  // 1) 超級管理員專區
  if (pathname === '/admin' || pathname.startsWith('/admin/')) return 'super_admin';
  if (pathname === '/api/admin' || pathname.startsWith('/api/admin/')) return 'super_admin';

  // 2) 料理學（靜態檔 /explore/* 與 SSR /explore/basics）一律要求 active（不需家庭）
  if (pathname === '/explore' || pathname.startsWith('/explore/')) return 'active';

  // 3) 家庭共享頁面（必須 active 且已建立／加入家庭）
  if (pathname === '/menu' || pathname === '/fridge') return 'active_family';

  // 4) 公開認證與系統 API
  if (
    pathname === '/api/bootstrap' ||
    pathname === '/api/auth/me' ||
    pathname === '/api/auth/register' ||
    pathname === '/api/auth/login' ||
    pathname === '/api/auth/logout' ||
    pathname === '/api/auth/google/start' ||
    pathname === '/api/auth/google/callback'
  ) {
    return 'public';
  }

  // 5) 家庭引導 API：需 active，但尚未有家庭也能建立／加入
  if (pathname === '/api/household/create' || pathname === '/api/household/join') {
    return 'active';
  }

  // 6) 其他家庭相關 API：需 active + 已有家庭
  if (
    pathname === '/api/household' ||
    pathname.startsWith('/api/household/') ||
    pathname === '/api/family' ||
    pathname.startsWith('/api/family/') ||
    pathname === '/api/shopping' ||
    pathname.startsWith('/api/shopping/') ||
    pathname === '/api/fridge' ||
    pathname.startsWith('/api/fridge/') ||
    pathname === '/api/menu' ||
    pathname.startsWith('/api/menu/')
  ) {
    return 'active_family';
  }

  // 7) 個人資料與寫入 API：需 active（不需家庭）
  if (
    /^\/api\/recipes\/[^/]+\/(state|logs)$/.test(pathname) ||
    pathname === '/api/cook-logs' ||
    pathname.startsWith('/api/cook-logs/') ||
    pathname === '/api/favorites' ||
    pathname.startsWith('/api/favorites/') ||
    pathname === '/api/cooked' ||
    pathname.startsWith('/api/cooked/')
  ) {
    return 'active';
  }

  // 8) 公開食譜讀取 API
  if (isRead && (pathname === '/api/recipes' || /^\/api\/recipes\/[^/]+$/.test(pathname))) {
    return 'public';
  }

  // 9) 公開頁與公開靜態資源（訪客、pending、disabled 皆可唯讀）
  const isAlwaysPublic =
    pathname === '/account' ||
    pathname === '/login' ||
    pathname === '/privacy' ||
    pathname === '/terms' ||
    pathname === '/robots.txt' ||
    pathname === '/sw.js' ||
    pathname.startsWith('/favicon') ||
    pathname.startsWith('/manifest') ||
    pathname.startsWith('/assets/') ||
    pathname.startsWith('/app/');
  if (isAlwaysPublic) return 'public';

  // 若環境變數顯式開啟全站鎖 REQUIRE_LOGIN=true，公開內容頁也要求 active
  const requireLogin = Boolean(env && String(env.REQUIRE_LOGIN || '').toLowerCase() === 'true');
  if (requireLogin) {
    if (
      pathname === '/' ||
      pathname === '/index.html' ||
      pathname === '/conversions' ||
      pathname === '/conversions.html' ||
      pathname.startsWith('/recipes/') ||
      pathname.startsWith('/recipe/')
    ) {
      return 'active';
    }
  }

  return 'public';
}

/**
 * 執行門禁檢查；回傳 Response 代表被擋下，回傳 null 代表放行。
 */
export function enforceAccess(
  level: AccessLevel,
  auth: AuthContext | null,
  request: Request,
  url: URL
): Response | null {
  if (level === 'public') return null;

  const isApi = url.pathname.startsWith('/api/');
  const nextRaw = `${url.pathname}${url.search}`;

  // 未登入
  if (!auth) {
    if (isApi) {
      return json({ error: '請先登入。', code: 'AUTH_REQUIRED' }, 401);
    }
    return redirectNoStore(accountRedirectUrl(nextRaw, 'login'));
  }

  // 已停用
  if (auth.user.status === 'disabled') {
    const clearCookie = { 'set-cookie': clearSessionCookieHeader(request) };
    if (isApi) {
      return json({ error: '此帳號已停用，請聯絡管理員。', code: 'ACCOUNT_DISABLED' }, 403, clearCookie);
    }
    return redirectNoStore(accountRedirectUrl(nextRaw, 'disabled'), clearCookie);
  }

  // 等待管理員審核
  if (auth.user.status === 'pending') {
    if (isApi) {
      return json({ error: '帳號等待管理員審核開通。', code: 'ACCOUNT_PENDING' }, 403);
    }
    return redirectNoStore(accountRedirectUrl(nextRaw, 'pending'));
  }

  // 超級管理員門檻
  if (level === 'super_admin' && auth.user.role !== 'super_admin') {
    if (isApi) {
      return json({ error: '只有超級管理員可以使用此功能。', code: 'FORBIDDEN' }, 403);
    }
    return renderForbiddenAdminPage();
  }

  // 家庭群組門檻（active 但尚未建立／加入家庭）
  if (level === 'active_family' && !auth.household) {
    if (isApi) {
      return json({ error: '請先建立或加入家庭群組。', code: 'FAMILY_REQUIRED' }, 409);
    }
    return redirectNoStore(accountRedirectUrl(nextRaw, 'family'));
  }

  return null;
}
