// States / provinces per country, as WooCommerce: a dropdown where WooCommerce has a list (US, CA, IN...),
// hidden where it has none, a text field otherwise. Codes are WooCommerce's, so old orders match.
const DATA = require('./states-data.js');
const LOCALE = require('./address-locale.js');

const DEFAULT_LABEL = 'State / County';
let parsed = null;

// country -> [[code, name], ...] ([] = no states). Parsed once per process (fixed data, ~2000 entries).
function table() {
  if (parsed) return parsed;
  const out = Object.create(null);
  for (const [c, raw] of Object.entries(DATA)) {
    out[c] = raw ? raw.split('|').map((pair) => { const i = pair.indexOf('='); return [pair.slice(0, i), pair.slice(i + 1)]; }) : [];
  }
  parsed = out;
  return parsed;
}

// The state field for a country: {type: 'select'|'text'|'hidden', label, required, options?}.
function rules(country) {
  const c = String(country || '').toUpperCase();
  const list = table()[c];
  const loc = (LOCALE[c] && LOCALE[c].state) || {};
  const label = loc.label || DEFAULT_LABEL;
  if (loc.hidden || (list && !list.length)) return { type: 'hidden', label, required: false };
  if (list) return { type: 'select', label, required: loc.required !== false, options: list };
  // No list: free text. Optional on purpose (WooCommerce would require it by default; the old checkout had it
  // optional) unless WooCommerce's locale requires it for this country.
  return { type: 'text', label, required: loc.required === true };
}

// A submitted or saved value -> the WooCommerce code ('' when the country has no states). Accepts the code or
// the name (any case), so addresses typed before the dropdown existed still match. null = not in the list.
function normalise(country, value) {
  const r = rules(country);
  const v = String(value || '').trim();
  if (r.type === 'hidden') return '';
  if (r.type === 'text') return v;
  if (!v) return '';
  const low = v.toLowerCase();
  const hit = r.options.find(([code, name]) => code.toLowerCase() === low || name.toLowerCase() === low);
  return hit ? hit[0] : null;
}

// Display name for a stored code (the code itself when unknown, as WooCommerce).
function name(country, code) {
  const list = table()[String(country || '').toUpperCase()];
  const c = String(code || '');
  const hit = list && list.find(([k]) => k === c);
  return hit ? hit[1] : c;
}

module.exports = { rules, normalise, name };
