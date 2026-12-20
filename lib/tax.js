// Tax rates as WooCommerce keeps and applies them (WC_Tax): rates in the tax rates table (country, state, rate %, name,
// priority, compound, shipping, order, class), their postcode and city rules in the tax rate locations table, extra
// classes in WooCommerce's wc_tax_rate_classes table (WooCommerce 3.7+) or the woocommerce_tax_classes option.
// matched(): the rates for an address and tax class (get_matched_tax_rates): country and state empty or equal, postcode
// and city rules empty or matching; sorted as sort_rates_callback (priority, then a set country before any, a set
// state before any, more postcode rules first, more city rules first, then the rate's order); ONE rate per priority.
// calc(): the tax of an amount for those rates, exclusive (calc_exclusive_tax: regular rates on the price, compound
// ones on the price plus the regular taxes) or inclusive (calc_inclusive_tax). Each rate's tax is rounded half up to
// the store's minor units (as PHP's round, after clearing floating point noise).
// Rates are cached as zones are (shipping-zones.js): object cache, checked against a revision option every save
// changes, and kept once per request (a quote with several tax classes reads them once).
const store = require('./store-tables.js');
const postcodes = require('./postcodes.js');
const { rowsOf, missingTable, logOnce } = require('./util.js');

const GROUP = 'rp-shop';
const KEY = 'tax-rates-v2';
const REV = 'woocommerce_rpshop_tax_rev';
const TTL = 3600;
const MAX_RATES = 5000;
const MAX_LOCATIONS = 50000;
const NO_TAX_TABLE = 'Sorry, we cannot work out the tax for this order. Please contact us.';

// WooCommerce's class slugs: '' standard, others from the class names ("Reduced rate" -> reduced-rate).
const slug = (name) => String(name || '').toLowerCase().trim().replace(/[^a-z0-9\s-]/g, '').replace(/\s+/g, '-').replace(/-+/g, '-').slice(0, 100);
// Half up, without floating point noise (34.4999999 is 34.5 here, as PHP rounds it).
const roundHalf = (x) => Math.round(Math.round(x * 1e6) / 1e6);

async function readAll(rp) {
  const st = await store.open(rp);
  const rr = await st.select('taxRates', {}, { orderBy: 'tax_rate_order', order: 'asc', limit: MAX_RATES + 1 });
  if (!st.ready || missingTable(rr)) return { ok: false, why: st.ready ? 'the tax rates table is missing (' + st.name('taxRates') + ')' : store.brokenText(st), rates: [], classes: [] };
  const rows = rowsOf(rr, 'tax rates');
  const lr = await st.select('taxLocations', {}, { orderBy: 'location_id', order: 'asc', limit: MAX_LOCATIONS + 1 });
  // No locations table yet (an older store, or WooCommerce without it): rates without postcode/city rules still apply.
  const locs = missingTable(lr) ? [] : rowsOf(lr, 'tax rate locations');
  // WooCommerce 3.7+ keeps its extra classes in a table (the option is gone there).
  let classes = [];
  if (st.source === 'woocommerce') {
    const cr = await rp.db.select('wc_tax_rate_classes', {}, { orderBy: 'tax_rate_class_id', order: 'asc', limit: 50 });
    if (!missingTable(cr) && !(cr && cr.error)) classes = ((cr && cr.rows) || []).map((r) => ({ slug: String(r.slug || ''), name: String(r.name || r.slug || '') })).filter((c) => c.slug);
  }
  const cut = rows.length > MAX_RATES || locs.length > MAX_LOCATIONS;
  const byId = new Map();
  const rates = rows.slice(0, MAX_RATES).map((r) => {
    const x = {
      id: Number(r.tax_rate_id),
      country: String(r.tax_rate_country || '').toUpperCase(),
      state: String(r.tax_rate_state || '').toUpperCase(),
      rate: Number(r.tax_rate) || 0,
      name: String(r.tax_rate_name || 'Tax').slice(0, 100),
      priority: Number(r.tax_rate_priority) || 1,
      compound: Number(r.tax_rate_compound) === 1,
      shipping: Number(r.tax_rate_shipping) === 1,
      order: Number(r.tax_rate_order) || 0,
      cls: String(r.tax_rate_class || ''),
      postcodes: [],
      cities: [],
    };
    byId.set(x.id, x);
    return x;
  });
  for (const l of locs.slice(0, MAX_LOCATIONS)) {
    const x = byId.get(Number(l.tax_rate_id));
    if (!x) continue;
    const code = String(l.location_code || '').toUpperCase().trim().slice(0, 200);
    if (!code) continue;
    if (l.location_type === 'postcode') x.postcodes.push(postcodes.clean(code));
    else if (l.location_type === 'city') x.cities.push(code);
  }
  return { ok: true, cut, rates, classes };
}

// Once per request (several tax classes in one quote), then the object cache against the revision.
let memoId = null;
let memoValue = null;
async function load(rp) {
  const rid = ((rp.request && rp.request()) || {}).id || null;
  if (rid && rid === memoId && memoValue) return memoValue;
  const rev = String((await rp.getOption(REV)) || '');
  let data = null;
  try {
    const hit = await rp.cache.get(KEY, GROUP);
    if (hit && Array.isArray(hit.rates) && hit.rev === rev) data = hit;
  } catch (e) { data = null; }
  if (!data) {
    data = await readAll(rp);
    data.rev = rev;
    try { await rp.cache.set(KEY, data, { group: GROUP, ttl: data.ok ? TTL : 60 }); } catch (e) { /* read again */ }
  }
  if (rid) { memoId = rid; memoValue = data; }
  return data;
}

// After an admin write: a new revision (every copy goes stale) and a fresh copy.
async function refresh(rp) {
  const rev = String(Date.now()) + '-' + rp.randomToken(6);
  await rp.updateOption(REV, rev);
  try { await rp.cache.delete(KEY, GROUP); } catch (e) { /* revision covers it */ }
  memoId = null;
  memoValue = null;
  return load(rp);
}

// WC_Tax::sort_rates_callback: priority; a set country, then state, before "any"; more postcode, then city rules
// first; then the rate's order.
function byWooOrder(x, y) {
  return x.priority - y.priority ||
    (!x.country) - (!y.country) || x.country.localeCompare(y.country) ||
    (!x.state) - (!y.state) || x.state.localeCompare(y.state) ||
    y.postcodes.length - x.postcodes.length ||
    y.cities.length - x.cities.length ||
    x.order - y.order || x.id - y.id;
}

// The rates for an address and class: {rates: [...]} or {error}. a: {country, state, postcode, city}.
// A class that no longer exists counts as standard (as WooCommerce reads an unknown class).
async function matched(rp, s, a, cls) {
  if (!s.calc_taxes) return { rates: [] };
  const data = await load(rp);
  if (!data.ok) {
    await logOnce(rp, 'no-tax-table', 'tax: taxes are on but ' + data.why + '; orders are refused until this is fixed or taxes are off');
    return { error: NO_TAX_TABLE };
  }
  // More rates or rules than read: a rate could lose its postcode rules and apply everywhere. Refuse (never mischarge).
  if (data.cut) {
    await logOnce(rp, 'tax-cut', 'tax: more than ' + MAX_RATES + ' rates or ' + MAX_LOCATIONS + ' postcode/city rules; orders are refused until some are removed');
    return { error: NO_TAX_TABLE };
  }
  if (!data.rates.length) {
    await logOnce(rp, 'no-tax-rates', 'tax: taxes are on but there are no tax rates (Shop › Settings › Tax); no tax is charged', 'warning');
    return { rates: [] };
  }
  const known = classes(s, data).some((k) => k.slug === String(cls || ''));
  const c = known ? String(cls || '') : '';
  const country = String(a.country || '').toUpperCase();
  const state = String(a.state || '').toUpperCase();
  const city = String(a.city || '').toUpperCase().trim();
  const fits = data.rates.filter((r) => r.cls === c &&
    (!r.country || r.country === country) &&
    (!r.state || r.state === state) &&
    (!r.postcodes.length || postcodes.matches(r.postcodes, a.postcode)) &&
    (!r.cities.length || r.cities.includes(city)));
  fits.sort(byWooOrder);
  const out = [];
  const used = new Set();
  for (const r of fits) {
    if (used.has(r.priority)) continue;
    used.add(r.priority);
    out.push(r);
  }
  return { rates: out };
}

// Tax per rate on an amount (minor units): {taxes: {rateId: cents}, total}. inclusive: the amount includes the taxes.
function calc(amount, rates, inclusive) {
  const taxes = {};
  if (!rates.length || !amount) return { taxes, total: 0 };
  const regular = rates.filter((r) => !r.compound);
  const compound = rates.filter((r) => r.compound);
  if (!inclusive) {
    let pre = 0;
    for (const r of regular) {
      const t = (amount * r.rate) / 100;
      taxes[r.id] = roundHalf(t);
      pre += t;
    }
    // Compound rates on the price plus the regular taxes (WooCommerce's pre-compound total, worked out once).
    for (const r of compound) taxes[r.id] = roundHalf(((amount + pre) * r.rate) / 100);
  } else {
    // calc_inclusive_tax: compound rates come off first (last applied first), then the regular ones share the rest.
    let nonCompound = amount;
    for (const r of compound.slice().reverse()) {
      const t = nonCompound - nonCompound / (1 + r.rate / 100);
      taxes[r.id] = roundHalf(t);
      nonCompound -= t;
    }
    const sum = regular.reduce((n, r) => n + r.rate, 0);
    for (const r of regular) taxes[r.id] = roundHalf((r.rate / 100 / (1 + sum / 100)) * nonCompound);
  }
  return { taxes, total: Object.values(taxes).reduce((n, v) => n + v, 0) };
}

// Tax classes [{slug, name}], standard first: WooCommerce's table (migrated stores), else the option (one name per
// line), plus any class a rate uses (never an orphaned rate). data: from load() (optional).
function classes(s, data) {
  const out = [{ slug: '', name: 'Standard' }];
  const add = (sl, name) => { if (sl && !out.some((c) => c.slug === sl)) out.push({ slug: sl, name: String(name || sl).slice(0, 60) }); };
  const fromTable = data && Array.isArray(data.classes) ? data.classes : [];
  if (fromTable.length) for (const c of fromTable.slice(0, 20)) add(c.slug, c.name);
  else for (const name of String(s.tax_classes || '').split(/\r?\n/).map((x) => x.trim()).filter(Boolean).slice(0, 20)) add(slug(name), name);
  if (data && Array.isArray(data.rates)) for (const r of data.rates) add(r.cls, r.cls);
  return out;
}

module.exports = { load, readAll, refresh, matched, calc, classes, slug, roundHalf, NO_TAX_TABLE, MAX_RATES, MAX_LOCATIONS };
