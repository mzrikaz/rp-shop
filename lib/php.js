// Reading WooCommerce option values: WordPress stored arrays as PHP-serialized text (a:N:{...});
// RustPress may hand them back decoded, as JSON text, or as that text. readValue() accepts all three.
// unserialize: strings and arrays of strings/ints/bools only; anything else returns null.
// Byte-based (lengths in the text are bytes). Bounded: 200 entries per array, 400 values, 20000 chars.

function utf8(str) {
  const out = [];
  for (const ch of String(str)) {
    const c = ch.codePointAt(0);
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return out;
}

function decodeBytes(bytes) {
  const pct = bytes.map((x) => '%' + x.toString(16).padStart(2, '0')).join('');
  try { return decodeURIComponent(pct); } catch (e) { return bytes.map((x) => String.fromCharCode(x)).join(''); }
}

function unserialize(text) {
  if (typeof text !== 'string' || text.length > 20000) return null;
  const b = utf8(text);
  let p = 0;
  let budget = 401;
  const readUntil = (ch) => {
    const s = p;
    while (p < b.length && b[p] !== ch) p++;
    if (p >= b.length) throw new Error('bad');
    const out = decodeBytes(b.slice(s, p));
    p++;
    return out;
  };
  // Every delimiter is checked: misaligned or foreign input fails (null) instead of parsing garbage.
  const expect = (c) => {
    if (b[p] !== c) throw new Error('bad');
    p++;
  };
  const count = () => {
    const s = readUntil(58);
    if (!/^\d{1,6}$/.test(s)) throw new Error('bad');
    return Number(s);
  };
  const SCALAR = { b: /^[01]$/, i: /^-?\d{1,20}$/, d: /^-?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?$|^-?INF$|^NAN$/ };
  const val = () => {
    if (--budget < 0 || p >= b.length) throw new Error('bad');
    const t = String.fromCharCode(b[p]);
    p++;
    if (t === 'N') {
      expect(59);
      return null;
    }
    expect(58);
    if (SCALAR[t]) {
      const v = readUntil(59);
      if (!SCALAR[t].test(v)) throw new Error('bad');
      return v;
    }
    if (t === 's') {
      const len = count();
      expect(34);
      if (p + len > b.length) throw new Error('bad');
      const v = decodeBytes(b.slice(p, p + len));
      p += len;
      expect(34);
      expect(59);
      return v;
    }
    if (t === 'a') {
      const n = count();
      if (n > 200) throw new Error('bad');
      expect(123);
      // No prototype: a "__proto__" key stays a plain key.
      const out = Object.create(null);
      for (let i = 0; i < n; i++) {
        const kt = String.fromCharCode(b[p]);
        if (kt !== 's' && kt !== 'i') throw new Error('bad');
        const k = val();
        out[String(k)] = val();
      }
      expect(125);
      return out;
    }
    throw new Error('bad');
  };
  try {
    const v = val();
    if (p !== b.length) return null;
    return v && typeof v === 'object' ? v : null;
  } catch (e) {
    return null;
  }
}

// Copy into a prototype-free object of text values (nested values dropped).
function flat(o) {
  const out = Object.create(null);
  for (const k of Object.keys(o).slice(0, 200)) {
    const v = o[k];
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out[k] = String(v);
  }
  return out;
}

// An option holding an array or map: always a flat object (empty when missing or unreadable).
function readValue(raw) {
  if (raw && typeof raw === 'object') return flat(raw);
  if (typeof raw !== 'string' || !raw) return Object.create(null);
  const t = raw.trim();
  if (/^a:\d/.test(t)) return flat(unserialize(t) || {});
  if ((t[0] === '{' || t[0] === '[') && t.length <= 20000) {
    try {
      const j = JSON.parse(t);
      return j && typeof j === 'object' ? flat(j) : Object.create(null);
    } catch (e) {
      return Object.create(null);
    }
  }
  return Object.create(null);
}

// Like readValue, but null when a stored value cannot be read (bad or foreign text, too long, only nested values):
// callers fail closed. {} when the option is missing or a valid empty map (a:0:{}, {}, []). (SDK getOption gives
// undefined on a host error too, so callers decide what "missing" means.)
function readStrict(raw) {
  if (raw === undefined || raw === null || raw === false || raw === '') return Object.create(null);
  let parsed = null;
  if (typeof raw === 'object') parsed = raw;
  else if (typeof raw === 'string') {
    const t = raw.trim();
    if (/^a:\d/.test(t)) parsed = unserialize(t);
    else if ((t[0] === '{' || t[0] === '[') && t.length <= 20000) {
      try { parsed = JSON.parse(t); } catch (e) { parsed = null; }
    }
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const v = flat(parsed);
  // Keys present but none readable (only nested values): not readable.
  if (Object.keys(parsed).length && !Object.keys(v).length) return null;
  return v;
}

// An option holding a list of strings (country codes): array of strings.
function readList(raw) {
  return Object.values(readValue(raw));
}

module.exports = { unserialize, readValue, readStrict, readList };
