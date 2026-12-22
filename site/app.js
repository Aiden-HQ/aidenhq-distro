(function () {
  'use strict';
  var root = document.documentElement;
  var themeBtn = document.querySelector('.theme-btn');
  if (themeBtn) themeBtn.addEventListener('click', function () {
    var dark = root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
    root.dataset.theme = dark ? 'light' : 'dark';
    try { localStorage.setItem('ahq-theme', root.dataset.theme); } catch (e) {}
  });
  var menu = document.querySelector('.menu');
  if (menu) {
    document.addEventListener('click', function (e) { if (!menu.contains(e.target) || e.target.closest('a')) menu.open = false; });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && menu.open) { menu.open = false; menu.querySelector('summary').focus(); } });
  }
  var here = location.pathname.replace(/index\.html$/, '');
  document.querySelectorAll('.links a, .menu a').forEach(function (a) {
    if (a.getAttribute('href') === here) a.setAttribute('aria-current', 'page');
  });
  /* Copy buttons (the cloud guide fills data-copy itself). */
  document.querySelectorAll('.copy').forEach(function (b) {
    b.addEventListener('click', function () {
      var label = b.querySelector('.copy-label');
      var say = function (t) { if (label) { label.textContent = t; setTimeout(function () { label.textContent = 'Copy'; }, 1800); } };
      var pre = b.parentElement.querySelector('pre');
      var select = function () { var r = document.createRange(); r.selectNodeContents(pre); getSelection().removeAllRanges(); getSelection().addRange(r); say('Selected'); };
      if (!navigator.clipboard) { select(); return; }
      navigator.clipboard.writeText(b.getAttribute('data-copy')).then(function () { say('Copied'); }, select);
    });
  });
})();
