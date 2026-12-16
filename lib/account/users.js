// Customer accounts: WooCommerce's shape (role customer, user meta billing_* / shipping_*). The core checks
// passwords and signs people in (/rp-login); this file never reads or compares a password.
const { field, EMAIL_RE } = require('../util.js');
const { ADDRESS } = require('../schema.js');

const USER_RE = /^[a-z0-9._-]{3,50}$/;
// Printable ASCII and anything above it, no control characters; the core may ask for more.
const PASS_RE = /^[^\u0000-\u001f\u007f]{8,200}$/;

// The signed-in visitor: {id, roles} or null. Staff count too (they may shop), but never get created here.
function current(rp) {
  const u = (rp.context() || {}).user || {};
  const id = Number(u.id) || 0;
  return id > 0 ? { id, roles: Array.isArray(u.roles) ? u.roles.map(String) : [] } : null;
}

async function ensureRole(rp) {
  try {
    if (!(await rp.getRole('customer'))) await rp.addRole('customer', 'Customer', ['read']);
  } catch (e) {
    await rp.log('customer role check failed: ' + String((e && e.message) || e).slice(0, 200), 'warning');
  }
}

const baseName = (email) => (String(email).split('@')[0].toLowerCase().replace(/[^a-z0-9._-]/g, '').replace(/^[._-]+/, '').slice(0, 40) || 'customer').padEnd(3, '0');

// {email, first_name, last_name, username?, password?} -> {id} or {error, field}. The caller checked the settings
// (sign-up allowed) and rate-limited the visitor. password empty: a random one (the customer sets theirs by link).
async function create(rp, a) {
  const email = field(a.email, 190).toLowerCase();
  if (!EMAIL_RE.test(email)) return { error: 'Please enter a valid email address.', field: 'email' };
  let username = field(a.username, 50).toLowerCase();
  if (a.username !== undefined && !USER_RE.test(username)) return { error: 'Choose a username of 3 to 50 letters, numbers, dots, dashes or underscores.', field: 'username' };
  const password = a.password ? String(a.password) : '';
  if (a.password !== undefined && !PASS_RE.test(password)) return { error: 'Choose a password of at least 8 characters.', field: 'password' };
  await ensureRole(rp);
  const auto = a.username === undefined;
  for (let i = 0; i < 3; i++) {
    if (auto) username = (i === 0 ? baseName(email) : baseName(email).slice(0, 40) + '-' + rp.randomBytes(2)).slice(0, 50);
    const r = await rp.api('POST', '/wp/v2/users', {
      username, email, password: password || rp.randomToken(32),
      first_name: field(a.first_name, 80), last_name: field(a.last_name, 80), roles: ['customer'],
    });
    if (r && Number(r.id) > 0) return { id: Number(r.id), username };
    const code = String((r && (r.code || (r.data && r.data.code))) || '');
    const msg = String((r && r.message) || '');
    // Known, accepted (as WooCommerce): this tells the visitor an account exists; rate limited by the callers.
    if (code === 'existing_user_email' || (/email/i.test(msg) && /exist|already|registered|taken|use/i.test(msg))) return { error: 'An account with this email already exists. Please sign in.', field: 'email', exists: true };
    if (/email/i.test(code + ' ' + msg)) return { error: 'Please enter a valid email address.', field: 'email' };
    if (/login|username/i.test(code + ' ' + msg) && auto) continue;
    if (/login|username/i.test(code + ' ' + msg)) return { error: 'That username is taken. Please choose another.', field: 'username' };
    if (/password/i.test(code + ' ' + msg)) return { error: 'Please choose a stronger password.', field: 'password' };
    await rp.log('customer account not created: ' + (code || 'error') + ' ' + msg.slice(0, 200), 'warning');
    return { error: 'We could not create your account right now. Please try again later.', field: '' };
  }
  return { error: 'We could not create your account right now. Please try again later.', field: '' };
}

// Saved addresses (WooCommerce user meta billing_* / shipping_*): all the user's meta in one call, only for the
// signed-in customer's own pages (My account, checkout prefill). Only the address keys leave this function.
async function addresses(rp, userId) {
  const out = { billing: {}, shipping: {} };
  let all = null;
  try { all = await rp.getUserMeta(userId); } catch (e) { all = null; }
  const m = all && typeof all === 'object' && !Array.isArray(all) ? all : {};
  const str = (v) => (typeof v === 'string' ? v : Array.isArray(v) && typeof v[0] === 'string' ? v[0] : '');
  for (const kind of ['billing', 'shipping']) {
    for (const k of ADDRESS) out[kind][k] = str(m[kind + '_' + k]);
  }
  out.email = str(m.billing_email);
  return out;
}

async function saveAddresses(rp, userId, customer) {
  for (const kind of ['billing', 'shipping']) {
    for (const k of ADDRESS) await rp.updateUserMeta(userId, kind + '_' + k, field((customer[kind] || {})[k], 150));
  }
  if (customer.email) await rp.updateUserMeta(userId, 'billing_email', field(customer.email, 190));
}

// The account's own data for the Account view and sign-up checks (core REST, as the signed-in user).
async function profile(rp, userId) {
  const r = await rp.api('GET', '/wp/v2/users/' + Number(userId) + '?context=edit');
  if (!r || Number(r.id) !== Number(userId)) return null;
  return { id: Number(r.id), email: String(r.email || ''), first_name: String(r.first_name || ''), last_name: String(r.last_name || ''), name: String(r.name || '') };
}

module.exports = { current, create, addresses, saveAddresses, profile, EMAIL_RE, PASS_RE };
