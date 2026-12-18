const rp = require('rustpress')();

require('./lib/registry.js').register(rp);
require('./lib/status.js').register(rp);
require('./lib/product-page.js').register(rp);
// Shop page, category and tag pages (grid, search, sorting), product gallery and related products.
require('./lib/catalog.js').register(rp);
// Old checkout snapshots (customer addresses) never render, on any theme.
require('./lib/snapshot-guard.js').register(rp);
require('./lib/checkout.js').register(rp);
// Cart mode: POST /rp-shop/cart, cart page, emptying a paid order's cart.
require('./lib/cart.js').register(rp);
// Reviews from verified buyers: POST /rp-shop/review, comment guard and moderation hooks.
require('./lib/reviews.js').register(rp);
// My account: [woocommerce_my_account] and POST /rp-shop/account.
require('./lib/account/index.js').register(rp);
require('./lib/admin/orders-page.js').register(rp);
// Product editor boxes, product list columns, dated sales job.
require('./lib/admin/product-box.js').register(rp);
// Product options (variable products): attributes, options, set-for-all, default; saved after Product data.
require('./lib/admin/options-box.js').register(rp);
// AI tools (agents, MCP): product_options (read), create_product (draft), set_product_status + delete_product (ask).
require('./lib/ai-products.js').register(rp);
// Shipping: shipping_zones (read); save/delete zone and method (ask).
require('./lib/ai-shipping.js').register(rp);
require('./lib/admin/product-columns.js').register(rp);
require('./lib/product-price.js').register(rp);
// Clears cached page addresses, categories and payment choices when what they hold changes (AGENTS.md › Caches).
require('./lib/cache-clear.js').register(rp);
// Own tables, shop manager capabilities, daily sales job.
rp.onActivate(async () => {
  await require('./lib/order-notes.js').ensure(rp);
  await require('./lib/payment-retry.js').ensure(rp);
  await require('./lib/cart-store.js').ensure(rp);
  await require('./lib/reviews-store.js').ensure(rp);
  // A failed cap write must not stop the sales job below.
  try { await require('./lib/caps.js').ensure(rp); } catch (e) { await rp.log('shop manager capabilities: ' + String((e && e.message) || e).slice(0, 200), 'warning'); }
  await require('./lib/product-price.js').ensureSchedule(rp);
});
rp.onDeactivate(async () => {
  await rp.clearScheduledHook(require('./lib/product-price.js').HOOK);
});
// Payment contract for gateway add-ons; settings loader for amount checks.
require('./lib/gateways.js').register(rp, () => require('./lib/settings.js').load(rp));

rp.run();
