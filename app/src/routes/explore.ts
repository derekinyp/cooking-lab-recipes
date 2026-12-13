import { ingredientNote, seasoningNote, techniqueNote } from '../lib/basics_notes.ts';
import { esc } from '../lib/escape.ts';
import { EXPLORE_BASICS_SECTIONS, renderExploreTabs } from '../lib/explore_tabs.ts';
import { NO_STORE_HEADERS, renderPage } from '../lib/layout.ts';
import { html, redirect, type Router } from '../lib/router.ts';
import type { Env } from '../types.ts';
import { buildBootstrapPayload } from './bootstrap.ts';

/**
 * /explore/basics：料理學 ›「二、基礎構成」。
 * 一、食材結構（dim_ingredients.category ＋ 代表食材膠囊）、
 * 二、調味料（依分類卡片＋代表調味料膠囊，與前後兩區視覺統一）、
 * 三、刀工與基本做法（dim_techniques 的 phase／tech_group ＋ 做法膠囊）。
 * 每一顆膠囊均附特色說明浮層，點擊可帶參數跳轉至食譜庫 / 套用篩選。D1 全部只讀。
 */

// 公開頁面不顯示的字（甲魚、蛙類、蟲類相關；例如「蟲草」是菇菌類，一律不列出以免誤會）
const HIDDEN_NAME = /甲魚|鱉|青蛙|田雞|蛙|蟲|蛹|蟬|蠶|蟋蟀|蝗/;

// 食材大類的顯示順序；調味料、耗材、水不算「食材大類」（調味料另有專屬段落）
const CATEGORY_ORDER = [
  '肉品',
  '海鮮',
  '蛋與乳製品',
  '豆製品',
  '蔬菜',
  '水果',
  '米麵與澱粉',
  '乾貨',
  '罐頭與加工品',
  '冷凍',
  '香辛料',
  '油品',
  '湯底與高湯',
  '酒與飲品',
];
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

interface IngredientRow {
  id: string;
  zh: string;
  alt_json: string;
  category: string;
  slugs: Set<string>;
  n: number;
}

interface MergedPill {
  ids: string[];
  name: string;
  slugs: Set<string>;
  n: number;
  note: string;
}

// 通用「同名合併」：同一清單裡 zh 相同的多個概念合併為單一膠囊，連結以逗號串接、道數取不重複聯集
function mergeByName(
  rows: Array<{ id: string; name: string; slugs: Set<string>; note?: string }>,
  noteFn: (ids: string[]) => string
): MergedPill[] {
  const byName = new Map<string, { members: Array<{ id: string; count: number; note?: string }>; slugs: Set<string> }>();
  for (const r of rows) {
    if (r.slugs.size <= 0) continue;
    let bucket = byName.get(r.name);
    if (!bucket) {
      bucket = { members: [], slugs: new Set<string>() };
      byName.set(r.name, bucket);
    }
    if (!bucket.members.some((m) => m.id === r.id)) {
      bucket.members.push({ id: r.id, count: r.slugs.size, note: r.note });
    }
    for (const s of r.slugs) bucket.slugs.add(s);
  }
  const out: MergedPill[] = [];
  for (const [name, bucket] of byName.entries()) {
    if (bucket.slugs.size <= 0) continue;
    bucket.members.sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
    const ids = bucket.members.map((m) => m.id);
    const firstNote = bucket.members.find((m) => m.note)?.note;
    out.push({
      ids,
      name,
      slugs: bucket.slugs,
      n: bucket.slugs.size,
      note: firstNote || noteFn(ids),
    });
  }
  out.sort((a, b) => b.n - a.n || a.name.localeCompare(b.name, 'zh-Hant'));
  return out;
}

function encodeIdList(ids: string[]): string {
  return ids.map((id) => encodeURIComponent(id)).join(',');
}

function renderPillLink(href: string, label: string, count: number, note: string): string {
  return (
    `<li class="bs-chip-li">` +
    `<a class="bs-chip bs-chip--link" href="${esc(href)}" aria-expanded="false" data-bs-title="${esc(label)}" data-bs-note="${esc(note)}" data-bs-count="${count}">` +
    `<span class="bs-chip-t">${esc(label)}</span><span class="bs-chip-n">${count} 道</span>` +
    `</a></li>`
  );
}

async function loadIngredientCounts(env: Env): Promise<IngredientRow[]> {
  const res = await env.DB.prepare(
    `SELECT i.id AS id, i.zh AS zh, i.alt_json AS alt_json, i.category AS category,
            GROUP_CONCAT(DISTINCT CASE WHEN r.slug IS NOT NULL THEN ri.recipe_slug END) AS slugs_csv
     FROM dim_ingredients i
     LEFT JOIN recipe_ingredients ri ON ri.concept_id = i.id
     LEFT JOIN recipes r ON r.slug = ri.recipe_slug AND r.is_published = 1 AND r.is_dish = 1
     WHERE i.alias_of IS NULL
     GROUP BY i.id, i.zh, i.alt_json, i.category`
  ).all<{ id: string; zh: string; alt_json: string; category: string; slugs_csv: string | null }>();
  return (res.results || []).map((r) => {
    const slugs = new Set<string>(r.slugs_csv ? r.slugs_csv.split(',').filter(Boolean) : []);
    return { id: r.id, zh: r.zh, alt_json: r.alt_json, category: r.category, slugs, n: slugs.size };
  });
}

function ingredientsSection(allIng: IngredientRow[]): string {
  const byCat = new Map<string, IngredientRow[]>();
  for (const r of allIng) {
    if (!CATEGORY_ORDER.includes(r.category) || HIDDEN_NAME.test(r.zh)) continue;
    if (!byCat.has(r.category)) byCat.set(r.category, []);
    byCat.get(r.category)!.push(r);
  }
  const cards = CATEGORY_ORDER.filter((c) => byCat.has(c))
    .map((c) => {
      const list = byCat.get(c)!;
      const uniqueTotal = new Set(list.map((r) => r.zh)).size;
      const merged = mergeByName(
        list.map((r) => ({ id: r.id, name: r.zh, slugs: r.slugs })),
        (ids) => ingredientNote(ids, c)
      );
      const reps = merged.slice(0, 10);
      if (!reps.length) return '';
      const chips = reps
        .map((x) => renderPillLink(`/?ingredient=${encodeIdList(x.ids)}`, x.name, x.n, x.note))
        .join('');
      return `<article class="card bs-cat" data-cat="${esc(c)}">
  <h3 class="h3 bs-cat-h">${esc(c)}<span class="bs-cat-n">${uniqueTotal} 種</span></h3>
  <p class="zd-small bs-cat-d">${esc(CATEGORY_NOTE[c] || '')}</p>
  <p class="bs-rep-h">代表食材（懸停看說明，點擊看相關食譜）</p>
  <ul class="bs-chips">${chips}</ul>
</article>`;
    })
    .filter(Boolean)
    .join('');

  return `<section class="block" id="ingredients" aria-labelledby="ingredients-h">
  <h2 class="h2" id="ingredients-h">一、食材結構</h2>
  <p class="lead">網站食譜用到的食材，依性質分成 ${byCat.size} 大類。每一類列出最常被用到的幾樣，懸停或輕點可看特色與用法，點擊就能直接篩出相關家常菜。</p>
  <div class="bs-grid">${cards}</div>
</section>`;
}

async function seasoningsSection(env: Env, allIng: IngredientRow[]): Promise<string> {
  const row = await env.DB.prepare("SELECT json FROM app_blobs WHERE key = 'seasonings'").first<{ json: string }>();
  let data: SeasoningBlob = {};
  try {
    data = row ? (JSON.parse(row.json) as SeasoningBlob) : {};
  } catch {
    data = {};
  }

  // 建立中文名／別名 → dim_ingredients 對應表（保留所有同名概念供聯集合併）
  const byZh = new Map<string, IngredientRow[]>();
  const byAlt = new Map<string, IngredientRow[]>();
  for (const r of allIng) {
    if (!byZh.has(r.zh)) byZh.set(r.zh, []);
    byZh.get(r.zh)!.push(r);
    try {
      const alts = JSON.parse(r.alt_json || '[]') as string[];
      for (const a of alts) {
        if (typeof a === 'string' && a) {
          if (!byAlt.has(a)) byAlt.set(a, []);
          byAlt.get(a)!.push(r);
        }
      }
    } catch {}
  }

  const secs = data.sections || [];
  const subBlocks = secs
    .map((s) => {
      const cards = s.groups
        .map((g) => {
          const rawMatched: Array<{ id: string; name: string; slugs: Set<string>; note?: string }> = [];
          for (const it of g.items) {
            if (HIDDEN_NAME.test(it.name)) continue;
            const hits = byZh.get(it.name) || byAlt.get(it.name) || [];
            const activeHits = hits.filter((h) => h.n > 0);
            if (!activeHits.length) continue;
            const note = seasoningNote(
              activeHits.map((h) => h.id),
              it.composition,
              it.cn
            );
            for (const hit of activeHits) {
              rawMatched.push({
                id: hit.id,
                name: it.name,
                slugs: hit.slugs,
                note,
              });
            }
          }
          const matched = mergeByName(rawMatched, (ids) => seasoningNote(ids));
          if (!matched.length) return '';
          const chips = matched
            .map((x) => renderPillLink(`/?seasoning=${encodeIdList(x.ids)}`, x.name, x.n, x.note))
            .join('');
          return `<article class="card bs-cat" id="${esc(g.id)}" data-sea-group="${esc(g.id)}">
  <h4 class="h3 bs-cat-h">${esc(g.title)}<span class="bs-cat-n">${matched.length} 種</span></h4>
  <p class="bs-rep-h">代表調味料（懸停看說明，點擊看相關食譜）</p>
  <ul class="bs-chips">${chips}</ul>
</article>`;
        })
        .filter(Boolean)
        .join('');
      if (!cards) return '';
      return `<div class="bs-sec" id="${esc(s.id)}">
  <h3 class="h3">${esc(s.title)}</h3>
  ${s.intro ? `<p class="lead">${esc(s.intro)}</p>` : ''}
  <div class="bs-grid">${cards}</div>
</div>`;
    })
    .filter(Boolean)
    .join('');

  return `<section class="block" id="seasonings" aria-labelledby="seasonings-h">
  <h2 class="h2" id="seasonings-h">二、調味料</h2>
  <p class="lead">${esc(data.intro || '日常必備與各菜系代表調味料，依風味與出處分組。每顆膠囊都標出館內有幾道菜用到，點了就能直接篩出食譜。')}</p>
  ${subBlocks}
  ${data.note ? `<p class="zd-small" style="margin-top:var(--space-4)">${esc(data.note)}</p>` : ''}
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

  // 只呈現館內確有食譜對應的做法（n > 0），確保每一顆膠囊點擊都能列出對應家常菜
  const rows = (res.results || []).filter((r) => r.n > 0 && !HIDDEN_NAME.test(r.zh));
  const chip = (t: { id: string; zh: string; phase: string; n: number }) =>
    renderPillLink(`/?technique=${encodeURIComponent(t.id)}`, t.zh, t.n, techniqueNote(t.id, t.phase));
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
    const named = [...groups.entries()]
      .filter(([g]) => g)
      .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0], 'zh-Hant'));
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
  <h2 class="h2" id="techniques-h">三、刀工與基本做法</h2>
  <p class="lead">一道菜的步驟，其實都是這些基本動作排列組合：先備料，再加熱，最後收尾。懸停或輕點看做法要點，點擊就能看運用這項技法的家常菜。</p>
  <div class="bs-stack">${blocks}</div>
</section>`;
}

export function registerExploreRoutes(router: Router): void {
  router.get('/explore/basics.html', () => redirect('/explore/basics', 301));
  router.get('/explore/basics', async ({ env, auth }) => {
    const [allIng, bootData] = await Promise.all([
      loadIngredientCounts(env),
      auth ? buildBootstrapPayload(env, auth) : Promise.resolve(undefined),
    ]);
    const [sea, tech] = await Promise.all([seasoningsSection(env, allIng), techniquesSection(env)]);
    const ing = ingredientsSection(allIng);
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
        bootData,
        belowHeader: renderExploreTabs('basics'),
        scripts: ['/app/basics.js'],
      }),
      200,
      NO_STORE_HEADERS
    );
  });
}
