// Checkout view data: the form is templates/checkout/form.html (+ parts), rendered with rp.renderTemplate so themes
// can override it (templates/plugins/rp-shop/checkout/...). This file builds plain data only; the template escapes.
// Layouts: "one-page" (/checkout/) and "two-step" (CartFlows-style funnel form). Without JavaScript every step
// shows and the form posts as usual; checkout.js turns the steps into tabs.
const { formatPrice } = require('./settings.js');
const { COUNTRIES } = require('./countries.js');
const { shipCountries } = require('./settings.js');
const { FIELDS } = require('./checkout-validate.js');
const states = require('./states.js');
const { render } = require('./views.js');

const AUTOCOMPLETE = { email: 'email', phone: 'tel', first_name: 'given-name', last_name: 'family-name', address_1: 'address-line1', address_2: 'address-line2', city: 'address-level2', state: 'address-level1', postcode: 'postal-code', country: 'country' };
const TEXT_FIELDS = ['email', 'phone', 'first_name', 'last_name', 'address_1', 'address_2', 'city', 'postcode'];

// One text field for templates/checkout/field.html. note: plain text under the field (email: rpshop_checkout_email_note).
function fieldData(key, value, invalid, note) {
  const f = FIELDS[key];
  return {
    key, id: 'rps-' + key.replace(/_/g, '-'), name: 'rps_' + key, type: key === 'email' ? 'email' : key === 'phone' ? 'tel' : 'text',
    label: f.label, value: String(value || ''), max: f.max, autocomplete: AUTOCOMPLETE[key], required: !!f.required, invalid: !!invalid, note: String(note || ''),
  };
}

// Default location (Shop › Settings › General): the shop country when set to "Shop country", else none.
function selectedCountry(s, value) {
  const codes = shipCountries(s, COUNTRIES);
  const v = String(value || '').toUpperCase();
  if (v && codes.includes(v)) return v;
  return s.default_customer === 'base' && codes.includes(s.default_country) ? s.default_country : '';
}

function countryData(s, value, invalid) {
  const sel = selectedCountry(s, value);
  const codes = shipCountries(s, COUNTRIES).sort((a, b) => COUNTRIES[a].localeCompare(COUNTRIES[b]));
  return { invalid: !!invalid, options: codes.map((c) => ({ code: c, name: COUNTRIES[c], selected: c === sel })) };
}

// State / province: select, text or hidden, by country (lib/states.js). The server drops a state sent with another
// country than the one its list was built for (codes repeat across countries: US AL is not BR AL).
function stateData(country, value, invalid) {
  const r = states.rules(country);
  const cur = r.type === 'select' ? states.normalise(country, value) || '' : '';
  return {
    country, type: r.type, label: r.label, required: !!r.required, invalid: !!invalid, value: r.type === 'text' ? String(value || '') : '',
    options: r.type === 'select' ? r.options.map(([code, name]) => ({ code, name, selected: code === cur })) : [],
  };
}

// Plain data for the browser (quote route): the same field as stateData, without markup.
function stateFieldData(country) {
  const r = states.rules(country);
  return { type: r.type, label: r.label, required: r.required, options: r.type === 'select' ? r.options : [] };
}

// Largest quantity offered: 1 when sold individually, stock when capped, else 10.
const maxQty = (p) => (p.sold_individually ? 1 : p.capped ? Math.max(0, Math.min(10, p.stock)) : 10);

// Product rows. Line price = unit price x quantity (unit price at 0), as CartFlows; checkout.js updates it.
function productData(s, products, qty, badField) {
  const min = products.length === 1 ? 1 : 0;
  return products.map((p) => {
    const cur = qty[p.id] === undefined ? min : qty[p.id];
    const times = cur > 0 ? cur : 1;
    return {
      id: Number(p.id), title: p.title, in_stock: !!p.in_stock, min, max: Math.max(Math.max(maxQty(p), min), cur), value: cur,
      invalid: badField === 'qty_' + p.id, now: formatPrice(s, p.price * times), was: p.on_sale ? formatPrice(s, p.regular * times) : '',
      unit: formatPrice(s, p.price), unit_was: p.on_sale ? formatPrice(s, p.regular) : '',
    };
  });
}

// Plain data for the order summary: rows [{label, value, cls}] and a note. Used by the page and the quote route
// (the browser builds the table with textContent, never innerHTML).
function summaryData(s, t) {
  // choices null: unknown (another error), the browser keeps its list; [] when no shipping fits (the list hides).
  if (!t || t.error) return { empty: t && t.error ? t.error : 'Choose a product to see the total.', rows: [], note: '', choices: t && t.field === 'rps_country' ? [] : null };
  const rows = t.lines.map((l) => ({ label: l.product.title + ' × ' + l.qty, value: formatPrice(s, s.prices_include_tax ? l.subtotal + l.subtotal_tax : l.subtotal), cls: '' }));
  if (t.coupon) rows.push({ label: 'Coupon: ' + t.coupon.code, value: '-' + formatPrice(s, s.prices_include_tax ? t.discount + t.discount_tax : t.discount), cls: 'rps-discount' });
  rows.push({ label: 'Shipping', value: t.shipping ? (t.shipping.cost > 0 ? formatPrice(s, s.prices_include_tax ? t.shipping.cost + t.shipping.tax : t.shipping.cost) : t.shipping.title) : t.shipping_pending ? 'Shown when you choose your country' : 'Free', cls: '' });
  if (t.tax && !s.prices_include_tax) rows.push({ label: t.tax.label, value: formatPrice(s, t.cart_tax + t.shipping_tax), cls: '' });
  rows.push({ label: 'Total', value: formatPrice(s, t.total), cls: 'rps-total' });
  const note = t.tax && s.prices_include_tax ? 'Includes ' + formatPrice(s, t.cart_tax + t.shipping_tax) + ' ' + t.tax.label : '';
  // Shipping the customer can pick (shown when there are two or more): id "method_id:instance_id", the price as charged.
  const choices = (t.shipping_options || []).map((o) => ({
    id: o.id, title: o.title, price: o.cost + o.tax > 0 ? formatPrice(s, s.prices_include_tax ? o.cost + o.tax : o.cost) : 'Free',
    checked: !!t.shipping && t.shipping.id === o.id,
  }));
  return { empty: '', rows, note, choices };
}

// Line prices for the quote reply: [{id, now, was}] for products with qty > 0 (was = regular x qty when on sale, else '').
function lineData(s, list, qty) {
  return list.filter((p) => (qty[p.id] || 0) > 0).map((p) => ({
    id: Number(p.id),
    now: formatPrice(s, p.price * qty[p.id]),
    was: p.on_sale ? formatPrice(s, p.regular * qty[p.id]) : '',
  }));
}

// Accounts (Shop › Settings › Accounts), from checkout.js accountOptions. null: no account offered here.
function accountData(a, v, bad) {
  if (!a || !a.offer) return null;
  const fields = [];
  if (a.ask_username) fields.push({ id: 'rps-account-username', name: 'rps_account_username', label: 'Username', type: 'text', max: 50, min: 0, autocomplete: 'username', value: String(v.rps_account_username || ''), help: '', invalid: bad('rps_account_username') });
  if (a.ask_password) fields.push({ id: 'rps-account-password', name: 'rps_account_password', label: 'Create a password', type: 'password', max: 200, min: 8, autocomplete: 'new-password', value: '', help: 'At least 8 characters.', invalid: bad('rps_account_password') });
  return { required: !!a.required, checked: !!v.rps_create_account, ask_password: !!a.ask_password, fields };
}

// c: {s, products, qty, totals, gateways, nonce, values, error, field, termsUrl, action, quoteUrl, layout, cartUrl, from,
// emailNote, account}. Returns the template context (plain data).
function context(c) {
  const v = c.values || {};
  const bad = (name) => !!c.error && c.field === name;
  const fields = {};
  for (const k of TEXT_FIELDS) fields[k] = fieldData(k, v['rps_' + k], bad('rps_' + k), k === 'email' ? c.emailNote : '');
  const gws = c.gateways || [];
  // A choice that is no longer offered ticks nothing (the customer chooses again), unless only one method is left.
  const pick = gws.find((g) => g.id === v.payment_method) ? v.payment_method : (!v.payment_method || gws.length === 1 ? (gws[0] || {}).id : '');
  const sum = summaryData(c.s, c.totals);
  const cartLines = c.cartUrl ? Object.keys(c.qty).filter((id) => /^[1-9]\d{0,9}$/.test(id) && c.qty[id] > 0).map((id) => ({ id: Number(id), qty: Number(c.qty[id]) })) : [];
  return {
    layout: c.layout === 'one-page' ? 'one-page' : 'two-step',
    action: c.action, quote_url: c.quoteUrl, nonce: c.nonce, from: c.from === 'checkout' ? 'checkout' : 'embed',
    error: String(c.error || ''),
    login_url: (c.account && c.account.login_url) || '',
    fields,
    account: accountData(c.account, v, bad),
    country: countryData(c.s, v.rps_country, bad('rps_country')),
    state: stateData(selectedCountry(c.s, v.rps_country), v.rps_state, bad('rps_state')),
    cart: c.cartUrl ? { url: c.cartUrl, lines: cartLines } : null,
    products: c.cartUrl ? [] : productData(c.s, c.products, c.qty, c.error ? c.field : ''),
    summary: sum,
    coupon: c.s.coupons ? { value: String(v.coupon_code || ''), invalid: bad('coupon_code') } : null,
    gateways: gws.map((g) => ({ id: g.id, title: g.title, description: g.description || '', icon: g.icon ? { url: g.icon.url, alt: g.icon.alt || '' } : null, checked: g.id === pick })),
    // Refused payment choice: the radios carry aria-invalid, so the two-step form opens the payment step.
    payment_invalid: bad('payment_method'),
    terms_url: c.termsUrl || '',
    terms: { checked: !!v.terms, invalid: bad('terms') },
    total: (sum.rows.find((r) => r.cls === 'rps-total') || {}).value || '',
  };
}

// The checkout form as HTML (wrapper included), from the overridable template.
async function form(rp, c) {
  return render(rp, 'checkout/form.html', context(c));
}

module.exports = { form, context, summaryData, lineData, maxQty, stateFieldData, selectedCountry };
