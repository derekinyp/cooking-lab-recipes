/* 導覽列：把目前頁的按鈕捲進畫面，並依是否還有按鈕在畫面外決定右緣淡出。沒有這支程式導覽列照樣能捲動，只是不會自動捲到目前頁。 */
(function () {
  var wrap = document.querySelector('.top-navwrap'), nav = wrap && wrap.querySelector('.top-nav');
  if (!nav) return;
  wrap.classList.add('nav-js');
  var here = location.pathname.split('/').pop() || 'index.html', cur = null;
  nav.querySelectorAll('a.top-conv').forEach(function (a) {
    if ((a.getAttribute('href') || '').split('#')[0].split('?')[0].split('/').pop() === here) { a.setAttribute('aria-current', 'page'); cur = a; }
  });
  function upd() { wrap.setAttribute('data-more', nav.scrollWidth - nav.clientWidth - nav.scrollLeft > 2 ? '1' : '0'); }
  nav.addEventListener('scroll', upd, { passive: true });
  window.addEventListener('resize', upd);
  if (cur && nav.scrollWidth > nav.clientWidth) cur.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'instant' });
  upd();
})();
