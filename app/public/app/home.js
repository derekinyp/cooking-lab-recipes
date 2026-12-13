(function () {
  var finder = document.getElementById('dyn-finder');
  var grid = document.getElementById('dish-grid');
  if (!finder || !grid || !window.ZDApp) return;

  var qIn = document.getElementById('q');
  var qClear = document.getElementById('q-clear');
  var sortSel = document.getElementById('f-sort');
  var quickBtn = document.getElementById('f-quick');
  var quickCountEl = document.getElementById('f-quick-n');
  var favBtn = document.getElementById('f-fav');
  var appliedBar = document.getElementById('applied-bar');
  var resN = document.getElementById('result-n');
  var fboxN = document.getElementById('fbox-n');
  var noneEl = document.getElementById('none-hit');
  var statusEl = document.getElementById('feed-status');
  var sentinelEl = document.getElementById('feed-sentinel');
  var goBtn = document.getElementById('f-go');
  var resetBtn = document.getElementById('f-reset');
  var boxes = Array.prototype.slice.call(finder.querySelectorAll('input[type=checkbox][name]'));

  var PAGE_SIZE = 24;
  var state = {
    page: 1,
    total: 0,
    loaded: 0,
    lastBatchCount: 0,
    hasMore: true,
    loading: false,
    reqSeq: 0,
    timer: null,
    quick: false,
    fav: false,
    basics: { ingredient: '', seasoning: '', technique: '' },
    appliedMeta: [],
  };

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

  function syncPills() {
    if (quickBtn) {
      quickBtn.setAttribute('aria-pressed', state.quick ? 'true' : 'false');
      quickBtn.classList.toggle('is-on', state.quick);
    }
    if (favBtn) {
      favBtn.setAttribute('aria-pressed', state.fav ? 'true' : 'false');
      favBtn.classList.toggle('is-on', state.fav);
    }
  }

  function renderAppliedBar() {
    if (!appliedBar) return;
    var list = state.appliedMeta || [];
    if (!list.length) {
      appliedBar.hidden = true;
      appliedBar.innerHTML = '';
      return;
    }
    appliedBar.hidden = false;
    appliedBar.innerHTML = list
      .map(function (it) {
        return (
          '<span class="applied-chip">已套用：<strong>' +
          ZDApp.esc(it.label) +
          '</strong>' +
          '<button type="button" class="applied-x" data-clear-basic="' +
          ZDApp.esc(it.type) +
          '" aria-label="清除「' +
          ZDApp.esc(it.label) +
          '」條件">✕</button></span>'
        );
      })
      .join('');
  }

  var FACET_KEYS = ['ing', 'course', 'grp', 'tech', 'flavor', 'time'];

  function buildParams(pageNum) {
    var p = new URLSearchParams();
    var q = qIn.value.trim();
    if (q) p.set('q', q);
    if (sortSel && sortSel.value && sortSel.value !== 'default') p.set('sort', sortSel.value);
    if (state.quick) p.set('quick', '30');
    if (state.fav) p.set('fav', '1');
    if (state.basics.ingredient) p.set('ingredient', state.basics.ingredient);
    if (state.basics.seasoning) p.set('seasoning', state.basics.seasoning);
    if (state.basics.technique) p.set('technique', state.basics.technique);

    var groups = {};
    FACET_KEYS.forEach(function (k) {
      groups[k] = [];
    });
    boxes.forEach(function (b) {
      if (b.checked && groups[b.name]) groups[b.name].push(b.value);
    });
    Object.keys(groups).forEach(function (k) {
      if (groups[k].length) p.set(k, groups[k].join(','));
    });
    if (pageNum > 1) p.set('page', String(pageNum));
    p.set('pageSize', String(PAGE_SIZE));
    return p;
  }

  function restoreFromUrl() {
    var p = new URLSearchParams(location.search);
    if (p.get('q')) qIn.value = p.get('q');
    if (sortSel && p.get('sort')) sortSel.value = p.get('sort');
    var qk = p.get('quick') || p.get('maxHandsOn') || '';
    if (qk === '30' || qk === '1' || qk === 'true' || Number(qk) > 0) state.quick = true;
    if (p.get('fav') === '1') state.fav = true;
    // 舊網址 /?collection=家常精選：靜默忽略，保持正常瀏覽不壞掉
    state.basics.ingredient = (p.get('ingredient') || '').trim();
    state.basics.seasoning = (p.get('seasoning') || '').trim();
    state.basics.technique = (p.get('technique') || '').trim();
    FACET_KEYS.forEach(function (k) {
      var vals = (p.get(k) || '').split(',').filter(Boolean);
      vals.forEach(function (v) {
        var b = boxOf(k, v);
        if (b) {
          b.checked = true;
          syncTree(b);
        }
      });
    });
    syncPills();
  }

  function updateNoneHit() {
    if (!noneEl) return;
    noneEl.hidden = state.total > 0;
    if (state.total > 0) return;
    var hasOther =
      Boolean(qIn.value.trim()) ||
      state.quick ||
      Boolean(state.basics.ingredient || state.basics.seasoning || state.basics.technique) ||
      boxes.some(function (b) { return b.checked; });
    noneEl.textContent =
      state.fav && !hasOther
        ? '目前還沒有收藏的菜，點菜名右側的星星就能收藏。'
        : '找不到相符的菜，試試少打幾個字，或清除篩選。';
  }

  function updateCountUi() {
    updateNoneHit();
    resN.textContent = '找到 ' + state.total + ' 道';
    var nSel = boxes.filter(function (b) {
      return b.checked;
    }).length;
    fboxN.textContent = nSel ? '已選 ' + nSel + ' 項，剩 ' + state.total + ' 道' : '';
    if (goBtn) goBtn.textContent = '看結果（' + state.total + ' 道）';
    updateFeedStatus();
    updatePreloadObserver();
  }

  function removeCardFromFavList(slug) {
    if (!state.fav || !slug) return;
    var cards = grid.querySelectorAll('.dish-card');
    var removed = false;
    for (var i = 0; i < cards.length; i++) {
      if (cards[i].getAttribute('data-slug') === slug) {
        cards[i].remove();
        removed = true;
      }
    }
    if (!removed) return;
    state.total = Math.max(0, state.total - 1);
    state.loaded = Math.max(0, Math.min(state.loaded - 1, grid.children.length));
    state.lastBatchCount = Math.max(0, state.lastBatchCount - 1);
    if (!state.hasMore) state.total = grid.children.length;
    updateCountUi();
    if (state.hasMore && grid.children.length < PAGE_SIZE) {
      checkScrollFallback();
    }
  }

  function updateFeedStatus() {
    if (!statusEl) return;
    if (state.loading) {
      statusEl.textContent = '載入中…';
      statusEl.hidden = false;
      return;
    }
    if (state.total === 0) {
      statusEl.textContent = '';
      statusEl.hidden = true;
      return;
    }
    if (!state.hasMore) {
      statusEl.textContent = '已顯示全部 ' + state.total + ' 道家常菜';
      statusEl.hidden = false;
      return;
    }
    statusEl.textContent = '';
    statusEl.hidden = true;
  }

  async function fetchPage(pageNum, append, pushUrl) {
    if (append && (state.loading || !state.hasMore)) return;
    var seq = ++state.reqSeq;
    state.loading = true;
    if (append) updateFeedStatus();

    var params = buildParams(pageNum);
    qClear.hidden = !qIn.value.trim();
    if (pushUrl) {
      var clean = new URLSearchParams(params);
      clean.delete('pageSize');
      clean.delete('page');
      var qs = clean.toString();
      history.replaceState(null, '', qs ? '/?' + qs : '/');
    }

    try {
      // 「我的收藏」：僅限已開通登入者
      var apiParams = new URLSearchParams(params);
      if (state.fav && !(ZDApp.isActive && ZDApp.isActive())) {
        apiParams.delete('fav');
        apiParams.set('slugs', '');
      }
      var data = await ZDApp.api('/api/recipes?' + apiParams.toString());
      // 競態保護：若使用者在請求回來前已切換條件，丟棄舊結果
      if (seq !== state.reqSeq) return;

      var cardsHtml = (data.items || [])
        .map(function (d) {
          return ZDApp.cardHtml(d, { favBtn: true });
        })
        .join('');
      if (append) {
        grid.insertAdjacentHTML('beforeend', cardsHtml);
      } else {
        grid.innerHTML = cardsHtml;
      }
      ZDApp.syncMenuButtons(grid);
      if (ZDApp.syncFavButtons) ZDApp.syncFavButtons(grid);

      var batchCount = (data.items || []).length;
      state.page = data.page || pageNum;
      state.total = data.total || 0;
      state.loaded = append ? state.loaded + batchCount : batchCount;
      state.lastBatchCount = batchCount;
      state.hasMore = Boolean(data.hasMore) && state.loaded < state.total && batchCount > 0;
      state.appliedMeta = Array.isArray(data.appliedFilters) ? data.appliedFilters : [];
      state.loading = false;

      renderAppliedBar();
      if (quickCountEl && typeof data.quickCount === 'number') {
        quickCountEl.textContent = String(data.quickCount);
      }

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

      updateCountUi();
      // 若使用者已捲動至預載門檻附近或哨兵已進入視口，立即續載下一批
      if (state.hasMore && (window.scrollY > 0 || (sentinelEl && sentinelEl.getBoundingClientRect().top <= window.innerHeight))) {
        checkScrollFallback();
      }
    } catch (e) {
      if (seq !== state.reqSeq) return;
      state.loading = false;
      updateFeedStatus();
      ZDApp.toast(e.message);
    }
  }

  function resetAndRun(pushUrl) {
    state.page = 1;
    state.loaded = 0;
    state.lastBatchCount = 0;
    state.hasMore = true;
    state.loading = false;
    if (io && observedCard) {
      io.unobserve(observedCard);
      observedCard = null;
    }
    return fetchPage(1, false, pushUrl);
  }

  function loadNext() {
    if (state.loading || !state.hasMore) return;
    fetchPage(state.page + 1, true, false);
  }

  // 取得背景預載目標卡：定位在最新一批已載卡片約一半的位置，讓使用者滑到約 50% 就提前抓下一批
  function getPreloadTarget() {
    var cards = grid.children;
    if (!cards.length) return null;
    var batchLen = state.lastBatchCount > 0 ? state.lastBatchCount : Math.min(PAGE_SIZE, cards.length);
    var offset = Math.max(1, Math.ceil(batchLen / 2));
    var idx = Math.max(0, cards.length - offset);
    return cards[idx] || null;
  }

  var io = null;
  var observedCard = null;
  function updatePreloadObserver() {
    if (!io) return;
    if (observedCard) {
      io.unobserve(observedCard);
      observedCard = null;
    }
    if (!state.hasMore) return;
    var target = getPreloadTarget();
    if (target) {
      observedCard = target;
      io.observe(target);
    }
  }

  function checkScrollFallback() {
    if (state.loading || !state.hasMore) return;
    var target = getPreloadTarget();
    if (target) {
      var trect = target.getBoundingClientRect();
      if (trect.top <= window.innerHeight + 200) {
        loadNext();
        return;
      }
    }
    if (sentinelEl) {
      var rect = sentinelEl.getBoundingClientRect();
      if (rect.top <= window.innerHeight + 600) {
        loadNext();
      }
    }
  }

  // Infinite Scroll：以 IntersectionObserver 監看倒數約一半卡片位置＋底部哨兵，並輔以 scroll 檢查
  if (sentinelEl) {
    if (typeof IntersectionObserver === 'function') {
      io = new IntersectionObserver(
        function (entries) {
          for (var i = 0; i < entries.length; i++) {
            if (entries[i].isIntersecting) {
              loadNext();
              break;
            }
          }
        },
        { rootMargin: '0px 0px 200px 0px' }
      );
      io.observe(sentinelEl);
    }
    var scrollTick = false;
    window.addEventListener(
      'scroll',
      function () {
        if (scrollTick) return;
        scrollTick = true;
        requestAnimationFrame(function () {
          scrollTick = false;
          checkScrollFallback();
        });
      },
      { passive: true }
    );
  }

  qIn.addEventListener('input', function () {
    clearTimeout(state.timer);
    state.timer = setTimeout(function () {
      resetAndRun(true);
    }, 180);
  });
  qClear.addEventListener('click', function () {
    qIn.value = '';
    resetAndRun(true);
    qIn.focus();
  });
  if (sortSel) {
    sortSel.addEventListener('change', function () {
      resetAndRun(true);
    });
  }
  if (quickBtn) {
    quickBtn.addEventListener('click', function () {
      state.quick = !state.quick;
      syncPills();
      resetAndRun(true);
    });
  }
  if (favBtn) {
    favBtn.addEventListener('click', function () {
      ZDApp.authReady().then(function () {
        if (!state.fav && ZDApp.requireActive && !ZDApp.requireActive('查看我的收藏')) return;
        state.fav = !state.fav;
        syncPills();
        resetAndRun(true);
      });
    });
  }
  if (appliedBar) {
    appliedBar.addEventListener('click', function (e) {
      var btn = e.target.closest && e.target.closest('[data-clear-basic]');
      if (!btn) return;
      var type = btn.getAttribute('data-clear-basic');
      if (type && type in state.basics) {
        state.basics[type] = '';
        resetAndRun(true);
      }
    });
  }
  boxes.forEach(function (b) {
    b.addEventListener('change', function () {
      syncTree(b);
      resetAndRun(true);
    });
  });
  if (goBtn) {
    goBtn.addEventListener('click', function () {
      document.getElementById('fbox').open = false;
      grid.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }
  if (resetBtn) {
    resetBtn.addEventListener('click', function () {
      boxes.forEach(function (b) {
        b.checked = false;
        b.indeterminate = false;
      });
      state.quick = false;
      state.fav = false;
      state.basics.ingredient = '';
      state.basics.seasoning = '';
      state.basics.technique = '';
      syncPills();
      resetAndRun(true);
    });
  }

  // 收藏星星按鈕事件委派（涵蓋首屏 SSR 與無限捲動後續載入的卡片）
  grid.addEventListener('click', function (e) {
    var btn = e.target.closest && e.target.closest('[data-fav-toggle]');
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    if (btn.disabled) return;
    var slug = btn.getAttribute('data-fav-toggle');
    if (!slug) return;
    btn.disabled = true;
    ZDApp.toggleFav(slug)
      .then(function (on) {
        if (on === null) return;
        if (on) {
          ZDApp.toast('已加入個人收藏');
        } else {
          ZDApp.toast('已取消收藏');
          if (state.fav) {
            removeCardFromFavList(slug);
          }
        }
      })
      .catch(function () {})
      .then(function () {
        btn.disabled = false;
      });
  });

  if (ZDApp.onFavChange) {
    ZDApp.onFavChange(function (ev) {
      if (!state.fav || !ev) return;
      if (ev.slug && ev.isFav === false) {
        removeCardFromFavList(ev.slug);
      } else if (ev.external) {
        // 跨分頁或 bfcache 返回時，移除已取消收藏的卡片
        Array.prototype.slice.call(grid.querySelectorAll('.dish-card[data-slug]')).forEach(function (card) {
          var s = card.getAttribute('data-slug');
          if (s && !ZDApp.isFav(s)) removeCardFromFavList(s);
        });
      }
    });
  }

  restoreFromUrl();
  resetAndRun(false);
  ZDApp.authReady().then(function (au) {
    var active = ZDApp.isActive ? ZDApp.isActive() : Boolean(au && au.authenticated);
    if (active && sortSel && !sortSel.querySelector('option[value="cooked"]')) {
      var opt = document.createElement('option');
      opt.value = 'cooked';
      opt.textContent = '我最常煮';
      sortSel.appendChild(opt);
      var p = new URLSearchParams(location.search);
      if (p.get('sort') === 'cooked') {
        sortSel.value = 'cooked';
        resetAndRun(false);
        return;
      }
    }
    if (active && state.fav) {
      resetAndRun(false);
    }
  });
})();
