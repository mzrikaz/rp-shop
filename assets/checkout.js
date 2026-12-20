// RP Shop checkout: two steps, quantity buttons, live totals and inline errors. The form works without this file
// (plain POST, both steps open).
(function () {
  // Order-pay page: a gateway form marked data-rps-autosubmit goes to the payment page by itself.
  var pay = document.querySelector('form[data-rps-autosubmit]');
  if (pay && !/[?&]cancelled=1/.test(window.location.search)) {
    pay.submit();
    return;
  }
  var form = document.getElementById('rps-checkout');
  if (!form || !window.fetch) return;
  var summary = document.getElementById('rps-summary');
  var errorBox = document.getElementById('rps-error');
  var button = form.querySelector('.rps-submit');
  var timer = null;
  var seq = 0;
  // Who wrote the error box: a live quote only clears its own coupon message, never a submit error.
  var errorFrom = errorBox && !errorBox.hidden ? 'submit' : '';
  var totalEl = form.querySelector('[data-rps-total]');
  var panels = Array.prototype.slice.call(form.querySelectorAll('[data-rps-panel]'));
  var stepLinks = Array.prototype.slice.call(form.querySelectorAll('[data-rps-goto]'));
  var next = form.querySelector('[data-rps-next]');

  // Steps: one panel at a time once JavaScript runs.
  var current = 0;
  function showStep(n, moveFocus) {
    if (panels.length < 2) return;
    current = n;
    panels.forEach(function (p) { p.hidden = p.getAttribute('data-rps-panel') !== String(n); });
    stepLinks.forEach(function (a) {
      if (a.getAttribute('data-rps-goto') === String(n)) a.setAttribute('aria-current', 'step'); else a.removeAttribute('aria-current');
    });
    if (next) next.hidden = n !== 1;
    if (moveFocus) {
      form.scrollIntoView({ block: 'start' });
      var target = n === 2 ? form.querySelector('#rps-step-2 h3') : form.querySelector('#rps-step-1 input, #rps-step-1 select');
      if (target) target.focus({ preventScroll: true });
    }
  }
  function panelOf(el) {
    var p = el && el.closest ? el.closest('[data-rps-panel]') : null;
    return p ? Number(p.getAttribute('data-rps-panel')) : 0;
  }
  function firstMissing(scope) {
    return Array.prototype.find.call(scope.querySelectorAll('[required]'), function (el) {
      return el.type === 'checkbox' ? !el.checked : !String(el.value || '').trim();
    });
  }
  function missingMessage(bad) {
    if (bad.type === 'checkbox' && bad.name === 'terms') return 'Please accept the terms and conditions.';
    var label = form.querySelector('label[for="' + bad.id + '"]');
    var text = '';
    if (label) {
      var copy = label.cloneNode(true);
      copy.querySelectorAll('.rps-req, .rps-sub-label').forEach(function (x) { x.remove(); });
      text = copy.textContent.trim();
    }
    return (text || 'This field') + ' is required.';
  }
  // aria-describedby keeps its own ids (help text); the error id is added and removed as one token.
  function describe(el, on) {
    var ids = (el.getAttribute('aria-describedby') || '').split(/\s+/).filter(function (x) { return x && x !== 'rps-error'; });
    if (on) ids.push('rps-error');
    if (ids.length) el.setAttribute('aria-describedby', ids.join(' ')); else el.removeAttribute('aria-describedby');
  }
  // "Create an account" ticked: its username/password show and become required (the server checks either way).
  // Without JavaScript they stay visible (optional unless ticked).
  var accountBox = document.getElementById('rps-create-account');
  var accountFields = form.querySelector('[data-rps-account-fields]');
  if (accountBox && accountFields) {
    if (!accountFields.id) accountFields.id = 'rps-account-fields';
    accountBox.setAttribute('aria-controls', accountFields.id);
  }
  function syncAccount() {
    if (!accountBox || !accountFields) return;
    accountFields.hidden = !accountBox.checked;
    accountBox.setAttribute('aria-expanded', accountBox.checked ? 'true' : 'false');
    accountFields.querySelectorAll('input').forEach(function (el) {
      // Unticked: not sent either (a typed password never travels with a guest order).
      el.disabled = !accountBox.checked;
      el.required = accountBox.checked;
      if (accountBox.checked) el.setAttribute('aria-required', 'true'); else el.removeAttribute('aria-required');
    });
  }
  if (accountBox) accountBox.addEventListener('change', syncAccount);
  syncAccount();
  function goToPayment() {
    var first = panels[0];
    var bad = first ? firstMissing(first) : null;
    if (bad) {
      showError(missingMessage(bad), bad.name);
      return;
    }
    if (errorFrom === 'submit') showError('');
    showStep(2, true);
  }
  if (panels.length === 2) {
    var invalidNow = form.querySelector('[aria-invalid="true"]');
    showStep(invalidNow && panelOf(invalidNow) === 2 ? 2 : 1, false);
    if (next) next.addEventListener('click', goToPayment);
    stepLinks.forEach(function (a) {
      a.addEventListener('click', function (e) {
        e.preventDefault();
        if (a.getAttribute('data-rps-goto') === '2') goToPayment(); else showStep(1, true);
      });
    });
  }

  // Quantity: − and + buttons around the number field (shown only with JavaScript).
  form.querySelectorAll('.rps-stepper').forEach(function (st) {
    var field = st.querySelector('input');
    if (!field) return;
    st.querySelectorAll('.rps-step-btn').forEach(function (b) {
      b.hidden = false;
      b.addEventListener('click', function () {
        var v = parseInt(field.value, 10);
        if (!isFinite(v)) v = limits().min;
        v += b.hasAttribute('data-rps-inc') ? 1 : -1;
        field.value = String(Math.max(limits().min, Math.min(limits().max, v)));
        sync();
        // A button that just became disabled would drop keyboard focus: move it to the number field.
        if (b.disabled) field.focus();
        field.dispatchEvent(new Event('change', { bubbles: true }));
      });
    });
    function limits() {
      return { min: field.min === '' ? 0 : Number(field.min), max: field.max === '' ? 99 : Number(field.max) };
    }
    // Buttons off at the limits, so a press always does something.
    function sync() {
      var v = parseInt(field.value, 10);
      var dec = st.querySelector('[data-rps-dec]');
      var inc = st.querySelector('[data-rps-inc]');
      if (dec) dec.disabled = isFinite(v) && v <= limits().min;
      if (inc) inc.disabled = isFinite(v) && v >= limits().max;
    }
    field.addEventListener('input', sync);
    sync();
  });

  // Checkout tab id (rps_session): random, per browser tab (sessionStorage); without storage, per page load.
  // Sent with quotes and the order so a recovery add-on can match an abandoned checkout to its order.
  function tabId() {
    var id = '';
    try { id = window.sessionStorage.getItem('rps_session') || ''; } catch (e) { id = ''; }
    if (/^[A-Za-z0-9_-]{22}$/.test(id)) return id;
    if (!window.crypto || !window.crypto.getRandomValues) return '';
    var b = window.crypto.getRandomValues(new Uint8Array(16));
    var A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    var bits = 0;
    var n = 0;
    id = '';
    for (var i = 0; i < b.length; i++) {
      n = (n << 8) | b[i];
      bits += 8;
      while (bits >= 6) { bits -= 6; id += A[(n >> bits) & 63]; }
      n &= (1 << bits) - 1;
    }
    if (bits) id += A[(n << (6 - bits)) & 63];
    try { window.sessionStorage.setItem('rps_session', id); } catch (e) { /* private mode: this page load only */ }
    return id;
  }
  var sessionField = form.querySelector('[name="rps_session"]');
  if (sessionField) sessionField.value = tabId();

  // Only what the quote needs (never the account password or the nonce).
  // rps_postcode, rps_city (0.31.0): shipping zones and tax rates can depend on them.
  var QUOTE = ['coupon_code', 'rps_country', 'rps_state', 'rps_state_country', 'rps_postcode', 'rps_city', 'rps_email', 'rps_first_name', 'rps_last_name', 'rps_session', 'rps_from', 'rps_shipping_method', 'rps_lines'];
  function values() {
    var out = {};
    var data = new FormData(form);
    data.forEach(function (v, k) { if (typeof v === 'string' && (QUOTE.indexOf(k) !== -1 || /^qty_\d+$/.test(k))) out[k] = v; });
    return out;
  }

  function showError(message, field) {
    form.querySelectorAll('[aria-invalid="true"]').forEach(function (el) { el.removeAttribute('aria-invalid'); describe(el, false); });
    errorFrom = message ? 'submit' : '';
    errorBox.textContent = message || '';
    errorBox.hidden = !message;
    var el = field ? form.querySelector('[name="' + field.replace(/"/g, '') + '"]') : null;
    // Hidden fields (cart quantities on /checkout/) can't take focus: the message box does instead.
    if (el && el.type === 'hidden') el = null;
    // A field inside a hidden box (one shipping choice) can't take focus either.
    if (el && el.closest && el.closest('[hidden]')) el = null;
    // The field may be on the other step: open that step first.
    if (el && panelOf(el)) showStep(panelOf(el), false);
    if (el) {
      el.setAttribute('aria-invalid', 'true');
      describe(el, true);
      el.focus();
    } else if (message) {
      errorBox.setAttribute('tabindex', '-1');
      errorBox.focus();
    }
  }

  // State / province: rebuilt from the quote's state_field when the country changes (dropdown, text or none,
  // as WooCommerce). Built with textContent only. Without JavaScript the server shows the right field after a submit.
  var stateWrap = document.getElementById('rps-state-wrap');
  var countryEl = form.querySelector('[name="rps_country"]');
  var stateCountry = stateWrap ? String(stateWrap.getAttribute('data-country') || '') : '';
  function buildState(f, country) {
    if (!stateWrap || !f || country === stateCountry) return;
    stateCountry = country;
    stateWrap.setAttribute('data-country', country);
    var old = form.querySelector('[name="rps_state"]');
    // Only typed text carries over (a dropdown code means something else in another country: US AL, BR AL).
    var wasText = old && old.tagName === 'INPUT' && old.type === 'text';
    // A searchable state box: its typed or autofilled name (matched by name below, never a code).
    var box = stateWrap.querySelector('.rps-combo-input');
    var keep = wasText ? String(old.value || '') : (box ? String(box.value || '').trim() : '');
    if (old && old.getAttribute('aria-invalid') === 'true' && errorFrom === 'submit') showError('');
    stateWrap.replaceChildren();
    var sc = document.createElement('input');
    sc.type = 'hidden';
    sc.name = 'rps_state_country';
    sc.value = country;
    stateWrap.appendChild(sc);
    if (f.type === 'hidden') {
      var h = document.createElement('input');
      h.type = 'hidden';
      h.name = 'rps_state';
      h.value = '';
      stateWrap.appendChild(h);
      return;
    }
    var p = document.createElement('p');
    p.className = 'rps-field rps-field-state';
    var label = document.createElement('label');
    label.htmlFor = 'rps-state';
    label.textContent = String(f.label || '') + ' ';
    var mark = document.createElement('span');
    if (f.required) {
      mark.className = 'rps-req';
      mark.setAttribute('aria-hidden', 'true');
      mark.textContent = '*';
    } else {
      mark.className = 'rps-sub-label';
      mark.textContent = '(optional)';
    }
    label.appendChild(mark);
    var el;
    if (f.type === 'select') {
      el = document.createElement('select');
      // combobox.js (watching #rps-state-wrap) makes it searchable.
      el.setAttribute('data-rps-search', '');
      var first = document.createElement('option');
      first.value = '';
      first.textContent = 'Select an option…';
      el.appendChild(first);
      (f.options || []).forEach(function (o) {
        var op = document.createElement('option');
        op.value = String(o[0]);
        op.textContent = String(o[1]);
        if (keep && (op.value === keep || op.textContent.toLowerCase() === keep.toLowerCase())) op.selected = true;
        el.appendChild(op);
      });
    } else {
      el = document.createElement('input');
      el.type = 'text';
      el.maxLength = 100;
      if (wasText) el.value = keep;
    }
    el.id = 'rps-state';
    el.name = 'rps_state';
    el.setAttribute('autocomplete', 'address-level1');
    if (f.required) {
      el.required = true;
      el.setAttribute('aria-required', 'true');
    }
    p.appendChild(label);
    p.appendChild(el);
    stateWrap.appendChild(p);
    if (window.rpsCombo) window.rpsCombo.scan(p);
  }

  // Names ride along with the next quote; they never trigger one on their own (keeps the quote limit for real changes).
  var namesSent = null;
  function namesNow() {
    var f = form.querySelector('[name="rps_first_name"]');
    var l = form.querySelector('[name="rps_last_name"]');
    return (f ? String(f.value || '') : '') + '\u0001' + (l ? String(l.value || '') : '');
  }

  var lastShown = '';
  // force: the customer asked (Apply, Enter), so ask again even with the same fields (coupon state may have changed).
  function refresh(force) {
    clearTimeout(timer);
    var mine = ++seq;
    var sent = values();
    var body = JSON.stringify(sent);
    // Same request as the reply on screen (typing then leaving the field): don't spend the rate limit again.
    if (force !== true && body === lastShown) return;
    namesSent = namesNow();
    fetch(form.getAttribute('data-quote'), {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: body
    }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
      if (!j || mine !== seq) return;
      lastShown = body;
      if (j.state_field) buildState(j.state_field, String(sent.rps_country || ''));
      if (!j.summary) return;
      render(j.summary);
      // Other errors (refused coupon, stock) send choices null: the list on screen stays as it is.
      if (Array.isArray(j.summary.choices)) shipChoices(j.summary.choices);
      linePrices(Array.isArray(j.lines) ? j.lines : []);
      var coupon = document.getElementById('rps-coupon-code');
      if (!coupon) return;
      if (j.coupon_error) {
        coupon.setAttribute('aria-invalid', 'true');
        describe(coupon, true);
        errorBox.textContent = j.coupon_error;
        errorBox.hidden = false;
        errorFrom = 'coupon';
      } else {
        coupon.removeAttribute('aria-invalid');
        describe(coupon, false);
        if (errorFrom === 'coupon') {
          errorBox.textContent = '';
          errorBox.hidden = true;
          errorFrom = '';
        }
      }
    }).catch(function () {});
  }

  // Rebuild the summary from plain data with textContent only.
  function render(d) {
    if (totalEl) {
      var t = (d.rows || []).find(function (r) { return r.cls === 'rps-total'; });
      totalEl.textContent = t ? String(t.value) : '';
    }
    summary.replaceChildren();
    if (d.empty) {
      var p = document.createElement('p');
      p.className = 'rps-summary-empty';
      p.textContent = d.empty;
      summary.appendChild(p);
      return;
    }
    var table = document.createElement('table');
    table.className = 'rps-summary-table';
    var body = document.createElement('tbody');
    (d.rows || []).forEach(function (r) {
      var tr = document.createElement('tr');
      if (r.cls) tr.className = String(r.cls);
      var th = document.createElement('th');
      th.scope = 'row';
      th.textContent = r.label;
      var td = document.createElement('td');
      td.textContent = r.value;
      tr.appendChild(th);
      tr.appendChild(td);
      body.appendChild(tr);
    });
    table.appendChild(body);
    summary.appendChild(table);
    if (d.note) {
      var note = document.createElement('p');
      note.className = 'rps-tax-note';
      note.textContent = d.note;
      summary.appendChild(note);
    }
  }

  // Shipping choice (two or more methods fit): same ids in the same order are updated in place (focus stays),
  // else the list is rebuilt with textContent only. One or none: the fieldset hides (the summary shows shipping).
  var shipBox = document.getElementById('rps-shipping-choice');
  var shipList = shipBox ? shipBox.querySelector('[data-rps-shipping-list]') : null;
  function shipChoices(list) {
    if (!shipBox || !shipList) return;
    list = Array.isArray(list) ? list : [];
    var labels = shipList.querySelectorAll('label');
    var same = labels.length === list.length && list.every(function (c, i) {
      var r = labels[i].querySelector('input');
      return r && r.value === String(c.id);
    });
    if (same) {
      list.forEach(function (c, i) {
        var l = labels[i];
        l.querySelector('input').checked = !!c.checked;
        var t = l.querySelector('span');
        var p = l.querySelector('strong');
        if (t && t.textContent !== String(c.title)) t.textContent = String(c.title);
        if (p && p.textContent !== String(c.price)) p.textContent = String(c.price);
      });
    } else {
      var hadFocus = shipList.contains(document.activeElement);
      shipList.replaceChildren();
      list.forEach(function (c) {
        var l = document.createElement('label');
        l.className = 'rps-ship-option';
        var r = document.createElement('input');
        r.type = 'radio';
        r.name = 'rps_shipping_method';
        r.value = String(c.id);
        r.checked = !!c.checked;
        var t = document.createElement('span');
        t.textContent = String(c.title);
        var p = document.createElement('strong');
        p.textContent = String(c.price);
        l.appendChild(r);
        l.appendChild(document.createTextNode(' '));
        l.appendChild(t);
        l.appendChild(document.createTextNode(' '));
        l.appendChild(p);
        shipList.appendChild(l);
      });
      // The focused radio was replaced: focus the chosen one so keyboard users stay in the list.
      var now = hadFocus ? shipList.querySelector('input:checked') || shipList.querySelector('input') : null;
      if (now && list.length > 1) now.focus();
      // No list left to focus: the error box when shown, else the order heading (the summary is aria-live).
      else if (hadFocus) {
        var tgt = errorBox && !errorBox.hidden ? errorBox : document.querySelector('.rps-summary h3');
        if (tgt) { if (tgt === errorBox) tgt.setAttribute('tabindex', '-1'); tgt.focus(); }
      }
    }
    shipBox.hidden = list.length < 2;
  }

  // Step 1 line prices (unit price x quantity) from the quote; rows not in the quote show the unit price.
  function linePrices(lines) {
    var byId = {};
    lines.forEach(function (l) { if (l && l.id) byId[String(l.id)] = l; });
    form.querySelectorAll('[data-rps-line]').forEach(function (el) {
      var l = byId[el.getAttribute('data-rps-line')];
      var now = l ? String(l.now || '') : String(el.getAttribute('data-rps-unit') || '');
      var was = l ? String(l.was || '') : String(el.getAttribute('data-rps-unit-was') || '');
      if (!now) return;
      // Unchanged rows are left alone so screen readers only hear the price that changed.
      if (el.textContent === (was ? 'Was ' + was + ' Now ' + now : now)) return;
      el.replaceChildren();
      if (was) {
        el.appendChild(part('del', 'Was', was));
        el.appendChild(document.createTextNode(' '));
        el.appendChild(part('ins', 'Now', now));
      } else {
        el.textContent = now;
      }
    });
  }

  // <del>/<ins> with a hidden "Was"/"Now" for screen readers (same markup as the server).
  function part(tag, label, text) {
    var node = document.createElement(tag);
    var hid = document.createElement('span');
    hid.className = 'rps-visually-hidden';
    hid.textContent = label + ' ';
    node.appendChild(hid);
    node.appendChild(document.createTextNode(text));
    return node;
  }

  function later() {
    // A newer change is pending: replies to older quotes are stale.
    seq++;
    clearTimeout(timer);
    timer = setTimeout(refresh, 300);
  }

  form.addEventListener('change', function (e) {
    var n = e.target && e.target.name ? e.target.name : '';
    if (n.indexOf('qty_') === 0 || n === 'coupon_code' || n === 'rps_country' || n === 'rps_state' || n === 'rps_postcode' || n === 'rps_city' || n === 'rps_email' || n === 'rps_shipping_method') later();
  });
  // Typing a quantity updates the price without leaving the field.
  form.addEventListener('input', function (e) {
    var n = e.target && e.target.name ? e.target.name : '';
    if (n.indexOf('qty_') === 0 && e.target.value !== '') later();
  });

  // Leaving the email field sends names typed since the last quote (debounced with a change on the same field).
  var emailBlur = form.querySelector('[name="rps_email"]');
  if (emailBlur) {
    emailBlur.addEventListener('blur', function () {
      if (namesSent !== null && namesNow() !== namesSent && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(emailBlur.value || '')) later();
    });
  }

  // Coupon: an Apply button (hidden without JavaScript) and Enter in the field refresh the totals, never place the order.
  var apply = form.querySelector('.rps-coupon-apply');
  if (apply) {
    apply.hidden = false;
    apply.addEventListener('click', function () { refresh(true); });
  }
  var couponField = document.getElementById('rps-coupon-code');
  if (couponField) {
    couponField.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        refresh(true);
      }
    });
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    // Enter in a step 1 field means "next", never "place the order" before the customer sees payment and total.
    if (current === 1) {
      goToPayment();
      return;
    }
    var bad = firstMissing(form);
    if (bad) {
      showError(missingMessage(bad), bad.name);
      return;
    }
    button.disabled = true;
    form.setAttribute('aria-busy', 'true');
    showError('');
    send(false);
  });

  // retried: already sent once with a fresh security code (a cached page's code had expired): never loop.
  function send(retried) {
    fetch(form.action, { method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(new FormData(form)).toString() })
      .then(function (r) { return r.json().catch(function () { return {}; }); })
      .then(function (j) {
        if (j && j.redirect) { window.location.assign(j.redirect); return; }
        var nonceEl = form.querySelector('[name="_wpnonce"]');
        if (j && j.expired === true && nonceEl && typeof j.nonce === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(j.nonce)) {
          // Keep the fresh code even after the one retry, so the customer's next try uses it.
          nonceEl.value = j.nonce;
          if (!retried) {
            send(true);
            return;
          }
        }
        // This page's payment choices or terms checkbox are out of date (changed while the tab was open): send the
        // form the plain way, so the server comes back with the entries kept, the current choices and its message.
        var staleGateway = j && j.field === 'payment_method' && form.querySelector('[name="payment_method"]:checked');
        var missingTerms = j && j.field === 'terms' && !form.querySelector('[name="terms"]');
        if (staleGateway || missingTerms) {
          HTMLFormElement.prototype.submit.call(form);
          return;
        }
        // State refused: rebuild the field for the chosen country first (the live list may be stale).
        if (j && j.state_field && countryEl) { stateCountry = null; buildState(j.state_field, countryEl.value); }
        showError((j && j.error) || 'We could not place your order. Please try again.', j && j.field);
        // Shipping changed (or none fits): fetch the current choices and totals.
        if (j && (j.field === 'rps_shipping_method' || j.field === 'rps_country')) refresh(true);
        button.disabled = false;
        form.removeAttribute('aria-busy');
      })
      .catch(function () {
        showError('The connection failed. Please check your internet and try again.');
        button.disabled = false;
        form.removeAttribute('aria-busy');
      });
  }

  // The browser restored another country (back button, form restore), a restore link filled a coupon, or the email
  // is already filled (signed in, restore link): one quote now (state field, coupon message, recovery capture).
  var emailEl = form.querySelector('[name="rps_email"]');
  var emailFilled = !!(emailEl && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(emailEl.value || ''));
  if ((countryEl && stateWrap && countryEl.value !== stateCountry) || (couponField && couponField.value) || emailFilled) refresh();
})();
