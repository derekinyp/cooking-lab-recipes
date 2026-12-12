/* 菜系分析頁（動態互動版）：資料來自 /api/analytics/snapshot（同步食譜時已重算好），這裡只負責畫圖與互動。 */
(function () {
  if (!window.ZDApp) return;
  var E = ZDApp.esc;
  var S = null;
  var ST = { a: '中式全體', b: '西式／異國料理', prof: '川菜', f14: 'with', f14step: null, hm: null };
  var SVGNS = 'http://www.w3.org/2000/svg';

  function $(id) { return document.getElementById(id); }
  function num(x) { return x == null || isNaN(x) ? '—' : String(Math.round(x * 10) / 10); }
  function pc(x) { return x == null || isNaN(x) ? '—' : Math.round(x) + '%'; }
  function dishName(slug) { var d = S.dishes[slug]; return d ? d[0] : slug; }
  function dishLink(slug) {
    return '<a class="ax-dish" href="/recipes/' + E(slug) + '" data-slug="' + E(slug) + '">' + E(dishName(slug)) + '</a>';
  }
  function dishList(slugs, max) {
    slugs = (slugs || []).filter(function (s) { return S.dishes[s]; });
    if (!slugs.length) return '<p class="zd-small">目前沒有對應的菜。</p>';
    max = max || 12;
    var head = slugs.slice(0, max).map(dishLink).join('');
    var rest = slugs.slice(max);
    var more = rest.length
      ? '<details class="ax-more"><summary>還有 ' + rest.length + ' 道</summary><div class="ax-dishes">' + rest.map(dishLink).join('') + '</div></details>'
      : '';
    return '<div class="ax-dishes">' + head + '</div>' + more;
  }
  function label(id) { return (S.groups.labels && S.groups.labels[id]) || id; }
  function stats(id) { return S.groups.stats[id]; }
  function fmtAsOf(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d)) return iso;
    var t = new Date(d.getTime() + 8 * 3600 * 1000);
    function p2(n) { return (n < 10 ? '0' : '') + n; }
    return t.getUTCFullYear() + '-' + p2(t.getUTCMonth() + 1) + '-' + p2(t.getUTCDate()) + ' ' + p2(t.getUTCHours()) + ':' + p2(t.getUTCMinutes()) + '（台北時間）';
  }

  /* ───── 浮動說明框 ───── */
  var tip = null;
  function showTip(html, ev) {
    tip = tip || $('ax-tip');
    tip.innerHTML = html;
    tip.hidden = false;
    var x = 0, y = 0;
    if (ev && ev.clientX != null && (ev.clientX || ev.clientY)) { x = ev.clientX; y = ev.clientY; }
    else if (ev && ev.target && ev.target.getBoundingClientRect) {
      var r = ev.target.getBoundingClientRect(); x = r.left + r.width / 2; y = r.bottom;
    }
    var w = tip.offsetWidth, h = tip.offsetHeight, vw = document.documentElement.clientWidth, vh = window.innerHeight;
    var left = Math.min(Math.max(8, x + 14), vw - w - 8);
    var top = y + 16 + h > vh ? Math.max(8, y - h - 12) : y + 16;
    tip.style.left = left + 'px';
    tip.style.top = top + 'px';
  }
  function hideTip() { if (tip) tip.hidden = true; }

  /* ───── 成對長條（A＝紅實心、B＝藍斜紋） ───── */
  function pairRow(name, a, b, opts) {
    opts = opts || {};
    function bar(cls, v) {
      if (!v) return '<div class="ax-b ' + cls + '"><span class="ax-b-track"><span class="ax-b-fill" style="width:0%"></span></span><em>—</em></div>';
      var w = Math.max(v.pct > 0 ? 1.5 : 0, Math.min(100, v.pct));
      return '<div class="ax-b ' + cls + '"><span class="ax-b-track"><span class="ax-b-fill" style="width:' + w + '%"></span></span><em>' +
        pc(v.pct) + (v.count != null ? '（' + v.count + (v.n ? '/' + v.n : '') + '）' : '') + '</em></div>';
    }
    return '<div class="ax-pr"' + (opts.attr || '') + '><div class="ax-pr-l">' + (opts.tag ? '<span class="ax-kind">' + E(opts.tag) + '</span>' : '') + E(name) + '</div><div class="ax-pr-bars">' +
      bar('ax-b--a', a) + bar('ax-b--b', b) + '</div></div>';
  }
  function legend(aLab, bLab) {
    return '<div class="ax-legend"><span class="ax-sw ax-sw--a"></span>' + E(aLab) + '<span class="ax-sw ax-sw--b"></span>' + E(bLab) + '</div>';
  }
  function byName(list) { var m = {}; (list || []).forEach(function (x) { m[x.name] = x; }); return m; }
  function unionRows(la, lb, na, nb, k, keepOrder) {
    var A = byName(la), B = byName(lb), names = [];
    (la || []).concat(lb || []).forEach(function (x) { if (names.indexOf(x.name) < 0) names.push(x.name); });
    names = names.filter(function (n) { return (A[n] && A[n].count) || (B[n] && B[n].count); });
    if (!keepOrder) names.sort(function (x, y) {
      var sx = ((A[x] || {}).pct || 0) + ((B[x] || {}).pct || 0), sy = ((A[y] || {}).pct || 0) + ((B[y] || {}).pct || 0);
      return sy - sx;
    });
    if (k) names = names.slice(0, k);
    return names.map(function (n) {
      var a = A[n] ? { pct: A[n].pct, count: A[n].count, n: na } : { pct: 0, count: 0, n: na };
      var b = B[n] ? { pct: B[n].pct, count: B[n].count, n: nb } : { pct: 0, count: 0, n: nb };
      return pairRow(n, a, b);
    }).join('');
  }

  /* ───── 1. 先講結論 ───── */
  function renderConcl() {
    var ov = S.overview, box = $('ax-concl-body');
    var fam = {}; (ov.family || []).forEach(function (f) { fam[f.name] = f.n; });
    var vInfo = ov.variants || {};
    var varSub = vInfo.merged ? '（另 ' + vInfo.merged + ' 變化形不重複計）' : '';
    var kpi = '<div class="an-kpi-grid ax-kpis">' +
      '<div class="card an-kpi"><div class="an-kpi-val" data-k="total">' + ov.total + '</div><div class="an-kpi-lab">分析代表菜（道）' + E(varSub) + '</div></div>' +
      '<div class="card an-kpi"><div class="an-kpi-val">' + (fam['中式'] || 0) + '</div><div class="an-kpi-lab">中式（道）</div></div>' +
      '<div class="card an-kpi"><div class="an-kpi-val">' + (fam['歐美經典'] || 0) + '</div><div class="an-kpi-lab">歐美（道）</div></div>' +
      '<div class="card an-kpi"><div class="an-kpi-val">' + num(ov.accuracy.cnwest) + '%</div><div class="an-kpi-lab">只看食材猜中西，猜對比例</div></div>' +
      '</div>';
    var cards = (ov.findings || []).map(function (f, i) {
      return '<article class="card ax-find" data-find="' + E(f.id) + '"><p class="ax-find-n">' + (i + 1) + '</p><div><h3 class="h3">' + E(f.title) + '</h3><p>' + E(f.text) + '</p>' +
        (f.href ? '<a class="ax-go" href="' + E(f.href) + '">看詳細 →</a>' : '') + '</div></article>';
    }).join('');
    var maxN = Math.max.apply(null, (ov.groups12 || []).map(function (g) { return g.n; }).concat([1]));
    var dist = '<h3 class="h3">12 個菜系與主要國家各有幾道（點一下看剖面）</h3><div class="an-bars ax-dist">' + (ov.groups12 || []).map(function (g) {
      return '<button type="button" class="an-bar-row ax-dist-row" data-prof="' + E(g.key) + '"><span>' + E(g.key) + '</span><div class="an-bar-track"><div class="an-bar-fill" style="width:' +
        Math.max(2, Math.round(g.n * 100 / maxN)) + '%"></div></div><span class="an-bar-num">' + g.n + ' 道</span></button>';
    }).join('') + '</div>';
    box.innerHTML = kpi + '<div class="ax-finds">' + cards + '</div><div class="card app-panel">' + dist + '</div>';
    box.addEventListener('click', function (e) {
      var b = e.target.closest('[data-prof]');
      if (!b) return;
      ST.prof = b.dataset.prof; renderProfiles();
      $('an-mod-profiles').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  /* ───── 2. 中式與西方底層對比（任選兩個菜系） ───── */
  function renderCompare() {
    var box = $('ax-cmp');
    var opts = S.groups.order.map(function (id) {
      return '<option value="' + E(id) + '">' + E(label(id)) + '（' + stats(id).n + ' 道）</option>';
    }).join('');
    box.innerHTML = '<div class="ax-cmp-pick"><label class="ax-sel ax-sel--a"><span>左邊</span><select id="ax-cmp-a">' + opts + '</select></label>' +
      '<button type="button" class="zd-btn ax-btn ax-swap" id="ax-cmp-swap" aria-label="左右交換">⇄ 交換</button>' +
      '<label class="ax-sel ax-sel--b"><span>右邊</span><select id="ax-cmp-b">' + opts + '</select></label></div><div id="ax-cmp-body"></div>';
    $('ax-cmp-a').value = ST.a; $('ax-cmp-b').value = ST.b;
    $('ax-cmp-a').addEventListener('change', function (e) { ST.a = e.target.value; drawCompare(); });
    $('ax-cmp-b').addEventListener('change', function (e) { ST.b = e.target.value; drawCompare(); });
    $('ax-cmp-swap').addEventListener('click', function () { var t = ST.a; ST.a = ST.b; ST.b = t; $('ax-cmp-a').value = ST.a; $('ax-cmp-b').value = ST.b; drawCompare(); });
    drawCompare();
  }
  function setCompare(a, b) {
    ST.a = a; ST.b = b;
    $('ax-cmp-a').value = a; $('ax-cmp-b').value = b;
    drawCompare();
  }
  function tile(lab, a, b, unit) {
    return '<div class="ax-tile"><p class="ax-tile-l">' + E(lab) + '</p><p class="ax-tile-v"><span class="ax-va">' + num(a) + unit + '</span><span class="ax-vs">對</span><span class="ax-vb">' + num(b) + unit + '</span></p></div>';
  }
  function drawCompare() {
    var A = stats(ST.a), B = stats(ST.b), na = A.n, nb = B.n;
    var la = label(ST.a), lb = label(ST.b);
    var narrow = document.documentElement.clientWidth < 761, secN = 0;
    function sec(title, note, rows) {
      secN += 1;
      return '<details class="ax-sec ax-csec"' + (!narrow || secN <= 2 ? ' open' : '') + '><summary class="h3">' + E(title) + '</summary>' + (note ? '<p class="zd-small">' + E(note) + '</p>' : '') + rows + '</details>';
    }
    var spA = A.spice, spB = B.spice;
    var spice = [
      ['辣（可加可不加的也算）', spA.any, spB.any], ['辣（一定要放）', spA.req, spB.req],
      ['麻（可加可不加的也算）', spA.numb_any, spB.numb_any], ['麻（一定要放）', spA.numb_req, spB.numb_req],
    ].map(function (r) { return pairRow(r[0], { pct: r[1] * 100 / na, count: r[1], n: na }, { pct: r[2] * 100 / nb, count: r[2], n: nb }); }).join('');
    var html = legend(la + '（' + na + ' 道）', lb + '（' + nb + ' 道）') +
      '<div class="ax-tiles">' +
      tile('總時間中位數（分）', A.time.median_total, B.time.median_total, '') +
      tile('動手時間中位數（分）', A.time.median_hands, B.time.median_hands, '') +
      tile('大火類步驟占比（中位數）', A.heat.high_median_pct, B.heat.high_median_pct, '%') +
      tile('做菜階段數（中位數）', A.seq.median_stages, B.seq.median_stages, '') +
      '</div>' + (narrow ? '<p class="zd-small">點標題可以展開其他比較項目。</p>' : '') + '<div class="ax-grid2">' +
      sec('主做法', '每道菜只算一個主要做法。', unionRows(A.main, B.main, na, nb, 0, true)) +
      sec('用到的鍋具', '一道菜可能用到好幾種鍋，加起來會超過 100%。', unionRows(A.tools, B.tools, na, nb, 0, true)) +
      sec('火候', '所有標了火力的步驟裡，各種火力占幾成。', unionRows(A.heat.levels, B.heat.levels, null, null, 0, true)) +
      sec('總時間', '', unionRows(A.time.buckets, B.time.buckets, A.time.n_total, B.time.n_total, 0, true)) +
      sec('刀工', '只算有切配步驟的菜（' + A.cuts.n_with + ' 道對 ' + B.cuts.n_with + ' 道）。', unionRows(A.cuts.items, B.cuts.items, A.cuts.n_with, B.cuts.n_with, 8)) +
      sec('辣與麻', '辣、麻在本站都可以不加；這裡分開算「可加可不加」和「一定要放」。', spice) +
      sec('做菜順序', '前一個做法接下一個做法（例如先煎再燉），有這個順序的菜占幾成。', unionRows(A.seq.trans, B.seq.trans, na, nb, 6)) +
      sec('前處理工序', '', unionRows(A.seq.prep, B.seq.prep, na, nb, 0, true)) +
      sec('最常用的調味料', '', unionRows(A.top_seas, B.top_seas, na, nb, 8)) +
      sec('最常用的食材', '不含調味料、鹽、油、水。', unionRows(A.top_ings, B.top_ings, na, nb, 8)) +
      '</div>';
    $('ax-cmp-body').innerHTML = html;
  }
  function renderCnWest() {
    var c = S.cnwest, box = $('ax-cnwest');
    function rows(list) {
      return list.map(function (x) {
        return pairRow(x.name, { pct: x.a * 100 / x.na, count: x.a, n: x.na }, { pct: x.b * 100 / x.nb, count: x.b, n: x.nb });
      }).join('');
    }
    box.innerHTML = '<h3 class="h3">中式對西方：差得最明顯的食材與調味</h3>' + legend(c.a + '（' + c.na + ' 道）', c.b + '（' + c.nb + ' 道）') +
      '<div class="ax-grid2"><section class="ax-sec"><h4 class="ax-h4">中式明顯較多</h4>' + rows(c.more_a) + '</section>' +
      '<section class="ax-sec"><h4 class="ax-h4">西方明顯較多</h4>' + rows(c.more_b) + '</section></div>' +
      '<p class="zd-small">最常一起出現的調味：中式是' + c.pairs_a.map(function (p) { return p.items.join('＋') + '（' + p.count + ' 道）'; }).join('、') +
      '；西方是' + c.pairs_b.map(function (p) { return p.items.join('＋') + '（' + p.count + ' 道）'; }).join('、') + '。</p>';
  }

  /* ───── 3. 八大相似度熱力圖 ───── */
  function mix(c1, c2, t) {
    function h(c) { return [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)]; }
    var a = h(c1), b = h(c2);
    return 'rgb(' + a.map(function (v, i) { return Math.round(v + (b[i] - v) * t); }).join(',') + ')';
  }
  var HM_LO = '#F4F1EA', HM_HI = '#5B2C91';
  function renderHeatmap() {
    var H = S.heatmap, box = $('ax-hm'), ord = H.order;
    var cell = {}; H.cells.forEach(function (c) { cell[c.a + '|' + c.b] = c; });
    var lo = H.score_min, hi = H.score_max;
    var g = '<div class="ax-hm-grid" role="grid" aria-label="八大菜系相似度">';
    g += '<div class="ax-hm-corner"></div>' + ord.map(function (k) { return '<div class="ax-hm-col">' + E(k.slice(0, 1)) + '</div>'; }).join('');
    ord.forEach(function (a) {
      g += '<div class="ax-hm-row">' + E(a) + '<small>' + H.n[a] + ' 道</small></div>';
      ord.forEach(function (b) {
        var c = cell[a + '|' + b];
        if (a === b) {
          g += '<button type="button" class="ax-hm-cell is-diag" data-a="' + E(a) + '" data-b="' + E(b) + '" aria-label="' + E(a) + '自己">—</button>';
          return;
        }
        var t = hi > lo ? (c.score - lo) / (hi - lo) : 0.5;
        var bg = mix(HM_LO, HM_HI, 0.08 + t * 0.92);
        var dark = t > 0.5;
        g += '<button type="button" class="ax-hm-cell' + (dark ? ' is-dark' : '') + '" style="background:' + bg + '" data-a="' + E(a) + '" data-b="' + E(b) + '" aria-label="' +
          E(a + '和' + b + '相似度 ' + c.score) + '">' + c.score + '</button>';
      });
    });
    g += '</div>';
    var lg = '<div class="ax-hm-legend"><span>' + lo + '（較不像）</span><span class="ax-hm-ramp" style="background:linear-gradient(90deg,' + mix(HM_LO, HM_HI, 0.08) + ',' + HM_HI + ')"></span><span>' + hi + '（最像）</span></div>';
    var chips = '<div class="ax-chips"><span class="ax-chips-l">最像：</span>' + H.most.map(function (p) {
      return '<button type="button" class="ax-chip" data-a="' + E(p.a) + '" data-b="' + E(p.b) + '">' + E(p.a + '×' + p.b) + ' ' + p.score + '</button>';
    }).join('') + '<span class="ax-chips-l">差最多：</span>' + H.least.map(function (p) {
      return '<button type="button" class="ax-chip" data-a="' + E(p.a) + '" data-b="' + E(p.b) + '">' + E(p.a + '×' + p.b) + ' ' + p.score + '</button>';
    }).join('') + '</div>';
    box.innerHTML = '<div class="ax-hm-wrap">' + g + '</div>' + lg + chips +
      '<p class="zd-small">只看食材猜八大菜系，猜對 ' + num(S.overview.accuracy.eight) + '%（' + S.overview.accuracy.n_eight + ' 道；隨便猜是 12.5%），八大彼此分不太開。</p>' +
      '<div class="ax-detail" id="ax-hm-detail" aria-live="polite"><p class="zd-small">點任一格，看這兩個菜系的共通特徵與代表菜。</p></div>';
    box.addEventListener('mouseover', function (e) {
      var b = e.target.closest('.ax-hm-cell'); if (!b || b.classList.contains('is-diag')) return;
      var c = cell[b.dataset.a + '|' + b.dataset.b];
      showTip('<strong>' + E(c.a + ' × ' + c.b) + '：相似度 ' + c.score + '</strong><br>共通特徵：' +
        c.shared.slice(0, 4).map(function (s) { return E(s.name) + '（' + s.a + '/' + s.na + '、' + s.b + '/' + s.nb + '）'; }).join('、'), e);
    });
    box.addEventListener('mousemove', function (e) { if (e.target.closest('.ax-hm-cell') && tip && !tip.hidden) showTip(tip.innerHTML, e); });
    box.addEventListener('mouseout', function (e) { if (e.target.closest('.ax-hm-cell')) hideTip(); });
    box.addEventListener('focusin', function (e) {
      var b = e.target.closest('.ax-hm-cell'); if (!b || b.classList.contains('is-diag')) return;
      var c = cell[b.dataset.a + '|' + b.dataset.b];
      showTip('<strong>' + E(c.a + ' × ' + c.b) + '：相似度 ' + c.score + '</strong>', { target: b });
    });
    box.addEventListener('focusout', hideTip);
    box.addEventListener('click', function (e) {
      var cmpBtn = e.target.closest('[data-cmp-a]');
      if (cmpBtn) { setCompare(cmpBtn.dataset.cmpA, cmpBtn.dataset.cmpB); $('an-mod-compare').scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
      var pf = e.target.closest('[data-go-prof]');
      if (pf) { ST.prof = pf.dataset.goProf; renderProfiles(); $('an-mod-profiles').scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
      var b = e.target.closest('.ax-hm-cell, .ax-chip[data-a]'); if (!b) return;
      hideTip();
      selectHm(b.dataset.a, b.dataset.b, cell);
    });
  }
  function selectHm(a, b, cell) {
    ST.hm = a + '|' + b;
    document.querySelectorAll('.ax-hm-cell').forEach(function (x) {
      x.classList.toggle('is-sel', x.dataset.a === a && x.dataset.b === b);
      x.classList.toggle('is-line', !(x.dataset.a === a && x.dataset.b === b) && (x.dataset.a === a || x.dataset.b === b));
    });
    var d = $('ax-hm-detail');
    if (a === b) {
      var p = S.profiles[a];
      d.innerHTML = '<h3 class="h3">' + E(a) + '（' + p.n + ' 道）</h3><p>' + E(p.summary[0] || '') + '</p><h4 class="ax-h4">代表菜</h4>' + dishList(p.reps, 6) +
        '<button type="button" class="zd-btn ax-btn" data-go-prof="' + E(a) + '">看' + E(a) + '完整剖面</button>';
      return;
    }
    var c = cell[a + '|' + b];
    d.innerHTML = '<h3 class="h3">' + E(a + ' × ' + b) + '：相似度 ' + c.score + '</h3>' +
      '<h4 class="ax-h4">兩邊都常見</h4>' + legend(a, b) +
      c.shared.map(function (s) { return pairRow(s.name, { pct: s.a * 100 / s.na, count: s.a, n: s.na }, { pct: s.b * 100 / s.nb, count: s.b, n: s.nb }); }).join('') +
      '<div class="ax-grid2"><div><h4 class="ax-h4">' + E(a) + '的代表菜</h4>' + dishList(c.dishes_a, 5) + '</div><div><h4 class="ax-h4">' + E(b) + '的代表菜</h4>' + dishList(c.dishes_b, 5) + '</div></div>' +
      '<button type="button" class="zd-btn ax-btn" data-cmp-a="' + E(a) + '" data-cmp-b="' + E(b) + '">把這兩個菜系並排比較</button>';
  }

  /* ───── 4. 12 菜系剖面 ───── */
  function renderProfiles() {
    var box = $('ax-pf');
    var keys = Object.keys(S.profiles);
    if (keys.indexOf(ST.prof) < 0) ST.prof = keys[0];
    var tabs = '<div class="rep-tabs ax-pf-tabs" role="tablist">' + keys.map(function (k) {
      return '<button type="button" role="tab" class="rep-tab" aria-selected="' + (k === ST.prof ? 'true' : 'false') + '" data-pf="' + E(k) + '">' + E(k) + '<span class="rep-tab-n">' + S.profiles[k].n + '</span></button>';
    }).join('') + '</div>';
    var p = S.profiles[ST.prof], n = p.n, nc = p.comp_n;
    function rows(list, fn) { return list.map(fn).join('') || '<p class="zd-small">這批食譜裡還看不出來。</p>'; }
    var more = rows(p.more, function (x) { return pairRow(x.name, { pct: x.a * 100 / x.na, count: x.a, n: x.na }, { pct: x.b * 100 / x.nb, count: x.b, n: x.nb }); });
    var tech = rows(p.tech, function (x) { return pairRow(x.name, { pct: x.pct, count: x.count, n: n }, { pct: x.comp_pct, count: x.comp_count, n: nc }); });
    var seas = rows(p.seas, function (x) { return pairRow(x.name, { pct: x.pct, count: x.count, n: n }, { pct: x.comp_pct, count: x.comp_count, n: nc }); });
    var steps = rows(p.steps, function (x) { return pairRow(x.name, { pct: x.pct, count: x.count, n: n }, { pct: x.comp_pct, count: x.comp_count, n: nc }, { tag: x.kind }); });
    box.innerHTML = tabs + '<div class="ax-pf-body" data-prof-body="' + E(ST.prof) + '">' +
      '<h3 class="h3">' + E(ST.prof) + '・' + n + ' 道<small class="ax-sub">和' + E(p.comp_label) + ' ' + nc + ' 道比</small></h3>' +
      '<div class="ax-sum">' + p.summary.map(function (s) { return '<p>' + E(s) + '</p>'; }).join('') + '</div>' +
      legend(ST.prof + '（' + n + ' 道）', p.comp_label + '（' + nc + ' 道）') +
      '<div class="ax-grid2">' +
      '<section class="ax-sec"><h4 class="ax-h4">代表技法</h4>' + tech + '</section>' +
      '<section class="ax-sec"><h4 class="ax-h4">代表調料</h4>' + seas + '</section>' +
      '<section class="ax-sec"><h4 class="ax-h4">代表工序</h4>' + steps + '</section>' +
      '<section class="ax-sec"><h4 class="ax-h4">明顯較常用</h4>' + more + '</section>' +
      '</div><h4 class="ax-h4">代表菜（點菜名看食譜）</h4>' + dishList(p.reps, 6) +
      '<details class="ax-more"><summary>看全部 ' + n + ' 道</summary>' + dishList(p.all, 999) + '</details>' +
      '<p class="ax-time zd-small">總時間中位數：' + num(p.time.median_total) + ' 分（' + E(p.comp_label) + ' ' + num(p.time.comp_median_total) + ' 分）。</p></div>';
  }

  /* ───── 5. F14 調味料覆蓋率曲線 ───── */
  var F14_STYLE = {
    with: { color: '#e6194b', dash: '', shape: 'circle', name: '含蔥薑蒜辣椒' },
    no: { color: '#0044ff', dash: '7 5', shape: 'square', name: '家裡本來就有蔥薑蒜辣椒' },
  };
  function marker(shape, x, y, r, color, filled) {
    var el;
    if (shape === 'square') {
      el = document.createElementNS(SVGNS, 'rect');
      el.setAttribute('x', x - r); el.setAttribute('y', y - r); el.setAttribute('width', 2 * r); el.setAttribute('height', 2 * r);
    } else {
      el = document.createElementNS(SVGNS, 'circle');
      el.setAttribute('cx', x); el.setAttribute('cy', y); el.setAttribute('r', r);
    }
    el.setAttribute('fill', filled ? color : '#fff'); el.setAttribute('stroke', color); el.setAttribute('stroke-width', 2);
    return el;
  }
  function svgEl(tag, attrs, text) {
    var el = document.createElementNS(SVGNS, tag);
    for (var k in attrs) el.setAttribute(k, attrs[k]);
    if (text != null) el.textContent = text;
    return el;
  }
  function renderF14() {
    var box = $('ax-f14');
    box.innerHTML = '<div class="ax-mode" role="group" aria-label="切換算法">' +
      ['with', 'no'].map(function (k) {
        return '<button type="button" class="rep-tab ax-mode-btn" data-mode="' + k + '" aria-pressed="' + (ST.f14 === k ? 'true' : 'false') + '">' +
          '<span class="ax-sw ax-sw--' + (k === 'with' ? 'a' : 'b') + '"></span>' + E(S.f14.variants[k].label) + '</button>';
      }).join('') + '</div><div id="ax-f14-sum" class="ax-sum"></div><div class="ax-chart" id="ax-f14-chart"></div>' +
      '<div class="ax-chart" id="ax-f14-bars"></div><div class="ax-detail" id="ax-f14-detail" aria-live="polite"></div><div id="ax-f14-short"></div>';
    box.addEventListener('click', function (e) {
      var m = e.target.closest('[data-mode]');
      if (m) { ST.f14 = m.dataset.mode; ST.f14step = null; drawF14(); return; }
      var s = e.target.closest('[data-step]');
      if (s) { ST.f14step = +s.dataset.step; drawF14Detail(); markF14(); return; }
      var o = e.target.closest('[data-short]');
      if (o) {
        var parts = o.dataset.short.split('|'), v = S.f14.variants[ST.f14], it = v.one_short[parts[0]][+parts[1]];
        $('ax-f14-detail').innerHTML = '<h3 class="h3">只差「' + E(it.name) + '」就能做的 ' + it.count + ' 道</h3>' + dishList(it.slugs, 12);
      }
    });
    drawF14();
  }
  function drawF14() {
    var v = S.f14.variants[ST.f14];
    document.querySelectorAll('.ax-mode-btn').forEach(function (b) { b.setAttribute('aria-pressed', b.dataset.mode === ST.f14 ? 'true' : 'false'); });
    if (ST.f14step == null) ST.f14step = v.knee_step != null ? v.knee_step : 1;
    var knee = v.knee_step != null ? v.steps[v.knee_step] : null;
    $('ax-f14-sum').innerHTML =
      '<p>只有' + S.f14.start.join('、') + '：能做 <strong>' + v.start_cum + '</strong> 道。常見家裡一組（' + S.f14.common.join('、') + '）：能做 <strong>' + v.common_cum + '</strong> 道。</p>' +
      (knee ? '<p>依序補到第 ' + v.knee_step + ' 種「' + E(knee.name) + '」，手邊共 ' + v.knee_items + ' 種調味料，能做 <strong>' + knee.cum + '</strong> 道（約 ' + pc(knee.pct) + '）；再往後每多一種，多做的菜就變少了。</p>' : '');
    drawF14Chart();
    drawF14Detail();
    var os = v.one_short;
    var titles = { start: '只有鹽、糖、油、醬油時，只差一種就能做的', knee: '補到轉折點後，只差一種就能做的', common: '常見家裡一組，只差一種就能做的' };
    $('ax-f14-short').innerHTML = '<h3 class="h3">再補哪一種最划算</h3>' + ['start', 'knee', 'common'].map(function (t) {
      return '<div class="ax-chips"><span class="ax-chips-l">' + titles[t] + '：</span>' + (os[t] || []).map(function (it, i) {
        return '<button type="button" class="ax-chip" data-short="' + t + '|' + i + '">' + E(it.name) + ' ' + it.count + ' 道</button>';
      }).join('') + '</div>';
    }).join('');
  }
  function drawF14Chart() {
    var host = $('ax-f14-chart'), bars = $('ax-f14-bars');
    var W = Math.max(300, host.clientWidth || 600), narrow = W < 560;
    var H = narrow ? 260 : 320, ml = 44, mr = 14, mt = 16, mb = 40;
    var K = Math.min(20, Math.max(S.f14.variants.with.steps.length, S.f14.variants.no.steps.length) - 1);
    var maxY = 0;
    ['with', 'no'].forEach(function (k) { S.f14.variants[k].steps.slice(0, K + 1).forEach(function (s) { maxY = Math.max(maxY, s.cum); }); });
    maxY = Math.ceil(maxY / 50) * 50 || 50;
    var x = function (i) { return ml + (W - ml - mr) * i / K; };
    var y = function (v) { return mt + (H - mt - mb) * (1 - v / maxY); };
    var svg = svgEl('svg', { viewBox: '0 0 ' + W + ' ' + H, width: W, height: H, role: 'img', 'aria-label': '每多一種調味料，累計能做幾道菜' });
    for (var g = 0; g <= maxY; g += 50) {
      svg.appendChild(svgEl('line', { x1: ml, x2: W - mr, y1: y(g), y2: y(g), stroke: '#d9cfbf', 'stroke-width': 1 }));
      svg.appendChild(svgEl('text', { x: ml - 6, y: y(g) + 4, 'text-anchor': 'end', 'font-size': 12, fill: '#5a4a3a' }, g));
    }
    for (var i = 0; i <= K; i += narrow ? 4 : 2) {
      svg.appendChild(svgEl('text', { x: x(i), y: H - mb + 18, 'text-anchor': 'middle', 'font-size': 12, fill: '#5a4a3a' }, i));
    }
    svg.appendChild(svgEl('text', { x: (ml + W - mr) / 2, y: H - 6, 'text-anchor': 'middle', 'font-size': 12, fill: '#5a4a3a' }, '補了幾種調味料（0＝只有鹽、糖、油、醬油）'));
    var av = S.f14.variants[ST.f14];
    svg.appendChild(svgEl('line', { x1: ml, x2: W - mr, y1: y(av.common_cum), y2: y(av.common_cum), stroke: '#333', 'stroke-width': 1.5, 'stroke-dasharray': '2 4' }));
    svg.appendChild(svgEl('text', { x: W - mr, y: y(av.common_cum) - 6, 'text-anchor': 'end', 'font-size': 12, fill: '#333' }, '常見家裡一組 ' + av.common_cum + ' 道'));
    ['no', 'with'].sort(function (a) { return a === ST.f14 ? 1 : -1; }).forEach(function (k) {
      var v = S.f14.variants[k], st = F14_STYLE[k], act = k === ST.f14;
      var pts = v.steps.slice(0, K + 1);
      svg.appendChild(svgEl('polyline', {
        points: pts.map(function (s) { return x(s.n) + ',' + y(s.cum); }).join(' '), fill: 'none', stroke: st.color,
        'stroke-width': act ? 3.5 : 2, 'stroke-dasharray': st.dash, opacity: act ? 1 : 0.75, 'class': 'ax-line ax-line--' + k,
      }));
      pts.forEach(function (s) {
        var m = marker(st.shape, x(s.n), y(s.cum), act ? 5.5 : 3.5, st.color, act);
        m.setAttribute('class', 'ax-pt' + (act ? ' is-act' : ''));
        if (act) {
          var hit = svgEl('circle', { cx: x(s.n), cy: y(s.cum), r: 13, fill: 'transparent', 'class': 'ax-hit', 'data-step': s.n, tabindex: 0, role: 'button',
            'aria-label': '第 ' + s.n + ' 步 ' + s.name + '，累計 ' + s.cum + ' 道' });
          svg.appendChild(m); svg.appendChild(hit);
        } else svg.appendChild(m);
      });
      if (act && v.knee_step != null) {
        var ks = v.steps[v.knee_step];
        svg.appendChild(svgEl('path', { d: 'M' + x(ks.n) + ' ' + (y(ks.cum) - 12) + ' l12 12 l-12 12 l-12 -12z', fill: 'none', stroke: '#000', 'stroke-width': 2.5, 'class': 'ax-knee' }));
      }
    });
    svg.appendChild(svgEl('circle', { cx: -50, cy: -50, r: 10, fill: 'none', stroke: '#000', 'stroke-width': 3, 'class': 'ax-cur' }));
    host.innerHTML = '';
    host.appendChild(svg);
    var lg = document.createElement('div');
    lg.className = 'ax-legend';
    lg.innerHTML = '<span class="ax-ln ax-ln--a"></span>含蔥薑蒜辣椒<span class="ax-ln ax-ln--b"></span>家裡本來就有蔥薑蒜辣椒<span class="ax-kn">◇</span>轉折點';
    host.appendChild(lg);
    svg.addEventListener('mouseover', function (e) {
      var h = e.target.closest('.ax-hit'); if (!h) return;
      var s = av.steps[+h.dataset.step];
      showTip('<strong>第 ' + s.n + ' 步：' + E(s.name) + '</strong><br>多做 ' + s.new + ' 道，累計 ' + s.cum + ' 道（' + pc(s.pct) + '）', e);
    });
    svg.addEventListener('mouseout', function (e) { if (e.target.closest('.ax-hit')) hideTip(); });
    svg.addEventListener('keydown', function (e) {
      var h = e.target.closest('.ax-hit'); if (h && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); ST.f14step = +h.dataset.step; drawF14Detail(); markF14(); }
    });
    // 邊際長條：每一步多做幾道
    var BH = narrow ? 150 : 170, bmt = 14, bmb = 26;
    var maxN = Math.max.apply(null, av.steps.slice(1, K + 1).map(function (s) { return s.new; }).concat([1]));
    var bsvg = svgEl('svg', { viewBox: '0 0 ' + W + ' ' + BH, width: W, height: BH, role: 'img', 'aria-label': '每一步多做幾道菜' });
    var bw = Math.max(6, (W - ml - mr) / K * 0.62), col = F14_STYLE[ST.f14].color;
    av.steps.slice(1, K + 1).forEach(function (s) {
      var h = (BH - bmt - bmb) * s.new / maxN, cx = x(s.n);
      var r = svgEl('rect', { x: cx - bw / 2, y: BH - bmb - h, width: bw, height: Math.max(1, h), fill: col, 'class': 'ax-bar', 'data-step': s.n,
        stroke: s.n === av.knee_step ? '#000' : 'none', 'stroke-width': 2.5 });
      if (ST.f14 === 'no') r.setAttribute('fill', 'url(#ax-hatch)');
      bsvg.appendChild(r);
      if (!narrow || s.n % 2 === 0) bsvg.appendChild(svgEl('text', { x: cx, y: BH - bmb - h - 4, 'text-anchor': 'middle', 'font-size': 11, fill: '#333' }, s.new));
    });
    var defs = svgEl('defs', {});
    var pat = svgEl('pattern', { id: 'ax-hatch', width: 6, height: 6, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' });
    pat.appendChild(svgEl('rect', { width: 6, height: 6, fill: '#0044ff' }));
    pat.appendChild(svgEl('line', { x1: 0, y1: 0, x2: 0, y2: 6, stroke: '#fff', 'stroke-width': 2 }));
    defs.appendChild(pat); bsvg.insertBefore(defs, bsvg.firstChild);
    bsvg.appendChild(svgEl('text', { x: ml, y: BH - 6, 'font-size': 12, fill: '#5a4a3a' }, '長條＝這一步多做幾道（黑框＝轉折點），點長條也能看菜'));
    bars.innerHTML = '';
    bars.appendChild(bsvg);
    markF14();
  }
  function markF14() {
    var v = S.f14.variants[ST.f14], c = document.querySelector('#ax-f14-chart .ax-cur'), h = document.querySelector('#ax-f14-chart .ax-hit[data-step="' + ST.f14step + '"]');
    if (c && h) { c.setAttribute('cx', h.getAttribute('cx')); c.setAttribute('cy', h.getAttribute('cy')); }
    document.querySelectorAll('#ax-f14-bars .ax-bar').forEach(function (b) { b.classList.toggle('is-sel', +b.dataset.step === ST.f14step); });
    void v;
  }
  function drawF14Detail() {
    var v = S.f14.variants[ST.f14], s = v.steps[ST.f14step] || v.steps[0];
    var head = s.n === 0
      ? '<h3 class="h3">起點：只有' + S.f14.start.join('、') + '，能做 ' + s.cum + ' 道</h3>'
      : '<h3 class="h3">第 ' + s.n + ' 步補「' + E(s.name) + '」：多做 ' + s.new + ' 道，累計 ' + s.cum + ' 道（' + pc(s.pct) + '）</h3>';
    $('ax-f14-detail').innerHTML = head + '<p class="zd-small">' + (s.n === 0 ? '這些菜只要基本調味就能做：' : '補了這一種才能做的菜：') + '</p>' + dishList(s.slugs, 12);
  }

  /* ───── 6. F13 相近群組與常見組合 ───── */
  function renderF13() {
    var F = S.f13, box = $('ax-f13');
    var groups = F.groups.map(function (g, i) {
      return '<details class="ax-grp"' + (i >= 8 ? ' data-extra="1" hidden' : '') + ' data-grp="' + E(g.id) + '"><summary><span class="ax-grp-t">' + E(g.label) + '</span><span class="rep-tab-n">' + g.size + ' 道</span>' +
        (g.common_seas.length ? '<span class="ax-grp-s">常用：' + E(g.common_seas.join('、')) + '</span>' : '') + '</summary>' + dishList(g.slugs, 30) +
        (g.pairs.length ? '<p class="zd-small">這群裡最像的：' + g.pairs.map(function (p) { return dishLink(p.a) + '和' + dishLink(p.b); }).join('；') + '</p>' : '') + '</details>';
    }).join('');
    var extra = F.groups.length > 8 ? '<button type="button" class="zd-btn ax-btn" id="ax-grp-more">看其他 ' + (F.groups.length - 8) + ' 群</button>' : '';
    var maxC = Math.max.apply(null, F.matrix.map(function (m) { return m.count; }).concat([1]));
    var cellMap = {}; F.matrix.forEach(function (m) { cellMap[m.method + '|' + m.cls] = m; });
    var tbl = '<div class="ax-mx-wrap"><table class="ax-mx"><thead><tr><th scope="col">做法＼主料</th>' + F.classes.map(function (c) { return '<th scope="col">' + E(c) + '</th>'; }).join('') + '</tr></thead><tbody>' +
      F.methods.map(function (m) {
        return '<tr><th scope="row">' + E(m) + '</th>' + F.classes.map(function (c) {
          var x = cellMap[m + '|' + c];
          if (!x || !x.count) return '<td class="' + (x && x.gap ? 'is-gap' : 'is-empty') + '">' + (x && x.gap ? '<span title="還沒有菜">還沒有</span>' : '') + '</td>';
          var t = x.count / maxC;
          return '<td><button type="button" class="ax-mx-btn' + (t > 0.45 ? ' is-dark' : '') + '" style="background:' + mix(HM_LO, '#7a4b1f', 0.1 + t * 0.9) + '" data-mx="' + E(m + '|' + c) + '">' + x.count + '</button></td>';
        }).join('') + '</tr>';
      }).join('') + '</tbody></table></div>';
    var combos = '';
    ['中式', '西式／異國料理'].forEach(function (w) {
      var list = F.combos.filter(function (c) { return c.where === w; });
      if (!list.length) return;
      combos += '<div class="ax-chips"><span class="ax-chips-l">' + E(w) + '常一起用：</span>' + list.map(function (c) {
        var i = F.combos.indexOf(c);
        return '<button type="button" class="ax-chip" data-combo="' + i + '">' + E(c.items.join('＋')) + ' ' + c.count + ' 道</button>';
      }).join('') + '</div>';
    });
    var seqs = '<div class="ax-chips"><span class="ax-chips-l">常見做菜順序：</span>' + F.seqs.map(function (s, i) {
      return '<button type="button" class="ax-chip" data-seq="' + i + '">' + E(s.name) + ' ' + s.count + ' 道</button>';
    }).join('') + '</div>';
    box.innerHTML = '<h3 class="h3">相近菜群組（共 ' + F.groups.length + ' 群，點開看菜）</h3><div class="ax-grps">' + groups + '</div>' + extra +
      '<h3 class="h3">做法 × 主料：每一格有幾道菜</h3><p class="zd-small">點數字看是哪些菜；藍色虛線框是做法和主料都常見、但還沒有菜的組合，可以考慮補。</p>' + tbl +
      '<div class="ax-detail" id="ax-mx-detail" aria-live="polite"><p class="zd-small">點表格裡的數字，看是哪些菜。</p></div>' +
      '<h3 class="h3">常見組合</h3>' + combos + seqs + '<div class="ax-detail" id="ax-combo-detail" aria-live="polite"><p class="zd-small">點上面的組合，看用到的菜。</p></div>';
    box.addEventListener('click', function (e) {
      var mb = e.target.closest('#ax-grp-more');
      if (mb) { box.querySelectorAll('[data-extra]').forEach(function (d) { d.hidden = false; }); mb.remove(); return; }
      var mx = e.target.closest('[data-mx]');
      if (mx) {
        var x = cellMap[mx.dataset.mx];
        box.querySelectorAll('.ax-mx-btn').forEach(function (b) { b.classList.toggle('is-sel', b === mx); });
        $('ax-mx-detail').innerHTML = '<h3 class="h3">' + E(x.cls) + '・' + E(x.method) + '：' + x.count + ' 道</h3>' + dishList(x.slugs, 20);
        return;
      }
      var cb = e.target.closest('[data-combo]');
      if (cb) {
        var c = F.combos[+cb.dataset.combo];
        $('ax-combo-detail').innerHTML = '<h3 class="h3">' + E(c.where) + '裡同時用' + E(c.items.join('和')) + '的菜：' + c.count + ' 道（' + pc(c.pct) + '）</h3>' + dishList(c.slugs, 20);
        return;
      }
      var sq = e.target.closest('[data-seq]');
      if (sq) {
        var s = F.seqs[+sq.dataset.seq];
        $('ax-combo-detail').innerHTML = '<h3 class="h3">做菜順序「' + E(s.name) + '」的菜：' + s.count + ' 道</h3>' + dishList(s.slugs, 20);
      }
    });
  }

  var rz = null;
  window.addEventListener('resize', function () {
    clearTimeout(rz);
    rz = setTimeout(function () { if (S) drawF14Chart(); }, 150);
  });

  async function init() {
    try {
      S = await ZDApp.api('/api/analytics/snapshot');
      $('ax-asof').textContent = '資料更新：' + fmtAsOf(S.meta.generated_at) + '・共 ' + S.overview.total + ' 道上線食譜';
      var steps = [renderConcl, renderCompare, renderCnWest, renderHeatmap, renderProfiles, renderF14, renderF13];
      steps.forEach(function (fn) {
        try { fn(); } catch (err) { console.error(err); throw err; }
      });
      document.getElementById('ax-app').dataset.ready = '1';
      $('ax-pf').addEventListener('click', function (e) {
        var b = e.target.closest('[data-pf]'); if (!b) return;
        ST.prof = b.dataset.pf; renderProfiles();
      });
    } catch (e) {
      $('ax-asof').textContent = '分析資料載入失敗：' + e.message;
      throw e;
    }
  }
  init();
})();
