// The order emails and their editable text. Each email keeps WooCommerce's option map (enabled, recipient, subject,
// heading, additional_content); RP Shop adds rps_intro (the opening text). Empty subject / heading / intro: the default.
const { readValue, readStrict } = require('./php.js');

// to: 'admin' (recipient list, else the site admin email) or 'customer' (billing email).
const EMAILS = {
  new_order: {
    key: 'woocommerce_new_order_settings', label: 'New order', to: 'admin', who: 'Sent to the store when an order is paid.',
    subject: '[{site_title}] New order #{order_number}', heading: 'New order: #{order_number}',
    intro: 'You have a new paid order from {customer_name}.',
  },
  cancelled: {
    key: 'woocommerce_cancelled_order_settings', label: 'Cancelled order', to: 'admin', who: 'Sent to the store when a processing or on-hold order is cancelled.',
    subject: '[{site_title}] Order #{order_number} has been cancelled', heading: 'Order cancelled: #{order_number}',
    intro: 'Order #{order_number} from {customer_name} has been cancelled.',
  },
  failed: {
    key: 'woocommerce_failed_order_settings', label: 'Failed order', to: 'admin', who: 'Sent to the store when payment fails for a pending or on-hold order.',
    subject: '[{site_title}] Order #{order_number} has failed', heading: 'Order failed: #{order_number}',
    intro: 'Payment for order #{order_number} from {customer_name} has failed.',
  },
  processing: {
    key: 'woocommerce_customer_processing_order_settings', label: 'Order received', to: 'customer', who: 'Sent to the customer when their order is paid.',
    subject: '{site_title}: your order #{order_number} is confirmed', heading: 'Thank you for your order',
    intro: 'Hi {customer_first_name},\n\nThank you for your order. We have received your payment and are getting your order ready.',
  },
  completed: {
    key: 'woocommerce_customer_completed_order_settings', label: 'Order completed', to: 'customer', who: 'Sent to the customer when you mark the order completed.',
    subject: '{site_title}: your order #{order_number} is complete', heading: 'Your order is on its way',
    intro: 'Hi {customer_first_name},\n\nYour order has been completed and is on its way to you.',
  },
  refunded: {
    key: 'woocommerce_customer_refunded_order_settings', label: 'Order refunded', to: 'customer', who: 'Sent to the customer when you refund an order (in full or in part).',
    subject: '{site_title}: your order #{order_number} {refund_status}', heading: 'Order refunded',
    intro: 'Hi {customer_first_name},\n\nYour order #{order_number} {refund_status}. Amount refunded: {refund_amount}.\n\nDepending on your bank, it can take a few days before the money is back on your account.',
  },
};

const PLACEHOLDERS = {
  '{site_title}': 'Store name (Store name in emails, else the site title)',
  '{site_url}': 'Site address, e.g. buygoldenpearl.com',
  '{order_number}': 'Order number',
  '{order_date}': 'Order date, e.g. 14 Dec 2026',
  '{customer_first_name}': 'Customer first name',
  '{customer_name}': 'Customer full name',
  '{refund_amount}': 'Refunded amount (refund email only)',
  '{refund_status}': '"has been refunded" or "has been partially refunded" (refund email only)',
};
// WooCommerce's names for the same values (texts saved by WooCommerce keep working).
const ALIASES = { '{site_address}': '{site_url}', '{blogname}': '{site_title}', '{order_billing_full_name}': '{customer_name}' };

const LIMITS = { subject: 200, heading: 200, intro: 2000, additional_content: 2000 };
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// Stored map (prototype-free) of one email, read leniently (sending: unreadable = defaults).
async function stored(rp, name) {
  return Object.assign(Object.create(null), readValue(await rp.getOption(EMAILS[name].key)));
}

// For saving: null when stored text can't be read (a write would drop WooCommerce's other keys). getOption also
// gives undefined on a host error: an empty read is read once more before it counts as "never saved".
async function storedStrict(rp, name) {
  let raw = await rp.getOption(EMAILS[name].key);
  if (raw === undefined || raw === null || raw === '') raw = await rp.getOption(EMAILS[name].key);
  const v = readStrict(raw);
  return v === null ? null : Object.assign(Object.create(null), v);
}

// WooCommerce allowed some HTML in its email texts: its tags are dropped and common entities decoded once, so
// the text reads plainly (RP Shop texts are plain and escaped when sent). Other text with < > stays as typed.
const WC_TAGS = /<\/?(?:p|br|strong|b|em|i|u|a|span|div|ul|ol|li|h[1-6])\b[^>]*>/gi;
const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&#039;': "'", '&nbsp;': ' ' };
const plain = (t) => String(t).replace(WC_TAGS, '').replace(/&(?:amp|lt|gt|quot|nbsp|#0?39);/g, (m) => ENTITIES[m]);

// What the email uses: stored text or the default; enabled unless stored 'no'.
function effective(name, conf) {
  const d = EMAILS[name];
  const str = (k) => (typeof conf[k] === 'string' ? plain(conf[k]) : '');
  return {
    enabled: conf.enabled !== 'no',
    recipient: str('recipient'),
    subject: str('subject').trim() || d.subject,
    heading: str('heading').trim() || d.heading,
    intro: str('rps_intro').trim() || d.intro,
    additional: str('additional_content').trim(),
  };
}

// Replace placeholders with plain values (the caller escapes for HTML). Unknown {words} stay as typed.
function fill(textIn, values) {
  return String(textIn).replace(/\{[a-z_]{1,30}\}/g, (k) => {
    const key = own(ALIASES, k) ? ALIASES[k] : k;
    return own(values, key) ? String(values[key]) : k;
  });
}

// One line for a subject: no control characters, at most 250 characters.
const line = (t) => String(t).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 250);

// Plain text -> HTML paragraphs (blank line = new paragraph, line break kept). esc: rp.esc.
function paragraphs(esc, t, style) {
  return String(t).replace(/\r\n?/g, '\n').split(/\n{2,}/).map((p) => p.trim()).filter(Boolean)
    .map((p) => '<p' + (style ? ' style="' + style + '"' : '') + '>' + p.split('\n').map(esc).join('<br>') + '</p>').join('');
}

// Log text without email addresses (core errors may repeat the recipient).
const scrub = (t) => String(t).replace(/[^\s@<>"']{1,64}@[^\s@<>"']{1,255}/g, '[email]').slice(0, 300);

module.exports = { EMAILS, PLACEHOLDERS, LIMITS, stored, storedStrict, effective, fill, line, paragraphs, scrub, plain };
