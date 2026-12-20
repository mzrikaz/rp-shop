// Shipping zones as WooCommerce stores them: zones (zone_order), zone locations (country, continent, state "CC:ST",
// postcode), zone methods (tables: store-tables.js, WooCommerce's or RP Shop's own), and each method's settings in the
// option woocommerce_<method_id>_<instance_id>_settings. Zone 0 ("Everywhere else") has no row: its methods use zone_id 0.
// Read through the object cache (1 hour), checked against a revision option every save changes (the cache may be one
// memory per worker, so a refill in the admin's worker alone would not reach checkout). Method options are read with
// php.readStrict: the core hands them back as PHP-serialized text (before 0.17.3 every method read as defaults).
const { toCents, rowsOf, missingTable, logOnce } = require('./util.js');
const store = require('./store-tables.js');
const { continentOf } = require('./continents.js');
const { readStrict } = require('./php.js');
const postcodes = require('./postcodes.js');

const GROUP = 'rp-shop';
const KEY = 'shipping-zones-v3';
// woocommerce_ name: the core never stored rp_shop_shipping_rev (0.21.3), so other copies kept old zones until the TTL.
const REV = 'woocommerce_rpshop_shipping_rev';
// Long: every admin write forgets and re-warms it (settings-shipping.js); the TTL only covers edits made elsewhere.
const TTL = 3600;
const MAX_ZONES = 100;
const MAX_LOCATIONS = 5000;
const MAX_METHODS = 100;
// Methods RP Shop charges for; others (local_pickup, add-on methods) are kept but never offered.
const KINDS = ['flat_rate', 'free_shipping'];
const KEEP = ['title', 'cost', 'requires', 'min_amount', 'ignore_discounts', 'tax_status'];
const PLAIN_COST = /^\s*\d*(?:[.,]\d+)?\s*$/;
// Shown by the screen and the AI tools when readAll() found zone tables missing (only with a half-present WooCommerce
// set, store-tables.js 'broken'; a fresh install has RP Shop's own tables).
const NO_TABLES_TEXT = 'This site has no WooCommerce shipping tables, so shipping zones cannot be saved. Every order ships free.';
const PARTIAL_TABLES_TEXT = 'Some WooCommerce shipping tables are missing, so zones cannot be saved and no order can be placed until all three exist.';
const tablesText = (data) => (data.storeProblem ? data.storeProblem : data.partial ? PARTIAL_TABLES_TEXT : NO_TABLES_TEXT);
// Customers, when only some tables exist (not about their country).
const NO_SHIPPING_SETUP = 'Sorry, shipping is not set up correctly, so we cannot take this order. Please contact us.';

// A stored amount in cents; null when it can't be read safely (formula, "1,000" that may be a thousands separator).
function amount(v, decimals) {
  const t = str(v).trim();
  if (t === '') return 0;
  if (!PLAIN_COST.test(t)) return null;
  if (decimals !== 3 && /^\d+,\d{3}$/.test(t)) return null;
  return toCents(t.replace(',', '.'), decimals);
}

const optionName = (methodId, instance) => 'woocommerce_' + methodId + '_' + Number(instance) + '_settings';
const str = (v) => (v === undefined || v === null ? '' : String(v));
// WooCommerce shipping-class costs on a flat rate (class_cost_<id>, no_class_cost).
const hasClassCosts = (obj) => Object.keys(obj).some((k) => /^class_cost_\d+$/.test(k) && str(obj[k]).trim() !== '') || str(obj.no_class_cost).trim() !== '';

// Plain data only (cached as JSON): {zones: [{id, name, order, locations: [{code, type}], methods: [...]}]}, zone 0 last.
// noTables: a site that never had WooCommerce has no zone tables: no zones, shipping free (offered() any: false);
// zones can't be saved until the tables exist (callers refuse writes).
async function readAll(rp) {
  const st = await store.open(rp);
  const zr = await st.select('zones', {}, { orderBy: 'zone_order', order: 'asc', limit: MAX_ZONES });
  const lr = await st.select('locations', {}, { orderBy: 'location_id', order: 'asc', limit: MAX_LOCATIONS + 1 });
  const zones = rowsOf(zr, 'shipping zones');
  const locs = rowsOf(lr, 'shipping zone locations');
  // More rows than we read: a zone could lose all its regions and catch every country, so its zones are marked broken.
  let cut = locs.length > MAX_LOCATIONS;
  if (cut) locs.length = MAX_LOCATIONS;
  if (cut) await logOnce(rp, 'zone-regions-cut', 'shipping: more than ' + MAX_LOCATIONS + ' zone regions; zones are not used at checkout until some are removed', 'warning');
  const mr = await st.select('methods', {}, { orderBy: 'method_order', order: 'asc', limit: MAX_METHODS + 1 });
  const methods = rowsOf(mr, 'shipping methods');
  const gone = [zr, lr, mr].filter(missingTable).length;
  // Writes need a complete source: a broken one refuses them even when these three exist.
  const noTables = gone > 0 || !st.ready;
  // Some but not all: zones without regions or methods would charge wrong prices, so nobody can order (fail closed,
  // offered() checks partial first).
  const partial = gone > 0 && gone < 3;
  if (partial) {
    cut = true;
    await logOnce(rp, 'partial-zone-tables', 'shipping: some WooCommerce shipping tables are missing; no zone is used at checkout until all three exist', 'warning');
  }
  // More methods than we read: some zone would lose prices, so no zone is used (fail closed, as with regions).
  const tooMany = methods.length > MAX_METHODS;
  if (tooMany) {
    methods.length = MAX_METHODS;
    await logOnce(rp, 'zone-methods-cut', 'shipping: more than ' + MAX_METHODS + ' shipping methods; zones are not used at checkout until some are removed', 'warning');
  }
  const byZone = new Map();
  let anyMissing = false;
  const list = zones
    .map((z) => ({ id: Number(z.zone_id), name: str(z.zone_name), order: Number(z.zone_order) || 0, locations: [], methods: [] }))
    // As WooCommerce: zone_order, then zone_id.
    .sort((a, b) => a.order - b.order || a.id - b.id);
  list.push({ id: 0, name: 'Everywhere else', order: Number.MAX_SAFE_INTEGER, locations: [], methods: [] });
  for (const z of list) byZone.set(z.id, z);
  for (const l of locs) {
    const z = byZone.get(Number(l.zone_id));
    if (z) z.locations.push({ code: str(l.location_code), type: str(l.location_type) });
  }
  for (const m of methods) {
    const z = byZone.get(Number(m.zone_id));
    // The method id becomes part of an option name: only plain ids.
    if (!z || !/^[a-z0-9_]{1,50}$/.test(str(m.method_id))) continue;
    // One option per method (no bulk option read in the SDK): bounded by MAX_METHODS, and checkout reads the cached copy.
    const raw = await rp.getOption(optionName(m.method_id, m.instance_id));
    // Unreadable stored settings never read as "free" or "0": the method is marked and never offered.
    const parsed = readStrict(raw);
    const missing = raw === undefined || raw === null || raw === false || raw === '';
    // A flat rate with no stored settings (or a host error, which looks the same) would charge 0: not offered until
    // saved. Free shipping keeps WooCommerce's default (always free), as WooCommerce does.
    // (Also a flat rate whose stored map has no cost at all.)
    const unreadable = parsed === null || (str(m.method_id) === 'flat_rate' && !Object.prototype.hasOwnProperty.call(parsed || {}, 'cost'));
    if (missing) anyMissing = true;
    if (unreadable) await logOnce(rp, 'method-unreadable:' + str(m.method_id) + ':' + Number(m.instance_id), 'shipping: settings of method ' + str(m.method_id) + ':' + Number(m.instance_id) + (missing ? ' are missing' : ' cannot be read') + '; it is not offered', 'warning');
    const obj = parsed || Object.create(null);
    const settings = { unreadable, missing, stored_keys: Object.keys(obj).length };
    for (const k of KEEP) settings[k] = str(obj[k]);
    // Shipping-class costs (WooCommerce) are not charged here: such a method is never offered (never undercharge).
    settings.class_costs = hasClassCosts(obj);
    z.methods.push({ instance_id: Number(m.instance_id), method_id: str(m.method_id), order: Number(m.method_order) || 0, enabled: Number(m.is_enabled) === 1, settings });
  }
  for (const z of list) z.methods.sort((a, b) => a.order - b.order || a.instance_id - b.instance_id);
  if (tooMany) cut = true;
  return { zones: list, cut, methods: methods.length, anyMissing, noTables, partial, storeProblem: st.ready ? '' : store.brokenText(st) };
}

// One option read per call: the cached copy counts only when it was made for the current revision.
async function load(rp) {
  const rev = str(await rp.getOption(REV));
  const hit = await rp.cache.get(KEY, GROUP);
  if (hit && Array.isArray(hit.zones) && hit.rev === rev) return hit;
  const data = await readAll(rp);
  data.rev = rev;
  await rp.cache.set(KEY, data, { group: GROUP, ttl: ttlFor(data) });
  return data;
}

// A missing option may have been a failed read (it looks the same): keep such a copy one minute only.
// No zone tables: one minute too, so tables added later (an import) count quickly.
const ttlFor = (data) => (data.anyMissing || data.noTables ? 60 : TTL);

// Host calls answer {error} instead of throwing: surface it. (Only errors: an unchanged or missing option may answer
// false, as in WordPress; writes that matter are read back.)
function hostOk(r, what) {
  if (r && typeof r === 'object' && r.error) throw new Error(what + ': ' + String(r.error).slice(0, 200));
  return r;
}

const forget = async (rp) => hostOk(await rp.cache.delete(KEY, GROUP), 'shipping cache delete');
// After an admin write: a new revision (every worker's copy goes stale) and a fresh copy here.
async function refresh(rp) {
  const rev = String(Date.now()) + '-' + rp.randomToken(6);
  hostOk(await rp.updateOption(REV, rev), 'shipping revision');
  const data = await readAll(rp);
  data.rev = rev;
  hostOk(await rp.cache.set(KEY, data, { group: GROUP, ttl: ttlFor(data) }), 'shipping cache set');
  return data;
}

// As WooCommerce: a zone matches when one of its regions does (or it has none), and its postcode rules, if any, match
// (0.31.0: exact, wildcard and range rules, lib/postcodes.js; before, such a zone never matched).
function matches(z, country, state, continent, postcode) {
  const rules = z.locations.filter((l) => l.type === 'postcode').map((l) => postcodes.clean(l.code));
  if (rules.length && !postcodes.matches(rules, postcode)) return false;
  const regions = z.locations.filter((l) => l.type === 'country' || l.type === 'continent' || l.type === 'state');
  if (!regions.length) return true;
  return regions.some((l) => (l.type === 'country' && l.code === country) || (l.type === 'continent' && continent && l.code === continent) ||
    (l.type === 'state' && country && state && l.code === country + ':' + state));
}

const regional = (z) => z.locations.length > 0;

// The zone for an address: the first matching zone with regions (zone order), then the first zone without regions
// (it matches every address; WooCommerce would let it hide the zones below it), else zone 0.
function zoneFor(data, country, state, postcode) {
  const c = str(country).toUpperCase();
  const st = str(state).toUpperCase();
  const cont = continentOf(c);
  return data.zones.find((z) => z.id > 0 && regional(z) && matches(z, c, st, cont, postcode)) ||
    data.zones.find((z) => z.id > 0 && !regional(z)) || data.zones.find((z) => z.id === 0);
}

// A method's settings in cents; null when RP Shop can't charge it right (unknown kind, cost formula, class costs,
// an unreadable minimum: never read as 0, which would make shipping free for everyone).
function shape(m, decimals) {
  if (!KINDS.includes(m.method_id)) return null;
  const o = m.settings;
  if (o.unreadable) return null;
  const cost = m.method_id === 'flat_rate' ? amount(o.cost, decimals) : 0;
  const min = amount(o.min_amount, decimals);
  if (cost === null || min === null || (m.method_id === 'flat_rate' && o.class_costs)) return null;
  return {
    id: m.method_id + ':' + m.instance_id,
    method_id: m.method_id,
    instance_id: m.instance_id,
    title: o.title || (m.method_id === 'free_shipping' ? 'Free shipping' : 'Flat rate'),
    requires: o.requires,
    min_amount: min,
    ignore_discounts: o.ignore_discounts === 'yes',
    cost,
    taxable: m.method_id === 'flat_rate' && o.tax_status !== 'none',
  };
}

// What the store offers at an address: {any: false} when no zone has an enabled method (shipping stays free, as
// before zones were read), else {any: true, zone, methods: [shaped, in order]}.
async function offered(rp, s, country, state, postcode) {
  const data = await load(rp);
  if (data.partial) return { any: true, partial: true, zone: null, methods: [] };
  const any = data.zones.some((z) => z.methods.some((m) => m.enabled && KINDS.includes(m.method_id)));
  if (!any) return { any: false, zone: null, methods: [] };
  if (data.cut) return { any: true, zone: null, methods: [] };
  const zone = zoneFor(data, country, state, postcode);
  const methods = zone ? zone.methods.filter((m) => m.enabled).map((m) => shape(m, s.decimals)).filter(Boolean) : [];
  return { any: true, zone, methods };
}

module.exports = { NO_TABLES_TEXT, PARTIAL_TABLES_TEXT, NO_SHIPPING_SETUP, tablesText, load, readAll, forget, refresh, hostOk, amount, hasClassCosts, MAX_LOCATIONS, zoneFor, offered, shape, optionName, KINDS, PLAIN_COST, MAX_ZONES, MAX_METHODS };
