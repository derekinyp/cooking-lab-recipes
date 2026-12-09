/* 買菜清單：把選好的幾道菜合併成一張採買清單。合併與換算的規則在上半（網頁和測試共用），下半是畫面。 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api; else root.ZDShop = api;
})(this, function () {
  // 數量四捨五入：公克、毫升 10 以下抓 0.5、其餘抓 5；一千以上改公斤、公升（抓 0.1）；其他單位 5 以下抓 0.5、5 以上取整數。
  function roundAmt(v, base) {
    if (base === 'g' || base === 'ml') {
      if (v >= 1000) { var big = Math.round(v / 100) / 10; return { n: big, unit: base === 'g' ? '公斤' : '公升', changed: Math.abs(big * 1000 - v) > 0.5 }; }
      var step = v < 10 ? 0.5 : 5, r = Math.round(v / step) * step;
      if (r === 0) r = step;
      return { n: r, unit: null, changed: Math.abs(r - v) > 0.05 };
    }
    var h = v >= 5 ? Math.round(v) : Math.max(0.5, Math.round(v * 2) / 2);
    return { n: h, unit: null, changed: Math.abs(h - v) > 0.01 };
  }
  function numText(n) { return String(Math.round(n * 10) / 10); }

  // 換算人數：每道菜依「想要的人數 ÷ 食譜份量」按比例乘。個、顆、隻、片這類數得出來的單位往上取整數（買不到半個）；
  // 其他單位照原本的進位。沒有份量資料的菜不換算。
  var COUNT = '個顆隻尾根片塊朵罐盒包碗把瓣付';
  function isCount(con) { return !!(con && con.b && con.b !== 'g' && con.b !== 'ml' && COUNT.indexOf(con.w) >= 0); }
  function factorOf(d, n) { return n && d.sv && d.sv !== n ? n / d.sv : 1; }
  function niceNum(x, ceil) {
    var v = ceil ? Math.ceil(x - 1e-9) : (x >= 5 ? Math.round(x) : Math.max(0.5, Math.round(x * 2) / 2));
    return String(Math.round(v * 10) / 10);
  }
  // 「2–3 個」「1.5 大匙」這類文字裡的數字一起換算
  function scaleText(x, f) {
    if (f === 1) return x;
    var ceil = COUNT.split('').some(function (c) { return x.indexOf(c) >= 0; });
    return x.replace(/\d+(?:\.\d+)?/g, function (m) { return niceNum(parseFloat(m) * f, ceil); }).replace(/(\d+(?:\.\d+)?)–\1(?!\d)/g, '$1');
  }

  // 合併：slugs 是選了哪幾道菜；staplesOn 是使用者打勾要買的常備材料（以材料編號 ci 為鍵）。
  function merge(data, slugs, staplesOn, n) {
    staplesOn = staplesOn || {};
    var bySlug = {}; data.dishes.forEach(function (d) { bySlug[d.s] = d; });
    var rows = {}, staples = {}, picked = [], scaledAny = false;
    slugs.forEach(function (s) {
      var d = bySlug[s]; if (!d) return; picked.push(d);
      var fac = factorOf(d, n); if (fac !== 1) scaledAny = true;
      d.l.forEach(function (ln) {
        var fa = fac, ci = ln[0], v = ln[1], f = ln[2], x = ln[3], con = data.con[ci];
        var bucket = con.s ? staples : rows;
        var r = bucket[ci] || (bucket[ci] = { ci: ci, name: con.n, cat: con.c, total: 0, hasV: false, approx: false, extras: [], opt: true, dishes: [], scaled: false });
        if (v !== null && v !== undefined) { r.total += v * fa; r.hasV = true; if (f & 2) r.approx = true; }
        if (fa !== 1) r.scaled = true;
        if (x) r.extras.push(scaleText(x, fa));
        if (!(f & 1)) r.opt = false;
        if (r.dishes.indexOf(d.n) < 0) r.dishes.push(d.n);
      });
    });
    var take = {};
    Object.keys(rows).forEach(function (k) { take[k] = rows[k]; });
    Object.keys(staples).forEach(function (k) { if (staplesOn[k]) take[k] = staples[k]; });
    var groups = data.cats.map(function (c, i) { return { cat: c.n, mode: c.m, items: [] }; });
    Object.keys(take).map(Number).sort(function (a, b) { return a - b; }).forEach(function (ci) {
      var r = take[ci]; r.mode = data.cats[r.cat].m; groups[r.cat].items.push(r);
    });
    return {
      scaled: scaledAny, n: n || 0,
      dishes: picked,
      groups: groups.filter(function (g) { return g.items.length; }),
      staples: Object.keys(staples).map(Number).sort(function (a, b) { return a - b; }).map(function (ci) { return staples[ci]; })
    };
  }

  // 一行材料右邊的數量文字
  function amountText(data, r) {
    if (r.mode === 1) return '';
    var con = data.con[r.ci], parts = [];
    if (r.hasV && r.total > 0) {
      var q, unit;
      if (r.scaled && isCount(con)) { q = { n: Math.max(1, Math.ceil(r.total - 1e-9)), unit: null, changed: false }; unit = con.w; }
      else { q = roundAmt(r.total, con.b); unit = q.unit || con.w; }
      parts.push(((r.approx || q.changed) ? '約 ' : '') + numText(q.n) + ' ' + unit);
    }
    r.extras.forEach(function (x) { parts.push(x); });
    var t = parts.join(' ＋ ');
    return t || '適量';
  }

  function toText(data, res, skip) {
    skip = skip || {};
    var lines = ['買菜清單（' + res.dishes.length + ' 道菜）：' + res.dishes.map(function (d) { return d.n; }).join('、')];
    if (res.scaled && res.n) lines.push('已換算成 ' + res.n + ' 人份');
    res.groups.forEach(function (g) {
      lines.push('', '【' + g.cat + '】');
      g.items.forEach(function (r) { if (skip[r.ci]) return; var a = amountText(data, r); lines.push('□ ' + r.name + (r.opt ? '（可省）' : '') + (a ? '　' + a : '')); });
    });
    return lines.join('\n');
  }

  return { roundAmt: roundAmt, scaleText: scaleText, factorOf: factorOf, merge: merge, amountText: amountText, toText: toText };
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
        span.appendChild(el('span', 'sl-for', '用在：' + r.dishes.join('、')));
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
