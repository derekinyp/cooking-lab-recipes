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

  // 合併：slugs 是選了哪幾道菜；staplesOn 是使用者打勾要買的常備材料（以材料編號 ci 為鍵）。
  function merge(data, slugs, staplesOn) {
    staplesOn = staplesOn || {};
    var bySlug = {}; data.dishes.forEach(function (d) { bySlug[d.s] = d; });
    var rows = {}, staples = {}, picked = [];
    slugs.forEach(function (s) {
      var d = bySlug[s]; if (!d) return; picked.push(d);
      d.l.forEach(function (ln) {
        var ci = ln[0], v = ln[1], f = ln[2], x = ln[3], con = data.con[ci];
        var bucket = con.s ? staples : rows;
        var r = bucket[ci] || (bucket[ci] = { ci: ci, name: con.n, cat: con.c, total: 0, hasV: false, approx: false, extras: [], opt: true, dishes: [] });
        if (v !== null && v !== undefined) { r.total += v; r.hasV = true; if (f & 2) r.approx = true; }
        if (x) r.extras.push(x);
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
      var q = roundAmt(r.total, con.b), unit = q.unit || con.w;
      parts.push(((r.approx || q.changed) ? '約 ' : '') + numText(q.n) + ' ' + unit);
    }
    r.extras.forEach(function (x) { parts.push(x); });
    var t = parts.join(' ＋ ');
    return t || '適量';
  }

  function toText(data, res, skip) {
    skip = skip || {};
    var lines = ['買菜清單（' + res.dishes.length + ' 道菜）：' + res.dishes.map(function (d) { return d.n; }).join('、')];
    res.groups.forEach(function (g) {
      lines.push('', '【' + g.cat + '】');
      g.items.forEach(function (r) { if (skip[r.ci]) return; var a = amountText(data, r); lines.push('□ ' + r.name + (r.opt ? '（可省）' : '') + (a ? '　' + a : '')); });
    });
    return lines.join('\n');
  }

  return { roundAmt: roundAmt, merge: merge, amountText: amountText, toText: toText };
});

(function () {
  if (typeof document === 'undefined') return;
  var app = document.getElementById('sl-app'), blob = document.getElementById('shop-data');
  if (!app || !blob || !window.ZDShop || !window.Fuse || !window.ZDFind) return;
  var data = JSON.parse(blob.textContent), Z = window.ZDShop;
  var recs = data.dishes.map(function (d) { return d.q; }), bySlug = {};
  data.dishes.forEach(function (d) { bySlug[d.s] = d; });
  var finder = ZDFind.create(Fuse, recs, null), pyState = 0;
  var sel = [], staplesOn = {}, bought = {};
  var $ = function (id) { return document.getElementById(id); };
  var q = $('sl-q'), qclear = $('sl-qclear'), results = $('sl-results'), chips = $('sl-chips'), status = $('sl-status');
  app.hidden = false;

  function say(t) { status.textContent = t; }
  function save() {
    var h = sel.length ? '#d=' + sel.join(',') : '';
    try { history.replaceState(null, '', location.pathname + location.search + h); } catch (e) { }
  }
  function loadHash() {
    var m = /[#&]d=([^&]*)/.exec(location.hash || '');
    if (!m) return;
    m[1].split(',').forEach(function (s) { if (bySlug[s] && sel.indexOf(s) < 0) sel.push(s); });
  }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; }

  function renderResults() {
    results.textContent = '';
    var term = q.value.trim(); qclear.hidden = !term;
    if (!term) return;
    if (!pyState && /[a-z]/i.test(term)) loadPy();
    var hits = finder.search(term) || [];
    if (!hits.length) { var li = el('li', 'sl-none', '找不到相符的菜，試試少打幾個字。'); results.appendChild(li); return; }
    hits.slice(0, 12).forEach(function (h) {
      var d = bySlug[h.slug], on = sel.indexOf(h.slug) >= 0, li = el('li', 'sl-res');
      var t = el('span', 'sl-res-t'); t.appendChild(el('span', 'sl-res-n', d.n));
      var why = finder.why(h), sub = [d.r, why].filter(Boolean).join('・');
      if (sub) t.appendChild(el('span', 'sl-res-d', sub));
      var b = el('button', 'zd-btn sl-add ' + (on ? 'zd-btn--secondary' : 'zd-btn--primary'), on ? '已加入' : '加入');
      b.type = 'button'; b.dataset.s = h.slug; b.disabled = on; b.setAttribute('aria-label', (on ? '已加入 ' : '加入 ') + d.n);
      li.appendChild(t); li.appendChild(b); results.appendChild(li);
    });
    if (hits.length > 12) results.appendChild(el('li', 'sl-none', '還有 ' + (hits.length - 12) + ' 道，多打幾個字可以縮小範圍。'));
  }
  function loadPy() {
    pyState = 1;
    fetch('assets/pinyin.json').then(function (r) { return r.json(); }).then(function (j) { finder = ZDFind.create(Fuse, recs, j); pyState = 2; renderResults(); }).catch(function () { pyState = 0; });
  }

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
    var res = Z.merge(data, sel, staplesOn), n = 0;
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

  function renderAll() { renderChips(); renderList(); renderResults(); save(); }
  function add(s) { if (sel.indexOf(s) >= 0) return; sel.push(s); say('已加入 ' + bySlug[s].n + '，共 ' + sel.length + ' 道。'); renderAll(); }
  function remove(s) { var k = sel.indexOf(s); if (k < 0) return; sel.splice(k, 1); say('已移除 ' + bySlug[s].n + '，剩 ' + sel.length + ' 道。'); renderAll(); }

  results.addEventListener('click', function (e) { var b = e.target.closest('.sl-add'); if (b && !b.disabled) add(b.dataset.s); });
  chips.addEventListener('click', function (e) { var b = e.target.closest('.sl-rm'); if (b) remove(b.dataset.s); });
  $('sl-clear').addEventListener('click', function () { sel = []; say('已全部清空。'); renderAll(); });
  q.addEventListener('input', renderResults);
  q.addEventListener('keydown', function (e) { if (e.key === 'Enter') { var b = results.querySelector('.sl-add:not([disabled])'); if (b) add(b.dataset.s); e.preventDefault(); } });
  qclear.addEventListener('click', function () { q.value = ''; renderResults(); q.focus(); });
  $('sl-staplist').addEventListener('change', function (e) { var t = e.target; if (t && t.dataset && t.dataset.ci) restoreFocus(t.dataset.ci); });
  $('sl-copy').addEventListener('click', function () {
    var msg = $('sl-copymsg'), t = Z.toText(data, Z.merge(data, sel, staplesOn), bought);
    var done = function () { msg.textContent = '已複製，可以貼到備忘錄或傳給家人。'; };
    var fail = function () { msg.textContent = '這個瀏覽器不能自動複製，請長按選取。'; };
    if (navigator.clipboard) navigator.clipboard.writeText(t).then(done, fail); else fail();
  });
  window.addEventListener('hashchange', function () { sel = []; loadHash(); renderAll(); });
  loadHash(); renderAll();
})();
