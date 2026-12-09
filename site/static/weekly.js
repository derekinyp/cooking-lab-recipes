/* 一週菜單：排菜規則（上半，網頁和測試共用）＋畫面（下半）。
   硬規則：
     1. 菜都是不辣不麻、或辣麻可以不放的（篩選在建站時做，pool 裡的菜已經過濾）。
     2. 平日（週一到五）每一項（每道菜、每道湯）≤ wdMax 分鐘；週末每道菜 ≤ weMax 分鐘。
     3. 連續兩天不吃同一種主料（用主料家族判斷，例如豬肉）；同一天的幾道之間也一樣。
     4. 平日每晚是「兩道菜＋一道湯」（數量看 cfg.slots），而且要排得進鍋子和爐子：
        同一晚不能有兩項都用炒鍋；兩口爐、炒鍋／平底鍋／湯鍋／電鍋各一個，同一時間一個鍋只做一件事，
        一個人做菜（備料和要顧的鍋不能同時）；飯在電鍋裡煮時，電鍋那段時間不能拿來煮別的；
        從開始到全部上桌最多 nightMax 分鐘。
     另外：一週內同一道菜不重複。
   偏好（只影響機率）：振達愛的菜、週末偏好超過平日上限的菜、平日的湯偏好電鍋湯或快湯、
   平日的菜盡量不是飯麵類、不同菜系輪著來。 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api; else root.ZDWeekly = api;
})(this, function () {
  function rng(seed) {                       // mulberry32：同一個 seed 永遠排出同一週
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function index(data) {
    if (data._by) return data._by;
    var by = {};
    data.dishes.forEach(function (d) { by[d.s] = d; });
    data._by = by; return by;
  }
  function isWeekend(data, day) { return data.cfg.weekend.indexOf(day) >= 0; }
  function maxMin(data, day) { return isWeekend(data, day) ? data.cfg.weMax : data.cfg.wdMax; }
  function share(a, b) { return a.f.some(function (x) { return b.f.indexOf(x) >= 0; }); }
  // 平日每一項算幾分鐘：只有「全程在電鍋、你動手 ≤ earlyHands 分鐘」的電鍋湯（可以提早下）只算你動手的時間；
  // 湯鍋、平底鍋、炒鍋有任何一段開火的湯，一律算食譜總時間。
  function itemMin(data, d) { return isEarlyOk(data, d) ? d.h : d.t; }
  function hmMin(hhmm) { var p = String(hhmm).split(':'); return (+p[0]) * 60 + (+p[1] || 0); }
  function usesWok(d) { return d.g.some(function (x) { return x[0] === 0; }); }

  // ───────── 一晚的流程（備料、爐子、電鍋怎麼排）─────────
  // 每一項：備料 p 分鐘（只用手），再依序做幾段（鍋具編號 0 炒鍋 1 平底鍋 2 湯鍋 3 電鍋、分鐘）。
  function isRcSoup(data, d) { return !!(d && d.k === 's' && d.rc); }                       // 有用到電鍋的湯（一晚最多一道）
  function isEarly(data, d) { return !!(d && d.k === 's' && d.ec && data.cfg.early); }      // 可以提早下鍋：每一步都在電鍋（看食譜步驟的工具，不是整道湯的標籤）
  function isEarlyOk(data, d) { return isEarly(data, d) && d.h <= data.cfg.earlyHands; }     // 平日再加：動手（備料＋下鍋）≤ earlyHands 分鐘
  function chainOf(data, d) {
    var c = data.cfg, ch = [], early = isEarly(data, d);
    // 備料（只用手）→ 等待（醃、泡、靜置…，不用手也不用鍋）→ 上爐／進電鍋各段 → 等待（放涼、冷藏…）
    if (d.p > 0) ch.push({ eq: -1, m: d.p, cook: true, burner: false, kind: 'prep', early: early });
    if (d.wb > 0) ch.push({ eq: -1, m: d.wb, cook: false, burner: false, kind: 'wait', lab: d.wbl, early: early });
    d.g.forEach(function (x) { ch.push({ eq: x[0], m: x[1], cook: c.attended.indexOf(x[0]) >= 0, burner: x[0] !== 3, kind: 'heat', early: early }); });
    if (d.wa > 0) ch.push({ eq: -1, m: d.wa, cook: false, burner: false, kind: 'wait', lab: d.wal, early: early });
    return ch;
  }
  function overlap(a0, a1, b0, b1) { return a0 < b1 && b0 < a1; }
  function startFor(data, placed, t, ready, lo) {
    for (var s = Math.max(ready, lo); s < Math.max(ready, lo) + 600; s++) {
      var bad = false;
      for (var i = 0; i < placed.length && !bad; i++) {
        var q = placed[i];
        if (!overlap(s, s + t.m, q.start, q.end)) continue;
        if (t.eq >= 0 && q.eq === t.eq) bad = true;
        else if (t.cook && q.cook) bad = true;
      }
      if (!bad && t.burner) {
        for (var x = s; x < s + t.m && !bad; x++) {
          var n = 0;
          placed.forEach(function (q) { if (q.burner && q.start <= x && x < q.end) n++; });
          if (n >= data.cfg.burners) bad = true;
        }
      }
      if (!bad) return s;
    }
    return null;
  }
  function permutations(a) {
    if (a.length <= 1) return [a.slice()];
    var out = [];
    a.forEach(function (x, i) {
      permutations(a.slice(0, i).concat(a.slice(i + 1))).forEach(function (r) { out.push([x].concat(r)); });
    });
    return out;
  }
  // 排一晚：回傳 {total, hands, tasks:[...], rc:{...}}；排不出來 total 是 null。
  // 時間 0＝開始做菜；電鍋湯（可以提早下電鍋）的步驟可以排在 0 之前（負的分鐘數）。
  // total＝從 0 到全部上桌的分鐘數；hands＝你實際動手的分鐘數（備料＋要一直顧的炒鍋、平底鍋）。
  function schedule(data, slugs) {
    var by = index(data), items = slugs.map(function (s) { return { id: s, chain: chainOf(data, by[s]) }; });
    if (data.cfg.rice === 'cooker') items.push({ id: 'rice', chain: [{ eq: 3, m: data.cfg.riceMin, cook: false, burner: false, kind: 'heat' }] });
    var best = null, span0 = 0;
    items.forEach(function (it) { it.chain.forEach(function (t) { span0 += t.m; }); });
    var LO = -span0 - 10;
    permutations(items).forEach(function (order) {
      var placed = [], fail = false;
      order.forEach(function (it) {
        var ready = -1e9;
        it.chain.forEach(function (t) {
          if (fail) return;
          var s = startFor(data, placed, t, ready, t.early ? LO : 0);
          if (s === null) { fail = true; return; }
          placed.push({ item: it.id, kind: t.kind, eq: t.eq, start: s, end: s + t.m, cook: t.cook, burner: t.burner, lab: t.lab });
          ready = s + t.m;
        });
      });
      if (fail) return;
      var total = 0, hands = 0;
      placed.forEach(function (q) { if (q.end > total) total = q.end; if (q.cook) hands += q.end - q.start; });
      if (!best || total < best.total || (total === best.total && hands < best.hands)) best = { total: total, hands: hands, tasks: placed };
    });
    if (!best) return { total: null, hands: null, tasks: [] };
    best.tasks.sort(function (a, b) { return a.start - b.start || a.end - b.end; });
    // 電鍋湯從開飯時間往回排：讓它剛好在開飯時完成，可以提早開始（負的分鐘數），並避開別項占用的鍋具、爐子和你的手
    (function () {
      var rcIds = slugs.filter(function (x) { return isEarly(data, by[x]); });
      if (!rcIds.length) return;
      var id = rcIds[0], mine = best.tasks.filter(function (q) { return q.item === id; }).sort(function (a, b) { return a.start - b.start; });
      var others = best.tasks.filter(function (q) { return q.item !== id; });
      var total = 0; others.forEach(function (q) { if (q.end > total) total = q.end; });   // 開飯＝其他項都完成的時間
      var limit = total, placedNew = [], ok = true;
      for (var k = mine.length - 1; k >= 0 && ok; k--) {
        var t = mine[k], e = limit, found = null;
        for (var tries = 0; tries < 800; tries++, e--) {
          var s0 = e - (t.end - t.start), bad = false;
          others.concat(placedNew).forEach(function (q) {
            if (!overlap(s0, e, q.start, q.end)) return;
            if (t.eq >= 0 && q.eq === t.eq) bad = true;
            else if (t.cook && q.cook) bad = true;
          });
          if (!bad && t.burner) for (var x = s0; x < e && !bad; x++) {
            var n = 1; others.forEach(function (q) { if (q.burner && q.start <= x && x < q.end) n++; });
            if (n > data.cfg.burners) bad = true;
          }
          if (!bad) { found = s0; break; }
        }
        if (found === null) { ok = false; break; }
        placedNew.push({ item: t.item, kind: t.kind, eq: t.eq, start: found, end: e, cook: t.cook, burner: t.burner, lab: t.lab });
        limit = found;
      }
      if (ok) {
        best.tasks = others.concat(placedNew);
        best.hands = 0; best.total = 0;
        best.tasks.forEach(function (q) { if (q.cook) best.hands += q.end - q.start; if (q.end > best.total) best.total = q.end; });
      }
    })();
    var lanes = [];                                   // 爐子編號：兩口爐各自排不重疊
    best.tasks.filter(function (q) { return q.burner; }).sort(function (a, b) { return a.start - b.start || a.end - b.end; }).forEach(function (q) {
      for (var k = 0; k < data.cfg.burners; k++) { if (!lanes[k] || lanes[k] <= q.start) { lanes[k] = q.end; q.lane = k + 1; break; } }
    });
    // 電鍋湯要在什麼時候下電鍋：開飯前幾分鐘、幾點；還有整晚第一步幾點開始
    var rcIds2 = slugs.filter(function (s) { return isRcSoup(data, by[s]); });
    if (rcIds2.length) {
      var seg = best.tasks.filter(function (q) { return q.item === rcIds2[0] && q.eq === 3; })[0];
      if (seg) { var before = best.total - seg.start; best.rc = { item: rcIds2[0], before: before, clock: clockMinus(data.cfg.dinner, before), dinner: data.cfg.dinner }; }
    }
    var first = 0; best.tasks.forEach(function (q) { if (q.start < first) first = q.start; });
    best.first = first;                                                   // 第一步的分鐘數（0 或負數）
    best.startClock = clockMinus(data.cfg.dinner, best.total - first);   // 第一步的鐘點
    return best;
  }
  function clockAt(hhmm, off) { return clockMinus(hhmm, -off); }   // 相對開飯的分鐘數（負＝開飯前）→ 鐘點
  function clockMinus(hhmm, mins) {
    var p = String(hhmm || '19:00').split(':'), t = (+p[0]) * 60 + (+p[1] || 0) - mins;
    t = ((t % 1440) + 1440) % 1440;
    var h = Math.floor(t / 60), m = t % 60;
    return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m;
  }
  // 一晚能不能排：回傳 {ok, why, total, hands}。why 是固定代碼，測試用。平日、週末都檢查鍋子爐子；只有平日有整晚 30 分鐘上限。
  function nightOk(data, day, slugs) {
    var by = index(data), ds = slugs.map(function (s) { return by[s]; });
    if (ds.some(function (d) { return !d; })) return { ok: false, why: 'unknown', total: null };
    if (ds.filter(function (d) { return isRcSoup(data, d); }).length > 1) return { ok: false, why: 'two_cooker_soup', total: null };
    if (data.cfg.oneWok && ds.filter(usesWok).length > 1) return { ok: false, why: 'two_wok', total: null };
    var wk = !isWeekend(data, day), c = data.cfg;
    if (wk && ds.some(function (d) { return (c.wkExclude || []).indexOf(d.s) >= 0; })) return { ok: false, why: 'weeknight_excluded', total: null };
    if (wk && ds.some(function (d) { return itemMin(data, d) > c.wdMax; })) return { ok: false, why: 'item_too_long', total: null };
    var sc = schedule(data, slugs);
    if (sc.total === null) return { ok: false, why: 'no_schedule', total: null };
    // 整晚動手上限：平日 nightMax（30）、週末 weHands（120）；第一步不能早於最早開工（平日 earliest、週末 weEarliest）
    if (sc.hands > (wk ? c.nightMax : c.weHands)) return { ok: false, why: 'too_long', total: sc.total, hands: sc.hands };
    // 平日提早下鍋的湯：一定要全程在電鍋、動手 ≤ earlyHands
    if (wk && ds.some(function (d) { return isEarly(data, d) && d.h > c.earlyHands; })) return { ok: false, why: 'early_hands', total: sc.total, hands: sc.hands };
    var ear = wk ? c.earliest : c.weEarliest;
    if (ear && hmMin(c.dinner) + (sc.first - sc.total) < hmMin(ear)) return { ok: false, why: 'too_early', total: sc.total, hands: sc.hands };
    return { ok: true, why: '', total: sc.total, hands: sc.hands };
  }

  // 這道菜放進 (day) 這天的 (slot)，會不會違反單項的硬規則？other 是 {day: [slug...]}（目前已排的），ignore 是要先拿掉的 slug。
  function fits(data, d, day, kind, other, ignore) {
    var by = index(data);
    if (d.k !== kind) return false;
    if (isWeekend(data, day)) { if (d.t > data.cfg.weMax) return false; }
    else if (itemMin(data, d) > data.cfg.wdMax || (data.cfg.wkExclude || []).indexOf(d.s) >= 0) return false;
    var used = {};
    for (var k in other) other[k].forEach(function (s) { if (s !== ignore && s) used[s] = true; });
    if (used[d.s]) return false;
    var nb = [day - 1, day, day + 1];
    for (var i = 0; i < nb.length; i++) {
      var list = other[nb[i]];
      if (!list) continue;
      for (var j = 0; j < list.length; j++) {
        if (!list[j] || list[j] === ignore) continue;
        if (share(d, by[list[j]])) return false;
      }
    }
    return true;
  }

  function weight(data, d, day, picked) {
    var c = data.cfg, w = 1;
    if (d.fav) w *= c.favBoost;
    if (isWeekend(data, day)) { if (c.preferLong && d.k === 'd' && d.t > c.wdMax) w *= c.longBoost; }
    else { if (d.k === 's' && d.q) w *= c.soupBoost; if (d.k === 'd' && d.st) w *= c.stapleW; }
    var by = index(data), same = 0;
    picked.forEach(function (s) { if (by[s].r === d.r) same++; });
    return w / (1 + same);
  }
  function pickWeighted(list, ws, rand) {
    var tot = 0; ws.forEach(function (w) { tot += w; });
    var x = rand() * tot;
    for (var i = 0; i < list.length; i++) { x -= ws[i]; if (x < 0) return list[i]; }
    return list[list.length - 1];
  }

  // 排一天：先挑湯（比較少），再挑菜；挑完要整晚排得進爐子鍋子，否則重挑。
  function buildDay(data, day, days, flat, rand) {
    var slots = data.cfg.slots[day], tries = 120;
    var order = slots.map(function (k, i) { return i; }).sort(function (a, b) { return (slots[a] === 's' ? 0 : 1) - (slots[b] === 's' ? 0 : 1) || a - b; });
    for (var t = 0; t < tries; t++) {
      days[day] = new Array(slots.length); var ok = true, mine = [];
      for (var oi = 0; oi < order.length && ok; oi++) {
        var k = order[oi];
        var cands = data.dishes.filter(function (d) { return fits(data, d, day, slots[k], days, null); });
        if (!cands.length) { ok = false; break; }
        var ws = cands.map(function (d) { return weight(data, d, day, flat.concat(mine)); });
        var c = pickWeighted(cands, ws, rand);
        days[day][k] = c.s; mine.push(c.s);
      }
      if (ok && nightOk(data, day, days[day]).ok) return mine;
    }
    delete days[day];
    return null;
  }

  // 排一週。回傳 {days: [[slug,...] × 7]}；排不出來回傳 null（不會放寬規則）。
  function plan(data, seed) {
    var rand = rng(seed), n = data.cfg.days.length;
    for (var attempt = 0; attempt < 25; attempt++) {
      var days = {}, flat = [], ok = true;
      for (var day = 0; day < n && ok; day++) {
        var mine = buildDay(data, day, days, flat, rand);
        if (!mine) ok = false; else flat = flat.concat(mine);
      }
      if (ok) { var out = []; for (var i = 0; i < n; i++) out.push(days[i]); return { days: out }; }
    }
    return null;
  }

  // 換掉某一天的某一項（菜換菜、湯換湯）。回傳新的 slug；沒有別的選擇回傳 null。
  function swap(data, p, day, slot, seed) {
    var rand = rng(seed), cur = p.days[day][slot], other = {}, kind = data.cfg.slots[day][slot];
    p.days.forEach(function (l, i) { other[i] = l; });
    var flat = []; p.days.forEach(function (l) { l.forEach(function (s) { if (s !== cur) flat.push(s); }); });
    var cands = data.dishes.filter(function (d) {
      if (d.s === cur || !fits(data, d, day, kind, other, cur)) return false;
      var night = p.days[day].slice(); night[slot] = d.s;
      return nightOk(data, day, night).ok;
    });
    if (!cands.length) return null;
    var ws = cands.map(function (d) { return weight(data, d, day, flat); });
    return pickWeighted(cands, ws, rand).s;
  }

  // 檢查一份菜單有沒有違規（測試和還原網址時用）。回傳違規說明的清單，空的代表通過。
  function check(data, p) {
    var by = index(data), bad = [], seen = {}, n = data.cfg.days.length;
    if (!p || !p.days || p.days.length !== n) return ['天數不對'];
    p.days.forEach(function (l, day) {
      var slots = data.cfg.slots[day];
      if (l.length !== slots.length) { bad.push('第 ' + (day + 1) + ' 天菜數不對'); return; }
      l.forEach(function (s, k) {
        var d = by[s];
        if (!d) { bad.push('不在可排的菜裡：' + s); return; }
        if (d.k !== slots[k]) bad.push('菜和湯放錯位置：' + s);
        if (isWeekend(data, day) ? d.t > data.cfg.weMax : (itemMin(data, d) > data.cfg.wdMax || (data.cfg.wkExclude || []).indexOf(s) >= 0)) bad.push('時間超過：' + s + ' 第 ' + (day + 1) + ' 天');
        if (seen[s]) bad.push('重複：' + s); seen[s] = true;
        l.forEach(function (s2, k2) { if (k2 > k && by[s2] && share(d, by[s2])) bad.push('同一天同主料：' + s + '、' + s2); });
        if (day > 0) p.days[day - 1].forEach(function (s2) { if (by[s2] && share(d, by[s2])) bad.push('連兩天同主料：' + s2 + '、' + s); });
      });
      if (l.every(function (s) { return by[s]; })) { var r = nightOk(data, day, l); if (!r.ok) bad.push('第 ' + (day + 1) + ' 天排不進鍋子爐子：' + r.why); }
    });
    return bad;
  }

  function encode(p) { return p.days.map(function (l) { return l.join('+'); }).join(','); }
  function decode(data, str) {
    if (!str) return null;
    var by = index(data), days = String(str).split(',').map(function (x) { return x.split('+').filter(Boolean); });
    var p = { days: days };
    if (days.some(function (l) { return l.some(function (s) { return !by[s]; }); })) return null;
    return check(data, p).length ? null : p;
  }
  function shopHash(p) {
    var seen = {}, out = [];
    p.days.forEach(function (l) { l.forEach(function (s) { if (!seen[s]) { seen[s] = true; out.push(s); } }); });
    return out;
  }

  // ───────── 畫面 ─────────
  function boot() {
    var node = document.getElementById('week-data'), app = document.getElementById('wk-app');
    if (!node || !app) return;
    var data = JSON.parse(node.textContent), pool = document.getElementById('wk-pool');
    var cards = {};
    Array.prototype.forEach.call(pool.children, function (li) { cards[li.getAttribute('data-slug')] = li; });
    var list = document.getElementById('wk-days'), say = document.getElementById('wk-status'), shop = document.getElementById('wk-shop');
    var cur = null, opened = {};
    app.hidden = false;
    function seedNow() { return Math.floor(Math.random() * 4294967295) + 1; }
    function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; }
    function save() { try { history.replaceState(null, '', location.pathname + location.search + '#w=' + encode(cur)); } catch (e) { } }
    function hm(x) { return x + ' 分'; }
    function lineOf(q) {
      var by = index(data), who = q.item === 'rice' ? '煮飯' : by[q.item].n, eqn = data.cfg.eq;
      var when = clockAt(data.cfg.dinner, q.start - q.total) + '–' + clockAt(data.cfg.dinner, q.end - q.total);
      if (q.kind === 'prep') return [when, '備料', who];
      if (q.kind === 'wait') return [when, '等待・' + (q.lab || '等待'), who];
      if (q.eq === 3) return [when, '電鍋', who];
      return [when, '爐 ' + q.lane + '・' + eqn[q.eq], who];
    }
    function render() {
      list.textContent = '';
      cur.days.forEach(function (l, day) {
        var sec = el('li', 'wk-day'), h = el('h2', 'h2 wk-dayh', data.cfg.days[day]);
        var wkend = isWeekend(data, day), night = nightOk(data, day, l), sc = schedule(data, l);
        sec.setAttribute('data-day', String(day));
        if (night.total !== null) sec.setAttribute('data-total', String(night.total));
        if (night.hands !== null && night.hands !== undefined) sec.setAttribute('data-hands', String(night.hands));
        sec.appendChild(h);
        if (sc.total !== null) {
          var tip = el('p', 'wk-daytip');
          var a1 = el('span', 'wk-hands', '人要顧約 ' + sc.hands + ' 分鐘'), a2 = el('span', 'wk-start', '從 ' + sc.startClock + ' 開始'), a3 = el('span', 'wk-dinner zd-small', data.cfg.dinner + ' 開飯');
          a1.setAttribute('data-hands', String(sc.hands)); a2.setAttribute('data-start', sc.startClock);
          tip.appendChild(el('span', 'wk-daykind', wkend ? '週末' : '平日')); tip.appendChild(a1); tip.appendChild(a2); tip.appendChild(a3);
          sec.appendChild(tip);
          if (sc.rc) {
            var note = el('p', 'wk-rc', '電鍋湯「' + index(data)[sc.rc.item].n + '」：開飯前 ' + sc.rc.before + ' 分鐘先下電鍋（' + sc.rc.clock + '，以 ' + sc.rc.dinner + ' 開飯計）');
            note.setAttribute('data-before', String(sc.rc.before)); note.setAttribute('data-clock', sc.rc.clock);
            sec.appendChild(note);
          }
        }
        var ul = el('ul', 'dish-grid wk-cards'), slots = data.cfg.slots[day], nd = 0;
        l.forEach(function (s, k) {
          var li = cards[s].cloneNode(true), isSoup = slots[k] === 's';
          li.removeAttribute('hidden');
          var lab = isSoup ? '湯' : (slots.filter(function (x) { return x === 'd'; }).length > 1 ? '菜 ' + (++nd) : '菜');
          var kd = el('p', 'zd-small wk-kind', lab); li.insertBefore(kd, li.firstChild);
          var b = el('button', 'zd-btn zd-btn--secondary wk-swap', '換一道');
          b.type = 'button'; b.setAttribute('data-day', String(day)); b.setAttribute('data-slot', String(k));
          b.setAttribute('aria-label', '換掉' + data.cfg.days[day] + '的' + index(data)[s].n);
          li.appendChild(b); ul.appendChild(li);
        });
        sec.appendChild(ul);
        if (sc.total !== null) {
          var det = el('div', 'wk-plan'), pid = 'wk-plan-' + day, isOpen = !!opened[day];
          var btn = el('button', 'wk-plan-btn'); btn.type = 'button';
          btn.setAttribute('aria-expanded', isOpen ? 'true' : 'false'); btn.setAttribute('aria-controls', pid); btn.setAttribute('data-day', String(day));
          btn.appendChild(el('span', 'wk-plan-mark', isOpen ? '▾' : '▸')); btn.appendChild(el('span', 'wk-plan-lab', '這一晚怎麼排（流程）')); btn.appendChild(el('span', 'wk-plan-act', isOpen ? '收合' : '展開'));
          var panel = el('div', 'wk-plan-body'); panel.id = pid; panel.hidden = !isOpen;
          var ol = el('ol', 'wk-tl');
          sc.tasks.slice().sort(function (a, b) { return a.start - b.start || a.end - b.end; }).forEach(function (q) {
            var t = lineOf({ item: q.item, kind: q.kind, eq: q.eq, lane: q.lane, start: q.start, end: q.end, total: sc.total, lab: q.lab }), li2 = el('li', 'wk-tl-i');
            li2.appendChild(el('span', 'wk-tl-t', t[0])); li2.appendChild(el('span', 'wk-tl-w', t[1])); li2.appendChild(el('span', 'wk-tl-n', t[2]));
            ol.appendChild(li2);
          });
          panel.appendChild(ol);
          panel.appendChild(el('p', 'zd-small wk-tl-note', '時間是鐘點，以 ' + data.cfg.dinner + ' 開飯計。開飯＝全部上桌。'));
          det.appendChild(btn); det.appendChild(panel);
          sec.appendChild(det);
        }
        list.appendChild(sec);
      });
      var u = shopHash(cur);
      var by2 = index(data), scaled = u.some(function (x) { return by2[x] && by2[x].sv && by2[x].sv !== data.cfg.servings; });
      shop.setAttribute('href', 'shopping.html#d=' + u.join(',') + '&n=' + data.cfg.servings);
      document.getElementById('wk-shopn').textContent = '（' + u.length + ' 道）';
      var sl = document.getElementById('wk-scale'); if (sl) sl.hidden = !scaled;
      save();
    }
    function fresh(msg) {
      var p = plan(data, seedNow());
      if (!p) { say.textContent = '這次排不出符合條件的一週，請再按一次「重排一週」。'; return; }
      cur = p; opened = {}; render(); if (msg) say.textContent = msg;
    }
    function restore() {
      var m = /[#&]w=([^&]*)/.exec(location.hash || ''), p = m ? decode(data, decodeURIComponent(m[1])) : null;
      if (p) { cur = p; render(); return true; }
      return false;
    }
    document.getElementById('wk-reroll').addEventListener('click', function () { fresh('已重新排好一週。'); });
    list.addEventListener('click', function (e) {
      var t = e.target.closest && e.target.closest('.wk-plan-btn');
      if (t) {
        var open = t.getAttribute('aria-expanded') !== 'true', day0 = +t.getAttribute('data-day');
        opened[day0] = open;
        t.setAttribute('aria-expanded', open ? 'true' : 'false');
        t.querySelector('.wk-plan-mark').textContent = open ? '▾' : '▸';
        t.querySelector('.wk-plan-act').textContent = open ? '收合' : '展開';
        document.getElementById(t.getAttribute('aria-controls')).hidden = !open;
        return;
      }
      var b = e.target.closest && e.target.closest('.wk-swap'); if (!b) return;
      var day = +b.getAttribute('data-day'), slot = +b.getAttribute('data-slot');
      var s = swap(data, cur, day, slot, seedNow());
      if (!s) { say.textContent = data.cfg.days[day] + '沒有別的菜可以換了（要符合時間和主料不連續的規則）。'; return; }
      cur.days[day][slot] = s; render();
      var nb = list.querySelector('.wk-swap[data-day="' + day + '"][data-slot="' + slot + '"]'); if (nb) nb.focus();
      say.textContent = data.cfg.days[day] + '換成「' + index(data)[s].n + '」。';
    });
    window.addEventListener('hashchange', function () { restore(); });
    if (!restore()) fresh('');
  }
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
  }

  return { rng: rng, plan: plan, swap: swap, check: check, encode: encode, decode: decode, shopHash: shopHash, fits: fits, schedule: schedule, nightOk: nightOk };
});
