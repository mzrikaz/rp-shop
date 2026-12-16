// Product editor › "Product options" (variable products, WooCommerce's format; see lib/variations.js).
// Drawn box, saved by lib/admin/options-save.js in save_post_product (after the Product data box). Works without
// JavaScript: "After saving" (a select, not submit buttons, so the editor's own Save sends it) generates or adds
// options; every option is a <details> block with its own fields named rps_v_<id>_<field>.
const settings = require('../settings.js');
const attributes = require('../attributes.js');
const variations = require('../variations.js');
const products = require('../products.js');

const NONCE = 'rp-shop-options';
const CAP = 'edit_products';
const STOCK_STATUS = [['instock', 'In stock'], ['outofstock', 'Out of stock'], ['onbackorder', 'On backorder']];
const str = (v) => (v === undefined || v === null ? '' : Array.isArray(v) ? String(v[0] === undefined ? '' : v[0]) : String(v));

// The parent row (meta read the same way the shop reads it) and all its options, enabled and disabled.
async function load(rp, id, decimals) {
  if (!id) return { parent: null, attrs: [], rows: [], variable: false, defaults: {} };
  const r = await rp.queryPosts({ post_type: 'product', post_status: 'any', post__in: [id], posts_per_page: 1 }, { metaKeys: [...products.META, ...products.PARENT_META], content: false });
  const parent = (r.posts || [])[0] || null;
  if (!parent) return { parent: null, attrs: [], rows: [], variable: false, defaults: {} };
  const attrs = attributes.parse((parent.meta || {})._product_attributes);
  const [variable, rows] = await Promise.all([
    variations.variableIds(rp, [id]).then((s) => s.has(id)),
    attributes.forVariations(attrs).length ? variations.rowsOf(rp, [parent], { status: ['publish', 'private'] }) : Promise.resolve([]),
  ]);
  const list = rows.filter((v) => Number(v.parent) === id).map((v) => ({ row: v, p: variations.shapeVariation(v, parent, decimals) }));
  return { parent, attrs, rows: list, variable, defaults: variations.readDefaults((parent.meta || {})._default_attributes) };
}

// The local attributes shown in the editor's rows (the first MAX_ATTRS by position); the rest are kept as stored.
const shown = (attrs) => attrs.filter((a) => !a.taxonomy).slice(0, attributes.MAX_ATTRS);
// A row as the form shows it: the save compares the posted row with this to know whether staff changed it.
const rowText = (a) => ({ name: a.name, values: a.values.join(' | '), variation: !!a.variation });

function attrRows(rp, attrs) {
  const local = shown(attrs);
  const out = [];
  for (let i = 0; i < attributes.MAX_ATTRS; i++) {
    const a = local[i] || { key: '', name: '', values: [], variation: true };
    const t = rowText(a);
    const n = i + 1;
    out.push('<tr><td><input type="hidden" name="rps_attr_key_' + i + '" value="' + rp.esc(a.key) + '"><label class="screen-reader-text" for="rps-attr-name-' + i + '">' + rp.esc('Option name ' + n) + '</label>'
      + '<input type="text" id="rps-attr-name-' + i + '" name="rps_attr_name_' + i + '" value="' + rp.esc(t.name) + '" maxlength="200" class="regular-text" placeholder="' + rp.esc(i ? '' : 'Size') + '"></td>'
      + '<td><label class="screen-reader-text" for="rps-attr-values-' + i + '">' + rp.esc('Values of option ' + n) + '</label>'
      + '<input type="text" id="rps-attr-values-' + i + '" name="rps_attr_values_' + i + '" value="' + rp.esc(t.values) + '" maxlength="21000" class="large-text" placeholder="' + rp.esc(i ? '' : '50g | 100g | 250g') + '"></td>'
      + '<td><label><input type="checkbox" name="rps_attr_var_' + i + '" value="1"' + (t.variation ? ' checked' : '') + '> ' + rp.esc('Used for options') + '<span class="screen-reader-text"> (' + rp.esc('row ' + n) + ')</span></label></td></tr>');
  }
  return out.join('');
}

function money(rp, name, label, value, s) {
  return '<p><label for="' + name + '">' + rp.esc(label) + '</label><br><input type="text" inputmode="decimal" maxlength="14" class="small-text" id="' + name + '" name="' + name + '" value="' + rp.esc(value) + '" placeholder="' + rp.esc(s.decimals ? '0.' + '0'.repeat(s.decimals) : '0') + '"></p>';
}

function optionBlock(rp, s, attrs, item, i) {
  const { row, p } = item;
  const m = row.meta || row;
  const id = p.id;
  const n = 'rps_v_' + id + '_';
  const enabled = String(row.status || row.post_status || 'publish') === 'publish';
  const manage = str(m._manage_stock) === 'yes';
  const label = p.choices.map((c) => c.label || 'Any ' + c.name.toLowerCase()).join(', ') || 'Option';
  const selects = attributes.forVariations(attrs).map((a) => {
    const cur = str(m['attribute_' + a.key]);
    const vals = a.taxonomy ? [...new Set([cur].filter(Boolean))] : a.values;
    // "Any" options are not sold (the order could not record the pick): shown so old data can be fixed.
    const opts = '<option value="">' + rp.esc('Not set (not sold)') + '</option>' + vals.map((v) => '<option value="' + rp.esc(v) + '"' + (v.toLowerCase() === cur.toLowerCase() ? ' selected' : '') + '>' + rp.esc(attributes.display(a, v)) + '</option>').join('');
    return '<p><label for="' + n + 'a_' + rp.esc(a.key) + '">' + rp.esc(a.name) + '</label><br><select id="' + n + 'a_' + rp.esc(a.key) + '" name="' + n + 'a_' + rp.esc(a.key) + '"' + (a.taxonomy ? ' disabled' : '') + '>' + opts + '</select></p>';
  }).join('');
  const status = STOCK_STATUS.map(([v, l]) => '<option value="' + v + '"' + ((str(m._stock_status) || 'instock') === v ? ' selected' : '') + '>' + rp.esc(l) + '</option>').join('');
  const summary = '#' + id + ' ' + label + (p.price > 0 ? ' · ' + settings.formatPrice(s, p.price) : ' · no price') + (enabled ? '' : ' · off') + (p.in_stock ? '' : ' · out of stock');
  return '<details class="rps-opt"><summary>' + rp.esc(summary) + '</summary><div class="rps-opt-grid">'
    + '<input type="hidden" name="rps_v_ids[]" value="' + id + '">'
    + selects
    + '<p><label><input type="checkbox" name="' + n + 'on" value="1"' + (enabled ? ' checked' : '') + '> ' + rp.esc('On sale in the shop') + '</label></p>'
    + '<p><label for="' + n + 'sku">' + rp.esc('SKU') + '</label><br><input type="text" maxlength="100" class="regular-text" id="' + n + 'sku" name="' + n + 'sku" value="' + rp.esc(str(m._sku)) + '"></p>'
    + money(rp, n + 'regular', 'Regular price (' + s.currency + ')', str(m._regular_price), s)
    + money(rp, n + 'sale', 'Sale price (' + s.currency + ')', str(m._sale_price), s)
    + '<p><label><input type="checkbox" name="' + n + 'manage" value="1"' + (manage ? ' checked' : '') + '> ' + rp.esc('Count stock') + '</label></p>'
    + '<p><label for="' + n + 'stock">' + rp.esc('Stock quantity') + '</label><br><input type="number" step="1" class="small-text" id="' + n + 'stock" name="' + n + 'stock" value="' + rp.esc(manage ? String(Math.trunc(Number(str(m._stock)) || 0)) : '') + '"></p>'
    + '<p><label for="' + n + 'status">' + rp.esc('Stock status (when not counting)') + '</label><br><select id="' + n + 'status" name="' + n + 'status">' + status + '</select></p>'
    + '<p><label for="' + n + 'image">' + rp.esc('Photo (media ID, optional)') + '</label><br><input type="number" min="1" class="small-text" id="' + n + 'image" name="' + n + 'image" value="' + rp.esc(p.own_image_id) + '" data-rps-option-image> <button type="button" class="button" data-rps-option-image-choose hidden aria-controls="' + n + 'image">' + rp.esc('Choose') + '</button></p>'
    + '<p><label for="' + n + 'order">' + rp.esc('Position') + '</label><br><input type="number" min="0" max="999" class="small-text" id="' + n + 'order" name="' + n + 'order" value="' + (i + 1) + '"></p>'
    + '<p><label class="rps-opt-delete"><input type="checkbox" name="' + n + 'delete" value="1"> ' + rp.esc('Delete this option') + '</label></p>'
    + '</div></details>';
}

async function render(rp, post) {
  const id = Number((post && (post.id || post.ID)) || 0);
  const s = await settings.load(rp);
  const d = await load(rp, id, s.decimals);
  const varAttrs = attributes.forVariations(d.attrs);
  const globals = d.attrs.filter((a) => a.taxonomy);
  const msgs = await require('./options-save.js').takeFlash(rp, id);
  const notice = msgs.length ? '<div class="notice notice-warning inline" role="alert"><p>' + msgs.map((x) => rp.esc(x)).join('<br>') + '</p></div>' : '';
  const head = notice + '<input type="hidden" name="rps_opt_box" value="1"><input type="hidden" name="rps_opt_nonce" value="' + rp.esc(await rp.createNonce(NONCE)) + '">'
    + '<p><label><input type="checkbox" name="rps_opt_variable" value="1"' + (d.variable ? ' checked' : '') + ' aria-describedby="rps-opt-variable-desc"> ' + rp.esc('This product has options (for example sizes)') + '</label></p>'
    + '<p class="description" id="rps-opt-variable-desc">' + rp.esc('When on, shoppers choose an option and each option has its own price and stock. The price and stock in Product data are then not used.') + '</p>';
  const attrsHtml = '<h3>' + rp.esc('Option names and values') + '</h3>'
    + '<p class="description">' + rp.esc('Separate values with |, for example: 50g | 100g | 250g. Up to ' + attributes.MAX_ATTRS + ' names and ' + attributes.MAX_VALUES + ' values each.') + '</p>'
    + '<table class="widefat striped rps-opt-attrs" role="presentation"><thead><tr><th scope="col">' + rp.esc('Name') + '</th><th scope="col">' + rp.esc('Values') + '</th><th scope="col">' + rp.esc('Use') + '</th></tr></thead><tbody>' + attrRows(rp, d.attrs) + '</tbody></table>'
    + (globals.length || d.attrs.filter((a) => !a.taxonomy).length > attributes.MAX_ATTRS ? '<p class="description">' + rp.esc('Kept as they are (not editable here): ' + [...globals, ...d.attrs.filter((a) => !a.taxonomy).slice(attributes.MAX_ATTRS)].map((a) => a.name).join(', ') + '.') + '</p>' : '')
    + (d.attrs.skipped ? '<p class="description">' + rp.esc('Some option names from WooCommerce could not be read. This product is not sold with options until they are fixed in the database.') + '</p>' : '');
  if (!id) return head + attrsHtml + '<p>' + rp.esc('Save the product once to add its options.') + '</p>';

  const actions = '<h3>' + rp.esc('After saving') + '</h3>'
    + '<p><label for="rps-opt-do">' + rp.esc('Also do this when you save') + '</label><br><select id="rps-opt-do" name="rps_opt_do">'
    + '<option value="">' + rp.esc('Nothing more') + '</option>'
    + '<option value="generate">' + rp.esc('Create every missing combination (up to ' + variations.MAX_VARIATIONS + ' options)') + '</option></select></p>';
  const all = '<h3>' + rp.esc('Set for all options') + '</h3><p class="description">' + rp.esc('Filled fields here replace that field in every option when you save. Leave empty to keep each option as it is.') + '</p><div class="rps-opt-grid">'
    + money(rp, 'rps_all_regular', 'Regular price (' + s.currency + ')', '', s)
    + money(rp, 'rps_all_sale', 'Sale price (' + s.currency + ')', '', s)
    + '<p><label for="rps_all_stock">' + rp.esc('Stock quantity (turns on counting)') + '</label><br><input type="number" step="1" class="small-text" id="rps_all_stock" name="rps_all_stock" value=""></p></div>';
  const defaults = varAttrs.length ? '<h3>' + rp.esc('Selected when the page opens') + '</h3><div class="rps-opt-grid">' + varAttrs.map((a) => {
    const vals = a.taxonomy ? [] : a.values;
    const cur = str(d.defaults[a.key]);
    return '<p><label for="rps-default-' + rp.esc(a.key) + '">' + rp.esc(a.name) + '</label><br><select id="rps-default-' + rp.esc(a.key) + '" name="rps_default_' + rp.esc(a.key) + '"' + (a.taxonomy ? ' disabled' : '') + '><option value="">' + rp.esc('Nothing selected') + '</option>'
      + vals.map((v) => '<option value="' + rp.esc(v) + '"' + (v.toLowerCase() === cur.toLowerCase() ? ' selected' : '') + '>' + rp.esc(v) + '</option>').join('') + '</select></p>';
  }).join('') + '</div>' : '';
  const list = '<h3>' + rp.esc('Options') + ' (' + d.rows.length + ')</h3>'
    + (d.rows.length ? d.rows.map((x, i) => optionBlock(rp, s, d.attrs, x, i)).join('') : '<p>' + rp.esc(varAttrs.length ? 'No options yet. Choose "Create every missing combination" above and save.' : 'Add an option name with its values, tick "Used for options" and save.') + '</p>');
  return head + attrsHtml + actions + all + defaults + list;
}

function register(rp) {
  rp.addMetaBox('rp-shop-product-options', { title: 'Product options', postTypes: ['product'], context: 'normal', capability: CAP, keys: ['_product_attributes', '_default_attributes', '_min_variation_price', '_max_variation_price'] }, (post) => render(rp, post));
  rp.addAction('save_post_product', async (postId) => {
    try {
      await require('./options-save.js').save(rp, postId);
    } catch (e) {
      await rp.log('product #' + postId + ' options not saved: ' + String((e && e.message) || e).slice(0, 300), 'error');
    }
  }, 15, 1);
}

module.exports = { register, load, shown, rowText, NONCE, CAP, STOCK_STATUS };
