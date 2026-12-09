/* 冰箱找菜：手上有的食材 → 可以做的菜與少了的主料。比對規則在上半（網頁和測試共用），下半是畫面。 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api; else root.ZDFridge = api;
})(this, function () {
  function norm(s) { return String(s || '').replace(/\s+/g, '').toLowerCase(); }

  // 在輸入欄打字 → 符合的食材選項（名稱或別名：完全相同 > 開頭相同 > 包含；輸入的字裡含有完整名稱也算，例如打「五花肉片」找到「五花肉」）
  function suggest(data, q, skip) {
    q = norm(q); skip = skip || {};
    if (!q) return [];
    var out = [];
    data.entries.forEach(function (e, i) {
      if (skip[i]) return;
      var names = [e.n].concat(e.a), best = 9;
      names.forEach(function (n0) {
        var n = norm(n0), r = 9;
        if (n === q) r = 0; else if (n.indexOf(q) === 0) r = 1; else if (n.indexOf(q) > 0) r = 2; else if (n.length >= 2 && q.indexOf(n) >= 0) r = 3;
        if (r < best) best = r;
      });
      if (best < 9) out.push({ i: i, tier: best });
    });
    out.sort(function (a, b) { return a.tier - b.tier || data.entries[b.i].p - data.entries[a.i].p || data.entries[a.i].n.localeCompare(data.entries[b.i].n, 'zh-Hant'); });
    return out.map(function (x) { return x.i; });
  }

  // 比對：chosen 是選了哪些食材選項（entries 的編號）。回傳 {miss0, miss1, miss2}，各是依序排好的菜。
  function match(data, chosen) {
    var have = {};
    chosen.forEach(function (i) { data.entries[i].cv.forEach(function (c) { have[c] = true; }); });
    var out = [[], [], []];
    data.dishes.forEach(function (d) {
      var miss = [], used = 0;
      d.N.forEach(function (ni) {
        var nd = data.needs[ni], hit = nd.c.some(function (c) { return have[c]; });
        if (hit) used++; else miss.push(nd.l);
      });
      if (!used || miss.length > 2) return;
      out[miss.length].push({ s: d.s, n: d.n, r: d.r, m: d.m, miss: miss, used: used, total: d.N.length });
    });
    out.forEach(function (list) {
      list.sort(function (a, b) { return b.used - a.used || a.n.localeCompare(b.n, 'zh-Hant') || (a.s < b.s ? -1 : 1); });
    });
    return out;
  }
  return { suggest: suggest, match: match, norm: norm };
});

(function () {
  if (typeof document === 'undefined') return;
  var app = document.getElementById('fr-app'), blob = document.getElementById('fridge-data');
  if (!app || !blob || !window.ZDFridge) return;
  var data = JSON.parse(blob.textContent), F = window.ZDFridge, chosen = [], shown = [12, 12, 12];
  var $ = function (id) { return document.getElementById(id); };
  var q = $('fr-q'), sug = $('fr-sug'), msg = $('fr-msg'), chips = $('fr-chips'), out = $('fr-out'), qclear = $('fr-qclear');
  app.hidden = false;
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; }
  function skipMap() { var m = {}; chosen.forEach(function (i) { m[i] = true; }); return m; }
  function save() {
    var h = chosen.length ? '#i=' + chosen.map(function (i) { return encodeURIComponent(data.entries[i].n); }).join(',') : '';
    try { history.replaceState(null, '', location.pathname + location.search + h); } catch (e) { }
  }
  function loadHash() {
    var m = /[#&]i=([^&]*)/.exec(location.hash || ''); if (!m) return;
    m[1].split(',').forEach(function (s) {
      var n; try { n = decodeURIComponent(s); } catch (e) { return; }
      data.entries.forEach(function (e, i) { if (e.n === n && chosen.indexOf(i) < 0) chosen.push(i); });
    });
  }

  function renderSug() {
    sug.textContent = ''; var term = q.value.trim(); qclear.hidden = !term;
    if (!term) { msg.textContent = ''; return; }
    var hits = F.suggest(data, term, skipMap());
    if (!hits.length) {
      var already = data.entries.some(function (e, i) { return chosen.indexOf(i) >= 0 && F.norm(e.n) === F.norm(term); });
      msg.textContent = already ? '「' + term + '」已經加入了。' : '找不到「' + term + '」。這裡只比對主要食材（肉、魚、蛋、豆腐、主食、主要蔬菜），蔥薑蒜和調味料不用輸入。';
      return;
    }
    msg.textContent = '';
    hits.slice(0, 8).forEach(function (i) {
      var li = el('li'), b = el('button', 'fr-sug-b', data.entries[i].n); b.type = 'button'; b.dataset.i = i;
      b.setAttribute('aria-label', '加入 ' + data.entries[i].n);
      li.appendChild(b); sug.appendChild(li);
    });
  }
  function renderQuick() {
    var ul = $('fr-quick'); ul.textContent = '';
    data.quick.forEach(function (i) {
      var li = el('li'), b = el('button', 'fr-q-b' + (chosen.indexOf(i) >= 0 ? ' on' : ''), data.entries[i].n); b.type = 'button'; b.dataset.i = i;
      b.setAttribute('aria-pressed', chosen.indexOf(i) >= 0 ? 'true' : 'false');
      li.appendChild(b); ul.appendChild(li);
    });
  }
  function renderChips() {
    chips.textContent = '';
    chosen.forEach(function (i) {
      var li = el('li', 'fr-chip'); li.appendChild(el('span', 'fr-chip-n', data.entries[i].n));
      var b = el('button', 'fr-rm', '移除'); b.type = 'button'; b.dataset.i = i; b.setAttribute('aria-label', '移除 ' + data.entries[i].n);
      li.appendChild(b); chips.appendChild(li);
    });
    $('fr-haven').textContent = chosen.length ? '（' + chosen.length + ' 樣）' : '';
    $('fr-haveempty').hidden = chosen.length > 0; $('fr-clear').hidden = chosen.length === 0;
  }
  var TITLES = ['現在就能做', '只差 1 樣', '差 2 樣'];
  function renderOut() {
    out.textContent = '';
    if (!chosen.length) return;
    var res = F.match(data, chosen), total = res[0].length + res[1].length + res[2].length;
    if (!total) { var p = el('p', 'card fr-card', '用這幾樣還找不到只差兩樣以內的菜。多加幾樣食材，或換個主食材試試。'); p.id = 'fr-none'; out.appendChild(p); return; }
    res.forEach(function (list, k) {
      if (!list.length) return;
      var sec = el('section', 'card fr-card fr-sec'); sec.dataset.miss = k;
      var h = el('h2', 'finder-h', TITLES[k]); h.appendChild(el('span', 'fr-n', '（' + list.length + ' 道）')); sec.appendChild(h);
      var ul = el('ul', 'fr-dishes');
      list.slice(0, shown[k]).forEach(function (d) {
        var li = el('li', 'fr-dish'), a = el('a', 'fr-dish-a', d.n); a.href = 'recipes/' + d.s + '.html';
        li.appendChild(a);
        var sub = [d.r, d.m].filter(Boolean).join('・'); if (sub) li.appendChild(el('span', 'fr-dish-d', sub));
        if (d.miss.length) li.appendChild(el('span', 'fr-dish-m', '還差：' + d.miss.join('、')));
        ul.appendChild(li);
      });
      sec.appendChild(ul);
      if (list.length > shown[k]) {
        var more = el('button', 'zd-btn zd-btn--secondary fr-more', '再看更多（還有 ' + (list.length - shown[k]) + ' 道）'); more.type = 'button'; more.dataset.k = k; sec.appendChild(more);
      }
      out.appendChild(sec);
    });
  }
  function renderAll() { renderChips(); renderQuick(); renderSug(); renderOut(); save(); }
  function add(i) {
    i = Number(i); if (chosen.indexOf(i) >= 0) return;
    chosen.push(i); shown = [12, 12, 12]; q.value = ''; msg.textContent = '已加入 ' + data.entries[i].n + '。'; renderAll(); msg.textContent = '已加入 ' + data.entries[i].n + '。';
  }
  function remove(i) { i = Number(i); var k = chosen.indexOf(i); if (k < 0) return; chosen.splice(k, 1); shown = [12, 12, 12]; renderAll(); msg.textContent = '已移除 ' + data.entries[i].n + '。'; }

  sug.addEventListener('click', function (e) { var b = e.target.closest('.fr-sug-b'); if (b) { add(b.dataset.i); q.focus(); } });
  $('fr-quick').addEventListener('click', function (e) { var b = e.target.closest('.fr-q-b'); if (!b) return; var i = Number(b.dataset.i); if (chosen.indexOf(i) >= 0) remove(i); else add(i); });
  chips.addEventListener('click', function (e) { var b = e.target.closest('.fr-rm'); if (b) remove(b.dataset.i); });
  out.addEventListener('click', function (e) { var b = e.target.closest('.fr-more'); if (b) { shown[b.dataset.k] += 24; renderOut(); } });
  $('fr-clear').addEventListener('click', function () { chosen = []; shown = [12, 12, 12]; renderAll(); msg.textContent = '已全部清空。'; });
  q.addEventListener('input', renderSug);
  q.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); var b = sug.querySelector('.fr-sug-b'); if (b) add(b.dataset.i); } });
  qclear.addEventListener('click', function () { q.value = ''; renderSug(); q.focus(); });
  window.addEventListener('hashchange', function () { chosen = []; loadHash(); renderAll(); });
  loadHash(); renderAll();
})();
