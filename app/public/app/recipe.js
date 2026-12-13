(function () {
  var KEY = window.ZD_KEY;
  if (!KEY || !window.ZDApp) return;

  var store = {
    get: function (k) {
      try {
        return localStorage.getItem(k);
      } catch (e) {
        return null;
      }
    },
    set: function (k, v) {
      try {
        localStorage.setItem(k, v);
      } catch (e) {}
    },
  };

  // ---------------- 份量倍數換算（沿用原站精準邏輯） ----------------
  var FR = [
    [0, ''],
    [1 / 6, '⅙'],
    [1 / 4, '¼'],
    [1 / 3, '⅓'],
    [1 / 2, '½'],
    [2 / 3, '⅔'],
    [3 / 4, '¾'],
    [5 / 6, '⅚'],
  ];
  var SP = { piece: 1, clove: 1, slice: 1, stalk: 1, bicchiere: 1, cucchiaio: 1, tbsp: 1, tsp: 1, cup: 1, pack: 1 };
  function fmt(v, u) {
    if (SP[u]) {
      var w = Math.floor(v + 1e-9),
        r = v - w;
      for (var i = 0; i < FR.length; i++) {
        if (Math.abs(r - FR[i][0]) < 0.02) return w && FR[i][1] ? w + FR[i][1] : FR[i][1] || String(w);
      }
      if (Math.abs(r - 1) < 0.02) return String(w + 1);
      var q = Math.round(v * 4) / 4;
      return '約 ' + fmt(q, u);
    }
    if (v >= 10) return String(Math.round(v));
    return String(Math.round(v * 10) / 10);
  }
  function conv(g, k) {
    var c = (window.ZD_CONV || [])[k];
    if (!c) return '';
    if (c[1]) {
      var n = g / c[1];
      n = n < 20 ? Math.round(n * 2) / 2 : Math.round(n);
      return '約 ' + fmt(Math.max(n, 0.5), 'piece') + ' ' + c[2];
    }
    var tb = g / c[0];
    if (tb >= 8) {
      var cup = Math.round((tb / 16) * 4) / 4;
      if (cup >= 0.25) return '約 ' + fmt(cup, 'cup') + ' 杯（量杯）';
    }
    if (tb >= 1) return '約 ' + fmt(Math.round(tb * 2) / 2, 'tbsp') + ' 大匙';
    var t = tb * 3;
    if (t >= 0.249) return '約 ' + fmt(Math.max(Math.round(t * 4) / 4, 0.25), 'tsp') + ' 小匙';
    return '不到 ¼ 小匙';
  }

  var curScale = 1;
  var isFav = false;
  var saveTimer = null;

  function applyScale(s, persist) {
    curScale = s;
    document.querySelectorAll('.q').forEach(function (e) {
      e.textContent = (fmt(parseFloat(e.dataset.v) * s, e.dataset.u) + ' ' + e.dataset.w).trim();
    });
    document.querySelectorAll('.cv').forEach(function (e) {
      e.textContent = conv(parseFloat(e.dataset.g) * s, +e.dataset.k);
    });
    document.querySelectorAll('.scale-btn').forEach(function (b) {
      b.setAttribute('aria-pressed', String(+b.dataset.s === s));
    });
    store.set('zd-scale-' + KEY, String(s));
    if (persist) queueSyncState();
  }
  document.querySelectorAll('.scale-btn').forEach(function (b) {
    b.addEventListener('click', function () {
      applyScale(+b.dataset.s, true);
    });
  });

  // ---------------- 步驟勾選與展開／收折 ----------------
  // 預設只展開第一個還沒打勾的步驟；打勾後收起這一步、順勢展開下一個沒打勾的；點步驟名稱可個別展開或收起。
  var boxes = Array.prototype.slice.call(document.querySelectorAll('.step-check input'));
  var stepEls = Array.prototype.slice.call(document.querySelectorAll('.cook-phases .step'));
  function setOpen(st, on) {
    st.classList.toggle('is-collapsed', !on);
    var t = st.querySelector('.step-tog');
    if (t) t.setAttribute('aria-expanded', on ? 'true' : 'false');
  }
  function isDone(st) {
    var c = st.querySelector('.step-check input');
    return !!(c && c.checked);
  }
  function openFirstPending() {
    var first = null;
    stepEls.forEach(function (st) {
      if (!first && !isDone(st)) first = st;
    });
    stepEls.forEach(function (st) {
      setOpen(st, st === first);
    });
  }
  function openNextPending(st) {
    setOpen(st, false);
    var i = stepEls.indexOf(st);
    for (var k = 1; k <= stepEls.length; k++) {
      var c = stepEls[(i + k) % stepEls.length];
      if (!isDone(c)) {
        setOpen(c, true);
        return;
      }
    }
  }
  stepEls.forEach(function (st) {
    var t = st.querySelector('.step-tog');
    if (t)
      t.addEventListener('click', function () {
        setOpen(st, st.classList.contains('is-collapsed'));
      });
  });
  function getCheckedSteps() {
    return boxes
      .filter(function (b) {
        return b.checked;
      })
      .map(function (b) {
        return Number(b.dataset.step);
      });
  }
  function refreshSteps() {
    var n = 0;
    boxes.forEach(function (b) {
      if (b.checked) n++;
      var st = b.closest('.step');
      if (st) st.classList.toggle('is-done', b.checked);
    });
    var p = document.querySelector('.progress');
    if (p) p.textContent = '已完成 ' + n + ' / ' + boxes.length;
  }
  boxes.forEach(function (b) {
    b.checked = store.get('zd-step-' + KEY + '-' + b.dataset.step) === '1';
    b.addEventListener('change', function () {
      store.set('zd-step-' + KEY + '-' + b.dataset.step, b.checked ? '1' : '0');
      refreshSteps();
      var st = b.closest('.step');
      if (st && b.checked) openNextPending(st);
      queueSyncState();
    });
  });
  refreshSteps();
  openFirstPending();

  var rs = document.querySelector('.reset');
  if (rs) {
    rs.addEventListener('click', function () {
      boxes.forEach(function (b) {
        b.checked = false;
        store.set('zd-step-' + KEY + '-' + b.dataset.step, '0');
      });
      refreshSteps();
      openFirstPending();
      queueSyncState();
    });
  }

  // ---------------- 步驟倒數計時器（依 steps_meta_json 自動掛載） ----------------
  function beep() {
    try {
      var Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      var ctx = new Ctx();
      [0, 0.22, 0.44].forEach(function (off) {
        var o = ctx.createOscillator();
        var g = ctx.createGain();
        o.type = 'sine';
        o.frequency.value = 880;
        g.gain.setValueAtTime(0.18, ctx.currentTime + off);
        g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + off + 0.18);
        o.connect(g);
        g.connect(ctx.destination);
        o.start(ctx.currentTime + off);
        o.stop(ctx.currentTime + off + 0.18);
      });
    } catch (e) {}
  }

  function fmtClock(sec) {
    sec = Math.max(0, Math.ceil(sec));
    var h = Math.floor(sec / 3600);
    var m = Math.floor((sec % 3600) / 60);
    var s = sec % 60;
    var mm = String(m).padStart(2, '0');
    var ss = String(s).padStart(2, '0');
    return h > 0 ? h + ':' + mm + ':' + ss : mm + ':' + ss;
  }

  (window.ZD_STEPS_META || []).forEach(function (meta) {
    var secInit = Math.round(meta.min_s != null ? meta.min_s : meta.max_s || 0);
    if (secInit < 10) return;
    var stepLi = document.getElementById('s' + meta.step);
    if (!stepLi) return;
    var body = stepLi.querySelector('.step-detail') || stepLi.querySelector('.step-body');
    if (!body) return;

    var rem = secInit;
    var timerId = null;
    var wrap = document.createElement('div');
    wrap.className = 'step-timer';
    wrap.innerHTML =
      '<span>⏱ 計時</span>' +
      '<span class="step-timer-clock">' + fmtClock(rem) + '</span>' +
      '<button type="button" data-act="toggle">開始</button>' +
      '<button type="button" data-act="reset">重設</button>';

    var clk = wrap.querySelector('.step-timer-clock');
    var tgl = wrap.querySelector('[data-act="toggle"]');
    var rst = wrap.querySelector('[data-act="reset"]');

    function stop() {
      if (timerId) {
        clearInterval(timerId);
        timerId = null;
      }
      wrap.classList.remove('is-running');
      tgl.textContent = '開始';
    }

    tgl.addEventListener('click', function () {
      if (timerId) {
        stop();
        return;
      }
      if (rem <= 0) rem = secInit;
      wrap.classList.remove('is-done');
      wrap.classList.add('is-running');
      tgl.textContent = '暫停';
      var endAt = Date.now() + rem * 1000;
      timerId = setInterval(function () {
        rem = Math.max(0, (endAt - Date.now()) / 1000);
        clk.textContent = fmtClock(rem);
        if (rem <= 0) {
          stop();
          wrap.classList.add('is-done');
          beep();
          ZDApp.toast('第 ' + meta.step + ' 步「' + meta.title + '」計時完成！');
        }
      }, 250);
    });

    rst.addEventListener('click', function () {
      stop();
      rem = secInit;
      wrap.classList.remove('is-done');
      clk.textContent = fmtClock(rem);
    });

    body.appendChild(wrap);
  });

  // ---------------- 廚房工具列（#kt-dock）：螢幕常亮／收藏／加入菜單卡 ----------------
  // 三顆按鈕的 aria-pressed 與 class is-on 永遠同步；文字放在 .kt-label 裡（電腦版收合時只顯示圖示）。
  var dock = document.getElementById('kt-dock');
  var wakeBtn = document.getElementById('btn-wakelock');
  var favBtn = document.getElementById('btn-fav');
  var menuBtn = document.getElementById('btn-add-menu');

  function setBtn(btn, on, textOn, textOff) {
    if (!btn) return;
    var labelText = on ? textOn : textOff;
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    btn.classList.toggle('is-on', !!on);
    btn.setAttribute('title', labelText);
    var lab = btn.querySelector('.kt-label');
    if (lab) lab.textContent = labelText;
  }

  // 螢幕常亮（Wake Lock API）。常亮開著時整條工具列加 is-awake，維持高對比實色。
  var wakeLock = null;
  var wakeWanted = false;
  function renderWake() {
    setBtn(wakeBtn, wakeWanted, '螢幕常亮中', '螢幕常亮');
    if (dock) dock.classList.toggle('is-awake', wakeWanted);
  }
  function requestWake() {
    return navigator.wakeLock.request('screen').then(function (lock) {
      wakeLock = lock;
      if (lock && lock.addEventListener) {
        lock.addEventListener('release', function () {
          if (wakeLock === lock) wakeLock = null;
          // 系統在頁面可見狀態下主動釋放鎖定時恢復按鈕；若只是切到背景分頁，回來時 visibilitychange 會再要一次
          if (document.visibilityState === 'visible' && wakeWanted) {
            wakeWanted = false;
            renderWake();
          }
        });
      }
    });
  }
  if (wakeBtn) {
    wakeBtn.addEventListener('click', async function () {
      if (!navigator.wakeLock || typeof navigator.wakeLock.request !== 'function') {
        ZDApp.showToast('這個瀏覽器不支援螢幕常亮');
        return;
      }
      try {
        if (wakeWanted) {
          wakeWanted = false;
          var cur = wakeLock;
          wakeLock = null;
          if (cur && cur.release) await cur.release();
          renderWake();
          ZDApp.showToast('已關閉螢幕常亮');
        } else {
          await requestWake();
          wakeWanted = true;
          renderWake();
          ZDApp.showToast('已開啟螢幕常亮');
        }
      } catch (e) {
        wakeWanted = false;
        renderWake();
        ZDApp.showToast('這個裝置目前無法啟用螢幕常亮');
      }
    });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && wakeWanted && !wakeLock && navigator.wakeLock) {
        requestWake().catch(function () {});
      }
    });
  }

  // 加入菜單卡（再按一次移除）
  function renderMenuBtn() {
    setBtn(menuBtn, ZDApp.menuCard.has(KEY), '✓ 已在菜單卡', '加入菜單卡');
  }
  if (menuBtn) {
    ZDApp.menuCard.ready().then(renderMenuBtn);
    ZDApp.menuCard.onChange(renderMenuBtn);
    menuBtn.addEventListener('click', async function () {
      menuBtn.disabled = true;
      try {
        await ZDApp.menuCard.ready();
        if (ZDApp.requireActive && !ZDApp.requireActive('加入菜單卡', { needFamily: true })) return;
        if (ZDApp.menuCard.has(KEY)) {
          await ZDApp.menuCard.remove(KEY);
          ZDApp.showToast('已從菜單卡移除', { timeout: 2800 });
        } else {
          await ZDApp.menuCard.add(KEY);
          ZDApp.showToast('已加入菜單卡（共 ' + ZDApp.menuCard.count() + ' 道）', { actionLabel: '看菜單卡', actionHref: '/menu', timeout: 5000 });
        }
      } catch (e) {
        ZDApp.showToast(e.message || '菜單卡暫時無法使用');
      } finally {
        menuBtn.disabled = false;
        renderMenuBtn();
      }
    });
  }

  // ---------------- 量匙換算彈窗 ----------------
  var convDlg = document.getElementById('conv-dialog');
  function openConv() {
    if (!convDlg) return;
    if (typeof convDlg.showModal === 'function') {
      if (!convDlg.open) convDlg.showModal();
    } else {
      convDlg.setAttribute('open', '');
    }
  }
  function closeConv() {
    if (!convDlg) return;
    if (typeof convDlg.close === 'function') convDlg.close();
    else convDlg.removeAttribute('open');
  }
  document.querySelectorAll('#btn-conv, [data-open-conv]').forEach(function (b) {
    b.addEventListener('click', openConv);
  });
  if (convDlg) {
    var convClose = document.getElementById('conv-close');
    if (convClose) convClose.addEventListener('click', closeConv);
    // 點背景（對話框外面那一圈）也關閉；Esc 由瀏覽器處理
    convDlg.addEventListener('click', function (e) {
      if (e.target === convDlg) closeConv();
    });
  }

  // ---------------- 複製單道菜採買清單 ----------------
  var cp = document.querySelector('.copy-shop');
  if (cp) {
    cp.addEventListener('click', function () {
      var lines = [document.querySelector('.dish-name').textContent + ' 採買清單'];
      document.querySelectorAll('.shop-list li').forEach(function (li) {
        var inp = li.querySelector('input');
        if (inp && !inp.checked) {
          lines.push('□ ' + li.querySelector('label span').textContent + '　' + li.querySelector('.ing-qty').textContent);
        }
      });
      var msg = document.querySelector('.shop-msg');
      if (navigator.clipboard) {
        navigator.clipboard.writeText(lines.join('\n')).then(function () {
          if (msg) msg.textContent = '已複製，可以貼到備忘錄或傳給家人。';
        });
      }
    });
  }

  // ---------------- 雲端個人狀態同步、收藏與做菜日誌 ----------------
  var noteEl = document.getElementById('personal-note');
  var saveNoteBtn = document.getElementById('btn-save-note');
  var noteStatus = document.getElementById('note-status');
  var logForm = document.getElementById('cook-log-form');
  var logList = document.getElementById('cook-log-list');
  var logDate = document.getElementById('log-date');

  if (logDate) {
    logDate.value = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  }

  function renderFav() {
    setBtn(favBtn, isFav, '★ 已收藏', '收藏');
  }

  function queueSyncState() {
    if (!(ZDApp.isActive ? ZDApp.isActive() : ZDApp.isLoggedIn())) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async function () {
      try {
        await ZDApp.api('/api/recipes/' + encodeURIComponent(KEY) + '/state', {
          method: 'PUT',
          body: {
            scale: curScale,
            checked_steps: getCheckedSteps(),
            is_favorite: isFav,
          },
        });
      } catch (e) {}
    }, 350);
  }

  if (favBtn) {
    favBtn.addEventListener('click', async function () {
      await ZDApp.authReady();
      if (ZDApp.requireActive && !ZDApp.requireActive('收藏食譜')) return;
      isFav = !isFav;
      renderFav();
      if (ZDApp.setFav) {
        ZDApp.setFav(KEY, isFav, { skipApi: true });
      } else if (ZDApp.getFavorites && ZDApp.syncSnap) {
        var favs = ZDApp.getFavorites().filter(function (s) { return s !== KEY; });
        if (isFav) favs.push(KEY);
        ZDApp.syncSnap({ favorites: favs });
      }
      queueSyncState();
      ZDApp.toast(isFav ? '已加入個人收藏' : '已取消收藏');
    });
  }

  if (ZDApp.onFavChange) {
    ZDApp.onFavChange(function (ev) {
      if (!ev || !ev.slug || ev.slug === KEY) {
        var next = ZDApp.isFav(KEY);
        if (next !== isFav) {
          isFav = next;
          renderFav();
        }
      }
    });
  }

  if (saveNoteBtn && noteEl) {
    saveNoteBtn.addEventListener('click', async function () {
      try {
        await ZDApp.api('/api/recipes/' + encodeURIComponent(KEY) + '/state', {
          method: 'PUT',
          body: { personal_note: noteEl.value },
        });
        if (noteStatus) noteStatus.textContent = '已儲存';
        ZDApp.toast('個人備註已儲存');
      } catch (e) {
        ZDApp.toast(e.message);
      }
    });
  }

  function renderLogs(logs) {
    if (!logList) return;
    if (!logs || !logs.length) {
      logList.innerHTML = '<p class="zd-small">還沒有做菜紀錄，煮完記得留個心得！</p>';
      return;
    }
    logList.innerHTML = logs
      .map(function (l) {
        var stars = l.rating ? '<span class="app-stars">' + '★'.repeat(l.rating) + '☆'.repeat(5 - l.rating) + '</span>' : '';
        var sv = l.servings_used ? '・' + l.servings_used + ' 倍份量' : '';
        return (
          '<article class="app-log-item">' +
          '<div class="app-log-head"><span>' + ZDApp.esc(l.cooked_date) + sv + ' ' + stars + '</span>' +
          '<button type="button" class="app-del-btn" data-del-log="' + ZDApp.esc(l.id) + '">刪除</button></div>' +
          (l.notes ? '<p class="app-log-body">' + ZDApp.esc(l.notes) + '</p>' : '') +
          '</article>'
        );
      })
      .join('');
  }

  var cachedLogs = [];
  // 這道菜的主料裡冰箱現在有哪幾樣：做完可以一鍵從冰箱移除
  var fridgeUsed = [];
  async function loadFridgeUsed() {
    var row = document.getElementById('log-fridge-row');
    if (!row || !(ZDApp.hasHousehold && ZDApp.hasHousehold())) return;
    try {
      var res = await ZDApp.api('/api/fridge/for-recipe/' + encodeURIComponent(KEY));
      fridgeUsed = res.items || [];
    } catch (e) {
      fridgeUsed = [];
    }
    row.hidden = fridgeUsed.length === 0;
    document.getElementById('log-fridge-items').textContent = fridgeUsed.join('、');
  }
  if (logForm) {
    logForm.addEventListener('submit', async function (e) {
      e.preventDefault();
      var ratingVal = document.getElementById('log-rating').value;
      var svVal = document.getElementById('log-servings').value;
      var notesVal = document.getElementById('log-notes').value;
      try {
        var res = await ZDApp.api('/api/recipes/' + encodeURIComponent(KEY) + '/logs', {
          method: 'POST',
          body: {
            cooked_date: logDate.value,
            rating: ratingVal ? Number(ratingVal) : null,
            servings_used: svVal ? Number(svVal) : null,
            notes: notesVal,
          },
        });
        cachedLogs.unshift(res.log);
        renderLogs(cachedLogs);
        document.getElementById('log-notes').value = '';
        var used = document.getElementById('log-fridge-used');
        if (used && used.checked && fridgeUsed.length) {
          var rm = await ZDApp.api('/api/fridge/remove', { method: 'POST', body: { items: fridgeUsed } });
          ZDApp.toast('已記錄，並從冰箱移除：' + (rm.removed || []).join('、'));
          used.checked = false;
          loadFridgeUsed();
        } else {
          ZDApp.toast('已新增一筆做菜紀錄！');
        }
      } catch (err) {
        ZDApp.toast(err.message);
      }
    });
  }

  if (logList) {
    logList.addEventListener('click', async function (e) {
      var btn = e.target.closest('[data-del-log]');
      if (!btn) return;
      var id = btn.dataset.delLog;
      try {
        await ZDApp.api('/api/cook-logs/' + encodeURIComponent(id), { method: 'DELETE' });
        cachedLogs = cachedLogs.filter(function (x) {
          return x.id !== id;
        });
        renderLogs(cachedLogs);
        ZDApp.toast('已刪除紀錄');
      } catch (err) {
        ZDApp.toast(err.message);
      }
    });
  }

  async function initState() {
    var localScale = parseFloat(store.get('zd-scale-' + KEY) || '1');
    if (localScale !== 1) applyScale(localScale, false);
    if (ZDApp.isFav) {
      isFav = ZDApp.isFav(KEY);
      renderFav();
    }

    var au = await ZDApp.authReady();
    var active = ZDApp.isActive ? ZDApp.isActive() : Boolean(au && au.authenticated);
    var pending = ZDApp.isPending ? ZDApp.isPending() : false;
    var authBox = document.getElementById('cook-log-auth');
    var guestBox = document.getElementById('cook-log-guest');
    if (authBox) authBox.hidden = !active;
    if (guestBox) {
      guestBox.hidden = active;
      if (pending) {
        guestBox.innerHTML =
          '<p class="intro">您的帳號目前<strong>等待管理員審核開通</strong>，開通後即可記錄專屬自己的做菜日誌、星級評分與個人備註。</p>' +
          '<p><a class="zd-btn zd-btn--secondary" href="/account?reason=pending">查看審核狀態</a></p>';
      } else if (!active) {
        var nextUrl = encodeURIComponent(location.pathname + location.search);
        guestBox.innerHTML =
          '<p class="intro">登入並開通帳號後，可以在每道食譜記錄<strong>專屬自己的做菜日誌、星級評分、調味微調備註</strong>，並跨手機與平板同步步驟勾選與常用份量。</p>' +
          '<p><a class="zd-btn zd-btn--primary" href="/account?next=' + nextUrl + '&reason=login">前往登入／註冊</a></p>';
      }
    }

    if (!active) {
      isFav = false;
      renderFav();
      return;
    }
    if (ZDApp.hasHousehold && ZDApp.hasHousehold()) {
      loadFridgeUsed();
    }
    try {
      var res = await ZDApp.api('/api/recipes/' + encodeURIComponent(KEY) + '/state');
      if (res.state) {
        if (res.state.scale && res.state.scale !== curScale) applyScale(res.state.scale, false);
        var set = {};
        (res.state.checked_steps || []).forEach(function (n) {
          set[n] = true;
        });
        boxes.forEach(function (b) {
          b.checked = !!set[Number(b.dataset.step)];
        });
        refreshSteps();
        openFirstPending();
        isFav = !!res.state.is_favorite;
        renderFav();
        if (noteEl) noteEl.value = res.state.personal_note || '';
      }
      cachedLogs = res.logs || [];
      renderLogs(cachedLogs);
    } catch (e) {}
  }

  initState();
})();
