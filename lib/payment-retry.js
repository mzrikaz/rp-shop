// Payment events that couldn't be applied now (the order was being changed by another request, or saving failed)
// run again as a background job. The job carries only a random token; the event itself waits in the plugin's own
// table payment_retries, so firing the job hook from elsewhere can't inject a payment.
const { rowsOf, ok } = require('./util.js');

const TABLE = 'payment_retries';
const HOOK = 'rpshop_payment_retry';
const NO_PAGES = { affectsPages: false };
// Pauses between runs (seconds); the run after the last pause is the last one, then the admins are told.
const BACKOFF = [10, 60, 300, 900, 3600];
const MAX_TRIES = BACKOFF.length + 1;
const KEEP_SECONDS = 7 * 86400;
const FIELDS = ['gateway', 'order_key', 'transaction_id', 'amount', 'currency', 'message', 'captured_amount', 'discount_label', 'status', 'reason', 'authorization_token', 'partial_capture', 'refund_id', 'dispute_id', 'needs_response', 'review_id', 'closed_reason', 'payment_intent'];

async function ensure(rp) {
  ok(await rp.db.createTable(TABLE, { token: 'string', ukey: 'string', kind: 'string', data: 'json', tries: 'int', created: 'int' }, ['token', 'ukey', 'created']), 'create payment retries table');
}
async function withTable(rp, op) {
  const r = await op();
  if (!(r && r.error)) return r;
  await ensure(rp);
  return op();
}

const now = () => Math.floor(Date.now() / 1000);
// Only the contract's fields, as bounded strings.
function clean(data) {
  const out = { order_id: Number(data && data.order_id) || 0 };
  for (const k of FIELDS) out[k] = String((data && data[k]) === undefined || (data && data[k]) === null ? '' : data[k]).slice(0, 250);
  return out;
}

// One waiting row per event (kind + order + payment ID): a repeated webhook while it waits adds nothing.
async function push(rp, kind, data, why) {
  const d = clean(data);
  // Refunds: one row per refund (an order can have several outside refunds waiting).
  // Disputes: one row per dispute and status (opened then closed can both wait).
  // Refund and dispute ids before the payment ID, so a long payment ID can't cut them off.
  const ukey = (kind + ':' + d.order_id + (d.refund_id ? ':' + d.refund_id : '') + (d.dispute_id ? ':' + d.dispute_id + ':' + d.status : '') + (d.review_id ? ':' + d.review_id + ':' + d.status : '') + ':' + d.transaction_id).slice(0, 190);
  const token = rp.randomToken(24).replace(/[^A-Za-z0-9]/g, '').slice(0, 24);
  // Never throws: a payment that can't be stored or queued is reported to the admins instead of lost silently.
  try {
    const have = rowsOf(await withTable(rp, () => rp.db.select(TABLE, { ukey }, { limit: 1 })));
    if (have.length) return;
    ok(await rp.db.insert(TABLE, { token, ukey, kind, data: d, tries: 0, created: now() }, NO_PAGES), 'payment retry');
    // unique per row: a finished job never blocks a later one for the same event.
    await rp.queue.push(HOOK, [token], { attempts: MAX_TRIES, backoff: BACKOFF, delay: BACKOFF[0], unique: 'pay-' + token });
  } catch (e) {
    try {
      await rp.db.delete(TABLE, { token }, NO_PAGES);
    } catch (x) {
      // nothing stored
    }
    try {
      await rp.log('order #' + d.order_id + ': payment ' + kind + ' could not be queued: ' + String((e && e.message) || e).slice(0, 200), 'error');
      await rp.notifyAdmins('Payment update not applied', 'A payment update (' + kind + ') for order #' + d.order_id + ' could not be applied or queued. Check the order and your payment account.', rp.adminUrl('page?page=rp-shop-orders&order=' + d.order_id), 'rp-shop');
    } catch (x) {
      // the host is failing too: nothing more to do here
    }
    return;
  }
  try {
    await rp.log('order #' + d.order_id + ': payment ' + kind + ' queued to run again (' + String(why).slice(0, 100) + ')', 'info');
  } catch (x) {
    // queued; the log line is optional
  }
}

// handlers: {complete, pending, failed} -> async (data) => 'done' | 'retry'.
function register(rp, handlers) {
  rp.addAction(HOOK, async (token) => {
    // Fired by another plugin: ignored (the queue worker runs it with no sender or as rp-shop).
    const by = (rp.context() || {}).fired_by;
    if (by && by !== 'rp-shop') {
      await rp.log('payment retry ignored: fired by ' + String(by).slice(0, 40), 'warning');
      return;
    }
    const t = String(token || '');
    if (!/^[A-Za-z0-9]{8,24}$/.test(t)) return;
    // Old rows (finished jobs' leftovers, failed jobs) go: bounded table.
    await rp.db.delete(TABLE, { created: { '<': now() - KEEP_SECONDS } }, NO_PAGES);
    const row = rowsOf(await withTable(rp, () => rp.db.select(TABLE, { token: t }, { limit: 1 })))[0];
    if (!row || !Object.prototype.hasOwnProperty.call(handlers, row.kind)) return;
    let data;
    try {
      data = typeof row.data === 'string' ? JSON.parse(row.data) : row.data;
    } catch (e) {
      data = null;
    }
    if (!data || typeof data !== 'object') {
      await rp.db.delete(TABLE, { token: t }, NO_PAGES);
      await rp.log('payment retry row unreadable, dropped', 'error');
      return;
    }
    const tries = (Number(row.tries) || 0) + 1;
    // Also the last try once the whole backoff has passed (a lost counter must not skip the admin notice).
    const last = tries >= MAX_TRIES || now() - (Number(row.created) || 0) >= BACKOFF.reduce((a, b) => a + b, 0) + 60;
    const u = await rp.db.update(TABLE, { token: t }, { tries }, NO_PAGES);
    if (u && u.error) await rp.log('payment retry: try count not saved', 'warning');
    let r;
    try {
      r = await handlers[row.kind](data);
    } catch (e) {
      await rp.log('payment retry for order #' + Number(data.order_id) + ' failed: ' + String((e && e.message) || e).slice(0, 200), 'error');
      r = 'retry';
    }
    if (r !== 'retry') {
      await rp.db.delete(TABLE, { token: t }, NO_PAGES);
      return;
    }
    if (last) {
      // Last try: the row goes, so the same event arriving later can be queued again.
      await rp.db.delete(TABLE, { token: t }, NO_PAGES);
      await rp.notifyAdmins('Payment update not applied', 'A payment update (' + row.kind + ') for order #' + Number(data.order_id) + ' could not be applied after several tries. Check the order and your payment account.', rp.adminUrl('page?page=rp-shop-orders&order=' + Number(data.order_id)), 'rp-shop');
    }
    throw new Error('order #' + Number(data.order_id) + ' still busy');
  });
}

module.exports = { ensure, push, register, TABLE };
