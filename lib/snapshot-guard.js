// Old WooCommerce / CartFlows pages can hold a saved copy of a filled-in checkout form (customer names and addresses).
// the_content filter: such content is replaced by a neutral notice on every theme. Plain substring checks, no queries.
// Markers as the golden-pearl theme's guard (templates/singular.html), which stays until the theme drops it.
const MARKERS = ['woocommerce-process-checkout-nonce', 'billing_first_name', 'shipping_first_name', 'wcf-embed-checkout-form', 'name="checkout"'];
const NOTICE = '<p class="rps-rebuilding">This page is being rebuilt. Please check back soon.</p>';

function guard(content) {
  if (typeof content !== 'string' || content.length < 12) return content;
  for (const m of MARKERS) if (content.indexOf(m) !== -1) return NOTICE;
  return content;
}

function register(rp) {
  // Late, so a builder plugin that expands its layout in the_content is checked after it.
  rp.addFilter('the_content', guard, 999, 1);
}

module.exports = { register, guard, MARKERS };
