// Shop › Settings › Tax (0.31.0), as WooCommerce › Settings › Tax: the tax options (WooCommerce's own options, edited in
// place) and the rates of each tax class (the tax rates and tax rate locations tables, lib/store-tables.js), with
// postcode / ZIP and city rules, priority and compound, and CSV import and export in WooCommerce's format:
//   Country code,State code,Postcode / ZIP,City,Rate %,Tax name,Priority,Compound,Shipping,Tax class
// (postcodes and cities separated by ';', '*' or empty = any). Draws its own forms (one per action). The settings page
// checks manage_woocommerce and the form nonce; every save checks all values first and ends with tax.refresh.
const f = require('./form.js');
const tax = require('../tax.js');
const store = require('../store-tables.js');
const postcodes = require('../postcodes.js');
const states = require('../states.js');
const { COUNTRIES } = require('../countries.js');
const { ok, rowsOf } = require('../util.js');

const IMPORT_MAX = 2000;
const CHUNK = 100;
const BASED = [['shipping', 'Customer shipping address'], ['billing', 'Customer billing address'], ['base', 'Shop base address']];
const url = (rp, q = '') => rp.adminUrl('page?page=rp-shop-settings&tab=tax' + (q ? '&' + q : ''));
const hidden = (rp, name, value) => '<input type="hidden" name="' + rp.esc(name) + '" value="' + rp.esc(String(value)) + '">';
const own = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
const yes = (v) => v === true || v === '1' || v === 'yes' || v === 'on';

// ---- Reading ----

function countryOptions() {
  return [['', 'Any country (*)']].concat(Object.keys(COUNTRIES).sort((a, b) => COUNTRIES[a].localeCompare(COUNTRIES[b])).map((c) => [c, COUNTRIES[c] + ' (' + c + ')']));
}

// One rate as text for the list and the CSV.
// Quoted only when needed (a comma, quote or line break), quotes doubled, as CSV readers expect.
// A cell a spreadsheet would run as a formula (= + - @ or a tab first) gets a leading ' (names and cities only).
const csvCell = (v, text) => {
  let t = String(v === undefined || v === null ? '' : v);
  if (text && /^[=+\-@\t\r]/.test(t)) t = "'" + t;
  return /[",\r\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t;
};
// The ' export adds before = + - @ (spreadsheet formulas) comes off again on import.
const unformula = (v) => String(v === undefined || v === null ? '' : v).replace(/^'(?=[=+\-@\t\r])/, '');
function csvRow(r) {
  const cells = [r.country || '*', r.state || '*', r.postcodes.join(';') || '*', r.cities.join(';') || '*', r.rate.toFixed(4), r.name, r.priority, r.compound ? 1 : 0, r.shipping ? 1 : 0, r.cls];
  return cells.map((v, i) => csvCell(v, i === 3 || i === 5 || i === 9)).join(',');
}

// ---- Views ----

// fromTable: the store's classes come from WooCommerce's class table (a migrated store): shown, not edited here.
function optionsForm(rp, s, classes, fromTable) {
  const shipClasses = [['inherit', 'Based on the items in the cart']].concat(classes.map((c) => [c.slug, c.name]));
  return '<form method="post">' + hidden(rp, 'rps_action', 'tax_options') + f.table([
    f.checkbox(rp, 'calc_taxes', 'Enable taxes', s.calc_taxes, 'Charge tax on orders, from the rates below'),
    f.select(rp, 'prices_include_tax', 'Prices entered with tax', s.prices_include_tax ? 'yes' : 'no', [['no', 'No, I enter prices without tax'], ['yes', 'Yes, I enter prices with tax']], { description: 'Changing this changes what customers pay for prices already entered.' }),
    f.select(rp, 'tax_based_on', 'Calculate tax based on', s.tax.based_on, BASED, { description: 'The checkout asks for one address, used as both shipping and billing.' }),
    f.select(rp, 'shipping_tax_class', 'Shipping tax class', s.tax.shipping_class || '', shipClasses, { description: 'Which class of rates applies to shipping (only rates marked \"Shipping\").' }),
    fromTable
      ? '<tr><th scope="row">' + rp.esc('Additional tax classes') + '</th><td><p>' + rp.esc(classes.slice(1).map((c) => c.name).join(', ') || 'None') + '</p><p class="description">' + rp.esc('From WooCommerce\'s tax class table on this store, so they are not edited here.') + '</p></td></tr>'
      : f.textarea(rp, 'tax_classes', 'Additional tax classes', s.tax_classes, { rows: 3, maxlength: 2000, description: 'One per line, e.g. Reduced rate. Products choose their class in the product editor. Standard always exists.' }),
  ]) + f.submit(rp, 'Save tax options') + '</form>';
}

function rateForm(rp, cls, r, over) {
  const mine = over && over.rps_action === 'rate_save';
  const v = (name, stored) => (mine ? String(over[name] === undefined ? '' : over[name]).slice(0, 20000) : stored);
  const b = (name, stored) => (mine ? yes(over[name]) : stored);
  return '<form method="post">' + hidden(rp, 'rps_action', 'rate_save') + hidden(rp, 'rate_id', r ? r.id : 'new') + hidden(rp, 'tax_class', cls) + f.table([
    f.select(rp, 'country', 'Country', v('country', r ? r.country : ''), countryOptions()),
    f.text(rp, 'state', 'State code', v('state', r ? r.state : ''), { maxlength: 10, small: true, description: 'Optional, e.g. CA for California. Empty: any state.' }),
    f.textarea(rp, 'postcodes', 'ZIP / postcodes', v('postcodes', r ? r.postcodes.join('\n') : ''), { rows: 3, maxlength: 20000, description: 'Optional, one per line. * for \"starts with\" (900*), ... for a range (90210...90299). Empty: any.' }),
    f.textarea(rp, 'cities', 'Cities', v('cities', r ? r.cities.join('\n') : ''), { rows: 2, maxlength: 5000, description: 'Optional, one per line. Empty: any city.' }),
    f.text(rp, 'rate', 'Rate %', v('rate', r ? String(r.rate) : ''), { maxlength: 10, small: true, inputmode: 'decimal', required: true, description: 'e.g. 7.25' }),
    f.text(rp, 'name', 'Tax name', v('name', r ? r.name : 'Tax'), { maxlength: 100, required: true, description: 'Shown to customers, e.g. CA State Tax.' }),
    f.text(rp, 'priority', 'Priority', v('priority', r ? String(r.priority) : '1'), { maxlength: 2, small: true, inputmode: 'numeric', description: 'One rate per priority applies: use priority 2 for a county rate added to a state rate.' }),
    f.checkbox(rp, 'compound', 'Compound', b('compound', r ? r.compound : false), 'Charged on top of the other taxes'),
    f.checkbox(rp, 'shipping', 'Shipping', b('shipping', r ? r.shipping : true), 'Also charged on shipping'),
  ]) + f.submit(rp, r ? 'Save rate' : 'Add rate') + '</form>';
}

function ratesView(rp, s, data, cls, classes, get, over) {
  const e = rp.esc;
  const rates = data.rates.filter((r) => r.cls === cls);
  const c = classes.find((x) => x.slug === cls) || classes[0];
  const classLinks = '<p>' + classes.map((x) => (x.slug === cls ? '<strong>' + e(x.name + ' rates') + '</strong>' : '<a href="' + e(url(rp, 'class=' + encodeURIComponent(x.slug || 'standard'))) + '">' + e(x.name + ' rates') + '</a>')).join(' | ') + '</p>';
  const editing = get.rate ? (get.rate === 'new' ? 'new' : rates.find((r) => String(r.id) === String(get.rate))) : null;
  if (editing) {
    return f.heading(rp, (editing === 'new' ? 'Add a rate' : 'Edit rate') + ' (' + c.name + ')') + '<p><a href="' + e(url(rp, 'class=' + encodeURIComponent(cls || 'standard'))) + '">' + e('← All ' + c.name + ' rates') + '</a></p>' + rateForm(rp, cls, editing === 'new' ? null : editing, over);
  }
  const row = (r) => '<tr><td class="column-primary" data-colname="Country">' + e(r.country ? (COUNTRIES[r.country] || r.country) : 'Any') + '</td>' +
    '<td data-colname="State">' + e(r.state || 'Any') + '</td>' +
    '<td data-colname="ZIP">' + e(r.postcodes.length ? r.postcodes.slice(0, 5).join(', ') + (r.postcodes.length > 5 ? ' and ' + (r.postcodes.length - 5) + ' more' : '') : 'Any') + '</td>' +
    '<td data-colname="City">' + e(r.cities.length ? r.cities.slice(0, 3).join(', ') + (r.cities.length > 3 ? '...' : '') : 'Any') + '</td>' +
    '<td data-colname="Rate">' + e(r.rate + '%') + '</td><td data-colname="Name">' + e(r.name) + '</td>' +
    '<td data-colname="Priority">' + e(String(r.priority)) + '</td><td data-colname="Compound">' + e(r.compound ? 'Yes' : 'No') + '</td><td data-colname="Shipping">' + e(r.shipping ? 'Yes' : 'No') + '</td>' +
    '<td data-colname="Actions"><div class="rps-actions"><a class="button" href="' + e(url(rp, 'class=' + encodeURIComponent(cls || 'standard') + '&rate=' + r.id)) + '" aria-label="' + e('Edit ' + r.name) + '">' + e('Edit') + '</a>' +
    '<form method="post" class="rps-inline-form">' + hidden(rp, 'rps_action', 'rate_delete') + hidden(rp, 'rate_id', r.id) + hidden(rp, 'tax_class', cls) +
    '<button type="submit" class="button button-link-delete" aria-label="' + e('Delete ' + r.name + ' ' + r.rate + '%') + '">' + e('Delete') + '</button></form></div></td></tr>';
  const table = rates.length
    ? '<table class="wp-list-table widefat striped rps-tax-rates"><thead><tr>' + ['Country', 'State', 'ZIP / postcode', 'City', 'Rate', 'Name', 'Priority', 'Compound', 'Shipping', 'Actions'].map((h, i) => '<th scope="col"' + (i === 0 ? ' class="column-primary"' : '') + '>' + e(h) + '</th>').join('') + '</tr></thead><tbody>' + rates.slice(0, 500).map(row).join('') + '</tbody></table>' + (rates.length > 500 ? '<p class="description">' + e('Showing the first 500 of ' + rates.length + ' rates. Export them as CSV to see all.') + '</p>' : '')
    : '<p>' + e('No ' + c.name.toLowerCase() + ' rates yet.') + '</p>';
  const add = '<p><a class="button button-primary" href="' + e(url(rp, 'class=' + encodeURIComponent(cls || 'standard') + '&rate=new')) + '">' + e('Add rate') + '</a></p>';
  const csv = 'Country code,State code,Postcode / ZIP,City,Rate %,Tax name,Priority,Compound,Shipping,Tax class\n' + rates.map(csvRow).join('\n');
  const io = f.heading(rp, 'Import and export', 'WooCommerce\'s CSV format. Import adds the rows to this class (a Tax class column, when given, must be this one); nothing is replaced.') +
    '<p><label for="rps-tax-export">' + e('Export (' + c.name + ' rates)') + '</label><br><textarea id="rps-tax-export" class="large-text code" rows="4" readonly>' + e(csv) + '</textarea></p>' +
    '<form method="post">' + hidden(rp, 'rps_action', 'rates_import') + hidden(rp, 'tax_class', cls) + f.table([
      f.textarea(rp, 'csv', 'Import rows', over && over.rps_action === 'rates_import' ? String(over.csv || '').slice(0, 400000) : '', { rows: 6, maxlength: 400000, description: 'Paste up to ' + IMPORT_MAX + ' rows, with or without the header line. Every row is checked before any is added.' }),
    ]) + f.submit(rp, 'Import rates') + '</form>';
  return f.heading(rp, c.name + ' rates', 'The rates that match an address apply, one per priority (lowest first). Country, state, ZIP and city left empty match any.') + classLinks + add + table + io;
}

async function render(rp, s, get, over) {
  const data = await tax.readAll(rp);
  const classes = tax.classes(s, data);
  const raw = String(get.class || '');
  const cls = raw === 'standard' || !raw ? '' : (classes.find((c) => c.slug === raw) || classes[0]).slug;
  const head = f.heading(rp, 'Tax options') + optionsForm(rp, s, classes, (data.classes || []).length > 0);
  if (!data.ok) return head + '<div class="notice notice-warning"><p>' + rp.esc('Tax rates cannot be edited: ' + data.why + '.') + '</p></div>';
  const off = s.calc_taxes ? '' : '<div class="notice notice-info inline"><p>' + rp.esc('Taxes are off: no tax is charged until you enable them above.') + '</p></div>';
  const cut = data.cut ? '<div class="notice notice-error inline"><p>' + rp.esc('There are more rates or ZIP / city rules than RP Shop reads, so orders are refused while taxes are on. Remove some.') + '</p></div>' : '';
  return head + off + cut + ratesView(rp, s, data, cls, classes, get, over);
}

// ---- Saving ----

const RATE_RE = /^\d{1,3}(\.\d{1,4})?$/;

// One rate's fields (form or CSV) -> {rate} | {error}. classes: valid slugs.
function readRate(x, cls) {
  const country = String(x.country || '').trim().toUpperCase().replace(/^\*$/, '');
  if (country && !own(COUNTRIES, country)) return { error: 'Country: use a two-letter country code, or leave it empty for any.' };
  let state = String(x.state || '').trim().toUpperCase().replace(/^\*$/, '');
  if (state && !/^[A-Z0-9-]{1,10}$/.test(state)) return { error: 'State code: letters, digits and - only (e.g. CA).' };
  if (state && country) {
    const r = states.rules(country);
    if (r.type === 'select') {
      const st = states.normalise(country, state);
      if (!st) return { error: 'State code: ' + state + ' is not a state of ' + (COUNTRIES[country] || country) + '.' };
      state = st;
    }
  }
  const rateText = String(x.rate || '').trim().replace(',', '.');
  if (!RATE_RE.test(rateText) || Number(rateText) > 100) return { error: 'Rate %: a number from 0 to 100, e.g. 7.25.' };
  const name = String(x.name || '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 100) || 'Tax';
  const pr = String(x.priority === undefined || x.priority === '' ? '1' : x.priority).trim();
  if (!/^\d{1,2}$/.test(pr) || Number(pr) < 1) return { error: 'Priority: a whole number from 1 to 99.' };
  const pc = postcodes.parse(String(x.postcodes || '').replace(/^\*$/, ''));
  // A rule that can't be used is refused (dropping it would widen the rate to the whole state or country).
  if (pc.bad.length) return { error: 'ZIP / postcodes: ' + pc.bad.slice(0, 3).join(', ') + ' cannot be used. Use digits and letters, an optional * at the end, or a range like 90210...90299 (at most ' + postcodes.MAX_RULES + ').' };
  const codes = pc.rules;
  const cities = [...new Set(String(x.cities || '').replace(/^\*$/, '').split(/[\n;]+/).map((c) => c.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().toUpperCase().slice(0, 200)).filter(Boolean))].slice(0, 500);
  return { rate: { country, state, rate: Number(rateText).toFixed(4), name, priority: Number(pr), compound: yes(x.compound), shipping: yes(x.shipping), cls, postcodes: codes, cities } };
}

// Insert ops for a rate (its row first, then its locations referring to it). n: the op index the row will have.
function rateOps(st, r, order, n) {
  const ops = [st.ins('taxRates', { tax_rate_country: r.country, tax_rate_state: r.state, tax_rate: r.rate, tax_rate_name: r.name, tax_rate_priority: r.priority, tax_rate_compound: r.compound ? 1 : 0, tax_rate_shipping: r.shipping ? 1 : 0, tax_rate_order: order, tax_rate_class: r.cls })];
  for (const c of r.postcodes) ops.push(st.ins('taxLocations', { location_code: c, tax_rate_id: '$' + n + '.id', location_type: 'postcode' }));
  for (const c of r.cities) ops.push(st.ins('taxLocations', { location_code: c, tax_rate_id: '$' + n + '.id', location_type: 'city' }));
  return ops;
}

// A tiny CSV reader (quoted fields, doubled quotes). Bounded: IMPORT_MAX + 1 rows.
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
      if (rows.length > IMPORT_MAX + 1) break;
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

async function save(rp, post) {
  const action = f.one(post, 'rps_action', 20);
  const s = await require('../settings.js').load(rp);
  const data = await tax.readAll(rp);
  const classes = tax.classes(s, data);
  if (action === 'tax_options') {
    const based = f.one(post, 'tax_based_on', 20);
    if (!BASED.some(([v]) => v === based)) return { type: 'error', text: 'Nothing was saved. Choose which address tax is based on.' };
    const text = String(post.tax_classes === undefined ? s.tax_classes : post.tax_classes).replace(/[\u0000-\u0009\u000b-\u001f\u007f<>]/g, '').slice(0, 2000);
    // On a WooCommerce-table store the classes come from its table: the list shown is the one checked.
    const next = (data.classes || []).length ? tax.classes(s, data) : tax.classes({ tax_classes: text });
    // A class that still has rates can't be removed (its rates would be charged but no longer shown here).
    const gone = data.ok ? [...new Set(data.rates.map((r) => r.cls))].filter((c) => c && !next.some((k) => k.slug === c)) : [];
    if (gone.length && !(data.classes || []).length) return { type: 'error', text: 'Nothing was saved. Delete the rates of ' + gone.slice(0, 3).join(', ') + ' before removing that tax class.' };
    const ship = f.one(post, 'shipping_tax_class', 100);
    if (ship !== 'inherit' && !next.some((c) => c.slug === ship)) return { type: 'error', text: 'Nothing was saved. Choose the shipping tax class from the list.' };
    const set = {
      woocommerce_calc_taxes: f.on(post, 'calc_taxes') ? 'yes' : 'no',
      woocommerce_prices_include_tax: f.one(post, 'prices_include_tax', 5) === 'yes' ? 'yes' : 'no',
      woocommerce_tax_based_on: based,
      woocommerce_shipping_tax_class: ship,
    };
    // Stores with WooCommerce's class table keep it as it is (the box isn't shown there).
    if (!(data.classes || []).length) set.woocommerce_tax_classes = next.slice(1).map((c) => c.name).join('\n');
    // Bounded: 5 fixed options.
    for (const [k, v] of Object.entries(set)) {
      const r = await rp.updateOption(k, v);
      if (r && r.error) throw new Error('tax option ' + k + ' not saved');
    }
    return { type: 'success', text: 'Tax options saved.' };
  }
  const cls = String(post.tax_class || '');
  if (!classes.some((c) => c.slug === cls)) return { type: 'error', text: 'That tax class does not exist.' };
  const back = { class: cls || 'standard' };
  if (!data.ok) return { type: 'error', text: 'Nothing was saved: ' + data.why + '.' };
  if (data.cut) return { type: 'error', text: 'Nothing was saved. There are more rates or rules than RP Shop reads; remove some first.' };
  const st = await store.open(rp);
  const locCount = data.rates.reduce((n, r) => n + r.postcodes.length + r.cities.length, 0);
  const nextOrder = data.rates.reduce((n, r) => Math.max(n, r.order + 1), 0);

  if (action === 'rate_save') {
    const idRaw = f.one(post, 'rate_id', 12);
    const r = readRate(post, cls);
    if (r.error) return { type: 'error', text: 'Nothing was saved. ' + r.error, get: Object.assign({ rate: idRaw }, back) };
    // All rates together stay within what checkout reads (else every order would be refused).
    const oldOne = idRaw === 'new' ? null : data.rates.find((x) => String(x.id) === idRaw && x.cls === cls);
    const after = locCount - (oldOne ? oldOne.postcodes.length + oldOne.cities.length : 0) + r.rate.postcodes.length + r.rate.cities.length;
    if (after > tax.MAX_LOCATIONS) return { type: 'error', text: 'Nothing was saved. All rates together can have at most ' + tax.MAX_LOCATIONS + ' ZIP and city rules.', get: Object.assign({ rate: idRaw }, back) };
    if (idRaw === 'new') {
      if (data.rates.length >= tax.MAX_RATES) return { type: 'error', text: 'The shop can have at most ' + tax.MAX_RATES + ' tax rates.', get: back };
      ok(await st.transaction(rateOps(st, r.rate, nextOrder, 0)), 'tax rate add');
    } else {
      const old = data.rates.find((x) => String(x.id) === idRaw && x.cls === cls);
      if (!old) return { type: 'error', text: 'That tax rate does not exist.', get: back };
      const x = r.rate;
      const ops = [
        st.upd('taxRates', { tax_rate_id: old.id }, { tax_rate_country: x.country, tax_rate_state: x.state, tax_rate: x.rate, tax_rate_name: x.name, tax_rate_priority: x.priority, tax_rate_compound: x.compound ? 1 : 0, tax_rate_shipping: x.shipping ? 1 : 0 }),
        st.del('taxLocations', { tax_rate_id: old.id }),
      ];
      for (const c of x.postcodes) ops.push(st.ins('taxLocations', { location_code: c, tax_rate_id: old.id, location_type: 'postcode' }));
      for (const c of x.cities) ops.push(st.ins('taxLocations', { location_code: c, tax_rate_id: old.id, location_type: 'city' }));
      ok(await st.transaction(ops), 'tax rate save');
    }
    await tax.refresh(rp);
    return { type: 'success', text: idRaw === 'new' ? 'Rate added.' : 'Rate saved.', get: back };
  }
  if (action === 'rate_delete') {
    const old = data.rates.find((x) => String(x.id) === f.one(post, 'rate_id', 12) && x.cls === cls);
    if (!old) return { type: 'error', text: 'That tax rate does not exist.', get: back };
    ok(await st.transaction([st.del('taxLocations', { tax_rate_id: old.id }), st.del('taxRates', { tax_rate_id: old.id })]), 'tax rate delete');
    await tax.refresh(rp);
    return { type: 'success', text: 'Rate "' + old.name + ' ' + old.rate + '%" deleted.', get: back };
  }
  if (action === 'rates_import') {
    const rows = parseCsv(String(post.csv || '').slice(0, 400000));
    if (rows.length && /country/i.test(rows[0][0] || '')) rows.shift();
    if (!rows.length) return { type: 'error', text: 'Nothing was imported: paste at least one row.', get: back };
    if (rows.length > IMPORT_MAX) return { type: 'error', text: 'Nothing was imported: at most ' + IMPORT_MAX + ' rows at a time.', get: back };
    // Same rate already there (or twice in the paste): skipped, so importing an export again doesn't double the list.
    const keyOf = (r) => [r.country, r.state, Number(r.rate).toFixed(4), r.name, Number(r.priority), r.compound ? 1 : 0, r.shipping ? 1 : 0, r.postcodes.map(postcodes.clean).sort().join(';'), r.cities.map((c) => String(c).toUpperCase()).sort().join(';')].join('|');
    const have = new Set(data.rates.filter((x) => x.cls === cls).map(keyOf));
    let skipped = 0;
    const list = [];
    for (let i = 0; i < rows.length; i++) {
      const c = rows[i].map((x) => String(x).trim());
      const rowCls = c[9] === undefined || c[9] === '' ? cls : tax.slug(unformula(c[9]));
      if (rowCls !== cls) return { type: 'error', text: 'Nothing was imported. Row ' + (i + 1) + ' is for another tax class (' + c[9] + '); import it on that class\'s page.', get: back };
      const r = readRate({ country: c[0], state: c[1], postcodes: (c[2] || '').replace(/;/g, '\n'), cities: unformula(c[3] || '').replace(/;/g, '\n'), rate: c[4], name: unformula(c[5]), priority: c[6], compound: c[7] === '1' ? '1' : '', shipping: c[8] === '1' ? '1' : '' }, cls);
      if (r.error) return { type: 'error', text: 'Nothing was imported. Row ' + (i + 1) + ': ' + r.error, get: back };
      const k = keyOf(r.rate);
      if (have.has(k)) { skipped++; continue; }
      have.add(k);
      list.push(r.rate);
    }
    if (!list.length) return { type: 'success', text: 'Nothing new to import: all ' + skipped + ' rows are already there.', get: back };
    if (data.rates.length + list.length > tax.MAX_RATES) return { type: 'error', text: 'Nothing was imported: the shop can have at most ' + tax.MAX_RATES + ' tax rates.', get: back };
    const adding = list.reduce((n, r) => n + r.postcodes.length + r.cities.length, 0);
    if (locCount + adding > tax.MAX_LOCATIONS) return { type: 'error', text: 'Nothing was imported: all rates together can have at most ' + tax.MAX_LOCATIONS + ' ZIP and city rules.', get: back };
    // In chunks (one transaction each): a failure part way is reported with how many were added.
    let added = 0;
    for (let i = 0; i < list.length; i += CHUNK) {
      const ops = [];
      for (const [j, r] of list.slice(i, i + CHUNK).entries()) {
        const at = ops.length;
        ops.push(...rateOps(st, r, nextOrder + i + j, at));
      }
      const res = await st.transaction(ops);
      if (res && res.error) {
        await tax.refresh(rp);
        await rp.log('tax import stopped after ' + added + ' rows: ' + String(res.error).slice(0, 200), 'error');
        return { type: 'error', text: added + ' of ' + list.length + ' rows were imported, then saving failed. See Tools › Logs; import the remaining rows again.', get: back };
      }
      added += Math.min(CHUNK, list.length - i);
    }
    await tax.refresh(rp);
    return { type: 'success', text: added + ' rates imported' + (skipped ? ', ' + skipped + ' already there skipped' : '') + '.', get: back };
  }
  return { type: 'error', text: 'Unknown action.' };
}

module.exports = { render, save, parseCsv, readRate };
