// Fraud reviews a payment gateway reports (Stripe Radar): action rpshop_payment_review ({gateway, order_id, order_key,
// transaction_id?, payment_intent?, review_id, status 'opened'|'closed', reason?, closed_reason?}). Sender checked in
// payment-events-register.js (trusted); order, key and gateway by payment-events.transition (orderFor), which also
// claims the order atomically when the status changes.
// As WooCommerce Stripe Gateway did: opened -> On hold (Processing or Completed before it; the status kept in
// _rps_status_before_review), a note and a notice. An order not paid yet keeps its status and gets the open review
// marked (_rps_review_open, its charge in _rps_review_charge), so the payment that follows goes On hold instead of
// Processing (payment-events-register complete(); the customer's processing email waits: _rps_review_mail 'due').
// closed with closed_reason 'approved' -> back to the status before (Processing when unknown), only while the order is
// On hold for this review and no dispute is open; the waiting customer email is sent then. Any other closed_reason
// (refunded, refunded_as_fraud, disputed, redacted) -> a note and a notice: the owner decides.
// Repeats: _rps_review_last ('id|status'); closed reviews never reopen (_rps_reviews_closed, 10); paths without a
// status change claim the event once with a unique meta (two reports at the same moment give one note).
const orders = require('./orders.js');
const notes = require('./order-notes.js');
const ev = require('./payment-events.js');
const { field } = require('./util.js');

const REVIEW_RE = /^prv_[A-Za-z0-9]{6,80}$/;
const PAID = ['wc-processing', 'wc-completed'];
const CLOSED = ['wc-cancelled', 'wc-refunded', 'wc-failed'];
const errText = (e) => String((e && e.message) || e).slice(0, 200);

async function note(rp, orderId, text, by) {
  try {
    const t = await orders.siteTimes(rp);
    await notes.add(rp, orderId, text, by, 'system', t.local);
  } catch (e) { await rp.log('order #' + orderId + ' review note not saved: ' + errText(e), 'warning'); }
}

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

// Any dispute of the order still open (dispute.js keeps them): the order then stays on hold.
async function disputeOpen(rp, orderId) {
  let v = await rp.getPostMeta(orderId, '_rps_disputes');
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch (e) { v = null; } }
  return !!(v && Array.isArray(v.open) && v.open.length);
}

async function closedList(rp, orderId) {
  let v = await rp.getPostMeta(orderId, '_rps_reviews_closed');
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch (e) { v = []; } }
  return Array.isArray(v) ? v.map(String).filter((x) => REVIEW_RE.test(x)).slice(-10) : [];
}

// The customer's processing email held back while the review was open: sent once, after approval.
async function sendHeldMail(rp, orderId) {
  if (String((await rp.getPostMeta(orderId, '_rps_review_mail')) || '') !== 'due') return;
  // Only for an order now Processing: staff may have completed it meanwhile (the completed email went then).
  const now = await orders.get(rp, orderId);
  if (!now || now.status !== 'wc-processing') {
    try { await rp.updatePostMeta(orderId, '_rps_review_mail', 'skipped'); } catch (e) { /* read only as 'due' */ }
    return;
  }
  // Claimed first: never twice.
  if (!(await rp.addPostMeta(orderId, '_rps_review_mail_sent', '1', true))) return;
  try {
    await rp.updatePostMeta(orderId, '_rps_review_mail', 'sent');
    const s = await require('./settings.js').load(rp);
    const order = await orders.get(rp, orderId);
    if (order) await require('./emails.js').processingToCustomer(rp, s, order, await orders.items(rp, orderId));
  } catch (e) { await rp.log('order #' + orderId + ': processing email after the review not sent: ' + errText(e), 'warning'); }
}

const reasonText = (r) => ({ rule: 'a Radar rule', manual: 'opened by hand', approved: 'approved', refunded: 'refunded', refunded_as_fraud: 'refunded as fraud', disputed: 'disputed', redacted: 'redacted', manual_review: 'held for review' })[String(r)] || field(r, 40) || 'not given';

async function reviewed(rp, data) {
  const id = String((data && data.review_id) || '');
  const status = String((data && data.status) || '');
  if (!REVIEW_RE.test(id) || (status !== 'opened' && status !== 'closed')) {
    await rp.log('payment review ignored: bad review id or status', 'warning');
    return 'done';
  }
  const sig = id + '|' + status;
  return ev.transition(rp, data, async (order) => {
    const by = String(order.meta._payment_method_title || data.gateway);
    const tx = field(data.transaction_id, 100);
    const pi = field(data.payment_intent, 100);
    const mine = String(order.meta._transaction_id || '');
    // A review of another payment than the order's (an older attempt): its own mark is cleared, nothing else.
    const otherPayment = !!(mine && (tx || pi) && mine !== tx && mine !== pi);
    if (String((await rp.getPostMeta(order.id, '_rps_review_last')) || '') === sig) return null;
    const closed = await closedList(rp, order.id);
    if (status === 'opened' && closed.includes(id)) return null;
    const open = String((await rp.getPostMeta(order.id, '_rps_review_open')) || '');
    const link = rp.adminUrl('page?page=rp-shop-orders&order=' + order.id);
    const tell = (title, text) => rp.notifyAdmins(title, 'Order #' + order.id + ': ' + text, link, 'rp-shop');
    const mark = async () => {
      try {
        await rp.updatePostMeta(order.id, '_rps_review_last', sig);
        if (status === 'closed' && !closed.includes(id)) await rp.updatePostMeta(order.id, '_rps_reviews_closed', JSON.stringify(closed.concat(id).slice(-10)));
      } catch (e) { await rp.log('order #' + order.id + ': review ' + id + ' applied, record not saved', 'warning'); }
    };
    // Paths without a status change: claimed once per review and status (the status claim covers the others).
    const once = async () => !!(await rp.addPostMeta(order.id, '_rps_rv_' + id.slice(4, 40) + '_' + status, '1', true));
    const clear = async (oid) => {
      for (const k of ['_rps_review_open', '_rps_review_charge', '_rps_status_before_review']) {
        try { await rp.deletePostMeta(oid, k); } catch (e) { await rp.log('order #' + oid + ': ' + k + ' not removed', 'warning'); }
      }
    };

    if (otherPayment) {
      if (!(await once())) return null;
      if (status === 'closed' && open === id) await clear(order.id);
      await mark();
      await note(rp, order.id, 'A fraud review (' + id + ') of an earlier payment attempt was ' + status + '. This order was paid with another payment: nothing changed.', by);
      return null;
    }

    if (status === 'opened') {
      const head = 'The payment of this order is being reviewed for fraud (' + id + ', reason: ' + reasonText(data.reason) + '). Review it in your payment provider\'s dashboard before shipping.';
      if (!PAID.includes(order.status)) {
        // Marked for the payment that may follow (complete() reads it), before the claim: a failed write is retried
        // and finds the claim still free (the writes are safe to repeat).
        const w = await rp.updatePostMeta(order.id, '_rps_review_open', id);
        if (w && w.error) throw new Error('review mark not saved');
        if (tx) await rp.updatePostMeta(order.id, '_rps_review_charge', tx);
        if (!(await once())) return null;
        await mark();
        const tail = CLOSED.includes(order.status) ? ' The order is ' + (orders.LABEL[order.status] || order.status).toLowerCase() + ': check the payment in your payment provider\'s dashboard.'
          : order.status === 'wc-on-hold' ? '' : ' The order goes On hold once it is paid.';
        await note(rp, order.id, head + tail, by);
        await tell('Payment under review', head + tail);
        return null;
      }
      return {
        to: 'wc-on-hold',
        run: async (o) => {
          const w = await rp.updatePostMeta(o.id, '_rps_review_open', id);
          if (w && w.error) throw new Error('review mark not saved');
          if (tx) await rp.updatePostMeta(o.id, '_rps_review_charge', tx);
          const b = await rp.updatePostMeta(o.id, '_rps_status_before_review', o.status);
          if (b && b.error) await rp.log('order #' + o.id + ': status before the review not saved (stays on hold after it)', 'warning');
          await save(rp, o, 'wc-on-hold', by);
          await mark();
          await note(rp, o.id, head + ' The order is on hold until the review is closed.', by);
          await tell('Payment under review', head);
        },
      };
    }

    // closed
    const approved = String(data.closed_reason || '') === 'approved';
    const head = 'The fraud review ' + id + ' was closed (' + reasonText(data.closed_reason) + ').';
    const before = String((await rp.getPostMeta(order.id, '_rps_status_before_review')) || '');
    const back = PAID.includes(before) ? before : 'wc-processing';
    const holdsForReview = open === id && order.status === 'wc-on-hold' && order.meta._rps_awaiting_gateway !== 'yes' && !!before;
    const disputed = await disputeOpen(rp, order.id);
    if (!approved || !holdsForReview || disputed) {
      if (!(await once())) return null;
      // Approved with a dispute still open: the won dispute returns the order to where the review found it.
      if (approved && holdsForReview && disputed && !(await rp.getPostMeta(order.id, '_rps_status_before_dispute'))) {
        const w = await rp.updatePostMeta(order.id, '_rps_status_before_dispute', back);
        if (w && w.error) await rp.log('order #' + order.id + ': status before the review not handed to the dispute', 'warning');
      }
      if (open === id) await clear(order.id);
      await mark();
      const why = !approved ? ' Check the order before shipping or refunding it.' : holdsForReview ? ' A dispute of this order is still open: it stays on hold.' : '';
      await note(rp, order.id, head + why, by);
      if (!approved) await tell('Payment review closed', head + why);
      // Approved while the order is no longer on hold for it (staff moved it): the held email goes now.
      else if (PAID.includes(order.status)) await sendHeldMail(rp, order.id);
      return null;
    }
    return {
      to: back,
      run: async (o) => {
        await save(rp, o, back, by);
        await clear(o.id);
        await mark();
        await note(rp, o.id, head + ' The order is back to ' + (orders.LABEL[back] || back) + '.', by);
        await sendHeldMail(rp, o.id);
      },
    };
  }, 'payment_review');
}

module.exports = { reviewed, sendHeldMail, REVIEW_RE };
