// Cart mode: the item count next to links to the cart page in the site's header and menus. The count comes from
// the visitor's own cookie (rp_rp-shop__count), never from the page, so cached pages stay the same for everyone.
(function () {
  'use strict';
  var cfg = window.rpsCartBadge;
  if (!cfg || !cfg.url) return;
  // Sandboxed frames (previews) can't read cookies: no badge there.
  var m;
  try { m = document.cookie.match(/(?:^|;\s*)rp_rp-shop__count=(\d{1,5})(?:;|$)/); } catch (e) { return; }
  var n = m ? parseInt(m[1], 10) : 0;
  if (!(n > 0)) return;
  var target;
  try { target = new URL(String(cfg.url), window.location.href).pathname.replace(/\/?$/, '/'); } catch (e) { return; }
  var links = document.querySelectorAll('header a[href], nav a[href], [role="navigation"] a[href]');
  for (var i = 0; i < links.length; i++) {
    var a = links[i];
    var path;
    try {
      var u = new URL(a.getAttribute('href'), window.location.href);
      if (u.origin !== window.location.origin) continue;
      path = u.pathname.replace(/\/?$/, '/');
    } catch (e) { continue; }
    if (path !== target || a.querySelector('.rps-cart-count')) continue;
    var badge = document.createElement('span');
    badge.className = 'rps-cart-count';
    var num = document.createElement('span');
    num.setAttribute('aria-hidden', 'true');
    num.textContent = n > 99 ? '99+' : String(n);
    var label = document.createElement('span');
    label.style.cssText = 'position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap';
    label.textContent = n === 1 ? ' (1 item)' : ' (' + n + ' items)';
    badge.appendChild(num);
    badge.appendChild(label);
    a.appendChild(badge);
  }
})();
