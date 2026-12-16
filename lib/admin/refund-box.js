// Order screen: the Refund box (form) and the refund rows under the totals. Data from refunds.list() and
// refund-run.refundable()/state(); the POST goes to orders-page.js action 'refund' (refund-run.js).
const { formatPrice } = require('../settings.js');
const { centsToDecimal } = require('../util.js');
const { date, pageUrl } = require('./format.js');

// Rows for the totals table: each refund, then "Net payment" (as WooCommerce). [[label, html]]
function totalsRows(rp, s, list, paid) {
  if (!list.refunds.length) return [];
  const e = rp.esc;
  const rows = list.refunds.map((r) => ['Refund #' + r.id + (r.date ? ' (' + date(r.date) + ')' : '') + (r.reason ? ': ' + r.reason : ''), '<span class="rps-refunded">' + e(formatPrice(s, -r.cents)) + '</span>']);
  rows.push(['Net payment', '<strong>' + e(formatPrice(s, paid - list.total)) + '</strong>']);
  return rows;
}

// Refunded quantity per order line, for the items table ('' when none).
const refundedQty = (list, itemId) => (list.byItem[itemId] && list.byItem[itemId].qty ? list.byItem[itemId].qty : 0);

// stateKey: refund-run.stateKey(list), sent back so a resubmitted form is refused.
function form(rp, s, order, st, rows, gateway, stateKey) {
  const e = rp.esc;
  if (!st.ok) return '<p>' + e(st.why) + '</p>' + (st.paid ? '<p class="description">' + e('Refunded so far: ' + formatPrice(s, st.paid - st.remaining) + ' of ' + formatPrice(s, st.paid) + '.') + '</p>' : '');
  const step = s.decimals ? '0.' + '0'.repeat(s.decimals - 1) + '1' : '1';
  const body = rows.map((r) => {
    const id = r.line.id;
    const off = !r.qtyLeft && !r.centsLeft;
    return '<tr><td class="column-primary" data-colname="Item">' + e(r.line.name) + '<br><span class="description">' + e('Left to refund: ' + r.qtyLeft + ' of ' + r.qty + ', ' + formatPrice(s, r.centsLeft)) + '</span></td>'
      + '<td data-colname="Quantity"><label class="screen-reader-text" for="rps-rq-' + id + '">' + e('Quantity to refund: ' + r.line.name) + '</label><input type="number" id="rps-rq-' + id + '" name="refund_qty_' + id + '" min="0" max="' + r.qtyLeft + '" step="1" inputmode="numeric" class="small-text"' + (off ? ' disabled' : '') + '></td>'
      + '<td data-colname="Amount"><label class="screen-reader-text" for="rps-ra-' + id + '">' + e('Amount to refund: ' + r.line.name) + '</label><input type="number" id="rps-ra-' + id + '" name="refund_amt_' + id + '" min="0" max="' + e(centsToDecimal(r.centsLeft, s.decimals)) + '" step="' + step + '" inputmode="decimal" class="small-text"' + (off ? ' disabled' : '') + '></td></tr>';
  }).join('');
  const items = rows.length ? '<table class="wp-list-table widefat striped rps-refund-items"><thead><tr><th scope="col" class="column-primary">' + e('Item') + '</th><th scope="col">' + e('Quantity') + '</th><th scope="col">' + e('Amount (incl. tax)') + '</th></tr></thead><tbody>' + body + '</tbody></table>'
    + '<p class="description">' + e('A quantity without an amount refunds the price paid for those units.') + '</p>' : '';
  const methods = (gateway ? '<label class="rps-refund-method"><input type="radio" name="refund_method" value="gateway" checked> ' + e('Refund via ' + gateway.title) + '</label>' : '')
    + '<label class="rps-refund-method"><input type="radio" name="refund_method" value="manual"' + (gateway ? '' : ' checked') + '> ' + e('Record manual refund (refund the customer in your payment provider)') + '</label>';
  return '<form method="post" action="' + e(pageUrl(rp, 'order=' + order.id)) + '" class="rps-refund-form"><input type="hidden" name="rps_action" value="refund"><input type="hidden" name="order" value="' + order.id + '"><input type="hidden" name="refund_state" value="' + e(String(stateKey || '')) + '">'
    + items
    + '<p><label><input type="checkbox" name="refund_restock" value="1" checked> ' + e('Put refunded quantities back in stock') + '</label></p>'
    + '<p><label for="rps-refund-amount">' + e('Refund amount (' + String(order.meta._order_currency || s.currency) + ')') + '</label><br><input type="number" id="rps-refund-amount" name="refund_amount" min="0" max="' + e(centsToDecimal(st.remaining, s.decimals)) + '" step="' + step + '" inputmode="decimal" class="regular-text" aria-describedby="rps-refund-amount-help"></p>'
    + '<p class="description" id="rps-refund-amount-help">' + e('Up to ' + formatPrice(s, st.remaining) + '. Leave empty to refund the item amounts above; add shipping or other amounts here.') + '</p>'
    + '<p><label for="rps-refund-reason">' + e('Reason (optional, shown to the customer)') + '</label><br><input type="text" id="rps-refund-reason" name="refund_reason" maxlength="500" class="large-text"></p>'
    + '<fieldset><legend>' + e('How') + '</legend>' + methods + '</fieldset>'
    + '<p><label><input type="checkbox" name="refund_confirm" value="1" required> ' + e('I want to make this refund. It cannot be undone.') + '</label></p>'
    + '<p><button type="submit" class="button button-primary">' + e('Refund') + '</button></p></form>';
}

module.exports = { totalsRows, refundedQty, form };
