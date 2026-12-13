/* 菜單卡：檢視已挑好的菜、調整每道菜份數、合併依賣場分區的採買清單。
 * 沒有挑菜器或搜尋篩選（挑菜回首頁）。
 * 登入：沿用家庭共享 /api/shopping/state 與 /api/shopping/custom；未登入：localStorage（zd_menu_card_v1）。 */
(function () {
  var root = document.getElementById('mc-app');
  var Z = window.ZDShop;
  if (!root || !Z || !window.ZDApp) return;

  var $ = function (id) { return document.getElementById(id); };
  var listEl = $('mc-list');
  var emptyEl = $('mc-empty');
  var clearBtn = $('mc-clear');
  var countEl = $('mc-n');
  var statusEl = $('mc-status');
  var shopSec = $('mc-shop');
  var shopCountEl = $('mc-shopn');
  var syncMetaEl = $('mc-sync-meta');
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

  var meta = null;
  var shopDishMap = {};
  var cardMap = {};
  var lastMerged = null;
  var lastBoughtKeys = [];

  function say(msg) {
    if (statusEl) statusEl.textContent = msg || '';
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
    if (missShop.length) {
      jobs.push(
        ZDApp.api('/api/shopping/dishes?slugs=' + encodeURIComponent(missShop.join(',')))
          .then(function (res) {
            (res.dishes || []).forEach(function (d) {
              if (d && d.s) shopDishMap[d.s] = d;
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
              if (it && it.slug) cardMap[it.slug] = it;
            });
          })
          .catch(function () {})
      );
    }
    if (jobs.length) await Promise.all(jobs);
  }

  function renderDishes(st) {
    var slugs = st.slugs || [];
    if (countEl) countEl.textContent = slugs.length ? '（' + slugs.length + ' 道）' : '';
    if (emptyEl) emptyEl.hidden = slugs.length > 0;
    if (clearBtn) clearBtn.hidden = slugs.length === 0;
    if (listEl) listEl.hidden = slugs.length === 0;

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
    if (syncMetaEl) {
      syncMetaEl.textContent = ZDApp.isLoggedIn() ? '家庭雲端同步中' : '存在本機瀏覽器';
    }
    if (!meta || !slugs.length) {
      lastMerged = null;
      lastBoughtKeys = [];
      if (shopCountEl) shopCountEl.textContent = '';
      if (scaleEl) scaleEl.hidden = true;
      if (groupsEl) {
        groupsEl.innerHTML = '<p class="finder-tip">菜單卡目前沒有菜色；先到<a href="/">食譜庫</a>挑幾道菜，就會自動整理出採買清單。</p>';
      }
      if (stapBox) stapBox.hidden = true;
      if (stapListEl) stapListEl.innerHTML = '';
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
    lastMerged = merged;

    if (scaleEl) {
      scaleEl.hidden = false;
      scaleEl.textContent = '已依各道菜設定的人數自動換算並合併相同食材。';
    }

    var totalItems = 0;
    var boughtFreshKeys = [];
    var boughtFreshCount = 0;
    var boughtMap = st.bought || {};

    var groupsHtml = merged.res.groups
      .map(function (g) {
        var rowsHtml = g.items
          .map(function (r) {
            totalItems++;
            var checked = !!boughtMap[r.ci];
            if (checked) {
              boughtFreshCount++;
              ZDApp.rowKeys(merged.data, r).forEach(function (k) {
                if (boughtFreshKeys.indexOf(k) < 0) boughtFreshKeys.push(k);
              });
            }
            var ut = Z.usesText(r);
            var sub = ut
              ? '<span class="sl-uses">' + ZDApp.esc(ut) + '</span>'
              : '<span class="sl-for">用在：' + ZDApp.esc(r.dishes.join('、')) + '</span>';
            var amt = Z.amountText(merged.data, r);
            return (
              '<li class="sl-row">' +
              '<label>' +
              '<input type="checkbox" data-bought="' + ZDApp.esc(r.ci) + '"' + (checked ? ' checked' : '') + '>' +
              '<span class="sl-name">' +
              '<span class="sl-nm">' + ZDApp.esc(r.name + (r.opt ? '（可省）' : '')) + '</span>' +
              sub +
              '</span>' +
              '</label>' +
              (amt ? '<span class="ing-qty sl-amt">' + ZDApp.esc(amt) + '</span>' : '') +
              '</li>'
            );
          })
          .join('');
        return '<div class="shop-g"><h3 class="ing-h">' + ZDApp.esc(g.cat) + '</h3><ul class="shop-list">' + rowsHtml + '</ul></div>';
      })
      .join('');

    if (groupsEl) {
      groupsEl.innerHTML = groupsHtml ? '<div class="shop-groups">' + groupsHtml + '</div>' : '<p class="finder-tip">這幾道菜的材料都在下方常備調味料裡。</p>';
    }
    if (shopCountEl) shopCountEl.textContent = totalItems ? '（' + totalItems + ' 種）' : '';

    // 常備調味料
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

    // 採買回補冰箱（登入可用）
    lastBoughtKeys = boughtFreshKeys;
    if (restockEl) {
      var showRestock = ZDApp.isLoggedIn() && boughtFreshCount > 0;
      restockEl.hidden = !showRestock;
      if (showRestock && restockMsgEl) {
        restockMsgEl.textContent = '已勾選 ' + boughtFreshCount + ' 樣買好的材料，可以把其中的生鮮主料一次放進家庭冰箱。';
      }
    }
  }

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
    customListEl.innerHTML = items
      .map(function (it) {
        var checked = Boolean(it.checked);
        return (
          '<li class="sl-row app-custom-row' + (checked ? ' is-checked' : '') + '" data-cid="' + ZDApp.esc(it.id) + '">' +
          '<label>' +
          '<input type="checkbox" data-custom-chk="' + ZDApp.esc(it.id) + '"' + (checked ? ' checked' : '') + '>' +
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

  if (clearBtn) {
    clearBtn.addEventListener('click', function () {
      ZDApp.menuCard.clear().then(function () {
        say('已清空菜單卡。');
      });
    });
  }

  if (groupsEl) {
    groupsEl.addEventListener('change', function (e) {
      var cb = e.target.closest('[data-bought]');
      if (!cb) return;
      ZDApp.menuCard.setBought(cb.dataset.bought, cb.checked);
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
          ZDApp.toast('已加入「' + name + '」');
        } catch (err) {
          ZDApp.toast(err.message);
        }
      } else {
        var st = ZDApp.menuCard.get();
        var next = (st.custom || []).concat([{ id: 'loc-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6), name: name, qty: qty, checked: false }]);
        ZDApp.menuCard.saveLocalCustom(next);
        customName.value = '';
        customQty.value = '';
        renderCustom(ZDApp.menuCard.get());
        ZDApp.toast('已加入「' + name + '」');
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
          ZDApp.toast(err.message);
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
          ZDApp.toast(err.message);
        }
      } else {
        var next = (ZDApp.menuCard.get().custom || []).filter(function (it) { return it.id !== id; });
        ZDApp.menuCard.saveLocalCustom(next);
        renderCustom(ZDApp.menuCard.get());
      }
    });
  }

  if (restockBtn) {
    restockBtn.addEventListener('click', async function () {
      if (!ZDApp.isLoggedIn() || !lastBoughtKeys.length) return;
      restockBtn.disabled = true;
      try {
        var res = await ZDApp.api('/api/fridge/restock', { method: 'POST', body: { keys: lastBoughtKeys } });
        if (res.added && res.added.length) {
          ZDApp.toast('已放進家庭冰箱：' + res.added.join('、'));
        } else {
          ZDApp.toast('買到的生鮮主料都已經在冰箱裡了。');
        }
      } catch (err) {
        ZDApp.toast(err.message);
      } finally {
        restockBtn.disabled = false;
      }
    });
  }

  if (copyBtn) {
    copyBtn.addEventListener('click', function () {
      var st = ZDApp.menuCard.get();
      var parts = [];
      if (lastMerged) {
        parts.push(Z.toText(lastMerged.data, lastMerged.res, st.bought || {}));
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
          ZDApp.toast('已清除已買勾選');
        } catch (err) {
          ZDApp.toast(err.message);
        }
      } else {
        var st = ZDApp.menuCard.get();
        var nextCustom = (st.custom || []).filter(function (it) { return !it.checked; });
        ZDApp.menuCard.saveLocalCustom(nextCustom);
        await ZDApp.menuCard.clearBought();
        ZDApp.toast('已清除已買勾選');
      }
    });
  }

  ZDApp.menuCard.onChange(function (st) {
    ensureDishData(st.slugs || []).then(function () {
      renderAll(ZDApp.menuCard.get());
    });
  });

  async function init() {
    try {
      var res = await Promise.all([ZDApp.menuCard.ready(), ZDApp.api('/api/shopping/meta')]);
      meta = res[1];
      (ZDApp.menuCard.dishes() || []).forEach(function (d) {
        if (d && d.s) shopDishMap[d.s] = d;
      });
      var st = ZDApp.menuCard.get();
      await ensureDishData(st.slugs || []);
      renderAll(st);
    } catch (e) {
      say(e.message || '菜單卡資料載入失敗');
    }
  }

  init();
})();
