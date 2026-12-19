// My account, signed in: data for templates/account/*.html (Orders, one order, Addresses, Saved card, Account
// details). Only the signed-in customer's own data: orders by _customer_user, user meta of their own id.
// Plain data only; the templates escape.
const orders = require('../orders.js');
const { formatPrice } = require('../settings.js');
const { toCents } = require('../util.js');
const { COUNTRIES } = require('../countries.js');
const { ADDRESS } = require('../schema.js');
const states = require('../states.js');
const { date } = require('../admin/format.js');

const PER_PAGE = 10;
const VISIBLE = orders.STATUS_NAMES.filter((x) => x !== 'wc-checkout-draft');
const LIST_META = ['_order_total', '_order_key', '_customer_user', '_payment_method_title', '_rps_dispute_lost'];
const home = (rp) => String((((rp.context() || {}).site || {}).url) || '/').replace(/\/?$/, '/');
const url = (rp, q) => home(rp) + 'my-account/' + (q ? '?' + q : '');
const payUrl = (rp, id, key) => home(rp) + 'checkout/order-pay/' + id + '/?key=' + encodeURIComponent(key);
// Never after a lost dispute (0.27.0: the payment was taken back).
const payable = (status, key, lost) => (status === 'wc-pending' || status === 'wc-failed') && !!key && !lost;

// Address form names: never billing_* / shipping_* (snapshot-guard markers billing_first_name, shipping_first_name;
// a theme may run that check on rendered HTML). Read back by account/index.js cleanAddress.
const FORM_PREFIX = { billing: 'rps_bill_', shipping: 'rps_ship_' };

const TABS = [['orders', 'Orders'], ['addresses', 'Addresses'], ['card', 'Saved card'], ['account', 'Account details']];

// One-click sign-out (core logoutUrl: no "really log out?" screen), back to My account. If the core can't make
// the link, the core sign-out page (with its confirmation) still works.
async function signOutUrl(rp) {
  try {
    // ?rps_signed_out=1: My account then clears this browser's cart cookies (lib/account/index.js render).
    const u = await rp.logoutUrl('/my-account/?rps_signed_out=1');
    if (typeof u === 'string' && u) return u;
  } catch (e) {
    await rp.log('sign-out link: ' + String((e && e.message) || e).slice(0, 200), 'warning');
  }
  return home(rp) + 'rp-login?action=logout&redirect_to=' + encodeURIComponent(url(rp, 'rps_signed_out=1'));
}

async function nav(rp, current, showCard) {
  return {
    items: TABS.filter(([k]) => k !== 'card' || showCard).map(([k, label]) => ({ url: url(rp, k === 'orders' ? '' : 'view=' + k), label, current: k === current })),
    sign_out_url: await signOutUrl(rp),
  };
}

async function orderList(rp, s, me, paged) {
  const r = await rp.queryPosts({
    post_type: 'shop_order', post_status: VISIBLE, posts_per_page: PER_PAGE, paged, orderby: 'date', order: 'DESC',
    meta_query: [{ key: '_customer_user', value: String(me.id) }],
  }, { metaKeys: LIST_META, content: false });
  const pages = Number(r.max_num_pages) || 1;
  return {
    paged,
    list: (r.posts || []).map((p) => {
      const m = p.meta || p;
      const status = String(p.status || '');
      return {
        id: Number(p.id), url: url(rp, 'view=order&id=' + Number(p.id)), date: date(p.date), status: orders.LABEL[status] || status,
        total: formatPrice(s, toCents(m._order_total, s.decimals)), pay_url: payable(status, m._order_key, m._rps_dispute_lost) ? payUrl(rp, p.id, String(m._order_key)) : '',
      };
    }),
    newer_url: paged > 1 && pages > 1 ? url(rp, 'paged=' + (paged - 1)) : '',
    older_url: paged < pages ? url(rp, 'paged=' + (paged + 1)) : '',
  };
}

function addressLines(m, kind) {
  const g = (k) => String(m['_' + kind + '_' + k] || '');
  const country = COUNTRIES[g('country')] || g('country');
  return [[g('first_name'), g('last_name')].filter(Boolean).join(' '), g('company'), g('address_1'), g('address_2'), [g('city'), states.name(g('country'), g('state')), g('postcode')].filter(Boolean).join(' '), country, g('phone')]
    .filter(Boolean);
}

// {order, review_links}. Someone else's order, or none: found false (no hint that the number exists).
async function orderDetail(rp, s, me, id) {
  const order = await orders.get(rp, id);
  if (!order || String(order.meta._customer_user || '') !== String(me.id) || order.status === 'wc-checkout-draft') {
    return { order: { found: false, back_url: url(rp) }, review_links: [] };
  }
  const m = order.meta;
  const lines = await orders.items(rp, order.id);
  const money = (v) => formatPrice(s, toCents(v, s.decimals));
  const rows = lines.filter((l) => l.type === 'line_item').map((l) => ({ label: String(l.name || '') + ' × ' + String(l.meta._qty || 1), value: money(Number(l.meta._line_total || 0) + Number(l.meta._line_tax || 0)), cls: '' }));
  const ship = lines.find((l) => l.type === 'shipping');
  if (ship) rows.push({ label: 'Shipping', value: Number(ship.meta.cost) > 0 ? money(ship.meta.cost) : String(ship.name || ''), cls: '' });
  for (const f of lines.filter((l) => l.type === 'fee')) rows.push({ label: String(f.name || ''), value: money(f.meta._line_total || f.meta._fee_amount || 0), cls: '' });
  if (Number(m._cart_discount) > 0) rows.push({ label: 'Discount', value: '-' + money(m._cart_discount), cls: '' });
  rows.push({ label: 'Total', value: money(m._order_total), cls: 'rps-total' });
  return {
    order: {
      found: true, back_url: url(rp), id: Number(order.id), date: date(order.date), status: orders.LABEL[order.status] || order.status,
      pay_url: payable(order.status, m._order_key, m._rps_dispute_lost) ? payUrl(rp, order.id, String(m._order_key)) : '',
      rows, payment_method: String(m._payment_method_title || ''), billing: addressLines(m, 'billing'), shipping: addressLines(m, 'shipping'),
    },
    review_links: order.status === 'wc-completed' ? await require('../reviews.js').safeLinks(rp, s, order, lines) : [],
  };
}

const LABELS = { first_name: 'First name', last_name: 'Last name', company: 'Company (optional)', address_1: 'Street address', address_2: 'Apartment, suite, unit (optional)', city: 'Town / City', state: 'State / County (optional)', postcode: 'Postcode / ZIP (optional)', country: 'Country / Region', phone: 'Phone' };
const AUTO = { first_name: 'given-name', last_name: 'family-name', company: 'organization', address_1: 'address-line1', address_2: 'address-line2', city: 'address-level2', state: 'address-level1', postcode: 'postal-code', country: 'country', phone: 'tel' };

// Fields for templates/account/addresses.html. State by the saved country (WooCommerce's list as a dropdown, nothing
// where the country has none); after a country change the save keeps a valid state only.
function addressFields(kind, values, countries) {
  return ADDRESS.map((k) => {
    const base = { id: 'rps-' + kind + '-' + k.replace(/_/g, '-'), name: FORM_PREFIX[kind] + k, value: String(values[k] || ''), autocomplete: kind + ' ' + AUTO[k], label: LABELS[k], optional: false, state_country: null, options: [], type: 'text', max: 150, kind: 'text', placeholder: '' };
    if (k === 'state') {
      const r = states.rules(values.country);
      base.state_country = { name: FORM_PREFIX[kind] + 'state_country', value: String(values.country || '') };
      base.label = r.label;
      base.optional = !r.required;
      if (r.type === 'hidden') return Object.assign(base, { kind: 'hidden' });
      if (r.type === 'select') {
        const cur = states.normalise(values.country, base.value) || '';
        return Object.assign(base, { kind: 'select', placeholder: 'Select an option…', options: r.options.map(([code, nm]) => ({ code, name: nm, selected: code === cur })) });
      }
      return Object.assign(base, { max: 100 });
    }
    if (k === 'country') return Object.assign(base, { kind: 'select', placeholder: 'Select a country / region…', options: countries.map((c) => ({ code: c, name: COUNTRIES[c], selected: c === base.value })) });
    if (k === 'phone') base.type = 'tel';
    return base;
  });
}

function addressesData(saved, countries) {
  return { billing: addressFields('billing', saved.billing, countries), shipping: addressFields('shipping', saved.shipping, countries) };
}

// profile: {email, first_name, last_name}; verified: email confirmed; pendingChange: {email} waiting for confirmation.
function detailsData(rp, profile, verified, pendingChange, isCustomer) {
  return {
    first_name: String(profile.first_name || ''), last_name: String(profile.last_name || ''), email: String(profile.email || ''), verified: !!verified,
    pending_email: pendingChange ? String(pendingChange.email || '') : '', is_customer: !!isCustomer, password_url: home(rp) + 'rp-login?action=lostpassword',
  };
}

module.exports = { nav, orderList, orderDetail, addressesData, detailsData, url, FORM_PREFIX };
