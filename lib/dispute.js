// Disputes (chargebacks) a payment gateway reports: action rpshop_payment_disputed ({gateway, order_id, order_key,
// transaction_id (the order's _transaction_id), dispute_id, status 'opened'|'won'|'lost'|'closed', amount 'n.nn',
// currency, reason?, needs_response? '1'}). Sender checked in payment-events-register.js (trusted); order, key and
// gateway checked by payment-events.transition (orderFor), which also claims the order atomically.
// As WooCommerce Stripe Gateway did: opened -> On hold (the status before kept in _rps_status_before_dispute);
// won or closed (an inquiry ended) -> back to that status once no other dispute of the order is open; lost -> Failed,
// marked _rps_dispute_lost (the order is never payable again and a later report of its old payment is refused:
// payment-events-register complete(), order-views, account). Orders cancelled, refunded or not paid get a note only.
// Open and closed dispute ids are kept in _rps_disputes {open, closed} (10 each): a late "opened" event for a dispute
// already closed is ignored.
const orders = require('./orders.js');
const notes = require('./order-notes.js');
const ev = require('./payment-events.js');
const { field } = require('./util.js');

const DISPUTE_RE = /^(dp|du)_[A-Za-z0-9]{6,80}$/;
const STATUSES = ['opened', 'won', 'lost', 'closed'];
const BACK_TO = ['wc-processing', 'wc-completed'];
const NOTE_ONLY = ['wc-cancelled', 'wc-refunded', 'wc-failed', 'wc-pending'];
const errText = (e) => String((e && e.message) || e).slice(0, 200);

async function note(rp, orderId, text, by) {
  try {
    const t = await orders.siteTimes(rp);
    await notes.add(rp, orderId, text, by, 'system', t.local);
  } catch (e) { await rp.log('order #' + orderId + ' dispute note not saved: ' + errText(e), 'warning'); }
}

// Status save after a won claim; a failed save puts the stats row back so the retry can claim again.
async function save(rp, order, to, by) {
  try {
    await orders.setStatus(rp, order, to, {}, by);
  } catch (e) {
    try {
      const now = await orders.get(rp, order.id);
      await ev.unclaim(rp, order.id, to, now ? now.status : order.status);
    } catch (x) { await rp.log('order #' + order.id + ' stats status not restored', 'error'); }
    throw e;
  }
}

// The order's dispute record {open: [ids], closed: [ids]} (bounded lists; unreadable = empty).
async function record(rp, orderId) {
  let v = await rp.getPostMeta(orderId, '_rps_disputes');
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch (e) { v = null; } }
  const list = (x) => (Array.isArray(x) ? x.map(String).filter((s) => DISPUTE_RE.test(s)).slice(-10) : []);
  return { open: list(v && v.open), closed: list(v && v.closed) };
}
async function keep(rp, orderId, rec) {
  const w = await rp.updatePostMeta(orderId, '_rps_disputes', JSON.stringify({ open: rec.open.slice(-10), closed: rec.closed.slice(-10) }));
  if (w && w.error) throw new Error('dispute record not saved');
}

async function disputed(rp, data) {
  const id = String((data && data.dispute_id) || '');
  const status = String((data && data.status) || '');
  if (!DISPUTE_RE.test(id) || !STATUSES.includes(status)) {
    await rp.log('payment dispute ignored: bad dispute id or status', 'warning');
    return 'done';
  }
  const sig = id + '|' + status;
  return ev.transition(rp, data, async (order) => {
    const by = String(order.meta._payment_method_title || data.gateway);
    // Only the order's own payment.
    if (!order.meta._transaction_id || String(order.meta._transaction_id) !== String(data.transaction_id || '')) {
      await rp.log('dispute ' + id + ' ignored: order #' + order.id + ' was not paid with that payment', 'warning');
      return null;
    }
    if (String((await rp.getPostMeta(order.id, '_rps_dispute_last')) || '') === sig) return null;
    const rec = await record(rp, order.id);
    // A late "opened" for a dispute already closed (events can come out of order): nothing to do.
    if (status === 'opened' && (rec.closed.includes(id) || rec.open.includes(id))) return null;
    // A repeat of an older dispute's outcome (it is already closed and not open again): nothing to do.
    if (status !== 'opened' && rec.closed.includes(id) && !rec.open.includes(id)) return null;
    // Marked done only once applied (a lost claim is retried and must not find it marked); a failed mark only logs.
    const done = async () => {
      try {
        if (status === 'opened') { if (!rec.open.includes(id)) rec.open.push(id); } else { rec.open = rec.open.filter((x) => x !== id); if (!rec.closed.includes(id)) rec.closed.push(id); }
        await keep(rp, order.id, rec);
        await rp.updatePostMeta(order.id, '_rps_dispute_last', sig);
      } catch (e) { await rp.log('order #' + order.id + ': dispute ' + id + ' applied, record not saved: ' + errText(e), 'warning'); }
    };
    const amount = field(data.amount, 20) + ' ' + field(data.currency, 5);
    const link = rp.adminUrl('page?page=rp-shop-orders&order=' + order.id);
    const tell = (title, text) => rp.notifyAdmins(title, 'Order #' + order.id + ': ' + text, link, 'rp-shop');

    if (status === 'opened') {
      const head = 'A dispute (' + id + ', ' + amount + (data.reason ? ', reason: ' + field(data.reason, 40) : '') + ') was opened for this order.' + (data.needs_response === '1' ? ' A response is needed: answer it in your payment provider\'s dashboard before the deadline.' : '');
      if (NOTE_ONLY.includes(order.status) || order.status === 'wc-on-hold') {
        await done();
        await note(rp, order.id, head, by);
        await tell('Payment disputed', head);
        return null;
      }
      return {
        to: 'wc-on-hold',
        run: async (o) => {
          // The status this dispute interrupted (always the current one: an older value could be stale).
          const w = await rp.updatePostMeta(o.id, '_rps_status_before_dispute', o.status);
          // Not saved: the order stays on hold after a win (the safe side); said in the log.
          if (w && w.error) await rp.log('order #' + o.id + ': status before the dispute not saved', 'warning');
          await save(rp, o, 'wc-on-hold', by);
          await done();
          await note(rp, o.id, head, by);
          await tell('Payment disputed', head);
        },
      };
    }
    if (status === 'lost') {
      const head = 'The dispute ' + id + ' (' + amount + ') was lost or accepted: the payment was taken back. The order can no longer be paid.';
      // The mark must land: without it a Failed order would look payable again. A failed write throws (retried).
      const mark = async (o) => {
        const w = await rp.updatePostMeta(o.id, '_rps_dispute_lost', id);
        if (w && w.error) throw new Error('dispute lost mark not saved');
        try { await rp.deletePostMeta(o.id, '_rps_status_before_dispute'); } catch (e) { /* only read with on-hold */ }
      };
      if (NOTE_ONLY.includes(order.status)) {
        await mark(order);
        await done();
        await note(rp, order.id, head, by);
        await tell('Dispute lost', head);
        return null;
      }
      return {
        to: 'wc-failed',
        run: async (o) => {
          // Marked before the status: a Failed order without the mark would look payable again. A failed mark gives
          // back the claimed stats row so the retry can claim again.
          try {
            await mark(o);
          } catch (e) {
            try { await ev.unclaim(rp, o.id, 'wc-failed', o.status); } catch (x) { await rp.log('order #' + o.id + ' stats status not restored', 'error'); }
            throw e;
          }
          await save(rp, o, 'wc-failed', by);
          await done();
          await note(rp, o.id, head, by);
          await tell('Dispute lost', head);
        },
      };
    }
    // won, or an inquiry closed without a chargeback: back to the status before the dispute, once none is open.
    const head = status === 'won' ? 'The dispute ' + id + ' was resolved in your favour.' : 'The inquiry ' + id + ' was closed.';
    const before = String((await rp.getPostMeta(order.id, '_rps_status_before_dispute')) || '');
    const stillOpen = rec.open.filter((x) => x !== id);
    // A fraud review still open (review.js, 0.29.0): the order stays on hold; the approved review returns it to the
    // status this dispute interrupted.
    if (order.status === 'wc-on-hold' && BACK_TO.includes(before) && !stillOpen.length && (await rp.getPostMeta(order.id, '_rps_review_open'))) {
      const w = await rp.updatePostMeta(order.id, '_rps_status_before_review', before);
      if (w && w.error) await rp.log('order #' + order.id + ': status before the dispute not handed to the review (stays on hold after it)', 'warning');
      try { await rp.deletePostMeta(order.id, '_rps_status_before_dispute'); } catch (e) { /* only read with on-hold */ }
      await done();
      await note(rp, order.id, head + ' A fraud review of the payment is still open: the order stays on hold until it is approved.', by);
      return null;
    }
    if (order.status !== 'wc-on-hold' || !BACK_TO.includes(before) || stillOpen.length) {
      // No dispute left open: the saved status is spent (a later dispute must not restore an old one).
      if (!stillOpen.length) { try { await rp.deletePostMeta(order.id, '_rps_status_before_dispute'); } catch (e) { /* only read with on-hold */ } }
      await done();
      await note(rp, order.id, head + (stillOpen.length ? ' Another dispute of this order is still open: the order stays on hold.' : ''), by);
      return null;
    }
    return {
      to: before,
      run: async (o) => {
        await save(rp, o, before, by);
        try { await rp.deletePostMeta(o.id, '_rps_status_before_dispute'); } catch (e) { /* harmless: read only with on-hold */ }
        await done();
        await note(rp, o.id, head, by);
        // A fraud review approved while this dispute was open held back the customer's email: it goes now.
        await require('./review.js').sendHeldMail(rp, o.id);
      },
    };
  }, 'payment_disputed');
}

module.exports = { disputed };
