// Refunds made outside RP Shop (in the gateway's own dashboard), reported by the gateway plugin with
// action rpshop_payment_refunded ({gateway, order_id, transaction_id, refund_id, amount 'n.nn', currency, reason?}).
// The sender is checked in payment-events-register.js (trusted: fired_by === the gateway's plugin).
// Recorded like a gateway refund from the order screen (refunds.record, payment true, no lines, no restock), once per
// refund_id (_rps_gateway_refund_id on the refund post). A refund from the order screen also comes back by webhook:
// its refund_id is already recorded, so it is skipped. Returns 'done' or 'retry' (another refund of the order running).
const orders = require('./orders.js');
const notes = require('./order-notes.js');
const refunds = require('./refunds.js');
const emails = require('./emails.js');
const { state, lockTable, liveLocks, LOCK_TABLE, isHold, sentCents } = require('./refund-run.js');
const { toCents, centsToDecimal, field, ok } = require('./util.js');

const NO_PAGES = { affectsPages: false };
const RUNNING = 600;
const REFUND_ID_RE = /^[A-Za-z0-9._-]{1,100}$/;
const AMOUNT_RE = /^\d{1,9}(\.\d{1,2})?$/;
const now = () => Math.floor(Date.now() / 1000);
const errText = (e) => String((e && e.message) || e).slice(0, 300);

async function note(rp, orderId, text) {
  try {
    const t = await orders.siteTimes(rp);
    await notes.add(rp, orderId, text, 'RP Shop', 'system', t.local);
  } catch (e) { await rp.log('order #' + orderId + ' refund note not saved: ' + errText(e), 'warning'); }
}

async function title(rp, id) {
  try {
    const gw = require('./gateways.js');
    const g = gw.byId(await gw.available(rp), id);
    return g ? g.title : id;
  } catch (e) { return id; }
}

// Removes the hold row (an order-screen gateway refund with no clear answer) for exactly this amount; older rows
// without an amount ('hold') count as a match. Other holds stay. True when one was removed.
async function clearHolds(rp, orderId, cents) {
  try {
    const row = (await liveLocks(rp, orderId)).find((r) => isHold(r.kind) && (r.kind === 'hold' || r.kind === 'hold:' + cents));
    if (!row) return false;
    const d = await rp.db.delete(LOCK_TABLE, { token: row.token }, NO_PAGES);
    return !(d && d.error);
  } catch (e) { return false; }
}

async function external(rp, s, data) {
  const orderId = Number(data && data.order_id) || 0;
  const refundId = String((data && data.refund_id) || '');
  const amount = String((data && data.amount) || '');
  if (!orderId || !REFUND_ID_RE.test(refundId) || !AMOUNT_RE.test(amount)) {
    await rp.log('outside refund ignored: missing order, refund ID or amount', 'warning');
    return 'done';
  }
  const order = await orders.get(rp, orderId);
  // Only the order this gateway took the payment for, and only that payment.
  if (!order || String(order.meta._payment_method || '') !== String(data.gateway) || !order.meta._transaction_id || String(order.meta._transaction_id) !== String(data.transaction_id || '')) {
    await rp.log('outside refund ' + refundId + ' ignored: order #' + orderId + ' not paid with that payment', 'warning');
    return 'done';
  }
  if (String(data.currency || '').toUpperCase() !== String(order.meta._order_currency || s.currency).toUpperCase()) {
    await rp.log('outside refund ' + refundId + ' for order #' + orderId + ' ignored: other currency', 'warning');
    return 'done';
  }
  const gwTitle = await title(rp, String(data.gateway));
  // Gateway amounts are 2-decimal (as refund-run sends them); into store minor units the same way back.
  const cents = toCents(centsToDecimal(toCents(amount, 2), 2), s.decimals);
  if (cents <= 0) return 'done';
  // A report already found unrecordable (repeated webhooks): no second note or notice.
  if (String(order.meta._rps_last_ext_refund_skip || (await rp.getPostMeta(order.id, '_rps_last_ext_refund_skip')) || '') === refundId) return 'done';

  // Same lock as refunds from the order screen: one refund per order at a time.
  const token = rp.randomToken(24).replace(/[^A-Za-z0-9]/g, '').slice(0, 24);
  const t = now();
  await lockTable(rp, () => rp.db.delete(LOCK_TABLE, { expires: { '<': t } }, NO_PAGES));
  ok(await rp.db.insert(LOCK_TABLE, { order_id: order.id, token, expires: t + RUNNING, kind: 'run' }, NO_PAGES), 'refund lock');
  const release = async () => { try { await rp.db.delete(LOCK_TABLE, { token }, NO_PAGES); } catch (e) { /* expires by itself */ } };
  try {
    const first = (await liveLocks(rp, order.id)).find((r) => r.kind === 'run');
    // A refund from the order screen is running: it may be this very refund. Run again later.
    if (!first || first.token !== token) return 'retry';
    const list = await refunds.list(rp, order, s.decimals);
    if (list.refunds.some((r) => r.gateway_refund_id === refundId)) return 'done';
    const amountText = centsToDecimal(cents, s.decimals) + ' ' + String(order.meta._order_currency || s.currency);
    // Staff may have refunded in the provider and also recorded it here by hand (the order screen tells them to after
    // an unclear answer): a manual refund of the same amount within 30 days, not yet claimed, is this refund.
    const recent = Date.now() - 30 * 86400000;
    const manual = list.refunds.find((r) => !r.payment && !r.gateway_refund_id && sentCents(s, r.cents) === cents && Date.parse(String(r.date || '').replace(' ', 'T')) >= recent);
    if (manual) {
      const w = await rp.updatePostMeta(manual.id, '_rps_gateway_refund_id', refundId);
      if (w && w.error) { await rp.log('refund #' + manual.id + ': gateway refund ID not saved: ' + errText(w.error), 'warning'); return 'retry'; }
      await clearHolds(rp, order.id, cents);
      await note(rp, order.id, gwTitle + ' refund ' + refundId + ' (' + amountText + ') matches manual refund #' + manual.id + ': not recorded again.');
      // Two different refunds of the same amount would also match: staff check.
      await rp.notifyAdmins('Refund matched a manual refund', 'Order #' + order.id + ': ' + gwTitle + ' refund ' + refundId + ' (' + amountText + ') was taken as manual refund #' + manual.id + '. If they are two different refunds, record the second by hand.', rp.adminUrl('page?page=rp-shop-orders&order=' + order.id), 'rp-shop-refund');
      return 'done';
    }
    const st = state(s, order, list);
    const link = rp.adminUrl('page?page=rp-shop-orders&order=' + order.id);
    if (!st.ok || cents > st.remaining) {
      await rp.updatePostMeta(order.id, '_rps_last_ext_refund_skip', refundId);
      // Already fully refunded here, or more than is left: nothing recorded, staff check it.
      await note(rp, order.id, gwTitle + ' reports a refund of ' + amountText + ' (refund ID ' + refundId + ') that could not be recorded here: ' + (st.ok ? 'it is more than is left to refund.' : st.why));
      await rp.notifyAdmins('Refund not recorded', 'Order #' + order.id + ': ' + gwTitle + ' refunded ' + amountText + ', but RP Shop could not record it. Check the order.', link, 'rp-shop-refund');
      return 'done';
    }
    const reason = field(data.reason, 300);
    const times = await orders.siteTimes(rp);
    let id;
    try {
      id = await refunds.record(rp, s, order, { cents, reason, by: 0, payment: true, gateway_refund_id: refundId, lines: [] }, times);
    } catch (e) {
      await rp.log('outside refund ' + refundId + ' for order #' + order.id + ' not recorded: ' + errText(e), 'error');
      return 'retry';
    }
    // An earlier order-screen refund with no clear answer was probably this one: its day-long block goes.
    if (await clearHolds(rp, order.id, cents)) await note(rp, order.id, 'The earlier refund through ' + gwTitle + ' that had no clear answer is now recorded (refund ID ' + refundId + '). Do not record it again by hand.');
    const full = list.total + cents >= st.paid;
    await note(rp, order.id, 'Refunded ' + amountText + ' in ' + gwTitle + ' (outside RP Shop). Refund #' + id + '. ' + gwTitle + ' refund ID: ' + refundId + '.' + (reason ? ' Reason: ' + reason : ''));
    if (full) {
      try { await orders.setStatus(rp, order, 'wc-refunded', {}, 'RP Shop'); } catch (e) { await rp.log('order #' + order.id + ' not set to refunded: ' + errText(e), 'error'); }
    }
    try {
      await emails.orderRefunded(rp, s, order, await orders.items(rp, order.id), { cents, full, reason });
    } catch (e) {
      await rp.log('refund email for order #' + order.id + ' failed: ' + require('./email-config.js').scrub(errText(e)), 'warning');
    }
    return 'done';
  } finally {
    await release();
  }
}

module.exports = { external };
