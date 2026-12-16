// Shop › Coupons (submenu of rp-shop-orders): list, add, edit, trash, restore. Menu: manage_woocommerce; saving needs
// edit_shop_coupons, trash/restore delete_shop_coupons (re-checked on every POST; the core checks the form nonce).
// Coupon codes never reach visitors: shop_coupon is non-public (no front address, search, sitemap or visitor REST).
const settings = require('../settings.js');
const store = require('../coupon-store.js');
const form = require('./coupon-form.js');
const list = require('./coupons-list.js');
const { notice } = require('./format.js');

const CAP = 'manage_woocommerce';
const errText = (e) => String((e && e.message) || e).slice(0, 300);

async function caps(rp) {
  return { edit: await rp.currentUserCan('edit_shop_coupons'), delete: await rp.currentUserCan('delete_shop_coupons') };
}

// Returns {flash, editId, over}: what to show after the POST.
async function handlePost(rp, s, post, can) {
  if (!(await rp.currentUserCan(CAP))) return { flash: { type: 'error', text: 'You are not allowed to manage coupons.' } };
  const action = String(post.rps_action || '');
  const id = Number(post.coupon) || 0;
  if (action === 'trash' || action === 'restore') {
    if (!can.delete) return { flash: { type: 'error', text: 'You are not allowed to delete coupons.' } };
    const c = await store.get(rp, id, true);
    if (!c) return { flash: { type: 'error', text: 'That coupon no longer exists.' } };
    if (action === 'trash') {
      if (c.status === 'trash') return { flash: { type: 'success', text: 'Coupon ' + c.code + ' is already in the trash.' } };
      return (await store.trash(rp, id)) ? { flash: { type: 'success', text: 'Coupon ' + c.code + ' moved to the trash. Customers can no longer use it.' } } : { flash: { type: 'error', text: 'The coupon could not be trashed. See Tools › Logs.' } };
    }
    if (c.status !== 'trash') return { flash: { type: 'success', text: 'Coupon ' + c.code + ' is not in the trash.' } };
    const taken = await store.codeTaken(rp, c.code, c.id);
    if (taken) return { flash: { type: 'error', text: 'Not restored: another coupon (#' + taken.id + ') now uses the code ' + c.code + '.' } };
    return (await store.restore(rp, id)) ? { flash: { type: 'success', text: 'Coupon ' + c.code + ' restored as a draft.' } } : { flash: { type: 'error', text: 'The coupon could not be restored. See Tools › Logs.' } };
  }
  if (action === 'save') {
    if (!can.edit) return { flash: { type: 'error', text: 'You are not allowed to edit coupons.' } };
    const old = id ? await store.get(rp, id) : null;
    if (id && !old) return { flash: { type: 'error', text: 'That coupon no longer exists (it may be in the trash).' } };
    const products = new Set((await form.productOptions(rp)).map(([v]) => v));
    const r = await form.read(rp, s, post, old, products);
    if (r.errors.length) return { flash: { type: 'error', text: 'Nothing was saved. ' + r.errors.join(' ') }, editId: id || 'new', over: post };
    const saved = await store.save(rp, id, r.values, old);
    if (!saved.id) return { flash: { type: 'error', text: saved.error }, editId: id || 'new', over: post };
    if (saved.error) return { flash: { type: 'warning', text: saved.error }, editId: saved.id };
    return { flash: { type: 'success', text: (id ? 'Coupon updated: ' : 'Coupon created: ') + r.values.code + '.' + (r.values.status === 'publish' ? '' : ' It is a draft: customers cannot use it yet.') }, editId: saved.id };
  }
  return { flash: { type: 'error', text: 'Unknown action.' } };
}

async function editScreen(rp, s, editId, flash, over, can) {
  const e = rp.esc;
  const back = '<a class="page-title-action" href="' + e(list.url(rp)) + '">' + e('Back to coupons') + '</a>';
  if (!can.edit) return '<div class="wrap"><h1>' + e('Coupons') + '</h1>' + notice(rp, { type: 'error', text: 'You are not allowed to edit coupons.' }) + '</div>';
  const coupon = editId === 'new' ? null : await store.get(rp, editId);
  if (editId !== 'new' && !coupon) return '<div class="wrap"><h1 class="wp-heading-inline">' + e('Coupon not found') + '</h1> ' + back + '<hr class="wp-header-end"><p>' + e('It may have been moved to the trash.') + '</p></div>';
  const action = list.url(rp, 'edit=' + (coupon ? coupon.id : 'new'));
  return '<div class="wrap rps-settings"><h1 class="wp-heading-inline">' + e(coupon ? 'Edit coupon ' + coupon.code : 'Add coupon') + '</h1> ' + back + '<hr class="wp-header-end">' + notice(rp, flash)
    + (s.coupons ? '' : notice(rp, { type: 'warning', text: 'Coupons are turned off in Shop › Settings › General.' }))
    + await form.render(rp, s, coupon, over, action) + '</div>';
}

function register(rp, parent) {
  // Assets only on the add / edit screen.
  rp.addAction('admin_enqueue_scripts', () => {
    const get = (rp.request() || {}).get || {};
    if (get.page !== list.PAGE || !get.edit) return;
    rp.enqueueStyle('rp-shop-admin-coupons', 'assets/admin-coupons.css');
    rp.enqueueScript('rp-shop-admin-coupons', 'assets/admin-coupons.js', { strategy: 'defer' });
  });
  rp.addSubmenuPage(parent, list.PAGE, 'Coupons', async (req) => {
    const get = (req && req.get) || {};
    try {
      const s = await settings.load(rp);
      const can = await caps(rp);
      let result = {};
      if (req && req.method === 'POST') {
        try {
          result = await handlePost(rp, s, req.post || {}, can);
        } catch (e) {
          await rp.log('coupons screen: ' + errText(e), 'error');
          result = { flash: { type: 'error', text: 'Something went wrong. Check the coupon before trying again; see Tools › Logs.' } };
        }
      }
      const editId = result.editId || (get.edit === 'new' ? 'new' : Number(get.edit) > 0 ? Number(get.edit) : 0);
      // After a trash or restore, the list (not the form) is shown.
      if (editId && !(req && req.method === 'POST' && !result.editId)) return await editScreen(rp, s, editId, result.flash, result.over || null, can);
      return await list.render(rp, s, get, result.flash, can);
    } catch (e) {
      await rp.log('coupons screen: ' + errText(e), 'error');
      return '<div class="wrap"><h1>' + rp.esc('Coupons') + '</h1><div class="notice notice-error"><p>' + rp.esc('The coupons could not be loaded. See Tools › Logs.') + '</p></div></div>';
    }
  }, { capability: CAP });
}

module.exports = { register };
