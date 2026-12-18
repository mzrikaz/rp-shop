// Small shared helpers: money in integer cents, PHP-serialized values for WooCommerce meta, result checks.

// "8.99" -> 899. WooCommerce stores prices as decimal strings.
function toCents(v, decimals = 2) {
  const n = Number(String(v === undefined || v === null ? '' : v).replace(',', '.'));
  if (!isFinite(n)) return 0;
  return Math.round(n * Math.pow(10, decimals));
}

// 899 -> "8.99" (no thousands separator: for meta, gateways and hashes).
function centsToDecimal(c, decimals = 2) {
  const neg = c < 0;
  const s = String(Math.abs(Math.round(c))).padStart(decimals + 1, '0');
  const out = decimals > 0 ? s.slice(0, -decimals) + '.' + s.slice(-decimals) : s;
  return (neg ? '-' : '') + out;
}

// Minimal PHP serialize for the shapes WooCommerce order item meta uses (arrays of strings/numbers).
function phpSerialize(v) {
  if (v === null || v === undefined) return 'N;';
  if (typeof v === 'boolean') return 'b:' + (v ? 1 : 0) + ';';
  if (typeof v === 'number' && Number.isInteger(v)) return 'i:' + v + ';';
  if (typeof v === 'number') return 'd:' + v + ';';
  if (typeof v === 'string') return 's:' + utf8Length(v) + ':"' + v + '";';
  const entries = Array.isArray(v) ? v.map((x, i) => [i, x]) : Object.entries(v);
  return 'a:' + entries.length + ':{' + entries.map(([k, x]) => phpSerialize(typeof k === 'number' || /^\d+$/.test(k) ? Number(k) : String(k)) + phpSerialize(x)).join('') + '}';
}

function utf8Length(s) {
  let n = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0);
    n += c < 0x80 ? 1 : c < 0x800 ? 2 : c < 0x10000 ? 3 : 4;
  }
  return n;
}

// db_* calls return {error} instead of throwing.
function ok(r, what) {
  if (r && r.error) throw new Error(what + ': ' + r.error);
  return r;
}
// A table that doesn't exist: the core answers "There's no table ..." (declared tables); the database's own wording
// is matched too for the plugin's tables (store-tables.js recreates those). Reads treat it as empty.
// Only exact wordings: a column or expect error must never read as a missing table.
const NO_TABLE = /\bno table\b|\bno such table:|\bTable '[^']{1,200}' doesn't exist\b|\brelation "[^"]{1,200}" does not exist\b|\bundefined_table\b/i;
const missingTable = (r) => !!(r && r.error && NO_TABLE.test(String(r.error)));
const rowsOf = (r, what = 'select') => (missingTable(r) ? [] : (ok(r, what) && r.rows) || []);
// A log line at most once an hour per key (visitor-triggered problems: reloads must not flood the log).
async function logOnce(rp, key, message, level = 'error') {
  try {
    if ((await rp.cache.get('logged:' + key, 'rp-shop')) === 1) return;
    await rp.cache.set('logged:' + key, 1, { group: 'rp-shop', ttl: 3600 });
  } catch (e) { /* log it */ }
  await rp.log(message, level);
}
// db.count result as a number; a missing table counts 0.
const countOf = (r, what = 'count') => (missingTable(r) ? 0 : Number(ok(r, what).value) || 0);

// One value per request (thank-you url): replaced when the request changes, never grows.
function memo(rp, fn) {
  let id = null;
  let value;
  return async () => {
    const req = rp.request() || {};
    const rid = req.id || null;
    if (rid && rid === id) return value;
    // The promise is kept, so re-entry and parallel calls in one request share one run; a failure is not kept.
    id = rid;
    value = Promise.resolve().then(fn).catch((e) => { if (id === rid) id = null; throw e; });
    return value;
  };
}

// Money typed by staff ('12', '12.5', '12,50'): null when blank, NaN when not a plain amount with at most `decimals`
// decimals (no signs, no thousands separators); else int cents (same rounding as toCents).
function parseMoney(v, decimals = 2) {
  const s = String(v === undefined || v === null ? '' : v).trim();
  if (s === '') return null;
  const re = decimals > 0 ? new RegExp('^\\d{1,10}(?:[.,]\\d{1,' + decimals + '})?$') : /^\d{1,10}$/;
  return re.test(s) ? toCents(s, decimals) : NaN;
}

// Trimmed single-line text from a form field, capped.
function field(v, max = 200) {
  return String(v === undefined || v === null ? '' : v).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
}

// Email addresses: ASCII only, on purpose. Accented look-alikes (a@gmäil.com) would match a@gmail.com under the
// database's accent-insensitive collation and could pull someone else's orders into an account.
const EMAIL_RE = /^(?=.{6,254}$)[A-Za-z0-9._%+'-]{1,64}@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/;

// Checkout tab id from assets/checkout.js (rps_session): order meta _rps_session, recovery add-ons match on it.
const SESSION_RE = /^[A-Za-z0-9_-]{16,64}$/;

module.exports = { toCents, centsToDecimal, parseMoney, phpSerialize, ok, rowsOf, countOf, missingTable, logOnce, memo, field, EMAIL_RE, SESSION_RE };
