// Order emails (texts editable in Shop › Settings › Emails, lib/email-config.js). Values are escaped; queued by the core.
// Customer: order received, completed, refunded. Store: new order, cancelled, failed (WooCommerce's rules for when).
const { formatPrice } = require('./settings.js');
const { toCents, EMAIL_RE } = require('./util.js');
const { COUNTRIES } = require('./countries.js');
const states = require('./states.js');
const cfg = require('./email-config.js');

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WRAP = 'font-family:Arial,sans-serif;color:#333;max-width:600px';

// Store name in subjects: Shop › Settings › Emails, else the site title.
// Values saved by WordPress are cleaned too (no line breaks in subjects; reply-to only when a valid address).
const storeName = (rp, s) => String(s.email_from_name || ((rp.context() || {}).site || {}).name || 'Our store').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').trim().slice(0, 100) || 'Our store';
const replyTo = (s) => (EMAIL_RE.test(s.email_from) ? s.email_from : undefined);
const siteHost = (rp) => String((((rp.context() || {}).site || {}).url) || '').replace(/^https?:\/\//, '').replace(/\/+$/, '');
const dateText = (v) => {
  const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? Number(m[3]) + ' ' + MONTHS[Number(m[2]) - 1] + ' ' + m[1] : '';
};

function table(rp, s, order, lines) {
  const e = rp.esc;
  const money = (v) => e(formatPrice(s, toCents(v, s.decimals)));
  const rows = lines.filter((l) => l.type === 'line_item').map((l) => '<tr><td style="padding:8px;border-bottom:1px solid #eee">' + e(l.name) + ' × ' + e(String(l.meta._qty || 1)) + '</td><td style="padding:8px;border-bottom:1px solid #eee;text-align:right">' + money(Number(l.meta._line_total || 0) + Number(l.meta._line_tax || 0)) + '</td></tr>');
  const m = order.meta;
  const extra = [];
  if (Number(m._cart_discount) > 0) extra.push(['Discount', '-' + formatPrice(s, toCents(m._cart_discount, s.decimals))]);
  const ship = lines.find((l) => l.type === 'shipping');
  if (ship) extra.push(['Shipping', Number(ship.meta.cost) > 0 ? formatPrice(s, toCents(ship.meta.cost, s.decimals)) : ship.name]);
  if (Number(m._order_tax) + Number(m._order_shipping_tax) > 0) extra.push(['Tax', formatPrice(s, toCents(Number(m._order_tax) + Number(m._order_shipping_tax), s.decimals))]);
  for (const f of lines.filter((l) => l.type === 'fee')) extra.push([f.name, formatPrice(s, toCents(f.meta._line_total || f.meta._fee_amount || 0, s.decimals))]);
  extra.push(['Total', formatPrice(s, toCents(m._order_total, s.decimals))]);
  return '<table style="width:100%;border-collapse:collapse">' + rows.join('') + extra.map(([k, v]) => '<tr><th style="padding:8px;text-align:left">' + e(k) + '</th><td style="padding:8px;text-align:right">' + e(v) + '</td></tr>').join('') + '</table>';
}

function address(rp, m) {
  const parts = [[m._shipping_first_name, m._shipping_last_name].filter(Boolean).join(' '), m._shipping_address_1, m._shipping_address_2, [m._shipping_city, states.name(m._shipping_country, m._shipping_state), m._shipping_postcode].filter(Boolean).join(' '), COUNTRIES[m._shipping_country] || m._shipping_country, m._shipping_phone || m._billing_phone];
  return parts.filter(Boolean).map((x) => rp.esc(String(x))).join('<br>');
}

// Placeholder values for one order (plain text; escaped where used).
function values(rp, s, order, extra = {}) {
  const m = order.meta || {};
  return Object.assign({
    '{site_title}': storeName(rp, s),
    '{site_url}': siteHost(rp),
    '{order_number}': String(order.id),
    '{order_date}': dateText(order.date),
    '{customer_first_name}': String(m._billing_first_name || '').slice(0, 100),
    '{customer_name}': [m._billing_first_name, m._billing_last_name].filter(Boolean).join(' ').slice(0, 200),
  }, extra);
}

// One email -> {subject, html}. t: cfg.effective(); parts: {address, after (HTML already escaped)}.
function compose(rp, s, t, order, lines, vals, parts = {}) {
  const e = rp.esc;
  const html = '<div style="' + WRAP + '">'
    + '<h2 style="font-size:22px;margin:0 0 16px">' + e(cfg.line(cfg.fill(t.heading, vals))) + '</h2>'
    + cfg.paragraphs(e, cfg.fill(t.intro, vals))
    + '<h3>Order #' + e(String(order.id)) + '</h3>' + table(rp, s, order, lines)
    + (parts.address ? '<h3 style="margin-top:24px">Shipping address</h3><p>' + address(rp, order.meta || {}) + '</p>' : '')
    + (parts.after || '')
    + (t.additional ? '<div style="margin-top:24px">' + cfg.paragraphs(e, cfg.fill(t.additional, vals)) + '</div>' : '')
    + '</div>';
  return { subject: cfg.line(cfg.fill(t.subject, vals)), html };
}

// Store addresses: the email's recipient list, else the site admin email (at most 5 valid ones).
async function adminTo(rp, t) {
  return String(t.recipient || (await rp.getOption('admin_email')) || '').split(',').map((x) => x.trim()).filter((x) => EMAIL_RE.test(x)).slice(0, 5);
}

async function orderPaid(rp, s, order, lines) {
  const m = order.meta;
  const vals = values(rp, s, order);
  const customer = String(m._billing_email || '');
  const mine = cfg.effective('processing', await cfg.stored(rp, 'processing'));
  if (EMAIL_RE.test(customer) && mine.enabled) {
    const c = compose(rp, s, mine, order, lines, vals, { address: true });
    await rp.sendMail(customer, c.subject, '', replyTo(s), { html: c.html });
  }
  const store = cfg.effective('new_order', await cfg.stored(rp, 'new_order'));
  if (!store.enabled) return;
  const to = await adminTo(rp, store);
  if (to.length) {
    const c = compose(rp, s, store, order, lines, vals, { address: true });
    await rp.sendMail(to, c.subject, '', EMAIL_RE.test(customer) ? customer : undefined, { html: c.html });
  }
}

// Review links in the completed email (only link + product name; a failure never stops the email). The order
// passed in may still carry its old status: this email is only sent for a completed order.
async function reviewLinks(rp, s, order, lines) {
  let list = [];
  try { list = (await require('./reviews.js').links(rp, s, order, lines)).filter((l) => !l.done); } catch (e) { await rp.log('order #' + order.id + ': review links for email: ' + cfg.scrub((e && e.message) || e), 'warning'); }
  if (!list.length) return '';
  const e = rp.esc;
  return '<h3 style="margin-top:24px">How did you like it?</h3><p>Once it has arrived, tell other customers what you think. Only you can use these links.</p><ul style="padding-left:20px">' +
    list.map((l) => '<li style="margin-bottom:8px"><a href="' + e(l.url) + '" style="color:#c8102e">Review ' + e(l.name) + '</a></li>').join('') + '</ul>';
}

// "Your order is complete" (WooCommerce's customer_completed_order; off when its setting says enabled: no).
async function orderCompleted(rp, s, order, lines) {
  const t = cfg.effective('completed', await cfg.stored(rp, 'completed'));
  if (!t.enabled) return false;
  const customer = String(order.meta._billing_email || '');
  if (!EMAIL_RE.test(customer)) return false;
  const after = await reviewLinks(rp, s, Object.assign({}, order, { status: 'wc-completed' }), lines);
  const c = compose(rp, s, t, order, lines, values(rp, s, order), { address: true, after });
  await rp.sendMail(customer, c.subject, '', replyTo(s), { html: c.html });
  return true;
}

// "Your order #N has been refunded" (WooCommerce's customer_refunded_order). r: {cents, full, reason}.
async function orderRefunded(rp, s, order, lines, r) {
  const t = cfg.effective('refunded', await cfg.stored(rp, 'refunded'));
  if (!t.enabled) return false;
  const customer = String(order.meta._billing_email || '');
  if (!EMAIL_RE.test(customer)) return false;
  const vals = values(rp, s, order, { '{refund_amount}': formatPrice(s, r.cents), '{refund_status}': r.full ? 'has been refunded' : 'has been partially refunded' });
  const after = r.reason ? '<p style="margin-top:24px">Reason: ' + rp.esc(r.reason) + '</p>' : '';
  const c = compose(rp, s, t, order, lines, vals, { after });
  await rp.sendMail(customer, c.subject, '', replyTo(s), { html: c.html });
  return true;
}

// Store notice after a status change, as WooCommerce: failed from pending / on hold; cancelled from processing /
// on hold (abandoned pending orders that are cancelled send nothing). Never throws: the status change stands.
async function statusNotice(rp, order, from, to) {
  const name = to === 'wc-failed' && (from === 'wc-pending' || from === 'wc-on-hold') ? 'failed'
    : to === 'wc-cancelled' && (from === 'wc-processing' || from === 'wc-on-hold') ? 'cancelled' : '';
  if (!name) return false;
  try {
    const t = cfg.effective(name, await cfg.stored(rp, name));
    if (!t.enabled) return false;
    const recipients = await adminTo(rp, t);
    if (!recipients.length) return false;
    const s = await require('./settings.js').load(rp);
    const lines = await require('./orders.js').items(rp, order.id);
    const c = compose(rp, s, t, order, lines, values(rp, s, order), { address: true });
    const customer = String(order.meta._billing_email || '');
    await rp.sendMail(recipients, c.subject, '', EMAIL_RE.test(customer) ? customer : undefined, { html: c.html });
    return true;
  } catch (e) {
    try { await rp.log('order #' + order.id + ' ' + name + ' email failed: ' + cfg.scrub((e && e.message) || e), 'warning'); } catch (e2) { /* never throws */ }
    return false;
  }
}

// A sample order (no customer data) for test emails.
function sampleOrder(rp) {
  const order = {
    id: 1234, date: new Date().toISOString().slice(0, 10),
    meta: { _billing_first_name: 'Alex', _billing_last_name: 'Sample', _shipping_first_name: 'Alex', _shipping_last_name: 'Sample', _shipping_address_1: '1 Sample Street', _shipping_city: 'Colombo', _shipping_country: 'LK', _order_total: '25.00' },
  };
  const lines = [
    { type: 'line_item', name: 'Sample product', meta: { _qty: '2', _line_total: '20.00', _line_tax: '0' } },
    { type: 'shipping', name: 'Flat rate', meta: { cost: '5.00' } },
  ];
  return { order, lines };
}

// Test email with the given (maybe unsaved) texts to one address. t: cfg.effective() shape.
async function sendTest(rp, s, name, t, to) {
  const { order, lines } = sampleOrder(rp);
  const extra = name === 'refunded' ? { '{refund_amount}': formatPrice(s, 2500), '{refund_status}': 'has been refunded' } : {};
  const c = compose(rp, s, t, order, lines, values(rp, s, order, extra), { address: name !== 'refunded' });
  return rp.sendMail(to, '[Test] ' + c.subject, '', replyTo(s), { html: '<p style="font-family:Arial,sans-serif;color:#666">This is a test with a sample order.</p>' + c.html });
}

module.exports = { orderPaid, orderCompleted, orderRefunded, statusNotice, sendTest };
