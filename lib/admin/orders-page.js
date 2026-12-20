// Admin › Orders (replaces the core post list for shop_order, which is show_ui: false).
// One screen: the list, or ?order=ID for one order. The core checks the capability and the form nonce.
const settings = require('../settings.js');
const orders = require('../orders.js');
const notes = require('../order-notes.js');
const emails = require('../emails.js');
const after = require('../after-payment.js');
const list = require('./orders-list.js');
const detail = require('./order-detail.js');
const { PAGE, SETTABLE } = require('./format.js');

const CAP = 'edit_shop_orders';
const BULK_MAX = 100;

function who(rp) {
  const u = (rp.context() || {}).user || {};
  return String(u.display_name || u.name || u.login || 'Staff').slice(0, 100);
}

const PAID = ['wc-processing', 'wc-completed'];
// As WooCommerce: stock back when a paid order is cancelled, refunded or set back to pending.
const RELEASED = ['wc-cancelled', 'wc-refunded', 'wc-pending'];
const errText = (e) => String((e && e.message) || e).slice(0, 300);

// Status change with WooCommerce's side effects: note (in setStatus), stock and coupon uses taken when
// marked paid and given back when cancelled or refunded (each once, by the order's flags), "completed" email.
// Side effects after the saved status are logged on failure, never undo it.
async function changeStatus(rp, s, order, status, by) {
  if (order.status === status) return false;
  await orders.setStatus(rp, order, status, {}, by);
  // Staff took the order over: a review or dispute closing later must not move it back to an old status.
  for (const k of ['_rps_status_before_review', '_rps_status_before_dispute']) {
    try { await rp.deletePostMeta(order.id, k); } catch (e) { /* only read while on hold for them */ }
  }
  // Fresh flags (another tab or the payment webhook may have taken stock meanwhile).
  order = (await orders.get(rp, order.id)) || order;
  let lines = null;
  const getLines = async () => lines || (lines = await orders.items(rp, order.id));
  try {
    if (PAID.includes(status)) await after.reserve(rp, s, order, await getLines());
    else if (RELEASED.includes(status)) await after.release(rp, s, order, await getLines());
  } catch (e) {
    await rp.log('stock for order #' + order.id + ' not updated: ' + errText(e), 'warning');
  }
  if (status === 'wc-completed') {
    try {
      await emails.orderCompleted(rp, s, order, await getLines());
    } catch (e) {
      await rp.log('completed email for order #' + order.id + ' failed: ' + require('../email-config.js').scrub(errText(e)), 'warning');
    }
  }
  return true;
}

async function handlePost(rp, s, post) {
  if (!(await rp.currentUserCan(CAP))) return { type: 'error', text: 'You are not allowed to change orders.' };
  const action = String(post.rps_action || '');
  const by = who(rp);

  if (action === 'bulk') {
    const status = String(post.bulk_status || '');
    if (!list.BULK[status]) return { type: 'error', text: 'Choose a bulk action first.' };
    const raw = Array.isArray(post['ids[]']) ? post['ids[]'] : Array.isArray(post.ids) ? post.ids : [post['ids[]'] || post.ids].filter(Boolean);
    const ids = [...new Set(raw.map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0))].slice(0, BULK_MAX);
    if (!ids.length) return { type: 'error', text: 'Select at least one order.' };
    let done = 0;
    let held = 0;
    // Bounded: at most one page of the list (20, capped at 100); orders read in one query.
    for (const o of await orders.getMany(rp, ids)) {
      // Authorized orders are changed one by one (capture first, or void the hold in the payment account).
      if (o.status === 'wc-phauthorized') { held++; continue; }
      if (!SETTABLE.includes(o.status)) continue;
      if (await changeStatus(rp, s, o, status, by)) done++;
    }
    return { type: 'success', text: done + (done === 1 ? ' order' : ' orders') + ' changed to ' + orders.LABEL[status].toLowerCase() + '.' + (held ? ' ' + held + (held === 1 ? ' order' : ' orders') + ' with a payment authorized skipped: open each to capture or change it.' : '') };
  }

  const order = await orders.get(rp, Number(post.order) || 0);
  if (!order) return { type: 'error', text: 'That order no longer exists.' };
  if (action === 'status') {
    const status = String(post.status || '');
    if (!SETTABLE.includes(status)) return { type: 'error', text: 'Choose a status from the list.' };
    const changed = await changeStatus(rp, s, order, status, by);
    return { type: 'success', text: changed ? 'Status changed to ' + orders.LABEL[status].toLowerCase() + '.' : 'The status was already ' + orders.LABEL[status].toLowerCase() + '.' };
  }
  if (action === 'capture') {
    let r;
    try {
      r = await require('../capture.js').run(rp, order.id, post.amount, (gw) => require('../gateways.js').canCapture(rp, gw));
    } catch (e) {
      await rp.log('capture for order #' + order.id + ' interrupted: ' + String((e && e.message) || e).slice(0, 300), 'error');
      r = { ok: false, message: 'The capture was interrupted. Check the order notes and your payment account before trying again.' };
    }
    return { type: r.ok ? 'success' : 'error', text: r.message };
  }
  if (action === 'refund') {
    let r;
    try {
      r = await require('../refund-run.js').run(rp, s, order.id, post, by);
    } catch (e) {
      await rp.log('refund for order #' + order.id + ' interrupted: ' + errText(e), 'error');
      r = { ok: false, message: 'The refund was interrupted. Check the order notes and your payment account before trying again.' };
    }
    return { type: r.ok ? 'success' : 'error', text: r.message };
  }
  if (action === 'duplicate') {
    let r;
    try {
      r = await require('../duplicate.js').run(rp, s, order, by, String(post.dup_token || ''));
    } catch (e) {
      await rp.log('duplicate of order #' + order.id + ' interrupted: ' + errText(e), 'error');
      r = { ok: false, message: 'The order could not be duplicated. Check the orders list (a copy may have been made); see Tools › Logs.' };
    }
    // Success opens the new order.
    return { type: r.ok ? 'success' : 'error', text: r.message, show: r.ok ? r.id : 0 };
  }
  if (action === 'gateway_action') {
    const id = String(post.gw_action || '');
    if (!/^[a-z0-9_]{2,40}$/.test(id)) return { type: 'error', text: 'Unknown action.' };
    let r;
    try {
      r = await require('../gateways.js').runOrderAction(rp, order, id);
    } catch (e) {
      await rp.log('gateway action for order #' + order.id + ' interrupted: ' + errText(e), 'error');
      r = { ok: false, message: 'The action was interrupted. See Tools › Logs.' };
    }
    return { type: r.ok ? 'success' : 'error', text: r.message };
  }
  if (action === 'note') {
    const t = await orders.siteTimes(rp);
    const added = await notes.add(rp, order.id, post.note, by, 'private', t.local);
    return added ? { type: 'success', text: 'Note added.' } : { type: 'error', text: 'Write a note first.' };
  }
  return { type: 'error', text: 'Unknown action.' };
}

function register(rp) {
  // Column layout for the order screen only (needs the admin permission).
  rp.addAction('admin_enqueue_scripts', () => {
    const get = (rp.request() || {}).get || {};
    if (get.page === PAGE || get.page === 'rp-shop-coupons') rp.enqueueStyle('rp-shop-admin-orders', 'assets/admin-orders.css');
    // Product editor (new: ?post_type=product; edit: post?post=ID): gallery picker. Tiny; exits when the box is absent.
    const path = String((rp.request() || {}).path || '');
    if (get.post_type === 'product' || /\/rp-admin\/post(?:$|[/?])/.test(path)) {
      rp.enqueueStyle('rp-shop-admin-product', 'assets/admin-product.css');
      rp.enqueueScript('rp-shop-admin-product', 'assets/admin-product.js', { strategy: 'defer' });
    }
  });
  rp.addMenuPage(PAGE, 'Orders', async (req) => {
    const s = await settings.load(rp);
    const get = (req && req.get) || {};
    let flash = null;
    if (req && req.method === 'POST') {
      try {
        flash = await handlePost(rp, s, req.post || {});
      } catch (e) {
        await rp.log('orders screen: ' + String((e && e.message) || e).slice(0, 500), 'error');
        flash = { type: 'error', text: 'Something went wrong. Nothing more was changed; see Tools › Logs.' };
      }
    }
    const id = Number((flash && flash.show) || (req && req.post && req.post.order) || get.order) || 0;
    try {
      return id ? await detail.render(rp, s, id, flash) : await list.render(rp, s, get, flash);
    } catch (e) {
      await rp.log('orders screen: ' + errText(e), 'error');
      return '<div class="wrap"><h1>' + rp.esc('Orders') + '</h1><div class="notice notice-error"><p>' + rp.esc('The orders could not be loaded. See Tools › Logs.') + '</p></div></div>';
    }
  }, { topLevel: true, menuTitle: 'Shop', submenuTitle: 'Orders', icon: 'shopping-cart', position: 56, capability: CAP });
  // Shop › Settings (the menu was "Orders" before 0.7.0; the Orders address is unchanged).
  // Each submenu guarded: one that throws is logged, the others still register.
  const { safe } = require('../safe-register.js');
  safe('coupons-page', () => require('./coupons-page.js').register(rp, PAGE));
  safe('customers-page', () => require('./customers-page.js').register(rp, PAGE));
  safe('reports-page', () => require('./reports-page.js').register(rp, PAGE));
  safe('settings-page', () => require('./settings-page.js').register(rp, PAGE));
}

module.exports = { register };
