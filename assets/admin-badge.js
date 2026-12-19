// Shop menu and its Orders item: a count bubble for orders to process (lib/admin-badge.js). DOM text only.
// The number is the one the server printed in rpShopBadge; no request is made.
(function () {
  'use strict';
  var cfg = window.rpShopBadge;
  var n = cfg && Number(cfg.count);
  if (!(n > 0)) return;
  var menu = document.getElementById('adminmenu');
  if (!menu) return;
  var links = menu.querySelectorAll('a[href*="page=rp-shop-orders"]');
  for (var i = 0; i < links.length; i++) {
    var a = links[i];
    var href = a.getAttribute('href') || '';
    // Exactly the Orders page (not an add-on page starting the same), never a filtered or single-order link.
    if (!/[?&]page=rp-shop-orders(&|#|$)/.test(href) || /[?&](order|status)=/.test(href)) continue;
    if (a.querySelector('.rps-menu-count')) continue;
    var bubble = document.createElement('span');
    bubble.className = 'awaiting-mod rps-menu-count';
    bubble.setAttribute('aria-hidden', 'true');
    bubble.textContent = n > 999 ? '999+' : String(n);
    // The words for screen readers, once per link.
    var sr = document.createElement('span');
    sr.className = 'screen-reader-text';
    sr.textContent = ', ' + n + ' ' + (cfg.label || 'orders to process');
    a.appendChild(document.createTextNode(' '));
    a.appendChild(bubble);
    a.appendChild(sr);
  }
})();
