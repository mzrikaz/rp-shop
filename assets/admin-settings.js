// Shop › Settings › Payments › Manage: image fields get Choose / Remove buttons (media library) and a preview.
// Without this script (or without rpMedia) the plain media ID field still works.
(function () {
  'use strict';
  function start() {
    if (typeof window.rpMedia === 'undefined' || !window.rpMedia || typeof window.rpMedia.open !== 'function') return;
    document.querySelectorAll('[data-rps-media]').forEach(function (box) {
      var input = box.querySelector('input[type="number"]');
      var img = box.querySelector('.rps-media-preview');
      var buttons = box.querySelector('.rps-media-buttons');
      var choose = box.querySelector('[data-rps-media-choose]');
      var remove = box.querySelector('[data-rps-media-remove]');
      if (!input || !img || !buttons || !choose || !remove) return;
      buttons.hidden = false;
      input.type = 'hidden';
      // The row label now names the Choose button (the ID field is hidden).
      var label = input.id ? document.querySelector('label[for="' + input.id + '"]') : null;
      if (label && choose.id) {
        label.htmlFor = choose.id;
        // Keep the button's own words in its name (a label would replace them).
        choose.setAttribute('aria-label', 'Choose image: ' + label.textContent.trim());
      }
      var busy = false;
      choose.addEventListener('click', function () {
        if (busy) return;
        busy = true;
        choose.disabled = true;
        Promise.resolve(window.rpMedia.open({ type: 'image', title: 'Choose an image', button: 'Use this image' })).then(function (m) {
          if (!m || !m.id || !/^[1-9]\d{0,9}$/.test(String(m.id))) return;
          input.value = String(m.id);
          var url = String(m.url || '');
          if (/^(https?:\/\/|\/(?![\/\\]))/.test(url)) {
            img.src = url;
            img.hidden = false;
          } else {
            img.hidden = true;
            img.removeAttribute('src');
          }
          remove.hidden = false;
        }).catch(function () { /* dialog closed or failed: the value stays as it was */ }).then(function () {
          busy = false;
          choose.disabled = false;
          choose.focus();
        });
      });
      remove.addEventListener('click', function () {
        input.value = '';
        img.hidden = true;
        img.removeAttribute('src');
        remove.hidden = true;
        choose.focus();
      });
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
