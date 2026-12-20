// Checkout: WooCommerce's shortcodes answer (existing Cart/Checkout/My account pages work unchanged),
// [rp_shop_checkout] embeds the form anywhere, POST /rp-shop/checkout places the order, quote route updates totals.
const settings = require('./settings.js');
const products = require('./products.js');
const totals = require('./totals.js');
const orders = require('./orders.js');
const gateways = require('./gateways.js');
const validate = require('./checkout-validate.js');
const view = require('./checkout-view.js');
const orderViews = require('./order-views.js');
const views = require('./views.js');
const thankyou = require('./thankyou.js');
const users = require('./account/users.js');
const verify = require('./account/verify.js');
const recovery = require('./checkout-recovery.js');
const { field, logOnce } = require('./util.js');
const { ADDRESS } = require('./schema.js');
const states = require('./states.js');
const cart = require('./cart.js');
const cartStore = require('./cart-store.js');
const media = require('./media.js');

const NONCE = 'rp-shop-checkout';
const SUBMIT_PATH = '/rp-shop/checkout';
const GROUP = 'rp-shop';
// Shop pages: never page-cached (nonce, per-visitor content). Other pages with the form: per-request flag below.
const NO_CACHE = /^\/(?:checkout|cart|my-account|rp-shop\/review)(?:\/|$)/;
// Assets: shop pages, the home page (the landing page embeds the form) and product pages.
// Where ?q= is a product search: category and tag pages, and any page (the Shop page has its own address).
const CATALOG_SEARCH = /^\/(?:product-(?:category|tag)\/|[^/]+\/?$|$)/;
const ASSET_PATHS = /^\/(?:$|checkout(?:\/|$)|cart(?:\/|$)|my-account(?:\/|$))/;

const home = (rp) => String((((rp.context() || {}).site || {}).url) || '/').replace(/\/?$/, '/');
// thanks: the owner's thank-you page address ('' = built-in order received view under /checkout/).
const urls = (rp, id, key, thanks) => {
  const q = '?key=' + encodeURIComponent(key);
  const received = thanks ? thanks + (thanks.includes('?') ? '&' : '?') + 'rps_order=' + Number(id) + '&key=' + encodeURIComponent(key) : home(rp) + 'checkout/order-received/' + id + '/' + q;
  return { home: home(rp), pay: home(rp) + 'checkout/order-pay/' + id + '/' + q, received, cancel: home(rp) + 'checkout/order-pay/' + id + '/' + q + '&cancelled=1' };
};
let thanksUrl = null;
// Only the key's own characters (wc_order_...): a gateway may append its own ?param to the return address.
const orderKey = (v) => (field(v, 64).match(/^[A-Za-z0-9_]+/) || [''])[0];
const json = (status, data) => ({ status, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });

// The form reads it cached with the page id it was built for, under the 'pages' generation (lib/cache-clear.js and
// settings.forget bump it); 10-min TTL as safety net.
// fresh (placing an order): always read, and the cache is updated, so a form shown after a refusal matches the check.
// Published only, so the value is the same whoever fills the cache.
const TERMS_KEY = 'terms-url';
async function termsUrl(rp, s, fresh) {
  if (!s.pages.terms) return '';
  const key = await require('./cache-gen.js').key(rp, 'pages', TERMS_KEY);
  if (!fresh) {
    try {
      const hit = await rp.cache.get(key, GROUP);
      if (hit && typeof hit === 'object' && hit.id === s.pages.terms) return String(hit.url || '');
    } catch (e) { /* cache unavailable: read it */ }
  }
  const r = await rp.queryPosts({ post_type: 'page', post_status: 'publish', post__in: [s.pages.terms], posts_per_page: 1 }, { content: false });
  const url = ((r.posts || [])[0] || {}).url || '';
  try { await rp.cache.set(key, { id: s.pages.terms, url }, { group: GROUP, ttl: 600 }); } catch (e) { /* next view reads again */ }
  return url;
}

// The form carries a nonce: wherever it is shown, that page must not be cached (flag read by rp_page_cacheable).
const flagKey = (rp) => 'nocache:' + String((rp.request() || {}).id || '');
async function markUncacheable(rp) {
  if ((rp.request() || {}).id) await rp.cache.set(flagKey(rp), 1, { group: GROUP, ttl: 120 });
}

// [rp_shop_order_details] on the owner's thank-you page: ?rps_order=ID&key=KEY (key checked in order-views). No order: nothing.
async function orderDetails(rp) {
  const get = (rp.request() || {}).get || {};
  const raw = field(get.rps_order, 10);
  const id = /^[1-9]\d{0,9}$/.test(raw) ? Number(raw) : 0;
  const key = orderKey(get.key);
  if (!id || !key) return '';
  await markUncacheable(rp);
  const s = await settings.load(rp);
  // Cart mode: the cart step runs inside order-views (one key-checked lookup, rate limited).
  return orderViews.received(rp, s, id, key, urls(rp, id, key, await thanksUrl()), 'thanks', cartStep(rp, s));
}

// Cart mode: the order received page's cart step (cart-paid.js), given the order order-views checked with its key
// (null for a wrong key: the badge is refreshed only). Other modes: none.
function cartStep(rp, s) {
  return s.buy_mode === 'cart' ? (order) => require('./cart-paid.js').afterReceived(rp, order, cart.uid(rp)) : null;
}

const MESSAGES = { busy: 'Too many attempts. Please wait a few minutes and try again.', expired: 'Your session expired. Please try again.', failed: 'We could not place your order. Please try again or contact us.', closed: 'Sorry, this shop cannot take orders yet. Please contact us.' };

// A half-present WooCommerce table set (store-tables.js 'broken'; a fresh install uses RP Shop's own tables): customers
// are told before they fill the form; staff (manage_woocommerce)
// still see the form, under a warning, to set up and style the page. Logged at most once an hour (visitors reload).
// A failed check (database error) counts as closed: never take an order that may not be saved.
async function ordersClosed(rp) {
  let gone;
  try {
    gone = await orders.missingOrderTables(rp);
  } catch (e) {
    await logOnce(rp, 'order-tables-check', 'checkout: order tables could not be checked: ' + String((e && e.message) || e).slice(0, 200));
    return true;
  }
  if (!gone.length) return false;
  await logOnce(rp, 'order-tables-missing', 'checkout: ' + orders.NO_TABLES + ' (' + gone.join(', ') + '); orders are refused until they exist');
  return true;
}

async function renderCheckout(rp) {
  const s = await settings.load(rp);
  const mode = rp.getQueryVar('rp_shop_view');
  const get = (rp.request() || {}).get || {};
  // Page cache: /checkout/ (and order pages under it) never, by path (NO_CACHE). The form embedded elsewhere (the
  // landing page) is the same for every guest, so it may be cached: its guest nonce is shared by all guests, and
  // checkout.js gets a fresh one if a cached copy outlives it (placeOrder 'expired' reply). Personal versions
  // (signed in, a failed submit coming back, a restore link, an error message) are never cached.
  const me = users.current(rp);
  if (me || get.rp_shop_form || get.rps_restore || get.rps_restored || get.rp_shop_error || mode) await markUncacheable(rp);
  if (mode === 'received' || mode === 'pay') {
    const id = Number(rp.getQueryVar('rp_shop_order')) || 0;
    const key = orderKey(get.key);
    const u = urls(rp, id, key, await thanksUrl());
    // Order received in Cart mode: the paid order leaves the cart (if the paid event didn't), the menu badge follows.
    // cartStep below
         // runs inside order-views with the key-checked order (one lookup, rate limited).
    return mode === 'received' ? orderViews.received(rp, s, id, key, u, '', cartStep(rp, s)) : orderViews.pay(rp, s, id, key, u);
  }
  // Returned after a failed no-JavaScript submit: the customer's entries and the exact error (kept 5 minutes).
  let back = null;
  const token = field(get.rp_shop_form, 40);
  if (/^[A-Za-z0-9_-]{16,40}$/.test(token)) {
    back = await rp.cache.get('form:' + token, GROUP);
    if (back) await rp.cache.delete('form:' + token, GROUP);
  }
  // The /checkout/ page itself: one-page layout. Anywhere else (funnel pages): the 2-step form. After a failed
  // submit (always sent back to /checkout/) the form it came from decides.
  const onCheckout = back && back.values ? back.values.rps_from === 'checkout' : /^\/checkout(?:\/|$)/.test(String((rp.request() || {}).path || ''));
  // Cart mode on /checkout/: the cart's products (a ?add-to-cart= link still buys just that product).
  const fromCart = onCheckout && s.buy_mode === 'cart' && !get['add-to-cart'] && !get.rps_restore && !get.rps_restored && (!back || (back.values || {}).rps_cart === '1') ? await cart.forCheckout(rp, s) : null;
  // Only the cart's products are loaded for a cart checkout; the full list for the product-choosing forms.
  const cartIds = fromCart ? Object.keys(fromCart.qty).map(Number) : [];
  const list = fromCart ? (cartIds.length ? await products.load(rp, s.decimals, cartIds) : []) : await products.load(rp, s.decimals);
  if (fromCart && !list.some((p) => fromCart.qty[p.id])) {
    return views.notice(rp, 'Your cart is currently empty.', { url: fromCart.urls.shop, text: 'Return to shop', small: true });
  }
  if (fromCart && !list.some((p) => fromCart.qty[p.id] && p.in_stock)) {
    return views.notice(rp, 'The products in your cart are out of stock.', { url: fromCart.urls.cart, text: 'View cart', small: true });
  }
  if (!list.length) return views.notice(rp, 'There is nothing to buy right now.');
  let staffWarning = '';
  if (await ordersClosed(rp)) {
    await markUncacheable(rp);
    if (!(me && (await rp.currentUserCan('manage_woocommerce')))) return views.notice(rp, MESSAGES.closed, null, 'error');
    staffWarning = await views.notice(rp, 'Only staff see this form: customers are told the shop cannot take orders, because some WooCommerce tables are missing (see Shop › Orders).', null, 'error');
  }
  const a = s.accounts;
  // Guest checkout off and no sign-up here: customers sign in (or sign up on My account) first.
  if (!me && !a.guest && !a.signup_checkout) {
    return views.notice(rp, 'Please sign in to your account to place an order.', { url: home(rp) + 'my-account/?rps_back=checkout', text: 'Sign in' });
  }

  const source = back && back.values ? back.values : get;
  // Restore link from a reminder email (?rps_restore=): a recovery add-on answers rpshop_checkout_restore.
  const restored = back ? null : await recovery.fromLink(rp, get, list);
  // A restored order holds the customer's details: never cached, whatever address it arrived by.
  if (restored) await markUncacheable(rp);
  // Signed in: the saved billing address and email fill the form (not after a failed submit: the entries win).
  let values = back && back.values ? back.values : {};
  if (me && !back) values = await prefill(rp, me);
  if (restored) values = recovery.prefill(values, restored, !!me);
  // A focused form back after a failed no-JS submit (it posted rps_lines=1): its own products show again, an option
  // outside the shop-wide list included, never the catalog.
  const backIds = onCheckout && !fromCart && back && back.values && back.values.rps_lines === '1' ? postedIds(back.values) : null;
  if (backIds) {
    const missing = backIds.filter((id) => !list.some((p) => p.id === id));
    if (missing.length) for (const p of await products.load(rp, s.decimals, missing)) if (!list.some((x) => x.id === p.id)) list.push(p);
  }
  let qty = validate.quantities(source, list);
  let addError = '';
  // Focused checkout on /checkout/ (cart, one product, restore link): only the chosen products show, in the summary.
  let focus = !!fromCart || !!backIds;
  if (fromCart) {
    qty = {};
    // Out-of-stock lines stay in the cart (shown there) but are not ordered.
    for (const p of list) if (fromCart.qty[p.id] && p.in_stock) qty[p.id] = Math.min(fromCart.qty[p.id], Math.max(1, view.maxQty(p)));
  } else if (restored && restored.items.length) {
    qty = {};
    for (const it of restored.items) qty[it.product_id] = it.qty;
    focus = onCheckout;
  } else {
    // ?add-to-cart=<product or option id>; for a product with options also &variation_id= or &attribute_<name>=.
    const addRaw = String(get['add-to-cart'] || '');
    const add = /^[1-9]\d{0,9}$/.test(addRaw) ? Number(addRaw) : 0;
    const vs = require('./variations.js');
    let addP = add ? vs.pick(list, add, get) : null;
    // Not in the shop-wide list (it holds at most 100 options): load this product's own options.
    if (add && !addP && !back) {
      // add > 0 here, so the id list is never empty ([] would load the whole catalog).
      for (const p of await products.load(rp, s.decimals, [add, Number(get.variation_id) || 0].filter((n) => Number.isInteger(n) && n > 0), { expand: true })) if (!list.some((x) => x.id === p.id)) list.push(p);
      addP = vs.pick(list, add, get);
    }
    if (addP && addP.in_stock && !back) {
      qty[addP.id] = Math.max(1, Math.min(view.maxQty(addP) || 1, parseInt(get.quantity, 10) || 1));
      focus = onCheckout;
    }
    // A product with options but no usable choice (no JavaScript on the product page): say why nothing is chosen.
    else if (add && !back && list.some((p) => p.parent_id === add)) addError = addP ? 'Sorry, that option is out of stock. Please choose another.' : 'Please choose an option first.';
    else if (addP && !back) addError = 'Sorry, this product is out of stock.';
    // On /checkout/ a Buy now link that can't be bought says why, never shows the whole catalog.
    if (onCheckout && add && !back && !(addP && qty[addP.id] > 0)) {
      const pp = list.find((p) => p.id === add || p.parent_id === add);
      const link = pp && pp.url ? { url: pp.url, text: 'Back to the product', small: true } : { url: (await cart.pageUrls(rp, s)).shop, text: 'Return to shop', small: true };
      return views.notice(rp, addError || 'Sorry, this product is not available right now.', link);
    }
  }
  if (!fromCart && list.length === 1 && qty[list[0].id] === undefined) qty[list[0].id] = 1;
  const chosen = backIds ? list.filter((p) => backIds.includes(p.id)) : list.filter((p) => (qty[p.id] || 0) > 0);
  // One line typed down to 0 without JavaScript (the form is novalidate): back at 1, the least its box allows.
  if (backIds && chosen.length === 1 && !(qty[chosen[0].id] > 0)) qty[chosen[0].id] = 1;
  if (!chosen.length) focus = false;
  // Line photos: one media call, focused forms only.
  const images = focus ? await media.load(rp, chosen.map((p) => p.image_id)) : {};
  const picked = validate.items(qty, list);
  let t = picked;
  if (picked.items) {
    // A restored coupon counts from the first view; refused (expired, used): totals without it, the field keeps it.
    const coupon = restored && restored.coupon_code && s.coupons ? restored.coupon_code : '';
    // Shipping follows the country on screen (typed back after an error, saved address, or the shop's default).
    const country = view.selectedCountry(s, values.rps_country);
    const where = { country, state: states.normalise(country, field(values.rps_state, 100)) || '', postcode: field(values.rps_postcode, 20), city: field(values.rps_city, 100), shipping_method: field(values.rps_shipping_method, 60), quote: true };
    t = await totals.calculate(rp, s, picked.items, coupon ? { ...where, coupon_code: coupon, email: String(values.rps_email || '').toLowerCase() } : where);
    if (coupon && t.error && t.field === 'coupon_code') t = await totals.calculate(rp, s, picked.items, where);
  }
  return staffWarning + await view.form(rp, {
    emailNote: await recovery.emailNote(rp),
    s, products: list, qty, totals: t, gateways: await gateways.shown(rp), nonce: await rp.createNonce(NONCE),
    // Which page shows the form (saved cards are offered only for orders from /checkout/ itself).
    from: onCheckout ? 'checkout' : 'embed',
    layout: onCheckout ? 'one-page' : 'two-step',
    cartUrl: fromCart ? fromCart.urls.cart : '',
    focus, images, lineProducts: focus ? chosen : [],
    // Cart lines left out of this order (out of stock, no longer for sale): the summary says so.
    cartSkipped: fromCart ? Object.keys(fromCart.qty).length - chosen.length : 0,
    account: accountOptions(rp, s, me), values, error: back ? back.error : (Object.prototype.hasOwnProperty.call(MESSAGES, get.rp_shop_error) ? MESSAGES[get.rp_shop_error] : addError), field: back ? back.field : '',
    termsUrl: await termsUrl(rp, s), action: home(rp) + SUBMIT_PATH.slice(1), quoteUrl: home(rp) + 'rp-json/rp-shop/v1/quote',
  });
}

// What the checkout offers about accounts (view: checkout-view.js accountSection).
function accountOptions(rp, s, me) {
  const a = s.accounts;
  return {
    signed_in: !!me,
    // Also when guests can't order: someone with an account must find the sign-in.
    login_url: !me && (a.login || !a.guest) ? home(rp) + 'my-account/?rps_back=checkout' : '',
    offer: !me && a.signup_checkout,
    required: !me && a.signup_checkout && !a.guest,
    ask_username: !a.gen_username,
    ask_password: !a.gen_password,
  };
}

async function prefill(rp, me) {
  try {
    const ad = await users.addresses(rp, me.id);
    const out = {};
    for (const k of ADDRESS) if (ad.billing[k]) out['rps_' + k] = ad.billing[k];
    let email = ad.email;
    if (!email) email = ((await users.profile(rp, me.id)) || {}).email || '';
    if (email) out.rps_email = email;
    return out;
  } catch (e) {
    await rp.log('checkout prefill failed: ' + String((e && e.message) || e).slice(0, 200), 'warning');
    return {};
  }
}

function wantsJson(req) {
  const h = req.headers || {};
  return /application\/json/.test(String(h.accept || h.Accept || ''));
}

// Form values worth giving back after an error: known names only, bounded (never the nonce).
// Never the account password.
const KEEP = new Set(Object.keys(validate.FIELDS).map((k) => 'rps_' + k).concat(['coupon_code', 'payment_method', 'terms', 'rps_create_account', 'rps_account_username', 'rps_shipping_method']));
function keep(input) {
  const out = {};
  let qtys = 0;
  for (const [k, v] of Object.entries(input || {})) {
    if (KEEP.has(k)) out[k] = field(v, 200);
    else if (k === 'rps_from') out[k] = v === 'checkout' ? 'checkout' : 'embed';
    else if (k === 'rps_cart' || k === 'rps_lines') out[k] = v === '1' ? '1' : '';
    else if (/^qty_\d{1,10}$/.test(k) && qtys++ < 50) out[k] = field(v, 3);
  }
  return out;
}

async function placeOrder(rp, req) {
  const input = { ...(req.post || req.params || {}) };
  // A state chosen for another country (country changed without the field being rebuilt): dropped, never
  // matched into the new country's list (codes repeat: US AL vs BR AL).
  if (input.rps_state_country !== undefined && String(input.rps_state_country).toUpperCase() !== String(input.rps_country || '').toUpperCase()) input.rps_state = '';
  const asJson = wantsJson(req);
  // Posts from other sites are refused (guest nonces are shared, so the nonce alone can't stop another site
  // sending a visitor to a pay page with an attacker's details). Sec-Fetch-Site decides when sent; else Origin.
  const h = req.headers || {};
  const site = String((home(rp).match(/^https?:\/\/[^/]+/i) || [''])[0]).toLowerCase();
  const origin = String(h.origin || h.Origin || '').toLowerCase();
  const fetchSite = String(h['sec-fetch-site'] || h['Sec-Fetch-Site'] || '').toLowerCase();
  const foreign = fetchSite ? fetchSite === 'cross-site' : site !== '' && origin !== '' && origin !== 'null' && origin !== site;
  const fail = async (status, error, fieldName, code) => {
    // A state error: the browser also gets the right field for the chosen country (its live list may be stale).
    if (asJson) return json(status, fieldName === 'rps_state' ? { error, field: fieldName, state_field: view.stateFieldData(String(input.rps_country || '').toUpperCase().slice(0, 2)) } : { error, field: fieldName || '' });
    if (foreign) return rp.redirect(home(rp) + 'checkout/?rp_shop_error=expired#rps-checkout', 303, { safe: true });
    // Without JavaScript: back to the checkout with the entries and the message (unguessable token, 5 minutes).
    const token = rp.randomToken(18);
    await rp.cache.set('form:' + token, { values: keep(input), error, field: fieldName || '' }, { group: GROUP, ttl: 300 });
    return rp.redirect(home(rp) + 'checkout/?rp_shop_form=' + token + (code ? '&rp_shop_error=' + code : '') + '#rps-checkout', 303, { safe: true });
  };

  // Every attempt counts here (stops coupon guessing and error-cache filling); valid orders also count below.
  const ip = String((rp.request() || {}).ip || 'unknown');
  const tries = await rp.rateLimit('rp-shop-checkout-try:' + ip, 120, 600);
  if (tries && tries.allowed === false) return asJson ? json(429, { error: MESSAGES.busy, field: '' }) : rp.redirect(home(rp) + 'checkout/?rp_shop_error=busy#rps-checkout', 303, { safe: true });
  const nonceOk = !foreign && (await rp.verifyNonce(input._wpnonce, NONCE));
  if (!foreign && !nonceOk && asJson) {
    // A cached landing page can carry a nonce that has since expired: the same-site script gets a fresh one and
    // sends the order again once (assets/checkout.js). Cross-site posts never get here (foreign).
    return json(403, { error: 'Your session expired. Please try again.', field: '', expired: true, nonce: await rp.createNonce(NONCE) });
  }
  if (!nonceOk) return fail(403, 'Your session expired. Please reload the page and try again.', '', 'expired');
  // Before any other check, account or order: without the order tables nothing could be saved.
  if (await ordersClosed(rp)) return fail(503, MESSAGES.closed, '', 'closed');

  try {
    const s = await settings.load(rp);
    const list = await products.load(rp, s.decimals, postedIds(input));
    const picked = validate.items(validate.quantities(input, list), list);
    if (picked.error) return fail(422, picked.error, picked.field, 'failed');
    const who = validate.customer(input, s);
    if (who.error) return fail(422, who.error, who.field, 'failed');
    const me = users.current(rp);
    const a = s.accounts;
    const signUp = !me && a.signup_checkout && (!a.guest || input.rps_create_account === '1');
    if (!me && !a.guest && !signUp) return fail(422, 'Please sign in or create an account to place your order.', '', 'failed');
    if (signUp && !a.gen_password && !input.rps_account_password) return fail(422, 'Please choose a password for your account.', 'rps_account_password', 'failed');
    if (signUp && !a.gen_username && !field(input.rps_account_username, 50)) return fail(422, 'Please choose a username for your account.', 'rps_account_username', 'failed');
    const terms = await termsUrl(rp, s, true);
    if (terms && !input.terms) return fail(422, 'Please accept the terms and conditions.', 'terms', 'failed');
    const gws = await gateways.enabled(rp);
    const chosen = String(input.payment_method || '');
    // A choice that is no longer offered (form shown from the cached list) is refused, never swapped for another
    // gateway; the cached list is dropped so the form shown next is current.
    const gw = chosen ? gws.find((g) => g.id === chosen) : (gws.length === 1 ? gws[0] : null);
    if (!gw) {
      if (chosen && (await gateways.cachedHas(rp, chosen))) await require('./cache-gen.js').bump(rp, 'gateways');
      return fail(422, chosen ? 'The payment method you chose is no longer available. Please check your choice and place the order again.' : 'Please choose a payment method.', 'payment_method', 'failed');
    }
    const t = await totals.calculate(rp, s, picked.items, { coupon_code: field(input.coupon_code, 50), email: who.customer.email, country: who.customer.billing.country, state: who.customer.billing.state, postcode: who.customer.billing.postcode, city: who.customer.billing.city, shipping_method: field(input.rps_shipping_method, 60) });
    if (t.error) return fail(422, t.error, t.field, 'failed');
    // A chosen shipping method no longer offered (country or quantity changed without JavaScript, old tab): ask again
    // rather than charge one the customer never saw.
    const wanted = field(input.rps_shipping_method, 60);
    if (wanted && !t.shipping_options.some((o) => o.id === wanted)) return fail(422, 'The shipping price changed for your address. Please check the total and place the order again.', 'rps_shipping_method', 'failed');
    if (t.total <= 0) return fail(422, 'This order has nothing to pay.', '', 'failed');
    // Orders created: counted only for valid orders (customers behind one shared mobile IP still get through typing mistakes).
    const rl = await rp.rateLimit('rp-shop-checkout:' + ip, 20, 600);
    if (rl && rl.allowed === false) return fail(429, MESSAGES.busy, '', 'busy');
    let userId = me ? me.id : 0;
    if (signUp) {
      const made = await signUpAtCheckout(rp, a, who.customer, input, ip);
      if (made.error) return fail(made.status || 422, made.error, made.field, 'failed');
      userId = made.id;
    }
    const o = await orders.create(rp, s, t, who.customer, gw, userId, input.rps_from === 'checkout' ? 'checkout' : 'embed', field(input.rps_session, 64));
    // Cart checkout: the cart is emptied once this order is paid (lib/cart-paid.js).
    if (input.rps_cart === '1' && s.buy_mode === 'cart') {
      try {
        const c = await cartStore.read(rp, userId);
        if (c.row && c.row.token) {
          // What was ordered: only these quantities leave the cart once paid (products added later stay).
          await rp.updatePostMeta(o.id, '_rps_cart_items', JSON.stringify(picked.items.map((it) => ({ id: Number(it.product.id), qty: Number(it.qty) }))));
          await rp.updatePostMeta(o.id, '_rps_cart', String(c.row.token));
        }
      } catch (e) {
        await rp.log('order #' + o.id + ': cart not linked: ' + String((e && e.message) || e).slice(0, 200), 'warning');
      }
    }
    // As WooCommerce: the customer's saved addresses follow their latest order. A failure here never blocks paying.
    if (userId) {
      try { await users.saveAddresses(rp, userId, who.customer); } catch (e) { await rp.log('order #' + o.id + ': saved addresses not updated: ' + String((e && e.message) || e).slice(0, 200), 'warning'); }
    }
    const to = urls(rp, o.id, o.key).pay;
    return asJson ? json(200, { redirect: to }) : rp.redirect(to, 303, { safe: true });
  } catch (e) {
    await rp.log('checkout failed: ' + String((e && e.message) || e).slice(0, 500), 'error');
    return fail(500, MESSAGES.failed, '', 'failed');
  }
}

// "Create an account" at checkout: makes the customer, signs them in, sends the email confirmation.
// Limited per visitor (20 an hour: Sri Lankan mobile carriers share one IP among many customers); slows probing
// which emails have accounts. Signed in for the browser session only (remember: false): see AGENTS.md F2.
async function signUpAtCheckout(rp, a, customer, input, ip) {
  const rl = await rp.rateLimit('rp-shop-signup:' + ip, 20, 3600);
  if (rl && rl.allowed === false) return { error: MESSAGES.busy, field: '', status: 429 };
  const made = await users.create(rp, {
    email: customer.email, first_name: customer.billing.first_name, last_name: customer.billing.last_name,
    username: a.gen_username ? undefined : input.rps_account_username,
    password: a.gen_password ? undefined : String(input.rps_account_password || ''),
  });
  if (made.error) return { error: made.error, field: made.field ? (made.field === 'email' ? 'rps_email' : 'rps_account_' + made.field) : '' };
  try {
    await rp.loginUser(made.id, { remember: false });
  } catch (e) {
    await rp.log('new customer #' + made.id + ' not signed in: ' + String((e && e.message) || e).slice(0, 200), 'warning');
  }
  try {
    if (!(await verify.send(rp, made.id, customer.email, 'confirm', customer.billing.first_name))) await rp.log('confirmation email for customer #' + made.id + ' not sent (address limit or invalid)', 'warning');
  } catch (e) {
    await rp.log('confirmation email for customer #' + made.id + ' not sent: ' + require('./email-config.js').scrub((e && e.message) || e), 'warning');
  }
  return { id: made.id };
}

// Product ids in the posted quantities (qty_<id>, at most 50): only those are loaded. None posted: [] = all.
function postedIds(input) {
  const ids = [];
  for (const k of Object.keys(input || {})) {
    const m = /^qty_([1-9]\d{0,9})$/.exec(k);
    if (m && ids.length < 50) ids.push(Number(m[1]));
  }
  return ids;
}

// REST params, or the raw JSON body when the core doesn't merge it.
function params(req) {
  let p = req.params && typeof req.params === 'object' ? { ...req.params } : {};
  if (typeof req.body === 'string' && req.body.length < 20000) {
    try {
      const b = JSON.parse(req.body);
      if (b && typeof b === 'object' && !Array.isArray(b)) p = { ...b, ...p };
    } catch (e) {
      // not JSON: keep params
    }
  }
  return p;
}

// Live totals while the customer changes quantity, coupon or country. Read-only; rate limited.
async function quote(rp, req) {
  const p = params(req);
  const ip = String((rp.request() || {}).ip || 'unknown');
  const rl = await rp.rateLimit('rp-shop-quote:' + ip, 60, 600);
  if (rl && rl.allowed === false) return rp.response({ error: 'busy' }, 429);
  const s = await settings.load(rp);
  const list = await products.load(rp, s.decimals, postedIds(p));
  const qty = validate.quantities(p, list);
  const picked = validate.items(qty, list);
  // Step 1 line prices follow the quantities even when the quote has an error (coupon, stock).
  const lines = view.lineData(s, list, qty);
  const country = /^[A-Za-z]{2}$/.test(String(p.rps_country || '')) ? String(p.rps_country).toUpperCase() : '';
  // The state field for the chosen country (checkout.js swaps dropdown / text / none).
  const stateField = view.stateFieldData(country);
  // rps_lines: the form lists its products as order lines, so the summary shows one Subtotal row.
  const compact = String(p.rps_lines || '') === '1';
  if (picked.error) return { summary: view.summaryData(s, { error: picked.error }), lines, coupon_error: '', state_field: stateField };
  // A state picked for the previous country never counts for the new one.
  const stRaw = p.rps_state_country !== undefined && String(p.rps_state_country).toUpperCase() !== country ? '' : field(p.rps_state, 100);
  const state = states.normalise(country, stRaw) || '';
  const t = await totals.calculate(rp, s, picked.items, { coupon_code: field(p.coupon_code, 50), email: field(p.rps_email, 190).toLowerCase(), country, state, postcode: field(p.rps_postcode, 20), city: field(p.rps_city, 100), quote: true, shipping_method: field(p.rps_shipping_method, 60) });
  // Recovery add-ons hear about the cart (action rpshop_checkout_captured); never changes this reply.
  await recovery.capture(rp, s, p, picked.items, t, country, req);
  return { summary: view.summaryData(s, t, compact), lines, coupon_error: t.error && t.field === 'coupon_code' ? t.error : '', state_field: stateField };
}

function register(rp) {
  rp.addQueryVar('rp_shop_view');
  rp.addQueryVar('rp_shop_order');
  rp.addRewriteRule('^checkout/order-received/([0-9]+)/?$', 'index.php?pagename=checkout&rp_shop_view=received&rp_shop_order=$matches[1]', 'top');
  rp.addRewriteRule('^checkout/order-pay/([0-9]+)/?$', 'index.php?pagename=checkout&rp_shop_view=pay&rp_shop_order=$matches[1]', 'top');

  thanksUrl = thankyou.urlFinder(rp);
  rp.addShortcode('woocommerce_checkout', () => renderCheckout(rp));
  rp.addShortcode('rp_shop_order_details', () => orderDetails(rp));
  rp.addShortcode('rp_shop_checkout', () => renderCheckout(rp));
  // [woocommerce_cart]: lib/cart.js (cart page in Cart mode; a link to the checkout in Buy now mode).
  // [woocommerce_my_account]: lib/account/index.js.

  rp.registerPage(SUBMIT_PATH, (req) => placeOrder(rp, req), ['POST']);
  rp.registerRestRoute('rp-shop/v1', '/quote', { methods: 'POST', permission_callback: () => true, callback: (req) => quote(rp, req) });
  rp.addFilter('rp_page_cacheable', async (ok, path) => {
    if (!ok) return ok;
    if (NO_CACHE.test(String(path || ''))) return false;
    // Product searches (?q=) on catalog pages are not cached: every typed word would be a new cache entry.
    const g = (rp.request() || {}).get || {};
    if (g.q !== undefined && g.q !== '' && CATALOG_SEARCH.test(String(path || ''))) return false;
    // A visitor holding a review ticket (cookie): their product pages carry their own form state.
    if (require('./reviews.js').hasTicket(rp)) return false;
    return (rp.request() || {}).id && (await rp.cache.get(flagKey(rp), GROUP)) ? false : ok;
  }, 10, 2);

  // Assets only where the shop shows something, not on every page of the site.
  rp.addAction('rp_enqueue_scripts', async () => {
    const req = rp.request() || {};
    const path = String(req.path || '');
    const shop = ASSET_PATHS.test(path);
    // Thank-you page (any address): recognised by its ?rps_order=&key= link.
    const thanks = !!(req.get && req.get.rps_order && req.get.key);
    const product = /^\/product\//.test(path);
    // Cart mode: the item count next to links to the cart page, on every page. The script reads the count from the
    // visitor's cookie, so the page itself is the same for everyone (page cache safe).
    {
      const st = await settings.load(rp);
      if (st.buy_mode === 'cart') {
        rp.enqueueScript('rp-shop-cart-badge', 'assets/cart-badge.js', { strategy: 'defer' });
        rp.localizeScript('rp-shop-cart-badge', 'rpsCartBadge', { url: (await cart.pageUrls(rp, st)).cart });
        rp.addInlineStyle('rp-shop-cart-badge', '.rps-cart-count{display:inline-flex;align-items:center;justify-content:center;min-width:1.25em;height:1.25em;margin-inline-start:.35em;padding:0 .35em;border-radius:999px;background:var(--rps-badge-bg,#222);color:var(--rps-badge-ink,#fff);font-size:.75em;font-weight:700;line-height:1}');
      }
    }
    // Catalog: category and tag pages by path, the Shop page by its id (only read on pages).
    let catalog = /^\/product-(?:category|tag)\//.test(path);
    if (!shop && !thanks && !product && !catalog) {
      const q = (rp.context() || {}).query;
      if (q && q.is && (q.is.page || q.is.front_page) && q.post) catalog = require('./catalog.js').isShopPage(await settings.load(rp), q.post);
    }
    if (!shop && !thanks && !product && !catalog) return;
    rp.enqueueStyle('rp-shop', 'assets/shop.css');
    if (shop) {
      rp.enqueueScript('rp-shop-checkout', 'assets/checkout.js', { strategy: 'defer' });
      // Searchable country and state dropdowns (checkout and My account addresses).
      rp.enqueueScript('rp-shop-combobox', 'assets/combobox.js', { strategy: 'defer' });
    }
    if (product) {
      rp.enqueueScript('rp-shop-gallery', 'assets/gallery.js', { strategy: 'defer' });
      // Option dropdowns: skipped when the page's product data says it has no options (exits early otherwise).
      const q = (rp.context() || {}).query;
      const data = q && q.post && q.post.data;
      if (!data || data.variable) rp.enqueueScript('rp-shop-variations', 'assets/variations.js', { strategy: 'defer' });
    }
  });
}

// termsUrl, ordersClosed, MESSAGES: also used by lib/express.js (express wallet orders, 0.28.0).
module.exports = { register, markUncacheable, termsUrl, ordersClosed, MESSAGES };
