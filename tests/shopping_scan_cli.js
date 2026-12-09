// 測試用：把每一道菜單獨挑出來（第 3 個參數是換算人數，0＝不換算），輸出每道菜清單上每一行的名稱、數量文字、小字，以及可複製的文字。
const fs = require('fs');
const Z = require('../site/static/shopping.js');
const data = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const n = +(process.argv[3] || 0);
const out = {};
data.dishes.forEach(d => {
  const res = Z.merge(data, [d.s], {}, n), rows = [];
  res.groups.forEach(g => g.items.forEach(r => rows.push([r.name, Z.amountText(data, r), Z.usesText(r) || ''])));
  out[d.s] = { rows: rows, text: Z.toText(data, res, {}) };
});
console.log(JSON.stringify(out));
