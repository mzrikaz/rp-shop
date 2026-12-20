// Products as WooCommerce stores them: product posts with _price, _stock... meta. Variable products are sold
// as their variations (lib/variations.js): every function here returns "purchasables": simple products and
// variations, each with its own id (the variation's post id), price and stock. A variable parent is never
// purchasable itself. Fields: parent_id (0 for simple), choices [{key, name, value, label}] for a variation.
const { toCents } = require('./util.js');
const { active } = require('./product-price.js');

const META = ['_price', '_regular_price', '_sale_price', '_sale_price_dates_from', '_sale_price_dates_to', '_stock_status', '_manage_stock', '_stock', '_sold_individually', '_tax_status', '_tax_class', '_sku', '_backorders', '_virtual'];
// Parent fields the variation logic needs (read in the same query as the prices).
const PARENT_META = ['_product_attributes', '_thumbnail_id', '_default_attributes'];
const MAX = 50;

function shape(p, decimals) {
  const m = p.meta || p;
  const cents = (v) => (v === undefined || v === null || String(v).trim() === '' ? null : toCents(v, decimals));
  const regularRaw = cents(m._regular_price);
  const sale = cents(m._sale_price);
  // Active price from the dates, so a sale that started or ended before the daily job ran is charged right.
  // No regular/sale price (older data): the stored _price.
  const now = Math.floor(Date.now() / 1000);
  const live = regularRaw === null && sale === null ? null : active(regularRaw, sale, Number(m._sale_price_dates_from) || 0, Number(m._sale_price_dates_to) || 0, now);
  const price = live === null ? toCents(m._price, decimals) : live;
  const manage = m._manage_stock === 'yes';
  const stock = manage ? Math.floor(Number(m._stock) || 0) : null;
  // Backorders allowed ('yes' or 'notify'): stock may go below zero, so no stock cap.
  const backorders = manage && !!m._backorders && m._backorders !== 'no';
  return {
    id: Number(p.id),
    // Post whose _stock / _stock_status a sale changes (a variation may use its parent's stock).
    stock_id: Number(p.id),
    parent_id: 0,
    title: String(p.title || ''),
    url: String(p.url || ''),
    sku: String(m._sku || ''),
    price,
    regular: regularRaw || price,
    // sale === regular is not a sale (active() returns regular then).
    on_sale: sale !== null && price === sale && (regularRaw === null || sale < regularRaw),
    // manage_stock: count stock down after payment; capped: quantity limited by stock (no backorders).
    manage_stock: manage,
    capped: manage && !backorders,
    stock,
    in_stock: backorders || (m._stock_status !== 'outofstock' && (!manage || stock > 0)),
    sold_individually: m._sold_individually === 'yes',
    taxable: (m._tax_status || 'taxable') === 'taxable',
    // 0.31.0: 'taxable' | 'shipping' (only its shipping is taxed) | 'none' (shipping tax class 'inherit' reads it).
    tax_status: ['taxable', 'shipping', 'none'].includes(m._tax_status) ? m._tax_status : 'taxable',
    // WooCommerce's "Virtual" (doesn't ship): left out of the shipping tax class choice.
    virtual: m._virtual === 'yes',
    tax_class: String(m._tax_class || ''),
    image_id: String(m._thumbnail_id || ''),
    choices: [],
  };
}

// Published purchasables with a price, by id (simple product ids and variation ids). ids empty: every
// published product, variable ones expanded into their enabled variations (bounded: 50 products, 100 variations).
// Queries: 1 for simple-only stores; variable products add the variation lookups (lib/variations.js).
// o.parents: a Map to receive summary data ({min, max, varies, in_stock}) of the variable parents met (cards).
// o.stock (ids mode, stock changes after payment): also unpublished products and disabled options, any price.
async function load(rp, decimals, ids = [], o = {}) {
  const want = [...new Set(ids.map(Number).filter((n) => n > 0))].slice(0, MAX);
  const args = { post_type: 'product', post_status: o.stock && want.length ? ['publish', 'private', 'draft', 'pending'] : 'publish', posts_per_page: MAX, orderby: 'menu_order title', order: 'ASC' };
  if (want.length) args.post__in = want;
  const r = await rp.queryPosts(args, { metaKeys: [...META, ...PARENT_META], content: false });
  const rows = r.posts || [];
  const found = new Set(rows.map((p) => Number(p.id)));
  const missing = want.filter((id) => !found.has(id));
  const variations = require('./variations.js');
  // Simple-only store and every id found as a product: no further query.
  if (!missing.length && !rows.some((p) => variations.maybeVariable(p))) {
    return rows.map((p) => shape(p, decimals)).filter((p) => o.stock || p.price > 0);
  }
  return variations.expand(rp, decimals, rows, want.length ? missing : null, want.length ? o : Object.assign({}, o, { stock: false }));
}

module.exports = { load, shape, META, PARENT_META, MAX };
