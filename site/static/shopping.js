/* 買菜清單：把選好的幾道菜合併成一張採買清單。合併與換算的規則在上半（網頁和測試共用），下半是畫面。 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api; else root.ZDShop = api;
})(this, function () {
  // 清單上的數字一律不帶小數點。公克、毫升：10 以下取整數、其餘抓 5；一千以上寫成「3 公斤 500 公克」（抓 100 公克）。
  // 數得出來的單位（顆、片、根…）：5 以下往上取整數、5 以上四捨五入；不到 1 就寫 1。其他單位取整數，最少 1。
  var COUNT = '個顆隻尾根片塊朵罐盒包碗把瓣付條枝棵粒';
  function isCountWord(w) { return !!w && w.length === 1 && COUNT.indexOf(w) >= 0; }
  function amt(v, base, word) {
    if (base === 'g' || base === 'ml') {
      var kw = base === 'g' ? ['公斤', '公克'] : ['公升', '毫升'];
      if (v >= 1000) {
        var r = Math.round(v / 100) * 100, k = Math.floor(r / 1000), rem = r - k * 1000;
        return { txt: k + ' ' + kw[0] + (rem ? ' ' + rem + ' ' + kw[1] : ''), changed: Math.abs(r - v) > 0.5 };
      }
      var n = v < 10 ? Math.max(1, Math.round(v)) : Math.round(v / 5) * 5;
      return { txt: n + ' ' + word, changed: Math.abs(n - v) > 0.05 };
    }
    if (v < 1) return { txt: '1 ' + word, changed: false, exact: true };   // 不到 1 就寫 1，不加「約」
    var m = isCountWord(word) ? (v < 5 ? Math.ceil(v - 1e-9) : Math.round(v)) : Math.max(1, Math.round(v));
    return { txt: m + ' ' + word, changed: Math.abs(m - v) > 0.01 };
  }
  // 食譜原文裡的數字（也可能是 1/4、1 1/2 這樣的分數）：換算人數時一起換算；不用小數
  var FRAC = [[0, ''], [1 / 8, '1/8'], [1 / 4, '1/4'], [1 / 3, '1/3'], [3 / 8, '3/8'], [1 / 2, '1/2'], [5 / 8, '5/8'], [2 / 3, '2/3'], [3 / 4, '3/4'], [7 / 8, '7/8'], [1, '']];
  function fracFmt(x, ceil) {
    if (ceil) return String(Math.max(1, Math.ceil(x - 1e-9)));
    if (x >= 5) return String(Math.round(x));
    var w = Math.floor(x + 1e-9), f = x - w, best = FRAC[0];
    FRAC.forEach(function (t) { if (Math.abs(t[0] - f) < Math.abs(best[0] - f)) best = t; });
    var lab = best[1];
    if (best[0] === 1) { w += 1; lab = ''; }
    if (w === 0 && !lab) lab = '1/4';
    return w && lab ? w + ' ' + lab : (w ? String(w) : lab);
  }
  var NUMRE = /(\d+) (\d+)\/(\d+)|(\d+)\/(\d+)|\d+(?:\.\d+)?/g;
  function numOf(m, w1, n1, d1, n2, d2) { return w1 ? +w1 + n1 / d1 : (n2 ? n2 / d2 : parseFloat(m)); }

  // 換算人數：每道菜依「想要的人數 ÷ 食譜份量」按比例乘。個、顆、隻、片這類數得出來的單位往上取整數（買不到半個）；
  // 其他單位照原本的進位。沒有份量資料的菜不換算。
  function isCount(con) { return !!(con && con.b && con.b !== 'g' && con.b !== 'ml' && COUNT.indexOf(con.w) >= 0); }
  function factorOf(d, n) { return n && d.sv && d.sv !== n ? n / d.sv : 1; }
  // 「2–3 個」「1 1/2 大匙」這類文字裡的數字一起換算
  function scaleText(x, f) {
    if (f === 1) return x;
    var ceil = COUNT.split('').some(function (c) { return x.indexOf(c) >= 0; });
    return x.replace(NUMRE, function (m, w1, n1, d1, n2, d2) { return fracFmt(numOf(m, w1, n1, d1, n2, d2) * f, ceil); })
            .replace(/(\d+(?: \d+\/\d+)?|\d+\/\d+)–\1(?![\d/])/g, '$1');
  }

  // 材料一律用穩定的食材代號（ing/xxx）當鍵；data.con 是依分區、名稱排好的清單，只拿來查名稱與排順序。
  function conIndex(data) {
    if (!data.__ck || data.__ck.src !== data.con) {
      var m = {}, p = {};
      (data.con || []).forEach(function (c, i) { m[c.k] = c; p[c.k] = i; });
      Object.defineProperty(data, '__ck', { value: { src: data.con, m: m, p: p }, enumerable: false, configurable: true, writable: true });
    }
    return data.__ck;
  }
  function conOf(data, k) { return conIndex(data).m[k]; }
  function byConOrder(data) { var p = conIndex(data).p; return function (a, b) { return (p[a] === undefined ? 1e9 : p[a]) - (p[b] === undefined ? 1e9 : p[b]) || (a < b ? -1 : a > b ? 1 : 0); }; }

  // 合併：slugs 是選了哪幾道菜；staplesOn 是使用者打勾要買的常備材料（以食材代號 ci＝ing/xxx 為鍵）。
  function merge(data, slugs, staplesOn, n) {
    staplesOn = staplesOn || {};
    var bySlug = {}; data.dishes.forEach(function (d) { bySlug[d.s] = d; });
    var rows = {}, staples = {}, picked = [], scaledAny = false;
    slugs.forEach(function (s) {
      var d = bySlug[s]; if (!d) return; picked.push(d);
      var fac = factorOf(d, n); if (fac !== 1) scaledAny = true;
      d.l.forEach(function (ln) {
        var fa = fac, ci = ln[0], v = ln[1], f = ln[2], x = ln[3], con = conOf(data, ci);
        var bucket = con.s ? staples : rows;
        var r = bucket[ci] || (bucket[ci] = { ci: ci, name: con.n, cat: con.c, total: 0, hasV: false, approx: false, extras: [], opt: true, dishes: [], scaled: false });
        if (v !== null && v !== undefined) {
          r.total += v * fa; r.hasV = true; if (f & 2) r.approx = true;
          // 數得出來的單位（隻、片、把…）：另外加總數量；只要有一行不是同一個數量字，就只寫重量
          if (ln.length > 8 && ln[7] !== null && ln[8]) { if (r.cw === undefined || r.cw === ln[8]) { r.cw = ln[8]; r.cn = (r.cn || 0) + ln[7] * fa; } else r.cmix = true; }
          else r.cmix = true;
          // 食譜直接寫公克／公斤的行：另外加總公克數；只要有一行不是直接寫公克，就不直接寫公克
          if (ln.length > 9 && ln[9] !== null) r.gd = (r.gd || 0) + ln[9] * fa; else r.gmix = true;
        }
        if (fa !== 1) r.scaled = true;
        if (n) r.ppl = true;
        if (x) r.extras.push(scaleText(x, fa));
        if (!(f & 1)) r.opt = false;
        if (r.dishes.indexOf(d.n) < 0) r.dishes.push(d.n);
      });
    });
    foldGroups(data, slugs, bySlug, rows, staples, staplesOn, n);
    var take = {};
    Object.keys(rows).forEach(function (k) { take[k] = rows[k]; });
    Object.keys(staples).forEach(function (k) { if (staplesOn[k]) take[k] = staples[k]; });
    var groups = data.cats.map(function (c, i) { return { cat: c.n, mode: c.m, items: [] }; });
    Object.keys(take).sort(byConOrder(data)).forEach(function (ci) {
      var r = take[ci]; r.mode = data.cats[r.cat].m; groups[r.cat].items.push(r);
    });
    return {
      scaled: scaledAny, n: n || 0,
      dishes: picked,
      groups: groups.filter(function (g) { return g.items.length; }),
      staples: Object.keys(staples).sort(byConOrder(data)).map(function (ci) { return staples[ci]; })
    };
  }

  // 形態合併（vocab/shopping_merge.yaml）：同一樣要買的東西、不同形態（檸檬汁、檸檬皮、檸檬片）合成一行，
  // 名稱用要買的東西，數量換成購買單位；同一道菜裡同時用到幾種形態時，依 within（max／sum）算，不同道菜再相加。
  // 合併行底下的小字：每道菜用的形態與份量（照食譜寫的數字與單位，換算人數時按比例乘）。
  function groupOf(data) {
    var m = {};
    (data.merge || []).forEach(function (g) { g.m.forEach(function (ci) { m[ci] = g; }); });
    return m;
  }
  function foldGroups(data, slugs, bySlug, rows, staples, staplesOn, n) {
    (data.merge || []).forEach(function (g) {
      var present = g.m.filter(function (ci) { return rows[ci] || staples[ci]; });
      if (!present.length) return;
      var stapleGroup = present.some(function (ci) { return staples[ci]; });
      var parent = g.p, bucket = stapleGroup ? staples : rows;
      var r = { ci: parent, name: g.n, cat: conOf(data, parent).c, total: 0, hasV: false, approx: false, extras: [], opt: true, dishes: [], scaled: false,
                grp: g, uses: [], unknown: false };
      present.forEach(function (ci) {
        [rows, staples].forEach(function (b) {
          var o = b[ci]; if (!o) return;
          if (!o.opt) r.opt = false;
          o.extras.forEach(function (x) { if (r.extras.indexOf(x) < 0) r.extras.push(x); });
          delete b[ci];
        });
      });
      var total = 0, hasNum = false, conv4 = false, gcn = 0, gcw, gmix = false;
      slugs.forEach(function (s) {
        var d = bySlug[s]; if (!d) return;
        var fac = factorOf(d, n), byForm = {}, forms = [], dishHas = false, dishNum = false;
        d.l.forEach(function (ln) {
          if (g.m.indexOf(ln[0]) < 0 || ln[4] === null || ln[4] === undefined) return;
          dishHas = true;
          var form = ln[4], buy = ln[5], nt = ln.length > 6 ? ln[6] : null;
          if (buy !== null && buy !== undefined) { byForm[form] = (byForm[form] || 0) + buy * fac; dishNum = true; if (ln[2] & 4) conv4 = true; }
          if (ln[1] !== null && ln[1] !== undefined) {   // 食譜寫的數量（片、根…）：全部同一個數量字時，直接加總數量
            if (ln.length > 8 && ln[7] !== null && ln[8]) { if (gcw === undefined || gcw === ln[8]) { gcw = ln[8]; gcn += ln[7] * fac; } else gmix = true; } else gmix = true;
          }
          var txt = form + (nt ? ' ' + scaleText(nt, fac) : '');
          if (forms.indexOf(txt) < 0) forms.push(txt);
        });
        if (!dishHas) return;
        if (r.dishes.indexOf(d.n) < 0) r.dishes.push(d.n);
        r.uses.push({ dish: d.n, forms: forms });
        if (fac !== 1) r.scaled = true;
        if (n) r.ppl = true;
        var vals = Object.keys(byForm).map(function (k) { return byForm[k]; });
        if (vals.length) {
          var dv = g.within === 'max' ? Math.max.apply(null, vals) : vals.reduce(function (a, b) { return a + b; }, 0);
          total += dv; hasNum = true;
        }
      });
      if (!gmix && gcw) { r.cn = gcn; r.cw = gcw; }
      if (hasNum) { r.total = Math.round(total * 1e4) / 1e4; r.hasV = true; r.approx = Math.abs(total - Math.round(total)) > 1e-6 || conv4; }
      bucket[parent] = r;
    });
  }

  // 小量：換算人數後未滿 5 公克（以毫升計的香草：未滿 5 毫升）的香草、香料 → 「少許」；葉菜類香草 → 「1 小把」
  function smallText(data, r, amount, base) {
    var sm = data.small; if (!sm) return '';
    var lim = base === 'ml' ? sm.ml : sm.g;
    if (!(amount > 0 && lim && amount < lim)) return '';
    if (sm.handful.indexOf(r.ci) >= 0) return sm.hand;
    if (sm.pinch.indexOf(r.ci) >= 0) return sm.few;
    return '';
  }

  // 基準是毫升、又不是液體的食材（粉類、醬料、香草）：不顯示毫升。不到 15 毫升用小匙、其餘用大匙；
  // 量大（60 毫升以上）的粉類、醬料有密度就改公克，沒有密度超過 240 毫升改杯；新鮮香草一律只用匙。
  function spoonAmt(con, ml) {
    var d = con.du;
    if (!d.h && d.d && ml >= 60) return { txt: amt(ml * d.d, 'g', '公克').txt, changed: true };
    if (ml < 15) return amt(ml / 5, 'tsp', '小匙');
    if (!d.h && !d.d && ml >= 240) return amt(ml / 240, 'cup', '杯');
    return amt(ml / 15, 'tbsp', '大匙');
  }

  // 一行材料右邊的數量文字
  function amountText(data, r) {
    if (r.mode === 1) return '';
    var con = conOf(data, r.ci), parts = [];
    if (r.grp) {
      var g = r.grp;
      if (r.hasV && r.total > 0) {
        var st = g.u === 'g' ? (r.extras.length ? '' : smallText(data, r, r.total, 'g')) : '';
        if (st) parts.push(st);
        else if (COUNT.indexOf(g.w) >= 0 && g.u !== 'g') {
          var c = Math.max(1, Math.ceil(r.total - 1e-6));
          parts.push((Math.abs(c - r.total) > 1e-6 && r.total >= 1 ? '約 ' : '') + c + ' ' + g.w);
        } else if (g.u === 'g' && r.cw !== undefined && r.cn > 0) {     // 食譜寫的都是同一種數得出來的單位（例如薑片 3 片）：直接寫數量
          var cq = amt(r.cn, 'count', r.cw);
          parts.push((cq.changed ? '約 ' : '') + cq.txt);
        } else {
          var q2 = amt(r.total, g.u, g.w);
          parts.push(((!q2.exact && (r.approx || q2.changed)) ? '約 ' : '') + q2.txt);
        }
      }
      r.extras.forEach(function (x) { parts.push(x); });
      var tg = parts.join(' ＋ ');
      return tg || '適量';
    }
    if (r.hasV && r.total > 0) {
      var smt = (con.b === 'g' || con.b === 'ml') ? (r.extras.length ? '' : smallText(data, r, r.total, con.b)) : '';
      if (smt) { parts.push(smt); r.extras.forEach(function (x) { parts.push(x); }); return parts.join(' ＋ '); }
      var q;
      if (r.scaled && isCount(con)) { q = { txt: Math.max(1, Math.ceil(r.total - 1e-9)) + ' ' + con.w, changed: false, exact: r.total < 1 }; }
      else if (con.b === 'ml' && !(con.du && con.du.h) && r.gd !== undefined && !r.gmix) { q = amt(r.gd, 'g', '公克'); q = { txt: q.txt, changed: false, exact: true }; }   // 食譜直接寫公克：照寫，不加「約」
      else if (con.du && con.b === 'ml') { q = spoonAmt(con, r.total); }
      else if (con.b === 'g' && r.cw !== undefined && !r.cmix && r.cn > 0) {     // 數得出來的東西：4 隻（約 120 公克）
        var cq2 = amt(r.cn, 'count', r.cw);
        parts.push((cq2.changed ? '約 ' : '') + cq2.txt + '（約 ' + amt(r.total, 'g', con.w).txt + '）');
        q = null;
      }
      else { q = amt(r.total, con.b, con.w); }
      if (q) parts.push(((!q.exact && (r.approx || q.changed)) ? '約 ' : '') + q.txt);
    }
    r.extras.forEach(function (x) { parts.push(x); });
    var t = parts.join(' ＋ ');
    return t || '適量';
  }

  // 合併行底下的小字：「希臘檸檬雞湯：檸檬汁 24 公克、檸檬皮 10 公克、檸檬片 1 片；…」
  function usesText(r) {
    if (!r.grp || !r.uses || !r.uses.length) return '';
    var plain = r.uses.every(function (u) { return u.forms.every(function (f) { return f.split(' ')[0] === r.name; }); });
    if (plain) return '';   // 每道菜都只寫要買的東西本身（例如「雞蛋 2 顆」），沒有另外的形態，不重複列
    return r.uses.map(function (u) { return u.dish + '：' + u.forms.join('、'); }).join('；');
  }

  function toText(data, res, skip) {
    skip = skip || {};
    var lines = ['買菜清單（' + res.dishes.length + ' 道菜）：' + res.dishes.map(function (d) { return d.n; }).join('、')];
    if (res.scaled && res.n) lines.push('已換算成 ' + res.n + ' 人份');
    res.groups.forEach(function (g) {
      lines.push('', '【' + g.cat + '】');
      g.items.forEach(function (r) { if (skip[r.ci]) return; var a = amountText(data, r); lines.push('□ ' + r.name + (r.opt ? '（可省）' : '') + (a ? '　' + a : ''));
        var u = usesText(r); if (u) lines.push('　・' + u); });
    });
    return lines.join('\n');
  }

  return { conOf: conOf, amt: amt, scaleText: scaleText, factorOf: factorOf, merge: merge, amountText: amountText, toText: toText, usesText: usesText };
});

(function () {
  if (typeof document === 'undefined') return;
  var app = document.getElementById('sl-app'), blob = document.getElementById('shop-data');
  if (!app || !blob || !window.ZDShop) return;
  var data = JSON.parse(blob.textContent), Z = window.ZDShop;
  var bySlug = {};
  data.dishes.forEach(function (d) { bySlug[d.s] = d; });
  var sel = [], staplesOn = {}, bought = {}, people = 0;
  var $ = function (id) { return document.getElementById(id); };
  var chips = $('sl-chips'), status = $('sl-status'), grid = document.getElementById('dish-grid');
  app.hidden = false;

  function say(t) { status.textContent = t; }
  function save() {
    var h = sel.length ? '#d=' + sel.join(',') + (people ? '&n=' + people : '') : '';
    try { history.replaceState(null, '', location.pathname + location.search + h); } catch (e) { }
  }
  function loadHash() {
    var pn = /[#&]n=(\d+)/.exec(location.hash || '');
    people = pn && +pn[1] >= 1 && +pn[1] <= 12 ? +pn[1] : 0;
    var m = /[#&]d=([^&]*)/.exec(location.hash || '');
    if (!m) return;
    m[1].split(',').forEach(function (s) { if (bySlug[s] && sel.indexOf(s) < 0) sel.push(s); });
  }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; }

  function renderChips() {
    chips.textContent = '';
    sel.forEach(function (s) {
      var li = el('li', 'sl-chip'), d = bySlug[s];
      li.appendChild(el('span', 'sl-chip-n', d.n));
      var b = el('button', 'sl-rm', '移除'); b.type = 'button'; b.dataset.s = s; b.setAttribute('aria-label', '移除 ' + d.n);
      li.appendChild(b); chips.appendChild(li);
    });
    $('sl-seln').textContent = sel.length ? '（' + sel.length + ' 道）' : '';
    $('sl-selempty').hidden = sel.length > 0;
    $('sl-clear').hidden = sel.length === 0;
  }

  function renderList() {
    var box = $('sl-listbox'), list = $('sl-list');
    list.textContent = '';
    if (!sel.length) { box.hidden = true; return; }
    box.hidden = false;
    var res = Z.merge(data, sel, staplesOn, people), n = 0;
    var sc = $('sl-scale'); if (sc) { sc.hidden = !res.scaled; sc.textContent = '已換算成 ' + people + ' 人份'; }
    res.groups.forEach(function (g) {
      var wrap = el('div', 'shop-g'); wrap.appendChild(el('h3', 'ing-h', g.cat));
      var ul = el('ul', 'shop-list');
      g.items.forEach(function (r) {
        n++;
        var li = el('li', 'sl-row'), label = el('label'), cb = document.createElement('input');
        cb.type = 'checkbox'; cb.dataset.ci = r.ci; cb.checked = !!bought[r.ci];
        cb.addEventListener('change', function () { bought[r.ci] = cb.checked; });
        var span = el('span', 'sl-name'); span.appendChild(el('span', 'sl-nm', r.name + (r.opt ? '（可省）' : '')));
        var ut = Z.usesText(r);
        if (ut) span.appendChild(el('span', 'sl-uses', ut));   // 小字已列出每道菜，不再重複「用在：…」
        else span.appendChild(el('span', 'sl-for', '用在：' + r.dishes.join('、')));
        label.appendChild(cb); label.appendChild(span); li.appendChild(label);
        var a = Z.amountText(data, r); if (a) li.appendChild(el('span', 'ing-qty sl-amt', a));
        ul.appendChild(li);
      });
      wrap.appendChild(ul); list.appendChild(wrap);
    });
    $('sl-listn').textContent = '（' + n + ' 種）';
    var sb = $('sl-stapbox'), sl = $('sl-staplist'); sl.textContent = '';
    sb.hidden = res.staples.length === 0;
    $('sl-stapn').textContent = res.staples.length ? '（' + res.staples.length + ' 樣）' : '';
    res.staples.forEach(function (r) {
      var li = el('li', 'sl-row'), label = el('label'), cb = document.createElement('input');
      cb.type = 'checkbox'; cb.className = 'sl-stap'; cb.dataset.ci = r.ci; cb.checked = !!staplesOn[r.ci];
      cb.addEventListener('change', function () { if (cb.checked) staplesOn[r.ci] = true; else delete staplesOn[r.ci]; renderList(); });
      var span = el('span', 'sl-name'); span.appendChild(el('span', 'sl-nm', r.name));
      span.appendChild(el('span', 'sl-for', '用在：' + r.dishes.join('、')));
      label.appendChild(cb); label.appendChild(span); li.appendChild(label); sl.appendChild(li);
    });
  }
  function restoreFocus(ci) { var e = document.querySelector('.sl-stap[data-ci="' + ci + '"]'); if (e) e.focus(); }

  // 卡片上的「加入／已加入」：和「已選的菜」標籤、清單同一份 sel
  function renderCards() {
    if (!grid) return;
    [].slice.call(grid.querySelectorAll('.sl-pick')).forEach(function (b) {
      var on = sel.indexOf(b.dataset.s) >= 0, card = b.closest('li');
      b.textContent = on ? '已加入' : '加入';
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.setAttribute('aria-label', (on ? '已加入，再按一下移除 ' : '加入 ') + bySlug[b.dataset.s].n);
      b.classList.toggle('zd-btn--primary', !on); b.classList.toggle('zd-btn--secondary', on);
      if (card) card.classList.toggle('sl-on', on);
    });
  }
  // 手機浮動「看清單（N 道）」：在卡片區、且清單不在畫面裡時才出現
  var fab = $('sl-fab');
  function renderFab() {
    if (!fab) return;
    var n = sel.length, cards = grid ? grid.getBoundingClientRect() : null, list = $('sl-selbox').getBoundingClientRect(), vh = window.innerHeight, fb = fab.getBoundingClientRect().height || 52;
    var inCards = cards && cards.top < vh && cards.bottom > fb + 40;
    var listVisible = list.top < vh - fb - 24;
    fab.hidden = !(n > 0 && inCards && !listVisible);
    fab.textContent = '看清單（' + n + ' 道）';
  }

  function renderAll() { renderChips(); renderList(); renderCards(); renderFab(); save(); }
  function toggle(s) { if (sel.indexOf(s) >= 0) { remove(s); return; } add(s); }
  function add(s) { if (sel.indexOf(s) >= 0) return; sel.push(s); say('已加入 ' + bySlug[s].n + '，共 ' + sel.length + ' 道。'); renderAll(); }
  function remove(s) { var k = sel.indexOf(s); if (k < 0) return; sel.splice(k, 1); say('已移除 ' + bySlug[s].n + '，剩 ' + sel.length + ' 道。'); renderAll(); }

  chips.addEventListener('click', function (e) { var b = e.target.closest('.sl-rm'); if (b) remove(b.dataset.s); });
  if (grid) grid.addEventListener('click', function (e) { var b = e.target.closest('.sl-pick'); if (b) toggle(b.dataset.s); });
  if (fab) fab.addEventListener('click', function () {
    var t = $('sl-selbox'); t.scrollIntoView({ behavior: 'smooth', block: 'start' });
    var h = $('sl-sel-h'); if (h) { h.setAttribute('tabindex', '-1'); setTimeout(function () { h.focus({ preventScroll: true }); }, 400); }
  });
  window.addEventListener('scroll', renderFab, { passive: true });
  window.addEventListener('resize', renderFab);
  $('sl-clear').addEventListener('click', function () { sel = []; say('已全部清空。'); renderAll(); });
  $('sl-staplist').addEventListener('change', function (e) { var t = e.target; if (t && t.dataset && t.dataset.ci) restoreFocus(t.dataset.ci); });
  $('sl-copy').addEventListener('click', function () {
    var msg = $('sl-copymsg'), t = Z.toText(data, Z.merge(data, sel, staplesOn, people), bought);
    var done = function () { msg.textContent = '已複製，可以貼到備忘錄或傳給家人。'; };
    var fail = function () { msg.textContent = '這個瀏覽器不能自動複製，請長按選取。'; };
    if (navigator.clipboard) navigator.clipboard.writeText(t).then(done, fail); else fail();
  });
  window.addEventListener('hashchange', function () { sel = []; people = 0; loadHash(); renderAll(); });
  loadHash(); renderAll();
})();
