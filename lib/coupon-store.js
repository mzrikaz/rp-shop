// Coupons in WooCommerce's format (shop_coupon post: code = title, description = excerpt; meta as coupons.js reads
// it). Admin only: Shop › Coupons (lib/admin/coupons-page.js). Posts go through rp.api (the core's only way to
// create posts); meta through updatePostMeta (coupon meta is not REST-registered).
const { field } = require('./util.js');

const LIVE = ['publish', 'draft', 'pending', 'private', 'future'];
// Every key the form writes (usage_count only on create).
const WRITE = ['discount_type', 'coupon_amount', 'date_expires', 'usage_limit', 'usage_limit_per_user', 'minimum_amount', 'maximum_amount', 'customer_email', 'individual_use', 'free_shipping', 'exclude_sale_items', 'product_ids', 'exclude_product_ids'];
// Kept but not editable here; coupons.js refuses coupons that use them.
const UNSUPPORTED = ['product_categories', 'exclude_product_categories', 'limit_usage_to_x_items'];
const META = WRITE.concat(['usage_count'], UNSUPPORTED);
const CODE_RE = /^[A-Za-z0-9_-]{1,50}$/;
const SCAN = 500;

const errText = (e) => String((e && e.message) || e).slice(0, 300);

// One coupon (any status but trash, or trash when asked), with meta. null when missing.
async function get(rp, id, withTrash = false) {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) return null;
  const r = await rp.queryPosts({ post_type: 'shop_coupon', post__in: [n], post_status: withTrash ? LIVE.concat('trash') : LIVE, posts_per_page: 1 }, { metaKeys: META, content: false });
  const p = (r.posts || [])[0];
  return p ? { id: Number(p.id), code: String(p.title || ''), status: String(p.status || ''), description: String(p.excerpt || ''), date: p.date, meta: p.meta || p } : null;
}

// Another coupon (not trashed, drafts included) with this code, ignoring case? Core search first, then a bounded
// title scan (search may skip codes with symbols, or rank them past the first results).
async function codeTaken(rp, code, selfId) {
  const want = String(code).trim().toLowerCase();
  const hit = (posts) => (posts || []).find((p) => Number(p.id) !== Number(selfId) && String(p.title || '').trim().toLowerCase() === want) || null;
  let found = null;
  if (CODE_RE.test(want)) {
    try {
      found = hit((await rp.queryPosts({ post_type: 'shop_coupon', post_status: LIVE, s: want, posts_per_page: 20 }, { content: false })).posts);
    } catch (e) {
      found = null;
    }
  }
  if (!found) found = hit((await rp.queryPosts({ post_type: 'shop_coupon', post_status: LIVE, posts_per_page: SCAN, orderby: 'date', order: 'DESC' }, { content: false })).posts);
  return found ? { id: Number(found.id), status: String(found.status || '') } : null;
}

// values: {code, status, description, meta: {key: string}} already checked by the form. Returns {id} or {error}.
async function save(rp, id, values, old) {
  const body = { title: values.code, status: values.status, excerpt: values.description };
  let r;
  try {
    r = await rp.api('POST', '/wp/v2/shop_coupon' + (id ? '/' + Number(id) : ''), body);
  } catch (e) {
    await rp.log('coupon save: ' + errText(e), 'error');
    return { error: 'The coupon could not be saved. See Tools › Logs.' };
  }
  const saved = r && Number(r.id);
  if (!saved) {
    await rp.log('coupon save refused: ' + JSON.stringify(r && (r.message || r.code || r)).slice(0, 300), 'error');
    return { error: 'The coupon could not be saved. See Tools › Logs.' };
  }
  const meta = Object.assign({}, values.meta);
  if (!id) meta.usage_count = '0';
  const before = (old && old.meta) || {};
  const failed = [];
  // Changed keys only (admin save; at most 14 calls).
  for (const [k, v] of Object.entries(meta)) {
    if (id && String(before[k] === undefined || before[k] === null ? '' : before[k]) === v) continue;
    const w = await rp.updatePostMeta(saved, k, v);
    if (w && w.error) failed.push(k);
  }
  if (failed.length) {
    await rp.log('coupon #' + saved + ' meta not saved: ' + failed.join(', '), 'error');
    return { id: saved, error: 'The coupon was saved, but some settings were not (' + failed.join(', ') + '). Check them and save again.' };
  }
  return { id: saved };
}

// Trash (restorable) or restore (as a draft).
async function trash(rp, id) {
  const r = await rp.api('DELETE', '/wp/v2/shop_coupon/' + Number(id));
  return !!(r && (Number(r.id) === Number(id) || (r.previous && Number(r.previous.id) === Number(id))));
}
async function restore(rp, id) {
  const r = await rp.api('POST', '/wp/v2/shop_coupon/' + Number(id), { status: 'draft' });
  return !!(r && Number(r.id) === Number(id));
}

// Admin list: one query per page.
async function list(rp, { status, search, paged, perPage }) {
  const args = { post_type: 'shop_coupon', post_status: status === 'trash' ? ['trash'] : LIVE, posts_per_page: perPage, paged, orderby: 'date', order: 'DESC' };
  if (search) args.s = field(search, 50);
  const r = await rp.queryPosts(args, { metaKeys: ['discount_type', 'coupon_amount', 'date_expires', 'usage_limit', 'usage_count'], content: false });
  return { posts: r.posts || [], total: Number(r.found_posts) || 0, pages: Number(r.max_num_pages) || 0 };
}

// Trash count for the view link (one count query).
async function trashCount(rp) {
  try {
    const r = await rp.queryPosts({ post_type: 'shop_coupon', post_status: ['trash'], posts_per_page: 1 }, { content: false });
    return Number(r.found_posts) || 0;
  } catch (e) {
    return 0;
  }
}

module.exports = { get, codeTaken, save, trash, restore, list, trashCount, META, WRITE, UNSUPPORTED, CODE_RE, LIVE };
