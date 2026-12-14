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

    // /sw.js 版本升至 zd-v2-gypsum-shop-3，不快取 /explore、/menu、/fridge、/admin、/account，且 precache 全回 200
    const sw = await req('GET', '/sw.js');
    assert.equal(sw.status, 200);
    assert.ok((sw.headers.get('content-type') || '').includes('application/javascript'));
    assert.equal(sw.headers.get('cache-control'), 'no-cache');
    assert.ok(sw.text.includes('zd-v2-gypsum-shop-3'), '/sw.js CACHE_VERSION 應升至 zd-v2-gypsum-shop-3');
    assert.ok(!sw.text.includes('?v=8'), '/sw.js PRECACHE_URLS 不應殘留 ?v=8');
    assert.ok(!sw.text.includes("'/menu',\n") && !sw.text.includes("url.pathname.startsWith('/explore/')"), '/sw.js 不應再快取 /menu 或 /explore/');
    const preBlock = (sw.text.match(/const PRECACHE_URLS = \[([\s\S]*?)\];/) || ['', ''])[1];
    const preUrls = [...preBlock.matchAll(/'(\/[^']+)'/g)].map((m) => m[1]);
    assert.ok(preUrls.length >= 10);
    for (const u of preUrls) {
      const pr = await req('GET', u);
      assert.equal(pr.status, 200, `sw.js precache ${u} 應回 200，實得 ${pr.status}`);
    }
  });

  await testSection('8) 測試已登入帳號綁定 Google（mode=link、舊帳號升級 super_admin、衝突防護、關註冊可綁、session 驗證）...', async () => {
    function makeLinkGoogleEnv(userinfo: Record<string, unknown>, extra: Partial<Env> = {}): Env {
      return {
        ...baseEnv,
        GOOGLE_CLIENT_ID: 'mock-link-client-id',
        GOOGLE_CLIENT_SECRET: 'mock-link-client-secret',
        ...extra,
        __fetch: async (input: RequestInfo | URL) => {
          const u = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
          if (u.includes('oauth2.googleapis.com/token')) {
            return new Response(JSON.stringify({ access_token: 'mock_link_access_tok' }), {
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
          throw new Error('Unexpected fetch in link test: ' + u);
        },
      };
    }

    async function startLink(customEnv: Env, sessionCookie: string) {
      const st = await req('GET', '/api/auth/google/start?mode=link', { cookie: sessionCookie, customEnv });
      assert.equal(st.status, 302);
      const loc = new URL(st.headers.get('location')!);
      assert.equal(loc.origin, 'https://accounts.google.com');
      const stateVal = loc.searchParams.get('state')!;
      const oauthCookie = extractCookie(st, 'zd_google_oauth');
      assert.ok(oauthCookie.startsWith('zd_google_oauth='));
      return { stateVal, oauthCookie };
    }

    // (g) 未設憑證 start?mode=link → 302 /account?google=disabled，絕不 500，且不設 state cookie
    const noCredLink = await req('GET', '/api/auth/google/start?mode=link', {
      cookie: adminCookie,
      envOverride: { GOOGLE_CLIENT_ID: '', GOOGLE_CLIENT_SECRET: '' },
    });
    assert.equal(noCredLink.status, 302);
    assert.equal(noCredLink.headers.get('location'), '/account?google=disabled');
    assert.equal(
      noCredLink.setCookies.some((c) => c.startsWith('zd_google_oauth=')),
      false,
      '未設憑證不應建立 state cookie'
    );

    // (e) 未登入 start?mode=link → 302 /account?reason=login&next=/account 且不得建立 state cookie
    const guestLinkEnv = makeLinkGoogleEnv({ sub: 'g-unused', email: 'unused@example.com', email_verified: true });
    const guestLinkStart = await req('GET', '/api/auth/google/start?mode=link', { customEnv: guestLinkEnv });
    assert.equal(guestLinkStart.status, 302);
    assert.equal(guestLinkStart.headers.get('location'), '/account?reason=login&next=/account');
    assert.equal(
      guestLinkStart.setCookies.some((c) => c.startsWith('zd_google_oauth=')),
      false,
      '未登入呼叫 start?mode=link 不得建立 state cookie'
    );

    // 建立舊帳號（無 email、已有家庭、收藏 user_recipe_state 與做菜紀錄 cook_logs）
    const legacyUserId = 'u_legacy_link_01';
    const legacyHhId = 'hh_legacy_link_01';
    const legacyPwHash = await hashPassword('legacypass123');
    const legacyNow = '2026-01-15T00:00:00.000Z';
    sqlite
      .prepare(
        `INSERT INTO users (id, username, display_name, email, password_hash, google_sub, role, status, active_household_id, created_at)
         VALUES (?, ?, ?, NULL, ?, NULL, 'user', 'active', ?, ?)`
      )
      .run(legacyUserId, 'legacy_derek', '老帳號振達', legacyPwHash, legacyHhId, legacyNow);
    sqlite
      .prepare('INSERT INTO households (id, name, invite_code, created_by, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(legacyHhId, '老振達廚房家', 'LEGC-7788', legacyUserId, legacyNow);
    sqlite
      .prepare('INSERT INTO household_members (household_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)')
      .run(legacyHhId, legacyUserId, 'owner', legacyNow);
    sqlite
      .prepare(
        `INSERT INTO user_recipe_state (user_id, recipe_slug, scale, checked_steps_json, personal_note, is_favorite, updated_at)
         VALUES (?, ?, 2.0, '[1,3]', '老帳號收藏秘方', 1, ?)`
      )
      .run(legacyUserId, 'sanbei_ji', legacyNow);
    sqlite
      .prepare(
        `INSERT INTO cook_logs (id, user_id, recipe_slug, cooked_date, rating, notes, servings_used, created_at, updated_at)
         VALUES (?, ?, ?, '2026-02-01', 5, '老紀錄香氣十足', 2, ?, ?)`
      )
      .run('log_legacy_01', legacyUserId, 'sanbei_ji', legacyNow, legacyNow);

    const legacyLogin = await req('POST', '/api/auth/login', {
      body: { identifier: 'legacy_derek', password: 'legacypass123' },
    });
    assert.equal(legacyLogin.status, 200);
    const legacyCookie = extractCookie(legacyLogin);

    // (h) 綁定前 /api/auth/me 回傳 googleLinked=false
    const meBefore = await req('GET', '/api/auth/me', {
      cookie: legacyCookie,
      customEnv: makeLinkGoogleEnv({}, { SUPER_ADMIN_EMAIL: 'derekinyp@gmail.com' }),
    });
    assert.equal(meBefore.status, 200);
    assert.equal(meBefore.json.googleLinked, false);
    assert.equal(meBefore.json.googleEmail, null);
    assert.equal(meBefore.json.googleEnabled, true);
    assert.equal(meBefore.json.user.role, 'user');
    assert.equal((await req('GET', '/admin', { cookie: legacyCookie, envOverride: { SUPER_ADMIN_EMAIL: 'derekinyp@gmail.com' } })).status, 403);

    // (a) 舊帳號以 SUPER_ADMIN_EMAIL=derekinyp@gmail.com 環境、mock Google 回傳該 email（故意混大小寫）走 mode=link
    const derekEnv = makeLinkGoogleEnv(
      { sub: 'g-sub-derek-001', email: 'DerekInYP@Gmail.com', email_verified: true, name: 'Derek Chen' },
      { SUPER_ADMIN_EMAIL: 'other@example.com, derekinyp@gmail.com' }
    );
    const sDerek = await startLink(derekEnv, legacyCookie);
    const cbDerek = await req('GET', `/api/auth/google/callback?code=ok_derek&state=${sDerek.stateVal}`, {
      cookie: `${legacyCookie}; ${sDerek.oauthCookie}`,
      customEnv: derekEnv,
    });
    assert.equal(cbDerek.status, 302);
    assert.equal(cbDerek.headers.get('location'), '/account?google=linked');

    // 驗證資料庫與 API：google_sub 與小寫 email 寫入、升 super_admin + active、家庭與收藏與做菜日誌完整保留、可進 /admin
    const derekRow = sqlite
      .prepare('SELECT id, username, email, google_sub, role, status, active_household_id FROM users WHERE id = ?')
      .get(legacyUserId) as any;
    assert.equal(derekRow.google_sub, 'g-sub-derek-001');
    assert.equal(derekRow.email, 'derekinyp@gmail.com');
    assert.equal(derekRow.role, 'super_admin');
    assert.equal(derekRow.status, 'active');
    assert.equal(derekRow.active_household_id, legacyHhId);

    const hmRow = sqlite
      .prepare('SELECT household_id, role FROM household_members WHERE user_id = ?')
      .get(legacyUserId) as any;
    assert.equal(hmRow.household_id, legacyHhId);
    assert.equal(hmRow.role, 'owner');

    const favRow = sqlite
      .prepare('SELECT is_favorite, personal_note, scale FROM user_recipe_state WHERE user_id = ? AND recipe_slug = ?')
      .get(legacyUserId, 'sanbei_ji') as any;
    assert.equal(favRow.is_favorite, 1);
    assert.equal(favRow.personal_note, '老帳號收藏秘方');
    assert.equal(favRow.scale, 2);

    const logRow = sqlite
      .prepare('SELECT id, notes, rating FROM cook_logs WHERE user_id = ?')
      .get(legacyUserId) as any;
    assert.equal(logRow.id, 'log_legacy_01');
    assert.equal(logRow.notes, '老紀錄香氣十足');

    // (h) 綁定後 /api/auth/me 回傳 googleLinked=true 與已綁定 Email、原 session 直接可進 /admin
    const meAfter = await req('GET', '/api/auth/me', { cookie: legacyCookie, customEnv: derekEnv });
    assert.equal(meAfter.status, 200);
    assert.equal(meAfter.json.googleLinked, true);
    assert.equal(meAfter.json.googleEmail, 'derekinyp@gmail.com');
    assert.equal(meAfter.json.user.role, 'super_admin');
    assert.equal(meAfter.json.user.status, 'active');
    assert.equal(meAfter.json.user.auth_method, 'both');
    assert.equal(meAfter.json.household.id, legacyHhId);
    assert.equal((await req('GET', '/admin', { cookie: legacyCookie, customEnv: derekEnv })).status, 200);
    assert.equal((await req('GET', '/api/admin/overview', { cookie: legacyCookie, customEnv: derekEnv })).status, 200);

    // 準備另一組普通已登入帳號供衝突／關註冊／session 不符測試
    const otherUserId = 'u_legacy_link_02';
    const otherPwHash = await hashPassword('otherpass123');
    sqlite
      .prepare(
        `INSERT INTO users (id, username, display_name, email, password_hash, google_sub, role, status, active_household_id, created_at)
         VALUES (?, ?, ?, ?, ?, NULL, 'user', 'active', NULL, ?)`
      )
      .run(otherUserId, 'other_cook_link', '另一位主廚', 'other_cook@example.com', otherPwHash, legacyNow);
    const otherLogin = await req('POST', '/api/auth/login', {
      body: { identifier: 'other_cook_link', password: 'otherpass123' },
    });
    assert.equal(otherLogin.status, 200);
    const otherCookie = extractCookie(otherLogin);

    // (b) google_sub 已被另一帳號使用 → 拒絕 link_conflict，且兩帳號皆未被改
    const subConflictEnv = makeLinkGoogleEnv({
      sub: 'g-sub-derek-001',
      email: 'brand_new_email@example.com',
      email_verified: true,
      name: '撞 sub',
    });
    const sSubConf = await startLink(subConflictEnv, otherCookie);
    const cbSubConf = await req('GET', `/api/auth/google/callback?code=subconf&state=${sSubConf.stateVal}`, {
      cookie: `${otherCookie}; ${sSubConf.oauthCookie}`,
      customEnv: subConflictEnv,
    });
    assert.equal(cbSubConf.status, 302);
    assert.equal(cbSubConf.headers.get('location'), '/account?google=error&reason=link_conflict');

    const otherAfterSub = sqlite.prepare('SELECT email, google_sub, role FROM users WHERE id = ?').get(otherUserId) as any;
    assert.equal(otherAfterSub.email, 'other_cook@example.com');
    assert.equal(otherAfterSub.google_sub, null);
    assert.equal(otherAfterSub.role, 'user');
    const derekAfterSub = sqlite.prepare('SELECT email, google_sub, role FROM users WHERE id = ?').get(legacyUserId) as any;
    assert.equal(derekAfterSub.email, 'derekinyp@gmail.com');
    assert.equal(derekAfterSub.google_sub, 'g-sub-derek-001');

    // (c) email（不分大小寫）已被另一帳號使用 → 拒絕 link_conflict，且兩帳號皆未被改
    const emailConflictEnv = makeLinkGoogleEnv({
      sub: 'g-sub-brand-new-999',
      email: 'DEREKINYP@GMAIL.COM',
      email_verified: true,
      name: '撞 email',
    });
    const sEmailConf = await startLink(emailConflictEnv, otherCookie);
    const cbEmailConf = await req('GET', `/api/auth/google/callback?code=emconf&state=${sEmailConf.stateVal}`, {
      cookie: `${otherCookie}; ${sEmailConf.oauthCookie}`,
      customEnv: emailConflictEnv,
    });
    assert.equal(cbEmailConf.status, 302);
    assert.equal(cbEmailConf.headers.get('location'), '/account?google=error&reason=link_conflict');

    const otherAfterEmail = sqlite.prepare('SELECT email, google_sub, role FROM users WHERE id = ?').get(otherUserId) as any;
    assert.equal(otherAfterEmail.email, 'other_cook@example.com');
    assert.equal(otherAfterEmail.google_sub, null);
    const derekAfterEmail = sqlite.prepare('SELECT email, google_sub, role FROM users WHERE id = ?').get(legacyUserId) as any;
    assert.equal(derekAfterEmail.google_sub, 'g-sub-derek-001');

    // (f) state.user_id 與目前 session 不符（或無 session）→ 拒絕 reason=link_session，帳號不被改
    const mismatchEnv = makeLinkGoogleEnv({
      sub: 'g-sub-mismatch-01',
      email: 'mismatch_ok@example.com',
      email_verified: true,
      name: '換人測試',
    });
    const sMismatch = await startLink(mismatchEnv, otherCookie);
    // 用 legacyCookie（不同 user_id）帶 otherCookie 建出來的 state 回呼
    const cbMismatch = await req('GET', `/api/auth/google/callback?code=mis&state=${sMismatch.stateVal}`, {
      cookie: `${legacyCookie}; ${sMismatch.oauthCookie}`,
      customEnv: mismatchEnv,
    });
    assert.equal(cbMismatch.status, 302);
    assert.equal(cbMismatch.headers.get('location'), '/account?google=error&reason=link_session');
    // 完全不帶 session cookie 回呼
    const sNoSess = await startLink(mismatchEnv, otherCookie);
    const cbNoSess = await req('GET', `/api/auth/google/callback?code=nosess&state=${sNoSess.stateVal}`, {
      cookie: sNoSess.oauthCookie,
      customEnv: mismatchEnv,
    });
    assert.equal(cbNoSess.status, 302);
    assert.equal(cbNoSess.headers.get('location'), '/account?google=error&reason=link_session');
    const otherAfterMis = sqlite.prepare('SELECT email, google_sub FROM users WHERE id = ?').get(otherUserId) as any;
    assert.equal(otherAfterMis.google_sub, null);

    // (d) 關閉全站註冊時，既有登入帳號仍可完成 Google 綁定
    const closeReg = await req('POST', '/api/admin/settings/registration', {
      cookie: adminCookie,
      body: { enabled: false },
    });
    assert.equal(closeReg.status, 200);
    try {
      const closedLinkEnv = makeLinkGoogleEnv({
        sub: 'g-sub-other-ok-02',
        email: 'Other_Linked_OK@Example.com',
        email_verified: true,
        name: '關註冊照樣綁定',
      });
      const sClosedOk = await startLink(closedLinkEnv, otherCookie);
      const cbClosedOk = await req('GET', `/api/auth/google/callback?code=closedok&state=${sClosedOk.stateVal}`, {
        cookie: `${otherCookie}; ${sClosedOk.oauthCookie}`,
        customEnv: closedLinkEnv,
      });
      assert.equal(cbClosedOk.status, 302);
      assert.equal(cbClosedOk.headers.get('location'), '/account?google=linked');

      const otherLinked = sqlite.prepare('SELECT email, google_sub, role, status FROM users WHERE id = ?').get(otherUserId) as any;
      assert.equal(otherLinked.google_sub, 'g-sub-other-ok-02');
      assert.equal(otherLinked.email, 'other_linked_ok@example.com');
      assert.equal(otherLinked.role, 'user');
      assert.equal(otherLinked.status, 'active');

      const meOther = await req('GET', '/api/auth/me', { cookie: otherCookie, customEnv: closedLinkEnv });
      assert.equal(meOther.json.googleLinked, true);
      assert.equal(meOther.json.googleEmail, 'other_linked_ok@example.com');
    } finally {
      await req('POST', '/api/admin/settings/registration', {
        cookie: adminCookie,
        body: { enabled: true },
      });
    }

    // 補充邊界：disabled 帳號拒絕 start?mode=link 且不設 state cookie；email_verified=false 拒絕綁定；pending 帳號可綁定
    const disLinkId = 'u_disabled_link_01';
    sqlite
      .prepare(
        `INSERT INTO users (id, username, display_name, email, password_hash, google_sub, role, status, active_household_id, created_at)
         VALUES (?, ?, ?, ?, ?, NULL, 'user', 'disabled', NULL, ?)`
      )
      .run(disLinkId, 'disabled_link_u', '停用測試', 'disabled_link@example.com', otherPwHash, legacyNow);
    sqlite
      .prepare(
        "INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, '2099-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')"
      )
      .run(await sha256Hex('tok_dis_link'), disLinkId);
    const disLinkStart = await req('GET', '/api/auth/google/start?mode=link', {
      cookie: 'zd_session=tok_dis_link',
      customEnv: guestLinkEnv,
    });
    assert.equal(disLinkStart.status, 302);
    assert.equal(disLinkStart.headers.get('location'), '/account?reason=disabled');
    assert.equal(
      disLinkStart.setCookies.some((c) => c.startsWith('zd_google_oauth=')),
      false,
      'disabled 帳號不得建立 state cookie'
    );

    const pendLinkId = 'u_pending_link_01';
    sqlite
      .prepare(
        `INSERT INTO users (id, username, display_name, email, password_hash, google_sub, role, status, active_household_id, created_at)
         VALUES (?, ?, ?, ?, ?, NULL, 'user', 'pending', NULL, ?)`
      )
      .run(pendLinkId, 'pending_link_u', '待審綁定', 'pending_link@example.com', otherPwHash, legacyNow);
    const pendLogin = await req('POST', '/api/auth/login', {
      body: { identifier: 'pending_link_u', password: 'otherpass123' },
    });
    assert.equal(pendLogin.status, 200);
    const pendCookie = extractCookie(pendLogin);

    const unvLinkEnv = makeLinkGoogleEnv({
      sub: 'g-sub-unv-link',
      email: 'unv_link@example.com',
      email_verified: false,
      name: '未驗證信箱',
    });
    const sUnvLink = await startLink(unvLinkEnv, pendCookie);
    const cbUnvLink = await req('GET', `/api/auth/google/callback?code=unv&state=${sUnvLink.stateVal}`, {
      cookie: `${pendCookie}; ${sUnvLink.oauthCookie}`,
      customEnv: unvLinkEnv,
    });
    assert.equal(cbUnvLink.status, 302);
    assert.equal(cbUnvLink.headers.get('location'), '/account?google=error&reason=email_unverified');
    assert.equal((sqlite.prepare('SELECT google_sub FROM users WHERE id = ?').get(pendLinkId) as any).google_sub, null);

    const pendOkEnv = makeLinkGoogleEnv({
      sub: 'g-sub-pend-ok-01',
      email: 'pending_linked_ok@example.com',
      email_verified: true,
      name: '待審綁定成功',
    });
    const sPendOk = await startLink(pendOkEnv, pendCookie);
    const cbPendOk = await req('GET', `/api/auth/google/callback?code=pok&state=${sPendOk.stateVal}`, {
      cookie: `${pendCookie}; ${sPendOk.oauthCookie}`,
      customEnv: pendOkEnv,
    });
    assert.equal(cbPendOk.status, 302);
    assert.equal(cbPendOk.headers.get('location'), '/account?google=linked');
    const pendRow = sqlite.prepare('SELECT email, google_sub, status FROM users WHERE id = ?').get(pendLinkId) as any;
    assert.equal(pendRow.google_sub, 'g-sub-pend-ok-01');
    assert.equal(pendRow.email, 'pending_linked_ok@example.com');
    assert.equal(pendRow.status, 'pending', '非 SUPER_ADMIN 的 pending 帳號綁定後仍應維持 pending');
  });

  await testSection('9) 測試清冰箱顯示層用詞對齊與舊名稱相容、頁尾對齊樣式、super_admin 首幀前管理後台連結...', async () => {
    // 9a. /fridge SSR 與 /api/fridge/state 常用食材不含分類學詞彙與重複項
    const fridgePage = await req('GET', '/fridge', { cookie: adminCookie });
    assert.equal(fridgePage.status, 200);
    const quickUl = (fridgePage.text.match(/<ul class="fr-quick" id="fr-quick">([\s\S]*?)<p class="finder-tip" id="fr-haveempty"/) || ['', ''])[1];
    const quickLabels = [...quickUl.matchAll(/data-name="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(quickLabels.length >= 20, '常用食材膠囊數量異常');
    assert.equal(new Set(quickLabels).size, quickLabels.length, '常用食材膠囊不得重複');
    for (const bad of ['頭足類', '貝類', '菇類']) {
      assert.ok(!quickLabels.includes(bad), `/fridge SSR 常用食材不應出現「${bad}」`);
    }
    for (const lbl of quickLabels) {
      assert.ok(!lbl.endsWith('類'), `常用食材不應含「○○類」詞彙：${lbl}`);
      assert.ok(!/甲魚|鱉|青蛙|田雞|蛙|蟲|蛹|蟬|蠶|蟋蟀|蝗/.test(lbl), `常用食材不得含禁收詞：${lbl}`);
    }
    assert.ok(quickLabels.includes('中卷') && quickLabels.includes('蚵仔') && quickLabels.includes('冬菇'), '常用食材應含 中卷、蚵仔、冬菇');
    const quickGroupHtml = [...quickUl.matchAll(/<li class="fr-q-group"><span class="fr-q-label">([^<]+)<\/span><ul class="fr-q-items">([\s\S]*?)<\/ul><\/li>/g)];
    const expectedGroups = ['肉品', '海鮮', '豆製品', '其他常用'];
    assert.deepEqual(quickGroupHtml.map((m) => m[1]), expectedGroups, '常用食材四組標籤順序錯誤');
    const expectedQuickOrder = [
      ['豬肉','雞肉','五花肉','牛肉','雞腿','豬絞肉','雞胸肉','香腸','培根片','火腿'],
      ['蝦','黃魚','鱔魚清肉','中卷','白肉魚片','蛤蜊','蚵仔','貽貝'],
      ['豆腐','板豆腐','嫩豆腐','豆干','豆腐皮','炸豆包'],
      ['雞蛋','馬鈴薯','米','麵條','義大利麵','番茄','冬菇','大白菜'],
    ];
    assert.deepEqual(quickGroupHtml.map((m) => [...m[2].matchAll(/data-name="([^"]+)"/g)].map((x) => x[1])), expectedQuickOrder, '常用食材組內排序錯誤');

    const fridgeState = await req('GET', '/api/fridge/state', { cookie: adminCookie });
    assert.equal(fridgeState.status, 200);
    const fdata = fridgeState.json.data;
    const entryNames = fdata.entries.map((e: any) => e.n);
    assert.equal(new Set(entryNames).size, entryNames.length, 'entries 不可有同名重複項');
    for (const bad of ['頭足類', '貝類', '菇類']) {
      assert.ok(!entryNames.includes(bad), `entries 不應再出現「${bad}」`);
    }
    const apiQuickLabels = fdata.quick.map((idx: number) => fdata.entries[idx]?.n);
    assert.deepEqual(apiQuickLabels, quickLabels, 'SSR 與 API 常用食材順序與名稱必須完全一致');
    const quickCounts: Record<string, number> = {};
    for (const group of expectedQuickOrder) for (const name of group) {
      const entry = fdata.entries.find((e: any) => e.n === name);
      const count = fdata.dishes.filter((dish: any) => {
        const needed = new Set((dish.N || []).flatMap((key: string) => fdata.needs[key]?.c || []));
        return entry.cv.some((key: string) => needed.has(key));
      }).length;
      quickCounts[name] = count;
    }
    assert.deepEqual(expectedQuickOrder.map((g) => g.map((n) => quickCounts[n])), [
      [89,59,38,35,33,25,23,4,2,1], [31,13,12,10,9,9,6,3], [15,8,7,4,4,3], [26,24,21,15,12,10,9,8],
    ], '常用食材道數應符合主料需求交集的本機資料量測');

    // 9b. 配對與輸入建議驗證（中卷／蚵仔／冬菇）
    const frCtx: any = { window: {} };
    frCtx.window = frCtx;
    vm.createContext(frCtx);
    vm.runInContext(fs.readFileSync(path.resolve(__dirname, '..', 'public', 'assets', 'fridge.js'), 'utf8'), frCtx);
    vm.runInContext(fs.readFileSync(path.resolve(__dirname, '..', 'public', 'app', 'common.js'), 'utf8'), frCtx);
    const ZF = frCtx.ZDFridge;
    const ZA = frCtx.ZDApp;

    const squidIdx = entryNames.indexOf('中卷');
    const oysterIdx = entryNames.indexOf('蚵仔');
    const mushIdx = entryNames.indexOf('冬菇');
    assert.ok(squidIdx >= 0 && oysterIdx >= 0 && mushIdx >= 0);

    const squidDishes = ZF.match(fdata, [squidIdx]).flat().map((d: any) => d.n);
    for (const want of ['芹菜炒中卷', '白灼中卷佐五味醬', '客家小炒', '西班牙炸魷魚圈', '加利西亞章魚']) {
      assert.ok(squidDishes.includes(want), `點「中卷」應找到「${want}」，實得：${squidDishes.join('、')}`);
    }
    const oysterDishes = ZF.match(fdata, [oysterIdx]).flat().map((d: any) => d.n);
    for (const want of ['蚵仔麵線', '蚵仔煎', '蚵嗲']) {
      assert.ok(oysterDishes.includes(want), `點「蚵仔」應找到「${want}」，實得：${oysterDishes.join('、')}`);
    }
    const mushDishes = ZF.match(fdata, [mushIdx]).flat().map((d: any) => d.n);
    assert.ok(mushDishes.length >= 1, `點「冬菇」應能配對到菜，實得 ${mushDishes.length} 道`);
    for (const name of ['板豆腐','培根片','白肉魚片','中卷','蚵仔','貽貝','炸豆包','香腸']) {
      const idx = entryNames.indexOf(name);
      assert.ok(idx >= 0, `常用食材「${name}」必須是獨立 entry`);
      const matched = ZF.match(fdata, [idx]).flat();
      assert.ok(matched.length > 0, `點「${name}」應至少命中一道菜`);
    }
    const css = fs.readFileSync(path.resolve(__dirname, '..', 'public', 'app', 'app.css'), 'utf8');
    assert.match(css, /body\.zd main\.wrap\s*\{[^}]*padding-bottom:\s*16px/s, '桌機短頁 wrap 底距應收至 16px');
    assert.match(css, /body\.zd main\.wrap\s*\{[^}]*padding-bottom:\s*12px/s, '手機短頁 wrap 底距應收至 12px');
    assert.match(css, /body\.has-dock\s*\{[^}]*padding-bottom:\s*calc\(76px/s, '食譜頁 dock 底部空間需保留');

    for (const term of ['頭足類', '透抽', '小卷', '花枝', '魷魚']) {
      const hits = ZF.suggest(fdata, term, {}).map((i: number) => fdata.entries[i].n);
      assert.ok(hits.includes('中卷'), `搜尋「${term}」應找到「中卷」，實得：${hits.join('、')}`);
      assert.equal(hits.filter((n: string) => n === '中卷').length, 1, `搜尋「${term}」不可重複出現「中卷」`);
    }
    for (const term of ['貝類', '牡蠣', '鮮蚵']) {
      const hits = ZF.suggest(fdata, term, {}).map((i: number) => fdata.entries[i].n);
      assert.ok(hits.includes('蚵仔'), `搜尋「${term}」應找到「蚵仔」`);
      assert.equal(hits.filter((n: string) => n === '蚵仔').length, 1);
    }
    for (const term of ['菇類', '乾香菇']) {
      const hits = ZF.suggest(fdata, term, {}).map((i: number) => fdata.entries[i].n);
      assert.ok(hits.includes('冬菇'), `搜尋「${term}」應找到「冬菇」`);
      assert.equal(hits.filter((n: string) => n === '冬菇').length, 1);
    }

    // 9c. 舊名稱相容：D1 既有 fridge_items、PUT /api/fridge/state、/api/bootstrap 與 /menu 交叉比對
    const adminHhId = createHh.json.household.id;
    sqlite.prepare('DELETE FROM fridge_items WHERE household_id = ?').run(adminHhId);
    sqlite.prepare('INSERT INTO fridge_items (household_id, entry_name, added_by, added_at) VALUES (?, ?, ?, ?)').run(adminHhId, '頭足類', 'test', '2026-12-10T00:00:00.000Z');
    sqlite.prepare('INSERT INTO fridge_items (household_id, entry_name, added_by, added_at) VALUES (?, ?, ?, ?)').run(adminHhId, '貝類', 'test', '2026-12-11T00:00:00.000Z');
    sqlite.prepare('INSERT INTO fridge_items (household_id, entry_name, added_by, added_at) VALUES (?, ?, ?, ?)').run(adminHhId, '菇類', 'test', '2026-12-12T00:00:00.000Z');

    const stLegacy = await req('GET', '/api/fridge/state', { cookie: adminCookie });
    assert.deepEqual(stLegacy.json.items, ['中卷', '蚵仔', '冬菇'], '舊 D1 冰箱項目載入應自動轉為新名稱');
    assert.equal(stLegacy.json.item_times['中卷'], '2026-12-10T00:00:00.000Z', '舊名稱入庫時間應保留至新名稱');

    const bootLegacy = await req('GET', '/api/bootstrap', { cookie: adminCookie });
    assert.deepEqual(bootLegacy.json.fridge.items, ['中卷', '蚵仔', '冬菇'], '/api/bootstrap 冰箱項目應轉為新名稱');

    const putLegacy = await req('PUT', '/api/fridge/state', { cookie: adminCookie, body: { items: ['頭足類', '中卷', '貝類', '菇類'] } });
    assert.equal(putLegacy.status, 200);
    assert.deepEqual(putLegacy.json.items, ['中卷', '蚵仔', '冬菇'], 'PUT /api/fridge/state 收到舊名稱應正規化並去重');

    const fIdx = ZA.buildFridgeIndex(fdata, ['頭足類', '貝類', '菇類']);
    assert.equal(ZA.fridgeMatchRow(fIdx, {}, { ci: 'ing/squid', name: '中卷' }), true, '/menu 比對舊名頭足類應命中中卷');
    assert.equal(ZA.fridgeMatchRow(fIdx, {}, { ci: 'ing/oyster', name: '蚵仔' }), true, '/menu 比對舊名貝類應命中蚵仔');
    assert.equal(ZA.fridgeMatchRow(fIdx, {}, { ci: 'ing/dried_shiitake', name: '冬菇' }), true, '/menu 比對舊名菇類應命中冬菇');

    // 9d. 頁尾對齊樣式檢查
    const appCss = fs.readFileSync(path.resolve(__dirname, '..', 'public', 'app', 'app.css'), 'utf8');
    assert.ok(appCss.includes('body.zd .zd-footer') && appCss.includes('max-width: 960px'), 'app.css 應將 .zd-footer 對齊 960px');

    // 9e. super_admin 首幀前同步腳本插入管理後台；一般使用者／pending／訪客不得顯示；公開頁 HTML 不外洩角色
    const loginRegular = await req('POST', '/api/auth/login', { body: { identifier: 'inv_user_1', password: 'password123' } });
    const regularCookie = extractCookie(loginRegular);

    for (const p of ['/fridge', '/menu', '/account', '/admin', '/explore/basics']) {
      const rAdm = await req('GET', p, { cookie: adminCookie });
      assert.equal(rAdm.status, 200);
      assert.ok(rAdm.text.includes('data-admin-link') && rAdm.text.includes('管理後台'), `${p} 頂欄首幀腳本應包含管理後台插入邏輯`);
      assert.ok(rAdm.text.includes('"role":"super_admin"'), `${p} super_admin 的 #zd-boot 應帶 super_admin`);
    }

    // 模擬瀏覽器執行 TOPBAR_SNAP_SCRIPT：驗證 active super_admin 會插入 1 個管理後台連結，一般使用者／pending／訪客皆不會
    function runTopbarSnap(htmlText: string, snapJson: string | null, pathname = '/fridge'): { adminLinks: number; acctLoggedIn: boolean } {
      const bootM = htmlText.match(/<script id="zd-boot" type="application\/json">([\s\S]*?)<\/script>/);
      const topM = htmlText.match(/<\/header><script>([\s\S]*?)<\/script>/);
      assert.ok(topM, '頁面必須包含緊接在 </header> 後的 TOPBAR_SNAP_SCRIPT');
      const created: any[] = [];
      const acctEl: any = {
        classList: { add: (c: string) => { if (c === 'is-in') acctEl._in = true; } },
        _in: false,
        title: '',
        textContent: '',
        setAttribute: () => {},
        appendChild: () => {},
      };
      const barEl: any = {
        children: [acctEl],
        querySelector: (sel: string) => {
          if (sel === '[data-admin-link]') return barEl.children.find((c: any) => c.attrs?.['data-admin-link']) || null;
          if (sel === '[data-acct]') return acctEl;
          return null;
        },
        insertBefore: (el: any, ref: any) => {
          const i = barEl.children.indexOf(ref);
          if (i >= 0) barEl.children.splice(i, 0, el);
          else barEl.children.push(el);
          created.push(el);
        },
        appendChild: (el: any) => {
          barEl.children.push(el);
          created.push(el);
        },
      };
      const sandbox: any = {
        location: { pathname },
        localStorage: { getItem: (k: string) => (k === 'zd-snap-v1' ? snapJson : null) },
        document: {
          getElementById: (id: string) => (id === 'zd-boot' && bootM ? { textContent: bootM[1] } : null),
          querySelectorAll: (sel: string) => {
            if (sel === '.zd-top-in') return [barEl];
            if (sel === '[data-acct]') return [acctEl];
            return [];
          },
          createElement: (tag: string) => {
            const node: any = {
              tag,
              className: '',
              href: '',
              textContent: '',
              attrs: {} as Record<string, string>,
              setAttribute: (k: string, v: string) => { node.attrs[k] = v; },
              appendChild: () => {},
              remove: () => {
                const i = barEl.children.indexOf(node);
                if (i >= 0) barEl.children.splice(i, 1);
              },
            };
            return node;
          },
        },
      };
      vm.runInNewContext(topM[1], sandbox);
      const adminLinks = barEl.children.filter((c: any) => c.attrs?.['data-admin-link'] && c.href === '/admin' && c.textContent === '管理後台').length;
      return { adminLinks, acctLoggedIn: Boolean(acctEl._in) };
    }

    const resAdminFridge = runTopbarSnap(fridgePage.text, null, '/fridge');
    assert.equal(resAdminFridge.adminLinks, 1, 'super_admin 在 /fridge 首幀前應立刻插入 1 個管理後台連結');
    assert.equal(resAdminFridge.acctLoggedIn, true);

    const regFridgePage = await req('GET', '/fridge', { cookie: regularCookie });
    const resRegFridge = runTopbarSnap(regFridgePage.text, null, '/fridge');
    assert.equal(resRegFridge.adminLinks, 0, '一般使用者在 /fridge 首幀前絕不可出現管理後台');
    assert.equal(resRegFridge.acctLoggedIn, true);

    const homeHtml = (await req('GET', '/', { cookie: adminCookie })).text;
    assert.ok(!homeHtml.includes('id="zd-boot"') && !homeHtml.includes('振達站長'), '公開首頁 HTML 不得內嵌個人狀態');
    assert.equal(runTopbarSnap(homeHtml, null, '/').adminLinks, 0, '訪客在公開首頁不可看到管理後台');
    assert.equal(
      runTopbarSnap(homeHtml, JSON.stringify({ auth: { n: '站長', r: 'super_admin', st: 'active' } }), '/').adminLinks,
      1,
      'super_admin 透過快照在公開首頁首幀前應看到管理後台'
    );
    assert.equal(
      runTopbarSnap(homeHtml, JSON.stringify({ auth: { n: '待審', r: 'super_admin', st: 'pending' } }), '/').adminLinks,
      0,
      'pending 帳號不可看到管理後台'
    );
    assert.equal(
      runTopbarSnap(homeHtml, JSON.stringify({ auth: { n: '一般', r: 'user', st: 'active' } }), '/').adminLinks,
      0,
      '一般帳號快照不可看到管理後台'
    );

    const exploreIndex = fs.readFileSync(path.resolve(__dirname, '..', 'public', 'explore', 'index.html'), 'utf8');
    assert.ok(exploreIndex.includes('/app/common.js?v=10') && exploreIndex.includes('data-admin-link'), '/explore/index.html 應同步升版至 v=10 並含管理後台首幀腳本');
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
