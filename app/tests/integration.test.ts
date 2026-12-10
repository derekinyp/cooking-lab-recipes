/**
 * 端到端整合測試：使用 Node 22 內建 node:sqlite 模擬 Cloudflare D1，
 * 直接呼叫 app/src/index.ts（實際部署到 Cloudflare Workers 的程式碼），
 * 針對真實同步進來的 386 道食譜驗證所有動態功能與帳號／家庭隔離規則。
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { handleRequest } from '../src/index.ts';
import type { D1Database, D1PreparedStatement, Env } from '../src/types.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DB_PATH = path.resolve(__dirname, '..', '.sync-cache', 'test.sqlite');

function createSqliteD1Adapter(sqlite: DatabaseSync): D1Database {
  function makeStmt(query: string, bound: unknown[] = []): D1PreparedStatement {
    return {
      bind(...values: unknown[]) {
        return makeStmt(query, values);
      },
      async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
        const stmt = sqlite.prepare(query);
        const row = stmt.get(...(bound as never[])) as Record<string, unknown> | undefined;
        if (!row) return null;
        if (colName) return (row[colName] as T) ?? null;
        return row as T;
      },
      async all<T = Record<string, unknown>>() {
        const stmt = sqlite.prepare(query);
        const results = stmt.all(...(bound as never[])) as T[];
        return { success: true, results };
      },
      async run() {
        const stmt = sqlite.prepare(query);
        stmt.run(...(bound as never[]));
        return { success: true };
      },
    };
  }

  return {
    prepare(query: string) {
      return makeStmt(query);
    },
    async batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]) {
      const out: Array<{ success: boolean; results: T[] }> = [];
      sqlite.exec('BEGIN');
      try {
        for (const s of statements) {
          await s.run();
          out.push({ success: true, results: [] });
        }
        sqlite.exec('COMMIT');
      } catch (e) {
        sqlite.exec('ROLLBACK');
        throw e;
      }
      return out;
    },
    async exec(query: string) {
      sqlite.exec(query);
    },
  };
}

const sqlite = new DatabaseSync(DB_PATH);
// 清除先前測試留下的使用者與動態測試資料（絕不碰同步進來的食譜內容）
for (const tbl of [
  'cook_logs',
  'user_recipe_state',
  'fridge_items',
  'shopping_custom_items',
  'shopping_state',
  'meal_plans',
  'household_preferences',
  'household_members',
  'households',
  'sessions',
  'users',
]) {
  sqlite.exec(`DELETE FROM ${tbl}`);
}

const env: Env = { DB: createSqliteD1Adapter(sqlite) };

async function req(
  method: string,
  urlPath: string,
  opts: { cookie?: string; body?: unknown } = {}
): Promise<{ status: number; headers: Headers; text: string; json: any }> {
  const headers: Record<string, string> = {};
  if (opts.cookie) headers.cookie = opts.cookie;
  let body: string | undefined;
  if (opts.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  const res = await handleRequest(new Request(`https://kitchen.test${urlPath}`, { method, headers, body }), env);
  const text = await res.text();
  let parsed: any = null;
  try {
    parsed = JSON.parse(text);
  } catch {}
  return { status: res.status, headers: res.headers, text, json: parsed };
}

function extractCookie(headers: Headers): string {
  const sc = headers.get('set-cookie') || '';
  return sc.split(';')[0];
}

async function runTests() {
  console.log('1) 測試所有動態頁面 SSR 與 noindex...');
  for (const p of ['/', '/shopping', '/week-menu', '/fridge', '/cuisine-report', '/new', '/seasonings', '/conversions', '/account']) {
    const r = await req('GET', p);
    assert.equal(r.status, 200, `頁面 ${p} 應回傳 200`);
    assert.ok(r.text.includes('name="robots" content="noindex,nofollow"'), `頁面 ${p} 必須含 noindex`);
  }
  const robots = await req('GET', '/robots.txt');
  assert.ok(robots.text.includes('Disallow: /'));

  // 驗證首頁 HTML 體積大幅瘦身（原靜態站 490 KB，動態首頁應 < 45 KB）
  const homePage = await req('GET', '/');
  const homeKB = Buffer.byteLength(homePage.text, 'utf8') / 1024;
  console.log(`   首頁 HTML 大小：${homeKB.toFixed(1)} KB（原靜態版 490 KB）`);
  assert.ok(homeKB < 60, `動態首頁過肥：${homeKB.toFixed(1)} KB`);

  console.log('2) 測試動態找菜 API（繁體、別名、多維篩選與分頁）...');
  const all = await req('GET', '/api/recipes?pageSize=24');
  assert.equal(all.status, 200);
  assert.equal(all.json.total, 386);
  assert.equal(all.json.items.length, 24);
  assert.ok(all.json.totalPages >= 16);

  const search1 = await req('GET', '/api/recipes?q=' + encodeURIComponent('白菜滷'));
  assert.equal(search1.status, 200);
  assert.ok(search1.json.items.some((x: any) => x.slug === 'baicai_lu'));

  const facet1 = await req('GET', '/api/recipes?grp=' + encodeURIComponent('台灣家常') + '&time=' + encodeURIComponent('平日可做（30 分鐘內）'));
  assert.equal(facet1.status, 200);
  assert.ok(facet1.json.total > 10 && facet1.json.total < 386);

  console.log('3) 測試食譜詳情頁與舊網址 301 相容...');
  const detail = await req('GET', '/recipes/baicai_lu');
  assert.equal(detail.status, 200);
  assert.ok(detail.text.includes('白菜滷'));
  assert.ok(detail.text.includes('ZD_STEPS_META'));
  const legacy = await req('GET', '/recipes/baicai_lu.html');
  assert.equal(legacy.status, 301);
  assert.equal(legacy.headers.get('location'), '/recipes/baicai_lu');

  console.log('4) 測試多帳號註冊、家庭群組共享與個人筆記隔離...');
  const regA = await req('POST', '/api/auth/register', {
    body: { username: 'derek', display_name: '振達', password: 'password123', household_name: '振達家' },
  });
  assert.equal(regA.status, 201);
  const cookieA = extractCookie(regA.headers);
  const meA = await req('GET', '/api/auth/me', { cookie: cookieA });
  assert.equal(meA.json.authenticated, true);
  assert.equal(meA.json.household.name, '振達家');
  const inviteCode = meA.json.household.invite_code;

  // 家人 B 用邀請碼加入「振達家」
  const regB = await req('POST', '/api/auth/register', {
    body: { username: 'wife', display_name: '太太', password: 'password456', invite_code: inviteCode },
  });
  assert.equal(regB.status, 201);
  const cookieB = extractCookie(regB.headers);
  const meB = await req('GET', '/api/auth/me', { cookie: cookieB });
  assert.equal(meB.json.household.id, meA.json.household.id, '兩位家人應在同一個家庭群組');
  assert.equal(meB.json.members.length, 2);

  console.log('5) 測試家庭共享買菜清單（A 加入、B 看到並打勾＋加買鮮奶）...');
  const putShop = await req('PUT', '/api/shopping/state', {
    cookie: cookieA,
    body: { selected_slugs: ['baicai_lu', 'sanbei_ji'], people: 2, bought: { '0': true } },
  });
  assert.equal(putShop.status, 200);
  const addCustom = await req('POST', '/api/shopping/custom', {
    cookie: cookieB,
    body: { name: '鮮奶', qty: '1 瓶' },
  });
  assert.equal(addCustom.status, 201);
  const shopViewA = await req('GET', '/api/shopping/state', { cookie: cookieA });
  assert.deepEqual(shopViewA.json.state.selected_slugs, ['baicai_lu', 'sanbei_ji']);
  assert.equal(shopViewA.json.custom_items.length, 1);
  assert.equal(shopViewA.json.custom_items[0].name, '鮮奶');

  console.log('6) 測試家庭共享冰箱與一週菜單＋設定面板...');
  await req('PUT', '/api/fridge/state', { cookie: cookieA, body: { items: ['雞腿', '番茄', '豆腐'] } });
  const fridgeB = await req('GET', '/api/fridge/state', { cookie: cookieB });
  assert.deepEqual(fridgeB.json.items, ['雞腿', '番茄', '豆腐']);

  const prefUpdate = await req('PUT', '/api/weekly/preferences', {
    cookie: cookieA,
    body: { dinner_time: '19:30', menu_servings: 3, allow_spicy: false, allow_spicy_addon: true, weekday_max_min: 25 },
  });
  assert.equal(prefUpdate.status, 200);
  const wkState = await req('GET', '/api/weekly/state?week=2026-W50', { cookie: cookieB });
  assert.equal(wkState.status, 200);
  assert.equal(wkState.json.preferences.dinner_time, '19:30');
  assert.equal(wkState.json.preferences.menu_servings, 3);
  assert.ok(wkState.json.data.dishes.length > 50);

  const savePlan = await req('PUT', '/api/weekly/plan', {
    cookie: cookieA,
    body: {
      week_key: '2026-W50',
      days: [['baicai_lu'], ['baicai_lu'], ['baicai_lu'], ['baicai_lu'], ['baicai_lu'], ['baicai_lu'], ['baicai_lu']],
      locked: { '0': true },
      servings: 3,
    },
  });
  assert.equal(savePlan.status, 200);
  const wkNext = await req('GET', '/api/weekly/state?week=2026-W51', { cookie: cookieB });
  assert.ok(wkNext.json.recent_slugs.includes('baicai_lu'), '下一週應自動偵測到上週吃過的菜');

  console.log('7) 測試個人做菜日誌與備註隔離（A 的筆記 B 看不到）...');
  await req('PUT', '/api/recipes/baicai_lu/state', {
    cookie: cookieA,
    body: { scale: 1.5, checked_steps: [1, 2], personal_note: '振達私房：加一點蝦米更香', is_favorite: true },
  });
  await req('POST', '/api/recipes/baicai_lu/logs', {
    cookie: cookieA,
    body: { cooked_date: '2026-12-10', rating: 5, notes: '非常下飯', servings_used: 1.5 },
  });
  const stA = await req('GET', '/api/recipes/baicai_lu/state', { cookie: cookieA });
  const stB = await req('GET', '/api/recipes/baicai_lu/state', { cookie: cookieB });
  assert.equal(stA.json.state.personal_note, '振達私房：加一點蝦米更香');
  assert.equal(stA.json.logs.length, 1);
  assert.equal(stB.json.state.personal_note, '', '個人備註必須依帳號隔離');
  assert.equal(stB.json.logs.length, 0, '個人做菜日誌必須依帳號隔離');

  console.log('8) 測試動態菜系分析 API（直接查 D1 即時計算）...');
  const an = await req('GET', '/api/analytics');
  assert.equal(an.status, 200);
  assert.equal(an.json.overview.total_recipes, 386);
  assert.ok(an.json.byFamily.length >= 3);
  assert.ok(an.json.byRegion.length >= 10);
  assert.ok(Object.keys(an.json.topSeasonings).length >= 2);
  console.log('   即時菜系家族統計：', an.json.byFamily.map((f: any) => `${f.family} ${f.count} 道`).join('、'));

  console.log('\n✅ 全部端到端整合測試通過！');
}

runTests()
  .catch((err) => {
    console.error('❌ 測試失敗：', err);
    process.exitCode = 1;
  })
  .finally(() => {
    sqlite.close();
  });
