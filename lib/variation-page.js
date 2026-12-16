// Product page of a product with options: `shop.options` for templates/single-product.html (dropdowns) and the
// browser (assets/variations.js reads shop.options.data from a JSON script tag). Plain data; templates escape.
// Lookups: the parent and its options (lib/variations.js forParent) + one image call.
const settings = require('./settings.js');
const variations = require('./variations.js');
const media = require('./media.js');
const view = require('./checkout-view.js');

async function forProduct(rp, s, post) {
  const one = await variations.forParent(rp, s.decimals, Number(post.id));
  // Nothing to choose or all sold out: the page shows "Out of stock" instead of a form that can't be sent.
  if (!one || !one.attrs.length || !one.list.some((v) => v.in_stock)) return null;
  const imgs = await media.load(rp, one.list.map((v) => v.own_image_id));
  const title = String(post.title || '').replace(/<[^>]*>/g, '');
  const list = one.list.map((v) => {
    const img = imgs[v.own_image_id];
    return {
      id: v.id,
      choices: Object.fromEntries(v.choices.map((c) => [c.key, c.value])),
      price: settings.formatPrice(s, v.price),
      regular: v.on_sale ? settings.formatPrice(s, v.regular) : '',
      in_stock: v.in_stock,
      max_qty: Math.max(1, view.maxQty(v)),
      sku: v.sku,
      image: img ? { url: img.url, srcset: img.srcset || '', width: img.width || '', height: img.height || '', alt: img.alt || title } : null,
    };
  });
  // Default choices (the product's _default_attributes) when they lead to an option.
  const def = variations.resolve(one.list, one.defaults);
  const chosen = def ? Object.fromEntries(def.choices.map((c) => [c.key, c.value || one.defaults[c.key] || ''])) : {};
  const attrs = one.attrs.map((a, i) => {
    // Values: the attribute's own list (local), else the values its options use (global attributes).
    const values = a.values.length ? a.values : [...new Set(one.list.map((v) => (v.choices.find((c) => c.key === a.key) || {}).value).filter(Boolean))];
    return {
      key: a.key,
      name: a.name,
      id: 'rps-attr-' + i,
      options: values.map((value) => {
        const fits = one.list.filter((v) => { const c = v.choices.find((x) => x.key === a.key); return c && (!c.value || c.value.toLowerCase() === value.toLowerCase()); });
        const label = a.taxonomy ? require('./attributes.js').words(value) : value;
        const available = fits.some((v) => v.in_stock);
        return { value, label, exists: fits.length > 0, available, selected: available && String(chosen[a.key] || '').toLowerCase() === value.toLowerCase() };
      }).filter((o) => o.exists),
    };
  });
  if (attrs.some((a) => !a.options.length)) return null;
  const sel = def && def.in_stock ? list.find((v) => v.id === def.id) : null;
  return {
    attributes: attrs,
    selected: sel ? { id: sel.id, price: sel.price, regular: sel.regular, max_qty: sel.max_qty } : null,
    data: { keys: one.attrs.map((a) => a.key), variations: list },
  };
}

module.exports = { forProduct };
