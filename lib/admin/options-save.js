// Saves the "Product options" box (lib/admin/options-box.js) in WooCommerce's format: _product_attributes,
// _default_attributes, the product_type term (variable / simple), product_variation posts (REST, so the core
// keeps post rules) and their meta; then variations.sync() writes the parent's price range and stock status.
// Every value is checked before it is written; refused values keep the stored one and a message says why.
// Admin only (edit_products + edit_post + nonce). Writes only changed keys.
const settings = require('../settings.js');
const attributes = require('../attributes.js');
const variations = require('../variations.js');
const box = require('./options-box.js');
const f = require('./form.js');
const { parseMoney, centsToDecimal, phpSerialize, field } = require('../util.js');

const busy = new Set(); // product ids being saved: setting the type re-fires save_post_product
const str = (v) => (v === undefined || v === null ? '' : Array.isArray(v) ? String(v[0] === undefined ? '' : v[0]) : String(v));
const flashKey = (rp, id) => 'omsg:' + (((rp.context() || {}).user || {}).id || 0) + ':' + id;
const ID_RE = /^[1-9]\d{0,9}$/;
const SEP = '|'; // joins a combination's values into one key ('|' never occurs inside a value)
const PER_SAVE = 25; // new options per save (each is a few server calls; keeps one save well inside time limits)

// The product_type term by slug (WooCommerce's fixed names), created when missing. One or two calls.
async function typeTerm(rp, slug) {
  const r = await rp.api('GET', '/wp/v2/product_type?slug=' + slug + '&_fields=id,slug');
  const hit = Array.isArray(r) ? r.find((t) => t && t.slug === slug) : null;
  if (hit) return Number(hit.id);
  const c = await rp.api('POST', '/wp/v2/product_type', { name: slug, slug });
  return Number((c && c.id) || 0);
}

async function setType(rp, id, slug) {
  const tid = await typeTerm(rp, slug);
  if (!tid) return false;
  const r = await rp.api('POST', '/wp/v2/product/' + id, { product_type: [tid] });
  return !!(r && Array.isArray(r.product_type) ? r.product_type.map(Number).includes(tid) : r && !r.code);
}

// Another product or option with this SKU (any status but trash)? One query.
async function skuTaken(rp, sku, selfId) {
  const r = await rp.queryPosts({ post_type: ['product', 'product_variation'], post_status: ['publish', 'draft', 'pending', 'private', 'future'], posts_per_page: 5, meta_query: [{ key: '_sku', value: sku }] }, { metaKeys: ['_sku'], content: false });
  return (r.posts || []).some((p) => Number(p.id) !== selfId && str((p.meta || p)._sku).trim().toLowerCase() === sku.toLowerCase());
}

// Option names and values from the form, applied to the stored map: a row staff didn't change stays exactly as
// stored; a changed row keeps its key (its options keep their choices) and its other stored fields; an emptied
// row is removed; a new row gets a new key. Entries not shown (global, past the 5th, unreadable) are untouched.
// Returns the new map, or null when nothing changed.
function readAttrs(post, pm, old, msgs) {
  const map = Object.assign({}, attributes.rawMap(pm._product_attributes));
  const rows = box.shown(old);
  const byKey = new Map(rows.map((a) => [a.key, a]));
  const taken = new Set(Object.keys(map).map((k) => k.toLowerCase()));
  const keyOf = (k) => Object.keys(map).find((x) => x.toLowerCase() === k);
  let next = Math.max(0, ...Object.values(map).map((a) => Number((a && a.position) || 0))) + 1;
  let changed = false;
  for (let i = 0; i < attributes.MAX_ATTRS; i++) {
    const key = f.one(post, 'rps_attr_key_' + i, 200).toLowerCase();
    const was = key ? byKey.get(key) : null;
    if (key && !was) continue; // not one of the rows shown: ignore
    const name = f.one(post, 'rps_attr_name_' + i, 200);
    const valuesText = String(post['rps_attr_values_' + i] === undefined || Array.isArray(post['rps_attr_values_' + i]) ? '' : post['rps_attr_values_' + i]).slice(0, 21000);
    const variation = f.on(post, 'rps_attr_var_' + i);
    if (was) {
      const t = box.rowText(was);
      if (name === t.name && field(valuesText, 21000) === t.values && variation === t.variation) continue;
    }
    const values = [];
    for (const v of valuesText.split('|').map((x) => field(x, attributes.VALUE_LEN)).filter(Boolean)) {
      if (!values.some((x) => x.toLowerCase() === v.toLowerCase())) values.push(v);
    }
    if (!name && !values.length) {
      if (was) { delete map[keyOf(key)]; changed = true; }
      continue;
    }
    if (!name || !values.length) { msgs.push('Option ' + (i + 1) + ' needs a name and at least one value. It was not saved.'); continue; }
    if (values.length > attributes.MAX_VALUES) { msgs.push('"' + name + '" has more than ' + attributes.MAX_VALUES + ' values. It was not saved.'); continue; }
    if (was) {
      const k = keyOf(key);
      map[k] = attributes.entry({ name, values, variation, visible: was.visible, position: was.position }, map[k]);
      changed = true;
      continue;
    }
    const nk = attributes.slugOf(name);
    if (!nk || !attributes.SLUG_RE.test(nk)) { msgs.push('"' + name + '" needs at least one letter or digit (A to Z, 0 to 9). It was not saved.'); continue; }
    if (taken.has(nk)) { msgs.push('"' + name + '" is already an option name of this product. It was not saved.'); continue; }
    taken.add(nk);
    map[nk] = attributes.entry({ name, values, variation, visible: true, position: next++ });
    changed = true;
  }
  return changed ? map : null;
}

// Money field: null = empty, NaN = invalid.
const money = (v, s) => parseMoney(v, s.decimals);

async function write(rp, id, current, want, msgs) {
  for (const [k, v] of Object.entries(want)) {
    if (str(current[k]) === v) continue;
    const r = await rp.updatePostMeta(id, k, v);
    if (r && r.error) {
      msgs.push('Could not save ' + k + ' of option #' + id + '. See Tools › Logs.');
      await rp.log('option #' + id + ' ' + k + ': ' + String(r.error).slice(0, 200), 'error');
    }
  }
}

// Price, sale and stock meta of one option from its fields (or the set-for-all values).
function stockAndPrice(post, n, m, s, all, msgs, label) {
  const out = {};
  const example = s.decimals ? '1500.' + '5'.padEnd(s.decimals, '0') : '1500';
  const dec = (c) => (c === null ? '' : centsToDecimal(c, s.decimals));
  let regular = all.regular !== null ? all.regular : money(post[n + 'regular'], s);
  if (Number.isNaN(regular)) { msgs.push(label + ': regular price not saved, enter an amount like ' + example + '.'); regular = money(m._regular_price, s); if (Number.isNaN(regular)) regular = null; }
  let sale = all.sale !== null ? all.sale : money(post[n + 'sale'], s);
  if (Number.isNaN(sale)) { msgs.push(label + ': sale price not saved, enter an amount like ' + example + '.'); sale = null; }
  if (sale !== null && (regular === null || sale >= regular)) { msgs.push(label + ': the sale price must be lower than the regular price. It was removed.'); sale = null; }
  out._regular_price = dec(regular);
  out._sale_price = dec(sale);
  out._price = dec(sale !== null ? sale : regular);
  const manage = all.stock !== null || f.on(post, n + 'manage');
  out._manage_stock = manage ? 'yes' : 'no';
  const backorders = str(m._backorders) && str(m._backorders) !== 'no';
  if (manage) {
    const raw = all.stock !== null ? String(all.stock) : f.one(post, n + 'stock', 12);
    if (!/^-?\d{1,9}$/.test(raw || '0')) msgs.push(label + ': stock quantity not saved, enter a whole number.');
    else {
      const qty = Number(raw || '0');
      out._stock = String(qty);
      out._stock_status = qty > 0 ? 'instock' : backorders ? 'onbackorder' : 'outofstock';
    }
  } else {
    const st = f.one(post, n + 'status', 20);
    out._stock_status = box.STOCK_STATUS.some(([v]) => v === st) ? st : 'instock';
  }
  return out;
}

async function run(rp, id, post) {
  const s = await settings.load(rp);
  const d = await box.load(rp, id, s.decimals);
  if (!d.parent) return [];
  const msgs = [];
  const pm = d.parent.meta || {};

  // Stored option data RP Shop can't fully read (unknown key shape, too large): never rewritten here.
  if (d.attrs.skipped) { msgs.push('Some option names could not be read, so the options were not changed.'); return msgs; }
  if (!attributes.complete(d.attrs)) { msgs.push('This product uses more than ' + attributes.MAX_VAR_ATTRS + ' option names for its options, so the options were not changed.'); return msgs; }

  // 1. Option names and values (written only when a row changed).
  const map = readAttrs(post, pm, d.attrs, msgs);
  if (map) {
    const r = await rp.updatePostMeta(id, '_product_attributes', attributes.serialize(map));
    if (r && r.error) { msgs.push('Option names were not saved. See Tools › Logs.'); await rp.log('product #' + id + ' _product_attributes: ' + String(r.error).slice(0, 200), 'error'); return msgs; }
  }
  const attrs = map ? attributes.parse(map) : d.attrs;
  const varAttrs = attributes.forVariations(attrs);

  // More than MAX_VAR_ATTRS names used for options after this edit: names saved, options not changed.
  if (!attributes.complete(attrs)) { msgs.push('Option names were saved, but more than ' + attributes.MAX_VAR_ATTRS + ' are used for options, so the options were not changed.'); return msgs; }

  // 2. Product type.
  const want = f.on(post, 'rps_opt_variable');
  if (want && !varAttrs.length) msgs.push('Add an option name with values and tick "Used for options" first. The product stays without options.');
  const variable = want && varAttrs.length > 0;
  if (variable !== d.variable && !(await setType(rp, id, variable ? 'variable' : 'simple'))) {
    msgs.push('The product type could not be changed. See Tools › Logs.');
    await rp.log('product #' + id + ': product_type not set to ' + (variable ? 'variable' : 'simple'), 'error');
    return msgs;
  }
  if (!variable) return msgs;

  // 3. Set-for-all values (checked once).
  const all = { regular: money(post.rps_all_regular, s), sale: money(post.rps_all_sale, s), stock: null };
  if (Number.isNaN(all.regular)) { msgs.push('Set for all: the regular price is not an amount. Not applied.'); all.regular = null; }
  if (Number.isNaN(all.sale)) { msgs.push('Set for all: the sale price is not an amount. Not applied.'); all.sale = null; }
  const allStock = f.one(post, 'rps_all_stock', 12);
  if (allStock) { if (/^-?\d{1,9}$/.test(allStock)) all.stock = Number(allStock); else msgs.push('Set for all: the stock quantity is not a whole number. Not applied.'); }

  // 4. Existing options (only this product's own; ids come from the form, checked against the loaded list).
  const own = new Map(d.rows.map((x) => [x.p.id, x]));
  const posted = f.many(post, 'rps_v_ids', variations.MAX_VARIATIONS).filter((x) => ID_RE.test(x)).map(Number).filter((x) => own.has(x));
  const images = [...new Set(posted.map((vid) => f.one(post, 'rps_v_' + vid + '_image', 12)).filter((x) => ID_RE.test(x)))];
  let media = new Set();
  // Media library unreadable: no photo changes in this save (never clears a photo by mistake).
  let photosOk = true;
  if (images.length) {
    const r = await rp.api('GET', '/wp/v2/media?include=' + images.join(',') + '&per_page=' + images.length + '&media_type=image&_fields=id').catch(() => null);
    if (Array.isArray(r)) media = new Set(r.map((x) => String(x.id)));
    else { photosOk = false; msgs.push('The media library could not be read, so option photos were not changed. Try again.'); }
  }
  const skus = new Set();
  const kept = [];
  const order = posted.map((vid, i) => ({ vid, pos: Number(f.one(post, 'rps_v_' + vid + '_order', 4)) || i + 1, i })).sort((a, b) => a.pos - b.pos || a.i - b.i);
  for (const [newIndex, { vid }] of order.entries()) {
    const { row, p } = own.get(vid);
    const m = row.meta || row;
    const n = 'rps_v_' + vid + '_';
    const label = 'Option #' + vid;
    if (f.on(post, n + 'delete')) {
      const r = await rp.api('DELETE', '/wp/v2/product_variation/' + vid + '?force=true').catch((e) => ({ code: String((e && e.message) || e) }));
      if (r && r.code) { msgs.push(label + ' could not be deleted.'); await rp.log('option #' + vid + ' not deleted: ' + String(r.code).slice(0, 200), 'error'); kept.push({ vid, choices: varAttrs.map((a) => ({ key: a.key, value: str(m['attribute_' + a.key]) })) }); }
      continue;
    }
    const out = stockAndPrice(post, n, m, s, all, msgs, label);
    const choices = {};
    for (const a of varAttrs) {
      if (a.taxonomy) { choices[a.key] = str(m['attribute_' + a.key]); continue; }
      const v = f.one(post, n + 'a_' + a.key, attributes.VALUE_LEN);
      const hit = a.values.find((x) => x.toLowerCase() === v.toLowerCase());
      if (v && !hit) msgs.push(label + ': "' + v + '" is not a value of ' + a.name + '.');
      choices[a.key] = hit || (v ? str(m['attribute_' + a.key]) : '');
      out['attribute_' + a.key] = choices[a.key];
    }
    const sku = field(post[n + 'sku'], 100);
    if (sku !== str(m._sku).trim()) {
      if (sku && (skus.has(sku.toLowerCase()) || (await skuTaken(rp, sku, vid)))) msgs.push(label + ': SKU "' + sku + '" is already used. The old SKU was kept.');
      else out._sku = sku;
    }
    if (sku) skus.add(sku.toLowerCase());
    const img = f.one(post, n + 'image', 12);
    const bad = !!img && !media.has(img);
    if (bad && photosOk) msgs.push(label + ': photo ' + img + ' is not an image in the media library. The old photo was kept.');
    const photo = img && media.has(img) ? img : '';
    await write(rp, vid, m, out, msgs);
    // Enabled, position and photo are post fields (_thumbnail_id belongs to the core): one REST call when any changed.
    const on = f.on(post, n + 'on') ? 'publish' : 'private';
    const was = String(row.status || row.post_status || 'publish');
    const moved = newIndex !== d.rows.findIndex((x) => x.p.id === vid);
    const body = {};
    if (on !== was || moved) Object.assign(body, { status: on, menu_order: newIndex + 1 });
    if (photosOk && !bad && photo !== String(p.own_image_id || '')) body.featured_media = photo ? Number(photo) : 0;
    if (Object.keys(body).length) {
      const r = await rp.api('POST', '/wp/v2/product_variation/' + vid, body).catch((e) => ({ code: String((e && e.message) || e) }));
      if (r && r.code) msgs.push(label + ': on/off, position or photo not saved.');
    }
    kept.push({ vid, choices: varAttrs.map((a) => ({ key: a.key, value: choices[a.key] || '' })) });
  }

  // 5. Selected when the page opens.
  const defaults = {};
  for (const a of varAttrs) {
    if (a.taxonomy) { if (d.defaults[a.key]) defaults[a.key] = d.defaults[a.key]; continue; }
    const v = f.one(post, 'rps_default_' + a.key, attributes.VALUE_LEN);
    const hit = a.values.find((x) => x.toLowerCase() === v.toLowerCase());
    if (hit) defaults[a.key] = hit;
  }
  if (JSON.stringify(defaults) !== JSON.stringify(d.defaults)) await rp.updatePostMeta(id, '_default_attributes', phpSerialize(defaults));

  // 6. New options: every missing combination ("any" options are never created: they are not sold).
  const action = f.one(post, 'rps_opt_do', 20);
  const room = variations.MAX_VARIATIONS - kept.length - (d.rows.length - posted.length);
  let make = [];
  if (action === 'generate') {
    if (varAttrs.some((a) => a.taxonomy)) msgs.push('Combinations can only be created from options named here, not from WooCommerce global attributes.');
    else if (varAttrs.some((a) => !a.values.length)) msgs.push('Every option name used for options needs at least one value first.');
    else {
      const have = new Set(kept.map((k) => k.choices.map((c) => c.value.toLowerCase()).join(SEP)));
      // Combinations in order, like an odometer; stops once enough missing ones are found (never builds them all).
      const want = Math.min(Math.max(0, room), PER_SAVE);
      // Old data may repeat a value in another case (Red | red): one of each, so no duplicate options.
      const vals = varAttrs.map((a) => a.values.filter((v, i, arr) => arr.findIndex((x) => x.toLowerCase() === v.toLowerCase()) === i));
      const idx = varAttrs.map(() => 0);
      let more = false;
      for (;;) {
        const combo = vals.map((list, i) => list[idx[i]]);
        const key = combo.map((v) => v.toLowerCase()).join(SEP);
        if (!have.has(key)) {
          if (make.length < want) { make.push(combo); have.add(key); } else { more = true; break; }
        }
        let i = vals.length - 1;
        while (i >= 0 && ++idx[i] >= vals[i].length) idx[i--] = 0;
        if (i < 0) break;
      }
      if (more) msgs.push(room <= make.length ? 'No more options fit (' + variations.MAX_VARIATIONS + ' at most). Some combinations were not created.' : 'Up to ' + PER_SAVE + ' options are created per save. Choose "Create every missing combination" and save again for the rest.');
      else if (!make.length) msgs.push('Every combination already exists.');
    }
  }
  const baseTitle = String(d.parent.title || '').replace(/<[^>]*>/g, '').slice(0, 150);
  for (const [k, combo] of make.entries()) {
    const title = baseTitle + ' - ' + combo.map((v, i) => varAttrs[i].name + ': ' + v).join(', ');
    const r = await rp.api('POST', '/wp/v2/product_variation', { parent: id, status: 'publish', title, menu_order: kept.length + k + 1 }).catch((e) => ({ code: String((e && e.message) || e) }));
    const vid = Number((r && r.id) || 0);
    if (!vid) { msgs.push('Could not create option "' + title + '". See Tools › Logs.'); await rp.log('product #' + id + ' option not created: ' + String((r && (r.message || r.code)) || 'no id').slice(0, 200), 'error'); break; }
    const out = stockAndPrice({}, '', {}, s, all, [], title);
    varAttrs.forEach((a, i) => { out['attribute_' + a.key] = combo[i]; });
    await write(rp, vid, {}, out, msgs);
  }
  if (make.length) msgs.push(make.length === 1 ? '1 option was created. Set its price below.' : make.length + ' options were created. Set their prices below or with "Set for all".');

  // 7. The parent's price range and stock status (shop cards, sorting, "From" prices).
  await variations.sync(rp, s.decimals, id);
  if (str(pm.total_sales).trim() === '') await rp.updatePostMeta(id, 'total_sales', '0');
  return msgs;
}

async function save(rp, postId) {
  const id = Number(postId) || 0;
  const post = (((rp.context() || {}).request) || {}).post || {};
  if (!id || str(post.rps_opt_box) !== '1' || busy.has(id)) return;
  if (!(await rp.currentUserCan(box.CAP)) || !(await rp.currentUserCan('edit_post', id))) return;
  if (!(await rp.verifyNonce(str(post.rps_opt_nonce), box.NONCE))) return;
  busy.add(id);
  let msgs = [];
  try {
    msgs = await run(rp, id, post);
  } finally {
    busy.delete(id);
  }
  if (msgs.length) {
    try { await rp.cache.set(flashKey(rp, id), msgs.slice(0, 12), { group: 'rp-shop', ttl: 600 }); } catch (e) { /* the values are saved either way */ }
  }
}

// Messages of the last save (shown once).
async function takeFlash(rp, id) {
  if (!id) return [];
  try {
    const v = await rp.cache.get(flashKey(rp, id), 'rp-shop');
    if (v) await rp.cache.delete(flashKey(rp, id), 'rp-shop');
    return Array.isArray(v) ? v.slice(0, 12).map((x) => field(x, 300)) : [];
  } catch (e) {
    return [];
  }
}

module.exports = { save, takeFlash, setType, skuTaken };
