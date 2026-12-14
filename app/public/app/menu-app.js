/* 菜單卡：檢視已挑好的菜、調整每道菜份數、合併依賣場分區的採買清單。
 * 沒有挑菜器或搜尋篩選（挑菜回首頁）。
 * 登入：沿用家庭共享 /api/shopping/state 與 /api/shopping/custom；未登入：localStorage（zd_menu_card_v1）。
 * 同時將 shopping_meta、單菜資料快取於 localStorage，離線（如超市地下室）時仍可完整呈現。 */
(function () {
  var root = document.getElementById('mc-app');
  var Z = window.ZDShop;
  if (!root || !Z || !window.ZDApp) return;

  var $ = function (id) { return document.getElementById(id); };
  var listEl = $('mc-list');
  var emptyEl = $('mc-empty');
  var clearBtn = $('mc-clear');
  var batchWrapEl = $('mc-batch-ppl');
  var batchDecBtn = $('mc-batch-dec');
  var batchValEl = $('mc-batch-val');
  var batchIncBtn = $('mc-batch-inc');
  var batchApplyBtn = $('mc-batch-apply');
  var countEl = $('mc-n');
  var statusEl = $('mc-status');
  var shopCountEl = $('mc-shopn');
  var syncMetaEl = $('mc-sync-meta');
  var hideWrapEl = $('mc-hide-wrap');
  var hideBoughtEl = $('mc-hide-bought');
  var scaleEl = $('mc-scale');
  var groupsEl = $('mc-groups');
  var stapBox = $('mc-stapbox');
  var stapCountEl = $('mc-stapn');
  var stapListEl = $('mc-staplist');
  var customForm = $('mc-custom-form');
  var customName = $('mc-custom-name');
  var customQty = $('mc-custom-qty');
  var customListEl = $('mc-custom-list');
  var restockEl = $('mc-restock');
  var restockMsgEl = $('mc-restock-msg');
  var restockBtn = $('mc-restock-btn');
  var copyBtn = $('mc-copy');
  var clearBoughtBtn = $('mc-clear-bought');
  var copyMsgEl = $('mc-copymsg');
  var hhKickerEl = $('mc-hh-kicker');
  var syncIntroEl = $('mc-sync-intro');

  var META_CACHE_KEY = 'zd_mc_meta_cache_v1';
  var DISHES_CACHE_KEY = 'zd_mc_dishes_cache_v1';
  var CARDS_CACHE_KEY = 'zd_mc_cards_cache_v1';
  var FRIDGE_DATA_CACHE_KEY = 'zd_mc_fridge_data_cache_v1';
  var FRIDGE_LS_KEY = 'zd_fridge_v2';

  var meta = ZDApp.store.json(META_CACHE_KEY, null);
  var shopDishMap = ZDApp.store.json(DISHES_CACHE_KEY, {}) || {};
  var cardMap = ZDApp.store.json(CARDS_CACHE_KEY, {}) || {};
  var lastMerged = null;
  var lastEffectiveBought = {};
  var lastBoughtFreshKeys = [];
  var hideBought = false;
  var batchPeople = 2;
  var cachedFridgeData = ZDApp.store.json(FRIDGE_DATA_CACHE_KEY, null);
  var fridgeItems = [];
  var fridgeLoadedFromServer = false;

  function readGuestFridgeItems() {
    var arr = ZDApp.store.json(FRIDGE_LS_KEY, []);
    if (!Array.isArray(arr)) return [];
    if (ZDApp.normalizeFridgeNames) return ZDApp.normalizeFridgeNames(arr);
    return arr.filter(function (x) { return typeof x === 'string' && x.trim(); });
  }

  function currentFridgeItems() {
    if (ZDApp.isLoggedIn() || fridgeLoadedFromServer) return fridgeItems;
    return readGuestFridgeItems();
  }

  // 若有同名調味料（例如 ing/chicken_powder 與 ing/chicken_bouillon 皆叫「雞精」），顯示前合併為一列，避免重複出現
  function dedupeSameNameSeasonings(res) {
    if (!res) return;
    var shownNames = Object.create(null);
    (res.groups || []).forEach(function (g) {
      if (g.mode !== 1) return;
      var byName = Object.create(null);
      var mergedItems = [];
      g.items.forEach(function (r) {
        var existing = byName[r.name];
        if (existing) {
          existing.opt = existing.opt && r.opt;
          (r.dishes || []).forEach(function (d) {
            if (existing.dishes.indexOf(d) < 0) existing.dishes.push(d);
          });
        } else {
          byName[r.name] = r;
          mergedItems.push(r);
          shownNames[r.name] = r;
        }
      });
      g.items = mergedItems;
    });
    if (Array.isArray(res.staples)) {
      var seenStaple = Object.create(null);
      var cleanStaples = [];
      res.staples.forEach(function (r) {
        if (shownNames[r.name]) {
          var target = shownNames[r.name];
          (r.dishes || []).forEach(function (d) {
            if (target.dishes.indexOf(d) < 0) target.dishes.push(d);
          });
          return;
        }
        if (seenStaple[r.name]) {
          var prev = seenStaple[r.name];
          (r.dishes || []).forEach(function (d) {
            if (prev.dishes.indexOf(d) < 0) prev.dishes.push(d);
          });
          return;
        }
        seenStaple[r.name] = r;
        cleanStaples.push(r);
      });
      res.staples = cleanStaples;
    }
  }

  function say(msg) {
    if (statusEl) statusEl.textContent = msg || '';
  }

  function saveDishCaches() {
    ZDApp.store.set(DISHES_CACHE_KEY, JSON.stringify(shopDishMap));
    ZDApp.store.set(CARDS_CACHE_KEY, JSON.stringify(cardMap));
  }

  // 判斷是否為生鮮品項：排除家裡常備（con.s）、調味料／油品／香辛料／湯底等（mode === 1）以及乾貨
  function isFreshItem(metaData, group, row) {
    if (!metaData || !group || !row) return false;
    if (group.mode === 1) return false;
    if (group.cat === '乾貨') return false;
    var con = Z.conOf(metaData, row.ci);
    if (con && con.s) return false;
    return true;
  }

  // 同後端 fridge.ts 的 entryForKey：未登入時把生鮮食材代號對應到清冰箱項目名稱
  function entryForKey(fdata, key) {
    if (!fdata || !Array.isArray(fdata.con) || !Array.isArray(fdata.entries)) return null;
    var con = null;
    for (var i = 0; i < fdata.con.length; i++) {
      if (fdata.con[i].k === key) { con = fdata.con[i]; break; }
    }
    if (!con) return null;
    var cands = fdata.entries.filter(function (e) { return e.cv && e.cv.indexOf(key) >= 0; });
    if (!cands.length) return null;
    for (var j = 0; j < cands.length; j++) {
      if (cands[j].n === con.n) return cands[j].n;
    }
    cands.sort(function (a, b) { return a.cv.length - b.cv.length || b.p - a.p; });
    return cands[0].n;
  }

  function peopleOf(st, slug) {
    if (st.people && st.people[slug] >= 1) return st.people[slug];
    var d = shopDishMap[slug];
    if (d && d.sv >= 1) return Math.round(d.sv);
    var c = cardMap[slug];
    if (c && c.servings >= 1) return Math.round(c.servings);
    return 2;
  }

  async function ensureDishData(slugs) {
    var missShop = [];
    var missCard = [];
    slugs.forEach(function (s) {
      if (!shopDishMap[s]) missShop.push(s);
      if (!cardMap[s]) missCard.push(s);
    });
    var jobs = [];
    var updated = false;
    if (missShop.length) {
      jobs.push(
        ZDApp.api('/api/shopping/dishes?slugs=' + encodeURIComponent(missShop.join(',')))
          .then(function (res) {
            (res.dishes || []).forEach(function (d) {
              if (d && d.s) {
                shopDishMap[d.s] = d;
                updated = true;
              }
            });
          })
          .catch(function () {})
      );
    }
    if (missCard.length) {
      jobs.push(
        ZDApp.api('/api/recipes?pageSize=60&slugs=' + encodeURIComponent(missCard.join(',')))
          .then(function (res) {
            (res.items || []).forEach(function (it) {
              if (it && it.slug) {
                cardMap[it.slug] = it;
                updated = true;
              }
            });
          })
          .catch(function () {})
      );
    }
    if (jobs.length) await Promise.all(jobs);
    if (updated) saveDishCaches();
  }

  function computeDefaultBatchPeople(st) {
    var slugs = (st && st.slugs) || [];
    if (!slugs.length) return 2;
    var counts = Object.create(null);
    var order = [];
    slugs.forEach(function (slug) {
      var n = peopleOf(st, slug);
      if (!(n in counts)) {
        counts[n] = 0;
        order.push(n);
      }
      counts[n]++;
    });
    var best = order[0];
    var bestCnt = counts[best];
    for (var i = 1; i < order.length; i++) {
      var val = order[i];
      if (counts[val] > bestCnt) {
        best = val;
        bestCnt = counts[val];
      }
    }
    return Math.min(60, Math.max(1, Math.round(best) || 2));
  }

  function renderBatchControl(hasDishes) {
    if (!batchWrapEl) return;
    batchWrapEl.hidden = !hasDishes;
    if (!hasDishes) return;
    var n = Math.min(60, Math.max(1, Math.round(Number(batchPeople)) || 2));
    batchPeople = n;
    if (batchValEl) batchValEl.textContent = n + ' 人份';
    if (batchDecBtn) batchDecBtn.disabled = n <= 1;
    if (batchIncBtn) batchIncBtn.disabled = n >= 60;
    if (batchApplyBtn) batchApplyBtn.setAttribute('aria-label', '將菜單卡全部菜色設為 ' + n + ' 人份');
  }

  function renderDishes(st) {
    var slugs = st.slugs || [];
    if (countEl) countEl.textContent = slugs.length ? '（' + slugs.length + ' 道）' : '';
    if (emptyEl) emptyEl.hidden = slugs.length > 0;
    if (clearBtn) clearBtn.hidden = slugs.length === 0;
    if (listEl) listEl.hidden = slugs.length === 0;
    batchPeople = computeDefaultBatchPeople(st);
    renderBatchControl(slugs.length > 0);

    if (!listEl) return;
    listEl.innerHTML = slugs
      .map(function (slug) {
        var d = shopDishMap[slug];
        var c = cardMap[slug];
        var name = (c && c.name) || (d && d.n) || slug;
        var ppl = peopleOf(st, slug);
        var thumb = c && c.thumb_url
          ? '<img class="mc-thumb" src="' + ZDApp.esc(c.thumb_url) + '" width="96" height="72" alt="' + ZDApp.esc(name) + '" decoding="async" loading="lazy">'
          : '<div class="mc-thumb mc-thumb--empty" aria-hidden="true"></div>';
        var subParts = [];
        if (c && c.region_label) subParts.push(c.region_label);
        if (d && d.sv) subParts.push('原食譜 ' + d.sv + ' 人份');
        var subHtml = subParts.length ? '<span class="mc-dish-sub">' + ZDApp.esc(subParts.join('・')) + '</span>' : '';
        return (
          '<li class="mc-item" data-slug="' + ZDApp.esc(slug) + '">' +
          '<a class="mc-dish" href="/recipes/' + ZDApp.esc(slug) + '">' +
          thumb +
          '<span class="mc-dish-info"><span class="mc-dish-name">' + ZDApp.esc(name) + '</span>' + subHtml + '</span>' +
          '</a>' +
          '<div class="mc-item-ctrls">' +
          '<div class="mc-ppl" role="group" aria-label="' + ZDApp.esc(name) + ' 份數">' +
          '<button type="button" class="mc-ppl-b" data-step="-1" data-slug="' + ZDApp.esc(slug) + '" aria-label="減少 ' + ZDApp.esc(name) + ' 份數"' + (ppl <= 1 ? ' disabled' : '') + '>−</button>' +
          '<span class="mc-ppl-v" data-ppl="' + ZDApp.esc(slug) + '">' + ppl + ' 人份</span>' +
          '<button type="button" class="mc-ppl-b" data-step="1" data-slug="' + ZDApp.esc(slug) + '" aria-label="增加 ' + ZDApp.esc(name) + ' 份數"' + (ppl >= 60 ? ' disabled' : '') + '>＋</button>' +
          '</div>' +
          '<button type="button" class="zd-btn zd-btn--secondary mc-rm" data-rm="' + ZDApp.esc(slug) + '" aria-label="移除 ' + ZDApp.esc(name) + '">移除</button>' +
          '</div>' +
          '</li>'
        );
      })
      .join('');
  }

  function renderShopping(st) {
    var slugs = st.slugs || [];
    var au = ZDApp.getAuth ? ZDApp.getAuth() : { authenticated: false, offline: false };
    if (syncMetaEl) {
      if (au.offline) syncMetaEl.textContent = '離線模式（本機清單）';
      else syncMetaEl.textContent = ZDApp.isLoggedIn() ? '家庭雲端同步中' : '存在本機瀏覽器';
    }
    if (!slugs.length) {
      lastMerged = null;
      lastEffectiveBought = {};
      lastBoughtFreshKeys = [];
      if (shopCountEl) shopCountEl.textContent = '';
      if (hideWrapEl) hideWrapEl.hidden = true;
      if (scaleEl) scaleEl.hidden = true;
      if (groupsEl) {
        groupsEl.innerHTML = '<p class="finder-tip">菜單卡目前沒有菜色；先到<a href="/">食譜庫</a>挑幾道菜，就會自動整理出採買清單。</p>';
      }
      if (stapBox) stapBox.hidden = true;
      if (stapListEl) stapListEl.innerHTML = '';
      if (restockEl) restockEl.hidden = true;
      return;
    }

    if (!meta) {
      lastMerged = null;
      lastEffectiveBought = {};
      lastBoughtFreshKeys = [];
      if (groupsEl) {
        groupsEl.innerHTML = '<p class="finder-tip">目前離線且尚未快取食材字典，連上網路後會自動補齊採買清單。</p>';
      }
      if (restockEl) restockEl.hidden = true;
      return;
    }

    var dishes = [];
    var dishPeople = {};
    slugs.forEach(function (s) {
      if (shopDishMap[s]) dishes.push(shopDishMap[s]);
      dishPeople[s] = peopleOf(st, s);
    });

    var merged = ZDApp.shopMerge(Z, meta, dishes, slugs, st.staples || {}, 0, dishPeople);
    dedupeSameNameSeasonings(merged.res);
    lastMerged = merged;

    var fridgeIndex = ZDApp.buildFridgeIndex
      ? ZDApp.buildFridgeIndex(cachedFridgeData, currentFridgeItems())
      : { concepts: {}, names: {}, count: 0 };

    if (scaleEl) {
      scaleEl.hidden = false;
      scaleEl.textContent = '已依各道菜設定的人數自動換算並合併相同食材。';
    }

    var totalItems = 0;
    var visibleGroups = 0;
    var boughtFreshKeys = [];
    var boughtFreshCount = 0;
    var boughtMap = st.bought || {};
    var effectiveBought = {};

    var groupsHtml = merged.res.groups
      .map(function (g) {
        // 已勾選品項（含冰箱已有預設自動打勾者）自動排到該分區最後（沉底），未勾選保持原順序
        var unchecked = [];
        var checked = [];
        g.items.forEach(function (r) {
          totalItems++;
          var fresh = isFreshItem(meta, g, r);
          var inFridge = ZDApp.fridgeMatchRow ? ZDApp.fridgeMatchRow(fridgeIndex, merged.data, r) : false;
          // 冰箱已有項目預設自動打勾，除非使用者明確手動取消（boughtMap[r.ci] === false）
          var isDone = inFridge ? boughtMap[r.ci] !== false : boughtMap[r.ci] === true;
          var isAutoFridge = inFridge && boughtMap[r.ci] !== false && boughtMap[r.ci] !== true;
          if (isDone) effectiveBought[r.ci] = true;
          // 只有原本不在冰箱、使用者勾為已買的生鮮才計入待入庫
          if (isDone && fresh && !inFridge) {
            boughtFreshCount++;
            ZDApp.rowKeys(merged.data, r).forEach(function (k) {
              if (boughtFreshKeys.indexOf(k) < 0) boughtFreshKeys.push(k);
            });
          }
          (isDone ? checked : unchecked).push({ r: r, checked: isDone, fresh: fresh, inFridge: inFridge, autoFridge: isAutoFridge });
        });

        var ordered = unchecked.concat(checked);
        var visibleInGroup = ordered.filter(function (entry) { return !(hideBought && entry.checked); }).length;
        if (visibleInGroup > 0) visibleGroups++;

        var rowsHtml = ordered
          .map(function (entry) {
            var r = entry.r;
            var isDone = entry.checked;
            var ut = Z.usesText(r);
            var sub = ut
              ? '<span class="sl-uses">' + ZDApp.esc(ut) + '</span>'
              : '<span class="sl-for">用在：' + ZDApp.esc(r.dishes.join('、')) + '</span>';
            var amt = Z.amountText(merged.data, r);
            var rowHide = hideBought && isDone ? ' hidden' : '';
            var fridgeBadge = entry.inFridge ? '<span class="sl-fridge-have">冰箱已有・請確認</span>' : '';
            return (
              '<li class="sl-row' + (isDone ? ' is-bought' : '') + (entry.inFridge ? ' is-in-fridge' : '') + '" data-fresh="' + (entry.fresh ? '1' : '0') + '"' + (entry.inFridge ? ' data-in-fridge="1"' : '') + (entry.autoFridge ? ' data-auto-fridge="1"' : '') + rowHide + '>' +
              '<label>' +
              '<input type="checkbox" data-bought="' + ZDApp.esc(r.ci) + '"' + (entry.inFridge ? ' data-in-fridge="1"' : '') + (isDone ? ' checked' : '') + '>' +
              '<span class="sl-name">' +
              '<span class="sl-nm-row"><span class="sl-nm">' + ZDApp.esc(r.name + (r.opt ? '（可省）' : '')) + '</span>' + fridgeBadge + '</span>' +
              sub +
              '</span>' +
              '</label>' +
              (amt ? '<span class="ing-qty sl-amt">' + ZDApp.esc(amt) + '</span>' : '') +
              '</li>'
            );
          })
          .join('');
        var groupHide = visibleInGroup === 0 ? ' hidden' : '';
        return '<div class="shop-g" data-cat="' + ZDApp.esc(g.cat) + '"' + groupHide + '><h3 class="ing-h">' + ZDApp.esc(g.cat) + '</h3><ul class="shop-list">' + rowsHtml + '</ul></div>';
      })
      .join('');

    lastEffectiveBought = effectiveBought;

    if (hideWrapEl) hideWrapEl.hidden = totalItems === 0;
    if (groupsEl) {
      if (!groupsHtml) {
        groupsEl.innerHTML = '<p class="finder-tip">這幾道菜的材料都在下方常備調味料裡。</p>';
      } else if (hideBought && visibleGroups === 0) {
        groupsEl.innerHTML = '<div class="shop-groups">' + groupsHtml + '</div><p class="finder-tip">這一輪採買項目都已勾選買齊。</p>';
      } else {
        groupsEl.innerHTML = '<div class="shop-groups">' + groupsHtml + '</div>';
      }
    }
    if (shopCountEl) shopCountEl.textContent = totalItems ? '（' + totalItems + ' 種）' : '';

    // 常備調味料（保留「⊕ 家裡常備的先不列（N 樣）」語感）
    var staples = merged.res.staples || [];
    if (stapBox) stapBox.hidden = staples.length === 0;
    if (stapCountEl) stapCountEl.textContent = staples.length ? '（' + staples.length + ' 樣）' : '';
    if (stapListEl) {
      stapListEl.innerHTML = staples
        .map(function (r) {
          var on = !!(st.staples && st.staples[r.ci]);
          return (
            '<li class="sl-row">' +
            '<label>' +
            '<input type="checkbox" class="sl-stap" data-staple="' + ZDApp.esc(r.ci) + '"' + (on ? ' checked' : '') + '>' +
            '<span class="sl-name">' +
            '<span class="sl-nm">' + ZDApp.esc(r.name) + '</span>' +
            '<span class="sl-for">用在：' + ZDApp.esc(r.dishes.join('、')) + '</span>' +
            '</span>' +
            '</label>' +
            '</li>'
          );
        })
        .join('');
    }

    // 生鮮入庫主按鈕（帶動態數字；N=0 時 disabled；不含常備調味與乾貨）
    lastBoughtFreshKeys = boughtFreshKeys;
    if (restockEl && restockBtn) {
      restockEl.hidden = false;
      restockBtn.dataset.freshCount = String(boughtFreshCount);
      if (boughtFreshCount > 0) {
        restockBtn.disabled = false;
        restockBtn.textContent = '把已買的 ' + boughtFreshCount + ' 樣生鮮入庫';
        if (restockMsgEl) {
          restockMsgEl.textContent = '只會把已勾選的 ' + boughtFreshCount + ' 樣生鮮收進清冰箱（不含常備調味與乾貨）。';
        }
      } else {
        restockBtn.disabled = true;
        restockBtn.textContent = '先勾選買到的生鮮';
        if (restockMsgEl) {
          restockMsgEl.textContent = '勾選買到的生鮮品項後，就能一次收進清冰箱（不含常備調味與乾貨）。';
        }
      }
    }
    fitShoppingAmounts();
  }

  // 2026-12-14：份量太長、和名稱同一行會把名稱欄壓成直排或凸出卡片時，把份量移到名稱下方靠右
  function fitShoppingAmounts() {
    if (!groupsEl) return;
    var rows = groupsEl.querySelectorAll('.shop-list li.sl-row');
    Array.prototype.forEach.call(rows, function (row) { row.classList.remove('sl-amt-below'); });
    Array.prototype.forEach.call(rows, function (row) {
      var amt = row.querySelector('.sl-amt');
      var label = row.querySelector('label');
      if (!amt || !label) return;
      var rr = row.getBoundingClientRect();
      if (!rr.width) return;
      var cs = getComputedStyle(row);
      var innerRight = rr.right - (parseFloat(cs.paddingRight) || 0) - (parseFloat(cs.borderRightWidth) || 0);
      var ar = amt.getBoundingClientRect();
      var nameEl = label.querySelector('.sl-nm') || label;
      var squeezed = nameEl.getBoundingClientRect().width < 56;
      if (ar.right > innerRight + 0.5 || squeezed) row.classList.add('sl-amt-below');
    });
  }
  var fitShopTimer = null;
  window.addEventListener('resize', function () {
    clearTimeout(fitShopTimer);
    fitShopTimer = setTimeout(fitShoppingAmounts, 120);
  });

  function getCustomItems(st) {
    return ZDApp.isLoggedIn() ? (ZDApp.menuCard.customRemote() || []) : (st.custom || []);
  }

  function renderCustom(st) {
    if (!customListEl) return;
    var items = getCustomItems(st);
    if (!items.length) {
      customListEl.innerHTML = '';
      return;
    }
    var unchecked = items.filter(function (it) { return !it.checked; });
    var checked = items.filter(function (it) { return Boolean(it.checked); });
    customListEl.innerHTML = unchecked
      .concat(checked)
      .map(function (it) {
        var isDone = Boolean(it.checked);
        var rowHide = hideBought && isDone ? ' hidden' : '';
        return (
          '<li class="sl-row app-custom-row' + (isDone ? ' is-checked is-bought' : '') + '" data-cid="' + ZDApp.esc(it.id) + '"' + rowHide + '>' +
          '<label>' +
          '<input type="checkbox" data-custom-chk="' + ZDApp.esc(it.id) + '"' + (isDone ? ' checked' : '') + '>' +
          '<span class="sl-name"><span class="sl-nm">' + ZDApp.esc(it.name) + '</span></span>' +
          '</label>' +
          (it.qty ? '<span class="ing-qty sl-amt">' + ZDApp.esc(it.qty) + '</span>' : '') +
          '<button type="button" class="app-del-btn" data-custom-del="' + ZDApp.esc(it.id) + '" aria-label="刪除 ' + ZDApp.esc(it.name) + '">刪除</button>' +
          '</li>'
        );
      })
      .join('');
  }

  function renderAll(st) {
    st = st || ZDApp.menuCard.get();
    renderDishes(st);
    renderShopping(st);
    renderCustom(st);
  }

  // ---------- 事件處理 ----------
  if (listEl) {
    listEl.addEventListener('click', function (e) {
      var stepBtn = e.target.closest('[data-step]');
      if (stepBtn && !stepBtn.disabled) {
        var slug = stepBtn.dataset.slug;
        var delta = Number(stepBtn.dataset.step);
        var st = ZDApp.menuCard.get();
        var next = Math.min(60, Math.max(1, peopleOf(st, slug) + delta));
        ZDApp.menuCard.setPeople(slug, next);
        return;
      }
      var rmBtn = e.target.closest('[data-rm]');
      if (rmBtn) {
        var rmSlug = rmBtn.dataset.rm;
        var name = (cardMap[rmSlug] && cardMap[rmSlug].name) || (shopDishMap[rmSlug] && shopDishMap[rmSlug].n) || rmSlug;
        ZDApp.menuCard.remove(rmSlug).then(function () {
          say('已從菜單卡移除「' + name + '」。');
        });
      }
    });
  }

  // 批次人份控制：全部設為 − N 人份 + 並按「套用」一次套用到菜單卡所有菜色
  if (batchDecBtn) {
    batchDecBtn.addEventListener('click', function () {
      if (batchPeople <= 1) return;
      batchPeople = Math.max(1, batchPeople - 1);
      renderBatchControl(true);
    });
  }
  if (batchIncBtn) {
    batchIncBtn.addEventListener('click', function () {
      if (batchPeople >= 60) return;
      batchPeople = Math.min(60, batchPeople + 1);
      renderBatchControl(true);
    });
  }
  if (batchApplyBtn) {
    batchApplyBtn.addEventListener('click', function () {
      var st = ZDApp.menuCard.get();
      if (!st.slugs.length) return;
      var target = Math.min(60, Math.max(1, Math.round(Number(batchPeople)) || 2));
      batchApplyBtn.disabled = true;
      ZDApp.menuCard
        .setAllPeople(target)
        .then(function (changed) {
          var msg = changed
            ? '已將全部 ' + st.slugs.length + ' 道菜設為 ' + target + ' 人份。'
            : '全部 ' + st.slugs.length + ' 道菜已是 ' + target + ' 人份。';
          say(msg);
          ZDApp.showToast(changed ? '已全部設為 ' + target + ' 人份' : '全部已是 ' + target + ' 人份', { timeout: 2600 });
        })
        .catch(function () {})
        .then(function () {
          batchApplyBtn.disabled = false;
        });
    });
  }

  // 清空菜單卡：先清空，底部浮動條提供 8 秒內「復原」（完整還原菜色、份數與勾選）
  if (clearBtn) {
    clearBtn.addEventListener('click', function () {
      var prev = ZDApp.menuCard.get();
      if (!prev.slugs.length) return;
      ZDApp.menuCard.clear().then(function () {
        say('已清空菜單卡。');
        ZDApp.showToast('已清空菜單卡', {
          actionLabel: '復原',
          timeout: 8000,
          onAction: function () {
            ZDApp.menuCard.restore(prev).then(function () {
              say('已復原菜單卡。');
            });
          },
        });
      });
    });
  }

  if (hideBoughtEl) {
    hideBoughtEl.addEventListener('change', function () {
      hideBought = Boolean(hideBoughtEl.checked);
      renderAll(ZDApp.menuCard.get());
    });
  }

  if (groupsEl) {
    groupsEl.addEventListener('change', function (e) {
      var cb = e.target.closest('[data-bought]');
      if (!cb) return;
      ZDApp.menuCard.setBought(cb.dataset.bought, cb.checked, { inFridge: cb.dataset.inFridge === '1' });
    });
  }

  if (stapListEl) {
    stapListEl.addEventListener('change', function (e) {
      var cb = e.target.closest('[data-staple]');
      if (!cb) return;
      var ci = cb.dataset.staple;
      ZDApp.menuCard.setStaple(ci, cb.checked).then(function () {
        var again = stapListEl.querySelector('[data-staple="' + ci + '"]');
        if (again) again.focus();
      });
    });
  }

  if (customForm) {
    customForm.addEventListener('submit', async function (e) {
      e.preventDefault();
      var name = customName.value.trim();
      var qty = customQty.value.trim();
      if (!name) return;
      if (ZDApp.isLoggedIn()) {
        try {
          await ZDApp.api('/api/shopping/custom', { method: 'POST', body: { name: name, qty: qty } });
          customName.value = '';
          customQty.value = '';
          await ZDApp.menuCard.refresh();
          ZDApp.showToast('已加入「' + name + '」');
        } catch (err) {
          ZDApp.showToast(err.message);
        }
      } else {
        var st = ZDApp.menuCard.get();
        var next = (st.custom || []).concat([{ id: 'loc-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6), name: name, qty: qty, checked: false }]);
        ZDApp.menuCard.saveLocalCustom(next);
        customName.value = '';
        customQty.value = '';
        renderCustom(ZDApp.menuCard.get());
        ZDApp.showToast('已加入「' + name + '」');
      }
    });
  }

  if (customListEl) {
    customListEl.addEventListener('change', async function (e) {
      var cb = e.target.closest('[data-custom-chk]');
      if (!cb) return;
      var id = cb.dataset.customChk;
      if (ZDApp.isLoggedIn()) {
        try {
          await ZDApp.api('/api/shopping/custom/' + encodeURIComponent(id), { method: 'PATCH', body: { checked: cb.checked } });
          await ZDApp.menuCard.refresh();
        } catch (err) {
          ZDApp.showToast(err.message);
        }
      } else {
        var next = (ZDApp.menuCard.get().custom || []).map(function (it) {
          return it.id === id ? Object.assign({}, it, { checked: cb.checked }) : it;
        });
        ZDApp.menuCard.saveLocalCustom(next);
        renderCustom(ZDApp.menuCard.get());
      }
    });
    customListEl.addEventListener('click', async function (e) {
      var btn = e.target.closest('[data-custom-del]');
      if (!btn) return;
      var id = btn.dataset.customDel;
      if (ZDApp.isLoggedIn()) {
        try {
          await ZDApp.api('/api/shopping/custom/' + encodeURIComponent(id), { method: 'DELETE' });
          await ZDApp.menuCard.refresh();
        } catch (err) {
          ZDApp.showToast(err.message);
        }
      } else {
        var next = (ZDApp.menuCard.get().custom || []).filter(function (it) { return it.id !== id; });
        ZDApp.menuCard.saveLocalCustom(next);
        renderCustom(ZDApp.menuCard.get());
      }
    });
  }

  // 把已買的生鮮入庫（僅生鮮，不含常備調味／乾貨；登入同步家庭冰箱，未登入存本機並寫入時間）
  if (restockBtn) {
    restockBtn.addEventListener('click', async function () {
      if (!lastBoughtFreshKeys.length) return;
      restockBtn.disabled = true;
      try {
        if (ZDApp.isLoggedIn()) {
          var res = await ZDApp.api('/api/fridge/restock', { method: 'POST', body: { keys: lastBoughtFreshKeys } });
          var added = res.added || [];
          if (Array.isArray(res.items)) {
            fridgeItems = res.items.slice();
            fridgeLoadedFromServer = true;
          }
          if (added.length) {
            ZDApp.fridgeTimes.touchMany(added);
            ZDApp.showToast('已收進家庭冰箱：' + added.join('、'), { actionLabel: '看清冰箱', actionHref: '/fridge' });
          } else {
            ZDApp.showToast('這幾樣生鮮都已經在冰箱裡了。', { actionLabel: '看清冰箱', actionHref: '/fridge' });
          }
        } else {
          if (!cachedFridgeData) {
            var frRes = await ZDApp.api('/api/fridge/state');
            cachedFridgeData = frRes && frRes.data ? frRes.data : null;
            if (cachedFridgeData) ZDApp.store.set(FRIDGE_DATA_CACHE_KEY, JSON.stringify(cachedFridgeData));
          }
          if (!cachedFridgeData) throw new Error('暫時無法載入冰箱食材資料');
          var curItems = ZDApp.store.json(FRIDGE_LS_KEY, []);
          if (!Array.isArray(curItems)) curItems = [];
          var localAdded = [];
          lastBoughtFreshKeys.forEach(function (k) {
            var nm = entryForKey(cachedFridgeData, k);
            if (nm && curItems.indexOf(nm) < 0 && localAdded.indexOf(nm) < 0) localAdded.push(nm);
          });
          if (localAdded.length) {
            var nextItems = curItems.concat(localAdded).slice(0, 80);
            ZDApp.store.set(FRIDGE_LS_KEY, JSON.stringify(nextItems));
            ZDApp.fridgeTimes.touchMany(localAdded);
            ZDApp.showToast('已收進冰箱：' + localAdded.join('、'), { actionLabel: '看清冰箱', actionHref: '/fridge' });
          } else {
            ZDApp.showToast('這幾樣生鮮已在冰箱，或屬辛香料無須入庫。', { actionLabel: '看清冰箱', actionHref: '/fridge' });
          }
        }
      } catch (err) {
        ZDApp.showToast(err.message || '生鮮入庫失敗');
      } finally {
        renderShopping(ZDApp.menuCard.get());
      }
    });
  }

  if (copyBtn) {
    copyBtn.addEventListener('click', function () {
      var st = ZDApp.menuCard.get();
      var parts = [];
      if (lastMerged) {
        parts.push(Z.toText(lastMerged.data, lastMerged.res, lastEffectiveBought));
      }
      var customUnchecked = getCustomItems(st).filter(function (it) { return !it.checked; });
      if (customUnchecked.length) {
        parts.push('', '【其他日用品】');
        customUnchecked.forEach(function (it) {
          parts.push('□ ' + it.name + (it.qty ? '　' + it.qty : ''));
        });
      }
      var text = parts.join('\n').trim();
      if (!text) {
        if (copyMsgEl) copyMsgEl.textContent = '目前沒有可複製的項目。';
        return;
      }
      var done = function () {
        if (copyMsgEl) copyMsgEl.textContent = '已複製，可以貼到備忘錄或傳給家人。';
      };
      var fail = function () {
        if (copyMsgEl) copyMsgEl.textContent = '這個瀏覽器不能自動複製，請長按選取。';
      };
      if (navigator.clipboard) navigator.clipboard.writeText(text).then(done, fail);
      else fail();
    });
  }

  if (clearBoughtBtn) {
    clearBoughtBtn.addEventListener('click', async function () {
      if (ZDApp.isLoggedIn()) {
        try {
          await ZDApp.api('/api/shopping/clear-bought', { method: 'POST' });
          await ZDApp.menuCard.refresh();
          ZDApp.showToast('已清除已買勾選');
        } catch (err) {
          ZDApp.showToast(err.message);
        }
      } else {
        var st = ZDApp.menuCard.get();
        var nextCustom = (st.custom || []).filter(function (it) { return !it.checked; });
        ZDApp.menuCard.saveLocalCustom(nextCustom);
        await ZDApp.menuCard.clearBought();
        ZDApp.showToast('已清除已買勾選');
      }
    });
  }

  ZDApp.menuCard.onChange(function (st) {
    ensureDishData(st.slugs || []).then(function () {
      renderAll(ZDApp.menuCard.get());
    });
  });

  function syncHeaderAndBootDishes() {
    var au = ZDApp.getAuth ? ZDApp.getAuth() : { authenticated: false };
    if (au.authenticated && au.household) {
      if (hhKickerEl) hhKickerEl.textContent = '・' + au.household.name + '共享';
      if (syncIntroEl) syncIntroEl.hidden = true;
    } else if (syncIntroEl) {
      syncIntroEl.hidden = false;
    }
    var updatedDishes = false;
    (ZDApp.menuCard.dishes() || []).forEach(function (d) {
      if (d && d.s) {
        shopDishMap[d.s] = d;
        updatedDishes = true;
      }
    });
    if (updatedDishes) saveDishCaches();
  }

  async function loadFridgeState() {
    var boot = ZDApp.getBoot ? ZDApp.getBoot() : null;
    if (boot && boot.auth && boot.auth.authenticated && boot.fridge && Array.isArray(boot.fridge.items)) {
      fridgeItems = ZDApp.normalizeFridgeNames ? ZDApp.normalizeFridgeNames(boot.fridge.items) : boot.fridge.items.slice();
      fridgeLoadedFromServer = true;
    }
    try {
      var frRes = await ZDApp.api('/api/fridge/state');
      if (frRes && frRes.data) {
        cachedFridgeData = frRes.data;
        ZDApp.store.set(FRIDGE_DATA_CACHE_KEY, JSON.stringify(cachedFridgeData));
      }
      if (frRes && (frRes.authenticated || ZDApp.isLoggedIn()) && Array.isArray(frRes.items)) {
        fridgeItems = ZDApp.normalizeFridgeNames ? ZDApp.normalizeFridgeNames(frRes.items) : frRes.items.slice();
        fridgeLoadedFromServer = true;
      }
    } catch (e) {}
  }

  async function init() {
    try {
      // 若 Worker 已內嵌 #zd-boot，第一時間同步渲染（含冰箱狀態），不先空白再跳
      var boot = ZDApp.getBoot ? ZDApp.getBoot() : null;
      if (boot && boot.auth && boot.auth.authenticated) {
        if (boot.fridge && Array.isArray(boot.fridge.items)) {
          fridgeItems = boot.fridge.items.slice();
          fridgeLoadedFromServer = true;
        }
        syncHeaderAndBootDishes();
        renderAll(ZDApp.menuCard.get());
      }

      await ZDApp.menuCard.ready();
      syncHeaderAndBootDishes();

      // 並行抓最新 shopping_meta 與冰箱資料／庫存（離線時沿用 localStorage 快取）
      await Promise.all([
        ZDApp.api('/api/shopping/meta')
          .then(function (freshMeta) {
            if (freshMeta && freshMeta.cats) {
              meta = freshMeta;
              ZDApp.store.set(META_CACHE_KEY, JSON.stringify(meta));
            }
          })
          .catch(function () {}),
        loadFridgeState(),
      ]);

      var st = ZDApp.menuCard.get();
      await ensureDishData(st.slugs || []);
      renderAll(st);
    } catch (e) {
      say(e.message || '菜單卡資料載入失敗');
    }
  }

  init();
})();
