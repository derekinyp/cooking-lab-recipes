(function () {
  var root = document.getElementById('admin-app');
  if (!root || !window.ZDApp) return;

  var state = {
    data: null,
    busy: false,
  };

  function fmtDate(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return iso;
    var tw = new Date(d.getTime() + 8 * 3600 * 1000);
    return tw.toISOString().slice(0, 16).replace('T', ' ');
  }

  function authLabel(m) {
    if (m === 'both') return '帳密＋Google';
    if (m === 'google') return 'Google';
    return '帳密';
  }

  function roleBadge(r) {
    if (r === 'super_admin') return '<span class="adm-badge adm-badge--super">超級管理員</span>';
    return '<span class="adm-badge adm-badge--user">一般會員</span>';
  }

  function statusBadge(st) {
    if (st === 'active') return '<span class="adm-badge adm-badge--ok">已開通</span>';
    if (st === 'pending') return '<span class="adm-badge adm-badge--pending">待審核</span>';
    return '<span class="adm-badge adm-badge--off">已停用</span>';
  }

  function inviteStateBadge(st) {
    if (st === 'active') return '<span class="adm-badge adm-badge--ok">可用</span>';
    if (st === 'used_up') return '<span class="adm-badge adm-badge--off">已用完</span>';
    if (st === 'expired') return '<span class="adm-badge adm-badge--pending">已過期</span>';
    return '<span class="adm-badge adm-badge--err">已作廢</span>';
  }

  async function loadOverview() {
    try {
      state.data = await ZDApp.api('/api/admin/overview');
      render();
    } catch (err) {
      root.innerHTML =
        '<section class="card app-panel"><p class="app-err">' +
        ZDApp.esc(err.message || '載入管理後台資料失敗') +
        '</p></section>';
    }
  }

  function render() {
    var d = state.data;
    if (!d) return;
    var esc = ZDApp.esc;
    var regOn = Boolean(d.settings && d.settings.registration_enabled);
    var googleOn = Boolean(d.settings && d.settings.google_enabled);
    var pending = d.pending || [];
    var users = d.users || [];
    var invites = d.invites || [];

    // (a) 全站註冊開關
    var settingsHtml =
      '<section class="card app-panel" id="adm-settings">' +
      '<div class="app-between app-wrap">' +
      '<div>' +
      '<h2 class="h2">全站註冊設定</h2>' +
      '<p class="zd-small">目前註冊狀態：' +
      (regOn
        ? '<span class="adm-badge adm-badge--ok" id="reg-state-badge">開放註冊中</span>'
        : '<span class="adm-badge adm-badge--err" id="reg-state-badge">已暫停註冊</span>') +
      '　｜　Google 登入：' +
      (googleOn
        ? '<span class="adm-badge adm-badge--ok">已啟用</span>'
        : '<span class="adm-badge adm-badge--off">尚未設定憑證</span>') +
      '</p>' +
      '</div>' +
      '<button type="button" class="zd-btn ' + (regOn ? 'zd-btn--secondary' : 'zd-btn--primary') + '" id="btn-toggle-reg" data-next="' + (regOn ? '0' : '1') + '">' +
      (regOn ? '暫停開放註冊' : '重新開放註冊') +
      '</button>' +
      '</div>' +
      '<p class="zd-small" style="margin-top:8px">關閉註冊後，將拒絕一切新帳號建立（含帳密、註冊邀請碼與 Google 首次登入）；既有已開通帳號仍可正常登入。</p>' +
      '</section>';

    // (b) 待審核帳號
    var pendingBody = pending.length
      ? '<ul class="adm-card-list">' +
        pending
          .map(function (u) {
            return (
              '<li class="adm-item" data-pending-id="' + esc(u.id) + '">' +
              '<div class="adm-item-info">' +
              '<div class="adm-item-title"><strong>' + esc(u.display_name) + '</strong> <span class="zd-small">@' + esc(u.username) + '</span></div>' +
              '<div class="zd-small">' +
              (u.email ? esc(u.email) + '・' : '') +
              '登入方式：' + esc(authLabel(u.auth_method)) +
              '・申請時間：' + esc(fmtDate(u.created_at)) +
              '</div>' +
              '</div>' +
              '<div class="adm-item-acts">' +
              '<button type="button" class="zd-btn zd-btn--primary" data-act="approve" data-id="' + esc(u.id) + '" data-name="' + esc(u.display_name) + '">同意開通</button>' +
              '<button type="button" class="zd-btn zd-btn--danger" data-act="reject" data-id="' + esc(u.id) + '" data-name="' + esc(u.display_name) + '">拒絕</button>' +
              '</div>' +
              '</li>'
            );
          })
          .join('') +
        '</ul>'
      : '<p class="zd-small" id="adm-pending-empty">目前沒有待審核的申請。</p>';

    var pendingHtml =
      '<section class="card app-panel" id="adm-pending">' +
      '<div class="app-between"><h2 class="h2">待審核帳號 <span class="adm-count">' + pending.length + '</span></h2></div>' +
      pendingBody +
      '</section>';

    // (c) 人員與家庭總覽
    var usersRows = users
      .map(function (u) {
        var hhText = u.households && u.households.length
          ? u.households.map(function (h) { return h.name; }).join('、')
          : '尚未加入';
        var acts = '';
        if (u.role === 'super_admin') {
          acts = '<span class="zd-small adm-protected">受保護帳號</span>';
        } else {
          if (u.status === 'active') {
            acts += '<button type="button" class="zd-btn zd-btn--secondary adm-sm-btn" data-act="disable" data-id="' + esc(u.id) + '" data-name="' + esc(u.display_name) + '">停用</button>';
          } else if (u.status === 'disabled') {
            acts += '<button type="button" class="zd-btn zd-btn--primary adm-sm-btn" data-act="enable" data-id="' + esc(u.id) + '" data-name="' + esc(u.display_name) + '">啟用</button>';
          } else if (u.status === 'pending') {
            acts += '<button type="button" class="zd-btn zd-btn--primary adm-sm-btn" data-act="approve" data-id="' + esc(u.id) + '" data-name="' + esc(u.display_name) + '">同意開通</button>';
          }
          acts += '<button type="button" class="zd-btn zd-btn--danger adm-sm-btn" data-act="delete" data-id="' + esc(u.id) + '" data-name="' + esc(u.display_name) + '">刪除人員</button>';
        }
        return (
          '<tr data-user-id="' + esc(u.id) + '">' +
          '<td data-label="姓名"><strong>' + esc(u.display_name) + '</strong><div class="zd-small">@' + esc(u.username) + '</div></td>' +
          '<td data-label="Email" class="adm-break">' + esc(u.email || '—') + '</td>' +
          '<td data-label="角色">' + roleBadge(u.role) + '</td>' +
          '<td data-label="狀態">' + statusBadge(u.status) + '</td>' +
          '<td data-label="所屬家庭">' + esc(hhText) + '</td>' +
          '<td data-label="登入方式">' + esc(authLabel(u.auth_method)) + '</td>' +
          '<td data-label="操作"><div class="adm-row-acts">' + acts + '</div></td>' +
          '</tr>'
        );
      })
      .join('');

    var usersHtml =
      '<section class="card app-panel" id="adm-users">' +
      '<div class="app-between"><h2 class="h2">人員與家庭總覽 <span class="adm-count">' + users.length + '</span></h2></div>' +
      '<div class="adm-table-wrap"><table class="zd-table adm-table">' +
      '<thead><tr><th>姓名</th><th>Email</th><th>角色</th><th>狀態</th><th>所屬家庭</th><th>登入方式</th><th>操作</th></tr></thead>' +
      '<tbody>' + usersRows + '</tbody>' +
      '</table></div>' +
      '</section>';

    // (d) 註冊邀請碼
    var invitesRows = invites.length
      ? '<div class="adm-table-wrap"><table class="zd-table adm-table">' +
        '<thead><tr><th>邀請碼</th><th>已用／上限</th><th>到期時間</th><th>狀態</th><th>備註</th><th>操作</th></tr></thead>' +
        '<tbody>' +
        invites
          .map(function (inv) {
            var revokeBtn = inv.state === 'active'
              ? '<button type="button" class="zd-btn zd-btn--danger adm-sm-btn" data-act="revoke-invite" data-code="' + esc(inv.code) + '">作廢</button>'
              : '';
            return (
              '<tr data-invite-code="' + esc(inv.code) + '">' +
              '<td data-label="邀請碼"><code class="adm-code">' + esc(inv.code) + '</code></td>' +
              '<td data-label="已用／上限">' + inv.used_count + ' / ' + inv.max_uses + '</td>' +
              '<td data-label="到期時間">' + esc(inv.expires_at ? fmtDate(inv.expires_at) : '無期限') + '</td>' +
              '<td data-label="狀態">' + inviteStateBadge(inv.state) + '</td>' +
              '<td data-label="備註">' + esc(inv.note || '—') + '</td>' +
              '<td data-label="操作"><div class="adm-row-acts">' +
              '<button type="button" class="zd-btn zd-btn--secondary adm-sm-btn" data-act="copy-invite" data-code="' + esc(inv.code) + '">複製</button>' +
              revokeBtn +
              '</div></td>' +
              '</tr>'
            );
          })
          .join('') +
        '</tbody></table></div>'
      : '<p class="zd-small">尚未產生任何註冊邀請碼。</p>';

    var invitesHtml =
      '<section class="card app-panel" id="adm-invites">' +
      '<h2 class="h2">註冊邀請碼 <span class="adm-count">' + invites.length + '</span></h2>' +
      '<p class="zd-small">持有效「註冊邀請碼」的新成員註冊時會直接開通帳號（與家庭群組邀請碼不同）。</p>' +
      '<form id="adm-invite-form" class="adm-inv-form">' +
      '<label class="app-field"><span>使用次數上限</span><input id="inv-max-uses" type="number" class="app-input" min="1" max="1000" value="1" required></label>' +
      '<label class="app-field"><span>有效天數（留空＝無期限）</span><input id="inv-days" type="number" class="app-input" min="1" max="3650" placeholder="無期限"></label>' +
      '<label class="app-field"><span>備註（選填）</span><input id="inv-note" type="text" class="app-input" maxlength="80" placeholder="例如：給爸媽"></label>' +
      '<div class="adm-inv-submit"><button type="submit" class="zd-btn zd-btn--primary" id="btn-create-invite">產生邀請碼</button></div>' +
      '</form>' +
      '<p class="app-err" id="inv-err"></p>' +
      invitesRows +
      '</section>';

    root.innerHTML = settingsHtml + pendingHtml + usersHtml + invitesHtml;
    bindEvents();
  }

  function bindEvents() {
    var toggleReg = document.getElementById('btn-toggle-reg');
    if (toggleReg) {
      toggleReg.addEventListener('click', async function () {
        if (state.busy) return;
        state.busy = true;
        var nextEnabled = toggleReg.getAttribute('data-next') === '1';
        try {
          await ZDApp.api('/api/admin/settings/registration', {
            method: 'POST',
            body: { enabled: nextEnabled },
          });
          ZDApp.toast(nextEnabled ? '已重新開放全站註冊' : '已暫停開放全站註冊');
          await loadOverview();
        } catch (err) {
          ZDApp.toast(err.message);
        } finally {
          state.busy = false;
        }
      });
    }

    var invForm = document.getElementById('adm-invite-form');
    if (invForm) {
      invForm.addEventListener('submit', async function (e) {
        e.preventDefault();
        var errEl = document.getElementById('inv-err');
        if (errEl) errEl.textContent = '';
        var maxUses = Number(document.getElementById('inv-max-uses').value || 1);
        var daysRaw = document.getElementById('inv-days').value.trim();
        var note = document.getElementById('inv-note').value.trim();
        try {
          var res = await ZDApp.api('/api/admin/invites', {
            method: 'POST',
            body: {
              max_uses: maxUses,
              days: daysRaw ? Number(daysRaw) : null,
              note: note,
            },
          });
          ZDApp.toast('已產生註冊邀請碼：' + (res.invite && res.invite.code ? res.invite.code : ''));
          await loadOverview();
        } catch (err) {
          if (errEl) errEl.textContent = err.message;
          ZDApp.toast(err.message);
        }
      });
    }

    root.querySelectorAll('[data-act]').forEach(function (btn) {
      btn.addEventListener('click', async function () {
        if (state.busy) return;
        var act = btn.getAttribute('data-act');
        var id = btn.getAttribute('data-id') || '';
        var name = btn.getAttribute('data-name') || '';
        var code = btn.getAttribute('data-code') || '';

        if (act === 'copy-invite') {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(code).catch(function () {});
          }
          ZDApp.toast('已複製註冊邀請碼：' + code);
          return;
        }

        if (act === 'reject') {
          if (!window.confirm('確定要拒絕「' + name + '」的申請並刪除該帳號嗎？')) return;
        } else if (act === 'delete') {
          if (!window.confirm('確定要刪除「' + name + '」嗎？此操作將清除該員工作階段與個人資料，無法復原。')) return;
        } else if (act === 'revoke-invite') {
          if (!window.confirm('確定要作廢邀請碼「' + code + '」嗎？')) return;
        }

        state.busy = true;
        try {
          if (act === 'approve') {
            await ZDApp.api('/api/admin/users/' + encodeURIComponent(id) + '/approve', { method: 'POST' });
            ZDApp.toast('已同意開通「' + name + '」');
          } else if (act === 'reject') {
            await ZDApp.api('/api/admin/users/' + encodeURIComponent(id) + '/reject', { method: 'POST' });
            ZDApp.toast('已拒絕並移除「' + name + '」');
          } else if (act === 'disable') {
            await ZDApp.api('/api/admin/users/' + encodeURIComponent(id) + '/disable', { method: 'POST' });
            ZDApp.toast('已停用「' + name + '」並清除登入狀態');
          } else if (act === 'enable') {
            await ZDApp.api('/api/admin/users/' + encodeURIComponent(id) + '/enable', { method: 'POST' });
            ZDApp.toast('已重新啟用「' + name + '」');
          } else if (act === 'delete') {
            await ZDApp.api('/api/admin/users/' + encodeURIComponent(id), { method: 'DELETE' });
            ZDApp.toast('已刪除人員「' + name + '」');
          } else if (act === 'revoke-invite') {
            await ZDApp.api('/api/admin/invites/' + encodeURIComponent(code) + '/revoke', { method: 'POST' });
            ZDApp.toast('已作廢邀請碼「' + code + '」');
          }
          await loadOverview();
        } catch (err) {
          ZDApp.toast(err.message);
        } finally {
          state.busy = false;
        }
      });
    });
  }

  loadOverview();
})();
