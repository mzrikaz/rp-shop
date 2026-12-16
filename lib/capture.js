// Capture of a held (authorized) card payment, from the order screen (orders-page.js action 'capture').
// Contract (AGENTS.md): filter rpshop_gateway_capture ({handled: false, ok: false, message: ''}, gatewayId, info)
//   info: {order_id, order_key, transaction_id, amount, auth_amount, total, currency, authorization_token}
//   The gateway checks gatewayId is its own and fired_by === 'rp-shop', calls its provider and on success fires
//   rpshop_payment_complete itself (the trusted path every payment takes). Returns {handled: true, ok, message,
//   captured_amount?, unknown?} (unknown: no answer, the payment may have been captured).
// One capture at a time per order: rows in the plugin's own table `captures` (order_id, token, expires); the lowest id
// for an order wins (two clicks at once both insert, only one proceeds). A refused capture deletes its row so staff
// can try again; an unknown outcome or an unconfirmed success keeps it for a day.
const { centsToDecimal, toCents, field, rowsOf, ok } = require('./util.js');
const orders = require('./orders.js');
const notes = require('./order-notes.js');

const TABLE = 'captures';
const NO_PAGES = { affectsPages: false };
// A capture with no answer for this long (crashed request) no longer blocks.
const RUNNING = 600;
const HOLD = 86400;
const AMOUNT_RE = /^\d{1,9}(\.\d{1,2})?$/;
const now = () => Math.floor(Date.now() / 1000);
const keyOf = (gw) => String(gw).replace(/[^a-z0-9_]/g, '_').slice(0, 40);

async function table(rp, op) {
  const r = await op();
  if (!(r && r.error)) return r;
  ok(await rp.db.createTable(TABLE, { order_id: 'int', token: 'string', expires: 'int', cents: 'int' }, ['order_id', 'token', 'expires']), 'create captures table');
  return op();
}

// Live lock rows for an order (a capture running or held for a check).
async function live(rp, orderId) {
  const r = await rp.db.select(TABLE, { order_id: Number(orderId), expires: { '>=': now() } }, { orderBy: 'id', order: 'asc', limit: 20 });
  if (r && r.error) return [];
  return rowsOf(r);
}
// Is staff capturing exactly this amount (cents) of this order now? complete() accepts a smaller amount as a
// partial capture only then.
async function capturing(rp, orderId, cents) {
  try { return (await live(rp, orderId)).some((row) => Number(row.cents) === Number(cents)); } catch (e) { return false; }
}

// What the order screen shows: null when the order isn't authorized. The <gw>_auth_* meta isn't in ORDER_META
// (kept out of REST on purpose), so it is read here, only for authorized orders.
async function info(rp, order) {
  if (!order || order.status !== 'wc-phauthorized') return null;
  const gw = String(order.meta._payment_method || '');
  const key = keyOf(gw);
  const get = async (k) => {
    const v = await rp.getPostMeta(order.id, key + k);
    return typeof v === 'string' || typeof v === 'number' ? String(v) : '';
  };
  const auth = await get('_auth_amount');
  const token = await get('_auth_token');
  const capturedAt = await get('_capture_date');
  let locked = 0;
  try { const row = (await live(rp, order.id))[0]; locked = row ? Number(row.expires) || 0 : 0; } catch (e) { locked = 0; }
  const total = centsToDecimal(toCents(order.meta._order_total || 0, 2), 2);
  const authCents = AMOUNT_RE.test(auth) ? toCents(auth, 2) : 0;
  return {
    gateway: gw,
    title: String(order.meta._payment_method_title || gw),
    auth_amount: authCents ? centsToDecimal(authCents, 2) : '',
    total,
    // As WooCommerce's PayHere plugin: the default is the smaller of the order total and the authorized amount.
    suggested: centsToDecimal(authCents ? Math.min(authCents, toCents(total, 2)) : toCents(total, 2), 2),
    currency: String(order.meta._order_currency || ''),
    has_token: !!token,
    captured: !!capturedAt,
    // Unix time until which capture here is blocked (running, or waiting for a check in the payment account).
    locked,
    token,
  };
}

async function note(rp, order, title, text) {
  try {
    const st = await orders.siteTimes(rp);
    await notes.add(rp, order.id, text, title, 'system', st.local);
  } catch (e) { /* the flash still tells staff */ }
}

// Returns {ok, message} for the flash on the order screen. Caller checked the capability (the core checks the nonce).
async function run(rp, orderId, rawAmount, canCapture) {
  const order = await orders.get(rp, Number(orderId));
  const i = await info(rp, order);
  if (!i) return { ok: false, message: 'This order has no payment waiting to be captured.' };
  if (!(await canCapture(i.gateway))) return { ok: false, message: i.title + ' cannot capture payments from here. Capture it in your payment account.' };
  if (i.captured) return { ok: false, message: 'This payment was already captured. The order updates shortly.' };
  if (!i.has_token || !i.auth_amount) return { ok: false, message: 'The authorization for this order is missing. Capture it in your payment account.' };
  const amt = String(rawAmount || '').trim();
  if (!AMOUNT_RE.test(amt)) return { ok: false, message: 'Enter the amount to capture, for example 1500.00.' };
  const cents = toCents(amt, 2);
  if (cents <= 0) return { ok: false, message: 'The amount to capture must be more than 0.' };
  if (cents > toCents(i.auth_amount, 2)) return { ok: false, message: 'You can capture at most the authorized ' + i.auth_amount + ' ' + i.currency + '.' };

  // Lock: insert, then the lowest live row for the order wins.
  const token = rp.randomToken(24).replace(/[^A-Za-z0-9]/g, '').slice(0, 24);
  const t = now();
  // Expired rows of every order, in one call (the table stays small).
  await table(rp, () => rp.db.delete(TABLE, { expires: { '<': t } }, NO_PAGES));
  ok(await rp.db.insert(TABLE, { order_id: order.id, token, expires: t + RUNNING, cents }, NO_PAGES), 'capture lock');
  const first = rowsOf(await rp.db.select(TABLE, { order_id: order.id }, { orderBy: 'id', order: 'asc', limit: 1 }))[0];
  if (!first || first.token !== token) {
    await rp.db.delete(TABLE, { token }, NO_PAGES);
    return { ok: false, message: 'A capture for this order is already running or waiting for the payment provider. Reload the page later.' };
  }
  // Won the lock: a capture that finished just before (its lock already gone) has moved the order on.
  const now2 = await orders.get(rp, order.id);
  if (!now2 || now2.status !== 'wc-phauthorized') {
    await rp.db.delete(TABLE, { token }, NO_PAGES);
    return { ok: false, message: 'This payment was already captured or the order changed. Reload the page.' };
  }
  const hold = async () => {
    try { await rp.db.update(TABLE, { token }, { expires: now() + HOLD }, NO_PAGES); } catch (e) { /* the running lock still applies */ }
  };

  let r;
  try {
    r = await rp.applyFilters('rpshop_gateway_capture', { handled: false, ok: false, message: '' }, i.gateway, {
      order_id: order.id, order_key: String(order.meta._order_key || ''), transaction_id: String(order.meta._transaction_id || ''),
      amount: centsToDecimal(cents, 2), auth_amount: i.auth_amount, total: i.total, currency: i.currency, authorization_token: i.token,
    });
  } catch (e) {
    // The gateway may have called its provider before failing: treat it as unknown.
    await rp.log('capture for order #' + order.id + ' failed: ' + String((e && e.message) || e).slice(0, 300), 'error');
    r = { handled: true, ok: false, unknown: true, message: 'The payment method failed. See Tools › Logs.' };
  }
  const handled = !!(r && r.handled === true);
  const good = handled && r.ok === true;
  const msg = field(r && r.message, 300);
  if (!good) {
    if (handled && r.unknown === true) {
      // May have been captured: block another try for a day; staff check the provider account.
      await hold();
      await note(rp, order, i.title, 'Capture of ' + centsToDecimal(cents, 2) + ' ' + i.currency + ': no clear answer from ' + i.title + '. Check the payment in your payment account.' + (msg ? '\n' + msg : ''));
      return { ok: false, message: 'No clear answer from ' + i.title + '. Check the payment in your payment account before trying again (capture here is blocked for a day).' };
    }
    await rp.db.delete(TABLE, { token }, NO_PAGES);
    if (handled) await note(rp, order, i.title, 'Capture of ' + centsToDecimal(cents, 2) + ' ' + i.currency + ' failed.' + (msg ? '\n' + msg : ''));
    return { ok: false, message: handled ? 'Capture failed' + (msg ? ': ' + msg : '.') : i.title + ' cannot capture payments from here. Capture it in your payment account.' };
  }
  // Reported captured. Only the gateway's own rpshop_payment_complete moves the order on (a filter result alone,
  // which any plugin could return, never marks it captured). Still authorized: the completion is queued or failed.
  const after = await orders.get(rp, order.id);
  if (after && after.status === 'wc-phauthorized') {
    await hold();
    await note(rp, order, i.title, 'Capture of ' + centsToDecimal(cents, 2) + ' ' + i.currency + ' reported by the payment method; the order is not updated yet.' + (msg ? '\n' + msg : ''));
    await rp.notifyAdmins('Capture to check', 'Order #' + order.id + ': the capture was reported but the order has not moved on yet. It updates by itself; if not, check the payment in your payment account.', rp.adminUrl('page?page=rp-shop-orders&order=' + order.id), 'rp-shop-capture');
    return { ok: true, message: 'Capture sent. The order updates shortly; reload the page.' };
  }
  // Moved on: complete() wrote <gw>_capture_date/_capture_amount. The lock is no longer needed.
  try { await rp.db.delete(TABLE, { token }, NO_PAGES); } catch (e) { /* expires by itself */ }
  return { ok: true, message: 'Payment captured: ' + centsToDecimal(cents, 2) + ' ' + i.currency + '.' + (msg ? ' ' + msg : '') };
}

module.exports = { info, run, capturing };
