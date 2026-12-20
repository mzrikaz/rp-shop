// Carts (Cart buying mode): own table `carts`, one row per cart. A guest's cart is found by its random token
// (cookie rp_rp-shop__cart, HttpOnly); a signed-in customer's by user_id, so it follows them across devices.
// A guest cart is merged into the customer's on their next cart read after signing in. Kept 30 days.
// Cookie rp_rp-shop__count (readable by scripts) holds only the item count for the menu badge.
const { rowsOf, ok } = require('./util.js');

const TABLE = 'carts';
const KEEP_SECONDS = 30 * 86400;
const MAX_LINES = 50;
const MAX_QTY = 999;
const TOKEN_RE = /^[A-Za-z0-9]{24,40}$/;
const NO_PAGES = { affectsPages: false };
const now = () => Math.floor(Date.now() / 1000);

async function ensure(rp) {
  ok(await rp.db.createTable(TABLE, { token: 'string', user_id: 'int', items: 'json', updated: 'int' }, ['token', 'user_id', 'updated']), 'create carts table');
}
// First use after an update (no activation run): create the table, then try again.
async function withTable(rp, op) {
  const r = await op();
  if (!(r && r.error)) return r;
  await ensure(rp);
  return op();
}

// [{id, qty}]: whole numbers, one line per product, bounded.
function clean(items) {
  const out = new Map();
  for (const it of Array.isArray(items) ? items : []) {
    const id = Number(it && it.id);
    const qty = Math.floor(Number(it && it.qty));
    if (!Number.isSafeInteger(id) || id <= 0 || !(qty > 0)) continue;
    out.set(id, Math.min(MAX_QTY, (out.get(id) || 0) + qty));
    if (out.size >= MAX_LINES) break;
  }
  return [...out].map(([id, qty]) => ({ id, qty }));
}

function itemsOf(row) {
  if (!row) return [];
  let v = row.items;
  if (typeof v === 'string') {
    try { v = JSON.parse(v); } catch (e) { v = []; }
  }
  return clean(v);
}

const count = (items) => items.reduce((n, it) => n + it.qty, 0);

async function setCountCookie(rp, items) {
  const n = count(items);
  const have = String(rp.getCookie('count') || '');
  if (n > 0 && have !== String(n)) await rp.setCookie('count', String(n), { maxAge: KEEP_SECONDS, httpOnly: false });
  else if (n === 0 && have) await rp.setCookie('count', '', { maxAge: -1, httpOnly: false });
}

// Old carts go, at most once a day (one indexed delete; no scheduled job needed).
async function prune(rp) {
  if (await rp.cache.get('carts-pruned', 'rp-shop')) return;
  await rp.cache.set('carts-pruned', 1, { group: 'rp-shop', ttl: 86400 });
  await withTable(rp, () => rp.db.delete(TABLE, { updated: { '<': now() - KEEP_SECONDS } }, NO_PAGES));
}

// The visitor's cart: {row (or null), items}. userId: the signed-in customer (0 for guests).
async function read(rp, userId) {
  const token = String(rp.getCookie('cart') || '');
  const guestRow = TOKEN_RE.test(token) ? rowsOf(await withTable(rp, () => rp.db.select(TABLE, { token, user_id: 0 }, { limit: 1 })))[0] : null;
  if (!userId) {
    // No guest cart for this browser (signed out after the cart moved to the account, or expired): stale cookies go.
    if (!guestRow) await forget(rp);
    return { row: guestRow || null, items: itemsOf(guestRow) };
  }
  let row = rowsOf(await withTable(rp, () => rp.db.select(TABLE, { user_id: userId }, { orderBy: 'updated', order: 'DESC', limit: 1 })))[0] || null;
  if (guestRow) {
    // Signed in with a guest cart in this browser: its products join the customer's cart. One transaction, and the
    // guest row must still be there (expect 1), so two tabs can't merge it twice.
    const items = clean([...itemsOf(row), ...itemsOf(guestRow)]);
    const t = Math.max(now(), (Number(row && row.updated) || 0) + 1);
    if (row) {
      const r = await rp.db.transaction([
        { op: 'db_delete', table: TABLE, where: { id: guestRow.id, user_id: 0 }, expect: 1, affects_pages: false },
        { op: 'db_update', table: TABLE, set: { items, updated: t }, where: { id: row.id, updated: row.updated }, expect: 1, affects_pages: false },
      ]);
      if (r && r.error) return readUser(rp, userId);
      // The guest token's row is gone: drop its cookie so later reads skip the lookup.
      await rp.setCookie('cart', '', { maxAge: -1 });
      row = Object.assign({}, row, { items, updated: t });
    } else {
      // Adopted, with a new token: a token planted before sign-in stops working.
      const fresh = newToken(rp);
      const r = await rp.db.transaction([{ op: 'db_update', table: TABLE, set: { user_id: userId, token: fresh, updated: t }, where: { id: guestRow.id, user_id: 0 }, expect: 1, affects_pages: false }]);
      if (r && r.error) return readUser(rp, userId);
      await rp.setCookie('cart', fresh, { maxAge: KEEP_SECONDS });
      row = Object.assign({}, guestRow, { user_id: userId, token: fresh, updated: t });
    }
    await setCountCookie(rp, items);
    return { row, items };
  }
  return { row, items: itemsOf(row) };
}

// Item count of this visitor's carts (guest cookie's + signed-in customer's), read only: no merge, no cookies, no
// writes (safe on any page). For the rpshop_cart_count filter.
async function peek(rp, userId) {
  const token = String(rp.getCookie('cart') || '');
  const guest = TOKEN_RE.test(token) ? rowsOf(await rp.db.select(TABLE, { token, user_id: 0 }, { limit: 1 }))[0] : null;
  const mine = userId ? rowsOf(await rp.db.select(TABLE, { user_id: userId }, { orderBy: 'updated', order: 'DESC', limit: 1 }))[0] : null;
  return count(clean([...itemsOf(mine), ...itemsOf(guest)]));
}

// A signed-in customer's cart, no merging (after a lost merge race).
async function readUser(rp, userId) {
  const row = rowsOf(await withTable(rp, () => rp.db.select(TABLE, { user_id: userId }, { orderBy: 'updated', order: 'DESC', limit: 1 })))[0] || null;
  return { row, items: itemsOf(row) };
}

function newToken(rp) {
  const token = rp.randomToken(32).replace(/[^A-Za-z0-9]/g, '').slice(0, 32);
  if (!TOKEN_RE.test(token)) throw new Error('cart token');
  return token;
}

// Saves the cart (new row and cookie when there is none yet). Empty items delete the row.
async function write(rp, cart, items, userId) {
  const list = clean(items);
  await prune(rp);
  if (cart.row) {
    // Only if unchanged since read (a paid order may have just taken products out). updated always moves forward.
    const where = { id: cart.row.id, updated: cart.row.updated };
    const op = list.length
      ? { op: 'db_update', table: TABLE, set: { items: list, updated: Math.max(now(), (Number(cart.row.updated) || 0) + 1) }, where, expect: 1, affects_pages: false }
      : { op: 'db_delete', table: TABLE, where, expect: 1, affects_pages: false };
    const r = await rp.db.transaction([op]);
    if (r && r.error) throw new Error('cart changed meanwhile');
  } else if (list.length) {
    const token = newToken(rp);
    ok(await withTable(rp, () => rp.db.insert(TABLE, { token, user_id: userId || 0, items: list, updated: now() }, NO_PAGES)), 'new cart');
    await rp.setCookie('cart', token, { maxAge: KEEP_SECONDS });
  }
  await setCountCookie(rp, list);
  return list;
}

// Once an order is paid its products leave the cart it came from (order meta _rps_cart = token, _rps_cart_items =
// what was ordered): products added later stay. userId: the order's customer (their cart if the token moved on
// sign-in). An emptied cart row is deleted.
// The write only lands if the cart is unchanged since it was read (updated); else read again, at most 3 tries.
async function takeOut(rp, token, ordered, userId) {
  const less = new Map(clean(ordered).map((it) => [it.id, it.qty]));
  for (let i = 0; i < 3; i++) {
    let row = TOKEN_RE.test(String(token || '')) ? rowsOf(await withTable(rp, () => rp.db.select(TABLE, { token: String(token) }, { limit: 1 })))[0] : null;
    if (!row && userId) row = (await readUser(rp, userId)).row;
    if (!row) return;
    const left = itemsOf(row).map((it) => ({ id: it.id, qty: it.qty - (less.get(it.id) || 0) })).filter((it) => it.qty > 0);
    const where = { id: row.id, updated: row.updated };
    const op = left.length
      ? { op: 'db_update', table: TABLE, set: { items: left, updated: Math.max(now(), (Number(row.updated) || 0) + 1) }, where, expect: 1, affects_pages: false }
      : { op: 'db_delete', table: TABLE, where, expect: 1, affects_pages: false };
    const r = await rp.db.transaction([op]);
    if (!(r && r.error)) return;
  }
  throw new Error('cart kept changing');
}

// This browser forgets its cart cookies (after signing out the next person on a shared device sees nothing).
async function forget(rp) {
  if (rp.getCookie('cart')) await rp.setCookie('cart', '', { maxAge: -1 });
  if (rp.getCookie('count')) await rp.setCookie('count', '', { maxAge: -1, httpOnly: false });
}

module.exports = { ensure, read, peek, write, clean, count, setCountCookie, takeOut, forget, TOKEN_RE, TABLE };
