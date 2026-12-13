/* 前導頁：01 四把鑰匙 → 02 從自家餐桌看菜系（館藏分析＋直連食譜）→ 03 選一張地圖
 * 所有展開下方詳情／食譜清單的膠囊、長條、卡片與矩陣格一律採標準 Toggle：點未選取項展開或切換，再點同一項收合。 */
Atlas.ready(function () {
  var E = Atlas.esc, app = document.getElementById('app');
  return Promise.all([Atlas.loadJSON('/explore/data/overview.json'), Atlas.loadJSON('/explore/data/overview-recipes.json')]).then(function (res) {
    var D = res[0], RC = res[1], N = RC.names, L = D.library, max = L.groups[0].n;
    var links = function (slugs) { return slugs.map(function (s) { return Atlas.recipeLink(s, N[s] || s); }).join(''); };
    function openList(box, title, slugs) {
      box.hidden = false;
      box.innerHTML = '<h4>' + E(title) + '（' + slugs.length + ' 道，點菜名看食譜）</h4><div>' + links(slugs) + '</div>';
    }
    function closeList(box) {
      if (!box) return;
      box.hidden = true;
      box.innerHTML = '';
    }
    function syncToggle(scope, selector, activeEl) {
      if (!scope) return;
      scope.querySelectorAll(selector).forEach(function (x) {
        var on = x === activeEl;
        x.classList.toggle('on', on);
        x.setAttribute('aria-pressed', String(on));
        x.setAttribute('aria-expanded', String(on));
      });
    }
    var groupRows = L.groups.map(function (g, i) {
      return '<button type="button" class="barrow" data-g="' + i + '" aria-pressed="false" aria-expanded="false" aria-controls="subs" style="--c:#1e6d60"><span class="lab">' + E(g.name) + '</span><span class="track"><span class="bar" style="display:block;width:' + (g.n / max * 100).toFixed(1) + '%"></span></span><span class="v">' + g.n + '</span></button>';
    }).join('');
    var KEY_CLS = ['key-fat', 'key-base', 'key-ingr', 'key-method'];
    app.innerHTML =
      '<section class="sec" id="keys"><div class="kicker">01 / 看懂菜系的四把鑰匙</div><h2>油脂、底味調料高湯、食材、做法，決定一道菜的味道</h2><p class="lead">' + E(D.intro) + '</p><div class="grid4 kgrid">' +
      D.keys.map(function (k, i) {
        return '<div class="card kcard ' + (KEY_CLS[i] || '') + '">' +
          '<span class="k">' + E(k.k) + '</span>' +
          '<h3>' + E(k.title) + '</h3>' +
          '<p class="kcard-why">' + E(k.why || k.x || '') + '</p>' +
          '<dl class="kcard-pair">' +
            '<div class="kcard-row"><dt>中式常見：</dt><dd>' + E(k.cn || '') + '</dd></div>' +
            '<div class="kcard-row"><dt>西式常見：</dt><dd>' + E(k.west || '') + '</dd></div>' +
          '</dl>' +
        '</div>';
      }).join('') +
      '</div></section>' +
      '<section class="sec" id="home"><div class="kicker">02 / 從自家餐桌看菜系</div><h2>我們家常煮的，是哪些菜系？</h2><p class="lead">以「振達廚房」目前上線的 ' + RC.total + ' 道菜計算；看到菜名就能點進食譜。</p>' +
      '<div class="grid2"><div class="card panel"><h3 style="margin:0 0 4px">各菜系有幾道</h3><p class="muted small" style="margin:0 0 10px">點一列，看裡面細分成哪些菜系；再點同一列可收合。</p><div class="bars" id="groups">' + groupRows + '</div><div id="subs" class="bars" style="margin-top:12px" hidden></div></div>' +
      '<div class="card panel"><h3 style="margin:0 0 4px">中式和西式廚房，差在哪？</h3><p class="muted small" style="margin:0 0 8px">' + E(D.contrastNote) + '</p>' +
      '<div class="legend"><span><i style="background:var(--sa)"></i>中式</span><span><i style="background:var(--sb)"></i>西式</span></div><div id="contrast"></div></div></div>' +
      '<div class="card panel subsec" id="pantry-box"><h3>調味料先備哪幾樣最划算？</h3><p class="muted small" style="margin:0 0 8px">一道菜要的調味料都齊了才算「能做」，左右兩欄各列前 10 名。點任一步看補了這一樣就能做的菜，再點一次可收合；最下面是「再補哪一種最划算」。</p>' +
      '<div class="pantry-grid" id="pantry"></div></div>' +
      '<div class="card panel subsec" id="combos"><h3>常見組合</h3><p class="muted small" style="margin:0 0 4px">最常一起出現的調味料，以及最常見的做菜順序。點一個組合看有哪些菜，再點一次可收合。</p><div id="cbody"></div><div class="rlist" id="clist" hidden></div></div>' +
      '<div class="card panel subsec" id="matrix"><h3>做法 × 主料：每一格有幾道菜</h3><p class="muted small" style="margin:0 0 4px">點有數字的格子看這一格的菜，再點一次可收合。虛線框「還沒收」是常見但目前還沒有菜的組合。</p>' +
      '<div class="mx-legend"><span><i style="background:color-mix(in srgb,#1e6d60 20%,white)"></i>少</span><span><i style="background:#1e6d60"></i>多</span><span><i style="border:1.5px dashed #c4512f;background:#fdf3ef"></i>還沒收</span><span>－ 沒有菜</span></div>' +
      '<div class="tbl-wrap" id="mxwrap"></div><div class="rlist" id="mxlist" hidden></div></div>' +
      '<div class="card panel subsec" id="similar"><h3>哪些菜彼此相近</h3><p class="muted small" style="margin:0 0 8px">主料同類、做法相同的菜放在同一群，換著做比較不會重複。點一群看全部菜色，再點一次可收合。</p><div class="gcards" id="gcards"></div>' +
      '<p style="margin:10px 0 0"><button type="button" class="pill" id="gmore" aria-pressed="false" aria-expanded="false"></button></p><div class="rlist" id="glist" hidden></div></div>' +
      '</section>' +
      '<section class="sec" id="go"><div class="kicker">03 / 選一張地圖開始</div><h2>選一張地圖開始</h2><p class="lead">看到不懂的烹調詞，點一下就有白話解說。</p><div class="grid2">' +
      D.entries.map(function (e) { return '<a class="card entry" href="' + E(e.href) + '"><span class="tag" style="--c:#1e6d60">' + E(e.tag) + '</span><h3>' + E(e.title) + '</h3><p>' + E(e.x) + '</p><span class="go">進入地圖 →</span></a>'; }).join('') +
      '</div></section>';

    // 菜系細分（標準 Toggle）
    var gsel = -1;
    app.querySelector('#groups').addEventListener('click', function (e) {
      var b = e.target.closest('[data-g]'); if (!b) return;
      var i = +b.getAttribute('data-g');
      gsel = gsel === i ? -1 : i;
      syncToggle(app.querySelector('#groups'), '[data-g]', gsel === -1 ? null : b);
      var box = app.querySelector('#subs'), g = L.groups[gsel];
      if (!g) { closeList(box); return; }
      box.hidden = false;
      if (!g.subs.length) { box.innerHTML = '<p class="muted small">' + E(g.name) + '沒有再細分。</p>'; return; }
      var m = g.subs[0][1];
      box.innerHTML = '<p class="small" style="margin:0"><b>' + E(g.name) + '</b>的細分：</p>' + g.subs.map(function (s) {
        return '<div class="barrow" style="--c:#7aa596"><span class="lab">' + E(s[0]) + '</span><span class="track"><span class="bar" style="display:block;width:' + (s[1] / m * 100).toFixed(1) + '%"></span></span><span class="v">' + s[1] + '</span></div>';
      }).join('');
    });
    app.querySelector('#contrast').innerHTML = D.contrast.map(function (c) {
      return '<div class="dbar"><span>' + E(c.item) + '</span><div class="tr"><div class="a" style="width:' + Math.max(c.cn, 1) + '%"></div><div class="b" style="width:' + Math.max(c.west, 1) + '%"></div></div></div>' +
        '<div class="small muted" style="margin:-3px 0 6px 7.2em">中式 ' + c.cn + ' 道・西式 ' + c.west + ' 道</div>';
    }).join('');

    // 調味料（兩欄同時顯示：左「已常備蔥、薑、蒜、辣椒」、右「連蔥、薑、蒜、辣椒一起備」，各列前 10 名；步驟條與補買膠囊皆標準 Toggle）
    var PANTRY_MODES = [
      { id: 'no', title: '已常備蔥、薑、蒜、辣椒' },
      { id: 'with', title: '連蔥、薑、蒜、辣椒一起備' }
    ];
    var AROMATICS = { '蔥': 1, '薑': 1, '蒜': 1, '辣椒': 1 };
    function renderPantryCol(mode) {
      var P = RC.pantry[mode.id];
      var steps = P.steps.slice(0, 10);
      var last = steps[steps.length - 1].cum;
      var kneeIdx = Math.min(P.knee, steps.length) - 1;
      var knee = steps[kneeIdx];
      var html = '<div class="pantry-col" data-pmode="' + mode.id + '"><h4>' + E(mode.title) + '</h4>';
      if (mode.id === 'with') {
        html += '<p class="pantry-legend small"><span class="arom-swatch" aria-hidden="true"></span>暖琥珀底色標示「蔥、薑、蒜、辣椒」辛香基底（相較左欄多出的項目）</p>';
      }
      html += '<div class="callout">先備好<b>' + E(RC.pantry.base.join('、')) + '</b>（能做 ' + P.start + ' 道），再依序補到第 ' + (kneeIdx + 1) + ' 樣「' + E(knee.name) + '」，就能做 <b>' + knee.cum + ' 道</b>，這是最划算的轉折點。</div><div class="steps" data-psteps="' + mode.id + '">';
      html += '<button type="button" class="step is-base" data-pmode="' + mode.id + '" data-step="0" aria-pressed="false" aria-expanded="false" aria-controls="plist-' + mode.id + '" style="--c:#1e6d60"><span class="no">0</span><span>' + E(RC.pantry.base.join('')) + '</span><span class="track"><span class="bar" style="display:block;width:' + (P.start / last * 100).toFixed(1) + '%"></span></span><span class="v small">' + P.start + ' 道</span></button>';
      html += steps.map(function (s, i) {
        var isArom = mode.id === 'with' && !!AROMATICS[s.name];
        var cls = ' is-ranked' + (i === kneeIdx ? ' knee' : i > kneeIdx ? ' after' : '') + (isArom ? ' is-aromatic' : '');
        var nameHtml = isArom
          ? '<span class="step-name"><span>' + E(s.name) + '</span><em class="arom-tag">辛香</em></span>'
          : '<span>' + E(s.name) + '</span>';
        return '<button type="button" class="step' + cls + '" data-pmode="' + mode.id + '" data-step="' + (i + 1) + '" aria-pressed="false" aria-expanded="false" aria-controls="plist-' + mode.id + '" style="--c:#1e6d60"><span class="no">' + (i + 1) + '</span>' + nameHtml + '<span class="track"><span class="bar" style="display:block;width:' + (s.cum / last * 100).toFixed(1) + '%"></span></span><span class="v small">+' + s.new + '・' + s.cum + ' 道</span></button>';
      }).join('');
      html += '</div><p class="muted small" style="margin:8px 0 0">橘色是轉折點；之後每多買一樣，多做的菜就變少了。</p><div class="rlist" id="plist-' + mode.id + '" hidden></div>';
      html += '<h5 style="margin:14px 0 2px;font-size:.95rem">再補哪一種最划算？</h5><p class="muted small" style="margin:0">每個膠囊是「再補這一樣，能多做幾道菜」，點開看是哪些菜，再點一次可收合。</p>';
      html += P.next.map(function (n, ni) {
        return '<div class="next-row"><div class="lbl">' + E(n.title) + (n.stage === 'common' ? '（鹽、糖、油、醬油＋米酒、醋、蠔油，能做 ' + P.common + ' 道）' : '') + '</div><div class="pills">' +
          n.items.map(function (it, ii) { return '<button type="button" class="pill" data-pmode="' + mode.id + '" data-next="' + ni + '-' + ii + '" aria-pressed="false" aria-expanded="false" aria-controls="nlist-' + mode.id + '">' + E(it.name) + ' +' + it.count + ' 道</button>'; }).join('') + '</div></div>';
      }).join('') + '<div class="rlist" id="nlist-' + mode.id + '" hidden></div></div>';
      return html;
    }
    app.querySelector('#pantry').innerHTML = PANTRY_MODES.map(renderPantryCol).join('');
    app.querySelector('#pantry-box').addEventListener('click', function (e) {
      var st = e.target.closest('[data-step]');
      if (st) {
        var modeId = st.getAttribute('data-pmode') || 'no';
        var P = RC.pantry[modeId];
        var scope = app.querySelector('[data-psteps="' + modeId + '"]');
        var plist = app.querySelector('#plist-' + modeId);
        var wasOn = st.getAttribute('aria-pressed') === 'true';
        if (wasOn) {
          syncToggle(scope, '[data-step]', null);
          closeList(plist);
          return;
        }
        syncToggle(scope, '[data-step]', st);
        var k = +st.getAttribute('data-step');
        if (k === 0) openList(plist, '只有' + RC.pantry.base.join('、') + '就能做的菜', P.startSlugs);
        else openList(plist, '補了「' + P.steps[k - 1].name + '」才能做的菜', P.steps[k - 1].slugs);
        return;
      }
      var nx = e.target.closest('[data-next]');
      if (nx) {
        var mId = nx.getAttribute('data-pmode') || 'no';
        var P2 = RC.pantry[mId];
        var col = nx.closest('.pantry-col');
        var nlist = app.querySelector('#nlist-' + mId);
        var wasNextOn = nx.getAttribute('aria-pressed') === 'true';
        if (wasNextOn) {
          syncToggle(col, '[data-next]', null);
          closeList(nlist);
          return;
        }
        syncToggle(col, '[data-next]', nx);
        var p = nx.getAttribute('data-next').split('-'), n = P2.next[+p[0]], it = n.items[+p[1]];
        openList(nlist, n.title + '，再補「' + it.name + '」就能做的菜', it.slugs);
      }
    });

    // 相近菜群組（標準 Toggle）
    var showAll = false;
    var simSel = -1;
    function drawGroups() {
      var gs = showAll ? RC.groups : RC.groups.slice(0, 8);
      if (simSel >= gs.length) {
        simSel = -1;
        closeList(app.querySelector('#glist'));
      }
      app.querySelector('#gcards').innerHTML = gs.map(function (g, i) {
        var on = i === simSel;
        return '<button type="button" class="gcard' + (on ? ' on' : '') + '" data-grp="' + i + '" aria-pressed="' + on + '" aria-expanded="' + on + '" aria-controls="glist"><b>' + E(g.label) + '・' + g.size + ' 道</b><span>' + (g.seas.length ? '常用：' + E(g.seas.join('、')) : '') + '</span></button>';
      }).join('');
      var more = RC.groups.length - 8;
      var moreBtn = app.querySelector('#gmore');
      moreBtn.textContent = showAll ? '收起，只看前 8 群' : '看其他 ' + more + ' 群';
      moreBtn.classList.toggle('on', showAll);
      moreBtn.setAttribute('aria-pressed', String(showAll));
      moreBtn.setAttribute('aria-expanded', String(showAll));
    }
    app.querySelector('#similar').addEventListener('click', function (e) {
      if (e.target.closest('#gmore')) { showAll = !showAll; drawGroups(); return; }
      var g = e.target.closest('[data-grp]'); if (!g) return;
      var idx = +g.getAttribute('data-grp');
      var glist = app.querySelector('#glist');
      if (simSel === idx) {
        simSel = -1;
        syncToggle(app.querySelector('#gcards'), '[data-grp]', null);
        closeList(glist);
        return;
      }
      simSel = idx;
      syncToggle(app.querySelector('#gcards'), '[data-grp]', g);
      var G = RC.groups[idx];
      openList(glist, G.label + '這一群', G.slugs);
    });
    drawGroups();

    // 做法 × 主料（標準 Toggle）
    var M = RC.matrix, cell = {}, mx = 1;
    M.cells.forEach(function (c) { cell[c[0] + '|' + c[1]] = c; if (c[2] > mx) mx = c[2]; });
    app.querySelector('#mxwrap').innerHTML = '<table class="mx"><thead><tr><th></th>' + M.classes.map(function (c) { return '<th scope="col">' + E(c) + '</th>'; }).join('') + '</tr></thead><tbody>' +
      M.methods.map(function (m) {
        return '<tr><th scope="row">' + E(m) + '</th>' + M.classes.map(function (c) {
          var x = cell[m + '|' + c];
          if (!x || !x[2]) return '<td>' + (x && x[4] ? '<span class="gap" title="' + E(m + '×' + c) + '還沒收">還沒收</span>' : '<span class="zero">－</span>') + '</td>';
          var pct = Math.round(18 + 82 * Math.sqrt(x[2] / mx));
          return '<td><button type="button" data-mx="' + E(m + '|' + c) + '" aria-pressed="false" aria-expanded="false" aria-controls="mxlist" aria-label="' + E(m + '×' + c + '，' + x[2] + ' 道') + '" style="background:color-mix(in srgb,#1e6d60 ' + pct + '%,white);color:' + (pct > 55 ? '#fff' : '#243831') + '">' + x[2] + '</button></td>';
        }).join('') + '</tr>';
      }).join('') + '</tbody></table>';
    app.querySelector('#matrix').addEventListener('click', function (e) {
      var b = e.target.closest('[data-mx]'); if (!b) return;
      var mxlist = app.querySelector('#mxlist');
      if (b.getAttribute('aria-pressed') === 'true') {
        syncToggle(app.querySelector('#mxwrap'), '[data-mx]', null);
        closeList(mxlist);
        return;
      }
      syncToggle(app.querySelector('#mxwrap'), '[data-mx]', b);
      var x = cell[b.getAttribute('data-mx')];
      openList(mxlist, x[1] + ' × ' + x[0], x[3]);
    });

    // 常見組合（標準 Toggle）
    var CB = [['cn', '中式常一起用'], ['west', '西式／異國料理常一起用'], ['seq', '常見做菜順序']];
    app.querySelector('#cbody').innerHTML = CB.map(function (k) {
      return '<div class="next-row"><div class="lbl">' + E(k[1]) + '</div><div class="pills">' + RC.combos[k[0]].map(function (c, i) {
        return '<button type="button" class="pill" data-cb="' + k[0] + '-' + i + '" aria-pressed="false" aria-expanded="false" aria-controls="clist">' + E(c.name) + '・' + c.count + ' 道</button>';
      }).join('') + '</div></div>';
    }).join('');
    app.querySelector('#combos').addEventListener('click', function (e) {
      var b = e.target.closest('[data-cb]'); if (!b) return;
      var clist = app.querySelector('#clist');
      if (b.getAttribute('aria-pressed') === 'true') {
        syncToggle(app.querySelector('#cbody'), '[data-cb]', null);
        closeList(clist);
        return;
      }
      syncToggle(app.querySelector('#cbody'), '[data-cb]', b);
      var p = b.getAttribute('data-cb').split('-'), c = RC.combos[p[0]][+p[1]];
      openList(clist, c.name, c.slugs);
    });
    Atlas.markTerms(app.querySelector('#keys'));
  });
});
