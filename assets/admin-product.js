// Product editor › Product gallery: Add images (media library) and Remove / move buttons per photo.
// The comma-separated ID field stays the value that is saved; without this script (or rpMedia) it is typed by hand.
(function () {
  'use strict';
  var ID_RE = /^[1-9]\d{0,9}$/;
  var MAX = 50;
  function start() {
    var box = document.querySelector('[data-rps-gallery]');
    if (!box || typeof window.rpMedia === 'undefined' || !window.rpMedia || typeof window.rpMedia.open !== 'function') return;
    var input = box.querySelector('#rps-gallery');
    var list = box.querySelector('.rps-gallery-list');
    if (!input || !list) return;
    var ids = function () { return input.value.split(',').map(function (x) { return x.trim(); }).filter(function (x) { return ID_RE.test(x); }); };
    var button = function (text, label) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'button button-small';
      b.textContent = text;
      b.setAttribute('aria-label', label);
      return b;
    };
    var sync = function () {
      input.value = Array.prototype.map.call(list.children, function (li) { return li.getAttribute('data-rps-gallery-item'); }).filter(function (x) { return ID_RE.test(String(x)); }).join(',');
      add.disabled = list.children.length >= MAX;
    };
    var decorate = function (li, n) {
      if (li.querySelector('button')) return;
      var wrap = document.createElement('span');
      wrap.className = 'rps-gallery-actions';
      var left = button('←', 'Move photo ' + n + ' earlier');
      var remove = button('×', 'Remove photo ' + n);
      left.addEventListener('click', function () { if (li.previousElementSibling) { list.insertBefore(li, li.previousElementSibling); sync(); left.focus(); } });
      remove.addEventListener('click', function () { var next = li.nextElementSibling || li.previousElementSibling; li.remove(); sync(); (next ? next.querySelector('button') : add).focus(); });
      wrap.appendChild(left);
      wrap.appendChild(remove);
      li.appendChild(wrap);
    };
    var add = document.createElement('button');
    add.type = 'button';
    add.className = 'button';
    add.textContent = 'Add gallery images';
    box.insertBefore(add, list.nextSibling);
    Array.prototype.forEach.call(list.children, function (li, i) { decorate(li, i + 1); });
    var busy = false;
    add.addEventListener('click', function () {
      if (busy) return;
      busy = true;
      add.disabled = true;
      Promise.resolve(window.rpMedia.open({ type: 'image', title: 'Add a gallery image', button: 'Add to gallery' })).then(function (m) {
        if (!m || !ID_RE.test(String(m.id)) || ids().indexOf(String(m.id)) !== -1) return;
        var li = document.createElement('li');
        li.setAttribute('data-rps-gallery-item', String(m.id));
        var url = String(m.url || '');
        if (/^(https?:\/\/|\/(?![\/\\]))/.test(url)) {
          var img = document.createElement('img');
          img.src = url;
          img.alt = String(m.alt || '');
          img.width = 72;
          img.height = 72;
          li.appendChild(img);
        }
        list.appendChild(li);
        decorate(li, list.children.length);
        sync();
      }).catch(function () { /* dialog closed: nothing changes */ }).then(function () {
        busy = false;
        add.disabled = list.children.length >= MAX;
        add.focus();
      });
    });
  }
  // Product options: a Choose button next to each option's photo ID field.
  function options() {
    if (typeof window.rpMedia === 'undefined' || !window.rpMedia || typeof window.rpMedia.open !== 'function') return;
    Array.prototype.forEach.call(document.querySelectorAll('[data-rps-option-image-choose]'), function (b) {
      var input = document.getElementById(b.getAttribute('aria-controls') || '');
      if (!input) return;
      b.hidden = false;
      b.addEventListener('click', function () {
        if (b.disabled) return;
        b.disabled = true;
        Promise.resolve(window.rpMedia.open({ type: 'image', title: 'Choose the option photo', button: 'Use this photo' })).then(function (m) {
          if (m && ID_RE.test(String(m.id))) input.value = String(m.id);
        }).catch(function () { /* dialog closed */ }).then(function () { b.disabled = false; b.focus(); });
      });
    });
  }
  function boot() { start(); options(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
