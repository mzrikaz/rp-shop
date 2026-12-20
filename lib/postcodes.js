// Postcode / ZIP rules as WooCommerce reads them (wc_postcode_location_matcher, wc_normalize_postcode), for shipping
// zones and tax rates. Codes are compared upper case with spaces and dashes removed ("90210-1234" -> "902101234").
//   90210          exact
//   902*           starts with (one * at the end only, as WooCommerce builds its wildcards; no regular expression)
//   90210...90299  numeric range (both ends numbers; a postcode with letters falls in a range only when the ends have
//                  its length and it sorts between them)
// parse() reports the rules it can't use (so a mistyped rule never silently widens a rate or zone to everyone).
// Bounded: at most 1000 rules per zone or rate, each up to 40 characters.
const MAX_RULES = 1000;

const clean = (v) => String(v === undefined || v === null ? '' : v).toUpperCase().replace(/[\s-]+/g, '').trim();

// Rules typed by staff (lines, ';' or ','): {rules, bad} (bad: what was typed and can't be used; more than MAX_RULES
// is reported as bad too).
function parse(text) {
  const rules = [];
  const bad = [];
  const seen = new Set();
  // macOS and phones turn "..." into one "…" character.
  for (const raw of String(text || '').replace(/…/g, '...').split(/[\n;,]+/)) {
    const typed = String(raw).trim();
    if (!typed) continue;
    const r = clean(typed);
    const ok = r.length <= 40 && (/^[A-Z0-9]+\*?$/.test(r) || /^[A-Z0-9]+\.\.\.[A-Z0-9]+$/.test(r));
    if (!ok) { bad.push(typed.slice(0, 40)); continue; }
    if (seen.has(r)) continue;
    if (rules.length >= MAX_RULES) { bad.push('more than ' + MAX_RULES + ' rules'); break; }
    seen.add(r);
    rules.push(r);
  }
  return { rules, bad };
}

// Does one rule match a cleaned postcode? Linear time.
function one(rule, pc) {
  if (!pc) return false;
  const dots = rule.indexOf('...');
  if (dots > 0) {
    const a = rule.slice(0, dots);
    const b = rule.slice(dots + 3);
    if (/^\d+$/.test(a) && /^\d+$/.test(b) && /^\d+$/.test(pc)) {
      const n = Number(pc);
      return n >= Math.min(Number(a), Number(b)) && n <= Math.max(Number(a), Number(b));
    }
    if (a.length === b.length && pc.length === a.length) return pc >= (a < b ? a : b) && pc <= (a < b ? b : a);
    return false;
  }
  if (rule.endsWith('*')) return pc.startsWith(rule.slice(0, -1));
  return rule === pc;
}

// Any rule matches? (no rules: the caller decides what "no rules" means). A US ZIP+4 ("90210-1234") also matches
// rules written for its 5-digit ZIP.
function matches(rules, postcode) {
  const pc = clean(postcode);
  const zip5 = /^\d{9}$/.test(pc) ? pc.slice(0, 5) : '';
  return (rules || []).some((r) => one(r, pc) || (zip5 !== '' && one(r, zip5)));
}

module.exports = { parse, matches, clean, MAX_RULES };
