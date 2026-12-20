// Order and shipping tables: the only module that names them (AGENTS.md › Data › Store tables).
// One source per site, never mixed:
// - 'own': RP Shop's own tables (order_items, order_itemmeta, order_stats, shipping_zones, shipping_zone_locations,
//   shipping_zone_methods, tax_rates; the core stores them as p_rp_shop_<name>) with WooCommerce's columns. Chosen when
//   they exist, or created when none of WooCommerce's seven exist (fresh install).
// - 'woocommerce': all seven WooCommerce tables exist and the own ones don't (migrated site): used in place as before.
// - 'broken': some but not all WooCommerce tables and no own ones: missing ones read as empty, every write is refused
//   here (0.23.8's safe refusal; the admin screens say which are missing). Never creates own tables beside them.
//   Also (pending) none of the tables but shop_order posts exist and the request is a visitor's: an import or restore
//   may be under way, so only activation or an administrator creates the own tables.
// - 'conflict': own tables exist and WooCommerce tables with rows appeared too: reads stay on the own tables, every
//   write is refused, admins are told (never mixed, nothing deleted).
// Own tables have an `id` column instead of WooCommerce's key column (KEY): callers keep WooCommerce names
// (order_item_id, zone_id, instance_id, location_id, tax_rate_id) and this module translates where/orderBy and adds
// the WooCommerce name to every row read. Foreign keys (itemmeta.order_item_id, *.zone_id, stats.order_id) are plain
// columns in both. Nothing here writes to or drops a WooCommerce table except through the callers' WooCommerce-mode
// writes (same as 0.23.x).
const { ok, missingTable, logOnce } = require('./util.js');
const { ORDER_STATUSES } = require('./schema.js');

// KINDS: the set that decides the source (probe). taxLocations (0.31.0, postcode/city rules of tax rates) is used
// through the same handle but never decides the source: a WooCommerce site without it is not 'broken', and an own
// site made before 0.31.0 gets it created on first use (run() repairs) or on activation.
const KINDS = ['items', 'itemmeta', 'stats', 'zones', 'locations', 'methods', 'taxRates'];
const ALL = KINDS.concat(['taxLocations']);
const WC = {
  items: 'woocommerce_order_items', itemmeta: 'woocommerce_order_itemmeta', stats: 'wc_order_stats',
  zones: 'woocommerce_shipping_zones', locations: 'woocommerce_shipping_zone_locations', methods: 'woocommerce_shipping_zone_methods',
  taxRates: 'woocommerce_tax_rates', taxLocations: 'woocommerce_tax_rate_locations',
};
const OWN = {
  items: 'order_items', itemmeta: 'order_itemmeta', stats: 'order_stats',
  zones: 'shipping_zones', locations: 'shipping_zone_locations', methods: 'shipping_zone_methods', taxRates: 'tax_rates',
  taxLocations: 'tax_rate_locations',
};
// WooCommerce's key column per table; own tables use `id` for it. stats has none: order_id is a column in both.
const KEY = { items: 'order_item_id', itemmeta: 'meta_id', zones: 'zone_id', locations: 'location_id', methods: 'instance_id', taxRates: 'tax_rate_id', taxLocations: 'location_id' };
// Own table columns (WooCommerce's names) and indexes. Dates are 'YYYY-MM-DD HH:MM:SS' strings (sort and compare as
// text on every database). order_stats is created last: its presence means the set is complete (see probe).
const SCHEMA = [
  ['items', { order_item_name: 'text', order_item_type: 'string', order_id: 'int' }, ['order_id', 'order_item_type']],
  ['itemmeta', { order_item_id: 'int', meta_key: 'string', meta_value: 'text' }, ['order_item_id', 'meta_key']],
  ['zones', { zone_name: 'string', zone_order: 'int' }, ['zone_order']],
  ['locations', { zone_id: 'int', location_code: 'string', location_type: 'string' }, ['zone_id', 'location_type']],
  ['methods', { zone_id: 'int', method_id: 'string', method_order: 'int', is_enabled: 'int' }, ['zone_id', 'method_order']],
  ['taxRates', {
    tax_rate_country: 'string', tax_rate_state: 'string', tax_rate: 'string', tax_rate_name: 'string', tax_rate_priority: 'int',
    tax_rate_compound: 'int', tax_rate_shipping: 'int', tax_rate_order: 'int', tax_rate_class: 'string',
  }, ['tax_rate_class', 'tax_rate_order']],
  ['taxLocations', { location_code: 'string', tax_rate_id: 'int', location_type: 'string' }, ['tax_rate_id', 'location_type']],
  ['stats', {
    order_id: 'int', parent_id: 'int', date_created: 'string', date_created_gmt: 'string', date_paid: 'string', date_completed: 'string',
    num_items_sold: 'int', total_sales: 'float', tax_total: 'float', shipping_total: 'float', net_total: 'float',
    returning_customer: 'int', status: 'string', customer_id: 'int', payment_method: 'string',
  }, ['order_id', 'parent_id', 'status', 'date_created']],
];

const CACHE = { key: 'store-source', group: 'rp-shop' };
const SOURCES = ['own', 'woocommerce', 'broken', 'conflict'];
const CONFLICT_TEXT = 'RP Shop keeps this store\'s orders in its own tables, and WooCommerce tables with data now exist too (an import?). RP Shop never mixes the two, so new orders and shipping changes are refused until one set is removed. Nothing was changed or deleted.';
const PENDING_TEXT = 'This site has orders but none of the WooCommerce order tables. RP Shop creates its own tables when an administrator opens Shop › Orders or re-activates the plugin; until then orders are refused.';
const REFUSED = 'store tables incomplete';
const BROKEN_TEXT = 'Some WooCommerce tables are missing, so RP Shop cannot save orders or shipping zones. Restore the missing tables (or remove the remaining WooCommerce ones so RP Shop can create its own). Missing: ';

// Create the own tables (idempotent: the core keeps existing ones and their rows). Bounded: 8 fixed tables.
async function createOwn(rp) {
  for (const [kind, cols, idx] of SCHEMA) ok(await rp.db.createTable(OWN[kind], cols, idx), 'create table ' + OWN[kind]);
}

// WooCommerce tables that hold rows beside existing own tables (an import after a fresh start): never mixed, so
// writes are refused until someone decides. Bounded: 3 fixed tables. An unreadable one is logged and not counted.
const CONFLICT_KINDS = ['stats', 'items', 'zones'];
async function wcHasRows(rp) {
  for (const k of CONFLICT_KINDS) {
    const r = await rp.db.select(WC[k], {}, { limit: 1 });
    if (missingTable(r)) continue;
    if (r && r.error) { await logOnce(rp, 'store-conflict-check', 'store tables: ' + WC[k] + ' could not be read: ' + String(r.error).slice(0, 200), 'warning'); continue; }
    if (((r && r.rows) || []).length) return true;
  }
  return false;
}

// Orders already on the site (shop_order posts) while none of the tables exist: an import or a restore in progress.
// Tables are then created only by activation or an administrator's request, never by a visitor's.
async function hasOrderPosts(rp) {
  let r;
  // A failed check counts as "has orders" (the safe side: no visitor-made tables), logged once an hour.
  try { r = await rp.queryPosts({ post_type: ['shop_order', 'shop_order_refund'], post_status: ORDER_STATUSES.map(([s]) => s).concat(['publish', 'draft', 'private', 'trash']), posts_per_page: 1 }, { content: false }); } catch (e) {
    await logOnce(rp, 'store-order-posts', 'store tables: existing orders could not be checked: ' + String((e && e.message) || e).slice(0, 200), 'warning');
    return true;
  }
  return Number(r && r.found_posts) > 0 || ((r && r.posts) || []).length > 0;
}

// {source, missing, pending?}. Probes: own order_stats (1 select; then 3 for wcHasRows); if absent, the 7 WooCommerce
// tables (1 select each). Other database errors throw (never cached, never treated as missing). create: may make the
// own tables (activation, administrators; visitors only on a site without orders).
async function probe(rp, create) {
  const own = await rp.db.select(OWN.stats, {}, { limit: 1 });
  if (!missingTable(own)) {
    ok(own, OWN.stats);
    return (await wcHasRows(rp)) ? { source: 'conflict', missing: [] } : { source: 'own', missing: [] };
  }
  const missing = [];
  for (const k of KINDS) {
    const r = await rp.db.select(WC[k], {}, { limit: 1 });
    if (missingTable(r)) missing.push(WC[k]);
    else ok(r, WC[k]);
  }
  if (!missing.length) return { source: 'woocommerce', missing };
  if (missing.length < KINDS.length) return { source: 'broken', missing };
  // Fresh install: none of WooCommerce's tables. One-time creation (idempotent: two first requests at once both
  // succeed; own-table creation doesn't touch the page cache).
  if (!create && (await hasOrderPosts(rp)) && !(await canCreate(rp))) return { source: 'broken', missing, pending: true };
  await createOwn(rp);
  return { source: 'own', missing: [] };
}

async function canCreate(rp) {
  try { return !!(await rp.currentUserCan('manage_woocommerce')); } catch (e) { return false; }
}

// Cached 10 min (own/woocommerce) or 1 min (broken: repairs count soon). Cleared on activation (setup) and when
// own tables are (re)created by repair(). Tables added or dropped outside RP Shop have no event: the TTL covers them.
async function decide(rp, create = false) {
  try {
    const hit = await rp.cache.get(CACHE.key, CACHE.group);
    if (hit && SOURCES.includes(hit.source) && Array.isArray(hit.missing) && !(hit.pending && (create || (await canCreate(rp))))) return hit;
  } catch (e) { /* probe */ }
  const d = await probe(rp, create);
  try { await rp.cache.set(CACHE.key, d, { group: CACHE.group, ttl: d.source === 'own' || d.source === 'woocommerce' ? 600 : 60 }); } catch (e) { /* probed again next time */ }
  return d;
}

// One decision per request (shared by every caller in it; holds no visitor data).
let memoId = null;
let memoValue = null;
function source(rp) {
  const rid = (rp.request() || {}).id || null;
  if (rid && rid === memoId && memoValue) return memoValue;
  memoId = rid;
  memoValue = decide(rp).catch((e) => { if (memoId === rid) { memoId = null; memoValue = null; } throw e; });
  return memoValue;
}

// Own tables gone while cached as 'own' (removed by hand): recreate, then retry the call. At most once a minute
// site-wide (a failing createTable must not cost every request 7 writes); otherwise the call's error stands.
async function repair(rp) {
  const gate = await rp.rateLimit('rp-shop:store-repair', 1, 60);
  if (gate && gate.allowed === false) return false;
  await logOnce(rp, 'store-repair', 'store tables: an RP Shop table was missing; creating the set again', 'warning');
  await createOwn(rp);
  try { await rp.cache.delete(CACHE.key, CACHE.group); } catch (e) { /* TTL */ }
  return true;
}

// Writes need a real where: an empty one, or one with an undefined/NaN value (dropped by JSON), would hit every row.
const unsafeWhere = (w) => !w || typeof w !== 'object' || !Object.keys(w).length ||
  Object.values(w).some((v) => v === undefined || (typeof v === 'number' && Number.isNaN(v)));
const UNSAFE = { error: 'store tables: unsafe where (empty or undefined value)' };

function toOwnWhere(kind, where) {
  const k = KEY[kind];
  if (!k || !where || !Object.prototype.hasOwnProperty.call(where, k)) return where;
  const out = Object.assign({}, where);
  out.id = out[k];
  delete out[k];
  return out;
}

// A handle for one request: table names, key translation, row aliases, write refusal in 'broken'.
function handle(rp, d) {
  // 'conflict' reads RP Shop's own tables (its orders stay visible) and writes nothing.
  const own = d.source === 'own' || d.source === 'conflict';
  const broken = d.source === 'broken' || d.source === 'conflict';
  const name = (kind) => {
    if (!ALL.includes(kind)) throw new Error('unknown store table ' + kind);
    return own ? OWN[kind] : WC[kind];
  };
  const keyOf = (kind) => KEY[kind] || null;
  const where = (kind, w) => (own ? toOwnWhere(kind, w || {}) : w || {});
  const orderBy = (kind, col) => (own && col && col === KEY[kind] ? 'id' : col);
  const alias = (kind, r) => {
    if (!own || !KEY[kind] || !r || !Array.isArray(r.rows)) return r;
    for (const row of r.rows) row[KEY[kind]] = row.id;
    return r;
  };
  // Own mode: a missing own table is recreated once and the call retried.
  const run = async (fn) => {
    const r = await fn();
    // Only a plain 'own' site repairs (conflict/broken never create tables from a call).
    if (d.source !== 'own' || !missingTable(r)) return r;
    return (await repair(rp)) ? fn() : r;
  };
  const refuse = () => ({ error: REFUSED + ' (' + d.source + (d.missing.length ? ', missing: ' + d.missing.join(', ') : '') + ')' });
  const guard = (w) => { if (unsafeWhere(w)) throw new Error(UNSAFE.error); return w; };
  // A transaction op with an unsafe where fails the whole transaction before it runs.
  const opsSafe = (ops) => Array.isArray(ops) && ops.every((o) => o && (o.op === 'db_insert' || !unsafeWhere(o.where)));
  return {
    source: d.source,
    missing: d.missing.slice(),
    pending: !!d.pending,
    ready: !broken,
    name,
    key: keyOf,
    select: async (kind, w, o = {}) => alias(kind, await run(() => rp.db.select(name(kind), where(kind, w), Object.assign({}, o, { orderBy: orderBy(kind, o.orderBy) })))),
    count: (kind, w) => run(() => rp.db.count(name(kind), where(kind, w))),
    insert: (kind, row, o) => (broken ? refuse() : run(() => rp.db.insert(name(kind), row, o))),
    update: (kind, w, set, o) => (broken ? refuse() : unsafeWhere(w) ? UNSAFE : run(() => rp.db.update(name(kind), where(kind, w), set, o))),
    delete: (kind, w, o) => (broken ? refuse() : unsafeWhere(w) ? UNSAFE : run(() => rp.db.delete(name(kind), where(kind, w), o))),
    // Transaction ops on these tables; '$N.id' references work on both sources (the inserted row's key).
    ins: (kind, row) => ({ op: 'db_insert', table: name(kind), row }),
    upd: (kind, w, set, expect) => Object.assign({ op: 'db_update', table: name(kind), where: where(kind, guard(w)), set }, expect === undefined ? {} : { expect }),
    del: (kind, w) => ({ op: 'db_delete', table: name(kind), where: where(kind, guard(w)) }),
    transaction: (ops) => (broken ? refuse() : !opsSafe(ops) ? UNSAFE : run(() => rp.db.transaction(ops))),
  };
}

// The handle for this request. Throws only on database errors other than a missing table.
async function open(rp) {
  return handle(rp, await source(rp));
}

// Activation: decide now (creates the own tables on a fresh install) and drop an older cached decision.
async function setup(rp) {
  try { await rp.cache.delete(CACHE.key, CACHE.group); } catch (e) { /* probe anyway */ }
  memoId = null;
  memoValue = null;
  const d = await decide(rp, true);
  if (d.source === 'broken' || d.source === 'conflict') await rp.log('store tables: ' + brokenText(d), 'error');
  return d;
}

// Admin-facing explanation of a refused source (s: handle or decision).
function brokenText(s) {
  if (s.source === 'conflict') return CONFLICT_TEXT;
  if (s.pending) return PENDING_TEXT;
  return BROKEN_TEXT + (s.missing || []).join(', ') + '.';
}
const isRefused = (e) => String((e && e.message) || e || '').includes(REFUSED);

module.exports = { open, setup, brokenText, isRefused, REFUSED, OWN, WC, KEY, KINDS };
