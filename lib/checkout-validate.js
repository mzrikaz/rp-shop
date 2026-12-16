// Checkout form input -> validated items and customer. Field names start with rps_ (never WooCommerce's
// billing_* names: the theme hides old saved checkout snapshots that contain those).
const { field, EMAIL_RE } = require('./util.js');
const { COUNTRIES } = require('./countries.js');
const { shipCountries } = require('./settings.js');
const states = require('./states.js');

const PHONE_RE = /^[+0-9 ().-]{6,25}$/;
const MAX_QTY = 99;

const FIELDS = {
  email: { label: 'Email address', required: true, max: 190 },
  phone: { label: 'Phone', required: true, max: 25 },
  first_name: { label: 'First name', required: true, max: 80 },
  last_name: { label: 'Last name', required: true, max: 80 },
  address_1: { label: 'Street address', required: true, max: 150 },
  address_2: { label: 'Apartment, suite, unit (optional)', required: false, max: 150 },
  city: { label: 'Town / City', required: true, max: 100 },
  state: { label: 'State / County (optional)', required: false, max: 100 },
  postcode: { label: 'Postcode / ZIP (optional)', required: false, max: 20 },
  country: { label: 'Country / Region', required: true, max: 2 },
};

// Quantities: qty_<productId> fields, or ?add-to-cart=<id>&quantity=<n> on first load.
function quantities(input, list) {
  const out = {};
  for (const p of list) {
    const raw = input['qty_' + p.id];
    if (raw === undefined) continue;
    let q = parseInt(raw, 10);
    if (!isFinite(q) || q < 0) q = 0;
    out[p.id] = Math.min(q, p.sold_individually ? 1 : MAX_QTY);
  }
  return out;
}

function items(qty, list) {
  const out = [];
  // Options sharing their parent's stock count together (stock_id), as WooCommerce.
  const used = new Map();
  for (const p of list) {
    const q = qty[p.id] || 0;
    if (q <= 0) continue;
    if (!p.in_stock) return { error: p.title + ' is out of stock.', field: 'qty_' + p.id };
    const sid = p.stock_id || p.id;
    const total = (used.get(sid) || 0) + q;
    used.set(sid, total);
    if (p.capped && total > p.stock) return { error: sid === p.id ? 'Only ' + p.stock + ' left of ' + p.title + '.' : 'Only ' + p.stock + ' left of ' + p.title + ' and its other options together.', field: 'qty_' + p.id };
    out.push({ product: p, qty: q });
  }
  if (!out.length) return { error: 'Please choose at least one product.', field: list.length ? 'qty_' + list[0].id : '' };
  return { items: out };
}

function customer(input, s) {
  const v = {};
  for (const [k, f] of Object.entries(FIELDS)) v[k] = field(input['rps_' + k], f.max);
  v.email = v.email.toLowerCase();
  v.country = v.country.toUpperCase();
  for (const [k, f] of Object.entries(FIELDS)) {
    if (f.required && !v[k]) return { error: f.label + ' is required.', field: 'rps_' + k };
  }
  if (!EMAIL_RE.test(v.email)) return { error: 'Please enter a valid email address.', field: 'rps_email' };
  if (!PHONE_RE.test(v.phone)) return { error: 'Please enter a valid phone number.', field: 'rps_phone' };
  if (!shipCountries(s, COUNTRIES).includes(v.country)) return { error: 'We can\'t ship to that country.', field: 'rps_country' };
  // State per country (WooCommerce's lists and rules): a known code, hidden ones empty, free text elsewhere.
  const sr = states.rules(v.country);
  const st = states.normalise(v.country, v.state);
  if (st === null) return { error: 'Please choose a ' + sr.label.toLowerCase() + ' from the list.', field: 'rps_state' };
  if (sr.required && !st) return { error: sr.label + ' is required.', field: 'rps_state' };
  v.state = st;
  const address = { first_name: v.first_name, last_name: v.last_name, company: '', address_1: v.address_1, address_2: v.address_2, city: v.city, state: v.state, postcode: v.postcode, country: v.country, phone: v.phone };
  return { customer: { email: v.email, billing: address, shipping: { ...address }, note: '' } };
}

module.exports = { FIELDS, quantities, items, customer };
