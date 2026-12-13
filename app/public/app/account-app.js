(function () {
  var root = document.getElementById('account-app');
  if (!root || !window.ZDApp) return;

  function renderFromBoot(boot) {
    var h1 = document.getElementById('acct-h1');
    var au = boot && boot.auth;
    if (!au || !au.authenticated) {
      var meta = (boot && boot.meta) || { hasUsers: true, requireRegistrationCode: false };
      if (h1) h1.textContent = '登入或建立帳號';
      renderLoggedOut(meta);
    } else {
      if (h1) h1.textContent = '你好，' + au.user.display_name;
      renderLoggedIn(au);
    }
  }

  async function render() {
    // 帶有效 session 時 Worker 已同步內嵌 #zd-boot，第一時間立即渲染不閃跳
    var boot = ZDApp.getBoot ? ZDApp.getBoot() : null;
    if (boot && boot.auth && boot.auth.authenticated) {
      renderFromBoot(boot);
      return;
    }
    var payload = await ZDApp.bootstrapReady();
    renderFromBoot(payload);
  }

  function renderLoggedOut(me) {
    root.innerHTML =
      '<div class="app-two-col">' +
      '<section class="card app-panel"><h2 class="h2">登入帳號</h2>' +
      '<form id="login-form" class="app-form-grid">' +
      '<label class="app-field"><span>帳號（英文／數字）</span><input id="l-user" class="app-input" autocomplete="username" required></label>' +
      '<label class="app-field"><span>密碼</span><input id="l-pass" type="password" class="app-input" autocomplete="current-password" required></label>' +
      '<p class="app-err" id="l-err"></p>' +
      '<div class="app-actions"><button type="submit" class="zd-btn zd-btn--primary">登入</button></div>' +
      '</form></section>' +

      '<section class="card app-panel"><h2 class="h2">建立新帳號</h2>' +
      '<p class="zd-small">' + (me.hasUsers ? '若要加入家人的共享群組，請輸入家庭邀請碼；不填則會建立屬於自己的家庭空間。' : '你是第一位使用者！建立後會自動成為管理員並建立「振達家」共享群組。') + '</p>' +
      '<form id="reg-form" class="app-form-grid">' +
      '<label class="app-field"><span>帳號（2–32 字英數）</span><input id="r-user" class="app-input" autocomplete="username" required></label>' +
      '<label class="app-field"><span>顯示名稱（例如：振達、太太）</span><input id="r-name" class="app-input" required></label>' +
      '<label class="app-field"><span>密碼（至少 6 碼）</span><input id="r-pass" type="password" class="app-input" autocomplete="new-password" minlength="6" required></label>' +
      '<label class="app-field"><span>家庭邀請碼（加入既有家庭時填寫，選填）</span><input id="r-inv" class="app-input" placeholder="例如：ABCD-1234"></label>' +
      '<label class="app-field"><span>或新家庭群組名稱（選填）</span><input id="r-hh" class="app-input" placeholder="預設：振達家"></label>' +
      (me.requireRegistrationCode
        ? '<label class="app-field"><span>網站註冊通關碼（必填）</span><input id="r-regcode" class="app-input" required></label>'
        : '') +
      '<p class="app-err" id="r-err"></p>' +
      '<div class="app-actions"><button type="submit" class="zd-btn zd-btn--primary">註冊並登入</button></div>' +
      '</form></section></div>';

    document.getElementById('login-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      var err = document.getElementById('l-err');
      err.textContent = '';
      try {
        await ZDApp.api('/api/auth/login', {
          method: 'POST',
          body: { username: document.getElementById('l-user').value, password: document.getElementById('l-pass').value },
        });
        if (ZDApp.clearSnap) ZDApp.clearSnap();
        location.reload();
      } catch (ex) {
        err.textContent = ex.message;
      }
    });

    document.getElementById('reg-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      var err = document.getElementById('r-err');
      err.textContent = '';
      var rc = document.getElementById('r-regcode');
      try {
        await ZDApp.api('/api/auth/register', {
          method: 'POST',
          body: {
            username: document.getElementById('r-user').value,
            display_name: document.getElementById('r-name').value,
            password: document.getElementById('r-pass').value,
            invite_code: document.getElementById('r-inv').value,
            household_name: document.getElementById('r-hh').value,
            registration_code: rc ? rc.value : undefined,
          },
        });
        if (ZDApp.clearSnap) ZDApp.clearSnap();
        location.reload();
      } catch (ex) {
        err.textContent = ex.message;
      }
    });
  }

  function renderLoggedIn(me) {
    var hh = me.household;
    var membersHtml = (me.members || [])
      .map(function (m) {
        return '<li><span><strong>' + ZDApp.esc(m.display_name) + '</strong>（@' + ZDApp.esc(m.username) + '）</span><span>' + (m.role === 'owner' ? '建立者' : '成員') + '</span></li>';
      })
      .join('');

    var switchHtml = (me.households || []).length > 1
      ? '<label class="app-sort">切換目前家庭群組：<select id="hh-switch" class="app-select">' +
        me.households
          .map(function (h) { return '<option value="' + ZDApp.esc(h.id) + '"' + (h.id === hh.id ? ' selected' : '') + '>' + ZDApp.esc(h.name) + '</option>'; })
          .join('') +
        '</select></label>'
      : '';

    root.innerHTML =
      '<section class="card app-panel">' +
      '<div class="app-between app-wrap"><div><h2 class="h2">目前家庭群組：' + ZDApp.esc(hh.name) + '</h2>' +
      '<p class="zd-small">目前登入：' + ZDApp.esc(me.user.display_name) + '（@' + ZDApp.esc(me.user.username) + '）</p></div>' +
      '<button type="button" class="zd-btn zd-btn--secondary" id="btn-logout">登出</button></div>' +
      switchHtml +
      '<hr class="app-hr">' +
      '<p class="app-label">家庭邀請碼（分享給家人註冊或加入即可共用菜單卡與冰箱）：</p>' +
      '<div class="app-row"><span class="app-invite-code" id="inv-code">' + ZDApp.esc(hh.invite_code) + '</span>' +
      '<button type="button" class="zd-btn zd-btn--secondary" id="btn-copy-inv">複製邀請碼</button>' +
      (hh.role === 'owner' ? '<button type="button" class="zd-btn zd-btn--secondary" id="btn-rot-inv">重新產生</button>' : '') +
      '</div>' +
      '<h3 class="h3" style="margin-top:16px">群組成員（' + (me.members || []).length + ' 人）</h3>' +
      '<ul class="app-member-list">' + membersHtml + '</ul>' +
      '</section>' +

      '<div class="app-two-col">' +
      '<section class="card app-panel"><h2 class="h2">加入另一個家庭群組</h2>' +
      '<form id="join-form" class="app-inline-form">' +
      '<input id="j-code" class="app-input" placeholder="輸入邀請碼，例如 ABCD-1234" required>' +
      '<button type="submit" class="zd-btn zd-btn--primary">加入</button></form></section>' +

      '<section class="card app-panel"><h2 class="h2">建立新的家庭群組</h2>' +
      '<form id="create-hh-form" class="app-inline-form">' +
      '<input id="c-name" class="app-input" placeholder="例如：爸媽家、露營團" maxlength="40" required>' +
      '<button type="submit" class="zd-btn zd-btn--secondary">建立</button></form></section>' +
      '</div>';

    document.getElementById('btn-logout').addEventListener('click', async function () {
      if (ZDApp.clearSnap) ZDApp.clearSnap();
      await ZDApp.api('/api/auth/logout', { method: 'POST' });
      location.reload();
    });
    document.getElementById('btn-copy-inv').addEventListener('click', function () {
      if (navigator.clipboard) navigator.clipboard.writeText(hh.invite_code);
      ZDApp.toast('已複製家庭邀請碼：' + hh.invite_code);
    });
    var rot = document.getElementById('btn-rot-inv');
    if (rot) {
      rot.addEventListener('click', async function () {
        var res = await ZDApp.api('/api/household/rotate-invite', { method: 'POST' });
        document.getElementById('inv-code').textContent = res.invite_code;
        hh.invite_code = res.invite_code;
        ZDApp.toast('已更新邀請碼');
      });
    }
    var sw = document.getElementById('hh-switch');
    if (sw) {
      sw.addEventListener('change', async function () {
        await ZDApp.api('/api/household/switch', { method: 'POST', body: { household_id: sw.value } });
        if (ZDApp.clearSnap) ZDApp.clearSnap();
        location.reload();
      });
    }
    document.getElementById('join-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      try {
        await ZDApp.api('/api/household/join', { method: 'POST', body: { invite_code: document.getElementById('j-code').value } });
        if (ZDApp.clearSnap) ZDApp.clearSnap();
        location.reload();
      } catch (ex) {
        ZDApp.toast(ex.message);
      }
    });
    document.getElementById('create-hh-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      try {
        await ZDApp.api('/api/household/create', { method: 'POST', body: { name: document.getElementById('c-name').value } });
        if (ZDApp.clearSnap) ZDApp.clearSnap();
        location.reload();
      } catch (ex) {
        ZDApp.toast(ex.message);
      }
    });
  }

  render();
})();
