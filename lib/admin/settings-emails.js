// Shop › Settings › Emails: sender details, the list of order emails, and one form per email (?section=<name>):
// on/off, recipients (store emails), subject, heading, opening text, closing text, "Save and send a test".
// WooCommerce's option maps edited in place: other keys stay as they were. Texts are plain text with placeholders.
const f = require('./form.js');
const cfg = require('../email-config.js');
const { EMAIL_RE } = require('../util.js');

const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const TEST_LIMIT = 10; // test emails per user per hour
const url = (rp, q = '') => rp.adminUrl('page?page=rp-shop-settings&tab=emails' + (q ? '&' + q : ''));

// Multi-line text: line breaks kept (as \n), other control characters removed.
const multi = (post, name, max) => String(post[name] === undefined || post[name] === null || Array.isArray(post[name]) ? '' : post[name])
  .replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, max);

async function listView(rp, over) {
  const e = rp.esc;
  const has = (k) => !!over && own(over, k) && !Array.isArray(over[k]);
  const fromName = has('from_name') ? String(over.from_name) : await rp.getOption('woocommerce_email_from_name');
  const fromAddress = has('from_address') ? String(over.from_address) : await rp.getOption('woocommerce_email_from_address');
  const admin = String((await rp.getOption('admin_email')) || '');
  const rows = [];
  // Bounded: 6 fixed emails.
  for (const [name, d] of Object.entries(cfg.EMAILS)) {
    const t = cfg.effective(name, await cfg.stored(rp, name));
    const to = d.to === 'customer' ? 'Customer' : (t.recipient || admin || 'Site admin email');
    rows.push('<tr><td class="column-primary" data-colname="Email"><strong><a class="row-title" href="' + e(url(rp, 'section=' + name)) + '">' + e(d.label) + '</a></strong><br><span class="description">' + e(d.who) + '</span></td>'
      + '<td data-colname="Sent to">' + e(to) + '</td>'
      + '<td data-colname="Status">' + (t.enabled ? '<span class="rp-pill rp-pill-success">' + e('On') + '</span>' : '<span class="rp-pill">' + e('Off') + '</span>') + '</td>'
      + '<td data-colname="Edit"><a class="button" href="' + e(url(rp, 'section=' + name)) + '" aria-label="' + e('Edit the ' + d.label.toLowerCase() + ' email') + '">' + e('Edit') + '</a></td></tr>');
  }
  return f.heading(rp, 'Email sender', 'Emails are sent from the site\'s mail address (Settings › General and the mail setup). These set the name in the subject line and where replies go.') + f.table([
    f.text(rp, 'from_name', 'Store name in emails', typeof fromName === 'string' ? fromName : '', { maxlength: 100, description: 'Used for {site_title}. Empty: the site title.' }),
    f.text(rp, 'from_address', 'Reply-to address', typeof fromAddress === 'string' ? fromAddress : '', { type: 'email', maxlength: 200, description: 'Customer replies go here. Empty: replies go to the sender address.' }),
  ]) + f.heading(rp, 'Order emails', 'Choose an email to change its text or turn it off.')
    + '<table class="wp-list-table widefat striped"><thead><tr><th scope="col" class="column-primary">' + e('Email') + '</th><th scope="col">' + e('Sent to') + '</th><th scope="col">' + e('Status') + '</th><th scope="col"><span class="screen-reader-text">' + e('Edit') + '</span></th></tr></thead><tbody>' + rows.join('') + '</tbody></table>';
}

async function sectionView(rp, name, over) {
  const e = rp.esc;
  const d = cfg.EMAILS[name];
  const conf = await cfg.stored(rp, name);
  // Shown as plain text (WooCommerce HTML cleaned), so a save stores clean text.
  const str = (k) => (typeof conf[k] === 'string' ? cfg.plain(conf[k]) : '');
  const val = (field, key) => (over && own(over, field) && !Array.isArray(over[field]) ? String(over[field]) : str(key));
  const on = over ? f.on(over, 'enabled') : conf.enabled !== 'no';
  const admin = String((await rp.getOption('admin_email')) || '');
  const rows = [
    '<input type="hidden" name="rps_email" value="' + e(name) + '">',
    f.checkbox(rp, 'enabled', 'Enable', on, 'Send this email', { description: d.who }),
  ];
  if (d.to === 'admin') rows.push(f.text(rp, 'recipient', 'Recipient(s)', val('recipient', 'recipient'), { maxlength: 500, placeholder: admin, description: 'Separate up to 5 addresses with commas. Empty: the site admin email.' }));
  rows.push(
    f.text(rp, 'subject', 'Subject', val('subject', 'subject'), { maxlength: cfg.LIMITS.subject, placeholder: d.subject, description: 'Empty: ' + d.subject }),
    f.text(rp, 'heading', 'Heading', val('heading', 'heading'), { maxlength: cfg.LIMITS.heading, placeholder: d.heading, description: 'The title at the top of the email. Empty: ' + d.heading }),
    f.textarea(rp, 'intro', 'Opening text', val('intro', 'rps_intro'), { rows: 6, maxlength: cfg.LIMITS.intro, description: 'Shown above the order details. Empty: ' + d.intro.replace(/\n+/g, ' ') }),
    f.textarea(rp, 'additional_content', 'Closing text', val('additional_content', 'additional_content'), { rows: 6, maxlength: cfg.LIMITS.additional_content, description: 'Shown below the order details. Empty: nothing.' }),
  );
  const help = '<h2>' + e('Placeholders') + '</h2><p>' + e('Type these in any text above; each email fills in its own values. Leave a blank line between paragraphs.') + '</p><ul class="rps-placeholders">'
    + Object.entries(cfg.PLACEHOLDERS).filter(([k]) => name === 'refunded' || !/refund/.test(k)).map(([k, v]) => '<li><code>' + e(k) + '</code> ' + e(v) + '</li>').join('') + '</ul>';
  const test = f.heading(rp, 'Test', 'Saves the form, then sends this email with a sample order (no customer data). Shop managers can send tests to the site admin email, their own email or this email\'s saved recipients.') + f.table([
    f.text(rp, 'test_to', 'Send a test to', over && typeof over.test_to === 'string' ? over.test_to : admin, { type: 'email', maxlength: 200, autocomplete: 'email' }),
  ]) + '<p><button type="submit" class="button" name="rps_do" value="test">' + e('Save and send a test') + '</button></p>';
  // Save first in the form: Enter in a field saves (the first submit button), never sends a test.
  return '<p><a href="' + e(url(rp)) + '">' + e('Back to all emails') + '</a></p>' + f.heading(rp, d.label + ' email') + f.table(rows) + f.submit(rp) + help + test;
}

// settings-page.js: the one-email view prints its own Save button.
const ownSubmit = (get) => !!get && own(cfg.EMAILS, String(get.section));

async function render(rp, s, get, over) {
  const section = get && own(cfg.EMAILS, String(get.section)) ? String(get.section) : '';
  return section ? sectionView(rp, section, over) : listView(rp, over);
}

async function saveSender(rp, post) {
  const fromAddress = f.one(post, 'from_address', 200);
  if (fromAddress && !EMAIL_RE.test(fromAddress)) return { type: 'error', text: 'Nothing was saved. The reply-to address is not a valid email address.' };
  await rp.updateOption('woocommerce_email_from_name', f.one(post, 'from_name', 100));
  await rp.updateOption('woocommerce_email_from_address', fromAddress);
  return { type: 'success', text: 'Settings saved.' };
}

async function saveEmail(rp, s, name, post) {
  const d = cfg.EMAILS[name];
  const errors = [];
  const subject = f.one(post, 'subject', cfg.LIMITS.subject);
  const heading = f.one(post, 'heading', cfg.LIMITS.heading);
  const intro = multi(post, 'intro', cfg.LIMITS.intro);
  const additional = multi(post, 'additional_content', cfg.LIMITS.additional_content);
  let recipients = [];
  if (d.to === 'admin') {
    recipients = f.one(post, 'recipient', 500).split(',').map((x) => x.trim()).filter(Boolean);
    if (recipients.length > 5 || recipients.some((x) => !EMAIL_RE.test(x))) errors.push('Recipients: up to 5 valid addresses, separated by commas.');
  }
  const testing = post.rps_do === 'test';
  const testTo = f.one(post, 'test_to', 200);
  if (testing && !EMAIL_RE.test(testTo)) errors.push('Enter a valid address for the test.');
  if (errors.length) return { type: 'error', text: 'Nothing was saved. ' + errors.join(' ') };

  // Read, change these keys, write back: keys WooCommerce saved (email_type...) stay. Unreadable: refuse.
  const conf = await cfg.storedStrict(rp, name);
  if (!conf) return { type: 'error', text: 'Nothing was saved: the stored settings for this email could not be read. See Tools › Logs.' };

  // Tests go to known addresses unless the user is an administrator (no free-form mail from the store):
  // the recipients already saved, not ones typed in this form.
  const savedRecipients = String(typeof conf.recipient === 'string' ? conf.recipient : '').split(',').map((x) => x.trim()).filter(Boolean);
  if (testing && !(await rp.currentUserCan('manage_options')) && !(await testAllowed(rp, testTo, savedRecipients))) {
    return { type: 'error', text: 'Nothing was saved. Send tests to the site admin email, your own email or this email\'s saved recipients.' };
  }
  conf.enabled = f.on(post, 'enabled') ? 'yes' : 'no';
  if (d.to === 'admin') conf.recipient = recipients.join(', ');
  conf.subject = subject;
  conf.heading = heading;
  conf.rps_intro = intro;
  conf.additional_content = additional;
  const r = await rp.updateOption(d.key, conf);
  if (r && r.error) throw new Error('email settings not saved: ' + String(r.error).slice(0, 200));
  const saved = d.label + ' email saved.' + (conf.enabled === 'no' ? ' It is off: it will not be sent.' : '');
  if (!testing) return { type: 'success', text: saved };

  const user = Number((((rp.context() || {}).user) || {}).id) || 0;
  const rl = await rp.rateLimit('rp-shop-test-mail:' + user, TEST_LIMIT, 3600);
  if (!rl || rl.allowed !== true) return { type: 'warning', text: saved + ' No test sent: at most ' + TEST_LIMIT + ' tests an hour. Try again later.' };
  let sent = false;
  try {
    sent = await require('../emails.js').sendTest(rp, s, name, cfg.effective(name, conf), testTo);
  } catch (e) {
    await rp.log('test email: ' + cfg.scrub((e && e.message) || e), 'warning');
  }
  if (!sent) return { type: 'warning', text: saved + ' The test could not be sent. Check the mail setup; see Tools › Logs.' };
  return { type: 'success', text: saved + ' Test sent to ' + testTo + '. It can take a minute to arrive.' };
}

// admin_email, the signed-in user's own email (REST as that user; any failure refuses), or this email's saved recipients.
async function testAllowed(rp, to, recipients) {
  const want = to.toLowerCase();
  const admin = String((await rp.getOption('admin_email')) || '').toLowerCase();
  if (want === admin || recipients.some((x) => x.toLowerCase() === want)) return true;
  try {
    const me = await rp.api('GET', '/wp/v2/users/me?context=edit');
    return !!(me && typeof me.email === 'string' && me.email.toLowerCase() === want);
  } catch (e) {
    return false;
  }
}

async function save(rp, post) {
  const name = String(post.rps_email || '');
  if (!name) return saveSender(rp, post);
  if (!own(cfg.EMAILS, name)) return { type: 'error', text: 'Nothing was saved: unknown email.' };
  const s = await require('../settings.js').load(rp);
  return saveEmail(rp, s, name, post);
}

module.exports = { render, save, ownSubmit, EMAILS: cfg.EMAILS };
