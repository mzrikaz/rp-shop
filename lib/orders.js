// Orders in WooCommerce's legacy format (as the 892 existing ones): shop_order post + _ meta,
// order items + itemmeta, and an order stats row (WooCommerce analytics format). Tables: store-tables.js.
const { centsToDecimal, phpSerialize, ok, rowsOf, countOf, SESSION_RE } = require('./util.js');
const store = require('./store-tables.js');
const { ORDER_STATUSES, ADDRESS, ORDER_META } = require('./schema.js');
const notes = require('./order-notes.js');
const STATUS_NAMES = ORDER_STATUSES.map(([s]) => s);
const LABEL = Object.fromEntries(ORDER_STATUSES);
const COUNTS = { key: 'order-counts', group: 'rp-shop' };
const NO_PAGES = { affectsPages: false };

const pad = (n) => String(n).padStart(2, '0');
const sqlDate = (d) => d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()) + ' ' + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes()) + ':' + pad(d.getUTCSeconds());

async function siteTimes(rp) {
  const offset = Number(await rp.getOption('gmt_offset')) || 0;
  const now = new Date();
  return { gmt: sqlDate(now), local: sqlDate(new Date(now.getTime() + offset * 3600000)), unix: Math.floor(now.getTime() / 1000) };
}

// Orders are refused only when store-tables.js can't write (half-present WooCommerce set, pending, or conflict); a
// fresh install uses RP Shop's own tables. missingOrderTables: [] when orders can be saved, else what is wrong
// (missing WooCommerce names, or the source name).
const NO_TABLES = 'order tables missing';
const NO_TABLES_TEXT = 'Customers are told the shop cannot take orders yet.';
async function missingOrderTables(rp) {
  const s = await store.open(rp);
  return s.ready ? [] : s.missing.length ? s.missing : [s.source];
}

function orderKey(rp) {
  return 'wc_order_' + rp.randomToken(18).replace(/[^A-Za-z0-9]/g, '').slice(0, 13);
}

// totals: from totals.calculate; customer: {email, billing: {...}, shipping: {...}, note}; gateway: {id, title};
// userId: the signed-in customer's account (0: guest), WooCommerce's _customer_user.
// session: the checkout tab id (rps_session); saved as _rps_session (not REST meta) for recovery add-ons.
// o.via 'admin' (staff made it, e.g. Duplicate): _created_via admin, no staff IP or browser on the order.
async function create(rp, s, totals, customer, gateway, userId = 0, page = 'embed', session = '', o = {}) {
  const st = await store.open(rp);
  if (!st.ready) {
    const e = new Error(NO_TABLES + ': ' + (st.missing.join(', ') || st.source));
    e.code = NO_TABLES;
    throw e;
  }
  const t = await siteTimes(rp);
  const admin = o.via === 'admin';
  const req = admin ? {} : rp.request() || {};
  const d = (c) => centsToDecimal(c, s.decimals);
  const key = orderKey(rp);
  const meta = {
    _order_key: key,
    _customer_user: String(Number(userId) > 0 ? Number(userId) : 0),
    _payment_method: gateway.id,
    _payment_method_title: gateway.title,
    _customer_ip_address: String(req.ip || '').slice(0, 100),
    _customer_user_agent: String(req.user_agent || '').slice(0, 250),
    _created_via: admin ? 'admin' : 'checkout',
    _rps_checkout_page: page === 'checkout' ? 'checkout' : 'embed',
    _order_currency: s.currency,
    _cart_discount: d(totals.discount),
    _cart_discount_tax: d(totals.discount_tax),
    _order_shipping: d(totals.shipping ? totals.shipping.cost : 0),
    _order_shipping_tax: d(totals.shipping_tax),
    _order_tax: d(totals.cart_tax),
    _order_total: d(totals.total),
    _prices_include_tax: s.prices_include_tax ? 'yes' : 'no',
    _billing_email: customer.email,
  };
  for (const k of ADDRESS) {
    meta['_billing_' + k] = customer.billing[k] || '';
    meta['_shipping_' + k] = customer.shipping[k] || '';
  }
  // WooCommerce's _cart_hash (0.30.0): what was bought (product or option id and quantity, sorted) and the total, so a
  // payment add-on can tell the same purchase placed again (Stripe's duplicate payment check) from a different one.
  try {
    const parts = totals.lines.map((l) => Number(l.product.id) + ':' + Number(l.qty)).sort();
    meta._cart_hash = String(await rp.hash('sha256', parts.join(',') + '|' + d(totals.total))).slice(0, 32);
  } catch (e) { /* no hash: add-ons skip the check */ }
  meta._billing_address_index = ADDRESS.map((k) => customer.billing[k] || '').concat(customer.email).join(' ');
  meta._shipping_address_index = ADDRESS.map((k) => customer.shipping[k] || '').join(' ');

  const created = await rp.api('POST', '/wp/v2/shop_order', {
    title: 'Order – ' + t.local.slice(0, 16),
    status: 'wc-pending',
    excerpt: customer.note || '',
    comment_status: 'closed',
    meta,
  });
  const id = created && Number(created.id);
  if (!id) throw new Error('order not created: ' + JSON.stringify(created && (created.message || created.code || created)).slice(0, 300));

  try {
    // Items, their meta and the stats row in one transaction (the post itself is REST: it can't join).
    await writeItems(rp, st, s, id, totals, {
      order_id: id, parent_id: 0, date_created: t.local, date_created_gmt: t.gmt,
      num_items_sold: totals.lines.reduce((n, l) => n + l.qty, 0),
      total_sales: Number(d(totals.total)), tax_total: Number(d(totals.cart_tax + totals.shipping_tax)),
      shipping_total: Number(d(totals.shipping ? totals.shipping.cost : 0)),
      net_total: Number(d(totals.total - totals.cart_tax - totals.shipping_tax - (totals.shipping ? totals.shipping.cost : 0))),
      returning_customer: 0, status: 'wc-pending', customer_id: 0, payment_method: gateway.id,
    });
  } catch (e) {
    // Items are part of the order: without them it must not be paid. Mark it failed and report.
    await rp.api('POST', '/wp/v2/shop_order/' + id, { status: 'wc-failed' });
    throw e;
  }
  // The orders list counts are cached 5 minutes: a new order shows at once.
  try { await rp.cache.delete(COUNTS.key, COUNTS.group); } catch (e) { /* counts refresh within 5 minutes */ }
  // Dashboard sales widget (lazy: dashboard.js requires this file).
  await require('./dashboard.js').forget(rp);
  // Written directly: registered order meta goes out through REST, this key must not.
  if (SESSION_RE.test(String(session || ''))) {
    try {
      const r = await rp.updatePostMeta(id, '_rps_session', String(session));
      if (r && r.error) throw new Error(String(r.error));
    } catch (e) {
      await rp.log('order #' + id + ': _rps_session not saved: ' + String((e && e.message) || e).slice(0, 200), 'warning');
    }
  }
  return { id, key };
}

// All item rows, their meta and the stats row in one transaction (st: store-tables handle).
async function writeItems(rp, st, s, orderId, totals, statsRow) {
  const d = (c) => centsToDecimal(c, s.decimals);
  const ops = [];
  const item = (name, type, meta) => {
    const n = ops.length;
    ops.push(st.ins('items', { order_item_name: name, order_item_type: type, order_id: orderId }));
    for (const [k, v] of Object.entries(meta)) ops.push(st.ins('itemmeta', { order_item_id: '$' + n + '.id', meta_key: k, meta_value: String(v) }));
  };
  // WooCommerce's per-rate tax data (0.31.0: several rates). Maps {rateId: cents} -> {rateId: 'n.nn'}.
  const dec = (map) => { const o = {}; for (const [k, v] of Object.entries(map || {})) if (v) o[k] = d(v); return o; };
  const filled = (o) => (Object.keys(o).length ? o : []);
  const taxData = (l) => phpSerialize({ total: filled(dec(l.taxes)), subtotal: filled(dec(l.subtotal_taxes)) });
  for (const l of totals.lines) {
    // A product option (variation): WooCommerce's line format, the parent in _product_id, the option in
    // _variation_id, and one visible meta per choice (attribute slug -> value, as WooCommerce writes them).
    const p = l.product;
    const choices = {};
    for (const c of p.choices || []) if (c.value) choices[c.key] = c.value;
    item(p.title, 'line_item', {
      _product_id: p.parent_id || p.id, _variation_id: p.parent_id ? p.id : 0, _qty: l.qty, _tax_class: l.product.tax_class, _line_subtotal: d(l.subtotal), _line_subtotal_tax: d(l.subtotal_tax),
      _line_total: d(l.total), _line_tax: d(l.tax), _line_tax_data: taxData(l),
      ...choices,
    });
  }
  if (totals.shipping) {
    const sh = totals.shipping;
    item(sh.title, 'shipping', {
      method_id: sh.method_id, instance_id: sh.instance_id, cost: d(sh.cost), total_tax: d(sh.tax),
      taxes: phpSerialize({ total: filled(dec(sh.taxes)) }),
      Items: totals.lines.map((l) => l.product.title + ' × ' + l.qty).join(', '),
    });
  }
  if (totals.coupon) item(totals.coupon.code, 'coupon', { discount_amount: d(totals.discount), discount_amount_tax: d(totals.discount_tax) });
  // One tax line per rate charged, as WooCommerce writes them.
  for (const t of totals.taxes || (totals.tax ? [totals.tax] : [])) {
    // rate_code as WC_Tax::get_rate_code: COUNTRY-STATE-NAME-PRIORITY, upper case, empty parts left out.
    const code = [t.country, t.state, t.label || 'TAX', t.priority].filter((x) => x !== undefined && x !== null && x !== '' && x !== 0).join('-').toUpperCase();
    item(t.label, 'tax', { rate_id: t.rate_id, label: t.label, rate_code: code, compound: t.compound ? 1 : 0, tax_amount: d(t.cart), shipping_tax_amount: d(t.shipping), rate_percent: t.rate });
  }
  ops.push(st.ins('stats', statsRow));
  ok(await st.transaction(ops.map((o) => Object.assign(o, { affects_pages: false }))), 'order items');
}

// One order with the fields the shop needs (status, key, totals, payment, billing). No query per item.
async function get(rp, id) {
  const r = await rp.queryPosts({ post_type: 'shop_order', post__in: [Number(id)], post_status: STATUS_NAMES, posts_per_page: 1 }, { metaKeys: ORDER_META, content: false });
  const p = (r.posts || [])[0];
  if (!p) return null;
  const m = p.meta || p;
  return { id: Number(p.id), status: String(p.status || ''), date: p.date, note: String(p.excerpt || ''), meta: m };
}

// Several orders in one query (bulk actions; at most 100 ids).
async function getMany(rp, ids) {
  const list = ids.slice(0, 100).map(Number).filter((n) => n > 0);
  if (!list.length) return [];
  const r = await rp.queryPosts({ post_type: 'shop_order', post__in: list, post_status: STATUS_NAMES, posts_per_page: list.length }, { metaKeys: ORDER_META, content: false });
  return (r.posts || []).map((p) => ({ id: Number(p.id), status: String(p.status || ''), date: p.date, note: String(p.excerpt || ''), meta: p.meta || p }));
}

async function items(rp, orderId) {
  const st = await store.open(rp);
  const rows = rowsOf(await st.select('items', { order_id: Number(orderId) }, { orderBy: 'order_item_id', order: 'asc', limit: 50 }));
  const ids = rows.map((x) => Number(x.order_item_id));
  const meta = ids.length ? rowsOf(await st.select('itemmeta', { order_item_id: { in: ids } }, { limit: 1000 })) : [];
  const byItem = {};
  for (const m of meta) (byItem[m.order_item_id] = byItem[m.order_item_id] || {})[m.meta_key] = m.meta_value;
  return rows.map((x) => ({ id: Number(x.order_item_id), name: String(x.order_item_name), type: String(x.order_item_type), meta: byItem[x.order_item_id] || {} }));
}

// Status change with WooCommerce's dates, plus an order note (by: who changed it). Callers check the old status.
async function setStatus(rp, order, status, extraMeta = {}, by = 'RP Shop') {
  if (!STATUS_NAMES.includes(status)) throw new Error('unknown status ' + status);
  const t = await siteTimes(rp);
  const meta = { ...extraMeta };
  if (status === 'wc-processing' || status === 'wc-completed') {
    if (!order.meta._date_paid) Object.assign(meta, { _date_paid: String(t.unix), _paid_date: t.local });
  }
  if (status === 'wc-completed') Object.assign(meta, { _date_completed: String(t.unix), _completed_date: t.local });
  const r = await rp.api('POST', '/wp/v2/shop_order/' + order.id, { status, meta });
  if (!r || !r.id) throw new Error('status not saved: ' + JSON.stringify(r && (r.message || r.code || r)).slice(0, 300));
  const stats = { status };
  if (meta._paid_date) stats.date_paid = meta._paid_date;
  if (meta._completed_date) stats.date_completed = meta._completed_date;
  // Only the status save above may throw: the payment webhook relies on it (a later throw would skip stock and emails).
  try {
    ok(await (await store.open(rp)).update('stats', { order_id: order.id }, stats, NO_PAGES), 'order stats');
  } catch (e) {
    await rp.log('order #' + order.id + ' stats not updated: ' + String((e && e.message) || e).slice(0, 300), 'warning');
  }
  // Dashboard figures (forget never throws), apart from the counts delete below.
  await require('./dashboard.js').forget(rp);
  try {
    await rp.cache.delete(COUNTS.key, COUNTS.group);
    const tx = meta._transaction_id ? ' Transaction ID: ' + meta._transaction_id : '';
    await notes.add(rp, order.id, 'Order status changed from ' + (LABEL[order.status] || order.status) + ' to ' + LABEL[status] + '.' + tx, by, 'system', t.local);
  } catch (e) {
    await rp.log('order #' + order.id + ' note not saved: ' + String((e && e.message) || e).slice(0, 300), 'warning');
  }
  // Store notice for failed / cancelled orders (WooCommerce's rules; never throws).
  // Store notices are sent once per status change (bulk changes: about 5 reads per order; accepted, staff only).
  try { await require('./emails.js').statusNotice(rp, order, order.status, status); } catch (e) { /* the status change stands */ }
  // Public action (0.25.0) for add-ons, e.g. a gateway capturing an old held card payment when staff move the order to
  // Processing, or releasing the hold when it is cancelled. Listener errors never undo the status change.
  // Any plugin can fire this name: listeners check fired_by === 'rp-shop', re-read the order, and queue provider calls.
  try {
    await rp.doAction('rpshop_order_status_changed', { order_id: order.id, from: order.status, to: status, payment_method: String(order.meta._payment_method || ''), transaction_id: String(meta._transaction_id || order.meta._transaction_id || '') });
  } catch (e) {
    await rp.log('order #' + order.id + ': rpshop_order_status_changed listener failed: ' + String((e && e.message) || e).slice(0, 200), 'warning');
  }
  return true;
}

// Orders per status from the order stats table (one row per order, as WooCommerce keeps it). Cached 5 minutes,
// emptied by setStatus. Bounded: the fixed statuses (9).
async function counts(rp) {
  const hit = await rp.cache.get(COUNTS.key, COUNTS.group);
  if (hit && typeof hit === 'object') return hit;
  const out = { all: 0 };
  const st = await store.open(rp);
  for (const name of STATUS_NAMES) {
    const r = await st.count('stats', { status: name, parent_id: 0 });
    // A half-present WooCommerce set reads as no orders; the screen says why (missingOrderTables).
    out[name] = countOf(r, 'order counts');
    if (name !== 'wc-checkout-draft') out.all += out[name];
  }
  await rp.cache.set(COUNTS.key, out, { group: COUNTS.group, ttl: 300 });
  return out;
}

module.exports = { missingOrderTables, NO_TABLES, NO_TABLES_TEXT, create, get, getMany, items, setStatus, counts, siteTimes, ORDER_META, ADDRESS, STATUS_NAMES, LABEL };
