// Product reviews from verified buyers (0.14.0). Proof of purchase: a ticket per completed order
// (<order id>-<token>, token in order meta _rps_review_token), behind the links on the order page (My account and
// order-received) and in the order completed email. A link opens GET /rp-shop/review?r=<ticket>&p=<product>, which
// keeps the ticket in an HttpOnly cookie (rp_rp-shop__rv, 2 hours) and redirects to the clean product address, so
// the ticket never sits in a product page address (shared links, analytics). The ticket only allows reviewing that
// order's products. A review is a comment on the product (comment meta rating 1-5, verified 1), held for the
// owner's approval under Comments, indexed in lib/reviews-store.js. Comments on products from anywhere else are refused.
const settings = require('./settings.js');
const orders = require('./orders.js');
const store = require('./reviews-store.js');
const { field, EMAIL_RE } = require('./util.js');

const PATH = '/rp-shop/review';
const TOKEN_META = '_rps_review_token';
const TICKET_RE = /^([1-9]\d{0,9})-([A-Za-z0-9]{32})$/;
const COOKIE = 'rv';
const COOKIE_AGE = 7200;
const PAGE_VAR = 'reviews-page';
const PER_PAGE = 10;
const MIN_TEXT = 10;
const MAX_TEXT = 2000;
const MAX_NAME = 60;
const GROUP = 'rp-shop';
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const PRODUCT_STATUSES = ['publish', 'private', 'draft', 'pending', 'future', 'trash'];

const home = (rp) => String((((rp.context() || {}).site || {}).url) || '/').replace(/\/?$/, '/');
const ipOf = (rp) => String((rp.request() || {}).ip || 'unknown');
const errText = (e) => String((e && e.message) || e).slice(0, 200);
// Plain text kept from a review: HTML tags dropped ("I <3 it" stays), control characters except line breaks
// removed, capped. Printed escaped.
const plain = (v, max) => String(v === undefined || v === null ? '' : v).replace(/<\/?[a-z][^>]*>/gi, '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
// Same text however the core re-encodes it: letters and digits of any script only.
const fingerprint = (pid, text) => String(Number(pid)) + '|' + String(text || '').replace(/&(?:amp;)+/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/<\/?[a-z][^>]*(?:>|$)/gi, '').replace(/&[a-z#0-9]{1,10};/gi, '').normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '').slice(0, 300);

// The order's review token (made once; addPostMeta unique keeps the first if two requests race).
async function tokenFor(rp, orderId) {
  const have = String((await rp.getPostMeta(orderId, TOKEN_META)) || '');
  if (/^[A-Za-z0-9]{32}$/.test(have)) return have;
  const fresh = rp.randomToken(32).replace(/[^A-Za-z0-9]/g, '').slice(0, 32);
  if (fresh.length !== 32) throw new Error('review token');
  const added = await rp.addPostMeta(orderId, TOKEN_META, fresh, true);
  if (added === false) return String((await rp.getPostMeta(orderId, TOKEN_META)) || '');
  return fresh;
}

// Review links for a completed order: [{name, url, done}] (products still published). [] otherwise.
async function links(rp, s, order, lines) {
  if (!s.reviews || !order || order.status !== 'wc-completed') return [];
  const items = (lines || []).filter((l) => l.type === 'line_item' && Number(l.meta._product_id) > 0);
  const ids = [...new Set(items.map((l) => Number(l.meta._product_id)))].slice(0, 50);
  if (!ids.length) return [];
  const [token, done, r] = await Promise.all([
    tokenFor(rp, order.id),
    store.reviewedFor(rp, order.id),
    rp.queryPosts({ post_type: 'product', post_status: 'publish', post__in: ids, posts_per_page: ids.length }, { content: false, fields: 'ids' }),
  ]);
  const live = new Set((r.posts || []).map((p) => Number(p.id || p)));
  const ticket = order.id + '-' + token;
  return ids.filter((id) => live.has(id)).map((id) => ({
    name: String((items.find((l) => Number(l.meta._product_id) === id) || {}).name || ''),
    url: home(rp) + PATH.slice(1) + '?r=' + encodeURIComponent(ticket) + '&p=' + id,
    done: done.has(id),
  }));
}

// Review links for order pages (templates/order/review-links.html); [] on any failure (logged), never throws.
async function safeLinks(rp, s, order, lines) {
  try { return await links(rp, s, order, lines); } catch (e) { await rp.log('order #' + Number(order && order.id) + ': review links: ' + errText(e), 'warning'); }
  return [];
}

// Ticket + product -> {state: ok|invalid|done|off|busy, order, lines}. Constant-time token check; lookups rate
// limited per IP, page views (kind 'view', product pages of a cookie holder) apart from links and posts.
async function check(rp, s, ticket, productId, kind = 'post') {
  if (!s.reviews) return { state: 'off' };
  const m = TICKET_RE.exec(String(ticket || ''));
  if (!m || !(Number(productId) > 0)) return { state: 'invalid' };
  const rl = kind === 'view' ? await rp.rateLimit('rp-shop-review-view:' + ipOf(rp), 300, 600) : await rp.rateLimit('rp-shop-review-check:' + ipOf(rp), 60, 600);
  if (rl && rl.allowed === false) return { state: 'busy' };
  const order = await orders.get(rp, Number(m[1]));
  if (!order || order.status !== 'wc-completed') return { state: 'invalid' };
  const real = String((await rp.getPostMeta(order.id, TOKEN_META)) || '');
  if (real.length !== 32 || !(await rp.safeEqual(real, m[2]))) return { state: 'invalid' };
  const lines = await orders.items(rp, order.id);
  if (!lines.some((l) => l.type === 'line_item' && Number(l.meta._product_id) === Number(productId))) return { state: 'invalid' };
  if ((await store.reviewedFor(rp, order.id)).has(Number(productId))) return { state: 'done', order, lines };
  return { state: 'ok', order, lines };
}

const shownName = (m) => {
  const first = field(m._billing_first_name, 40);
  const last = field(m._billing_last_name, 40);
  return (first + (last ? ' ' + Array.from(last)[0].toUpperCase() + '.' : '')).trim();
};

// The visitor's ticket: their review cookie. '' when none.
const ticketOf = (rp) => { const t = String(rp.getCookie(COOKIE) || ''); return TICKET_RE.test(t) ? t : ''; };

// Form state for the product page. null: this visitor has no ticket (no form, nothing private on the page).
// A ticket for another order's products shows nothing either (the cookie stays for its own products).
async function formFor(rp, s, post, get) {
  const ticket = ticketOf(rp);
  if (!ticket) return null;
  const c = await check(rp, s, ticket, post.id, 'view');
  if (c.state === 'invalid' || c.state === 'off' || c.state === 'busy') return null;
  if (c.state !== 'ok') return { state: c.state };
  let back = null;
  const rf = field(get.rps_rf, 40);
  if (/^[A-Za-z0-9_-]{16,40}$/.test(rf)) {
    back = await rp.cache.get('review-form:' + rf, GROUP);
    if (back) await rp.cache.delete('review-form:' + rf, GROUP);
  }
  const v = (back && back.values) || {};
  // No ticket in the page: the POST reads it from the HttpOnly cookie.
  return {
    state: 'ok',
    action: home(rp) + PATH.slice(1),
    product_id: Number(post.id),
    name: v.name !== undefined ? v.name : shownName(c.order.meta),
    text: v.text || '',
    rating: Number(v.rating) || 0,
    error: back ? String(back.error || '') : '',
    field: back ? String(back.field || '') : '',
    min: MIN_TEXT,
    max: MAX_TEXT,
    max_name: MAX_NAME,
  };
}

// Site-local date (gmt_offset hours, as WordPress) of a unix time.
const dateText = (unix, offsetHours) => {
  const d = new Date(((Number(unix) || 0) + Math.round((Number(offsetHours) || 0) * 3600)) * 1000);
  return { iso: d.toISOString().slice(0, 10), text: MONTHS[d.getUTCMonth()] + ' ' + d.getUTCDate() + ', ' + d.getUTCFullYear() };
};

// Reviews block for the product page: one page of approved reviews (count from the reviews table), the average
// from the product meta the same table writes, and the form for a visitor holding a ticket.
async function forProduct(rp, s, post, get) {
  if (!s.reviews) return null;
  const pid = Number(post.id);
  let n = Math.min(500, Math.max(1, parseInt(get[PAGE_VAR], 10) || 1));
  let [avgRaw, offset, pg, form] = await Promise.all([
    rp.getPostMeta(pid, '_wc_average_rating'),
    rp.getOption('gmt_offset'),
    store.page(rp, pid, n, PER_PAGE),
    formFor(rp, s, post, get),
  ]);
  const pages = Math.max(1, Math.ceil(pg.total / PER_PAGE));
  // Past the last page (old link, typed number): the last page instead of an empty list.
  if (n > pages && pg.total > 0) {
    n = pages;
    pg = await store.page(rp, pid, n, PER_PAGE);
  }
  const count = pg.total;
  const average = count ? Math.min(5, Math.max(0, Number(avgRaw) || 0)) : 0;
  const base = String(post.url || '');
  const at = (k) => base + (k > 1 ? (base.includes('?') ? '&' : '?') + PAGE_VAR + '=' + k : '') + '#rps-reviews';
  return {
    average: average.toFixed(2).replace(/\.?0+$/, '') || '0',
    percent: Math.round((average / 5) * 100),
    count,
    list: pg.rows.map((r) => {
      const d = dateText(r.created, offset);
      const rating = Math.min(5, Math.max(1, Number(r.rating) || 1));
      return { author: field(r.author, MAX_NAME) || 'Customer', rating, percent: rating * 20, date: d.text, date_iso: d.iso, paragraphs: plain(r.body, MAX_TEXT).split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean) };
    }),
    pagination: pages > 1 ? { current: n, total: pages, prev: n > 1 ? at(n - 1) : '', next: n < pages ? at(n + 1) : '' } : null,
    form,
    thanks: get.rps_reviewed === '1',
  };
}

// Pages of a visitor holding a review ticket are never page-cached (the form and its state are theirs).
const hasTicket = (rp) => !!ticketOf(rp);

const productById = async (rp, pid) => (pid ? ((await rp.queryPosts({ post_type: 'product', post_status: 'publish', post__in: [pid], posts_per_page: 1 }, { content: false })).posts || [])[0] : null);

// GET /rp-shop/review?r=<ticket>&p=<product>: keep the ticket in the review cookie, go to the clean product address.
// The ticket is checked on the product page (an invalid one shows no form).
async function open(rp, req) {
  const g = (rp.request() || {}).get || req.params || {};
  const ticket = field(g.r, 60);
  const pid = /^[1-9]\d{0,9}$/.test(String(g.p || '')) ? Number(g.p) : 0;
  const prod = await productById(rp, pid);
  if (!prod) return rp.redirect(home(rp), 303, { safe: true });
  // Only a working ticket is kept (a planted or mistyped one never replaces the visitor's own).
  const c = TICKET_RE.test(ticket) ? await check(rp, await settings.load(rp), ticket, pid) : { state: 'invalid' };
  if (c.state === 'ok' || c.state === 'done') await rp.setCookie(COOKIE, ticket, { maxAge: COOKIE_AGE });
  return rp.redirect(String(prod.url || home(rp)) + '#rps-review-form', 303, { safe: true });
}

// POST /rp-shop/review: check the ticket again, create the held comment, index it. Errors with a valid ticket go
// back to the form with the entries (cache, 5 minutes); anything else redirects without storing anything.
async function handle(rp, req) {
  const p = req.post || {};
  const s = await settings.load(rp);
  const ticket = ticketOf(rp);
  const pid = /^[1-9]\d{0,9}$/.test(String(p.product_id || '')) ? Number(p.product_id) : 0;
  const prod = await productById(rp, pid);
  if (!prod) return rp.redirect(home(rp), 303, { safe: true });
  const url = String(prod.url || home(rp));
  const join = url.includes('?') ? '&' : '?';
  const toForm = () => rp.redirect(url + '#rps-review-form', 303, { safe: true });
  const rl = await rp.rateLimit('rp-shop-review-post:' + ipOf(rp), 20, 3600);
  if (rl && rl.allowed === false) return toForm();
  const c = await check(rp, s, ticket, pid);
  if (c.state !== 'ok') return toForm();
  const values = { rating: String(p.rating || '').slice(0, 2), name: field(p.rps_name, MAX_NAME), text: plain(p.rps_text, MAX_TEXT) };
  const fail = async (error, fieldName) => {
    const t = rp.randomToken(18).replace(/[^A-Za-z0-9_-]/g, '');
    await rp.cache.set('review-form:' + t, { values, error, field: fieldName || '' }, { group: GROUP, ttl: 300 });
    return rp.redirect(url + join + 'rps_rf=' + t + '#rps-review-form', 303, { safe: true });
  };
  const rating = /^[1-5]$/.test(values.rating) ? Number(values.rating) : 0;
  if (!rating) return fail('Please choose a star rating.', 'rating');
  if (values.text.length < MIN_TEXT) return fail('Please write at least ' + MIN_TEXT + ' characters about the product.', 'rps_text');
  if (!values.name) return fail('Please enter the name to show with your review.', 'rps_name');
  // One review per order and product, also when the form is sent twice at once: the first incr wins. A non-number
  // (cache without incr) skips the lock; the table check in check() still stops a later second review. A lock
  // left by a crashed request expires in 60 s (the ttl is set by whoever sees it).
  const lock = 'review-lock:' + c.order.id + ':' + pid;
  const n = await rp.cache.incr(lock, 1, GROUP);
  if (typeof n === 'number') await rp.cache.set(lock, n, { group: GROUP, ttl: 60 });
  if (typeof n === 'number' && n !== 1) {
    if ((await store.reviewedFor(rp, c.order.id)).has(pid)) return rp.redirect(url + join + 'rps_reviewed=1#rps-reviews', 303, { safe: true });
    return fail('Your review is still being saved. Please wait a minute, then reload this page.', '');
  }
  let cid = 0;
  const fp = await rp.hash('sha256', fingerprint(pid, values.text));
  try {
    // The comment hook lets exactly this text through for this product, once (preprocess_comment below).
    await rp.cache.set('review-ticket:' + fp, 1, { group: GROUP, ttl: 120 });
    const email = String(c.order.meta._billing_email || '');
    const made = await rp.api('POST', '/wp/v2/comments', { post: pid, type: 'review', content: values.text, author_name: values.name, author_email: EMAIL_RE.test(email) ? email : '', status: 'hold' });
    cid = Number(made && made.id) || 0;
    if (!cid) throw new Error('comment refused: ' + String((made && (made.message || made.code)) || 'no id').slice(0, 150));
    // The owner approves every review: an automatic approval (core rules) is put back on hold.
    if (made.status === 'approved') {
      const held = await rp.api('POST', '/wp/v2/comments/' + cid, { status: 'hold' });
      if (!held || held.status !== 'hold') throw new Error('review could not be held for approval');
    }
    await rp.updateCommentMeta(cid, 'rating', String(rating));
    await rp.updateCommentMeta(cid, 'verified', '1');
    await store.add(rp, { comment_id: cid, product_id: pid, order_id: c.order.id, rating, author: values.name, body: values.text });
    // Every product of the order reviewed: this browser forgets the ticket (shared devices).
    // Only products still for sale count (the others can't be reviewed).
    const ids = [...new Set((c.lines || []).filter((l) => l.type === 'line_item').map((l) => Number(l.meta._product_id)).filter((x) => x > 0))].slice(0, 50);
    const live = ids.length ? ((await rp.queryPosts({ post_type: 'product', post_status: 'publish', post__in: ids, posts_per_page: ids.length }, { content: false, fields: 'ids' })).posts || []).map((x) => Number(x.id || x)) : [];
    const done = await store.reviewedFor(rp, c.order.id);
    if (live.every((x) => done.has(x))) await rp.setCookie(COOKIE, '', { maxAge: -1 });
  } catch (e) {
    await rp.log('review for product #' + pid + ' (order #' + c.order.id + ') not saved: ' + errText(e), 'error');
    // A half-saved review (comment without its rating or index row) is removed, so a retry doesn't make two.
    if (cid) await rp.api('DELETE', '/wp/v2/comments/' + cid + '?force=true').catch(() => null);
    await rp.cache.delete(lock, GROUP);
    return fail('Your review could not be saved. Please try again later.', '');
  } finally {
    // Used or not, the one-time pass for this text ends here.
    await rp.cache.delete('review-ticket:' + fp, GROUP);
  }
  return rp.redirect(url + join + 'rps_reviewed=1#rps-reviews', 303, { safe: true });
}

const idOf = (c) => Number(c && typeof c === 'object' ? (c.id || c.comment_ID || c.comment_id) : c) || 0;
const APPROVED = new Set(['approve', 'approved', '1']);
// preprocess_comment gives post_id (probe 2026-12-07); other spellings in case the core changes.
let warnedNoPost = false;
const postIdOf = (d) => Number(d && (d.post_id || d.comment_post_ID || d.post || d.comment_post)) || 0;

function register(rp) {
  rp.registerPage(PATH, (req) => (String(req.method || '').toUpperCase() === 'POST' ? handle(rp, req) : open(rp, req)), ['GET', 'POST']);

  // Updates don't run activation: the first admin pages after one give every product its rating meta, 500 per
  // page view, until none is left (then the option stops it).
  rp.addAction('admin_init', async () => {
    try {
      // woocommerce_ name: the core never stored rp_shop_rating_meta (0.21.3), so the backfill check ran on every admin page.
      if (await rp.getOption('woocommerce_rpshop_rating_meta')) return;
      await store.ensure(rp);
      const b = await store.backfill(rp);
      if (b.found && !b.added) await rp.log('rating meta backfill: ' + b.found + ' product(s) could not be marked; stopped', 'warning');
      if (b.done) await rp.updateOption('woocommerce_rpshop_rating_meta', '1');
    } catch (e) {
      await rp.log('rating meta backfill: ' + errText(e), 'warning');
    }
  });

  // Comments on products only come through the review form (or from staff replying in the admin).
  rp.addFilter('preprocess_comment', async (data) => {
    const pid = postIdOf(data);
    if (!pid) {
      // Only if the core changed this hook's fields: the product guard would be off, so say so.
      // Once per running copy, so a core change can't flood the log.
      if (!warnedNoPost && data && (data.content || data.comment_content)) {
        warnedNoPost = true;
        await rp.log('reviews: preprocess_comment without a post id; product comment guard skipped', 'warning');
      }
      return data;
    }
    const r = await rp.queryPosts({ post_type: 'product', post__in: [pid], post_status: PRODUCT_STATUSES, posts_per_page: 1 }, { content: false, fields: 'ids' }).catch(() => null);
    if (!r || !(r.posts || []).length) return data;
    if (await rp.currentUserCan('moderate_comments')) return data;
    const fp = await rp.hash('sha256', fingerprint(pid, data.content || data.comment_content));
    if (await rp.cache.get('review-ticket:' + fp, GROUP)) {
      await rp.cache.delete('review-ticket:' + fp, GROUP);
      return data;
    }
    return { error: 'Reviews can only be written from the link on your completed order.' };
  });

  // Moderation keeps the index and the product's average in step.
  rp.addAction('rp_set_comment_status', async (c, status) => {
    try { await store.setApproved(rp, idOf(c), APPROVED.has(String(status))); } catch (e) { await rp.log('review status: ' + errText(e), 'warning'); }
  }, 10, 2);
  rp.addAction('deleted_comment', async (c) => {
    try { await store.remove(rp, idOf(c)); } catch (e) { await rp.log('review delete: ' + errText(e), 'warning'); }
  }, 10, 1);
  // Edited in the admin: the shown text and name follow.
  rp.addAction('edit_comment', async (c) => {
    const id = idOf(c);
    try {
      if (!id || !(await store.byComment(rp, id))) return;
      const r = await rp.api('GET', '/wp/v2/comments/' + id + '?context=edit');
      if (!r || !r.id) return;
      const body = plain((r.content && (r.content.raw || r.content.rendered)) || '', MAX_TEXT);
      const row = await store.update(rp, id, { body, author: field(r.author_name, MAX_NAME) });
      if (row) await store.setApproved(rp, id, r.status === 'approved');
    } catch (e) {
      await rp.log('review edit: ' + errText(e), 'warning');
    }
  }, 10, 1);

  // Comments screen: the stars and the order next to a review, for moderation. Front-end pages return at once
  // (product pages don't print core comments; known cost: one plugin call per comment shown elsewhere).
  rp.addFilter('comment_text', async (text, c) => {
    if (!(rp.context() || {}).is_admin) return text;
    const id = idOf(c);
    if (!id) return text;
    const row = await store.byComment(rp, id).catch(() => null);
    if (!row) return text;
    return '<p><strong>' + rp.esc('Rating: ' + Number(row.rating) + ' out of 5') + '</strong> ' + rp.esc('(verified buyer, order #' + Number(row.order_id) + ')') + '</p>' + text;
  }, 10, 2);
}

module.exports = { register, forProduct, safeLinks, links, hasTicket, PATH, PAGE_VAR };
