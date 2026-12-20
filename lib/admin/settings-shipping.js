// Shop › Settings › Shipping: zones (groups of countries and continents) and their methods (Flat rate, Free shipping),
// written in the zone tables (lib/store-tables.js: WooCommerce's on a migrated site, RP Shop's own on a fresh install)
// and WooCommerce's method options (lib/shipping-zones.js reads them). The settings page checks
// manage_woocommerce and the form nonce; each action re-reads the stored rows and checks every value before writing.
// Draws its own forms (one per action), like Payments. Every save ends with zones.refresh (refills the checkout cache).
const f = require('./form.js');
const zones = require('../shipping-zones.js');
const store = require('../store-tables.js');
const { COUNTRIES } = require('../countries.js');
const { NAMES: CONTINENTS } = require('../continents.js');
const { parseMoney, centsToDecimal, ok } = require('../util.js');
const { readStrict } = require('../php.js');
const { formatPrice } = require('../settings.js');
const states = require('../states.js');
const postcodes = require('../postcodes.js');

const MAX_REGIONS = 300;
const MAX_ZONE_METHODS = 20;
const REQUIRES = [['', 'Always (no condition)'], ['min_amount', 'The order is at least a minimum amount'], ['coupon', 'A coupon that gives free shipping'], ['either', 'A minimum amount OR a free-shipping coupon'], ['both', 'A minimum amount AND a free-shipping coupon']];
const KIND_LABEL = { flat_rate: 'Flat rate', free_shipping: 'Free shipping' };
const url = (rp, q = '') => rp.adminUrl('page?page=rp-shop-settings&tab=shipping' + (q ? '&' + q : ''));
const hidden = (rp, name, value) => '<input type="hidden" name="' + rp.esc(name) + '" value="' + rp.esc(String(value)) + '">';
const button = (rp, label, o = {}) => '<button type="submit" class="button' + (o.primary ? ' button-primary' : '') + (o.danger ? ' button-link-delete' : '') + '"' + (o.aria ? ' aria-label="' + rp.esc(o.aria) + '"' : '') + (o.disabled ? ' disabled' : '') + '>' + rp.esc(label) + '</button>';
const own = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);

function regionName(l) {
  if (l.type === 'country') return COUNTRIES[l.code] || l.code;
  if (l.type === 'continent') return CONTINENTS[l.code] || l.code;
  if (l.type === 'state') {
    const [cc, st] = String(l.code).split(':');
    return states.name(cc, st) + ', ' + (COUNTRIES[cc] || cc);
  }
  return 'ZIP / postcode ' + l.code;
}

// The same reading as checkout (zones.shape), so the list never shows another price than customers pay.
function methodSummary(s, m) {
  const o = m.settings;
  const title = o.title || KIND_LABEL[m.method_id] || m.method_id;
  const x = zones.shape(m, s.decimals);
  let what;
  if (!KIND_LABEL[m.method_id]) what = 'not used by RP Shop';
  else if (!x) what = 'settings RP Shop cannot charge (not offered)';
  else if (x.method_id === 'flat_rate') what = formatPrice(s, x.cost);
  else if (x.requires === 'min_amount' || x.requires === 'either' || x.requires === 'both') what = 'free from ' + formatPrice(s, x.min_amount) + (x.requires === 'either' ? ' or with a coupon' : x.requires === 'both' ? ' with a coupon' : '');
  else what = x.requires === 'coupon' ? 'free with a coupon' : 'free';
  return title + ': ' + what + (m.enabled ? '' : ' (off)');
}

// A zone without regions catches every country: with no method on there, nobody can order.
const deadEnd = (s, z) => z.id > 0 && !z.locations.length && !z.methods.some((m) => m.enabled && zones.shape(m, s.decimals));
const DEAD_END = 'covers every country not in a zone with regions, but has no method on, so those customers cannot order. Add a method or give the zone regions.';

function listView(rp, s, data) {
  const real = data.zones.filter((z) => z.id > 0);
  const zero = data.zones.find((z) => z.id === 0);
  const anyOn = data.zones.some((z) => z.methods.some((m) => m.enabled && zones.KINDS.includes(m.method_id)));
  const move = (z, dir, label, disabled) => '<form method="post" class="rps-inline-form">' + hidden(rp, 'rps_action', 'zone_move') + hidden(rp, 'zone', z.id) + hidden(rp, 'dir', dir) +
    button(rp, label, { aria: label + ': ' + z.name, disabled }) + '</form>';
  const row = (z, i) => {
    const regions = z.id === 0 ? 'Countries in no other zone' : z.locations.length ? z.locations.map(regionName).join(', ') : 'Every country (used when no zone with regions matches)';
    const methods = z.methods.length ? z.methods.map((m) => methodSummary(s, m)).join('; ') : 'No methods: no shipping here';
    const edit = '<a class="button button-primary" href="' + rp.esc(url(rp, 'zone=' + z.id)) + '" aria-label="' + rp.esc('Edit ' + z.name) + '">' + rp.esc('Edit') + '</a>';
    const moves = z.id === 0 ? '' : move(z, 'up', 'Move up', i === 0) + move(z, 'down', 'Move down', i === real.length - 1);
    return '<tr><td class="column-primary" data-colname="Zone"><strong><a href="' + rp.esc(url(rp, 'zone=' + z.id)) + '">' + rp.esc(z.name || '(no name)') + '</a></strong></td>' +
      '<td data-colname="Regions">' + rp.esc(regions) + '</td><td data-colname="Methods">' + rp.esc(methods) + '</td>' +
      '<td data-colname="Actions"><div class="rps-actions">' + moves + edit + '</div></td></tr>';
  };
  const dead = anyOn ? real.filter((z) => deadEnd(s, z)) : [];
  const note = (anyOn ? '' : '<div class="notice notice-info"><p>' + rp.esc('No shipping method is on, so every order ships free.') + '</p></div>') +
    dead.map((z) => '<div class="notice notice-warning"><p>' + rp.esc('"' + (z.name || '(no name)') + '" ' + DEAD_END) + '</p></div>').join('') +
    (data.cut ? '<div class="notice notice-error"><p>' + rp.esc('There are more than ' + zones.MAX_LOCATIONS + ' regions or ' + zones.MAX_METHODS + ' methods in all, so customers cannot order. Remove some.') + '</p></div>' : '');
  return f.heading(rp, 'Shipping zones', 'A customer gets the methods of the first zone with a region that matches their country (top to bottom). If none matches, a zone without regions is used, then "Everywhere else". With several methods the customer chooses; the cheapest is chosen first.') + note +
    '<table class="wp-list-table widefat striped rps-zones"><thead><tr><th scope="col" class="column-primary">' + rp.esc('Zone') + '</th><th scope="col">' + rp.esc('Regions') + '</th><th scope="col">' + rp.esc('Methods') + '</th><th scope="col">' + rp.esc('Actions') + '</th></tr></thead><tbody>' +
    real.map(row).join('') + (zero ? row(zero, 0) : '') + '</tbody></table>' +
    (real.length < zones.MAX_ZONES ? '<p><a class="button" href="' + rp.esc(url(rp, 'zone=new')) + '">' + rp.esc('Add zone') + '</a></p>' : '');
}

// Continents, countries, and the states of countries that have a list (WooCommerce's zone regions; 0.31.0: states).
function regionOptions() {
  const out = Object.keys(CONTINENTS).map((c) => ['continent:' + c, 'Continent: ' + CONTINENTS[c]]);
  for (const c of Object.keys(COUNTRIES).sort((a, b) => COUNTRIES[a].localeCompare(COUNTRIES[b]))) {
    out.push(['country:' + c, COUNTRIES[c]]);
    const r = states.rules(c);
    if (r.type === 'select') for (const [code, label] of r.options) out.push(['state:' + c + ':' + code, label + ', ' + COUNTRIES[c]]);
  }
  return out;
}

function zoneForm(rp, z, over) {
  const mine = over && over.rps_action === 'zone_save';
  const name = mine ? f.one(over, 'zone_name', 200) : z ? z.name : '';
  const chosen = mine ? f.many(over, 'regions', MAX_REGIONS) : z ? z.locations.filter((l) => l.type === 'country' || l.type === 'continent' || l.type === 'state').map((l) => l.type + ':' + l.code) : [];
  const codes = mine ? String(over.postcodes || '').slice(0, 20000) : z ? z.locations.filter((l) => l.type === 'postcode').map((l) => l.code).join('\n') : '';
  return '<form method="post">' + hidden(rp, 'rps_action', 'zone_save') + hidden(rp, 'zone', z ? z.id : 'new') + f.table([
    f.text(rp, 'zone_name', 'Zone name', name, { maxlength: 200, required: true, description: 'For you only, e.g. "United Kingdom", "Europe" or "Continental US".' }),
    f.select(rp, 'regions', 'Regions', chosen, regionOptions(), { multiple: true, description: 'Countries, states and continents in this zone. Hold Ctrl (Cmd on a Mac) to choose several. None: the zone covers every country not in a zone with regions.' }),
    f.textarea(rp, 'postcodes', 'Limit to ZIP / postcodes', codes, { rows: 4, maxlength: 20000, description: 'Optional, one per line. Only addresses with a matching ZIP or postcode use this zone. Use * for "starts with" (90*) and ... for a range of numbers (90210...90299).' }),
  ]) + f.submit(rp, z ? 'Save zone' : 'Add zone') + '</form>';
}

function methodForm(rp, s, z, m, over) {
  const mine = over && over.rps_action === 'method_save' && String(over.instance) === String(m.instance_id);
  const o = m.settings;
  const v = (name, stored) => (mine ? f.one(over, name, 200) : stored);
  const p = 'm' + m.instance_id + '_';
  const label = KIND_LABEL[m.method_id];
  const head = '<h3>' + rp.esc((o.title || label || m.method_id) + (label ? ' (' + label + ')' : '')) + '</h3>';
  const name = o.title || label || m.method_id;
  const del = '<form method="post" class="rps-delete-method">' + hidden(rp, 'rps_action', 'method_delete') + hidden(rp, 'zone', z.id) + hidden(rp, 'instance', m.instance_id) +
    '<label><input type="checkbox" name="confirm" value="1" required> ' + rp.esc('Yes, delete "' + name + '"') + '</label> ' +
    button(rp, 'Delete method', { danger: true, aria: 'Delete method ' + name }) + '</form>';
  if (!label) return '<div class="rps-method">' + head + '<p>' + rp.esc('RP Shop does not charge this kind of method (' + m.method_id + '), so customers never see it.') + '</p>' + del + '</div>';
  const rows = [
    f.checkbox(rp, p + 'enabled', 'On', mine ? f.on(over, p + 'enabled') : m.enabled, 'Offer this method at checkout'),
    f.text(rp, p + 'title', 'Name customers see', v(p + 'title', o.title || label), { maxlength: 100, required: true }),
  ];
  if (m.method_id === 'flat_rate') {
    const unreadable = zones.amount(o.cost, s.decimals) === null;
    rows.push(f.text(rp, p + 'cost', 'Price per order', v(p + 'cost', o.cost || '0'), { maxlength: 20, small: true, inputmode: 'decimal', description: unreadable ? 'RP Shop cannot read this price (a WooCommerce formula, or a thousands separator): the method is not offered until you enter a plain amount, like 5 or 4.99.' : 'One price for the whole order, e.g. 5 or 4.99. 0 ships free.' }));
    if (o.class_costs) rows.push(f.checkbox(rp, p + 'drop_class_costs', 'Shipping class costs', false, 'Remove the shipping class costs from WooCommerce', { description: 'RP Shop charges one price per order and cannot add shipping class costs, so this method is not offered while they exist.' }));
  } else {
    rows.push(f.select(rp, p + 'requires', 'Free when', v(p + 'requires', o.requires), REQUIRES));
    rows.push(f.text(rp, p + 'min_amount', 'Minimum order amount', v(p + 'min_amount', o.min_amount), { maxlength: 20, small: true, inputmode: 'decimal', description: zones.amount(o.min_amount, s.decimals) === null ? 'RP Shop cannot read this amount: the method is not offered until you enter a plain amount, like 30.' : 'Used when the condition has a minimum amount.' }));
    rows.push(f.checkbox(rp, p + 'ignore_discounts', 'Coupons', mine ? f.on(over, p + 'ignore_discounts') : o.ignore_discounts === 'yes', 'Count the minimum before coupon discounts'));
  }
  return '<div class="rps-method">' + head + '<form method="post">' + hidden(rp, 'rps_action', 'method_save') + hidden(rp, 'zone', z.id) + hidden(rp, 'instance', m.instance_id) +
    f.table(rows) + f.submit(rp, 'Save method') + '</form>' + del + '</div>';
}

function editView(rp, s, data, id, over) {
  const back = '<p><a href="' + rp.esc(url(rp)) + '">' + rp.esc('← All shipping zones') + '</a></p>';
  if (id === 'new') {
    if (data.zones.filter((z) => z.id > 0).length >= zones.MAX_ZONES) return back + '<div class="notice notice-error"><p>' + rp.esc('The shop has the most zones it can have.') + '</p></div>';
    return back + f.heading(rp, 'Add a shipping zone', 'Name the zone and choose its countries. You add its shipping methods next.') + zoneForm(rp, null, over);
  }
  const z = data.zones.find((x) => String(x.id) === String(id));
  if (!z) return back + '<div class="notice notice-error"><p>' + rp.esc('That shipping zone does not exist.') + '</p></div>';
  const anyOn = data.zones.some((x) => x.methods.some((m) => m.enabled && zones.KINDS.includes(m.method_id)));
  const warn = anyOn && deadEnd(s, z) ? '<div class="notice notice-warning"><p>' + rp.esc('This zone ' + DEAD_END) + '</p></div>' : '';
  const details = z.id === 0
    ? f.heading(rp, 'Everywhere else', 'For customers whose country is in no other zone.')
    : f.heading(rp, z.name || '(no name)') + zoneForm(rp, z, over);
  const methods = f.heading(rp, 'Shipping methods', z.methods.length ? 'With several methods on, the customer chooses; the cheapest is chosen first.' : 'None yet: customers in this zone cannot order until you add one.') +
    z.methods.map((m) => methodForm(rp, s, z, m, over)).join('');
  const add = z.methods.length < MAX_ZONE_METHODS ? '<form method="post" class="rps-add-method">' + hidden(rp, 'rps_action', 'method_add') + hidden(rp, 'zone', z.id) +
    f.table([f.select(rp, 'method_id', 'Add a method', 'flat_rate', [['flat_rate', 'Flat rate: one price per order'], ['free_shipping', 'Free shipping']], { description: 'New methods start off, so you can set them up first.' })]) +
    f.submit(rp, 'Add method') + '</form>' : '';
  const del = z.id === 0 ? '' : f.heading(rp, 'Delete zone') + '<form method="post">' + hidden(rp, 'rps_action', 'zone_delete') + hidden(rp, 'zone', z.id) +
    '<p><label><input type="checkbox" name="confirm" value="1" required> ' + rp.esc('Yes, delete this zone and its methods') + '</label></p>' + button(rp, 'Delete zone', { danger: true }) + '</form>';
  return back + warn + details + methods + add + del;
}

async function render(rp, s, get, over) {
  const data = await zones.readAll(rp);
  if (data.noTables) return f.heading(rp, 'Shipping zones') + '<div class="notice notice-warning"><p>' + rp.esc(zones.tablesText(data)) + '</p></div>';
  const id = String(get.zone || '');
  return id ? editView(rp, s, data, id, over) : listView(rp, s, data);
}

// ---- Saving ----

const zoneIdOf = (post) => {
  const v = f.one(post, 'zone', 12);
  return v === 'new' ? 'new' : /^(0|[1-9]\d{0,9})$/.test(v) ? Number(v) : null;
};

function readRegions(post) {
  const out = [];
  for (const v of f.many(post, 'regions', MAX_REGIONS + 1)) {
    const st = /^state:([A-Z]{2}):([A-Z0-9-]{1,10})$/.exec(v);
    if (st) {
      // A state from the country's own list only.
      const r = states.rules(st[1]);
      if (!own(COUNTRIES, st[1]) || r.type !== 'select' || !r.options.some(([code]) => code === st[2])) return { error: 'Choose regions from the list.' };
      out.push({ type: 'state', code: st[1] + ':' + st[2] });
      continue;
    }
    const m = /^(country|continent):([A-Z]{2})$/.exec(v);
    if (!m) return { error: 'Choose regions from the list.' };
    if (m[1] === 'country' ? !own(COUNTRIES, m[2]) : !own(CONTINENTS, m[2])) return { error: 'Choose regions from the list.' };
    out.push({ type: m[1], code: m[2] });
  }
  // ZIP / postcode rules (lib/postcodes.js), WooCommerce's 'postcode' locations. A rule that can't be used is refused
  // (dropping it would open the zone to every address).
  const pc = postcodes.parse(String(post.postcodes || '').slice(0, 20000));
  if (pc.bad.length) return { error: 'ZIP / postcodes: ' + pc.bad.slice(0, 3).join(', ') + ' cannot be used. Use digits and letters, an optional * at the end, or a range like 90210...90299 (at most ' + postcodes.MAX_RULES + ').' };
  // As WooCommerce: ZIP rules narrow regions; a zone with ZIP rules needs a country, state or continent.
  if (pc.rules.length && !out.length) return { error: 'Choose the country (or state) these ZIP / postcodes belong to.' };
  for (const c of pc.rules) out.push({ type: 'postcode', code: c });
  if (out.length > MAX_REGIONS + postcodes.MAX_RULES) return { error: 'A zone can have at most ' + MAX_REGIONS + ' regions and ' + postcodes.MAX_RULES + ' ZIP / postcode rules.' };
  if (out.filter((l) => l.type !== 'postcode').length > MAX_REGIONS) return { error: 'A zone can have at most ' + MAX_REGIONS + ' regions.' };
  return { list: out };
}

// The first result's new id from a transaction (the core returns {results: [{id}, ...]}).
const newId = (r) => Number((((r && r.results) || [])[0] || {}).id) || 0;

async function saveZone(rp, post, data, id) {
  const name = f.one(post, 'zone_name', 200);
  if (!name) return { type: 'error', text: 'Nothing was saved. Please give the zone a name.' };
  const regions = readRegions(post);
  if (regions.error) return { type: 'error', text: 'Nothing was saved. ' + regions.error };
  // Over the limit the stored lists were read cut short: counts and the edit form would be wrong (regions lost).
  if (data.cut) return { type: 'error', text: 'Nothing was saved. There are too many regions or methods stored; remove some first.' };
  // All zones together stay within what checkout reads (zones.MAX_LOCATIONS).
  const others = data.zones.filter((z) => z.id !== id).reduce((n, z) => n + z.locations.length, 0);
  if (others + regions.list.length > zones.MAX_LOCATIONS) return { type: 'error', text: 'Nothing was saved. All zones together can have at most ' + zones.MAX_LOCATIONS + ' regions.' };
  const st = await store.open(rp);
  const locs = (zoneId) => regions.list.map((l) => st.ins('locations', { zone_id: zoneId, location_code: l.code, location_type: l.type }));
  if (id === 'new') {
    const real = data.zones.filter((z) => z.id > 0);
    if (real.length >= zones.MAX_ZONES) return { type: 'error', text: 'The shop has the most zones it can have.' };
    // After the other zones: zones with regions are checked before zones without anyway (lib/shipping-zones.js).
    const order = real.reduce((n, z) => Math.max(n, z.order + 1), 0);
    const r = ok(await st.transaction([st.ins('zones', { zone_name: name, zone_order: order }), ...locs('$0.id')]), 'zone add');
    const made = newId(r);
    return { type: 'success', text: 'Zone added. Now add its shipping methods.', get: made ? { zone: String(made) } : { zone: '' } };
  }
  const z = data.zones.find((x) => x.id === id && x.id > 0);
  if (!z) return { type: 'error', text: 'That shipping zone does not exist.' };
  ok(await st.transaction([
    st.upd('zones', { zone_id: z.id }, { zone_name: name }),
    // Every region and postcode rule is replaced (0.31.0: states and postcodes are edited here too).
    st.del('locations', { zone_id: z.id }),
    ...locs(z.id),
  ]), 'zone save');
  return { type: 'success', text: 'Zone saved.' };
}

async function moveZone(rp, post, data, id) {
  const real = data.zones.filter((z) => z.id > 0);
  const i = real.findIndex((z) => z.id === id);
  if (i < 0) return { type: 'error', text: 'That shipping zone does not exist.' };
  const j = post.dir === 'up' ? i - 1 : i + 1;
  if (j < 0 || j >= real.length) return { type: 'error', text: 'It cannot move further.' };
  [real[i], real[j]] = [real[j], real[i]];
  const st = await store.open(rp);
  ok(await st.transaction(real.map((z, n) => st.upd('zones', { zone_id: z.id }, { zone_order: n }))), 'zone order');
  return { type: 'success', text: 'Order saved.' };
}

async function deleteZone(rp, post, data, id) {
  const z = data.zones.find((x) => x.id === id && x.id > 0);
  if (!z) return { type: 'error', text: 'That shipping zone does not exist.' };
  if (!f.on(post, 'confirm')) return { type: 'error', text: 'Nothing was deleted. Tick the box to confirm.' };
  const st = await store.open(rp);
  ok(await st.transaction([
    st.del('methods', { zone_id: z.id }),
    st.del('locations', { zone_id: z.id }),
    st.del('zones', { zone_id: z.id }),
  ]), 'zone delete');
  for (const m of z.methods) zones.hostOk(await rp.deleteOption(zones.optionName(m.method_id, m.instance_id)), 'method settings delete');
  return { type: 'success', text: 'Zone "' + z.name + '" deleted.', get: { zone: '' } };
}

async function addMethod(rp, post, data, id) {
  const z = data.zones.find((x) => x.id === id);
  if (!z) return { type: 'error', text: 'That shipping zone does not exist.' };
  const kind = f.one(post, 'method_id', 20);
  if (!own(KIND_LABEL, kind)) return { type: 'error', text: 'Choose a method from the list.' };
  if (z.methods.length >= MAX_ZONE_METHODS) return { type: 'error', text: 'A zone can have at most ' + MAX_ZONE_METHODS + ' methods.' };
  if (data.methods >= zones.MAX_METHODS) return { type: 'error', text: 'The shop can have at most ' + zones.MAX_METHODS + ' shipping methods in all.' };
  const order = z.methods.reduce((n, m) => Math.max(n, m.order + 1), 0);
  // Added off: a new Flat rate at 0 would otherwise be the cheapest choice before it is set up.
  const r = ok(await (await store.open(rp)).insert('methods', { zone_id: z.id, method_id: kind, method_order: order, is_enabled: 0 }), 'method add');
  const instance = Number(r && r.id) || 0;
  if (!instance) throw new Error('method add: no id returned');
  const defaults = kind === 'flat_rate' ? { title: 'Flat rate', tax_status: 'none', cost: '0' } : { title: 'Free shipping', requires: '', min_amount: '0', ignore_discounts: 'no' };
  zones.hostOk(await rp.updateOption(zones.optionName(kind, instance), defaults), 'method settings');
  return { type: 'success', text: KIND_LABEL[kind] + ' added, turned off. Set it up and turn it on below.', instance };
}

function findMethod(data, id, post) {
  const z = data.zones.find((x) => x.id === id);
  const inst = /^[1-9]\d{0,9}$/.test(f.one(post, 'instance', 12)) ? Number(post.instance) : 0;
  const m = z ? z.methods.find((x) => x.instance_id === inst) : null;
  return { z, m };
}

async function saveMethod(rp, s, post, data, id) {
  const { z, m } = findMethod(data, id, post);
  if (!z || !m) return { type: 'error', text: 'That shipping method does not exist.' };
  if (!own(KIND_LABEL, m.method_id)) return { type: 'error', text: 'RP Shop does not edit this kind of method.' };
  const p = 'm' + m.instance_id + '_';
  const title = f.one(post, p + 'title', 100);
  if (!title) return { type: 'error', text: 'Nothing was saved. Please give the method a name.' };
  // PHP-serialized text, JSON text or decoded: a flat map of strings (other WooCommerce keys kept). Unreadable: refuse,
  // never overwrite it with a partial map.
  const stored = readStrict(await rp.getOption(zones.optionName(m.method_id, m.instance_id)));
  if (stored === null) return { type: 'error', text: 'Nothing was saved: this method\'s stored settings cannot be read. Delete it and add a new one.' };
  // Seen as stored a moment ago (readAll) but empty now: a failed read, never a reason to overwrite the stored keys.
  if (!Object.keys(stored).length && m.settings.stored_keys > 0) return { type: 'error', text: 'Nothing was saved: the stored settings could not be read. Please try again.' };
  const next = { ...stored, title };
  if (m.method_id === 'flat_rate') {
    const typed = f.one(post, p + 'cost', 20);
    // An unchanged WooCommerce formula is kept as it is (still not offered at checkout).
    // Compared the way the field is read (trimmed, cut to 20), so a long stored formula still counts as unchanged.
    if (typed !== f.one({ c: String(m.settings.cost || '') }, 'c', 20)) {
      const c = parseMoney(typed, s.decimals);
      if (c === null || Number.isNaN(c)) return { type: 'error', text: 'Nothing was saved. Enter the price as a plain amount, like 5 or 4.99.' };
      next.cost = centsToDecimal(c, s.decimals);
    }
    if (f.on(post, p + 'drop_class_costs')) {
      for (const k of Object.keys(next)) if (/^class_cost_\d+$/.test(k)) delete next[k];
      delete next.no_class_cost;
      delete next.type;
    }
  } else {
    const req = f.one(post, p + 'requires', 20);
    if (!REQUIRES.some(([v]) => v === req)) return { type: 'error', text: 'Nothing was saved. Choose when shipping is free from the list.' };
    const minTyped = f.one(post, p + 'min_amount', 20);
    const min = parseMoney(minTyped, s.decimals);
    if (Number.isNaN(min)) return { type: 'error', text: 'Nothing was saved. Enter the minimum as a plain amount, like 30.' };
    if ((req === 'min_amount' || req === 'either' || req === 'both') && !min) return { type: 'error', text: 'Nothing was saved. Enter the minimum order amount.' };
    next.requires = req;
    next.min_amount = min === null ? '0' : centsToDecimal(min, s.decimals);
    next.ignore_discounts = f.on(post, p + 'ignore_discounts') ? 'yes' : 'no';
  }
  const enabled = f.on(post, p + 'enabled');
  zones.hostOk(await rp.updateOption(zones.optionName(m.method_id, m.instance_id), next), 'method settings');
  // Read back: the option must really hold what was saved before the method is switched on.
  const back = readStrict(await rp.getOption(zones.optionName(m.method_id, m.instance_id))) || Object.create(null);
  const text = (o, k) => (o[k] === undefined ? '' : String(o[k]));
  const same = (k) => text(back, k) === text(next, k);
  // Amounts: equal as text, or as cents (in case the store keeps 5.00 as 5).
  const sameMoney = (k) => same(k) || (zones.amount(text(back, k), s.decimals) !== null && zones.amount(text(back, k), s.decimals) === zones.amount(text(next, k), s.decimals));
  if (!same('title') || !sameMoney('cost') || !sameMoney('min_amount') || !same('requires')) {
    throw new Error('method settings: not stored (read back ' + JSON.stringify({ ...back }).slice(0, 150) + ')');
  }
  ok(await (await store.open(rp)).update('methods', { instance_id: m.instance_id, zone_id: z.id }, { is_enabled: enabled ? 1 : 0 }), 'method on/off');
  // Read back the way checkout reads it: a method that is on but cannot be charged is never shown to customers.
  const classCosts = zones.hasClassCosts(next);
  const settings = { title: String(next.title || ''), cost: String(next.cost || ''), requires: String(next.requires || ''), min_amount: String(next.min_amount || ''), ignore_discounts: String(next.ignore_discounts || ''), tax_status: String(next.tax_status || ''), class_costs: classCosts,
    // As checkout reads it: a flat rate with no cost stored is not offered.
    unreadable: m.method_id === 'flat_rate' && !Object.prototype.hasOwnProperty.call(next, 'cost') };
  if (enabled && !zones.shape({ ...m, settings }, s.decimals)) return { type: 'warning', text: 'Saved, but customers do not see this method: RP Shop cannot charge its settings (see the notes under the fields).' };
  return { type: 'success', text: 'Method saved.' + (enabled ? '' : ' It is off.') };
}

async function deleteMethod(rp, post, data, id) {
  const { z, m } = findMethod(data, id, post);
  if (!z || !m) return { type: 'error', text: 'That shipping method does not exist.' };
  if (!f.on(post, 'confirm')) return { type: 'error', text: 'Nothing was deleted. Tick the box to confirm.' };
  ok(await (await store.open(rp)).delete('methods', { instance_id: m.instance_id, zone_id: z.id }), 'method delete');
  zones.hostOk(await rp.deleteOption(zones.optionName(m.method_id, m.instance_id)), 'method settings delete');
  return { type: 'success', text: 'Method deleted.' };
}

async function save(rp, post) {
  const action = f.one(post, 'rps_action', 20);
  const id = zoneIdOf(post);
  if (id === null) return { type: 'error', text: 'That shipping zone does not exist.' };
  const s = await require('../settings.js').load(rp);
  let result;
  try {
    result = await act(rp, s, action, post, id);
    return result;
  } finally {
    // Checkout reads zones through the cache: a new revision after any attempt (even a failed one), except a refusal
    // for missing tables (nothing was written; no option write per refused save).
    if (!(result && result.noWrite)) try {
      await zones.refresh(rp);
    } catch (e) {
      try { await rp.log('shipping cache not refilled: ' + String((e && e.message) || e).slice(0, 200), 'error'); } catch (e2) { /* never replace the save result */ }
      try { await zones.forget(rp); } catch (e3) { /* the cache expires within an hour */ }
      // Say so: other copies may show the old prices until the cache expires (the returned object is the result).
      if (result && result.type === 'success') {
        result.type = 'warning';
        result.text += ' Checkout may show the old shipping prices for up to an hour; save again to retry.';
      }
    }
  }
}

async function act(rp, s, action, post, id) {
  const data = await zones.readAll(rp);
  if (data.noTables) return { type: 'error', text: zones.tablesText(data), noWrite: true };
  if (action === 'zone_save') return saveZone(rp, post, data, id);
  if (id === 'new') return { type: 'error', text: 'Unknown action.' };
  if (action === 'zone_move') return moveZone(rp, post, data, id);
  if (action === 'zone_delete') return deleteZone(rp, post, data, id);
  if (action === 'method_add') return addMethod(rp, post, data, id);
  if (action === 'method_save') return saveMethod(rp, s, post, data, id);
  if (action === 'method_delete') return deleteMethod(rp, post, data, id);
  return { type: 'error', text: 'Unknown action.' };
}

// save() is also used by lib/ai-shipping.js (AI tools) with the same form-shaped input: one set of checks for both.
module.exports = { render, save, KIND_LABEL, REQUIRES };
