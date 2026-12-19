// Building blocks for payment events (complete, pending, failed; wired in payment-events-register.js).
// Concurrency: every status change first claims the order's stats row (store-tables.js) with a compare-and-set
// (db_update where status = the status we read, expect 1). Only the winner runs side effects (discount, stock,
// emails, rpshop_order_paid); a loser gets 'retry' and the event runs again later as a background job.
// Nothing depends on the gateway re-sending a webhook.
const { centsToDecimal, field, ok, rowsOf, missingTable } = require('./util.js');
const orders = require('./orders.js');
const store = require('./store-tables.js');
const notes = require('./order-notes.js');

const ID_RE = /^[a-z0-9_-]{2,40}$/;
const NO_PAGES = { affectsPages: false };

const gwTitle = (order, data) => String(order.meta._payment_method_title || data.gateway);
const adminLink = (rp, id) => rp.adminUrl('page?page=rp-shop-orders&order=' + id);
const msgKey = (gateway) => String(gateway).replace(/-/g, '_') + '_gateway_message';

// The payment record WooCommerce gateways left on an order: a note ("PayHere payment successful.
// PayHere Payment ID: ...") and the gateway's message as meta. A record only: failures are logged.
async function recordPayment(rp, order, data, outcome) {
  try {
    const title = gwTitle(order, data);
    const tx = field(data.transaction_id, 100);
    const msg = field(data.message || data.reason, 200);
    const head = outcome === 'successful' ? title + ' payment successful.' : outcome === 'pending' ? title + ' payment status is pending.' : outcome === 'authorized' ? 'Authorized by ' + title + '.' : title + ' payment ' + outcome + '.';
    const text = head + (tx ? '\n' + title + ' Payment ID: ' + tx : '') + (msg ? '\n' + msg : '');
    const t = await orders.siteTimes(rp);
    await notes.add(rp, order.id, text, title, 'system', t.local);
    if (msg && ID_RE.test(String(data.gateway))) await rp.updatePostMeta(order.id, msgKey(data.gateway), msg);
  } catch (e) {
    await rp.log('payment record for order #' + order.id + ' not saved: ' + String((e && e.message) || e).slice(0, 300), 'warning');
  }
}

// Bank offer: the gateway took less than the order total. A negative fee line (WooCommerce's fee format) and the
// new total; once per order (_rps_gateway_discount). Money already moved: failures are logged and noted, never thrown.
async function applyDiscount(rp, order, data, gotCents, capturedCents) {
  if (order.meta._rps_gateway_discount) return;
  const off = gotCents - capturedCents;
  const neg = '-' + centsToDecimal(off, 2);
  const label = field(data.discount_label, 80) || gwTitle(order, data) + ' discount';
  const meta = { _fee_amount: neg, _tax_class: '', _tax_status: 'none', _line_subtotal: neg, _line_subtotal_tax: '0', _line_total: neg, _line_tax: '0', _line_tax_data: 'a:2:{s:5:"total";a:0:{}s:8:"subtotal";a:0:{}}' };
  try {
    // A retry after a half-finished run finds the line already there: never two discount lines.
    const st = await store.open(rp);
    const have = rowsOf(await st.select('items', { order_id: order.id, order_item_type: 'fee', order_item_name: label }, { limit: 1 }));
    if (!have.length) {
      const ops = [st.ins('items', { order_item_name: label, order_item_type: 'fee', order_id: order.id })];
      for (const [k, v] of Object.entries(meta)) ops.push(st.ins('itemmeta', { order_item_id: '$0.id', meta_key: k, meta_value: v }));
      ok(await st.transaction(ops.map((o) => Object.assign(o, { affects_pages: false }))), 'discount line');
    }
    const total = centsToDecimal(capturedCents, 2);
    const r = await rp.api('POST', '/wp/v2/shop_order/' + order.id, { meta: { _order_total: total, _rps_gateway_discount: centsToDecimal(off, 2) } });
    if (!r || !r.id) throw new Error('order total not saved');
    order.meta._order_total = total;
    order.meta._rps_gateway_discount = centsToDecimal(off, 2);
    const row = rowsOf(await st.select('stats', { order_id: order.id }, { limit: 1 }))[0];
    if (row) ok(await st.update('stats', { order_id: order.id }, { total_sales: Number(total), net_total: Number((Number(row.net_total || 0) - off / 100).toFixed(2)) }, NO_PAGES), 'order stats');
    const t = await orders.siteTimes(rp);
    await notes.add(rp, order.id, label + ': ' + neg + ' ' + field(data.currency, 5) + '. ' + gwTitle(order, data) + ' captured ' + total + ' of ' + centsToDecimal(gotCents, 2) + '.', gwTitle(order, data), 'system', t.local);
    // captured_amount isn't signed by every gateway, and bank offers are rare: always worth a look.
    // A staff partial capture says so instead (data.partial_capture, set by the gateway's capture call).
    const why = data.partial_capture ? 'part of the authorized amount was captured' : 'bank offer reported by the payment provider';
    await rp.notifyAdmins('Payment discount', 'Order #' + order.id + ' was paid ' + total + ' instead of ' + centsToDecimal(gotCents, 2) + ' (' + why + '). Check it in your payment account.', adminLink(rp, order.id), 'rp-shop');
  } catch (e) {
    const why = data.partial_capture ? 'partial capture' : 'bank offer';
    await rp.log('order #' + order.id + ' ' + why + ' discount ' + neg + ' not fully recorded: ' + String((e && e.message) || e).slice(0, 300), 'error');
    await rp.notifyAdmins('Payment discount not recorded', 'Order #' + order.id + ' was paid ' + neg + ' less (' + why + ') but the order total could not be updated. Check it.', adminLink(rp, order.id), 'rp-shop');
  }
}

async function orderFor(rp, data) {
  const order = await orders.get(rp, Number(data && data.order_id));
  if (!order) return null;
  const key = String(order.meta._order_key || '');
  if (!key || !(await rp.safeEqual(key, String((data && data.order_key) || '')))) return null;
  if (order.meta._payment_method !== data.gateway) return null;
  return order;
}

// Still waiting for the gateway: pending, failed, or on hold because the gateway said "pending".
// Never after a lost dispute (0.27.0): that order's money was taken back, no payment reopens it.
const awaiting = (order) => !order.meta._rps_dispute_lost && (order.status === 'wc-pending' || order.status === 'wc-failed' || (order.status === 'wc-on-hold' && order.meta._rps_awaiting_gateway === 'yes'));

// Atomic claim: move the stats row from the status we read to `to`. 'won', 'lost' (someone else changed it, or the
// row is out of step with the order: old data, retried then reported to the admins), or 'none' (no stats row: no
// atomic step possible; the caller goes ahead).
async function claim(rp, order, to) {
  const st = await store.open(rp);
  // Half-present WooCommerce tables: no atomic step possible, so never apply (as 0.23.7 did).
  if (!st.ready) throw new Error('store tables incomplete (' + st.missing.join(', ') + '): payment for order #' + Number(order.id) + ' not applied');
  const r = await st.transaction([Object.assign(st.upd('stats', { order_id: order.id, status: order.status }, { status: to }, 1), { affects_pages: false })]);
  if (!(r && r.error)) return 'won';
  if (missingTable(r)) throw new Error('order stats table is missing: payment for order #' + Number(order.id) + ' not applied');
  const row = rowsOf(await st.select('stats', { order_id: order.id }, { limit: 1 }))[0];
  return row ? 'lost' : 'none';
}

// Undo a won claim whose follow-up failed: the stats row goes from `to` back to `back`, only while it still holds `to`
// (compare-and-set: a newer claim by another request is never overwritten). Throws when nothing was restored.
async function unclaim(rp, orderId, to, back) {
  if (to === back) return;
  const st = await store.open(rp);
  const r = await st.transaction([Object.assign(st.upd('stats', { order_id: Number(orderId), status: to }, { status: back }, 1), { affects_pages: false })]);
  if (!(r && r.error)) return;
  // No stats row at all (claim said 'none'), or it already holds `back`: nothing to restore.
  const row = rowsOf(await st.select('stats', { order_id: Number(orderId) }, { limit: 1 }))[0];
  if (!row || String(row.status) === String(back)) return;
  ok(r, 'order stats restore');
}

// Read, decide, claim, act. decide(order) returns null (nothing to do) or {to, run}. Returns 'done', or 'retry'
// when another request holds the order (lost claim: its status save hasn't landed yet) or run failed: the caller
// queues the event (payment-retry.js) so it runs later in a fresh request. Never forces a claim.
async function transition(rp, data, decide, name) {
  const order = await orderFor(rp, data);
  if (!order) {
    await rp.log(name + ' ignored: order or key mismatch for #' + Number(data && data.order_id), 'warning');
    return 'done';
  }
  const plan = await decide(order);
  if (!plan) return 'done';
  const c = await claim(rp, order, plan.to);
  if (c === 'lost') return 'retry';
  if (c === 'none') await rp.log(name + ': order #' + order.id + ' has no stats row; updated without the atomic claim', 'warning');
  try {
    await plan.run(order);
  } catch (e) {
    await rp.log(name + ': order #' + order.id + ' not updated: ' + String((e && e.message) || e).slice(0, 300), 'error');
    return 'retry';
  }
  return 'done';
}

module.exports = { recordPayment, applyDiscount, orderFor, awaiting, transition, unclaim };
