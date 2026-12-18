// AI tools (site agents and MCP clients) for shipping zones: list them (read), and add, change or delete a zone or a
// method (ask: the owner approves each call). Every write goes through settings-shipping.js save(), with the same
// form-shaped input as Shop › Settings › Shipping, so the tools and the screen share one set of checks.
// Replies are short; server errors are logged and the agent gets a fixed text.
const zones = require('./shipping-zones.js');
const settings = require('./settings.js');
const { COUNTRIES } = require('./countries.js');
const { NAMES: CONTINENTS } = require('./continents.js');
const screen = require('./admin/settings-shipping.js');
const { centsToDecimal, parseMoney } = require('./util.js');

const MAX_METHODS_PER_CALL = 5;
const str = (v) => (v === undefined || v === null ? '' : String(v));
const fail = (error) => ({ ok: false, error });
const idOk = (v) => Number.isInteger(v) && v >= 0 && v < 1e10;
// Names are printed escaped everywhere, but keep them plain and short.
const plain = (v, max) => str(v).replace(/<[^>]*>/g, '').replace(/[<>\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

async function oops(rp, what, detail) {
  await rp.log('AI shipping tool, ' + what + ': ' + String(detail || '').slice(0, 300), 'error');
}

function regionOut(l) {
  if (l.type === 'country') return { type: 'country', code: l.code, name: COUNTRIES[l.code] || l.code };
  if (l.type === 'continent') return { type: 'continent', code: l.code, name: CONTINENTS[l.code] || l.code };
  return { type: l.type, code: l.code };
}

function methodOut(s, m) {
  const x = zones.shape(m, s.decimals);
  const o = m.settings;
  const out = { instance_id: m.instance_id, kind: m.method_id, title: o.title || screen.KIND_LABEL[m.method_id] || m.method_id, on: m.enabled, offered_at_checkout: !!(m.enabled && x) };
  if (m.method_id === 'flat_rate') out.cost = x ? centsToDecimal(x.cost, s.decimals) : str(o.cost);
  if (m.method_id === 'free_shipping') {
    out.free_when = o.requires || 'always';
    out.min_amount = x ? centsToDecimal(x.min_amount, s.decimals) : str(o.min_amount);
    out.ignore_discounts = o.ignore_discounts === 'yes';
  }
  return out;
}

async function listZones(rp) {
  const s = await settings.load(rp);
  const data = await zones.readAll(rp);
  return {
    ok: true,
    currency: s.currency,
    note: 'Customers get the methods of the first zone with a region matching their country, then a zone without regions, then zone 0 (Everywhere else). No method on anywhere: every order ships free.',
    limits_reached: !!data.cut && !data.partial,
    // No WooCommerce shipping tables (all: every order ships free; some: no order can be placed); saving zones is refused.
    ...(data.noTables ? { tables_missing: true, problem: zones.tablesText(data) } : {}),
    zones: data.zones.map((z) => ({ zone_id: z.id, name: z.name, regions: z.locations.map(regionOut), methods: z.methods.map((m) => methodOut(s, m)) })),
  };
}

// countries / continents -> the screen's region values; null on anything not in the fixed lists.
function regionValues(args) {
  const out = [];
  for (const k of ['countries', 'continents']) if (args[k] !== undefined && !Array.isArray(args[k])) return { error: k + ' must be a list of codes.' };
  // ASCII letters only before upper-casing ('ß'.toUpperCase() is 'SS').
  const code = (c) => (/^[A-Za-z]{2}$/.test(str(c)) ? str(c).toUpperCase() : '');
  for (const c of Array.isArray(args.countries) ? args.countries : []) {
    const k = code(c);
    if (!own(COUNTRIES, k)) return { error: 'Unknown country code: ' + plain(c, 10) + '. Use ISO codes like GB, LK, US.' };
    out.push('country:' + k);
  }
  for (const c of Array.isArray(args.continents) ? args.continents : []) {
    const k = code(c);
    if (!own(CONTINENTS, k)) return { error: 'Unknown continent code: ' + plain(c, 10) + '. Use AF, AN, AS, EU, NA, OC or SA.' };
    out.push('continent:' + k);
  }
  return { list: [...new Set(out)] };
}

const textOf = (r) => str(r && r.text);
// Booleans only when really boolean ("false" must never turn something on).
const bool = (v) => v === true || v === false;
const MONEY_LEN = 20;
const okOf = (r) => !!r && (r.type === 'success' || r.type === 'warning');

// An amount the screen will accept (same parseMoney), checked before anything is added so no stray method is left.
function moneyOk(v, decimals) {
  if (typeof v === 'number' && !(Number.isFinite(v) && v >= 0 && v < 1e10)) return false;
  if (typeof v !== 'number' && typeof v !== 'string') return false;
  const t = str(v).trim();
  if (t.length > MONEY_LEN) return false;
  const c = parseMoney(t, decimals);
  return c !== null && !Number.isNaN(c);
}

// Checks that need no stored data (before anything is added).
function methodArgsError(a, decimals) {
  if (a.kind !== undefined && !own(screen.KIND_LABEL, str(a.kind))) return 'kind must be flat_rate or free_shipping.';
  if (a.free_when !== undefined && !['always', 'min_amount', 'coupon', 'either', 'both'].includes(a.free_when)) return 'free_when must be one of always, min_amount, coupon, either, both.';
  for (const k of ['on', 'ignore_discounts']) if (a[k] !== undefined && !bool(a[k])) return k + ' must be true or false.';
  for (const k of ['cost', 'min_amount']) if (a[k] !== undefined && !moneyOk(a[k], decimals)) return k + ' must be a plain amount like 5 or 4.99 (at most ' + decimals + ' decimals).';
  if (a.kind === 'flat_rate' && (a.free_when !== undefined || a.min_amount !== undefined || a.ignore_discounts !== undefined)) return 'free_when, min_amount and ignore_discounts are only for free_shipping.';
  if (a.kind === 'free_shipping' && a.cost !== undefined) return 'cost is only for flat_rate.';
  return '';
}

// One method: add (no instance_id) then save; fields not given keep their stored values.
async function putMethod(rp, zoneId, a, decimals) {
  const bad = methodArgsError(a, decimals);
  if (bad) return fail(bad);
  const data = await zones.readAll(rp);
  const z = data.zones.find((x) => x.id === zoneId);
  if (!z) return fail('That shipping zone does not exist.');
  let instance = a.instance_id;
  if (instance === undefined) {
    if (!own(screen.KIND_LABEL, str(a.kind))) return fail('Give kind flat_rate or free_shipping to add a method.');
    const added = await screen.save(rp, { rps_action: 'method_add', zone: String(zoneId), method_id: a.kind });
    if (!okOf(added) || !added.instance) return fail(textOf(added) || 'The method was not added.');
    instance = added.instance;
  }
  const fresh = instance === a.instance_id ? data : await zones.readAll(rp);
  const m = (fresh.zones.find((x) => x.id === zoneId) || { methods: [] }).methods.find((x) => x.instance_id === instance);
  if (!m) return fail('That shipping method does not exist in this zone.');
  if (a.kind !== undefined && a.kind !== m.method_id) return fail('kind cannot be changed; delete the method and add another.');
  if (m.method_id === 'flat_rate' && (a.free_when !== undefined || a.min_amount !== undefined || a.ignore_discounts !== undefined)) return fail('free_when, min_amount and ignore_discounts are only for free_shipping.');
  if (m.method_id === 'free_shipping' && a.cost !== undefined) return fail('cost is only for flat_rate.');
  const o = m.settings;
  const p = 'm' + m.instance_id + '_';
  const post = { rps_action: 'method_save', zone: String(zoneId), instance: String(m.instance_id) };
  const on = a.on !== undefined ? a.on === true : m.enabled;
  if (on) post[p + 'enabled'] = '1';
  post[p + 'title'] = a.title !== undefined ? plain(a.title, 100) : o.title || screen.KIND_LABEL[m.method_id] || '';
  if (m.method_id === 'flat_rate') {
    post[p + 'cost'] = a.cost !== undefined ? str(a.cost) : str(o.cost);
  } else {
    const when = a.free_when !== undefined ? (a.free_when === 'always' ? '' : str(a.free_when)) : str(o.requires);
    post[p + 'requires'] = when;
    post[p + 'min_amount'] = a.min_amount !== undefined ? str(a.min_amount) : str(o.min_amount);
    if (a.ignore_discounts !== undefined ? a.ignore_discounts === true : o.ignore_discounts === 'yes') post[p + 'ignore_discounts'] = '1';
  }
  const r = await screen.save(rp, post);
  return okOf(r) ? { ok: true, instance_id: m.instance_id, message: textOf(r) } : fail(textOf(r) + (a.instance_id === undefined ? ' (The method was added, turned off; fix it with instance_id ' + m.instance_id + '.)' : ''));
}

async function saveZone(rp, args) {
  const name = plain(args.name, 200);
  if (!name) return fail('Give the zone a name.');
  const regions = regionValues(args);
  if (regions.error) return fail(regions.error);
  if (args.all_countries !== undefined && !bool(args.all_countries)) return fail('all_countries must be true or false.');
  if (args.all_countries === true && regions.list.length) return fail('Give countries or continents, or all_countries true, not both.');
  const { decimals } = await settings.load(rp);
  const isNew = args.zone_id === undefined;
  if (!isNew && (!idOk(args.zone_id) || args.zone_id === 0)) return fail('zone_id must be an existing zone (zone 0 has no name or regions).');
  if (args.methods !== undefined && !Array.isArray(args.methods)) return fail('methods must be a list.');
  const methods = Array.isArray(args.methods) ? args.methods : [];
  if (methods.length > MAX_METHODS_PER_CALL) return fail('At most ' + MAX_METHODS_PER_CALL + ' methods per call.');
  if (!isNew && methods.length) return fail('methods can only be given when adding a zone; use save_shipping_method for an existing zone.');
  for (const m of methods) {
    const one = m && typeof m === 'object' ? m : {};
    const bad = one.kind === undefined ? 'each method needs a kind.' : methodArgsError(one, decimals);
    if (bad) return fail('Nothing was saved. ' + bad);
  }
  const given = args.countries !== undefined || args.continents !== undefined;
  const data = await zones.readAll(rp);
  if (data.noTables) return fail(zones.tablesText(data));
  // Over the region limit the stored lists are read cut short: saving them back would lose regions.
  if (data.cut) return fail('Too many shipping regions or methods are stored; remove some in Shop › Settings › Shipping first.');
  // Names stay unique (any case): the id lookup after adding relies on it.
  const same = data.zones.find((z) => z.id > 0 && z.id !== args.zone_id && z.name.toLowerCase() === name.toLowerCase());
  if (same) return fail('A zone with this name exists (zone_id ' + same.id + ').');
  let values = regions.list;
  if (isNew) {
    // A zone without regions catches every country not in another zone: only on purpose.
    if (!values.length && args.all_countries !== true) return fail('Give countries or continents, or all_countries true for a zone that covers every other country.');
  } else {
    const z = data.zones.find((x) => x.id === args.zone_id);
    if (!z) return fail('That shipping zone does not exist.');
    if (args.all_countries === true && z.locations.some((l) => l.type !== 'country' && l.type !== 'continent')) return fail('This zone has state or postcode rules; remove them in Shop › Settings › Shipping first.');
    if (!given && args.all_countries !== true) {
      // Lists not given keep the stored regions (a rename never clears them).
      const kept = z.locations.filter((l) => l.type === 'country' || l.type === 'continent');
      const odd = kept.find((l) => !/^[A-Z]{2}$/.test(l.code) || !own(l.type === 'country' ? COUNTRIES : CONTINENTS, l.code));
      if (odd) return fail('This zone has a region RP Shop cannot edit (' + plain(odd.code, 20) + '); change it in Shop › Settings › Shipping.');
      values = kept.map((l) => l.type + ':' + l.code);
    }
    if (given && !values.length && args.all_countries !== true) return fail('Clearing all regions makes this zone cover every other country: also pass all_countries true.');
  }
  const r = await screen.save(rp, { rps_action: 'zone_save', zone: isNew ? 'new' : String(args.zone_id), zone_name: name, 'regions[]': values });
  if (!okOf(r)) return fail(textOf(r));
  let zoneId = isNew ? Number(r.get && r.get.zone) || 0 : args.zone_id;
  if (isNew && !zoneId) {
    // The core gave no id back: the newest zone with this name is the one just made (names are unique here).
    const now = await zones.readAll(rp);
    zoneId = now.zones.filter((z) => z.id > 0 && z.name === name).reduce((n, z) => Math.max(n, z.id), 0);
  }
  const out = { ok: true, zone_id: zoneId, message: isNew ? 'Zone added.' : 'Zone saved.', methods: [] };
  if (!zoneId) return { ...out, ok: !methods.length, message: 'Zone added, but its id could not be read' + (methods.length ? '; its methods were not added. Call shipping_zones, then save_shipping_method.' : '; call shipping_zones.') };
  for (const m of methods) {
    let res;
    try {
      res = await putMethod(rp, zoneId, { ...(m && typeof m === 'object' ? m : {}), instance_id: undefined }, decimals);
    } catch (e) {
      await oops(rp, 'save_shipping_zone method', (e && e.message) || e);
      res = fail('This method failed. See Tools › Logs.');
    }
    out.methods.push(res);
  }
  const failed = out.methods.filter((x) => !x.ok).length;
  if (failed) return { ...out, ok: false, message: out.message + ' ' + failed + ' method(s) failed; see methods.' };
  return out;
}

async function saveMethod(rp, args) {
  if (!idOk(args.zone_id)) return fail('zone_id is required (0 = Everywhere else).');
  if (args.instance_id !== undefined && !(Number.isInteger(args.instance_id) && args.instance_id > 0)) return fail('instance_id must be a method id from shipping_zones.');
  return putMethod(rp, args.zone_id, args, (await settings.load(rp)).decimals);
}

async function deleteZone(rp, args) {
  if (!idOk(args.zone_id) || args.zone_id === 0) return fail('zone_id must be an existing zone (zone 0 cannot be deleted).');
  const data = await zones.readAll(rp);
  const z = data.zones.find((x) => x.id === args.zone_id);
  if (!z) return fail('That shipping zone does not exist.');
  if (str(args.confirm_name) !== z.name) return fail('confirm_name must equal the zone name.');
  const r = await screen.save(rp, { rps_action: 'zone_delete', zone: String(z.id), confirm: '1' });
  return okOf(r) ? { ok: true, message: textOf(r) } : fail(textOf(r));
}

async function deleteMethod(rp, args) {
  if (!idOk(args.zone_id) || !(Number.isInteger(args.instance_id) && args.instance_id > 0)) return fail('zone_id and instance_id are required.');
  const r = await screen.save(rp, { rps_action: 'method_delete', zone: String(args.zone_id), instance: String(args.instance_id), confirm: '1' });
  return okOf(r) ? { ok: true, message: textOf(r) } : fail(textOf(r));
}

const money$ = { type: ['string', 'number'], maxLength: MONEY_LEN, minimum: 0, maximum: 1e9, description: 'Plain amount like 5 or 4.99, in the store currency' };
const method$ = {
  type: 'object',
  additionalProperties: false,
  properties: {
    kind: { type: 'string', enum: ['flat_rate', 'free_shipping'], description: 'Needed when adding' },
    title: { type: 'string', minLength: 1, maxLength: 100, description: 'Name customers see' },
    on: { type: 'boolean', description: 'Offer it at checkout (new methods default to off)' },
    cost: { ...money$, description: 'flat_rate: one price per order' },
    free_when: { type: 'string', enum: ['always', 'min_amount', 'coupon', 'either', 'both'], description: 'free_shipping: condition' },
    min_amount: { ...money$, description: 'free_shipping: minimum order amount' },
    ignore_discounts: { type: 'boolean', description: 'free_shipping: count the minimum before coupons' },
  },
};
const codes$ = (d) => ({ type: 'array', maxItems: 300, items: { type: 'string', minLength: 2, maxLength: 2 }, description: d });

function register(rp) {
  const guard = (name, fn) => async (args) => {
    try { return await fn(rp, args && typeof args === 'object' ? args : {}); } catch (e) {
      await oops(rp, name, (e && e.message) || e);
      return fail('The tool failed. See Tools › Logs.');
    }
  };
  rp.registerAiTool('shipping_zones', {
    description: 'Shipping zones: each zone\'s id, name, regions and methods (id, kind, title, on, price or free condition, whether customers see it).',
    risk: 'read',
    ability: 'site',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  }, guard('shipping_zones', listZones));
  rp.registerAiTool('save_shipping_zone', {
    description: 'Add a shipping zone (no zone_id; may include up to ' + MAX_METHODS_PER_CALL + ' methods, which start off unless on: true) or change one (zone_id): countries and continents together replace all stored regions (give both to keep both); omit both to keep them. Amounts are in the store currency (see shipping_zones). Waits for the owner\'s approval.',
    risk: 'ask',
    ability: 'site',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        zone_id: { type: 'integer', minimum: 1 },
        name: { type: 'string', minLength: 1, maxLength: 200 },
        countries: codes$('ISO country codes, e.g. GB, LK'),
        continents: codes$('AF, AN, AS, EU, NA, OC, SA'),
        all_countries: { type: 'boolean', description: 'true: the zone has no regions and covers every country not in another zone' },
        methods: { type: 'array', maxItems: MAX_METHODS_PER_CALL, items: { ...method$, required: ['kind'] } },
      },
      required: ['name'],
    },
  }, guard('save_shipping_zone', saveZone));
  rp.registerAiTool('save_shipping_method', {
    description: 'Add a method to a zone (no instance_id; give kind) or change one (instance_id). zone_id 0 = Everywhere else. Fields not given keep their values. Waits for the owner\'s approval.',
    risk: 'ask',
    ability: 'site',
    inputSchema: { ...method$, properties: { ...method$.properties, zone_id: { type: 'integer', minimum: 0 }, instance_id: { type: 'integer', minimum: 1 } }, required: ['zone_id'] },
  }, guard('save_shipping_method', saveMethod));
  rp.registerAiTool('delete_shipping_zone', {
    description: 'Delete a shipping zone and its methods. confirm_name must equal the zone name. Waits for the owner\'s approval.',
    risk: 'ask',
    ability: 'site',
    inputSchema: { type: 'object', additionalProperties: false, properties: { zone_id: { type: 'integer', minimum: 1 }, confirm_name: { type: 'string', minLength: 1, maxLength: 200 } }, required: ['zone_id', 'confirm_name'] },
  }, guard('delete_shipping_zone', deleteZone));
  rp.registerAiTool('delete_shipping_method', {
    description: 'Delete one shipping method from a zone. Waits for the owner\'s approval.',
    risk: 'ask',
    ability: 'site',
    inputSchema: { type: 'object', additionalProperties: false, properties: { zone_id: { type: 'integer', minimum: 0 }, instance_id: { type: 'integer', minimum: 1 } }, required: ['zone_id', 'instance_id'] },
  }, guard('delete_shipping_method', deleteMethod));
}

module.exports = { register };
