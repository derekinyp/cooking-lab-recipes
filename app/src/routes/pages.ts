import { esc, fmtMin, parseJson, safeJsonForScript } from '../lib/escape.ts';
import { renderPage } from '../lib/layout.ts';
import { renderRecipeDetail, type DetailData } from '../lib/recipe_detail.ts';
import { html, redirect, type Router } from '../lib/router.ts';
import type { AuthContext, Env } from '../types.ts';

const TAG_BADGE: Record<string, [string, string]> = {
  quick: ['平日可做（30 分鐘內）', 'ok'],
  mid: ['30–60 分鐘', 'na'],
  long: ['1 小時以上', 'na'],
};

function tagBadgeHtml(tag: string): string {
  const [label, cls] = TAG_BADGE[tag] || TAG_BADGE.long;
  return `<span class="zd-signal zd-signal--${cls} tag">${esc(label)}</span>`;
}

const PICK_TAG = '家常精選';

// 「家常精選」標籤晶片（卡片與食譜頁共用；link=true 時點了回首頁並只看家常精選）
function pickChipHtml(link: boolean): string {
  return link
    ? '<a class="zd-signal tag tag-pick tag-pick-link" href="/?collection=' + encodeURIComponent(PICK_TAG) + '" title="看全部家常精選">' + PICK_TAG + '</a>'
    : '<span class="zd-signal tag tag-pick">' + PICK_TAG + '</span>';
}

function hasPick(collectionJson: string | null | undefined): boolean {
  return parseJson<string[]>(collectionJson, []).includes(PICK_TAG);
}

async function getBlob<T>(env: Env, key: string, fallback: T): Promise<T> {
  const row = await env.DB.prepare('SELECT json FROM app_blobs WHERE key = ?').bind(key).first<{ json: string }>();
  return parseJson<T>(row?.json, fallback);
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
  router.get('/shopping.html', () => redirect('/shopping', 301));
  router.get('/week-menu.html', () => redirect('/week-menu', 301));
  router.get('/fridge.html', () => redirect('/fridge', 301));
  router.get('/cuisine-report.html', () => redirect('/explore/', 301));
  // 「最新食譜」已移除：舊網址一律轉回首頁
  router.get('/new.html', () => redirect('/', 301));
  router.get('/new', () => redirect('/', 301));
  router.get('/seasonings.html', () => redirect('/seasonings', 301));
  router.get('/conversions.html', () => redirect('/conversions', 301));

  // 1. 首頁：動態找菜（D1 查詢 + 分頁，告別 490 KB 肥大頁面）
  router.get('/', async ({ env, auth }) => {
    const facetsMeta = await getBlob<{ groups: FacetGroup[]; total: number }>(env, 'facets_meta', { groups: [], total: 0 });
    const firstPage = await env.DB.prepare(
      `SELECT r.slug, r.name, r.region_label, r.card_text, r.card_meta, r.time_tag, r.has_photo, r.thumb_file,
              rt.course, rt.variant_count, rt.collection_tags_json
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
      collection_tags_json: string | null;
    }>();

    const initialCards = (firstPage.results || [])
      .map((r) => {
        const thumb = r.thumb_file
          ? `<img class="dc-photo" src="/assets/photos/${esc(r.thumb_file)}" width="640" height="480" alt="${esc(r.name)}" decoding="async" loading="lazy">`
          : '';
        const kicker = [r.region_label, r.course || ''].filter(Boolean).join('・');
        const varHint = r.variant_count && r.variant_count > 0 ? `・含 ${r.variant_count} 種變化做法` : '';
        return `<li class="dish-card card${r.has_photo ? ' has-photo' : ''}" data-slug="${esc(r.slug)}"><a href="/recipes/${esc(r.slug)}">${thumb}<p class="zd-kicker">${esc(kicker)}</p><h2 class="h2 dc-name">${esc(r.name)}</h2><p class="dc-tag">${tagBadgeHtml(r.time_tag)}${hasPick(r.collection_tags_json) ? pickChipHtml(false) : ''}</p><p class="dc-intro">${esc(r.card_text)}</p><p class="zd-small dc-meta">${esc(r.card_meta + varHint)}</p><p class="zd-small dc-hit" hidden></p></a></li>`;
      })
      .join('');

    const pickRow = await env.DB.prepare(
      'SELECT COUNT(*) AS n FROM recipe_taxonomy rt JOIN recipes r ON r.slug = rt.recipe_slug WHERE r.is_published = 1 AND r.is_dish = 1 AND rt.collection_tags_json LIKE ?'
    )
      .bind('%"' + PICK_TAG + '"%')
      .first<{ n: number }>();
    const pickChip =
      '<label class="fopt fopt-pick" id="f-pick" title="日常最常做、家裡就能上桌的菜"><input type="checkbox" name="col" value="' +
      PICK_TAG +
      '"> <span class="fopt-t">' +
      PICK_TAG +
      '</span><span class="fopt-n">' +
      (pickRow?.n ?? 0) +
      '</span></label>';

    const favFilterBtn = auth
      ? '<label class="app-toggle"><input type="checkbox" id="f-fav"> <span>只看我的收藏</span></label>'
      : '';

    const body = `<main class="wrap">
<header class="hero card home-hero">
  <p class="zd-kicker">${facetsMeta.total} 道代表菜</p>
  <h1 class="dish-name">今天做哪一道？</h1>
  <p class="intro">台灣家庭的日常菜，從白菜滷、三杯雞到義大利麵。每道都有材料、購物清單、流程圖、步驟計時與個人做菜筆記。</p>
</header>
<section class="finder card" id="dyn-finder" aria-label="找菜">
  <label class="finder-h" for="q">找菜</label>
  <div class="search-row">
    <input id="q" class="search-in" type="search" autocomplete="off" enterkeyhint="search" placeholder="輸入菜名、別名、變化做法、食材或拼音，例如：高麗菜、可樂雞翅、luroufan">
    <button type="button" class="search-clear" id="q-clear" hidden>清除</button>
  </div>
  <div class="app-toolbar">
    <label class="app-sort">排序：
      <select id="f-sort" class="app-select">
        <option value="default">預設順序</option>
        <option value="hands_asc">動手時間：短到長</option>
        <option value="time_asc">總時間：短到長</option>
        <option value="time_desc">總時間：長到短</option>
        ${auth ? '<option value="cooked">我最常煮</option>' : ''}
      </select>
    </label>
    ${pickChip}
    ${favFilterBtn}
  </div>
  <details class="fbox" id="fbox"><summary class="fbox-s"><span>用分類找</span><span class="fbox-n" id="fbox-n"></span></summary>
    ${renderFacetHtml(facetsMeta.groups)}
    <div class="f-acts">
      <button type="button" class="zd-btn zd-btn--primary" id="f-go">看結果</button>
      <button type="button" class="zd-btn zd-btn--secondary" id="f-reset">清除全部條件</button>
    </div>
  </details>
  <p class="result-n" id="result-n" aria-live="polite">共 ${facetsMeta.total} 道</p>
</section>
<p class="none-hit card" id="none-hit" hidden>找不到相符的菜，試試少打幾個字，或清除篩選。</p>
<ul class="dish-grid" id="dish-grid">${initialCards}</ul>
<nav class="app-pager" id="pager" aria-label="分頁"></nav>
</main>`;

    return html(
      renderPage({
        title: "振達廚房｜ChenTa's Kitchen",
        activePath: '/',
        backLink: false,
        auth,
        body,
        scripts: ['/app/home.js'],
      })
    );
  });

  // 2. 食譜詳情頁（含步驟計時器、螢幕恆亮廚房模式、個人收藏與做菜日誌）
  router.get('/recipes/:slug', async ({ params, env, auth }) => {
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
          auth,
          body: '<main class="wrap"><div class="card hero"><h1 class="dish-name">找不到這道食譜</h1><p class="intro">這道菜可能已經改名或下架，請回到<a href="/">全部菜色</a>找找看。</p></div></main>',
        }),
        404
      );
    }

    const taxRow = await env.DB.prepare('SELECT collection_tags_json FROM recipe_taxonomy WHERE recipe_slug = ?')
      .bind(row.slug)
      .first<{ collection_tags_json: string | null }>();
    // 純動態套版：D1 只存結構化資料（detail_json），頁面由 lib/recipe_detail.ts 即時渲染；
    // 改外觀只改 Worker，D1 零寫入。detail_json 尚未同步（上線過渡期）時才退回舊的預烤 HTML。
    const pick = hasPick(taxRow?.collection_tags_json);
    const detailData = parseJson<DetailData | null>(row.detail_json, null);
    let detailHtml: string;
    if (detailData && detailData.v) {
      detailHtml = renderRecipeDetail(detailData, { pick });
    } else {
      detailHtml = row.detail_html;
    }
    if (!detailData && pick) {
      // 標籤列（時間標籤後面）加上「家常精選」晶片；找不到標籤列就維持原樣
      detailHtml = detailHtml.replace(/(<p class="tagline">\s*(?:<span class="zd-signal[^>]*>[^<]*<\/span>)?)/, (m) => m + pickChipHtml(true));
    }

    const convClient = await getBlob<unknown[]>(env, 'conv_client', []);
    const stepsMeta = parseJson<unknown[]>(row.steps_meta_json, []);

    const kitchenBar = `<section class="card app-kitchen-bar" id="kitchen-bar" aria-label="廚房互動工具">
  <div class="app-kb-row">
    <button type="button" class="zd-btn zd-btn--secondary" id="btn-wakelock" aria-pressed="false">保持螢幕恆亮</button>
    <button type="button" class="zd-btn zd-btn--secondary" id="btn-add-shop">加入買菜清單</button>
    <button type="button" class="zd-btn zd-btn--secondary" id="btn-add-week" aria-expanded="false" aria-controls="add-week-box">排進本週某一天</button>
    <button type="button" class="zd-btn zd-btn--secondary" id="btn-fav" aria-pressed="false">☆ 收藏這道菜</button>
    <span class="zd-small app-sync-hint" id="recipe-sync-hint">${auth ? '已連線個人雲端同步' : '未登入：目前僅存於本機，登入後可跨裝置同步與記錄筆記'}</span>
  </div>
  <div class="app-kb-row app-add-week" id="add-week-box" hidden>
    <label class="app-sort">排在本週：
      <select id="add-week-day" class="app-select">
        <option value="0">週一</option><option value="1">週二</option><option value="2">週三</option><option value="3">週四</option><option value="4">週五</option><option value="5">週六</option><option value="6">週日</option>
      </select>
    </label>
    <button type="button" class="zd-btn zd-btn--primary" id="btn-add-week-go">排進去</button>
    <a class="zd-small" href="/week-menu" id="add-week-link">看一週菜單</a>
  </div>
</section>`;

    const cookLogPanel = `<section class="block" id="cook-log-sec" aria-labelledby="cook-log-h">
  <h2 class="h2" id="cook-log-h">我的做菜筆記與紀錄</h2>
  <div class="card app-panel">
    ${
      auth
        ? `<div class="app-note-box">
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
    <div id="cook-log-list" class="app-log-list"></div>`
        : `<p class="intro">登入帳號後，可以在每道食譜記錄<strong>專屬自己的做菜日誌、星級評分、調味微調備註</strong>，並跨手機與平板同步步驟勾選與常用份量。</p>
           <p><a class="zd-btn zd-btn--primary" href="/account">前往登入／註冊</a></p>`
    }
  </div>
</section>`;

    const body = `<main class="wrap" data-slug="${esc(row.slug)}">
${kitchenBar}
${detailHtml}
${cookLogPanel}
</main>
<script>window.ZD_CONV=${safeJsonForScript(convClient)};window.ZD_KEY=${safeJsonForScript(row.slug)};window.ZD_STEPS_META=${safeJsonForScript(stepsMeta)};</script>`;

    return html(
      renderPage({
        title: `${row.name}｜振達廚房`,
        description: row.card_text || row.intro,
        auth,
        body,
        ogImage: row.photo_file ? `/assets/photos/${row.slug}.og.jpg` : undefined,
        scripts: ['/app/recipe.js'],
      })
    );
  });

  // 3. 家庭同步買菜清單頁
  router.get('/shopping', async ({ env, auth }) => {
    const facetsMeta = await getBlob<{ groups: FacetGroup[]; total: number }>(env, 'facets_meta', { groups: [], total: 0 });
    const body = `<main class="wrap sl-main">
<header class="hero card">
  <p class="zd-kicker">買菜清單${auth ? `・${esc(auth.household.name)}共享` : ''}</p>
  <h1 class="dish-name">挑幾道菜，一次買齊</h1>
  <p class="intro">把這幾天想做的菜選進來，相同食材會自動合併成一張分區採買清單。${
    auth
      ? '已啟用家庭雲端即時同步：家人用各自手機打勾或加買日用品會自動更新。'
      : '目前為未登入離線模式；<a href="/account">登入帳號</a>即可與家人跨手機即時同步清單與日用品。'
  }</p>
</header>

<section class="card sl-card" id="sl-selbox" aria-labelledby="sl-sel-h">
  <div class="app-between">
    <h2 class="finder-h" id="sl-sel-h">已選的菜<span class="sl-n" id="sl-seln"></span></h2>
    <label class="app-sort">人數換算：
      <select id="sl-people" class="app-select">
        <option value="0">照原食譜份量</option>
        <option value="1">1 人份</option>
        <option value="2">2 人份</option>
        <option value="3">3 人份</option>
        <option value="4">4 人份</option>
        <option value="6">6 人份</option>
      </select>
    </label>
  </div>
  <p class="finder-tip" id="sl-selempty">還沒選菜。在下方搜尋找菜，或從「一週菜單」一鍵匯入。</p>
  <ul class="sl-chips" id="sl-chips" aria-label="已選的菜"></ul>
  <div class="shop-actions">
    <button type="button" class="zd-btn zd-btn--secondary" id="sl-clear" hidden>清空已選菜色</button>
    <span class="shop-msg" id="sl-status" role="status" aria-live="polite"></span>
  </div>
</section>

<section class="card sl-card" id="sl-listbox" aria-labelledby="sl-list-h">
  <div class="app-between">
    <h2 class="finder-h" id="sl-list-h">要買的材料<span class="sl-n" id="sl-listn"></span></h2>
    <span class="zd-small" id="sl-sync-meta"></span>
  </div>
  <p class="finder-tip" id="sl-scale" hidden></p>
  <div id="sl-list"></div>

  <div class="app-custom-box" id="sl-custom-box">
    <h3 class="ing-h">其他日用品／自訂採買項目</h3>
    <form id="sl-custom-form" class="app-inline-form">
      <input type="text" id="sl-custom-name" class="app-input" placeholder="例如：鮮奶、衛生紙、奇異果" maxlength="80" required>
      <input type="text" id="sl-custom-qty" class="app-input app-input-sm" placeholder="數量（選填）" maxlength="40">
      <button type="submit" class="zd-btn zd-btn--primary">加入項目</button>
    </form>
    <ul class="shop-list" id="sl-custom-list"></ul>
  </div>

  <details class="sl-staples" id="sl-stapbox" hidden>
    <summary class="fbox-s"><span>家裡常備的先不列</span><span class="fbox-n" id="sl-stapn"></span></summary>
    <p class="finder-tip">這幾道菜用到、但家裡通常都有的材料。需要買的打勾，就會加進上面的清單。</p>
    <ul class="shop-list" id="sl-staplist"></ul>
  </details>

  <details class="sl-staples" id="sl-skipbox" hidden>
    <summary class="fbox-s"><span>冰箱已經有，先不買</span><span class="fbox-n" id="sl-skipn"></span></summary>
    <p class="finder-tip">比對冰箱時發現家裡已經有的材料。份量不夠的話，勾起來就會加回上面的清單。</p>
    <ul class="shop-list" id="sl-skiplist"></ul>
  </details>

  <div class="sl-restock" id="sl-restock" hidden>
    <p class="finder-tip" id="sl-restock-msg"></p>
    <button type="button" class="zd-btn zd-btn--primary" id="sl-restock-btn">買好了，把生鮮放進冰箱</button>
  </div>

  <div class="shop-actions">
    <button type="button" class="zd-btn zd-btn--secondary" id="sl-copy">複製未買清單</button>
    <button type="button" class="zd-btn zd-btn--secondary" id="sl-clear-bought">清除已買勾選</button>
    <span class="shop-msg" id="sl-copymsg" role="status" aria-live="polite"></span>
  </div>
</section>

<section class="card sl-card" aria-labelledby="sl-pick-h">
  <h2 class="finder-h" id="sl-pick-h">從 ${facetsMeta.total} 道菜挑選加入</h2>
  <div class="search-row">
    <input id="sl-q" class="search-in" type="search" autocomplete="off" placeholder="搜尋菜名、食材或拼音，例如：三杯雞、豆腐、番茄">
    <button type="button" class="search-clear" id="sl-q-clear" hidden>清除</button>
  </div>
  <p class="result-n" id="sl-pick-n"></p>
  <ul class="dish-grid sl-grid" id="sl-pick-grid"></ul>
  <nav class="app-pager" id="sl-pick-pager"></nav>
</section>
</main>`;

    return html(
      renderPage({
        title: '買菜清單｜振達廚房',
        activePath: '/shopping',
        auth,
        body,
        scripts: ['/assets/shopping.js', '/app/shopping-app.js'],
      })
    );
  });

  // 4. 持久化一週菜單 + 線上家庭設定面板
  router.get('/week-menu', async ({ env, auth }) => {
    const facetsMeta = await getBlob<{ groups: FacetGroup[]; total: number }>(env, 'facets_meta', { groups: [], total: 0 });
    const optHtml = (key: string) => {
      const g = facetsMeta.groups.find((x) => x.key === key);
      const list = (g && (g.top || g.options)) || [];
      return list.map((o) => `<option value="${esc(o.value)}">${esc(o.label)}（${o.count}）</option>`).join('');
    };
    const pickGrpOpts = optHtml('grp');
    const pickTimeOpts = optHtml('time');
    const body = `<main class="wrap">
<header class="hero card">
  <p class="zd-kicker">一週菜單${auth ? `・${esc(auth.household.name)}共享` : ''}</p>
  <h1 class="dish-name">這週晚餐吃什麼？</h1>
  <p class="intro" id="wk-intro">幫你排好一週七天的晚餐，並依家中爐具與電鍋自動排定開工鐘點。哪天不開火就設成留空、請客就改那天的人數、想多煮一道就加菜；排好後可以比對冰箱，只把缺的送進買菜清單。</p>
</header>

<section class="card wk-card" aria-label="週次與操作">
  <div class="app-between app-wrap">
    <div class="app-row">
      <label class="app-sort">週次：
        <select id="wk-week" class="app-select"></select>
      </label>
      <button type="button" class="zd-btn zd-btn--primary" id="wk-reroll">重排未鎖定天數</button>
      <button type="button" class="zd-btn zd-btn--secondary" id="wk-save" ${auth ? '' : 'disabled title="登入後可雲端存檔"'}>儲存本週菜單</button>
    </div>
    <label class="app-toggle wk-fridge-opt"><input type="checkbox" id="wk-use-fridge"> <span>優先用掉冰箱現有的食材（排在週一到週三）</span></label>
  </div>
  <p class="finder-tip" id="wk-status" role="status" aria-live="polite">正在載入排菜資料...</p>
  <p class="zd-small wk-fridge-note" id="wk-fridge-note" hidden></p>
</section>

<section class="card wk-card wk-shopbox" aria-labelledby="wk-shop-h">
  <h2 class="finder-h" id="wk-shop-h">送進買菜清單<span class="zd-small" id="wk-shopn"></span></h2>
  <p class="zd-small">只算有排菜的日子；份量依每天的人數換算。</p>
  <div class="app-row app-wrap wk-shop-acts">
    <span class="wk-merge-opt" role="radiogroup" aria-label="加入方式">
      <label class="app-toggle"><input type="radio" name="wk-merge" value="0" checked> <span>取代目前的清單</span></label>
      <label class="app-toggle"><input type="radio" name="wk-merge" value="1"> <span>和目前的清單合併</span></label>
    </span>
  </div>
  <div class="app-row app-wrap wk-shop-acts">
    <button type="button" class="zd-btn zd-btn--secondary" id="wk-push-shop">整週直接加入買菜清單</button>
    <button type="button" class="zd-btn zd-btn--primary" id="wk-cmp-open">比對冰箱，只加缺的</button>
  </div>
  <div class="wk-cmp" id="wk-cmp" hidden>
    <p class="finder-tip" id="wk-cmp-sum"></p>
    <div class="wk-cmp-cols">
      <section class="wk-cmp-col" aria-labelledby="wk-cmp-miss-h">
        <h3 class="ing-h" id="wk-cmp-miss-h">冰箱沒有（要買）<span class="zd-small" id="wk-cmp-missn"></span></h3>
        <ul class="shop-list" id="wk-cmp-miss"></ul>
      </section>
      <section class="wk-cmp-col" aria-labelledby="wk-cmp-have-h">
        <h3 class="ing-h" id="wk-cmp-have-h">冰箱已經有（先不買）<span class="zd-small" id="wk-cmp-haven"></span></h3>
        <p class="zd-small">份量不夠的話，勾起來就會一起買。</p>
        <ul class="shop-list" id="wk-cmp-have"></ul>
      </section>
    </div>
    <div class="app-actions">
      <button type="button" class="zd-btn zd-btn--primary" id="wk-cmp-ok">確認加入買菜清單</button>
      <button type="button" class="zd-btn zd-btn--secondary" id="wk-cmp-cancel">先不要</button>
    </div>
  </div>
</section>

<div class="wk-picker card" id="wk-picker" role="dialog" aria-modal="false" aria-labelledby="wk-pick-h" hidden>
  <div class="app-between">
    <h2 class="finder-h" id="wk-pick-h">幫<span id="wk-pick-day"></span>加菜</h2>
    <button type="button" class="zd-btn zd-btn--secondary" id="wk-pick-close">關閉</button>
  </div>
  <div class="search-row">
    <input id="wk-pick-q" class="search-in" type="search" autocomplete="off" placeholder="搜尋菜名、食材或拼音，例如：番茄、雞腿">
  </div>
  <div class="app-row app-wrap">
    <label class="app-sort">分類：
      <select id="wk-pick-grp" class="app-select"><option value="">全部菜系</option>${pickGrpOpts}</select>
    </label>
    <label class="app-sort">時間：
      <select id="wk-pick-time" class="app-select"><option value="">不限</option>${pickTimeOpts}</select>
    </label>
    ${auth ? '<label class="app-toggle"><input type="checkbox" id="wk-pick-fav"> <span>只看我的收藏</span></label>' : ''}
  </div>
  <p class="result-n" id="wk-pick-n"></p>
  <ul class="wk-pick-list" id="wk-pick-list"></ul>
  <nav class="app-pager" id="wk-pick-pager"></nav>
</div>

<details class="card wk-card app-settings" id="wk-settings">
  <summary class="fbox-s"><span>⚙ 家庭排菜與廚房規則設定</span><span class="zd-small" id="wk-pref-summary"></span></summary>
  <form id="wk-pref-form" class="app-form-grid">
    <div class="app-row">
      <label class="app-field"><span>開飯時間</span><input type="time" id="p-dinner" class="app-input" value="20:00"></label>
      <label class="app-field"><span>平日最早開工</span><input type="time" id="p-earliest" class="app-input" value="17:30"></label>
      <label class="app-field"><span>週末最早開工</span><input type="time" id="p-we-earliest" class="app-input" value="16:30"></label>
      <label class="app-field"><span>菜單人數</span><input type="number" min="1" max="12" id="p-servings" class="app-input" value="2"></label>
    </div>
    <div class="app-row">
      <label class="app-field"><span>平日每道上限（分）</span><input type="number" min="10" max="90" id="p-wd-max" class="app-input" value="20"></label>
      <label class="app-field"><span>平日整晚動手上限（分）</span><input type="number" min="15" max="120" id="p-night-max" class="app-input" value="30"></label>
      <label class="app-field"><span>週末每道上限（分）</span><input type="number" min="20" max="360" id="p-we-max" class="app-input" value="120"></label>
      <label class="app-field"><span>瓦斯爐口數</span><input type="number" min="1" max="4" id="p-burners" class="app-input" value="2"></label>
    </div>
    <div class="app-row">
      <label class="app-field"><span>平日菜數</span><input type="number" min="1" max="4" id="p-wd-d" class="app-input" value="2"></label>
      <label class="app-field"><span>平日湯數</span><input type="number" min="0" max="2" id="p-wd-s" class="app-input" value="1"></label>
      <label class="app-field"><span>週末菜數</span><input type="number" min="1" max="4" id="p-we-d" class="app-input" value="2"></label>
      <label class="app-field"><span>週末湯數</span><input type="number" min="0" max="2" id="p-we-s" class="app-input" value="1"></label>
    </div>
    <div class="app-row app-checks">
      <label class="app-toggle"><input type="checkbox" id="p-allow-spicy"> <span>允許本來就是辣的菜</span></label>
      <label class="app-toggle"><input type="checkbox" id="p-allow-addon" checked> <span>允許「可另外加辣」的菜</span></label>
      <label class="app-toggle"><input type="checkbox" id="p-avoid-recent" checked> <span>盡量避開上週吃過的菜</span></label>
      <label class="app-field"><span>煮飯方式</span>
        <select id="p-rice" class="app-select">
          <option value="ready">飯先煮好（電鍋空著）</option>
          <option value="cooker">當晚電鍋現煮（占 25 分鐘）</option>
        </select>
      </label>
    </div>
    <div class="app-row app-checks">
      <span class="app-label">可用鍋具：</span>
      <label class="app-toggle"><input type="checkbox" name="p-eq" value="wok" checked> <span>炒鍋</span></label>
      <label class="app-toggle"><input type="checkbox" name="p-eq" value="pan" checked> <span>平底鍋</span></label>
      <label class="app-toggle"><input type="checkbox" name="p-eq" value="pot" checked> <span>湯鍋</span></label>
      <label class="app-toggle"><input type="checkbox" name="p-eq" value="cooker" checked> <span>電鍋</span></label>
    </div>
    <div class="app-actions">
      <button type="submit" class="zd-btn zd-btn--primary">${auth ? '儲存並套用規則' : '暫時套用規則（登入可永久保存）'}</button>
      <span class="zd-small" id="wk-pref-msg"></span>
    </div>
  </form>
</details>

<ol class="wk-days" id="wk-days" aria-label="一週菜單"></ol>
</main>`;

    return html(
      renderPage({
        title: '一週菜單｜振達廚房',
        activePath: '/week-menu',
        auth,
        body,
        scripts: ['/assets/weekly.js', '/assets/shopping.js', '/app/weekly-app.js'],
      })
    );
  });

  // 5. 持久化冰箱找菜頁
  router.get('/fridge', async ({ auth }) => {
    const body = `<main class="wrap">
<header class="hero card">
  <p class="zd-kicker">冰箱找菜${auth ? `・${esc(auth.household.name)}共享庫存` : ''}</p>
  <h1 class="dish-name">冰箱裡有什麼？</h1>
  <p class="intro">把手邊的肉、魚、蛋、豆腐、主食和主要蔬菜加進來，立刻列出現在就能做與只差一兩樣的菜。${
    auth ? '冰箱清單會自動雲端保存，全家同步。' : '<a href="/account">登入帳號</a>即可長期保存冰箱庫存，不用每次重打。'
  }</p>
</header>
<div id="fr-app">
  <section class="card fr-card" aria-labelledby="fr-in-h">
    <h2 class="finder-h" id="fr-in-h"><label for="fr-q">加入手邊的食材</label></h2>
    <div class="search-row">
      <input id="fr-q" class="search-in" type="search" autocomplete="off" enterkeyhint="done" placeholder="輸入食材，例如：雞腿、番茄、豆腐" aria-controls="fr-sug">
      <button type="button" class="search-clear" id="fr-qclear" hidden>清除</button>
    </div>
    <ul class="fr-sug" id="fr-sug" aria-label="符合的食材"></ul>
    <p class="finder-tip" id="fr-msg" role="status" aria-live="polite"></p>
    <p class="fr-quick-h">常用食材，點一下就加入</p>
    <ul class="fr-quick" id="fr-quick"></ul>
  </section>
  <section class="card fr-card" aria-labelledby="fr-have-h">
    <h2 class="finder-h" id="fr-have-h">手邊有<span class="fr-n" id="fr-haven"></span></h2>
    <p class="finder-tip" id="fr-haveempty">還沒加入食材。</p>
    <ul class="fr-chiplist" id="fr-chips" aria-label="手邊有的食材"></ul>
    <div class="shop-actions"><button type="button" class="zd-btn zd-btn--secondary" id="fr-clear" hidden>全部清空</button><a class="zd-btn zd-btn--secondary" id="fr-to-week" href="/week-menu#fridge">用這些食材排一週菜單</a></div>
  </section>
  <section id="fr-out" aria-live="polite"></section>
</div>
</main>`;

    return html(
      renderPage({
        title: '冰箱找菜｜振達廚房',
        activePath: '/fridge',
        auth,
        body,
        scripts: ['/assets/fridge.js', '/app/fridge-app.js'],
      })
    );
  });

  // 6. 動態菜系分析頁：數字全部來自同步時重算的分析資料（/api/analytics/snapshot），前端畫互動圖表
  const analyticsPage = async ({ auth }: { auth: AuthContext | null }) => {
    const body = `<main class="wrap rep ax" id="ax-app">
<header class="hero card">
  <p class="zd-kicker">菜系分析</p>
  <h1 class="dish-name">中西菜系怎麼不一樣</h1>
  <p class="intro">用網站上全部的家常食譜來比：中式和西方差在哪、八大菜系有多像、各菜系的招牌做法與調味，以及調味料要先備哪些。食譜一有新增或修改，這頁的數字就會跟著重算。</p>
  <p class="rep-asof" id="ax-asof">正在整理資料…</p>
  <nav class="ax-toc" aria-label="本頁目錄">
    <a href="#ax-concl">先講結論</a><a href="#an-mod-compare">中式與西方</a><a href="#an-mod-heatmap">八大相似度</a><a href="#an-mod-profiles">各菜系剖面</a><a href="#an-mod-f14">調味料要先備哪些</a><a href="#an-mod-f13">哪些菜彼此相近</a>
  </nav>
</header>
<section class="block ax-mod" id="ax-concl" aria-labelledby="ax-concl-h" data-mod="concl">
  <h2 class="h2" id="ax-concl-h">先講結論</h2>
  <div id="ax-concl-body"><p class="zd-small">載入中…</p></div>
</section>
<section class="block ax-mod" id="an-mod-compare" aria-labelledby="ax-cmp-h" data-mod="compare">
  <h2 class="h2" id="ax-cmp-h">中式與西方：底層做法對比</h2>
  <p class="zd-small">預設是中式全體對西式／異國料理。也可以任選兩個菜系並排比較，下面的圖會馬上換。</p>
  <div class="card app-panel" id="ax-cmp"></div>
  <div class="card app-panel" id="ax-cnwest"></div>
</section>
<section class="block ax-mod" id="an-mod-heatmap" aria-labelledby="ax-hm-h" data-mod="heatmap">
  <h2 class="h2" id="ax-hm-h">八大菜系彼此有多像</h2>
  <p class="zd-small">每一格是兩個菜系用到的食材與做法有多相近（100＝完全一樣），顏色越深越像。把滑鼠移到格子上看共通特徵，點一下看兩邊的代表菜。</p>
  <div class="card app-panel" id="ax-hm"></div>
</section>
<section class="block ax-mod" id="an-mod-profiles" aria-labelledby="ax-pf-h" data-mod="profiles">
  <h2 class="h2" id="ax-pf-h">12 個菜系與主要國家剖面</h2>
  <p class="zd-small">點選菜系或國家，看它和同一大類其他菜比起來的招牌技法、調料、工序與代表菜。</p>
  <div class="card app-panel" id="ax-pf"></div>
</section>
<section class="block ax-mod" id="an-mod-f14" aria-labelledby="ax-f14-h" data-mod="f14">
  <h2 class="h2" id="ax-f14-h">調味料要先備哪些</h2>
  <p class="zd-small">從鹽、糖、油、醬油開始，每次補一種「能多做最多道菜」的調味料。一道菜要備的調味料都有了，才算能做。點圖上的點，看補這一種能多做哪些菜。</p>
  <div class="card app-panel" id="ax-f14"></div>
</section>
<section class="block ax-mod" id="an-mod-f13" aria-labelledby="ax-f13-h" data-mod="f13">
  <h2 class="h2" id="ax-f13-h">哪些菜彼此相近</h2>
  <p class="zd-small">做法相同、主料同類的菜放在同一群，換著做比較不會重複；也列出最常一起出現的調味料與做菜順序。</p>
  <div class="card app-panel" id="ax-f13"></div>
</section>
<div class="ax-tip" id="ax-tip" role="tooltip" hidden></div>
</main>`;
    return html(
      renderPage({
        title: '菜系分析｜振達廚房',
        activePath: '/analytics',
        auth,
        body,
        scripts: ['/app/analytics-app.js'],
      })
    );
  };
  // 「菜系分析」改由靜態模組 /explore/（菜系研究三頁）承接；舊網址導過去。D1 快照版保留在 /analytics。
  router.get('/cuisine-report', () => redirect('/explore/', 301));
  router.get('/analytics', analyticsPage);

  // 7. 調味料頁
  router.get('/seasonings', async ({ env, auth }) => {
    const data = await getBlob<{
      intro?: string;
      note?: string;
      sections?: Array<{
        id: string;
        title: string;
        intro?: string;
        groups: Array<{ id: string; title: string; items: Array<{ name: string; cn: string; composition: string }> }>;
      }>;
    }>(env, 'seasonings', {});
    const secs = data.sections || [];
    const jump = secs.map((s) => `<a href="#${esc(s.id)}">${esc(s.title)}</a>`).join('');
    const htmlSecs = secs
      .map(
        (s) => `<section class="block" id="${esc(s.id)}"><h2 class="h2">${esc(s.title)}</h2>
${s.intro ? `<p class="lead">${esc(s.intro)}</p>` : ''}
${s.groups
  .map(
    (g) => `<div class="season-g" id="${esc(g.id)}"><h3 class="h3">${esc(g.title)}</h3>
<div class="zd-table-wrap card season-table-wrap"><table class="zd-table season-table">
<thead><tr><th>調味料名</th><th>中國說法</th><th>主成分</th></tr></thead><tbody>
${g.items.map((it) => `<tr><td>${esc(it.name)}</td><td class="cn-eq">${esc(it.cn)}</td><td>${esc(it.composition)}</td></tr>`).join('')}
</tbody></table></div></div>`
  )
  .join('')}
</section>`
      )
      .join('');

    const body = `<main class="wrap">
<header class="hero card"><p class="zd-kicker">調味料</p><h1 class="dish-name">常用與各國調味料</h1>
<p class="intro">${esc(data.intro || '')}</p><nav class="jump" aria-label="跳到">${jump}</nav></header>
${htmlSecs}
${data.note ? `<p class="zd-small">${esc(data.note)}</p>` : ''}
</main>`;

    return html(renderPage({ title: '常用與各國調味料｜振達廚房', activePath: '/seasonings', auth, body }));
  });

  // 8. 量匙換算頁
  router.get('/conversions', async ({ env, auth }) => {
    const conv = await getBlob<{
      items?: Array<{ name: string; g_per_tbsp?: number; g_per_piece?: number; piece?: string; fdc: string | number }>;
      sources?: { usda: { url: string; title: string }; nist: { url: string; title: string } };
    }>(env, 'conversions', {});

    const rows = (conv.items || [])
      .map((it) => {
        const val = it.g_per_tbsp != null ? `1 大匙 ≈ ${it.g_per_tbsp} 公克` : `1 ${it.piece || '個'} ≈ ${it.g_per_piece} 公克`;
        return `<tr><td>${esc(it.name)}</td><td>${esc(val)}</td><td><a href="https://fdc.nal.usda.gov/food-details/${esc(it.fdc)}/nutrients" target="_blank" rel="noopener noreferrer">美國農業部資料第 ${esc(it.fdc)} 號</a></td></tr>`;
      })
      .join('');

    const body = `<main class="wrap">
<header class="hero card"><p class="zd-kicker">量匙換算</p><h1 class="dish-name">湯匙與目測換算表</h1>
<p class="intro">食譜頁在公克數旁邊會寫「約幾大匙、幾瓣、幾片」，沒有秤也能做。</p></header>
<section class="block"><h2 class="h2">每樣材料的換算</h2>
<div class="zd-table-wrap card"><table class="zd-table"><thead><tr><th>材料</th><th>換算</th><th>資料來源</th></tr></thead><tbody>${rows}</tbody></table></div></section>
${
  conv.sources
    ? `<section class="block"><h2 class="h2">資料來源</h2><ol class="card src-list">
<li><a href="${esc(conv.sources.usda.url)}" target="_blank" rel="noopener noreferrer">${esc(conv.sources.usda.title)}</a></li>
<li><a href="${esc(conv.sources.nist.url)}" target="_blank" rel="noopener noreferrer">${esc(conv.sources.nist.title)}</a></li>
</ol></section>`
    : ''
}
</main>`;

    return html(renderPage({ title: '湯匙與目測換算表｜振達廚房', activePath: '/conversions', auth, body }));
  });

  // 9. 帳號與家庭群組管理頁
  router.get('/account', async ({ auth }) => {
    const body = `<main class="wrap">
<header class="hero card">
  <p class="zd-kicker">帳號與家庭同步</p>
  <h1 class="dish-name">${auth ? `你好，${esc(auth.user.display_name)}` : '登入或建立帳號'}</h1>
  <p class="intro">每個家庭成員可擁有獨立帳號：<strong>買菜清單、一週菜單、廚房規則與冰箱庫存</strong>會與同一個家庭群組即時共享；<strong>食譜做菜日誌、評分、個人備註與收藏</strong>則各自獨立保存。</p>
</header>
<div id="account-app" class="app-stack"></div>
</main>`;

    return html(
      renderPage({
        title: '帳號與家庭群組｜振達廚房',
        activePath: '/account',
        auth,
        body,
        scripts: ['/app/account-app.js'],
      })
    );
  });
}
