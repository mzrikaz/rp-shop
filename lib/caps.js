// WooCommerce's capabilities for products, coupons and orders. Administrators hold every capability of a type
// (core rule) but not manage_woocommerce / view_woocommerce_reports: WooCommerce's installer gave those to the
// administrator role, so a site that never had WooCommerce lacks them (0.24.1: Coupons, Reports, Settings hidden).
// ensure() adds missing caps to an existing role only (never creates a role, never touches other roles).
const TYPES = ['product', 'shop_coupon', 'shop_order'];
const VERBS = ['edit_%ss', 'edit_others_%ss', 'edit_published_%ss', 'edit_private_%ss', 'publish_%ss', 'read_private_%ss', 'delete_%ss', 'delete_others_%ss', 'delete_published_%ss', 'delete_private_%ss'];
const SHOP = ['manage_woocommerce', 'view_woocommerce_reports'];
const CAPS = SHOP.concat(...TYPES.map((t) => VERBS.map((v) => v.replace('%s', t))));
const ROLE = 'shop_manager';
const ADMIN = 'administrator';
const { logOnce } = require('./util.js');
const errText = (e) => String((e && e.message) || e).slice(0, 200);

// list: the caps to add (default all; an update adds only its new ones, so caps the owner removed stay removed).
// Returns false when the role couldn't be read or a cap wasn't added (callers retry later); a missing role is ok.
async function ensure(rp, list = CAPS, roleName = ROLE) {
  let role;
  try {
    role = await rp.getRole(roleName);
  } catch (e) {
    await rp.log(roleName + ' role not readable: ' + errText(e), 'warning');
    return false;
  }
  if (!role || typeof role !== 'object') return true;
  let ok = true;
  const has = role.capabilities && typeof role.capabilities === 'object' ? role.capabilities : role;
  // Bounded: at most 32 fixed capabilities; on activation, and once per new cap from admin_init (upgrade below).
  for (const cap of list) {
    // Any stored value counts: false = the owner denied it; never re-grant.
    if (Object.prototype.hasOwnProperty.call(has, cap)) continue;
    const r = await rp.addCap(roleName, cap);
    if (r && r.error) {
      ok = false;
      await rp.log(roleName + ': ' + cap + ' not added: ' + String(r.error).slice(0, 200), 'warning');
    }
  }
  return ok;
}

// The two shop-wide caps on the administrator role, as WooCommerce's installer does.
const ensureAdmin = (rp) => ensure(rp, SHOP, ADMIN);

// One-time grants, each step once so caps the owner later removes stay removed. Option value: '3' all done, or
// '<steps>:<retry ms>' after a failure (steps: S = shop_manager report cap, A = administrator caps). Older values:
// '2' (0.21.3) = 'S'; 'r<ms>' (0.21.3 failure) = nothing done, retry after ms.
// woocommerce_ name: the core never stored rp_shop_caps_v (0.21.3), so this ran on every admin page.
const VERSION = 'woocommerce_rpshop_caps_v';
const DONE = '3';
const HOUR = 3600000;

function parse(v) {
  if (v === '2') return { steps: 'S', retry: 0 };
  if (/^r\d+$/.test(v)) return { steps: '', retry: Number(v.slice(1)) };
  const m = /^([SA]*):(\d+)$/.exec(v);
  return m ? { steps: m[1], retry: Number(m[2]) } : { steps: '', retry: 0 };
}

// Activation: the grants not done yet (a reactivation must not bring back removed caps); no retry wait.
async function activate(rp) {
  const v = String((await rp.getOption(VERSION)) || '');
  if (v === DONE) return;
  const p = parse(v);
  const shop = p.steps.includes('S') || (await ensure(rp));
  const admin = p.steps.includes('A') || (await ensureAdmin(rp));
  await rp.updateOption(VERSION, shop && admin ? DONE : (shop ? 'S' : '') + (admin ? 'A' : '') + ':' + (Date.now() + HOUR));
}

// Updates don't run activation: the pending steps run from admin_init.
function register(rp) {
  rp.addAction('admin_init', async () => {
    let v;
    // Unreadable: change nothing (a write here could forget steps already done); hourly log.
    try { v = String((await rp.getOption(VERSION)) || ''); } catch (e) { await logOnce(rp, 'caps-option', 'shop capabilities: ' + errText(e), 'warning'); return; }
    if (v === DONE) return;
    let shop = false;
    let admin = false;
    try {
      const p = parse(v);
      shop = p.steps.includes('S');
      admin = p.steps.includes('A');
      // After a failure: wait an hour so a broken role doesn't cost every admin page.
      if (p.retry && Date.now() < p.retry) return;
      if (!shop) shop = await ensure(rp, ['view_woocommerce_reports']);
      if (!admin) admin = await ensureAdmin(rp);
      await rp.updateOption(VERSION, shop && admin ? DONE : (shop ? 'S' : '') + (admin ? 'A' : '') + ':' + (Date.now() + HOUR));
    } catch (e) {
      // A thrown error waits an hour too (no log line on every admin page); steps done so far are kept.
      try { await rp.updateOption(VERSION, (shop ? 'S' : '') + (admin ? 'A' : '') + ':' + (Date.now() + HOUR)); } catch (e2) { /* logged below */ }
      await logOnce(rp, 'caps-run', 'shop capabilities: ' + errText(e), 'warning');
    }
  });
}

module.exports = { ensure, ensureAdmin, activate, register, CAPS, SHOP };
