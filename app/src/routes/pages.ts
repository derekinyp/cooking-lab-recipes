import { esc, parseJson, safeJsonForScript } from '../lib/escape.ts';
import { FRIDGE_LEGACY_NAME_MAP, transformFridgeData, type FridgeDataLike } from '../lib/fridge_display.ts';
import { NO_STORE_HEADERS, pageCacheHeaders, renderPage } from '../lib/layout.ts';
import { renderRecipeDetail, type DetailData } from '../lib/recipe_detail.ts';
import { html, redirect, type Router } from '../lib/router.ts';
import type { Env } from '../types.ts';
import { buildBootstrapPayload } from './bootstrap.ts';

const TAG_BADGE: Record<string, [string, string]> = {
  quick: ['平日可做（30 分鐘內）', 'ok'],
  mid: ['30–60 分鐘', 'na'],
  long: ['1 小時以上', 'na'],
};

function tagBadgeHtml(tag: string): string {
  const [label, cls] = TAG_BADGE[tag] || TAG_BADGE.long;
  return `<span class="zd-signal zd-signal--${cls} tag">${esc(label)}</span>`;
}

function handsChipHtml(handsOnMin: number | null | undefined): string {
  if (!handsOnMin || handsOnMin <= 0) return '';
  return `<span class="zd-signal zd-signal--na tag tag-hands">動手 ${handsOnMin} 分</span>`;
}

// 卡片上的「加入菜單卡」小按鈕（點擊由 /app/common.js 統一處理）
function menuAddBtnHtml(slug: string): string {
  return `<button type="button" class="zd-btn zd-btn--secondary dc-add" data-menu-add="${esc(slug)}" aria-pressed="false">加入菜單卡</button>`;
}

// 食譜庫菜卡菜名右側的收藏星星按鈕（預設空心，首屏前由 inline 腳本依 localStorage 同步套用已收藏狀態）
function favStarBtnHtml(slug: string, name: string): string {
  const label = `收藏 ${name}`;
  return `<button type="button" class="dc-fav" data-fav-toggle="${esc(slug)}" data-fav-name="${esc(name)}" aria-pressed="false" aria-label="${esc(label)}" title="${esc(label)}"><svg class="dc-fav-ic" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/></svg></button>`;
}

async function getBlob<T>(env: Env, key: string, fallback: T): Promise<T> {
  const row = await env.DB.prepare('SELECT json FROM app_blobs WHERE key = ?').bind(key).first<{ json: string }>();
  return parseJson<T>(row?.json, fallback);
}

// ---- 量匙換算：/conversions 頁與食譜頁彈窗共用同一份資料與呈現 ----
export interface ConvBlob {
  items?: Array<{ name: string; g_per_tbsp?: number; g_per_piece?: number; piece?: string; fdc: string | number }>;
  sources?: { usda: { url: string; title: string }; nist: { url: string; title: string } };
}

function convTableHtml(conv: ConvBlob): string {
  const rows = (conv.items || [])
    .map((it) => {
      const val = it.g_per_tbsp != null ? `1 大匙 ≈ ${it.g_per_tbsp} 公克` : `1 ${it.piece || '個'} ≈ ${it.g_per_piece} 公克`;
      return `<tr><td>${esc(it.name)}</td><td>${esc(val)}</td><td><a href="https://fdc.nal.usda.gov/food-details/${esc(it.fdc)}/nutrients" target="_blank" rel="noopener noreferrer">美國農業部資料第 ${esc(it.fdc)} 號</a></td></tr>`;
    })
    .join('');
  return `<div class="zd-table-wrap card conv-table-wrap"><table class="zd-table"><thead><tr><th>材料</th><th>換算</th><th>資料來源</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function convSourcesHtml(conv: ConvBlob, asSection = false): string {
  if (!conv.sources) return '';
  const list = `<ol class="card src-list">
<li><a href="${esc(conv.sources.usda.url)}" target="_blank" rel="noopener noreferrer">${esc(conv.sources.usda.title)}</a></li>
<li><a href="${esc(conv.sources.nist.url)}" target="_blank" rel="noopener noreferrer">${esc(conv.sources.nist.title)}</a></li>
</ol>`;
  return asSection ? `<section class="block"><h2 class="h2">資料來源</h2>${list}</section>` : `<h3 class="ing-h">資料來源</h3>${list}`;
}

// ---- 食譜頁廚房工具列的圖示（線條風，沿用文字顏色） ----
const KT_ICONS = {
  wake: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  fav: '<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/>',
  menu: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V3h6v1M12 9v6M9 12h6"/>',
};

function ktIcon(paths: string): string {
  return `<svg class="kt-ic" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
}

interface FacetGroup {
  key: string;
  label: string;
  options?: Array<{ value: string; label: string; count: number }>;
  top?: Array<{ value: string; label: string; count: number }>;
  subs?: Record<string, Array<{ value: string; label: string; count: number }>>;
}

function renderFacetHtml(groups: FacetGroup[]): string {
  return groups
    .map((g) => {
      if (g.key === 'grp' && g.top && g.subs) {
        const topPills = g.top
          .map(
            (o) =>
              `<label class="fopt"><input type="checkbox" name="grp" value="${esc(o.value)}"><span class="fopt-t">${esc(o.label)}</span><span class="fopt-n" data-fc="grp:${esc(o.value)}">${o.count}</span></label>`
          )
          .join('');
        const subBlocks = Object.entries(g.subs)
          .map(
            ([parent, items]) =>
              `<details class="fsub"><summary class="fsub-s">${esc(parent)}：展開細分</summary><div class="fopts">${items
                .map(
                  (o) =>
                    `<label class="fopt"><input type="checkbox" name="grp" value="${esc(o.value)}"><span class="fopt-t">${esc(o.label)}</span><span class="fopt-n" data-fc="grp:${esc(o.value)}">${o.count}</span></label>`
                )
                .join('')}</div></details>`
          )
          .join('');
        return `<fieldset class="fgroup"><legend class="fgroup-h">${esc(g.label)}</legend><div class="fopts">${topPills}</div>${subBlocks}</fieldset>`;
      }
      const opts = (g.options || [])
        .map(
          (o) =>
            `<label class="fopt"><input type="checkbox" name="${esc(g.key)}" value="${esc(o.value)}"><span class="fopt-t">${esc(o.label)}</span><span class="fopt-n" data-fc="${esc(g.key)}:${esc(o.value)}">${o.count}</span></label>`
        )
        .join('');
      return `<fieldset class="fgroup"><legend class="fgroup-h">${esc(g.label)}</legend><div class="fopts">${opts}</div></fieldset>`;
    })
    .join('');
}

export function registerPageRoutes(router: Router): void {
  // robots.txt：維持私人站不給搜尋引擎收錄
  router.get('/robots.txt', () => new Response('User-agent: *\nDisallow: /\n', { headers: { 'content-type': 'text/plain; charset=utf-8' } }));

  // 舊靜態網址相容導向
  router.get('/index.html', () => redirect('/', 301));
  router.get('/login', ({ url }) => redirect(`/account${url.search}`, 302));
  router.get('/recipe/:slug', ({ params }) => {
    const clean = params.slug.endsWith('.html') ? params.slug.slice(0, -5) : params.slug;
    return redirect(`/recipes/${encodeURIComponent(clean)}`, 301);
  });
  router.get('/fridge.html', () => redirect('/fridge', 301));
  router.get('/cuisine-report.html', () => redirect('/explore/', 301));
  router.get('/cuisine-report', () => redirect('/explore/', 301));
  // 「最新食譜」已移除：舊網址一律轉回首頁
  router.get('/new.html', () => redirect('/', 301));
  router.get('/new', () => redirect('/', 301));
  router.get('/conversions.html', () => redirect('/conversions', 301));
  // v2：買菜清單與一週菜單併進「菜單卡」，調味料搬進「料理學 › 基礎構成」
  for (const old of ['/shopping', '/shopping.html', '/week-menu', '/week-menu.html']) router.get(old, () => redirect('/menu', 301));
  for (const old of ['/seasonings', '/seasonings.html']) router.get(old, () => redirect('/explore/basics#seasonings', 301));

  // 1. 首頁：動態找菜（D1 查詢 + 無限捲動，HTML 不帶個人狀態）
  router.get('/', async ({ env }) => {
    const facetsMeta = await getBlob<{ groups: FacetGroup[]; total: number }>(env, 'facets_meta', { groups: [], total: 0 });
    const [firstPage, quickRow] = await Promise.all([
      env.DB.prepare(
        `SELECT r.slug, r.name, r.region_label, r.card_text, r.card_meta, r.time_tag, r.has_photo, r.thumb_file,
                rt.course, rt.variant_count, rt.hands_on_min
         FROM recipes r
         LEFT JOIN recipe_taxonomy rt ON rt.recipe_slug = r.slug
         WHERE r.is_published = 1 AND r.is_dish = 1
         ORDER BY r.order_idx ASC LIMIT 24`
      ).all<{
        slug: string;
        name: string;
        region_label: string;
        card_text: string;
        card_meta: string;
        time_tag: string;
        has_photo: number;
        thumb_file: string;
        course: string | null;
        variant_count: number | null;
        hands_on_min: number | null;
      }>(),
      // 實查 D1（465 道上架家常菜）：嚴格以總時間 total_min <= 30 判斷（total_min 為空不算入），共 159 道
      env.DB.prepare(
        `SELECT COUNT(*) AS n
         FROM recipes r
         WHERE r.is_published = 1 AND r.is_dish = 1
           AND r.total_min IS NOT NULL AND r.total_min <= 30`
      ).first<{ n: number }>(),
    ]);

    const initialCards = (firstPage.results || [])
      .map((r) => {
        const thumb = r.thumb_file
          ? `<img class="dc-photo" src="/assets/photos/${esc(r.thumb_file)}" width="640" height="480" alt="${esc(r.name)}" decoding="async" loading="lazy">`
          : '';
        const kicker = [r.region_label, r.course || ''].filter(Boolean).join('・');
        const varHint = r.variant_count && r.variant_count > 0 ? `・含 ${r.variant_count} 種變化做法` : '';
        return `<li class="dish-card card has-fav${r.has_photo ? ' has-photo' : ''}" data-slug="${esc(r.slug)}"><div class="dc-body">${thumb}<p class="zd-kicker">${esc(kicker)}</p><div class="dc-head"><h2 class="h2 dc-name"><a class="dc-link" href="/recipes/${esc(r.slug)}">${esc(r.name)}</a></h2>${favStarBtnHtml(r.slug, r.name)}</div><p class="dc-tag">${tagBadgeHtml(r.time_tag)}${handsChipHtml(r.hands_on_min)}</p><p class="dc-intro">${esc(r.card_text)}</p><p class="zd-small dc-meta">${esc(r.card_meta + varHint)}</p><p class="zd-small dc-hit" hidden></p></div>${menuAddBtnHtml(r.slug)}</li>`;
      })
      .join('');

    // 首屏 SSR 菜卡於首次繪製前同步讀取已登入快照 zd-snap-v1，立即套上已收藏實心星避免閃爍
    const homeFavPrepaintScript = `<script>(function(){try{var s=null;try{s=JSON.parse(localStorage.getItem('zd-snap-v1')||'null');}catch(e){}var list=s&&s.auth&&s.auth.st!=='pending'&&Array.isArray(s.favorites)?s.favorites:null;if(!list||!list.length)return;var set={};for(var i=0;i<list.length;i++)if(typeof list[i]==='string')set[list[i]]=1;var g=document.getElementById('dish-grid');if(!g)return;g.querySelectorAll('.dc-fav[data-fav-toggle]').forEach(function(b){var slug=b.getAttribute('data-fav-toggle');if(slug&&set[slug]){b.classList.add('is-on');b.setAttribute('aria-pressed','true');var nm=b.getAttribute('data-fav-name')||'';var lb=nm?'取消收藏 '+nm:'取消收藏';b.setAttribute('aria-label',lb);b.title=lb;}});}catch(e){}})();</script>`;

    const quickBtn =
      '<button type="button" class="tool-pill" id="f-quick" aria-pressed="false" title="總時間 30 分鐘內即可上桌">' +
      '<span class="tool-pill-t">30 分鐘上桌</span>' +
      '<span class="tool-pill-n" id="f-quick-n">' +
      (quickRow?.n ?? 0) +
      '</span></button>';

    // 登入：看帳號雲端的收藏；未登入：看這支手機／瀏覽器上收藏的菜（首頁程式依登入狀態自己判斷）
    const favBtn =
      '<button type="button" class="tool-pill" id="f-fav" aria-pressed="false" title="只看我收藏的菜">' +
      '<span class="tool-pill-t">我的收藏</span></button>';

    const body = `<main class="wrap">
<header class="hero card home-hero hero--compact">
  <p class="zd-kicker">${facetsMeta.total} 道家常菜</p>
  <h1 class="dish-name">今天做哪一道？</h1>
</header>
<section class="finder card" id="dyn-finder" aria-label="搜尋與篩選食譜">
  <label class="zd-visually-hidden" for="q">搜尋食譜</label>
  <div class="search-row">
    <input id="q" class="search-in" type="search" autocomplete="off" enterkeyhint="search" placeholder="搜尋菜名、食材或拼音，如：高麗菜">
    <button type="button" class="search-clear" id="q-clear" hidden>清除</button>
  </div>
  <div class="app-toolbar">
    ${quickBtn}
    ${favBtn}
    <label class="app-sort">排序：
      <select id="f-sort" class="app-select">
        <option value="default">預設順序</option>
        <option value="hands_asc">動手時間：短到長</option>
        <option value="time_asc">總時間：短到長</option>
        <option value="time_desc">總時間：長到短</option>
      </select>
    </label>
  </div>
  <div class="applied-bar" id="applied-bar" hidden aria-live="polite"></div>
  <details class="fbox fbox-filter" id="fbox"><summary class="fbox-s fbox-s--filter"><svg class="fbox-ic" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg><span class="fbox-title">分類篩選</span><span class="fbox-caret-closed" aria-hidden="true">▾</span><span class="fbox-caret-open" aria-hidden="true">▴</span><span class="fbox-n" id="fbox-n"></span></summary>
    ${renderFacetHtml(facetsMeta.groups)}
    <div class="f-acts">
      <button type="button" class="zd-btn zd-btn--primary" id="f-go">看結果</button>
      <button type="button" class="zd-btn zd-btn--secondary" id="f-reset">清除全部條件</button>
    </div>
  </details>
  <p class="result-n" id="result-n" aria-live="polite">找到 ${facetsMeta.total} 道</p>
</section>
<p class="none-hit card" id="none-hit" hidden>找不到相符的菜，試試少打幾個字，或清除篩選。</p>
<ul class="dish-grid" id="dish-grid">${initialCards}</ul>${homeFavPrepaintScript}
<p class="feed-status zd-small" id="feed-status" aria-live="polite"></p>
<div id="feed-sentinel" class="feed-sentinel" aria-hidden="true"></div>
</main>`;

    return html(
      renderPage({
        title: "振達廚房｜ChenTa's Kitchen",
        activePath: '/',
        body,
        scripts: ['/app/home.js'],
      }),
      200,
      pageCacheHeaders(env)
    );
  });

  // 2. 食譜詳情頁（HTML 完全不帶個人狀態，供邊緣快取；登入／收藏／菜單卡／筆記由前端接手）
  router.get('/recipes/:slug', async ({ params, env }) => {
    let slug = params.slug;
    if (slug.endsWith('.html')) {
      return redirect(`/recipes/${slug.slice(0, -5)}`, 301);
    }

    const row = await env.DB.prepare(
      `SELECT slug, name, card_text, intro, photo_file, detail_json, detail_html, steps_meta_json
       FROM recipes WHERE slug = ? AND is_published = 1`
    )
      .bind(slug)
      .first<{
        slug: string;
        name: string;
        card_text: string;
        intro: string;
        photo_file: string;
        detail_json: string | null;
        detail_html: string;
        steps_meta_json: string;
      }>();

    if (!row) {
      const redirects = await getBlob<Record<string, { to?: string; title?: string }>>(env, 'redirects', {});
      const rd = redirects[slug];
      if (rd) return redirect(rd.to ? `/recipes/${rd.to}#also-h` : '/', 301);
      return html(
        renderPage({
          title: '找不到這道食譜｜振達廚房',
          body: '<main class="wrap"><div class="card hero"><h1 class="dish-name">找不到這道食譜</h1><p class="intro">這道菜可能已經改名或下架，請回到<a href="/">全部菜色</a>找找看。</p></div></main>',
        }),
        404,
        NO_STORE_HEADERS
      );
    }

    const taxRow = await env.DB.prepare('SELECT hands_on_min FROM recipe_taxonomy WHERE recipe_slug = ?')
      .bind(row.slug)
      .first<{ hands_on_min: number | null }>();
    // 純動態套版：D1 只存結構化資料（detail_json），頁面由 lib/recipe_detail.ts 即時渲染；
    // 改外觀只改 Worker，D1 零寫入。detail_json 尚未同步（上線過渡期）時才退回舊的預烤 HTML。
    const detailData = parseJson<DetailData | null>(row.detail_json, null);
    let detailHtml: string;
    if (detailData && detailData.v) {
      detailHtml = renderRecipeDetail(detailData, { handsOnMin: taxRow?.hands_on_min ?? null });
    } else {
      detailHtml = row.detail_html;
    }

    const convClient = await getBlob<unknown[]>(env, 'conv_client', []);
    const stepsMeta = parseJson<unknown[]>(row.steps_meta_json, []);

    const convBlob = await getBlob<ConvBlob>(env, 'conversions', {});
    const kt = (id: string, icon: string, label: string, pressed = 'false') =>
      `<button type="button" class="kt-btn" id="${id}" aria-pressed="${pressed}" title="${esc(label)}">${ktIcon(icon)}<span class="kt-label">${label}</span></button>`;
    // 廚房工具列：電腦版是右側迷你浮動條（只顯示圖示，滑過去展開字樣），手機版是螢幕底部常駐三鍵列（樣式見 app.css）
    const kitchenDock = `<nav class="kt-dock" id="kt-dock" aria-label="廚房工具">
  ${kt('btn-wakelock', KT_ICONS.wake, '螢幕常亮')}
  ${kt('btn-fav', KT_ICONS.fav, '收藏')}
  ${kt('btn-add-menu', KT_ICONS.menu, '加入菜單卡')}
</nav>`;
    const convDialog = `<dialog class="conv-dialog" id="conv-dialog" aria-labelledby="conv-dialog-h">
  <div class="conv-dlg-in">
    <div class="app-between conv-dlg-head">
      <h2 class="h2" id="conv-dialog-h">量匙換算</h2>
      <button type="button" class="zd-btn zd-btn--secondary" id="conv-close">關閉</button>
    </div>
    <p class="zd-small">食譜頁在公克數旁邊會寫「約幾大匙、幾瓣、幾片」，沒有秤也能做。下面是常用材料的換算。</p>
    ${convTableHtml(convBlob)}
    ${convSourcesHtml(convBlob)}
  </div>
</dialog>`;

    const cookLogPanel = `<section class="block" id="cook-log-sec" aria-labelledby="cook-log-h">
  <h2 class="h2" id="cook-log-h">我的做菜筆記與紀錄</h2>
  <div class="card app-panel">
    <div id="cook-log-auth" hidden>
      <div class="app-note-box">
        <label class="app-label" for="personal-note">常駐個人備註（只有自己看得到，例如：醬油減半、蒜末加倍）</label>
        <textarea id="personal-note" class="app-textarea" rows="2" placeholder="寫下你做這道菜的微調心得..."></textarea>
        <div class="app-actions"><button type="button" class="zd-btn zd-btn--secondary" id="btn-save-note">儲存備註</button><span class="zd-small" id="note-status"></span></div>
      </div>
      <hr class="app-hr">
      <form id="cook-log-form" class="app-form-grid">
        <h3 class="h3">新增一次做菜紀錄</h3>
        <div class="app-row">
          <label class="app-field"><span>日期</span><input type="date" id="log-date" class="app-input"></label>
          <label class="app-field"><span>評分</span>
            <select id="log-rating" class="app-select">
              <option value="">不評分</option>
              <option value="5">★★★★★ 超好吃（5）</option>
              <option value="4">★★★★☆ 很不錯（4）</option>
              <option value="3">★★★☆☆ 普通（3）</option>
              <option value="2">★★☆☆☆ 需調整（2）</option>
              <option value="1">★☆☆☆☆ 不合胃口（1）</option>
            </select>
          </label>
          <label class="app-field"><span>份數倍數</span><input type="number" step="0.5" min="0.5" max="10" id="log-servings" class="app-input" placeholder="1"></label>
        </div>
        <label class="app-field"><span>本次實作心得</span><textarea id="log-notes" class="app-textarea" rows="2" placeholder="火候、調味、家人反應..."></textarea></label>
        <label class="app-toggle app-log-fridge" id="log-fridge-row" hidden><input type="checkbox" id="log-fridge-used"> <span>這道菜的主料用完了，從冰箱移除（<span id="log-fridge-items"></span>）</span></label>
        <div class="app-actions"><button type="submit" class="zd-btn zd-btn--primary">記錄這次做菜</button></div>
      </form>
      <div id="cook-log-list" class="app-log-list"></div>
    </div>
    <div id="cook-log-guest">
      <p class="intro">登入帳號後，可以在每道食譜記錄<strong>專屬自己的做菜日誌、星級評分、調味微調備註</strong>，並跨手機與平板同步步驟勾選與常用份量。</p>
      <p><a class="zd-btn zd-btn--primary" href="/account">前往登入／註冊</a></p>
    </div>
  </div>
</section>`;

    const body = `<main class="wrap" data-slug="${esc(row.slug)}">
${detailHtml}
${cookLogPanel}
</main>
${kitchenDock}
${convDialog}
<script>window.ZD_CONV=${safeJsonForScript(convClient)};window.ZD_KEY=${safeJsonForScript(row.slug)};window.ZD_STEPS_META=${safeJsonForScript(stepsMeta)};</script>`;

    return html(
      renderPage({
        title: `${row.name}｜振達廚房`,
        description: row.card_text || row.intro,
        body,
        ogImage: row.photo_file ? `/assets/photos/${row.slug}.og.jpg` : undefined,
        scripts: ['/app/recipe.js'],
        bodyClass: 'has-dock',
      }),
      200,
      pageCacheHeaders(env)
    );
  });

  // 3. 菜單卡：像購物車。挑好的菜、每道的份數、合併後的採買清單都在這一頁（沒有挑菜器，挑菜回首頁）。
  // 個人頁一律 private, no-store；有有效 session 時內嵌 #zd-boot 避免初次載入閃跳。
  router.get('/menu', async ({ env, auth }) => {
    const bootData = auth ? await buildBootstrapPayload(env, auth) : undefined;
    const hhName = auth && auth.household ? auth.household.name : '';
    const body = `<main class="wrap mc-main" id="mc-app">
<header class="hero card hero--compact">
  <div class="hero-compact-row">
    <div>
      <p class="zd-kicker">菜單卡<span id="mc-hh-kicker">${hhName ? `・${esc(hhName)}共享` : ''}</span></p>
      <h1 class="dish-name">這一餐，想煮哪幾道？</h1>
    </div>
    <p class="hero-sync-note" id="mc-sync-intro"${auth ? ' hidden' : ''}>存在本機；<a href="/account">登入</a>可全家共用</p>
  </div>
</header>

<section class="card mc-card" id="mc-dishes" aria-labelledby="mc-dishes-h">
  <div class="app-between mc-dishes-head">
    <h2 class="finder-h" id="mc-dishes-h">這次要煮的<span class="sl-n" id="mc-n"></span></h2>
    <div class="mc-dishes-tools">
      <div class="mc-batch-ppl" id="mc-batch-ppl" hidden>
        <span class="mc-batch-label">全部設為</span>
        <div class="mc-ppl" role="group" aria-label="全部設為幾人份">
          <button type="button" class="mc-ppl-b" id="mc-batch-dec" aria-label="減少全部人份">−</button>
          <span class="mc-ppl-v" id="mc-batch-val">2 人份</span>
          <button type="button" class="mc-ppl-b" id="mc-batch-inc" aria-label="增加全部人份">＋</button>
        </div>
        <button type="button" class="zd-btn zd-btn--secondary mc-batch-apply" id="mc-batch-apply">套用</button>
      </div>
      <button type="button" class="zd-btn zd-btn--secondary" id="mc-clear" hidden>清空菜單卡</button>
    </div>
  </div>
  <div class="mc-empty" id="mc-empty" hidden>
    <p class="finder-tip">菜單卡還是空的。先到食譜庫挑幾道想煮的菜，按「加入菜單卡」就會出現在這裡。</p>
    <a class="zd-btn zd-btn--primary" href="/">到食譜庫挑菜</a>
  </div>
  <ul class="mc-list" id="mc-list" aria-label="這次要煮的"></ul>
  <p class="zd-small" id="mc-status" role="status" aria-live="polite"></p>
</section>

<section class="card mc-card" id="mc-shop" aria-labelledby="mc-shop-h">
  <div class="app-between mc-shop-head">
    <h2 class="finder-h" id="mc-shop-h">採買清單<span class="sl-n" id="mc-shopn"></span></h2>
    <div class="mc-shop-tools">
      <label class="app-toggle mc-hide-bought" id="mc-hide-wrap" hidden><input type="checkbox" id="mc-hide-bought"> <span>隱藏已買</span></label>
      <span class="zd-small" id="mc-sync-meta"></span>
    </div>
  </div>
  <p class="finder-tip" id="mc-scale" hidden></p>
  <div id="mc-groups"></div>

  <details class="sl-staples" id="mc-stapbox" hidden>
    <summary class="fbox-s"><span>家裡常備的先不列</span><span class="fbox-n" id="mc-stapn"></span></summary>
    <p class="finder-tip">這幾道菜用到、但家裡通常都有的調味料。需要買的打勾，就會加進上面的清單。</p>
    <ul class="shop-list" id="mc-staplist"></ul>
  </details>

  <div class="app-custom-box" id="mc-custom-box">
    <h3 class="ing-h">另外要添購的</h3>
    <form id="mc-custom-form" class="app-inline-form">
      <input type="text" id="mc-custom-name" class="app-input" placeholder="例如：鮮奶、衛生紙、奇異果" maxlength="80" required>
      <input type="text" id="mc-custom-qty" class="app-input app-input-sm" placeholder="數量（選填）" maxlength="40">
      <button type="submit" class="zd-btn zd-btn--primary">加進去</button>
    </form>
    <ul class="shop-list" id="mc-custom-list"></ul>
  </div>

  <div class="sl-restock" id="mc-restock" hidden>
    <p class="finder-tip" id="mc-restock-msg">勾選買到的生鮮品項後，就能一次收進冰箱清單（不含常備調味與乾貨）。</p>
    <button type="button" class="zd-btn zd-btn--primary mc-restock-btn" id="mc-restock-btn" disabled>先勾選買到的生鮮</button>
  </div>

  <div class="shop-actions mc-sub-actions">
    <button type="button" class="zd-btn zd-btn--secondary" id="mc-copy">複製未買清單</button>
    <button type="button" class="mc-text-btn" id="mc-clear-bought">清除已買勾選</button>
    <span class="shop-msg" id="mc-copymsg" role="status" aria-live="polite"></span>
  </div>
</section>
</main>`;

    return html(
      renderPage({
        title: '菜單卡｜振達廚房',
        activePath: '/menu',
        body,
        bootData,
        scripts: ['/assets/shopping.js', '/app/menu-app.js'],
      }),
      200,
      NO_STORE_HEADERS
    );
  });

  // 4. 清冰箱：先把冰箱裡有的食材記在資料表，按「看看能煮什麼」才比對
  // 個人頁一律 private, no-store；SSR 直出常用食材（#fr-quick），已登入時一併直出冰箱清單，
  // 未登入時於首幀前以同步 inline script 預畫 localStorage 清單，消除載入後跳動。
  router.get('/fridge', async ({ env, auth }) => {
    const [bootData, rawFridgeBlob] = await Promise.all([
      auth ? buildBootstrapPayload(env, auth) : Promise.resolve(undefined),
      getBlob<FridgeDataLike>(env, 'fridge_data', {}),
    ]);
    const fridgeBlob = transformFridgeData(rawFridgeBlob);

    const entries = Array.isArray(fridgeBlob.entries) ? fridgeBlob.entries : [];
    const quickIndices = Array.isArray(fridgeBlob.quick) ? fridgeBlob.quick : [];
    const idxByName = new Map<string, number>();
    entries.forEach((e, idx) => {
      if (e && e.n && !idxByName.has(e.n)) idxByName.set(e.n, idx);
    });

    const ssrItems: string[] = auth && bootData?.fridge?.items ? bootData.fridge.items : [];
    const ssrTimes: Record<string, string> = auth && bootData?.fridge?.item_times ? bootData.fridge.item_times : {};
    const ssrSet = new Set(ssrItems);

    const formatAgeTw = (iso?: string): string => {
      if (!iso) return '';
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return '';
      const offset = 8 * 3600 * 1000;
      const nowDay = Math.floor((Date.now() + offset) / 86400000);
      const itemDay = Math.floor((d.getTime() + offset) / 86400000);
      const diff = nowDay - itemDay;
      if (diff <= 0) return '今天入庫';
      if (diff === 1) return '昨天入庫';
      return `${diff} 天前入庫`;
    };

    const quickGroups = Array.isArray(fridgeBlob.quickGroups) ? fridgeBlob.quickGroups : [{ label: '常用食材', items: quickIndices }];
    const quickHtml = quickGroups
      .map((group) => `<li class="fr-q-group"><span class="fr-q-label">${esc(group.label)}</span><ul class="fr-q-items">${group.items.map((idx) => {
        const entry = entries[idx];
        if (!entry || !entry.n) return '';
        const on = ssrSet.has(entry.n);
        return `<li><button type="button" class="fr-q-b${on ? ' on' : ''}" data-i="${idx}" data-name="${esc(entry.n)}" aria-pressed="${on ? 'true' : 'false'}">${esc(entry.n)}</button></li>`;
      }).join('')}</ul></li>`)
      .join('');

    const delIconSvg =
      '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';

    const tbodyHtml = ssrItems
      .map((name) => {
        const idx = idxByName.get(name);
        const idxAttr = idx !== undefined ? ` data-i="${idx}"` : '';
        const delAttr = idx !== undefined ? ` data-del="${idx}"` : '';
        const age = formatAgeTw(ssrTimes[name]);
        const ageHtml = age ? `<span class="fr-item-age">${esc(age)}</span>` : '';
        return `<tr${idxAttr} data-name="${esc(name)}"><td class="fr-td-n"><div class="fr-item-cell"><span class="fr-item-name">${esc(name)}</span>${ageHtml}</div></td><td class="fr-td-act"><button type="button" class="fr-del-btn"${delAttr} data-del-name="${esc(name)}" aria-label="刪除 ${esc(name)}" title="刪除 ${esc(name)}">${delIconSvg}</button></td></tr>`;
      })
      .join('');

    const hasItems = ssrItems.length > 0;
    const havenText = hasItems ? `（${ssrItems.length} 樣）` : '';

    // 未登入時清單存在本機 localStorage：於首次繪製前同步將清單寫進表格並點亮常用食材，避免先空後跳（CLS ≈ 0）
    const legacyMapJson = safeJsonForScript(FRIDGE_LEGACY_NAME_MAP);
    const guestPrepaintScript = auth
      ? ''
      : `<script>(function(){try{var raw=localStorage.getItem('zd_fridge_v2');var items=raw?JSON.parse(raw):[];if(!Array.isArray(items)||!items.length)return;var legacy=${legacyMapJson};var times={};try{var tm=JSON.parse(localStorage.getItem('zd_fridge_times_v1')||'{}');if(tm&&typeof tm==='object'){Object.keys(tm).forEach(function(k){var nk=legacy[k]||k;if(nk&&!times[nk])times[nk]=tm[k];});}}catch(e){}var now=new Date(),today=new Date(now.getFullYear(),now.getMonth(),now.getDate()).getTime();function fmt(iso){if(!iso)return '';var d=new Date(iso);if(isNaN(d.getTime()))return '';var diff=Math.round((today-new Date(d.getFullYear(),d.getMonth(),d.getDate()).getTime())/86400000);return diff<=0?'今天入庫':diff===1?'昨天入庫':diff+' 天前入庫';}var tb=document.getElementById('fr-tbody'),hn=document.getElementById('fr-haven'),em=document.getElementById('fr-haveempty'),tw=document.getElementById('fr-table-wrap'),cl=document.getElementById('fr-clear'),qk=document.getElementById('fr-quick');if(!tb)return;var seen={},clean=[];items.forEach(function(x){var s0=String(x||'').trim();var s=legacy[s0]||s0;if(s&&!seen[s]){seen[s]=1;clean.push(s);}});if(!clean.length)return;var frag=document.createDocumentFragment();clean.forEach(function(nm){var tr=document.createElement('tr');tr.dataset.name=nm;var td1=document.createElement('td');td1.className='fr-td-n';var cell=document.createElement('div');cell.className='fr-item-cell';var sp=document.createElement('span');sp.className='fr-item-name';sp.textContent=nm;cell.appendChild(sp);var age=fmt(times[nm]);if(age){var sa=document.createElement('span');sa.className='fr-item-age';sa.textContent=age;cell.appendChild(sa);}td1.appendChild(cell);tr.appendChild(td1);var td2=document.createElement('td');td2.className='fr-td-act';var btn=document.createElement('button');btn.type='button';btn.className='fr-del-btn';btn.dataset.delName=nm;btn.setAttribute('aria-label','刪除 '+nm);btn.title='刪除 '+nm;btn.innerHTML='<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';td2.appendChild(btn);tr.appendChild(td2);frag.appendChild(tr);});tb.appendChild(frag);if(hn)hn.textContent='（'+clean.length+' 樣）';if(em)em.hidden=true;if(tw)tw.hidden=false;if(cl)cl.hidden=false;if(qk){qk.querySelectorAll('.fr-q-b[data-name]').forEach(function(b){if(seen[b.dataset.name]){b.classList.add('on');b.setAttribute('aria-pressed','true');}});}}catch(e){}})();</script>`;

    const hhName = auth && auth.household ? auth.household.name : '';
    const body = `<main class="wrap">
<header class="hero card hero--compact">
  <div class="hero-compact-row">
    <div>
      <p class="zd-kicker">清冰箱<span id="fr-hh-kicker">${hhName ? `・${esc(hhName)}共享庫存` : ''}</span></p>
      <h1 class="dish-name">冰箱裡有什麼？</h1>
    </div>
    <p class="hero-sync-note" id="fr-sync-intro"${auth ? ' hidden' : ''}>存在本機；<a href="/account">登入</a>可全家共用</p>
  </div>
</header>
<div id="fr-app">
  <section class="card fr-card" aria-labelledby="fr-have-h">
    <h2 class="finder-h" id="fr-have-h">我的冰箱<span class="fr-n" id="fr-haven">${havenText}</span></h2>
    <div class="search-row fr-addrow">
      <input id="fr-q" class="search-in" type="search" autocomplete="off" enterkeyhint="done" placeholder="輸入食材，例如：雞腿、番茄、豆腐" aria-label="輸入要加入冰箱的食材" aria-controls="fr-sug">
      <button type="button" class="zd-btn zd-btn--primary" id="fr-add">新增</button>
    </div>
    <ul class="fr-sug" id="fr-sug" aria-label="符合的食材"></ul>
    <p class="finder-tip" id="fr-msg" role="status" aria-live="polite"></p>
    <p class="fr-quick-h">常用食材，點一下就加入</p>
    <ul class="fr-quick" id="fr-quick">${quickHtml}</ul>
    <p class="finder-tip" id="fr-haveempty"${hasItems ? ' hidden' : ''}>冰箱還是空的，先加幾樣食材吧。</p>
    <div class="zd-table-wrap card fr-table-wrap" id="fr-table-wrap"${hasItems ? '' : ' hidden'}>
      <table class="zd-table fr-table" id="fr-table">
        <thead><tr><th scope="col">現有食材</th><th scope="col" class="fr-th-act">移除</th></tr></thead>
        <tbody id="fr-tbody">${tbodyHtml}</tbody>
      </table>
    </div>
    <div class="shop-actions fr-go-row">
      <button type="button" class="zd-btn zd-btn--primary fr-go" id="fr-go">看看能煮什麼</button>
      <button type="button" class="zd-btn zd-btn--secondary" id="fr-clear"${hasItems ? '' : ' hidden'}>全部清空</button>
    </div>
  </section>
  <section id="fr-out" aria-live="polite"></section>
</div>${guestPrepaintScript}
</main>`;

    return html(
      renderPage({
        title: '清冰箱｜振達廚房',
        activePath: '/fridge',
        body,
        bootData,
        scripts: ['/assets/fridge.js', '/app/fridge-app.js'],
      }),
      200,
      NO_STORE_HEADERS
    );
  });

  // 5. 量匙換算：保留可直接開的頁面（導覽列不放；食譜頁用彈窗呈現同一份資料）
  router.get('/conversions', async ({ env }) => {
    const conv = await getBlob<ConvBlob>(env, 'conversions', {});
    const body = `<main class="wrap">
<header class="hero card"><p class="zd-kicker">量匙換算</p><h1 class="dish-name">湯匙與目測換算表</h1>
<p class="intro">食譜頁在公克數旁邊會寫「約幾大匙、幾瓣、幾片」，沒有秤也能做。</p></header>
<section class="block"><h2 class="h2">每樣材料的換算</h2>
${convTableHtml(conv)}</section>
${convSourcesHtml(conv, true)}
</main>`;

    return html(
      renderPage({ title: '湯匙與目測換算表｜振達廚房', activePath: '/conversions', body }),
      200,
      pageCacheHeaders(env)
    );
  });

  // 9. 帳號與家庭群組管理頁（一律 private, no-store；有有效 session 時內嵌 #zd-boot）
  router.get('/account', async ({ env, auth }) => {
    const validAuth = auth && auth.user.status !== 'disabled' ? auth : null;
    const bootData = validAuth ? await buildBootstrapPayload(env, validAuth) : undefined;
    const body = `<main class="wrap">
<header class="hero card">
  <p class="zd-kicker">帳號與家庭同步</p>
  <h1 class="dish-name" id="acct-h1">登入或建立帳號</h1>
  <p class="intro">每個家庭成員可擁有獨立帳號：<strong>菜單卡（含採買清單）與冰箱庫存</strong>會與同一個家庭群組即時共享；<strong>食譜做菜日誌、評分、個人備註與收藏</strong>則各自獨立保存。</p>
</header>
<div id="account-app" class="app-stack"></div>
<p class="acct-legal zd-small"><a href="/privacy">隱私權政策</a>・<a href="/terms">使用條款</a></p>
</main>`;

    return html(
      renderPage({
        title: '帳號與家庭群組｜振達廚房',
        activePath: '/account',
        body,
        bootData,
        scripts: ['/app/account-app.js'],
      }),
      200,
      NO_STORE_HEADERS
    );
  });

  // 10. 公開隱私權政策（免登入 HTTP 200，供 Google OAuth 驗證與使用者查閱）
  router.get('/privacy', async ({ env }) => {
    const body = `<main class="wrap legal-main">
<header class="hero card">
  <p class="zd-kicker">隱私權政策</p>
  <h1 class="dish-name">振達廚房隱私權政策</h1>
  <p class="intro">最後更新日期：2026-12-13。本頁說明「振達廚房」如何蒐集、使用與保護您的帳號與家庭同步資料。</p>
</header>
<section class="card app-panel legal-card">
  <h2 class="h2">一、資料蒐集範圍</h2>
  <p>「振達廚房」為私人家庭食譜與日常烹調整理網站。未登入訪客僅能唯讀瀏覽食譜庫與食譜內容，不須提供個人資料。</p>
  <p>當您選擇建立帳號或透過 Google 帳號登入時，本網站僅會取得與保存以下必要資訊：</p>
  <ul class="legal-list">
    <li><strong>基本帳號識別資料</strong>：顯示名稱、使用者帳號、Email 電子郵件（若使用 Google OAuth 登入，僅向 Google 請求 <code>openid email profile</code> 範圍，取得您的 Email、顯示名稱與唯一識別碼）。</li>
    <li><strong>個人與家庭使用資料</strong>：您主動建立的個人收藏、步驟勾選、常用份量倍數、做菜紀錄與備註，以及所屬家庭群組共享的菜單卡、採買清單與冰箱庫存。</li>
  </ul>

  <h2 class="h2">二、資料使用方式</h2>
  <p>上述資料僅用於帳號登入驗證、管理員帳號開通審核，以及跨裝置與家庭成員之間的食譜與廚房資料同步。本網站<strong>絕不將您的資料用於廣告追蹤、商業推銷，亦不對外販售、出租或分享給任何第三方</strong>。</p>

  <h2 class="h2">三、帳號與資料刪除</h2>
  <p>您可隨時聯繫網站管理員申請停用或刪除您的帳號。帳號刪除後，系統將立即清除您的登入工作階段、帳號紀錄、個人收藏與做菜日誌；若您為該家庭群組的唯一成員，該群組的共享清單資料也會一併移除。</p>

  <h2 class="h2">四、相關文件</h2>
  <p>請一併參閱<a href="/terms">使用條款</a>。若對隱私權政策有任何疑問，請聯繫網站管理員。</p>
  <div class="app-actions" style="margin-top:16px">
    <a class="zd-btn zd-btn--secondary" href="/terms">閱讀使用條款</a>
    <a class="zd-btn zd-btn--secondary" href="/account">前往登入頁</a>
    <a class="zd-btn zd-btn--secondary" href="/">回食譜庫</a>
  </div>
</section>
</main>`;

    return html(
      renderPage({
        title: '隱私權政策｜振達廚房',
        activePath: '/privacy',
        body,
      }),
      200,
      pageCacheHeaders(env)
    );
  });

  // 11. 公開使用條款（免登入 HTTP 200）
  router.get('/terms', async ({ env }) => {
    const body = `<main class="wrap legal-main">
<header class="hero card">
  <p class="zd-kicker">使用條款</p>
  <h1 class="dish-name">振達廚房使用條款</h1>
  <p class="intro">最後更新日期：2026-12-13。使用「振達廚房」網站與帳號功能前，請先了解以下約定。</p>
</header>
<section class="card app-panel legal-card">
  <h2 class="h2">一、網站性質與內容說明</h2>
  <p>「振達廚房」為私人家庭食譜整理站，站內食譜步驟、份量換算與料理學整理均源自公開資料與日常實作筆記，僅供個人與家庭烹調參考。各道食譜頁底均附原始參考連結；實際烹調時請依自身飲食習慣、過敏原與廚房安全自行斟酌。</p>

  <h2 class="h2">二、帳號審核與分級使用</h2>
  <ul class="legal-list">
    <li>未登入訪客可自由瀏覽公開食譜庫、食譜內頁與量匙換算表。</li>
    <li>新註冊帳號預設須經網站管理員審核開通（或持管理員核發之有效註冊邀請碼立即開通），開通後方可使用料理學、個人收藏與做菜紀錄，並在建立或加入家庭群組後使用菜單卡與清冰箱同步功能。</li>
  </ul>

  <h2 class="h2">三、使用規範與管理權限</h2>
  <p>請妥善保管您的帳號密碼與家庭邀請碼，勿將私人邀請碼公開散播或進行干擾網站運作之行為。網站管理員保留依實際需求調整註冊開放狀態，以及停用或刪除違規或不再使用帳號之權利。</p>

  <h2 class="h2">四、隱私保護</h2>
  <p>關於個人資料與 Google 登入之蒐集與使用，請詳閱<a href="/privacy">隱私權政策</a>。</p>
  <div class="app-actions" style="margin-top:16px">
    <a class="zd-btn zd-btn--secondary" href="/privacy">閱讀隱私權政策</a>
    <a class="zd-btn zd-btn--secondary" href="/account">前往登入頁</a>
    <a class="zd-btn zd-btn--secondary" href="/">回食譜庫</a>
  </div>
</section>
</main>`;

    return html(
      renderPage({
        title: '使用條款｜振達廚房',
        activePath: '/terms',
        body,
      }),
      200,
      pageCacheHeaders(env)
    );
  });
}
