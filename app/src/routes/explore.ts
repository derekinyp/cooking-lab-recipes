import { esc } from '../lib/escape.ts';
import { renderExploreTabs, EXPLORE_BASICS_SECTIONS } from '../lib/explore_tabs.ts';
import { pageCacheHeaders, renderPage } from '../lib/layout.ts';
import { html, redirect, type Router } from '../lib/router.ts';
import type { Env } from '../types.ts';

/**
 * /explore/basics：料理學 ›「2. 基礎構成」。
 * 食材大類（dim_ingredients.category ＋ 各食材被幾道菜用到）、調味料（原 /seasonings 頁整段搬來）、
 * 刀工與基本做法（dim_techniques 的 phase／tech_group ＋ 各做法被幾道菜用到）。D1 全部只讀。
 */

// 公開頁面不顯示的字（甲魚、蛙類、蟲類相關；例如「蟲草」是菇菌類，一律不列出以免誤會）
const HIDDEN_NAME = /甲魚|鱉|青蛙|田雞|蛙|蟲|蛹|蟬|蠶|蟋蟀|蝗/;

// 食材大類的顯示順序；調味料、耗材、水不算「食材大類」（調味料另有專屬段落）
const CATEGORY_ORDER = ['肉品', '海鮮', '蛋與乳製品', '豆製品', '蔬菜', '水果', '米麵與澱粉', '乾貨', '罐頭與加工品', '冷凍', '香辛料', '油品', '湯底與高湯', '酒與飲品'];
const CATEGORY_NOTE: Record<string, string> = {
  肉品: '豬、牛、羊、雞、鴨等',
  海鮮: '魚、蝦、貝、花枝等',
  蛋與乳製品: '蛋、牛奶、優格、起司、奶油',
  豆製品: '豆腐、豆乾、豆皮等',
  蔬菜: '葉菜、根莖、瓜果、菇類',
  水果: '會入菜的水果',
  米麵與澱粉: '米、麵條、麵粉、粉類',
  乾貨: '乾香菇、蝦米、乾辣椒等',
  罐頭與加工品: '罐頭、醃漬、加工食品',
  冷凍: '冷凍蔬菜、冷凍餃子等',
  香辛料: '胡椒、八角、花椒、香草等',
  油品: '各種食用油與動物油脂',
  湯底與高湯: '高湯、湯塊、湯底',
  酒與飲品: '料理用酒與飲品',
};

const PHASE_TITLE: Record<string, [string, string]> = {
  prep: ['備料與刀工', '開火前先做的事：切、剁、拍、醃、泡。'],
  cook: ['加熱的基本做法', '下鍋之後的做法，依炒、炸、煮、蒸等分組。'],
  finish: ['收尾與調味', '起鍋前後的最後幾步：收汁、勾芡、拌合、盛盤。'],
};
const PHASE_ORDER = ['prep', 'cook', 'finish'];

interface SeasoningBlob {
  intro?: string;
  note?: string;
  sections?: Array<{
    id: string;
    title: string;
    intro?: string;
    groups: Array<{ id: string; title: string; items: Array<{ name: string; cn: string; composition: string }> }>;
  }>;
}

async function ingredientsSection(env: Env): Promise<string> {
  const res = await env.DB.prepare(
    `SELECT i.id AS id, i.zh AS zh, i.category AS category,
            COUNT(DISTINCT CASE WHEN r.slug IS NOT NULL THEN ri.recipe_slug END) AS n
     FROM dim_ingredients i
     LEFT JOIN recipe_ingredients ri ON ri.concept_id = i.id
     LEFT JOIN recipes r ON r.slug = ri.recipe_slug AND r.is_published = 1 AND r.is_dish = 1
     WHERE i.alias_of IS NULL
     GROUP BY i.id, i.zh, i.category`
  ).all<{ id: string; zh: string; category: string; n: number }>();
  const byCat = new Map<string, Array<{ zh: string; n: number }>>();
  for (const r of res.results || []) {
    if (!CATEGORY_ORDER.includes(r.category) || HIDDEN_NAME.test(r.zh)) continue;
    if (!byCat.has(r.category)) byCat.set(r.category, []);
    byCat.get(r.category)!.push({ zh: r.zh, n: r.n });
  }
  const cards = CATEGORY_ORDER.filter((c) => byCat.has(c))
    .map((c) => {
      const list = byCat.get(c)!;
      const used = list.filter((x) => x.n > 0);
      used.sort((a, b) => b.n - a.n || a.zh.localeCompare(b.zh, 'zh-Hant'));
      const reps = used.slice(0, 10);
      const chips = reps.map((x) => `<li class="bs-chip">${esc(x.zh)}<span class="bs-chip-n">${x.n} 道</span></li>`).join('');
      return `<article class="card bs-cat" data-cat="${esc(c)}">
  <h3 class="h3 bs-cat-h">${esc(c)}<span class="bs-cat-n">${list.length} 種</span></h3>
  <p class="zd-small bs-cat-d">${esc(CATEGORY_NOTE[c] || '')}</p>
  <p class="bs-rep-h">代表食材（最常出現在食譜裡的）</p>
  <ul class="bs-chips">${chips}</ul>
</article>`;
    })
    .join('');
  return `<section class="block" id="ingredients" aria-labelledby="ingredients-h">
  <h2 class="h2" id="ingredients-h">食材結構</h2>
  <p class="lead">網站食譜用到的食材，依性質分成 ${byCat.size} 大類。每一類列出最常被用到的幾樣，後面的數字是有幾道菜會用到它。</p>
  <div class="bs-grid">${cards}</div>
</section>`;
}

async function seasoningsSection(env: Env): Promise<string> {
  const row = await env.DB.prepare("SELECT json FROM app_blobs WHERE key = 'seasonings'").first<{ json: string }>();
  let data: SeasoningBlob = {};
  try {
    data = row ? (JSON.parse(row.json) as SeasoningBlob) : {};
  } catch {
    data = {};
  }
  const secs = data.sections || [];
  const jump = secs.map((s) => `<a href="#${esc(s.id)}">${esc(s.title)}</a>`).join('');
  const inner = secs
    .map(
      (s) => `<div class="bs-sec" id="${esc(s.id)}"><h3 class="h3">${esc(s.title)}</h3>
${s.intro ? `<p class="lead">${esc(s.intro)}</p>` : ''}
${s.groups
  .map(
    (g) => `<div class="season-g" id="${esc(g.id)}"><h4 class="ing-h">${esc(g.title)}</h4>
<div class="zd-table-wrap card season-table-wrap"><table class="zd-table season-table">
<thead><tr><th>調味料名</th><th>中國說法</th><th>主成分</th></tr></thead><tbody>
${g.items.map((it) => `<tr><td>${esc(it.name)}</td><td class="cn-eq">${esc(it.cn)}</td><td>${esc(it.composition)}</td></tr>`).join('')}
</tbody></table></div></div>`
  )
  .join('')}
</div>`
    )
    .join('');
  return `<section class="block" id="seasonings" aria-labelledby="seasonings-h">
  <h2 class="h2" id="seasonings-h">調味料</h2>
  ${data.intro ? `<p class="lead">${esc(data.intro)}</p>` : ''}
  ${jump ? `<nav class="jump" aria-label="調味料分類">${jump}</nav>` : ''}
  ${inner}
  ${data.note ? `<p class="zd-small">${esc(data.note)}</p>` : ''}
</section>`;
}

async function techniquesSection(env: Env): Promise<string> {
  const res = await env.DB.prepare(
    `SELECT t.id AS id, t.zh AS zh, t.phase AS phase, t.tech_group AS grp,
            COUNT(DISTINCT CASE WHEN r.slug IS NOT NULL THEN rs.recipe_slug END) AS n
     FROM dim_techniques t
     LEFT JOIN recipe_steps rs ON rs.technique_id = t.id
     LEFT JOIN recipes r ON r.slug = rs.recipe_slug AND r.is_published = 1 AND r.is_dish = 1
     GROUP BY t.id, t.zh, t.phase, t.tech_group
     ORDER BY t.id`
  ).all<{ id: string; zh: string; phase: string; grp: string; n: number }>();
  const rows = (res.results || []).filter((r) => !HIDDEN_NAME.test(r.zh));
  const chip = (t: { zh: string; n: number }) => `<li class="bs-chip">${esc(t.zh)}${t.n > 0 ? `<span class="bs-chip-n">${t.n} 道</span>` : ''}</li>`;
  const sortT = (a: { zh: string; n: number }, b: { zh: string; n: number }) => b.n - a.n || a.zh.localeCompare(b.zh, 'zh-Hant');
  const blocks = PHASE_ORDER.map((ph) => {
    const list = rows.filter((r) => r.phase === ph);
    if (!list.length) return '';
    const [title, desc] = PHASE_TITLE[ph];
    const groups = new Map<string, typeof list>();
    for (const r of list) {
      const g = r.grp || '';
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g)!.push(r);
    }
    const named = [...groups.entries()].filter(([g]) => g).sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0], 'zh-Hant'));
    const plain = groups.get('') || [];
    const groupHtml = named
      .map(([g, items]) => `<div class="bs-tg"><h4 class="ing-h">${esc(g)}類</h4><ul class="bs-chips">${items.sort(sortT).map(chip).join('')}</ul></div>`)
      .join('');
    const plainHtml = plain.length
      ? `<div class="bs-tg"><h4 class="ing-h">${named.length ? '其他基本功' : '常見做法'}</h4><ul class="bs-chips">${plain.sort(sortT).map(chip).join('')}</ul></div>`
      : '';
    return `<article class="card bs-phase" data-phase="${ph}"><h3 class="h3">${esc(title)}<span class="bs-cat-n">${list.length} 種</span></h3><p class="zd-small">${esc(desc)}</p>${groupHtml}${plainHtml}</article>`;
  }).join('');
  return `<section class="block" id="techniques" aria-labelledby="techniques-h">
  <h2 class="h2" id="techniques-h">刀工與基本做法</h2>
  <p class="lead">一道菜的步驟，其實都是這些基本動作排列組合：先備料，再加熱，最後收尾。後面的數字是有幾道菜用到這個動作。</p>
  <div class="bs-stack">${blocks}</div>
</section>`;
}

export function registerExploreRoutes(router: Router): void {
  router.get('/explore/basics.html', () => redirect('/explore/basics', 301));
  router.get('/explore/basics', async ({ env }) => {
    const [ing, sea, tech] = await Promise.all([ingredientsSection(env), seasoningsSection(env), techniquesSection(env)]);
    const toc = EXPLORE_BASICS_SECTIONS.map((t) => `<a href="${t.href}">${esc(t.label)}</a>`).join('');
    const body = `<main class="wrap" id="basics">
<header class="hero card">
  <p class="zd-kicker">料理學・二、基礎構成</p>
  <h1 class="dish-name">一道菜是怎麼組起來的</h1>
  <p class="intro">不管哪個菜系，一道家常菜都離不開三樣東西：食材、調味料，和切、炒、煮、蒸這些基本做法。先把這三塊看懂，再看各地菜系的差別就容易多了。</p>
  <nav class="jump" aria-label="本頁目錄">${toc}</nav>
</header>
${ing}
${sea}
${tech}
</main>`;
    return html(
      renderPage({
        title: '基礎構成：食材、調味料、刀工與做法｜振達廚房 · 料理學',
        activePath: '/explore/',
        body,
        belowHeader: renderExploreTabs('basics'),
      }),
      200,
      pageCacheHeaders(env)
    );
  });
}
