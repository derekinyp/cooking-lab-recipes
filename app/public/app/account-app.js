(function () {
  var root = document.getElementById('account-app');
  if (!root || !window.ZDApp) return;

  var qs = new URLSearchParams(location.search);
  var rawNext = qs.get('next') || '';
  var safeNext = ZDApp.sanitizeNext ? ZDApp.sanitizeNext(rawNext, '') : '';
  if (safeNext === '/account') safeNext = '';
  var reasonParam = qs.get('reason') || '';
  var googleParam = qs.get('google') || '';

  var GOOGLE_ICON =
    '<svg class="google-ic" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false">' +
    '<path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.5h6.5c-.3 1.5-1.1 2.8-2.4 3.6v3h3.9c2.3-2.1 3.5-5.2 3.5-8.8z"/>' +
    '<path fill="#34A853" d="M12 24c3.2 0 6-1.1 8-2.9l-3.9-3c-1.1.7-2.5 1.2-4.1 1.2-3.1 0-5.8-2.1-6.7-5H1.3v3.1C3.3 21.3 7.3 24 12 24z"/>' +
    '<path fill="#FBBC05" d="M5.3 14.3c-.2-.7-.4-1.5-.4-2.3s.1-1.6.4-2.3V6.6H1.3C.5 8.2 0 10 0 12s.5 3.8 1.3 5.4l4-3.1z"/>' +
    '<path fill="#EA4335" d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4C17.9 1.2 15.2 0 12 0 7.3 0 3.3 2.7 1.3 6.6l4 3.1c.9-2.9 3.6-4.9 6.7-4.9z"/>' +
    '</svg>';

  function authMethodLabel(m) {
    if (m === 'both') return '帳密＋Google';
    if (m === 'google') return 'Google 帳號';
    return '帳號密碼';
  }

  function buildBannerHtml(au) {
    var msg = '';
    var tone = 'info';
    if (googleParam === 'linked') {
      tone = 'ok';
      msg = '已成功綁定 Google 帳號！之後可直接以 Google 帳號登入振達廚房。';
    } else if (googleParam === 'disabled') {
      msg = 'Google 帳號登入與綁定尚未啟用（待管理員設定 Google 憑證後即可使用）。';
      tone = 'warn';
    } else if (googleParam === 'error') {
      tone = 'err';
      if (reasonParam === 'link_conflict') msg = '這個 Google 帳號或 Email 已被其他帳號使用，無法重複綁定。';
      else if (reasonParam === 'link_session') msg = '綁定驗證失敗：目前登入狀態已變更或失效，請重新登入後再試。';
      else if (reasonParam === 'state') msg = 'Google 驗證逾時或狀態不符，請重新操作。';
      else if (reasonParam === 'email_unverified' || reasonParam === 'unverified') msg = '您的 Google 帳號 Email 尚未通過驗證，無法完成登入或綁定。';
      else if (reasonParam === 'registration_closed') msg = '目前暫停開放新帳號註冊，請聯絡管理員。';
      else if (reasonParam === 'invite_invalid') msg = '註冊邀請碼無效、已過期或已用完，請確認後再試。';
      else if (reasonParam === 'denied') msg = '已取消 Google 帳號授權。';
      else msg = 'Google 驗證過程發生錯誤，請稍後再試。';
    } else if (reasonParam === 'disabled') {
      tone = 'err';
      msg = '此帳號已被管理員停用，如有疑問請聯絡管理員。';
    } else if (reasonParam === 'login' && (!au || !au.authenticated)) {
      tone = 'info';
      msg = '這個功能需要登入並開通帳號才能使用，請先登入或註冊。';
    } else if (reasonParam === 'pending' && au && au.user && au.user.status === 'pending') {
      tone = 'warn';
      msg = '您的帳號目前等待管理員審核開通，開通前僅能瀏覽食譜庫與食譜內頁。';
    } else if (reasonParam === 'family' && au && au.user && au.user.status === 'active' && !au.household) {
      tone = 'info';
      msg = '菜單卡與清冰箱會以家庭群組同步，請先建立新家庭群組或輸入家庭邀請碼加入既有群組。';
    }
    if (!msg) return '';
    return '<div class="card acct-banner acct-banner--' + tone + '" role="status">' + ZDApp.esc(msg) + '</div>';
  }

  function googleStartHref(inviteVal) {
    var p = new URLSearchParams();
    if (safeNext) p.set('next', safeNext);
    if (inviteVal) p.set('invite', String(inviteVal).trim().toUpperCase());
    var q = p.toString();
    return '/api/auth/google/start' + (q ? '?' + q : '');
  }

  function renderGoogleButtonHtml(id, googleEnabled, label) {
    if (googleEnabled) {
      return (
        '<button type="button" class="zd-btn zd-btn--google" id="' + id + '">' +
        GOOGLE_ICON +
        '<span>' + ZDApp.esc(label) + '</span></button>'
      );
    }
    return (
      '<button type="button" class="zd-btn zd-btn--google is-disabled" id="' + id + '" aria-disabled="true">' +
      GOOGLE_ICON +
      '<span>' + ZDApp.esc(label) + '</span>' +
      '<small class="google-sub">尚未啟用（待管理員設定 Google 憑證）</small></button>'
    );
  }

  function bindGoogleBtn(id, googleEnabled, getInvite) {
    var btn = document.getElementById(id);
    if (!btn) return;
    btn.addEventListener('click', function () {
      if (!googleEnabled) {
        ZDApp.toast('Google 登入尚未啟用（待管理員設定 Google 憑證）');
        return;
      }
      var inv = typeof getInvite === 'function' ? getInvite() : '';
      location.assign(googleStartHref(inv));
    });
  }

  function renderGoogleLinkCard(me, meta) {
    var googleOn = Boolean(
      typeof me.googleEnabled === 'boolean' ? me.googleEnabled : meta && meta.googleEnabled
    );
    var linked = Boolean(me.googleLinked || (me.user && me.user.has_google));
    var linkedEmail = me.googleEmail || (me.user && me.user.email) || '';

    if (linked) {
      var statusText = linkedEmail
        ? '已綁定 Google 帳號（' + linkedEmail + '）'
        : '已綁定 Google 帳號';
      return (
        '<section class="card app-panel acct-google-link-card" id="google-link-sec">' +
        '<div class="app-between app-wrap">' +
        '<div>' +
        '<p class="zd-kicker">第三方登入方式</p>' +
        '<h2 class="h2">Google 帳號綁定</h2>' +
        '</div>' +
        '<span class="adm-badge adm-badge--ok">已綁定</span>' +
        '</div>' +
        '<p class="acct-google-status" id="google-link-status">' +
        GOOGLE_ICON +
        '<span>' + ZDApp.esc(statusText) + '</span>' +
        '</p>' +
        '<p class="zd-small">之後可使用這個 Google 帳號直接登入振達廚房，既有的家庭群組、個人收藏與做菜紀錄都會完整保留。</p>' +
        '</section>'
      );
    }

    return (
      '<section class="card app-panel acct-google-link-card" id="google-link-sec">' +
      '<div class="app-between app-wrap">' +
      '<div>' +
      '<p class="zd-kicker">第三方登入方式</p>' +
      '<h2 class="h2">Google 帳號綁定</h2>' +
      '</div>' +
      '<span class="adm-badge adm-badge--off">未綁定</span>' +
      '</div>' +
      '<p class="zd-small">將目前登入的帳號與 Google 帳號綁定後，下次即可一鍵登入；不會更動您既有的家庭群組、個人收藏與做菜紀錄。</p>' +
      '<div class="acct-google-wrap acct-google-link-actions">' +
      renderGoogleButtonHtml('btn-google-link', googleOn, '綁定 Google 帳號') +
      '</div>' +
      '</section>'
    );
  }

  function bindGoogleLinkBtn(me, meta) {
    var btn = document.getElementById('btn-google-link');
    if (!btn) return;
    var googleOn = Boolean(
      typeof me.googleEnabled === 'boolean' ? me.googleEnabled : meta && meta.googleEnabled
    );
    btn.addEventListener('click', function () {
      if (!googleOn) {
        ZDApp.toast('Google 帳號綁定尚未啟用（待管理員設定 Google 憑證）');
        return;
      }
      location.assign('/api/auth/google/start?mode=link');
    });
  }

  function renderFromBoot(boot) {
    var h1 = document.getElementById('acct-h1');
    var au = boot && boot.auth;
    var meta = (boot && boot.meta) || { hasUsers: true, registrationEnabled: true, googleEnabled: false };

    if (googleParam === 'linked' && ZDApp.clearSnap) {
      ZDApp.clearSnap();
    }

    if (!au || !au.authenticated || !au.user) {
      if (h1) h1.textContent = '登入或建立帳號';
      renderLoggedOut(meta, buildBannerHtml(null));
      return;
    }

    if (h1) h1.textContent = '你好，' + au.user.display_name;
    var banner = buildBannerHtml(au);

    if (au.user.status === 'pending') {
      renderPending(au, meta, banner);
    } else if (!au.household) {
      renderFamilyOnboarding(au, meta, banner);
    } else {
      renderLoggedIn(au, meta, banner);
    }
  }

  async function render() {
    var boot = ZDApp.getBoot ? ZDApp.getBoot() : null;
    if (boot && boot.auth && boot.auth.authenticated) {
      renderFromBoot(boot);
      return;
    }
    var payload = await ZDApp.bootstrapReady();
    renderFromBoot(payload);
  }

  function renderLoggedOut(meta, bannerHtml) {
    var regOpen = meta.registrationEnabled !== false;
    var googleOn = Boolean(meta.googleEnabled);

    var regNotice = regOpen
      ? '<p class="zd-small">註冊後預設須由管理員審核開通；若有管理員提供的<strong>註冊邀請碼</strong>，填寫後即可立即開通。開通後再建立或加入家庭群組。</p>'
      : '<div class="acct-closed-note" id="reg-closed-banner" role="status"><strong>目前暫停開放註冊。</strong>如需建立新帳號，請向網站管理員洽詢；既有已開通帳號仍可從左側正常登入。</div>';

    root.innerHTML =
      bannerHtml +
      '<div class="app-two-col">' +
      '<section class="card app-panel"><h2 class="h2">登入帳號</h2>' +
      '<form id="login-form" class="app-form-grid">' +
      '<label class="app-field"><span>帳號或 Email</span><input id="l-user" class="app-input" autocomplete="username" placeholder="輸入帳號或電子郵件" required></label>' +
      '<label class="app-field"><span>密碼</span><input id="l-pass" type="password" class="app-input" autocomplete="current-password" required></label>' +
      '<p class="app-err" id="l-err"></p>' +
      '<div class="app-actions"><button type="submit" class="zd-btn zd-btn--primary">登入</button></div>' +
      '</form>' +
      '<div class="acct-or"><span>或使用第三方帳號</span></div>' +
      '<div class="acct-google-wrap">' + renderGoogleButtonHtml('btn-google-login', googleOn, '使用 Google 帳號登入') + '</div>' +
      '</section>' +

      '<section class="card app-panel"><h2 class="h2">建立新帳號</h2>' +
      regNotice +
      '<form id="reg-form" class="app-form-grid">' +
      '<label class="app-field"><span>顯示名稱（例如：振達、小美）</span><input id="r-name" class="app-input" maxlength="40" required></label>' +
      '<label class="app-field"><span>帳號（2–32 字英數、點號或底線）</span><input id="r-user" class="app-input" autocomplete="username" required></label>' +
      '<label class="app-field"><span>Email 電子郵件（必填）</span><input id="r-email" type="email" class="app-input" autocomplete="email" placeholder="name@example.com" required></label>' +
      '<label class="app-field"><span>密碼（至少 6 碼）</span><input id="r-pass" type="password" class="app-input" autocomplete="new-password" minlength="6" required></label>' +
      '<label class="app-field"><span>註冊邀請碼（選填，由管理員核發；有碼立即開通）</span><input id="r-invite" class="app-input" placeholder="例如：ZD-ABCD-1234"></label>' +
      '<p class="app-err" id="r-err"></p>' +
      '<div class="app-actions"><button type="submit" class="zd-btn zd-btn--primary" id="btn-reg-submit">註冊並登入</button></div>' +
      '</form>' +
      '<div class="acct-or"><span>或使用 Google 註冊</span></div>' +
      '<div class="acct-google-wrap">' + renderGoogleButtonHtml('btn-google-reg', googleOn && regOpen, '使用 Google 帳號登入') + '</div>' +
      '</section></div>';

    bindGoogleBtn('btn-google-login', googleOn);
    bindGoogleBtn('btn-google-reg', googleOn && regOpen, function () {
      var el = document.getElementById('r-invite');
      return el ? el.value : '';
    });

    document.getElementById('login-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      var err = document.getElementById('l-err');
      err.textContent = '';
      try {
        var res = await ZDApp.api('/api/auth/login', {
          method: 'POST',
          body: {
            identifier: document.getElementById('l-user').value,
            password: document.getElementById('l-pass').value,
          },
        });
        if (ZDApp.clearSnap) ZDApp.clearSnap();
        if (res && res.user && res.user.status === 'active' && safeNext) {
          location.assign(safeNext);
        } else {
          location.assign('/account');
        }
      } catch (ex) {
        err.textContent = ex.message;
      }
    });

    document.getElementById('reg-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      var err = document.getElementById('r-err');
      err.textContent = '';
      if (!regOpen) {
        err.textContent = '目前暫停開放註冊，請聯絡管理員。';
        return;
      }
      try {
        var res = await ZDApp.api('/api/auth/register', {
          method: 'POST',
          body: {
            display_name: document.getElementById('r-name').value,
            username: document.getElementById('r-user').value,
            email: document.getElementById('r-email').value,
            password: document.getElementById('r-pass').value,
            registration_invite: document.getElementById('r-invite').value,
          },
        });
        if (ZDApp.clearSnap) ZDApp.clearSnap();
        if (res && res.user && res.user.status === 'active' && safeNext) {
          location.assign(safeNext);
        } else {
          location.assign('/account');
        }
      } catch (ex) {
        err.textContent = ex.message;
      }
    });
  }

  function bindLogout() {
    var btn = document.getElementById('btn-logout');
    if (!btn) return;
    btn.addEventListener('click', async function () {
      if (ZDApp.clearSnap) ZDApp.clearSnap();
      await ZDApp.api('/api/auth/logout', { method: 'POST' });
      location.assign('/account');
    });
  }

  function renderPending(me, meta, bannerHtml) {
    var u = me.user;
    root.innerHTML =
      bannerHtml +
      '<section class="card app-panel acct-pending-card">' +
      '<div class="app-between app-wrap">' +
      '<div>' +
      '<span class="adm-badge adm-badge--pending">帳號審核中</span>' +
      '<h2 class="h2" style="margin-top:8px">帳號等待管理員審核開通</h2>' +
      '</div>' +
      '<button type="button" class="zd-btn zd-btn--secondary" id="btn-logout">登出</button>' +
      '</div>' +
      '<p class="intro" style="margin-top:8px">我們已收到您的註冊申請。管理員開通後，即可使用<strong>料理學、菜單卡、清冰箱、個人收藏與做菜紀錄</strong>；等待期間您仍可自由瀏覽食譜庫與各道食譜內頁。</p>' +
      '<dl class="acct-kv">' +
      '<div><dt>顯示名稱</dt><dd>' + ZDApp.esc(u.display_name) + '</dd></div>' +
      '<div><dt>帳號</dt><dd>@' + ZDApp.esc(u.username) + '</dd></div>' +
      (u.email ? '<div><dt>Email</dt><dd>' + ZDApp.esc(u.email) + '</dd></div>' : '') +
      '<div><dt>登入方式</dt><dd>' + ZDApp.esc(authMethodLabel(u.auth_method)) + '</dd></div>' +
      '</dl>' +
      '<div class="app-actions" style="margin-top:16px">' +
      '<a class="zd-btn zd-btn--primary" href="/">先逛逛食譜庫</a>' +
      '<button type="button" class="zd-btn zd-btn--secondary" id="btn-refresh-status">重新整理審核狀態</button>' +
      '</div>' +
      '</section>' +
      renderGoogleLinkCard(me, meta);

    bindLogout();
    bindGoogleLinkBtn(me, meta);
    var refBtn = document.getElementById('btn-refresh-status');
    if (refBtn) {
      refBtn.addEventListener('click', function () {
        if (ZDApp.clearSnap) ZDApp.clearSnap();
        location.reload();
      });
    }
  }

  function renderSuperAdminCard(u) {
    if (u.role !== 'super_admin') return '';
    return (
      '<section class="card app-panel acct-admin-card">' +
      '<div class="app-between app-wrap">' +
      '<div><p class="zd-kicker">超級管理員權限</p><h2 class="h2">管理後台</h2>' +
      '<p class="zd-small">審核待開通帳號、管理成員與家庭群組、控制全站註冊開關與核發註冊邀請碼。</p></div>' +
      '<a class="zd-btn zd-btn--primary" href="/admin">前往管理後台</a>' +
      '</div></section>'
    );
  }

  function renderFamilyOnboarding(me, meta, bannerHtml) {
    var u = me.user;
    root.innerHTML =
      bannerHtml +
      renderSuperAdminCard(u) +
      '<section class="card app-panel">' +
      '<div class="app-between app-wrap">' +
      '<div><h2 class="h2">帳號已開通，接下來設定家庭群組</h2>' +
      '<p class="zd-small">目前登入：<strong>' + ZDApp.esc(u.display_name) + '</strong>（@' + ZDApp.esc(u.username) + (u.email ? '・' + ZDApp.esc(u.email) : '') + '）</p></div>' +
      '<button type="button" class="zd-btn zd-btn--secondary" id="btn-logout">登出</button>' +
      '</div>' +
      '<p class="intro" style="margin-top:10px">您現在已經可以使用<strong>料理學、個人收藏與做菜紀錄</strong>。若要使用<strong>菜單卡</strong>與<strong>清冰箱</strong>，請先選擇建立新家庭群組，或輸入家人分享的<strong>家庭邀請碼</strong>加入既有群組。</p>' +
      '</section>' +
      renderGoogleLinkCard(me, meta) +

      '<div class="app-two-col">' +
      '<section class="card app-panel"><h2 class="h2">建立新家庭群組</h2>' +
      '<p class="zd-small">適合第一位設定的成員；建立後會產生一組「家庭邀請碼」供家人加入。</p>' +
      '<form id="create-hh-form" class="app-form-grid" style="margin-top:10px">' +
      '<label class="app-field"><span>家庭群組名稱</span><input id="c-name" class="app-input" placeholder="例如：振達家、爸媽家" maxlength="40" required></label>' +
      '<p class="app-err" id="c-err"></p>' +
      '<div class="app-actions"><button type="submit" class="zd-btn zd-btn--primary">建立新家庭群組</button></div>' +
      '</form></section>' +

      '<section class="card app-panel"><h2 class="h2">輸入家庭邀請碼加入既有群組</h2>' +
      '<p class="zd-small">請向已建立家庭群組的家人索取「家庭邀請碼」（格式如 <code>ABCD-1234</code>，與註冊邀請碼不同）。</p>' +
      '<form id="join-form" class="app-form-grid" style="margin-top:10px">' +
      '<label class="app-field"><span>家庭邀請碼</span><input id="j-code" class="app-input" placeholder="例如：ABCD-1234" required></label>' +
      '<p class="app-err" id="j-err"></p>' +
      '<div class="app-actions"><button type="submit" class="zd-btn zd-btn--primary">加入家庭群組</button></div>' +
      '</form></section>' +
      '</div>';

    bindLogout();
    bindGoogleLinkBtn(me, meta);
    bindHouseholdForms();
  }

  function renderLoggedIn(me, meta, bannerHtml) {
    var hh = me.household;
    var u = me.user;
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
      bannerHtml +
      renderSuperAdminCard(u) +
      '<section class="card app-panel">' +
      '<div class="app-between app-wrap"><div><h2 class="h2">目前家庭群組：' + ZDApp.esc(hh.name) + '</h2>' +
      '<p class="zd-small">目前登入：' + ZDApp.esc(u.display_name) + '（@' + ZDApp.esc(u.username) + (u.email ? '・' + ZDApp.esc(u.email) : '') + '）</p></div>' +
      '<div class="app-actions">' +
      (u.role === 'super_admin' ? '<a class="zd-btn zd-btn--primary" href="/admin">管理後台</a>' : '') +
      '<button type="button" class="zd-btn zd-btn--secondary" id="btn-logout">登出</button>' +
      '</div></div>' +
      switchHtml +
      '<hr class="app-hr">' +
      '<p class="app-label">家庭邀請碼（分享給已開通帳號的家人加入此群組，共用菜單卡與冰箱；與管理員核發的註冊邀請碼不同）：</p>' +
      '<div class="app-row"><span class="app-invite-code" id="inv-code">' + ZDApp.esc(hh.invite_code) + '</span>' +
      '<button type="button" class="zd-btn zd-btn--secondary" id="btn-copy-inv">複製家庭邀請碼</button>' +
      (hh.role === 'owner' ? '<button type="button" class="zd-btn zd-btn--secondary" id="btn-rot-inv">重新產生</button>' : '') +
      '</div>' +
      '<h3 class="h3" style="margin-top:16px">群組成員（' + (me.members || []).length + ' 人）</h3>' +
      '<ul class="app-member-list">' + membersHtml + '</ul>' +
      '</section>' +
      renderGoogleLinkCard(me, meta) +

      '<div class="app-two-col">' +
      '<section class="card app-panel"><h2 class="h2">加入另一個家庭群組</h2>' +
      '<form id="join-form" class="app-inline-form">' +
      '<input id="j-code" class="app-input" placeholder="輸入家庭邀請碼，例如 ABCD-1234" required>' +
      '<button type="submit" class="zd-btn zd-btn--primary">加入</button></form>' +
      '<p class="app-err" id="j-err"></p></section>' +

      '<section class="card app-panel"><h2 class="h2">建立新的家庭群組</h2>' +
      '<form id="create-hh-form" class="app-inline-form">' +
      '<input id="c-name" class="app-input" placeholder="例如：爸媽家、露營團" maxlength="40" required>' +
      '<button type="submit" class="zd-btn zd-btn--secondary">建立</button></form>' +
      '<p class="app-err" id="c-err"></p></section>' +
      '</div>';

    bindLogout();
    bindGoogleLinkBtn(me, meta);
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
        ZDApp.toast('已更新家庭邀請碼');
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
    bindHouseholdForms();
  }

  function bindHouseholdForms() {
    var joinForm = document.getElementById('join-form');
    if (joinForm) {
      joinForm.addEventListener('submit', async function (e) {
        e.preventDefault();
        var err = document.getElementById('j-err');
        if (err) err.textContent = '';
        try {
          await ZDApp.api('/api/household/join', {
            method: 'POST',
            body: { invite_code: document.getElementById('j-code').value },
          });
          if (ZDApp.clearSnap) ZDApp.clearSnap();
          location.assign(safeNext || '/account');
        } catch (ex) {
          if (err) err.textContent = ex.message;
          ZDApp.toast(ex.message);
        }
      });
    }
    var createForm = document.getElementById('create-hh-form');
    if (createForm) {
      createForm.addEventListener('submit', async function (e) {
        e.preventDefault();
        var err = document.getElementById('c-err');
        if (err) err.textContent = '';
        try {
          await ZDApp.api('/api/household/create', {
            method: 'POST',
            body: { name: document.getElementById('c-name').value },
          });
          if (ZDApp.clearSnap) ZDApp.clearSnap();
          location.assign(safeNext || '/account');
        } catch (ex) {
          if (err) err.textContent = ex.message;
          ZDApp.toast(ex.message);
        }
      });
    }
  }

  render();
})();
