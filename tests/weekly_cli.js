// 測試用：讀一週菜單資料 JSON（參數 1），用 weekly.js 排很多週。
//   plan <週數> [設定覆寫 JSON]     → seed 1..N 各排一週：[{seed, days, bad, nights}]（排不出來的 days 是 null；nights 是平日每晚的流程）
//   swap <次數> [設定覆寫 JSON]     → 隨機換一項：[{plan, day, slot, to}]（沒得換 to 是 null）
//   night <slug 陣列 JSON> [設定覆寫 JSON] → 一晚的判斷與流程：{ok, why, total, tasks}（當作週一）
//   decode <網址字串> [設定覆寫 JSON]     → 還原結果（不合規則回傳 null）
const fs = require('fs');
const W = require('../site/static/weekly.js');
const data = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const cmd = process.argv[3], arg = process.argv[4];
if (process.argv[5]) Object.assign(data.cfg, JSON.parse(process.argv[5]));
if (cmd === 'plan') {
  const out = [];
  for (let s = 1; s <= +arg; s++) {
    const p = W.plan(data, s);
    out.push({ seed: s, days: p ? p.days : null, bad: p ? W.check(data, p) : ['null'],
      nights: p ? p.days.map((l, d) => data.cfg.weekend.indexOf(d) >= 0 ? null : W.schedule(data, l)) : null });
  }
  console.log(JSON.stringify(out));
} else if (cmd === 'swap') {
  const out = [], r = W.rng(777);
  for (let i = 0; i < +arg; i++) {
    const p = W.plan(data, 1000 + i); if (!p) continue;
    const day = Math.floor(r() * 7), slot = Math.floor(r() * p.days[day].length);
    const to = W.swap(data, p, day, slot, 5000 + i);
    out.push({ plan: p.days, day, slot, to });
  }
  console.log(JSON.stringify(out));
} else if (cmd === 'night') {
  const slugs = JSON.parse(arg), r = W.nightOk(data, 0, slugs), sc = W.schedule(data, slugs);
  console.log(JSON.stringify({ ok: r.ok, why: r.why, total: sc.total, tasks: sc.tasks }));
} else if (cmd === 'decode') {
  console.log(JSON.stringify(W.decode(data, arg)));
}
