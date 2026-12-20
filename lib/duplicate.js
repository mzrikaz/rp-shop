// Duplicate order (Shop › Orders › order › Order actions): a new Pending payment order for the same customer,
// addresses, products and quantities (full original quantities; refunds ignored), priced today (current prices,
// stock, shipping and an enabled payment method, as a new checkout would). Coupons are not copied. Nothing is
// charged and no email goes out; staff send the payment link shown on the new order.
const orders = require('./orders.js');
const products = require('./products.js');
const totals = require('./totals.js');
const validate = require('./checkout-validate.js');
const gateways = require('./gateways.js');
const notes = require('./order-notes.js');
const { ADDRESS } = require('./schema.js');
const { EMAIL_RE } = require('./util.js');
const { shipCountries } = require('./settings.js');
const { COUNTRIES } = require('./countries.js');

// orders.items() reads at most 50 rows: a full read may be cut, so such orders are refused.
const ITEM_ROWS = 50;
const MAX_QTY = 99;
const TOKEN_RE = /^[A-Za-z0-9_-]{8,40}$/;
const errText = (e) => String((e && e.message) || e).slice(0, 300);
const refuse = (message) => ({ ok: false, message: 'Not duplicated: ' + message });
const list3 = (a) => a.slice(0, 3).join(', ') + (a.length > 3 ? ' and ' + (a.length - 3) + ' more' : '');

// Everything checked, nothing written. -> {error} or {t, customer, gateway, userId, shippingNote}
// Tax and zones follow the delivery address when the shop bases tax on it and the order has one (orders moved from
// WooCommerce can have a delivery address other than the billing one); else the billing address.
function whereOf(s, billing, shipping) {
  const a = s.tax && s.tax.based_on !== 'billing' && shipping.country ? shipping : billing;
  return { country: a.country, state: a.state, postcode: a.postcode, city: a.city };
}

async function plan(rp, s, order) {
  if ((await orders.missingOrderTables(rp)).length) return { error: 'some WooCommerce tables are missing, so no order can be saved (see Shop › Orders).' };
  const m = order.meta || {};
  const rows = await orders.items(rp, order.id);
  if (rows.length >= ITEM_ROWS) return { error: 'the order has too many lines to copy here.' };
  const lines = rows.filter((l) => l.type === 'line_item');
  if (!lines.length) return { error: 'this order has no products.' };
  const qty = {};
  const names = {};
  const unknown = [];
  for (const l of lines) {
    const id = Number(l.meta._variation_id) > 0 ? Number(l.meta._variation_id) : Number(l.meta._product_id) || 0;
    const q = Math.max(0, Math.floor(Number(l.meta._qty) || 0));
    if (!id || !q) { unknown.push(l.name || 'a line'); continue; }
    qty[id] = (qty[id] || 0) + q;
    names[id] = l.name;
  }
  if (unknown.length) return { error: list3(unknown) + (unknown.length === 1 ? ' has' : ' have') + ' no product to copy.' };
  const ids = Object.keys(qty).map(Number);

  const list = await products.load(rp, s.decimals, ids);
  const found = new Set(list.map((p) => p.id));
  const gone = ids.filter((id) => !found.has(id)).map((id) => names[id] || '#' + id);
  // Also options whose choice can't be copied ("any" value) or products that changed type.
  if (gone.length) return { error: list3(gone) + (gone.length === 1 ? ' is' : ' are') + ' no longer for sale as ordered.' };
  const capped = [];
  for (const p of list) {
    const max = p.sold_individually ? 1 : MAX_QTY;
    if (qty[p.id] > max) capped.push(p.title + ' (at most ' + max + ')');
  }
  if (capped.length) return { error: 'too many of ' + list3(capped) + '.' };
  const picked = validate.items(qty, list);
  if (picked.error) return { error: picked.error };

  const email = String(m._billing_email || '').toLowerCase();
  if (!EMAIL_RE.test(email)) return { error: 'the order has no valid customer email.' };
  const billing = {};
  const shipping = {};
  for (const k of ADDRESS) {
    billing[k] = String(m['_billing_' + k] || '').slice(0, 200);
    shipping[k] = String(m['_shipping_' + k] || '').slice(0, 200);
  }
  // As checkout: prices, tax and shipping follow the billing country.
  if (!shipCountries(s, COUNTRIES).includes(billing.country)) return { error: 'the store no longer sells to the customer\'s country.' };
  // Tax and zones may follow the delivery address: that country must be one the store ships to as well.
  const where = whereOf(s, billing, shipping);
  if (where.country !== billing.country && !shipCountries(s, COUNTRIES).includes(where.country)) return { error: 'the store no longer ships to the delivery country.' };

  const ship = rows.find((l) => l.type === 'shipping');
  const rawMethod = ship ? String(ship.meta.method_id || '') : '';
  // Old WooCommerce lines may hold "flat_rate:3" in method_id with no instance_id.
  const method = rawMethod.includes(':') ? rawMethod : rawMethod ? rawMethod + ':' + String(ship.meta.instance_id || '') : '';
  const t = await totals.calculate(rp, s, picked.items, { email, ...whereOf(s, billing, shipping), shipping_method: method });
  if (t.error) return { error: t.error };
  const shippingNote = method && t.shipping && t.shipping.id !== method ? ' Shipping is now ' + t.shipping.title + '.' : '';

  const gws = await gateways.enabled(rp);
  const old = String(m._payment_method || '');
  // An older id (alias) duplicates under its gateway's current id.
  const gw = gateways.byId(gws, old) || gws[0];
  if (!gw) return { error: 'no payment method is switched on.' };
  return { t, customer: { email, billing, shipping, note: '' }, gateway: { id: gw.id, title: gw.title }, userId: Number(m._customer_user) || 0, shippingNote, gatewayNote: gw.id !== old ? ' Payment method: ' + gw.title + '.' : '' };
}

// token: the one-time value of the form (a reload or second click can't make a second copy).
async function run(rp, s, order, by, token) {
  if (!TOKEN_RE.test(String(token || ''))) return refuse('the form is out of date. Reload the order and try again.');
  const p = await plan(rp, s, order);
  if (p.error) return refuse(p.error);

  // Fail closed: per order (15 s), per staff member (30 an hour), then per form (one use, a day; last, so a
  // refusal by the others doesn't spend the form).
  const uid = Number((((rp.context() || {}).user) || {}).id) || 0;
  for (const [key, max, win] of [['rp-shop-duplicate:' + order.id, 1, 15], ['rp-shop-duplicate-user:' + uid, 30, 3600], ['rp-shop-duplicate-form:' + token, 1, 86400]]) {
    const rl = await rp.rateLimit(key, max, win);
    if (!rl || rl.allowed !== true) return refuse('this order was just duplicated (or too many copies were made this hour). Check the orders list.');
  }

  const made = await orders.create(rp, s, p.t, p.customer, p.gateway, p.userId, 'embed', '', { via: 'admin' });
  const extra = (Number(order.meta._cart_discount) > 0 ? ' Coupons were not copied.' : '') + p.shippingNote + p.gatewayNote;
  // Notes link both orders; a failed note never undoes the new order.
  try {
    const when = (await orders.siteTimes(rp)).local;
    await notes.add(rp, made.id, 'Duplicated from order #' + order.id + ' at today\'s prices.' + extra, by, 'private', when);
    await notes.add(rp, order.id, 'Duplicated as order #' + made.id + '.', by, 'private', when);
  } catch (e) {
    await rp.log('duplicate order #' + made.id + ' notes not saved: ' + errText(e), 'warning');
  }
  return { ok: true, id: made.id, message: 'Order #' + made.id + ' created from order #' + order.id + ' (Pending payment, today\'s prices).' + extra + ' Send the customer the payment link below.' };
}

module.exports = { run };
