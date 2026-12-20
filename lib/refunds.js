// Refunds in WooCommerce's format: a shop_order_refund post (parent = the order, status wc-completed) with
// _refund_amount, _refund_reason, _refunded_by, _refunded_payment, _order_total (negative), _order_currency...;
// refund line items (type line_item, negative _qty/_line_total, _refunded_item_id) and an order stats row
// (parent_id = the order, negative totals). Old WooCommerce refunds are read the same way. Tables: store-tables.js.
const { centsToDecimal, toCents, phpSerialize, rowsOf } = require('./util.js');
const store = require('./store-tables.js');
const { REFUND_META } = require('./schema.js');
const { STATUS_NAMES } = require('./orders.js');

const NO_PAGES = { affectsPages: false };
const MAX = 50;
const STATUSES = STATUS_NAMES.concat(['publish']);

// Item rows + meta for several orders/refunds (two queries).
async function itemsOf(rp, ids) {
  if (!ids.length) return [];
  const st = await store.open(rp);
  const rows = rowsOf(await st.select('items', { order_id: { in: ids } }, { orderBy: 'order_item_id', order: 'asc', limit: 500 }));
  const itemIds = rows.map((x) => Number(x.order_item_id));
  const meta = itemIds.length ? rowsOf(await st.select('itemmeta', { order_item_id: { in: itemIds } }, { limit: 5000 })) : [];
  const by = {};
  for (const m of meta) (by[m.order_item_id] = by[m.order_item_id] || {})[m.meta_key] = m.meta_value;
  return rows.map((x) => ({ id: Number(x.order_item_id), order_id: Number(x.order_id), name: String(x.order_item_name), type: String(x.order_item_type), meta: by[x.order_item_id] || {} }));
}

// Refunds of an order, oldest first, with totals. Found by their order stats rows (parent_id) and by post parent
// (only when the query result shows the parent; never trusted otherwise).
async function list(rp, order, decimals) {
  const id = Number(order.id);
  const stats = rowsOf(await (await store.open(rp)).select('stats', { parent_id: id }, { limit: MAX }));
  const ids = new Set(stats.map((r) => Number(r.order_id)).filter((n) => n > 0));
  let posts = [];
  try {
    const r = await rp.queryPosts({ post_type: 'shop_order_refund', post_parent: id, post_status: STATUSES, posts_per_page: MAX }, { metaKeys: REFUND_META, content: false });
    for (const p of r.posts || []) if (p.parent !== undefined && Number(p.parent) === id) ids.add(Number(p.id));
    posts = (r.posts || []).filter((p) => ids.has(Number(p.id)));
  } catch (e) { posts = []; }
  const missing = [...ids].filter((n) => !posts.some((p) => Number(p.id) === n));
  if (missing.length) {
    const r = await rp.queryPosts({ post_type: 'shop_order_refund', post__in: missing, post_status: STATUSES, posts_per_page: missing.length }, { metaKeys: REFUND_META, content: false });
    posts = posts.concat(r.posts || []);
  }
  const lines = await itemsOf(rp, posts.map((p) => Number(p.id)));
  const refunds = posts.map((p) => {
    const m = p.meta || p;
    return {
      id: Number(p.id),
      date: p.date,
      reason: String(m._refund_reason || p.excerpt || ''),
      by: Number(m._refunded_by) || 0,
      payment: ['1', 'yes', 'true'].includes(String(m._refunded_payment || '')),
      gateway_refund_id: String(m._rps_gateway_refund_id || ''),
      cents: Math.abs(toCents(m._refund_amount || String(m._order_total || '0').replace('-', ''), decimals)),
      lines: lines.filter((l) => l.order_id === Number(p.id) && l.type === 'line_item').map((l) => ({ item: Number(l.meta._refunded_item_id) || 0, qty: Math.abs(Number(l.meta._qty) || 0), cents: Math.abs(toCents(l.meta._line_total || 0, decimals)) + Math.abs(toCents(l.meta._line_tax || 0, decimals)) })),
    };
  }).sort((a, b) => (String(a.date) < String(b.date) ? -1 : 1));
  const byItem = {};
  for (const r of refunds) for (const l of r.lines) {
    const x = (byItem[l.item] = byItem[l.item] || { qty: 0, cents: 0 });
    x.qty += l.qty;
    x.cents += l.cents;
  }
  return { refunds, total: refunds.reduce((n, r) => n + r.cents, 0), byItem, capped: stats.length >= MAX || posts.length >= MAX };
}

// The tax rates of an order line and their amounts, from the "total" part of _line_tax_data (RP Shop and WooCommerce
// write a:2:{s:5:"total";a:N:{i:<id>;s:L:"<amount>";...}...). [] when there is none or it can't be read.
function ratesOf(line) {
  const raw = String(line.meta._line_tax_data || '');
  const m = raw.match(/^a:2:\{s:5:"total";a:(\d{1,3}):\{([^}]*)\}/);
  if (!m) return [];
  const out = [];
  const re = /i:(\d{1,10});s:\d{1,3}:"(-?\d{1,12}(?:\.\d{1,6})?)";/g;
  let x;
  while ((x = re.exec(m[2])) && out.length < 20) out.push({ id: x[1], amount: Math.abs(Number(x[2])) || 0 });
  return out.length === Number(m[1]) ? out : [];
}

// A refunded tax (cents) split over the line's rates by their share, largest remainder first (the parts add up).
function splitTax(cents, rates) {
  const total = rates.reduce((n, r) => n + r.amount, 0);
  if (!rates.length || !total) return {};
  const parts = rates.map((r) => { const exact = (cents * r.amount) / total; return { id: r.id, v: Math.floor(exact), rest: exact - Math.floor(exact) }; });
  let left = cents - parts.reduce((n, p) => n + p.v, 0);
  for (const p of parts.slice().sort((a, b) => b.rest - a.rest)) { if (left <= 0) break; p.v += 1; left -= 1; }
  const out = {};
  for (const p of parts) out[p.id] = p.v;
  return out;
}

// Writes one refund. r: {cents, reason, by, payment (bool), gateway_refund_id?, lines: [{line, qty, cents, tax}]} (cents incl. tax per line,
// tax part in tax). Post first (rp.api: posts can't join a db transaction), then items + stats in one transaction;
// if that fails the post is deleted again. Returns the refund id; throws on failure (nothing left behind, or logged).
async function record(rp, s, order, r, siteTime) {
  const d = (c) => centsToDecimal(c, s.decimals);
  const tax = r.lines.reduce((n, l) => n + l.tax, 0);
  const m = order.meta;
  // Half-present WooCommerce tables: refuse before the post exists (the rows could not be saved).
  const st = await store.open(rp);
  if (!st.ready) throw new Error(store.brokenText(st));
  const created = await rp.api('POST', '/wp/v2/shop_order_refund', {
    title: 'Refund – ' + siteTime.local.slice(0, 16),
    status: 'wc-completed',
    parent: order.id,
    excerpt: r.reason,
    meta: {
      _refund_amount: d(r.cents), _refund_reason: r.reason, _refunded_by: String(r.by || 0), _refunded_payment: r.payment ? '1' : '',
      _order_total: d(-r.cents), _order_currency: String(m._order_currency || s.currency), _cart_discount: d(0), _cart_discount_tax: d(0),
      _order_shipping: d(0), _order_shipping_tax: d(0), _order_tax: d(-tax), _prices_include_tax: String(m._prices_include_tax || 'no'),
      _rps_gateway_refund_id: String(r.gateway_refund_id || '').slice(0, 100),
    },
  });
  const id = created && Number(created.id);
  if (!id) throw new Error('refund post not created: ' + JSON.stringify(created && (created.message || created.code || created)).slice(0, 300));
  const undo = async (why) => {
    try { await rp.api('DELETE', '/wp/v2/shop_order_refund/' + id + '?force=true'); } catch (e) { await rp.log('refund #' + id + ' of order #' + order.id + ' could not be removed after a failed save: delete it by hand', 'error'); }
    throw new Error(why);
  };
  // The parent link is what ties the refund to the order: never keep a refund without it.
  if (created.parent !== undefined && Number(created.parent) !== order.id) await undo('refund post saved without its order (parent ' + created.parent + ')');

  const ops = [];
  for (const l of r.lines) {
    const n = ops.length;
    // Per rate (0.31.0: several rates per line), negative as WooCommerce's refund lines.
    const split = splitTax(l.tax, ratesOf(l.line));
    const per = {};
    for (const [k, v] of Object.entries(split)) per[k] = d(-v);
    const net = l.cents - l.tax;
    const meta = {
      _product_id: l.line.meta._product_id || 0, _variation_id: l.line.meta._variation_id || 0, _qty: -l.qty, _tax_class: l.line.meta._tax_class || '',
      _line_subtotal: d(-net), _line_subtotal_tax: d(-l.tax), _line_total: d(-net), _line_tax: d(-l.tax),
      _line_tax_data: phpSerialize(Object.keys(per).length ? { total: per, subtotal: per } : { total: [], subtotal: [] }),
      _refunded_item_id: l.line.id,
    };
    ops.push(st.ins('items', { order_item_name: l.line.name, order_item_type: 'line_item', order_id: id }));
    for (const [k, v] of Object.entries(meta)) ops.push(st.ins('itemmeta', { order_item_id: '$' + n + '.id', meta_key: k, meta_value: String(v) }));
  }
  ops.push(st.ins('stats', {
    order_id: id, parent_id: order.id, date_created: siteTime.local, date_created_gmt: siteTime.gmt,
    num_items_sold: -r.lines.reduce((n, l) => n + l.qty, 0), total_sales: -Number(d(r.cents)), tax_total: -Number(d(tax)), shipping_total: 0,
    net_total: -Number(d(r.cents - tax)), returning_customer: 0, status: 'wc-completed', customer_id: 0, payment_method: String(m._payment_method || ''),
  }));
  const t = await st.transaction(ops.map((o) => Object.assign(o, { affects_pages: false })));
  if (t && t.error) await undo('refund rows not saved: ' + String(t.error).slice(0, 200));
  // A partial refund changes the dashboard figures without a status change.
  await require('./dashboard.js').forget(rp);
  return id;
}

// Restock refunded units (read-modify-write as after-payment.release) and remember them on the order line
// (_restock_refunded_items, as WooCommerce) so a later cancel doesn't add them twice. Returns note lines.
// Stock is on the option (variation) when the line has one, else on the product.
const stockId = (line) => Number(line.meta._variation_id) || Number(line.meta._product_id) || 0;

async function restock(rp, items, decimals) {
  const ids = [...new Set(items.map((x) => stockId(x.line)).filter(Boolean))];
  if (!ids.length) return [];
  // Any status and price; an option may count its parent's stock (stock_id).
  const list = await require('./products.js').load(rp, decimals, ids, { stock: true });
  const byId = {};
  for (const p of list) byId[p.id] = p;
  const left = new Map();
  const notes = [];
  const st = await store.open(rp);
  // Bounded: one order's lines (max 50).
  for (const x of items) {
    const p = byId[stockId(x.line)];
    if (!p || !p.manage_stock || x.qty <= 0) continue;
    const sid = p.stock_id;
    const before = left.has(sid) ? left.get(sid) : p.stock;
    const after = before + x.qty;
    const w = await rp.updatePostMeta(sid, '_stock', String(after));
    if (w && w.error) { notes.push('Item #' + x.line.id + ' stock not increased: ' + String(w.error).slice(0, 100)); continue; }
    if (after > 0) await rp.updatePostMeta(sid, '_stock_status', 'instock');
    left.set(sid, after);
    const prev = Math.max(0, Math.floor(Number(x.line.meta._restock_refunded_items) || 0));
    const where = { order_item_id: x.line.id, meta_key: '_restock_refunded_items' };
    const done = x.line.meta._restock_refunded_items !== undefined
      ? await st.update('itemmeta', where, { meta_value: String(prev + x.qty) }, NO_PAGES)
      : await st.insert('itemmeta', Object.assign({}, where, { meta_value: String(prev + x.qty) }), NO_PAGES);
    if (done && done.error) await rp.log('order item #' + x.line.id + ': _restock_refunded_items not saved: ' + String(done.error).slice(0, 200), 'warning');
    notes.push('Item #' + x.line.id + ' stock increased from ' + before + ' to ' + after + '.');
  }
  // Products with options: price and stock status follow the options (bounded: one order's products).
  const parents = [...new Set(items.filter((x) => Number(x.line.meta._variation_id) > 0).map((x) => Number(x.line.meta._product_id)).filter(Boolean))].slice(0, 20);
  for (const pid of parents) {
    try { await require('./variations.js').sync(rp, decimals === undefined ? 2 : decimals, pid); } catch (e) { await rp.log('product #' + pid + ': options summary not updated: ' + String((e && e.message) || e).slice(0, 200), 'warning'); }
  }
  return notes;
}

module.exports = { list, record, restock };
