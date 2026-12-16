// Product gallery: a thumbnail shows its image in the main slot. Without JavaScript each thumbnail links to the full image.
(function () {
  'use strict';
  var box = document.querySelector('[data-rps-gallery]');
  if (!box) return;
  var main = box.querySelector('.rps-gallery-main');
  if (!main) return;
  box.addEventListener('click', function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a[data-rps-src]') : null;
    if (!a || !box.contains(a)) return;
    // Let modified clicks (new tab, download) open the full image.
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    var srcset = a.getAttribute('data-rps-srcset') || '';
    if (srcset) main.setAttribute('srcset', srcset); else main.removeAttribute('srcset');
    main.setAttribute('src', a.getAttribute('data-rps-src') || '');
    main.setAttribute('alt', a.getAttribute('data-rps-alt') || '');
    var w = a.getAttribute('data-rps-w');
    var h = a.getAttribute('data-rps-h');
    if (w && h) { main.setAttribute('width', w); main.setAttribute('height', h); }
    var links = box.querySelectorAll('a[data-rps-src]');
    for (var i = 0; i < links.length; i++) links[i].removeAttribute('aria-current');
    a.setAttribute('aria-current', 'true');
  });
})();
