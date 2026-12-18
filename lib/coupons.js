// WooCommerce coupons (shop_coupon posts; the code is the title). Supported: percent, fixed_cart, fixed_product,
// expiry, usage limit, usage limit per customer (0.11.0), minimum/maximum spend, product include/exclude, sale-item
// exclusion, allowed emails, free shipping.
// Codes the shop doesn't have: filter rpshop_coupon_lookup (add-ons, external: true, id 0; see AGENTS.md).
const { toCents, EMAIL_RE, rowsOf } = require('./util.js');

const META = ['discount_type', 'coupon_amount', 'date_expires', 'usage_limit', 'usage_count', 'product_ids', 'exclude_product_ids', 'minimum_amount', 'maximum_amount', 'customer_email', 'free_shipping', 'exclude_sale_items', 'individual_use', 'product_categories', 'exclude_product_categories', 'usage_limit_per_user', 'limit_usage_to_x_items'];

// Restrictions not supported yet: such coupons are refused rather than applied too widely.
const set = (v) => (Array.isArray(v) ? v.length > 0 : !!v && v !== '0' && v !== 'a:0:{}' && v !== '[]');
// The shop has a handful of coupons; codes are matched in code, so the list is bounded.
const MAX = 200;

const ids = (v) => String(v || '').split(',').map((x) => Number(x.trim())).filter((n) => n > 0);

// customer_email is a PHP-serialized array in WooCommerce, or an array once the core reads it.
function emails(v) {
  if (Array.isArray(v)) return v.map((e) => String(e).toLowerCase().trim()).filter(Boolean);
  const s = String(v || '');
  return (s.match(/[^\s"';:{}]+@[^\s"';:{}]+/g) || []).map((e) => e.toLowerCase());
}

const MAX_STARS = 3;

// '*' glob without regex (no backtracking blow-up): two-pointer match, O(pattern x email) at worst, both capped.
function glob(p, s) {
  let i = 0;
  let j = 0;
  let star = -1;
  let mark = 0;
  while (j < s.length) {
    if (i < p.length && p[i] !== '*' && p[i] === s[j]) { i++; j++; }
    else if (i < p.length && p[i] === '*') { star = i++; mark = j; }
    else if (star >= 0) { i = star + 1; j = ++mark; }
    else return false;
  }
  while (i < p.length && p[i] === '*') i++;
  return i === p.length;
}

function emailAllowed(list, email) {
  if (!list.length) return true;
  const e = String(email || '').toLowerCase().slice(0, 320);
  return list.some((raw) => {
    const p = String(raw).slice(0, 320);
    if (!p.includes('*')) return p === e;
    const c = p.replace(/\*+/g, '*');
    // Over MAX_STARS: refused by the coupon form; old data with more is skipped (matches no one).
    if (c.split('*').length - 1 > MAX_STARS) return false;
    return glob(c, e);
  });
}

async function find(rp, code, decimals) {
  const want = String(code || '').trim().toLowerCase();
  if (!want) return null;
  const match = (x) => String(x.title || '').trim().toLowerCase() === want;
  // Core search on the code first (one-use recovery coupons can outnumber MAX, which would hide older codes from
  // the scan); the bounded scan stays as the fallback when search finds nothing.
  let p = null;
  if (/^[A-Za-z0-9_-]{1,50}$/.test(want)) {
    try {
      const s = await rp.queryPosts({ post_type: 'shop_coupon', post_status: 'publish', s: want, posts_per_page: 10 }, { metaKeys: META, content: false });
      p = (s.posts || []).find(match) || null;
    } catch (e) {
      p = null;
    }
  }
  if (!p) {
    const r = await rp.queryPosts({ post_type: 'shop_coupon', post_status: 'publish', posts_per_page: MAX }, { metaKeys: META, content: false });
    p = (r.posts || []).find(match);
  }
  // A shop_coupon post always wins; add-ons (rpshop-cart-recovery) only answer for codes the shop doesn't have.
  if (!p) return external(rp, want, decimals);
  const m = p.meta || p;
  return {
    id: Number(p.id),
    code: String(p.title).trim(),
    type: String(m.discount_type || 'fixed_cart'),
    amount: Number(m.coupon_amount) || 0,
    amount_cents: toCents(m.coupon_amount, decimals),
    expires: Number(m.date_expires) || 0,
    usage_limit: Number(m.usage_limit) || 0,
    usage_count: Number(m.usage_count) || 0,
    product_ids: ids(m.product_ids),
    exclude_ids: ids(m.exclude_product_ids),
    min: toCents(m.minimum_amount, decimals),
    max: toCents(m.maximum_amount, decimals),
    emails: emails(m.customer_email),
    free_shipping: m.free_shipping === 'yes',
    exclude_sale: m.exclude_sale_items === 'yes',
    individual_use: m.individual_use === 'yes',
    // Uses per customer; user_uses is filled by usesBy() before apply() (totals.calculate, after-payment).
    per_user: Math.max(0, Math.floor(Number(m.usage_limit_per_user) || 0)),
    unsupported: set(m.product_categories) || set(m.exclude_product_categories) || set(m.limit_usage_to_x_items),
  };
}

// Paid orders of this customer (billing email or account) that used the coupon, as WooCommerce's _used_by counts
// them. Two queries: coupon lines by code (newest 1000), then those orders filtered by status and customer.
// No email and no account yet (a quote before the email is typed): 0; the order itself is checked again.
const USED_STATUSES = ['wc-processing', 'wc-completed', 'wc-on-hold', 'wc-phauthorized'];
async function usesBy(rp, c, email, userId, excludeOrderId = 0) {
  if (!c || !c.per_user || c.external) return 0;
  const mail = String(email || '').trim().toLowerCase();
  const uid = Number(userId) > 0 ? Number(userId) : 0;
  if (!EMAIL_RE.test(mail) && !uid) return 0;
  const st = await require('./store-tables.js').open(rp);
  const rows = rowsOf(await st.select('items', { order_item_type: 'coupon', order_item_name: c.code }, { orderBy: 'order_item_id', order: 'desc', limit: 1000 }));
  const ids = [...new Set(rows.map((r) => Number(r.order_id)).filter((n) => n > 0 && n !== Number(excludeOrderId)))].slice(0, 500);
  if (!ids.length) return 0;
  // Matched here (email OR account) rather than with a meta_query OR group: one query, plain arguments.
  const r = await rp.queryPosts({ post_type: 'shop_order', post__in: ids, post_status: USED_STATUSES, posts_per_page: ids.length }, { metaKeys: ['_billing_email', '_customer_user'], content: false });
  return (r.posts || []).filter((p) => {
    const m = p.meta || p;
    return (mail && String(m._billing_email || '').trim().toLowerCase() === mail) || (uid && Number(m._customer_user) === uid);
  }).length;
}

// Add-on coupons: filter rpshop_coupon_lookup (null, code). Every field is checked; anything off -> no coupon.
const AMOUNT_RE = /^\d{1,7}(\.\d{1,2})?$/;
const SOURCE_RE = /^[a-z0-9-]{1,60}$/;
const count = (v) => (Number.isInteger(v) && v >= 0 && v <= 1e9 ? v : null);

async function external(rp, want, decimals) {
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(want)) return null;
  let o;
  try {
    o = await rp.applyFilters('rpshop_coupon_lookup', null, want);
  } catch (e) {
    await rp.log('rpshop_coupon_lookup listener failed: ' + String((e && e.message) || e).slice(0, 300), 'warning');
    return null;
  }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
  const code = typeof o.code === 'string' ? o.code.trim() : '';
  if (code.toLowerCase() !== want) return null;
  if (!['percent', 'fixed_cart'].includes(o.discount_type)) return null;
  const amountText = typeof o.amount === 'number' ? String(o.amount) : o.amount;
  if (typeof amountText !== 'string' || !AMOUNT_RE.test(amountText)) return null;
  const amount = Number(amountText);
  if (!(amount > 0) || (o.discount_type === 'percent' && amount > 100)) return null;
  // Unix seconds (0 = never), up to 2100-01-01; count() stops at 1e9, below today's timestamps.
  const expires = Number.isSafeInteger(o.expires) && o.expires >= 0 && o.expires <= 4102444800 ? o.expires : null;
  const limit = count(o.usage_limit);
  const used = count(o.usage_count);
  if (expires === null || limit === null || used === null) return null;
  if (!Array.isArray(o.email_restrictions) || o.email_restrictions.length > 20) return null;
  const list = o.email_restrictions.map((e) => String(e || '').trim().toLowerCase());
  if (!list.every((e) => EMAIL_RE.test(e))) return null;
  if (typeof o.individual_use !== 'boolean' || typeof o.free_shipping !== 'boolean') return null;
  if (typeof o.source !== 'string' || !SOURCE_RE.test(o.source)) return null;
  return {
    id: 0,
    external: true,
    source: o.source,
    code,
    type: o.discount_type,
    amount,
    amount_cents: toCents(amountText, decimals),
    expires,
    usage_limit: limit,
    usage_count: used,
    product_ids: [],
    exclude_ids: [],
    min: 0,
    max: 0,
    emails: list,
    free_shipping: o.free_shipping,
    exclude_sale: false,
    individual_use: o.individual_use,
    unsupported: false,
  };
}

// Returns {error} or {discount, per_line: {product_id: cents}, free_shipping}. lines: [{product, qty, total}] (cents).
// One message for every refusal, so the public quote route doesn't reveal which codes exist.
const REFUSED = 'This coupon can\'t be used for this order.';

function apply(c, lines, email, nowSec) {
  if (c.unsupported) return { error: REFUSED };
  if (c.expires && nowSec > c.expires) return { error: REFUSED };
  if (c.usage_limit && c.usage_count >= c.usage_limit) return { error: REFUSED };
  if (c.per_user && (c.user_uses || 0) >= c.per_user) return { error: REFUSED };
  if (!emailAllowed(c.emails, email)) return { error: REFUSED };
  if (!['percent', 'fixed_cart', 'fixed_product'].includes(c.type)) return { error: REFUSED };
  const subtotal = lines.reduce((s, l) => s + l.total, 0);
  if (c.min && subtotal < c.min) return { error: REFUSED };
  if (c.max && subtotal > c.max) return { error: REFUSED };
  // As WooCommerce: a product rule matches the product or one of its options (variation id or its parent).
  const has = (ids, p) => ids.includes(p.id) || (p.parent_id > 0 && ids.includes(p.parent_id));
  const eligible = lines.filter((l) => (!c.product_ids.length || has(c.product_ids, l.product)) && !has(c.exclude_ids, l.product) && !(c.exclude_sale && l.product.on_sale));
  if (!eligible.length) return { error: REFUSED };
  const per = {};
  if (c.type === 'percent') {
    const pct = Math.min(100, Math.max(0, c.amount));
    for (const l of eligible) per[l.product.id] = Math.round((l.total * pct) / 100);
  } else if (c.type === 'fixed_product') {
    for (const l of eligible) per[l.product.id] = Math.min(l.total, c.amount_cents * l.qty);
  } else {
    // fixed_cart: spread over eligible lines in proportion, remainder on the last.
    const base = eligible.reduce((s, l) => s + l.total, 0);
    let left = Math.min(base, c.amount_cents);
    eligible.forEach((l, i) => {
      const share = i === eligible.length - 1 ? left : Math.min(left, Math.floor((c.amount_cents * l.total) / base));
      per[l.product.id] = share;
      left -= share;
    });
  }
  const discount = Object.values(per).reduce((s, v) => s + v, 0);
  return { discount, per_line: per, free_shipping: c.free_shipping };
}

module.exports = { find, apply, usesBy, emailList: emails, REFUSED, MAX_STARS };
