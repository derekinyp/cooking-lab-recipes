/**
 * 端到端整合測試（v2 精簡聚焦改版）：使用 Node 22 內建 node:sqlite 模擬 Cloudflare D1，
 * 直接呼叫 app/src/index.ts（實際部署到 Cloudflare Workers 的程式碼），
 * 針對真實同步進來的 465 道食譜驗證所有 v2 頁面、導覽、轉址、API 與帳號／家庭隔離規則。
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

const PUBLIC_DIR = path.resolve(__dirname, '..', 'public');
const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

function createAssetsFetcher() {
  return {
    async fetch(input: RequestInfo | URL): Promise<Response> {
      const u = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url);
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

const env: Env = { DB: createSqliteD1Adapter(sqlite), ASSETS: createAssetsFetcher() };

async function req(
  method: string,
  urlPath: string,
  opts: { cookie?: string; body?: unknown; envOverride?: Partial<Env> } = {}
): Promise<{ status: number; headers: Headers; text: string; json: any }> {
  const headers: Record<string, string> = {};
  if (opts.cookie) headers.cookie = opts.cookie;
  let body: string | undefined;
  if (opts.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  const reqEnv: Env = opts.envOverride ? { ...env, ...opts.envOverride } : env;
  const res = await handleRequest(new Request(`https://kitchen.test${urlPath}`, { method, headers, body }), reqEnv);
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
  console.log('1) 測試導覽 4 主入口、SSR 頁面、noindex、301 轉址與 404...');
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

  for (const p of ['/', '/menu', '/fridge', '/explore/basics', '/explore/basics/', '/conversions', '/account']) {
    const r = await req('GET', p);
    assert.equal(r.status, 200, `頁面 ${p} 應回傳 200`);
    assert.ok(r.text.includes('name="robots" content="noindex,nofollow"'), `頁面 ${p} 必須含 noindex`);
    assert.ok(r.text.includes('viewport-fit=cover'), `頁面 ${p} viewport 應含 viewport-fit=cover`);
    assert.ok(r.text.includes('/app/topbar.css'), `頁面 ${p} 應載入共用 /app/topbar.css`);
    assert.ok(r.text.includes('data-menu-count'), `頁面 ${p} 導覽必須帶菜單卡徽章 data-menu-count`);
    assert.ok(!r.text.includes('data-logged-in') && !r.text.includes('data-user='), `頁面 ${p} HTML 不得含個人狀態屬性`);
    assert.ok(r.text.includes('zd-snap-v1'), `頁面 ${p} 頂欄應帶 0ms 快照同步腳本`);
    {
      const headerHtml = (r.text.match(/<header class="zd-top">[\s\S]*?<\/header>/) || [''])[0];
      assert.ok(headerHtml.length > 0, `頁面 ${p} 必須使用共用 <header class="zd-top">`);
      const navHtml = (headerHtml.match(/<nav class="zd-top-nav"[\s\S]*?<\/nav>/) || [''])[0];
      const labels = [...navHtml.matchAll(/<a class="zd-top-pill[^"]*"[^>]*>([^<]*)/g)].map((m) => m[1]);
      assert.deepEqual(labels, ['食譜庫', '料理學', '清冰箱', '菜單卡'], `頁面 ${p} 頂欄主入口順序與名稱不正確：${labels.join('、')}`);
      assert.ok(!navHtml.includes('top-acct'), `頁面 ${p} 帳號鈕不應放在 .zd-top-nav 內`);
      assert.ok(/<a class="top-acct" href="\/account" data-acct/.test(headerHtml), `頁面 ${p} 頂欄應在品牌列外側帶帳號佔位鈕`);
      assert.ok(/<span class="nav-badge" data-menu-count hidden>0<\/span>/.test(navHtml), `頁面 ${p} 菜單卡角標初始應隱藏`);
      for (const old of ['菜餚', '好菜', '發動配適', '冰箱出菜', '菜餚總覽', '保持螢幕恆亮']) assert.ok(!r.text.includes(old), `頁面 ${p} 不應殘留「${old}」`);
      assert.ok(!headerHtml.includes('全部菜色') && !r.text.includes('top-back'), `頁面 ${p} 頂欄不應有「← 全部菜色」`);
    }
    for (const n of NAV_ITEMS) {
      assert.ok(r.text.includes(`href="${n.href}"`) && r.text.includes(n.label), `頁面 ${p} 導覽缺 ${n.label}`);
    }
  }

  // 職人飲食誌文案：各區塊新標題與細修文案
  {
    const home = await req('GET', '/');
    assert.ok(!home.text.includes('尋味') && home.text.includes('道家常菜'), '食譜庫不應再出現「尋味」，並保留「道家常菜」');
    assert.ok(home.text.includes('id="f-quick-n">159<'), '首頁 SSR 30 分鐘上桌道數應為 159（total_min <= 30）');
    assert.ok(!home.text.includes('從白菜滷、三杯雞到一盤義大利麵'), '首頁 Hero 不應再有兩行說明');
    assert.ok(home.text.includes('placeholder="搜尋菜名、食材或拼音，如：高麗菜"'), '首頁搜尋框 placeholder 應縮短為 390px 完整顯示版');
    assert.ok(home.text.includes('分類篩選') && !home.text.includes('用分類找'), '首頁篩選應改為「分類篩選」');
    assert.ok(home.text.includes('id="f-quick"') && home.text.includes('30 分鐘上桌'), '首頁應有「30 分鐘上桌」膠囊');
    assert.ok(home.text.includes('id="f-fav"') && home.text.includes('我的收藏'), '首頁應有「我的收藏」膠囊');
    assert.ok(!home.text.includes('id="pager"') && home.text.includes('id="feed-sentinel"'), '首頁應改為無限捲動哨兵，無分頁列');
    assert.ok(!home.text.includes('tag-pick') && !home.text.includes('>家常精選<'), '首頁卡片不應再顯示「家常精選」晶片');
    assert.ok(home.text.includes('class="dc-fav"') && home.text.includes('data-fav-toggle='), '首頁 SSR 卡片應含收藏星星按鈕');
    assert.ok(home.text.includes("zd_fav_local_v1") && home.text.includes("zd-snap-v1"), '首頁 SSR 應含首幀前套用收藏星星狀態的同步腳本');
    assert.ok(!/<a\b[^>]*>(?:(?!<\/a>)[\s\S])*?<button\b/.test(home.text), '首頁 HTML 不可把 <button> 巢狀在 <a> 內');
    const fr2 = await req('GET', '/fridge');
    assert.ok(fr2.text.includes('>現有食材</th>') && !fr2.text.includes('發動配適'), '清冰箱應有「現有食材」表頭，且不再有「發動配適搜尋」');
    assert.ok(!fr2.text.includes('把手邊的肉、魚、蛋、豆腐'), '清冰箱 Hero 不應再有長段說明');
    assert.ok(fr2.text.includes('常用食材') && /<ul class="fr-quick" id="fr-quick"><li>/.test(fr2.text), '清冰箱 SSR 必須直出常用食材膠囊清單');
    const mc = await req('GET', '/menu');
    assert.ok(!mc.text.includes('在食譜庫或食譜頁按「加入菜單卡」，這裡會把挑好的菜收成一張採買清單'), '菜單卡 Hero 不應再有長段說明');
    for (const t of ['這一餐，想煮哪幾道？', '這次要煮的', '採買清單', '另外要添購的', '先勾選買到的生鮮', '家裡常備的先不列', '隱藏已買']) assert.ok(mc.text.includes(t), '菜單卡應有「' + t + '」');
    const bs2 = await req('GET', '/explore/basics');
    assert.ok(bs2.text.includes('一、菜系總覽') && bs2.text.includes('二、基礎構成'), '料理學分頁名稱應為新文案');
    assert.ok(bs2.text.includes('>一、食材結構</h2>') && bs2.text.includes('>二、調味料</h2>') && bs2.text.includes('>三、刀工與基本做法</h2>'), '基礎構成三大標題應為一、二、三');
    assert.ok(!bs2.text.includes('season-table'), '二、調味料應改為卡片＋膠囊，不再用舊表格');
    assert.ok(bs2.text.includes('/?ingredient=') && bs2.text.includes('/?seasoning=') && bs2.text.includes('/?technique='), '基礎構成膠囊應連結至食譜庫篩選參數');
    const dt = await req('GET', '/recipes/sanbei_ji');
    assert.ok(dt.text.includes('id="shop-h">採買</h2>'), '詳頁採買標題應為「採買」');
    assert.ok(!dt.text.includes('這道菜的購物清單'), '詳頁不應再使用「這道菜的購物清單」');
    assert.ok(!dt.text.includes('tag-pick') && !dt.text.includes('>家常精選<'), '詳頁不應再顯示「家常精選」晶片');
    assert.ok(dt.text.includes('tag-hands'), '詳頁應顯示客觀動手時間標示');
    assert.ok(dt.text.includes('螢幕常亮') && !dt.text.includes('保持螢幕恆亮'), '詳頁應統一為「螢幕常亮」');
    const jumpHtml = (dt.text.match(/<nav class="jump"[\s\S]*?<\/nav>/) || [''])[0];
    const jumpLabels = [...jumpHtml.matchAll(/<a[^>]*>([^<]+)<\/a>/g)].map((m) => m[1]);
    assert.deepEqual(jumpLabels, ['材料', '採買', '流程', '步驟', '參考'], '詳頁分頁標籤應為精簡 5 項');
  }

  // /fridge：清冰箱結構（資料表、發動配適搜尋、結果區、無一週菜單連結）
  {
    const fr = await req('GET', '/fridge');
    assert.ok(fr.text.includes('<title>清冰箱｜振達廚房</title>'), '/fridge 標題應為清冰箱');
    assert.ok(fr.text.includes('id="fr-table"'), '/fridge 必須有 #fr-table 資料表');
    assert.ok(fr.text.includes('id="fr-go"') && fr.text.includes('看看能煮什麼'), '/fridge 必須有「看看能煮什麼」按鈕');
    assert.ok(fr.text.includes('id="fr-out"'), '/fridge 必須有 #fr-out 結果區');
    assert.ok(!fr.text.includes('排一週菜單') && !fr.text.includes('/week-menu'), '/fridge 不應再連到一週菜單');
  }

  // /menu：菜單卡（無挑菜器、無搜尋框、載入 shopping.js 與 menu-app.js）
  {
    const mn = await req('GET', '/menu');
    assert.ok(mn.text.includes('<title>菜單卡｜振達廚房</title>'));
    assert.ok(mn.text.includes('id="mc-list"') && mn.text.includes('id="mc-groups"') && mn.text.includes('/app/menu-app.js'));
    assert.ok(mn.text.includes('id="mc-batch-ppl"') && mn.text.includes('全部設為') && mn.text.includes('id="mc-batch-apply"'), '/menu 應包含「全部設為 N 人份」批次調整控制項');
    assert.ok(!mn.text.includes('type="search"') && !mn.text.includes('id="dyn-finder"'), '/menu 不得放挑菜器或搜尋框');
  }

  // /explore/basics：料理學 › 2. 基礎構成（食材大類、調味料 id="seasonings"、刀工與基本做法、兩層分頁列）
  {
    const bs = await req('GET', '/explore/basics');
    assert.ok(bs.text.includes('id="explore-tabs"'), '/explore/basics 應有兩層分頁列');
    assert.ok(bs.text.includes('id="ingredients"') && bs.text.includes('食材結構'));
    assert.ok(bs.text.includes('id="seasonings"') && bs.text.includes('調味料'));
    assert.ok(bs.text.includes('id="techniques"') && bs.text.includes('刀工與基本做法'));
    assert.ok(!/甲魚|田雞|青蛙/.test(bs.text), '/explore/basics 不可出現禁止詞');
  }

  // /explore/ 靜態三頁：與 explore-pages.ts 一致、含兩層分頁列、導覽與徽章
  {
    const exploreDir = path.resolve(__dirname, '..', 'public', 'explore');
    for (const pg of EXPLORE_PAGES) {
      const onDisk = fs.readFileSync(path.join(exploreDir, pg.file), 'utf8');
      assert.equal(onDisk, renderExplorePage(pg), pg.file + ' 與 scripts/explore-pages.ts 產生的內容不一致，請重跑產生器');
      assert.ok(onDisk.includes('name="robots" content="noindex,nofollow"'), pg.file + ' 必須含 noindex');
      assert.ok(onDisk.includes('viewport-fit=cover'), pg.file + ' viewport 應含 viewport-fit=cover');
      assert.ok(onDisk.includes('/assets/zd-1.2.1/fonts/fonts.css'), pg.file + ' 字型要沿用網站字型');
      assert.ok(onDisk.includes('/app/topbar.css'), pg.file + ' 應載入共用 /app/topbar.css');
      assert.ok(onDisk.includes('/app/common.js'), pg.file + ' 應載入共用 /app/common.js');
      assert.ok(onDisk.includes('振達廚房 · 料理學'), pg.file + ' title 應含「振達廚房 · 料理學」');
      assert.ok(onDisk.includes('id="explore-tabs"'), pg.file + ' 應含兩層分頁列');
      assert.ok(onDisk.includes('data-menu-count'), pg.file + ' 應含菜單卡徽章');
      assert.ok(!onDisk.includes('全部菜色') && !onDisk.includes('sb-back') && !onDisk.includes('sb-pill'), pg.file + ' 不應殘留舊 .sb-* 頂欄');
      for (const n of NAV_ITEMS) {
        assert.ok(onDisk.includes('href="' + n.href + '"') && onDisk.includes(n.label), pg.file + ' 頂欄缺 ' + n.label);
      }
      {
        const headerHtml = (onDisk.match(/<header class="zd-top">[\s\S]*?<\/header>/) || [''])[0];
        const navHtml = (headerHtml.match(/<nav class="zd-top-nav"[\s\S]*?<\/nav>/) || [''])[0];
        const labels = [...navHtml.matchAll(/<a class="zd-top-pill[^"]*"[^>]*>([^<]*)/g)].map((m) => m[1]);
        assert.deepEqual(labels, ['食譜庫', '料理學', '清冰箱', '菜單卡'], pg.file + ' 頂欄主入口順序與名稱不正確：' + labels.join('、'));
        assert.ok(/<a class="top-acct" href="\/account" data-acct/.test(headerHtml), pg.file + ' 頂欄應帶統一帳號鈕');
        for (const old of ['菜餚', '好菜', '發動配適', '冰箱出菜', '菜餚總覽']) assert.ok(!onDisk.includes(old), pg.file + ' 不應殘留「' + old + '」');
      }
      assert.equal((onDisk.match(/aria-current="page"/g) || []).length, 1, pg.file + ' 頂欄只能有一個目前頁');
    }
    const css = fs.readFileSync(path.join(exploreDir, 'css', 'atlas-theme.css'), 'utf8');
    assert.ok(!css.includes('@font-face'), 'explore CSS 不可另帶字型（沿用 /assets/zd-1.2.1/fonts/）');
    for (const f of fs.readdirSync(path.join(exploreDir, 'js'))) {
      const code = fs.readFileSync(path.join(exploreDir, 'js', f), 'utf8');
      for (const m of code.matchAll(/'(\/explore\/(?:data|assets)\/[\w.-]+)'/g)) {
        assert.ok(fs.existsSync(path.join(exploreDir, '..', m[1])), f + ' 引用不存在的檔案 ' + m[1]);
      }
    }
    const dbSlugs = new Set((sqlite.prepare('SELECT slug FROM recipes').all() as Array<{ slug: string }>).map((r) => r.slug));
    const linked = new Set<string>();
    const collect = (o: any) => {
      if (Array.isArray(o)) o.forEach(collect);
      else if (o && typeof o === 'object') {
        for (const [k, v] of Object.entries(o)) {
          if ((k === 'slug' || k === 's') && typeof v === 'string') linked.add(v);
          else if (k === 'names' && v && typeof v === 'object' && !Array.isArray(v)) Object.keys(v as object).forEach((x) => linked.add(x));
          else collect(v);
        }
      }
    };
    for (const f of ['cn8', 'west20', 'overview-recipes']) {
      collect(JSON.parse(fs.readFileSync(path.join(exploreDir, 'data', f + '.json'), 'utf8')));
    }
    const missing = [...linked].filter((s) => /^[a-z0-9_]+$/.test(s) && !dbSlugs.has(s));
    assert.equal(missing.length, 0, '菜系研究連到不存在的食譜：' + missing.slice(0, 5).join(','));
    console.log('   /explore/ 靜態三頁、兩層分頁列、頂欄、字型與 ' + linked.size + ' 個食譜代號檢查通過');
  }

  // 301 轉址驗證
  const redirects: Array<[string, string]> = [
    ['/shopping', '/menu'],
    ['/shopping.html', '/menu'],
    ['/week-menu', '/menu'],
    ['/week-menu.html', '/menu'],
    ['/seasonings', '/explore/basics#seasonings'],
    ['/seasonings.html', '/explore/basics#seasonings'],
    ['/explore/basics.html', '/explore/basics'],
    ['/cuisine-report', '/explore/'],
    ['/cuisine-report.html', '/explore/'],
    ['/new', '/'],
    ['/new.html', '/'],
    ['/conversions.html', '/conversions'],
  ];
  for (const [from, to] of redirects) {
    const r = await req('GET', from);
    assert.equal(r.status, 301, `${from} 應回 301`);
    assert.equal(r.headers.get('location'), to, `${from} 應導向 ${to}`);
  }

  // 已移除路由回 404
  for (const gone of ['/analytics', '/api/analytics', '/api/analytics/snapshot', '/api/weekly/state', '/api/weekly/plan', '/api/weekly/preferences']) {
    const r = await req('GET', gone);
    assert.equal(r.status, 404, `已移除路徑 ${gone} 應回 404`);
  }

  const robots = await req('GET', '/robots.txt');
  assert.ok(robots.text.includes('Disallow: /'));

  // 驗證首頁 HTML 體積維持輕量
  const homePage = await req('GET', '/');
  const homeKB = Buffer.byteLength(homePage.text, 'utf8') / 1024;
  console.log(`   首頁 HTML 大小：${homeKB.toFixed(1)} KB（原靜態版 490 KB）`);
  assert.ok(homeKB < 60, `動態首頁過肥：${homeKB.toFixed(1)} KB`);

  console.log('2) 測試動態找菜 API（繁體、別名、變化形、多維篩選與分頁）...');
  const all = await req('GET', '/api/recipes?pageSize=24');
  assert.equal(all.status, 200);
  assert.equal(all.json.total, 465);
  assert.equal(all.json.items.length, 24);
  assert.ok(all.json.totalPages >= 16);

  const search1 = await req('GET', '/api/recipes?q=' + encodeURIComponent('白菜滷'));
  assert.equal(search1.status, 200);
  assert.ok(search1.json.items.some((x: any) => x.slug === 'baicai_lu'));

  const bySlugs = await req('GET', '/api/recipes?slugs=sanbei_ji,baicai_lu');
  assert.equal(bySlugs.status, 200);
  assert.deepEqual(bySlugs.json.items.map((x: any) => x.slug), ['sanbei_ji', 'baicai_lu'], 'slugs 參數應照給定順序回傳');

  const facet1 = await req('GET', '/api/recipes?grp=' + encodeURIComponent('台灣家常') + '&time=' + encodeURIComponent('平日可做（30 分鐘內）'));
  assert.equal(facet1.status, 200);
  assert.ok(facet1.json.total > 10 && facet1.json.total < 465);

  console.log('3) 測試食譜詳情頁（無上桌區塊、kt-dock 三鍵順序、量匙換算彈窗、保留購物清單）...');
  const detail = await req('GET', '/recipes/baicai_lu');
  assert.equal(detail.status, 200);
  assert.ok(detail.text.includes('白菜滷'));
  assert.ok(detail.text.includes('ZD_STEPS_META'));
  assert.ok(!detail.text.includes('id="sv-h"') && !detail.text.includes('href="#sv-h"') && !detail.text.includes('上桌：成品該有的樣子'), '詳頁不應再有「上桌」區塊');
  assert.ok(!detail.text.includes('app-kitchen-bar') && !detail.text.includes('btn-add-week'), '詳頁應移除舊 kitchenBar 與排進本週');
  assert.ok(detail.text.includes('id="kt-dock"'), '詳頁應有 #kt-dock 廚房工具列');
  assert.ok(!detail.text.includes('top-back') && !detail.text.includes('← 全部菜色'), '詳頁頂欄不應有「← 全部菜色」');
  const iWake = detail.text.indexOf('id="btn-wakelock"');
  const iFav = detail.text.indexOf('id="btn-fav"');
  const iMenu = detail.text.indexOf('id="btn-add-menu"');
  assert.ok(iWake > 0 && iFav > iWake && iMenu > iFav, 'kt-dock 三鍵順序必須為 btn-wakelock → btn-fav → btn-add-menu');
  assert.ok(detail.text.includes('id="btn-conv"') && detail.text.includes('id="conv-dialog"') && detail.text.includes('id="conv-close"'), '詳頁應有量匙換算按鈕與 dialog');
  assert.ok(detail.text.includes('id="shop-h"') && detail.text.includes('shop-menu-hint'), '詳頁應保留 #shop-h 購物清單與菜單卡提示');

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

  const regB = await req('POST', '/api/auth/register', {
    body: { username: 'wife', display_name: '太太', password: 'password456', invite_code: inviteCode },
  });
  assert.equal(regB.status, 201);
  const cookieB = extractCookie(regB.headers);
  const meB = await req('GET', '/api/auth/me', { cookie: cookieB });
  assert.equal(meB.json.household.id, meA.json.household.id, '兩位家人應在同一個家庭群組');
  assert.equal(meB.json.members.length, 2);

  console.log('5) 測試家庭共享菜單卡（沿用 shopping_state／shopping_state_ext，含各自份數與自訂項目）...');
  const putMenu = await req('PUT', '/api/shopping/state', {
    cookie: cookieA,
    body: {
      selected_slugs: ['baicai_lu', 'sanbei_ji'],
      dish_people: { baicai_lu: 4, sanbei_ji: 2, ignored_slug: 5 },
      bought: { 'ing/napa_cabbage': true, 'ing/garlic': false },
      staples_on: { 'ing/soy_sauce': true },
    },
  });
  assert.equal(putMenu.status, 200);
  assert.deepEqual(putMenu.json.state.dish_people, { baicai_lu: 4, sanbei_ji: 2 }, '未在菜單卡的菜不應留存份數');

  const addCustom = await req('POST', '/api/shopping/custom', {
    cookie: cookieB,
    body: { name: '鮮奶', qty: '1 瓶' },
  });
  assert.equal(addCustom.status, 201);
  const menuViewB = await req('GET', '/api/shopping/state', { cookie: cookieB });
  assert.deepEqual(menuViewB.json.state.selected_slugs, ['baicai_lu', 'sanbei_ji']);
  assert.deepEqual(menuViewB.json.state.dish_people, { baicai_lu: 4, sanbei_ji: 2 });
  assert.equal(menuViewB.json.state.bought['ing/napa_cabbage'], true);
  assert.equal(menuViewB.json.state.bought['ing/garlic'], false, '冰箱已有手動取消勾選覆寫應保留於 bought');
  assert.equal(menuViewB.json.custom_items.length, 1);
  assert.equal(menuViewB.json.custom_items[0].name, '鮮奶');

  // 移除一道菜：該道菜的人數一起清掉
  const putMenu2 = await req('PUT', '/api/shopping/state', {
    cookie: cookieA,
    body: { selected_slugs: ['baicai_lu'] },
  });
  assert.deepEqual(putMenu2.json.state.dish_people, { baicai_lu: 4 });

  // 驗證 common.js + shopping.js 合併與每道菜人數換算
  {
    const ctx: any = { window: {} };
    ctx.window = ctx;
    vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(path.resolve(__dirname, '..', 'public', 'app', 'common.js'), 'utf8'), ctx);
    vm.runInContext(fs.readFileSync(path.resolve(__dirname, '..', 'public', 'assets', 'shopping.js'), 'utf8'), ctx);
    const Z = ctx.ZDShop, ZA = ctx.ZDApp;
    assert.ok(Z && ZA && ZA.shopMerge && ZA.menuCard && ZA.menuCard.setAllPeople && ZA.cardHtml, '共用模組（shopMerge/menuCard/setAllPeople/cardHtml）應正確載入');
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
    const mix = ZA.shopMerge(Z, smeta, sd, ['yanduxian', 'sanbei_ji'], {}, 0, { yanduxian: 6 });
    const bamboo = mix.res.groups.flatMap((g: any) => g.items).find((r: any) => r.dishes.includes('醃篤鮮') && !r.dishes.includes('三杯雞'));
    const ydOnly = sd.find((d: any) => d.s === 'yanduxian');
    const ln = ydOnly.l.find((x: any) => x[0] === bamboo.ci);
    if (ln && ln[1] && ydOnly.sv) assert.ok(Math.abs(bamboo.total - (ln[1] * 6) / ydOnly.sv) < 1e-6, '醃篤鮮材料要乘 6/' + ydOnly.sv);
  }

  console.log('6) 測試家庭共享冰箱（同步、採買回補、做完移除、食譜頁查冰箱）...');
  await req('PUT', '/api/fridge/state', { cookie: cookieA, body: { items: ['雞腿', '番茄', '豆腐'] } });
  const fridgeB = await req('GET', '/api/fridge/state', { cookie: cookieB });
  assert.deepEqual(fridgeB.json.items, ['雞腿', '番茄', '豆腐']);

  const fd = JSON.parse((sqlite.prepare("SELECT json FROM app_blobs WHERE key = 'fridge_data'").get() as { json: string }).json);
  await req('PUT', '/api/fridge/state', { cookie: cookieA, body: { items: ['雞肉'] } });
  const tomatoEntry = fd.entries.find((e: any) => e.n === '番茄');
  assert.ok(tomatoEntry, '冰箱食材要有番茄');
  const tomatoKey = tomatoEntry.cv[0];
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

  console.log('8) 測試六軸篩選與變化形直達搜尋...');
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
  const soupRes = await req('GET', '/api/recipes?course=湯品&pageSize=60');
  assert.ok(soupRes.json.total >= 40, `湯品應至少 40 道，實得 ${soupRes.json.total}`);
  const flavorRes = await req('GET', '/api/recipes?flavor=紅燒醬香&sort=hands_asc&pageSize=24');
  assert.ok(flavorRes.json.total >= 20, `紅燒醬香風味應至少 20 道，實得 ${flavorRes.json.total}`);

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

  console.log('9) 測試「30 分鐘上桌」與基礎構成篩選（ingredient / seasoning / technique）及舊網址相容...');
  {
    const q30 = await req('GET', '/api/recipes?quick=30&pageSize=60');
    assert.equal(q30.status, 200);
    assert.equal(q30.json.total, 159, '30 分鐘上桌（嚴格 total_min <= 30）應為 159 道，實得 ' + q30.json.total);
    assert.equal(q30.json.quickCount, 159);
    assert.equal(q30.json.hasMore, true);
    for (const it of q30.json.items) {
      assert.ok(it.total_min !== null && it.total_min <= 30, it.slug + ' 總時間應 <= 30，實得 ' + it.total_min);
    }

    const q30Alt = await req('GET', '/api/recipes?maxHandsOn=30&pageSize=24');
    assert.equal(q30Alt.json.total, 159, 'maxHandsOn=30 應與 quick=30 一致');

    // 與分類篩選連動計算 quickCount
    const chuanQuick = await req('GET', '/api/recipes?grp=' + encodeURIComponent('中華八大菜系/川菜') + '&pageSize=60');
    assert.ok(chuanQuick.json.quickCount > 0 && chuanQuick.json.quickCount <= chuanQuick.json.total);

    // 基礎構成三類參數：ingredient / seasoning / technique
    const rIng = await req('GET', '/api/recipes?ingredient=' + encodeURIComponent('ing/pork_belly'));
    assert.equal(rIng.status, 200);
    assert.ok(rIng.json.total > 0, 'ingredient=ing/pork_belly 應查到 > 0 道');
    assert.equal(rIng.json.appliedFilters[0].label, '五花肉');

    const rSea = await req('GET', '/api/recipes?seasoning=' + encodeURIComponent('ing/soy_sauce'));
    assert.equal(rSea.status, 200);
    assert.ok(rSea.json.total > 0, 'seasoning=ing/soy_sauce 應查到 > 0 道');
    assert.equal(rSea.json.appliedFilters[0].label, '醬油');

    // 多 id 逗號 OR 聯集篩選（雞精：chicken_powder + chicken_bouillon）與 /explore/basics 合併膠囊道數一致
    const rChicken = await req('GET', '/api/recipes?seasoning=' + encodeURIComponent('ing/chicken_powder') + ',' + encodeURIComponent('ing/chicken_bouillon'));
    assert.equal(rChicken.status, 200);
    assert.equal(rChicken.json.total, 29, '雞精聯集（chicken_powder + chicken_bouillon）應為 29 道，實得 ' + rChicken.json.total);
    assert.equal(rChicken.json.appliedFilters.length, 1);
    assert.equal(rChicken.json.appliedFilters[0].label, '雞精', 'appliedFilters 應只顯示一次「雞精」');
    const basicsHtml = (await req('GET', '/explore/basics')).text;
    assert.ok(!basicsHtml.includes('雞粉'), '/explore/basics 不應出現「雞粉」');
    assert.ok(basicsHtml.includes('data-bs-title="雞精"'), '/explore/basics 應包含合併後的「雞精」膠囊');
    const chickenPillMatches = [...basicsHtml.matchAll(/data-bs-title="雞精"[^>]*data-bs-count="(\d+)"/g)];
    assert.equal(chickenPillMatches.length, 1, '/explore/basics 應只有 1 顆合併後的「雞精」膠囊');
    assert.equal(Number(chickenPillMatches[0][1]), rChicken.json.total, '「雞精」膠囊道數應與首頁篩選道數相等');

    const rTech = await req('GET', '/api/recipes?technique=' + encodeURIComponent('tech/stir_fry'));
    assert.equal(rTech.status, 200);
    assert.ok(rTech.json.total > 0, 'technique=tech/stir_fry 應查到 > 0 道');
    assert.equal(rTech.json.appliedFilters[0].label, '炒');

    // 舊網址 /?collection=家常精選 不報錯
    const oldCol = await req('GET', '/?collection=' + encodeURIComponent('家常精選'));
    assert.equal(oldCol.status, 200);

    // 詳頁不再有「家常精選」晶片
    for (const s of ['hong_shao_hua_shui', 'sanbei_ji', 'xue_dong_shao_bai']) {
      const rp = await req('GET', '/recipes/' + s);
      assert.equal(rp.status, 200);
      assert.ok(!rp.text.includes('tag-pick-link') && !rp.text.includes('>家常精選<'), s + ' 不應再有家常精選');
    }
  }

  console.log('10) 測試 465 道食譜純動態套版（無上桌區塊、有廚房工具列與量匙換算）...');
  const dyn = sqlite.prepare('SELECT slug, detail_json, detail_html FROM recipes WHERE is_published = 1 AND is_dish = 1').all() as Array<{ slug: string; detail_json: string; detail_html: string }>;
  assert.equal(dyn.length, 465, '應有 465 道上架食譜');
  for (const r of dyn) {
    assert.equal(r.detail_html, '', r.slug + ' D1 不應再存預烤 HTML');
    assert.ok(!/<[a-z][^>]*>|class=/.test(r.detail_json), r.slug + ' detail_json 不應含 HTML 標籤或 CSS class');
    const rp = await req('GET', '/recipes/' + r.slug);
    assert.equal(rp.status, 200, r.slug + ' 應回 200');
    assert.ok(!rp.text.includes('id="sv-h"') && !rp.text.includes('上桌：成品該有的樣子'), r.slug + ' 不應包含上桌區塊');
    for (const id of ['id="ing-h"', 'id="btn-conv"', 'id="conv-dialog"', 'id="shop-h"', 'id="flow-h"', 'id="steps-h"', 'id="src-h"', 'id="kt-dock"', 'id="btn-wakelock"', 'id="btn-fav"', 'id="btn-add-menu"', 'class="scale-btn"', '<svg viewBox=', 'class="cook-phases"', 'class="step-tog"']) {
      assert.ok(rp.text.includes(id), r.slug + ' 動態渲染缺 ' + id);
    }
  }

  console.log('11) 測試 /api/bootstrap、個人頁 #zd-boot、公開頁快取標頭、以及 /sw.js...');
  {
    // 未登入 /api/bootstrap
    const bootGuest = await req('GET', '/api/bootstrap');
    assert.equal(bootGuest.status, 200);
    assert.ok((bootGuest.headers.get('cache-control') || '').includes('no-store'), '/api/bootstrap 必須 no-store');
    assert.equal(bootGuest.json.auth, null, '未登入 bootstrap.auth 應為 null');
    assert.ok(Array.isArray(bootGuest.json.favorites) && bootGuest.json.favorites.length === 0);
    assert.ok(Array.isArray(bootGuest.json.fridge.items) && bootGuest.json.fridge.items.length === 0);
    assert.ok(Array.isArray(bootGuest.json.menuCard.state.selected_slugs) && bootGuest.json.menuCard.state.selected_slugs.length === 0);

    // 建立一個名稱獨一無二的使用者並寫入菜單卡、冰箱、收藏，驗證 bootstrap 與 SSR 隔離
    const regC = await req('POST', '/api/auth/register', {
      body: { username: 'chef_lin', display_name: '林小廚', password: 'password789', household_name: '林家小館' },
    });
    assert.equal(regC.status, 201);
    const cookieC = extractCookie(regC.headers);
    await req('PUT', '/api/shopping/state', { cookie: cookieC, body: { selected_slugs: ['sanbei_ji'] } });
    await req('PUT', '/api/fridge/state', { cookie: cookieC, body: { items: ['番茄'] } });
    await req('PUT', '/api/recipes/sanbei_ji/state', { cookie: cookieC, body: { is_favorite: true } });

    // 已登入 /api/bootstrap：四塊完整 + no-store
    const bootAuthed = await req('GET', '/api/bootstrap', { cookie: cookieC });
    assert.equal(bootAuthed.status, 200);
    assert.ok((bootAuthed.headers.get('cache-control') || '').includes('no-store'), '已登入 /api/bootstrap 必須 no-store');
    assert.equal(bootAuthed.json.auth.authenticated, true);
    assert.equal(bootAuthed.json.auth.user.display_name, '林小廚');
    assert.deepEqual(bootAuthed.json.menuCard.state.selected_slugs, ['sanbei_ji']);
    assert.deepEqual(bootAuthed.json.fridge.items, ['番茄']);
    assert.deepEqual(bootAuthed.json.favorites, ['sanbei_ji']);

    // 公開頁：即使帶 session cookie，HTML 完全不帶個人狀態且維持邊緣 s-maxage
    for (const p of ['/recipes/baicai_lu', '/', '/explore/basics', '/conversions']) {
      const r = await req('GET', p, { cookie: cookieC });
      assert.equal(r.status, 200, `${p} 應回 200`);
      const cc = r.headers.get('cache-control') || '';
      assert.ok(cc.includes('public') && cc.includes('max-age=60') && cc.includes('s-maxage=3600') && cc.includes('stale-while-revalidate=86400'), `${p} Cache-Control 異常：${cc}`);
      assert.ok(!r.text.includes('id="zd-boot"'), `${p} 公開頁不可內嵌 #zd-boot`);
      assert.ok(!r.text.includes('林小廚') && !r.text.includes('林家小館'), `${p} HTML 不得包含登入使用者或家庭名稱`);
      assert.ok(!r.text.includes('data-logged-in') && !r.text.includes('data-user=') && !r.text.includes('data-household='), `${p} HTML 不得包含個人狀態 data-* 屬性`);
    }

    // 個人頁（/menu、/fridge、/account）：帶 session 含 #zd-boot + private, no-store；未登入不含個人資料且仍為 private, no-store
    for (const p of ['/menu', '/fridge', '/account']) {
      const rIn = await req('GET', p, { cookie: cookieC });
      assert.equal(rIn.status, 200, `${p}（已登入）應回 200`);
      assert.equal(rIn.headers.get('cache-control'), 'private, no-store', `${p}（已登入）必須 private, no-store`);
      assert.ok(rIn.text.includes('<script id="zd-boot" type="application/json">'), `${p}（已登入）必須內嵌 #zd-boot`);
      assert.ok(rIn.text.includes('林小廚') && rIn.text.includes('sanbei_ji'), `${p}（已登入）#zd-boot 應帶入個人資料`);
      if (p === '/fridge') {
        assert.ok(rIn.text.includes('id="fr-haven">（1 樣）<'), '/fridge（已登入）SSR 應直出冰箱數量');
        assert.ok(/<tbody id="fr-tbody"><tr[^>]*data-name="番茄"/.test(rIn.text), '/fridge（已登入）SSR 應直出冰箱食材列');
      }

      const rOut = await req('GET', p);
      assert.equal(rOut.status, 200, `${p}（未登入）應回 200`);
      assert.equal(rOut.headers.get('cache-control'), 'private, no-store', `${p}（未登入）必須 private, no-store`);
      assert.ok(!rOut.text.includes('id="zd-boot"'), `${p}（未登入）不可內嵌個人 #zd-boot`);
      assert.ok(!rOut.text.includes('林小廚'), `${p}（未登入）不可出現其他使用者資料`);
    }

    // REQUIRE_LOGIN=true 時 /recipes/:slug 應為 private, no-store
    const rPriv = await req('GET', '/recipes/baicai_lu', { cookie: cookieC, envOverride: { REQUIRE_LOGIN: 'true' } });
    assert.equal(rPriv.status, 200);
    assert.equal(rPriv.headers.get('cache-control'), 'private, no-store', 'REQUIRE_LOGIN=true 時詳頁不得公開快取');

    for (const apiPath of ['/api/auth/me', '/api/bootstrap', '/api/shopping/meta', '/api/shopping/state', '/api/fridge/state', '/api/recipes?pageSize=6']) {
      const ra = await req('GET', apiPath, { cookie: cookieC });
      assert.ok((ra.headers.get('cache-control') || '').includes('no-store'), `${apiPath} 必須 no-store`);
    }

    // /sw.js 回傳 200、application/javascript、Cache-Control: no-cache，版本升至 zd-v2-polish-6 且 precache 檔案全存在
    const sw = await req('GET', '/sw.js');
    assert.equal(sw.status, 200, '/sw.js 應回 200');
    assert.ok((sw.headers.get('content-type') || '').includes('application/javascript'), '/sw.js content-type 應為 application/javascript');
    assert.equal(sw.headers.get('cache-control'), 'no-cache', '/sw.js Cache-Control 應為 no-cache');
    assert.ok(sw.text.includes("zd-v2-polish-6"), '/sw.js CACHE_VERSION 應升至 zd-v2-polish-6');
    assert.ok(sw.text.includes('CACHE_VERSION') && sw.text.includes('skipWaiting') && sw.text.includes('clients.claim'), '/sw.js 缺核心生命週期');
    const preUrls = [...sw.text.matchAll(/'(\/[^']+)'/g)].map((m) => m[1]).filter((u) => u !== '/api/' && u !== '/sw.js' && u !== '/account' && u !== '/app/' && u !== '/assets/' && u !== '/explore/');
    for (const u of preUrls) {
      const pr = await req('GET', u);
      assert.equal(pr.status, 200, `sw.js precache 路徑 ${u} 應回 200，實得 ${pr.status}`);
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
