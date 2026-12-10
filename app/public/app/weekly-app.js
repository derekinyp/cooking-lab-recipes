(function () {
  var W = window.ZDWeekly;
  if (!W || !window.ZDApp) return;

  var $ = function (id) { return document.getElementById(id); };
  var weekSel = $('wk-week');
  var daysEl = $('wk-days');
  var statusEl = $('wk-status');
  var prefForm = $('wk-pref-form');
  var prefSummary = $('wk-pref-summary');

  var apiData = null;
  var weekKey = '';
  var curPlan = null;
  var lockedDays = {};
  var opened = {};
  var recentSet = {};

  function seedNow() {
    return Math.floor(Math.random() * 4294967295) + 1;
  }

  function dishBySlug() {
    var m = {};
    (apiData.dishes || []).forEach(function (d) { m[d.s] = d; });
    return m;
  }

  function hmClock(dinner, deltaMin) {
    var p = String(dinner).split(':');
    var base = Number(p[0]) * 60 + Number(p[1] || 0);
    var t = ((base + deltaMin) % 1440 + 1440) % 1440;
    return String(Math.floor(t / 60)).padStart(2, '0') + ':' + String(t % 60).padStart(2, '0');
  }

  function generateRespectingLocks() {
    // 若沒有鎖定任何一天，直接跑完整排程（盡量避開上週吃過的菜）
    var hasLock = curPlan && Object.keys(lockedDays).some(function (k) { return lockedDays[k]; });
    // 暫時過濾掉上週吃過的菜嘗試排一次；排不出來就放寬回全部菜池
    var attempts = [true, false];
    for (var a = 0; a < attempts.length; a++) {
      var avoid = attempts[a] && Object.keys(recentSet).length > 0;
      var pool = avoid
        ? Object.assign({}, apiData, {
            dishes: apiData.dishes.filter(function (d) { return !recentSet[d.s]; }),
          })
        : apiData;
      var fresh = W.plan(pool, seedNow());
      if (!fresh) continue;
      if (!hasLock) return fresh;
      // 保留鎖定的日子，其餘天數用新排的（若有撞菜則自動嘗試 swap）
      var merged = { days: fresh.days.slice() };
      for (var day = 0; day < 7; day++) {
        if (lockedDays[String(day)] && curPlan.days[day]) {
          merged.days[day] = curPlan.days[day].slice();
        }
      }
      // 清除重複菜色
      var used = {};
      for (var d2 = 0; d2 < 7; d2++) {
        if (lockedDays[String(d2)]) {
          merged.days[d2].forEach(function (s) { used[s] = true; });
        }
      }
      for (var d3 = 0; d3 < 7; d3++) {
        if (lockedDays[String(d3)]) continue;
        for (var sl = 0; sl < merged.days[d3].length; sl++) {
          if (used[merged.days[d3][sl]]) {
            var alt = W.swap(apiData, merged, d3, sl, seedNow());
            if (alt) merged.days[d3][sl] = alt;
          }
          used[merged.days[d3][sl]] = true;
        }
      }
      return merged;
    }
    return null;
  }

  function renderPlan() {
    if (!curPlan || !apiData) return;
    var by = dishBySlug();
    daysEl.innerHTML = '';

    curPlan.days.forEach(function (l, day) {
      var sec = document.createElement('li');
      sec.className = 'wk-day';
      var isLk = !!lockedDays[String(day)];
      var wkend = apiData.cfg.weekend.indexOf(day) >= 0;
      var sc = W.schedule(apiData, l);

      var headRow = document.createElement('div');
      headRow.className = 'wk-day-head-row';
      headRow.innerHTML =
        '<h2 class="h2 wk-dayh">' + ZDApp.esc(apiData.cfg.days[day]) + '</h2>' +
        '<button type="button" class="zd-btn zd-btn--secondary wk-lock-btn" data-lock-day="' + day + '" aria-pressed="' + (isLk ? 'true' : 'false') + '">' +
        (isLk ? '🔒 已鎖定這天' : '🔓 鎖定這天') + '</button>';
      sec.appendChild(headRow);

      if (sc && sc.total !== null) {
        var tip = document.createElement('p');
        tip.className = 'wk-daytip';
        tip.innerHTML =
          '<span class="wk-daykind">' + (wkend ? '週末' : '平日') + '</span>' +
          '<span class="wk-hands">人要顧約 ' + sc.hands + ' 分鐘</span>' +
          '<span class="wk-start">從 ' + ZDApp.esc(sc.startClock) + ' 開始</span>' +
          '<span class="wk-dinner zd-small">' + ZDApp.esc(apiData.cfg.dinner) + ' 開飯</span>';
        sec.appendChild(tip);
        if (sc.rc && by[sc.rc.item]) {
          var rc = document.createElement('p');
          rc.className = 'wk-rc';
          rc.textContent =
            '電鍋湯「' + by[sc.rc.item].n + '」：開飯前 ' + sc.rc.before + ' 分鐘先下電鍋（' + sc.rc.clock + '）';
          sec.appendChild(rc);
        }
      }

      var ul = document.createElement('ul');
      ul.className = 'dish-grid wk-cards';
      var slots = apiData.cfg.slots[day];
      var nd = 0;
      l.forEach(function (s, k) {
        var d = by[s];
        if (!d) return;
        var isSoup = slots[k] === 's';
        var lab = isSoup ? '湯' : slots.filter(function (x) { return x === 'd'; }).length > 1 ? '菜 ' + ++nd : '菜';
        var thumb = d.th
          ? '<img class="dc-photo" src="/assets/photos/' + ZDApp.esc(d.th) + '" width="640" height="480" alt="' + ZDApp.esc(d.n) + '" loading="lazy">'
          : '';
        var li = document.createElement('li');
        li.className = 'dish-card card' + (d.th ? ' has-photo' : '');
        li.innerHTML =
          '<p class="zd-small wk-kind">' + ZDApp.esc(lab) + (d.recent ? '<span class="wk-recent-badge">上週吃過</span>' : '') + '</p>' +
          '<a href="/recipes/' + ZDApp.esc(d.s) + '">' + thumb +
          '<p class="zd-kicker">' + ZDApp.esc(d.r) + '</p>' +
          '<h3 class="h2 dc-name">' + ZDApp.esc(d.n) + '</h3>' +
          '<p class="dc-tag">' + ZDApp.tagHtml(d.tag) + '</p>' +
          '<p class="zd-small dc-meta">' + ZDApp.esc(d.cm) + '</p></a>' +
          '<button type="button" class="zd-btn zd-btn--secondary wk-swap" data-day="' + day + '" data-slot="' + k + '">換一道</button>';
        ul.appendChild(li);
      });
      sec.appendChild(ul);

      if (sc && sc.total !== null) {
        var det = document.createElement('div');
        det.className = 'wk-plan';
        var isOpen = !!opened[day];
        var pid = 'wk-plan-' + day;
        var lines = sc.tasks
          .slice()
          .sort(function (a, b) { return a.start - b.start || a.end - b.end; })
          .map(function (q) {
            var who = q.item === 'rice' ? '煮飯' : (by[q.item] ? by[q.item].n : q.item);
            var when = hmClock(apiData.cfg.dinner, q.start - sc.total) + '–' + hmClock(apiData.cfg.dinner, q.end - sc.total);
            var where =
              q.kind === 'prep'
                ? '備料'
                : q.kind === 'wait'
                ? '等待・' + (q.lab || '等待')
                : q.eq === 3
                ? '電鍋'
                : '爐 ' + q.lane + '・' + apiData.cfg.eq[q.eq];
            return '<li class="wk-tl-i"><span class="wk-tl-t">' + ZDApp.esc(when) + '</span><span class="wk-tl-w">' + ZDApp.esc(where) + '</span><span class="wk-tl-n">' + ZDApp.esc(who) + '</span></li>';
          })
          .join('');
        det.innerHTML =
          '<button type="button" class="wk-plan-btn" aria-expanded="' + (isOpen ? 'true' : 'false') + '" aria-controls="' + pid + '" data-day="' + day + '">' +
          '<span class="wk-plan-mark">' + (isOpen ? '▾' : '▸') + '</span><span class="wk-plan-lab">這一晚怎麼排（流程）</span><span class="wk-plan-act">' + (isOpen ? '收合' : '展開') + '</span></button>' +
          '<div class="wk-plan-body" id="' + pid + '"' + (isOpen ? '' : ' hidden') + '><ol class="wk-tl">' + lines + '</ol>' +
          '<p class="zd-small wk-tl-note">以 ' + ZDApp.esc(apiData.cfg.dinner) + ' 開飯計。開飯＝全部上桌。</p></div>';
        sec.appendChild(det);
      }

      daysEl.appendChild(sec);
    });

    var unique = W.shopHash(curPlan);
    $('wk-shopn').textContent = '（' + unique.length + ' 道・' + apiData.cfg.servings + ' 人份）';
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
        body: {
          week_key: weekKey,
          days: curPlan.days,
          locked: lockedDays,
          servings: apiData.cfg.servings,
        },
      });
      if (showToast) ZDApp.toast('已儲存 ' + weekKey + ' 家庭菜單！');
      statusEl.textContent = '已同步儲存至雲端（' + weekKey + '）。';
    } catch (e) {
      ZDApp.toast(e.message);
    }
  }

  async function loadWeek(targetWeek) {
    try {
      var qs = targetWeek ? '?week=' + encodeURIComponent(targetWeek) : '';
      var res = await ZDApp.api('/api/weekly/state' + qs);
      apiData = res.data;
      weekKey = res.week_key;
      recentSet = {};
      (res.recent_slugs || []).forEach(function (s) { recentSet[s] = true; });

      // 週次選單（本週、下週、歷史已存週次）
      var weeks = [res.current_week, res.next_week].concat(res.saved_weeks || []);
      weeks = weeks.filter(function (w, i) { return w && weeks.indexOf(w) === i; });
      weekSel.innerHTML = weeks
        .map(function (w) {
          var tag = w === res.current_week ? '（本週）' : w === res.next_week ? '（下週）' : '';
          return '<option value="' + ZDApp.esc(w) + '"' + (w === weekKey ? ' selected' : '') + '>' + ZDApp.esc(w + tag) + '</option>';
        })
        .join('');

      fillPreferences(res.preferences);

      if (res.plan && res.plan.days && res.plan.days.length === 7) {
        curPlan = { days: res.plan.days };
        lockedDays = res.plan.locked || {};
        statusEl.textContent =
          '已載入 ' + weekKey + ' 已存檔菜單' + (res.plan.updated_by ? '（由 ' + res.plan.updated_by + ' 更新）' : '') + '。';
      } else {
        lockedDays = {};
        curPlan = generateRespectingLocks();
        statusEl.textContent = curPlan
          ? '已依規則自動排好 ' + weekKey + '（尚未存檔）。'
          : '目前條件太嚴格排不出 7 天菜單，請放寬設定後再試。';
      }
      renderPlan();
    } catch (e) {
      statusEl.textContent = e.message;
    }
  }

  weekSel.addEventListener('change', function () {
    loadWeek(weekSel.value);
  });

  $('wk-reroll').addEventListener('click', function () {
    var next = generateRespectingLocks();
    if (!next) {
      ZDApp.toast('這次排不出符合條件的一週，請放寬設定或再試一次');
      return;
    }
    curPlan = next;
    renderPlan();
    statusEl.textContent = '已重排未鎖定的日子。';
    if (ZDApp.isLoggedIn()) savePlan(false);
  });

  $('wk-save').addEventListener('click', function () {
    savePlan(true);
  });

  $('wk-push-shop').addEventListener('click', async function () {
    if (!curPlan) return;
    var slugs = W.shopHash(curPlan);
    if (!ZDApp.isLoggedIn()) {
      location.href = '/shopping#d=' + slugs.join(',') + '&n=' + apiData.cfg.servings;
      return;
    }
    try {
      await ZDApp.api('/api/weekly/push-shopping', {
        method: 'POST',
        body: { slugs: slugs, people: apiData.cfg.servings, merge: false },
      });
      ZDApp.toast('已將本週 ' + slugs.length + ' 道菜同步進家庭買菜清單！');
      setTimeout(function () { location.href = '/shopping'; }, 600);
    } catch (e) {
      ZDApp.toast(e.message);
    }
  });

  daysEl.addEventListener('click', function (e) {
    var lockBtn = e.target.closest('[data-lock-day]');
    if (lockBtn) {
      var d = lockBtn.dataset.lockDay;
      lockedDays[d] = !lockedDays[d];
      renderPlan();
      if (ZDApp.isLoggedIn()) savePlan(false);
      return;
    }
    var planBtn = e.target.closest('.wk-plan-btn');
    if (planBtn) {
      var day0 = Number(planBtn.dataset.day);
      opened[day0] = !opened[day0];
      renderPlan();
      return;
    }
    var swapBtn = e.target.closest('.wk-swap');
    if (swapBtn && curPlan) {
      var day = Number(swapBtn.dataset.day);
      var slot = Number(swapBtn.dataset.slot);
      var alt = W.swap(apiData, curPlan, day, slot, seedNow());
      if (!alt) {
        ZDApp.toast('這一天沒有其他符合規則的菜可以換了');
        return;
      }
      curPlan.days[day][slot] = alt;
      renderPlan();
      if (ZDApp.isLoggedIn()) savePlan(false);
      ZDApp.toast('已更換為「' + dishBySlug()[alt].n + '」');
    }
  });

  prefForm.addEventListener('submit', async function (e) {
    e.preventDefault();
    var eqs = Array.prototype.slice
      .call(document.querySelectorAll('input[name="p-eq"]:checked'))
      .map(function (x) { return x.value; });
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
    if (!ZDApp.isLoggedIn()) {
      ZDApp.toast('請先登入才能將規則永久儲存到家庭設定');
      return;
    }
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
