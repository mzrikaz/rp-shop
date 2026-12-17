// RP Shop: searchable dropdowns. Each select[data-rps-search] gets a type-to-filter box (ARIA 1.2 combobox with a
// listbox). The select stays in the form, visually hidden, with its name, value and required state; every choice
// sets it and fires input + change, so checkout.js and the server see no difference. Without JavaScript: the select.
(function () {
  'use strict';
  var seq = 0;
  // Every observer, so a replaced select's observer and all of them on page exit are disconnected.
  var watchers = [];
  function prune() {
    watchers = watchers.filter(function (w) {
      if (w.node.isConnected) return true;
      w.obs.disconnect();
      return false;
    });
  }

  // Combining accents (U+0300 to U+036F), built from char codes so the file stays plain ASCII.
  var MARKS = new RegExp('[' + String.fromCharCode(0x300) + '-' + String.fromCharCode(0x36f) + ']', 'g');
  function fold(s) {
    s = String(s || '').toLowerCase();
    return s.normalize ? s.normalize('NFD').replace(MARKS, '') : s;
  }
  // The text box takes the select's autofill token; a country box holds a name, not a code.
  function autofillToken(sel) {
    var t = String(sel.getAttribute('autocomplete') || '').trim();
    return /(^|\s)country$/.test(t) ? t.replace(/country$/, 'country-name') : (t || 'off');
  }

  function enhance(sel) {
    if (sel.hasAttribute('data-rps-combo') || sel.multiple || !sel.id || !sel.parentNode) return;
    // Options are read once: a select whose options change later keeps the list it had.
    var items = [];
    var placeholder = '';
    Array.prototype.forEach.call(sel.options, function (o) {
      if (o.value === '') { if (!placeholder) placeholder = o.text; return; }
      if (!o.text.trim()) return;
      items.push({ value: o.value, text: o.text, key: fold(o.text), code: fold(o.value) });
    });
    if (!items.length) return;
    sel.setAttribute('data-rps-combo', '');
    var n = ++seq;
    var listId = 'rps-combo-list-' + n;
    var label = sel.labels && sel.labels[0];
    if (label && !label.id) label.id = 'rps-combo-label-' + n;

    var wrap = document.createElement('div');
    wrap.className = 'rps-combo';
    var input = document.createElement('input');
    input.type = 'text';
    input.id = 'rps-combo-' + n;
    input.className = 'rps-combo-input';
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-expanded', 'false');
    input.setAttribute('aria-controls', listId);
    input.setAttribute('autocomplete', autofillToken(sel));
    input.setAttribute('autocapitalize', 'none');
    input.spellcheck = false;
    if (placeholder) input.placeholder = placeholder;
    if (label) input.setAttribute('aria-labelledby', label.id);
    var list = document.createElement('ul');
    list.id = listId;
    list.className = 'rps-combo-list';
    list.setAttribute('role', 'listbox');
    if (label) list.setAttribute('aria-labelledby', label.id);
    list.hidden = true;
    var none = document.createElement('p');
    none.className = 'rps-combo-none';
    none.textContent = 'No matches';
    none.hidden = true;
    var status = document.createElement('span');
    status.className = 'rps-combo-status';
    status.setAttribute('role', 'status');

    sel.parentNode.insertBefore(wrap, sel);
    wrap.appendChild(sel);
    wrap.appendChild(input);
    wrap.appendChild(list);
    wrap.appendChild(none);
    wrap.appendChild(status);
    sel.classList.add('rps-combo-native');
    sel.tabIndex = -1;
    sel.setAttribute('aria-hidden', 'true');

    var shown = [];
    var active = -1;
    var announceTimer = null;

    function currentText() {
      var o = sel.options[sel.selectedIndex];
      return o && o.value !== '' ? o.text : '';
    }
    function isOpen() { return input.getAttribute('aria-expanded') === 'true' || !none.hidden; }
    function mirror() {
      input.disabled = sel.disabled;
      ['aria-invalid', 'aria-describedby', 'aria-required'].forEach(function (a) {
        if (sel.hasAttribute(a)) input.setAttribute(a, sel.getAttribute(a)); else input.removeAttribute(a);
      });
    }
    function matches(q) {
      if (!q) return items;
      var first = [];
      var rest = [];
      items.forEach(function (it) {
        var at = it.key.indexOf(q);
        if (at === 0 || it.code === q) first.push(it);
        else if (at > 0) rest.push(it);
      });
      return first.concat(rest);
    }
    function setActive(i) {
      var old = active >= 0 ? list.children[active] : null;
      if (old) old.setAttribute('aria-selected', 'false');
      active = i;
      var li = i >= 0 ? list.children[i] : null;
      if (!li) { active = -1; input.removeAttribute('aria-activedescendant'); return; }
      li.setAttribute('aria-selected', 'true');
      input.setAttribute('aria-activedescendant', li.id);
      // Scroll the list only (scrollIntoView would move the page too).
      if (li.offsetTop < list.scrollTop) list.scrollTop = li.offsetTop;
      else if (li.offsetTop + li.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = li.offsetTop + li.offsetHeight - list.clientHeight;
    }
    function announce() {
      clearTimeout(announceTimer);
      announceTimer = setTimeout(function () {
        status.textContent = shown.length ? shown.length + (shown.length === 1 ? ' result' : ' results') : 'No matches';
      }, 400);
    }
    function open(q, pickFirst) {
      shown = matches(fold(q).trim());
      var frag = document.createDocumentFragment();
      var cur = -1;
      shown.forEach(function (it, i) {
        var li = document.createElement('li');
        li.id = listId + '-' + i;
        li.className = 'rps-combo-option';
        li.setAttribute('role', 'option');
        li.setAttribute('aria-selected', 'false');
        li.textContent = it.text;
        if (it.value === sel.value) { li.classList.add('is-current'); cur = i; }
        frag.appendChild(li);
      });
      list.replaceChildren(frag);
      active = -1;
      list.hidden = !shown.length;
      none.hidden = !!shown.length;
      input.setAttribute('aria-expanded', shown.length ? 'true' : 'false');
      wrap.classList.add('is-open');
      list.scrollTop = 0;
      setActive(pickFirst ? 0 : cur);
      announce();
    }
    function close() {
      clearTimeout(announceTimer);
      list.hidden = true;
      none.hidden = true;
      list.replaceChildren();
      shown = [];
      active = -1;
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
      wrap.classList.remove('is-open');
    }
    function choose(it) {
      var v = it ? it.value : '';
      input.value = it ? it.text : '';
      input.setCustomValidity('');
      close();
      if (sel.value === v) return;
      sel.value = v;
      sel.dispatchEvent(new Event('input', { bubbles: true }));
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    }
    // Typed or autofilled text: an exact name, a single match, or a code no name starts with ("lk", not "in")
    // is chosen; anything else goes back to the current choice.
    function find(test) {
      var hit = null;
      items.some(function (it) { if (test(it)) { hit = it; return true; } return false; });
      return hit;
    }
    // auto: autofill (box not focused): a code wins at once ("CA" is California, not a typed start of it).
    function bare(key) { return key.replace(/\s*\([^)]*\)$/, ''); }
    function commit(auto) {
      var q = fold(input.value).trim();
      if (!q) { choose(null); return; }
      var found = matches(q);
      var pick = find(function (it) { return it.key === q; }) || find(function (it) { return bare(it.key) === q; });
      if (!pick && auto) pick = find(function (it) { return it.code === q; });
      if (!pick && found.length === 1) pick = found[0];
      if (!pick && !find(function (it) { return it.key.indexOf(q) === 0; })) pick = find(function (it) { return it.code === q; });
      if (pick) { choose(pick); return; }
      input.value = currentText();
      close();
    }

    input.value = currentText();
    mirror();

    input.addEventListener('focus', function () { input.select(); });
    input.addEventListener('click', function () { if (!isOpen()) open('', false); });
    // Browser autofill fills the box while focus is elsewhere: choose at once, no list.
    input.addEventListener('input', function () {
      input.setCustomValidity('');
      if (document.activeElement !== input) { commit(true); return; }
      open(input.value, true);
    });
    input.addEventListener('change', function () {
      if (document.activeElement !== input) commit(true); else if (!isOpen()) commit();
    });
    input.addEventListener('blur', function () { if (isOpen() || fold(input.value).trim() !== fold(currentText())) commit(); });
    input.addEventListener('keydown', function (e) {
      if (e.isComposing || e.keyCode === 229) return;
      var k = e.key;
      if (k === 'ArrowDown' || k === 'ArrowUp' || k === 'PageDown' || k === 'PageUp') {
        e.preventDefault();
        if (!isOpen() || !shown.length) {
          if (!isOpen()) open(e.altKey ? '' : (input.value === currentText() ? '' : input.value), false);
          if (active < 0 && shown.length && !e.altKey) setActive(k === 'ArrowUp' || k === 'PageUp' ? shown.length - 1 : 0);
          return;
        }
        if (e.altKey && k === 'ArrowUp') { if (active >= 0) choose(shown[active]); return; }
        var step = k === 'PageDown' ? 10 : k === 'PageUp' ? -10 : k === 'ArrowDown' ? 1 : -1;
        var i = active < 0 ? (step > 0 ? 0 : shown.length - 1) : active + step;
        setActive(Math.max(0, Math.min(shown.length - 1, i)));
      } else if (k === 'Enter') {
        if (!isOpen()) return;
        e.preventDefault();
        if (active >= 0) choose(shown[active]); else commit();
      } else if (k === 'Escape') {
        if (!isOpen()) return;
        e.preventDefault();
        input.value = currentText();
        close();
        input.select();
      } else if (k === 'Tab') {
        if (isOpen() && active >= 0) choose(shown[active]);
      }
    });
    // Options: chosen on click; mousedown keeps focus in the box (no blur before the click).
    list.addEventListener('mousedown', function (e) { e.preventDefault(); });
    list.addEventListener('click', function (e) {
      var li = e.target && e.target.closest ? e.target.closest('[role="option"]') : null;
      if (!li) return;
      var i = Array.prototype.indexOf.call(list.children, li);
      if (i >= 0 && shown[i]) choose(shown[i]);
      input.focus();
    });

    // Code that focuses or changes the select (checkout errors, autofill) reaches the box.
    sel.addEventListener('focus', function () { input.focus(); });
    sel.addEventListener('change', function () {
      if (sel.validity.valid) input.setCustomValidity('');
      if (document.activeElement !== input) input.value = currentText();
    });
    // The browser's required check: show its message on the visible box, not the hidden select.
    sel.addEventListener('invalid', function (e) {
      e.preventDefault();
      var f = sel.form;
      if (f && f.querySelector(':invalid') !== sel) return;
      input.setCustomValidity(sel.validationMessage || 'Please select an item in the list.');
      input.reportValidity();
    });
    if (window.MutationObserver) {
      var attrObs = new MutationObserver(mirror);
      attrObs.observe(sel, { attributes: true, attributeFilter: ['disabled', 'aria-invalid', 'aria-describedby', 'aria-required'] });
      watchers.push({ node: sel, obs: attrObs });
    }
    // Focused before it was enhanced (checkout error on a rebuilt state field): keep focus visible.
    if (document.activeElement === sel) input.focus();
  }

  function scan(root) {
    if (!root || !root.querySelectorAll) return;
    if (root.matches && root.matches('select[data-rps-search]')) enhance(root);
    Array.prototype.forEach.call(root.querySelectorAll('select[data-rps-search]'), enhance);
  }
  scan(document);
  // checkout.js calls this right after rebuilding the state field (before it may focus it); the observer below
  // covers other code that replaces it.
  window.rpsCombo = { scan: scan };
  if (window.MutationObserver) {
    Array.prototype.forEach.call(document.querySelectorAll('.rps-state-wrap'), function (w) {
      var wrapObs = new MutationObserver(function (records) {
        prune();
        records.forEach(function (r) { Array.prototype.forEach.call(r.addedNodes, scan); });
      });
      wrapObs.observe(w, { childList: true });
      watchers.push({ node: w, obs: wrapObs });
    });
    window.addEventListener('pagehide', function (e) {
      if (e.persisted) return;
      watchers.forEach(function (w) { w.obs.disconnect(); });
      watchers = [];
    });
  }
})();
