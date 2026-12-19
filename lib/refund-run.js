// Refund from the order screen (orders-page.js action 'refund'; caller checked edit_shop_orders, the core the nonce).
// Order: check input -> lock (one refund at a time per order) -> gateway (when chosen) -> record (refunds.js) ->
// restock -> status (full: Refunded) -> notes -> customer email.
// Contract: filter rpshop_gateway_refund ({handled: false, ok: false, message: ''}, gatewayId,
//   {order_id, transaction_id, amount 'n.nn', currency, reason}): the gateway checks gatewayId is its own,
//   context().fired_by === 'rp-shop' and edit_shop_orders, calls its provider, returns {handled: true, gateway
//   (=== gatewayId), ok, message, refund_id (when ok, REFUND_ID_RE), unknown?}. Only ok === true with both records
//   the refund; ok without them, unknown (or a throw) records nothing and blocks gateway refunds of that order for a
//   day (it may have gone through: staff check the provider, then record it manually).
const orders = require('./orders.js');
const notes = require('./order-notes.js');
const refunds = require('./refunds.js');
const emails = require('./emails.js');
const { canRefund } = require('./gateways.js');
const { toCents, centsToDecimal, parseMoney, field, rowsOf, ok } = require('./util.js');
const { formatPrice } = require('./settings.js');

const TABLE = 'refund_locks';
const NO_PAGES = { affectsPages: false };
const RUNNING = 600;
const HOLD = 86400;
const REFUNDABLE = ['wc-processing', 'wc-completed', 'wc-on-hold'];
const now = () => Math.floor(Date.now() / 1000);
const errText = (e) => String((e && e.message) || e).slice(0, 300);
const REFUND_ID_RE = /^[A-Za-z0-9._-]{1,100}$/;
// Hold rows: 'hold:<cents>' (0.25.0, the amount asked) or plain 'hold' (older rows).
const isHold = (kind) => kind === 'hold' || String(kind || '').startsWith('hold:');
// Store minor units -> what the gateway was sent (2 decimals) -> back to store units. Used for hold keys and for
// matching gateway reports, so 3-decimal stores compare like for like.
const sentCents = (s, cents) => toCents(centsToDecimal(toCents(centsToDecimal(cents, s.decimals), 2), 2), s.decimals);

async function table(rp, op) {
  const r = await op();
  if (!(r && r.error)) return r;
  ok(await rp.db.createTable(TABLE, { order_id: 'int', token: 'string', expires: 'int', kind: 'string' }, ['order_id', 'expires']), 'create refund_locks table');
  return op();
}
async function live(rp, orderId) {
  const r = await rp.db.select(TABLE, { order_id: Number(orderId), expires: { '>=': now() } }, { orderBy: 'id', order: 'asc', limit: 20 });
  return r && r.error ? [] : rowsOf(r);
}

// Can this order be refunded, and how much is left? {ok, why?, remaining (cents), paid (cents)}
function state(s, order, list) {
  const paid = toCents(order.meta._order_total || 0, s.decimals);
  const remaining = Math.max(0, paid - list.total);
  // refunds.list reads at most 50 refunds: past that the total could be short, so no more refunds here.
  if (list.capped) return { ok: false, paid, remaining, why: 'This order has too many refunds to check here. Refund it in your payment account and add a note.' };
  if (!REFUNDABLE.includes(order.status) || (order.status === 'wc-on-hold' && !order.meta._paid_date && !order.meta._date_paid)) {
    return { ok: false, paid, remaining, why: order.status === 'wc-refunded' ? 'This order is refunded.' : 'Refunds are for paid orders (Processing, Completed, or On hold after payment).' };
  }
  if (remaining <= 0) return { ok: false, paid, remaining, why: 'This order is fully refunded.' };
  return { ok: true, paid, remaining };
}

// Per line: what may still be refunded. lines: order items; list: refunds.list().
function refundable(s, lines, list) {
  return lines.filter((l) => l.type === 'line_item').map((l) => {
    const qty = Math.max(0, Math.floor(Number(l.meta._qty) || 0));
    const total = toCents(l.meta._line_total || 0, s.decimals) + toCents(l.meta._line_tax || 0, s.decimals);
    const done = list.byItem[l.id] || { qty: 0, cents: 0 };
    return { line: l, qty, total, tax: toCents(l.meta._line_tax || 0, s.decimals), qtyLeft: Math.max(0, qty - done.qty), centsLeft: Math.max(0, total - done.cents) };
  });
}

// Reads and checks the form. Returns {error} or {cents, reason, restock, method, lines: [{line, qty, cents, tax}]}.
function readForm(s, post, rows, st) {
  const lines = [];
  for (const r of rows) {
    const qRaw = field(post['refund_qty_' + r.line.id], 6);
    const aRaw = field(post['refund_amt_' + r.line.id], 20);
    if (!qRaw && !aRaw) continue;
    if (qRaw && !/^\d{1,4}$/.test(qRaw)) return { error: r.line.name + ': quantity must be a whole number.' };
    const qty = Number(qRaw || '0');
    if (qty > r.qtyLeft) return { error: r.line.name + ': at most ' + r.qtyLeft + ' left to refund.' };
    let cents = parseMoney(aRaw, s.decimals);
    if (Number.isNaN(cents)) return { error: r.line.name + ': enter the refund amount as a number.' };
    // Quantity without an amount: the unit price paid (incl. tax) times the quantity, capped at what is left.
    if (cents === null) cents = r.qty ? Math.min(r.centsLeft, Math.round((r.total / r.qty) * qty)) : 0;
    if (cents > r.centsLeft) return { error: r.line.name + ': at most ' + formatPrice(s, r.centsLeft) + ' left to refund.' };
    if (!qty && !cents) continue;
    // Tax part in the same ratio as the paid line.
    const tax = r.total > 0 ? Math.round((cents * r.tax) / r.total) : 0;
    lines.push({ line: r.line, qty, cents, tax });
  }
  const sum = lines.reduce((n, l) => n + l.cents, 0);
  let cents = parseMoney(field(post.refund_amount, 20), s.decimals);
  if (Number.isNaN(cents)) return { error: 'Refund amount: enter a number, for example ' + centsToDecimal(Math.min(st.remaining, 150050), s.decimals) + '.' };
  if (cents === null) cents = sum;
  if (cents <= 0) return { error: 'Enter a refund amount, or quantities and amounts per item.' };
  if (cents < sum) return { error: 'The refund amount is less than the item amounts (' + formatPrice(s, sum) + ').' };
  if (cents > st.remaining) return { error: 'You can refund at most ' + formatPrice(s, st.remaining) + '.' };
  if (post.refund_confirm !== '1') return { error: 'Tick the box to confirm the refund.' };
  const method = post.refund_method === 'gateway' ? 'gateway' : 'manual';
  return { cents, sum, lines, method, restock: post.refund_restock === '1', reason: field(post.refund_reason, 500) };
}

// What the form was drawn with: number and total of refunds so far.
const stateKey = (list) => list.refunds.length + ':' + list.total;

async function note(rp, orderId, text, by) {
  try {
    const t = await orders.siteTimes(rp);
    await notes.add(rp, orderId, text, by, 'system', t.local);
  } catch (e) { await rp.log('order #' + orderId + ' refund note not saved: ' + errText(e), 'warning'); }
}

// Returns {ok, message} for the flash.
async function run(rp, s, orderId, post, by) {
  const order = await orders.get(rp, Number(orderId));
  if (!order) return { ok: false, message: 'That order no longer exists.' };
  const lines = await orders.items(rp, order.id);
  const list = await refunds.list(rp, order, s.decimals);
  const st = state(s, order, list);
  if (!st.ok) return { ok: false, message: st.why };
  // The form carries the refunds it was drawn with: a resubmitted form (reload after a refund) is refused.
  if (String(post.refund_state || '') !== stateKey(list)) return { ok: false, message: 'No refund made: the refunds of this order changed since the page was opened (a reload can send the form again). Check the refunds below and try again if needed.' };
  const f = readForm(s, post, refundable(s, lines, list), st);
  if (f.error) return { ok: false, message: 'No refund made. ' + f.error };
  const gw = String(order.meta._payment_method || '');
  const gateway = f.method === 'gateway' ? await canRefund(rp, gw) : null;
  if (f.method === 'gateway' && !gateway) return { ok: false, message: 'No refund made. This payment method cannot refund from here: record a manual refund instead.' };
  const currency = String(order.meta._order_currency || s.currency);
  const amountText = centsToDecimal(f.cents, s.decimals) + ' ' + currency;

  // Lock: insert, then the lowest running row for the order wins (two clicks at once: one proceeds).
  const token = rp.randomToken(24).replace(/[^A-Za-z0-9]/g, '').slice(0, 24);
  const t = now();
  await table(rp, () => rp.db.delete(TABLE, { expires: { '<': t } }, NO_PAGES));
  ok(await rp.db.insert(TABLE, { order_id: order.id, token, expires: t + RUNNING, kind: 'run' }, NO_PAGES), 'refund lock');
  const rows = await live(rp, order.id);
  const first = rows.find((r) => r.kind === 'run');
  const release = async () => { try { await rp.db.delete(TABLE, { token }, NO_PAGES); } catch (e) { /* expires by itself */ } };
  // Only gateway refunds stay blocked (a day); a manual record is still possible after checking the provider.
  // held: from the first hold() on, finally never releases (a failed hold keeps the running row, which blocks
  // every refund of the order until it expires: safer than no lock after an unknown outcome).
  let held = false;
  const hold = async () => {
    held = true;
    try {
      ok(await rp.db.update(TABLE, { token }, { expires: now() + HOLD, kind: 'hold:' + sentCents(s, f.cents) }, NO_PAGES), 'refund hold');
      return true;
    } catch (e) {
      await rp.log('order #' + order.id + ' refund hold not saved (running lock kept): ' + errText(e), 'error');
      return false;
    }
  };
  if (!first || first.token !== token) { await release(); return { ok: false, message: 'Another refund for this order is running. Reload the page and check the refunds before trying again.' }; }
  if (gateway && rows.some((r) => isHold(r.kind))) { await release(); return { ok: false, message: 'A refund through ' + gateway.title + ' had no clear answer within the last day. Check your payment account; if it went through, record it as a manual refund.' }; }

  try {
    // Re-read under the lock: a refund that finished just before changes what is left.
    const again = await refunds.list(rp, order, s.decimals);
    if (again.total !== list.total) return { ok: false, message: 'The order changed while you were filling in the form. Reload the page and try again.' };

    let payment = false;
    let gwMessage = '';
    let gwRefundId = '';
    if (gateway) {
      // Extended before the call: if this request dies or hangs inside the gateway, the running row stays a day and
      // blocks every refund of the order (no manual one racing it either). Unknown outcome: becomes 'hold' (only
      // gateway refunds blocked). Released on a clear outcome (refused, or refunded and recorded).
      ok(await rp.db.update(TABLE, { token }, { expires: now() + HOLD }, NO_PAGES), 'refund lock');
      let r;
      try {
        r = await rp.applyFilters('rpshop_gateway_refund', { handled: false, ok: false, message: '' }, gateway.id, {
          order_id: order.id, transaction_id: String(order.meta._transaction_id || ''),
          amount: centsToDecimal(toCents(centsToDecimal(f.cents, s.decimals), 2), 2), currency, reason: f.reason,
        });
      } catch (e) {
        await rp.log('refund for order #' + order.id + ' failed in the payment method: ' + errText(e), 'error');
        r = { handled: true, gateway: gateway.id, ok: false, unknown: true };
      }
      let handled = !!(r && r.handled === true);
      gwMessage = field(r && r.message, 300);
      // The answer must name the gateway asked (another listener can't answer for it). A success without the echo or
      // a valid refund_id may still have moved money: treated as unknown, never recorded.
      if (handled && r.gateway !== gateway.id) {
        if (r.ok === true || r.unknown === true) {
          await rp.log('refund for order #' + order.id + ': ok/unknown answer without gateway ' + gateway.id + ' echo; held', 'error');
          r = { handled: true, ok: false, unknown: true };
        } else handled = false;
      } else if (handled && r.ok === true && !(typeof r.refund_id === 'string' && REFUND_ID_RE.test(r.refund_id))) {
        await rp.log('refund for order #' + order.id + ': ok answer from ' + gateway.id + ' without a valid refund_id; held', 'error');
        r = { handled: true, ok: false, unknown: true };
      }
      if (!handled || r.ok !== true) {
        if (!handled || r.unknown === true) {
          if (!handled) { await release(); return { ok: false, message: gateway.title + ' did not handle the refund. Nothing was recorded.' }; }
          await hold();
          await note(rp, order.id, 'Refund of ' + amountText + ' through ' + gateway.title + ': no clear answer. Nothing was recorded. Check the payment account.' + (gwMessage ? '\n' + gwMessage : ''), by);
          return { ok: false, message: 'No clear answer from ' + gateway.title + '. Nothing was recorded. Check your payment account before trying again (refunds through ' + gateway.title + ' are blocked for this order for a day).' };
        }
        await release();
        await note(rp, order.id, 'Refund of ' + amountText + ' through ' + gateway.title + ' failed.' + (gwMessage ? '\n' + gwMessage : ''), by);
        return { ok: false, message: 'Refund failed' + (gwMessage ? ': ' + gwMessage : '.') };
      }
      payment = true;
      gwRefundId = r.refund_id;
    }

    const userId = Number((((rp.context() || {}).user) || {}).id) || 0;
    const times = await orders.siteTimes(rp);
    let refundId;
    try {
      refundId = await refunds.record(rp, s, order, { cents: f.cents, reason: f.reason, by: userId, payment, gateway_refund_id: gwRefundId, lines: f.lines }, times);
    } catch (e) {
      await rp.log('refund for order #' + order.id + ' not recorded: ' + errText(e), 'error');
      if (payment) {
        await hold();
        await note(rp, order.id, gateway.title + ' refunded ' + amountText + ', but the refund could not be recorded here. Record it again as a manual refund.', by);
        await rp.notifyAdmins('Refund not recorded', 'Order #' + order.id + ': ' + gateway.title + ' refunded ' + amountText + ' but RP Shop could not record it. Record it as a manual refund.', rp.adminUrl('page?page=rp-shop-orders&order=' + order.id), 'rp-shop-refund');
        return { ok: false, message: gateway.title + ' refunded ' + amountText + ', but it could not be recorded. Record it now as a manual refund (do not refund through ' + gateway.title + ' again). See Tools › Logs.' };
      }
      return { ok: false, message: 'The refund could not be recorded. Nothing was changed; see Tools › Logs.' };
    }
    // Refunded and recorded: the hold (gateway) is no longer needed.
    if (payment) await release();

    const stockNotes = f.restock ? await refunds.restock(rp, f.lines.filter((l) => l.qty > 0), s.decimals).catch(async (e) => { await rp.log('order #' + order.id + ' restock: ' + errText(e), 'warning'); return ['Stock not increased: see Tools › Logs.']; }) : [];
    const full = list.total + f.cents >= st.paid;
    await note(rp, order.id, (payment ? 'Refunded ' + amountText + ' through ' + gateway.title + '.' : 'Manual refund of ' + amountText + ' recorded (money returned outside RP Shop).') + (f.reason ? ' Reason: ' + f.reason : '') + ' Refund #' + refundId + '.' + (gwRefundId ? ' ' + gateway.title + ' refund ID: ' + gwRefundId + '.' : '') + (gwMessage ? '\n' + gwMessage : '') + (stockNotes.length ? '\n' + stockNotes.join('\n') : ''), by);
    if (full) {
      try { await orders.setStatus(rp, order, 'wc-refunded', {}, by); } catch (e) { await rp.log('order #' + order.id + ' not set to refunded: ' + errText(e), 'error'); }
    }
    try {
      await emails.orderRefunded(rp, s, order, lines, { cents: f.cents, full, reason: f.reason });
    } catch (e) {
      await rp.log('refund email for order #' + order.id + ' failed: ' + require('./email-config.js').scrub(errText(e)), 'warning');
    }
    return { ok: true, message: (full ? 'Order fully refunded: ' : 'Partial refund recorded: ') + amountText + '.' + (payment ? '' : ' Remember to return the money in your payment account.') };
  } finally {
    // A held lock (unknown outcome, or a hold that failed to save) stays; a running one ends with this request.
    if (!held) {
      const mine = (await live(rp, order.id)).find((r) => r.token === token);
      if (mine && mine.kind === 'run') await release();
    }
  }
}

// Lock helpers shared with refund-external.js (same table: a refund from the order screen and one reported by the
// gateway never run at once for an order).
module.exports = { run, state, refundable, stateKey, REFUNDABLE, lockTable: table, liveLocks: live, LOCK_TABLE: TABLE, isHold, sentCents };
