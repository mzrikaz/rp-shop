// Shop › Settings: tabs General, Shipping, Tax, Payments, Accounts, Emails, Pages (as WooCommerce › Settings).
// Admins and shop managers (manage_woocommerce). The core checks the capability and the form nonce;
// POST re-checks the capability before any change. Each tab checks all its fields before saving any.
// Tab modules: render(rp, s, get, over) -> HTML (over: posted values after a refused save), save(rp, post) -> {type, text,
// get?} (get: query values the screen shows next, e.g. the zone just added).
const settings = require('../settings.js');
const { notice } = require('./format.js');
const f = require('./form.js');

const PAGE = 'rp-shop-settings';
const CAP = 'manage_woocommerce';
const TABS = {
  general: { label: 'General', mod: () => require('./settings-general.js') },
  shipping: { label: 'Shipping', mod: () => require('./settings-shipping.js') },
  // 0.31.0: tax options, rates per class (ZIP / city rules), CSV import and export.
  tax: { label: 'Tax', mod: () => require('./settings-tax.js') },
  payments: { label: 'Payments', mod: () => require('./settings-payments.js') },
  accounts: { label: 'Accounts', mod: () => require('./settings-accounts.js') },
  emails: { label: 'Emails', mod: () => require('./settings-emails.js') },
  pages: { label: 'Pages', mod: () => require('./settings-pages.js') },
};

const errText = (e) => String((e && e.message) || e).slice(0, 300);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
// Tabs that draw their own forms (one per action).
const OWN_FORMS = new Set(['payments', 'shipping', 'tax']);

function tabs(rp, current) {
  return '<nav class="nav-tab-wrapper" aria-label="' + rp.esc('Shop settings') + '">' + Object.keys(TABS).map((t) =>
    '<a class="nav-tab' + (t === current ? ' nav-tab-active' : '') + '" href="' + rp.esc(rp.adminUrl('page?page=' + PAGE + '&tab=' + t)) + '"' + (t === current ? ' aria-current="page"' : '') + '>' + rp.esc(TABS[t].label) + '</a>').join('') + '</nav>';
}

async function handlePost(rp, tab, known, post) {
  if (!(await rp.currentUserCan(CAP))) return { type: 'error', text: 'You are not allowed to change shop settings.' };
  // A form for a tab that does not exist saves nothing (never falls through to General).
  if (!known) return { type: 'error', text: 'Nothing was saved: unknown settings tab.' };
  let flash;
  try {
    flash = await TABS[tab].mod().save(rp, post);
  } catch (e) {
    await rp.log('shop settings (' + tab + '): ' + errText(e), 'error');
    flash = { type: 'error', text: 'Something went wrong while saving. Some values may not be saved; see Tools › Logs.' };
  }
  // Checkout and emails read the settings through a 10-minute cache: start fresh after any save attempt.
  try { await settings.forget(rp); } catch (e) { await rp.log('shop settings cache not cleared: ' + errText(e), 'warning'); }
  return flash;
}

async function screen(rp, req) {
  const get = { ...((req && req.get) || {}) };
  const known = !own(get, 'tab') || own(TABS, String(get.tab));
  const tab = own(get, 'tab') && own(TABS, String(get.tab)) ? String(get.tab) : 'general';
  const post = (req && req.post) || {};
  let flash = null;
  if (req && req.method === 'POST') flash = await handlePost(rp, tab, known, post);
  // Only plain short values a tab chose (never posted input): e.g. zone=12 after adding zone 12.
  if (flash && flash.get && typeof flash.get === 'object') for (const [k, v] of Object.entries(flash.get)) if (/^[a-z_]{1,20}$/.test(k)) get[k] = String(v).slice(0, 20);
  // After a refused save the form shows what was typed (passwords never), not the stored values.
  const over = flash && flash.type === 'error' && known ? post : null;
  let body;
  try {
    const s = await settings.load(rp);
    const mod = TABS[tab].mod();
    const inner = await mod.render(rp, s, get, over);
    // A tab with canSave (Accounts: administrators only) shows no Save button to others.
    const saver = typeof mod.canSave === 'function' ? await mod.canSave(rp) : true;
    // A tab view that prints its own Save button (Emails › one email: Save must come before Send a test, so Enter saves).
    const ownSubmit = typeof mod.ownSubmit === 'function' && mod.ownSubmit(get);
    // Payments and Shipping draw their own forms (one per action); the other tabs are one form each.
    body = OWN_FORMS.has(tab) ? inner : '<form method="post" class="rps-settings-form">' + inner + (saver && !ownSubmit ? f.submit(rp) : '') + '</form>';
  } catch (e) {
    await rp.log('shop settings (' + tab + '): ' + errText(e), 'error');
    body = '<div class="notice notice-error"><p>' + rp.esc('This tab could not be loaded. See Tools › Logs.') + '</p></div>';
  }
  return '<div class="wrap rps-settings"><h1>' + rp.esc('Shop settings') + '</h1>' + tabs(rp, tab) + notice(rp, flash) + body + '</div>';
}

function register(rp, parent) {
  rp.addAction('admin_enqueue_scripts', () => {
    const get = (rp.request() || {}).get || {};
    if (get.page !== PAGE) return;
    rp.enqueueStyle('rp-shop-admin-settings', 'assets/admin-settings.css');
    if (get.tab === 'payments' && get.section) rp.enqueueScript('rp-shop-admin-settings', 'assets/admin-settings.js', { strategy: 'defer' });
  });
  rp.addSubmenuPage(parent, PAGE, 'Settings', (req) => screen(rp, req), { capability: CAP });
}

module.exports = { register, PAGE };
