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
    var keys = [data.con[r.ci].k];
    if (r.grp) r.grp.m.forEach(function (ci) { if (data.con[ci] && keys.indexOf(data.con[ci].k) < 0) keys.push(data.con[ci].k); });
    return keys;
  }

  root.ZDApp = { toast: toast, api: api, esc: esc, tagHtml: tagHtml, isLoggedIn: isLoggedIn, shopMerge: shopMerge, rowKeys: rowKeys };
})(window);
