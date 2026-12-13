import { json, type Router } from '../lib/router.ts';
import type { AuthContext, Env } from '../types.ts';
import { queryAuthPayload } from './auth.ts';
import { queryFridgeUserState } from './fridge.ts';
import { queryUserFavorites } from './recipes.ts';
import { queryShoppingState } from './shopping.ts';

/**
 * 單趟啟動資料：重用既有各 API 查詢函式，一次打包回傳 { auth, menuCard, fridge, favorites }。
 * 未登入時 auth 為 null，其餘回傳合理空值；已登入時一次帶回完整登入者、家庭成員、菜單卡、冰箱與收藏。
 */
export async function buildBootstrapPayload(env: Env, auth: AuthContext | null) {
  const [authPayload, menuCard, fridge, favorites] = await Promise.all([
    queryAuthPayload(env, auth),
    queryShoppingState(env, auth),
    queryFridgeUserState(env, auth),
    queryUserFavorites(env, auth),
  ]);

  if (!authPayload.authenticated) {
    return {
      auth: null,
      meta: {
        hasUsers: authPayload.hasUsers,
        requireRegistrationCode: authPayload.requireRegistrationCode,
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
      requireRegistrationCode: Boolean(env.REGISTRATION_CODE),
    },
    menuCard,
    fridge,
    favorites,
  };
}

export function registerBootstrapRoutes(router: Router): void {
  router.get('/api/bootstrap', async ({ env, auth }) => {
    const payload = await buildBootstrapPayload(env, auth);
    return json(payload, 200, { 'cache-control': 'no-store' });
  });
}
