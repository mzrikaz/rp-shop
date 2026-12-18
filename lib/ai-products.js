// AI tools (site agents and MCP clients) for products: read a product's options, create a product as a DRAFT
// (simple, or with options in WooCommerce's format), publish or unpublish one, delete one for good.
// Risks: read / draft (drafts are invisible to visitors; their options can't be bought: variations.expand only
// sells options of published parents) run at once; status and delete are 'ask' (owner approves).
// Every input is checked again here before anything is written; replies are short; server errors are logged,
// the agent gets a fixed text. Data formats: lib/attributes.js, lib/variations.js.
const settings = require('./settings.js');
const attributes = require('./attributes.js');
const variations = require('./variations.js');
const box = require('./admin/options-box.js');
const { setType, skuTaken } = require('./admin/options-save.js');
const { parseMoney, centsToDecimal, phpSerialize, field, missingTable } = require('./util.js');

const MAX_OPTION_NAMES = 3;
const MAX_VALUES = 30;
const PER_CALL = 25; // options per create call, as the editor's PER_SAVE (keeps one call inside time limits)
const CREATES_PER_HOUR = 20;
const str = (v) => (v === undefined || v === null ? '' : String(v));
const fail = (error) => ({ ok: false, error });
const idOk = (v) => Number.isInteger(v) && v > 0 && v < 1e10;
// Plain text only: titles are printed as HTML by product templates (post.title|safe).
const plain = (v, max) => field(String(v === undefined || v === null ? '' : v).replace(/<[^>]*>/g, '').replace(/[<>]/g, ''), max);
const value = (v) => plain(v, 60).replace(/\|/g, ' ').replace(/\s+/g, ' ').trim();

async function oops(rp, what, detail) {
  await rp.log('AI product tool, ' + what + ': ' + String(detail || '').slice(0, 300), 'error');
}

// The product row (any status but trash) or null. One query.
async function productRow(rp, id) {
  if (!idOk(id)) return null;
  const r = await rp.queryPosts({ post_type: 'product', post_status: ['publish', 'draft', 'pending', 'private', 'future'], post__in: [id], posts_per_page: 1 }, { metaKeys: ['_sku'], content: false });
  return (r.posts || [])[0] || null;
}

// Money from the agent ('8.99' or 8.99): cents > 0, null when absent, or an error text.
function money(v, s, what) {
  if (v === undefined || v === null || v === '') return null;
  const c = parseMoney(String(v), s.decimals);
  return Number.isNaN(c) || c === null || c <= 0 ? what + ' must be an amount above 0, like 8.99.' : c;
}

function stockOf(v, label) {
  if (v === undefined || v === null) return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= 1000000 ? n : { error: label + ': stock must be a whole number from 0 to 1000000.' };
}

// Price and stock meta of a product or option from checked values (cents, stock integer or null).
function priceMeta(s, p) {
  const d = (c) => (c === null ? '' : centsToDecimal(c, s.decimals));
  const out = { _regular_price: d(p.regular), _sale_price: d(p.sale), _price: d(p.sale !== null ? p.sale : p.regular), _manage_stock: p.stock === null ? 'no' : 'yes', _stock_status: p.stock === null || p.stock > 0 ? 'instock' : 'outofstock' };
  if (p.stock !== null) out._stock = String(p.stock);
  return out;
}

async function writeMeta(rp, id, meta) {
  for (const [k, v] of Object.entries(meta)) {
    const r = await rp.updatePostMeta(id, k, v);
    if (r && r.error) throw new Error(k + ': ' + String(r.error).slice(0, 150));
  }
}

// One price group: own fields, each missing one taken from `base`. -> {regular, sale, stock} or {error}.
function prices(s, o, label, base) {
  const own = (k) => o[k] !== undefined && o[k] !== null && o[k] !== '';
  const regular = own('price') ? money(o.price, s, label + ' price') : base ? base.regular : null;
  if (typeof regular === 'string') return { error: regular };
  // sale_price given as null in option_prices: no sale for that option, whatever the product's.
  const sale = own('sale_price') ? money(o.sale_price, s, label + ' sale_price') : base && o.sale_price === null ? null : base ? base.sale : null;
  if (typeof sale === 'string') return { error: sale };
  if (sale !== null && (regular === null || sale >= regular)) return { error: label + ': sale_price must be lower than price.' };
  const stock = own('stock') ? stockOf(o.stock, label) : base ? base.stock : null;
  if (stock && stock.error) return stock;
  return { regular, sale, stock };
}

async function readOptions(rp, args) {
  const id = Number(args.product_id);
  const row = await productRow(rp, id);
  if (!row) return fail('No product #' + id + '.');
  const s = await settings.load(rp);
  const d = await box.load(rp, id, s.decimals);
  return {
    ok: true,
    id,
    title: plain(row.title, 150),
    status: str(row.status || row.post_status),
    has_options: d.variable,
    option_names: attributes.forVariations(d.attrs).map((a) => ({ name: plain(a.name, 60), values: a.values.map(value) })),
    options: d.rows.map(({ row: v, p }) => ({
      id: p.id,
      choice: p.choices.map((c) => plain(c.name, 200) + ': ' + (plain(c.label, 200) || 'not set')).join(', '),
      enabled: str(v.status || v.post_status || 'publish') === 'publish',
      price: p.price > 0 ? settings.formatPrice(s, p.price) : '',
      regular_price: p.on_sale ? settings.formatPrice(s, p.regular) : '',
      stock: p.manage_stock ? p.stock : null,
      in_stock: p.in_stock,
      sku: plain(p.sku, 100),
    })),
  };
}

// Checks everything; returns the plan or {error}. Nothing is written here.
async function plan(rp, a, s) {
  const title = plain(a.title, 150);
  if (!title) return { error: 'title is required (plain text).' };
  const sku = plain(a.sku, 100);
  const skus = new Set(sku ? [sku.toLowerCase()] : []);
  if (sku && (await skuTaken(rp, sku, 0))) return { error: 'SKU "' + sku + '" is already used.' };
  const imageId = a.image_id === undefined || a.image_id === null ? 0 : Number(a.image_id);
  if (imageId && !idOk(imageId)) return { error: 'image_id must be a media id.' };
  if (imageId) {
    const m = await rp.api('GET', '/wp/v2/media?include=' + imageId + '&media_type=image&_fields=id').catch(() => null);
    if (!Array.isArray(m) || !m.length) return { error: 'image_id ' + imageId + ' is not an image in the media library.' };
  }
  const names = Array.isArray(a.options) ? a.options : [];
  if (names.length > MAX_OPTION_NAMES) return { error: 'At most ' + MAX_OPTION_NAMES + ' option names.' };
  const attrs = [];
  for (const o of names) {
    const name = plain(o && o.name, 60);
    const key = attributes.slugOf(name);
    if (!name || !key || !attributes.SLUG_RE.test(key)) return { error: 'Each option needs a name with letters or digits (A to Z, 0 to 9).' };
    if (attrs.some((x) => x.key === key)) return { error: 'Option name "' + name + '" is used twice.' };
    const values = [];
    for (const v of (Array.isArray(o.values) ? o.values : []).slice(0, MAX_VALUES + 1).map(value).filter(Boolean)) {
      if (!values.some((x) => x.toLowerCase() === v.toLowerCase())) values.push(v);
    }
    if (!values.length || values.length > MAX_VALUES) return { error: 'Option "' + name + '" needs 1 to ' + MAX_VALUES + ' values.' };
    attrs.push({ key, name, values });
  }
  let combos = [[]];
  for (const at of attrs) combos = combos.flatMap((c) => at.values.map((v) => [...c, v])).slice(0, PER_CALL + 1);
  if (attrs.length && combos.length > PER_CALL) return { error: 'At most ' + PER_CALL + ' options per call. Create fewer values, then add the rest in the product editor ("Create every missing combination").' };
  const keyOf = (vals) => vals.map((x) => x.toLowerCase()).join('|');
  const base = prices(s, a, 'Product', null);
  if (base.error) return base;
  const rows = new Map();
  for (const o of Array.isArray(a.option_prices) ? a.option_prices : []) {
    const vals = (Array.isArray(o && o.values) ? o.values : []).map(value);
    const key = keyOf(vals);
    if (!attrs.length || vals.length !== attrs.length || !combos.some((c) => keyOf(c) === key)) return { error: 'option_prices: [' + vals.join(', ') + '] is not one of the options.' };
    if (rows.has(key)) return { error: 'option_prices: [' + vals.join(', ') + '] is given twice.' };
    const p = prices(s, o, 'Option ' + vals.join('/'), base);
    if (p.error) return p;
    p.sku = plain(o.sku, 100);
    if (p.sku) {
      if (skus.has(p.sku.toLowerCase()) || (await skuTaken(rp, p.sku, 0))) return { error: 'SKU "' + p.sku + '" is already used.' };
      skus.add(p.sku.toLowerCase());
    }
    rows.set(key, p);
  }
  if (!attrs.length && base.regular === null) return { error: 'A product without options needs a price.' };
  const opts = combos.map((c) => ({ combo: c, p: rows.get(keyOf(c)) || Object.assign({}, base, { sku: '' }) }));
  if (attrs.length && !opts.some((o) => o.p.regular !== null)) return { error: 'No option has a price: give price (for all) or option_prices.' };
  const defaults = Array.isArray(a.default_choice) ? a.default_choice.map(value) : [];
  if (defaults.length && (defaults.length !== attrs.length || defaults.some((v, i) => !attrs[i].values.some((x) => x.toLowerCase() === v.toLowerCase())))) return { error: 'default_choice must give one existing value per option name, in order.' };
  const desc = String(a.description || '').slice(0, 5000).split(/\n{2,}/).map((p) => p.trim()).filter(Boolean).map((p) => '<p>' + rp.esc(p).replace(/\n/g, '<br>') + '</p>').join('\n');
  return { title, sku, imageId, attrs, base, opts: attrs.length ? opts : [], defaults, desc };
}

async function createProduct(rp, args) {
  const s = await settings.load(rp);
  const pl = await plan(rp, args, s);
  if (pl.error) return fail(pl.error);
  // Counted only for valid calls, so an agent correcting its input isn't locked out.
  const rl = await rp.rateLimit('rp-shop-ai-create', CREATES_PER_HOUR, 3600);
  if (rl && rl.allowed === false) return fail('Too many products created in the last hour. Try again later.');

  const created = await rp.api('POST', '/wp/v2/product', Object.assign({ title: pl.title, status: 'draft', content: pl.desc }, pl.imageId ? { featured_media: pl.imageId } : {})).catch((e) => ({ code: String((e && e.message) || e) }));
  const id = Number((created && created.id) || 0);
  if (!id) { await oops(rp, 'create', (created && (created.message || created.code)) || 'no id'); return fail('The product could not be created. See Tools › Logs.'); }
  const editUrl = rp.adminUrl('post?post=' + id + '&action=edit');
  const made = [];
  try {
    const meta = Object.assign({ total_sales: '0', _tax_status: 'taxable', _sku: pl.sku, _sold_individually: 'no', _backorders: 'no' }, pl.attrs.length ? { _stock_status: 'instock' } : priceMeta(s, pl.base));
    // The photo is set by featured_media above: _thumbnail_id belongs to the core (plugins can't write it).
    await writeMeta(rp, id, meta);
    if (!pl.attrs.length) {
      if (!(await setType(rp, id, 'simple'))) throw new Error('product type not set');
    } else {
      const map = {};
      pl.attrs.forEach((at, i) => { map[at.key] = attributes.entry({ name: at.name, values: at.values, variation: true, visible: true, position: i }); });
      await writeMeta(rp, id, { _product_attributes: attributes.serialize(map) });
      if (pl.defaults.length) {
        const dm = {};
        pl.attrs.forEach((at, i) => { dm[at.key] = at.values.find((x) => x.toLowerCase() === pl.defaults[i].toLowerCase()); });
        await writeMeta(rp, id, { _default_attributes: phpSerialize(dm) });
      }
      if (!(await setType(rp, id, 'variable'))) throw new Error('product type not set');
      for (const [n, { combo, p }] of pl.opts.entries()) {
        const vtitle = pl.title + ' - ' + combo.map((v, i) => pl.attrs[i].name + ': ' + v).join(', ');
        const r = await rp.api('POST', '/wp/v2/product_variation', { parent: id, status: 'publish', title: vtitle, menu_order: n + 1 }).catch((e) => ({ code: String((e && e.message) || e) }));
        const vid = Number((r && r.id) || 0);
        if (!vid) throw new Error('option "' + combo.join(', ') + '" not created: ' + String((r && (r.message || r.code)) || 'no id'));
        if (r.parent !== undefined && Number(r.parent) !== id) throw new Error('option #' + vid + ' not linked to the product (parent ' + r.parent + ')');
        const vm = Object.assign({ _sku: p.sku, _backorders: 'no' }, priceMeta(s, p));
        pl.attrs.forEach((at, i) => { vm['attribute_' + at.key] = combo[i]; });
        await writeMeta(rp, vid, vm);
        made.push({ id: vid, choice: combo.join(', '), price: p.regular === null ? 'no price (not sold)' : settings.formatPrice(s, p.sale !== null ? p.sale : p.regular), stock: p.stock });
      }
      await variations.sync(rp, s.decimals, id);
    }
  } catch (e) {
    await oops(rp, 'product #' + id, (e && e.message) || e);
    return { ok: false, id, edit_url: editUrl, error: 'Draft #' + id + ' was created but not completely (details in Tools › Logs). Fix it in the editor or delete it.', options: made };
  }
  return { ok: true, id, status: 'draft', edit_url: editUrl, options: made };
}

async function setStatus(rp, args) {
  const id = Number(args.product_id);
  const status = str(args.status);
  if (!['publish', 'draft', 'private'].includes(status)) return fail('status must be publish, draft or private.');
  const row = await productRow(rp, id);
  if (!row) return fail('No product #' + id + '.');
  const r = await rp.api('POST', '/wp/v2/product/' + id, { status }).catch((e) => ({ code: String((e && e.message) || e) }));
  if (!r || r.code) { await oops(rp, 'status #' + id, r && (r.message || r.code)); return fail('The status was not changed. See Tools › Logs.'); }
  return { ok: true, id, status: str(r.status || status), url: str(r.link || '') };
}

// This product's options, enabled and disabled: the shop's own lookup (rowsOf) plus REST ?parent=, both
// filtered by parent. null when neither could be read.
const ALL_STATUSES = ['publish', 'private', 'draft', 'pending', 'future', 'trash'];
async function optionIds(rp, id) {
  const ids = new Set();
  let read = false;
  let full = false;
  try {
    const r = await rp.queryPosts({ post_type: 'product_variation', post_status: ALL_STATUSES, post_parent__in: [id], posts_per_page: variations.MAX_VARIATIONS }, { content: false });
    const rows = r && Array.isArray(r.posts) ? r.posts : null;
    if (!rows) throw new Error('no rows');
    // Counted as read only when every row says its parent (else the REST list below must answer).
    if (!rows.some((v) => !(Number(v.parent) > 0))) read = true;
    for (const v of rows) if (Number(v.parent) === id) ids.add(Number(v.id));
    // Counted after the parent filter (if the core ignored post_parent__in, other products' options fill the page).
    if (ids.size >= variations.MAX_VARIATIONS) full = true;
  } catch (e) { /* the REST list below may still answer */ }
  const kids = await rp.api('GET', '/wp/v2/product_variation?parent=' + id + '&status=' + ALL_STATUSES.filter((x) => x !== 'trash').join(',') + '&per_page=' + variations.MAX_VARIATIONS + '&_fields=id,parent').catch(() => null);
  if (Array.isArray(kids)) {
    read = true;
    for (const v of kids) if (Number(v.parent) === id && Number(v.id) > 0) ids.add(Number(v.id));
    if (ids.size >= variations.MAX_VARIATIONS) full = true;
  }
  if (full) return { error: 'This product has too many options to delete here. Delete it in the product editor.' };
  return read ? [...ids] : null;
}

// Permanent delete of a product and its options. Refused when any order line holds the product (order history).
async function deleteProduct(rp, args) {
  const id = Number(args.product_id);
  const row = await productRow(rp, id);
  if (!row) return fail('No product #' + id + '.');
  if (!plain(row.title, 150)) return fail('This product has no title. Delete it in the product editor.');
  if (plain(args.confirm_title, 150).toLowerCase() !== plain(row.title, 150).toLowerCase()) return fail('confirm_title does not match the product title.');
  const store = require('./store-tables.js');
  let st;
  try { st = await store.open(rp); } catch (e) { await oops(rp, 'order check #' + id, (e && e.message) || e); return fail('Orders could not be checked, so nothing was deleted.'); }
  // Order history can't be checked while the order tables are incomplete or in conflict.
  if (!st.ready) return fail('Orders could not be checked, so nothing was deleted. ' + store.brokenText(st));
  const used = await st.select('itemmeta', { meta_key: '_product_id', meta_value: String(id) }, { limit: 1 });
  if (used && used.error && !missingTable(used)) { await oops(rp, 'order check #' + id, used.error); return fail('Orders could not be checked, so nothing was deleted.'); }
  if (((used && used.rows) || []).length) return fail('Product #' + id + ' is in orders, so it is not deleted (order history). Set it to draft instead.');
  const ids = await optionIds(rp, id);
  if (!ids) return fail('Its options could not be listed, so nothing was deleted. Try again.');
  if (ids.error) return fail(ids.error);
  let removed = 0;
  for (const vid of ids) {
    const r = await rp.api('DELETE', '/wp/v2/product_variation/' + vid + '?force=true').catch((e) => ({ code: String((e && e.message) || e) }));
    if (r && !r.code) removed++; else await oops(rp, 'delete option #' + vid, (r && (r.message || r.code)) || 'no reply');
  }
  if (removed < ids.length) return fail(removed + ' of ' + ids.length + ' options were deleted; the product was kept. Try again.');
  // None may be left (an option the lists missed would be orphaned).
  const left = await optionIds(rp, id);
  if (!Array.isArray(left) || left.length) return fail('Some options are still there, so the product was kept. Try again or use the product editor.');
  const r = await rp.api('DELETE', '/wp/v2/product/' + id + '?force=true').catch((e) => ({ code: String((e && e.message) || e) }));
  if (!r || r.code) { await oops(rp, 'delete #' + id, r && (r.message || r.code)); return fail('Its ' + removed + ' options were deleted but the product was not. See Tools › Logs.'); }
  return { ok: true, deleted: id, options_deleted: removed };
}

const money$ = { type: ['string', 'number'], description: 'Amount above 0 like 8.99, in the store currency' };
const stock$ = { type: 'integer', minimum: 0, maximum: 1000000, description: 'Stock count; omit to not count stock' };
const val$ = { type: 'string', maxLength: 60 };

function register(rp) {
  const guard = (name, fn) => async (args) => {
    try { return await fn(rp, args && typeof args === 'object' ? args : {}); } catch (e) {
      await oops(rp, name, (e && e.message) || e);
      return fail('The tool failed. See Tools › Logs.');
    }
  };
  rp.registerAiTool('product_options', {
    description: 'A product\'s options (sizes etc.): option names and values, and each option\'s id, price, stock and on/off. Any product status.',
    risk: 'read',
    ability: 'content',
    inputSchema: { type: 'object', properties: { product_id: { type: 'integer', minimum: 1 } }, required: ['product_id'], additionalProperties: false },
  }, guard('product_options', readOptions));
  rp.registerAiTool('create_product', {
    description: 'Create a product as a DRAFT (not visible to visitors; publish with set_product_status). Without options: give price. With options: give options [{name, values}] (at most ' + PER_CALL + ' combinations); every combination becomes an option with price/sale_price/stock, each field overridable per option in option_prices (sale_price null there: no sale). Plain text only. Returns the new id, editor link and options.',
    risk: 'draft',
    ability: 'content',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', minLength: 1, maxLength: 150 },
        description: { type: 'string', maxLength: 5000, description: 'Plain text; blank lines start new paragraphs' },
        image_id: { type: 'integer', minimum: 1, description: 'Media library id of the main photo' },
        sku: { type: 'string', maxLength: 100 },
        price: money$,
        sale_price: money$,
        stock: stock$,
        options: { type: 'array', maxItems: MAX_OPTION_NAMES, items: { type: 'object', properties: { name: { type: 'string', maxLength: 60 }, values: { type: 'array', minItems: 1, maxItems: MAX_VALUES, items: val$ } }, required: ['name', 'values'], additionalProperties: false } },
        option_prices: { type: 'array', maxItems: PER_CALL, items: { type: 'object', properties: { values: { type: 'array', maxItems: MAX_OPTION_NAMES, items: val$, description: 'One value per option name, in order' }, price: money$, sale_price: { type: ['string', 'number', 'null'], description: 'Amount, or null for no sale on this option' }, stock: stock$, sku: { type: 'string', maxLength: 100 } }, required: ['values'], additionalProperties: false } },
        default_choice: { type: 'array', maxItems: MAX_OPTION_NAMES, items: val$, description: 'Values selected when the page opens, one per option name' },
      },
      required: ['title'],
      additionalProperties: false,
    },
  }, guard('create_product', createProduct));
  rp.registerAiTool('set_product_status', {
    description: 'Publish a product, or set it back to draft or private. Waits for the owner\'s approval.',
    risk: 'ask',
    ability: 'content',
    inputSchema: { type: 'object', properties: { product_id: { type: 'integer', minimum: 1 }, status: { type: 'string', enum: ['publish', 'draft', 'private'] } }, required: ['product_id', 'status'], additionalProperties: false },
  }, guard('set_product_status', setStatus));
  rp.registerAiTool('delete_product', {
    description: 'Delete a product and its options permanently (no trash). Refused when the product is in any order. confirm_title must equal the product title. Waits for the owner\'s approval.',
    risk: 'ask',
    ability: 'content',
    inputSchema: { type: 'object', properties: { product_id: { type: 'integer', minimum: 1 }, confirm_title: { type: 'string', minLength: 1, maxLength: 150 } }, required: ['product_id', 'confirm_title'], additionalProperties: false },
  }, guard('delete_product', deleteProduct));
}

module.exports = { register };
