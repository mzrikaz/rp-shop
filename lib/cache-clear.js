// Every cached value is cleared by the events that change it (owner's rule 2026-12-18; list in AGENTS.md › Caches).
// TTLs stay as a safety net only. These hooks fire on admin saves and plugin changes, never on visitor pages.
// No per-request de-duplication on purpose: a later term write in the same request must still clear.
const gen = require('./cache-gen.js');

// Page addresses the shop remembers: terms link, thank-you page, cart and shop page (keys built with gen 'pages').
const pages = (rp) => gen.bump(rp, 'pages');
// Category list on the Shop and category pages: names, links, counts (keys built with gen 'cats').
const catalog = (rp) => gen.bump(rp, 'cats');
// Payment choices shown on the checkout form.
const gateways = (rp) => gen.bump(rp, 'gateways');

function register(rp) {
  // A page edited, published, unpublished or renamed (terms, thank-you, cart, shop pages).
  rp.addAction('save_post_page', () => pages(rp), 30, 1);
  // A product saved: status or categories change the category counts.
  rp.addAction('save_post_product', () => catalog(rp), 30, 1);
  // Product categories written after the save (REST sets terms after save_post): clear again.
  rp.addAction('set_object_terms', (...args) => (args.includes('product_cat') ? catalog(rp) : undefined), 30, 4);
  // Trash, restore and delete of any post: a page or a product.
  for (const hook of ['trashed_post', 'untrashed_post', 'deleted_post']) {
    rp.addAction(hook, async () => { await pages(rp); await catalog(rp); }, 30, 1);
  }
  // A category (or any term) created, renamed or deleted.
  for (const hook of ['created_term', 'edited_term', 'delete_term']) rp.addAction(hook, () => catalog(rp), 30, 1);
  // A payment plugin turned on, off or updated.
  for (const hook of ['activated_plugin', 'deactivated_plugin', 'upgrader_process_complete']) rp.addAction(hook, () => gateways(rp), 30, 1);
}

module.exports = { register, pages, catalog, gateways };
