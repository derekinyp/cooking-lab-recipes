import { clearSessionCookieHeader } from '../lib/auth.ts';
import { json, type Router } from '../lib/router.ts';
import type { AuthContext, Env } from '../types.ts';
import { queryAuthPayload } from './auth.ts';
import { queryFridgeUserState } from './fridge.ts';
import { queryUserFavorites } from './recipes.ts';
import { queryShoppingState } from './shopping.ts';

/**
 * 單趟啟動資料：重用既有各 API 查詢函式，一次打包回傳 { auth, meta, menuCard, fridge, favorites }。
 * 未登入或已停用時 auth 為 null；pending 帳號回傳 auth 但個人／家庭狀態皆為空；
 * 已開通帳號若尚未建立／加入家庭，favorites 正常回傳，menuCard／fridge 回傳空值。
 */
export async function buildBootstrapPayload(env: Env, auth: AuthContext | null) {
  const activeAuth = auth && auth.user.status === 'active' ? auth : null;
  const [authPayload, menuCard, fridge, favorites] = await Promise.all([
    queryAuthPayload(env, auth),
    queryShoppingState(env, activeAuth),
    queryFridgeUserState(env, activeAuth),
    queryUserFavorites(env, activeAuth),
  ]);

  if (!authPayload.authenticated) {
    return {
      auth: null,
      meta: {
        hasUsers: authPayload.hasUsers,
        registrationEnabled: authPayload.registrationEnabled,
        googleEnabled: authPayload.googleEnabled,
      },
      menuCard,
      fridge,
      favorites,
    };
  }

  return {
    auth: authPayload,
    meta: {
      hasUsers: true,
      registrationEnabled: authPayload.registrationEnabled,
      googleEnabled: authPayload.googleEnabled,
    },
    menuCard,
    fridge,
    favorites,
  };
}

export function registerBootstrapRoutes(router: Router): void {
  router.get('/api/bootstrap', async ({ request, env, auth }) => {
    const payload = await buildBootstrapPayload(env, auth);
    const headers: Record<string, string> = { 'cache-control': 'no-store' };
    if (auth && auth.user.status === 'disabled') {
      headers['set-cookie'] = clearSessionCookieHeader(request);
    }
    return json(payload, 200, headers);
  });
}
