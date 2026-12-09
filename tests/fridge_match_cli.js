// 測試用：讀冰箱找菜資料 JSON（參數 1）。
//   suggest <輸入字>          → 符合的食材選項名稱
//   match <名稱 JSON 陣列>    → 三組結果（缺 0、1、2 樣）：每道菜 {s, miss}
const fs = require('fs');
const F = require('../site/static/fridge.js');
const data = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const cmd = process.argv[3], arg = process.argv[4];
if (cmd === 'suggest') {
  console.log(JSON.stringify(F.suggest(data, arg).map(i => data.entries[i].n)));
} else {
  const names = JSON.parse(arg);
  const idx = names.map(n => data.entries.findIndex(e => e.n === n));
  if (idx.some(i => i < 0)) { console.error('找不到選項：' + names[idx.findIndex(i => i < 0)]); process.exit(2); }
  const res = F.match(data, idx);
  console.log(JSON.stringify(res.map(l => l.map(d => ({ s: d.s, miss: d.miss })))));
}
