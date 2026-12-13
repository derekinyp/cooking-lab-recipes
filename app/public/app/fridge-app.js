/* 冰箱出菜：上半部是「我的冰箱」食材資料表，按「發動配適搜尋」才比對，下半部用首頁同一份菜色卡片列出結果。
 * 食材比對規則在 /assets/fridge.js（ZDFridge）；卡片在 /app/common.js（ZDApp.cardHtml）。
 * 登入：冰箱清單存家庭雲端（/api/fridge/state）；未登入：存這支瀏覽器 localStorage（zd_fridge_v2）。 */
(function () {
  var F = window.ZDFridge;
  if (!F || !window.ZDApp || !document.getElementById('fr-app')) return;

  var LS_KEY = 'zd_fridge_v2';
  var PAGE = 24;
  var $ = function (id) { return document.getElementById(id); };
  var q = $('fr-q'), sug = $('fr-sug'), msg = $('fr-msg'), tbody = $('fr-tbody'), out = $('fr-out');
  var data = null;
  var chosen = [];            // 冰箱裡的食材（entries 的編號）
  var results = null;         // 上次「發動配適搜尋」的結果：[{d, miss}]，依 直接開煮 → 缺 1 樣 → 缺 2 樣
  var shown = 0;
  var stale = false;          // 食材有變動、結果還是舊的
  var cardCache = {};         // slug → /api/recipes 回傳的卡片資料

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
  function names() {
    return chosen.map(function (i) { return data.entries[i].n; });
  }

  // ---------- 儲存 ----------
  function save() {
    if (ZDApp.isLoggedIn()) {
      ZDApp.api('/api/fridge/state', { method: 'PUT', body: { items: names() } }).catch(function (e) {
        ZDApp.toast(e.message);
      });
    } else {
      ZDApp.store.set(LS_KEY, JSON.stringify(names()));
    }
  }
  function namesToChosen(list) {
    var out = [];
    (list || []).forEach(function (nm) {
      data.entries.forEach(function (e, i) {
        if (e.n === nm && out.indexOf(i) < 0) out.push(i);
      });
    });
    return out;
  }

  // ---------- 畫面 ----------
  function renderSug() {
    sug.textContent = '';
    var term = q.value.trim();
    if (!term) { msg.textContent = ''; return; }
    var hits = F.suggest(data, term, skipMap());
    if (!hits.length) {
      var already = data.entries.some(function (e, i) { return chosen.indexOf(i) >= 0 && F.norm(e.n) === F.norm(term); });
      msg.textContent = already
        ? '「' + term + '」已經在冰箱清單裡了。'
        : '找不到「' + term + '」。這裡只比對主要食材（肉、魚、蛋、豆腐、主食、主要蔬菜），蔥薑蒜和調味料不用輸入。';
      return;
    }
    msg.textContent = '';
    hits.slice(0, 8).forEach(function (i) {
      var li = el('li'), b = el('button', 'fr-sug-b', data.entries[i].n);
      b.type = 'button';
      b.dataset.i = i;
      b.setAttribute('aria-label', '加入 ' + data.entries[i].n);
      li.appendChild(b);
      sug.appendChild(li);
    });
  }

  function renderQuick() {
    var ul = $('fr-quick');
    ul.textContent = '';
    data.quick.forEach(function (i) {
      var on = chosen.indexOf(i) >= 0;
      var li = el('li'), b = el('button', 'fr-q-b' + (on ? ' on' : ''), data.entries[i].n);
      b.type = 'button';
      b.dataset.i = i;
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      li.appendChild(b);
      ul.appendChild(li);
    });
  }

  function renderTable() {
    tbody.textContent = '';
    chosen.forEach(function (i) {
      var tr = el('tr');
      tr.dataset.i = i;
      tr.appendChild(el('td', 'fr-td-n', data.entries[i].n));
      var td = el('td', 'fr-td-act');
      var b = el('button', 'app-del-btn', '刪除');
      b.type = 'button';
      b.dataset.del = i;
      b.setAttribute('aria-label', '刪除 ' + data.entries[i].n);
      td.appendChild(b);
      tr.appendChild(td);
      tbody.appendChild(tr);
    });
    $('fr-haven').textContent = chosen.length ? '（' + chosen.length + ' 樣）' : '';
    $('fr-haveempty').hidden = chosen.length > 0;
    $('fr-table').closest('.fr-table-wrap').hidden = chosen.length === 0;
    $('fr-clear').hidden = chosen.length === 0;
  }

  function needText(r) {
    return r.miss.length ? '缺 ' + r.miss.length + ' 樣：' + r.miss.join('、') : '可直接開煮';
  }

  function minimalCard(d) {
    return { slug: d.s, name: d.n, region_label: d.r || '', card_meta: d.m || '', card_text: '', time_tag: 'long', has_photo: false, thumb_url: '', collections: [] };
  }

  async function fetchCards(slugs) {
    var need = slugs.filter(function (s) { return !cardCache[s]; });
    if (!need.length) return;
    try {
      var res = await ZDApp.api('/api/recipes?pageSize=60&slugs=' + encodeURIComponent(need.join(',')));
      (res.items || []).forEach(function (it) { cardCache[it.slug] = it; });
    } catch (e) {
      // 抓不到卡片詳細資料時，退回只有菜名的簡單卡片
    }
  }

  function renderStaleNote() {
    var n = $('fr-stale');
    if (n) n.hidden = !stale;
  }

  function renderOut() {
    out.textContent = '';
    if (!results) return;
    if (!results.list.length) {
      var p = el('p', 'card fr-card', '用這幾樣還找不到只缺兩樣以內的菜。多加幾樣食材，或換個主食材再按一次「發動配適搜尋」。');
      p.id = 'fr-none';
      out.appendChild(p);
      return;
    }
    var sec = el('div', 'fr-result');
    var cnt = results.counts;
    var head = el('p', 'result-n', '找到 ' + results.list.length + ' 道：可直接開煮 ' + cnt[0] + ' 道、缺 1 樣 ' + cnt[1] + ' 道、缺 2 樣 ' + cnt[2] + ' 道');
    head.id = 'fr-count';
    sec.appendChild(head);
    var staleP = el('p', 'finder-tip fr-stale', '冰箱食材有變動，結果可能已經不準，請再按一次「發動配適搜尋」。');
    staleP.id = 'fr-stale';
    staleP.hidden = true;
    sec.appendChild(staleP);
    var ul = el('ul', 'dish-grid fr-grid');
    ul.id = 'fr-grid';
    ul.innerHTML = results.list.slice(0, shown).map(function (r) {
      var card = cardCache[r.d.s] || minimalCard(r.d);
      return ZDApp.cardHtml(card, { need: needText(r), needMiss: r.miss.length > 0 });
    }).join('');
    sec.appendChild(ul);
    if (results.list.length > shown) {
      var more = el('button', 'zd-btn zd-btn--secondary fr-more', '再顯示更多（還有 ' + (results.list.length - shown) + ' 道）');
      more.type = 'button';
      more.id = 'fr-more';
      sec.appendChild(more);
    }
    out.appendChild(sec);
    ZDApp.syncMenuButtons(out);
    renderStaleNote();
  }

  function renderAll() {
    renderTable();
    renderQuick();
    renderSug();
    renderStaleNote();
  }

  function markChanged(text) {
    if (results) stale = true;
    renderAll();
    save();
    if (text) msg.textContent = text;
  }

  function add(i) {
    i = Number(i);
    if (chosen.indexOf(i) >= 0) return;
    chosen.push(i);
    q.value = '';
    markChanged('已加入 ' + data.entries[i].n + '。');
    sug.textContent = '';
  }
  function remove(i) {
    i = Number(i);
    var k = chosen.indexOf(i);
    if (k < 0) return;
    chosen.splice(k, 1);
    markChanged('已刪除 ' + data.entries[i].n + '。');
  }

  // 輸入框「新增」：用打的字找最符合的食材；沒有符合的就提示
  function addTyped() {
    var term = q.value.trim();
    if (!term) { msg.textContent = '請先輸入食材，例如：雞腿、番茄。'; q.focus(); return; }
    var hits = F.suggest(data, term, skipMap());
    if (!hits.length) { renderSug(); return; }
    add(hits[0]);
    q.focus();
  }

  // ---------- 發動配適搜尋 ----------
  async function go() {
    if (!chosen.length) {
      msg.textContent = '冰箱還是空的，先加入幾樣食材再按「發動配適搜尋」。';
      out.textContent = '';
      results = null;
      return;
    }
    var goBtn = $('fr-go');
    goBtn.disabled = true;
    try {
      var res = F.match(data, chosen);
      var list = [];
      res.forEach(function (arr) {
        arr.forEach(function (d) { list.push({ d: d, miss: d.miss }); });
      });
      results = { list: list, counts: [res[0].length, res[1].length, res[2].length] };
      shown = Math.min(PAGE, list.length);
      stale = false;
      await fetchCards(list.slice(0, shown).map(function (r) { return r.d.s; }));
      renderOut();
      var cnt = $('fr-count');
      if (cnt) cnt.scrollIntoView({ behavior: 'smooth', block: 'start' });
    } finally {
      goBtn.disabled = false;
    }
  }

  async function showMore() {
    var next = Math.min(results.list.length, shown + PAGE);
    await fetchCards(results.list.slice(shown, next).map(function (r) { return r.d.s; }));
    shown = next;
    renderOut();
  }

  // ---------- 事件 ----------
  sug.addEventListener('click', function (e) { var b = e.target.closest('.fr-sug-b'); if (b) { add(b.dataset.i); q.focus(); } });
  $('fr-quick').addEventListener('click', function (e) {
    var b = e.target.closest('.fr-q-b');
    if (!b) return;
    var i = Number(b.dataset.i);
    if (chosen.indexOf(i) >= 0) remove(i); else add(i);
  });
  tbody.addEventListener('click', function (e) { var b = e.target.closest('[data-del]'); if (b) remove(b.dataset.del); });
  out.addEventListener('click', function (e) { if (e.target.closest('#fr-more')) showMore(); });
  $('fr-add').addEventListener('click', addTyped);
  $('fr-go').addEventListener('click', go);
  $('fr-clear').addEventListener('click', function () {
    chosen = [];
    markChanged('已清空冰箱清單。');
  });
  q.addEventListener('input', renderSug);
  q.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); addTyped(); }
  });

  async function init() {
    try {
      var res = await ZDApp.api('/api/fridge/state');
      data = res.data;
      var saved;
      if (ZDApp.isLoggedIn()) {
        saved = res.items || [];
        // 雲端是空的、這支手機有本機冰箱清單：上傳一次，之後只用雲端
        var local = ZDApp.store.json(LS_KEY, []);
        if (!saved.length && Array.isArray(local) && local.length) {
          saved = local;
          chosen = namesToChosen(saved);
          save();
          ZDApp.store.del(LS_KEY);
        }
      } else {
        saved = ZDApp.store.json(LS_KEY, []);
        if (!Array.isArray(saved)) saved = [];
      }
      if (!chosen.length) chosen = namesToChosen(saved);
      renderAll();
    } catch (e) {
      msg.textContent = e.message;
    }
  }

  init();
})();
