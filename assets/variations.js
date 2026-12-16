// Product page with options (templates/parts/product-options.html): the dropdowns pick an option and this
// updates the price, main photo, stock line, SKU, quantity list and the hidden variation_id. Values whose
// options are all sold out come disabled from the server; values sold out only with the other choices get
// " (Out of stock)" here but stay selectable, so a shopper is never stuck. Without JavaScript the server picks.
(function () {
  'use strict';
  var form = document.querySelector('[data-rps-options]');
  var raw = document.getElementById('rps-options-data');
  if (!form || !raw) return;
  var data;
  try { data = JSON.parse(raw.textContent || '{}'); } catch (e) { return; }
  var list = data && Array.isArray(data.variations) ? data.variations : [];
  if (!list.length) return;
  var selects = Array.prototype.slice.call(form.querySelectorAll('select[data-rps-attr]'));
  var idField = form.querySelector('[data-rps-variation-id]');
  var qty = form.querySelector('[data-rps-qty]');
  var buy = form.querySelector('[data-rps-buy]');
  var status = form.querySelector('[data-rps-option-status]');
  var skuLine = form.querySelector('[data-rps-option-sku]');
  var priceEl = document.querySelector('[data-rps-price]');
  var img = document.querySelector('[data-rps-main-image]');
  var text = function (k) { return status ? status.getAttribute('data-text-' + k) || '' : ''; };
  var low = function (v) { return String(v || '').toLowerCase(); };
  var fromText = priceEl ? priceEl.getAttribute('data-rps-from') || '' : '';
  var firstImg = img ? { src: img.getAttribute('src'), srcset: img.getAttribute('srcset'), alt: img.getAttribute('alt'), width: img.getAttribute('width'), height: img.getAttribute('height') } : null;

  function chosen() {
    var out = {};
    selects.forEach(function (s) { out[s.getAttribute('data-rps-attr')] = s.value; });
    return out;
  }
  // An option fits when each of its choices is "any" ('') or equals the chosen value; skip lets one key be ignored.
  function fits(v, c, skip) {
    for (var k in c) {
      if (!Object.prototype.hasOwnProperty.call(c, k) || k === skip || !c[k]) continue;
      var own = v.choices ? v.choices[k] : undefined;
      if (own && low(own) !== low(c[k])) return false;
    }
    return true;
  }
  // Same rule as the server (lib/variations.js resolve): every choice made, exact matches beat "any".
  function resolve(c) {
    for (var k in c) if (Object.prototype.hasOwnProperty.call(c, k) && !c[k]) return null;
    var best = null; var bestScore = -1;
    list.forEach(function (v) {
      if (!fits(v, c)) return;
      var score = 0;
      for (var k in c) if (v.choices && v.choices[k]) score++;
      if (score > bestScore) { best = v; bestScore = score; }
    });
    return best;
  }
  function hidden(word) {
    var s = document.createElement('span');
    s.className = 'rps-visually-hidden';
    s.textContent = word + ' ';
    return s;
  }
  function showPrice(v) {
    if (!priceEl) return;
    while (priceEl.firstChild) priceEl.removeChild(priceEl.firstChild);
    if (!v) { priceEl.appendChild(document.createTextNode(fromText)); return; }
    if (v.regular) {
      var del = document.createElement('del'); del.appendChild(hidden(text('was'))); del.appendChild(document.createTextNode(v.regular));
      var ins = document.createElement('ins'); ins.appendChild(hidden(text('now'))); ins.appendChild(document.createTextNode(v.price));
      priceEl.appendChild(del); priceEl.appendChild(document.createTextNode(' ')); priceEl.appendChild(ins);
    } else priceEl.appendChild(document.createTextNode(v.price));
  }
  function setAttr(el, name, value) { if (value) el.setAttribute(name, value); else el.removeAttribute(name); }
  function showImage(v) {
    if (!img || !firstImg) return;
    var i = v && v.image && /^https?:\/\//i.test(v.image.url) ? v.image : null;
    var src = i ? { src: i.url, srcset: i.srcset, alt: i.alt, width: String(i.width || ''), height: String(i.height || '') } : firstImg;
    if (img.getAttribute('src') === src.src) return;
    if (src.srcset && !img.getAttribute('sizes')) img.setAttribute('sizes', '(min-width: 768px) 50vw, 100vw');
    setAttr(img, 'srcset', src.srcset);
    img.setAttribute('src', src.src || '');
    img.setAttribute('alt', src.alt || '');
    setAttr(img, 'width', src.width);
    setAttr(img, 'height', src.height);
  }
  function showQty(max) {
    if (!qty) return;
    var keep = Number(qty.value) || 1;
    max = Math.max(1, Math.min(Number(max) || 1, 100));
    if (qty.options.length === max) return;
    while (qty.firstChild) qty.removeChild(qty.firstChild);
    for (var i = 1; i <= max; i++) {
      var o = document.createElement('option');
      o.value = String(i); o.textContent = String(i);
      if (i === Math.min(keep, max)) o.selected = true;
      qty.appendChild(o);
    }
  }
  // Mark values sold out with the other current choices; the server-disabled ones stay disabled.
  function markValues(c) {
    selects.forEach(function (s) {
      var key = s.getAttribute('data-rps-attr');
      Array.prototype.forEach.call(s.options, function (o) {
        if (!o.value || o.disabled) return;
        var label = o.getAttribute('data-rps-label') || o.value;
        var any = list.some(function (v) {
          var own = v.choices ? v.choices[key] : '';
          return v.in_stock && (!own || low(own) === low(o.value)) && fits(v, c, key);
        });
        o.textContent = any ? label : label + ' (' + text('out') + ')';
      });
    });
  }
  function update() {
    var c = chosen();
    var v = resolve(c);
    markValues(c);
    var done = selects.every(function (s) { return !!s.value; });
    if (idField) idField.value = v && v.in_stock ? String(v.id) : '';
    showPrice(v);
    showImage(v);
    if (v) showQty(v.max_qty);
    if (buy) buy.disabled = !(v && v.in_stock);
    if (skuLine) {
      var span = skuLine.querySelector('span');
      if (span) span.textContent = v && v.sku ? v.sku : '';
      skuLine.hidden = !(v && v.sku);
    }
    if (status) {
      // The live region: price and stock together (the price line itself is not announced).
      status.textContent = !done ? text('choose') : !v ? text('none') : v.price + ', ' + (v.in_stock ? text('in') : text('out'));
      status.classList.toggle('rps-stock-out', !!(done && (!v || !v.in_stock)));
    }
  }
  selects.forEach(function (s) { s.addEventListener('change', update); });
  update();
})();
