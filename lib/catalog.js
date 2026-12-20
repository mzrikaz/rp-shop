// Catalog pages: the Shop page (WooCommerce's shop page id) and product category / tag pages get the
// product grid; product pages get the gallery and related products. Template variable: `shop`.
// Templates: templates/archive-product.html (Shop page, via template_include), taxonomy-product_cat.html,
// taxonomy-product_tag.html (picked by the core), single-product.html. Themes override them by file name.
const settings = require('./settings.js');
const query = require('./catalog-query.js');
const media = require('./media.js');

const SHOP_TEMPLATE = 'plugins/rp-shop/templates/archive-product.html';
const RELATED = 4;
const TAXES = ['product_cat', 'product_tag'];

const ids = (v) => String(v || '').split(',').map((x) => x.trim()).filter(media.idOk);
const isShopPage = (s, post) => !!(s.pages.shop && post && Number(post.id) === s.pages.shop);

// Gallery (featured image first, then _product_image_gallery) and related products of one product.
async function single(rp, post) {
  const id = Number(post.id);
  const s = await settings.load(rp);
  const [thumbId, galleryRaw, terms] = await Promise.all([
    rp.getPostMeta(id, '_thumbnail_id'),
    rp.getPostMeta(id, '_product_image_gallery'),
    rp.api('GET', '/wp/v2/product/' + id + '?_fields=product_cat,product_tag').catch(() => null),
  ]);
  const galleryIds = [...new Set([String(thumbId || ''), ...ids(galleryRaw)].filter(media.idOk))].slice(0, 20);
  // Related: same categories (or tags when it has no category), visible in the catalog, newest first
  // (cache friendly, no random order). One flat AND tax query, no nested clauses.
  const tax = TAXES.map((t) => ({ t, ids: Array.isArray(terms && terms[t]) ? terms[t].map(Number).filter((n) => n > 0).slice(0, 20) : [] })).filter((x) => x.ids.length)[0];
  let rel = [];
  if (tax) {
    try {
      const r = await rp.queryPosts({
        post_type: 'product', post_status: 'publish', posts_per_page: RELATED, post__not_in: [id], orderby: 'date', order: 'DESC',
        tax_query: [{ taxonomy: tax.t, field: 'term_id', terms: tax.ids }, query.visibility(s, false)],
        ...(query.stockFilter(s) ? { meta_query: query.stockFilter(s) } : {}),
      }, { metaKeys: query.CARD_META, content: false });
      rel = r.posts || [];
    } catch (e) {
      await rp.log('related products: ' + String((e && e.message) || e).slice(0, 200), 'warning');
    }
  }
  // One image call for the gallery and the related cards.
  const imgs = await media.load(rp, [...(galleryIds.length > 1 ? galleryIds : []), ...query.cardImageIds(rel)]);
  const related = await query.cards(rp, s, rel, imgs);
  const title = query.decode(post.title);
  const gallery = galleryIds.map((g) => imgs[g]).filter(Boolean).map((g) => ({ url: g.url, full: g.full, thumb: g.thumb, srcset: g.srcset, width: g.width, height: g.height, alt: g.alt || title }));
  return { gallery: gallery.length > 1 ? gallery : [], related };
}

// Buying fields every catalog view shares: mode, the add-to-cart address, the "added" notice and its links.
async function buying(rp, s, get) {
  if (s.buy_mode !== 'cart') return { buy_mode: 'buy_now' };
  const urls = await require('./cart.js').pageUrls(rp, s);
  const code = String(get.rps_cart || '');
  return {
    buy_mode: 'cart',
    cart_action: query.home(rp) + 'rp-shop/cart',
    cart_url: urls.cart,
    added: /^[1-9]\d{0,9}$/.test(String(get.rps_added || '')),
    cart_error: code === 'choose' ? 'Please choose an option first.' : code === 'unavailable' ? 'This product is not available right now.' : code === 'limit' ? 'You already have the most of this product your cart can hold.' : code === 'busy' ? 'Too many changes in a short time. Please wait a minute and try again.' : '',
  };
}

// Reviews block; a review form (?rps_review=) is per visitor, so that page is never cached.
async function reviewsFor(rp, s, post, get) {
  try {
    const r = await require('./reviews.js').forProduct(rp, s, post, get);
    if (r && r.form) await require('./checkout.js').markUncacheable(rp);
    return r;
  } catch (e) {
    await rp.log('product reviews: ' + String((e && e.message) || e).slice(0, 200), 'warning');
    return null;
  }
}

function register(rp) {
  // The Shop page shows the product grid (its own content, if any, above it).
  rp.addFilter('template_include', async (t) => {
    const q = (rp.context() || {}).query;
    if (!q || !q.is || !(q.is.page || q.is.front_page) || !q.post) return t;
    const s = await settings.load(rp);
    return isShopPage(s, q.post) ? SHOP_TEMPLATE : t;
  });

  rp.addFilter('template_context', async (ctx) => {
    let c = ctx || {};
    const is = c.is || {};
    const get = (rp.request() || {}).get || {};
    // Every page: the shop's page addresses, so themes can link the cart, account and shop anywhere without their own
    // page settings (cached; lib/cart.js pageUrls). Empty for a page that is not set. Its own try: a failure here must
    // not cost product or category pages their `shop` data below.
    try {
      const s0 = await settings.load(rp);
      const u = await require('./cart.js').pageUrls(rp, s0);
      const p = s0.pages;
      c = { ...c, shop_urls: { shop: p.shop ? u.shop : '', cart: s0.buy_mode === 'cart' && p.cart ? u.cart : '', checkout: p.checkout ? u.checkout : '', account: p.account ? u.account : '' } };
    } catch (e) {
      await rp.log('shop page addresses: ' + String((e && e.message) || e).slice(0, 200), 'warning');
    }
    try {
      // Protected products show only the password form: no gallery or related products are loaded.
      if (is.singular && c.post && c.post.type === 'product') {
        if (c.post.password_required) return c;
        const s = await settings.load(rp);
        // Options (dropdowns) only for products with options: simple products pay nothing extra (post.data from
        // product-page.js; if the core hasn't added it yet, forParent's one query settles it).
        const optionsFor = () => (!c.post.data || c.post.data.variable ? require('./variation-page.js').forProduct(rp, s, c.post).catch(async (e) => { await rp.log('product options: ' + String((e && e.message) || e).slice(0, 200), 'warning'); return null; }) : Promise.resolve(null));
        const [one, buy, reviews, options] = await Promise.all([single(rp, c.post), buying(rp, s, get), reviewsFor(rp, s, c.post, get), optionsFor()]);
        return { ...c, shop: { ...one, ...buy, reviews, options, back: String(c.post.url || '') } };
      }
      const term = c.archive && c.archive.term;
      if (is.archive && term && TAXES.includes(term.taxonomy)) {
        const s = await settings.load(rp);
        const base = String(term.link || '');
        return { ...c, shop: { ...(await query.grid(rp, { base, term }, get)), ...(await buying(rp, s, get)), back: base } };
      }
      if ((is.page || is.front_page) && c.post && !c.post.password_required) {
        const s = await settings.load(rp);
        // As the front page, forms and links go to the home address (the page's own address redirects there).
        const base = is.front_page ? query.home(rp) : String(c.post.url || '');
        if (isShopPage(s, c.post)) return { ...c, shop: { ...(await query.grid(rp, { base, term: null }, get)), ...(await buying(rp, s, get)), back: base } };
        // Themes can lay these out differently (wide container; on checkout a simple header): `shop_page` is
        // 'cart', 'checkout' or 'account', with `shop_cart_url` for a "Back to cart" link.
        const id = Number(c.post.id);
        const kind = id === s.pages.checkout ? 'checkout' : id === s.pages.cart ? 'cart' : id === s.pages.account ? 'account' : '';
        if (kind) return { ...c, shop_page: kind, ...(await backLink(rp, s, kind, get)) };
      }
    } catch (e) {
      await rp.log('catalog page: ' + String((e && e.message) || e).slice(0, 200), 'error');
    }
    return c;
  });
}

// Checkout's back link. From the cart: back to the cart. A buy-now link (?add-to-cart=, which never fills the cart):
// shop_cart_url '' (themes then hide "Back to cart"), shop_back_url = the product (0.31.0). Restore links, the
// order-pay and order-received pages: no back link (same rules as lib/checkout.js fromCart).
const NO_BACK = { shop_cart_url: '', shop_back_url: '', shop_back_text: '' };
async function productUrl(rp, s, id) {
  // A product of any price: one light query; a variation id (not found as a product): its parent's page.
  const r = await rp.queryPosts({ post_type: 'product', post_status: 'publish', post__in: [id], posts_per_page: 1 }, { content: false });
  const p = (r.posts || [])[0];
  if (p) return String(p.url || '');
  const v = (await require('./products.js').load(rp, s.decimals, [id]))[0];
  return v && typeof v.url === 'string' ? v.url : '';
}
async function backLink(rp, s, kind, get) {
  if (kind !== 'checkout') return NO_BACK;
  const view = rp.getQueryVar('rp_shop_view');
  if (view === 'pay' || view === 'received') return NO_BACK;
  const g = get || {};
  const add = String(g['add-to-cart'] || '');
  if (add) {
    if (!/^[1-9]\d{0,9}$/.test(add)) return NO_BACK;
    let url = '';
    try { url = await productUrl(rp, s, Number(add)); } catch (e) { url = ''; }
    return { shop_cart_url: '', shop_back_url: url, shop_back_text: url ? 'Back to product' : '' };
  }
  if (g.rps_restore || g.rps_restored || s.buy_mode !== 'cart' || !s.pages.cart) return NO_BACK;
  const cartUrl = (await require('./cart.js').pageUrls(rp, s)).cart;
  return { shop_cart_url: cartUrl, shop_back_url: cartUrl, shop_back_text: 'Back to cart' };
}

module.exports = { register, isShopPage };
