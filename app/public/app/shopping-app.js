(function () {
  var Z = window.ZDShop;
  if (!Z || !window.ZDApp) return;

  var meta = null;
  var dishCache = {};
  var state = { selected_slugs: [], people: 2, staples_on: {}, bought: {}, version: 0, updated_by: '', updated_at: '' };
  var customItems = [];
  var pickPage = 1;
  var pickTimer = null;
  var syncing = false;

  var $ = function (id) { return document.getElementById(id); };
  var chipsEl = $('sl-chips');
  var statusEl = $('sl-status');
  var listEl = $('sl-list');
  var peopleSel = $('sl-people');
  var customList = $('sl-custom-list');
  var customForm = $('sl-custom-form');
  var pickQ = $('sl-q');
  var pickQClear = $('sl-q-clear');
  var pickGrid = $('sl-pick-grid');
  var pickPager = $('sl-pick-pager');
  var pickN = $('sl-pick-n');

  function makeShopData() {
    var dishes = state.selected_slugs.map(function (s) { return dishCache[s]; }).filter(Boolean);
    return Object.assign({}, meta, { dishes: dishes });
  }

  function renderChips() {
    chipsEl.innerHTML = '';
    state.selected_slugs.forEach(function (s) {
      var d = dishCache[s];
      var name = d ? d.n : s;
      var li = document.createElement('li');
      li.className = 'sl-chip';
      li.innerHTML =
        '<span class="sl-chip-n">' + ZDApp.esc(name) + '</span>' +
        '<button type="button" class="sl-rm" data-s="' + ZDApp.esc(s) + '">移除</button>';
      chipsEl.appendChild(li);
    });
    $('sl-seln').textContent = state.selected_slugs.length ? '（' + state.selected_slugs.length + ' 道）' : '';
    $('sl-selempty').hidden = state.selected_slugs.length > 0;
    $('sl-clear').hidden = state.selected_slugs.length === 0;
    if (peopleSel) peopleSel.value = String(state.people || 0);
  }

  function renderList() {
    listEl.innerHTML = '';
    var data = makeShopData();
    if (!data.dishes.length) {
      $('sl-listn').textContent = '';
      $('sl-scale').hidden = true;
      $('sl-stapbox').hidden = true;
      listEl.innerHTML = '<p class="finder-tip">目前還沒選擇食譜，可在下方挑選或直接新增日用品。</p>';
      return;
    }
    var res = Z.merge(data, state.selected_slugs, state.staples_on, state.people || 0);
    var sc = $('sl-scale');
    sc.hidden = !res.scaled;
    sc.textContent = '已換算成 ' + state.people + ' 人份';

    var count = 0;
    res.groups.forEach(function (g) {
      var wrap = document.createElement('div');
      wrap.className = 'shop-g';
      wrap.innerHTML = '<h3 class="ing-h">' + ZDApp.esc(g.cat) + '</h3>';
      var ul = document.createElement('ul');
      ul.className = 'shop-list';
      g.items.forEach(function (r) {
        count++;
        var li = document.createElement('li');
        li.className = 'sl-row';
        var checked = !!state.bought[String(r.ci)];
        var ut = Z.usesText(r);
        var sub = ut
          ? '<span class="sl-uses">' + ZDApp.esc(ut) + '</span>'
          : '<span class="sl-for">用在：' + ZDApp.esc(r.dishes.join('、')) + '</span>';
        var amt = Z.amountText(data, r);
        li.innerHTML =
          '<label><input type="checkbox" class="sl-bought" data-ci="' + r.ci + '"' + (checked ? ' checked' : '') + '>' +
          '<span class="sl-name"><span class="sl-nm">' + ZDApp.esc(r.name + (r.opt ? '（可省）' : '')) + '</span>' + sub + '</span></label>' +
          (amt ? '<span class="ing-qty sl-amt">' + ZDApp.esc(amt) + '</span>' : '');
        ul.appendChild(li);
      });
      wrap.appendChild(ul);
      listEl.appendChild(wrap);
    });
    $('sl-listn').textContent = '（' + count + ' 種）';

    var sb = $('sl-stapbox');
    var sl = $('sl-staplist');
    sb.hidden = res.staples.length === 0;
    $('sl-stapn').textContent = res.staples.length ? '（' + res.staples.length + ' 樣）' : '';
    sl.innerHTML = res.staples
      .map(function (r) {
        var on = !!state.staples_on[String(r.ci)];
        return (
          '<li class="sl-row"><label><input type="checkbox" class="sl-stap" data-ci="' + r.ci + '"' + (on ? ' checked' : '') + '>' +
          '<span class="sl-name"><span class="sl-nm">' + ZDApp.esc(r.name) + '</span>' +
          '<span class="sl-for">用在：' + ZDApp.esc(r.dishes.join('、')) + '</span></span></label></li>'
        );
      })
      .join('');
  }

  function renderCustom() {
    if (!customItems.length) {
      customList.innerHTML = '<li class="zd-small">尚無自訂採買項目。</li>';
      return;
    }
    customList.innerHTML = customItems
      .map(function (it) {
        return (
          '<li class="sl-row app-custom-row' + (it.checked ? ' is-checked' : '') + '">' +
          '<label><input type="checkbox" class="sl-custom-cb" data-id="' + ZDApp.esc(it.id) + '"' + (it.checked ? ' checked' : '') + '>' +
          '<span class="sl-name"><span class="sl-nm">' + ZDApp.esc(it.name) + '</span>' +
          (it.added_by ? '<span class="sl-for">由 ' + ZDApp.esc(it.added_by) + ' 加入</span>' : '') +
          '</span></label>' +
          '<span class="app-row">' +
          (it.qty ? '<span class="ing-qty sl-amt">' + ZDApp.esc(it.qty) + '</span>' : '') +
          '<button type="button" class="app-del-btn" data-del-custom="' + ZDApp.esc(it.id) + '">刪除</button></span></li>'
        );
      })
      .join('');
  }

  function renderSyncMeta() {
    var el = $('sl-sync-meta');
    if (!el) return;
    if (!ZDApp.isLoggedIn()) {
      el.textContent = '未登入（本機暫存）';
      return;
    }
    if (state.updated_by) {
      el.textContent = '最近由 ' + state.updated_by + ' 同步（v' + state.version + '）';
    } else {
      el.textContent = '雲端同步中';
    }
  }

  function renderAll() {
    renderChips();
    renderList();
    renderCustom();
    renderSyncMeta();
    syncPickButtons();
  }

  async function persistState() {
    if (!ZDApp.isLoggedIn()) {
      var h = state.selected_slugs.length ? '#d=' + state.selected_slugs.join(',') + (state.people ? '&n=' + state.people : '') : '';
      try { history.replaceState(null, '', location.pathname + h); } catch (e) {}
      return;
    }
    syncing = true;
    try {
      var res = await ZDApp.api('/api/shopping/state', {
        method: 'PUT',
        body: {
          selected_slugs: state.selected_slugs,
          people: state.people,
          staples_on: state.staples_on,
          bought: state.bought,
        },
      });
      (res.dishes || []).forEach(function (d) { dishCache[d.s] = d; });
      if (res.state) state = Object.assign(state, res.state);
      renderAll();
    } catch (e) {
      ZDApp.toast(e.message);
    } finally {
      syncing = false;
    }
  }

  async function ensureDishLoaded(slug) {
    if (dishCache[slug]) return;
    var res = await ZDApp.api('/api/shopping/dishes?slugs=' + encodeURIComponent(slug));
    (res.dishes || []).forEach(function (d) { dishCache[d.s] = d; });
  }

  async function toggleDish(slug) {
    var idx = state.selected_slugs.indexOf(slug);
    if (idx >= 0) {
      state.selected_slugs.splice(idx, 1);
      statusEl.textContent = '已移除一道菜。';
    } else {
      await ensureDishLoaded(slug);
      state.selected_slugs.push(slug);
      statusEl.textContent = '已加入「' + (dishCache[slug] ? dishCache[slug].n : slug) + '」。';
    }
    renderAll();
    await persistState();
  }

  function syncPickButtons() {
    pickGrid.querySelectorAll('.sl-pick').forEach(function (btn) {
      var on = state.selected_slugs.indexOf(btn.dataset.s) >= 0;
      btn.textContent = on ? '已加入' : '加入';
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.classList.toggle('zd-btn--primary', !on);
      btn.classList.toggle('zd-btn--secondary', on);
      var li = btn.closest('li');
      if (li) li.classList.toggle('sl-on', on);
    });
  }

  async function loadPicker() {
    var q = pickQ.value.trim();
    pickQClear.hidden = !q;
    var p = new URLSearchParams({ page: String(pickPage), pageSize: '12' });
    if (q) p.set('q', q);
    var res = await ZDApp.api('/api/recipes?' + p.toString());
    pickN.textContent = '共 ' + res.total + ' 道（第 ' + res.page + ' / ' + res.totalPages + ' 頁）';
    pickGrid.innerHTML = res.items
      .map(function (d) {
        var on = state.selected_slugs.indexOf(d.slug) >= 0;
        var thumb = d.thumb_url
          ? '<img class="dc-photo" src="' + ZDApp.esc(d.thumb_url) + '" width="640" height="480" alt="' + ZDApp.esc(d.name) + '" loading="lazy">'
          : '';
        return (
          '<li class="dish-card card' + (d.has_photo ? ' has-photo' : '') + (on ? ' sl-on' : '') + '">' +
          '<a href="/recipes/' + ZDApp.esc(d.slug) + '">' + thumb +
          '<p class="zd-kicker">' + ZDApp.esc(d.region_label) + '</p>' +
          '<h3 class="h2 dc-name">' + ZDApp.esc(d.name) + '</h3>' +
          '<p class="zd-small dc-meta">' + ZDApp.esc(d.card_meta) + '</p></a>' +
          '<button type="button" class="zd-btn ' + (on ? 'zd-btn--secondary' : 'zd-btn--primary') + ' sl-pick" data-s="' + ZDApp.esc(d.slug) + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + (on ? '已加入' : '加入') + '</button></li>'
        );
      })
      .join('');
    var ph = '';
    if (res.page > 1) ph += '<button type="button" class="zd-btn zd-btn--secondary" data-p="' + (res.page - 1) + '">上一頁</button>';
    ph += '<span class="zd-small">第 ' + res.page + ' / ' + res.totalPages + ' 頁</span>';
    if (res.page < res.totalPages) ph += '<button type="button" class="zd-btn zd-btn--secondary" data-p="' + (res.page + 1) + '">下一頁</button>';
    pickPager.innerHTML = res.totalPages > 1 ? ph : '';
  }

  // 事件綁定
  chipsEl.addEventListener('click', function (e) {
    var b = e.target.closest('.sl-rm');
    if (b) toggleDish(b.dataset.s);
  });
  pickGrid.addEventListener('click', function (e) {
    var b = e.target.closest('.sl-pick');
    if (b) toggleDish(b.dataset.s);
  });
  pickPager.addEventListener('click', function (e) {
    var b = e.target.closest('button[data-p]');
    if (!b) return;
    pickPage = Number(b.dataset.p);
    loadPicker();
  });
  pickQ.addEventListener('input', function () {
    clearTimeout(pickTimer);
    pickPage = 1;
    pickTimer = setTimeout(loadPicker, 180);
  });
  pickQClear.addEventListener('click', function () {
    pickQ.value = '';
    pickPage = 1;
    loadPicker();
  });
  peopleSel.addEventListener('change', function () {
    state.people = Number(peopleSel.value) || 0;
    renderAll();
    persistState();
  });
  $('sl-clear').addEventListener('click', function () {
    state.selected_slugs = [];
    state.bought = {};
    renderAll();
    persistState();
  });
  listEl.addEventListener('change', function (e) {
    var cb = e.target.closest('.sl-bought');
    if (!cb) return;
    if (cb.checked) state.bought[cb.dataset.ci] = true;
    else delete state.bought[cb.dataset.ci];
    persistState();
  });
  $('sl-staplist').addEventListener('change', function (e) {
    var cb = e.target.closest('.sl-stap');
    if (!cb) return;
    if (cb.checked) state.staples_on[cb.dataset.ci] = true;
    else delete state.staples_on[cb.dataset.ci];
    renderAll();
    persistState();
  });

  customForm.addEventListener('submit', async function (e) {
    e.preventDefault();
    var nameIn = $('sl-custom-name');
    var qtyIn = $('sl-custom-qty');
    var name = nameIn.value.trim();
    if (!name) return;
    if (!ZDApp.isLoggedIn()) {
      customItems.push({ id: 'local-' + Date.now(), name: name, qty: qtyIn.value.trim(), checked: 0 });
      nameIn.value = '';
      qtyIn.value = '';
      renderCustom();
      return;
    }
    try {
      var res = await ZDApp.api('/api/shopping/custom', {
        method: 'POST',
        body: { name: name, qty: qtyIn.value.trim() },
      });
      customItems.push(res.item);
      nameIn.value = '';
      qtyIn.value = '';
      renderCustom();
      ZDApp.toast('已加入「' + name + '」');
    } catch (err) {
      ZDApp.toast(err.message);
    }
  });

  customList.addEventListener('change', async function (e) {
    var cb = e.target.closest('.sl-custom-cb');
    if (!cb) return;
    var id = cb.dataset.id;
    var item = customItems.find(function (x) { return x.id === id; });
    if (item) item.checked = cb.checked ? 1 : 0;
    renderCustom();
    if (ZDApp.isLoggedIn()) {
      try { await ZDApp.api('/api/shopping/custom/' + encodeURIComponent(id), { method: 'PATCH', body: { checked: cb.checked } }); } catch (err) {}
    }
  });

  customList.addEventListener('click', async function (e) {
    var b = e.target.closest('[data-del-custom]');
    if (!b) return;
    var id = b.dataset.delCustom;
    customItems = customItems.filter(function (x) { return x.id !== id; });
    renderCustom();
    if (ZDApp.isLoggedIn()) {
      try { await ZDApp.api('/api/shopping/custom/' + encodeURIComponent(id), { method: 'DELETE' }); } catch (err) {}
    }
  });

  $('sl-clear-bought').addEventListener('click', async function () {
    state.bought = {};
    customItems = customItems.filter(function (x) { return !x.checked; });
    renderAll();
    if (ZDApp.isLoggedIn()) {
      try {
        await ZDApp.api('/api/shopping/clear-bought', { method: 'POST' });
        ZDApp.toast('已清除所有已買項目');
      } catch (err) {
        ZDApp.toast(err.message);
      }
    }
  });

  $('sl-copy').addEventListener('click', function () {
    var data = makeShopData();
    var lines = [];
    if (data.dishes.length) {
      var res = Z.merge(data, state.selected_slugs, state.staples_on, state.people || 0);
      lines.push(Z.toText(data, res, state.bought));
    }
    var unboughtCustom = customItems.filter(function (x) { return !x.checked; });
    if (unboughtCustom.length) {
      lines.push('', '【其他日用品】');
      unboughtCustom.forEach(function (x) { lines.push('□ ' + x.name + (x.qty ? '　' + x.qty : '')); });
    }
    if (!lines.length) {
      $('sl-copymsg').textContent = '清單目前是空的。';
      return;
    }
    if (navigator.clipboard) {
      navigator.clipboard.writeText(lines.join('\n')).then(function () {
        $('sl-copymsg').textContent = '已複製未買清單！';
      });
    }
  });

  async function pullState(silent) {
    if (syncing) return;
    try {
      var res = await ZDApp.api('/api/shopping/state');
      if (res.authenticated) {
        if (silent && res.state.version === state.version) return;
        (res.dishes || []).forEach(function (d) { dishCache[d.s] = d; });
        state = Object.assign(state, res.state);
        customItems = res.custom_items || [];
        renderAll();
      }
    } catch (e) {}
  }

  async function init() {
    try {
      meta = await ZDApp.api('/api/shopping/meta');
      if (ZDApp.isLoggedIn()) {
        await pullState(false);
        // 家庭成員同時逛超市：頁面可見時每 8 秒輕量同步最新勾選
        setInterval(function () {
          if (document.visibilityState === 'visible') pullState(true);
        }, 8000);
      } else {
        // 離線 hash 支援（從食譜頁或一週菜單帶入）
        var pn = /[#&]n=(\d+)/.exec(location.hash || '');
        if (pn) state.people = Number(pn[1]) || 0;
        var m = /[#&]d=([^&]*)/.exec(location.hash || '');
        if (m) {
          state.selected_slugs = m[1].split(',').filter(Boolean);
          if (state.selected_slugs.length) {
            var res = await ZDApp.api('/api/shopping/dishes?slugs=' + encodeURIComponent(state.selected_slugs.join(',')));
            (res.dishes || []).forEach(function (d) { dishCache[d.s] = d; });
          }
        }
        renderAll();
      }
      await loadPicker();
    } catch (e) {
      statusEl.textContent = e.message;
    }
  }

  init();
})();
