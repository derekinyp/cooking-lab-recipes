(function () {
  var F = window.ZDFridge;
  if (!F || !window.ZDApp) return;

  var $ = function (id) { return document.getElementById(id); };
  var q = $('fr-q'), sug = $('fr-sug'), msg = $('fr-msg'), chips = $('fr-chips'), out = $('fr-out'), qclear = $('fr-qclear');
  var data = null, chosen = [], shown = [12, 12, 12];

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  }
  function skipMap() {
    var m = {};
    chosen.forEach(function (i) { m[i] = true; });
    return m;
  }

  async function save() {
    var names = chosen.map(function (i) { return data.entries[i].n; });
    if (ZDApp.isLoggedIn()) {
      try {
        await ZDApp.api('/api/fridge/state', { method: 'PUT', body: { items: names } });
      } catch (e) {}
    } else {
      var h = names.length ? '#i=' + names.map(encodeURIComponent).join(',') : '';
      try { history.replaceState(null, '', location.pathname + h); } catch (e) {}
    }
  }

  function renderSug() {
    sug.textContent = '';
    var term = q.value.trim();
    qclear.hidden = !term;
    if (!term) { msg.textContent = ''; return; }
    var hits = F.suggest(data, term, skipMap());
    if (!hits.length) {
      var already = data.entries.some(function (e, i) { return chosen.indexOf(i) >= 0 && F.norm(e.n) === F.norm(term); });
      msg.textContent = already
        ? '「' + term + '」已經在冰箱清單裡了。'
        : '找不到「' + term + '」。這裡只比對主要食材（肉、魚、蛋、豆腐、主食、主要蔬菜）。';
      return;
    }
    msg.textContent = '';
    hits.slice(0, 8).forEach(function (i) {
      var li = el('li'), b = el('button', 'fr-sug-b', data.entries[i].n);
      b.type = 'button'; b.dataset.i = i;
      li.appendChild(b); sug.appendChild(li);
    });
  }

  function renderQuick() {
    var ul = $('fr-quick');
    ul.textContent = '';
    data.quick.forEach(function (i) {
      var li = el('li'), b = el('button', 'fr-q-b' + (chosen.indexOf(i) >= 0 ? ' on' : ''), data.entries[i].n);
      b.type = 'button'; b.dataset.i = i;
      b.setAttribute('aria-pressed', chosen.indexOf(i) >= 0 ? 'true' : 'false');
      li.appendChild(b); ul.appendChild(li);
    });
  }

  function renderChips() {
    chips.textContent = '';
    chosen.forEach(function (i) {
      var li = el('li', 'fr-chip');
      li.appendChild(el('span', 'fr-chip-n', data.entries[i].n));
      var b = el('button', 'fr-rm', '移除');
      b.type = 'button'; b.dataset.i = i;
      li.appendChild(b); chips.appendChild(li);
    });
    $('fr-haven').textContent = chosen.length ? '（' + chosen.length + ' 樣）' : '';
    $('fr-haveempty').hidden = chosen.length > 0;
    $('fr-clear').hidden = chosen.length === 0;
  }

  var TITLES = ['現在就能做', '只差 1 樣', '差 2 樣'];
  function renderOut() {
    out.textContent = '';
    if (!chosen.length) return;
    var res = F.match(data, chosen);
    var total = res[0].length + res[1].length + res[2].length;
    if (!total) {
      out.appendChild(el('p', 'card fr-card', '用這幾樣還找不到只差兩樣以內的菜，多加幾樣主食材試試。'));
      return;
    }
    res.forEach(function (list, k) {
      if (!list.length) return;
      var sec = el('section', 'card fr-card fr-sec');
      var h = el('h2', 'finder-h', TITLES[k]);
      h.appendChild(el('span', 'fr-n', '（' + list.length + ' 道）'));
      sec.appendChild(h);
      var ul = el('ul', 'fr-dishes');
      list.slice(0, shown[k]).forEach(function (d) {
        var li = el('li', 'fr-dish'), a = el('a', 'fr-dish-a', d.n);
        a.href = '/recipes/' + d.s;
        li.appendChild(a);
        var sub = [d.r, d.m].filter(Boolean).join('・');
        if (sub) li.appendChild(el('span', 'fr-dish-d', sub));
        if (d.miss.length) li.appendChild(el('span', 'fr-dish-m', '還差：' + d.miss.join('、')));
        ul.appendChild(li);
      });
      sec.appendChild(ul);
      if (list.length > shown[k]) {
        var more = el('button', 'zd-btn zd-btn--secondary fr-more', '再看更多（還有 ' + (list.length - shown[k]) + ' 道）');
        more.type = 'button'; more.dataset.k = k;
        sec.appendChild(more);
      }
      out.appendChild(sec);
    });
  }

  function renderAll(persist) {
    renderChips();
    renderQuick();
    renderSug();
    renderOut();
    if (persist) save();
  }

  function add(i) {
    i = Number(i);
    if (chosen.indexOf(i) >= 0) return;
    chosen.push(i);
    shown = [12, 12, 12];
    q.value = '';
    renderAll(true);
    msg.textContent = '已加入 ' + data.entries[i].n + '。';
  }
  function remove(i) {
    i = Number(i);
    var k = chosen.indexOf(i);
    if (k < 0) return;
    chosen.splice(k, 1);
    shown = [12, 12, 12];
    renderAll(true);
    msg.textContent = '已移除 ' + data.entries[i].n + '。';
  }

  sug.addEventListener('click', function (e) { var b = e.target.closest('.fr-sug-b'); if (b) { add(b.dataset.i); q.focus(); } });
  $('fr-quick').addEventListener('click', function (e) {
    var b = e.target.closest('.fr-q-b');
    if (!b) return;
    var i = Number(b.dataset.i);
    if (chosen.indexOf(i) >= 0) remove(i); else add(i);
  });
  chips.addEventListener('click', function (e) { var b = e.target.closest('.fr-rm'); if (b) remove(b.dataset.i); });
  out.addEventListener('click', function (e) { var b = e.target.closest('.fr-more'); if (b) { shown[b.dataset.k] += 24; renderOut(); } });
  $('fr-clear').addEventListener('click', function () { chosen = []; shown = [12, 12, 12]; renderAll(true); msg.textContent = '已清空冰箱清單。'; });
  q.addEventListener('input', renderSug);
  q.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); var b = sug.querySelector('.fr-sug-b'); if (b) add(b.dataset.i); } });
  qclear.addEventListener('click', function () { q.value = ''; renderSug(); q.focus(); });

  async function init() {
    try {
      var res = await ZDApp.api('/api/fridge/state');
      data = res.data;
      var savedNames = res.items || [];
      if (!ZDApp.isLoggedIn()) {
        var m = /[#&]i=([^&]*)/.exec(location.hash || '');
        if (m) savedNames = m[1].split(',').map(decodeURIComponent);
      }
      savedNames.forEach(function (nm) {
        data.entries.forEach(function (e, i) { if (e.n === nm && chosen.indexOf(i) < 0) chosen.push(i); });
      });
      renderAll(false);
    } catch (e) {
      msg.textContent = e.message;
    }
  }

  init();
})();
