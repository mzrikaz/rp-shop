// Generation counters for shared caches: a clear writes a new generation and readers build their key with it,
// so a value a request was still building when the data changed lands under a key nobody reads.
// A bump writes a fresh time-based value (no incr: some backends don't create a missing key), so an evicted
// counter never brings back an old generation. A missing counter (first use or evicted) gets a fresh one at once,
// so no copy cached under an earlier generation is read again; a failed read uses 0 for this request.
// Read once per request per name; a bump in the same request updates it.
const GROUP = 'rp-shop';
const NAMES = Object.freeze({ settings: 'gen:settings', gateways: 'gen:gateways', pages: 'gen:pages', cats: 'gen:cats' });

let seen = { rid: null, values: {} };

function current(rp) {
  const rid = (rp.request() || {}).id || null;
  if (!rid || seen.rid !== rid) seen = { rid, values: {} };
  return seen;
}

async function key(rp, name, base) {
  const memo = current(rp);
  if (memo.rid && name in memo.values) return base + '@' + memo.values[name];
  let g = 0;
  try {
    g = Number(await rp.cache.get(NAMES[name], GROUP)) || 0;
    if (!g) g = await bump(rp, name);
  } catch (e) { g = 0; }
  if (memo.rid) memo.values[name] = g;
  return base + '@' + g;
}

// Returns the new generation (0 when the write failed).
async function bump(rp, name) {
  const g = Date.now() * 1000 + Math.floor(Math.random() * 1000);
  const memo = current(rp);
  try {
    await rp.cache.set(NAMES[name], g, { group: GROUP, ttl: 0 });
    if (memo.rid) memo.values[name] = g;
    return g;
  } catch (e) {
    delete memo.values[name]; // the readers' TTL clears it
    return 0;
  }
}

module.exports = { key, bump };
