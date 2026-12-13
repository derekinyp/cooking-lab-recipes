/* 中華八大菜系互動地圖
 * 標準 Toggle 行為：
 * - 地圖省份 / .mcard / .chip：點未選取系切換並展開 #detail；再點同一個已展開菜系則收合 #detail（#duel 仍保留避免整頁空白），並取消 active 與 aria-pressed/aria-expanded。
 * - #duel「和誰比」[data-r]：再點同一個已選比較對象收合 #duel-body；再點展開。
 * - #duel 小測驗 [data-ans]：再點同一個已選答案收合 .ans 解答面板。 */
Atlas.ready(function () {
  var E = Atlas.esc, app = document.getElementById('app');
  var VIEWS = { all: '262 52 724 552', east: '560 245 365 330' };
  return Atlas.loadJSON('/explore/data/cn8.json').then(function (D) {
    var order = D.order, C = D.cuisines;
    var cur = order[0], rival = null, detailOpen = true, duelOpen = true;
    var fromHash = decodeURIComponent((location.hash.match(/c=([^&]+)/) || [])[1] || '');
    order.forEach(function (n) { if (C[n].code === fromHash || n === fromHash) cur = n; });
    function mcard(n) { var c = C[n]; return '<button type="button" class="mcard" data-c="' + E(n) + '" aria-pressed="false" aria-expanded="false" aria-controls="detail" style="--c:' + c.color + '"><b>' + E(n) + '</b><small>' + E(c.loc) + '</small><span>' + E(c.short) + '</span></button>'; }
    app.innerHTML =
      '<section class="sec" id="geo"><div class="kicker">01 / 地圖總覽</div><h2>點地圖或卡片，認識八大菜系</h2><p class="lead">著色省份是各系的發源地。東南五系擠在一起時，按右下角「東部放大」；再點同一張菜系卡可收合詳情。</p>' +
      '<div class="chips mobile-only" id="chips">' + order.map(function (n) { return '<button type="button" class="chip" data-c="' + E(n) + '" aria-pressed="false" aria-expanded="false" aria-controls="detail" style="--c:' + C[n].color + '">' + E(n) + '</button>'; }).join('') + '</div>' +
      '<div class="map-layout"><div class="map-col">' + order.slice(0, 4).map(mcard).join('') + '</div>' +
      '<div class="map-pane" id="pane"><div class="map-tools" role="group" aria-label="地圖範圍"><button type="button" data-view="all" aria-pressed="true">全圖</button><button type="button" data-view="east" aria-pressed="false">東部放大</button></div></div>' +
      '<div class="map-col">' + order.slice(4).map(mcard).join('') + '</div></div>' +
      '<p class="mapfoot">地圖只標出各系發源省份，不代表這些菜只在當地吃得到。</p></section>' +
      '<section class="detail" id="detail" tabindex="-1" aria-live="polite"></section>' +
      '<section class="sec duel card" id="duel" style="padding:18px 20px"></section>' +
      '<section class="sec" id="myth"><div class="kicker">03 / 常見誤會</div><h2>這些調味八系都在用，別靠它認菜系</h2><p class="lead">名氣跟某一系綁在一起，但其實各地都常用。</p><div class="myths">' +
      D.myths.map(function (m) { return '<div class="card myth ccard" style="--c:#1e6d60"><b>' + E(m.term) + '</b>常被當成' + E(m.culture) + '菜的招牌，其實' + E(m.top.join('、')) + '菜都很常用。</div>'; }).join('') + '</div></section>';
    Atlas.markTerms(app.querySelector('#myth'));

    var pane = app.querySelector('#pane'), svg = null;
    Atlas.loadSVG('/explore/assets/map-cn8.svg', pane).then(function (s) {
      svg = s; s.setAttribute('data-view', 'all'); Atlas.fitSVG(s);
      s.addEventListener('click', function (e) { var t = e.target.closest('[data-cuisine]'); if (t) select(t.getAttribute('data-cuisine'), true); });
      s.addEventListener('keydown', function (e) { if ((e.key === 'Enter' || e.key === ' ') && e.target.closest('[data-cuisine]')) { e.preventDefault(); select(e.target.getAttribute('data-cuisine'), true); } });
      paintMap();
    });
    app.querySelector('.map-tools').addEventListener('click', function (e) {
      var b = e.target.closest('[data-view]'); if (!b || !svg) return;
      svg.setAttribute('viewBox', VIEWS[b.getAttribute('data-view')]); svg.setAttribute('data-view', b.getAttribute('data-view')); Atlas.fitSVG(svg);
      app.querySelectorAll('.map-tools button').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
    });
    app.addEventListener('click', function (e) { var b = e.target.closest('.mcard,.chip'); if (b) select(b.getAttribute('data-c'), true); });

    function paintMap() {
      app.querySelectorAll('.mcard,.chip').forEach(function (b) {
        var on = detailOpen && b.getAttribute('data-c') === cur;
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', String(on));
        b.setAttribute('aria-expanded', String(on));
      });
      if (!svg) return;
      svg.querySelectorAll('.prov.is-cuisine').forEach(function (p) {
        var on = detailOpen && p.getAttribute('data-cuisine') === cur;
        p.classList.toggle('active', on);
        p.setAttribute('aria-pressed', String(on));
        p.setAttribute('aria-expanded', String(on));
      });
    }
    function pairOf(a, b) { return D.pairs.filter(function (p) { return (p.a === a && p.b === b) || (p.a === b && p.b === a); })[0]; }
    function defaultRival(n) { var p = D.pairs.filter(function (p) { return p.deep && (p.a === n || p.b === n); })[0]; return p ? (p.a === n ? p.b : p.a) : order.filter(function (x) { return x !== n; })[0]; }

    var KEY_CLS = ['key-fat', 'key-base', 'key-ingr', 'key-method'];
    function renderDetail() {
      var el = app.querySelector('#detail');
      if (!detailOpen) { el.hidden = true; return; }
      el.hidden = false;
      var c = C[cur];
      el.style.setProperty('--c', c.color);
      var fp = D.hdr.map(function (h, i) { var v = c.scores[i]; return '<div class="barrow"><span class="lab">' + E(h) + '</span><span class="track"><span class="bar" style="display:block;width:' + Math.round(v * 100) + '%"></span></span><span class="v small">' + Atlas.level(v) + '</span></div>'; }).join('');
      el.innerHTML = '<div class="dhead"><span class="badge">' + E(cur.charAt(0)) + '</span><div><div class="loc">' + E(c.loc) + '</div><h2>' + E(cur) + '｜' + E(c.short) + '</h2></div></div>' +
        '<div class="dbody"><div class="soul"><b>一句話抓住靈魂：</b>' + E(c.soul) + '</div>' +
        '<div class="dgrid" style="margin-top:16px"><div><h3>四把鑰匙看' + E(cur) + '</h3><div class="dims">' +
        c.dims.map(function (t, i) { return '<div class="dim ' + (KEY_CLS[i] || '') + '"><h4>' + E(D.dimNames[i]) + '</h4><p>' + E(t) + '</p></div>'; }).join('') + '</div>' +
        '<h3>5 道代表名菜</h3><div class="dishes">' + c.dishes.map(function (d) { return '<div class="dish"><b>' + E(d.n) + (d.slug ? '' : '<span class="pending">待補收錄</span>') + '</b><span>' + E(d.t) + '</span>' + (d.slug ? '<div>' + Atlas.recipeLink(d.slug, '看食譜：' + (d.as || d.n)) + '</div>' : '') + '</div>'; }).join('') + '</div></div>' +
        '<aside class="side"><h3>12 種風味指紋</h3><p class="muted small" style="margin:-4px 0 8px">長條越長，這種味道越突出。</p><div class="bars">' + fp + '</div>' +
        '<h3>最好認的線索</h3><div>' + c.keys.map(function (k) { return '<span class="tag">' + E(k) + '</span>'; }).join('') + '</div>' +
        '<div class="excl"><b>看到這些，通常就不是' + E(cur) + '：</b>' + E(c.excl) + '</div></aside></div></div>';
      Atlas.markTerms(el.querySelector('.dbody'));
    }
    function renderDuel() {
      var el = app.querySelector('#duel'), a = cur, b = rival, A2 = C[a], B2 = C[b], p = pairOf(a, b);
      var diffs = D.hdr.map(function (h, i) { return [h, A2.scores[i], B2.scores[i]]; }).sort(function (x, y) { return Math.abs(y[1] - y[2]) - Math.abs(x[1] - x[2]); }).slice(0, 6);
      var looks = function (n, cls) { var l = (p && p.looks[n]) || C[n].keys; return '<div class="card ' + cls + '"><h4>看到這些 → 偏向' + E(n) + '</h4>' + l.map(function (k) { return '<span class="tag" style="--c:' + C[n].color + '">' + E(k) + '</span>'; }).join('') + '</div>'; };
      var qs = (p && p.quiz.length) ? p.quiz : [{ d: B2.dishes[1].n, c: b, why: B2.dishes[1].t }, { d: A2.dishes[1].n, c: a, why: A2.dishes[1].t }];
      el.innerHTML = '<div class="kicker">02 / 這兩系怎麼分？</div><h2 style="margin:2px 0 8px;font-size:1.42rem">' + E(a) + (duelOpen ? ' vs ' + E(b) : '（選一個菜系比較）') + '</h2>' +
        '<div class="duel-pick" role="group" aria-label="選擇比較對象"><span class="small muted">和誰比：</span>' + order.filter(function (n) { return n !== a; }).map(function (n) {
          var on = duelOpen && n === b;
          return '<button type="button" class="pill' + (on ? ' on' : '') + '" data-r="' + E(n) + '" aria-pressed="' + on + '" aria-expanded="' + on + '" aria-controls="duel-body">' + E(n) + (pairOf(a, n) && pairOf(a, n).deep ? ' ★' : '') + '</button>';
        }).join('') + '</div>' +
        '<div class="duel-body" id="duel-body"' + (duelOpen ? '' : ' hidden') + '>' +
        (p && p.one ? '<div class="callout"><b>一句話分辨：</b>' + E(p.one) + '</div>' : '') +
        (p && p.summary ? '<p class="duel-sum" style="font-size:.93rem">' + E(p.summary) + '</p>' : '') +
        '<div class="legend"><span><i style="background:var(--sa)"></i>' + E(a) + '</span><span><i style="background:var(--sb)"></i>' + E(b) + '</span><span class="muted">差最多的 6 種味道</span></div>' +
        diffs.map(function (d) { return '<div class="dbar"><span>' + E(d[0]) + '</span><div class="tr"><div class="a" style="width:' + Math.round(d[1] * 100) + '%"></div><div class="b" style="width:' + Math.round(d[2] * 100) + '%"></div></div></div>'; }).join('') +
        '<div class="vs" style="margin-top:12px">' + looks(a, 'side-a') + looks(b, 'side-b') + '</div>' +
        qs.map(function (q, i) { return '<div class="quiz" data-q="' + i + '"><div class="q">小測驗：「' + E(q.d) + '」是哪一系？</div><div class="pills">' + [a, b].map(function (n) { return '<button type="button" class="pill" data-ans="' + E(n) + '" data-right="' + E(q.c) + '" aria-pressed="false" aria-expanded="false">' + E(n) + '</button>'; }).join('') + '</div><div class="ans" hidden></div></div>'; }).join('') +
        '</div>';
      el.querySelectorAll('.quiz .ans').forEach(function (x, i) { x.setAttribute('data-why', qs[i].why); var sl = qs[i].slug || (function () { var hit = null; [A2, B2].forEach(function (cc) { cc.dishes.forEach(function (d) { if (d.n === qs[i].d && d.slug) hit = d.slug; }); }); return hit; })(); if (sl) x.setAttribute('data-slug', sl); });
      if (duelOpen) Atlas.markTerms(el.querySelector('.duel-sum') || el, {});
    }
    app.querySelector('#duel').addEventListener('click', function (e) {
      var r = e.target.closest('[data-r]');
      if (r) {
        var nextRival = r.getAttribute('data-r');
        if (duelOpen && nextRival === rival) {
          duelOpen = false;
        } else {
          rival = nextRival;
          duelOpen = true;
        }
        renderDuel();
        return;
      }
      var an = e.target.closest('[data-ans]');
      if (an) {
        var quiz = an.closest('.quiz');
        var box = quiz.querySelector('.ans');
        var wasOn = an.getAttribute('aria-pressed') === 'true';
        quiz.querySelectorAll('[data-ans]').forEach(function (x) {
          var on = !wasOn && x === an;
          x.classList.toggle('on', on);
          x.setAttribute('aria-pressed', String(on));
          x.setAttribute('aria-expanded', String(on));
        });
        if (wasOn) {
          box.hidden = true;
          box.innerHTML = '';
          return;
        }
        var ok = an.getAttribute('data-ans') === an.getAttribute('data-right');
        box.hidden = false;
        box.innerHTML = '<span class="' + (ok ? 'ok' : 'no') + '">' + (ok ? '答對了！' : '再想想：答案是' + E(an.getAttribute('data-right'))) + '</span> ' + E(box.getAttribute('data-why')) + (box.getAttribute('data-slug') ? ' ' + Atlas.recipeLink(box.getAttribute('data-slug'), '看食譜') : '');
        Atlas.markTerms(box, {});
      }
    });
    function select(n, scroll) {
      if (!C[n]) return;
      // 再點同一個已展開的菜系 → 收合詳情面板（#duel 保持顯示），並取消 active / aria 狀態
      if (scroll && n === cur && detailOpen) {
        detailOpen = false;
        paintMap();
        renderDetail();
        return;
      }
      var changed = n !== cur;
      cur = n;
      detailOpen = true;
      if (changed || !rival) {
        rival = defaultRival(n);
        duelOpen = true;
      }
      paintMap(); renderDetail(); renderDuel();
      history.replaceState(null, '', '#c=' + C[n].code);
      if (scroll) { var d = app.querySelector('#detail'); if (d.getBoundingClientRect().top > window.innerHeight * 0.6) d.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    }
    select(cur, false);
  });
});
