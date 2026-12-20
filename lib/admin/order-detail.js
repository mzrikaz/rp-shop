// One order, WooCommerce style: summary and status, addresses, items and totals, customer note, order notes.
const orders = require('../orders.js');
const notes = require('../order-notes.js');
const capture = require('../capture.js');
const gateways = require('../gateways.js');
const { COUNTRIES } = require('../countries.js');
const states = require('../states.js');
const { formatPrice } = require('../settings.js');
const { toCents } = require('../util.js');
const { SETTABLE, pill, date, pageUrl, name, notice } = require('./format.js');
const refunds = require('../refunds.js');
const refundRun = require('../refund-run.js');
const refundBox = require('./refund-box.js');

const box = (rp, title, inner) => '<div class="postbox"><div class="postbox-header"><h2 class="hndle">' + rp.esc(title) + '</h2></div><div class="inside">' + inner + '</div></div>';
const lines = (rp, parts) => parts.filter(Boolean).map((x) => rp.esc(String(x))).join('<br>');

function address(rp, m, kind) {
  const g = (k) => String(m['_' + kind + '_' + k] || '');
  const country = g('country');
  const out = lines(rp, [[g('first_name'), g('last_name')].filter(Boolean).join(' '), g('company'), g('address_1'), g('address_2'), [g('city'), states.name(country, g('state')), g('postcode')].filter(Boolean).join(' '), country ? (COUNTRIES[country] || country) : '']);
  return out || '<span class="description">' + rp.esc('No address') + '</span>';
}

function contact(rp, m) {
  const e = rp.esc;
  const email = String(m._billing_email || '');
  const phone = String(m._billing_phone || '');
  const out = [];
  if (email) out.push('<a href="mailto:' + e(encodeURIComponent(email).replace(/%40/g, '@')) + '">' + e(email) + '</a>');
  if (phone) out.push('<a href="tel:' + e(phone.replace(/[^\d+]/g, '')) + '">' + e(phone) + '</a>');
  return out.length ? '<p>' + out.join('<br>') + '</p>' : '';
}

function itemsTable(rp, s, order, rows, refundList) {
  const e = rp.esc;
  const m = order.meta;
  const money = (v) => e(formatPrice(s, toCents(v, s.decimals)));
  const products = rows.filter((l) => l.type === 'line_item');
  const back = (l) => { const n = refundList ? refundBox.refundedQty(refundList, l.id) : 0; return n ? ' <span class="rps-refunded">' + e('(-' + n + ' refunded)') + '</span>' : ''; };
  const body = products.map((l) => '<tr><td class="column-primary" data-colname="Item">' + e(l.name) + '</td><td data-colname="Quantity">' + e(String(l.meta._qty || 1)) + back(l) + '</td><td data-colname="Total">' + money(l.meta._line_total || 0) + '</td></tr>').join('')
    || '<tr><td colspan="3">' + e('No items recorded for this order.') + '</td></tr>';
  const subtotal = products.reduce((n, l) => n + toCents(l.meta._line_subtotal || l.meta._line_total || 0, s.decimals), 0);
  const ship = rows.find((l) => l.type === 'shipping');
  const coupons = rows.filter((l) => l.type === 'coupon').map((l) => l.name).join(', ');
  const sums = [['Subtotal', e(formatPrice(s, subtotal))]];
  if (Number(m._cart_discount) > 0) sums.push(['Discount' + (coupons ? ' (' + coupons + ')' : ''), '-' + money(m._cart_discount)]);
  if (ship) sums.push(['Shipping: ' + ship.name, money(m._order_shipping || ship.meta.cost || 0)]);
  // One row per tax rate (0.31.0), as WooCommerce's order screen.
  for (const [label, cents] of require('../emails.js').taxRows(s, m, rows)) sums.push([label, e(formatPrice(s, cents))]);
  // Fees (old WooCommerce fees, gateway bank-offer discounts: negative).
  for (const f of rows.filter((l) => l.type === 'fee')) sums.push([f.name, money(f.meta._line_total || f.meta._fee_amount || 0)]);
  sums.push(['Total', '<strong>' + money(m._order_total || 0) + '</strong>']);
  if (refundList) for (const r of refundBox.totalsRows(rp, s, refundList, toCents(m._order_total || 0, s.decimals))) sums.push(r);
  return '<table class="wp-list-table widefat striped"><thead><tr><th scope="col" class="column-primary">' + e('Item') + '</th><th scope="col">' + e('Quantity') + '</th><th scope="col">' + e('Total') + '</th></tr></thead><tbody>' + body + '</tbody></table>'
    + '<table class="rps-order-totals" aria-label="' + e('Order totals') + '"><tbody>' + sums.map(([k, v]) => '<tr><th scope="row">' + e(k) + '</th><td>' + v + '</td></tr>').join('') + '</tbody></table>';
}

function statusForm(rp, order) {
  const e = rp.esc;
  // A status staff can't choose (checkout draft) shows as the current one, so Save never picks the first option by itself.
  const current = SETTABLE.includes(order.status) ? '' : '<option value="" selected disabled>' + e(orders.LABEL[order.status] || order.status) + '</option>';
  const opts = current + SETTABLE.map((st) => '<option value="' + st + '"' + (st === order.status ? ' selected' : '') + '>' + e(orders.LABEL[st]) + '</option>').join('');
  return '<form method="post" action="' + e(pageUrl(rp, 'order=' + order.id)) + '"><input type="hidden" name="rps_action" value="status"><input type="hidden" name="order" value="' + order.id + '">'
    + '<p><label for="rps-status">' + e('Status') + '</label><br><select id="rps-status" name="status" class="widefat">' + opts + '</select></p>'
    + '<p class="description">' + e('Completed emails the customer. Setting Refunded here only changes the status: use the Refund box to refund money and record it.') + '</p>'
    + '<p><button type="submit" class="button button-primary">' + e('Save status') + '</button></p></form>'
    + '<form method="post" action="' + e(pageUrl(rp, 'order=' + order.id)) + '" class="rps-duplicate"><input type="hidden" name="rps_action" value="duplicate"><input type="hidden" name="order" value="' + order.id + '">'
    // One-time value: a reload of the result page or a second click can't make another copy.
    + '<input type="hidden" name="dup_token" value="' + e(String(rp.randomToken(16)).replace(/[^A-Za-z0-9_-]/g, '')) + '">'
    + '<p><button type="submit" class="button" aria-describedby="rps-duplicate-help">' + e('Duplicate order') + '</button></p>'
    + '<p class="description" id="rps-duplicate-help">' + e('Makes a new Pending payment order for this customer with the same products and quantities (refunds ignored), at today\'s prices. Coupons are not copied. Nothing is charged and no email is sent.') + '</p></form>';
}

// Held card payment (Payment authorized): amount to capture, once. i from capture.info().
function captureBox(rp, order, i, supports) {
  const e = rp.esc;
  const held = '<p>' + e('Authorized: ' + (i.auth_amount ? i.auth_amount + ' ' + i.currency : 'amount unknown') + ' by ' + i.title + '.') + '</p>'
    + '<p class="description">' + e('Cancelling the order does not release the hold on the card: void it in your payment account.') + '</p>';
  if (i.captured) return held + '<p class="description">' + e('Captured. The order updates shortly; reload the page.') + '</p>';
  if (i.locked) return held + '<p class="description">' + e('A capture is running or waiting for a check in your payment account. Capture here is blocked until ' + date(new Date(i.locked * 1000).toISOString()) + ' UTC.') + '</p>';
  if (!supports || !i.has_token || !i.auth_amount) return held + '<p class="description">' + e('Capture this payment in your payment account, then set the status to Processing.') + '</p>';
  return held + '<form method="post" action="' + e(pageUrl(rp, 'order=' + order.id)) + '"><input type="hidden" name="rps_action" value="capture"><input type="hidden" name="order" value="' + order.id + '">'
    + '<p><label for="rps-capture">' + e('Amount to capture (' + i.currency + ')') + '</label><br><input id="rps-capture" name="amount" type="number" inputmode="decimal" class="widefat" min="0.01" step="0.01" max="' + e(i.auth_amount) + '" value="' + e(i.suggested) + '" required aria-describedby="rps-capture-help"></p>'
    + '<p class="description" id="rps-capture-help">' + e('You can capture only once, up to the authorized amount. A smaller amount releases the rest to the customer.') + '</p>'
    + '<p><button type="submit" class="button button-primary">' + e('Capture payment') + '</button></p></form>';
}

// The order gateway's own buttons (gateways.orderActions, 0.29.0). One small form per action.
function gatewayBox(rp, order, acts) {
  const e = rp.esc;
  return acts.list.map((a, i) => '<form method="post" action="' + e(pageUrl(rp, 'order=' + order.id)) + '"><input type="hidden" name="rps_action" value="gateway_action"><input type="hidden" name="order" value="' + order.id + '"><input type="hidden" name="gw_action" value="' + e(a.id) + '">'
    + '<p><button type="submit" class="button"' + (a.description ? ' aria-describedby="rps-gw-action-' + i + '"' : '') + '>' + e(a.label) + '</button></p>'
    + (a.description ? '<p class="description" id="rps-gw-action-' + i + '">' + e(a.description) + '</p>' : '') + '</form>').join('');
}

function notesBox(rp, order, list) {
  const e = rp.esc;
  const items = !list
    ? '<p class="description">' + e('Notes could not be loaded. See Tools › Logs.') + '</p>'
    : list.length
    ? '<ul class="rps-order-notes">' + list.map((n) => '<li><p>' + e(n.text).replace(/\n/g, '<br>') + '</p><p class="description">' + e([date(n.date), n.author].filter(Boolean).join(' · ')) + (n.kind === 'private' ? ' · ' + e('private note') : '') + '</p></li>').join('') + '</ul>'
    : '<p class="description">' + e('No notes yet.') + '</p>';
  const form = '<form method="post" action="' + e(pageUrl(rp, 'order=' + order.id)) + '"><input type="hidden" name="rps_action" value="note"><input type="hidden" name="order" value="' + order.id + '">'
    + '<p><label for="rps-note">' + e('Add a private note (only staff see it)') + '</label><br><textarea id="rps-note" name="note" rows="2" class="large-text" maxlength="' + notes.MAX_LEN + '" required></textarea></p>'
    + '<p><button type="submit" class="button">' + e('Add note') + '</button></p></form>';
  return form + items;
}

async function render(rp, s, id, flash) {
  const e = rp.esc;
  const order = await orders.get(rp, id);
  const back = '<p><a href="' + e(pageUrl(rp)) + '">' + e('Back to orders') + '</a></p>';
  if (!order) return '<div class="wrap"><h1>' + e('Order not found') + '</h1>' + back + '</div>';
  const m = order.meta;
  const rows = await orders.items(rp, order.id);
  let noteList = null;
  try {
    noteList = await notes.list(rp, order.id);
  } catch (err) {
    await rp.log('order #' + order.id + ' notes not loaded: ' + String((err && err.message) || err).slice(0, 300), 'warning');
  }

  // WooCommerce layout: General | Billing | Shipping in one box, items below; status and notes in a side column.
  // The gateway's own words (old PayHere orders: payhere_gateway_message).
  const gw = String(m._payment_method || '');
  const gwMessage = /^[a-z0-9_-]{2,40}$/.test(gw) ? String((await rp.getPostMeta(order.id, gw.replace(/-/g, '_') + '_gateway_message')) || '') : '';
  // Unpaid orders: the customer's payment page (staff send it; the key in it is the order's own).
  const home = String((((rp.context() || {}).site || {}).url) || '/').replace(/\/?$/, '/');
  const payLink = (order.status === 'wc-pending' || order.status === 'wc-failed') && !m._rps_dispute_lost && m._order_key ? home + 'checkout/order-pay/' + order.id + '/?key=' + encodeURIComponent(String(m._order_key)) : '';
  const facts = [['Date created', date(order.date)], ['Payment', m._payment_method_title || m._payment_method || ''], ['Transaction ID', m._transaction_id || ''], ['Gateway message', gwMessage], ['Paid on', date(m._paid_date)], ['Completed on', date(m._completed_date)]]
    .filter(([, v]) => v).map(([k, v]) => '<dt>' + e(k) + '</dt><dd>' + e(String(v)) + '</dd>').join('');
  const col = (title, inner) => '<div class="rps-order-col"><h3>' + e(title) + '</h3>' + inner + '</div>';
  const customerNote = order.note ? '<h3>' + e('Customer note') + '</h3><p>' + e(notes.plainText(order.note)).replace(/\n/g, '<br>') + '</p>' : '';
  const general = '<dl class="rps-order-facts"><dt>' + e('Status') + '</dt><dd>' + pill(rp, order.status) + '</dd>' + facts + '</dl>'
    + (payLink ? '<p><label for="rps-pay-link">' + e('Payment link for the customer') + '</label><br><input type="text" id="rps-pay-link" class="widefat" readonly value="' + e(payLink) + '"></p>' : '');
  const held = await capture.info(rp, order);
  let acts = { gateway: null, list: [] };
  try { acts = await gateways.orderActions(rp, order); } catch (err) { await rp.log('order #' + order.id + ' gateway actions not loaded: ' + String((err && err.message) || err).slice(0, 200), 'warning'); }
  // Refunds (old WooCommerce ones too): shown under the totals; the form only for paid orders.
  let refundList = null;
  let refundHtml = '';
  try {
    refundList = await refunds.list(rp, order, s.decimals);
    const st = refundRun.state(s, order, refundList);
    const gateway = st.ok ? await gateways.canRefund(rp, gw) : null;
    refundHtml = refundBox.form(rp, s, order, st, refundRun.refundable(s, rows, refundList), gateway, refundRun.stateKey(refundList));
  } catch (err) {
    await rp.log('order #' + order.id + ' refunds not loaded: ' + String((err && err.message) || err).slice(0, 300), 'warning');
    refundHtml = '<p class="description">' + e('Refunds could not be loaded. See Tools › Logs.') + '</p>';
  }
  const cols = '<div class="rps-order-cols">'
    + col('General', general)
    + col('Billing', '<address>' + address(rp, m, 'billing') + '</address>' + contact(rp, m))
    + col('Shipping', '<address>' + address(rp, m, 'shipping') + '</address>' + (m._shipping_phone ? '<p>' + e(String(m._shipping_phone)) + '</p>' : '') + customerNote)
    + '</div>';

  return '<div class="wrap"><h1 class="wp-heading-inline">' + e('Order #' + order.id + ' details') + '</h1> <a class="page-title-action" href="' + e(pageUrl(rp)) + '">' + e('Back to orders') + '</a><hr class="wp-header-end">' + notice(rp, flash)
    + '<div class="rps-order-layout"><div class="rps-order-main">'
    + box(rp, (name(m) || 'Guest') + ', order #' + order.id, cols)
    + box(rp, 'Items', itemsTable(rp, s, order, rows, refundList))
    + box(rp, 'Refund', refundHtml)
    + '</div><div class="rps-order-side">'
    + (held ? box(rp, 'Payment authorized', captureBox(rp, order, held, await gateways.canCapture(rp, held.gateway))) : '')
    + (acts.list.length ? box(rp, acts.gateway.title, gatewayBox(rp, order, acts)) : '')
    + box(rp, 'Order actions', statusForm(rp, order))
    + box(rp, 'Order notes', notesBox(rp, order, noteList))
    + '</div></div></div>';
}

module.exports = { render };
