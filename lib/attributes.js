// Product attributes as WooCommerce stores them: parent meta _product_attributes (PHP-serialized map
// slug -> {name, value: 'A | B', position, is_visible, is_variation, is_taxonomy}); a variation's choice is its
// meta attribute_<slug> ('' = any value). Global attributes (is_taxonomy, pa_*) keep their values as terms of the
// parent; RP Shop reads their choices from the variations and shows term slugs as words (no global editor).
// Each parsed entry keeps its stored form (raw) so the editor rewrites only what staff changed.
const { unserialize } = require('./php.js');
const { phpSerialize, field } = require('./util.js');

const MAX_ATTRS = 5; // rows in the editor
const MAX_VAR_ATTRS = 10; // attributes a variation may be made from (more: not sold, see complete())
const MAX_VALUES = 100;
const VALUE_LEN = 200;
const SLUG_RE = /^[a-z0-9_-]{1,28}$/;
// Stored keys: WooCommerce's sanitize_title output, percent-encoded for non-Latin names. Never starting with
// '_': the key becomes an order item meta key next to _qty, _line_total...
const KEY_RE = /^(pa_)?[a-z0-9%][a-z0-9%_-]{0,199}$/;

// WooCommerce's sanitize_title for a new attribute name (ASCII letters, digits, dashes), max 28 chars.
function slugOf(name) {
  return String(name || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 28);
}

// 'large-pack' -> 'Large pack' (global attribute values are stored as term slugs).
const words = (slug) => { const t = String(slug || '').replace(/[-_]+/g, ' ').trim(); return t ? t[0].toUpperCase() + t.slice(1) : ''; };

const flag = (v) => String(v) === '1' || v === true;

// The stored map (or {}); raw: serialized text, a decoded object, or empty.
function rawMap(raw) {
  let o = raw;
  if (typeof o === 'string') o = o.trim() ? unserialize(o.trim()) : null;
  return o && typeof o === 'object' && !Array.isArray(o) ? o : {};
}

// Stored but not readable (too long, unknown shape): treated as "has options we can't read", never as empty.
function unreadable(raw) {
  if (raw === undefined || raw === null) return false;
  if (typeof raw === 'string') return raw.trim() !== '' && raw.trim() !== 'a:0:{}' && !Object.keys(rawMap(raw)).length;
  return typeof raw !== 'object' || Array.isArray(raw) && raw.length > 0;
}

// -> [{key, name, values, variation, taxonomy, visible, position, raw}] by position. list.skipped counts
// entries used for variations that could not be read (unknown key shape): such products are not sold.
function parse(raw) {
  const o = rawMap(raw);
  const out = [];
  let skipped = unreadable(raw) ? 1 : 0;
  for (const k of Object.keys(o).slice(0, 50)) {
    const a = o[k];
    if (!a || typeof a !== 'object') continue;
    const key = String(k).toLowerCase();
    if (!KEY_RE.test(key)) { if (flag(a.is_variation)) skipped++; continue; }
    const taxonomy = flag(a.is_taxonomy);
    const name = taxonomy ? words(key.replace(/^pa_/, '')) : field(a.name, 200) || words(key);
    const values = taxonomy ? [] : String(a.value || '').split('|').map((v) => field(v, VALUE_LEN)).filter(Boolean);
    if (values.length > MAX_VALUES && flag(a.is_variation)) skipped++;
    out.push({ key, name, values: values.slice(0, MAX_VALUES), variation: flag(a.is_variation), taxonomy, visible: String(a.is_visible) !== '0', position: Number(a.position) || 0, raw: a });
  }
  out.sort((a, b) => a.position - b.position);
  out.skipped = skipped;
  return out;
}

// One new or edited local attribute in WooCommerce's shape (other stored fields of an edited one are kept).
function entry(a, base) {
  return Object.assign({}, base || {}, { name: a.name, value: a.values.join(' | '), position: a.position, is_visible: a.visible ? 1 : 0, is_variation: a.variation ? 1 : 0, is_taxonomy: 0 });
}

// The whole map -> serialized _product_attributes.
const serialize = (map) => phpSerialize(map);

// The attributes variations are made from (only when every one could be read: see complete()).
const forVariations = (attrs) => (complete(attrs) ? attrs.filter((a) => a.variation) : []);

// Can RP Shop sell this product's variations exactly? Every variation attribute read, at most MAX_VAR_ATTRS.
const complete = (attrs) => !attrs.skipped && attrs.filter((a) => a.variation).length <= MAX_VAR_ATTRS;

// Does the parent's data say "variable"? Any stored entry used for variations counts, even one RP Shop can't
// read, so such a product is never sold as a simple product at its parent price.
const looksVariable = (raw) => unreadable(raw) || Object.values(rawMap(raw)).some((a) => a && typeof a === 'object' && flag(a.is_variation));

// A variation's display value for one attribute: '' (any) stays ''; local values as stored; global slugs as words.
const display = (a, v) => (!v ? '' : a.taxonomy ? words(v) : String(v));

module.exports = { parse, rawMap, unreadable, entry, serialize, forVariations, complete, looksVariable, display, slugOf, words, MAX_ATTRS, MAX_VAR_ATTRS, MAX_VALUES, VALUE_LEN, SLUG_RE, KEY_RE };
