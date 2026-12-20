// Order pages behind the checkout page: order-pay (gateway form) and order-received (thank you), rendered from
// templates/order/*.html (themes override them). Both need the order's key (?key=wc_order_...), compared in
// constant time; without it: "not found".
const orders = require('./orders.js');
const gateways = require('./gateways.js');
const { formatPrice } = require('./settings.js');
const { toCents } = require('./util.js');
const { render } = require('./views.js');

const BUSY = Object.freeze({ busy: true });
async function load(rp, id, key) {
  if (!id || !key) return null;
  // Old WooCommerce keys can be weak (uniqid): cap lookups per visitor (60 per 10 min is plenty for reloads).
  const ip = String((rp.request() || {}).ip || 'unknown');
  const rl = await rp.rateLimit('rp-shop-orderview:' + ip, 60, 600);
  if (rl && rl.allowed === false) return BUSY;
  const order = await orders.get(rp, id);
  if (!order) return null;
  const real = String(order.meta._order_key || '');
  if (!real || !(await rp.safeEqual(real, String(key)))) return null;
  return order;
}

// templates/order/overview.html data.
function overview(s, order, lines) {
  const m = order.meta;
  return {
    id: Number(order.id), total: formatPrice(s, toCents(m._order_total, s.decimals)), payment_method: String(m._payment_method_title || ''),
    items: lines.filter((l) => l.type === 'line_item').map((l) => ({ name: String(l.name || ''), qty: String(l.meta._qty || 1) })),
  };
}

// No order or wrong key: not_found; too many lookups from this visitor: busy.
const missing = (order) => (order === BUSY ? 'busy' : 'not_found');

// wrap 'thanks': shown on the owner's own thank-you page. onOrder (optional): gets the key-checked order (null for a
// wrong key or too many lookups) before rendering (Cart mode: cart-paid.afterReceived).
async function received(rp, s, id, key, urls, wrap, onOrder) {
  const order = await load(rp, id, key);
  if (onOrder) await onOrder(order === BUSY ? null : order);
  const w = wrap === 'thanks' ? 'thanks' : '';
  if (!order || order === BUSY) return render(rp, 'order/received.html', { state: missing(order), wrap: w });
  const lines = await orders.items(rp, order.id);
  // The shopper saw this order's thank-you page (key checked): payment add-ons can act on it (0.30.0, e.g. Stripe
  // forgets its "paid moments ago" record so a deliberate repurchase goes through). Never stops the page.
  try { await rp.doAction('rpshop_order_received_viewed', order.id); } catch (e) { /* add-ons only */ }
  const get = (rp.request() || {}).get || {};
  const paidish = ['wc-processing', 'wc-completed', 'wc-on-hold', 'wc-phauthorized'].includes(order.status);
  let msg;
  // Sent here by a payment add-on instead of charging the same purchase again (0.30.0).
  if (String(get.rps_duplicate || '') === '1' && paidish) msg = 'We already received your payment for this order, so you were not charged again. Here are your order details.';
  else if (order.status === 'wc-processing' || order.status === 'wc-completed') msg = 'Thank you. Your order has been received and paid. We have emailed you a confirmation.';
  else if (order.status === 'wc-refunded') msg = 'This order was refunded.';
  // A lost dispute (any unpaid-looking status): never "waiting" or "try again".
  else if (order.meta._rps_dispute_lost) msg = 'The payment for this order was reversed, so it can no longer be paid here. Please contact us.';
  else if (order.status === 'wc-pending') msg = 'Thank you. We are waiting for the payment confirmation from the bank; this page updates when you reload it.';
  else if (order.status === 'wc-phauthorized') msg = 'Thank you. Your order has been received and your card payment is authorized. We will email you when it ships.';
  else if (order.status === 'wc-on-hold') msg = 'Thank you. Your order is on hold while we check the payment. We will email you.';
  else if (order.status === 'wc-cancelled') msg = 'This order was cancelled.';
  else msg = 'Payment not complete. Please try again.';
  // Pending right after PayHere: the confirmation may still be on its way, so no "pay" button yet (double payment).
  // order.date is site-local time without a zone: compare with the site's local now, both read as UTC.
  const asUtc = (v) => Date.parse(String(v || '').replace(' ', 'T').slice(0, 19) + 'Z');
  const ageMin = (asUtc((await orders.siteTimes(rp)).local) - asUtc(order.date)) / 60000;
  // Unknown date (NaN): treat as old enough.
  // Never after a lost dispute (the payment was taken back; 0.27.0).
  const canRetry = !order.meta._rps_dispute_lost && (order.status === 'wc-failed' || (order.status === 'wc-pending' && !(ageMin <= 30)));
  // The gateway's own words for a failed payment ("Card declined"...), as WooCommerce's PayHere plugin showed them.
  let reason = '';
  const gw = String(order.meta._payment_method || '');
  if (order.status === 'wc-failed' && /^[a-z0-9_-]{2,40}$/.test(gw)) {
    try {
      reason = String((await rp.getPostMeta(order.id, gw.replace(/-/g, '_') + '_gateway_message')) || '').slice(0, 200);
    } catch (err) {
      reason = '';
    }
  }
  // Completed: review links (proof of purchase is the order key the visitor already holds).
  const reviewLinks = order.status === 'wc-completed' ? await require('./reviews.js').safeLinks(rp, s, order, lines) : [];
  return render(rp, 'order/received.html', {
    state: 'ok', wrap: w, message: msg, failed: order.status === 'wc-failed', reason, order: overview(s, order, lines),
    retry: canRetry ? { pay_url: urls.pay, home_url: urls.home } : null, review_links: reviewLinks,
  });
}

async function pay(rp, s, id, key, urls) {
  const order = await load(rp, id, key);
  if (!order || order === BUSY) return render(rp, 'order/pay.html', { state: missing(order) });
  if ((order.status !== 'wc-pending' && order.status !== 'wc-failed') || order.meta._rps_dispute_lost) return render(rp, 'order/pay.html', { state: 'paid', received_url: urls.received });
  const lines = await orders.items(rp, order.id);
  // The gateway plugin's form (its own escaped HTML, as before the templates): printed with |safe.
  const form = await gateways.paymentForm(rp, gateways.payload(s, order, lines, urls));
  return render(rp, 'order/pay.html', { state: 'ok', order: overview(s, order, lines), gateway_form: String(form || '') });
}

module.exports = { received, pay };
