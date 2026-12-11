(function () {
  var finder = document.getElementById('dyn-finder');
  var grid = document.getElementById('dish-grid');
  if (!finder || !grid || !window.ZDApp) return;

  var qIn = document.getElementById('q');
  var qClear = document.getElementById('q-clear');
  var sortSel = document.getElementById('f-sort');
  var favBox = document.getElementById('f-fav');
  var resN = document.getElementById('result-n');
  var fboxN = document.getElementById('fbox-n');
  var noneEl = document.getElementById('none-hit');
  var pagerEl = document.getElementById('pager');
  var goBtn = document.getElementById('f-go');
  var resetBtn = document.getElementById('f-reset');
  var boxes = Array.prototype.slice.call(finder.querySelectorAll('input[type=checkbox][name]'));

  var state = { page: 1, timer: null };

  function parentVal(v) {
    var i = v.indexOf('/');
    return i > 0 ? v.slice(0, i) : '';
  }
  function parentNames() {
    var o = {};
    boxes.forEach(function (b) {
      if (b.name !== 'grp') return;
      var p = parentVal(b.value);
      if (p) o[p] = 1;
    });
    return o;
  }
  function kidsOf(p) {
    return boxes.filter(function (b) {
      return b.name === 'grp' && b.value.indexOf(p + '/') === 0;
    });
  }
  function boxOf(name, val) {
    for (var i = 0; i < boxes.length; i++) {
      if (boxes[i].name === name && boxes[i].value === val) return boxes[i];
    }
    return null;
  }
  function syncTree(from) {
    var P = parentNames();
    if (from && from.name === 'grp' && P[from.value]) {
      var on = from.checked;
      kidsOf(from.value).forEach(function (k) {
        k.checked = on;
      });
      from.indeterminate = false;
    }
    Object.keys(P).forEach(function (p) {
      var pb = boxOf('grp', p);
      if (!pb) return;
      var ks = kidsOf(p);
      var n = ks.filter(function (k) {
        return k.checked;
      }).length;
      if (n === 0) {
        pb.checked = false;
        pb.indeterminate = false;
      } else if (n === ks.length) {
        pb.checked = true;
        pb.indeterminate = false;
      } else {
        pb.checked = false;
        pb.indeterminate = true;
      }
    });
  }

  var FACET_KEYS = ['ing', 'course', 'grp', 'tech', 'flavor', 'time', 'col'];
  // 網址參數：收錄標籤對外叫 collection（例如 /?collection=家常精選）
  var PARAM = { col: 'collection' };

  function buildParams() {
    var p = new URLSearchParams();
    var q = qIn.value.trim();
    if (q) p.set('q', q);
    if (sortSel && sortSel.value && sortSel.value !== 'default') p.set('sort', sortSel.value);
    if (favBox && favBox.checked) p.set('fav', '1');
    var groups = {};
    FACET_KEYS.forEach(function (k) {
      groups[k] = [];
    });
    boxes.forEach(function (b) {
      if (b.checked && groups[b.name]) groups[b.name].push(b.value);
    });
    Object.keys(groups).forEach(function (k) {
      if (groups[k].length) p.set(PARAM[k] || k, groups[k].join(','));
    });
    if (state.page > 1) p.set('page', String(state.page));
    p.set('pageSize', '24');
    return p;
  }

  function restoreFromUrl() {
    var p = new URLSearchParams(location.search);
    if (p.get('q')) qIn.value = p.get('q');
    if (sortSel && p.get('sort')) sortSel.value = p.get('sort');
    if (favBox && p.get('fav') === '1') favBox.checked = true;
    FACET_KEYS.forEach(function (k) {
      var vals = (p.get(PARAM[k] || k) || '').split(',').filter(Boolean);
      vals.forEach(function (v) {
        var b = boxOf(k, v);
        if (b) {
          b.checked = true;
          syncTree(b);
        }
      });
    });
    state.page = Math.max(1, Number(p.get('page') || 1) || 1);
  }

  function cardHtml(d) {
    var thumb = d.thumb_url
      ? '<img class="dc-photo" src="' + ZDApp.esc(d.thumb_url) + '" width="640" height="480" alt="' + ZDApp.esc(d.name) + '" decoding="async" loading="lazy">'
      : '';
    var badges = '';
    if (d.is_favorite) badges += ' ★';
    var pick = (d.collections || []).indexOf('家常精選') >= 0 ? '<span class="zd-signal tag tag-pick">家常精選</span>' : '';
    if (d.cook_count > 0) badges += ' ・煮過 ' + d.cook_count + ' 次';
    var kicker = d.region_label + (d.course ? '・' + d.course : '') + badges;
    var meta = d.card_meta + (d.variant_count > 0 ? '・含 ' + d.variant_count + ' 種變化做法' : '');
    return (
      '<li class="dish-card card' + (d.has_photo ? ' has-photo' : '') + '" data-slug="' + ZDApp.esc(d.slug) + '">' +
      '<a href="/recipes/' + ZDApp.esc(d.slug) + '">' +
      thumb +
      '<p class="zd-kicker">' + ZDApp.esc(kicker) + '</p>' +
      '<h2 class="h2 dc-name">' + ZDApp.esc(d.name) + '</h2>' +
      '<p class="dc-tag">' + ZDApp.tagHtml(d.time_tag) + pick + '</p>' +
      '<p class="dc-intro">' + ZDApp.esc(d.card_text) + '</p>' +
      '<p class="zd-small dc-meta">' + ZDApp.esc(meta) + '</p>' +
      '<p class="zd-small dc-hit"' + (d.why ? '' : ' hidden') + '>' + ZDApp.esc(d.why || '') + '</p>' +
      '</a></li>'
    );
  }

  function renderPager(page, totalPages) {
    if (totalPages <= 1) {
      pagerEl.innerHTML = '';
      return;
    }
    var html = '';
    if (page > 1) html += '<button type="button" class="zd-btn zd-btn--secondary" data-p="' + (page - 1) + '">上一頁</button>';
    var start = Math.max(1, page - 2);
    var end = Math.min(totalPages, page + 2);
    for (var i = start; i <= end; i++) {
      html +=
        '<button type="button" class="zd-btn zd-btn--secondary' +
        (i === page ? ' is-cur' : '') +
        '" data-p="' +
        i +
        '">' +
        i +
        '</button>';
    }
    if (page < totalPages) html += '<button type="button" class="zd-btn zd-btn--secondary" data-p="' + (page + 1) + '">下一頁</button>';
    pagerEl.innerHTML = html;
  }

  async function run(pushUrl) {
    var params = buildParams();
    qClear.hidden = !qIn.value.trim();
    if (pushUrl) {
      var clean = new URLSearchParams(params);
      clean.delete('pageSize');
      var qs = clean.toString();
      history.replaceState(null, '', qs ? '/?' + qs : '/');
    }
    try {
      var data = await ZDApp.api('/api/recipes?' + params.toString());
      grid.innerHTML = data.items.map(cardHtml).join('');
      noneEl.hidden = data.total > 0;
      resN.textContent = '找到 ' + data.total + ' 道（第 ' + data.page + ' / ' + data.totalPages + ' 頁）';
      var nSel = boxes.filter(function (b) {
        return b.checked && b.name !== 'col';
      }).length;
      fboxN.textContent = nSel ? '已選 ' + nSel + ' 項，剩 ' + data.total + ' 道' : '';
      if (goBtn) goBtn.textContent = '看結果（' + data.total + ' 道）';

      // 更新各分類選項的即時件數
      boxes.forEach(function (b) {
        var cnt = (data.facetCounts && data.facetCounts[b.name] && data.facetCounts[b.name][b.value]) || 0;
        var lab = b.parentNode;
        var span = lab.querySelector('.fopt-n');
        if (span) span.textContent = String(cnt);
        lab.classList.toggle('on', b.checked);
        lab.classList.toggle('part', !!b.indeterminate);
        lab.classList.toggle('zero', cnt === 0);
      });

      renderPager(data.page, data.totalPages);
    } catch (e) {
      ZDApp.toast(e.message);
    }
  }

  qIn.addEventListener('input', function () {
    clearTimeout(state.timer);
    state.page = 1;
    state.timer = setTimeout(function () {
      run(true);
    }, 180);
  });
  qClear.addEventListener('click', function () {
    qIn.value = '';
    state.page = 1;
    run(true);
    qIn.focus();
  });
  if (sortSel)
    sortSel.addEventListener('change', function () {
      state.page = 1;
      run(true);
    });
  if (favBox)
    favBox.addEventListener('change', function () {
      state.page = 1;
      run(true);
    });
  boxes.forEach(function (b) {
    b.addEventListener('change', function () {
      syncTree(b);
      state.page = 1;
      run(true);
    });
  });
  if (goBtn)
    goBtn.addEventListener('click', function () {
      document.getElementById('fbox').open = false;
      grid.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  if (resetBtn)
    resetBtn.addEventListener('click', function () {
      boxes.forEach(function (b) {
        b.checked = false;
        b.indeterminate = false;
      });
      if (favBox) favBox.checked = false;
      state.page = 1;
      run(true);
    });
  pagerEl.addEventListener('click', function (e) {
    var b = e.target.closest('button[data-p]');
    if (!b) return;
    state.page = Number(b.dataset.p);
    run(true);
    grid.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  restoreFromUrl();
  run(false);
})();
