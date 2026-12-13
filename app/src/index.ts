import { getAuthContext } from './lib/auth.ts';
import { json, redirect, Router } from './lib/router.ts';
import { registerAuthRoutes } from './routes/auth.ts';
import { registerBootstrapRoutes } from './routes/bootstrap.ts';
import { registerExploreRoutes } from './routes/explore.ts';
import { registerFridgeRoutes } from './routes/fridge.ts';
import { registerPageRoutes } from './routes/pages.ts';
import { registerRecipeRoutes } from './routes/recipes.ts';
import { registerShoppingRoutes } from './routes/shopping.ts';
import type { Env } from './types.ts';

function buildRouter(): Router {
  const router = new Router();
  registerAuthRoutes(router);
  registerBootstrapRoutes(router);
  registerRecipeRoutes(router);
  registerShoppingRoutes(router);
  registerFridgeRoutes(router);
  registerExploreRoutes(router);
  registerPageRoutes(router);
  return router;
}

const router = buildRouter();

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

  // 靜態資源優先交給 Cloudflare Workers Static Assets（不消耗 Worker 動態邏輯）
  if ((pathname.startsWith('/assets/') || pathname.startsWith('/app/')) && env.ASSETS) {
    return env.ASSETS.fetch(request);
  }

  const matched = router.match(request.method, pathname);
  if (!matched) {
    if (env.ASSETS) {
      const assetRes = await env.ASSETS.fetch(request);
      if (assetRes.status !== 404) return assetRes;
    }
    return pathname.startsWith('/api/')
      ? json({ error: 'API 路徑不存在。' }, 404)
      : new Response('找不到這個頁面', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  }

  try {
    const auth = await getAuthContext(request, env);

    // 若管理員於環境變數開啟 REQUIRE_LOGIN=true，未登入導向 /account
    const requireLogin = String(env.REQUIRE_LOGIN || '').toLowerCase() === 'true';
    const isPublicAuthPath =
      pathname === '/account' ||
      pathname === '/robots.txt' ||
      pathname === '/api/auth/me' ||
      pathname === '/api/bootstrap' ||
      pathname === '/api/auth/login' ||
      pathname === '/api/auth/register' ||
      pathname === '/api/auth/logout';

    if (requireLogin && !auth && !isPublicAuthPath) {
      return pathname.startsWith('/api/') ? json({ error: '請先登入。' }, 401) : redirect('/account');
    }

    return await matched.handler({ request, env, url, params: matched.params, auth });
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
