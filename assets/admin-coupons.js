// Shop › Coupons › Add / Edit: filter the product rules table and keep the "Only these / Never" counts current.
// Text only (textContent); works without it (the table is plain form fields).
(function () {
  'use strict';
  var box = document.querySelector('.rps-prod-box');
  if (!box) return;
  var rows = Array.prototype.slice.call(box.querySelectorAll('[data-rps-prod]'));
  var count = document.querySelector('[data-rps-prod-count]');
  var none = box.querySelector('[data-rps-prod-none]');
  var find = document.querySelector('.rps-prod-find');
  var filter = document.getElementById('rps-prod-filter');

  function counts() {
    if (!count) return;
    var only = 0;
    var never = 0;
    rows.forEach(function (r) {
      var s = r.querySelector('select');
      if (!s) return;
      if (s.value === 'in') only += 1;
      else if (s.value === 'out') never += 1;
    });
    count.textContent = 'Only these: ' + only + '. Never: ' + never + '.';
  }

  box.addEventListener('change', function (e) {
    if (e.target && e.target.tagName === 'SELECT') counts();
  });

  // The filter only helps with longer lists.
  if (find && filter && rows.length > 8) {
    find.hidden = false;
    filter.addEventListener('input', function () {
      var q = String(filter.value || '').trim().toLowerCase();
      var shown = 0;
      rows.forEach(function (r) {
        var label = r.querySelector('label');
        var hit = !q || (label && String(label.textContent || '').toLowerCase().indexOf(q) !== -1);
        r.hidden = !hit;
        if (hit) shown += 1;
      });
      if (none) none.hidden = shown > 0;
    });
    // Enter in the filter must not submit the coupon form.
    filter.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') e.preventDefault();
    });
  }
})();
