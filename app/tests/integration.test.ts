/**
 * 端到端整合測試：使用 Node 22 內建 node:sqlite 模擬 Cloudflare D1，
 * 直接呼叫 app/src/index.ts（實際部署到 Cloudflare Workers 的程式碼），
 * 針對真實同步進來的 465 道食譜驗證所有動態功能與帳號／家庭隔離規則。
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import vm from 'node:vm';
import { handleRequest } from '../src/index.ts';
import { NAV_ITEMS } from '../src/lib/layout.ts';
import { EXPLORE_PAGES, renderExplorePage } from '../scripts/explore-pages.ts';
import { dishPeopleFromPlan, normalizeDayMeta } from '../src/routes/weekly.ts';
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
  'meal_plan_days',
  'shopping_state_ext',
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
  for (const p of ['/', '/shopping', '/week-menu', '/fridge', '/analytics', '/seasonings', '/conversions', '/account']) {
    const r = await req('GET', p);
    assert.equal(r.status, 200, `頁面 ${p} 應回傳 200`);
    assert.ok(r.text.includes('name="robots" content="noindex,nofollow"'), `頁面 ${p} 必須含 noindex`);
  }
  // /explore/ 菜系研究三頁：靜態檔（Cloudflare 靜態資源直接送出，不經 Worker、不碰 D1）
  {
    const exploreDir = path.resolve(__dirname, '..', 'public', 'explore');
    for (const pg of EXPLORE_PAGES) {
      const onDisk = fs.readFileSync(path.join(exploreDir, pg.file), 'utf8');
      assert.equal(onDisk, renderExplorePage(pg), pg.file + ' 與 scripts/explore-pages.ts 產生的內容不一致，請重跑產生器');
      assert.ok(onDisk.includes('name="robots" content="noindex,nofollow"'), pg.file + ' 必須含 noindex');
      assert.ok(onDisk.includes('/assets/zd-1.2.1/fonts/fonts.css'), pg.file + ' 字型要沿用網站字型');
      for (const n of NAV_ITEMS) assert.ok(onDisk.includes('href="' + n.href + '"') && onDisk.includes('>' + n.label + '<'), pg.file + ' 頂欄缺 ' + n.label);
      assert.equal((onDisk.match(/aria-current="page"/g) || []).length, 1, pg.file + ' 頂欄只能有一個目前頁');
    }
    assert.ok(NAV_ITEMS.some((n) => n.href === '/explore/' && n.label === '菜系分析'), '頂欄「菜系分析」要指向 /explore/');
    assert.ok(!NAV_ITEMS.some((n) => n.href.includes('cuisine-report')));
    const css = fs.readFileSync(path.join(exploreDir, 'css', 'atlas-theme.css'), 'utf8');
    assert.ok(!css.includes('@font-face'), 'explore CSS 不可另帶字型（沿用 /assets/zd-1.2.1/fonts/）');
    // 所有靜態資料與 SVG 都要在；JS 內寫的 /explore/ 路徑都要對得到檔案；食譜連結的 slug 都要在資料庫
    for (const f of fs.readdirSync(path.join(exploreDir, 'js'))) {
      const code = fs.readFileSync(path.join(exploreDir, 'js', f), 'utf8');
      for (const m of code.matchAll(/'(\/explore\/(?:data|assets)\/[\w.-]+)'/g)) assert.ok(fs.existsSync(path.join(exploreDir, '..', m[1])), f + ' 引用不存在的檔案 ' + m[1]);
    }
    const dbSlugs = new Set((sqlite.prepare('SELECT slug FROM recipes').all() as Array<{ slug: string }>).map((r) => r.slug));
    const linked = new Set<string>();
    const collect = (o: any) => {
      if (Array.isArray(o)) o.forEach(collect);
      else if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) { if ((k === 'slug' || k === 's') && typeof v === 'string') linked.add(v); else if (k === 'names' && v && typeof v === 'object' && !Array.isArray(v)) Object.keys(v as object).forEach((x) => linked.add(x)); else collect(v); }
    };
    for (const f of ['cn8', 'west20', 'overview-recipes']) collect(JSON.parse(fs.readFileSync(path.join(exploreDir, 'data', f + '.json'), 'utf8')));
    const missing = [...linked].filter((s) => /^[a-z0-9_]+$/.test(s) && !dbSlugs.has(s));
    assert.equal(missing.length, 0, '菜系研究連到不存在的食譜：' + missing.slice(0, 5).join(','));
    console.log('   /explore/ 靜態三頁、頂欄、字型、資料檔與 ' + linked.size + ' 個食譜代號檢查通過');
  }
  // 「最新食譜」已移除：舊網址轉回首頁、導覽列不再出現
  for (const p of ['/new', '/new.html']) {
    const r = await req('GET', p);
    assert.equal(r.status, 301, p + ' 應轉回首頁');
    assert.equal(r.headers.get('location'), '/');
  }
  for (const p of ['/', '/week-menu', '/recipes/baicai_lu']) {
    const r = await req('GET', p);
    assert.ok(!/href="\/new(\.html)?"/.test(r.text), p + ' 不應再有 /new 連結');
    assert.ok(!r.text.includes('最新食譜'), p + ' 不應再出現「最新食譜」');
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
  assert.equal(all.json.total, 465);
  assert.equal(all.json.items.length, 24);
  assert.ok(all.json.totalPages >= 16);

  const search1 = await req('GET', '/api/recipes?q=' + encodeURIComponent('白菜滷'));
  assert.equal(search1.status, 200);
  assert.ok(search1.json.items.some((x: any) => x.slug === 'baicai_lu'));

  const facet1 = await req('GET', '/api/recipes?grp=' + encodeURIComponent('台灣家常') + '&time=' + encodeURIComponent('平日可做（30 分鐘內）'));
  assert.equal(facet1.status, 200);
  assert.ok(facet1.json.total > 10 && facet1.json.total < 465);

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
  assert.equal(an.json.overview.total_recipes, 465);
  assert.ok(an.json.byFamily.length >= 3);
  assert.ok(an.json.byRegion.length >= 10);
  assert.ok(Object.keys(an.json.topSeasonings).length >= 2);
  console.log('   即時菜系家族統計：', an.json.byFamily.map((f: any) => `${f.family} ${f.count} 道`).join('、'));

  console.log('9) 測試菜系分析快照 API（同步時重算、Worker 只讀）...');
  const snap = await req('GET', '/api/analytics/snapshot');
  assert.equal(snap.status, 200);
  const S = snap.json;
  for (const k of ['overview', 'groups', 'cnwest', 'heatmap', 'profiles', 'f14', 'f13', 'dishes']) {
    assert.ok(S[k], '快照缺少 ' + k);
  }
  const pubCount = (sqlite.prepare('SELECT COUNT(*) AS n FROM recipes WHERE is_published = 1 AND is_dish = 1').get() as { n: number }).n;
  assert.equal(S.overview.total, pubCount, '快照總道數要等於資料庫上架道數');
  assert.equal(Object.keys(S.dishes).length, pubCount);
  assert.ok(S.overview.findings.length >= 5, '結論至少 5 條');
  assert.ok(!JSON.stringify(S).match(/NaN|undefined|Infinity/), '快照不能有 NaN／undefined');
  // 12 菜系剖面
  const twelve = ['川菜', '魯菜', '粵菜', '蘇菜', '浙菜', '閩菜', '湘菜', '徽菜', '台灣家常', '義大利', '法國', '美洲'];
  assert.deepEqual(Object.keys(S.profiles), twelve);
  for (const k of twelve) {
    const p = S.profiles[k];
    assert.ok(p.n > 0 && p.reps.length > 0 && p.all.length === p.n, k + ' 剖面要有代表菜');
    assert.equal(S.groups.stats[k].n, p.n);
  }
  // 八大熱力圖：8×8、對稱、分數 0–100
  assert.equal(S.heatmap.cells.length, 64);
  const hm: Record<string, number> = {};
  for (const c of S.heatmap.cells) {
    assert.ok(c.score >= 0 && c.score <= 100);
    hm[c.a + '|' + c.b] = c.score;
  }
  for (const c of S.heatmap.cells) assert.equal(hm[c.b + '|' + c.a], c.score, '相似度要對稱');
  // F14：兩種模式，累計數遞增、每步新增＝累計差、解鎖食譜數＝新增數
  for (const key of ['with', 'no']) {
    const v = S.f14.variants[key];
    assert.ok(v.steps.length > 5);
    for (let i = 1; i < v.steps.length; i++) {
      assert.equal(v.steps[i].cum - v.steps[i - 1].cum, v.steps[i].new);
      assert.equal(v.steps[i].slugs.length, v.steps[i].new);
    }
    assert.ok(v.knee_step > 0 && v.knee_cum === v.steps[v.knee_step].cum);
  }
  assert.ok(S.f14.variants.no.start_cum >= S.f14.variants.with.start_cum, '家裡本來就有蔥薑蒜辣椒時，起點能做的菜不會比較少');
  // F13：每一群至少 4 道、矩陣加總＝總道數
  assert.ok(S.f13.groups.length > 0 && S.f13.groups.every((g: any) => g.size >= 4 && g.slugs.length === g.size));
  assert.equal(S.f13.matrix.reduce((a: number, m: any) => a + m.count, 0), pubCount);
  // 快照裡出現的每一道菜都要在資料庫裡（點了才不會 404）
  const allSlugs = new Set((sqlite.prepare('SELECT slug FROM recipes').all() as Array<{ slug: string }>).map((r) => r.slug));
  const refd = new Set<string>();
  const walk = (o: any) => {
    if (Array.isArray(o)) o.forEach(walk);
    else if (o && typeof o === 'object') {
      for (const [k, v] of Object.entries(o)) {
        if ((k === 'slugs' || k === 'reps' || k === 'all' || k === 'dishes_a' || k === 'dishes_b' || k === 'common_slugs') && Array.isArray(v)) v.forEach((s) => refd.add(String(s)));
        else if ((k === 'a' || k === 'b') && typeof v === 'string' && allSlugs.has(v)) refd.add(v);
        else walk(v);
      }
    }
  };
  walk({ ...S, dishes: null });
  for (const s of refd) assert.ok(allSlugs.has(s), '快照引用了不存在的食譜：' + s);
  const only = await req('GET', '/api/analytics/snapshot?keys=overview,f14');
  assert.deepEqual(Object.keys(only.json).sort(), ['f14', 'meta', 'overview']);
  {
    const page = await req('GET', '/analytics');
    assert.equal(page.status, 200);
    assert.ok(page.text.includes('id="ax-app"') && page.text.includes('/app/analytics-app.js'));
  }
  // 舊網址 /cuisine-report 改導向靜態模組 /explore/（菜系研究三頁）
  for (const old of ['/cuisine-report', '/cuisine-report.html']) {
    const rd = await req('GET', old);
    assert.equal(rd.status, 301, old + ' 應導向 /explore/');
    assert.equal(rd.headers.get('location'), '/explore/');
  }
  console.log('   快照：' + S.overview.total + ' 道、' + S.f13.groups.length + ' 個相近群組、引用食譜 ' + refd.size + ' 道全部存在');

  console.log('10) 測試 v2：一週菜單單日留空／加菜／單日人數、買菜清單比對冰箱、採買回補、食譜頁插隊...');
  // migration 0003 可重跑
  const mig3 = fs.readFileSync(path.resolve(__dirname, '..', 'migrations', '0003_weekly_day_flex.sql'), 'utf8');
  sqlite.exec(mig3);
  sqlite.exec(mig3);
  // 單日設定整理
  const nm = normalizeDayMeta([{ off: 1 }, { people: '4' }, { people: 99, extra: ['ok_slug', 'BAD SLUG', 'ok_slug'] }]);
  assert.equal(nm.length, 7);
  assert.deepEqual(nm[0], { off: true, people: null, extra: [] });
  assert.equal(nm[1].people, 4);
  assert.equal(nm[2].people, 20, '人數上限 20');
  assert.deepEqual(nm[2].extra, ['ok_slug'], '加菜去重、擋掉不合法代號');
  // 每道菜人數：留空的日子不算、各天人數加總
  const dp = dishPeopleFromPlan(
    [['a', 'b'], ['c'], ['a'], [], [], ['d'], []],
    normalizeDayMeta([{}, { off: true }, { people: 6, extra: ['e'] }, {}, {}, { people: 4 }, {}]),
    2
  );
  assert.deepEqual(dp, { a: 8, b: 2, e: 6, d: 4 });

  const W2 = '2026-W52';
  const v2plan = await req('PUT', '/api/weekly/plan', {
    cookie: cookieA,
    body: {
      week_key: W2,
      days: [['sanbei_ji', 'baicai_lu'], ['caipu_dan'], [], ['ganbian_sijidou'], [], ['yanduxian'], []],
      locked: {},
      servings: 2,
      day_meta: [{ extra: ['mapo_doufu'] }, { off: true }, {}, {}, {}, { people: 6 }, {}],
    },
  });
  assert.equal(v2plan.status, 200);
  const again = await req('PUT', '/api/weekly/plan', {
    cookie: cookieA,
    body: {
      week_key: W2,
      days: [['sanbei_ji', 'baicai_lu'], ['caipu_dan'], [], ['ganbian_sijidou'], [], ['yanduxian'], []],
      locked: {},
      servings: 2,
      day_meta: [{ extra: ['mapo_doufu'] }, { off: true }, {}, {}, {}, { people: 6 }, {}],
    },
  });
  assert.equal(again.status, 200);
  const nRows = (sqlite.prepare('SELECT COUNT(*) AS n FROM meal_plan_days WHERE week_key = ?').get(W2) as { n: number }).n;
  assert.equal(nRows, 3, '只存非預設的日子，重存不會重複');
  const v2view = await req('GET', '/api/weekly/state?week=' + W2, { cookie: cookieB });
  const meta = v2view.json.plan.day_meta;
  assert.deepEqual(meta[0].extra, ['mapo_doufu'], '家人看得到加的菜');
  assert.equal(meta[1].off, true, '留空的日子要保存');
  assert.equal(meta[5].people, 6, '單日人數要保存');
  assert.equal(meta[2].people, null);
  const poolHasMapo = v2view.json.data.dishes.some((d: any) => d.s === 'mapo_doufu');
  if (!poolHasMapo) assert.ok(v2view.json.extra_dishes.some((d: any) => d.s === 'mapo_doufu'), '不在菜池的加菜要另外附資料');

  // 排進本週某一天（食譜頁）：加在留空的日子會改回要煮；重複加不會多一道
  const ins = await req('POST', '/api/weekly/add-dish', { cookie: cookieB, body: { slug: 'tomato_egg_xx_not_exist', day: 1, week_key: W2 } });
  assert.equal(ins.status, 404);
  const ins1 = await req('POST', '/api/weekly/add-dish', { cookie: cookieB, body: { slug: 'caipu_dan', day: 1, week_key: W2 } });
  assert.equal(ins1.status, 200);
  assert.equal(ins1.json.already, true, '那天已經排了');
  assert.equal(ins1.json.was_off, true);
  const ins2 = await req('POST', '/api/weekly/add-dish', { cookie: cookieB, body: { slug: 'sanbei_ji', day: 6, week_key: W2 } });
  assert.equal(ins2.json.already, false);
  const afterIns = await req('GET', '/api/weekly/state?week=' + W2, { cookie: cookieA });
  assert.equal(afterIns.json.plan.day_meta[1].off, false, '插隊後那天改回要煮');
  assert.deepEqual(afterIns.json.plan.day_meta[6].extra, ['sanbei_ji']);
  assert.deepEqual(afterIns.json.plan.days[0], ['sanbei_ji', 'baicai_lu'], '原本排的菜不動');
  assert.equal((await req('POST', '/api/weekly/add-dish', { body: { slug: 'sanbei_ji', day: 0 } })).status, 401);
  const freshWeek = await req('POST', '/api/weekly/add-dish', { cookie: cookieA, body: { slug: 'baicai_lu', day: 3, week_key: '2027-W02' } });
  assert.equal(freshWeek.status, 200);
  const fw = await req('GET', '/api/weekly/state?week=2027-W02', { cookie: cookieA });
  assert.ok(fw.json.plan.days.every((l: string[]) => l.length === 0), '沒排過的週只先記下加的菜');
  assert.deepEqual(fw.json.plan.day_meta[3].extra, ['baicai_lu']);
  const look = await req('GET', '/api/weekly/dishes?slugs=mapo_doufu,baicai_lu');
  assert.equal(look.json.dishes.length, 2);

  // 送進買菜清單：各道人數＋比對冰箱先不買的材料
  const push = await req('POST', '/api/weekly/push-shopping', {
    cookie: cookieA,
    body: {
      slugs: ['sanbei_ji', 'yanduxian'],
      dish_people: { sanbei_ji: 2, yanduxian: 6, not_selected: 3 },
      people: 2,
      merge: false,
      skip: ['ing/egg'],
      staples_on: { 'ing/soy_sauce': true },
    },
  });
  assert.equal(push.status, 200);
  const shop2 = await req('GET', '/api/shopping/state', { cookie: cookieB });
  assert.deepEqual(shop2.json.state.selected_slugs, ['sanbei_ji', 'yanduxian']);
  assert.deepEqual(shop2.json.state.dish_people, { sanbei_ji: 2, yanduxian: 6 });
  assert.deepEqual(shop2.json.state.skip, { 'ing/egg': true });
  assert.equal(shop2.json.state.staples_on['ing/soy_sauce'], true);
  assert.deepEqual(shop2.json.state.bought, {}, '取代清單時已買勾選歸零');
  // 食譜頁「加入買菜清單」（合併）不會改掉人數設定
  await req('POST', '/api/weekly/push-shopping', { cookie: cookieA, body: { slugs: ['baicai_lu'], merge: true } });
  const shop3 = await req('GET', '/api/shopping/state', { cookie: cookieA });
  assert.deepEqual(shop3.json.state.selected_slugs, ['sanbei_ji', 'yanduxian', 'baicai_lu']);
  assert.deepEqual(shop3.json.state.dish_people, { sanbei_ji: 2, yanduxian: 6 });
  assert.equal(shop3.json.state.people, 2);
  // 清單頁移除一道菜：那道菜的人數一起清掉
  const put3 = await req('PUT', '/api/shopping/state', { cookie: cookieA, body: { selected_slugs: ['yanduxian', 'baicai_lu'] } });
  assert.deepEqual(put3.json.state.dish_people, { yanduxian: 6 });
  assert.deepEqual(put3.json.state.skip, { 'ing/egg': true });

  // 每道菜各自人數的換算＝單獨用那個人數換算
  const ctx: any = { window: {} };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.resolve(__dirname, '..', 'public', 'app', 'common.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(path.resolve(__dirname, '..', 'public', 'assets', 'shopping.js'), 'utf8'), ctx);
  const Z = ctx.ZDShop, ZA = ctx.ZDApp;
  assert.ok(Z && ZA && ZA.shopMerge, '買菜清單規則載入');
  const smeta = (await req('GET', '/api/shopping/meta')).json;
  const sd = (await req('GET', '/api/shopping/dishes?slugs=yanduxian,sanbei_ji')).json.dishes;
  const amounts = (data: any, res: any) =>
    res.groups.flatMap((g: any) => g.items.map((r: any) => r.name + '=' + Z.amountText(data, r))).sort().join('|');
  for (const [slug, n] of [['yanduxian', 6], ['yanduxian', 4], ['sanbei_ji', 3]] as Array<[string, number]>) {
    const one = sd.filter((d: any) => d.s === slug);
    const d1 = Object.assign({}, smeta, { dishes: one });
    const want = amounts(d1, Z.merge(d1, [slug], {}, n));
    const got = ZA.shopMerge(Z, smeta, one, [slug], {}, 0, { [slug]: n });
    assert.equal(amounts(got.data, got.res), want, slug + ' ' + n + ' 人份換算要一致');
  }
  // 兩道菜不同人數＝各自換算後再合併：醃篤鮮 6 人＋三杯雞照原食譜
  const mix = ZA.shopMerge(Z, smeta, sd, ['yanduxian', 'sanbei_ji'], {}, 0, { yanduxian: 6 });
  const bamboo = mix.res.groups.flatMap((g: any) => g.items).find((r: any) => r.dishes.includes('醃篤鮮') && !r.dishes.includes('三杯雞'));
  const ydOnly = sd.find((d: any) => d.s === 'yanduxian');
  const ln = ydOnly.l.find((x: any) => x[0] === bamboo.ci);
  if (ln && ln[1] && ydOnly.sv) assert.ok(Math.abs(bamboo.total - (ln[1] * 6) / ydOnly.sv) < 1e-6, '醃篤鮮材料要乘 6/' + ydOnly.sv);

  // 冰箱：採買回補、做完回扣、食譜頁查冰箱
  const fd = JSON.parse((sqlite.prepare("SELECT json FROM app_blobs WHERE key = 'fridge_data'").get() as { json: string }).json);
  await req('PUT', '/api/fridge/state', { cookie: cookieA, body: { items: ['雞肉'] } });
  const tomatoEntry = fd.entries.find((e: any) => e.n === '番茄');
  assert.ok(tomatoEntry, '冰箱食材要有番茄');
  const tomatoKey = tomatoEntry.cv[0];   // 冰箱選項涵蓋的就是食材代號（ing/xxx）
  const rs = await req('POST', '/api/fridge/restock', { cookie: cookieB, body: { keys: [tomatoKey, 'ing/chicken_thigh_not_real', tomatoKey] } });
  assert.equal(rs.status, 200);
  assert.deepEqual(rs.json.items.slice(0, 1), ['雞肉']);
  assert.equal(rs.json.added.length, 1, '同一樣只加一次、對不到的略過');
  const rs2 = await req('POST', '/api/fridge/restock', { cookie: cookieB, body: { keys: [tomatoKey] } });
  assert.equal(rs2.json.added.length, 0, '已經在冰箱的不重複加');
  const forRecipe = await req('GET', '/api/fridge/for-recipe/sanbei_ji', { cookie: cookieA });
  assert.deepEqual(forRecipe.json.items, ['雞肉'], '三杯雞用到冰箱裡的雞肉');
  const rm = await req('POST', '/api/fridge/remove', { cookie: cookieA, body: { items: ['雞肉'] } });
  assert.deepEqual(rm.json.removed, ['雞肉']);
  assert.ok(!rm.json.items.includes('雞肉') && rm.json.items.length === 1);
  assert.equal((await req('POST', '/api/fridge/restock', { body: { keys: [tomatoKey] } })).status, 401);
  // 頁面上的新按鈕
  const wkPage = await req('GET', '/week-menu', { cookie: cookieA });
  for (const id of ['wk-cmp-open', 'wk-push-shop', 'wk-use-fridge', 'wk-picker', 'wk-cmp-ok']) assert.ok(wkPage.text.includes('id="' + id + '"'), '一週菜單頁缺 ' + id);
  const recPage = await req('GET', '/recipes/sanbei_ji', { cookie: cookieA });
  for (const id of ['btn-add-week', 'add-week-day', 'log-fridge-used']) assert.ok(recPage.text.includes('id="' + id + '"'), '食譜頁缺 ' + id);
  const shPage = await req('GET', '/shopping', { cookie: cookieA });
  for (const id of ['sl-skipbox', 'sl-restock-btn']) assert.ok(shPage.text.includes('id="' + id + '"'), '買菜清單頁缺 ' + id);

  console.log('11) 測試 Taxonomy v2 六軸篩選、變化形直達搜尋與分析零失真隔離...');
  // 獨立的鴨鵝與羊肉大類、消滅無故「其他」、真實菜系（麻婆豆腐回歸川菜、醃篤鮮回歸中式地方菜/上海本幫菜）
  const duckRes = await req('GET', '/api/recipes?ing=鴨鵝&pageSize=60');
  assert.equal(duckRes.status, 200);
  assert.ok(duckRes.json.total >= 12, `鴨鵝獨立大類應至少 12 道，實得 ${duckRes.json.total}`);
  const lambRes = await req('GET', '/api/recipes?ing=羊肉&pageSize=60');
  assert.ok(lambRes.json.total >= 5, `羊肉獨立大類應至少 5 道，實得 ${lambRes.json.total}`);
  const chuanRes = await req('GET', '/api/recipes?grp=中華八大菜系/川菜&pageSize=60');
  assert.ok(chuanRes.json.items.some((x: any) => x.slug === 'mapo_doufu'), '麻婆豆腐應回歸川菜');
  assert.ok(chuanRes.json.items.some((x: any) => x.slug === 'gongbao_jiding'), '宮保雞丁應回歸川菜');
  const localRes = await req('GET', '/api/recipes?grp=中式地方菜/上海本幫菜&pageSize=60');
  assert.ok(localRes.json.items.some((x: any) => x.slug === 'yanduxian'), '醃篤鮮應歸屬中式地方菜/上海本幫菜');
  // 菜型與風味篩選 + 動手時間排序
  const soupRes = await req('GET', '/api/recipes?course=湯品&pageSize=60');
  assert.ok(soupRes.json.total >= 40, `湯品應至少 40 道，實得 ${soupRes.json.total}`);
  const flavorRes = await req('GET', '/api/recipes?flavor=紅燒醬香&sort=hands_asc&pageSize=24');
  assert.ok(flavorRes.json.total >= 20, `紅燒醬香風味應至少 20 道，實得 ${flavorRes.json.total}`);
  // 變化形搜尋直達代表菜（且不重複出現在分析中）
  for (const [varQ, parentSlug] of [['豆干肉絲', 'kejia_xiaochao'], ['菜脯雞湯', 'xianggu_jitang'], ['可樂雞翅', 'lu_jitui']]) {
    const vr = await req('GET', `/api/recipes?q=${encodeURIComponent(varQ)}`);
    assert.equal(vr.status, 200);
    const hit = vr.json.items.find((x: any) => x.slug === parentSlug);
    assert.ok(hit, `搜尋變化形「${varQ}」應找到代表菜 ${parentSlug}`);
    assert.ok(hit.why.includes('變化形'), `搜尋變化形「${varQ}」應標示變化形來源：${hit.why}`);
  }
  const rdVar = await req('GET', '/recipes/kele_jichi');
  assert.equal(rdVar.status, 301);
  assert.equal(rdVar.headers.get('location'), '/recipes/lu_jitui#also-h', '變化形舊網址應導向代表菜頁底 #also-h');
  // 確認菜系分析嚴格維持 465 道代表菜、零變化形重複計入，且做法「其他」為 0 道
  const snapRes = await req('GET', '/api/analytics/snapshot');
  assert.equal(snapRes.status, 200);
  assert.equal(snapRes.json.overview.total, 465, '分析總數嚴格維持 465 道代表菜');
  assert.equal(snapRes.json.overview.variants.merged, 117, '總覽標明 117 道歸併變化形不重複計入');
  const cnMainOther = (snapRes.json.groups.stats['中式全體'].main || []).find((x: any) => x.name === '其他');
  assert.equal(cnMainOther?.count ?? 0, 0, '中式全體主做法「其他」應降為 0 道');

  console.log('12) 測試「家常精選」標籤：篩選 API、首頁篩選晶片與卡片標示、食譜頁標籤...');
  const pickQ = encodeURIComponent('家常精選');
  const pickAll = await req('GET', '/api/recipes?collection=' + pickQ + '&pageSize=60');
  assert.equal(pickAll.status, 200);
  assert.equal(pickAll.json.total, 123, '家常精選應為 123 道，實得 ' + pickAll.json.total);
  const pickSlugs = new Set<string>();
  for (let pg = 1; pg <= pickAll.json.totalPages; pg++) {
    const rr = await req('GET', '/api/recipes?collection=' + pickQ + '&pageSize=60&page=' + pg);
    for (const it of rr.json.items) {
      assert.ok(it.collections.includes('家常精選'), it.slug + ' 的卡片資料應帶「家常精選」');
      pickSlugs.add(it.slug);
    }
  }
  assert.equal(pickSlugs.size, 123);
  for (const s of ['hong_shao_hua_shui', 'fu_ru_shao_rou', 'hua_chao_li_ji_rou_si', 'xia_ren_wei_mian', 'sanbei_ji']) {
    assert.ok(pickSlugs.has(s), '家常精選應包含 ' + s);
  }
  assert.ok(!pickSlugs.has('xue_dong_shao_bai'), '家常精選不應包含 xue_dong_shao_bai');
  // 與菜系、關鍵字連動（交集）
  const pickSh = await req('GET', '/api/recipes?collection=' + pickQ + '&grp=' + encodeURIComponent('中式地方菜/上海本幫菜') + '&pageSize=60');
  const shOnly = await req('GET', '/api/recipes?grp=' + encodeURIComponent('中式地方菜/上海本幫菜') + '&pageSize=60');
  assert.ok(pickSh.json.total > 0 && pickSh.json.total <= shOnly.json.total, '家常精選 ∩ 上海本幫菜應為上海本幫菜的子集');
  const twQ = encodeURIComponent('台灣家常');
  const pickTw = await req('GET', '/api/recipes?collection=' + pickQ + '&grp=' + twQ + '&pageSize=60');
  const twOnly = await req('GET', '/api/recipes?grp=' + twQ + '&pageSize=60');
  assert.ok(pickTw.json.total > 0 && pickTw.json.total < twOnly.json.total, '家常精選 ∩ 台灣家常應小於台灣家常全部（有 1 道不是家常精選）');
  assert.ok(pickTw.json.items.every((x: any) => x.collections.includes('家常精選')));
  // 西式／異國料理沒有家常精選：交集為 0
  const pickWest = await req('GET', '/api/recipes?collection=' + pickQ + '&grp=' + encodeURIComponent('西式／異國料理'));
  assert.equal(pickWest.status, 200);
  assert.equal(pickWest.json.total, 0, '家常精選 ∩ 西式／異國料理應為 0');
  assert.ok(pickSh.json.items.every((x: any) => x.collections.includes('家常精選')));
  assert.ok(pickSh.json.items.some((x: any) => x.slug === 'hong_shao_hua_shui'));
  assert.ok(!pickSh.json.items.some((x: any) => x.slug === 'xue_dong_shao_bai'));
  assert.equal(pickSh.json.facetCounts.col['家常精選'], pickSh.json.total, '計數應等於交集數量');
  const pickQ2 = await req('GET', '/api/recipes?collection=' + pickQ + '&q=' + encodeURIComponent('三杯'));
  assert.ok(pickQ2.json.items.some((x: any) => x.slug === 'sanbei_ji'));
  assert.ok(pickQ2.json.items.every((x: any) => x.collections.includes('家常精選')));
  // 未篩選時：計數 123、所有卡片都帶 collections 陣列
  assert.equal(all.json.facetCounts.col['家常精選'], 123);
  assert.ok(all.json.items.every((x: any) => Array.isArray(x.collections)));
  // 首頁：篩選晶片（含 123 道）、第一頁伺服器端卡片標示、前端程式支援網址還原
  const home2 = await req('GET', '/');
  assert.ok(/id="f-pick"[^>]*><input type="checkbox" name="col" value="家常精選"> <span class="fopt-t">家常精選<\/span><span class="fopt-n">123<\/span>/.test(home2.text), '首頁缺「家常精選」篩選晶片');
  assert.ok(home2.text.includes('tag tag-pick">家常精選</span>'), '首頁第一頁卡片應有家常精選標示');
  const homeJs = fs.readFileSync(path.resolve(__dirname, '..', 'public', 'app', 'home.js'), 'utf8');
  assert.ok(homeJs.includes("col: 'collection'") && homeJs.includes('tag-pick'), 'home.js 應支援 collection 網址參數與卡片標示');
  // 食譜頁標籤：有標籤的顯示（並可點回首頁篩選），沒有的不顯示
  for (const s of ['hong_shao_hua_shui', 'sanbei_ji', 'fu_ru_shao_rou', 'hua_chao_li_ji_rou_si', 'xia_ren_wei_mian']) {
    const rp = await req('GET', '/recipes/' + s);
    assert.equal(rp.status, 200);
    assert.equal((rp.text.match(/tag-pick-link/g) || []).length, 1, s + ' 食譜頁應剛好有一個家常精選標籤');
    assert.ok(rp.text.includes('href="/?collection=%E5%AE%B6%E5%B8%B8%E7%B2%BE%E9%81%B8"'), s + ' 標籤應連回家常精選篩選');
    assert.ok(/<p class="tagline">\s*<span class="zd-signal[^>]*>[^<]*<\/span><a class="zd-signal tag tag-pick/.test(rp.text), s + ' 標籤應接在時間標籤之後');
  }
  const noPick = await req('GET', '/recipes/xue_dong_shao_bai');
  assert.equal(noPick.status, 200);
  assert.ok(!noPick.text.includes('tag-pick-link') && !noPick.text.includes('>家常精選<'), 'xue_dong_shao_bai 不應顯示家常精選');

  // 單道菜頁純動態套版：D1 只存 detail_json（無 HTML），465 道全部由 Worker 即時渲染且零錯誤
  const dyn = sqlite.prepare('SELECT slug, detail_json, detail_html FROM recipes WHERE is_published = 1 AND is_dish = 1').all() as Array<{ slug: string; detail_json: string; detail_html: string }>;
  assert.equal(dyn.length, 465, '應有 465 道上架食譜');
  for (const r of dyn) {
    assert.equal(r.detail_html, '', r.slug + ' D1 不應再存預烤 HTML');
    assert.ok(!/<[a-z][^>]*>|class=/.test(r.detail_json), r.slug + ' detail_json 不應含 HTML 標籤或 CSS class');
    const rp = await req('GET', '/recipes/' + r.slug);
    assert.equal(rp.status, 200, r.slug + ' 應回 200');
    for (const id of ['id="ing-h"', 'id="shop-h"', 'id="flow-h"', 'id="steps-h"', 'id="src-h"', 'class="scale-btn"', '<svg viewBox=', 'class="cook-phases"', 'class="step-tog"']) {
      assert.ok(rp.text.includes(id), r.slug + ' 動態渲染缺 ' + id);
    }
  }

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
