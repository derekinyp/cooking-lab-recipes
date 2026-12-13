/**
 * 「料理學」兩層分頁列（純字串，沒有任何資料庫存取）。
 * 第一層：1. 總覽｜2. 基礎構成；第二層：總覽底下是 前導總覽／中華八大／世界二十大，基礎構成底下是本頁三個段落。
 * /explore/ 靜態三頁由 scripts/explore-pages.ts 直接寫進 HTML；/explore/basics 由 Worker 即時套版，兩邊用同一份。
 */
import { esc } from './escape.ts';

export type ExploreTab = 'overview' | 'cn8' | 'west20' | 'basics';

export const EXPLORE_TOP_TABS = [
  { id: 'overview', href: '/explore/', label: '一、菜系總覽' },
  { id: 'basics', href: '/explore/basics', label: '二、基礎構成' },
] as const;

export const EXPLORE_OVERVIEW_TABS = [
  { id: 'overview', href: '/explore/', label: '前導總覽' },
  { id: 'cn8', href: '/explore/cn8.html', label: '中華八大' },
  { id: 'west20', href: '/explore/west20.html', label: '世界二十大' },
] as const;

export const EXPLORE_BASICS_SECTIONS = [
  { id: 'ingredients', href: '#ingredients', label: '一、食材結構' },
  { id: 'seasonings', href: '#seasonings', label: '二、調味料' },
  { id: 'techniques', href: '#techniques', label: '三、刀工與基本做法' },
] as const;

export function renderExploreTabs(active: ExploreTab): string {
  const inBasics = active === 'basics';
  const l1 = EXPLORE_TOP_TABS.map((t) => {
    const on = inBasics ? t.id === 'basics' : t.id === 'overview';
    return `<a class="xt-t" href="${t.href}"${on ? ' aria-current="true"' : ''}>${esc(t.label)}</a>`;
  }).join('');
  const l2 = inBasics
    ? EXPLORE_BASICS_SECTIONS.map((t) => `<a class="xt-s" href="${t.href}">${esc(t.label)}</a>`).join('')
    : EXPLORE_OVERVIEW_TABS.map((t) => `<a class="xt-s" href="${t.href}"${t.id === active ? ' aria-current="true"' : ''}>${esc(t.label)}</a>`).join('');
  return (
    `<div class="xt" id="explore-tabs"><div class="xt-in">` +
    `<nav class="xt-l1" aria-label="料理學：大分類">${l1}</nav>` +
    `<nav class="xt-l2" aria-label="${inBasics ? '本頁段落' : '總覽的子頁'}">${l2}</nav>` +
    `</div></div>`
  );
}
