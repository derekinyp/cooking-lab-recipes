/**
 * 單道菜頁動態渲染逐字比對：把 sync_d1.py（ZD_DETAIL_DUMP）輸出的 detail_json 交給 Worker 模板渲染，
 * 和舊版 build_site.recipe_page() 預烤 HTML 逐字比較。用法：
 *   ZD_DETAIL_DUMP=/tmp/dump.jsonl python3 tools/sync_d1.py --sqlite-db /tmp/x.sqlite --full --out-dir /tmp/sql --state-file /tmp/st.json
 *   node --experimental-strip-types app/scripts/check-detail-render.ts /tmp/dump.jsonl
 */
import fs from 'node:fs';
import { renderRecipeDetail, type DetailData } from '../src/lib/recipe_detail.ts';

const file = process.argv[2];
if (!file) throw new Error('請給 dump.jsonl 路徑');
const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
let ok = 0;
const bad: string[] = [];
for (const line of lines) {
  const row = JSON.parse(line) as { slug: string; json: string; html: string };
  const got = renderRecipeDetail(JSON.parse(row.json) as DetailData, { pick: false });
  if (got === row.html) { ok++; continue; }
  let i = 0;
  while (i < got.length && got[i] === row.html[i]) i++;
  bad.push(row.slug);
  if (bad.length <= 6) {
    console.log('不一致：' + row.slug + ' @' + i);
    console.log('  期望：' + JSON.stringify(row.html.slice(Math.max(0, i - 80), i + 120)));
    console.log('  實得：' + JSON.stringify(got.slice(Math.max(0, i - 80), i + 120)));
  }
}
console.log('逐字一致 ' + ok + ' / ' + lines.length + (bad.length ? '；不一致：' + bad.slice(0, 30).join(', ') : ''));
process.exit(bad.length ? 1 : 0);
