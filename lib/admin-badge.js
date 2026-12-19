// Orders that need processing: a count bubble on the Shop menu and its Orders item, and a card in the Shop sales box.
// "To process" = Processing (paid, waiting for staff to ship), as WooCommerce's menu bubble. On-hold orders are left
// out: some wait for the payment provider (the box counts those under "Waiting for payment").
// Staff only (edit_shop_orders); nothing on visitor pages. The count is orders.counts() (cached 5 min, cleared on
// order create and every status change), passed to the browser as a number only.
const orders = require('./orders.js');

const CAP = 'edit_shop_orders';
const KEY = 'wc-processing';

// Orders to process, or null when the counts can't be read (callers never show that as zero).
async function toProcess(rp) {
  try {
    const c = await orders.counts(rp);
    return Number(c && c[KEY]) || 0;
  } catch (e) {
    return null;
  }
}

function register(rp) {
  rp.addAction('admin_enqueue_scripts', async () => {
    if (!(await rp.currentUserCan(CAP))) return;
    const n = await toProcess(rp);
    if (!(n > 0)) return;
    rp.enqueueStyle('rp-shop-admin-badge', 'assets/admin-badge.css');
    rp.enqueueScript('rp-shop-admin-badge', 'assets/admin-badge.js', { strategy: 'defer' });
    rp.localizeScript('rp-shop-admin-badge', 'rpShopBadge', { count: Math.min(n, 9999), label: n === 1 ? 'order to process' : 'orders to process' });
  });
}

module.exports = { register, toProcess, CAP };
