/* 菜系研究 · 共用外殼：頂欄與分頁、資料載入、烹調術語標記與白話解說、詞彙速查 */
(function () {
  'use strict';
  var PAGES = [
    { id: 'overview', href: '/explore/', tab: '前導總覽', title: '看懂菜系：從自家餐桌出發', sub: '先看自家餐桌，再學會分辨菜系。' },
    { id: 'cn8', href: '/explore/cn8', tab: '中華八大菜系', title: '中華八大菜系互動地圖', sub: '點地圖看八系的招牌味道與代表菜。' },
    { id: 'west20', href: '/explore/west20', tab: '歐美 20 菜系', title: '歐美與其他 20 菜系互動地圖', sub: '從法國到秘魯，用油醬料做法比一比。' }
  ];
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var cache = {};
  function getText(url) {
    if (!cache[url]) cache[url] = fetch(url).then(function (r) { if (!r.ok) throw new Error(url + ' ' + r.status); return r.text(); });
    return cache[url];
  }
  function loadJSON(url) { return getText(url).then(JSON.parse); }
  function loadSVG(url, host) { return getText(url).then(function (t) { host.insertAdjacentHTML('afterbegin', t); return host.querySelector('svg'); }); }

  function renderTop() {
    var host = document.getElementById('atlas-top');
    var cur = host.getAttribute('data-page');
    var p = PAGES.filter(function (x) { return x.id === cur; })[0] || PAGES[0];
    host.innerHTML = '<header class="top"><div class="wrap"><div class="top-in"><div><div class="eyebrow">振達廚房 · 料理學</div>' +
      '<h1>' + esc(p.title) + '</h1><p class="sub">' + esc(p.sub) + '</p></div>' +
      '<button type="button" class="top-btn" data-open-glossary>烹調詞彙小字典</button></div></div></header>';
  }

  var G = null, RE = null, BY = {};
  function buildIndex(g) {
    G = g; var names = [];
    g.terms.forEach(function (t) { [t.t].concat(t.al || []).forEach(function (n) { BY[n] = t; names.push(n); }); });
    names.sort(function (a, b) { return b.length - a.length; });
    RE = new RegExp(names.map(function (n) { return n.replace(/[.*+?^$\{}()|[\]\\]/g, '\\$&'); }).join('|'), 'g');
  }
  var SKIP = { BUTTON: 1, A: 1, SCRIPT: 1, STYLE: 1, INPUT: 1, SELECT: 1, TEXTAREA: 1, svg: 1, SVG: 1, H1: 1 };
  function markTerms(root, seen) {
    if (!RE || !root) return;
    seen = seen || {};
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: function (n) {
        for (var e = n.parentNode; e && e !== root.parentNode; e = e.parentNode) {
          if (SKIP[e.nodeName] || (e.classList && (e.classList.contains('term-tip') || e.classList.contains('no-terms')))) return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    });
    var nodes = []; while (walker.nextNode()) nodes.push(walker.currentNode);
    nodes.forEach(function (node) {
      var s = node.nodeValue, out = [], last = 0, m; RE.lastIndex = 0;
      while ((m = RE.exec(s))) {
        var t = BY[m[0]]; if (!t || seen[t.t]) continue;
        seen[t.t] = 1; out.push([m.index, m[0], t]);
      }
      if (!out.length) return;
      var frag = document.createDocumentFragment();
      out.forEach(function (o) {
        frag.appendChild(document.createTextNode(s.slice(last, o[0])));
        var b = document.createElement('button'); b.type = 'button'; b.className = 'term-tip';
        b.setAttribute('data-term', o[2].t); b.setAttribute('aria-expanded', 'false'); b.textContent = o[1];
        b.setAttribute('aria-label', o[1] + '（點一下看白話解說）');
        frag.appendChild(b); last = o[0] + o[1].length;
      });
      frag.appendChild(document.createTextNode(s.slice(last)));
      node.parentNode.replaceChild(frag, node);
    });
  }
  var pop = null, popFor = null, pinned = false, hideTimer = 0;
  function showTip(btn, pin) {
    var t = BY[btn.getAttribute('data-term')]; if (!t) return;
    clearTimeout(hideTimer);
    if (!pop) { pop = document.createElement('div'); pop.className = 'tip-pop'; pop.setAttribute('role', 'tooltip'); pop.id = 'tip-pop'; document.body.appendChild(pop); }
    if (popFor && popFor !== btn) popFor.setAttribute('aria-expanded', 'false');
    pop.innerHTML = '<b>' + esc(t.t) + '</b>' + esc(t.x) + '<br><small>' + esc(t.cat) + '</small>';
    pop.hidden = false; popFor = btn; pinned = !!pin; btn.setAttribute('aria-expanded', 'true');
    var r = btn.getBoundingClientRect(), vw = document.documentElement.clientWidth, w = Math.min(300, vw - 24);
    pop.style.maxWidth = w + 'px'; pop.style.width = w + 'px';
    var left = Math.max(12, Math.min(r.left, vw - w - 12)) + window.scrollX;
    pop.style.left = left + 'px'; pop.style.top = (r.bottom + window.scrollY + 6) + 'px';
  }
  function hideTip() { if (pop) pop.hidden = true; if (popFor) popFor.setAttribute('aria-expanded', 'false'); popFor = null; pinned = false; }
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('.term-tip');
    if (b) { e.preventDefault(); if (popFor === b && pinned) hideTip(); else showTip(b, true); return; }
    if (pop && !e.target.closest('.tip-pop')) hideTip();
    var g = e.target.closest && e.target.closest('[data-open-glossary]');
    if (g) openGlossary();
  });
  var fine = window.matchMedia && window.matchMedia('(hover:hover) and (pointer:fine)').matches;
  if (fine) {
    document.addEventListener('mouseover', function (e) { var b = e.target.closest && e.target.closest('.term-tip'); if (b && !pinned) showTip(b, false); });
    document.addEventListener('mouseout', function (e) { var b = e.target.closest && e.target.closest('.term-tip'); if (b && !pinned) hideTimer = setTimeout(hideTip, 200); });
  }
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') { hideTip(); closeGlossary(); } });

  var gl = null, lastFocus = null;
  function openGlossary() {
    if (!G) return;
    lastFocus = document.activeElement;
    if (!gl) {
      gl = document.createElement('div'); gl.className = 'gl-back'; gl.hidden = true;
      gl.innerHTML = '<div class="gl" role="dialog" aria-modal="true" aria-labelledby="gl-h"><div class="gl-head"><h2 id="gl-h">烹調詞彙小字典（' + G.terms.length + ' 個詞）</h2><button type="button" data-close>關閉</button></div>' +
        '<div class="gl-tools"><input type="search" placeholder="輸入詞彙，例如：乾煸" aria-label="搜尋詞彙"><div class="pills">' +
        ['全部'].concat(G.cats).map(function (c, i) { return '<button type="button" class="pill" data-cat="' + esc(c) + '" aria-pressed="' + (i === 0) + '">' + esc(c) + '</button>'; }).join('') +
        '</div></div><div class="gl-list"></div></div>';
      document.body.appendChild(gl);
      var cat = '全部', q = '';
      var draw = function () {
        gl.querySelector('.gl-list').innerHTML = G.cats.filter(function (c) { return cat === '全部' || c === cat; }).map(function (c) {
          var items = G.terms.filter(function (t) { return t.cat === c && (!q || (t.t + t.x + (t.al || []).join('')).indexOf(q) >= 0); });
          if (!items.length) return '';
          return '<h3>' + esc(c) + '</h3>' + items.map(function (t) { return '<div class="gl-item"><b>' + esc(t.t) + '</b>' + esc(t.x) + '</div>'; }).join('');
        }).join('') || '<p class="muted">找不到這個詞。</p>';
      };
      gl.addEventListener('click', function (e) {
        if (e.target === gl || e.target.closest('[data-close]')) return closeGlossary();
        var p = e.target.closest('[data-cat]');
        if (p) { cat = p.getAttribute('data-cat'); gl.querySelectorAll('[data-cat]').forEach(function (x) { x.setAttribute('aria-pressed', String(x === p)); }); draw(); }
      });
      gl.querySelector('input').addEventListener('input', function (e) { q = e.target.value.trim(); draw(); });
      draw();
    }
    gl.hidden = false; document.body.style.overflow = 'hidden';
    gl.querySelector('input').focus();
  }
  function closeGlossary() { if (gl && !gl.hidden) { gl.hidden = true; document.body.style.overflow = ''; if (lastFocus) lastFocus.focus(); } }

  renderTop();
  // 網站頂欄：目前頁的按鈕捲進畫面；已登入就把「登入／家庭同步」換成帳號與家庭名（只讀、不寫入）
  (function () {
    var nav = document.getElementById('sb-nav'); if (!nav) return;
    var cur = nav.querySelector('[aria-current="page"]');
    if (cur && nav.scrollWidth > nav.clientWidth) cur.scrollIntoView({ block: 'nearest', inline: 'center' });
    // 菜單卡數量徽章：未登入讀本機 zd_menu_card_v1；已登入讀家庭共享的菜單卡（只讀，不寫入）
    function setBadge(n) {
      nav.querySelectorAll('[data-menu-count]').forEach(function (b) { b.textContent = String(n); b.hidden = !(n > 0); });
    }
    function localCount() {
      try { var m = JSON.parse(localStorage.getItem('zd_menu_card_v1') || 'null'); return m && Array.isArray(m.slugs) ? m.slugs.length : 0; } catch (e) { return 0; }
    }
    setBadge(localCount());
    var exploreLoggedIn = false;
    window.addEventListener('storage', function (e) {
      if (e.key && e.key !== 'zd_menu_card_v1' && e.key !== 'zd_menu_card_rev_v1') return;
      if (!exploreLoggedIn) { setBadge(localCount()); return; }
      fetch('/api/shopping/state', { credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (st) {
        if (st && st.state && Array.isArray(st.state.selected_slugs)) setBadge(st.state.selected_slugs.length);
      }).catch(function () {});
    });
    document.addEventListener('cooking:menu-updated', function (e) {
      if (e.detail && typeof e.detail.count === 'number') setBadge(e.detail.count);
    });
    fetch('/api/auth/me', { credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
      var a = nav.querySelector('.sb-acct');
      if (d && d.authenticated && d.user && d.household && a) {
        exploreLoggedIn = true;
        a.textContent = d.user.display_name + '・' + d.household.name; a.classList.add('is-in');
        return fetch('/api/shopping/state', { credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (st) {
          if (st && st.state && Array.isArray(st.state.selected_slugs)) setBadge(st.state.selected_slugs.length);
        });
      }
    }).catch(function () {});
  })();
  var glReady = loadJSON('/explore/data/glossary.json').then(buildIndex);
  window.Atlas = {
    esc: esc, loadJSON: loadJSON, loadSVG: loadSVG, markTerms: markTerms, openGlossary: openGlossary,
    ready: function (fn) { return glReady.then(fn).catch(function (err) { console.error(err); var m = document.getElementById('app'); if (m) m.insertAdjacentHTML('afterbegin', '<p class="callout">資料載入失敗，請重新整理頁面。</p>'); }); },
    fitSVG: function fit(svg, maxH) {
      var vb = svg.getAttribute('viewBox').split(/\s+/).map(Number), w = svg.parentNode.clientWidth;
      maxH = maxH || 520;
      svg.style.width = '100%'; svg.style.maxHeight = 'none';
      svg.style.height = Math.round(Math.min(maxH, w * vb[3] / vb[2])) + 'px';
      if (!svg._fitBound) { svg._fitBound = 1; window.addEventListener('resize', function () { fit(svg, maxH); }); }
    },
    // 食譜連結：掛在振達廚房 /explore/ 底下用站內路徑 /recipes/<slug>；獨立預覽時連到線上站
    recipeHref: function (slug) {
      var base = /\/explore\//.test(location.pathname) ? '/recipes/' : 'https://cooking-lab-recipes.fellimeet.workers.dev/recipes/';
      return base + encodeURIComponent(slug);
    },
    recipeLink: function (slug, name) {
      return '<a class="rlink" href="' + window.Atlas.recipeHref(slug) + '" data-slug="' + esc(slug) + '">' + esc(name) + '<span aria-hidden="true"> →</span></a>';
    },
    level: function (v) { return v >= 0.75 ? '很強' : v >= 0.5 ? '明顯' : v >= 0.3 ? '一點' : '很少'; }
  };
})();
