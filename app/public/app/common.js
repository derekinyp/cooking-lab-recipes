(function (root) {
  var hasDom = typeof document !== 'undefined';
  var toastTimer = null;

  var ACCT_LOGGED_OUT_HTML =
    '<svg class="top-acct-ic" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    '<circle cx="12" cy="8" r="4"/>' +
    '<path d="M5 20c0-3.8 3.1-6.5 7-6.5s7 2.7 7 6.5"/>' +
    '</svg>' +
    '<span class="top-acct-txt"><span class="top-acct-short">登入</span><span class="top-acct-full">／家庭同步</span></span>';

  function ensureToastEl() {
    if (!hasDom) return null;
    var el = document.getElementById('zd-toast');
    if (!el && document.body) {
      el = document.createElement('div');
      el.id = 'zd-toast';
      el.className = 'zd-toast';
      el.setAttribute('role', 'status');
      el.setAttribute('aria-live', 'polite');
      el.hidden = true;
      document.body.appendChild(el);
    }
    return el;
  }

  function setToastVisible(el, show) {
    if (!el) return;
    el.hidden = !show;
    if (document.body) {
      document.body.classList.toggle('has-toast', Boolean(show));
      if (show) {
        var h = el.offsetHeight || 54;
        document.body.style.setProperty('--zd-toast-lift', h + 14 + 'px');
      } else {
        document.body.style.removeProperty('--zd-toast-lift');
      }
    }
  }

  // 全站統一底部浮動條：showToast(msg, { actionLabel, actionHref, onAction, timeout })
  // 相容舊呼叫 toast(msg, { href, text })；連續觸發時只更新文字不疊多條。
  function showToast(msg, opts) {
    var el = ensureToastEl();
    if (!el) return;
    opts = opts || {};
    var actionLabel = opts.actionLabel || opts.text || '';
    var actionHref = opts.actionHref || opts.href || '';
    var onAction = typeof opts.onAction === 'function' ? opts.onAction : null;
    var hasAction = Boolean(actionLabel && (actionHref || onAction));
    var timeout = typeof opts.timeout === 'number' ? opts.timeout : (hasAction ? 5000 : 2800);

    el.textContent = '';
    var span = document.createElement('span');
    span.className = 'zd-toast-msg';
    span.textContent = String(msg == null ? '' : msg);
    el.appendChild(span);

    if (hasAction) {
      if (onAction) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'zd-toast-act';
        btn.textContent = actionLabel;
        btn.addEventListener('click', function () {
          clearTimeout(toastTimer);
          setToastVisible(el, false);
          onAction();
        });
        el.appendChild(btn);
      } else if (actionHref) {
        var a = document.createElement('a');
        a.href = actionHref;
        a.className = 'zd-toast-act zd-toast-link';
        a.textContent = actionLabel;
        el.appendChild(a);
      }
    }

    setToastVisible(el, true);
    clearTimeout(toastTimer);
    if (timeout > 0) {
      toastTimer = setTimeout(function () {
        setToastVisible(el, false);
      }, timeout);
    }
  }

  function toast(msg, linkOrOpts) {
    showToast(msg, linkOrOpts);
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

  function handsHtml(min) {
    if (!min || min <= 0) return '';
    return '<span class="zd-signal zd-signal--na tag tag-hands">動手 ' + esc(min) + ' 分</span>';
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

  // ---------------- 登入狀態與單趟 /api/bootstrap + 0ms 快照（zd-snap-v1） ----------------
  var SNAP_KEY = 'zd-snap-v1';
  var bootData = null;
  var bootPromise = null;
  var hasSnapAuth = false;
  var remoteFavorites = [];
  var remoteFridge = { items: [], item_times: {} };

  function readInlineBoot() {
    if (!hasDom) return null;
    var el = document.getElementById('zd-boot');
    if (!el) return null;
    try {
      return JSON.parse(el.textContent || 'null');
    } catch (e) {
      return null;
    }
  }

  function readSnap() {
    var s = lsJson(SNAP_KEY, null);
    return isObj(s) ? s : null;
  }

  function clearSnap() {
    lsDel(SNAP_KEY);
  }

  function writeSnap(opts) {
    opts = opts || {};
    if (!authState.authenticated || !authState.user) {
      clearSnap();
      return;
    }
    var disp = String(authState.user.display_name || authState.user.username || '我').trim();
    var hh = (authState.household && authState.household.name) ? String(authState.household.name).trim() : '';
    var st = authState.user.status || 'active';
    var slugs = hasHousehold() ? mc.state.slugs.slice() : [];
    var snap = {
      v: 1,
      auth: {
        n: disp,
        u: authState.user.username || '',
        ch: Array.from(disp)[0] || '我',
        h: hh,
        st: st,
        r: authState.user.role || 'user',
      },
      mc: slugs.length,
      menuSlugs: slugs,
      fridge: hasHousehold() ? (Array.isArray(opts.fridge) ? opts.fridge.slice() : remoteFridge.items.slice()) : [],
      favorites: isActive() ? (Array.isArray(opts.favorites) ? opts.favorites.slice() : remoteFavorites.slice()) : [],
    };
    lsSet(SNAP_KEY, JSON.stringify(snap));
  }

  var authState = {
    loaded: false,
    authenticated: false,
    user: null,
    household: null,
    households: [],
    members: [],
    meta: { hasUsers: true, registrationEnabled: true, googleEnabled: false },
    offline: false,
  };

  function isActive() {
    return Boolean(authState.authenticated && authState.user && authState.user.status === 'active');
  }

  function isPending() {
    return Boolean(authState.authenticated && authState.user && authState.user.status === 'pending');
  }

  function hasHousehold() {
    return Boolean(isActive() && authState.household);
  }

  function isSuperAdmin() {
    return Boolean(isActive() && authState.user && authState.user.role === 'super_admin');
  }

  function sanitizeNext(raw, fallback) {
    var fb = fallback || '/account';
    var s = String(raw || '').trim();
    if (!s || s.charAt(0) !== '/' || s.indexOf('//') === 0 || s.indexOf('/\\') === 0) return fb;
    if (/[\\\r\n\0]/.test(s)) return fb;
    try {
      var u = new URL(s, location.origin);
      if (u.origin !== location.origin) return fb;
      return u.pathname + u.search + u.hash;
    } catch (e) {
      return fb;
    }
  }

  function buildAccountUrl(reason, nextPath) {
    var params = new URLSearchParams();
    var target = sanitizeNext(nextPath || (location.pathname + location.search), '/');
    if (target && target !== '/account') params.set('next', target);
    if (reason) params.set('reason', reason);
    return '/account?' + params.toString();
  }

  function requireActive(actionLabel, opts) {
    opts = opts || {};
    var act = actionLabel || '使用此功能';
    if (!authState.authenticated || !authState.user) {
      showToast('請先登入才能' + act, { timeout: 2400 });
      if (hasDom) location.assign(buildAccountUrl('login'));
      return false;
    }
    if (authState.user.status === 'pending') {
      showToast('帳號審核中，開通後才能' + act, { timeout: 2600 });
      if (hasDom) location.assign(buildAccountUrl('pending'));
      return false;
    }
    if (authState.user.status === 'disabled') {
      showToast('此帳號已停用，請聯絡管理員', { timeout: 2600 });
      if (hasDom) location.assign('/account?reason=disabled');
      return false;
    }
    if (opts.needFamily && !authState.household) {
      showToast('請先建立或加入家庭群組，再' + act, { timeout: 2600 });
      if (hasDom) location.assign(buildAccountUrl('family'));
      return false;
    }
    return true;
  }

  function renderAccountButtons() {
    if (!hasDom) return;
    var showAdmin = isSuperAdmin();
    document.querySelectorAll('.zd-top-in').forEach(function (bar) {
      var existing = bar.querySelector('[data-admin-link]');
      if (showAdmin) {
        if (!existing) {
          var adm = document.createElement('a');
          adm.className = 'top-admin-link';
          adm.href = '/admin';
          adm.setAttribute('data-admin-link', '1');
          adm.textContent = '管理後台';
          if (location.pathname === '/admin') adm.setAttribute('aria-current', 'page');
          var acct = bar.querySelector('[data-acct]');
          if (acct) bar.insertBefore(adm, acct);
          else bar.appendChild(adm);
        } else {
          if (location.pathname === '/admin') existing.setAttribute('aria-current', 'page');
          else existing.removeAttribute('aria-current');
        }
      } else if (existing) {
        existing.remove();
      }
    });

    document.querySelectorAll('[data-acct]').forEach(function (a) {
      if (authState.authenticated && authState.user) {
        var disp = String(authState.user.display_name || authState.user.username || '我').trim();
        var hh = (authState.household && authState.household.name) ? String(authState.household.name).trim() : '';
        var firstChar = Array.from(disp)[0] || '我';
        var pending = authState.user.status === 'pending';
        var fullTitle = pending ? disp + '・審核中' : (hh ? disp + '・' + hh : disp);
        a.classList.add('is-in');
        a.title = fullTitle;
        a.setAttribute('aria-label', fullTitle + '（帳號與家庭同步）');
        a.innerHTML =
          '<span class="top-acct-avatar" aria-hidden="true">' +
          esc(firstChar) +
          '<span class="top-acct-dot' + (pending ? ' is-pending' : '') + '" aria-hidden="true"></span></span>' +
          '<span class="top-acct-name">' + esc(disp) + '</span>';
      } else {
        a.classList.remove('is-in');
        a.title = '登入／家庭同步';
        a.removeAttribute('aria-label');
        a.innerHTML = ACCT_LOGGED_OUT_HTML;
      }
    });
  }

  function applyBootstrapPayload(payload) {
    bootData = payload || null;
    var au = payload && payload.auth;
    var meta = (payload && payload.meta) || { hasUsers: true, registrationEnabled: true, googleEnabled: false };
    if (au && au.authenticated && au.user) {
      authState = {
        loaded: true,
        authenticated: true,
        user: au.user,
        household: au.household || null,
        households: au.households || [],
        members: au.members || [],
        meta: meta,
        offline: false,
      };
      if (hasHousehold() && payload.fridge && Array.isArray(payload.fridge.items)) {
        remoteFridge = {
          items: payload.fridge.items.slice(),
          item_times: payload.fridge.item_times || {},
        };
      } else {
        remoteFridge = { items: [], item_times: {} };
      }
      if (isActive() && Array.isArray(payload.favorites)) {
        remoteFavorites = payload.favorites.slice();
      } else {
        remoteFavorites = [];
      }
      if (hasHousehold() && payload.menuCard && payload.menuCard.authenticated) {
        applyServerMc(payload.menuCard);
      } else {
        mc.state = normMc({});
        mc.dishes = [];
        mc.customRemote = [];
      }
      renderAccountButtons();
      writeSnap();
      notifyFav({ external: true });
    } else {
      authState = {
        loaded: true,
        authenticated: false,
        user: null,
        household: null,
        households: [],
        members: [],
        meta: meta,
        offline: false,
      };
      hasSnapAuth = false;
      remoteFavorites = [];
      remoteFridge = { items: [], item_times: {} };
      mc.state = normMc({});
      mc.dishes = [];
      mc.customRemote = [];
      clearSnap();
      renderAccountButtons();
      notifyFav({ external: true });
    }
    return payload;
  }

  function bootstrapReady() {
    if (bootPromise) return bootPromise;
    if (!hasDom || typeof fetch !== 'function') {
      authState.loaded = true;
      bootPromise = Promise.resolve({ auth: null, meta: authState.meta, menuCard: null, fridge: remoteFridge, favorites: [] });
      return bootPromise;
    }
    // 個人頁（/menu、/fridge、/account）若有內嵌 #zd-boot，零網路往返同步完成啟動
    if (bootData) {
      bootPromise = Promise.resolve(bootData);
      return bootPromise;
    }
    bootPromise = api('/api/bootstrap')
      .then(function (payload) {
        return applyBootstrapPayload(payload);
      })
      .catch(function () {
        authState.loaded = true;
        authState.offline = true;
        return { auth: authState.authenticated ? authState : null, meta: authState.meta, menuCard: null, fridge: remoteFridge, favorites: remoteFavorites, offline: true };
      });
    return bootPromise;
  }

  function authReady() {
    return bootstrapReady().then(function () {
      return authState;
    });
  }

  function isLoggedIn() {
    return Boolean(authState.authenticated);
  }

  function getAuth() {
    return authState;
  }

  function getBoot() {
    return bootData;
  }

  function getFavorites() {
    return remoteFavorites.slice();
  }

  function syncSnap(extra) {
    if (extra && Array.isArray(extra.favorites)) remoteFavorites = extra.favorites.slice();
    if (extra && Array.isArray(extra.fridge)) remoteFridge.items = extra.fridge.slice();
    writeSnap(extra);
  }

  // 買菜清單合併：每道菜可以有自己的人數。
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
    var keys = [r.ci];
    if (r.grp) r.grp.m.forEach(function (k) { if (keys.indexOf(k) < 0) keys.push(k); });
    return keys;
  }

  // ---------------- 冰箱食材舊名稱相容與正規化（供 /fridge 與 /menu 採買清單比對「冰箱已有」） ----------------
  var FRIDGE_LEGACY_NAMES = {
    '頭足類': '中卷',
    '貝類': '蚵仔',
    '菇類': '冬菇',
  };

  function normalizeFridgeName(s) {
    var v = String(s == null ? '' : s).trim();
    if (!v) return '';
    return Object.prototype.hasOwnProperty.call(FRIDGE_LEGACY_NAMES, v) ? FRIDGE_LEGACY_NAMES[v] : v;
  }

  function normalizeFridgeNames(arr) {
    if (!Array.isArray(arr)) return [];
    var seen = Object.create(null);
    var out = [];
    arr.forEach(function (item) {
      var nm = normalizeFridgeName(item);
      if (!nm || seen[nm]) return;
      seen[nm] = true;
      out.push(nm);
    });
    return out;
  }

  var FRIDGE_SYNONYM_GROUPS = [
    { names: ['蒜', '蒜頭', '大蒜', '蒜瓣', '蒜仁', '蒜末', '蒜泥'], keys: ['ing/garlic', 'ing/garlic_minced', 'ing/garlic_paste'] },
    { names: ['蔥', '青蔥', '青葱', '葱', '蔥段', '蔥花', '蔥白', '蔥綠'], keys: ['ing/scallion', 'ing/scallion_white', 'ing/scallion_green', 'ing/green_onion'] },
    { names: ['薑', '姜', '生薑', '老薑', '嫩薑', '子薑', '薑片', '薑絲', '薑末'], keys: ['ing/ginger', 'ing/old_ginger', 'ing/tender_ginger', 'ing/ginger_slice', 'ing/ginger_shred'] },
    { names: ['辣椒', '紅辣椒', '生辣椒', '新鮮辣椒', '朝天椒'], keys: ['ing/chili_fresh'] },
    { names: ['番茄', '蕃茄', '牛番茄', '西紅柿'], keys: ['ing/tomato'] },
    { names: ['紅蘿蔔', '胡蘿蔔'], keys: ['ing/carrot'] },
    { names: ['馬鈴薯', '洋芋', '土豆'], keys: ['ing/potato'] },
    { names: ['高麗菜', '甘藍', '捲心菜'], keys: ['ing/cabbage'] },
    { names: ['大白菜', '包心白菜', '山東白菜', '白菜'], keys: ['ing/napa_cabbage'] },
    { names: ['雞蛋', '蛋'], keys: ['ing/egg', 'ing/egg_yolk', 'ing/egg_white', 'ing/boiled_egg', 'ing/poached_egg'] },
    { names: ['五花肉', '三層肉', '豬五花'], keys: ['ing/pork_belly'] },
    { names: ['豆腐', '板豆腐', '嫩豆腐', '石膏豆腐', '老豆腐', '大豆腐'], keys: ['ing/tofu', 'ing/firm_tofu', 'ing/silken_tofu', 'ing/tofu_gypsum', 'ing/grilled_tofu'] },
  ];

  function normIngName(s) {
    if (root.ZDFridge && typeof root.ZDFridge.norm === 'function') return root.ZDFridge.norm(s);
    return String(s || '').replace(/\s+/g, '').toLowerCase();
  }

  function buildFridgeIndex(fdata, fridgeNames) {
    var haveConcepts = Object.create(null);
    var haveNames = Object.create(null);
    var list = normalizeFridgeNames(fridgeNames);
    if (!list.length) return { concepts: haveConcepts, names: haveNames, count: 0 };

    var entryByNorm = Object.create(null);
    if (fdata && Array.isArray(fdata.entries)) {
      fdata.entries.forEach(function (e) {
        if (!e || !e.n) return;
        var all = [e.n].concat(Array.isArray(e.a) ? e.a : []);
        all.forEach(function (nm) {
          var k = normIngName(nm);
          if (!k) return;
          if (!entryByNorm[k]) entryByNorm[k] = [];
          entryByNorm[k].push(e);
        });
      });
    }
    var conByNorm = Object.create(null);
    if (fdata && Array.isArray(fdata.con)) {
      fdata.con.forEach(function (c) {
        if (!c || !c.n || !c.k) return;
        var k = normIngName(c.n);
        if (!k) return;
        if (!conByNorm[k]) conByNorm[k] = [];
        conByNorm[k].push(c.k);
      });
    }

    list.forEach(function (raw) {
      var q = normIngName(raw);
      if (!q) return;
      haveNames[q] = true;

      var matchedEntries = entryByNorm[q];
      if (matchedEntries) {
        matchedEntries.forEach(function (e) {
          haveNames[normIngName(e.n)] = true;
          (e.a || []).forEach(function (a) { haveNames[normIngName(a)] = true; });
          (e.cv || []).forEach(function (cid) { haveConcepts[cid] = true; });
        });
      }

      var matchedCons = conByNorm[q];
      if (matchedCons) {
        matchedCons.forEach(function (cid) { haveConcepts[cid] = true; });
      }

      FRIDGE_SYNONYM_GROUPS.forEach(function (grp) {
        var hit = grp.names.some(function (nm) { return normIngName(nm) === q; });
        if (hit) {
          grp.names.forEach(function (nm) { haveNames[normIngName(nm)] = true; });
          grp.keys.forEach(function (cid) { haveConcepts[cid] = true; });
        }
      });
    });

    return { concepts: haveConcepts, names: haveNames, count: list.length };
  }

  function fridgeMatchRow(index, metaData, row) {
    if (!index || !index.count || !row) return false;
    var keys = rowKeys(metaData, row);
    for (var i = 0; i < keys.length; i++) {
      if (index.concepts[keys[i]]) return true;
    }
    var nm = normIngName(row.name);
    if (nm && index.names[nm]) return true;
    return false;
  }

  // ---------------- 冰箱入庫時間（獨立 key，與舊 localStorage／同步 API 完全向下相容） ----------------
  var FRIDGE_TIME_KEY = 'zd_fridge_times_v1';
  var fridgeTimes = {
    all: function () {
      var m = lsJson(FRIDGE_TIME_KEY, {});
      return isObj(m) ? m : {};
    },
    get: function (name) {
      var m = fridgeTimes.all();
      var nm = normalizeFridgeName(name);
      if (typeof m[nm] === 'string') return m[nm];
      for (var oldKey in FRIDGE_LEGACY_NAMES) {
        if (Object.prototype.hasOwnProperty.call(FRIDGE_LEGACY_NAMES, oldKey) && FRIDGE_LEGACY_NAMES[oldKey] === nm && typeof m[oldKey] === 'string') {
          return m[oldKey];
        }
      }
      return '';
    },
    touch: function (name, iso) {
      var nm = normalizeFridgeName(name);
      if (!nm) return;
      var m = fridgeTimes.all();
      m[nm] = iso || new Date().toISOString();
      lsSet(FRIDGE_TIME_KEY, JSON.stringify(m));
    },
    touchMany: function (list, iso) {
      if (!Array.isArray(list) || !list.length) return;
      var m = fridgeTimes.all();
      var ts = iso || new Date().toISOString();
      list.forEach(function (name) {
        var nm = normalizeFridgeName(name);
        if (nm) m[nm] = ts;
      });
      lsSet(FRIDGE_TIME_KEY, JSON.stringify(m));
    },
    remove: function (name) {
      var nm = normalizeFridgeName(name);
      var m = fridgeTimes.all();
      var dirty = false;
      if (nm in m) {
        delete m[nm];
        dirty = true;
      }
      for (var oldKey in FRIDGE_LEGACY_NAMES) {
        if (Object.prototype.hasOwnProperty.call(FRIDGE_LEGACY_NAMES, oldKey) && FRIDGE_LEGACY_NAMES[oldKey] === nm && oldKey in m) {
          delete m[oldKey];
          dirty = true;
        }
      }
      if (dirty) lsSet(FRIDGE_TIME_KEY, JSON.stringify(m));
    },
    clear: function () {
      lsDel(FRIDGE_TIME_KEY);
    },
    formatAge: function (iso) {
      if (!iso) return '';
      var d = new Date(iso);
      if (isNaN(d.getTime())) return '';
      var now = new Date();
      var todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
      var itemStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
      var diffDays = Math.round((todayStart - itemStart) / 86400000);
      if (diffDays <= 0) return '今天入庫';
      if (diffDays === 1) return '昨天入庫';
      return diffDays + ' 天前入庫';
    },
  };

  // ---------------- 菜單卡：登入存家庭雲端（/api/shopping/state），未登入存本機 zd_menu_card_v1 ----------------
  var MC_KEY = 'zd_menu_card_v1';
  var MC_REV_KEY = 'zd_menu_card_rev_v1';
  var MC_OFFLINE_SNAP_KEY = 'zd_menu_card_snap_v1';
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
      bought: isObj(o.bought) ? Object.assign({}, o.bought) : {},
      staples: isObj(o.staples) ? Object.assign({}, o.staples) : {},
      custom: Array.isArray(o.custom) ? o.custom.slice() : [],
    };
  }
  function readMcLocal() {
    return normMc(lsJson(MC_KEY, {}));
  }
  function writeMcLocal() {
    lsSet(MC_KEY, JSON.stringify(mc.state));
  }
  function writeOfflineSnap() {
    lsSet(MC_OFFLINE_SNAP_KEY, JSON.stringify({ state: mc.state, customRemote: mc.customRemote }));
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
    writeOfflineSnap();
    if (authState.authenticated) writeSnap();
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
    if (!hasDom) return;
    var n = mc.state.slugs.length;
    try {
      if (root.__ZD_MENU_COUNT__ !== n) document.dispatchEvent(new CustomEvent('cooking:menu-updated', { detail: { count: n } }));
    } catch (e) {}
    root.__ZD_MENU_COUNT__ = n;
    document.querySelectorAll('[data-menu-count]').forEach(function (b) {
      b.textContent = String(n);
      b.hidden = !(n > 0);
    });
  }
  function notifyMc() {
    updateBadges();
    syncMenuButtons(document);
    if (authState.authenticated) writeSnap();
    mc.listeners.forEach(function (fn) {
      try {
        fn(menuCard.get());
      } catch (e) {}
    });
  }
  function persistMc() {
    if (!hasHousehold()) {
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
          showToast(e.message || '菜單卡同步失敗');
          if (mc.pending === 0 && hasHousehold()) return reloadMc().then(notifyMc);
        }
      );
    return mc.chain;
  }
  function touchRev() {
    try { localStorage.setItem(MC_REV_KEY, String(Date.now()) + Math.random().toString(36).slice(2, 6)); } catch (e) {}
  }

  if (typeof window !== 'undefined' && window.addEventListener) {
    var resyncFromOtherTab = function () {
      if (mc.pending > 0) return;
      if (!hasHousehold()) return;
      reloadMc().then(notifyMc);
    };
    window.addEventListener('storage', function (e) {
      if (!e.key || e.key === MC_KEY || e.key === MC_REV_KEY) resyncFromOtherTab();
      if (!e.key || e.key === FAV_KEY || e.key === SNAP_KEY) {
        if (e.key === SNAP_KEY || !e.key) {
          var s = readSnap();
          if (s && s.auth && s.auth.st !== 'pending' && Array.isArray(s.favorites)) remoteFavorites = s.favorites.slice();
        }
        notifyFav({ external: true });
      }
    });
    window.addEventListener('pageshow', function (e) {
      if (e.persisted) {
        mc.loadP = null;
        bootData = null;
        bootPromise = null;
        loadMc().then(function () {
          notifyMc();
          notifyFav({ external: true });
        });
      }
    });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && hasHousehold()) reloadMc().then(notifyMc);
    });
  }

  function reloadMc() {
    if (!hasHousehold()) return Promise.resolve();
    return api('/api/shopping/state').then(function (res) {
      if (res.authenticated) applyServerMc(res);
    }).catch(function () {});
  }
  function loadMc() {
    if (mc.loadP) return mc.loadP;
    mc.loadP = bootstrapReady().then(function (boot) {
      if (!hasHousehold()) {
        mc.state = normMc({});
        mc.dishes = [];
        mc.customRemote = [];
        return;
      }
      if (boot && boot.menuCard && boot.menuCard.authenticated) {
        applyServerMc(boot.menuCard);
      } else if (!authState.offline) {
        return reloadMc();
      } else {
        var snap2 = lsJson(MC_OFFLINE_SNAP_KEY, null);
        if (snap2 && snap2.state) {
          mc.state = normMc(snap2.state);
          if (Array.isArray(snap2.customRemote)) mc.customRemote = snap2.customRemote;
        }
        return;
      }
      // 初次登入時若雲端菜單卡為空、本機有舊版暫存挑菜，自動上傳並清掉本機那份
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
          })
          .catch(function () {});
      }
    });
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
    setAllPeople: function (n) {
      n = Math.min(60, Math.max(1, Math.round(Number(n)) || 1));
      return mcMutate(function (s) {
        if (!s.slugs.length) return false;
        var changed = false;
        s.slugs.forEach(function (slug) {
          if (s.people[slug] !== n) {
            s.people[slug] = n;
            changed = true;
          }
        });
        if (!changed) return false;
      });
    },
    setBought: function (key, on, opts) {
      return mcMutate(function (s) {
        if (on) s.bought[key] = true;
        else if (opts && opts.inFridge) s.bought[key] = false;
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
        var next = {};
        Object.keys(s.bought || {}).forEach(function (k) {
          if (s.bought[k] === false) next[k] = false;
        });
        s.bought = next;
      });
    },
    clear: function () {
      return mcMutate(function (s) {
        s.slugs = [];
        s.people = {};
        s.bought = {};
      });
    },
    restore: function (snapshot) {
      var clean = normMc(snapshot);
      return mcMutate(function (s) {
        s.slugs = clean.slugs;
        s.people = clean.people;
        s.bought = clean.bought;
        s.staples = clean.staples;
        if (!isLoggedIn()) s.custom = clean.custom;
      });
    },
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

  // ---------------- 本機收藏與統一收藏狀態（未登入存 zd_fav_local_v1；登入同步 API 與 zd-snap-v1） ----------------
  var FAV_KEY = 'zd_fav_local_v1';
  var favListeners = [];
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
          a.forEach(function (slug) {
            if (remoteFavorites.indexOf(slug) < 0) remoteFavorites.push(slug);
          });
          lsDel(FAV_KEY);
          if (authState.authenticated) writeSnap();
          notifyFav({ external: true });
        });
    },
  };

  function favList() {
    if (isActive() || (!authState.loaded && hasSnapAuth)) {
      return remoteFavorites.slice();
    }
    return [];
  }

  function isFav(slug) {
    if (!slug) return false;
    return favList().indexOf(slug) >= 0;
  }

  function favStarSvg() {
    return (
      '<svg class="dc-fav-ic" viewBox="0 0 24 24" aria-hidden="true" focusable="false">' +
      '<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z"/>' +
      '</svg>'
    );
  }

  function favBtnHtml(slug, name, on) {
    var nm = name || '';
    var label = (on ? '取消收藏' : '收藏') + (nm ? ' ' + nm : '');
    return (
      '<button type="button" class="dc-fav' + (on ? ' is-on' : '') + '" data-fav-toggle="' + esc(slug) + '" data-fav-name="' + esc(nm) + '" aria-pressed="' + (on ? 'true' : 'false') + '" aria-label="' + esc(label) + '" title="' + esc(label) + '">' +
      favStarSvg() +
      '</button>'
    );
  }

  function syncFavButtons(scope) {
    if (!hasDom) return;
    (scope || document).querySelectorAll('[data-fav-toggle]').forEach(function (b) {
      var slug = b.getAttribute('data-fav-toggle');
      if (!slug) return;
      var on = isFav(slug);
      var nm = b.getAttribute('data-fav-name') || '';
      var label = (on ? '取消收藏' : '收藏') + (nm ? ' ' + nm : '');
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-label', label);
      b.title = label;
    });
  }

  function notifyFav(detail) {
    syncFavButtons(document);
    try {
      if (hasDom) document.dispatchEvent(new CustomEvent('cooking:fav-updated', { detail: detail || {} }));
    } catch (e) {}
    favListeners.forEach(function (fn) {
      try {
        fn(detail || {});
      } catch (e) {}
    });
  }

  function onFavChange(fn) {
    if (typeof fn === 'function') favListeners.push(fn);
  }

  function setFav(slug, on, opts) {
    opts = opts || {};
    var next = Boolean(on);
    if (!slug) return Promise.resolve(false);
    var run = function () {
      if (!isActive()) {
        requireActive('收藏食譜');
        return Promise.resolve(null);
      }
      var list = remoteFavorites.filter(function (s) { return s !== slug; });
      if (next) list.push(slug);
      remoteFavorites = list;
      writeSnap();
      notifyFav({ slug: slug, isFav: next });
      if (opts.skipApi) return Promise.resolve(next);
      return api('/api/recipes/' + encodeURIComponent(slug) + '/state', {
        method: 'PUT',
        body: { is_favorite: next },
      }).then(
        function () {
          return next;
        },
        function (err) {
          var rb = remoteFavorites.filter(function (s) { return s !== slug; });
          if (!next) rb.push(slug);
          remoteFavorites = rb;
          writeSnap();
          notifyFav({ slug: slug, isFav: !next });
          showToast((err && err.message) || '收藏同步失敗');
          throw err;
        }
      );
    };
    if (!authState.loaded && !opts.skipBootWait) {
      return bootstrapReady().then(run);
    }
    return run();
  }

  function toggleFav(slug, opts) {
    if (!slug) return Promise.resolve(false);
    var run = function () {
      if (!isActive()) {
        requireActive('收藏食譜');
        return Promise.resolve(null);
      }
      return setFav(slug, !isFav(slug), Object.assign({}, opts, { skipBootWait: true }));
    };
    if (!authState.loaded) {
      return bootstrapReady().then(run);
    }
    return run();
  }

  // ---------------- 菜色卡片（首頁、清冰箱共用同一份；星星鈕以 opts.favBtn 控制，確保 /fridge 畫面不變） ----------------
  function menuAddBtn(slug) {
    var on = menuCard.has(slug);
    return (
      '<button type="button" class="zd-btn zd-btn--secondary dc-add' + (on ? ' is-on' : '') + '" data-menu-add="' + esc(slug) + '" aria-pressed="' + (on ? 'true' : 'false') + '">' +
      (on ? '✓ 已在菜單卡' : '加入菜單卡') + '</button>'
    );
  }
  function cardHtml(d, opts) {
    opts = opts || {};
    var showFav = Boolean(opts.favBtn);
    var thumb = d.thumb_url
      ? '<img class="dc-photo" src="' + esc(d.thumb_url) + '" width="640" height="480" alt="' + esc(d.name) + '" decoding="async" loading="lazy">'
      : '';
    var badges = '';
    if (!showFav && d.is_favorite) badges += ' ★';
    if (d.cook_count > 0) badges += ' ・煮過 ' + d.cook_count + ' 次';
    var kicker = (d.region_label || '') + (d.course ? '・' + d.course : '') + badges;
    var meta = (d.card_meta || '') + (d.variant_count > 0 ? '・含 ' + d.variant_count + ' 種變化做法' : '');
    var need = opts.need
      ? '<p class="fr-need' + (opts.needMiss ? ' fr-need--miss' : ' fr-need--ok') + '">' + esc(opts.need) + '</p>'
      : '';
    if (showFav) {
      var favOn = authState.loaded ? isFav(d.slug) : (Boolean(d.is_favorite) || isFav(d.slug));
      return (
        '<li class="dish-card card has-fav' + (d.has_photo ? ' has-photo' : '') + (opts.need ? ' has-need' : '') + '" data-slug="' + esc(d.slug) + '">' +
        '<div class="dc-body">' +
        thumb +
        '<p class="zd-kicker">' + esc(kicker) + '</p>' +
        '<div class="dc-head">' +
        '<h2 class="h2 dc-name"><a class="dc-link" href="/recipes/' + esc(d.slug) + '">' + esc(d.name) + '</a></h2>' +
        favBtnHtml(d.slug, d.name, favOn) +
        '</div>' +
        '<p class="dc-tag">' + tagHtml(d.time_tag) + handsHtml(d.hands_on_min) + '</p>' +
        '<p class="dc-intro">' + esc(d.card_text) + '</p>' +
        '<p class="zd-small dc-meta">' + esc(meta) + '</p>' +
        '<p class="zd-small dc-hit"' + (d.why ? '' : ' hidden') + '>' + esc(d.why || '') + '</p>' +
        need +
        '</div>' +
        (opts.menuBtn === false ? '' : menuAddBtn(d.slug)) +
        '</li>'
      );
    }
    return (
      '<li class="dish-card card' + (d.has_photo ? ' has-photo' : '') + (opts.need ? ' has-need' : '') + '" data-slug="' + esc(d.slug) + '">' +
      '<a href="/recipes/' + esc(d.slug) + '">' +
      thumb +
      '<p class="zd-kicker">' + esc(kicker) + '</p>' +
      '<h2 class="h2 dc-name">' + esc(d.name) + '</h2>' +
      '<p class="dc-tag">' + tagHtml(d.time_tag) + handsHtml(d.hands_on_min) + '</p>' +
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
    if (!hasDom) return;
    (scope || document).querySelectorAll('[data-menu-add]').forEach(function (b) {
      var on = menuCard.has(b.dataset.menuAdd);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      b.classList.toggle('is-on', on);
      b.textContent = on ? '✓ 已在菜單卡' : '加入菜單卡';
    });
  }

  if (hasDom) document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('[data-menu-add]');
    if (!b || b.disabled) return;
    var slug = b.dataset.menuAdd;
    b.disabled = true;
    menuCard
      .ready()
      .then(function () {
        if (!requireActive('加入菜單卡', { needFamily: true })) return;
        if (menuCard.has(slug)) {
          return menuCard.remove(slug).then(function () {
            showToast('已從菜單卡移除', { timeout: 2800 });
          });
        }
        return menuCard.add(slug).then(function () {
          showToast('已加入菜單卡（共 ' + menuCard.count() + ' 道）', { actionLabel: '看菜單卡', actionHref: '/menu', timeout: 5000 });
        });
      })
      .then(function () {
        b.disabled = false;
      }, function () {
        b.disabled = false;
      });
  });

  // ---------------- 全站「回到最上」按鈕 ----------------
  function mountBackToTop() {
    if (!hasDom || !document.body || document.getElementById('zd-back-top')) return;
    var btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'zd-back-top';
    btn.className = 'zd-back-top';
    btn.setAttribute('aria-label', '回到最上');
    btn.title = '回到最上';
    btn.innerHTML =
      '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">' +
      '<path d="M12 19V5"/><path d="M5 12l7-7 7 7"/>' +
      '</svg>';
    btn.addEventListener('click', function () {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
    document.body.appendChild(btn);

    var ticking = false;
    function syncVis() {
      ticking = false;
      btn.classList.toggle('is-show', window.scrollY > window.innerHeight);
    }
    window.addEventListener(
      'scroll',
      function () {
        if (!ticking) {
          ticking = true;
          requestAnimationFrame(syncVis);
        }
      },
      { passive: true }
    );
    window.addEventListener('resize', syncVis, { passive: true });
    syncVis();
  }

  function registerSw() {
    if (!hasDom || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    var doReg = function () {
      navigator.serviceWorker.register('/sw.js').catch(function () {});
    };
    if (document.readyState === 'complete') doReg();
    else window.addEventListener('load', doReg);
  }

  // 腳本載入當下同步讀取 #zd-boot（個人頁 SSR）或 zd-snap-v1，確保後續頁面腳本第一時間就拿到狀態
  var inlineBoot = readInlineBoot();
  if (inlineBoot) {
    applyBootstrapPayload(inlineBoot);
  } else if (hasDom) {
    var preSnap = readSnap();
    if (preSnap && preSnap.auth) {
      hasSnapAuth = preSnap.auth.st !== 'pending';
      if (hasSnapAuth && Array.isArray(preSnap.menuSlugs)) mc.state = normMc({ slugs: preSnap.menuSlugs });
      if (hasSnapAuth && Array.isArray(preSnap.favorites)) remoteFavorites = preSnap.favorites.slice();
      if (hasSnapAuth && Array.isArray(preSnap.fridge)) remoteFridge.items = preSnap.fridge.slice();
    }
  }

  function init() {
    if (mc.state.slugs.length) {
      updateBadges();
      syncMenuButtons(document);
    }
    syncFavButtons(document);
    mountBackToTop();
    menuCard.ready().then(function () {
      notifyMc();
      syncFavButtons(document);
      if (isActive()) favLocal.uploadAll();
    });
    registerSw();
  }
  if (hasDom) {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
  }

  root.ZDApp = {
    toast: toast,
    showToast: showToast,
    api: api,
    esc: esc,
    tagHtml: tagHtml,
    isLoggedIn: isLoggedIn,
    isActive: isActive,
    isPending: isPending,
    hasHousehold: hasHousehold,
    isSuperAdmin: isSuperAdmin,
    sanitizeNext: sanitizeNext,
    requireActive: requireActive,
    getAuth: getAuth,
    getBoot: getBoot,
    getFavorites: getFavorites,
    authReady: authReady,
    bootstrapReady: bootstrapReady,
    clearSnap: clearSnap,
    syncSnap: syncSnap,
    shopMerge: shopMerge,
    rowKeys: rowKeys,
    normIngName: normIngName,
    normalizeFridgeName: normalizeFridgeName,
    normalizeFridgeNames: normalizeFridgeNames,
    buildFridgeIndex: buildFridgeIndex,
    fridgeMatchRow: fridgeMatchRow,
    menuCard: menuCard,
    favLocal: favLocal,
    isFav: isFav,
    setFav: setFav,
    toggleFav: toggleFav,
    onFavChange: onFavChange,
    syncFavButtons: syncFavButtons,
    fridgeTimes: fridgeTimes,
    cardHtml: cardHtml,
    syncMenuButtons: syncMenuButtons,
    store: { get: lsGet, set: lsSet, del: lsDel, json: lsJson },
  };
})(window);
