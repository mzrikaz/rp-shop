// Product editor boxes: "Product data" (prices, sale dates, SKU, stock) and "Product gallery", saved in
// WooCommerce's meta. Drawn boxes, not declared fields, because WooCommerce's formats can't be declared:
// 'yes'/'no' switches (declared checkboxes save '1'/''), sale dates as unix seconds (declared dates save text),
// a unique SKU, _price derived on save, the gallery as comma-separated media IDs.
// Save: save_post_product reads context().request.post only when the box marker and its nonce are present.
const settings = require('../settings.js');
const price = require('../product-price.js');
const { parseMoney, toCents, centsToDecimal, field } = require('../util.js');
const f = require('./form.js');

const NONCE = 'rp-shop-product';
const CAP = 'edit_products';
const STATUSES = ['publish', 'draft', 'pending', 'private', 'future'];
const STOCK_STATUS = [['instock', 'In stock'], ['outofstock', 'Out of stock'], ['onbackorder', 'On backorder']];
const BACKORDERS = [['no', 'Do not allow'], ['notify', 'Allow, but notify customer'], ['yes', 'Allow']];
const TAX_STATUS = [['taxable', 'Taxable'], ['shipping', 'Shipping only'], ['none', 'None']];
// The shop's classes, plus a stored one that is no longer listed (kept selectable, so saving never changes it).
function taxClassOptions(s, current, data) {
  const list = require('../tax.js').classes(s, data).map((c) => [c.slug, c.name]);
  return current && !list.some(([v]) => v === current) ? list.concat([[current, current]]) : list;
}
const GALLERY_MAX = 50;
const flashKey = (rp, id) => 'pmsg:' + (((rp.context() || {}).user || {}).id || 0) + ':' + id;
const str = (v) => (v === undefined || v === null ? '' : Array.isArray(v) ? String(v[0] === undefined ? '' : v[0]) : String(v));
const idsOf = (v) => [...new Set(String(v || '').split(',').map((x) => x.trim()).filter((x) => /^[1-9]\d{0,9}$/.test(x)).map(Number))].slice(0, GALLERY_MAX);

async function metaOf(rp, id) {
  if (!id) return {};
  const all = await rp.getPostMeta(id, '');
  return all && typeof all === 'object' && !Array.isArray(all) ? all : {};
}

// Messages from the last save (shown once, then dropped).
async function takeFlash(rp, id) {
  if (!id) return [];
  try {
    const v = await rp.cache.get(flashKey(rp, id), 'rp-shop');
    if (v) await rp.cache.delete(flashKey(rp, id), 'rp-shop');
    return Array.isArray(v) ? v.slice(0, 10).map((x) => field(x, 300)) : [];
  } catch (e) {
    return [];
  }
}

async function renderData(rp, post) {
  const id = Number((post && (post.id || post.ID)) || 0);
  const m = await metaOf(rp, id);
  const s = await settings.load(rp);
  const off = await price.offsetSec(rp);
  const msgs = await takeFlash(rp, id);
  const money = { inputmode: 'decimal', maxlength: 14, small: true, placeholder: s.decimals ? '0.' + '0'.repeat(s.decimals) : '0' };
  const manage = str(m._manage_stock) === 'yes';
  const notice = msgs.length ? '<div class="notice notice-warning inline" role="alert"><p>' + msgs.map((x) => rp.esc(x)).join('<br>') + '</p></div>' : '';
  const optNote = require('../attributes.js').looksVariable(m._product_attributes)
    ? '<p class="description">' + rp.esc('If this product has options (see Product options), each option has its own price and stock; the price and stock here are then not used.') + '</p>' : '';
  return notice + optNote
    + '<input type="hidden" name="rps_product_box" value="1"><input type="hidden" name="rps_product_nonce" value="' + rp.esc(await rp.createNonce(NONCE)) + '">'
    + '<h3>' + rp.esc('Price (' + s.currency + ')') + '</h3>'
    + f.table([
      f.text(rp, 'rps_regular_price', 'Regular price', str(m._regular_price), money),
      f.text(rp, 'rps_sale_price', 'Sale price', str(m._sale_price), Object.assign({}, money, { description: 'Lower than the regular price. Leave empty for no sale.' })),
      f.text(rp, 'rps_sale_from', 'Sale starts', price.unixToDay(str(m._sale_price_dates_from), off), { type: 'date', description: 'Optional. From 00:00 of this day (site time).' }),
      f.text(rp, 'rps_sale_to', 'Sale ends', price.unixToDay(str(m._sale_price_dates_to), off), { type: 'date', description: 'Optional. Until 23:59 of this day (site time).' }),
    ])
    // Tax (0.31.0): WooCommerce's tax status and class (used when taxes are on: Shop › Settings › Tax).
    + '<h3>' + rp.esc('Tax') + '</h3>'
    + f.table([
      f.select(rp, 'rps_tax_status', 'Tax status', str(m._tax_status) || 'taxable', TAX_STATUS, { description: 'Shipping only: the product is not taxed, its shipping is.' }),
      f.select(rp, 'rps_tax_class', 'Tax class', str(m._tax_class), taxClassOptions(s, str(m._tax_class), await require('../tax.js').load(rp)), { description: 'Which rates apply. Classes are set in Shop › Settings › Tax.' }),
    ])
    + '<h3>' + rp.esc('Inventory') + '</h3>'
    + f.table([
      f.text(rp, 'rps_sku', 'SKU', str(m._sku), { maxlength: 100, description: 'Stock keeping unit: unique among products.' }),
      f.checkbox(rp, 'rps_manage_stock', 'Manage stock', manage, 'Track the stock quantity for this product'),
      f.text(rp, 'rps_stock', 'Stock quantity', manage ? String(Math.trunc(Number(str(m._stock)) || 0)) : str(m._stock).replace(/\.0+$/, ''), { type: 'number', step: 1, small: true, description: 'Used when Manage stock is on.' }),
      f.select(rp, 'rps_backorders', 'Allow backorders', str(m._backorders) || 'no', BACKORDERS, { description: 'Used when Manage stock is on.' }),
      f.select(rp, 'rps_stock_status', 'Stock status', str(m._stock_status) || 'instock', STOCK_STATUS, { description: 'Set by the quantity when Manage stock is on.' }),
    ]);
}

// Thumbnails come from the media API in one call; the field itself is the source of truth (works without JS).
async function renderGallery(rp, post) {
  const id = Number((post && (post.id || post.ID)) || 0);
  const m = await metaOf(rp, id);
  const ids = idsOf(str(m._product_image_gallery));
  let media = [];
  if (ids.length) {
    try {
      const r = await rp.api('GET', '/wp/v2/media?include=' + ids.join(',') + '&media_type=image&per_page=' + ids.length + '&_fields=id,source_url,alt_text,media_type,media_details');
      media = Array.isArray(r) ? r.filter((x) => x && x.media_type === 'image') : [];
    } catch (e) {
      media = [];
    }
  }
  const byId = {};
  for (const x of media) byId[Number(x.id)] = x;
  const thumb = (x) => {
    const sizes = (x.media_details && x.media_details.sizes) || {};
    return String((sizes.thumbnail && sizes.thumbnail.source_url) || x.source_url || '');
  };
  const items = ids.filter((i) => byId[i]).map((i) => '<li data-rps-gallery-item="' + i + '"><img src="' + rp.esc(thumb(byId[i])) + '" alt="' + rp.esc(String(byId[i].alt_text || '')) + '" width="72" height="72"></li>').join('');
  return '<div class="rps-gallery" data-rps-gallery><ul class="rps-gallery-list">' + items + '</ul>'
    + '<p><label for="rps-gallery">' + rp.esc('Image IDs, in order (comma separated)') + '</label><br><input type="text" id="rps-gallery" name="rps_gallery" class="widefat" value="' + rp.esc(ids.join(',')) + '" maxlength="600" aria-describedby="rps-gallery-desc"></p>'
    + '<p class="description" id="rps-gallery-desc">' + rp.esc('Extra product photos shown with the featured image. Up to ' + GALLERY_MAX + '.') + '</p></div>';
}

// Another product with this SKU (any status but trash)? One query.
async function skuTaken(rp, sku, selfId) {
  const r = await rp.queryPosts({ post_type: 'product', post_status: STATUSES, posts_per_page: 5, meta_query: [{ key: '_sku', value: sku }] }, { metaKeys: ['_sku'], content: false });
  return (r.posts || []).find((p) => Number(p.id) !== selfId && str((p.meta || p)._sku).trim().toLowerCase() === sku.toLowerCase()) || null;
}

async function save(rp, postId) {
  const id = Number(postId) || 0;
  const post = (((rp.context() || {}).request) || {}).post || {};
  if (!id || str(post.rps_product_box) !== '1') return;
  if (!(await rp.currentUserCan(CAP)) || !(await rp.currentUserCan('edit_post', id))) return;
  if (!(await rp.verifyNonce(str(post.rps_product_nonce), NONCE))) return;
  const s = await settings.load(rp);
  const off = await price.offsetSec(rp);
  const now = Math.floor(Date.now() / 1000);
  const m = await metaOf(rp, id);
  const msgs = [];
  const out = {};
  // With options, each option has its own price and stock (Product options box); the parent's are written by
  // variations.sync, so only the SKU and gallery are saved here.
  const hasOptions = str(post.rps_opt_box) === '1' && (str(post.rps_opt_variable) === '1' || str(post.rps_opt_variable) === 'on');
  const dec = (c) => (c === null ? '' : centsToDecimal(c, s.decimals));
  const example = s.decimals ? '1500.' + '5'.padEnd(s.decimals, '0') : '1500';

  let from = null;
  let to = null;
  if (!hasOptions) {
  // Prices: a refused value keeps the stored one.
  const oldMoney = (k) => (str(m[k]).trim() === '' ? null : toCents(str(m[k]), s.decimals));
  let regular = parseMoney(post.rps_regular_price, s.decimals);
  if (Number.isNaN(regular)) { msgs.push('Regular price not saved: enter an amount like ' + example + '.'); regular = oldMoney('_regular_price'); } else out._regular_price = dec(regular);
  let sale = parseMoney(post.rps_sale_price, s.decimals);
  if (Number.isNaN(sale)) { msgs.push('Sale price not saved: enter an amount like ' + example + '.'); sale = oldMoney('_sale_price'); } else if (sale !== null && (regular === null || sale >= regular)) {
    msgs.push(regular === null ? 'Sale price not saved: set a regular price first.' : 'Sale price not saved: it must be lower than the regular price.');
    sale = oldMoney('_sale_price');
    if (sale !== null && (regular === null || sale >= regular)) { sale = null; out._sale_price = ''; }
  } else out._sale_price = dec(sale);

  from = price.dayToUnix(post.rps_sale_from, off, false);
  to = price.dayToUnix(post.rps_sale_to, off, true);
  if (Number.isNaN(from) || Number.isNaN(to) || (from && to && to < from)) {
    msgs.push('Sale dates not saved: pick valid dates, the end on or after the start.');
    from = Number(str(m._sale_price_dates_from)) || null;
    to = Number(str(m._sale_price_dates_to)) || null;
  } else {
    // As WooCommerce: an end date alone starts the sale today.
    if (to && !from) from = price.dayToUnix(price.unixToDay(now, off), off, false);
    out._sale_price_dates_from = from ? String(from) : '';
    out._sale_price_dates_to = to ? String(to) : '';
  }
  if (to && to < now && sale !== null) {
    msgs.push('The sale end date has passed: the sale price and dates were removed.');
    sale = null;
    from = null;
    to = null;
    Object.assign(out, { _sale_price: '', _sale_price_dates_from: '', _sale_price_dates_to: '' });
  }
  const act = price.active(regular, sale, from || 0, to || 0, now);
  out._price = dec(act === undefined ? null : act);

  // SKU: unique among products (case-insensitive); a duplicate keeps the old SKU.
  const sku = field(post.rps_sku, 100);
  if (sku !== str(m._sku).trim()) {
    const other = sku ? await skuTaken(rp, sku, id) : null;
    if (other) msgs.push('SKU "' + sku + '" is already used by product #' + other.id + ' (' + field(other.title, 80) + '). The old SKU was kept.');
    else out._sku = sku;
  }

  // Stock, as WooCommerce: with stock managed, the status follows the quantity and backorders.
  const manage = str(post.rps_manage_stock) === '1';
  out._manage_stock = manage ? 'yes' : 'no';
  const backorders = BACKORDERS.some(([v]) => v === str(post.rps_backorders)) ? str(post.rps_backorders) : 'no';
  out._backorders = backorders;
  if (manage) {
    const raw = str(post.rps_stock).trim();
    if (!/^-?\d{1,9}$/.test(raw || '0')) msgs.push('Stock quantity not saved: enter a whole number.');
    else {
      const qty = Number(raw || '0');
      out._stock = String(qty);
      out._stock_status = qty > 0 ? 'instock' : backorders !== 'no' ? 'onbackorder' : 'outofstock';
    }
  } else {
    out._stock_status = STOCK_STATUS.some(([v]) => v === str(post.rps_stock_status)) ? str(post.rps_stock_status) : 'instock';
  }
  } else {
    const sku = field(post.rps_sku, 100);
    if (sku !== str(m._sku).trim()) {
      const other = sku ? await skuTaken(rp, sku, id) : null;
      if (other) msgs.push('SKU "' + sku + '" is already used by product #' + other.id + ' (' + field(other.title, 80) + '). The old SKU was kept.');
      else out._sku = sku;
    }
  }

  // Tax status and class (any product, with options too: WooCommerce keeps them on the parent).
  if (post.rps_tax_status !== undefined) {
    out._tax_status = TAX_STATUS.some(([v]) => v === str(post.rps_tax_status)) ? str(post.rps_tax_status) : 'taxable';
    const cls = str(post.rps_tax_class);
    if (taxClassOptions(s, str(m._tax_class), await require('../tax.js').load(rp)).some(([v]) => v === cls)) out._tax_class = cls;
    else msgs.push('Tax class not saved: choose one from the list.');
  }

  // Gallery: only IDs that are images in the media library, order kept.
  if (post.rps_gallery !== undefined) {
    const ids = idsOf(post.rps_gallery);
    let found = [];
    if (ids.length) {
      // A failed media read must not lose the other fields of this save: it only leaves the gallery unchanged.
      const r = await rp.api('GET', '/wp/v2/media?include=' + ids.join(',') + '&media_type=image&per_page=' + ids.length + '&_fields=id,media_type').catch(() => null);
      found = Array.isArray(r) ? r.filter((x) => x && x.media_type === 'image').map((x) => Number(x.id)) : null;
    }
    if (found === null) msgs.push('Gallery not saved: the media library could not be read. Try again.');
    else {
      const keep = ids.filter((i) => found.includes(i));
      if (keep.length < ids.length) msgs.push('Some gallery IDs are not images in the media library and were left out.');
      out._product_image_gallery = keep.join(',');
    }
  }

  // New products get total_sales 0 (as WooCommerce), so "Sort by popularity" lists them too (m holds all meta).
  if (str(m.total_sales).trim() === '') out.total_sales = '0';

  // Only changed keys are written (admin save; at most 15 calls).
  for (const [k, v] of Object.entries(out)) {
    if (str(m[k]) === v) continue;
    const r = await rp.updatePostMeta(id, k, v);
    if (r && r.error) {
      msgs.push('Could not save ' + k + '. See Tools › Logs.');
      await rp.log('product #' + id + ' ' + k + ': ' + String(r.error).slice(0, 200), 'error');
    }
  }
  if (!hasOptions && (from || to)) await price.ensureSchedule(rp);
  if (msgs.length) {
    try { await rp.cache.set(flashKey(rp, id), msgs.slice(0, 10), { group: 'rp-shop', ttl: 600 }); } catch (e) { /* the values are saved either way */ }
  }
}

function register(rp) {
  rp.addMetaBox('rp-shop-product-data', { title: 'Product data', postTypes: ['product'], context: 'normal', capability: CAP, keys: ['_regular_price', '_sale_price', '_sale_price_dates_from', '_sale_price_dates_to', '_price', '_sku', '_manage_stock', '_stock', '_stock_status', '_backorders', '_tax_status', '_tax_class'] }, (post) => renderData(rp, post));
  rp.addMetaBox('rp-shop-product-gallery', { title: 'Product gallery', postTypes: ['product'], context: 'side', capability: CAP, keys: ['_product_image_gallery'] }, (post) => renderGallery(rp, post));
  rp.addAction('save_post_product', async (postId) => {
    try {
      await save(rp, postId);
    } catch (e) {
      await rp.log('product #' + postId + ' data not saved: ' + String((e && e.message) || e).slice(0, 300), 'error');
    }
  }, 10, 1);
  // New products join the rating sort (0 until reviewed); existing values are left alone.
  rp.addAction('save_post_product', async (postId) => {
    try { await require('../reviews-store.js').markUnrated(rp, Number(postId)); } catch (e) { /* the next save tries again */ }
  }, 20, 1);
}

module.exports = { register };
