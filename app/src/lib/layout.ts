import type { AuthContext, Env } from '../types.ts';
import { esc, safeJsonForScript } from './escape.ts';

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

export const ACCT_ICON =
  '<svg class="top-acct-ic" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
  '<circle cx="12" cy="8" r="4"/>' +
  '<path d="M5 20c0-3.8 3.1-6.5 7-6.5s7 2.7 7 6.5"/>' +
  '</svg>';

export interface PageOptions {
  title: string;
  description?: string;
  activePath?: string;
  /** 保留欄位以維持呼叫介面相容；HTML 輸出不帶任何個人狀態，登入態由前端 /api/auth/me 接手 */
  auth?: AuthContext | null;
  body: string;
  scripts?: string[];
  ogImage?: string;
  /** 加在 <body class="zd"> 後面的額外 class（例如食譜頁的 has-dock） */
  bodyClass?: string;
  /** 放在頂欄正下方、主內容之前的 HTML（例如料理學兩層分頁列） */
  belowHeader?: string;
  /** 僅限個人頁（/menu、/fridge、/account）帶有效 session 時注入的同步啟動 JSON（公開頁絕不傳入） */
  bootData?: unknown;
}

export interface NavItem {
  href: string;
  label: string;
  /** 帶數量徽章（菜單卡上有幾道菜；0 時隱藏，由 /app/common.js 更新） */
  badge?: boolean;
}

// 全站頂部導覽：4 個主入口（另有品牌列右側帳號鈕）。Worker 動態頁與 /explore/ 靜態頁共用 renderTopBar。
export const NAV_ITEMS: NavItem[] = [
  { href: '/', label: '食譜庫' },
  { href: '/explore/', label: '料理學' },
  { href: '/fridge', label: '清冰箱' },
  { href: '/menu', label: '菜單卡', badge: true },
];

export const NAV_BADGE_HTML = '<span class="nav-badge" data-menu-count hidden>0</span>';

export const NO_STORE_HEADERS: Record<string, string> = {
  'cache-control': 'private, no-store',
};

export function pageCacheHeaders(env: Env): Record<string, string> {
  const requireLogin = String(env.REQUIRE_LOGIN || '').toLowerCase() === 'true';
  return requireLogin
    ? NO_STORE_HEADERS
    : { 'cache-control': 'public, max-age=60, s-maxage=3600, stale-while-revalidate=86400' };
}

/**
 * 頂欄緊接的極短同步腳本（0ms、First Paint 前執行，Worker 動態頁與 /explore/ 靜態頁共用）：
 * 1) 個人頁若已內嵌 #zd-boot，立即以伺服器權威資料繪製頭像、姓名、綠點與菜單卡角標；
 * 2) 公開頁讀 localStorage 快照 zd-snap-v1（純顯示資料）同步預畫，再由 common.js 背景 /api/bootstrap 校對；
 * 3) 未登入若有本機菜單卡 zd_menu_card_v1，同樣於首幀前畫好角標。
 */
const TOPBAR_SNAP_SCRIPT =
  "<script>(function(){try{var b=document.getElementById('zd-boot'),d=b?JSON.parse(b.textContent||'null'):null,s=null;try{s=JSON.parse(localStorage.getItem('zd-snap-v1')||'null');}catch(e){}var au=d?(d.auth&&d.auth.user?{n:d.auth.user.display_name||d.auth.user.username||'我',h:(d.auth.household&&d.auth.household.name)||'',st:d.auth.user.status||'active',r:d.auth.user.role||'user'}:null):(s&&s.auth&&s.auth.n?s.auth:null);var showAdm=Boolean(au&&au.r==='super_admin'&&au.st==='active');document.querySelectorAll('.zd-top-in').forEach(function(bar){var ex=bar.querySelector('[data-admin-link]');if(showAdm){if(!ex){var adm=document.createElement('a');adm.className='top-admin-link';adm.href='/admin';adm.setAttribute('data-admin-link','1');adm.textContent='管理後台';if(location.pathname==='/admin')adm.setAttribute('aria-current','page');var acct=bar.querySelector('[data-acct]');if(acct)bar.insertBefore(adm,acct);else bar.appendChild(adm);}}else if(ex){ex.remove();}});if(au){var disp=String(au.n||'我').trim(),ch=Array.from(disp)[0]||'我',hh=String(au.h||'').trim(),ttl=au.st==='pending'?disp+'・審核中':(hh?disp+'・'+hh:disp);document.querySelectorAll('[data-acct]').forEach(function(a){a.classList.add('is-in');a.title=ttl;a.setAttribute('aria-label',ttl+'（帳號與家庭同步）');a.textContent='';var av=document.createElement('span');av.className='top-acct-avatar';av.setAttribute('aria-hidden','true');av.textContent=ch;var dt=document.createElement('span');dt.className='top-acct-dot'+(au.st==='pending'?' is-pending':'');dt.setAttribute('aria-hidden','true');av.appendChild(dt);var nm=document.createElement('span');nm.className='top-acct-name';nm.textContent=disp;a.appendChild(av);a.appendChild(nm);});}var cnt=0;if(d&&d.menuCard&&d.menuCard.authenticated&&d.menuCard.state&&Array.isArray(d.menuCard.state.selected_slugs)){cnt=d.menuCard.state.selected_slugs.length;}else if(s&&s.auth&&typeof s.mc==='number'){cnt=s.mc;}if(cnt>0){document.querySelectorAll('[data-menu-count]').forEach(function(el){el.textContent=String(cnt);el.hidden=false;});}}catch(e){}})();</script>";

/**
 * 全站單一共用頂欄元件（Worker 動態頁與 /explore/ 靜態三頁都呼叫此函式）。
 * 一律輸出無個人狀態的未登入佔位，後方緊接極短同步腳本於 First Paint 前依 #zd-boot 或 zd-snap-v1 預畫，
 * 再由 /app/common.js 呼叫 /api/bootstrap 靜默校對。
 */
export function renderTopBar(activePath?: string): string {
  const navLinks = NAV_ITEMS.map((item) => {
    const cur = activePath === item.href ? ' aria-current="page"' : '';
    const extra = item.badge ? ' zd-top-pill--menu' : '';
    return `<a class="zd-top-pill${extra}" href="${item.href}"${cur}>${esc(item.label)}${item.badge ? NAV_BADGE_HTML : ''}</a>`;
  }).join('');

  const acctBtn =
    `<a class="top-acct" href="/account" data-acct title="登入／家庭同步">` +
    `${ACCT_ICON}<span class="top-acct-txt"><span class="top-acct-short">登入</span><span class="top-acct-full">／家庭同步</span></span>` +
    `</a>`;

  return `<header class="zd-top"><div class="zd-top-in">
  <a class="zd-top-brand" href="/">
    ${BRAND_MARK}
    <span class="zd-brand-text">
      <span class="zd-brand-name">振達廚房</span>
      <span class="zd-brand-en">ChenTa&#39;s Kitchen</span>
    </span>
  </a>
  <nav class="zd-top-nav" aria-label="主選單">${navLinks}</nav>
  ${acctBtn}
</div></header>${TOPBAR_SNAP_SCRIPT}`;
}

export const ASSET_VERSION = '10';

function withAssetV(url: string): string {
  return url.includes('?') ? url : `${url}?v=${ASSET_VERSION}`;
}

export function renderPage(opts: PageOptions): string {
  const desc = opts.description || '一桌家常，溫暖日常';
  const scripts = (opts.scripts || []).map((src) => `<script src="${esc(withAssetV(src))}"></script>`).join('\n');
  const ogImg = opts.ogImage || '/assets/icons/og-image.png';

  return `<!doctype html>
<html lang="zh-Hant-TW">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#203C35">
<meta name="robots" content="noindex,nofollow">
<title>${esc(opts.title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="icon" href="/assets/icons/favicon.svg?v=${ASSET_VERSION}" type="image/svg+xml">
<link rel="icon" href="/assets/icons/favicon-32.png?v=${ASSET_VERSION}" type="image/png" sizes="32x32">
<link rel="apple-touch-icon" href="/assets/icons/apple-touch-icon.png?v=${ASSET_VERSION}" sizes="180x180">
<meta property="og:type" content="website">
<meta property="og:locale" content="zh_TW">
<meta property="og:site_name" content="振達廚房">
<meta property="og:title" content="${esc(opts.title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:image" content="${esc(ogImg)}">
<link rel="stylesheet" href="/assets/zd-1.2.1/fonts/fonts.css">
<link rel="stylesheet" href="/assets/zd-1.2.1/tokens.css">
<link rel="stylesheet" href="/assets/zd-1.2.1/components.css">
<link rel="stylesheet" href="/assets/site.css?v=${ASSET_VERSION}">
<link rel="stylesheet" href="/app/topbar.css?v=${ASSET_VERSION}">
<link rel="stylesheet" href="/app/app.css?v=${ASSET_VERSION}">${opts.bootData !== undefined ? `\n<script id="zd-boot" type="application/json">${safeJsonForScript(opts.bootData)}</script>` : ''}
</head>
<body class="zd${opts.bodyClass ? ' ' + esc(opts.bodyClass) : ''}">
${renderTopBar(opts.activePath)}
${opts.belowHeader || ''}
${opts.body}
<footer class="zd-footer">振達廚房・職人飲食誌｜食譜整理自公開來源，各頁底部附參考連結</footer>
<div id="zd-toast" class="zd-toast" role="status" aria-live="polite" hidden></div>
<script src="/app/common.js?v=${ASSET_VERSION}"></script>
${scripts}
</body>
</html>`;
}
