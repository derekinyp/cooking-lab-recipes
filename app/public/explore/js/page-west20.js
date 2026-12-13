/* 歐美與其他 20 菜系互動地圖
 * 標準 Toggle 行為：
 * - #blocks 板塊篩選 [data-b]：再點同一個已啟用的板塊（非「全部板塊」）則取消篩選回到全部。
 * - #chips / 地圖區域 / 排行條 [data-c]：點未選取系切換並展開 #detail；再點同一個已展開菜系收合 #detail（#rank 與 #duel 保留）。
 * - #rank 四把鑰匙分頁 [data-k]：再點同一個已展開分頁收合 #rank-panel。
 * - #rank 線索膠囊 [data-clue]：再點同一個已展開線索收合 #rank-bars。
 * - #duel 小測驗 [data-ans]：再點同一個已選答案收合 .ans 解答面板。 */
Atlas.ready(function () {
  var E = Atlas.esc, app = document.getElementById('app');
  return Promise.all([Atlas.loadJSON('/explore/data/west20.json'), Atlas.loadJSON('/explore/data/glossary.json')]).then(function (r) {
    var D = r[0], K = D.order, C = D.cards, M = D.mat;
    var VIEWS = { all: [0, 0, 1440, 1285], eu: [839, 5, 467, 420], am: [0, 220, 712, 1065] };
    var LABEL = { all: 24, eu: 10, am: 17 };
    var cur = K[0], rival = null, block = -1, keyTab = 0, clue = D.keys[0].cols[0];
    var detailOpen = true, rankOpen = true, barsOpen = true;
    var fromHash = (location.hash.match(/c=([^&]+)/) || [])[1]; if (fromHash && C[fromHash]) cur = fromHash;
    var idx = function (id) { return K.indexOf(id); };
    var avg = function (col, except) { var a = M[col], s = 0, n = 0; a.forEach(function (v, i) { if (K[i] !== except) { s += v; n++; } }); return s / n; };
    app.innerHTML =
      '<section class="sec" id="geo"><div class="kicker">01 / 地圖總覽</div><h2>點地圖或下方晶片，認識 20 個菜系</h2><p class="lead">先選板塊縮小範圍；歐洲很擠，按地圖右下角「歐洲放大」。再點同一個菜系可收合詳情。</p>' +
      '<div class="pills" id="blocks" role="group" aria-label="板塊篩選"><button type="button" class="pill on" data-b="-1" aria-pressed="true">全部板塊</button>' + D.blocks.map(function (b, i) { return '<button type="button" class="pill" data-b="' + i + '" aria-pressed="false"><span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:' + b.color + '"></span>' + E(b.name) + '</button>'; }).join('') + '</div>' +
      '<div class="chips" id="chips">' + K.map(function (id) { return '<button type="button" class="chip" data-c="' + id + '" aria-pressed="false" aria-expanded="false" aria-controls="detail" style="--c:' + C[id].color + '">' + E(C[id].sh) + '</button>'; }).join('') + '</div>' +
      '<div class="map-pane" id="pane"><div class="map-tools" role="group" aria-label="地圖範圍"><button type="button" data-view="all" aria-pressed="true">全圖</button><button type="button" data-view="eu" aria-pressed="false">歐洲放大</button><button type="button" data-view="am" aria-pressed="false">美洲放大</button></div></div>' +
      '<p class="mapfoot">地圖上的顏色代表板塊；國界為簡化示意。</p></section>' +
      '<section class="detail" id="detail" tabindex="-1" aria-live="polite"></section>' +
      '<section class="sec card" id="rank" style="padding:18px 20px"></section>' +
      '<section class="sec card" id="duel" style="padding:18px 20px"></section>';
    var pane = app.querySelector('#pane'), svg = null;
    function setView(v) {
      if (!svg) return; svg.setAttribute('viewBox', VIEWS[v].join(' ')); svg.setAttribute('data-view', v); Atlas.fitSVG(svg);
      svg.querySelectorAll('.pin-label').forEach(function (t) { t.setAttribute('font-size', LABEL[v]); });
      svg.querySelectorAll('.pin-dot').forEach(function (c) { c.setAttribute('r', v === 'all' ? 7 : v === 'eu' ? 3.2 : 5); });
      app.querySelectorAll('.map-tools button').forEach(function (x) { x.setAttribute('aria-pressed', String(x.getAttribute('data-view') === v)); });
    }
    Atlas.loadSVG('/explore/assets/map-west20.svg', pane).then(function (s) {
      svg = s; setView('all');
      s.addEventListener('click', function (e) { var t = e.target.closest('[data-cuisine]'); if (t) select(t.getAttribute('data-cuisine'), true); });
      s.addEventListener('keydown', function (e) { if ((e.key === 'Enter' || e.key === ' ') && e.target.closest('[data-cuisine]')) { e.preventDefault(); select(e.target.getAttribute('data-cuisine'), true); } });
      paint();
    });
    app.querySelector('.map-tools').addEventListener('click', function (e) { var b = e.target.closest('[data-view]'); if (b) setView(b.getAttribute('data-view')); });
    app.querySelector('#blocks').addEventListener('click', function (e) {
      var b = e.target.closest('[data-b]'); if (!b) return;
      var nextB = +b.getAttribute('data-b');
      // 標準 Toggle：再點同一個已選板塊則取消篩選、回到全部板塊
      block = (nextB >= 0 && block === nextB) ? -1 : nextB;
      app.querySelectorAll('#blocks [data-b]').forEach(function (x) {
        var on = +x.getAttribute('data-b') === block;
        x.classList.toggle('on', on);
        x.setAttribute('aria-pressed', String(on));
      });
      if (block >= 0) {
        setView(block <= 2 ? 'eu' : 'am');
        if (C[cur].block !== block) { select(D.blocks[block].ids[0], false); return; }
      } else {
        setView('all');
      }
      paint();
    });
    app.querySelector('#chips').addEventListener('click', function (e) { var b = e.target.closest('[data-c]'); if (b) select(b.getAttribute('data-c'), true); });
    function paint() {
      var dim = function (id) { return block >= 0 && C[id].block !== block; };
      app.querySelectorAll('#chips .chip').forEach(function (b) {
        var id = b.getAttribute('data-c');
        var on = detailOpen && id === cur;
        b.classList.toggle('active', on);
        b.classList.toggle('dim', dim(id));
        b.setAttribute('aria-pressed', String(on));
        b.setAttribute('aria-expanded', String(on));
      });
      if (!svg) return;
      svg.querySelectorAll('.reg').forEach(function (p) {
        var id = p.getAttribute('data-cuisine');
        var on = detailOpen && id === cur;
        p.classList.toggle('active', on);
        p.classList.toggle('dim', dim(id));
        p.setAttribute('aria-pressed', String(on));
        p.setAttribute('aria-expanded', String(on));
      });
      svg.querySelectorAll('.pin').forEach(function (p) { p.classList.toggle('dim', dim(p.getAttribute('data-cuisine'))); });
    }
    var KEY_CLS = ['key-fat', 'key-base', 'key-ingr', 'key-method'];
    var DIM_NAMES = (D.dimNames && D.dimNames.length === 4) ? D.dimNames : ['油脂', '底味、調料、高湯', '食材', '做法'];
    function renderDetail() {
      var el = app.querySelector('#detail');
      if (!detailOpen) { el.hidden = true; return; }
      el.hidden = false;
      var c = C[cur]; el.style.setProperty('--c', c.color);
      var dims = (c.dims && c.dims.length === 4)
        ? DIM_NAMES.map(function (label, i) { return [label, c.dims[i], KEY_CLS[i] || '']; })
        : [['油脂', c.base, 'key-fat'], ['底味、調料、高湯', c.soul, 'key-base'], ['食材', c.note || '', 'key-ingr'], ['做法', c.tech, 'key-method']];
      var hi = c.hi.filter(function (h) { return M[h]; }).map(function (h) { return [h, M[h][idx(cur)], avg(h, cur)]; });
      el.innerHTML = '<div class="dhead"><span class="badge">' + E(c.sh) + '</span><div><div class="loc">' + E(D.blocks[c.block].name) + '</div><h2>' + E(c.zh) + '</h2></div></div>' +
        '<div class="dbody"><div class="soul"><b>一句話抓住靈魂：</b>' + E(c.motto) + '</div><div class="dgrid" style="margin-top:16px"><div><h3>四把鑰匙看' + E(c.sh) + '</h3><div class="dims">' +
        dims.map(function (d) { return '<div class="dim ' + d[2] + '"><h4>' + E(d[0]) + '</h4><p>' + E(d[1]) + '</p></div>'; }).join('') + '</div>' +
        '<h3>5 道代表菜</h3><div class="dishes">' + c.dishes.map(function (d) { return '<div class="dish"><b>' + E(d.zh) + (d.slug ? '' : '<span class="pending">待補收錄</span>') + '</b><span>' + E(d.orig) + (d.region ? '・' + E(d.region) : '') + '</span>' + (d.slug ? '<div>' + Atlas.recipeLink(d.slug, '看食譜：' + (d.as || d.zh)) + '</div>' : '') + '</div>'; }).join('') + '</div></div>' +
        '<aside class="side"><h3>比別人更愛用</h3><div class="legend"><span><i style="background:var(--sa)"></i>' + E(c.sh) + '</span><span><i style="background:var(--sb)"></i>其他 19 系平均</span></div>' +
        hi.map(function (h) { return '<div class="dbar"><span>' + E(h[0]) + '</span><div class="tr"><div class="a" style="width:' + Math.max(h[1], 1) + '%"></div><div class="b" style="width:' + Math.max(h[2], 1).toFixed(0) + '%"></div></div></div>'; }).join('') +
        '<p class="muted small" style="margin:4px 0 0">每 100 道菜裡，大約有幾道會用到。</p>' +
        '<h3>核心辨識食材</h3><div>' + c.keys.map(function (k) { return '<span class="tag">' + E(k) + '</span>'; }).join('') + '</div>' +
        (c.lo.length ? '<div class="excl"><b>這一系很少用：</b>' + E(c.lo.join('、')) + '</div>' : '') + '</aside></div></div>';
      Atlas.markTerms(el.querySelector('.dbody'));
    }
    function renderRank() {
      var el = app.querySelector('#rank'), key = D.keys[keyTab];
      if (key.cols.indexOf(clue) < 0) clue = key.cols[0];
      var rows = K.map(function (id, i) { return [id, M[clue][i]]; }).sort(function (a, b) { return b[1] - a[1]; });
      var mx = Math.max(1, rows[0][1]);
      el.innerHTML = '<div class="kicker">02 / 四把鑰匙排行</div><h2 style="margin:2px 0 4px;font-size:1.42rem">選一個線索，看哪一系最愛用</h2><p class="lead" style="margin:0 0 10px;color:var(--muted);font-size:.92rem">數字是每 100 道菜裡大約有幾道用到。點一列可切換到該菜系，再點同一顆分頁或線索可收合。</p>' +
        '<div class="pills" id="ktabs" role="tablist">' + D.keys.map(function (k, i) {
          var on = rankOpen && i === keyTab;
          return '<button type="button" role="tab" class="pill ' + (KEY_CLS[i] || '') + (on ? ' on' : '') + '" data-k="' + i + '" aria-selected="' + on + '" aria-pressed="' + on + '" aria-expanded="' + on + '" aria-controls="rank-panel">' + E(k.name) + '</button>';
        }).join('') + '</div>' +
        '<div id="rank-panel"' + (rankOpen ? '' : ' hidden') + '>' +
        '<div class="chips" id="clues">' + key.cols.map(function (c) {
          var on = barsOpen && c === clue;
          return '<button type="button" class="chip' + (on ? ' active' : '') + '" data-clue="' + E(c) + '" style="--c:#1e6d60" aria-pressed="' + on + '" aria-expanded="' + on + '" aria-controls="rank-bars">' + E(c) + '</button>';
        }).join('') + '</div>' +
        '<div class="bars" id="rank-bars"' + (barsOpen ? '' : ' hidden') + '>' + rows.map(function (r) {
          var c = C[r[0]];
          var on = detailOpen && r[0] === cur;
          return '<button type="button" class="barrow' + (on ? ' on' : '') + '" data-c="' + r[0] + '" aria-pressed="' + on + '" aria-expanded="' + on + '" aria-controls="detail" style="--c:' + c.color + '"><span class="lab">' + E(c.sh) + '</span><span class="track"><span class="bar" style="display:block;width:' + (r[1] / mx * 100).toFixed(1) + '%"></span></span><span class="v">' + r[1] + '</span></button>';
        }).join('') + '</div></div>';
    }
    app.querySelector('#rank').addEventListener('click', function (e) {
      var k = e.target.closest('[data-k]');
      if (k) {
        var nextK = +k.getAttribute('data-k');
        if (rankOpen && nextK === keyTab) {
          rankOpen = false;
        } else {
          keyTab = nextK;
          rankOpen = true;
          barsOpen = true;
        }
        renderRank();
        return;
      }
      var c = e.target.closest('[data-clue]');
      if (c) {
        var nextClue = c.getAttribute('data-clue');
        if (barsOpen && nextClue === clue) {
          barsOpen = false;
        } else {
          clue = nextClue;
          barsOpen = true;
        }
        renderRank();
        return;
      }
      var b = e.target.closest('[data-c]'); if (b) select(b.getAttribute('data-c'), true);
    });
    function deepOf(a, b) { return D.pairs.filter(function (p) { return p.ids.indexOf(a) >= 0 && p.ids.indexOf(b) >= 0; })[0]; }
    function defaultRival(a) { var p = D.pairs.filter(function (p) { return p.ids.indexOf(a) >= 0; })[0]; return p ? p.ids.filter(function (x) { return x !== a; })[0] : K.filter(function (x) { return x !== a; })[0]; }
    function renderDuel() {
      var el = app.querySelector('#duel'), a = cur, b = rival, ca = C[a], cb = C[b], p = deepOf(a, b);
      var cols = Object.keys(M).map(function (k) { return [k, M[k][idx(a)], M[k][idx(b)]]; }).sort(function (x, y) { return Math.abs(y[1] - y[2]) - Math.abs(x[1] - x[2]); }).slice(0, 8);
      var body = '';
      if (p) {
        var ci = p.ids.map(function (id) { return [a, b].indexOf(id) >= 0; });
        body = '<div class="callout"><b>分辨口訣：</b>' + E(p.rule) + '</div><div class="tbl-wrap"><table class="cmp"><thead><tr><th>比較</th>' +
          p.cols.map(function (c, i) { return ci[i] ? '<th>' + E(c) + '</th>' : ''; }).join('') + '</tr></thead><tbody>' +
          p.rows.map(function (r) { return '<tr><th scope="row">' + E(r[0]) + '</th>' + r.slice(1).map(function (v, i) { return ci[i] ? '<td>' + E(v) + '</td>' : ''; }).join('') + '</tr>'; }).join('') + '</tbody></table></div>';
      } else {
        body = '<div class="vs"><div class="card side-a"><h4>' + E(ca.zh) + '</h4><p class="small" style="margin:0">' + E(ca.motto) + '</p></div><div class="card side-b"><h4>' + E(cb.zh) + '</h4><p class="small" style="margin:0">' + E(cb.motto) + '</p></div></div>';
      }
      var qd = cb.dishes[0], qd2 = ca.dishes[1] || ca.dishes[0];
      el.innerHTML = '<div class="kicker">03 / 這兩系怎麼分？</div><h2 style="margin:2px 0 8px;font-size:1.42rem">' + E(ca.sh) + ' vs ' + E(cb.sh) + '</h2>' +
        '<label class="small muted">和誰比：<select id="rival" style="margin-left:6px;padding:6px 8px;border:1px solid var(--line);border-radius:8px;background:#fff">' +
        K.filter(function (id) { return id !== a; }).map(function (id) { return '<option value="' + id + '"' + (id === b ? ' selected' : '') + '>' + E(C[id].zh) + (deepOf(a, id) ? ' ★' : '') + '</option>'; }).join('') + '</select></label>' +
        '<p class="muted small" style="margin:4px 0 10px">★ 是最容易搞混、有詳細分辨說明的組合。</p>' + body +
        '<h3 style="font-size:1.02rem;margin:16px 0 4px">差最多的 8 個線索</h3><div class="legend"><span><i style="background:var(--sa)"></i>' + E(ca.sh) + '</span><span><i style="background:var(--sb)"></i>' + E(cb.sh) + '</span></div>' +
        cols.map(function (d) { return '<div class="dbar"><span>' + E(d[0]) + '</span><div class="tr"><div class="a" style="width:' + Math.max(d[1], 1) + '%"></div><div class="b" style="width:' + Math.max(d[2], 1) + '%"></div></div></div>'; }).join('') +
        [[qd, b], [qd2, a]].map(function (q) { return '<div class="quiz"><div class="q">小測驗：「' + E(q[0].zh) + '」（' + E(q[0].orig) + '）是哪一系？</div><div class="pills">' + [a, b].map(function (id) { return '<button type="button" class="pill" data-ans="' + id + '" data-right="' + q[1] + '" aria-pressed="false" aria-expanded="false"' + (q[0].slug ? ' data-slug="' + q[0].slug + '"' : '') + '>' + E(C[id].sh) + '</button>'; }).join('') + '</div><div class="ans" hidden></div></div>'; }).join('');
      el.querySelector('#rival').addEventListener('change', function (e) { rival = e.target.value; renderDuel(); });
    }
    app.querySelector('#duel').addEventListener('click', function (e) {
      var an = e.target.closest('[data-ans]'); if (!an) return;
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
      var right = an.getAttribute('data-right'), ok = an.getAttribute('data-ans') === right;
      box.hidden = false; box.innerHTML = '<span class="' + (ok ? 'ok' : 'no') + '">' + (ok ? '答對了！' : '答案是' + E(C[right].sh)) + '</span> ' + E(C[right].motto) + (an.getAttribute('data-slug') ? ' ' + Atlas.recipeLink(an.getAttribute('data-slug'), '看食譜') : '');
    });
    function select(id, scroll) {
      if (!C[id]) return;
      // 再點同一個已展開的菜系 → 收合詳情面板（#rank 與 #duel 保持顯示），並取消 active / aria 狀態
      if (scroll && id === cur && detailOpen) {
        detailOpen = false;
        paint();
        renderDetail();
        renderRank();
        return;
      }
      var changed = id !== cur;
      cur = id;
      detailOpen = true;
      if (changed || !rival) rival = defaultRival(id);
      paint(); renderDetail(); renderRank(); renderDuel();
      history.replaceState(null, '', '#c=' + id);
      if (scroll) { var d = app.querySelector('#detail'); if (d.getBoundingClientRect().top > window.innerHeight * 0.6) d.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
    }
    select(cur, false);
  });
});
