/**
 * 產生 /explore/ 三頁（public/explore/*.html）。頁面是靜態檔，由 Cloudflare 靜態資源直接送出、不經 Worker、不碰 D1。
 * 頂部「網站頂欄」與其他頁共用同一份導覽清單（src/lib/layout.ts 的 NAV_ITEMS），改導覽後重跑本檔即可：
 *   node --experimental-strip-types scripts/explore-pages.ts
 * tests/integration.test.ts 會檢查磁碟上的三頁和這裡產生的內容一致。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BRAND_MARK, NAV_BADGE_HTML, NAV_ITEMS } from '../src/lib/layout.ts';
import { esc } from '../src/lib/escape.ts';
import { renderExploreTabs, type ExploreTab } from '../src/lib/explore_tabs.ts';

export const EXPLORE_PAGES = [
  { id: 'overview', file: 'index.html', script: 'page-overview.js', title: '看懂菜系：前導總覽｜振達廚房 · 菜餚的秘密' },
  { id: 'cn8', file: 'cn8.html', script: 'page-cn8.js', title: '中華八大菜系互動地圖｜振達廚房 · 菜餚的秘密' },
  { id: 'west20', file: 'west20.html', script: 'page-west20.js', title: '歐美與其他 20 菜系互動地圖｜振達廚房 · 菜餚的秘密' },
] as const;

export function renderSiteBar(): string {
  const links = NAV_ITEMS.map((n) => {
    const cur = n.href === '/explore/' ? ' aria-current="page"' : '';
    return `<a class="sb-pill" href="${n.href}"${cur}>${esc(n.label)}${n.badge ? NAV_BADGE_HTML : ''}</a>`;
  }).join('');
  return `<header class="sb"><div class="sb-in">
  <a class="sb-brand" href="/">${BRAND_MARK.replace('class="brand-mark"', 'class="sb-mark"')}<span class="sb-name">振達廚房</span><span class="sb-en">ChenTa&#39;s Kitchen</span></a>
  <a class="sb-pill sb-back" href="/">← 全部菜色</a>
  <div class="sb-navwrap"><nav class="sb-nav" id="sb-nav" aria-label="主選單">${links}<a class="sb-pill sb-acct" href="/account">登入／家庭同步</a></nav></div>
</div></header>`;
}

export function renderExplorePage(p: (typeof EXPLORE_PAGES)[number]): string {
  return `<!doctype html>
<html lang="zh-Hant-TW">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>${esc(p.title)}</title>
<link rel="icon" href="/assets/icons/favicon.svg" type="image/svg+xml">
<link rel="icon" href="/assets/icons/favicon-32.png" type="image/png" sizes="32x32">
<link rel="apple-touch-icon" href="/assets/icons/apple-touch-icon.png" sizes="180x180">
<link rel="stylesheet" href="/assets/zd-1.2.1/fonts/fonts.css">
<link rel="stylesheet" href="/explore/css/atlas-theme.css">
</head>
<body>
${renderSiteBar()}
${renderExploreTabs(p.id as ExploreTab)}
<div id="atlas-top" data-page="${p.id}"></div>
<main class="wrap" id="app"></main>
<noscript><p class="wrap">這一頁需要啟用 JavaScript。</p></noscript>
<script src="/explore/js/atlas-shell.js"></script>
<script src="/explore/js/${p.script}"></script>
</body>
</html>
`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'public', 'explore');
  for (const p of EXPLORE_PAGES) fs.writeFileSync(path.join(dir, p.file), renderExplorePage(p));
  console.log('[explore-pages] wrote', EXPLORE_PAGES.map((p) => p.file).join(', '));
}
