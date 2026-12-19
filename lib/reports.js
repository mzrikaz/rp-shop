// Sales figures from the order stats table (store-tables.js; one row per order, WooCommerce analytics format; RP Shop keeps it current on
// checkout, status changes and refunds; refunds are rows with parent_id = the order and negative totals).
// Read-only. Dates are site time (date_created). Paid = processing, completed, refunded (refunded orders were paid;
// their refunds are counted on the refund's own date, as WooCommerce Analytics does).
const { toCents, rowsOf } = require('./util.js');
const store = require('./store-tables.js');

const PAID = new Set(['wc-processing', 'wc-completed', 'wc-refunded']);
const UNPAID = { 'wc-pending': 'Pending payment', 'wc-on-hold': 'On hold', 'wc-failed': 'Failed', 'wc-cancelled': 'Cancelled', 'wc-phauthorized': 'Payment authorized' };
const PAGE_ROWS = 1000;
const MAX_ROWS = 50000;
const CHUNK = 500;

const day = (v) => String(v || '').replace('T', ' ').slice(0, 10);

// Rows with from <= date < toExclusive ('YYYY-MM-DD'). Keyset pages on order_id (unique; dates repeat within a
// second, so offset paging on the date could skip or repeat rows). One operator per column: the end date is
// filtered here. At most MAX_ROWS rows in the range are kept (rows after the end don't count; the scan itself is
// bounded by MAX_ROWS * 4).
async function rowsBetween(rp, from, toExclusive) {
  const out = [];
  let truncated = false;
  let lastId = 0;
  let scanned = 0;
  const st = await store.open(rp);
  for (;;) {
    // Bounded: at most MAX_ROWS * 4 / 1000 = 200 pages; the core caps a select at 1000 rows. With MAX_ROWS kept,
    // scanning goes on only to find one more in-range row (then truncated).
    const where = { order_id: { '>': lastId } };
    if (from) where.date_created = { '>=': from + ' 00:00:00' };
    const rows = rowsOf(await st.select('stats', where, { orderBy: 'order_id', order: 'asc', limit: PAGE_ROWS }), 'order stats');
    for (const r of rows) {
      lastId = Math.max(lastId, Number(r.order_id) || 0);
      if (toExclusive && day(r.date_created) >= toExclusive) continue;
      // One more in-range row than fits: the totals are cut.
      if (out.length >= MAX_ROWS) { truncated = true; break; }
      out.push(r);
    }
    scanned += rows.length;
    if (truncated || rows.length < PAGE_ROWS) break;
    // Scan limit reached with rows left: later rows may be in range, so say the totals may be cut.
    if (scanned >= MAX_ROWS * 4) { truncated = true; break; }
  }
  return { rows: out, truncated };
}

// Coupon uses on the paid orders: code -> {uses, discount cents}.
// Bounded: per 500 paid orders of the range, coupon item pages of 1000 (keyset on order_item_id) and one amounts
// select per page (`in` lists, not a call per order).
async function couponUse(rp, orderIds, decimals) {
  const byCode = new Map();
  const st = await store.open(rp);
  for (let i = 0; i < orderIds.length; i += CHUNK) {
    const ids = orderIds.slice(i, i + CHUNK);
    for (let lastItem = 0; ;) {
      const items = rowsOf(await st.select('items', { order_item_type: 'coupon', order_id: { in: ids }, order_item_id: { '>': lastItem } }, { orderBy: 'order_item_id', order: 'asc', limit: PAGE_ROWS }), 'coupon items');
      if (!items.length) break;
      lastItem = Math.max(...items.map((x) => Number(x.order_item_id) || 0));
      await addCoupons(st, byCode, items, decimals);
      if (items.length < PAGE_ROWS) break;
    }
  }
  return [...byCode.values()].sort((a, b) => b.uses - a.uses || a.code.localeCompare(b.code));
}

// One amounts select for up to 1000 coupon items (one discount_amount row each).
async function addCoupons(st, byCode, items, decimals) {
  const meta = rowsOf(await st.select('itemmeta', { meta_key: 'discount_amount', order_item_id: { in: items.map((x) => Number(x.order_item_id)) } }, { limit: PAGE_ROWS }), 'coupon amounts');
  const amount = new Map(meta.map((m) => [Number(m.order_item_id), toCents(m.meta_value, decimals)]));
  for (const it of items) {
    const code = String(it.order_item_name || '').toLowerCase().slice(0, 100);
    const c = byCode.get(code) || { code, uses: 0, discount: 0 };
    c.uses += 1;
    c.discount += amount.get(Number(it.order_item_id)) || 0;
    byCode.set(code, c);
  }
}

// Period key: a day ('2026-12-14') or a month ('2026-12').
const keyOf = (d, by) => (by === 'month' ? d.slice(0, 7) : d);

// All figures in cents. range: {from, to} inclusive 'YYYY-MM-DD' (from '' = all time); by: 'day' | 'month'.
// o.coupons false: skip the coupon breakdown (the dashboard widget doesn't show it).
async function summary(rp, s, range, by, o = {}) {
  const toEx = range.to ? nextDay(range.to) : '';
  const { rows, truncated } = await rowsBetween(rp, range.from, toEx);
  // Keyed by stored values: no prototype, so a value like __proto__ is just a key.
  const t = { orders: 0, items: 0, gross: 0, refunds: 0, shipping: 0, tax: 0, unpaid: Object.create(null), methods: Object.create(null), periods: new Map(), truncated };
  const period = (d) => {
    const k = keyOf(d, by);
    if (!t.periods.has(k)) t.periods.set(k, { key: k, orders: 0, gross: 0, refunds: 0 });
    return t.periods.get(k);
  };
  const paidIds = [];
  for (const r of rows) {
    const d = day(r.date_created);
    const status = String(r.status || '');
    if (Number(r.parent_id) > 0) {
      // A refund row: negative totals, counted on its own date.
      const cents = Math.abs(toCents(r.total_sales, s.decimals));
      t.refunds += cents;
      period(d).refunds += cents;
      continue;
    }
    if (!PAID.has(status)) {
      if (Object.prototype.hasOwnProperty.call(UNPAID, status)) t.unpaid[status] = (t.unpaid[status] || 0) + 1;
      continue;
    }
    const gross = toCents(r.total_sales, s.decimals);
    t.orders += 1;
    t.items += Number(r.num_items_sold) || 0;
    t.gross += gross;
    t.shipping += toCents(r.shipping_total, s.decimals);
    t.tax += toCents(r.tax_total, s.decimals);
    const pm = String(r.payment_method || 'other').slice(0, 50);
    const m = t.methods[pm] || (t.methods[pm] = { orders: 0, gross: 0 });
    m.orders += 1;
    m.gross += gross;
    const p = period(d);
    p.orders += 1;
    p.gross += gross;
    paidIds.push(Number(r.order_id));
  }
  t.net = t.gross - t.refunds;
  t.average = t.orders ? Math.round(t.gross / t.orders) : 0;
  t.coupons = o.coupons === false ? [] : await couponUse(rp, paidIds, s.decimals);
  t.periods = [...t.periods.values()].sort((a, b) => (a.key < b.key ? -1 : 1));
  return t;
}

// 'YYYY-MM-DD' + 1 day (UTC arithmetic on a date only: no time zone involved).
function nextDay(d) {
  const x = new Date(d + 'T00:00:00Z');
  x.setUTCDate(x.getUTCDate() + 1);
  return x.toISOString().slice(0, 10);
}

module.exports = { summary, nextDay, UNPAID, MAX_ROWS };
