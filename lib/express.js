// Express wallet orders (Apple Pay, Google Pay, Link... on product, cart and checkout pages), for gateway add-ons.
// Two filters, answered only for the gateway's own plugin (sender = the plugin that registered the gateway id, which
// must be enabled), with the same rules as the checkout: prices, stock, shipping zones and tax are worked out here,
// never taken from the request.
//  filter rpshop_express_quote (null, {gateway, items: [{id, qty}], address?: {country, state, postcode, city},
//    shipping_method?}) -> {ok, currency, decimals, total, lines [{label, amount}], shipping_options [{id, label,
//    amount}], shipping, tax, terms_url, guest_ok, countries} | {ok: false, error, field}. Amounts in the store's
//    minor units; lines plus the chosen shipping add up to total.
//  filter rpshop_express_order (null, {gateway, items, customer {email, phone, first_name, last_name, address_1,
//    address_2, city, state, postcode, country}, shipping_method, expected_total, cart}) -> {ok, order_id, order_key,
//    total 'n.nn', decimals, currency} | {ok: false, error, field?}. No coupons; no account is made; a signed-in customer's
//    order goes to their account. expected_total (minor units) must equal the order total, else "price changed".
//  filter rpshop_page_kind ('', path) -> 'product' | 'cart' | 'checkout' | '' (public page addresses; any plugin).
const settings = require('./settings.js');
const products = require('./products.js');
const validate = require('./checkout-validate.js');
const totals = require('./totals.js');
const gateways = require('./gateways.js');
const orders = require('./orders.js');
const users = require('./account/users.js');
const states = require('./states.js');
const { COUNTRIES } = require('./countries.js');
const { centsToDecimal, field } = require('./util.js');

const MAX_LINES = 50;
const MAX_QTY = 99;
const ID_RE = /^[1-9]\d{0,9}$/;
const fail = (error, f) => ({ ok: false, error: String(error || 'Sorry, this can\'t be bought here right now.'), field: f || '' });

// The gateway asking, when it is enabled and the sender is its own plugin (aliases don't sell). Quotes use the
// cached list (one per page view: no call into every gateway plugin); orders ask the gateways.
async function sender(rp, data, cached) {
  const id = String((data && data.gateway) || '');
  const list = cached ? await gateways.shown(rp) : await gateways.enabled(rp);
  const g = (Array.isArray(list) ? list : []).find((x) => x && x.id === id);
  const by = (rp.context() || {}).fired_by;
  return g && g.plugin && by === g.plugin ? g : null;
}

// [{id, qty}] -> {qty: {id: n}} or {error}: at most 50 lines; a quantity over what may be bought is refused (never
// quietly lowered: the wallet would charge for less than the page showed).
function wanted(data) {
  const qty = {};
  for (const it of (Array.isArray(data && data.items) ? data.items : []).slice(0, MAX_LINES)) {
    const id = String(it && it.id);
    const q = parseInt(it && it.qty, 10);
    if (ID_RE.test(id) && q > 0) qty[id] = (qty[id] || 0) + q;
  }
  return qty;
}

async function picked(rp, s, data) {
  const qty = wanted(data);
  const ids = Object.keys(qty).map(Number);
  if (!ids.length) return { error: 'Please choose a product.' };
  const list = await products.load(rp, s.decimals, ids);
  for (const p of list) {
    const cap = p.sold_individually ? 1 : MAX_QTY;
    if ((qty[p.id] || 0) > cap) return { error: 'You can buy at most ' + cap + ' of ' + p.title + '.' };
  }
  const input = {};
  for (const id of ids) input['qty_' + id] = String(qty[id]);
  return validate.items(validate.quantities(input, list), list);
}

async function quote(rp, data) {
  if (!(await sender(rp, data, true))) return fail();
  const checkout = require('./checkout.js');
  if (await checkout.ordersClosed(rp)) return fail(checkout.MESSAGES.closed);
  const s = await settings.load(rp);
  const p = await picked(rp, s, data);
  if (p.error) return fail(p.error, 'items');
  const a = data.address || {};
  const country = String(a.country || '').toUpperCase().slice(0, 2);
  const cc = /^[A-Z]{2}$/.test(country) ? country : '';
  // A state the shop doesn't know for that country is refused now, while the wallet can still say so.
  const st = cc ? states.normalise(cc, field(a.state, 100)) : '';
  if (st === null) return fail('Please check the ' + states.rules(cc).label.toLowerCase() + ' of the address.', 'rps_state');
  const t = await totals.calculate(rp, s, p.items, { country: cc, state: st || '', postcode: field(a.postcode, 20), city: field(a.city, 100), quote: true, shipping_method: field(data.shipping_method, 60) });
  if (t.error) return fail(t.error, t.field);
  const me = users.current(rp);
  return {
    ok: true,
    currency: s.currency,
    decimals: s.decimals,
    total: t.total,
    lines: t.lines.map((l) => ({ label: (l.product.title + (l.qty > 1 ? ' × ' + l.qty : '')).slice(0, 100), amount: l.total + (s.prices_include_tax ? l.tax : 0) }))
      // One line per tax rate charged on the goods (several rates: state, county...).
      .concat(!s.prices_include_tax ? (t.taxes || []).filter((x) => x.cart).map((x) => ({ label: String(x.label || 'Tax').slice(0, 60), amount: x.cart })) : []),
    shipping_options: t.shipping_options.map((o) => ({ id: o.id, label: String(o.title || 'Shipping').slice(0, 60), amount: o.cost + o.tax })),
    shipping: t.shipping ? t.shipping.id : '',
    tax: t.cart_tax + t.shipping_tax,
    terms_url: await checkout.termsUrl(rp, s, false),
    // Express can't sign anyone up: guests must be allowed, or the shopper signed in.
    guest_ok: !!(me || s.accounts.guest),
    countries: settings.shipCountries(s, COUNTRIES),
  };
}

async function order(rp, data) {
  const gw = await sender(rp, data, false);
  if (!gw) return fail();
  const checkout = require('./checkout.js');
  const ip = String((rp.request() || {}).ip || 'unknown');
  // The checkout's limits, shared: every try, then orders made.
  const tries = await rp.rateLimit('rp-shop-checkout-try:' + ip, 120, 600);
  if (tries && tries.allowed === false) return fail(checkout.MESSAGES.busy);
  if (await checkout.ordersClosed(rp)) return fail(checkout.MESSAGES.closed);
  try {
    const s = await settings.load(rp);
    const p = await picked(rp, s, data);
    if (p.error) return fail(p.error, 'items');
    const c = data.customer || {};
    const first = field(c.first_name, 80);
    const input = {
      rps_email: c.email, rps_phone: c.phone, rps_first_name: first,
      // A wallet may give one name only: it stands for both (the checkout requires a last name).
      rps_last_name: field(c.last_name, 80) || first,
      rps_address_1: c.address_1, rps_address_2: c.address_2, rps_city: c.city, rps_state: c.state, rps_postcode: c.postcode, rps_country: c.country,
    };
    const who = validate.customer(input, s);
    if (who.error) return fail(who.error, who.field);
    const me = users.current(rp);
    if (!me && !s.accounts.guest) return fail('Please sign in to buy.', 'account');
    const wantedShip = field(data.shipping_method, 60);
    const t = await totals.calculate(rp, s, p.items, { email: who.customer.email, country: who.customer.billing.country, state: who.customer.billing.state, postcode: who.customer.billing.postcode, city: who.customer.billing.city, shipping_method: wantedShip });
    if (t.error) return fail(t.error, t.field);
    if (wantedShip && !t.shipping_options.some((o) => o.id === wantedShip)) return fail('The shipping price changed for your address. Please try again.', 'shipping');
    if (t.total <= 0) return fail('This order has nothing to pay.');
    // What the wallet showed must be what is charged.
    if (Number(data.expected_total) !== t.total) return fail('The price changed. Please check the total and try again.', 'total');
    const rl = await rp.rateLimit('rp-shop-checkout:' + ip, 20, 600);
    if (rl && rl.allowed === false) return fail(checkout.MESSAGES.busy);
    const userId = me ? me.id : 0;
    const o = await orders.create(rp, s, t, who.customer, { id: gw.id, title: gw.title }, userId, 'embed', '');
    // Bought from the cart: what was ordered, and a flag. The cart itself is linked on the order received page
    // (cart-paid.js afterReceived), in RP Shop's own request: the cart cookie is RP Shop's, not the gateway's.
    if (data.cart === true && s.buy_mode === 'cart') {
      try {
        await rp.updatePostMeta(o.id, '_rps_cart_items', JSON.stringify(p.items.map((it) => ({ id: Number(it.product.id), qty: Number(it.qty) }))));
        await rp.updatePostMeta(o.id, '_rps_express_cart', '1');
      } catch (e) {
        await rp.log('order #' + o.id + ': express cart not noted: ' + String((e && e.message) || e).slice(0, 200), 'warning');
      }
    }
    try {
      const t2 = await orders.siteTimes(rp);
      await require('./order-notes.js').add(rp, o.id, 'Placed with an express wallet button (' + gw.title + ').', 'RP Shop', 'system', t2.local);
    } catch (e) { /* the order stands */ }
    // As the checkout (WooCommerce): a signed-in customer's saved addresses follow their latest order.
    if (userId) {
      try { await users.saveAddresses(rp, userId, who.customer); } catch (e) { /* the order stands */ }
    }
    return { ok: true, order_id: o.id, order_key: o.key, total: centsToDecimal(t.total, s.decimals), decimals: s.decimals, currency: s.currency };
  } catch (e) {
    await rp.log('express order failed: ' + String((e && e.message) || e).slice(0, 300), 'error');
    return fail(checkout.MESSAGES.failed);
  }
}

// Which shop page a path is (the owner chooses the cart page, so its address can be anything).
async function pageKind(rp, path) {
  const p = String(path || '');
  if (/^\/product\/[^/]+\/?$/.test(p)) return 'product';
  const s = await settings.load(rp);
  const urls = await require('./cart.js').pageUrls(rp, s);
  const pathOf = (u, def) => { const m = /^https?:\/\/[^/]+(\/[^?#]*)/.exec(String(u || '')); return m ? m[1].replace(/\/?$/, '/') : def; };
  // Exact matches only: the checkout's order-pay and order-received addresses are not the checkout form.
  const here = p.replace(/\/?$/, '/');
  if (here === pathOf(urls.checkout, '/checkout/')) return 'checkout';
  if (s.buy_mode === 'cart' && here === pathOf(urls.cart, '/cart/')) return 'cart';
  return '';
}

function register(rp) {
  rp.addFilter('rpshop_express_quote', async (res, data) => (data && typeof data === 'object' ? quote(rp, data) : res), 10, 2);
  rp.addFilter('rpshop_express_order', async (res, data) => (data && typeof data === 'object' ? order(rp, data) : res), 10, 2);
  rp.addFilter('rpshop_page_kind', async (kind, path) => (await pageKind(rp, path)) || kind, 10, 2);
}

module.exports = { register };
