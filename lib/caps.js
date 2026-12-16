// WooCommerce's capabilities for products, coupons and orders. Administrators hold every capability of a type
// (core rule). WooCommerce gave the shop_manager role these caps in the database already; ensure() adds any that
// are missing, only to an existing shop_manager role (never creates the role, never touches other roles).
const TYPES = ['product', 'shop_coupon', 'shop_order'];
const VERBS = ['edit_%ss', 'edit_others_%ss', 'edit_published_%ss', 'edit_private_%ss', 'publish_%ss', 'read_private_%ss', 'delete_%ss', 'delete_others_%ss', 'delete_published_%ss', 'delete_private_%ss'];
const CAPS = ['manage_woocommerce', 'view_woocommerce_reports'].concat(...TYPES.map((t) => VERBS.map((v) => v.replace('%s', t))));
const ROLE = 'shop_manager';

// list: the caps to add (default all; an update adds only its new ones, so caps the owner removed stay removed).
// Returns false when the role couldn't be read or a cap wasn't added (callers retry later); a missing role is ok.
async function ensure(rp, list = CAPS) {
  let role;
  try {
    role = await rp.getRole(ROLE);
  } catch (e) {
    await rp.log('shop_manager role not readable: ' + String((e && e.message) || e).slice(0, 200), 'warning');
    return false;
  }
  if (!role || typeof role !== 'object') return true;
  let ok = true;
  const has = role.capabilities && typeof role.capabilities === 'object' ? role.capabilities : role;
  // Bounded: at most 32 fixed capabilities; on activation, and once per new cap from admin_init (reports-page.js).
  for (const cap of list) {
    if (has[cap]) continue;
    const r = await rp.addCap(ROLE, cap);
    if (r && r.error) {
      ok = false;
      await rp.log('shop_manager: ' + cap + ' not added: ' + String(r.error).slice(0, 200), 'warning');
    }
  }
  return ok;
}

module.exports = { ensure, CAPS };
