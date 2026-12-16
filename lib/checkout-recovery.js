// Contracts for recovery add-ons (rpshop-cart-recovery): action rpshop_checkout_captured (from the quote route),
// filter rpshop_checkout_restore (?rps_restore=<token> on the checkout), filter rpshop_checkout_email_note.
// rp-shop stores nothing here; every value coming back from a listener is checked before use.
const { field, EMAIL_RE, SESSION_RE } = require('./util.js');
const { COUNTRIES } = require('./countries.js');
const { maxQty } = require('./checkout-view.js');

const GROUP = 'rp-shop';
const TOKEN_RE = /^[A-Za-z0-9_-]{20,80}$/;
const COUPON_RE = /^[A-Za-z0-9_-]{1,40}$/;
const PATH_RE = /^\/(?!\/)[A-Za-z0-9\/._~%!$&'()*+,;=:@-]{0,200}$/;
const KEY_RE = /^[A-Za-z0-9_-]{24}$/;
// Names go into emails to the typed address: letters, marks, apostrophe, dot, space, dash only, nothing that
// looks like a web address (the capture route is public; keeps it from carrying someone's link to a stranger).
const NAME_RE = /^[\p{L}][\p{L}\p{M}' .-]{0,59}$/u;
const name = (v) => {
  const s = field(v, 60);
  return NAME_RE.test(s) && !/\.[A-Za-z]{2,}|\bwww\b/i.test(s) ? s : '';
};
const MAX_ITEMS = 20;
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const errText = (e) => String((e && e.message) || e).slice(0, 200);
const str = (v, max) => (typeof v === 'string' ? field(v, max) : '');

function siteOrigin(rp) {
  const url = String((((rp.context() || {}).site || {}).url) || '');
  return (url.match(/^https?:\/\/[^/]+/i) || [''])[0].toLowerCase();
}

// The page the form is on: the Referer's path when it is this site (no query, no fragment), else ''.
function pagePath(rp, req) {
  const h = (req && req.headers) || {};
  const ref = String(h.referer || h.Referer || '');
  const origin = siteOrigin(rp);
  if (!origin || ref.slice(0, origin.length + 1).toLowerCase() !== origin + '/') return '';
  const path = ref.slice(origin.length).split(/[?#]/)[0];
  return PATH_RE.test(path) ? path : '';
}

// items: validated [{product, qty}]; t: totals (may carry an error, e.g. a refused coupon). Never throws and never
// changes the quote reply. Fires only when the values changed since the last fire for this session (30 min).
async function capture(rp, s, p, items, t, country, req) {
  try {
    const session = field(p.rps_session, 64);
    const email = field(p.rps_email, 190).toLowerCase();
    if (!SESSION_RE.test(session) || !EMAIL_RE.test(email) || !items || !items.length) return;
    const subtotal = items.reduce((n, it) => n + it.product.price * it.qty, 0);
    const good = t && !t.error;
    const payload = {
      session,
      email,
      first_name: name(p.rps_first_name),
      last_name: name(p.rps_last_name),
      country,
      items: items.slice(0, MAX_ITEMS).map((it) => ({ product_id: it.product.id, name: String(it.product.title || '').slice(0, 200), qty: it.qty, unit_cents: it.product.price })),
      subtotal_cents: subtotal,
      total_cents: good ? t.total : subtotal,
      currency: s.currency,
      coupon_code: good && t.coupon ? t.coupon.code : '',
      page: p.rps_from === 'checkout' ? 'checkout' : 'embed',
      url: pagePath(rp, req),
    };
    const sum = await rp.hash('sha256', JSON.stringify(payload));
    const key = 'cap:' + session;
    const last = await rp.cache.get(key, GROUP);
    const prev = last && typeof last === 'object' ? last : {};
    if (prev.s === sum) return;
    // A new session or a new address in it: at most 20 an hour per visitor IP (stops mass-capturing strangers' emails).
    if (prev.e !== email) {
      const rl = await rp.rateLimit('rp-shop-capture:' + String((rp.request() || {}).ip || 'unknown'), 20, 3600);
      if (rl && rl.allowed === false) return;
    }
    await rp.cache.set(key, { s: sum, e: email }, { group: GROUP, ttl: 1800 });
    await rp.doAction('rpshop_checkout_captured', payload);
  } catch (e) {
    try { await rp.log('checkout capture listener failed: ' + errText(e), 'warning'); } catch (x) { /* logging must not break the quote */ }
  }
}

// A listener's answer, reduced to what the checkout can use. list: products on sale (load()).
function clean(raw, list) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const byId = new Map(list.map((x) => [x.id, x]));
  const items = [];
  for (const it of Array.isArray(raw.items) ? raw.items.slice(0, MAX_ITEMS) : []) {
    if (!it || typeof it !== 'object') continue;
    const id = Number(it.product_id);
    const q = Number(it.qty);
    if (!Number.isInteger(id) || !Number.isInteger(q) || q < 1 || q > 99) continue;
    const prod = byId.get(id);
    if (!prod || items.some((x) => x.product_id === id)) continue;
    // Capped as add-to-cart: stock and "sold individually".
    items.push({ product_id: id, qty: Math.max(1, Math.min(maxQty(prod) || 1, q)) });
  }
  const email = str(raw.email, 190).toLowerCase();
  const country = str(raw.country, 2).toUpperCase();
  const coupon = typeof raw.coupon_code === 'string' && COUPON_RE.test(raw.coupon_code) ? raw.coupon_code : '';
  return {
    items,
    email: EMAIL_RE.test(email) ? email : '',
    first_name: str(raw.first_name, 80),
    last_name: str(raw.last_name, 80),
    country: /^[A-Z]{2}$/.test(country) && own(COUNTRIES, country) ? country : '',
    coupon_code: coupon,
  };
}

// One lookup per request and token (two checkout shortcodes on a page share it). Replaced per request.
let memo = { id: '', token: '', value: null };
async function restore(rp, get, list) {
  const token = field(get && get.rps_restore, 80);
  if (!TOKEN_RE.test(token)) return null;
  const rid = String((rp.request() || {}).id || '');
  if (rid && memo.id === rid && memo.token === token) return memo.value;
  let value = null;
  try {
    const ip = String((rp.request() || {}).ip || 'unknown');
    const rl = await rp.rateLimit('rp-shop-restore:' + ip, 30, 600);
    if (!(rl && rl.allowed === false)) value = clean(await rp.applyFilters('rpshop_checkout_restore', null, token), list);
  } catch (e) {
    await rp.log('checkout restore listener failed: ' + errText(e), 'warning');
  }
  memo = { id: rid, token, value };
  return value;
}

// Checkout render: ?rps_restored=<key> (cached restore, 30 min) or ?rps_restore=<token>. A token found is swapped
// for a short-lived key at once (303 to the same path), so the long-lived token leaves the address bar before
// analytics or a pixel can send it on. The form still renders if the redirect is not taken.
// Never throws: any failure (cache, listener, redirect) renders the checkout without the restore.
async function fromLink(rp, get, list) {
  let r = null;
  try {
    const key = field(get && get.rps_restored, 30);
    if (KEY_RE.test(key)) return clean(await rp.cache.get('rst:' + key, GROUP), list);
    r = await restore(rp, get, list);
    if (r) {
      const k = rp.randomToken(18);
      await rp.cache.set('rst:' + k, r, { group: GROUP, ttl: 1800 });
      const path = String((rp.request() || {}).path || '/');
      await rp.redirect((PATH_RE.test(path) ? path : '/checkout/') + '?rps_restored=' + k, 303, { safe: true });
    }
  } catch (e) {
    try { await rp.log('checkout restore failed: ' + errText(e), 'warning'); } catch (x) { /* logging must not break the checkout */ }
  }
  return r;
}

// Restored fields into the form values. Signed-in customers keep their saved values (only empty ones are filled);
// the coupon always comes from the link.
function prefill(values, r, signedIn) {
  const out = { ...values };
  const set = (k, v) => { if (v && (!signedIn || !out[k])) out[k] = v; };
  set('rps_email', r.email);
  set('rps_first_name', r.first_name);
  set('rps_last_name', r.last_name);
  set('rps_country', r.country);
  if (r.coupon_code) out.coupon_code = r.coupon_code;
  return out;
}

// Plain text under the email field ('' = none). Capped at 200 characters; escaped by the view.
async function emailNote(rp) {
  try {
    const v = await rp.applyFilters('rpshop_checkout_email_note', '');
    return typeof v === 'string' ? field(v, 200) : '';
  } catch (e) {
    await rp.log('checkout email note listener failed: ' + errText(e), 'warning');
    return '';
  }
}

module.exports = { capture, restore, fromLink, prefill, emailNote, clean, pagePath, name };
