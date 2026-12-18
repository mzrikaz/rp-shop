// Shop, Cart, Checkout and My account pages, as WooCommerce's installer sets them up (wc_create_page): for each
// unset page option, adopt a published page holding its shortcode (else the published top-level page at its slug);
// none: create the page (published; Shop empty, the others a shortcode block). Never overwrites a set option.
// Runs on activation and once from admin_init (state option below); updates don't run activation.
const { logOnce } = require('./util.js');

// Option names are WooCommerce's, so migrated sites keep theirs.
const PAGES = [
  { key: 'shop', option: 'woocommerce_shop_page_id', slug: 'shop', title: 'Shop', tags: [] },
  { key: 'cart', option: 'woocommerce_cart_page_id', slug: 'cart', title: 'Cart', tags: ['woocommerce_cart'] },
  { key: 'checkout', option: 'woocommerce_checkout_page_id', slug: 'checkout', title: 'Checkout', tags: ['woocommerce_checkout', 'rp_shop_checkout'] },
  { key: 'account', option: 'woocommerce_myaccount_page_id', slug: 'my-account', title: 'My account', tags: ['woocommerce_my_account'] },
];
// '1' done; 'r<ms>' retry after that time (a page could not be set). woocommerce_ prefix: see caps.js VERSION.
const STATE = 'woocommerce_rpshop_pages_v';
const DONE = '1';
const HOUR = 3600000;
const MAX_PAGES = 300;
const errText = (e) => String((e && e.message) || e).slice(0, 200);
const hasTag = (content, tag) => new RegExp('\\[' + tag + '[\\s\\]\\/]').test(content);
const block = (tag) => '<!-- wp:shortcode -->\n[' + tag + ']\n<!-- /wp:shortcode -->';
const isSet = (v) => Number(v) > 0;
// Top-level page at the slug (by slug and parent, not url: front page, permalink style and scheme don't matter).
// A row without parent never counts as top-level.
const atSlugOf = (slug) => (p) => String(p.slug || '') === slug && p.parent !== undefined && p.parent !== null && !Number(p.parent);
// The owner saved the Pages tab (markDone) during this run: their choice wins, write nothing more.
// Own flag, written only by markDone, so an installer state write ('r<ms>') racing a save can't hide it.
const OWNER = 'woocommerce_rpshop_pages_owner';
const ownerDone = async (rp) => String((await rp.getOption(OWNER)) || '') === DONE;

// Published page for one entry: its shortcode first (the one at the expected slug if several, else the oldest),
// then the top-level page at its slug. Returns {id, why} or null.
function pick(entry, pages) {
  const atSlug = atSlugOf(entry.slug);
  const tagged = pages.filter((p) => entry.tags.some((t) => hasTag(String(p.content || ''), t)));
  const byTag = tagged.find(atSlug) || tagged[0];
  if (byTag) return { id: Number(byTag.id), why: 'holds [' + entry.tags.find((t) => hasTag(String(byTag.content || ''), t)) + ']' };
  const bySlug = pages.find(atSlug);
  return bySlug ? { id: Number(bySlug.id), why: 'address /' + entry.slug + '/' } : null;
}

async function create(rp, entry) {
  // _fields: the reply carries no rendered content (rendering the shortcode would call back into this plugin).
  const r = await rp.api('POST', '/wp/v2/pages?_fields=id,link,slug', { title: entry.title, slug: entry.slug, status: 'publish', content: entry.tags.length ? block(entry.tags[0]) : '' }).catch((e) => ({ code: errText(e) }));
  const id = Number((r && r.id) || 0);
  if (!id) throw new Error(entry.title + ' page not created: ' + String((r && (r.message || r.code)) || 'no id').slice(0, 200));
  return { id, link: String((r && r.link) || ''), slug: String((r && r.slug) || '') };
}

const unset = async (rp) => {
  const out = [];
  // Bounded: 4 fixed options, fresh reads (a cached copy could be stale and lead to an overwrite), only until done.
  for (const e of PAGES) if (!isSet(await rp.getOption(e.option))) out.push(e);
  return out;
};

// Published pages to adopt from: the top-level ones at the 4 slugs (any site size) and the first 300 by id with
// their raw content for the shortcode match. Two queries, once per install run.
async function candidates(rp) {
  const [bySlug, first] = await Promise.all([
    rp.queryPosts({ post_type: 'page', post_status: 'publish', post_name__in: PAGES.map((e) => e.slug), post_parent: 0, posts_per_page: 20, orderby: 'ID', order: 'ASC' }, { content: true })
      // Extra reach for big sites only: a core without post_name__in must not stop the install.
      .catch(() => ({ posts: [] })),
    rp.queryPosts({ post_type: 'page', post_status: 'publish', posts_per_page: MAX_PAGES, orderby: 'ID', order: 'ASC' }, { content: true }),
  ]);
  const byId = new Map();
  for (const p of [...((first && first.posts) || []), ...((bySlug && bySlug.posts) || [])]) if (p && (p.status === undefined || p.status === 'publish')) byId.set(Number(p.id), p);
  return [...byId.values()].sort((a, b) => Number(a.id) - Number(b.id));
}

// Returns true when every page option is set afterwards, false on a failure, null when another run holds the lock.
async function install(rp) {
  if (!(await unset(rp)).length) return true;
  // One run at a time (activation and two admin pages at once must not both create): 1 use per 2 minutes.
  // Fails closed: no clear yes from the limiter means another run may hold it.
  const lock = await rp.rateLimit('rp-shop-pages-install', 1, 120);
  if (!lock || lock.allowed !== true) return null;
  // Read again under the lock: a run that just finished may have set some.
  if (await ownerDone(rp)) return true;
  const todo = await unset(rp);
  if (!todo.length) return true;
  const pages = await candidates(rp);
  const used = new Set();
  let ok = true;
  for (const e of todo) {
    try {
      // Bounded: one read per page job (max 4), once per run.
      if (await ownerDone(rp)) return true;
      const found = pick(e, pages.filter((p) => !used.has(Number(p.id))));
      if (found) {
        await rp.updateOption(e.option, String(found.id));
        used.add(found.id);
        await rp.log('RP Shop pages: ' + e.title + ' page set to existing page #' + found.id + ' (' + found.why + ').', 'info');
        continue;
      }
      const made = await create(rp, e);
      // The owner may have saved the Pages tab during the POST: their choice wins; the new page stays unused.
      if ((await ownerDone(rp)) || isSet(await rp.getOption(e.option))) {
        await rp.log('RP Shop pages: ' + e.title + ' page #' + made.id + ' was created but not used: the page was set meanwhile.', 'info');
        continue;
      }
      await rp.updateOption(e.option, String(made.id));
      used.add(made.id);
      const at = made.slug && made.slug !== e.slug ? ' Its address is ' + made.link + ', not /' + e.slug + '/ (that address is taken by a draft, private or trashed page).' : '';
      await rp.log('RP Shop pages: created the ' + e.title + ' page #' + made.id + '.' + at, at ? 'warning' : 'info');
    } catch (err) {
      ok = false;
      await rp.log('RP Shop pages: ' + e.title + ': ' + errText(err), 'warning');
    }
  }
  // Page addresses and settings are cached: the new choices show at once.
  try { await require('./settings.js').forget(rp); } catch (err) { /* 10-minute TTL clears it */ }
  return ok;
}

async function run(rp) {
  const ok = await install(rp);
  if (ok === null) return; // the other run writes the state
  if (!ok && (await ownerDone(rp))) return; // never turn the owner's done back into a retry
  await rp.updateOption(STATE, ok ? DONE : 'r' + (Date.now() + HOUR));
}

// Activation: fills pages until the first complete run (no retry wait); after that never again, so a page the owner
// set to None stays None on reactivation (Pages tab saves mark it done too). Errors never stop activation.
async function activate(rp) {
  try {
    if (String((await rp.getOption(STATE)) || '') === DONE) return;
    await run(rp);
  } catch (e) { await rp.log('RP Shop pages: ' + errText(e), 'warning'); }
}

function register(rp) {
  rp.addAction('admin_init', async () => {
    let v;
    try { v = String((await rp.getOption(STATE)) || ''); } catch (e) { await logOnce(rp, 'pages-option', 'RP Shop pages: ' + errText(e), 'warning'); return; }
    if (v === DONE) return;
    // After a failure: wait an hour so a broken step doesn't cost every admin page.
    if (/^r\d+$/.test(v) && Date.now() < Number(v.slice(1))) return;
    // Shop staff only: a customer opening their profile must not start (or fail) page creation.
    if (!(await rp.currentUserCan('manage_woocommerce'))) return;
    try { await run(rp); } catch (e) {
      try { if (!(await ownerDone(rp))) await rp.updateOption(STATE, 'r' + (Date.now() + HOUR)); } catch (e2) { /* logged below */ }
      await logOnce(rp, 'pages-run', 'RP Shop pages: ' + errText(e), 'warning');
    }
  });
}

// Shop › Settings › Pages saved: the owner chose the pages; the installer never runs again.
const markDone = async (rp) => { await rp.updateOption(OWNER, DONE); await rp.updateOption(STATE, DONE); };

module.exports = { register, activate, install, markDone, PAGES };
