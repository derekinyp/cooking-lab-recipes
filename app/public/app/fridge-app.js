/* 清冰箱：上半部是「我的冰箱」食材資料表，按「看看能煮什麼」才比對，下半部用首頁同一份菜色卡片列出結果。
 * 食材比對規則在 /assets/fridge.js（ZDFridge）；卡片在 /app/common.js（ZDApp.cardHtml）。
 * 登入：冰箱清單存家庭雲端（/api/fridge/state）；未登入：存這支瀏覽器 localStorage（zd_fridge_v2）。
 * 入庫時間另存於 localStorage 獨立 key（zd_fridge_times_v1）並整合伺服器 added_at，向下相容舊資料。 */
(function () {
  var F = window.ZDFridge;
  if (!F || !window.ZDApp || !document.getElementById('fr-app')) return;

  var LS_KEY = 'zd_fridge_v2';
  var PAGE = 24;
  var $ = function (id) { return document.getElementById(id); };
  var q = $('fr-q'), sug = $('fr-sug'), msg = $('fr-msg'), tbody = $('fr-tbody'), out = $('fr-out');
  var hhKickerEl = $('fr-hh-kicker');
  var syncIntroEl = $('fr-sync-intro');
  var data = null;
  var chosen = [];            // 冰箱裡的食材（entries 的編號）
  var serverTimes = {};       // 伺服器端 added_at（登入時由 /api/fridge/state 回傳）
  var results = null;         // 上次「看看能煮什麼」的結果：[{d, miss}]，依 直接開煮 → 缺 1 樣 → 缺 2 樣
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
  function getItemTime(name) {
    return ZDApp.fridgeTimes.get(name) || serverTimes[name] || '';
  }

  // ---------- 儲存 ----------
  function save() {
    if (ZDApp.isLoggedIn()) {
      var list = names();
      if (ZDApp.syncSnap) ZDApp.syncSnap({ fridge: list });
      ZDApp.api('/api/fridge/state', { method: 'PUT', body: { items: list } }).catch(function (e) {
        ZDApp.showToast(e.message);
      });
    } else {
      ZDApp.store.set(LS_KEY, JSON.stringify(names()));
    }
  }
  function normName(nm) {
    return ZDApp.normalizeFridgeName ? ZDApp.normalizeFridgeName(nm) : String(nm || '').trim();
  }
  function namesToChosen(list) {
    var res = [];
    (list || []).forEach(function (raw) {
      var nm = normName(raw);
      if (!nm) return;
      data.entries.forEach(function (e, i) {
        if (e.n === nm && res.indexOf(i) < 0) res.push(i);
      });
    });
    return res;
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
    if (!ul || !data) return;
    var existing = ul.querySelectorAll('.fr-q-b');
    var groups = data.quickGroups || [{ label: '常用食材', items: data.quick }];
    var reuse = existing.length === data.quick.length && ul.querySelectorAll('.fr-q-group').length === groups.length;
    if (reuse) {
      for (var k = 0; k < data.quick.length; k++) {
        if (Number(existing[k].dataset.i) !== data.quick[k]) {
          reuse = false;
          break;
        }
      }
    }
    if (reuse) {
      // 沿用 SSR 已渲染的膠囊 DOM，只原地同步選取狀態，避免清空重畫造成閃爍或 CLS
      for (var j = 0; j < data.quick.length; j++) {
        var idx = data.quick[j];
        var on = chosen.indexOf(idx) >= 0;
        existing[j].classList.toggle('on', on);
        existing[j].setAttribute('aria-pressed', on ? 'true' : 'false');
      }
      return;
    }
    ul.textContent = '';
    groups.forEach(function (group) {
      var wrap = el('li', 'fr-q-group');
      wrap.appendChild(el('span', 'fr-q-label', group.label));
      var list = el('ul', 'fr-q-items');
      group.items.forEach(function (i) {
        var on = chosen.indexOf(i) >= 0;
        var li = el('li'), b = el('button', 'fr-q-b' + (on ? ' on' : ''), data.entries[i].n);
        b.type = 'button';
        b.dataset.i = i;
        b.dataset.name = data.entries[i].n;
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
        li.appendChild(b);
        list.appendChild(li);
      });
      wrap.appendChild(list);
      ul.appendChild(wrap);
    });
  }

  function renderTable() {
    if (!data) return;
    var desired = chosen.map(function (i) {
      var name = data.entries[i].n;
      return { i: i, name: name, age: ZDApp.fridgeTimes.formatAge(getItemTime(name)) };
    });
    var existingRows = tbody.querySelectorAll('tr');
    var sameDom = existingRows.length === desired.length;
    if (sameDom) {
      for (var r = 0; r < desired.length; r++) {
        var tr0 = existingRows[r];
        var nmEl = tr0.querySelector('.fr-item-name');
        var ageEl = tr0.querySelector('.fr-item-age');
        var curName = nmEl ? nmEl.textContent : '';
        var curAge = ageEl ? ageEl.textContent : '';
        if (curName !== desired[r].name || curAge !== desired[r].age) {
          sameDom = false;
          break;
        }
      }
    }
    if (sameDom) {
      // 沿用 SSR 或首幀預畫的表格列，只補齊 data-i / data-del 索引屬性，不動 DOM 結構
      for (var k = 0; k < desired.length; k++) {
        existingRows[k].dataset.i = desired[k].i;
        existingRows[k].dataset.name = desired[k].name;
        var delBtn = existingRows[k].querySelector('.fr-del-btn');
        if (delBtn) {
          delBtn.dataset.del = desired[k].i;
          delBtn.dataset.delName = desired[k].name;
        }
      }
    } else {
      tbody.textContent = '';
      desired.forEach(function (row) {
        var tr = el('tr');
        tr.dataset.i = row.i;
        tr.dataset.name = row.name;
        var tdName = el('td', 'fr-td-n');
        var cell = el('div', 'fr-item-cell');
        cell.appendChild(el('span', 'fr-item-name', row.name));
        if (row.age) cell.appendChild(el('span', 'fr-item-age', row.age));
        tdName.appendChild(cell);
        tr.appendChild(tdName);

        var td = el('td', 'fr-td-act');
        var b = el('button', 'fr-del-btn');
        b.type = 'button';
        b.dataset.del = row.i;
        b.dataset.delName = row.name;
        b.setAttribute('aria-label', '刪除 ' + row.name);
        b.title = '刪除 ' + row.name;
        b.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>';
        td.appendChild(b);
        tr.appendChild(td);
        tbody.appendChild(tr);
      });
    }
    var nextHaven = chosen.length ? '（' + chosen.length + ' 樣）' : '';
    if ($('fr-haven').textContent !== nextHaven) $('fr-haven').textContent = nextHaven;
    $('fr-haveempty').hidden = chosen.length > 0;
    var wrap = $('fr-table-wrap') || $('fr-table').closest('.fr-table-wrap');
    if (wrap) wrap.hidden = chosen.length === 0;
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
    } catch (e) {}
  }

  function renderStaleNote() {
    var n = $('fr-stale');
    if (n) n.hidden = !stale;
  }

  function renderOut() {
    out.textContent = '';
    if (!results) return;
    if (!results.list.length) {
      var p = el('p', 'card fr-card', '用這幾樣還找不到只缺兩樣以內的菜。多加幾樣食材，或換個主食材再按一次「看看能煮什麼」。');
      p.id = 'fr-none';
      out.appendChild(p);
      return;
    }
    var sec = el('div', 'fr-result');
    var cnt = results.counts;
    var head = el('p', 'result-n', '找到 ' + results.list.length + ' 道：可直接開煮 ' + cnt[0] + ' 道、缺 1 樣 ' + cnt[1] + ' 道、缺 2 樣 ' + cnt[2] + ' 道');
    head.id = 'fr-count';
    sec.appendChild(head);
    var staleP = el('p', 'finder-tip fr-stale', '冰箱食材有變動，結果可能已經不準，請再按一次「看看能煮什麼」。');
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

  function add(i, customIso) {
    i = Number(i);
    if (chosen.indexOf(i) >= 0) return;
    chosen.push(i);
    ZDApp.fridgeTimes.touch(data.entries[i].n, customIso);
    q.value = '';
    markChanged('已加入 ' + data.entries[i].n + '。');
    sug.textContent = '';
  }

  // 一點即刪，不跳確認框；底部浮動條提供「復原」
  function remove(i) {
    i = Number(i);
    var k = chosen.indexOf(i);
    if (k < 0) return;
    var name = data.entries[i].n;
    var prevTime = getItemTime(name);
    chosen.splice(k, 1);
    ZDApp.fridgeTimes.remove(name);
    markChanged('已刪除 ' + name + '。');
    ZDApp.showToast('已從冰箱移除「' + name + '」', {
      actionLabel: '復原',
      timeout: 6000,
      onAction: function () {
        if (chosen.indexOf(i) < 0) {
          chosen.splice(Math.min(k, chosen.length), 0, i);
          if (prevTime) ZDApp.fridgeTimes.touch(name, prevTime);
          markChanged('已復原 ' + name + '。');
        }
      },
    });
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

  // ---------- 看看能煮什麼 ----------
  async function go() {
    if (!chosen.length) {
      msg.textContent = '冰箱還是空的，先加入幾樣食材再按「看看能煮什麼」。';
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
  sug.addEventListener('click', function (e) { if (!data) return; var b = e.target.closest('.fr-sug-b'); if (b) { add(b.dataset.i); q.focus(); } });
  $('fr-quick').addEventListener('click', function (e) {
    if (!data) return;
    var b = e.target.closest('.fr-q-b');
    if (!b) return;
    var i = Number(b.dataset.i);
    if (chosen.indexOf(i) >= 0) remove(i); else add(i);
  });
  tbody.addEventListener('click', function (e) {
    if (!data) return;
    var b = e.target.closest('.fr-del-btn');
    if (!b) return;
    if (b.dataset.del !== undefined && b.dataset.del !== '') {
      remove(b.dataset.del);
    } else if (b.dataset.delName) {
      var idx = namesToChosen([b.dataset.delName])[0];
      if (idx !== undefined) remove(idx);
    }
  });
  out.addEventListener('click', function (e) { if (e.target.closest('#fr-more')) showMore(); });
  $('fr-add').addEventListener('click', function () { if (data) addTyped(); });
  $('fr-go').addEventListener('click', function () { if (data) go(); });
  $('fr-clear').addEventListener('click', function () {
    if (!data) return;
    var prevChosen = chosen.slice();
    var prevTimes = ZDApp.fridgeTimes.all();
    chosen = [];
    ZDApp.fridgeTimes.clear();
    markChanged('已清空冰箱清單。');
    if (prevChosen.length) {
      ZDApp.showToast('已清空冰箱清單', {
        actionLabel: '復原',
        timeout: 6000,
        onAction: function () {
          chosen = prevChosen.slice();
          Object.keys(prevTimes).forEach(function (nm) { ZDApp.fridgeTimes.touch(nm, prevTimes[nm]); });
          markChanged('已復原冰箱清單。');
        },
      });
    }
  });
  q.addEventListener('input', function () { if (data) renderSug(); });
  q.addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { e.preventDefault(); if (data) addTyped(); }
  });

  async function init() {
    try {
      // 若 Worker 已內嵌 #zd-boot，第一時間同步更新家庭共享標題與已知庫存狀態
      var boot = ZDApp.getBoot ? ZDApp.getBoot() : null;
      if (boot && boot.auth && boot.auth.authenticated && boot.auth.household) {
        if (hhKickerEl) hhKickerEl.textContent = '・' + boot.auth.household.name + '共享庫存';
        if (syncIntroEl) syncIntroEl.hidden = true;
        if (boot.fridge && boot.fridge.item_times) serverTimes = boot.fridge.item_times;
      }

      var both = await Promise.all([ZDApp.authReady(), ZDApp.api('/api/fridge/state')]);
      var au = both[0];
      var res = both[1];
      if (au && au.authenticated && au.household) {
        if (hhKickerEl) hhKickerEl.textContent = '・' + au.household.name + '共享庫存';
        if (syncIntroEl) syncIntroEl.hidden = true;
      } else if (syncIntroEl) {
        syncIntroEl.hidden = false;
      }
      data = res.data;
      serverTimes = res.item_times || serverTimes || {};
      var saved;
      if (ZDApp.isLoggedIn()) {
        saved = res.items || (boot && boot.fridge && boot.fridge.items) || [];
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
        var normalizedLocal = ZDApp.normalizeFridgeNames ? ZDApp.normalizeFridgeNames(saved) : saved;
        if (JSON.stringify(normalizedLocal) !== JSON.stringify(saved)) {
          ZDApp.store.set(LS_KEY, JSON.stringify(normalizedLocal));
        }
        saved = normalizedLocal;
      }
      if (!chosen.length) chosen = namesToChosen(saved);
      renderAll();
    } catch (e) {
      msg.textContent = e.message;
    }
  }

  init();
})();
