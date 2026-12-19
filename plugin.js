const rp = require('rustpress')();
// Each part loads on its own: one that throws is logged (admin_init) instead of dropping the ones after it.
// Not guarded (fail closed: without them private data or open comments would show): registry, snapshot-guard, reviews.
const { safe, report } = require('./lib/safe-register.js');

require('./lib/registry.js').register(rp);
safe('status', () => require('./lib/status.js').register(rp));
safe('product-page', () => require('./lib/product-page.js').register(rp));
// Shop page, category and tag pages (grid, search, sorting), product gallery and related products.
safe('catalog', () => require('./lib/catalog.js').register(rp));
// Old checkout snapshots (customer addresses) never render, on any theme.
require('./lib/snapshot-guard.js').register(rp);
safe('checkout', () => require('./lib/checkout.js').register(rp));
// Cart mode: POST /rp-shop/cart, cart page, emptying a paid order's cart.
safe('cart', () => require('./lib/cart.js').register(rp));
// Reviews from verified buyers: POST /rp-shop/review, comment guard and moderation hooks.
require('./lib/reviews.js').register(rp);
// My account: [woocommerce_my_account] and POST /rp-shop/account.
safe('account', () => require('./lib/account/index.js').register(rp));
// Shop menu: Orders, then Coupons, Customers, Reports, Settings (each guarded in orders-page.js).
safe('orders-page', () => require('./lib/admin/orders-page.js').register(rp));
// Shop capabilities on update (administrator, shop_manager), once.
safe('caps', () => require('./lib/caps.js').register(rp));
// Shop, Cart, Checkout, My account pages: adopt existing or create (as WooCommerce's installer), once.
safe('shop-pages', () => require('./lib/shop-pages.js').register(rp));
// Product editor boxes, product list columns, dated sales job.
safe('product-box', () => require('./lib/admin/product-box.js').register(rp));
// Product options (variable products): attributes, options, set-for-all, default; saved after Product data.
safe('options-box', () => require('./lib/admin/options-box.js').register(rp));
// AI tools (agents, MCP): product_options (read), create_product (draft), set_product_status + delete_product (ask).
safe('ai-products', () => require('./lib/ai-products.js').register(rp));
// set_product_images (ask): main image and gallery of an existing product.
safe('ai-product-images', () => require('./lib/ai-product-images.js').register(rp));
// Shipping: shipping_zones (read); save/delete zone and method (ask).
safe('ai-shipping', () => require('./lib/ai-shipping.js').register(rp));
safe('product-columns', () => require('./lib/admin/product-columns.js').register(rp));
safe('product-price', () => require('./lib/product-price.js').register(rp));
// Clears cached page addresses, categories and payment choices when what they hold changes (AGENTS.md › Caches).
safe('cache-clear', () => require('./lib/cache-clear.js').register(rp));
// Own tables, shop capabilities, daily sales job.
rp.onActivate(async () => {
  // Order and shipping tables: WooCommerce's (migrated site) or RP Shop's own, created here on a fresh install.
  await require('./lib/store-tables.js').setup(rp);
  await require('./lib/order-notes.js').ensure(rp);
  await require('./lib/payment-retry.js').ensure(rp);
  await require('./lib/cart-store.js').ensure(rp);
  await require('./lib/reviews-store.js').ensure(rp);
  // A failed cap write must not stop the sales job below.
  try { await require('./lib/caps.js').activate(rp); } catch (e) { await rp.log('shop capabilities: ' + String((e && e.message) || e).slice(0, 200), 'warning'); }
  await require('./lib/product-price.js').ensureSchedule(rp);
  // Logs its own errors; never stops activation.
  await require('./lib/shop-pages.js').activate(rp);
});
rp.onDeactivate(async () => {
  await rp.clearScheduledHook(require('./lib/product-price.js').HOOK);
});
// Dashboard widget "Shop sales" (lib/dashboard.js; Reports capability).
safe('dashboard', () => require('./lib/dashboard.js').register(rp));
// Count bubble on the Shop menu and Orders item: orders to process (lib/admin-badge.js; edit_shop_orders).
safe('admin-badge', () => require('./lib/admin-badge.js').register(rp));
// Payment contract for gateway add-ons; settings loader for amount checks.
safe('gateways', () => require('./lib/gateways.js').register(rp, () => require('./lib/settings.js').load(rp)));
// Express wallet orders for gateway add-ons: filters rpshop_express_quote / rpshop_express_order (lib/express.js).
safe('express', () => require('./lib/express.js').register(rp));
report(rp);

rp.run();
