// Email confirmation for customer accounts. Owner's decision: past guest orders join an account only after the
// customer proves the email is theirs. A link with a one-time token (only its SHA-256 is stored, 48 hours) opens
// My account with a Confirm button; the POST (signed in as the same account) does the work, so a page view never
// writes. Signed in as that account: someone who signs up with another person's email can't pull that person's
// orders in by getting them to click the link. Also used to change an account's email (purpose 'change').
const { field, EMAIL_RE } = require('../util.js');
const orders = require('../orders.js');

const META = 'rp_shop_email_token';
const VERIFIED = 'rp_shop_email_verified';
const TTL = 48 * 3600;
const LINK_MAX = 50;
const RAW_RE = /^([1-9]\d{0,9})\.([A-Za-z0-9_-]{20,80})$/;
// Names in emails: letters, marks, spaces, . ' - only (no links or sentences in a site-branded email).
const NAME_RE = /^[\p{L}\p{M} .'-]{1,80}$/u;

const home = (rp) => String((((rp.context() || {}).site || {}).url) || '/').replace(/\/?$/, '/');
const now = () => Math.floor(Date.now() / 1000);
const site = (rp) => String(((rp.context() || {}).site || {}).name || 'Our store').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 100);
const wrap = (inner) => '<div style="font-family:Arial,sans-serif;color:#333;max-width:600px">' + inner + '</div>';

// Sends the link to `email`. purpose: 'confirm' (new account) or 'change' (new address for an existing one).
// Max 3 emails a day to one address, whoever asks (the shop must not be a way to mail strangers).
async function send(rp, userId, email, purpose, firstName) {
  if (!EMAIL_RE.test(email)) return false;
  // Per purpose: strangers' change requests can't use up a person's own confirmation emails.
  const kind = purpose === 'change' ? 'change' : 'confirm';
  const rl = await rp.rateLimit('rp-shop-mail-to:' + kind + ':' + (await rp.hash('sha256', email.toLowerCase())), 3, 86400);
  if (rl && rl.allowed === false) return false;
  const token = rp.randomToken(32);
  const h = await rp.hash('sha256', token);
  await rp.updateUserMeta(userId, META, JSON.stringify({ h, email, purpose: purpose === 'change' ? 'change' : 'confirm', exp: now() + TTL }));
  // The core silently refuses some rp_ names (options, 0.21.2): never mail a link that can't work.
  if (!String((await rp.getUserMeta(userId, META)) || '').includes(h)) {
    await rp.log('email confirmation: token not stored (user meta ' + META + ')', 'warning');
    return false;
  }
  const url = home(rp) + 'my-account/?rps_confirm=' + Number(userId) + '.' + token;
  const e = rp.esc;
  const lost = home(rp) + 'rp-login?action=lostpassword';
  const name = purpose !== 'change' && NAME_RE.test(field(firstName, 80)) ? ' ' + e(field(firstName, 80)) : '';
  const intro = purpose === 'change'
    ? '<p>Someone asked to use this email address for an account at ' + e(site(rp)) + '. If it was you, confirm it below.</p>'
    : '<p>Welcome to ' + e(site(rp)) + '. Your account is ready to use.</p><p>If you ordered from us before without an account, confirm your email address and those orders appear in your account. This is optional.</p>';
  const setPw = purpose === 'change' ? '' : '<p>To set or change your password: <a href="' + e(lost) + '">' + e(lost) + '</a></p>';
  const html = wrap('<p>Hi' + name + ',</p>' + intro + '<p><a href="' + e(url) + '">Confirm my email address</a></p>' +
    '<p>The link works for 48 hours, while you are signed in to your account.</p>' + setPw + '<p>If you did not ask for this, ignore this email.</p>');
  await rp.sendMail(email, site(rp) + ': confirm your email address', '', undefined, { html });
  return true;
}

// Tells the old address that the account email changed (the owner of the account can react if it wasn't them).
async function notifyChanged(rp, oldEmail) {
  if (!EMAIL_RE.test(oldEmail)) return;
  const lost = home(rp) + 'rp-login?action=lostpassword';
  const e = rp.esc;
  await rp.sendMail(oldEmail, site(rp) + ': your account email was changed', '', undefined, {
    html: wrap('<p>Hi,</p><p>The email address of your account at ' + e(site(rp)) + ' was just changed to another address.</p>' +
      '<p>If this was not you, reset your password now: <a href="' + e(lost) + '">' + e(lost) + '</a>, and contact us.</p>'),
  });
}

// Joins this email's guest orders to the account (at most LINK_MAX per confirmation; newest first). The database
// match may ignore case or accents, so each order's email is compared exactly here as well.
async function linkOrders(rp, userId, email) {
  const r = await rp.queryPosts({
    post_type: 'shop_order', post_status: orders.STATUS_NAMES, posts_per_page: LINK_MAX, orderby: 'date', order: 'DESC',
    meta_query: [{ key: '_billing_email', value: email }, { key: '_customer_user', value: ['0', ''], compare: 'IN' }],
  }, { metaKeys: ['_customer_user', '_billing_email'], content: false });
  let n = 0;
  // One write per order, bounded, only in the Confirm POST (never on a page view).
  for (const p of r.posts || []) {
    const m = p.meta || p;
    if (String(m._billing_email || '').trim().toLowerCase() !== email) continue;
    if (!['0', ''].includes(String(m._customer_user === undefined || m._customer_user === null ? '' : m._customer_user))) continue;
    const res = await rp.api('POST', '/wp/v2/shop_order/' + Number(p.id), { meta: { _customer_user: String(userId) } });
    if (res && res.id) n++;
  }
  return n;
}

async function stored(rp, userId) {
  try {
    const s = JSON.parse(String((await rp.getUserMeta(userId, META)) || ''));
    return s && typeof s === 'object' ? s : null;
  } catch (e) {
    return null;
  }
}

// Page view of ?rps_confirm=<userId>.<token>: what to show, no writes.
// -> {state: 'invalid'|'sign_in'|'other'|'done'|'ready', type, text, raw?, purpose?, email?}
async function check(rp, raw, me) {
  const m = RAW_RE.exec(field(raw, 100));
  if (!m) return { state: 'invalid', type: 'error', text: 'This confirmation link is not valid.' };
  const userId = Number(m[1]);
  if (!me) return { state: 'sign_in', type: 'info', text: 'Please sign in to confirm your email address.' };
  if (me.id !== userId) return { state: 'other', type: 'error', text: 'This link is for another account. Sign out, then sign in to the account it was sent for.' };
  const saved = await stored(rp, userId);
  if (!saved || !saved.h || Number(saved.exp) < now()) {
    // Already used (a reload after confirming): say so instead of an error.
    const v = await rp.getUserMeta(userId, VERIFIED);
    if (typeof v === 'string' && v) return { state: 'done', type: 'info', text: 'Your email address is confirmed.' };
    return { state: 'invalid', type: 'error', text: 'This link has expired or was already used. You can ask for a new one in Account details.' };
  }
  return { state: 'ready', type: 'info', text: '', raw: m[0], purpose: saved.purpose === 'change' ? 'change' : 'confirm', email: String(saved.email || '') };
}

// Confirm POST (nonce checked by the caller). Returns {type, text}.
async function confirm(rp, raw, me, oldEmail) {
  const m = RAW_RE.exec(field(raw, 100));
  if (!m) return { type: 'error', text: 'This confirmation link is not valid.' };
  const ip = String((rp.request() || {}).ip || 'unknown');
  const rl = await rp.rateLimit('rp-shop-confirm:' + ip, 20, 600);
  if (rl && rl.allowed === false) return { type: 'error', text: 'Too many attempts. Please wait a few minutes.' };
  const userId = Number(m[1]);
  if (!me || me.id !== userId) return { type: 'error', text: 'This link is for another account. Sign out, then sign in to the account it was sent for.' };
  const saved = await stored(rp, userId);
  if (!saved || !saved.h || Number(saved.exp) < now()) return { type: 'error', text: 'This link has expired or was already used. You can ask for a new one in Account details.' };
  const h = await rp.hash('sha256', m[2]);
  if (!(await rp.safeEqual(String(saved.h), h))) return { type: 'error', text: 'This confirmation link is not valid.' };
  const email = String(saved.email || '').toLowerCase();
  if (!EMAIL_RE.test(email)) return { type: 'error', text: 'This confirmation link is not valid.' };
  if (saved.purpose === 'change') {
    // The token stays until the change worked (a failure doesn't use up the customer's link).
    const r = await rp.api('POST', '/wp/v2/users/' + userId, { email });
    if (!r || Number(r.id) !== userId) return { type: 'error', text: 'Your email could not be changed (it may belong to another account). Please contact us.' };
    await rp.deleteUserMeta(userId, META);
    // Checkout prefill reads billing_email first: keep it with the account email.
    await rp.updateUserMeta(userId, 'billing_email', email);
    if (oldEmail && oldEmail.toLowerCase() !== email) {
      try { await notifyChanged(rp, oldEmail.toLowerCase()); } catch (e) { await rp.log('email change notice not sent for #' + userId + ': ' + require('../email-config.js').scrub((e && e.message) || e), 'warning'); }
    }
  } else {
    await rp.deleteUserMeta(userId, META);
  }
  await rp.updateUserMeta(userId, VERIFIED, email);
  const n = await linkOrders(rp, userId, email);
  return { type: 'success', text: (saved.purpose === 'change' ? 'Your email address is changed.' : 'Your email address is confirmed.') + (n ? ' ' + n + (n === 1 ? ' earlier order was' : ' earlier orders were') + ' added to your account.' : '') };
}

async function isVerified(rp, userId, email) {
  const v = await rp.getUserMeta(userId, VERIFIED);
  return typeof v === 'string' && v !== '' && v === String(email || '').toLowerCase();
}

async function pending(rp, userId) {
  const s = await stored(rp, userId);
  return s && Number(s.exp) >= now() ? { email: String(s.email || ''), purpose: String(s.purpose || '') } : null;
}

module.exports = { send, check, confirm, isVerified, pending, linkOrders };
