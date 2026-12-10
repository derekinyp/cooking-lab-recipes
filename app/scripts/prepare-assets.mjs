#!/usr/bin/env node
/**
 * 將既有靜態資源（設計規範、字型、照片、共用演算法 JS）複製到 app/public/assets/，
 * 供 Cloudflare Workers Static Assets 免費託管（不重複提交進 Git）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(__dirname, '..');
const ROOT_DIR = path.resolve(APP_DIR, '..');
const DEST = path.join(APP_DIR, 'public', 'assets');

function copyRecursive(src, dst, filter) {
  if (!fs.existsSync(src)) return 0;
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    let count = 0;
    for (const entry of fs.readdirSync(src)) {
      if (entry.startsWith('.')) continue;
      count += copyRecursive(path.join(src, entry), path.join(dst, entry), filter);
    }
    return count;
  }
  if (filter && !filter(src)) return 0;
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
  return 1;
}

fs.rmSync(DEST, { recursive: true, force: true });
fs.mkdirSync(DEST, { recursive: true });

let total = 0;
// 設計規範 zd-1.2.1（tokens.css、components.css、Noto Sans TC / Figtree 字型子集）
total += copyRecursive(path.join(ROOT_DIR, 'site', 'assets', 'zd-1.2.1'), path.join(DEST, 'zd-1.2.1'));

// 既有樣式、拼音表、純演算法模組（shopping.js / fridge.js / weekly.js / find.js / nav.js）
const staticFiles = [
  'site.css',
  'pinyin.json',
  'find.js',
  'shopping.js',
  'fridge.js',
  'weekly.js',
  'nav.js',
];
for (const f of staticFiles) {
  total += copyRecursive(path.join(ROOT_DIR, 'site', 'static', f), path.join(DEST, f));
}

// Fuse.js
total += copyRecursive(path.join(ROOT_DIR, 'site', 'vendor', 'fuse.min.js'), path.join(DEST, 'fuse.min.js'));

// 圖示與食譜照片（直接用 WebP 原圖與縮圖，免 R2、免綁信用卡）
total += copyRecursive(path.join(ROOT_DIR, 'site', 'static', 'icons'), path.join(DEST, 'icons'));
total += copyRecursive(path.join(ROOT_DIR, 'site', 'static', 'photos'), path.join(DEST, 'photos'));

// 若 docs/assets/photos 有 OG 圖也一併帶上（LINE 分享縮圖）
const docsPhotos = path.join(ROOT_DIR, 'docs', 'assets', 'photos');
if (fs.existsSync(docsPhotos)) {
  total += copyRecursive(docsPhotos, path.join(DEST, 'photos'), (p) => p.endsWith('.og.jpg'));
}

console.log(`[prepare-assets] Copied ${total} static asset files -> ${path.relative(ROOT_DIR, DEST)}`);
if (total > 19000) {
  console.warn(`[prepare-assets] WARNING: ${total} files approaches Cloudflare Workers Free 20,000 file cap!`);
}
