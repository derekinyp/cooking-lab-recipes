/**
 * 單道菜頁動態渲染檢查（v2）：
 * 1) 不帶參數時：直接讀取 app/.sync-cache/test.sqlite，驗證所有已上架食譜的 detail_json 可由 renderRecipeDetail()
 *    正確渲染，且符合 v2 結構（無「上桌」區塊 #sv-h，有 #ing-h、#btn-conv、#shop-h、#flow-h、#steps-h、#src-h）。
 * 2) 帶 dump.jsonl 路徑時：移除舊靜態版「上桌」區塊並正規化 v2 已知差異後逐字比對。
 * 用法：
 *   node --experimental-strip-types app/scripts/check-detail-render.ts
 *   node --experimental-strip-types app/scripts/check-detail-render.ts /tmp/dump.jsonl
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { renderRecipeDetail, type DetailData } from '../src/lib/recipe_detail.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const file = process.argv[2];

function normalizeLegacyHtml(html: string): string {
  return html
    .replace(/<a href="#sv-h">上桌<\/a>/g, '')
    .replace(/<section class="block" aria-labelledby="sv-h">[\s\S]*?<\/section>\n?/g, '')
    .replace(
      '<h2 class="h2" id="ing-h">準備材料</h2>',
      '<div class="h2-row"><h2 class="h2" id="ing-h">準備材料</h2><button type="button" class="zd-btn zd-btn--secondary conv-btn" id="btn-conv" aria-haspopup="dialog" aria-controls="conv-dialog">量匙換算</button></div>'
    )
    .replace('<a href="/conversions">看量匙換算</a>', '<button type="button" class="linkish" data-open-conv>看量匙換算</button>')
    .replace(
      '肉、魚請攤商或看包裝上的重量，不用秤。</p></div>',
      '肉、魚請攤商或看包裝上的重量，不用秤。</p><p class="zd-small shop-menu-hint">想一次買好幾道菜？加入菜單卡，在菜單卡看合併清單。</p></div>'
    )
    .trim();
}

if (!file) {
  const dbPath = path.resolve(__dirname, '..', '.sync-cache', 'test.sqlite');
  const db = new DatabaseSync(dbPath);
  const rows = db.prepare('SELECT slug, detail_json FROM recipes WHERE is_published = 1 AND is_dish = 1').all() as Array<{
    slug: string;
    detail_json: string;
  }>;
  const bad: string[] = [];
  for (const r of rows) {
    const html = renderRecipeDetail(JSON.parse(r.detail_json) as DetailData, { pick: false });
    const required = ['id="ing-h"', 'id="btn-conv"', 'id="shop-h"', 'id="flow-h"', 'id="steps-h"', 'id="src-h"', 'shop-menu-hint'];
    const forbidden = ['id="sv-h"', 'href="#sv-h"', '上桌：成品該有的樣子'];
    if (required.some((x) => !html.includes(x)) || forbidden.some((x) => html.includes(x))) {
      bad.push(r.slug);
    }
  }
  db.close();
  console.log('v2 單道菜渲染檢查通過 ' + (rows.length - bad.length) + ' / ' + rows.length + (bad.length ? '；異常：' + bad.slice(0, 20).join(', ') : ''));
  process.exit(bad.length ? 1 : 0);
}

const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
let ok = 0;
const bad: string[] = [];
for (const line of lines) {
  const row = JSON.parse(line) as { slug: string; json: string; html: string };
  const got = renderRecipeDetail(JSON.parse(row.json) as DetailData, { pick: false });
  const exp = normalizeLegacyHtml(row.html);
  if (got === exp) { ok++; continue; }
  let i = 0;
  while (i < got.length && got[i] === exp[i]) i++;
  bad.push(row.slug);
  if (bad.length <= 6) {
    console.log('不一致：' + row.slug + ' @' + i);
    console.log('  期望：' + JSON.stringify(exp.slice(Math.max(0, i - 80), i + 120)));
    console.log('  實得：' + JSON.stringify(got.slice(Math.max(0, i - 80), i + 120)));
  }
}
console.log('逐字一致 ' + ok + ' / ' + lines.length + (bad.length ? '；不一致：' + bad.slice(0, 30).join(', ') : ''));
process.exit(bad.length ? 1 : 0);
