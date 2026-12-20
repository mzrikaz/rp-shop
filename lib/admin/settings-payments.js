// Shop › Settings › Payments: the gateways add-ons register (gateways.js), with on/off, order and Manage.
// Each gateway's own plugin checks and saves its settings (rpshop_gateway_settings_save); rp-shop never
// reads or writes another plugin's options. The order is rp-shop's own option woocommerce_rpshop_gateway_order
// (0.21.3; the core never stored the old name rp_shop_gateway_order).
const f = require('./form.js');
const gateways = require('../gateways.js');

const ORDER_OPTION = 'woocommerce_rpshop_gateway_order';
// Owner's decision (2026-12-05): only administrators change payment methods (the merchant account decides where
// money goes). Shop managers see the list read-only.
const ADMIN_CAP = 'manage_options';
const ADMIN_ONLY = 'Only administrators can change payment methods.';

const url = (rp, q = '') => rp.adminUrl('page?page=rp-shop-settings&tab=payments' + (q ? '&' + q : ''));

function status(rp, g, currency) {
  if (!g.enabled) return '<span class="rp-pill">' + rp.esc('Off') + '</span>';
  if (!gateways.takes(g, currency)) return '<span class="rp-pill rp-pill-warning">' + rp.esc('On, but not shown: cannot take ' + currency) + '</span>';
  return '<span class="rp-pill rp-pill-success">' + rp.esc('On') + '</span>';
}

function listView(rp, list, s, blocked, admin) {
  const warn = blocked.length ? '<div class="notice notice-error"><p>' + rp.esc('Turned off because two plugins use the same payment method name: ' + blocked.join(', ') + '. Deactivate one of them.') + '</p></div>' : '';
  if (!list.length) {
    return warn + '<div class="rp-empty"><h2>' + rp.esc('No payment methods yet') + '</h2><p>' + rp.esc('Payment methods come from payment plugins for RP Shop, such as RP Shop PayHere.') + '</p>' +
      '<a class="button button-primary" href="' + rp.esc(rp.adminUrl('plugins')) + '">' + rp.esc('Go to Plugins') + '</a></div>';
  }
  const rows = list.map((g, i) => {
    const toggle = '<form method="post" class="rps-inline-form"><input type="hidden" name="rps_action" value="toggle"><input type="hidden" name="gateway" value="' + rp.esc(g.id) + '">' +
      '<input type="hidden" name="enabled" value="' + (g.enabled ? '0' : '1') + '">' +
      '<button type="submit" class="button" aria-label="' + rp.esc((g.enabled ? 'Turn off ' : 'Turn on ') + g.title) + '">' + rp.esc(g.enabled ? 'Turn off' : 'Turn on') + '</button></form>';
    const move = (dir, label, disabled) => '<form method="post" class="rps-inline-form"><input type="hidden" name="rps_action" value="move"><input type="hidden" name="gateway" value="' + rp.esc(g.id) + '"><input type="hidden" name="dir" value="' + dir + '">' +
      '<button type="submit" class="button" aria-label="' + rp.esc(label + ': ' + g.title) + '"' + (disabled ? ' disabled' : '') + '>' + rp.esc(label) + '</button></form>';
    return '<tr><td class="column-primary" data-colname="Method"><strong><a href="' + rp.esc(url(rp, 'section=' + encodeURIComponent(g.id))) + '">' + rp.esc(g.title) + '</a></strong>' +
      (g.description ? '<p class="description">' + rp.esc(g.description) + '</p>' : '') + '</td>' +
      '<td data-colname="Status">' + status(rp, g, s.currency) + '</td>' +
      '<td data-colname="Actions"><div class="rps-actions">' + (admin ? toggle + move('up', 'Move up', i === 0) + move('down', 'Move down', i === list.length - 1) +
      '<a class="button button-primary" href="' + rp.esc(url(rp, 'section=' + encodeURIComponent(g.id))) + '" aria-label="' + rp.esc('Manage ' + g.title) + '">' + rp.esc('Manage') + '</a>' : rp.esc('View only')) + '</div></td></tr>';
  });
  return warn + f.heading(rp, 'Payment methods', 'Customers see the methods that are on, in this order.' + (admin ? '' : ' ' + ADMIN_ONLY)) +
    '<table class="wp-list-table widefat striped rps-gateways"><thead><tr><th scope="col" class="column-primary">' + rp.esc('Method') + '</th><th scope="col">' + rp.esc('Status') + '</th><th scope="col">' + rp.esc('Actions') + '</th></tr></thead><tbody>' + rows.join('') + '</tbody></table>';
}

// over: the posted values after a refused save (the admin's edits stay on screen; passwords never).
function fieldRow(rp, x, over) {
  const name = 'gw_' + x.key;
  const posted = over && Object.prototype.hasOwnProperty.call(over, name) && !Array.isArray(over[name]) ? String(over[name]) : null;
  const value = x.type === 'checkbox' && over ? (f.on(over, name) ? '1' : '0') : posted !== null ? posted : x.value;
  const o = { description: x.description };
  // Read-only text from the gateway (status lines, 0.29.0): no input, never saved. Each line its own paragraph.
  if (x.type === 'info') {
    const paras = String(x.value || '').split('\n').filter(Boolean).map((t) => '<p>' + rp.esc(t) + '</p>').join('');
    return '<tr><th scope="row">' + rp.esc(x.label) + '</th><td><div class="rps-gateway-info">' + paras + '</div>' + (x.description ? '<p class="description">' + rp.esc(x.description) + '</p>' : '') + '</td></tr>';
  }
  if (x.type === 'checkbox') return f.checkbox(rp, name, x.label, value === '1' || value === 'yes' || value === 'true', 'On', { description: x.description });
  if (x.type === 'textarea') return f.textarea(rp, name, x.label, value, o);
  if (x.type === 'password') return f.password(rp, name, x.label, x.set, o);
  if (x.type === 'image') return f.image(rp, name, x.label, value, posted !== null && posted !== x.value ? '' : x.preview, o);
  if (x.type === 'select') return f.select(rp, name, x.label, value, x.options || [], o);
  return f.text(rp, name, x.label, value, Object.assign({ maxlength: 500 }, o));
}

async function manageView(rp, g, s, over, admin) {
  const back = '<p><a href="' + rp.esc(url(rp)) + '">' + rp.esc('← All payment methods') + '</a></p>';
  if (!admin) return back + f.heading(rp, g.title) + '<div class="notice notice-info"><p>' + rp.esc(ADMIN_ONLY) + '</p></div>';
  const fields = await gateways.settingsFields(rp, g.id);
  if (fields === 'conflict') return back + '<div class="notice notice-error"><p>' + rp.esc('Two plugins declare settings for ' + g.title + '. Deactivate the one that is not its payment plugin.') + '</p></div>';
  if (!fields || !fields.length) return back + '<p>' + rp.esc('This payment method has no settings here.') + '</p>';
  const cur = gateways.takes(g, s.currency) ? '' : '<div class="notice notice-warning"><p>' + rp.esc(g.title + ' cannot take ' + s.currency + ', the shop currency, so customers do not see it. It takes: ' + (g.currencies || []).join(', ') + '.') + '</p></div>';
  return back + f.heading(rp, g.title) + cur + '<form method="post"><input type="hidden" name="rps_action" value="gateway_save"><input type="hidden" name="gateway" value="' + rp.esc(g.id) + '">' +
    f.table(fields.map((x) => fieldRow(rp, x, over))) + f.submit(rp) + '</form>';
}

async function render(rp, s, get, over) {
  const report = {};
  const list = await gateways.available(rp, report);
  const blocked = report.blocked || [];
  const admin = await rp.currentUserCan(ADMIN_CAP);
  const section = String(get.section || '');
  if (section) {
    const g = list.find((x) => x.id === section);
    if (g) return manageView(rp, g, s, over, admin);
    return '<div class="notice notice-error"><p>' + rp.esc('That payment method is not installed.') + '</p></div>' + listView(rp, list, s, blocked, admin);
  }
  return listView(rp, list, s, blocked, admin);
}

async function currencyOk(rp, g) {
  const s = await require('../settings.js').load(rp);
  return gateways.takes(g, s.currency);
}

async function save(rp, post) {
  if (!(await rp.currentUserCan(ADMIN_CAP))) return { type: 'error', text: ADMIN_ONLY };
  const action = f.one(post, 'rps_action', 20);
  const id = f.one(post, 'gateway', 40);
  const list = await gateways.available(rp);
  const g = list.find((x) => x.id === id);
  if (!g) return { type: 'error', text: 'That payment method is not installed.' };

  if (action === 'toggle') {
    const want = post.enabled === '1';
    const r = await gateways.saveSettings(rp, g.id, { enabled: want ? '1' : '0' });
    if (!r.ok) return { type: 'error', text: r.errors.join(' ') };
    // Word the result from what customers will really see.
    const now = (await gateways.available(rp)).find((x) => x.id === g.id);
    if (want && !(now && now.enabled)) return { type: 'warning', text: 'Saved, but ' + g.title + ' stays off until it is set up (Manage).' };
    if (want && !(await currencyOk(rp, g))) return { type: 'warning', text: 'Saved, but customers do not see ' + g.title + ': it cannot take the shop currency.' };
    return { type: 'success', text: g.title + (want ? ' is on.' : ' is off.') };
  }
  if (action === 'move') {
    const ids = list.map((x) => x.id);
    const i = ids.indexOf(g.id);
    const j = post.dir === 'up' ? i - 1 : i + 1;
    if (j < 0 || j >= ids.length) return { type: 'error', text: 'It cannot move further.' };
    [ids[i], ids[j]] = [ids[j], ids[i]];
    await rp.updateOption(ORDER_OPTION, ids);
    return { type: 'success', text: 'Order saved.' };
  }
  if (action === 'gateway_save') {
    const fields = await gateways.settingsFields(rp, g.id);
    if (fields === 'conflict') return { type: 'error', text: 'Two plugins declare settings for ' + g.title + '. Deactivate the one that is not its payment plugin.' };
    if (!Array.isArray(fields)) return { type: 'error', text: 'This payment method has no settings here.' };
    const values = {};
    const raw = (name) => (post[name] === undefined || post[name] === null || Array.isArray(post[name]) ? '' : String(post[name]));
    for (const x of fields) {
      const name = 'gw_' + x.key;
      if (x.type === 'checkbox') values[x.key] = f.on(post, name) ? '1' : '0';
      else if (x.type === 'textarea') values[x.key] = raw(name).replace(/[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, 2000);
      else if (x.type === 'password') values[x.key] = raw(name).trim().slice(0, 500);
      // info: read-only text, never saved.
      else if (x.type !== 'info') values[x.key] = f.one(post, name, 500);
    }
    const r = await gateways.saveSettings(rp, g.id, values);
    if (!r.ok) return { type: 'error', text: 'Nothing was saved. ' + (r.errors.join(' ') || '') };
    const now = (await gateways.available(rp)).find((x) => x.id === g.id);
    if (values.enabled === '1' && !(now && now.enabled)) return { type: 'warning', text: 'Saved, but ' + g.title + ' stays off until it is set up.' };
    if (values.enabled === '1' && !(await currencyOk(rp, g))) return { type: 'warning', text: 'Saved, but customers do not see ' + g.title + ': it cannot take the shop currency.' };
    return { type: 'success', text: g.title + ' settings saved.' };
  }
  return { type: 'error', text: 'Unknown action.' };
}

module.exports = { render, save, ORDER_OPTION };
