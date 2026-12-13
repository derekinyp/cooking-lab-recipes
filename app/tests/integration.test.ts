/**
 * 端到端整合測試（v2 分級門禁＋超級管理員後台＋Google 登入＋隱私權／條款）：
 * 使用 Node 22 內建 node:sqlite 模擬 Cloudflare D1，一律複製 test.sqlite 到暫存檔再套用 0006 migration，
 * 絕不修改原檔，直接呼叫 app/src/index.ts 驗證所有頁面、門禁、API、管理後台與 Google OAuth mock 流程。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { EXPLORE_PAGES, renderExplorePage } from '../scripts/explore-pages.ts';
import { ensureLocalAuthMigration } from '../scripts/migrate-local.ts';
import { handleRequest } from '../src/index.ts';
import { sanitizeNextPath } from '../src/lib/access.ts';
import { hashPassword, sha256Hex } from '../src/lib/auth.ts';
import { NAV_ITEMS } from '../src/lib/layout.ts';
import type { D1Database, D1PreparedStatement, Env } from '../src/types.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC_DB_PATH = path.resolve(__dirname, '..', '.sync-cache', 'test.sqlite');
const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const WRANGLER_PATH = path.resolve(__dirname, '..', 'wrangler.jsonc');

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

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
        const info = stmt.run(...(bound as never[])) as { changes?: number | bigint };
        return { success: true, meta: { changes: Number(info?.changes ?? 0) } };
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

function createAssetsFetcher(onFetch?: (pathname: string) => void) {
  return {
    async fetch(input: RequestInfo | URL): Promise<Response> {
      const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
      if (onFetch) onFetch(u.pathname);
      const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
      let full = path.resolve(PUBLIC_DIR, rel);
      if (full.startsWith(PUBLIC_DIR) && fs.existsSync(full) && fs.statSync(full).isDirectory()) {
        full = path.join(full, 'index.html');
      }
      if (!full.startsWith(PUBLIC_DIR) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
        return new Response('Not Found', { status: 404 });
      }
      const ext = path.extname(full).toLowerCase();
      return new Response(fs.readFileSync(full), {
        status: 200,
        headers: { 'content-type': MIME[ext] || 'application/octet-stream' },
      });
    },
  };
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zd-int-test-'));
const tmpDbPath = path.join(tmpDir, 'test.sqlite');
fs.copyFileSync(SRC_DB_PATH, tmpDbPath);

const sqlite = new DatabaseSync(tmpDbPath);
ensureLocalAuthMigration(sqlite);

let assetsFetchLog: string[] = [];
const baseEnv: Env = {
  DB: createSqliteD1Adapter(sqlite),
  ASSETS: createAssetsFetcher((p) => assetsFetchLog.push(p)),
  SUPER_ADMIN_EMAIL: 'boss@example.com,  SecondAdmin@Example.com ',
};

async function req(
  method: string,
  urlPath: string,
  opts: { cookie?: string; body?: unknown; envOverride?: Partial<Env>; customEnv?: Env } = {}
): Promise<{ status: number; headers: Headers; setCookies: string[]; text: string; json: any }> {
  const headers: Record<string, string> = {};
  if (opts.cookie) headers.cookie = opts.cookie;
  let body: string | undefined;
  if (opts.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  const reqEnv: Env = opts.customEnv || (opts.envOverride ? { ...baseEnv, ...opts.envOverride } : baseEnv);
  const res = await handleRequest(new Request(`https://kitchen.test${urlPath}`, { method, headers, body }), reqEnv);
  const text = await res.text();
  let parsed: any = null;
  try {
    parsed = JSON.parse(text);
  } catch {}
  const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  return { status: res.status, headers: res.headers, setCookies, text, json: parsed };
}

function extractCookie(res: { headers: Headers; setCookies: string[] }, name = 'zd_session'): string {
  const list = res.setCookies.length ? res.setCookies : [res.headers.get('set-cookie') || ''];
  for (const sc of list) {
    const first = sc.split(';')[0].trim();
    if (first.startsWith(`${name}=`)) return first;
  }
  return (res.headers.get('set-cookie') || '').split(';')[0];
}

let passedCount = 0;
async function testSection(label: string, fn: () => Promise<void> | void) {
  console.log(label);
  await fn();
  passedCount++;
}

async function runTests() {
  await testSection('0) 測試 0006 migration 於既有資料複本套用、既有帳號升級與家庭保留、wrangler.jsonc run_worker_first...', async () => {
    // 驗證 wrangler.jsonc 含 run_worker_first 與 /explore/*
    const wranglerRaw = fs.readFileSync(WRANGLER_PATH, 'utf8');
    assert.ok(wranglerRaw.includes('"run_worker_first"'), 'wrangler.jsonc 必須設定 run_worker_first');
    assert.ok(wranglerRaw.includes('"/explore/*"') && wranglerRaw.includes('"/explore"'), 'run_worker_first 必須涵蓋 /explore 與 /explore/*');
    assert.ok(wranglerRaw.includes('"/admin/*"') && wranglerRaw.includes('"/admin"'), 'run_worker_first 必須涵蓋 /admin 與 /admin/*');

    // 在獨立暫存複本先插入舊版 users / households / household_members，再套用 0006 migration
    const migDbPath = path.join(tmpDir, 'legacy-mig.sqlite');
    fs.copyFileSync(SRC_DB_PATH, migDbPath);
    const migDb = new DatabaseSync(migDbPath);
    try {
      const pwHash = await hashPassword('oldpass123');
      const now = '2026-01-01T00:00:00.000Z';
      migDb.prepare("INSERT INTO users (id, username, display_name, password_hash, role, active_household_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
        'u_old_admin',
        'legacy_boss',
        '老站長',
        pwHash,
        'admin',
        'hh_old_1',
        now
      );
      migDb.prepare("INSERT INTO users (id, username, display_name, password_hash, role, active_household_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
        'u_old_mem',
        'legacy_member',
        '老成員',
        pwHash,
        'member',
        'hh_old_1',
        now
      );
      migDb.prepare("INSERT INTO households (id, name, invite_code, created_by, created_at) VALUES (?, ?, ?, ?, ?)").run(
        'hh_old_1',
        '老振達家',
        'OLD1-2345',
        'u_old_admin',
        now
      );
      migDb.prepare("INSERT INTO household_members (household_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)").run('hh_old_1', 'u_old_admin', 'owner', now);
      migDb.prepare("INSERT INTO household_members (household_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)").run('hh_old_1', 'u_old_mem', 'member', now);

      const applied = ensureLocalAuthMigration(migDb);
      assert.equal(applied, true, '舊版資料庫應成功套用 0006 migration');
      assert.equal(ensureLocalAuthMigration(migDb), false, '重複呼叫應自動跳過');

      const oldUsers = migDb.prepare('SELECT id, username, role, status, active_household_id FROM users ORDER BY id').all() as any[];
      assert.equal(oldUsers.length, 2);
      for (const u of oldUsers) {
        assert.equal(u.role, 'user', '既有 admin/member 應全部正規化為 user');
        assert.equal(u.status, 'active', '既有使用者應全部維持 active');
        assert.equal(u.active_household_id, 'hh_old_1', '既有 active_household_id 不得遺失');
      }
      const hhCount = (migDb.prepare('SELECT COUNT(*) AS n FROM households').get() as any).n;
      const hmCount = (migDb.prepare('SELECT COUNT(*) AS n FROM household_members').get() as any).n;
      assert.equal(hhCount, 1, '既有家庭群組必須完整保留');
      assert.equal(hmCount, 2, '既有家庭成員關聯必須完整保留');
      const regSet = migDb.prepare("SELECT value FROM site_settings WHERE key = 'registration_enabled'").get() as any;
      assert.equal(regSet.value, '1', '預設註冊開關應為 1');

      // 舊帳號無 email 時，username 命中 SUPER_ADMIN_EMAIL（不分大小寫）於登入時自動升級為 super_admin
      const migEnv: Env = {
        DB: createSqliteD1Adapter(migDb),
        ASSETS: createAssetsFetcher(),
        SUPER_ADMIN_EMAIL: 'other@example.com, LEGACY_BOSS',
      };
      const loginOld = await req('POST', '/api/auth/login', {
        body: { username: 'legacy_boss', password: 'oldpass123' },
        customEnv: migEnv,
      });
      assert.equal(loginOld.status, 200);
      assert.equal(loginOld.json.user.role, 'super_admin', '既有舊帳號 username 命中 SUPER_ADMIN_EMAIL 應升級為 super_admin');
      const meOld = await req('GET', '/api/auth/me', { cookie: extractCookie(loginOld), customEnv: migEnv });
      assert.equal(meOld.json.household.name, '老振達家', '升級後既有家庭群組完整保留');
    } finally {
      migDb.close();
    }
  });

  // 先註冊超級管理員（命中 SUPER_ADMIN_EMAIL 直接 super_admin + active）並建立家庭，供後續已登入測試使用
  const regAdmin = await req('POST', '/api/auth/register', {
    body: {
      display_name: '振達站長',
      username: 'boss_chef',
      email: 'BOSS@Example.com',
      password: 'password123',
    },
  });
  assert.equal(regAdmin.status, 201);
  assert.equal(regAdmin.json.user.role, 'super_admin', 'SUPER_ADMIN_EMAIL 大小寫不拘自動成為 super_admin');
  assert.equal(regAdmin.json.user.status, 'active');
  const adminCookie = extractCookie(regAdmin);

  // 未建家庭前驗證無家庭狀態
  const meAdminPreHh = await req('GET', '/api/auth/me', { cookie: adminCookie });
  assert.equal(meAdminPreHh.json.authenticated, true);
  assert.equal(meAdminPreHh.json.household, null, '新註冊帳號不應自動建立家庭');

  // 建立家庭群組
  const createHh = await req('POST', '/api/household/create', {
    cookie: adminCookie,
    body: { name: '振達家' },
  });
  assert.equal(createHh.status, 201);
  const adminHhInvite = createHh.json.household.invite_code;

  await testSection('1) 測試導覽 4 主入口、公開頁 200、/privacy、/terms、/login、/recipe/:slug、301 轉址與 404...', async () => {
    assert.deepEqual(
      NAV_ITEMS.map((n) => [n.href, n.label]),
      [
        ['/', '食譜庫'],
        ['/explore/', '料理學'],
        ['/fridge', '清冰箱'],
        ['/menu', '菜單卡'],
      ],
      '頂部導覽必須恰好為 4 個主入口'
    );

    // 公開頁訪客 200
    for (const p of ['/', '/recipes/sanbei_ji', '/conversions', '/account', '/privacy', '/terms']) {
      const r = await req('GET', p);
      assert.equal(r.status, 200, `公開頁 ${p} 訪客應回 200`);
      assert.ok(r.text.includes('name="robots" content="noindex,nofollow"'), `頁面 ${p} 必須含 noindex`);
      assert.ok(r.text.includes('viewport-fit=cover'), `頁面 ${p} viewport 應含 viewport-fit=cover`);
      for (const old of ['菜餚', '好菜', '發動配適', '冰箱出菜', '菜餚總覽', '保持螢幕恆亮']) {
        assert.ok(!r.text.includes(old), `頁面 ${p} 不應殘留「${old}」`);
      }
    }

    // /privacy 與 /terms 內容檢查
    const priv = await req('GET', '/privacy');
    assert.ok(priv.text.includes('2026-12-13') && priv.text.includes('Google OAuth') && priv.text.includes('href="/terms"'), '/privacy 內容與連結不完整');
    const terms = await req('GET', '/terms');
    assert.ok(terms.text.includes('2026-12-13') && terms.text.includes('href="/privacy"'), '/terms 內容與連結不完整');
    const acct = await req('GET', '/account');
    assert.ok(acct.text.includes('href="/privacy"') && acct.text.includes('href="/terms"'), '/account 底部應有隱私權政策與使用條款連結');

    // /login 與 /recipe/:slug 轉址
    const loginRd = await req('GET', '/login?next=/menu');
    assert.equal(loginRd.status, 302);
    assert.equal(loginRd.headers.get('location'), '/account?next=/menu');
    const recRd = await req('GET', '/recipe/sanbei_ji');
    assert.equal(recRd.status, 301);
    assert.equal(recRd.headers.get('location'), '/recipes/sanbei_ji');

    // 受保護頁面（已登入有家庭者回 200 且 private, no-store）
    for (const p of ['/menu', '/fridge', '/explore/basics', '/explore/basics/', '/admin']) {
      const r = await req('GET', p, { cookie: adminCookie });
      assert.equal(r.status, 200, `受保護頁 ${p} 已登入管理員應回 200`);
      assert.equal(r.headers.get('cache-control'), 'private, no-store', `受保護頁 ${p} 必須 private, no-store`);
      const headerHtml = (r.text.match(/<header class="zd-top">[\s\S]*?<\/header>/) || [''])[0];
      const navHtml = (headerHtml.match(/<nav class="zd-top-nav"[\s\S]*?<\/nav>/) || [''])[0];
      const labels = [...navHtml.matchAll(/<a class="zd-top-pill[^"]*"[^>]*>([^<]*)/g)].map((m) => m[1]);
      assert.deepEqual(labels, ['食譜庫', '料理學', '清冰箱', '菜單卡']);
      for (const old of ['菜餚', '好菜', '發動配適', '冰箱出菜', '菜餚總覽', '保持螢幕恆亮']) {
        assert.ok(!r.text.includes(old), `頁面 ${p} 不應殘留「${old}」`);
      }
    }

    // /explore/ 靜態三頁與 explore-pages.ts 一致
    const exploreDir = path.resolve(__dirname, '..', 'public', 'explore');
    for (const pg of EXPLORE_PAGES) {
      const onDisk = fs.readFileSync(path.join(exploreDir, pg.file), 'utf8');
      assert.equal(onDisk, renderExplorePage(pg), pg.file + ' 與 scripts/explore-pages.ts 不一致');
      assert.ok(onDisk.includes('id="explore-tabs"'));
      for (const old of ['菜餚', '好菜', '發動配適']) assert.ok(!onDisk.includes(old));
    }

    // 舊 301 轉址
    const redirects: Array<[string, string]> = [
      ['/shopping', '/menu'],
      ['/shopping.html', '/menu'],
      ['/week-menu', '/menu'],
      ['/week-menu.html', '/menu'],
      ['/seasonings', '/explore/basics#seasonings'],
      ['/seasonings.html', '/explore/basics#seasonings'],
      ['/cuisine-report', '/explore/'],
      ['/cuisine-report.html', '/explore/'],
      ['/new', '/'],
      ['/new.html', '/'],
      ['/conversions.html', '/conversions'],
      ['/index.html', '/'],
    ];
    for (const [from, to] of redirects) {
      const r = await req('GET', from);
      assert.equal(r.status, 301, `${from} 應回 301`);
      assert.equal(r.headers.get('location'), to);
    }
    const basicsHtmlRd = await req('GET', '/explore/basics.html', { cookie: adminCookie });
    assert.equal(basicsHtmlRd.status, 301);
    assert.equal(basicsHtmlRd.headers.get('location'), '/explore/basics');

    for (const gone of ['/analytics', '/api/analytics', '/api/analytics/snapshot', '/api/weekly/state', '/api/weekly/plan', '/api/weekly/preferences']) {
      const r = await req('GET', gone);
      assert.equal(r.status, 404, `已移除路徑 ${gone} 應回 404`);
    }

    const robots = await req('GET', '/robots.txt');
    assert.ok(robots.text.includes('Disallow: /'));
    const homePage = await req('GET', '/');
    const homeKB = Buffer.byteLength(homePage.text, 'utf8') / 1024;
    assert.ok(homeKB < 60, `動態首頁過肥：${homeKB.toFixed(1)} KB`);
  });

  await testSection('2) 測試分級門禁（訪客、pending、無家庭、ASSETS.fetch 零呼叫證明）...', async () => {
    // 註冊一位無邀請碼的一般帳號 → pending
    const regPend = await req('POST', '/api/auth/register', {
      body: { display_name: '待審小新', username: 'pending_user', email: 'pending@example.com', password: 'password123' },
    });
    assert.equal(regPend.status, 201);
    assert.equal(regPend.json.user.status, 'pending');
    assert.equal(regPend.json.user.role, 'user');
    const pendingCookie = extractCookie(regPend);

    const protectedPages = [
      '/explore',
      '/explore/',
      '/explore/index.html',
      '/explore/cn8.html',
      '/explore/west20.html',
      '/explore/data/overview.json',
      '/explore/basics',
      '/menu',
      '/fridge',
      '/admin',
    ];

    // 訪客：全部 302 至 /account?next=...&reason=login，且 ASSETS.fetch 完全沒被呼叫
    assetsFetchLog = [];
    for (const p of protectedPages) {
      const r = await req('GET', p);
      assert.equal(r.status, 302, `訪客開 ${p} 應回 302，實得 ${r.status}`);
      const loc = r.headers.get('location') || '';
      assert.ok(loc.startsWith('/account?') && loc.includes('reason=login') && loc.includes('next='), `訪客開 ${p} 導向錯誤：${loc}`);
      assert.equal(r.headers.get('cache-control'), 'private, no-store');
    }
    assert.equal(assetsFetchLog.length, 0, `訪客被擋時絕不可呼叫 ASSETS.fetch，實呼叫：${assetsFetchLog.join(',')}`);

    // pending：全部 302 至 /account?next=...&reason=pending，且 ASSETS.fetch 完全沒被呼叫
    assetsFetchLog = [];
    for (const p of protectedPages) {
      const r = await req('GET', p, { cookie: pendingCookie });
      assert.equal(r.status, 302, `pending 開 ${p} 應回 302，實得 ${r.status}`);
      const loc = r.headers.get('location') || '';
      assert.ok(loc.startsWith('/account?') && loc.includes('reason=pending') && loc.includes('next='), `pending 開 ${p} 導向錯誤：${loc}`);
    }
    assert.equal(assetsFetchLog.length, 0, `pending 被擋時絕不可呼叫 ASSETS.fetch，實呼叫：${assetsFetchLog.join(',')}`);

    // pending 仍可唯讀公開頁與 /api/recipes
    assert.equal((await req('GET', '/', { cookie: pendingCookie })).status, 200);
    assert.equal((await req('GET', '/recipes/sanbei_ji', { cookie: pendingCookie })).status, 200);
    assert.equal((await req('GET', '/api/recipes?pageSize=6', { cookie: pendingCookie })).status, 200);

    // 受保護 API：訪客 401 AUTH_REQUIRED，pending 403 ACCOUNT_PENDING
    const protectedApis: Array<[string, string, unknown?]> = [
      ['GET', '/api/recipes/sanbei_ji/state'],
      ['PUT', '/api/recipes/sanbei_ji/state', { is_favorite: true }],
      ['POST', '/api/recipes/sanbei_ji/logs', { notes: 'test' }],
      ['DELETE', '/api/cook-logs/fake123'],
      ['GET', '/api/shopping/state'],
      ['GET', '/api/shopping/meta'],
      ['PUT', '/api/shopping/state', { selected_slugs: ['sanbei_ji'] }],
      ['GET', '/api/fridge/state'],
      ['PUT', '/api/fridge/state', { items: ['番茄'] }],
      ['POST', '/api/fridge/restock', { keys: ['ing/tomato'] }],
      ['POST', '/api/household/create', { name: '測試家' }],
      ['POST', '/api/household/join', { invite_code: adminHhInvite }],
      ['GET', '/api/admin/overview'],
    ];
    for (const [m, p, b] of protectedApis) {
      const rg = await req(m, p, { body: b });
      assert.equal(rg.status, 401, `訪客打 ${m} ${p} 應 401，實得 ${rg.status}`);
      assert.equal(rg.json.code, 'AUTH_REQUIRED');
      const rp = await req(m, p, { cookie: pendingCookie, body: b });
      assert.equal(rp.status, 403, `pending 打 ${m} ${p} 應 403，實得 ${rp.status}`);
      assert.equal(rp.json.code, 'ACCOUNT_PENDING');
    }

    // active 但無家庭帳號：可進 /explore/* 與個人收藏，但 /menu /fridge 302 reason=family，家庭 API 409 FAMILY_REQUIRED
    const pendingUserId = regPend.json.user.id;
    const approveRes = await req('POST', `/api/admin/users/${pendingUserId}/approve`, { cookie: adminCookie });
    assert.equal(approveRes.status, 200);

    // 核准後立刻可存取 /explore/* 且回應帶 private, no-store
    for (const p of ['/explore', '/explore/index.html', '/explore/cn8.html', '/explore/west20.html', '/explore/data/overview.json', '/explore/basics']) {
      const r = await req('GET', p, { cookie: pendingCookie });
      assert.equal(r.status, 200, `已開通無家庭帳號應可存取 ${p}，實得 ${r.status}`);
      assert.equal(r.headers.get('cache-control'), 'private, no-store', `${p} 必須 private, no-store`);
    }
    // 個人收藏／做菜紀錄不需家庭
    assert.equal((await req('PUT', '/api/recipes/sanbei_ji/state', { cookie: pendingCookie, body: { is_favorite: true } })).status, 200);
    assert.equal((await req('GET', '/api/recipes/sanbei_ji/state', { cookie: pendingCookie })).status, 200);

    // 無家庭存取 /menu /fridge → 302 reason=family
    for (const p of ['/menu', '/fridge']) {
      const r = await req('GET', p, { cookie: pendingCookie });
      assert.equal(r.status, 302);
      assert.ok((r.headers.get('location') || '').includes('reason=family'), `無家庭開 ${p} 應導向 reason=family`);
    }
    // 無家庭存取家庭 API → 409 FAMILY_REQUIRED
    for (const [m, p] of [['GET', '/api/shopping/state'], ['GET', '/api/fridge/state'], ['POST', '/api/household/rotate-invite']]) {
      const r = await req(m, p, { cookie: pendingCookie });
      assert.equal(r.status, 409, `無家庭打 ${m} ${p} 應 409，實得 ${r.status}`);
      assert.equal(r.json.code, 'FAMILY_REQUIRED');
    }

    // 非 super_admin 打 /api/admin/* → 403 FORBIDDEN，開 /admin → 403 繁中頁含回首頁連結
    const nonAdmApi = await req('GET', '/api/admin/overview', { cookie: pendingCookie });
    assert.equal(nonAdmApi.status, 403);
    assert.equal(nonAdmApi.json.code, 'FORBIDDEN');
    const nonAdmPage = await req('GET', '/admin', { cookie: pendingCookie });
    assert.equal(nonAdmPage.status, 403);
    assert.ok(nonAdmPage.text.includes('href="/"') && nonAdmPage.text.includes('管理員'), '/admin 403 頁需為繁中並含回首頁連結');

    // 加入既有家庭後，/menu 與 /fridge 立刻通
    const joinRes = await req('POST', '/api/household/join', {
      cookie: pendingCookie,
      body: { invite_code: adminHhInvite },
    });
    assert.equal(joinRes.status, 200);
    assert.equal((await req('GET', '/menu', { cookie: pendingCookie })).status, 200);
    assert.equal((await req('GET', '/fridge', { cookie: pendingCookie })).status, 200);
  });

  await testSection('3) 測試註冊邀請碼（原子扣抵／用完／過期／作廢）與全站註冊開關...', async () => {
    // 生成次數 1 的邀請碼
    const inv1 = await req('POST', '/api/admin/invites', {
      cookie: adminCookie,
      body: { max_uses: 1, days: 7, note: '給測試家人' },
    });
    assert.equal(inv1.status, 201);
    const code1 = inv1.json.invite.code;

    // 持碼註冊（故意傳小寫驗證不分大小寫）→ 直接 active
    const regInv = await req('POST', '/api/auth/register', {
      body: {
        display_name: '邀請新成員',
        username: 'inv_user_1',
        email: 'inv1@example.com',
        password: 'password123',
        registration_invite: code1.toLowerCase(),
      },
    });
    assert.equal(regInv.status, 201);
    assert.equal(regInv.json.user.status, 'active', '持有效邀請碼註冊應直接 active');

    // 第二人用同碼 → 400 INVITE_INVALID（已用完）
    const regInv2 = await req('POST', '/api/auth/register', {
      body: {
        display_name: '第二人',
        username: 'inv_user_2',
        email: 'inv2@example.com',
        password: 'password123',
        registration_invite: code1,
      },
    });
    assert.equal(regInv2.status, 400);
    assert.equal(regInv2.json.code, 'INVITE_INVALID');
    assert.ok(regInv2.json.error.includes('上限'));

    // 過期邀請碼被拒
    sqlite.prepare(
      "INSERT INTO registration_invites (code, max_uses, used_count, expires_at, revoked_at, created_by, created_at, note) VALUES ('ZD-EXPI-0001', 5, 0, '2020-01-01T00:00:00.000Z', NULL, 'admin', '2020-01-01T00:00:00.000Z', '過期碼')"
    ).run();
    const regExp = await req('POST', '/api/auth/register', {
      body: { display_name: '過期測', username: 'exp_u', email: 'exp@example.com', password: 'password123', registration_invite: 'ZD-EXPI-0001' },
    });
    assert.equal(regExp.status, 400);
    assert.equal(regExp.json.code, 'INVITE_INVALID');
    assert.ok(regExp.json.error.includes('過期'));

    // 作廢邀請碼被拒
    const invRev = await req('POST', '/api/admin/invites', { cookie: adminCookie, body: { max_uses: 3 } });
    const revCode = invRev.json.invite.code;
    assert.equal((await req('POST', `/api/admin/invites/${revCode}/revoke`, { cookie: adminCookie })).status, 200);
    const regRev = await req('POST', '/api/auth/register', {
      body: { display_name: '作廢測', username: 'rev_u', email: 'rev@example.com', password: 'password123', registration_invite: revCode },
    });
    assert.equal(regRev.status, 400);
    assert.equal(regRev.json.code, 'INVITE_INVALID');
    assert.ok(regRev.json.error.includes('作廢'));

    // 關閉全站註冊：擋一般註冊、也擋有效邀請碼；既有 active 帳號仍可登入
    const invValid = await req('POST', '/api/admin/invites', { cookie: adminCookie, body: { max_uses: 5 } });
    assert.equal((await req('POST', '/api/admin/settings/registration', { cookie: adminCookie, body: { enabled: false } })).status, 200);
    const meGuestClosed = await req('GET', '/api/auth/me');
    assert.equal(meGuestClosed.json.registrationEnabled, false);

    const closed1 = await req('POST', '/api/auth/register', {
      body: { display_name: '被擋', username: 'blocked_u', email: 'blocked@example.com', password: 'password123' },
    });
    assert.equal(closed1.status, 403);
    assert.equal(closed1.json.code, 'REGISTRATION_CLOSED');
    const closed2 = await req('POST', '/api/auth/register', {
      body: {
        display_name: '持碼也被擋',
        username: 'blocked_u2',
        email: 'blocked2@example.com',
        password: 'password123',
        registration_invite: invValid.json.invite.code,
      },
    });
    assert.equal(closed2.status, 403);
    assert.equal(closed2.json.code, 'REGISTRATION_CLOSED');

    // 既有帳號照常登入（支援 Email 登入）
    const existingLogin = await req('POST', '/api/auth/login', {
      body: { identifier: 'inv1@example.com', password: 'password123' },
    });
    assert.equal(existingLogin.status, 200);

    // 重新開放註冊
    assert.equal((await req('POST', '/api/admin/settings/registration', { cookie: adminCookie, body: { enabled: true } })).status, 200);
  });

  await testSection('4) 測試管理員核准／拒絕／停用／啟用／刪除（session 立即失效）與 super_admin 保護...', async () => {
    // 拒絕待審核帳號
    const rRejUser = await req('POST', '/api/auth/register', {
      body: { display_name: '將被拒', username: 'to_reject', email: 'rej@example.com', password: 'password123' },
    });
    const rejId = rRejUser.json.user.id;
    const rejCookie = extractCookie(rRejUser);
    assert.equal((await req('POST', `/api/admin/users/${rejId}/reject`, { cookie: adminCookie })).status, 200);
    assert.equal((await req('GET', '/api/auth/me', { cookie: rejCookie })).json.authenticated, false, '拒絕後 session 應立即失效');

    // 停用 → session 立即失效且不可登入；啟用 → 可再登入
    const invA = await req('POST', '/api/admin/invites', { cookie: adminCookie, body: { max_uses: 2 } });
    const rDis = await req('POST', '/api/auth/register', {
      body: {
        display_name: '將被停用',
        username: 'to_disable',
        email: 'dis@example.com',
        password: 'password123',
        registration_invite: invA.json.invite.code,
      },
    });
    const disId = rDis.json.user.id;
    const disCookie = extractCookie(rDis);
    assert.equal((await req('GET', '/explore/', { cookie: disCookie })).status, 200);
    assert.equal((await req('POST', `/api/admin/users/${disId}/disable`, { cookie: adminCookie })).status, 200);
    assert.equal((await req('GET', '/explore/', { cookie: disCookie })).status, 302, '停用後既有 session 應立即被踢回登入');
    const disLogin = await req('POST', '/api/auth/login', { body: { identifier: 'dis@example.com', password: 'password123' } });
    assert.equal(disLogin.status, 403);
    assert.equal(disLogin.json.code, 'ACCOUNT_DISABLED');

    // 若資料庫中殘留 disabled 的 session，API 回 403 ACCOUNT_DISABLED、頁面導向 /account?reason=disabled
    sqlite.prepare("INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, '2099-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')").run(
      await sha256Hex('forced_dis_tok'),
      disId
    );
    const forcedApi = await req('GET', '/api/recipes/sanbei_ji/state', { cookie: 'zd_session=forced_dis_tok' });
    assert.equal(forcedApi.status, 403);
    assert.equal(forcedApi.json.code, 'ACCOUNT_DISABLED');
    const forcedPage = await req('GET', '/explore/', { cookie: 'zd_session=forced_dis_tok' });
    assert.equal(forcedPage.status, 302);
    assert.equal(forcedPage.headers.get('location'), '/account?reason=disabled');

    // 重新啟用後可登入
    assert.equal((await req('POST', `/api/admin/users/${disId}/enable`, { cookie: adminCookie })).status, 200);
    const enLogin = await req('POST', '/api/auth/login', { body: { identifier: 'dis@example.com', password: 'password123' } });
    assert.equal(enLogin.status, 200);
    const disCookie2 = extractCookie(enLogin);

    // 建立個人獨居家庭，刪除人員後一併清除 session、個人資料與孤立家庭
    const soloHh = await req('POST', '/api/household/create', { cookie: disCookie2, body: { name: '孤立測試家' } });
    const soloHhId = soloHh.json.household.id;
    assert.equal((await req('DELETE', `/api/admin/users/${disId}`, { cookie: adminCookie })).status, 200);
    assert.equal((await req('GET', '/explore/', { cookie: disCookie2 })).status, 302, '刪除人員後既有 session 應立即失效');
    assert.equal(sqlite.prepare('SELECT id FROM households WHERE id = ?').get(soloHhId), undefined, '刪除唯一成員時應一併清理孤立家庭');

    // super_admin 不可被停用、刪除、拒絕
    const adminId = regAdmin.json.user.id;
    assert.equal((await req('POST', `/api/admin/users/${adminId}/disable`, { cookie: adminCookie })).status, 400);
    assert.equal((await req('DELETE', `/api/admin/users/${adminId}`, { cookie: adminCookie })).status, 400);
    assert.equal((await req('POST', `/api/admin/users/${adminId}/reject`, { cookie: adminCookie })).status, 400);
  });

  await testSection('5) 測試 Google OAuth 2.0（未設定不 500、mock fetch 驗證全部情境、open redirect 防護）...', async () => {
    // open redirect 防護
    assert.equal(sanitizeNextPath('//evil.com/phish', '/account'), '/account');
    assert.equal(sanitizeNextPath('https://evil.com', '/account'), '/account');
    assert.equal(sanitizeNextPath('/\\evil.com', '/account'), '/account');
    assert.equal(sanitizeNextPath('/explore/cn8.html?tab=1', '/account'), '/explore/cn8.html?tab=1');

    // 未設定 GOOGLE_CLIENT_ID / SECRET → 302 /account?google=disabled，絕不 500
    const gDisabled = await req('GET', '/api/auth/google/start', {
      envOverride: { GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' },
    });
    assert.equal(gDisabled.status, 302);
    assert.equal(gDisabled.headers.get('location'), '/account?google=disabled');
    assert.equal((await req('GET', '/api/auth/me')).json.googleEnabled, false);

    // 準備 mock Google fetch helper
    function makeGoogleEnv(userinfo: Record<string, unknown>, extra: Partial<Env> = {}): Env {
      return {
        ...baseEnv,
        GOOGLE_CLIENT_ID: 'mock-client-id',
        GOOGLE_CLIENT_SECRET: 'mock-client-secret',
        ...extra,
        __fetch: async (input: RequestInfo | URL) => {
          const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
          if (u.includes('oauth2.googleapis.com/token')) {
            return new Response(JSON.stringify({ access_token: 'mock_access_tok' }), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          if (u.includes('openidconnect.googleapis.com/v1/userinfo')) {
            return new Response(JSON.stringify(userinfo), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            });
          }
          throw new Error('Unexpected fetch in test: ' + u);
        },
      };
    }

    async function startAndGetState(customEnv: Env, qs = '') {
      const st = await req('GET', `/api/auth/google/start${qs}`, { customEnv });
      assert.equal(st.status, 302);
      const loc = new URL(st.headers.get('location')!);
      assert.equal(loc.origin, 'https://accounts.google.com');
      assert.equal(loc.searchParams.get('scope'), 'openid email profile');
      assert.equal(loc.searchParams.get('response_type'), 'code');
      assert.equal(loc.searchParams.get('prompt'), 'select_account');
      const stateVal = loc.searchParams.get('state')!;
      const oauthCookie = extractCookie(st, 'zd_google_oauth');
      assert.ok(oauthCookie.startsWith('zd_google_oauth='));
      return { stateVal, oauthCookie };
    }

    // 5a. state 不符
    const gEnv1 = makeGoogleEnv({ sub: 'g-1', email: 'g1@example.com', email_verified: true, name: '小谷' });
    const s1 = await startAndGetState(gEnv1);
    const badState = await req('GET', `/api/auth/google/callback?code=abc&state=wrong_state`, {
      cookie: s1.oauthCookie,
      customEnv: gEnv1,
    });
    assert.equal(badState.status, 302);
    assert.equal(badState.headers.get('location'), '/account?google=error&reason=state');

    // 5b. email 未驗證
    const gEnvUnv = makeGoogleEnv({ sub: 'g-unv', email: 'unv@example.com', email_verified: false, name: '未驗' });
    const sUnv = await startAndGetState(gEnvUnv);
    const cbUnv = await req('GET', `/api/auth/google/callback?code=abc&state=${sUnv.stateVal}`, {
      cookie: sUnv.oauthCookie,
      customEnv: gEnvUnv,
    });
    assert.equal(cbUnv.status, 302);
    assert.equal(cbUnv.headers.get('location'), '/account?google=error&reason=email_unverified');

    // 5c. 新帳號無邀請碼 → pending + 無密碼不可用帳密登入
    const sPend = await startAndGetState(gEnv1, '?next=//evil.com');
    const cbPend = await req('GET', `/api/auth/google/callback?code=abc&state=${sPend.stateVal}`, {
      cookie: sPend.oauthCookie,
      customEnv: gEnv1,
    });
    assert.equal(cbPend.status, 302);
    assert.equal(cbPend.headers.get('location'), '/account?reason=pending');
    const g1Cookie = extractCookie(cbPend, 'zd_session');
    const meG1 = await req('GET', '/api/auth/me', { cookie: g1Cookie, customEnv: gEnv1 });
    assert.equal(meG1.json.user.status, 'pending');
    assert.equal(meG1.json.user.auth_method, 'google');
    assert.equal((await req('POST', '/api/auth/login', { body: { identifier: 'g1@example.com', password: '' } })).status, 400);
    assert.equal((await req('POST', '/api/auth/login', { body: { identifier: 'g1@example.com', password: 'anypassword' } })).status, 401);

    // 5d. 新帳號持有效邀請碼 → 直接 active 並回跳安全 next
    const invG = await req('POST', '/api/admin/invites', { cookie: adminCookie, body: { max_uses: 1 } });
    const gEnvInv = makeGoogleEnv({ sub: 'g-inv', email: 'ginv@example.com', email_verified: true, name: '有碼小谷' });
    const sInv = await startAndGetState(gEnvInv, `?next=${encodeURIComponent('/explore/')}&invite=${invG.json.invite.code}`);
    const cbInv = await req('GET', `/api/auth/google/callback?code=abc&state=${sInv.stateVal}`, {
      cookie: sInv.oauthCookie,
      customEnv: gEnvInv,
    });
    assert.equal(cbInv.status, 302);
    assert.equal(cbInv.headers.get('location'), '/explore/');
    const gInvCookie = extractCookie(cbInv, 'zd_session');
    assert.equal((await req('GET', '/explore/', { cookie: gInvCookie })).status, 200);

    // 5e. 關閉註冊擋 Google 新帳號
    await req('POST', '/api/admin/settings/registration', { cookie: adminCookie, body: { enabled: false } });
    const gEnvClosed = makeGoogleEnv({ sub: 'g-closed', email: 'gclosed@example.com', email_verified: true, name: '關門小谷' });
    const sClosed = await startAndGetState(gEnvClosed);
    const cbClosed = await req('GET', `/api/auth/google/callback?code=abc&state=${sClosed.stateVal}`, {
      cookie: sClosed.oauthCookie,
      customEnv: gEnvClosed,
    });
    assert.equal(cbClosed.status, 302);
    assert.equal(cbClosed.headers.get('location'), '/account?google=error&reason=registration_closed');
    await req('POST', '/api/admin/settings/registration', { cookie: adminCookie, body: { enabled: true } });

    // 5f. SUPER_ADMIN_EMAIL（第二組，大小寫不同）→ Google 首次登入直接 super_admin + active
    const gEnvSuper = makeGoogleEnv({ sub: 'g-super', email: 'secondadmin@example.com', email_verified: true, name: '二號管理員' });
    const sSuper = await startAndGetState(gEnvSuper, '?next=/admin');
    const cbSuper = await req('GET', `/api/auth/google/callback?code=abc&state=${sSuper.stateVal}`, {
      cookie: sSuper.oauthCookie,
      customEnv: gEnvSuper,
    });
    assert.equal(cbSuper.status, 302);
    assert.equal(cbSuper.headers.get('location'), '/admin');
    const super2Cookie = extractCookie(cbSuper, 'zd_session');
    const meSuper2 = await req('GET', '/api/auth/me', { cookie: super2Cookie, customEnv: gEnvSuper });
    assert.equal(meSuper2.json.user.role, 'super_admin');
    assert.equal(meSuper2.json.user.status, 'active');

    // 5g. 同 Email 既有帳密帳號 → 綁定 google_sub，登入方式變成 both
    const gEnvBind = makeGoogleEnv({ sub: 'g-bind-inv1', email: 'INV1@example.com', email_verified: true, name: '邀請新成員' });
    const sBind = await startAndGetState(gEnvBind);
    const cbBind = await req('GET', `/api/auth/google/callback?code=abc&state=${sBind.stateVal}`, {
      cookie: sBind.oauthCookie,
      customEnv: gEnvBind,
    });
    assert.equal(cbBind.status, 302);
    const bindCookie = extractCookie(cbBind, 'zd_session');
    const meBind = await req('GET', '/api/auth/me', { cookie: bindCookie, customEnv: gEnvBind });
    assert.equal(meBind.json.user.username, 'inv_user_1', '同 Email 應綁定到既有帳號而非重開新帳號');
    assert.equal(meBind.json.user.auth_method, 'both');
  });

  await testSection('6) 測試家庭共享菜單卡、冰箱同步、個人筆記隔離與食譜搜尋／動態套版...', async () => {
    // 建兩位同家庭成員（A = adminCookie 已有振達家；B = inv_user_1 加入振達家）
    const loginB = await req('POST', '/api/auth/login', { body: { identifier: 'inv_user_1', password: 'password123' } });
    const cookieB = extractCookie(loginB);
    await req('POST', '/api/household/join', { cookie: cookieB, body: { invite_code: adminHhInvite } });

    // 菜單卡共享
    const putMenu = await req('PUT', '/api/shopping/state', {
      cookie: adminCookie,
      body: {
        selected_slugs: ['baicai_lu', 'sanbei_ji'],
        dish_people: { baicai_lu: 4, sanbei_ji: 2, ignored_slug: 5 },
        bought: { 'ing/napa_cabbage': true, 'ing/garlic': false },
        staples_on: { 'ing/soy_sauce': true },
      },
    });
    assert.equal(putMenu.status, 200);
    assert.deepEqual(putMenu.json.state.dish_people, { baicai_lu: 4, sanbei_ji: 2 });

    const addCustom = await req('POST', '/api/shopping/custom', { cookie: cookieB, body: { name: '鮮奶', qty: '1 瓶' } });
    assert.equal(addCustom.status, 201);
    const menuViewB = await req('GET', '/api/shopping/state', { cookie: cookieB });
    assert.deepEqual(menuViewB.json.state.selected_slugs, ['baicai_lu', 'sanbei_ji']);
    assert.equal(menuViewB.json.custom_items[0].name, '鮮奶');

    // common.js + shopping.js 合併換算
    const ctx: any = { window: {} };
    ctx.window = ctx;
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(path.resolve(__dirname, '..', 'public', 'app', 'common.js'), 'utf8'), ctx);
    vm.runInContext(fs.readFileSync(path.resolve(__dirname, '..', 'public', 'assets', 'shopping.js'), 'utf8'), ctx);
    const Z = ctx.ZDShop;
    const ZA = ctx.ZDApp;
    assert.ok(Z && ZA && ZA.shopMerge && ZA.menuCard && ZA.requireActive);
    const smeta = (await req('GET', '/api/shopping/meta', { cookie: adminCookie })).json;
    const sd = (await req('GET', '/api/shopping/dishes?slugs=yanduxian,sanbei_ji', { cookie: adminCookie })).json.dishes;
    const got = ZA.shopMerge(Z, smeta, sd, ['yanduxian', 'sanbei_ji'], {}, 0, { yanduxian: 6 });
    assert.ok(got.res.groups.length > 0);

    // 冰箱共享 + 採買回補 + 移除
    await req('PUT', '/api/fridge/state', { cookie: adminCookie, body: { items: ['雞肉'] } });
    const fd = JSON.parse((sqlite.prepare("SELECT json FROM app_blobs WHERE key = 'fridge_data'").get() as { json: string }).json);
    const tomatoKey = fd.entries.find((e: any) => e.n === '番茄').cv[0];
    const rs = await req('POST', '/api/fridge/restock', { cookie: cookieB, body: { keys: [tomatoKey] } });
    assert.equal(rs.status, 200);
    assert.equal(rs.json.added.length, 1);
    const forRecipe = await req('GET', '/api/fridge/for-recipe/sanbei_ji', { cookie: adminCookie });
    assert.deepEqual(forRecipe.json.items, ['雞肉']);
    const rm = await req('POST', '/api/fridge/remove', { cookie: adminCookie, body: { items: ['雞肉'] } });
    assert.deepEqual(rm.json.removed, ['雞肉']);

    // 個人筆記與做菜日誌隔離
    await req('PUT', '/api/recipes/baicai_lu/state', {
      cookie: adminCookie,
      body: { scale: 1.5, checked_steps: [1, 2], personal_note: '站長私房備註', is_favorite: true },
    });
    await req('POST', '/api/recipes/baicai_lu/logs', {
      cookie: adminCookie,
      body: { cooked_date: '2026-12-10', rating: 5, notes: '非常下飯', servings_used: 1.5 },
    });
    const stA = await req('GET', '/api/recipes/baicai_lu/state', { cookie: adminCookie });
    const stB = await req('GET', '/api/recipes/baicai_lu/state', { cookie: cookieB });
    assert.equal(stA.json.state.personal_note, '站長私房備註');
    assert.equal(stA.json.logs.length, 1);
    assert.equal(stB.json.state.personal_note, '');
    assert.equal(stB.json.logs.length, 0);

    // 食譜清單、搜尋與 30 分鐘上桌篩選（比對實際資料庫上架數）
    const dbPubCount = (sqlite.prepare('SELECT COUNT(*) AS n FROM recipes WHERE is_published = 1 AND is_dish = 1').get() as { n: number }).n;
    const dbQ30Count = (sqlite.prepare('SELECT COUNT(*) AS n FROM recipes WHERE is_published = 1 AND is_dish = 1 AND total_min IS NOT NULL AND total_min <= 30').get() as { n: number }).n;
    const all = await req('GET', '/api/recipes?pageSize=24');
    assert.equal(all.status, 200);
    assert.ok(dbPubCount >= 300);
    assert.equal(all.json.total, dbPubCount);
    const q30 = await req('GET', '/api/recipes?quick=30&pageSize=60');
    assert.equal(q30.json.total, dbQ30Count);
    const rdVar = await req('GET', '/recipes/kele_jichi');
    assert.equal(rdVar.status, 301);
    assert.equal(rdVar.headers.get('location'), '/recipes/lu_jitui#also-h');
  });

  await testSection('7) 測試 /api/bootstrap、快取標頭隔離與 /sw.js 安全策略...', async () => {
    const bootGuest = await req('GET', '/api/bootstrap');
    assert.equal(bootGuest.status, 200);
    assert.equal(bootGuest.json.auth, null);
    assert.equal(typeof bootGuest.json.meta.registrationEnabled, 'boolean');
    assert.equal(typeof bootGuest.json.meta.googleEnabled, 'boolean');

    const bootAuthed = await req('GET', '/api/bootstrap', { cookie: adminCookie });
    assert.equal(bootAuthed.status, 200);
    assert.equal(bootAuthed.json.auth.user.display_name, '振達站長');
    assert.deepEqual(bootAuthed.json.menuCard.state.selected_slugs, ['baicai_lu', 'sanbei_ji']);

    // 公開頁帶 cookie 仍為公開快取且不含個人資訊
    for (const p of ['/', '/recipes/baicai_lu', '/conversions', '/privacy', '/terms']) {
      const r = await req('GET', p, { cookie: adminCookie });
      assert.equal(r.status, 200);
      const cc = r.headers.get('cache-control') || '';
      assert.ok(cc.includes('public') && cc.includes('s-maxage=3600'), `${p} 公開頁快取標頭異常：${cc}`);
      assert.ok(!r.text.includes('振達站長'), `${p} 不得洩漏登入者名稱`);
    }

    // /account 未登入 private, no-store 且無 #zd-boot
    const acctOut = await req('GET', '/account');
    assert.equal(acctOut.status, 200);
    assert.equal(acctOut.headers.get('cache-control'), 'private, no-store');
    assert.ok(!acctOut.text.includes('id="zd-boot"'));

    // /sw.js 版本升至 zd-v2-auth-1，不快取 /explore、/menu、/fridge、/admin、/account，且 precache 全回 200
    const sw = await req('GET', '/sw.js');
    assert.equal(sw.status, 200);
    assert.ok((sw.headers.get('content-type') || '').includes('application/javascript'));
    assert.equal(sw.headers.get('cache-control'), 'no-cache');
    assert.ok(sw.text.includes('zd-v2-auth-1'), '/sw.js CACHE_VERSION 應升至 zd-v2-auth-1');
    assert.ok(!sw.text.includes("'/menu',\n") && !sw.text.includes("url.pathname.startsWith('/explore/')"), '/sw.js 不應再快取 /menu 或 /explore/');
    const preBlock = (sw.text.match(/const PRECACHE_URLS = \[([\s\S]*?)\];/) || ['', ''])[1];
    const preUrls = [...preBlock.matchAll(/'(\/[^']+)'/g)].map((m) => m[1]);
    assert.ok(preUrls.length >= 10);
    for (const u of preUrls) {
      const pr = await req('GET', u);
      assert.equal(pr.status, 200, `sw.js precache ${u} 應回 200，實得 ${pr.status}`);
    }
  });

  console.log(`\n✅ 全部 ${passedCount} 大項端到端整合測試通過！`);
}

runTests()
  .catch((err) => {
    console.error('❌ 測試失敗：', err);
    process.exitCode = 1;
  })
  .finally(() => {
    sqlite.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
