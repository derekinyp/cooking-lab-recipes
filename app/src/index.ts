import { classifyAccess, enforceAccess } from './lib/access.ts';
import { getAuthContext } from './lib/auth.ts';
import { NO_STORE_HEADERS } from './lib/layout.ts';
import { json, Router } from './lib/router.ts';
import { registerAdminRoutes } from './routes/admin.ts';
import { registerAuthRoutes } from './routes/auth.ts';
import { registerBootstrapRoutes } from './routes/bootstrap.ts';
import { registerExploreRoutes } from './routes/explore.ts';
import { registerFridgeRoutes } from './routes/fridge.ts';
import { registerGoogleAuthRoutes } from './routes/google.ts';
import { registerPageRoutes } from './routes/pages.ts';
import { registerRecipeRoutes } from './routes/recipes.ts';
import { registerShoppingRoutes } from './routes/shopping.ts';
import type { AuthContext, Env } from './types.ts';

function buildRouter(): Router {
  const router = new Router();
  registerAuthRoutes(router);
  registerGoogleAuthRoutes(router);
  registerAdminRoutes(router);
  registerBootstrapRoutes(router);
  registerRecipeRoutes(router);
  registerShoppingRoutes(router);
  registerFridgeRoutes(router);
  registerExploreRoutes(router);
  registerPageRoutes(router);
  return router;
}

const router = buildRouter();

function withNoStore(res: Response): Response {
  const headers = new Headers(res.headers);
  headers.set('cache-control', NO_STORE_HEADERS['cache-control']);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

export async function handleRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const pathname = url.pathname.length > 1 && url.pathname.endsWith('/') ? url.pathname.slice(0, -1) : url.pathname;

  // Service Worker 根路徑：永遠以 application/javascript + Cache-Control: no-cache 送出
  if (pathname === '/sw.js' && env.ASSETS) {
    const assetRes = await env.ASSETS.fetch(request);
    if (assetRes.status === 200) {
      const headers = new Headers(assetRes.headers);
      headers.set('content-type', 'application/javascript; charset=utf-8');
      headers.set('cache-control', 'no-cache');
      return new Response(assetRes.body, { status: 200, headers });
    }
  }

  // 公開靜態資源直接交給 Workers Static Assets（不消耗 D1）
  if (
    (pathname.startsWith('/assets/') ||
      pathname.startsWith('/app/') ||
      pathname.startsWith('/favicon') ||
      pathname.startsWith('/manifest')) &&
    env.ASSETS
  ) {
    return env.ASSETS.fetch(request);
  }

  try {
    // 在任何 ASSETS.fetch（含 /explore/* 靜態頁與資料檔）與 router 之前，先集中執行分級門禁
    const accessLevel = classifyAccess(request.method, pathname, env);
    let auth: AuthContext | null = null;
    let authLoaded = false;

    if (accessLevel !== 'public') {
      auth = await getAuthContext(request, env);
      authLoaded = true;
      const blocked = enforceAccess(accessLevel, auth, request, url);
      if (blocked) return blocked;
    }

    const matched = router.match(request.method, pathname);
    if (!matched) {
      if (env.ASSETS) {
        const assetRes = await env.ASSETS.fetch(request);
        if (assetRes.status !== 404) {
          return accessLevel !== 'public' ? withNoStore(assetRes) : assetRes;
        }
      }
      return pathname.startsWith('/api/')
        ? json({ error: 'API 路徑不存在。' }, 404)
        : new Response('找不到這個頁面', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
    }

    if (!authLoaded) {
      auth = await getAuthContext(request, env);
    }

    const res = await matched.handler({ request, env, url, params: matched.params, auth });
    return accessLevel !== 'public' ? withNoStore(res) : res;
  } catch (err) {
    console.error('[worker error]', err);
    const msg = err instanceof Error ? err.message : '系統發生未預期的錯誤';
    return pathname.startsWith('/api/')
      ? json({ error: msg }, 500)
      : new Response(`伺服器發生錯誤：${msg}`, { status: 500, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  }
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handleRequest(request, env);
  },
};
