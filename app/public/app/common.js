(function (root) {
  var toastTimer = null;
  // link（選填）：{ href, text }，例如加入菜單卡後的「看菜單卡」
  function toast(msg, link) {
    var el = document.getElementById('zd-toast');
    if (!el) return;
    el.textContent = msg;
    if (link && link.href) {
      var a = document.createElement('a');
      a.href = link.href;
      a.className = 'zd-toast-link';
      a.textContent = link.text || '前往';
      el.appendChild(document.createTextNode(' '));
      el.appendChild(a);
    }
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.hidden = true;
    }, link ? 5000 : 2800);
  }

  async function api(url, opts) {
    var init = Object.assign({ credentials: 'same-origin', headers: {} }, opts || {});
    if (init.body && typeof init.body !== 'string') {
      init.headers['content-type'] = 'application/json';
      init.body = JSON.stringify(init.body);
    }
    var res = await fetch(url, init);
    var data = await res.json().catch(function () {
      return {};
    });
    if (!res.ok) {
      var err = new Error(data.error || '請求失敗（HTTP ' + res.status + '）');
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  var TAGS = {
    quick: ['平日可做（30 分鐘內）', 'ok'],
    mid: ['30–60 分鐘', 'na'],
    long: ['1 小時以上', 'na'],
  };

  function tagHtml(tag) {
    var t = TAGS[tag] || TAGS.long;
    return '<span class="zd-signal zd-signal--' + t[1] + ' tag">' + esc(t[0]) + '</span>';
  }

  function isLoggedIn() {
    return document.body && document.body.dataset.loggedIn === '1';
  }

  // 買菜清單合併：每道菜可以有自己的人數（一週菜單各天人數加總）。
  // 做法：把那道菜的「食譜份量」換成「食譜份量 ÷ 要做的人數」，再用 1 人份去換算，比例就剛好是「要做的人數 ÷ 食譜份量」。
  // 沒有指定人數的菜照清單上選的人數（選「照原食譜份量」就不換算）。
  function shopMerge(Z, meta, dishes, slugs, staplesOn, people, dishPeople) {
    var dp = dishPeople || {};
    var perDish = slugs.some(function (s) { return dp[s]; });
    if (!perDish) {
      var d0 = Object.assign({}, meta, { dishes: dishes });
      return { data: d0, res: Z.merge(d0, slugs, staplesOn, people || 0), perDish: false };
    }
    var cl = dishes.map(function (d) {
      if (!d.sv) return d;
      var p = dp[d.s] || people || 0;
      return Object.assign({}, d, { sv: p ? d.sv / p : 1 });
    });
    var data = Object.assign({}, meta, { dishes: cl });
    var res = Z.merge(data, slugs, staplesOn, 1);
    res.n = 0;
    res.scaled = true;
    return { data: data, res: res, perDish: true };
  }

  // 一列材料對應的材料鍵（合併行把每一種形態的鍵都算進來，例如蔥、蔥白、蔥綠）
  function rowKeys(data, r) {
    var keys = [r.ci];          // r.ci 就是穩定的食材代號（ing/xxx）
    if (r.grp) r.grp.m.forEach(function (k) { if (keys.indexOf(k) < 0) keys.push(k); });
    return keys;
  }

  // ---------------- 本機儲存小工具 ----------------
  function lsGet(k) {
    try {
      return localStorage.getItem(k);
    } catch (e) {
      return null;
    }
  }
  function lsSet(k, v) {
    try {
      localStorage.setItem(k, v);
    } catch (e) {}
  }
  function lsDel(k) {
    try {
      localStorage.removeItem(k);
    } catch (e) {}
  }
  function lsJson(k, fallback) {
    try {
      var v = JSON.parse(lsGet(k) || 'null');
      return v == null ? fallback : v;
    } catch (e) {
      return fallback;
    }
  }
  function isObj(o) {
    return o && typeof o === 'object' && !Array.isArray(o);
  }

  // ---------------- 菜單卡：登入存家庭雲端（/api/shopping/state），未登入存本機 zd_menu_card_v1 ----------------
  // 資料形狀：{ slugs: [菜], people: { 菜: 份數 }, bought: { 食材代號: true }, staples: { 食材代號: true }, custom: [自訂項目（只有未登入時存這裡）] }
  var MC_KEY = 'zd_menu_card_v1';
 var MC_REV_KEY = 'zd_menu_card_rev_v1';
  var DEFAULT_PEOPLE = 2;
  var mc = { state: normMc({}), dishes: [], loadP: null, chain: Promise.resolve(), pending: 0, listeners: [], customRemote: [] };

  function normMc(o) {
    o = o || {};
    var slugs = [];
    (Array.isArray(o.slugs) ? o.slugs : []).forEach(function (s) {
      if (typeof s === 'string' && s && slugs.indexOf(s) < 0) slugs.push(s);
    });
    var people = {};
    if (isObj(o.people)) {
      Object.keys(o.people).forEach(function (s) {
        var n = Math.round(Number(o.people[s]));
        if (slugs.indexOf(s) >= 0 && n >= 1) people[s] = Math.min(60, n);
      });
    }
    return {
      slugs: slugs.slice(0, 60),
      people: people,
      bought: isObj(o.bought) ? o.bought : {},
      staples: isObj(o.staples) ? o.staples : {},
      custom: Array.isArray(o.custom) ? o.custom : [],
    };
  }
  function readMcLocal() {
    return normMc(lsJson(MC_KEY, {}));
  }
  function writeMcLocal() {
    lsSet(MC_KEY, JSON.stringify(mc.state));
  }
  function applyServerMc(res) {
    var st = (res && res.state) || {};
    var keepCustom = mc.state.custom;
    mc.state = normMc({
      slugs: st.selected_slugs,
      people: st.dish_people,
      bought: st.bought,
      staples: st.staples_on,
      custom: keepCustom,
    });
    if (res && res.dishes) mc.dishes = res.dishes;
    if (res && res.custom_items) mc.customRemote = res.custom_items;
  }
  function mcBody() {
    return {
      selected_slugs: mc.state.slugs,
      dish_people: mc.state.people,
      bought: mc.state.bought,
      staples_on: mc.state.staples,
    };
  }
  function updateBadges() {
    if (typeof document === 'undefined') return;
    var n = mc.state.slugs.length;
    try { if (root.__ZD_MENU_COUNT__ !== n) document.dispatchEvent(new CustomEvent('cooking:menu-updated', { detail: { count: n } })); } catch (e) {}
    root.__ZD_MENU_COUNT__ = n;
    document.querySelectorAll('[data-menu-count]').forEach(function (b) {
      b.textContent = String(n);
      b.hidden = !(n > 0);
    });
  }
  function notifyMc() {
    updateBadges();
    syncMenuButtons(document);
    mc.listeners.forEach(function (fn) {
      try {
        fn(menuCard.get());
      } catch (e) {}
    });
  }
  // 登入：寫入雲端後用伺服器回傳的結果重新讀回；連續操作排隊，最後一次的結果為準
  function persistMc() {
    if (!isLoggedIn()) {
      writeMcLocal();
      touchRev();
      return Promise.resolve();
    }
    mc.pending++;
    mc.chain = mc.chain
      .then(function () {
        return api('/api/shopping/state', { method: 'PUT', body: mcBody() });
      })
      .then(
        function (res) {
          mc.pending--;
          if (mc.pending === 0) {
            applyServerMc(res);
            notifyMc();
            touchRev();
          }
        },
        function (e) {
          mc.pending--;
          toast(e.message || '菜單卡同步失敗');
          if (mc.pending === 0) return reloadMc().then(notifyMc);
        }
      );
    return mc.chain;
  }
  function touchRev() {
    try { localStorage.setItem(MC_REV_KEY, String(Date.now()) + Math.random().toString(36).slice(2, 6)); } catch (e) {}
  }
  // 跨分頁：其他分頁改了菜單卡，這一頁立刻重新讀取並更新角標
  if (typeof window !== 'undefined' && window.addEventListener) {
    var resyncFromOtherTab = function () {
      if (mc.pending > 0) return;
      if (!isLoggedIn()) {
        mc.state = readMcLocal();
        notifyMc();
        return;
      }
      reloadMc().then(notifyMc);
    };
    window.addEventListener('storage', function (e) {
      if (!e.key || e.key === MC_KEY || e.key === MC_REV_KEY) resyncFromOtherTab();
    });
    window.addEventListener('pageshow', function (e) {
      if (e.persisted) { mc.loadP = null; loadMc().then(notifyMc); }
    });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && isLoggedIn()) reloadMc().then(notifyMc);
    });
  }

  function reloadMc() {
    return api('/api/shopping/state').then(function (res) {
      if (res.authenticated) applyServerMc(res);
    }).catch(function () {});
  }
  function loadMc() {
    if (mc.loadP) return mc.loadP;
    if (!isLoggedIn()) {
      mc.state = readMcLocal();
      mc.loadP = Promise.resolve();
      return mc.loadP;
    }
    mc.loadP = api('/api/shopping/state')
      .then(function (res) {
        if (res.authenticated) applyServerMc(res);
        // 雲端是空的、這支手機有本機菜單卡：上傳一次（之後清掉本機那份）
        var local = readMcLocal();
        if (!mc.state.slugs.length && local.slugs.length) {
          var customLocal = local.custom;
          mc.state = Object.assign(local, { custom: [] });
          return api('/api/shopping/state', { method: 'PUT', body: mcBody() })
            .then(function (r2) {
              applyServerMc(r2);
              lsDel(MC_KEY);
              return customLocal.reduce(function (p, it) {
                return p.then(function () {
                  return api('/api/shopping/custom', { method: 'POST', body: { name: it.name, qty: it.qty || '' } }).catch(function () {});
                });
              }, Promise.resolve());
            })
            .then(function () {
              return reloadMc();
            });
        }
      })
      .catch(function () {});
    return mc.loadP;
  }
  function mcMutate(fn) {
    return loadMc().then(function () {
      var changed = fn(mc.state);
      if (changed === false) return false;
      notifyMc();
      return persistMc().then(function () {
        return true;
      });
    });
  }

  var menuCard = {
    ready: loadMc,
    get: function () {
      var s = mc.state;
      return {
        slugs: s.slugs.slice(),
        people: Object.assign({}, s.people),
        bought: Object.assign({}, s.bought),
        staples: Object.assign({}, s.staples),
        custom: s.custom.slice(),
      };
    },
    has: function (slug) {
      return mc.state.slugs.indexOf(slug) >= 0;
    },
    count: function () {
      return mc.state.slugs.length;
    },
    dishes: function () {
      return mc.dishes;
    },
    customRemote: function () {
      return mc.customRemote;
    },
    add: function (slug) {
      return mcMutate(function (s) {
        if (s.slugs.indexOf(slug) >= 0 || s.slugs.length >= 60) return false;
        s.slugs.push(slug);
        s.people[slug] = DEFAULT_PEOPLE;
      });
    },
    remove: function (slug) {
      return mcMutate(function (s) {
        var i = s.slugs.indexOf(slug);
        if (i < 0) return false;
        s.slugs.splice(i, 1);
        delete s.people[slug];
      });
    },
    setPeople: function (slug, n) {
      n = Math.min(60, Math.max(1, Math.round(Number(n)) || 1));
      return mcMutate(function (s) {
        if (s.slugs.indexOf(slug) < 0 || s.people[slug] === n) return false;
        s.people[slug] = n;
      });
    },
    setBought: function (key, on) {
      return mcMutate(function (s) {
        if (on) s.bought[key] = true;
        else delete s.bought[key];
      });
    },
    setStaple: function (key, on) {
      return mcMutate(function (s) {
        if (on) s.staples[key] = true;
        else delete s.staples[key];
      });
    },
    clearBought: function () {
      return mcMutate(function (s) {
        s.bought = {};
      });
    },
    clear: function () {
      return mcMutate(function (s) {
        s.slugs = [];
        s.people = {};
        s.bought = {};
      });
    },
    // 未登入時自訂採買項目存在本機（登入後改用 /api/shopping/custom）
    saveLocalCustom: function (list) {
      mc.state.custom = list;
      if (!isLoggedIn()) writeMcLocal();
    },
    onChange: function (fn) {
      mc.listeners.push(fn);
    },
    refresh: function () {
      return reloadMc().then(notifyMc);
    },
  };

  // ---------------- 本機收藏（未登入用；登入後第一次載入會上傳到帳號再清掉本機那份） ----------------
  var FAV_KEY = 'zd_fav_local_v1';
  var favLocal = {
    list: function () {
      var a = lsJson(FAV_KEY, []);
      return Array.isArray(a) ? a.filter(function (x) { return typeof x === 'string'; }) : [];
    },
    has: function (slug) {
      return favLocal.list().indexOf(slug) >= 0;
    },
    set: function (slug, on) {
      var a = favLocal.list().filter(function (x) { return x !== slug; });
      if (on) a.push(slug);
      lsSet(FAV_KEY, JSON.stringify(a));
    },
    uploadAll: function () {
      var a = favLocal.list();
      if (!a.length) return Promise.resolve();
      return a
        .reduce(function (p, slug) {
          return p.then(function () {
            return api('/api/recipes/' + encodeURIComponent(slug) + '/state', { method: 'PUT', body: { is_favorite: true } }).catch(function () {});
          });
        }, Promise.resolve())
        .then(function () {
          lsDel(FAV_KEY);
        });
    },
  };

  // ---------------- 菜色卡片（首頁、清冰箱共用同一份） ----------------
  function menuAddBtn(slug) {
    var on = menuCard.has(slug);
    return (
      '<button type="button" class="zd-btn zd-btn--secondary dc-add' + (on ? ' is-on' : '') + '" data-menu-add="' + esc(slug) + '" aria-pressed="' + (on ? 'true' : 'false') + '">' +
      (on ? '已在菜單卡' : '加入菜單卡') + '</button>'
    );
  }
  // d：/api/recipes 回傳的一筆菜；opts.need：清冰箱的「可直接開煮／缺 N 樣：…」；opts.menuBtn === false 不放加入菜單卡按鈕
  function cardHtml(d, opts) {
    opts = opts || {};
    var thumb = d.thumb_url
      ? '<img class="dc-photo" src="' + esc(d.thumb_url) + '" width="640" height="480" alt="' + esc(d.name) + '" decoding="async" loading="lazy">'
      : '';
    var badges = '';
    if (d.is_favorite) badges += ' ★';
    var pick = (d.collections || []).indexOf('家常精選') >= 0 ? '<span class="zd-signal tag tag-pick">家常精選</span>' : '';
    if (d.cook_count > 0) badges += ' ・煮過 ' + d.cook_count + ' 次';
    var kicker = (d.region_label || '') + (d.course ? '・' + d.course : '') + badges;
    var meta = (d.card_meta || '') + (d.variant_count > 0 ? '・含 ' + d.variant_count + ' 種變化做法' : '');
    var need = opts.need
      ? '<p class="fr-need' + (opts.needMiss ? ' fr-need--miss' : ' fr-need--ok') + '">' + esc(opts.need) + '</p>'
      : '';
    return (
      '<li class="dish-card card' + (d.has_photo ? ' has-photo' : '') + (opts.need ? ' has-need' : '') + '" data-slug="' + esc(d.slug) + '">' +
      '<a href="/recipes/' + esc(d.slug) + '">' +
      thumb +
      '<p class="zd-kicker">' + esc(kicker) + '</p>' +
      '<h2 class="h2 dc-name">' + esc(d.name) + '</h2>' +
      '<p class="dc-tag">' + tagHtml(d.time_tag) + pick + '</p>' +
      '<p class="dc-intro">' + esc(d.card_text) + '</p>' +
      '<p class="zd-small dc-meta">' + esc(meta) + '</p>' +
      '<p class="zd-small dc-hit"' + (d.why ? '' : ' hidden') + '>' + esc(d.why || '') + '</p>' +
      need +
      '</a>' +
      (opts.menuBtn === false ? '' : menuAddBtn(d.slug)) +
      '</li>'
    );
  }

  function syncMenuButtons(scope) {
    if (typeof document === 'undefined') return;
    (scope || document).querySelectorAll('[data-menu-add]').forEach(function (b) {
      var on = menuCard.has(b.dataset.menuAdd);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.classList.toggle('is-on', on);
      b.textContent = on ? '已在菜單卡' : '加入菜單卡';
    });
  }

  var hasDom = typeof document !== 'undefined';
  if (hasDom) document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-menu-add]');
    if (!b || b.disabled) return;
    var slug = b.dataset.menuAdd;
    b.disabled = true;
    menuCard
      .ready()
      .then(function () {
        if (menuCard.has(slug)) {
          return menuCard.remove(slug).then(function () {
            toast('已從菜單卡移除');
          });
        }
        return menuCard.add(slug).then(function () {
          toast('已加入菜單卡', { href: '/menu', text: '看菜單卡' });
        });
      })
      .then(function () {
        b.disabled = false;
      }, function () {
        b.disabled = false;
      });
  });

  function init() {
    menuCard.ready().then(function () {
      notifyMc();
    });
    if (isLoggedIn()) favLocal.uploadAll();
  }
  if (hasDom) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
  }

  root.ZDApp = {
    toast: toast,
    api: api,
    esc: esc,
    tagHtml: tagHtml,
    isLoggedIn: isLoggedIn,
    shopMerge: shopMerge,
    rowKeys: rowKeys,
    menuCard: menuCard,
    favLocal: favLocal,
    cardHtml: cardHtml,
    syncMenuButtons: syncMenuButtons,
    store: { get: lsGet, set: lsSet, del: lsDel, json: lsJson },
  };
})(window);
