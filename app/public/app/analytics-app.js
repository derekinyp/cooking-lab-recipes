(function () {
  if (!window.ZDApp) return;

  function renderBars(container, items, opts) {
    if (!items || !items.length) {
      container.innerHTML = '<p class="zd-small">目前沒有足夠資料。</p>';
      return;
    }
    var maxV = Math.max.apply(null, items.map(function (x) { return x.val; })) || 1;
    var cls = opts && opts.colorClass ? ' ' + opts.colorClass : '';
    var rows = items
      .map(function (it) {
        var w = Math.max(2, Math.round((it.val / maxV) * 100));
        var inner =
          '<span>' + ZDApp.esc(it.label) + '</span>' +
          '<div class="an-bar-track"><div class="an-bar-fill' + cls + '" style="width:' + w + '%"></div></div>' +
          '<span class="an-bar-num">' + ZDApp.esc(it.text) + '</span>';
        if (it.href) {
          return '<a class="an-bar-row" href="' + ZDApp.esc(it.href) + '">' + inner + '</a>';
        }
        return '<div class="an-bar-row">' + inner + '</div>';
      })
      .join('');
    container.innerHTML = (opts && opts.title ? '<h3 class="h3">' + ZDApp.esc(opts.title) + '</h3>' : '') + '<div class="an-bars">' + rows + '</div>';
  }

  function setupTabs(tabBox, chartBox, families, dataMap, colorClass) {
    if (!families.length) return;
    var active = families[0];
    function draw() {
      tabBox.innerHTML = families
        .map(function (f) {
          return '<button type="button" role="tab" class="rep-tab" aria-selected="' + (f === active ? 'true' : 'false') + '" data-f="' + ZDApp.esc(f) + '">' + ZDApp.esc(f) + '</button>';
        })
        .join('');
      var list = (dataMap[active] || []).map(function (x) {
        return {
          label: x.technique || x.ingredient,
          val: x.pct,
          text: x.count + ' 道（' + x.pct + '%）',
        };
      });
      renderBars(chartBox, list, { colorClass: colorClass });
    }
    tabBox.addEventListener('click', function (e) {
      var b = e.target.closest('button[data-f]');
      if (!b) return;
      active = b.dataset.f;
      draw();
    });
    draw();
  }

  async function init() {
    try {
      var d = await ZDApp.api('/api/analytics');
      var ov = d.overview || {};
      var syncAt = (d.syncMeta && d.syncMeta.last_sync_at) ? d.syncMeta.last_sync_at.slice(0, 10) : '即時';
      var sha = (d.syncMeta && d.syncMeta.repo_sha) ? '（版本 ' + d.syncMeta.repo_sha + '）' : '';
      document.getElementById('an-asof').textContent = '資料庫即時統計・最後同步：' + syncAt + sha;

      var quickPct = ov.total_recipes ? Math.round((ov.quick_count * 100) / ov.total_recipes) : 0;
      var mildPct = ov.total_recipes ? Math.round((ov.mild_count * 100) / ov.total_recipes) : 0;
      document.getElementById('an-kpis').innerHTML =
        '<div class="an-kpi-grid">' +
        '<div class="card an-kpi"><div class="an-kpi-val">' + (ov.total_recipes || 0) + '</div><div class="an-kpi-lab">已上架食譜道數</div></div>' +
        '<div class="card an-kpi"><div class="an-kpi-val">' + (ov.avg_min || 0) + ' 分</div><div class="an-kpi-lab">平均總時間</div></div>' +
        '<div class="card an-kpi"><div class="an-kpi-val">' + quickPct + '%</div><div class="an-kpi-lab">平日 30 分鐘內可做</div></div>' +
        '<div class="card an-kpi"><div class="an-kpi-val">' + mildPct + '%</div><div class="an-kpi-lab">原味不辣菜色</div></div>' +
        '</div>';

      // 菜系與地區分布（點擊可跳回首頁篩選）
      var regItems = (d.byRegion || []).map(function (r) {
        var grpParam = r.region_label === r.region_group ? r.region_group : r.region_group + '/' + r.region_label;
        return {
          label: r.region_label,
          val: r.count,
          text: r.count + ' 道',
          href: '/?grp=' + encodeURIComponent(grpParam),
        };
      });
      renderBars(document.getElementById('an-region-chart'), regItems, {
        title: '點擊任意菜系可直接瀏覽對應食譜',
      });

      var fams = (d.byFamily || []).map(function (f) { return f.family; });
      setupTabs(document.getElementById('an-tech-tabs'), document.getElementById('an-tech-chart'), fams, d.techMatrix || {}, 'c2');
      setupTabs(document.getElementById('an-sea-tabs'), document.getElementById('an-sea-chart'), fams, d.topSeasonings || {}, 'c3');

      renderBars(
        document.getElementById('an-time-chart'),
        (d.timeDistribution || []).map(function (b) { return { label: b.bucket, val: b.count, text: b.count + ' 道' }; }),
        { title: '總烹調時間區間分布', colorClass: 'c4' }
      );
      renderBars(
        document.getElementById('an-ing-chart'),
        (d.topMainIngredients || []).map(function (i) {
          return {
            label: i.ingredient,
            val: i.count,
            text: i.count + ' 道',
            href: '/?q=' + encodeURIComponent(i.ingredient),
          };
        }),
        { title: '最常用主料 Top 15（點擊搜尋）', colorClass: '' }
      );
    } catch (e) {
      document.getElementById('an-asof').textContent = '載入分析資料失敗：' + e.message;
    }
  }

  init();
})();
