// 測試用：讀買菜資料 JSON（第 1 個參數的檔案）與菜單（第 2 個參數，JSON 陣列），輸出合併結果與可複製文字。
const fs = require('fs');
const Z = require('../site/static/shopping.js');
const data = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const menu = JSON.parse(process.argv[3]);
const on = {}; (JSON.parse(process.argv[4] || '[]')).forEach(ci => { on[ci] = true; });
const res = Z.merge(data, menu, on);
console.log(JSON.stringify({
  n: res.dishes.length,
  groups: res.groups.map(g => ({ cat: g.cat, items: g.items.map(r => ({ ci: r.ci, name: r.name, amt: Z.amountText(data, r), opt: r.opt })) })),
  staples: res.staples.map(r => ({ ci: r.ci, name: r.name })),
  text: Z.toText(data, res, {})
}));
