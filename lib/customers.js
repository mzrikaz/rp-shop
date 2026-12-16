// Customers = people who placed orders, grouped by billing email (as WooCommerce's customer list). Read-only,
// built from the shop_order posts' billing meta on each admin view (no copy of personal data is stored or cached).
const { LISTABLE } = require('./admin/format.js');
const { toCents } = require('./util.js');

const PER_QUERY = 300;
const MAX_PAGES = 67; // about 20 000 orders
const PAID = new Set(['wc-processing', 'wc-completed']);
const META = ['_billing_first_name', '_billing_last_name', '_billing_email', '_billing_phone', '_billing_country', '_billing_city', '_order_total', '_customer_user'];

const text = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);

// -> {list: [{key, name, email, phone, country, city, account, orders, paid, spent (cents), first, last}], truncated}
async function all(rp, s) {
  const byKey = new Map();
  // A new order placed while pages load shifts rows down a page: count each order once.
  const seen = new Set();
  let truncated = false;
  for (let paged = 1; ; paged++) {
    // Bounded: MAX_PAGES queries of 300 orders, newest first (a cut drops the oldest orders, not the newest).
    const r = await rp.queryPosts({ post_type: 'shop_order', post_status: LISTABLE, posts_per_page: PER_QUERY, paged, orderby: 'ID', order: 'DESC' }, { metaKeys: META, content: false });
    // Fail closed: a failed read shows the error notice, never a short list.
    if (!r || r.error || !Array.isArray(r.posts)) throw new Error('orders could not be read' + (r && r.error ? ': ' + String(r.error).slice(0, 200) : ''));
    for (const p of r.posts) {
      const id = Number(p.id);
      if (seen.has(id)) continue;
      seen.add(id);
      add(byKey, p, s);
    }
    if (r.posts.length < PER_QUERY) break;
    if (paged >= MAX_PAGES) { truncated = true; break; }
  }
  return { list: [...byKey.values()], truncated };
}

// Orders arrive newest first. Contact details (name, phone, city, country) come together from one order: the
// newest paid order, else the newest order (an unpaid order anyone can place must not replace a buyer's details).
function add(byKey, p, s) {
  const m = p.meta || {};
  const email = text(m._billing_email, 200).toLowerCase();
  const user = Number(m._customer_user) || 0;
  // No email (old manual orders): one row per account, else per order.
  const key = email ? 'e:' + email : user ? 'u:' + user : 'o:' + Number(p.id);
  const date = String(p.date || '').replace('T', ' ').slice(0, 19);
  const paid = PAID.has(String(p.status));
  let c = byKey.get(key);
  if (!c) {
    c = { key, email, name: '', phone: '', country: '', city: '', account: false, orders: 0, paid: 0, spent: 0, first: date, last: date, fromPaid: false, hasContact: false };
    byKey.set(key, c);
  }
  if (!c.hasContact || (paid && !c.fromPaid)) {
    c.name = text([m._billing_first_name, m._billing_last_name].filter(Boolean).join(' '), 120);
    c.phone = text(m._billing_phone, 40);
    c.country = text(m._billing_country, 2).toUpperCase();
    c.city = text(m._billing_city, 80);
    c.hasContact = true;
    c.fromPaid = paid;
  }
  if (user) c.account = true;
  c.orders += 1;
  if (paid) { c.paid += 1; c.spent += toCents(m._order_total, s.decimals) || 0; }
  if (date && (!c.first || date < c.first)) c.first = date;
  if (date > c.last) c.last = date;
}

module.exports = { all, MAX_ORDERS: PER_QUERY * MAX_PAGES };
