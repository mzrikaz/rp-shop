// Shop › Settings › Accounts: WooCommerce's "Accounts & Privacy" choices, its own options and yes/no values.
// Owner's decision: only administrators change them (shop managers see them).
const f = require('./form.js');
const { ACCOUNT_KEYS } = require('../settings.js');

const ADMIN_CAP = 'manage_options';

const ROWS = [
  ['guest', 'Checkout', 'Allow guest checkout', 'Customers can order without an account. Off: they sign in or create an account first.'],
  ['login', 'Sign in', 'Offer sign-in at checkout', 'Shows "Returning customer? Sign in" on the checkout.'],
  ['signup_checkout', 'Account creation', 'During checkout', 'A "Create an account" box on the checkout (required when guest checkout is off).'],
  ['signup_account', 'Account creation', 'On the My account page', 'A sign-up form next to the sign-in form on /my-account/.'],
  ['gen_password', 'Account creation options', 'Send a password setup link', 'New customers get an email to set their password. Off: they choose a password when signing up.'],
  ['gen_username', 'Account creation options', 'Make the login name automatically', 'From the email address. Off: customers choose a username.'],
];

const canSave = (rp) => rp.currentUserCan(ADMIN_CAP);

async function render(rp, s, get, over) {
  const a = s.accounts;
  const admin = await canSave(rp);
  const rows = ROWS.map(([k, label, text, description]) => f.checkbox(rp, k, label, over ? f.on(over, k) : !!a[k], text, { description }));
  // Nobody new could ever order: say so (saving is still allowed; existing customers can).
  const shut = !a.guest && !a.signup_checkout && !a.signup_account;
  return f.heading(rp, 'Customer accounts', 'Same settings as WooCommerce › Settings › Accounts & Privacy. Accounts give customers a My account page with their orders, addresses and saved card.')
    + (admin ? '' : '<div class="notice notice-info"><p>' + rp.esc('View only: administrators change these settings.') + '</p></div>')
    + (shut ? '<div class="notice notice-warning"><p>' + rp.esc('Guest checkout and both ways to create an account are off: new customers cannot place an order.') + '</p></div>' : '')
    + (admin ? f.table(rows) : '<fieldset disabled>' + f.table(rows) + '</fieldset>');
}

async function save(rp, post) {
  if (!(await rp.currentUserCan(ADMIN_CAP))) return { type: 'error', text: 'Only administrators can change account settings.' };
  // Bounded: 6 fixed options.
  for (const [k, [opt]] of Object.entries(ACCOUNT_KEYS)) await rp.updateOption(opt, f.on(post, k) ? 'yes' : 'no');
  return { type: 'success', text: 'Settings saved.' };
}

module.exports = { render, save, canSave };
