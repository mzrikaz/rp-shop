// Variable products as WooCommerce stores them: the parent (product_type term 'variable', _product_attributes)
// and its variations (product_variation posts, post_parent = parent; enabled = 'publish', disabled = 'private';
// meta attribute_<slug>, prices, stock, _thumbnail_id). See lib/attributes.js for the attribute format.
// Every lookup is batched: one query per step, never one per product or variation.
const attributes = require('./attributes.js');
const products = require('./products.js');
const { toCents, centsToDecimal } = require('./util.js');

const MAX_VARIATIONS = 100;
const VAR_META = [...products.META, '_thumbnail_id', '_variation_description'];
const idOf = (p) => Number((p && (p.id || p)) || 0);
const metaOf = (p) => (p && p.meta) || p || {};

// Cheap first test on a product row (its _product_attributes has an attribute "used for variations").
const maybeVariable = (row) => attributes.looksVariable(metaOf(row)._product_attributes);

// Which of these product ids carry WooCommerce's product_type term 'variable'. One query.
async function variableIds(rp, ids) {
  if (!ids.length) return new Set();
  const r = await rp.queryPosts({ post_type: 'product', post_status: 'any', post__in: ids, posts_per_page: ids.length, tax_query: [{ taxonomy: 'product_type', field: 'slug', terms: ['variable'] }] }, { fields: 'ids', content: false });
  return new Set((r.posts || []).map(idOf).filter(Boolean));
}

// id -> parent for variations, from REST (product_variation is hierarchical there). statuses: 'publish' or 'any'.
async function parentMap(rp, query, statuses) {
  const r = await rp.api('GET', '/wp/v2/product_variation?' + query + '&per_page=' + MAX_VARIATIONS + '&status=' + statuses + '&_fields=id,parent');
  const out = new Map();
  for (const v of Array.isArray(r) ? r : []) if (Number(v.id) > 0 && Number(v.parent) > 0) out.set(Number(v.id), Number(v.parent));
  return out;
}

const attrKeys = (parents) => [...new Set(parents.flatMap((p) => attributes.forVariations(attributes.parse(metaOf(p)._product_attributes)).map((a) => 'attribute_' + a.key)))];

// Variation rows of these parents (or these variation ids), in WooCommerce's order (menu_order, then id), each
// with .parent set. status: 'publish' (shop) or ['publish', 'private'] (editor).
async function rowsOf(rp, parents, opts = {}) {
  const status = opts.status || 'publish';
  const args = { post_type: 'product_variation', post_status: status, posts_per_page: MAX_VARIATIONS, orderby: 'menu_order ID', order: 'ASC' };
  if (opts.ids) args.post__in = opts.ids.slice(0, MAX_VARIATIONS);
  else args.post_parent__in = parents.map(idOf);
  const r = await rp.queryPosts(args, { metaKeys: [...VAR_META, ...attrKeys(parents)], content: false });
  const rows = r.posts || [];
  // A map from an earlier read of the same rows saves the REST call.
  if (opts.known) for (const v of rows) if (!(Number(v.parent) > 0) && opts.known.has(idOf(v))) v.parent = opts.known.get(idOf(v));
  // The parent comes with the row when the core returns it; else one REST call maps them.
  if (rows.length && rows.some((v) => !(Number(v.parent) > 0))) {
    const q = 'include=' + rows.map(idOf).join(',');
    const map = await parentMap(rp, q, Array.isArray(status) ? status.join(',') : status);
    for (const v of rows) v.parent = map.get(idOf(v)) || 0;
  }
  return rows;
}

// One variation as a purchasable (products.shape plus the parent's name, choices, tax class and photo).
function shapeVariation(row, parent, decimals) {
  const base = products.shape(row, decimals);
  const m = metaOf(row);
  const pm = metaOf(parent);
  const attrs = attributes.forVariations(attributes.parse(pm._product_attributes));
  base.choices = attrs.map((a) => {
    const value = String(m['attribute_' + a.key] || '');
    return { key: a.key, name: a.name, value, label: attributes.display(a, value) };
  });
  const parentTitle = String(parent.title || '');
  // "Cream - Size: 50g": this title is also the order item name, so admin screens and emails show the option.
  const labels = base.choices.map((c) => c.name + ': ' + (c.label || 'any'));
  base.parent_id = idOf(parent);
  base.base_title = parentTitle;
  base.title = parentTitle + (labels.length ? ' - ' + labels.join(', ') : '');
  base.url = String(parent.url || '');
  base.sold_individually = pm._sold_individually === 'yes';
  base.taxable = (pm._tax_status || 'taxable') === 'taxable';
  base.tax_status = ['taxable', 'shipping', 'none'].includes(pm._tax_status) ? pm._tax_status : 'taxable';
  const tc = m._tax_class === undefined || m._tax_class === null ? 'parent' : String(m._tax_class);
  base.tax_class = tc === 'parent' ? String(pm._tax_class || '') : tc;
  base.own_image_id = String(m._thumbnail_id || '');
  base.image_id = base.own_image_id || String(pm._thumbnail_id || '');
  base.description = String(m._variation_description || '').slice(0, 2000);
  // "Any" choices are not sold yet: the order would not record what the shopper picked (owner can set values).
  base.any = base.choices.some((c) => !c.value);
  // As WooCommerce: an option that doesn't count its own stock uses the parent's when the parent counts it.
  if (!base.manage_stock && pm._manage_stock === 'yes') {
    const stock = Math.floor(Number(pm._stock) || 0);
    const backorders = !!pm._backorders && pm._backorders !== 'no';
    Object.assign(base, { manage_stock: true, capped: !backorders, stock, stock_id: idOf(parent), in_stock: m._stock_status !== 'outofstock' && (backorders || stock > 0) });
  }
  return base;
}

// products.load's slow path. rows: product rows already read (META + PARENT_META). missing: variation ids asked
// for (ids mode), or null to list everything (variable products replaced by their variations, in order).
// o.parents (a Map) is filled with summary data of the variable parents met; o.expand: see below.
async function expand(rp, decimals, rows, missing, o = {}) {
  const byId = new Map(rows.map((p) => [idOf(p), p]));
  let vrows = [];
  let parents = rows;
  // o.stock: stock changes after payment also reach disabled options and unpublished parents.
  const vstatus = o.stock ? ['publish', 'private'] : 'publish';
  if (missing) {
    vrows = missing.length ? await rowsOf(rp, [], { ids: missing, status: vstatus }) : [];
    const extra = [...new Set(vrows.map((v) => Number(v.parent)).filter((pid) => pid > 0 && !byId.has(pid)))];
    if (extra.length) {
      const r = await rp.queryPosts({ post_type: 'product', post_status: o.stock ? ['publish', 'private', 'draft', 'pending'] : 'publish', post__in: extra, posts_per_page: extra.length }, { metaKeys: [...products.META, ...products.PARENT_META], content: false });
      for (const p of r.posts || []) byId.set(idOf(p), p);
      parents = [...byId.values()];
    }
    // Attribute meta needs the parents' attribute names: read the found variations again with those keys.
    const known = new Map(vrows.map((v) => [idOf(v), Number(v.parent)]));
    if (vrows.length && attrKeys(parents).length) vrows = await rowsOf(rp, parents, { ids: vrows.map(idOf), status: vstatus, known });
  }
  const candidates = parents.filter(maybeVariable).map(idOf);
  const variable = await variableIds(rp, candidates);
  // List mode, or o.expand (ids mode: a variable product asked by its own id brings all its variations).
  const asked = rows.filter((p) => variable.has(idOf(p)));
  if ((!missing || o.expand) && asked.length) {
    const seen = new Set(vrows.map(idOf));
    for (const v of await rowsOf(rp, asked)) if (!seen.has(idOf(v))) vrows.push(v);
  }
  const kids = new Map();
  for (const v of vrows) {
    const pid = Number(v.parent);
    if (!variable.has(pid) || !byId.has(pid)) continue;
    // Attributes RP Shop can't read in full: its options are not sold (never a partial match).
    if (!o.stock && !attributes.complete(attributes.parse(metaOf(byId.get(pid))._product_attributes))) continue;
    if (!kids.has(pid)) kids.set(pid, []);
    kids.get(pid).push(shapeVariation(v, byId.get(pid), decimals));
  }
  if (o.parents) for (const pid of variable) if (byId.has(pid)) o.parents.set(pid, summary(byId.get(pid), decimals));
  const out = [];
  // Asked-for products keep the query order; variations follow their parent (list mode) or come after (ids mode).
  for (const p of rows) {
    const pid = idOf(p);
    if (!variable.has(pid)) out.push(products.shape(p, decimals));
    else if (!missing) out.push(...(kids.get(pid) || []));
  }
  if (missing) for (const list of kids.values()) out.push(...list);
  return o.stock ? out : out.filter((p) => p.price > 0 && !p.any);
}

// Card / list data of a variable parent from its own meta (kept by sync()): lowest and highest price, stock.
function summary(parent, decimals) {
  const m = metaOf(parent);
  const cents = (v) => (v === undefined || v === null || String(v).trim() === '' ? null : toCents(v, decimals));
  const min = cents(m._min_variation_price) !== null ? cents(m._min_variation_price) : cents(m._price) || 0;
  const max = cents(m._max_variation_price) !== null ? cents(m._max_variation_price) : null;
  return { id: idOf(parent), min, max, varies: max === null || max !== min, in_stock: m._stock_status !== 'outofstock' };
}

// The variation a shopper's choices point to. chosen: {attrKey: value}. A variation's '' value matches anything;
// exact matches win over "any" ones. null when not every attribute is chosen or nothing matches.
function resolve(list, chosen) {
  if (!list.length) return null;
  const keys = list[0].choices.map((c) => c.key);
  const want = {};
  for (const k of keys) {
    const v = String((chosen && chosen[k]) || '').trim();
    if (!v) return null;
    want[k] = v.toLowerCase();
  }
  let best = null;
  let bestScore = -1;
  for (const v of list) {
    let score = 0;
    let fits = true;
    for (const c of v.choices) {
      if (!c.value) continue;
      if (c.value.toLowerCase() !== want[c.key]) { fits = false; break; }
      score++;
    }
    if (fits && score > bestScore) { best = v; bestScore = score; }
  }
  return best;
}

// Choices from request fields attribute_<key> (WooCommerce's names), bounded.
function chosenFrom(input, list) {
  const out = {};
  const keys = list.length ? list[0].choices.map((c) => c.key) : [];
  for (const k of keys) out[k] = String((input || {})['attribute_' + k] || '').slice(0, attributes.VALUE_LEN);
  return out;
}

// A purchasable for "add this product": the id itself (simple product or variation id), or, for a variable
// parent, variation_id (one of its own) or the attribute_* choices. null when nothing fits.
function pick(list, id, input) {
  const direct = list.find((p) => p.id === id);
  if (direct) return direct;
  const kids = list.filter((p) => p.parent_id === id);
  if (!kids.length) return null;
  const vid = Number((input || {}).variation_id) || 0;
  return kids.find((p) => p.id === vid) || resolve(kids, chosenFrom(input, kids));
}

// Product page data for one variable parent: attributes with options, variations (for the browser), defaults.
// One parent query + the variation lookups; images are loaded by the caller (media ids in image_id).
async function forParent(rp, decimals, parentId) {
  const r = await rp.queryPosts({ post_type: 'product', post_status: 'publish', post__in: [parentId], posts_per_page: 1 }, { metaKeys: [...products.META, ...products.PARENT_META], content: false });
  const parent = (r.posts || [])[0];
  if (!parent || !maybeVariable(parent) || !(await variableIds(rp, [parentId])).has(parentId)) return null;
  const pm = metaOf(parent);
  const attrs = attributes.forVariations(attributes.parse(pm._product_attributes));
  if (!attrs.length) return null;
  const list = (await rowsOf(rp, [parent])).filter((v) => Number(v.parent) === parentId).map((v) => shapeVariation(v, parent, decimals)).filter((v) => v.price > 0 && !v.any);
  const defaults = readDefaults(pm._default_attributes);
  return { parent, attrs, list, defaults };
}

// _default_attributes: PHP-serialized map key -> value ('' or missing: no default).
function readDefaults(raw) {
  const { unserialize } = require('./php.js');
  let o = raw;
  if (typeof o === 'string') o = o.trim() ? unserialize(o.trim()) : null;
  const out = {};
  if (o && typeof o === 'object') for (const k of Object.keys(o).slice(0, 20)) if (typeof o[k] === 'string' && o[k]) out[String(k).toLowerCase()] = o[k].slice(0, attributes.VALUE_LEN);
  return out;
}

// Parent meta from its variations, as WooCommerce keeps it: _price = lowest price of the enabled variations in
// stock (else of all enabled ones), _min/_max_variation_price, _stock_status in stock when one variation is.
// Called after the editor saves and after stock changes. Writes only changed keys.
async function sync(rp, decimals, parentId) {
  const r = await rp.queryPosts({ post_type: 'product', post_status: 'any', post__in: [parentId], posts_per_page: 1 }, { metaKeys: [...products.META, ...products.PARENT_META, '_min_variation_price', '_max_variation_price'], content: false });
  const parent = (r.posts || [])[0];
  if (!parent) return;
  // Options RP Shop can't read in full: leave the parent's WooCommerce data as it is.
  const parsed = attributes.parse(metaOf(parent)._product_attributes);
  if (!attributes.complete(parsed)) return;
  const sellable = attributes.forVariations(parsed).length > 0;
  const list = sellable ? (await rowsOf(rp, [parent])).filter((v) => Number(v.parent) === parentId).map((v) => shapeVariation(v, parent, decimals)).filter((v) => v.price > 0 && !v.any) : [];
  const live = list.filter((v) => v.in_stock);
  const prices = (live.length ? live : list).map((v) => v.price);
  const d = (c) => centsToDecimal(c, decimals);
  const want = prices.length
    ? { _price: d(Math.min(...prices)), _min_variation_price: d(Math.min(...prices)), _max_variation_price: d(Math.max(...prices)), _stock_status: live.length ? 'instock' : 'outofstock', _regular_price: '', _sale_price: '' }
    : { _price: '', _min_variation_price: '', _max_variation_price: '', _stock_status: 'outofstock', _regular_price: '', _sale_price: '' };
  const m = metaOf(parent);
  for (const [k, v] of Object.entries(want)) {
    if (String(m[k] === undefined || m[k] === null ? '' : m[k]) === v) continue;
    await rp.updatePostMeta(parentId, k, v);
  }
}

module.exports = { maybeVariable, variableIds, rowsOf, shapeVariation, expand, summary, resolve, chosenFrom, pick, forParent, readDefaults, sync, parentMap, MAX_VARIATIONS };
