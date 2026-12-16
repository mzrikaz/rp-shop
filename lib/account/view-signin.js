// My account, signed out: data for templates/account/signin.html. Sign-in posts to the core's /rp-login (it checks
// the password and signs in), "Lost your password?" is the core's reset, sign-up shows when Shop › Settings ›
// Accounts allows it.
const home = (rp) => String((((rp.context() || {}).site || {}).url) || '/').replace(/\/?$/, '/');

// Where to go after signing in: back to the checkout when the customer came from there, back to an email
// confirmation link (checked again there), else My account.
const CONFIRM_RE = /^[1-9]\d{0,9}\.[A-Za-z0-9_-]{20,80}$/;
const backTo = (rp, get) => {
  const g = get || {};
  if (g.rps_back === 'checkout') return home(rp) + 'checkout/';
  if (CONFIRM_RE.test(String(g.rps_confirm || ''))) return home(rp) + 'my-account/?rps_confirm=' + String(g.rps_confirm);
  return home(rp) + 'my-account/';
};

// templates/account/field.html data.
const field = (id, name, label, type, o = {}) => ({
  id, name, label, type, value: String(o.value || ''), autocomplete: o.autocomplete || 'off', max: Number(o.max) || 0, min: Number(o.min) || 0,
  required: !!o.required, invalid: !!o.invalid, help: o.help || '',
});

// c: {s, get, values, badField}. Passwords are never refilled.
function data(rp, c) {
  const a = c.s.accounts;
  const v = c.values || {};
  const bad = (n) => c.badField === n;
  return {
    login_action: home(rp) + 'rp-login',
    redirect_to: backTo(rp, c.get),
    lost_url: home(rp) + 'rp-login?action=lostpassword',
    fields: [
      field('rps-log', 'log', 'Email address or username', 'text', { required: true, autocomplete: 'username', max: 190 }),
      field('rps-pwd', 'pwd', 'Password', 'password', { required: true, autocomplete: 'current-password', max: 200 }),
    ],
    signup: a.signup_account ? {
      first_name: field('rps-reg-first', 'first_name', 'First name', 'text', { required: true, autocomplete: 'given-name', max: 80, value: v.first_name, invalid: bad('first_name') }),
      last_name: field('rps-reg-last', 'last_name', 'Last name', 'text', { required: true, autocomplete: 'family-name', max: 80, value: v.last_name, invalid: bad('last_name') }),
      username: a.gen_username ? null : field('rps-reg-username', 'username', 'Username', 'text', { required: true, autocomplete: 'username', max: 50, value: v.username, invalid: bad('username') }),
      email: field('rps-reg-email', 'email', 'Email address', 'email', { required: true, autocomplete: 'email', max: 190, value: v.email, invalid: bad('email') }),
      password: a.gen_password ? null : field('rps-reg-password', 'password', 'Password', 'password', { required: true, autocomplete: 'new-password', max: 200, min: 8, help: 'At least 8 characters.', invalid: bad('password') }),
    } : null,
  };
}

module.exports = { data, backTo };
