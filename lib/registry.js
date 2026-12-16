// Content types, taxonomies and order statuses, with WooCommerce's names so existing data shows up as is.
const { ORDER_STATUSES, ORDER_META, REFUND_META } = require('./schema.js');

// Product terms: managed by who edits products (administrators, shop managers), not by Editors.
const TERM_CAPS = { manage_terms: 'edit_products', edit_terms: 'edit_products', delete_terms: 'edit_products', assign_terms: 'edit_products' };

function register(rp) {
  const __ = (s) => rp.__(s, 'rp-shop');

  rp.registerPostType('product', {
    label: __('Products'),
    singular: __('Product'),
    public: true,
    // No archive: the store's Shop page (/shop/) lists products, as in WooCommerce.
    has_archive: false,
    rewrite: { slug: 'product' },
    // excerpt = WooCommerce's short description.
    supports: ['title', 'editor', 'excerpt', 'thumbnail', 'comments'],
    menu_icon: 'package',
    show_in_rest: true,
    // edit_products, publish_products... (WooCommerce's names): administrators and shop managers (caps.js), not editors.
    capability_type: 'product',
  });
  rp.registerTaxonomy('product_cat', ['product'], {
    label: __('Product categories'),
    singular: __('Product category'),
    hierarchical: true,
    public: true,
    rewrite: { slug: 'product-category' },
    show_in_rest: true,
    capabilities: TERM_CAPS,
  });
  rp.registerTaxonomy('product_tag', ['product'], {
    label: __('Product tags'),
    singular: __('Product tag'),
    hierarchical: false,
    public: true,
    rewrite: { slug: 'product-tag' },
    show_in_rest: true,
    capabilities: TERM_CAPS,
  });
  // Variations of variable products (WooCommerce's product_variation): edited in the product's "Product options"
  // box, never on their own screen or address. REST only so the plugin can create them (rp.api) and read their
  // parent; capability_type product keeps REST to shop staff. hierarchical: REST then takes and returns `parent`.
  rp.registerPostType('product_variation', {
    label: __('Product options'),
    singular: __('Product option'),
    public: false,
    publicly_queryable: false,
    show_ui: false,
    show_in_rest: true,
    rest_base: 'product_variation',
    capability_type: 'product',
    hierarchical: true,
    exclude_from_search: true,
    rewrite: false,
    query_var: false,
    // thumbnail: the option photo is set through REST featured_media (_thumbnail_id belongs to the core).
    supports: ['title', 'thumbnail'],
  });
  // WooCommerce's internal product taxonomies (simple/variable..., featured/exclude-from-catalog/outofstock).
  // Hidden everywhere, as in WooCommerce: no admin menu (core respects show_ui false since the 2026-12 fix),
  // no front addresses, no search. Read by the catalog (Stage 2), never shown to visitors as such.
  // product_type is in REST (0.16.0) only so the options editor can set a product's type ('variable' / 'simple'):
  // its terms are WooCommerce's fixed type names, nothing private.
  for (const [name, label] of [['product_type', __('Product type')], ['product_visibility', __('Product visibility')]]) {
    rp.registerTaxonomy(name, ['product'], {
      label,
      singular: label,
      hierarchical: false,
      public: false,
      publicly_queryable: false,
      show_ui: false,
      show_in_nav_menus: false,
      show_in_rest: name === 'product_type',
      // Shop staff only (default would be manage_categories, which Editors hold): renaming 'variable' would sell
      // every product with options as a simple product.
      capabilities: TERM_CAPS,
      rewrite: false,
      query_var: false,
    });
  }

  // Orders, refunds and coupons hold personal or private data: never public.
  // Orders are in REST only so the checkout can create them (api); capability_type 'shop_order' limits
  // reading and editing to administrators, and wc-* statuses are never public.
  // show_ui false: the core's post list (preview links, "Protected" from WooCommerce's post_password) is
  // replaced by RP Shop's own Orders screen (lib/admin/orders-page.js).
  rp.registerPostType('shop_order', {
    label: __('Orders'),
    singular: __('Order'),
    public: false,
    show_ui: false,
    show_in_rest: true,
    rest_base: 'shop_order',
    capability_type: 'shop_order',
    exclude_from_search: true,
    menu_icon: 'shopping-cart',
    supports: [],
  });
  // Order meta in REST (keys start with _): visible only to who may read the order (administrators).
  for (const key of ORDER_META) rp.registerMeta('shop_order', key, { type: 'string', showInRest: true });
  // Refunds and coupons are in REST only because rp.api is the core's one way to create posts. Both are
  // non-public types with their own capabilities: the core refuses visitors and customers (checked per request;
  // AGENTS.md lists the checks to repeat after each install). hierarchical: REST then takes `parent` (the order).
  rp.registerPostType('shop_order_refund', {
    label: __('Refunds'),
    singular: __('Refund'),
    public: false,
    publicly_queryable: false,
    show_ui: false,
    show_in_rest: true,
    rest_base: 'shop_order_refund',
    capability_type: 'shop_order',
    hierarchical: true,
    exclude_from_search: true,
    rewrite: false,
    query_var: false,
    supports: [],
  });
  for (const key of REFUND_META) rp.registerMeta('shop_order_refund', key, { type: 'string', showInRest: true });
  // Coupon meta is NOT registered for REST: written with updatePostMeta, read with queryPosts (coupons.js).
  rp.registerPostType('shop_coupon', {
    label: __('Coupons'),
    singular: __('Coupon'),
    public: false,
    publicly_queryable: false,
    show_ui: false,
    show_in_rest: true,
    rest_base: 'shop_coupon',
    capability_type: 'shop_coupon',
    exclude_from_search: true,
    rewrite: false,
    query_var: false,
    supports: ['title', 'excerpt'],
  });

  for (const [name, label] of ORDER_STATUSES) {
    rp.registerPostStatus(name, { label: __(label), postTypes: ['shop_order', 'shop_order_refund'] });
  }
}

module.exports = { register };
