// After an order is paid: stock, total sales and coupon usage as WooCommerce counts them, emails, then the
// public action rpshop_order_paid. Runs in the gateway's webhook request, never on a visitor page view.
const orders = require('./orders.js');
const products = require('./products.js');
const coupons = require('./coupons.js');
const emails = require('./emails.js');

// Stock lives on the option (variation) when the line has one, else on the product; sales count on the product.
const stockId = (l) => Number(l.meta._variation_id) || Number(l.meta._product_id) || 0;
// Variable parents whose options' stock changed: their price and stock status follow (variations.sync).
async function syncParents(rp, s, items) {
  const parents = [...new Set(items.filter((l) => Number(l.meta._variation_id) > 0).map((l) => Number(l.meta._product_id)).filter(Boolean))].slice(0, 20);
  for (const pid of parents) {
    try { await require('./variations.js').sync(rp, s.decimals, pid); } catch (e) { await rp.log('product #' + pid + ': options summary not updated: ' + String((e && e.message) || e).slice(0, 200), 'warning'); }
  }
}

// Re-check at payment time (pending orders reserve nothing): a coupon past its usage limit or stock too low.
// Returns a short description of the problem, or ''.
async function limitProblem(rp, s, orderId) {
  const lines = await orders.items(rp, orderId);
  for (const l of lines.filter((x) => x.type === 'coupon').slice(0, 5)) {
    const c = await coupons.find(rp, l.name, s.decimals);
    if (c && c.usage_limit && c.usage_count >= c.usage_limit) return 'coupon ' + c.code + ' has no uses left';
    if (c && c.per_user) {
      const order = await orders.get(rp, orderId);
      const m = (order && order.meta) || {};
      if ((await coupons.usesBy(rp, c, m._billing_email, m._customer_user, orderId)) >= c.per_user) return 'coupon ' + c.code + ' was already used by this customer';
    }
  }
  const items = lines.filter((l) => l.type === 'line_item');
  const ids = items.map(stockId).filter(Boolean);
  // Same reach as reserve(): an option disabled after the order still has its stock checked.
  const list = ids.length ? await products.load(rp, s.decimals, ids, { stock: true }) : [];
  const used = new Map();
  for (const l of items) {
    const p = list.find((x) => x.id === stockId(l));
    if (!p) continue;
    const sid = p.stock_id || p.id;
    used.set(sid, (used.get(sid) || 0) + (Number(l.meta._qty) || 1));
    if (p.capped && p.stock < used.get(sid)) return 'there is not enough stock of ' + p.title;
  }
  return '';
}

// Stock down, total sales and coupon uses up, once per order (flags _order_stock_reduced and
// _recorded_coupon_usage_counts, as WooCommerce). Used after payment and when staff mark an order paid.
// Old WooCommerce versions stored these flags as '1' or 'true'.
const flagOn = (v) => ['yes', '1', 'true'].includes(String(v === undefined || v === null ? '' : v).toLowerCase());

async function reserve(rp, s, order, lines) {
  const orderId = order.id;
  const done = {};
  const stockDone = flagOn(order.meta._order_stock_reduced);
  // Sales are counted once per order (_recorded_sales, never reset), stock each time it is taken.
  const salesDone = flagOn(order.meta._recorded_sales);
  if (!stockDone || !salesDone) {
    const items = lines.filter((l) => l.type === 'line_item');
    const ids = [...new Set(items.map((l) => Number(l.meta._product_id)).filter(Boolean))];
    const sids = [...new Set(items.map(stockId).filter(Boolean))];
    const list = sids.length ? await products.load(rp, s.decimals, sids, { stock: true }) : [];
    // Stock left per stock post (options sharing their parent's stock count from one number).
    const left = new Map();
    const totalSales = ids.length && !salesDone ? await rp.queryPosts({ post_type: 'product', post__in: ids, posts_per_page: ids.length }, { metaKeys: ['total_sales'], content: false }) : { posts: [] };
    const salesById = {};
    for (const p of totalSales.posts || []) salesById[p.id] = Number((p.meta || p).total_sales) || 0;
    // Bounded: an order has at most 50 lines. Read-modify-write: fine at this shop's volume (noted in AGENTS.md).
    for (const l of items) {
      const pid = Number(l.meta._product_id);
      const qty = Math.max(1, Number(l.meta._qty) || 1);
      const p = list.find((x) => x.id === stockId(l));
      if (!salesDone) {
        salesById[pid] = (salesById[pid] || 0) + qty;
        await rp.updatePostMeta(pid, 'total_sales', String(salesById[pid]));
      }
      // Units a refund already put back aren't taken again (Cancel -> Processing after a restocked refund).
      const take = qty - Math.max(0, Math.floor(Number(l.meta._restock_refunded_items) || 0));
      if (!stockDone && p && p.manage_stock && take > 0) {
        // Two lines on one stock (rare): count from what is left.
        const now = (left.has(p.stock_id) ? left.get(p.stock_id) : p.stock) - take;
        left.set(p.stock_id, now);
        await rp.updatePostMeta(p.stock_id, '_stock', String(now));
        if (now <= 0) await rp.updatePostMeta(p.stock_id, '_stock_status', p.capped ? 'outofstock' : 'onbackorder');
      }
    }
    if (!stockDone) await syncParents(rp, s, items);
    done._order_stock_reduced = 'yes';
    done._recorded_sales = 'yes';
  }

  if (!flagOn(order.meta._recorded_coupon_usage_counts)) {
    for (const l of lines.filter((x) => x.type === 'coupon').slice(0, 5)) {
      const c = await coupons.find(rp, l.name, s.decimals);
      if (c && !c.external) await rp.updatePostMeta(c.id, 'usage_count', String(c.usage_count + 1));
      // Add-on coupons have no post: their owner counts the use. A failing listener must not undo stock.
      if (c && c.external) {
        try {
          await rp.doAction('rpshop_coupon_used', { code: c.code, order_id: orderId, source: c.source });
        } catch (e) {
          await rp.log('order #' + orderId + ': an rpshop_coupon_used listener failed: ' + String((e && e.message) || e).slice(0, 300), 'warning');
        }
      }
    }
    done._recorded_coupon_usage_counts = 'yes';
  }

  if (Object.keys(done).length) {
    await rp.api('POST', '/wp/v2/shop_order/' + orderId, { meta: done });
    Object.assign(order.meta, done);
  }
}

// Cancelled or refunded after stock was taken: give it back and free the coupon use (WooCommerce does both).
async function release(rp, s, order, lines) {
  const done = {};
  if (flagOn(order.meta._order_stock_reduced)) {
    const items = lines.filter((l) => l.type === 'line_item');
    const ids = [...new Set(items.map(stockId).filter(Boolean))];
    const list = ids.length ? await products.load(rp, s.decimals, ids, { stock: true }) : [];
    const left = new Map();
    // Bounded: an order has at most 50 lines.
    for (const l of items) {
      const p = list.find((x) => x.id === stockId(l));
      if (!p || !p.manage_stock) continue;
      // Units already put back by a refund with restock (WooCommerce's _restock_refunded_items) aren't added twice.
      const back = Math.max(1, Number(l.meta._qty) || 1) - Math.max(0, Math.floor(Number(l.meta._restock_refunded_items) || 0));
      if (back <= 0) continue;
      const now = (left.has(p.stock_id) ? left.get(p.stock_id) : p.stock) + back;
      left.set(p.stock_id, now);
      await rp.updatePostMeta(p.stock_id, '_stock', String(now));
      if (now > 0) await rp.updatePostMeta(p.stock_id, '_stock_status', 'instock');
    }
    await syncParents(rp, s, items);
    done._order_stock_reduced = 'no';
  }
  if (flagOn(order.meta._recorded_coupon_usage_counts)) {
    for (const l of lines.filter((x) => x.type === 'coupon').slice(0, 5)) {
      const c = await coupons.find(rp, l.name, s.decimals);
      // Add-on coupons aren't given back (one-use recovery codes stay used after a cancel).
      if (c && !c.external && c.usage_count > 0) await rp.updatePostMeta(c.id, 'usage_count', String(c.usage_count - 1));
    }
    done._recorded_coupon_usage_counts = 'no';
  }
  if (Object.keys(done).length) {
    await rp.api('POST', '/wp/v2/shop_order/' + order.id, { meta: done });
    Object.assign(order.meta, done);
  }
}

// o.held: paid but on hold for a fraud review (review.js): stock, the store's email and rpshop_order_paid as usual;
// the customer's processing email waits for the approval.
async function paid(rp, s, orderId, o = {}) {
  const order = await orders.get(rp, orderId);
  if (!order) return;
  const lines = await orders.items(rp, orderId);
  // Stock trouble must not stop the emails and rpshop_order_paid (the order is already paid).
  try {
    await reserve(rp, s, order, lines);
  } catch (e) {
    await rp.log('stock for order #' + orderId + ' not updated: ' + String((e && e.message) || e).slice(0, 300), 'warning');
  }

  try {
    // Marked before the store's email: if that fails, the customer's email is still sent after approval.
    // Not marked: the customer's email goes now (better early than never).
    let held = !!o.held;
    if (held) {
      let w;
      try { w = await rp.updatePostMeta(orderId, '_rps_review_mail', 'due'); } catch (e) { w = { error: e }; }
      if (w && w.error) { held = false; await rp.log('order #' + orderId + ': review email mark not saved, customer emailed now', 'warning'); }
    }
    await emails.orderPaid(rp, s, order, lines, { customer: !held });
  } catch (e) {
    await rp.log('order #' + orderId + ' emails failed: ' + require('./email-config.js').scrub((e && e.message) || e), 'warning');
  }
  // An add-on's failing listener must not make the payment look unapplied.
  try {
    await rp.doAction('rpshop_order_paid', orderId);
  } catch (e) {
    await rp.log('order #' + orderId + ': an rpshop_order_paid listener failed: ' + String((e && e.message) || e).slice(0, 300), 'warning');
  }
}

module.exports = { paid, limitProblem, reserve, release };
