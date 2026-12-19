// Product grid for the Shop page and product category / tag pages: WooCommerce's sorting, grid size and
// visibility rules, one product query + one image call + one category call per page view.
const settings = require('./settings.js');
const products = require('./products.js');
const media = require('./media.js');
const { field } = require('./util.js');

// Sort choices as WooCommerce names them (?orderby=). 'rating' only while reviews are on.
const SORTS = [
  ['menu_order', 'Default sorting'],
  ['popularity', 'Sort by popularity'],
  ['rating', 'Sort by average rating'],
  ['date', 'Sort by latest'],
  ['price', 'Sort by price: low to high'],
  ['price-desc', 'Sort by price: high to low'],
];
// With an ID tiebreak, so equal prices / sales / dates keep one order across pages.
const SORT_ARGS = {
  menu_order: { orderby: 'menu_order title', order: 'ASC' },
  popularity: { meta_key: 'total_sales', orderby: { meta_value_num: 'DESC', ID: 'DESC' } },
  // Every product has _wc_average_rating (0 until reviewed: lib/reviews-store.js backfill / markUnrated).
  rating: { meta_key: '_wc_average_rating', orderby: { meta_value_num: 'DESC', ID: 'DESC' } },
  date: { orderby: { date: 'DESC', ID: 'DESC' } },
  price: { meta_key: '_price', orderby: { meta_value_num: 'ASC', ID: 'ASC' } },
  'price-desc': { meta_key: '_price', orderby: { meta_value_num: 'DESC', ID: 'DESC' } },
};
// Plain form, used only if the database layer refuses the list form above.
const SORT_PLAIN = {
  popularity: { orderby: 'meta_value_num', order: 'DESC' },
  rating: { orderby: 'meta_value_num', order: 'DESC' },
  date: { orderby: 'date', order: 'DESC' },
  price: { orderby: 'meta_value_num', order: 'ASC' },
  'price-desc': { orderby: 'meta_value_num', order: 'DESC' },
};
const ownSort = (k) => Object.prototype.hasOwnProperty.call(SORT_ARGS, k);
const sortOk = (s, k) => ownSort(k) && (k !== 'rating' || s.reviews);
// Rating fields for cards (WooCommerce's product meta, kept by lib/reviews-store.js summarise).
const RATING_META = ['_wc_average_rating', '_wc_review_count'];
// Products with options: the card shows "From <lowest price>" (kept on the parent by variations.sync) and links
// to the product page to choose. Read with the card query, no extra lookup.
const OPTION_META = ['_product_attributes', '_min_variation_price', '_max_variation_price'];
// Titles and term names may hold entities (&amp; &#8217;); templates escape, so decode them first.
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const decode = (v) => String(v || '').replace(/<[^>]*>/g, '').replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6});/gi, (m, k) => {
  if (k[0] !== '#') return NAMED[k.toLowerCase()] !== undefined ? NAMED[k.toLowerCase()] : m;
  const n = k[1] === 'x' || k[1] === 'X' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
  return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : m;
});
// Every meta key a card reads: one queryPosts per grid or related list.
const CARD_META = [...products.META, '_thumbnail_id', '_product_image_gallery', ...RATING_META, ...OPTION_META];
const PAGE_VAR = 'product-page';
const MAX_PAGE = 1000;

const home = (rp) => String((((rp.context() || {}).site || {}).url) || '/').replace(/\/?$/, '/');

// Visible in the catalog: not "exclude-from-catalog" (or "exclude-from-search" when searching); WooCommerce
// keeps these as product_visibility terms.
function visibility(s, searching) {
  return { taxonomy: 'product_visibility', field: 'slug', terms: [searching ? 'exclude-from-search' : 'exclude-from-catalog'], operator: 'NOT IN' };
}

// Out of stock products hidden when the store says so: by _stock_status meta (always current; the
// outofstock visibility term is only kept up to date by WooCommerce itself).
const stockFilter = (s) => (s.catalog.hide_out_of_stock ? [{ key: '_stock_status', value: 'outofstock', compare: '!=' }] : null);

// The visitor's choices, checked: sort, page, search words.
function choices(s, get, paged) {
  const g = get || {};
  const want = String(g.orderby || '');
  const def = sortOk(s, s.catalog.orderby) ? s.catalog.orderby : 'menu_order';
  const sort = sortOk(s, want) ? want : def;
  // ?product-page=, else the core's /page/N/ (old WooCommerce addresses on category pages).
  const page = Math.min(MAX_PAGE, Math.max(1, parseInt(g[PAGE_VAR], 10) || parseInt(paged, 10) || 1));
  const q = field(g.q, 100);
  return { sort, def, page, q };
}

function link(base, c, page, sort) {
  const parts = [];
  if (sort !== c.def) parts.push('orderby=' + encodeURIComponent(sort));
  if (c.q) parts.push('q=' + encodeURIComponent(c.q));
  if (page > 1) parts.push(PAGE_VAR + '=' + page);
  return base + (parts.length ? (base.includes('?') ? '&' : '?') + parts.join('&') : '');
}

// Page numbers to link: first, last and two either side of the current one.
function window(cur, total) {
  const out = [];
  for (let n = 1; n <= total; n++) if (n === 1 || n === total || Math.abs(n - cur) <= 2) out.push(n);
  return out;
}

// Second photo for hover (0.24.8): first _product_image_gallery id that is not the main image; read with the
// card query (GALLERY_META) and loaded in the same media.load call.
const GALLERY_META = '_product_image_gallery';
const idList = (v) => String(v || '').split(',').map((x) => x.trim()).filter(media.idOk);
const secondId = (meta) => {
  const m = meta || {};
  const main = String(m._thumbnail_id || '').trim();
  return idList(m[GALLERY_META]).find((x) => x !== main) || '';
};
const cardImage = (img) => (img ? { src: img.card, srcset: img.srcset, width: img.card_width, height: img.card_height, alt: img.alt || '' } : null);

// Card fields for templates (all plain text; templates escape). img2: hover photo or undefined.
function card(s, p, img, buyBase, m, row, variable, img2) {
  const count = s.reviews ? Math.max(0, parseInt((m || {})._wc_review_count, 10) || 0) : 0;
  const avg = count ? Math.min(5, Math.max(0, Number((m || {})._wc_average_rating) || 0)) : 0;
  const rating = count ? { average: avg.toFixed(2).replace(/\.?0+$/, '') || '0', percent: Math.round((avg / 5) * 100), count } : null;
  if (row && variable && variable.has(p.id)) {
    const v = require('./variations.js').summary(row, s.decimals);
    return {
      id: p.id, title: decode(p.title), url: p.url,
      image: cardImage(img), image2: img ? cardImage(img2) : null,
      price: v.min > 0 ? settings.formatPrice(s, v.min) : '', price_from: v.min > 0 && v.varies, regular_price: '', on_sale: false,
      in_stock: v.in_stock, buy_url: '', options: true, rating,
    };
  }
  return {
    id: p.id,
    title: decode(p.title),
    url: p.url,
    image: cardImage(img),
    // Hover photo only beside a main one (a lone gallery photo is not a swap).
    image2: img ? cardImage(img2) : null,
    price: p.price > 0 ? settings.formatPrice(s, p.price) : '',
    regular_price: p.on_sale ? settings.formatPrice(s, p.regular) : '',
    on_sale: p.on_sale,
    in_stock: p.in_stock,
    // Buy now mode (this store): straight to the checkout with one item. Cart mode comes with part 2.
    buy_url: p.in_stock && p.price > 0 ? buyBase + '?add-to-cart=' + p.id + '&quantity=1' : '',
    // Average stars (shown only when it has approved reviews).
    rating,
    options: false,
    price_from: false,
  };
}

// Thumbnail ids of queryPosts rows (to load images together with others in one call).
const thumbIds = (posts) => posts.map((p) => String((p.meta || {})._thumbnail_id || ''));
// Main photos first, then hover photos: media.load keeps the first MAX ids, so a cut drops hover photos only.
// A hover id only beside a main id (card() drops image2 without image), so it never takes a cap slot for nothing.
const cardImageIds = (posts) => [...thumbIds(posts), ...posts.map((p) => (media.idOk((p.meta || {})._thumbnail_id) ? secondId(p.meta) : ''))];

// Products as cards, keeping the query's order. posts: queryPosts rows with CARD_META.
// imgs: images already loaded (media.load of cardImageIds), else loaded here.
async function cards(rp, s, posts, imgs) {
  const shaped = posts.map((p) => ({ p: products.shape(p, s.decimals), thumb: String((p.meta || {})._thumbnail_id || ''), second: secondId(p.meta), m: p.meta || {}, row: p }));
  const vs = require('./variations.js');
  // Options decided by WooCommerce's product type, not the attribute flag alone (it stays after a switch to simple).
  const maybe = posts.filter(vs.maybeVariable).map((p) => Number(p.id));
  const [loaded, variable] = await Promise.all([imgs ? Promise.resolve(imgs) : media.load(rp, cardImageIds(posts)), vs.variableIds(rp, maybe)]);
  const buyBase = home(rp) + 'checkout/';
  return shaped.map((x) => card(s, x.p, loaded[x.thumb], buyBase, x.m, x.row, variable, x.second ? loaded[x.second] : undefined));
}

// Sub-categories to browse: top level on the Shop page, children on a category page. Non-empty only.
// Public data, the same for every visitor. One map by parent under a key with the 'cats' generation
// (lib/cache-clear.js bumps it on term and product changes; the 10-minute TTL is only a safety net).
const CATS_KEY = 'cats';
async function categories(rp, parent) {
  const p = String(Number(parent || 0));
  try {
    const key = await require('./cache-gen.js').key(rp, 'cats', CATS_KEY);
    let all;
    try { all = await rp.cache.get(key, 'rp-shop'); } catch (e) { all = undefined; } // cache down: ask the API
    const map = all && typeof all === 'object' && !Array.isArray(all) ? all : {};
    if (Array.isArray(map[p])) return map[p];
    const r = await rp.api('GET', '/wp/v2/product_cat?parent=' + Number(parent || 0) + '&hide_empty=true&per_page=50&orderby=name&_fields=id,name,link,count');
    // A failed or odd answer is not cached (the next view asks again).
    if (!Array.isArray(r)) return [];
    const out = r.filter((t) => t && t.count > 0 && /^https?:\/\//i.test(String(t.link || ''))).map((t) => ({ name: decode(t.name), url: String(t.link), count: Number(t.count) || 0 }));
    map[p] = out;
    // Two parents filled at once may drop one entry: only a later miss, never stale data.
    try { await rp.cache.set(key, map, { group: 'rp-shop', ttl: 600 }); } catch (e) { /* next view asks again */ }
    return out;
  } catch (e) {
    return [];
  }
}

// where: {base (page address), term ({id, taxonomy}) or null}. get: request query.
async function grid(rp, where, get) {
  const s = await settings.load(rp);
  const c = choices(s, get, rp.getQueryVar('paged', ''));
  // At most 60 cards: media.load reads up to 100 images in its one call (all main photos, then hover photos).
  const per = Math.min(60, s.catalog.columns * s.catalog.rows);
  const tax = [visibility(s, !!c.q)];
  if (where.term) tax.push({ taxonomy: where.term.taxonomy, field: 'term_id', terms: [Number(where.term.id)], include_children: true });
  const args = Object.assign({ post_type: 'product', post_status: 'publish', posts_per_page: per, paged: c.page, tax_query: tax }, SORT_ARGS[c.sort]);
  // Search never matches inside password-protected products (as WordPress for visitors).
  if (c.q) { args.s = c.q; args.has_password = false; }
  const stock = stockFilter(s);
  if (stock) args.meta_query = stock;
  const o = { metaKeys: CARD_META, content: false };
  let r = { posts: [], found_posts: 0, max_num_pages: 0 };
  try {
    r = await rp.queryPosts(args, o);
  } catch (e) {
    // Retry with the plain sort before giving up. Searches keep has_password (protected products never match).
    const plain = Object.assign({}, args, SORT_PLAIN[c.sort] || {});
    try { r = await rp.queryPosts(plain, o); } catch (e2) { e = e2; r = null; }
    if (!r) {
      r = { posts: [], found_posts: 0, max_num_pages: 0 };
      await rp.log('shop grid: ' + String((e && e.message) || e).slice(0, 200), 'error');
    }
  }
  const showCats = !c.q && c.page === 1 && (!where.term || where.term.taxonomy === 'product_cat');
  const [list, cats] = await Promise.all([cards(rp, s, r.posts || []), showCats ? categories(rp, where.term ? where.term.id : 0) : Promise.resolve([])]);
  let total = Number(r.found_posts) || 0;
  // Past the last page the database may report 0 found: count once more so the visitor gets a way back.
  if (!(r.posts || []).length && c.page > 1 && !total) {
    try {
      const one = await rp.queryPosts(Object.assign({}, args, { paged: 1, posts_per_page: 1 }), { content: false, fields: 'ids' });
      total = Number(one.found_posts) || 0;
    } catch (e) { /* stays 0: "No products were found" */ }
  }
  const pages = Math.max(1, Number(r.max_num_pages) || Math.ceil(total / per) || 1);
  const first = list.length ? (c.page - 1) * per + 1 : 0;
  return {
    products: list,
    total,
    first,
    last: list.length ? first + list.length - 1 : 0,
    // A page past the end (old link, typed number): a link back to page 1 instead of an empty grid.
    past_end: !list.length && total > 0 && c.page > 1 ? link(where.base, c, 1, c.sort) : '',
    columns: s.catalog.columns,
    term_name: where.term ? decode(where.term.name) : '',
    search: c.q,
    action: where.base,
    sort: c.sort,
    default_sort: c.def,
    sorts: SORTS.filter(([value]) => sortOk(s, value)).map(([value, label]) => ({ value, label, selected: value === c.sort })),
    categories: cats,
    pagination: {
      current: c.page,
      total: pages,
      prev: c.page > 1 ? link(where.base, c, c.page - 1, c.sort) : '',
      next: c.page < pages ? link(where.base, c, c.page + 1, c.sort) : '',
      pages: window(c.page, pages).map((n) => ({ n, url: link(where.base, c, n, c.sort), current: n === c.page })),
    },
  };
}

module.exports = { grid, cards, home, thumbIds, cardImageIds, CARD_META, GALLERY_META, visibility, stockFilter, decode, PAGE_VAR, RATING_META, OPTION_META, CATS_KEY };
