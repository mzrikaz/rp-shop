// My account (/my-account/, WooCommerce's [woocommerce_my_account] shortcode) and its form handler
// POST /rp-shop/account. Settings: Shop › Settings › Accounts (s.accounts). Passwords: the core only.
// Saved payment methods come from gateways: filter rpshop_saved_methods ([], userId) -> [{gateway, id, label,
// expires}], removed with filter rpshop_saved_method_delete ({handled: false, ok: false}, gateway, id, userId).
const settings = require('../settings.js');
const users = require('./users.js');
const verify = require('./verify.js');
const signin = require('./view-signin.js');
const { markUncacheable } = require('../checkout.js');
const views = require('./view-account.js');
const { render: renderView } = require('../views.js');
const gateways = require('../gateways.js');
const { field } = require('../util.js');
const { ADDRESS } = require('../schema.js');
const { COUNTRIES } = require('../countries.js');
const { shipCountries } = require('../settings.js');
const { EMAIL_RE } = require('../util.js');
const states = require('../states.js');

const PATH = '/rp-shop/account';
const NONCE = 'rp-shop-account';
const GROUP = 'rp-shop';
const ID_RE = /^[a-z0-9_-]{2,40}$/;
const METHOD_RE = /^[A-Za-z0-9_-]{1,64}$/;
const PHONE_RE = /^[+0-9 ().-]{0,25}$/;
const home = (rp) => String((((rp.context() || {}).site || {}).url) || '/').replace(/\/?$/, '/');
const errText = (e) => String((e && e.message) || e).slice(0, 300);

// Gateways that can keep a card (supports 'tokens'), and this customer's saved methods (cleaned).
async function savedMethods(rp, userId) {
  let list = [];
  try {
    list = await rp.applyFilters('rpshop_saved_methods', [], userId);
  } catch (e) {
    await rp.log('saved methods filter failed: ' + errText(e), 'warning');
  }
  return (Array.isArray(list) ? list : []).filter((m) => m && ID_RE.test(String(m.gateway || '')) && METHOD_RE.test(String(m.id || '')))
    .slice(0, 10).map((m) => ({ gateway: String(m.gateway), id: String(m.id), label: field(m.label, 80) || 'Saved payment method', expires: field(m.expires, 10) }));
}

async function flashFrom(rp, get) {
  const token = field(get.rps_flash, 40);
  if (!/^[A-Za-z0-9_-]{16,40}$/.test(token)) return null;
  const f = await rp.cache.get('acct:' + token, GROUP);
  if (f) await rp.cache.delete('acct:' + token, GROUP);
  return f && typeof f === 'object' ? f : null;
}

const noticeOf = (f) => (f && f.text ? { kind: f.type === 'error' ? 'error' : f.type === 'success' ? 'success' : 'info', text: String(f.text) } : null);

async function render(rp) {
  const req = rp.request() || {};
  const get = req.get || {};
  // Per visitor: never page-cached (by path for /my-account/; the flag covers the shortcode on any other page).
  await markUncacheable(rp);
  const s = await settings.load(rp);
  const me = users.current(rp);
  let flash = await flashFrom(rp, get);
  let pendingConfirm = null;
  if (get.rps_confirm && !flash) {
    const r = await verify.check(rp, get.rps_confirm, me);
    if (r.state === 'ready') pendingConfirm = r;
    else flash = { type: r.type, text: r.text };
  }
  const nonce = await rp.createNonce(NONCE);
  const c = { s, get, values: (flash && flash.values) || {}, badField: (flash && flash.field) || '' };
  // templates/account/page.html (themes override it or any account/*.html part).
  const ctx = { notice: noticeOf(flash), action: home(rp) + PATH.slice(1), nonce };
  const page = (extra) => renderView(rp, 'account/page.html', Object.assign(ctx, extra));
  // Just signed out: the cart and its badge count stay with the account, not on this (maybe shared) browser.
  // read(0) clears the cookies only when they point at no guest cart, so a shared link can't empty a guest's cart.
  if (!me && get.rps_signed_out === '1') await require('../cart-store.js').read(rp, 0);
  if (!me) return page({ state: 'signed_out', signin: signin.data(rp, c) });
  // The Confirm button for an email link (the POST does the work; a page view never writes).
  if (pendingConfirm) return page({ state: 'confirm', confirm: { purpose: pendingConfirm.purpose === 'change' ? 'change' : 'confirm', email: String(pendingConfirm.email || ''), raw: String(pendingConfirm.raw || '') } });

  const view = ['orders', 'order', 'addresses', 'card', 'account'].includes(String(get.view)) ? String(get.view) : 'orders';
  const canKeep = (await gateways.available(rp)).some((g) => g.supports.includes('tokens'));
  const methods = view === 'card' || !canKeep ? await savedMethods(rp, me.id) : [];
  const showCard = canKeep || methods.length > 0;
  const data = { state: 'signed_in', nav: await views.nav(rp, view === 'order' ? 'orders' : view, showCard) };
  try {
    if (view === 'order') Object.assign(data, { view: 'order' }, await views.orderDetail(rp, s, me, Number(get.id) || 0));
    else if (view === 'addresses') Object.assign(data, { view: 'addresses', addresses: views.addressesData(await users.addresses(rp, me.id), shipCountries(s, COUNTRIES).sort((a, b) => COUNTRIES[a].localeCompare(COUNTRIES[b]))) });
    else if (view === 'card' && showCard) {
      // Add a payment method (0.30.0): the gateways' own forms, only when asked for (?add=1).
      const canAdd = await gateways.canAddMethods(rp);
      const adding = canAdd && String(get.add) === '1';
      const forms = adding ? await gateways.addMethodForms(rp, me.id, s.currency, home(rp) + 'my-account/?view=card') : [];
      // Back after adding one: rps_added=1 from the add-on, or Stripe-style redirect_status after a bank or 3D Secure page.
      const rs = String(get.redirect_status || '');
      const added = !adding && (String(get.rps_added) === '1' || rs === 'succeeded' || rs === 'processing');
      const addFailed = !adding && rs === 'failed';
      Object.assign(data, { view: 'card', methods, can_add: canAdd, adding, add_forms: forms, add_url: home(rp) + 'my-account/?view=card&add=1', card_url: home(rp) + 'my-account/?view=card', added, add_failed: addFailed, several: forms.length > 1 });
    }
    else if (view === 'account') {
      const p = (await users.profile(rp, me.id)) || { email: '', first_name: '', last_name: '' };
      const pend = await verify.pending(rp, me.id);
      Object.assign(data, { view: 'account', details: views.detailsData(rp, p, await verify.isVerified(rp, me.id, p.email), pend && pend.purpose === 'change' ? pend : null, me.roles.length === 0 || me.roles.every((r) => r === 'customer' || r === 'subscriber')) });
    } else Object.assign(data, { view: 'orders', orders: await views.orderList(rp, s, me, Math.min(1000, Math.max(1, parseInt(get.paged, 10) || 1))) });
  } catch (e) {
    await rp.log('my account (' + view + '): ' + errText(e), 'error');
    data.view = 'error';
  }
  return page(data);
}

// Back to My account with a message (and the typed values after an error; never passwords).
async function back(rp, view, f) {
  const token = rp.randomToken(18);
  await rp.cache.set('acct:' + token, f, { group: GROUP, ttl: 300 });
  return rp.redirect(home(rp) + 'my-account/?rps_flash=' + token + (view ? '&view=' + view : ''), 303, { safe: true });
}

// Posts from other sites are refused (guest nonces are shared): Sec-Fetch-Site when sent, else Origin.
function foreign(rp, req) {
  const h = req.headers || {};
  const site = String((home(rp).match(/^https?:\/\/[^/]+/i) || [''])[0]).toLowerCase();
  const origin = String(h.origin || h.Origin || '').toLowerCase();
  const fetchSite = String(h['sec-fetch-site'] || h['Sec-Fetch-Site'] || '').toLowerCase();
  return fetchSite ? fetchSite === 'cross-site' : site !== '' && origin !== '' && origin !== 'null' && origin !== site;
}

// Names from view-account FORM_PREFIX (rps_bill_*, rps_ship_*); old billing_* names only from a form opened before 0.24.5.
function cleanAddress(post, kind, s) {
  const pre = views.FORM_PREFIX[kind];
  const val = (k) => (post[pre + k] !== undefined ? post[pre + k] : post[kind + '_' + k]);
  const out = {};
  for (const k of ADDRESS) out[k] = field(val(k), k === 'country' ? 2 : 150);
  out.country = out.country.toUpperCase();
  if (out.country && !shipCountries(s, COUNTRIES).includes(out.country)) return { error: 'Please choose a country from the list.' };
  if (!PHONE_RE.test(out.phone)) return { error: 'Please enter a valid phone number.' };
  // State: a code from the country's list (a state from another country, after a country change, is dropped
  // and the form then shows the new country's list).
  const sc = val('state_country');
  const builtFor = String(sc === undefined ? out.country : sc).toUpperCase();
  if (builtFor !== out.country) out.state = '';
  const st = states.normalise(out.country, out.state);
  out.state = st === null ? '' : st;
  return { address: out, stateMissing: st === null || (states.rules(out.country).required && !out.state && !!out.country) };
}

async function handle(rp, req) {
  const post = req.post || req.params || {};
  const action = String(post.rps_action || '');
  const ip = String((rp.request() || {}).ip || 'unknown');
  const rl = await rp.rateLimit('rp-shop-account:' + ip, 60, 600);
  if (rl && rl.allowed === false) return back(rp, '', { type: 'error', text: 'Too many attempts. Please wait a few minutes and try again.' });
  if (foreign(rp, req) || !(await rp.verifyNonce(post._wpnonce, NONCE))) return back(rp, '', { type: 'error', text: 'Your session expired. Please try again.' });
  const s = await settings.load(rp);
  const me = users.current(rp);
  try {
    if (action === 'register') {
      if (me) return back(rp, '', { type: 'info', text: 'You are already signed in.' });
      if (!s.accounts.signup_account) return back(rp, '', { type: 'error', text: 'Sign-up is not available.' });
      const values = { email: field(post.email, 190), first_name: field(post.first_name, 80), last_name: field(post.last_name, 80), username: field(post.username, 50) };
      // Typing mistakes don't count against the shared limit (many customers share one mobile IP).
      if (!values.first_name) return back(rp, '', { type: 'error', text: 'Please enter your first name.', values, field: 'first_name' });
      if (!values.last_name) return back(rp, '', { type: 'error', text: 'Please enter your last name.', values, field: 'last_name' });
      if (!EMAIL_RE.test(values.email)) return back(rp, '', { type: 'error', text: 'Please enter a valid email address.', values, field: 'email' });
      const rl2 = await rp.rateLimit('rp-shop-signup:' + ip, 20, 3600);
      if (rl2 && rl2.allowed === false) return back(rp, '', { type: 'error', text: 'Too many attempts. Please wait a few minutes and try again.', values });
      const made = await users.create(rp, {
        email: values.email, first_name: values.first_name, last_name: values.last_name,
        username: s.accounts.gen_username ? undefined : String(post.username || ''), password: s.accounts.gen_password ? undefined : String(post.password || ''),
      });
      if (made.error) return back(rp, '', { type: 'error', text: made.error, values, field: made.field });
      // Browser session only (remember: false): see AGENTS.md (sign-up before the email is proven).
      let signedIn = true;
      try { await rp.loginUser(made.id, { remember: false }); } catch (e) { signedIn = false; await rp.log('new customer #' + made.id + ' not signed in: ' + errText(e), 'warning'); }
      // Checkout prefill: email and name as WooCommerce keeps them (the address follows the first order).
      try {
        await rp.updateUserMeta(made.id, 'billing_email', values.email.toLowerCase());
        await rp.updateUserMeta(made.id, 'billing_first_name', values.first_name);
        await rp.updateUserMeta(made.id, 'billing_last_name', values.last_name);
      } catch (e) { await rp.log('billing meta for customer #' + made.id + ': ' + errText(e), 'warning'); }
      // Owner's decision: the account works at once; confirming the email is optional (it adds earlier guest orders).
      let sent = false;
      try { sent = await verify.send(rp, made.id, values.email.toLowerCase(), 'confirm', values.first_name); } catch (e) { await rp.log('confirmation email for customer #' + made.id + ' not sent: ' + require('../email-config.js').scrub(errText(e)), 'warning'); }
      // The password link is in the confirmation email: only promise it when that was sent and the customer is signed in.
      const pw = s.accounts.gen_password && signedIn ? (sent ? ' We emailed you a link to set your password.' : ' To set your password, use "Lost your password?" on the sign-in form.') : '';
      const text = (signedIn ? 'Welcome! Your account is ready and you are signed in.' : 'Your account is ready. To sign in, use "Lost your password?" to set your password.') + pw +
        (sent ? ' If you ordered from us before as a guest, you can confirm your email (link in the same email) to see those orders here. This is optional.' : '');
      return back(rp, '', { type: 'success', text });
    }
    if (!me) return back(rp, '', { type: 'error', text: 'Please sign in first.' });
    if (action === 'confirm') {
      const p = await users.profile(rp, me.id);
      const r = await verify.confirm(rp, post.rps_confirm, me, p ? p.email : '');
      return back(rp, r.type === 'success' ? 'orders' : 'account', r);
    }
    if (action === 'addresses') {
      const b = cleanAddress(post, 'billing', s);
      const sh = cleanAddress(post, 'shipping', s);
      if (b.error || sh.error) return back(rp, 'addresses', { type: 'error', text: b.error || sh.error });
      await users.saveAddresses(rp, me.id, { billing: b.address, shipping: sh.address });
      return back(rp, 'addresses', b.stateMissing || sh.stateMissing ? { type: 'info', text: 'Addresses saved. Please choose your state or province from the list and save again.' } : { type: 'success', text: 'Addresses saved.' });
    }
    if (action === 'names') {
      const first = field(post.first_name, 80);
      const last = field(post.last_name, 80);
      if (!first || !last) return back(rp, 'account', { type: 'error', text: 'Please enter your first and last name.' });
      const r = await rp.api('POST', '/wp/v2/users/' + me.id, { first_name: first, last_name: last });
      // Same names at checkout (as at sign-up).
      if (r && Number(r.id) === me.id) {
        try {
          await rp.updateUserMeta(me.id, 'billing_first_name', first);
          await rp.updateUserMeta(me.id, 'billing_last_name', last);
        } catch (e) { await rp.log('billing names for customer #' + me.id + ': ' + errText(e), 'warning'); }
      }
      return back(rp, 'account', r && Number(r.id) === me.id ? { type: 'success', text: 'Name saved.' } : { type: 'error', text: 'Your name could not be saved. Please try again.' });
    }
    if (action === 'resend' || action === 'email') {
      const rl3 = await rp.rateLimit('rp-shop-verify-mail:' + me.id, 3, 3600);
      if (rl3 && rl3.allowed === false) return back(rp, 'account', { type: 'error', text: 'We already sent a few emails. Please check your inbox, or try again in an hour.' });
      const p = await users.profile(rp, me.id);
      if (!p) return back(rp, 'account', { type: 'error', text: 'Your account could not be loaded. Please try again.' });
      if (action === 'resend') {
        const sent = await verify.send(rp, me.id, p.email.toLowerCase(), 'confirm', p.first_name);
        return back(rp, 'account', sent ? { type: 'success', text: 'We sent the confirmation email again.' } : { type: 'error', text: 'We could not send another email to this address today. Please check your inbox, or try again tomorrow.' });
      }
      // Email change: customers only (staff use their admin profile); takes effect when the new address confirms.
      if (!me.roles.every((r) => r === 'customer' || r === 'subscriber')) return back(rp, 'account', { type: 'error', text: 'Staff accounts change their email in the admin profile screen.' });
      const email = field(post.email, 190).toLowerCase();
      if (!EMAIL_RE.test(email)) return back(rp, 'account', { type: 'error', text: 'Please enter a valid email address.' });
      if (email === p.email.toLowerCase()) return back(rp, 'account', { type: 'info', text: 'That is already your email address.' });
      const sent = await verify.send(rp, me.id, email, 'change', p.first_name);
      return back(rp, 'account', sent ? { type: 'success', text: 'We sent a link to ' + email + '. Your email changes when you open it.' } : { type: 'error', text: 'We could not send an email to that address right now. Please try again tomorrow.' });
    }
    if (action === 'remove_method') {
      const gw = String(post.gateway || '');
      const id = String(post.method_id || '');
      if (!ID_RE.test(gw) || !METHOD_RE.test(id)) return back(rp, 'card', { type: 'error', text: 'That card could not be found.' });
      let r = null;
      try { r = await rp.applyFilters('rpshop_saved_method_delete', { handled: false, ok: false }, gw, id, me.id); } catch (e) { await rp.log('saved method delete failed: ' + errText(e), 'warning'); }
      return back(rp, 'card', r && r.handled === true && r.ok === true ? { type: 'success', text: 'Payment method removed.' } : { type: 'error', text: 'That payment method could not be removed. Please try again or contact us.' });
    }
    return back(rp, '', { type: 'error', text: 'Nothing was changed.' });
  } catch (e) {
    await rp.log('my account action ' + action.replace(/[^a-z_]/g, '').slice(0, 20) + ': ' + errText(e), 'error');
    return back(rp, '', { type: 'error', text: 'Something went wrong. Please try again.' });
  }
}

function register(rp) {
  rp.addShortcode('woocommerce_my_account', () => render(rp));
  // The core sign-in / sign-out / password screens customers reach from My account, in the store's look.
  rp.enqueueStyle('rp-shop-login', 'assets/login.css', { where: 'login' });
  // The site logo over the core mark, only when one is set (lib/login-logo.js).
  require('../login-logo.js').register(rp);
  rp.registerPage(PATH, (req) => handle(rp, req), ['POST']);
}

module.exports = { register, savedMethods };
