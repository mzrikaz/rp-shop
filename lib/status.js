// System status: what RP Shop sees of the store's data (counts and field presence only, no personal data).
const { ORDER_STATUSES } = require('./schema.js');

const ORDER_STATUS_NAMES = ORDER_STATUSES.map(([s]) => s);
const CONTENT_STATUSES = ['publish', 'draft', 'pending', 'private', 'future'];
// Non-secret fields only: never probe _order_key (guest order token) or address fields.
const ORDER_KEYS = ['_order_total', '_order_currency', '_payment_method'];

// db_* host calls return {error} instead of throwing.
const num = (r) => {
  if (r && r.error) throw new Error(r.error);
  return r && typeof r.value === 'number' ? r.value : Number(r && r.value) || 0;
};
const rowsOf = (r) => {
  if (r && r.error) throw new Error(r.error);
  return (r && r.rows) || [];
};

async function safe(rp, label, fn) {
  try {
    return await fn();
  } catch (e) {
    await rp.log('status check "' + label + '" failed: ' + String((e && e.message) || e).slice(0, 500), 'warning');
    return { error: 'failed (see Tools › Logs)' };
  }
}

async function collect(rp) {
  const out = {};

  out.orders_query = await safe(rp, 'orders', async () => {
    const r = await rp.queryPosts(
      { post_type: 'shop_order', post_status: ORDER_STATUS_NAMES, posts_per_page: 1, orderby: 'ID', order: 'DESC' },
      { metaKeys: ORDER_KEYS, content: false }
    );
    const first = (r.posts || [])[0] || {};
    const meta = first.meta || first;
    return {
      found_posts: Number(r.found_posts) || 0,
      sample_fields: Object.keys(first),
      meta_present: ORDER_KEYS.filter((k) => meta[k] !== undefined && meta[k] !== null),
    };
  });

  out.orders_by_status = await safe(rp, 'order stats', async () => {
    const counts = {};
    // Bounded: 8 fixed statuses. parent_id 0 leaves refunds out.
    let sum = 0;
    for (const name of ORDER_STATUS_NAMES) sum += counts[name] = num(await rp.db.count('wc_order_stats', { status: name, parent_id: 0 }));
    counts.total = num(await rp.db.count('wc_order_stats', { parent_id: 0 }));
    counts.other = counts.total - sum;
    return counts;
  });

  out.order_items = await safe(rp, 'order items', async () => {
    const total = num(await rp.db.count('woocommerce_order_items', {}));
    const row = rowsOf(await rp.db.select('woocommerce_order_items', {}, { orderBy: 'order_item_id', order: 'desc', limit: 1 }))[0] || {};
    return { total, columns: Object.keys(row), last_type: row.order_item_type || null };
  });

  out.item_meta = await safe(rp, 'item meta', async () => ({ total: num(await rp.db.count('woocommerce_order_itemmeta', {})) }));

  out.shipping_methods = await safe(rp, 'shipping', async () =>
    rowsOf(await rp.db.select('woocommerce_shipping_zone_methods', {}, { limit: 20 })).map((m) => ({
      zone: m.zone_id,
      method: m.method_id,
      instance: m.instance_id,
      enabled: m.is_enabled,
    }))
  );

  out.products = await safe(rp, 'products', async () => {
    const r = await rp.queryPosts({ post_type: 'product', post_status: CONTENT_STATUSES, posts_per_page: 1 }, { metaKeys: ['_price', '_regular_price', '_stock_status'], content: false });
    const first = (r.posts || [])[0] || {};
    return { found_posts: Number(r.found_posts) || 0, sample_fields: Object.keys(first) };
  });

  out.coupons = await safe(rp, 'coupons', async () => {
    const r = await rp.queryPosts({ post_type: 'shop_coupon', post_status: CONTENT_STATUSES, posts_per_page: 1 }, { content: false });
    return { found_posts: Number(r.found_posts) || 0 };
  });

  out.settings = await safe(rp, 'settings', async () => ({
    currency: await rp.getOption('woocommerce_currency'),
    price_decimals: await rp.getOption('woocommerce_price_num_decimals'),
    // PayHere's settings belong to rpshop-payhere (its own status tool reports them): not read here.
  }));

  return out;
}

function register(rp) {
  rp.registerRestRoute('rp-shop/v1', '/system/status', {
    methods: 'GET',
    permission_callback: async () => rp.currentUserCan('manage_options'),
    callback: async () => collect(rp),
  });

  rp.registerAiTool(
    'rp_shop_system_status',
    {
      description: 'RP Shop system status: counts of orders by status, order items, products, coupons, shipping methods and store currency. No personal data.',
      risk: 'read',
      ability: 'site',
      inputSchema: { type: 'object', properties: {} },
    },
    async () => collect(rp)
  );
}

module.exports = { register };
