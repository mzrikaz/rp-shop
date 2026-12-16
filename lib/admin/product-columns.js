// Products list columns: SKU, Stock, Price (WooCommerce's). The core calls the cell filter for a whole page in
// one batch; the meta of that page is read with one query on the first cell (same arguments as the list:
// status, search, page, 20 per page), and only rows it missed fall back to their own meta read.
const settings = require('../settings.js');
const { toCents, field } = require('../util.js');
const { formatPrice } = require('../settings.js');

const META = ['_sku', '_price', '_regular_price', '_sale_price', '_manage_stock', '_stock', '_stock_status'];
const COLS = { rps_sku: 'SKU', rps_stock: 'Stock', rps_price: 'Price' };
const STOCK = { instock: 'In stock', outofstock: 'Out of stock', onbackorder: 'On backorder' };
const PER_PAGE = 20;
const str = (v) => (v === undefined || v === null ? '' : String(v));

// Per request: {id: meta}. Replaced when the request changes, so it never grows.
let memo = { rid: null, byId: {}, loaded: false, s: null };

async function page(rp) {
  const req = rp.request() || {};
  const rid = req.id || null;
  if (memo.rid !== rid || !rid) memo = { rid, byId: {}, loaded: false, s: null };
  if (!memo.loaded) {
    memo.loaded = true;
    const g = req.get || {};
    const st = String(g.post_status || '');
    const args = {
      post_type: 'product',
      post_status: /^(publish|draft|pending|private|future|trash)$/.test(st) ? [st] : ['publish', 'draft', 'pending', 'private', 'future'],
      posts_per_page: PER_PAGE,
      paged: Math.min(10000, Math.max(1, parseInt(g.paged, 10) || 1)),
      orderby: 'date',
      order: 'DESC',
    };
    if (g.s) args.s = field(g.s, 100);
    try {
      const r = await rp.queryPosts(args, { metaKeys: META, content: false });
      for (const p of r.posts || []) memo.byId[Number(p.id)] = p.meta || p;
    } catch (e) { /* rows fall back to their own read */ }
    memo.s = await settings.load(rp);
  }
  return memo;
}

async function metaFor(rp, id) {
  const mm = await page(rp);
  if (mm.byId[id]) return mm.byId[id];
  const all = await rp.getPostMeta(id, '');
  mm.byId[id] = all && typeof all === 'object' && !Array.isArray(all) ? all : {};
  return mm.byId[id];
}

async function cell(rp, html, col, id) {
  if (!COLS[col]) return html;
  const e = rp.esc;
  const m = await metaFor(rp, Number(id));
  const s = memo.s || (await settings.load(rp));
  if (col === 'rps_sku') return str(m._sku) ? e(str(m._sku)) : '<span aria-hidden="true">-</span><span class="screen-reader-text">' + e('No SKU') + '</span>';
  if (col === 'rps_stock') {
    const status = str(m._stock_status) || 'instock';
    const label = STOCK[status] || status;
    const qty = str(m._manage_stock) === 'yes' ? ' (' + Math.trunc(Number(m._stock) || 0) + ')' : '';
    return '<span class="rp-pill ' + (status === 'outofstock' ? 'rp-pill-error' : status === 'onbackorder' ? 'rp-pill-warning' : 'rp-pill-success') + '">' + e(label) + '</span>' + e(qty);
  }
  if (str(m._price) === '') return '<span aria-hidden="true">-</span><span class="screen-reader-text">' + e('No price') + '</span>';
  const now = formatPrice(s, toCents(m._price, s.decimals));
  const regular = toCents(m._regular_price, s.decimals);
  if (str(m._sale_price) !== '' && regular > toCents(m._price, s.decimals)) return '<del>' + e(formatPrice(s, regular)) + '</del> ' + e(now);
  return e(now);
}

function register(rp) {
  rp.addFilter('manage_product_posts_columns', (cols) => {
    const out = {};
    for (const [k, v] of Object.entries(cols || {})) {
      out[k] = v;
      // After the title, as WooCommerce.
      if (k === 'title') Object.assign(out, COLS);
    }
    if (!out.rps_sku) Object.assign(out, COLS);
    return out;
  });
  rp.addFilter('manage_product_posts_custom_column', (html, col, id) => cell(rp, html, col, id), 10, 3);
}

module.exports = { register };
