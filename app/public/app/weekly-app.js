(function () {
  var W = window.ZDWeekly;
  if (!W || !window.ZDApp) return;

  var $ = function (id) { return document.getElementById(id); };
  var weekSel = $('wk-week');
  var daysEl = $('wk-days');
  var statusEl = $('wk-status');
  var prefForm = $('wk-pref-form');
  var prefSummary = $('wk-pref-summary');
  var picker = $('wk-picker');

  var apiData = null;      // 自動排菜的菜池（cfg、fam、dishes）
  var byAll = {};          // 菜池＋手動加的菜，排流程、查名稱用
  var poolData = null;     // 給排菜規則用：菜池，但查詢用 byAll
  var weekKey = '';
  var curPlan = null;
  var dayMeta = [];
  var lockedDays = {};
  var opened = {};
  var recentSet = {};
  var fridge = null;       // { data, items, have: {材料編號: true}, hits: {slug: 數量} }
  var pickDay = -1, pickPage = 1, pickTimer = null;
  var cmpRows = null;

  var STORE_FR = 'zd-wk-use-fridge';
  var useFridgeEl = $('wk-use-fridge');
  try {
    useFridgeEl.checked = location.hash.indexOf('fridge') >= 0 || localStorage.getItem(STORE_FR) === '1';
  } catch (e) {}

  function seedNow() {
    return Math.floor(Math.random() * 4294967295) + 1;
  }
  function blankMeta() {
    return [0, 1, 2, 3, 4, 5, 6].map(function () { return { off: false, people: null, extra: [] }; });
  }
  function dayPeople(day) {
    var m = dayMeta[day];
    return m && m.people ? m.people : apiData.cfg.servings;
  }
  function addDishes(list) {
    (list || []).forEach(function (d) { if (d && d.s) byAll[d.s] = d; });
  }
  function rebuildIndex(extra) {
    byAll = {};
    addDishes(apiData.dishes);
    addDishes(extra);
    poolData = { cfg: apiData.cfg, fam: apiData.fam, dishes: apiData.dishes, _by: byAll };
  }

  function hmClock(dinner, deltaMin) {
    var p = String(dinner).split(':');
    var base = Number(p[0]) * 60 + Number(p[1] || 0);
    var t = ((base + deltaMin) % 1440 + 1440) % 1440;
    return String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0');
  }

  // ───────── 冰箱：哪些菜用得到冰箱現有的主料 ─────────
  async function loadFridge() {
    if (!ZDApp.isLoggedIn()) return null;
    try {
      var res = await ZDApp.api('/api/fridge/state');
      var data = res.data, have = {}, hits = {};
      (res.items || []).forEach(function (nm) {
        data.entries.forEach(function (e) { if (e.n === nm) e.cv.forEach(function (c) { have[c] = true; }); });
      });
      data.dishes.forEach(function (d) {
        var n = 0;
        d.N.forEach(function (ni) { if (data.needs[ni].c.some(function (c) { return have[c]; })) n++; });
        if (n) hits[d.s] = n;
      });
      fridge = { data: data, items: res.items || [], have: have, hits: hits };
    } catch (e) {
      fridge = null;
    }
    return fridge;
  }

  // ───────── 排菜：留空的日子不排、鎖定的日子不動、可選「優先用掉冰箱食材」 ─────────
  function planInput(boostFridge) {
    var cfg = Object.assign({}, apiData.cfg, {
      slots: apiData.cfg.slots.map(function (sl, day) { return dayMeta[day] && dayMeta[day].off ? [] : sl.slice(); }),
    });
    var dishes = apiData.dishes;
    if (boostFridge && fridge) {
      dishes = dishes.map(function (d) { return fridge.hits[d.s] ? Object.assign({}, d, { fav: 1 }) : d; });
    }
    return { cfg: cfg, fam: apiData.fam, dishes: dishes, _by: byAll };
  }
  function keepDay(day) {
    return !!lockedDays[String(day)] || !!(dayMeta[day] && dayMeta[day].off);
  }
  function shareFam(a, b) {
    return !!(a && b && a.f.some(function (x) { return b.f.indexOf(x) >= 0; }));
  }
  function adjacentOk(days) {
    for (var d = 0; d < days.length - 1; d++) {
      var A = days[d], B = days[d + 1];
      for (var i = 0; i < A.length; i++) for (var j = 0; j < B.length; j++) if (shareFam(byAll[A[i]], byAll[B[j]])) return false;
    }
    return true;
  }
  function fridgeScore(days) {
    if (!fridge) return 0;
    var s = 0;
    days.forEach(function (l, d) {
      l.forEach(function (x) { var h = fridge.hits[x] || 0; s += d <= 2 ? h * 3 : h; });
    });
    return s;
  }
  // 平日之間互換整天（時間上限一樣），讓用到冰箱食材的日子排到週一到週三
  function reorderForFridge(days) {
    var free = [0, 1, 2, 3, 4].filter(function (d) { return !keepDay(d); });
    if (free.length < 2) return days;
    var best = days, bestS = fridgeScore(days);
    (function permute(arr, k) {
      if (k === arr.length) {
        var cand = days.slice();
        free.forEach(function (d, i) { cand[d] = days[arr[i]]; });
        var sc = fridgeScore(cand);
        if (sc > bestS && adjacentOk(cand)) { best = cand; bestS = sc; }
        return;
      }
      for (var i = k; i < arr.length; i++) {
        var t = arr[k]; arr[k] = arr[i]; arr[i] = t;
        permute(arr, k + 1);
        t = arr[k]; arr[k] = arr[i]; arr[i] = t;
      }
    })(free.slice(), 0);
    return best;
  }

  function generateOnce(boost) {
    var attempts = [true, false];
    for (var a = 0; a < attempts.length; a++) {
      var avoid = attempts[a] && Object.keys(recentSet).length > 0;
      var input = planInput(boost);
      if (avoid) input.dishes = input.dishes.filter(function (d) { return !recentSet[d.s]; });
      var fresh = W.plan(input, seedNow());
      if (!fresh) continue;
      var merged = { days: fresh.days.slice() };
      var hasKeep = false;
      for (var day = 0; day < 7; day++) {
        if (keepDay(day)) {
          hasKeep = true;
          merged.days[day] = curPlan && curPlan.days[day] ? curPlan.days[day].slice() : [];
        }
      }
      if (!hasKeep) return merged;
      // 和鎖定日子撞菜的，自動換一道
      var used = {};
      for (var d2 = 0; d2 < 7; d2++) if (keepDay(d2)) merged.days[d2].forEach(function (s) { used[s] = true; });
      var swapData = planInput(boost);
      for (var d3 = 0; d3 < 7; d3++) {
        if (keepDay(d3)) continue;
        for (var sl = 0; sl < merged.days[d3].length; sl++) {
          if (used[merged.days[d3][sl]]) {
            var alt = W.swap(swapData, merged, d3, sl, seedNow());
            if (alt) merged.days[d3][sl] = alt;
          }
          used[merged.days[d3][sl]] = true;
        }
      }
      return merged;
    }
    return null;
  }

  function generateRespectingLocks() {
    var useFr = useFridgeEl.checked && fridge && Object.keys(fridge.hits).length > 0;
    if (!useFr) return generateOnce(false);
    var best = null, bestS = -1;
    for (var i = 0; i < 8; i++) {
      var p = generateOnce(true);
      if (!p) continue;
      p.days = reorderForFridge(p.days);
      var sc = fridgeScore(p.days);
      if (sc > bestS) { best = p; bestS = sc; }
    }
    return best;
  }

  // 換一道：依這一天實際的菜和湯排法換（移除過的日子也可以換）
  function swapData() {
    var d = planInput(false);
    d.cfg = Object.assign({}, d.cfg, {
      slots: curPlan.days.map(function (l) { return l.map(function (s) { return byAll[s] ? byAll[s].k : 'd'; }); }),
    });
    return d;
  }

  function shopSlugsAndPeople() {
    var people = {}, slugs = [];
    curPlan.days.forEach(function (l, day) {
      var m = dayMeta[day];
      if (m.off) return;
      l.concat(m.extra).forEach(function (s) {
        if (!byAll[s]) return;
        if (slugs.indexOf(s) < 0) slugs.push(s);
        people[s] = (people[s] || 0) + dayPeople(day);
      });
    });
    return { slugs: slugs, people: people };
  }

  function cardHtml(d, label, day, kind, idx) {
    var thumb = d.th
      ? '<img class="dc-photo" src="/assets/photos/' + ZDApp.esc(d.th) + '" width="640" height="480" alt="' + ZDApp.esc(d.n) + '" loading="lazy">'
      : '';
    var fr = fridge && fridge.hits[d.s] ? '<span class="wk-fr-badge">用到冰箱的食材</span>' : '';
    var acts =
      kind === 'slot'
        ? '<button type="button" class="zd-btn zd-btn--secondary wk-swap" data-day="' + day + '" data-slot="' + idx + '">換一道</button>' +
          '<button type="button" class="zd-btn zd-btn--secondary wk-rm" data-day="' + day + '" data-slot="' + idx + '" aria-label="移除' + ZDApp.esc(d.n) + '">移除</button>'
        : '<button type="button" class="zd-btn zd-btn--secondary wk-rm-extra" data-day="' + day + '" data-s="' + ZDApp.esc(d.s) + '" aria-label="移除' + ZDApp.esc(d.n) + '">移除</button>';
    return (
      '<li class="dish-card card' + (d.th ? ' has-photo' : '') + (kind === 'extra' ? ' wk-extra' : '') + '" data-s="' + ZDApp.esc(d.s) + '">' +
      '<p class="zd-small wk-kind">' + ZDApp.esc(label) + (d.recent ? '<span class="wk-recent-badge">上週吃過</span>' : '') + fr + '</p>' +
      '<a href="/recipes/' + ZDApp.esc(d.s) + '">' + thumb +
      '<p class="zd-kicker">' + ZDApp.esc(d.r) + '</p>' +
      '<h3 class="h2 dc-name">' + ZDApp.esc(d.n) + '</h3>' +
      '<p class="dc-tag">' + ZDApp.tagHtml(d.tag) + '</p>' +
      '<p class="zd-small dc-meta">' + ZDApp.esc(d.cm) + '</p></a>' +
      '<div class="wk-card-acts">' + acts + '</div></li>'
    );
  }

  function renderPlan() {
    if (!curPlan || !apiData) return;
    var cfg = apiData.cfg;
    // 加菜面板放在當天卡片下面；重畫前先移回清單後面，免得跟著被清掉
    if (daysEl.contains(picker)) daysEl.parentNode.insertBefore(picker, daysEl.nextSibling);
    daysEl.innerHTML = '';

    curPlan.days.forEach(function (l, day) {
      var m = dayMeta[day];
      var sec = document.createElement('li');
      sec.className = 'wk-day' + (m.off ? ' is-off' : '');
      sec.dataset.day = String(day);
      var isLk = !!lockedDays[String(day)];
      var wkend = cfg.weekend.indexOf(day) >= 0;
      var ppl = dayPeople(day);

      var headRow = document.createElement('div');
      headRow.className = 'wk-day-head-row';
      headRow.innerHTML =
        '<h2 class="h2 wk-dayh">' + ZDApp.esc(cfg.days[day]) + (m.off ? '<span class="wk-off-badge">不開火</span>' : '') + '</h2>' +
        '<div class="wk-day-ctrls">' +
        (m.off
          ? ''
          : '<span class="wk-ppl" role="group" aria-label="' + ZDApp.esc(cfg.days[day]) + '人數">' +
            '<button type="button" class="wk-ppl-b" data-ppl-day="' + day + '" data-d="-1" aria-label="少 1 人"' + (ppl <= 1 ? ' disabled' : '') + '>−</button>' +
            '<span class="wk-ppl-v" data-ppl-v="' + day + '">' + ppl + ' 人</span>' +
            '<button type="button" class="wk-ppl-b" data-ppl-day="' + day + '" data-d="1" aria-label="多 1 人"' + (ppl >= 20 ? ' disabled' : '') + '>＋</button>' +
            (m.people ? '<button type="button" class="wk-ppl-reset" data-ppl-reset="' + day + '">改回全週 ' + cfg.servings + ' 人</button>' : '') +
            '</span>') +
        '<button type="button" class="zd-btn zd-btn--secondary wk-off-btn" data-off-day="' + day + '" aria-pressed="' + (m.off ? 'true' : 'false') + '">' +
        (m.off ? '改回要煮' : '今天不煮（留空）') + '</button>' +
        (m.off
          ? ''
          : '<button type="button" class="zd-btn zd-btn--secondary wk-lock-btn" data-lock-day="' + day + '" aria-pressed="' + (isLk ? 'true' : 'false') + '">' +
            (isLk ? '🔒 已鎖定這天' : '🔓 鎖定這天') + '</button>') +
        '</div>';
      sec.appendChild(headRow);

      if (m.off) {
        var offp = document.createElement('p');
        offp.className = 'zd-small wk-off-note';
        offp.textContent = '這天不開火：自動排菜和買菜清單都會跳過這天。';
        sec.appendChild(offp);
        daysEl.appendChild(sec);
        return;
      }

      var all = l.concat(m.extra).filter(function (s) { return byAll[s]; });
      var sc = all.length && all.length <= 6 ? W.schedule(poolData, all) : null;
      if (sc && sc.total !== null) {
        var tip = document.createElement('p');
        tip.className = 'wk-daytip';
        tip.innerHTML =
          '<span class="wk-daykind">' + (wkend ? '週末' : '平日') + '</span>' +
          '<span class="wk-hands">人要顧約 ' + sc.hands + ' 分鐘</span>' +
          '<span class="wk-start">從 ' + ZDApp.esc(sc.startClock) + ' 開始</span>' +
          '<span class="wk-dinner zd-small">' + ZDApp.esc(cfg.dinner) + ' 開飯</span>';
        sec.appendChild(tip);
        if (sc.rc && byAll[sc.rc.item]) {
          var rc = document.createElement('p');
          rc.className = 'wk-rc';
          rc.textContent = '電鍋湯「' + byAll[sc.rc.item].n + '」：開飯前 ' + sc.rc.before + ' 分鐘先下電鍋（' + sc.rc.clock + '）';
          sec.appendChild(rc);
        }
      } else if (all.length > 6) {
        var many = document.createElement('p');
        many.className = 'zd-small wk-daytip';
        many.textContent = '這天的菜比較多，流程請照各食譜的步驟安排。';
        sec.appendChild(many);
      }

      var ul = document.createElement('ul');
      ul.className = 'dish-grid wk-cards';
      var nDish = l.filter(function (s) { return byAll[s] && byAll[s].k === 'd'; }).length, nd = 0, html = '';
      l.forEach(function (s, k) {
        var d = byAll[s];
        if (!d) return;
        var lab = d.k === 's' ? '湯' : nDish > 1 ? '菜 ' + ++nd : '菜';
        html += cardHtml(d, lab, day, 'slot', k);
      });
      m.extra.forEach(function (s) {
        var d = byAll[s];
        if (d) html += cardHtml(d, '加菜', day, 'extra', 0);
      });
      ul.innerHTML = html;
      if (!all.length) {
        var empty = document.createElement('p');
        empty.className = 'finder-tip wk-empty';
        empty.textContent = '這天還沒有菜。按「重排未鎖定天數」自動排，或用下面的「＋加菜」自己挑。';
        sec.appendChild(empty);
      }
      sec.appendChild(ul);

      var addRow = document.createElement('div');
      addRow.className = 'wk-add-row';
      addRow.innerHTML = '<button type="button" class="zd-btn zd-btn--secondary wk-add-btn" data-add-day="' + day + '" aria-expanded="' + (pickDay === day ? 'true' : 'false') + '" aria-controls="wk-picker">＋加菜</button>';
      sec.appendChild(addRow);
      if (pickDay === day) sec.appendChild(picker);

      if (sc && sc.total !== null) {
        var det = document.createElement('div');
        det.className = 'wk-plan';
        var isOpen = !!opened[day];
        var pid = 'wk-plan-' + day;
        var lines = sc.tasks
          .slice()
          .sort(function (a, b) { return a.start - b.start || a.end - b.end; })
          .map(function (q) {
            var who = q.item === 'rice' ? '煮飯' : byAll[q.item] ? byAll[q.item].n : q.item;
            var when = hmClock(cfg.dinner, q.start - sc.total) + '–' + hmClock(cfg.dinner, q.end - sc.total);
            var where = q.kind === 'prep' ? '備料' : q.kind === 'wait' ? '等待・' + (q.lab || '等待') : q.eq === 3 ? '電鍋' : '爐 ' + q.lane + '・' + cfg.eq[q.eq];
            return '<li class="wk-tl-i"><span class="wk-tl-t">' + ZDApp.esc(when) + '</span><span class="wk-tl-w">' + ZDApp.esc(where) + '</span><span class="wk-tl-n">' + ZDApp.esc(who) + '</span></li>';
          })
          .join('');
        det.innerHTML =
          '<button type="button" class="wk-plan-btn" aria-expanded="' + (isOpen ? 'true' : 'false') + '" aria-controls="' + pid + '" data-day="' + day + '">' +
          '<span class="wk-plan-mark">' + (isOpen ? '▾' : '▸') + '</span><span class="wk-plan-lab">這一晚怎麼排（流程）</span><span class="wk-plan-act">' + (isOpen ? '收合' : '展開') + '</span></button>' +
          '<div class="wk-plan-body" id="' + pid + '"' + (isOpen ? '' : ' hidden') + '><ol class="wk-tl">' + lines + '</ol>' +
          '<p class="zd-small wk-tl-note">以 ' + ZDApp.esc(cfg.dinner) + ' 開飯計。開飯＝全部上桌。</p></div>';
        sec.appendChild(det);
      }
      daysEl.appendChild(sec);
    });

    if (pickDay < 0 && !picker.hidden) picker.hidden = true;
    var sp = shopSlugsAndPeople();
    var offN = dayMeta.filter(function (m) { return m.off; }).length;
    $('wk-shopn').textContent = '（' + sp.slugs.length + ' 道' + (offN ? '・' + offN + ' 天不開火' : '') + '）';
    renderFridgeNote();
  }

  function renderFridgeNote() {
    var el = $('wk-fridge-note');
    if (!useFridgeEl.checked) { el.hidden = true; return; }
    el.hidden = false;
    if (!ZDApp.isLoggedIn()) { el.textContent = '登入後才讀得到家裡的冰箱。'; return; }
    if (!fridge || !fridge.items.length) { el.innerHTML = '冰箱裡還沒有東西，先到<a href="/fridge">冰箱找菜</a>加進手邊的食材。'; return; }
    var early = 0;
    [0, 1, 2].forEach(function (d) { if (!dayMeta[d].off) curPlan.days[d].concat(dayMeta[d].extra).forEach(function (s) { if (fridge.hits[s]) early++; }); });
    el.textContent = '冰箱現有：' + fridge.items.join('、') + '。週一到週三排了 ' + early + ' 道用得到這些食材的菜。';
  }

  function fillPreferences(pref) {
    if (!pref) return;
    $('p-dinner').value = pref.dinner_time || '20:00';
    $('p-earliest').value = pref.earliest_start || '17:30';
    $('p-we-earliest').value = pref.weekend_earliest_start || '16:30';
    $('p-servings').value = pref.menu_servings || 2;
    $('p-wd-max').value = pref.weekday_max_min || 20;
    $('p-night-max').value = pref.weeknight_total_max_min || 30;
    $('p-we-max').value = pref.weekend_max_min || 120;
    $('p-burners').value = pref.burners || 2;
    $('p-wd-d').value = pref.weeknight_dishes ?? 2;
    $('p-wd-s').value = pref.weeknight_soups ?? 1;
    $('p-we-d').value = pref.weekend_dishes ?? 2;
    $('p-we-s').value = pref.weekend_soups ?? 1;
    $('p-allow-spicy').checked = !!pref.allow_spicy;
    $('p-allow-addon').checked = pref.allow_spicy_addon !== false;
    $('p-avoid-recent').checked = pref.avoid_recent_weeks !== false;
    $('p-rice').value = pref.rice_mode || 'ready';
    var eqSet = {};
    (pref.allowed_tools || ['wok', 'pan', 'pot', 'cooker']).forEach(function (x) { eqSet[x] = true; });
    document.querySelectorAll('input[name="p-eq"]').forEach(function (cb) { cb.checked = !!eqSet[cb.value]; });
    prefSummary.textContent =
      pref.dinner_time + ' 開飯・' + pref.menu_servings + ' 人份・可排菜池 ' + (apiData ? apiData.dishes.length : 0) + ' 道';
  }

  async function savePlan(showToast) {
    if (!ZDApp.isLoggedIn() || !curPlan) return;
    try {
      await ZDApp.api('/api/weekly/plan', {
        method: 'PUT',
        body: { week_key: weekKey, days: curPlan.days, locked: lockedDays, servings: apiData.cfg.servings, day_meta: dayMeta },
      });
      if (showToast) {
        ZDApp.toast('已儲存 ' + weekKey + ' 家庭菜單！');
        statusEl.textContent = '已同步儲存至雲端（' + weekKey + '）。';
      } else if (statusEl.textContent.indexOf('已自動存檔') < 0) {
        statusEl.textContent = statusEl.textContent.replace(/（尚未存檔）/, '') + '（已自動存檔）';
      }
    } catch (e) {
      ZDApp.toast(e.message);
    }
  }
  function changed() {
    renderPlan();
    if (ZDApp.isLoggedIn()) savePlan(false);
  }

  async function loadWeek(targetWeek) {
    try {
      var qs = targetWeek ? '?week=' + encodeURIComponent(targetWeek) : '';
      var res = await ZDApp.api('/api/weekly/state' + qs);
      apiData = res.data;
      weekKey = res.week_key;
      rebuildIndex(res.extra_dishes);
      recentSet = {};
      (res.recent_slugs || []).forEach(function (s) { recentSet[s] = true; });
      if (useFridgeEl.checked || ZDApp.isLoggedIn()) await loadFridge();

      var weeks = [res.current_week, res.next_week].concat(res.saved_weeks || []);
      weeks = weeks.filter(function (w, i) { return w && weeks.indexOf(w) === i; });
      weekSel.innerHTML = weeks
        .map(function (w) {
          var tag = w === res.current_week ? '（本週）' : w === res.next_week ? '（下週）' : '';
          return '<option value="' + ZDApp.esc(w) + '"' + (w === weekKey ? ' selected' : '') + '>' + ZDApp.esc(w + tag) + '</option>';
        })
        .join('');
      fillPreferences(res.preferences);

      pickDay = -1;
      picker.hidden = true;
      if (res.plan && res.plan.days && res.plan.days.length === 7) {
        curPlan = { days: res.plan.days.map(function (l) { return l.filter(function (s) { return byAll[s]; }); }) };
        lockedDays = res.plan.locked || {};
        dayMeta = (res.plan.day_meta && res.plan.day_meta.length === 7 ? res.plan.day_meta : blankMeta()).map(function (m) {
          return { off: !!m.off, people: m.people || null, extra: (m.extra || []).filter(function (s) { return byAll[s]; }) };
        });
        var neverPlanned = curPlan.days.every(function (l) { return !l.length; });
        if (neverPlanned) {
          // 只從食譜頁排了幾道菜、還沒自動排過：其餘照規則排好，手動加的菜保留
          var gen = generateRespectingLocks();
          if (gen) curPlan = gen;
          statusEl.textContent = '已依規則排好 ' + weekKey + '，並保留你另外加的菜。';
          renderPlan();
          savePlan(false);
          return;
        }
        statusEl.textContent = '已載入 ' + weekKey + ' 已存檔菜單' + (res.plan.updated_by ? '（由 ' + res.plan.updated_by + ' 更新）' : '') + '。';
      } else {
        lockedDays = {};
        dayMeta = blankMeta();
        curPlan = null;
        curPlan = generateRespectingLocks();
        statusEl.textContent = curPlan ? '已依規則自動排好 ' + weekKey + '（尚未存檔）。' : '目前條件太嚴格排不出 7 天菜單，請放寬設定後再試。';
      }
      renderPlan();
    } catch (e) {
      statusEl.textContent = e.message;
    }
  }

  // ───────── 加菜面板 ─────────
  function openPicker(day) {
    pickDay = day;
    pickPage = 1;
    $('wk-pick-day').textContent = apiData.cfg.days[day];
    picker.hidden = false;
    renderPlan();
    loadPicker();
    var q = $('wk-pick-q');
    if (q) q.focus({ preventScroll: true });
  }
  function closePicker() {
    pickDay = -1;
    picker.hidden = true;
    renderPlan();
  }
  async function loadPicker() {
    var p = new URLSearchParams({ page: String(pickPage), pageSize: '8' });
    var q = $('wk-pick-q').value.trim();
    if (q) p.set('q', q);
    if ($('wk-pick-grp').value) p.set('grp', $('wk-pick-grp').value);
    if ($('wk-pick-time').value) p.set('time', $('wk-pick-time').value);
    if ($('wk-pick-fav') && $('wk-pick-fav').checked) p.set('fav', '1');
    try {
      var res = await ZDApp.api('/api/recipes?' + p.toString());
      $('wk-pick-n').textContent = '共 ' + res.total + ' 道' + (res.totalPages > 1 ? '（第 ' + res.page + ' / ' + res.totalPages + ' 頁）' : '');
      var m = pickDay >= 0 ? dayMeta[pickDay] : null;
      $('wk-pick-list').innerHTML = res.items
        .map(function (d) {
          var on = m && (curPlan.days[pickDay].indexOf(d.slug) >= 0 || m.extra.indexOf(d.slug) >= 0);
          return (
            '<li class="wk-pick-i">' +
            '<span class="wk-pick-t"><a href="/recipes/' + ZDApp.esc(d.slug) + '" target="_blank" rel="noopener">' + ZDApp.esc(d.name) + '</a>' +
            '<span class="zd-small">' + ZDApp.esc([d.region_label, d.card_meta].filter(Boolean).join('・')) + '</span></span>' +
            '<button type="button" class="zd-btn ' + (on ? 'zd-btn--secondary' : 'zd-btn--primary') + ' wk-pick-add" data-s="' + ZDApp.esc(d.slug) + '"' + (on ? ' disabled' : '') + '>' +
            (on ? '已在這天' : '加到' + ZDApp.esc(apiData.cfg.days[pickDay])) + '</button></li>'
          );
        })
        .join('');
      var ph = '';
      if (res.page > 1) ph += '<button type="button" class="zd-btn zd-btn--secondary" data-p="' + (res.page - 1) + '">上一頁</button>';
      ph += '<span class="zd-small">第 ' + res.page + ' / ' + res.totalPages + ' 頁</span>';
      if (res.page < res.totalPages) ph += '<button type="button" class="zd-btn zd-btn--secondary" data-p="' + (res.page + 1) + '">下一頁</button>';
      $('wk-pick-pager').innerHTML = res.totalPages > 1 ? ph : '';
    } catch (e) {
      $('wk-pick-n').textContent = e.message;
    }
  }
  async function addExtra(day, slug) {
    if (!byAll[slug]) {
      var res = await ZDApp.api('/api/weekly/dishes?slugs=' + encodeURIComponent(slug));
      addDishes(res.dishes);
    }
    if (!byAll[slug]) { ZDApp.toast('這道菜沒有排菜資料，暫時不能加進菜單'); return; }
    var m = dayMeta[day];
    if (curPlan.days[day].indexOf(slug) >= 0 || m.extra.indexOf(slug) >= 0) return;
    m.extra.push(slug);
    m.off = false;
    changed();
    loadPicker();
    ZDApp.toast('已把「' + byAll[slug].n + '」加到' + apiData.cfg.days[day]);
  }

  picker.addEventListener('click', function (e) {
    var b = e.target.closest('.wk-pick-add');
    if (b && pickDay >= 0) { addExtra(pickDay, b.dataset.s); return; }
    var pg = e.target.closest('button[data-p]');
    if (pg) { pickPage = Number(pg.dataset.p); loadPicker(); return; }
    if (e.target.closest('#wk-pick-close')) closePicker();
  });
  $('wk-pick-q').addEventListener('input', function () {
    clearTimeout(pickTimer);
    pickPage = 1;
    pickTimer = setTimeout(loadPicker, 200);
  });
  ['wk-pick-grp', 'wk-pick-time', 'wk-pick-fav'].forEach(function (id) {
    var el = $(id);
    if (el) el.addEventListener('change', function () { pickPage = 1; loadPicker(); });
  });

  // ───────── 送進買菜清單 ─────────
  function mergeMode() {
    var r = document.querySelector('input[name="wk-merge"]:checked');
    return !!(r && r.value === '1');
  }
  $('wk-push-shop').addEventListener('click', async function () {
    if (!curPlan) return;
    var sp = shopSlugsAndPeople();
    if (!sp.slugs.length) { ZDApp.toast('這週還沒有排菜'); return; }
    if (!ZDApp.isLoggedIn()) {
      location.href = '/shopping#d=' + sp.slugs.join(',') + '&pp=' + sp.slugs.map(function (s) { return s + ':' + sp.people[s]; }).join(',');
      return;
    }
    try {
      await ZDApp.api('/api/weekly/push-shopping', {
        method: 'POST',
        body: { slugs: sp.slugs, dish_people: sp.people, people: apiData.cfg.servings, merge: mergeMode() },
      });
      ZDApp.toast('已將本週 ' + sp.slugs.length + ' 道菜加進家庭買菜清單！');
      setTimeout(function () { location.href = '/shopping'; }, 600);
    } catch (e) {
      ZDApp.toast(e.message);
    }
  });

  var shopMeta = null;
  $('wk-cmp-open').addEventListener('click', async function () {
    if (!curPlan) return;
    if (!ZDApp.isLoggedIn()) { ZDApp.toast('請先登入，才能比對家裡的冰箱'); return; }
    var sp = shopSlugsAndPeople();
    if (!sp.slugs.length) { ZDApp.toast('這週還沒有排菜'); return; }
    try {
      var got = await Promise.all([
        shopMeta ? Promise.resolve(shopMeta) : ZDApp.api('/api/shopping/meta'),
        ZDApp.api('/api/shopping/dishes?slugs=' + encodeURIComponent(sp.slugs.join(','))),
        loadFridge(),
      ]);
      shopMeta = got[0];
      var mg = ZDApp.shopMerge(window.ZDShop, shopMeta, got[1].dishes || [], sp.slugs, {}, 0, sp.people);
      var frHave = {};
      if (fridge) Object.keys(fridge.have).forEach(function (c) { frHave[c] = true; });   // have 的鍵就是食材代號（ing/xxx）
      var miss = [], have = [];
      mg.res.groups.forEach(function (g) {
        g.items.forEach(function (r) {
          var keys = ZDApp.rowKeys(mg.data, r);
          var row = { key: keys[0], ci: r.ci, name: r.name + (r.opt ? '（可省）' : ''), amt: window.ZDShop.amountText(mg.data, r), dishes: r.dishes, staple: false };
          if (keys.some(function (k) { return frHave[k]; })) { row.why = '冰箱有'; have.push(row); } else miss.push(row);
        });
      });
      mg.res.staples.forEach(function (r) {
        have.push({ key: ZDApp.rowKeys(mg.data, r)[0], ci: r.ci, name: r.name, amt: '', dishes: r.dishes, staple: true, why: '家裡常備' });
      });
      cmpRows = { miss: miss, have: have, slugs: sp.slugs, people: sp.people };
      var li = function (r, on, list) {
        return '<li class="sl-row"><label><input type="checkbox" class="wk-cmp-cb" data-list="' + list + '" data-key="' + ZDApp.esc(r.key) + '"' + (on ? ' checked' : '') + '>' +
          '<span class="sl-name"><span class="sl-nm">' + ZDApp.esc(r.name) + (r.why ? '<span class="wk-cmp-why">' + ZDApp.esc(r.why) + '</span>' : '') + '</span>' +
          '<span class="sl-for">用在：' + ZDApp.esc(r.dishes.join('、')) + '</span></span></label>' +
          (r.amt ? '<span class="ing-qty sl-amt">' + ZDApp.esc(r.amt) + '</span>' : '') + '</li>';
      };
      $('wk-cmp-miss').innerHTML = miss.map(function (r) { return li(r, true, 'miss'); }).join('') || '<li class="zd-small">全部都有，不用另外買。</li>';
      $('wk-cmp-have').innerHTML = have.map(function (r) { return li(r, false, 'have'); }).join('') || '<li class="zd-small">冰箱裡沒有這週用得到的材料。</li>';
      $('wk-cmp-missn').textContent = '（' + miss.length + ' 樣）';
      $('wk-cmp-haven').textContent = '（' + have.length + ' 樣）';
      $('wk-cmp-sum').textContent =
        '這週 ' + sp.slugs.length + ' 道菜，冰箱現有：' + (fridge && fridge.items.length ? fridge.items.join('、') : '（空的）') + '。確認後只把勾起來的送進買菜清單。';
      $('wk-cmp').hidden = false;
      $('wk-cmp').scrollIntoView({ block: 'nearest' });
    } catch (e) {
      ZDApp.toast(e.message);
    }
  });
  $('wk-cmp-cancel').addEventListener('click', function () { $('wk-cmp').hidden = true; cmpRows = null; });
  $('wk-cmp-ok').addEventListener('click', async function () {
    if (!cmpRows) return;
    var checked = {};
    document.querySelectorAll('.wk-cmp-cb').forEach(function (cb) { if (cb.checked) checked[cb.dataset.list + ':' + cb.dataset.key] = true; });
    var skip = [], staplesOn = {}, buy = 0;
    cmpRows.miss.forEach(function (r) { if (checked['miss:' + r.key]) buy++; else skip.push(r.key); });
    cmpRows.have.forEach(function (r) {
      var on = checked['have:' + r.key];
      if (r.staple) { if (on) { staplesOn[String(r.ci)] = true; buy++; } return; }
      if (on) buy++; else skip.push(r.key);
    });
    try {
      await ZDApp.api('/api/weekly/push-shopping', {
        method: 'POST',
        body: { slugs: cmpRows.slugs, dish_people: cmpRows.people, people: apiData.cfg.servings, merge: mergeMode(), skip: skip, staples_on: staplesOn },
      });
      ZDApp.toast('已把要買的 ' + buy + ' 樣送進買菜清單（冰箱有的先不買）');
      $('wk-cmp').hidden = true;
      setTimeout(function () { location.href = '/shopping'; }, 700);
    } catch (e) {
      ZDApp.toast(e.message);
    }
  });

  // ───────── 其他操作 ─────────
  weekSel.addEventListener('change', function () { loadWeek(weekSel.value); });

  useFridgeEl.addEventListener('change', async function () {
    try { localStorage.setItem(STORE_FR, useFridgeEl.checked ? '1' : '0'); } catch (e) {}
    if (useFridgeEl.checked && !fridge) await loadFridge();
    renderPlan();
    if (useFridgeEl.checked) statusEl.textContent = '已開啟：重排時會優先把用得到冰箱食材的菜排在週一到週三。';
  });

  $('wk-reroll').addEventListener('click', async function () {
    if (useFridgeEl.checked) await loadFridge();
    var next = generateRespectingLocks();
    if (!next) { ZDApp.toast('這次排不出符合條件的一週，請放寬設定或再試一次'); return; }
    curPlan = next;
    statusEl.textContent = useFridgeEl.checked && fridge && Object.keys(fridge.hits).length
      ? '已重排未鎖定的日子，並把用得到冰箱食材的菜優先排在週一到週三。'
      : '已重排未鎖定的日子。';
    changed();
  });

  $('wk-save').addEventListener('click', function () { savePlan(true); });

  daysEl.addEventListener('click', function (e) {
    var t = e.target;
    var offBtn = t.closest('[data-off-day]');
    if (offBtn) {
      var od = Number(offBtn.dataset.offDay);
      dayMeta[od].off = !dayMeta[od].off;
      if (dayMeta[od].off && pickDay === od) { pickDay = -1; picker.hidden = true; }
      ZDApp.toast(dayMeta[od].off ? apiData.cfg.days[od] + '設成不開火' : apiData.cfg.days[od] + '改回要煮');
      changed();
      return;
    }
    var pplBtn = t.closest('[data-ppl-day]');
    if (pplBtn) {
      var pd = Number(pplBtn.dataset.pplDay);
      var nv = Math.min(20, Math.max(1, dayPeople(pd) + Number(pplBtn.dataset.d)));
      dayMeta[pd].people = nv === apiData.cfg.servings ? null : nv;
      changed();
      return;
    }
    var pplReset = t.closest('[data-ppl-reset]');
    if (pplReset) { dayMeta[Number(pplReset.dataset.pplReset)].people = null; changed(); return; }
    var lockBtn = t.closest('[data-lock-day]');
    if (lockBtn) {
      var d = lockBtn.dataset.lockDay;
      lockedDays[d] = !lockedDays[d];
      changed();
      return;
    }
    var addBtn = t.closest('[data-add-day]');
    if (addBtn) {
      var ad = Number(addBtn.dataset.addDay);
      if (pickDay === ad) closePicker(); else openPicker(ad);
      return;
    }
    var planBtn = t.closest('.wk-plan-btn');
    if (planBtn) {
      var day0 = Number(planBtn.dataset.day);
      opened[day0] = !opened[day0];
      renderPlan();
      return;
    }
    var rmBtn = t.closest('.wk-rm');
    if (rmBtn) {
      var rd = Number(rmBtn.dataset.day), rs = Number(rmBtn.dataset.slot);
      var gone = curPlan.days[rd].splice(rs, 1)[0];
      ZDApp.toast('已從' + apiData.cfg.days[rd] + '移除「' + (byAll[gone] ? byAll[gone].n : gone) + '」');
      changed();
      return;
    }
    var rmX = t.closest('.wk-rm-extra');
    if (rmX) {
      var xd = Number(rmX.dataset.day);
      dayMeta[xd].extra = dayMeta[xd].extra.filter(function (s) { return s !== rmX.dataset.s; });
      ZDApp.toast('已移除加的菜');
      changed();
      return;
    }
    var swapBtn = t.closest('.wk-swap');
    if (swapBtn && curPlan) {
      var day = Number(swapBtn.dataset.day);
      var slot = Number(swapBtn.dataset.slot);
      var alt = W.swap(swapData(), curPlan, day, slot, seedNow());
      if (!alt) { ZDApp.toast('這一天沒有其他符合規則的菜可以換了'); return; }
      curPlan.days[day][slot] = alt;
      changed();
      ZDApp.toast('已更換為「' + byAll[alt].n + '」');
    }
  });

  prefForm.addEventListener('submit', async function (e) {
    e.preventDefault();
    var eqs = Array.prototype.slice.call(document.querySelectorAll('input[name="p-eq"]:checked')).map(function (x) { return x.value; });
    var payload = {
      dinner_time: $('p-dinner').value,
      earliest_start: $('p-earliest').value,
      weekend_earliest_start: $('p-we-earliest').value,
      menu_servings: Number($('p-servings').value),
      weekday_max_min: Number($('p-wd-max').value),
      weeknight_total_max_min: Number($('p-night-max').value),
      weekend_max_min: Number($('p-we-max').value),
      burners: Number($('p-burners').value),
      weeknight_dishes: Number($('p-wd-d').value),
      weeknight_soups: Number($('p-wd-s').value),
      weekend_dishes: Number($('p-we-d').value),
      weekend_soups: Number($('p-we-s').value),
      allow_spicy: $('p-allow-spicy').checked,
      allow_spicy_addon: $('p-allow-addon').checked,
      avoid_recent_weeks: $('p-avoid-recent').checked,
      rice_mode: $('p-rice').value,
      allowed_tools: eqs,
    };
    if (!ZDApp.isLoggedIn()) { ZDApp.toast('請先登入才能將規則永久儲存到家庭設定'); return; }
    try {
      await ZDApp.api('/api/weekly/preferences', { method: 'PUT', body: payload });
      $('wk-pref-msg').textContent = '規則已儲存，正在重新載入菜池...';
      ZDApp.toast('家庭排菜規則已更新！');
      await loadWeek(weekKey);
    } catch (err) {
      ZDApp.toast(err.message);
    }
  });

  loadWeek('');
})();
