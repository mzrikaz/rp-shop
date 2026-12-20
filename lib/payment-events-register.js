// The payment actions (complete, pending, failed, authorized, refunded) and their background retry. Each handler returns 'done' or 'retry'; an action that gets
// 'retry' queues the event (payment-retry.js) and the queued run throws on 'retry' so the queue tries again later.
const { centsToDecimal, toCents, field } = require('./util.js');
const orders = require('./orders.js');
const after = require('./after-payment.js');
const retry = require('./payment-retry.js');
const ev = require('./payment-events.js');
const capture = require('./capture.js');

const AMOUNT_RE = /^\d{1,9}(\.\d{1,2})?$/;

function register(rp, settingsLoad, trusted) {
  const link = (id) => rp.adminUrl('page?page=rp-shop-orders&order=' + id);

  // The status save after a won claim: if it fails, the stats row goes back so the retry can claim again.
  const save = async (order, to, meta) => {
    try {
      await orders.setStatus(rp, order, to, meta);
    } catch (e) {
      try {
        // Back to the order's real status now (the save may have landed even though it reported an error).
        const now = await orders.get(rp, order.id);
        await ev.unclaim(rp, order.id, to, now ? now.status : order.status);
      } catch (x) {
        await rp.log('order #' + order.id + ' stats status not restored', 'error');
      }
      throw e;
    }
  };

  // A payment for an order that is already paid or held for another reason.
  const extra = async (order, data) => {
    const tx = field(data.transaction_id, 100);
    if (!tx || tx === String(order.meta._transaction_id || '')) return; // the same payment, repeated
    if (!order.meta._transaction_id) {
      // Held by staff (or over a limit) before any payment arrived: this is its first payment, not a second one.
      await rp.updatePostMeta(order.id, '_transaction_id', tx);
      await ev.recordPayment(rp, order, data, 'received while the order is on hold');
      await rp.notifyAdmins('Payment for an order on hold', 'Order #' + order.id + ' (' + order.status + ') was paid (payment ID ' + tx + '). Check it and move it on.', link(order.id), 'rp-shop');
      return;
    }
    // A held card payment captured: the provider may report the capture once more with its own payment ID. Only
    // once, within a day of the capture and not above the order total; anything else is a second payment.
    const gwKey = String(data.gateway).replace(/[^a-z0-9_]/g, '_').slice(0, 40);
    const capAt = Date.parse(String((await rp.getPostMeta(order.id, gwKey + '_capture_date')) || ''));
    // Same amount as the capture (or the full total the capture reported): a stale-tab payment of another amount
    // still raises the duplicate notice.
    const capAmt = String((await rp.getPostMeta(order.id, gwKey + '_capture_amount')) || '');
    const full = toCents(order.meta._order_total, 2) + toCents(order.meta._rps_gateway_discount || 0, 2);
    const sameAsCapture = /^\d{1,9}(\.\d{1,2})?$/.test(capAmt) && (toCents(data.amount, 2) === toCents(capAmt, 2) || toCents(data.amount, 2) === full);
    if (capAt && Date.now() - capAt < 86400000 && sameAsCapture && !(await rp.getPostMeta(order.id, '_rps_capture_reported'))) {
      await rp.updatePostMeta(order.id, '_rps_capture_reported', tx);
      await ev.recordPayment(rp, order, data, 'capture reported');
      return;
    }
    await ev.recordPayment(rp, order, data, 'received again (second payment for this order)');
    await rp.notifyAdmins('Duplicate payment', 'Order #' + order.id + ' was paid a second time (payment ID ' + tx + '). Refund one of the payments in your payment account.', link(order.id), 'rp-shop');
  };

  const complete = async (data) => {
    const s = await settingsLoad();
    return ev.transition(rp, data, async (order) => {
      const tx = field(data.transaction_id, 100);
      if (order.status === 'wc-processing' || order.status === 'wc-completed') return extra(order, data).then(() => null);
      // On hold for another reason (wrong amount, over a limit, by staff): already handled, or the owner decides.
      if (order.status === 'wc-on-hold' && order.meta._rps_awaiting_gateway !== 'yes') return extra(order, data).then(() => null);
      // Payment authorized (held on the card) and now captured: complete it like any payment.
      if (!ev.awaiting(order) && order.status !== 'wc-phauthorized') {
        // Paid after it was cancelled or refunded: money arrived for an order we won't ship. Tell the owner.
        await rp.log('payment received for order #' + order.id + ' in status ' + order.status, 'warning');
        await rp.notifyAdmins('Payment for a closed order', 'Order #' + order.id + ' (' + order.status + ') was paid. Check it and refund or reopen it.', link(order.id), 'rp-shop');
        return null;
      }
      // Compare at 2 decimals: gateways always send 2-decimal amounts. A discount from an earlier, half-finished
      // run lowered the total: add it back to compare with the signed amount.
      const want = toCents(order.meta._order_total, 2) + toCents(order.meta._rps_gateway_discount || 0, 2);
      let got = toCents(data.amount, 2);
      // An authorized order captured for less (staff chose a smaller amount): the provider may report the smaller
      // amount as the payment. That is a partial capture, not a wrong amount.
      // Only while staff are capturing it (a live lock row): otherwise a smaller amount stays a mismatch (On hold).
      let partial = null;
      const wasAuthorized = order.status === 'wc-phauthorized';
      const sameCurrency = String(data.currency || '').toUpperCase() === String(order.meta._order_currency || '').toUpperCase();
      if (wasAuthorized && sameCurrency && got > 0 && got < want && (await capture.capturing(rp, order.id, got))) {
        partial = got;
        got = want;
      }
      if (got !== want || String(data.currency || '').toUpperCase() !== String(order.meta._order_currency || '').toUpperCase()) {
        return {
          to: 'wc-on-hold',
          run: async (o) => {
            await save(o, 'wc-on-hold', { _transaction_id: tx, _rps_awaiting_gateway: 'no' });
            await ev.recordPayment(rp, o, { ...data, message: 'Paid ' + centsToDecimal(got, 2) + ' ' + field(data.currency, 5) + ' instead of ' + centsToDecimal(want, 2) + '. ' + field(data.message, 150) }, 'received with the wrong amount');
            await rp.notifyAdmins('Payment amount mismatch', 'Order #' + o.id + ' was paid ' + centsToDecimal(got, 2) + ' ' + field(data.currency, 5) + ' instead of ' + centsToDecimal(want, 2) + '. It is on hold.', link(o.id), 'rp-shop');
          },
        };
      }
      // Bank offer: a smaller captured amount (never more, never zero) is a discount on the order.
      const capRaw = String(data.captured_amount === undefined || data.captured_amount === null ? '' : data.captured_amount);
      const captured = partial !== null ? partial : AMOUNT_RE.test(capRaw) ? toCents(capRaw, 2) : null;
      const discountData = partial !== null ? { ...data, discount_label: 'Not captured', partial_capture: '1' } : data;
      // Limits are checked again at payment (pending orders reserve nothing). Read-only: decided before the claim,
      // so the claimed status is the one saved.
      const problem = await after.limitProblem(rp, s, order.id);
      // Capture record on a held card payment (also when this event ran from the retry queue). A record only.
      const recordCapture = async (o) => {
        if (!wasAuthorized) return;
        try {
          const k = String(data.gateway).replace(/[^a-z0-9_]/g, '_').slice(0, 40);
          await rp.updatePostMeta(o.id, k + '_capture_date', new Date().toISOString());
          await rp.updatePostMeta(o.id, k + '_capture_amount', centsToDecimal(captured !== null && captured > 0 && captured < got ? captured : got, 2));
        } catch (e) {
          await rp.log('order #' + o.id + ' capture record not saved: ' + String((e && e.message) || e).slice(0, 200), 'warning');
        }
      };
      // A fraud review opened before the payment arrived (review.js, 0.29.0): paid, but On hold until it closes.
      // Only when the review is of this payment (or its charge isn't known): a review of an earlier, failed attempt
      // doesn't hold a new one.
      const reviewCharge = String((await rp.getPostMeta(order.id, '_rps_review_charge')) || '');
      const reviewing = !problem && !!order.meta._rps_review_open && (!reviewCharge || reviewCharge === tx || reviewCharge === String(data.payment_intent || ''));
      return {
        to: problem || reviewing ? 'wc-on-hold' : 'wc-processing',
        run: async (o) => {
          if (captured !== null && captured > 0 && captured < got) await ev.applyDiscount(rp, o, discountData, got, captured);
          if (reviewing) {
            await save(o, 'wc-on-hold', { _transaction_id: tx, _rps_awaiting_gateway: 'no' });
            // The status the approved review returns it to (review.js).
            const b = await rp.updatePostMeta(o.id, '_rps_status_before_review', 'wc-processing');
            if (b && b.error) await rp.log('order #' + o.id + ': status before the review not saved (stays on hold after it)', 'warning');
            await recordCapture(o);
            await ev.recordPayment(rp, o, { ...data, message: 'On hold: the payment is under fraud review. ' + field(data.message, 150) }, 'successful');
            // Paid: stock, the store's email and rpshop_order_paid; the customer's email waits for the approval
            // (as WooCommerce, which skips payment_complete while Radar reviews; review.js sends it once approved).
            try {
              await after.paid(rp, s, o.id, { held: true });
            } catch (e) {
              await rp.log('order #' + o.id + ' paid; follow-up (stock, emails) failed: ' + String((e && e.message) || e).slice(0, 300), 'error');
            }
            return;
          }
          if (problem) {
            await save(o, 'wc-on-hold', { _transaction_id: tx, _rps_awaiting_gateway: 'no' });
            await recordCapture(o);
            await ev.recordPayment(rp, o, data, 'successful');
            await rp.notifyAdmins('Order paid over a limit', 'Order #' + o.id + ' was paid but ' + problem + '. It is on hold.', link(o.id), 'rp-shop');
            return;
          }
          await save(o, 'wc-processing', { _transaction_id: tx, _rps_awaiting_gateway: 'no' });
          await recordCapture(o);
          await ev.recordPayment(rp, o, data, 'successful');
          // The order is paid and saved: a failure from here on must not return 'retry' (the retry would find it
          // Processing and stop, skipping stock and emails silently). Tell the owner instead.
          try {
            await after.paid(rp, s, o.id);
          } catch (e) {
            await rp.log('order #' + o.id + ' paid; follow-up (stock, emails) failed: ' + String((e && e.message) || e).slice(0, 300), 'error');
            await rp.notifyAdmins('Order paid, follow-up incomplete', 'Order #' + o.id + ' is paid, but stock or the confirmation email may not have been handled. Check the order.', link(o.id), 'rp-shop');
          }
        },
      };
    }, 'payment_complete');
  };

  // The gateway has the payment but hasn't settled it: on hold (no stock taken yet), until complete or failed.
  const pending = (data) => ev.transition(rp, data, async (order) => {
    // Never after a lost dispute (0.27.0).
    if (order.meta._rps_dispute_lost || (order.status !== 'wc-pending' && order.status !== 'wc-failed')) return null;
    return {
      to: 'wc-on-hold',
      run: async (o) => {
        await save(o, 'wc-on-hold', { _transaction_id: field(data.transaction_id, 100), _rps_awaiting_gateway: 'yes' });
        await ev.recordPayment(rp, o, data, 'pending');
      },
    };
  }, 'payment_pending');

  // Card payment held (authorized), to be captured from the order screen. As WooCommerce's PayHere plugin: only from
  // pending or failed (and gateway-pending on hold); the hold token and amount kept as <gateway>_auth_token /
  // <gateway>_auth_amount (payhere_auth_token, payhere_auth_amount). No stock or emails until the capture completes it.
  // 250: the retry queue keeps 250 characters per field.
  const AUTH_TOKEN_RE = /^[A-Za-z0-9._~+/=-]{8,250}$/;
  const authorized = (data) => ev.transition(rp, data, async (order) => {
    if (!ev.awaiting(order)) {
      // A second hold on the card (another payment attempt) on an order already authorized or paid: the customer may
      // now have two holds. Staff void one. Once per payment ID (repeated webhooks), never for the order's own payment.
      const tx = field(data.transaction_id, 100);
      const mine = String(order.meta._transaction_id || '');
      if (!tx || tx === mine) return null;
      const gwKey = String(data.gateway).replace(/[^a-z0-9_]/g, '_').slice(0, 40);
      const stored = String((await rp.getPostMeta(order.id, gwKey + '_auth_token')) || '');
      if (!mine && order.status === 'wc-phauthorized' && stored && (await rp.safeEqual(stored, String(data.authorization_token || '')))) {
        // Our own authorization (same token) whose payment ID didn't land with the status: just fill it in.
        await rp.updatePostMeta(order.id, '_transaction_id', tx);
        return null;
      }
      if (String((await rp.getPostMeta(order.id, '_rps_last_auth_tx')) || '') === tx) return null;
      await rp.updatePostMeta(order.id, '_rps_last_auth_tx', tx);
      await ev.recordPayment(rp, order, data, 'authorized again (second hold on the card)');
      await rp.notifyAdmins('Second authorization', 'Order #' + order.id + ' (' + order.status + ') was authorized again (payment ID ' + tx + '). Void the extra hold in your payment account.', link(order.id), 'rp-shop');
      return null;
    }
    const token = String(data.authorization_token || '');
    const gwKey = String(data.gateway).replace(/[^a-z0-9_]/g, '_').slice(0, 40);
    const want = toCents(order.meta._order_total, 2);
    const got = toCents(data.amount, 2);
    if (!AUTH_TOKEN_RE.test(token) || got !== want || String(data.currency || '').toUpperCase() !== String(order.meta._order_currency || '').toUpperCase()) {
      return {
        to: 'wc-on-hold',
        run: async (o) => {
          await save(o, 'wc-on-hold', { _rps_awaiting_gateway: 'no' });
          await ev.recordPayment(rp, o, { ...data, message: 'Authorized ' + centsToDecimal(got, 2) + ' ' + field(data.currency, 5) + ' for an order of ' + centsToDecimal(want, 2) + (AUTH_TOKEN_RE.test(token) ? '' : ' (no usable authorization)') + '. ' + field(data.message, 150) }, 'authorized with a problem');
          await rp.notifyAdmins('Payment authorization mismatch', 'Order #' + o.id + ' was authorized for ' + centsToDecimal(got, 2) + ' ' + field(data.currency, 5) + ' instead of ' + centsToDecimal(want, 2) + '. It is on hold: check it in your payment account.', link(o.id), 'rp-shop');
        },
      };
    }
    return {
      to: 'wc-phauthorized',
      run: async (o) => {
        // Token first (only the claim winner writes it): an authorized order without it could not be captured here.
        // A failed write puts the stats row back so the retry can claim again.
        try {
          await rp.updatePostMeta(o.id, gwKey + '_auth_token', token);
          await rp.updatePostMeta(o.id, gwKey + '_auth_amount', centsToDecimal(got, 2));
        } catch (e) {
          try { await ev.unclaim(rp, o.id, 'wc-phauthorized', o.status); } catch (x) { await rp.log('order #' + o.id + ' stats status not restored', 'error'); }
          throw e;
        }
        await save(o, 'wc-phauthorized', { _transaction_id: field(data.transaction_id, 100), _rps_awaiting_gateway: 'no' });
        await ev.recordPayment(rp, o, { ...data, message: 'Order amount: ' + field(data.currency, 5) + ' ' + centsToDecimal(got, 2) + ' authorized. ' + field(data.message, 150) }, 'authorized');
        await rp.notifyAdmins('Payment to capture', 'Order #' + o.id + ' is authorized (' + centsToDecimal(got, 2) + ' ' + field(data.currency, 5) + '). Capture it from the order screen.', link(o.id), 'rp-shop-capture');
      },
    };
  }, 'payment_authorized');

  const failed = (data) => {
    const outcome = data.status === 'cancelled' ? 'cancelled' : 'failed';
    // Same payment ID and reason as the last failure recorded: a repeated webhook.
    const sig = field(data.transaction_id, 100) + '|' + field(data.reason, 200);
    return ev.transition(rp, data, async (order) => {
      if (!ev.awaiting(order)) return null;
      if (order.status === 'wc-failed') {
        // Already Failed: only a new attempt is worth a note (no status change, nothing to claim).
        if (String(order.meta._rps_last_failed || '') === sig) return null;
        await rp.updatePostMeta(order.id, '_rps_last_failed', sig);
        await ev.recordPayment(rp, order, data, outcome);
        return null;
      }
      return {
        // Failed (not Cancelled) either way: the order stays payable, so the thank-you page offers Try again.
        to: 'wc-failed',
        run: async (o) => {
          await save(o, 'wc-failed', { _rps_awaiting_gateway: 'no', _rps_last_failed: sig });
          await ev.recordPayment(rp, o, data, outcome);
          await rp.log('order #' + o.id + ' payment ' + outcome + ': ' + field(data.reason, 200), 'info');
        },
      };
    }, 'payment_failed');
  };

  // A refund made in the gateway's own dashboard (0.25.0): recorded once per refund ID (refund-external.js).
  const refunded = async (data) => require('./refund-external.js').external(rp, await settingsLoad(), data);

  // A dispute (chargeback) opened or closed at the gateway (0.27.0, dispute.js).
  const disputed = (data) => require('./dispute.js').disputed(rp, data);

  // A fraud review (Stripe Radar) opened or closed (0.29.0, review.js).
  const reviewed = (data) => require('./review.js').reviewed(rp, data);

  const handlers = { complete, pending, failed, authorized, refunded, disputed, reviewed };
  // Gateway actions: sender checked here (fired_by is only meaningful on the gateway's own call), then applied now
  // or queued. The queued run re-checks the order key and gateway (orderFor) but not the sender: it was checked here.
  const action = (kind) => async (data) => {
    if (!data || typeof data !== 'object' || !(await trusted(rp, data.gateway))) return rp.log('payment ' + kind + ' ignored: untrusted sender', 'warning');
    let r;
    try {
      r = await handlers[kind](data);
    } catch (e) {
      // A database hiccup before or around the claim: queue it (the retry checks the order key again).
      await rp.log('payment ' + kind + ' for order #' + Number(data.order_id) + ' failed, queued: ' + String((e && e.message) || e).slice(0, 200), 'warning');
      r = 'retry';
    }
    if (r === 'retry') await retry.push(rp, kind, data, 'order busy or not saved');
  };
  rp.addAction('rpshop_payment_complete', action('complete'));
  rp.addAction('rpshop_payment_pending', action('pending'));
  rp.addAction('rpshop_payment_failed', action('failed'));
  rp.addAction('rpshop_payment_authorized', action('authorized'));
  rp.addAction('rpshop_payment_refunded', action('refunded'));
  rp.addAction('rpshop_payment_disputed', action('disputed'));
  rp.addAction('rpshop_payment_review', action('reviewed'));
  retry.register(rp, handlers);
}

module.exports = { register };
