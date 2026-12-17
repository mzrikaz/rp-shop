// Reviews index: own table `reviews`, one row per review comment. The comment itself (WooCommerce style: a
// comment on the product, comment meta rating + verified) stays the record the owner moderates under Comments;
// this table makes the product page, averages and "already reviewed" checks one select each.
// approved mirrors the comment status (kept by the comment hooks in lib/reviews.js): 1 shown, 0 held / spam /
// trash, -1 deleted (the row stays so the same order can't review that product again).
const { rowsOf, ok, phpSerialize } = require('./util.js');

const TABLE = 'reviews';
const MAX_ROWS = 5000;

async function ensure(rp) {
  ok(await rp.db.createTable(TABLE, { comment_id: 'int', product_id: 'int', order_id: 'int', rating: 'int', approved: 'int', author: 'string', body: 'text', created: 'int' }, ['comment_id', 'product_id', 'order_id', 'approved']), 'create reviews table');
}
// First use after an update (no activation run): create the table, then try again.
async function withTable(rp, op) {
  const r = await op();
  if (!(r && r.error)) return r;
  await ensure(rp);
  return op();
}

const byComment = async (rp, commentId) => rowsOf(await withTable(rp, () => rp.db.select(TABLE, { comment_id: Number(commentId) }, { limit: 1 })))[0] || null;
// Product ids this order already has a review for (any status).
async function reviewedFor(rp, orderId) {
  const rows = rowsOf(await withTable(rp, () => rp.db.select(TABLE, { order_id: Number(orderId) }, { limit: 100 })));
  return new Set(rows.map((r) => Number(r.product_id)));
}

// Not visible until approved; affectsPages false (nothing shows yet).
async function add(rp, row) {
  ok(await withTable(rp, () => rp.db.insert(TABLE, Object.assign({ approved: 0, created: Math.floor(Date.now() / 1000) }, row), { affectsPages: false })), 'save review');
}

// Approved reviews of a product, newest first: {rows, total}.
async function page(rp, productId, n, per) {
  const where = { product_id: Number(productId), approved: 1 };
  const [list, count] = await Promise.all([
    withTable(rp, () => rp.db.select(TABLE, where, { orderBy: 'comment_id', order: 'desc', limit: per, offset: (n - 1) * per })),
    withTable(rp, () => rp.db.count(TABLE, where)),
  ]);
  return { rows: rowsOf(list), total: Number((count && count.value) || 0) };
}

// Average and counts from approved reviews, written to the product as WooCommerce keeps them
// (_wc_average_rating, _wc_review_count, _wc_rating_count), so sorting and themes read them.
async function summarise(rp, productId) {
  const pid = Number(productId);
  if (!(pid > 0)) return;
  const rows = rowsOf(await withTable(rp, () => rp.db.select(TABLE, { product_id: pid, approved: 1 }, { limit: MAX_ROWS })));
  const counts = {};
  let sum = 0;
  for (const r of rows) {
    const n = Math.min(5, Math.max(1, Number(r.rating) || 0));
    counts[n] = (counts[n] || 0) + 1;
    sum += n;
  }
  const avg = rows.length ? (sum / rows.length).toFixed(2) : '0';
  await rp.updatePostMeta(pid, '_wc_average_rating', avg);
  await rp.updatePostMeta(pid, '_wc_review_count', String(rows.length));
  await rp.updatePostMeta(pid, '_wc_rating_count', phpSerialize(counts));
}

// Comment approved / unapproved: page cache refreshed (affectsPages default), then the product summary.
async function setApproved(rp, commentId, approved) {
  const row = await byComment(rp, commentId);
  if (!row) return null;
  const want = approved ? 1 : 0;
  if (Number(row.approved) !== want) ok(await rp.db.update(TABLE, { id: row.id }, { approved: want }), 'review status');
  await summarise(rp, row.product_id);
  return row;
}

async function update(rp, commentId, fields) {
  const row = await byComment(rp, commentId);
  if (!row) return null;
  ok(await rp.db.update(TABLE, { id: row.id }, fields), 'review text');
  return row;
}

async function remove(rp, commentId) {
  const row = await byComment(rp, commentId);
  if (!row) return;
  ok(await rp.db.update(TABLE, { id: row.id }, { approved: -1 }), 'delete review');
  await summarise(rp, row.product_id);
}

// Sorting by rating orders by _wc_average_rating: products without it would drop out of that list, so every
// product gets 0 / 0 once (lib/reviews.js admin_init; product saves add it to new ones). Bounded: 500 products a
// run; returns {found, added}. Done when found < BACKFILL (nothing left after this run) or added is 0 (writes
// refused: never retry on every admin page).
const BACKFILL = 500;
async function backfill(rp) {
  const r = await rp.queryPosts({ post_type: 'product', post_status: ['publish', 'private', 'draft', 'pending', 'future'], posts_per_page: BACKFILL, meta_query: [{ key: '_wc_average_rating', compare: 'NOT EXISTS' }] }, { content: false, fields: 'ids' });
  const list = r.posts || [];
  let added = 0;
  for (const p of list) if (await markUnrated(rp, Number(p.id || p))) added++;
  return { found: list.length, added, done: list.length < BACKFILL || added === 0 };
}
async function markUnrated(rp, pid) {
  if (!(pid > 0)) return false;
  if (await rp.addPostMeta(pid, '_wc_average_rating', '0', true)) {
    await rp.addPostMeta(pid, '_wc_review_count', '0', true);
    return true;
  }
  return false;
}

module.exports = { backfill, markUnrated, ensure, byComment, reviewedFor, add, page, summarise, setApproved, update, remove, TABLE };
