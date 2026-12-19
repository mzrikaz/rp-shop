// Product fields for themes (post.data.price_html, in_stock, buy_url...) in one call per list or page.
const settings = require('./settings.js');
const products = require('./products.js');

function register(rp) {
  rp.addFilter('rp_post_data', async (data, posts, where) => {
    // Product category / tag pages: the templates use the plugin's own grid (catalog.js), not the core's list.
    const q = (rp.context() || {}).query;
    if (where === 'list' && q && q.is && q.is.archive && !q.is.search) return data;
    const list = Array.isArray(posts) ? posts : [];
    const ids = list.filter((p) => p && p.type === 'product').map((p) => Number(p.id));
    if (!ids.length) return data;
    const s = await settings.load(rp);
    const parents = new Map();
    const found = await products.load(rp, s.decimals, ids, { parents });
    const byId = {};
    for (const p of found) byId[p.id] = p;
    const home = String((((rp.context() || {}).site || {}).url) || '/').replace(/\/?$/, '/');
    return list.map((post, i) => {
      const d = (Array.isArray(data) && data[i]) || {};
      // A product with options: "From" its lowest price; buying happens on its page (catalog.js shop.options).
      const v = post && parents.get(Number(post.id));
      if (v) {
        return { ...d, variable: true, price: v.min > 0 ? settings.formatPrice(s, v.min) : '', price_from: v.varies, regular_price: '', in_stock: v.in_stock, max_qty: 10, sku: '', checkout_url: home + 'checkout/', product_id: Number(post.id) };
      }
      const p = post && byId[Number(post.id)];
      if (!p) return d;
      return {
        ...d,
        price: settings.formatPrice(s, p.price),
        // For themes that show a live total (price x quantity): the price in minor units and the store's decimals.
        price_minor: p.price,
        price_decimals: s.decimals,
        price_thousand_sep: s.thousand_sep,
        regular_price: p.on_sale ? settings.formatPrice(s, p.regular) : '',
        in_stock: p.in_stock,
        max_qty: p.sold_individually ? 1 : p.capped ? Math.max(0, Math.min(10, p.stock)) : 10,
        sku: p.sku,
        checkout_url: home + 'checkout/',
        product_id: p.id,
      };
    });
  }, 10, 3);
}

module.exports = { register };
