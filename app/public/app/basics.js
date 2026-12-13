/* /explore/basics：基礎構成膠囊說明浮層（桌機 hover／鍵盤 focus 顯示，手機第一次輕點顯示、再點或點連結跳轉） */
(function () {
  var root = document.getElementById('basics');
  if (!root || !window.ZDApp) return;

  var pop = null;
  var curChip = null;
  var pinned = false;
  var hideTimer = 0;

  function ensurePop() {
    if (pop) return pop;
    pop = document.createElement('div');
    pop.id = 'bs-pop';
    pop.className = 'bs-pop';
    pop.setAttribute('role', 'tooltip');
    pop.hidden = true;
    pop.addEventListener('mouseenter', function () {
      clearTimeout(hideTimer);
    });
    pop.addEventListener('mouseleave', function () {
      if (!pinned) scheduleHide();
    });
    document.body.appendChild(pop);
    return pop;
  }

  function showPop(chip, pin) {
    clearTimeout(hideTimer);
    var el = ensurePop();
    if (curChip && curChip !== chip) {
      curChip.classList.remove('is-pop-open');
      curChip.removeAttribute('aria-describedby');
    }
    var title = chip.getAttribute('data-bs-title') || '';
    var note = chip.getAttribute('data-bs-note') || '';
    var count = chip.getAttribute('data-bs-count') || '';
    var href = chip.getAttribute('href') || '/';

    el.innerHTML =
      '<div class="bs-pop-head"><strong>' +
      ZDApp.esc(title) +
      '</strong>' +
      (count ? '<span class="bs-pop-n">' + ZDApp.esc(count) + ' 道</span>' : '') +
      '</div>' +
      '<p class="bs-pop-note">' +
      ZDApp.esc(note) +
      '</p>' +
      '<a class="bs-pop-go" href="' +
      ZDApp.esc(href) +
      '">查看相關食譜 →</a>';

    el.hidden = false;
    curChip = chip;
    pinned = Boolean(pin);
    chip.classList.add('is-pop-open');
    chip.setAttribute('aria-describedby', 'bs-pop');

    var rect = chip.getBoundingClientRect();
    var vw = document.documentElement.clientWidth;
    var w = Math.min(310, vw - 24);
    el.style.width = w + 'px';
    var left = Math.max(12, Math.min(rect.left, vw - w - 12)) + window.scrollX;
    var top = rect.bottom + window.scrollY + 8;
    // 若下方空間不足且上方空間足夠，就改顯示在膠囊上方
    var popH = el.offsetHeight || 110;
    if (rect.bottom + popH + 16 > window.innerHeight && rect.top > popH + 16) {
      top = rect.top + window.scrollY - popH - 8;
    }
    el.style.left = left + 'px';
    el.style.top = top + 'px';
  }

  function hidePop() {
    clearTimeout(hideTimer);
    if (pop) pop.hidden = true;
    if (curChip) {
      curChip.classList.remove('is-pop-open');
      curChip.removeAttribute('aria-describedby');
    }
    curChip = null;
    pinned = false;
  }

  function scheduleHide() {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(hidePop, 180);
  }

  var finePointer = window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches;

  if (finePointer) {
    root.addEventListener('mouseover', function (e) {
      var chip = e.target.closest && e.target.closest('.bs-chip--link');
      if (chip && !pinned) showPop(chip, false);
    });
    root.addEventListener('mouseout', function (e) {
      var chip = e.target.closest && e.target.closest('.bs-chip--link');
      if (chip && !pinned) {
        var rel = e.relatedTarget;
        if (rel && (chip.contains(rel) || (pop && pop.contains(rel)))) return;
        scheduleHide();
      }
    });
  }

  root.addEventListener('focusin', function (e) {
    var chip = e.target.closest && e.target.closest('.bs-chip--link');
    if (chip) showPop(chip, false);
  });
  root.addEventListener('focusout', function (e) {
    var chip = e.target.closest && e.target.closest('.bs-chip--link');
    if (chip && !pinned) {
      var rel = e.relatedTarget;
      if (rel && pop && pop.contains(rel)) return;
      scheduleHide();
    }
  });

  // 手機／觸控裝置：第一次輕點先顯示說明浮層（含「查看相關食譜 →」連結），再點同一顆才跳轉；桌機直接點擊跳轉
  var lastPointerType = 'mouse';
  root.addEventListener('pointerdown', function (e) {
    if (e.pointerType) lastPointerType = e.pointerType;
  });

  root.addEventListener('click', function (e) {
    var chip = e.target.closest && e.target.closest('.bs-chip--link');
    if (!chip) return;
    var isTouch = lastPointerType === 'touch' || !finePointer;
    if (isTouch) {
      if (curChip === chip && pinned && pop && !pop.hidden) {
        // 第二次輕點同一顆，允許預設連結跳轉
        return;
      }
      e.preventDefault();
      showPop(chip, true);
    }
  });

  document.addEventListener('click', function (e) {
    if (!pop || pop.hidden) return;
    if (e.target.closest && (e.target.closest('.bs-chip--link') || e.target.closest('#bs-pop'))) return;
    hidePop();
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') hidePop();
  });
})();
