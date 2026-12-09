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
  function usesWok(d) { return d.g.some(function (x) { return x[0] === 0; }); }

  // ───────── 一晚的流程（備料、爐子、電鍋怎麼排）─────────
  // 每一項：備料 p 分鐘（只用手），再依序做幾段（鍋具編號 0 炒鍋 1 平底鍋 2 湯鍋 3 電鍋、分鐘）。
  function chainOf(data, d) {
    var c = data.cfg, ch = [];
    if (d.p > 0) ch.push({ eq: -1, m: d.p, cook: true, burner: false, kind: 'prep' });
    d.g.forEach(function (x) { ch.push({ eq: x[0], m: x[1], cook: c.attended.indexOf(x[0]) >= 0, burner: x[0] !== 3, kind: 'heat' }); });
    return ch;
  }
  function overlap(a0, a1, b0, b1) { return a0 < b1 && b0 < a1; }
  function startFor(data, placed, t, ready) {
    for (var s = ready; s < ready + 400; s++) {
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
    return -1;
  }
  function permutations(a) {
    if (a.length <= 1) return [a.slice()];
    var out = [];
    a.forEach(function (x, i) {
      permutations(a.slice(0, i).concat(a.slice(i + 1))).forEach(function (r) { out.push([x].concat(r)); });
    });
    return out;
  }
  // 排一晚：回傳 {total, tasks:[{item, kind, eq, start, end, lane}]}；排不出來 total 是 null
  function schedule(data, slugs) {
    var by = index(data), items = slugs.map(function (s) { return { id: s, chain: chainOf(data, by[s]) }; });
    if (data.cfg.rice === 'cooker') items.push({ id: 'rice', chain: [{ eq: 3, m: data.cfg.riceMin, cook: false, burner: false, kind: 'heat' }] });
    var best = null;
    permutations(items).forEach(function (order) {
      var placed = [], fail = false;
      order.forEach(function (it) {
        var ready = 0;
        it.chain.forEach(function (t) {
          if (fail) return;
          var s = startFor(data, placed, t, ready);
          if (s < 0) { fail = true; return; }
          placed.push({ item: it.id, kind: t.kind, eq: t.eq, start: s, end: s + t.m, cook: t.cook, burner: t.burner });
          ready = s + t.m;
        });
      });
      if (fail) return;
      var total = 0; placed.forEach(function (q) { if (q.end > total) total = q.end; });
      if (!best || total < best.total) best = { total: total, tasks: placed };
    });
    if (!best) return { total: null, tasks: [] };
    var lanes = [];                                   // 爐子編號：兩口爐各自排不重疊
    best.tasks.filter(function (q) { return q.burner; }).sort(function (a, b) { return a.start - b.start || a.end - b.end; }).forEach(function (q) {
      for (var k = 0; k < data.cfg.burners; k++) { if (!lanes[k] || lanes[k] <= q.start) { lanes[k] = q.end; q.lane = k + 1; break; } }
    });
    best.tasks.sort(function (a, b) { return a.start - b.start || a.end - b.end; });
    return best;
  }
  // 一晚能不能排：回傳 {ok, why, total}。why 是固定代碼，測試用。
  function nightOk(data, day, slugs) {
    if (isWeekend(data, day)) return { ok: true, why: '', total: null };
    var by = index(data), ds = slugs.map(function (s) { return by[s]; });
    if (ds.some(function (d) { return !d; })) return { ok: false, why: 'unknown', total: null };
    if (data.cfg.oneWok && ds.filter(usesWok).length > 1) return { ok: false, why: 'two_wok', total: null };
    var sc = schedule(data, slugs);
    if (sc.total === null) return { ok: false, why: 'no_schedule', total: null };
    if (sc.total > data.cfg.nightMax) return { ok: false, why: 'too_long', total: sc.total };
    return { ok: true, why: '', total: sc.total };
  }

  // 這道菜放進 (day) 這天的 (slot)，會不會違反單項的硬規則？other 是 {day: [slug...]}（目前已排的），ignore 是要先拿掉的 slug。
  function fits(data, d, day, kind, other, ignore) {
    var by = index(data);
    if (d.k !== kind || d.t > maxMin(data, day)) return false;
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
    if (isWeekend(data, day)) { if (c.preferLong && d.t > c.wdMax) w *= c.longBoost; }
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
    var slots = data.cfg.slots[day], tries = isWeekend(data, day) ? 1 : 120;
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
        if (d.t > maxMin(data, day)) bad.push('時間超過：' + s + ' 第 ' + (day + 1) + ' 天');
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
    var cur = null;
    app.hidden = false;
    function seedNow() { return Math.floor(Math.random() * 4294967295) + 1; }
    function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; }
    function save() { try { history.replaceState(null, '', location.pathname + location.search + '#w=' + encode(cur)); } catch (e) { } }
    function lineOf(q) {
      var by = index(data), who = q.item === 'rice' ? '煮飯' : by[q.item].n, eqn = data.cfg.eq;
      var when = q.start + '–' + q.end + ' 分';
      if (q.kind === 'prep') return [when, '備料', who];
      if (q.eq === 3) return [when, '電鍋', who];
      return [when, '爐 ' + q.lane + '・' + eqn[q.eq], who];
    }
    function render() {
      list.textContent = '';
      cur.days.forEach(function (l, day) {
        var sec = el('li', 'wk-day'), h = el('h2', 'h2 wk-dayh', data.cfg.days[day]);
        var wkend = isWeekend(data, day), night = wkend ? null : nightOk(data, day, l);
        var tip = wkend ? '週末，可以慢慢做' : '平日，預估 ' + night.total + ' 分鐘做完（每一樣 ' + data.cfg.wdMax + ' 分鐘內）';
        sec.setAttribute('data-day', String(day));
        if (night) sec.setAttribute('data-total', String(night.total));
        sec.appendChild(h); sec.appendChild(el('p', 'zd-small wk-daytip', tip));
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
        if (night) {
          var det = el('details', 'wk-plan'), sm = el('summary', 'wk-plan-s', '這一晚怎麼排（流程）');
          det.appendChild(sm);
          var ol = el('ol', 'wk-tl');
          schedule(data, l).tasks.forEach(function (q) {
            var t = lineOf(q), li2 = el('li', 'wk-tl-i');
            li2.appendChild(el('span', 'wk-tl-t', t[0])); li2.appendChild(el('span', 'wk-tl-w', t[1])); li2.appendChild(el('span', 'wk-tl-n', t[2]));
            ol.appendChild(li2);
          });
          det.appendChild(ol); sec.appendChild(det);
        }
        list.appendChild(sec);
      });
      var u = shopHash(cur);
      shop.setAttribute('href', 'shopping.html#d=' + u.join(','));
      document.getElementById('wk-shopn').textContent = '（' + u.length + ' 道）';
      save();
    }
    function fresh(msg) {
      var p = plan(data, seedNow());
      if (!p) { say.textContent = '這次排不出符合條件的一週，請再按一次「重排一週」。'; return; }
      cur = p; render(); if (msg) say.textContent = msg;
    }
    function restore() {
      var m = /[#&]w=([^&]*)/.exec(location.hash || ''), p = m ? decode(data, decodeURIComponent(m[1])) : null;
      if (p) { cur = p; render(); return true; }
      return false;
    }
    document.getElementById('wk-reroll').addEventListener('click', function () { fresh('已重新排好一週。'); });
    list.addEventListener('click', function (e) {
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
