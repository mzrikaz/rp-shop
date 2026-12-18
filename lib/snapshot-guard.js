// Old WooCommerce / CartFlows pages can hold a saved copy of a filled-in checkout form (customer names and addresses).
// the_content filter: such content is replaced by a neutral notice on every theme. Plain substring checks, no queries.
// A theme may run the same check in its own templates; these markers are the shared list.
const MARKERS = ['woocommerce-process-checkout-nonce', 'billing_first_name', 'shipping_first_name', 'wcf-embed-checkout-form', 'name="checkout"'];
const NOTICE = '<p class="rps-rebuilding">This page is being rebuilt. Please check back soon.</p>';
// Priority 1: the stored content, before shortcodes expand (WordPress order: do_shortcode at 11). Checking after
// expansion blanked RP Shop's own My account › Addresses form (0.24.4 bug). A snapshot here returns the notice, so
// nothing inside it is expanded or printed (fail closed).
const PRIORITY = 1;

function guard(content) {
  if (typeof content !== 'string' || content.length < 12) return content;
  for (const m of MARKERS) if (content.indexOf(m) !== -1) return NOTICE;
  return content;
}

function register(rp) {
  rp.addFilter('the_content', guard, PRIORITY, 1);
}

module.exports = { register, guard, MARKERS, PRIORITY };
