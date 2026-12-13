import type { AuthContext } from '../types.ts';
import { esc } from './escape.ts';

export const BRAND_MARK =
  '<svg class="brand-mark" viewBox="0 0 120 88" aria-hidden="true" focusable="false" xmlns="http://www.w3.org/2000/svg">' +
  '<g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
  '<g transform="rotate(-20 62 30)">' +
  '<ellipse cx="62" cy="28" rx="26" ry="6.5"/>' +
  '<path d="M36 28c2 20 50 20 52 0"/>' +
  '<path d="M38 26L12 8"/><path d="M12 8l-4 6"/><path d="M88 28h8"/>' +
  '<path d="M74 16l6-9" stroke-width="1.6"/><path d="M82 18l7-8" stroke-width="1.6"/>' +
  '</g>' +
  '<path d="M32 48q10-8 20 0"/><circle cx="42" cy="42.5" r="2.2"/><path d="M24 48h36"/>' +
  '<rect x="24" y="48" width="36" height="12" rx="1.2"/>' +
  '<path d="M30 56q4-6 8 0M40 56q4-6.5 8 0M50 56q4-6 8 0"/>' +
  '<rect x="21" y="60" width="42" height="14" rx="1.2"/>' +
  '<path d="M27 65h30M27 70h30" stroke-width="1.5"/>' +
  '<path d="M86 50c-2-4 3-6 1-10" stroke-width="1.5"/><path d="M94 50c-2-4 3-6 1-9" stroke-width="1.5"/>' +
  '<path d="M78 58h28l-4 14q-10 3-20 0z"/><path d="M106 61q8 4 0 10"/>' +
  '<ellipse cx="92" cy="74" rx="18" ry="3.2"/>' +
  '</g></svg>';

export interface PageOptions {
  title: string;
  description?: string;
  activePath?: string;
  backLink?: boolean;
  auth: AuthContext | null;
  body: string;
  scripts?: string[];
  ogImage?: string;
  /** 加在 <body class="zd"> 後面的額外 class（例如食譜頁的 has-dock） */
  bodyClass?: string;
  /** 放在頂欄正下方、主內容之前的 HTML（例如菜餚的秘密兩層分頁列） */
  belowHeader?: string;
}

export interface NavItem {
  href: string;
  label: string;
  /** 帶數量徽章（菜單卡上有幾道菜；0 時隱藏，由 /app/common.js 更新） */
  badge?: boolean;
}

// 頂部導覽：4 個主入口（另有帳號膠囊）。/explore/ 靜態三頁的頂欄（scripts/explore-pages.ts）共用這份清單。
export const NAV_ITEMS: NavItem[] = [
  { href: '/', label: '首頁' },
  { href: '/fridge', label: '冰箱出菜' },
  { href: '/menu', label: '菜單卡', badge: true },
  { href: '/explore/', label: '菜餚的秘密' },
];

export const NAV_BADGE_HTML = '<span class="nav-badge" data-menu-count hidden>0</span>';

export function renderPage(opts: PageOptions): string {
  const desc = opts.description || '成就一桌好菜，溫暖全家的胃';
  const back = opts.backLink !== false ? '<a class="top-back" href="/">← 全部菜色</a>' : '';
  const navLinks = NAV_ITEMS.map((item) => {
    const cur = opts.activePath === item.href ? ' aria-current="page"' : '';
    return `<a class="top-conv" href="${item.href}"${cur}>${esc(item.label)}${item.badge ? NAV_BADGE_HTML : ''}</a>`;
  }).join('');

  const accountPill = opts.auth
    ? `<a class="top-conv top-acct is-in" href="/account" title="帳號與家庭群組設定">${esc(opts.auth.user.display_name)}・${esc(opts.auth.household.name)}</a>`
    : `<a class="top-conv top-acct" href="/account">登入／家庭同步</a>`;

  const scripts = (opts.scripts || []).map((src) => `<script src="${esc(src)}"></script>`).join('\n');
  const ogImg = opts.ogImage || '/assets/icons/og-image.png';

  return `<!doctype html>
<html lang="zh-Hant-TW">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>${esc(opts.title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="icon" href="/assets/icons/favicon.svg" type="image/svg+xml">
<link rel="icon" href="/assets/icons/favicon-32.png" type="image/png" sizes="32x32">
<link rel="apple-touch-icon" href="/assets/icons/apple-touch-icon.png" sizes="180x180">
<meta property="og:type" content="website">
<meta property="og:locale" content="zh_TW">
<meta property="og:site_name" content="振達廚房">
<meta property="og:title" content="${esc(opts.title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:image" content="${esc(ogImg)}">
<link rel="stylesheet" href="/assets/zd-1.2.1/fonts/fonts.css">
<link rel="stylesheet" href="/assets/zd-1.2.1/tokens.css">
<link rel="stylesheet" href="/assets/zd-1.2.1/components.css">
<link rel="stylesheet" href="/assets/site.css">
<link rel="stylesheet" href="/app/app.css">
</head>
<body class="zd${opts.bodyClass ? ' ' + esc(opts.bodyClass) : ''}" data-logged-in="${opts.auth ? '1' : '0'}" data-user="${esc(opts.auth?.user.display_name || '')}" data-household="${esc(opts.auth?.household.name || '')}">
<header class="top"><div class="top-in">
  <a class="brand-lockup" href="/">
    ${BRAND_MARK}
    <span class="brand-text">
      <span class="brand-name">振達廚房</span>
      <span class="brand-en">ChenTa&#39;s Kitchen</span>
    </span>
  </a>
  ${back}
  <div class="top-navwrap"><nav class="top-nav" aria-label="主選單">${navLinks}${accountPill}</nav></div>
  <script src="/assets/nav.js" defer></script>
</div></header>
${opts.belowHeader || ''}
${opts.body}
<footer class="zd-footer">振達廚房・食譜｜食譜整理自公開來源，各頁底部附參考連結</footer>
<div id="zd-toast" class="zd-toast" role="status" aria-live="polite" hidden></div>
<script src="/app/common.js"></script>
${scripts}
</body>
</html>`;
}
