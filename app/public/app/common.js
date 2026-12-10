(function (root) {
  var toastTimer = null;
  function toast(msg) {
    var el = document.getElementById('zd-toast');
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.hidden = true;
    }, 2800);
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

  root.ZDApp = { toast: toast, api: api, esc: esc, tagHtml: tagHtml, isLoggedIn: isLoggedIn };
})(window);
