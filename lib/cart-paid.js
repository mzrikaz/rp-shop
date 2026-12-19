// A paid order's products leave the cart it was placed from (Cart mode; order meta _rps_cart = cart token,
// _rps_cart_items = what was ordered). Two ways in, both checking the order's own status, never the sender:
// - action rpshop_order_paid: it runs inside the gateway's request (fired_by is then the gateway plugin, 0.25.0
//   skipped those, so gateway-reported payments never emptied the cart). A forged event can only do what payment
//   does, once, and only for an order that really is paid.
// - the order received page (built-in or the owner's thank-you page), with the key-checked order (order-views.js):
//   a fallback, and it keeps the menu badge right.
const store = require('./cart-store.js');

// Paid: money taken or held on the card. On hold counts only when it isn't waiting for the gateway to settle.
function paid(order) {
  if (!order) return false;
  if (['wc-processing', 'wc-completed', 'wc-phauthorized'].includes(order.status)) return true;
  return order.status === 'wc-on-hold' && String((order.meta || {})._rps_awaiting_gateway || '') !== 'yes';
}

// Once per order: the unique meta _rps_cart_taken is added first (the paid event and the order page can't both
// take the products out); it is removed again when the take-out fails, so the next view or event tries again.
async function takeOrderOut(rp, id) {
  let claimed = false;
  try {
    const token = await rp.getPostMeta(id, '_rps_cart');
    if (!token) return;
    if (!(await rp.addPostMeta(id, '_rps_cart_taken', '1', true))) return;
    claimed = true;
    let ordered = await rp.getPostMeta(id, '_rps_cart_items');
    if (typeof ordered === 'string') { try { ordered = JSON.parse(ordered); } catch (e) { ordered = []; } }
    await store.takeOut(rp, token, ordered, Number(await rp.getPostMeta(id, '_customer_user')) || 0);
    await rp.updatePostMeta(id, '_rps_cart', '');
  } catch (e) {
    await rp.log('order #' + id + ': cart not emptied: ' + String((e && e.message) || e).slice(0, 200), 'warning');
    if (claimed) { try { await rp.deletePostMeta(id, '_rps_cart_taken'); } catch (x) { /* stays claimed: logged above */ } }
  }
}

// order: the key-checked order or null (wrong key, too many lookups). uid: the visitor's account (0 for guests).
async function afterReceived(rp, order, uid) {
  try {
    if (paid(order)) {
      await linkExpress(rp, Number(order.id), uid);
      await takeOrderOut(rp, Number(order.id));
    }
    await store.setCountCookie(rp, (await store.read(rp, uid)).items);
  } catch (e) { /* the badge only; the order page still shows */ }
}

// Express orders from the cart (lib/express.js) carry _rps_express_cart: the gateway's request can't read RP Shop's
// cart cookie, so the visitor's own cart is linked here, once, when the order is theirs (same account, or a guest
// order seen by a guest from the address it was placed from, so a shared order link can't touch someone else's cart).
async function linkExpress(rp, id, uid) {
  if (String((await rp.getPostMeta(id, '_rps_express_cart')) || '') !== '1') return;
  await rp.updatePostMeta(id, '_rps_express_cart', '');
  if (Number(await rp.getPostMeta(id, '_customer_user')) !== (Number(uid) || 0)) return;
  const ipNow = String((rp.request() || {}).ip || '');
  if (!uid && (!ipNow || String((await rp.getPostMeta(id, '_customer_ip_address')) || '') !== ipNow)) return;
  if (await rp.getPostMeta(id, '_rps_cart')) return;
  const c = await store.read(rp, uid);
  if (c.row && c.row.token) await rp.updatePostMeta(id, '_rps_cart', String(c.row.token));
}

function register(rp) {
  rp.addAction('rpshop_order_paid', async (orderId) => {
    const id = Number(orderId) || 0;
    if (!Number.isInteger(id) || id <= 0) return;
    const order = await require('./orders.js').get(rp, id);
    if (!paid(order)) return;
    await takeOrderOut(rp, id);
  });
}

module.exports = { register, afterReceived, paid };
