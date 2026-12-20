// Payment gateway contract for add-ons (rpshop-payhere...). Public API, documented in AGENTS.md.
// Hook names start rpshop_, not rp_shop_: the core reserves rp_* for itself and refuses plugins firing them.
//  filter rpshop_payment_gateways (list) -> add {id, title, description, plugin, enabled?, icon?: {url, alt}, currencies?: ['LKR'],
//    aliases?: ['stripe_ideal', ...] (0.26.0: older ids of the same gateway; orders paid under them are refunded, captured
//    and reported through this entry; never offered at checkout; an alias another entry uses or claims is dropped)}
//    The checkout form's copy is cached 5 minutes and shared by all visitors (0.23.3): never vary the list by user,
//    request or cart; per-visitor checks belong in rpshop_payment_form or the gateway's own payment step.
//  filter rpshop_payment_form ('' , payload) -> the gateway's HTML for the order-pay page
//  action rpshop_payment_complete ({gateway, order_id, order_key, transaction_id, amount, currency, message?, captured_amount?, discount_label?})
//    captured_amount: what the gateway actually took when less than amount (bank offer); the difference becomes a
//    negative fee line named discount_label and the order total drops to captured_amount (as WooCommerce's PayHere plugin).
//  action rpshop_payment_pending ({gateway, order_id, order_key, transaction_id, message?}): on hold until it settles
//  action rpshop_payment_failed ({gateway, order_id, order_key, status: 'failed'|'cancelled', reason})
//    Both leave the order Failed, so the customer can try again from the thank-you page.
//  message / reason: the gateway's own words, kept as order meta <gateway>_gateway_message (as WooCommerce's
//  PayHere plugin did: payhere_gateway_message) and in the payment note.
//  action rpshop_order_paid (order_id): fired by rp-shop after an order is paid.
//  action rpshop_payment_authorized ({gateway, order_id, order_key, transaction_id, amount, currency,
//    authorization_token, message?}): card payment held, order to 'Payment authorized' (wc-phauthorized), token and
//    amount kept as <gateway>_auth_token / <gateway>_auth_amount. A gateway listing supports: ['capture'] gets the
//    capture filter (capture.js); its success is reported with rpshop_payment_complete (partial: captured_amount,
//    partial_capture: '1').
//  supports: 'capture' (above), 'tokens' (keeps cards for signed-in customers: My account › Saved card),
//    'refunds' (filter rpshop_gateway_refund from the order screen's Refund box; refund-run.js).
//  filter rpshop_saved_methods ([], userId) -> [{gateway, id, label, expires}] the customer's saved cards (no card data);
//    answer only when context().fired_by === 'rp-shop' (another plugin must not list someone's cards).
//  filter rpshop_saved_method_delete ({handled: false, ok: false}, gateway, id, userId): the gateway checks the id
//    is its own, context().fired_by === 'rp-shop' and that the method belongs to userId, deletes, {handled: true, ok}.
// Settings in Shop › Settings › Payments (admin screen only, never on visitor pages):
//  filter rpshop_gateway_settings (list) -> add {gateway: id, fields: [{key, label, type, description?, value?, set?,
//    options? {value: label}, preview? url}]}; type text|textarea|checkbox|password|image|select|info (0.29.0: read-only text, value only, never saved). password: never send
//    value, only set (true when stored). The gateway's `enabled` field drives the on/off switch in the list.
//  filter rpshop_gateway_settings_save ({handled: false, errors: []}, gatewayId, values) -> the gateway checks the id
//    is its own and context().fired_by === 'rp-shop', validates, saves its own options, returns {handled: true, errors}.
//    values: only the keys being saved (the list switch sends just enabled); text; checkbox '1'|'0'; password '' = keep.
// The actions are applied in payment-events-register.js (building blocks in payment-events.js, retries in payment-retry.js).
const { centsToDecimal, toCents, field } = require('./util.js');

const ID_RE = /^[a-z0-9_-]{2,40}$/;
// Icon: an https address or one on this site; no quotes, spaces or backslashes (it goes in an attribute, escaped anyway).
const ICON_RE = /^(https:\/\/|\/(?![/\\]))[^\s"'<>\\]{1,500}$/;

// report (optional object): gets .blocked = ids two plugins claimed (Payments tab notice).
async function available(rp, report) {
  let list = [];
  try {
    list = await rp.applyFilters('rpshop_payment_gateways', []);
  } catch (e) {
    // A failing add-on must not blank the checkout: show it without online payment and log why.
    await rp.log('payment gateways filter failed: ' + String((e && e.message) || e).slice(0, 300), 'error');
  }
  const valid = (Array.isArray(list) ? list : []).filter((g) => g && ID_RE.test(String(g.id || '')));
  // Every listed id counts for alias checks, also those past the 10 kept below (an alias can't take a real id).
  const allIds = new Set(valid.map((g) => String(g.id)));
  const clean = valid
    .map((g) => {
      const icon = g.icon && typeof g.icon === 'object' && ICON_RE.test(String(g.icon.url || '')) ? { url: String(g.icon.url), alt: field(g.icon.alt, 120) } : null;
      // currencies: the ones the gateway can take (null: any). Checked in enabled() against the store currency.
      const currencies = Array.isArray(g.currencies) ? g.currencies.map(String).filter((c) => /^[A-Z]{3}$/.test(c)).slice(0, 200) : null;
      const supports = Array.isArray(g.supports) ? g.supports.map(String).filter((x) => x === 'capture' || x === 'tokens' || x === 'refunds') : [];
      // aliases (0.26.0): older ids the same gateway answers for (orders paid under them: refunds, capture, webhooks).
      // Never offered at checkout. At most 50, each ID_RE.
      const aliases = Array.isArray(g.aliases) ? [...new Set(g.aliases.map(String).filter((x) => ID_RE.test(x) && x !== String(g.id)))].slice(0, 50) : [];
      return { id: String(g.id), title: field(g.title || g.id, 80), description: field(g.description, 300), plugin: String(g.plugin || ''), enabled: g.enabled !== false, icon, currencies, supports, aliases };
    })
    .slice(0, 10);
  // Two plugins claiming one id: trust neither (a plugin must not take over another's payments).
  const seen = Object.create(null);
  for (const g of clean) seen[g.id] = (seen[g.id] || 0) + 1;
  const dup = Object.keys(seen).filter((id) => seen[id] > 1);
  if (dup.length) await rp.log('payment gateway id claimed twice, disabled: ' + dup.join(', '), 'error');
  if (report && typeof report === 'object') report.blocked = dup.slice(0, 10);
  const unique = clean.filter((g) => seen[g.id] === 1);
  // An alias that is another gateway's id, or that two gateways claim, belongs to neither.
  const aliasCount = Object.create(null);
  for (const g of unique) for (const a of g.aliases) aliasCount[a] = (aliasCount[a] || 0) + 1;
  const dropped = new Set();
  for (const g of unique) {
    g.aliases = g.aliases.filter((a) => {
      const keep = aliasCount[a] === 1 && seen[a] === undefined && !allIds.has(a);
      if (!keep) dropped.add(a);
      return keep;
    });
  }
  // Said, never silent: orders under a dropped alias no longer resolve to a gateway (refunds, capture, reports).
  if (dropped.size) await rp.log('payment gateway alias claimed twice or equal to a gateway id, not used: ' + [...dropped].slice(0, 20).join(', '), 'error');
  if (report && typeof report === 'object' && dropped.size) report.blocked = report.blocked.concat([...dropped]).slice(0, 10);
  // The owner's order (Shop › Settings › Payments); gateways not in it keep theirs, after the others.
  let order = [];
  try { order = (await require('./settings.js').load(rp)).gateway_order || []; } catch (e) { order = []; }
  const rank = (g) => (order.indexOf(g.id) === -1 ? order.length : order.indexOf(g.id));
  return unique.map((g, i) => [g, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map((x) => x[0]);
}

// The gateway for an id: its own id or one of its aliases (older ids of the same gateway).
const byId = (list, id) => list.find((x) => x.id === id) || list.find((x) => x.aliases && x.aliases.includes(id)) || null;

// Can this gateway take the store currency?
const takes = (g, currency) => !g.currencies || g.currencies.includes(currency);

// Gateways customers may choose now: on, and able to take the store currency.
// Disabled ones stay in available() so their late webhooks are still trusted.
async function enabled(rp) {
  const list = await available(rp);
  let currency = '';
  try { currency = (await require('./settings.js').load(rp)).currency; } catch (e) { currency = ''; }
  return list.filter((g) => g.enabled && (!currency || takes(g, currency)));
}

// The checkout form's payment choices, cached 5 minutes (saves the call into every gateway plugin on each form view).
// Display only: placing an order, webhooks and admin screens always ask the gateways (enabled/available).
// Under the 'gateways' generation: bumped by settings.forget() (gateway settings are saved through Shop › Settings),
// plugin activate/deactivate/update (cache-clear.js) and placeOrder when a chosen gateway is gone.
const SHOWN_KEY = 'gateways-shown';
async function shown(rp) {
  const key = await require('./cache-gen.js').key(rp, 'gateways', SHOWN_KEY);
  try {
    const hit = await rp.cache.get(key, 'rp-shop');
    if (Array.isArray(hit) && hit.length) return hit;
  } catch (e) { /* cache unavailable: ask the gateways */ }
  const list = await enabled(rp);
  // An empty list (none set up, or a gateway filter failed) is never cached: the next view asks again.
  if (list.length) { try { await rp.cache.set(key, list, { group: 'rp-shop', ttl: 300 }); } catch (e) { /* next view asks again */ } }
  return list;
}

// Only the plugin that registered a gateway may report its payments.
async function trusted(rp, gatewayId) {
  const g = byId(await available(rp), gatewayId);
  const by = (rp.context() || {}).fired_by;
  return !!(g && g.plugin && by && by === g.plugin);
}

const KEY_RE = /^[a-z0-9_]{1,40}$/;
// info (0.29.0): read-only text (status lines; up to 1200 characters, line breaks kept), never sent back on save.
const TYPES = ['text', 'textarea', 'checkbox', 'password', 'image', 'select', 'info'];

// One gateway's settings fields (null: none; 'conflict': declared twice), cleaned (labels capped, unknown types dropped, password values never kept).
async function settingsFields(rp, gatewayId) {
  let list = [];
  try {
    // 0.29.0: the gateway asked about as a second argument, so the others can skip building their fields.
    list = await rp.applyFilters('rpshop_gateway_settings', [], gatewayId);
  } catch (e) {
    await rp.log('gateway settings filter failed: ' + String((e && e.message) || e).slice(0, 300), 'error');
    return null;
  }
  const entries = (Array.isArray(list) ? list : []).filter((x) => x && x.gateway === gatewayId);
  if (entries.length > 1) {
    // Two declarations for one gateway: trust neither (as duplicate gateway ids).
    await rp.log('gateway settings declared twice for ' + gatewayId + ': not shown', 'error');
    return 'conflict';
  }
  if (entries.length !== 1 || !Array.isArray(entries[0].fields)) return null;
  return entries[0].fields
    .filter((f) => f && KEY_RE.test(String(f.key || '')) && TYPES.includes(f.type))
    .slice(0, 30)
    .map((f) => {
      const out = { key: String(f.key), type: f.type, label: field(f.label || f.key, 120), description: field(f.description, 400) };
      if (f.type === 'password') out.set = f.set === true;
      else if (f.type === 'info') out.value = f.value === undefined || f.value === null ? '' : String(f.value).replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').slice(0, 1200);
      else out.value = f.value === undefined || f.value === null ? '' : String(f.value).slice(0, 2000);
      if (f.type === 'select' && f.options && typeof f.options === 'object') {
        out.options = Object.keys(f.options).slice(0, 100).map((k) => [String(k).slice(0, 100), field(f.options[k], 120)]);
      }
      if (f.type === 'image' && f.preview && ICON_RE.test(String(f.preview))) out.preview = String(f.preview);
      return out;
    });
}

// Hands the values to the gateway's own plugin to check and save. Returns {ok, errors}.
async function saveSettings(rp, gatewayId, values) {
  let r;
  try {
    r = await rp.applyFilters('rpshop_gateway_settings_save', { handled: false, errors: [] }, gatewayId, values);
  } catch (e) {
    await rp.log('gateway settings save failed for ' + gatewayId + ': ' + String((e && e.message) || e).slice(0, 300), 'error');
    return { ok: false, errors: ['The payment method could not save its settings. See Tools › Logs.'] };
  }
  if (!r || r.handled !== true) return { ok: false, errors: ['This payment method does not take settings here.'] };
  const errors = (Array.isArray(r.errors) ? r.errors : []).slice(0, 10).map((x) => field(x, 300)).filter(Boolean);
  return { ok: !errors.length, errors };
}

// Can this gateway capture held payments from the order screen?
async function canCapture(rp, gatewayId) {
  const g = byId(await available(rp), gatewayId);
  return !!(g && g.supports.includes('capture'));
}

// Order screen buttons from the order's gateway (0.29.0), e.g. "Re-check payment with Stripe":
//  filter rpshop_gateway_order_actions ([], {gateway, order_id, status}) -> add {gateway, id, label, description?};
//    the gateway answers only for its own id (aliases resolved: `gateway` is the entry's id), fired_by 'rp-shop'.
//  filter rpshop_gateway_order_action ({handled: false}, gateway, actionId, orderId) -> {handled: true, ok, message}:
//    the gateway checks the id is its own, context().fired_by === 'rp-shop' and edit_shop_orders, then acts.
// Staff only (the Orders screen checks edit_shop_orders and the form nonce before asking).
const ACTION_RE = /^[a-z0-9_]{2,40}$/;
async function orderActions(rp, order) {
  const g = byId(await available(rp), String((order.meta || {})._payment_method || ''));
  if (!g) return { gateway: null, list: [] };
  let list = [];
  try {
    list = await rp.applyFilters('rpshop_gateway_order_actions', [], { gateway: g.id, order_id: Number(order.id), status: String(order.status) });
  } catch (e) {
    await rp.log('gateway order actions filter failed: ' + String((e && e.message) || e).slice(0, 200), 'error');
    return { gateway: g, list: [] };
  }
  const seen = new Set();
  const clean = (Array.isArray(list) ? list : []).filter((a) => a && a.gateway === g.id && ACTION_RE.test(String(a.id || '')) && !seen.has(a.id) && seen.add(a.id))
    .slice(0, 5).map((a) => ({ id: String(a.id), label: field(a.label || a.id, 80), description: field(a.description, 300) }));
  return { gateway: g, list: clean };
}
async function runOrderAction(rp, order, actionId) {
  const { gateway, list } = await orderActions(rp, order);
  // Only an action the gateway offers for this order now (a stale form can't run one it no longer offers).
  if (!gateway || !list.some((a) => a.id === actionId)) return { ok: false, message: 'That action is not available for this order any more.' };
  let r;
  try {
    r = await rp.applyFilters('rpshop_gateway_order_action', { handled: false }, gateway.id, actionId, Number(order.id));
  } catch (e) {
    await rp.log('gateway order action ' + actionId + ' failed for order #' + order.id + ': ' + String((e && e.message) || e).slice(0, 200), 'error');
    return { ok: false, message: 'The payment method could not run that action. See Tools › Logs.' };
  }
  if (!r || r.handled !== true) return { ok: false, message: 'The payment method did not answer. See Tools › Logs.' };
  return { ok: r.ok === true, message: field(r.message, 300) || (r.ok === true ? 'Done.' : 'Not done.') };
}

// "Add a payment method" in My account (0.30.0), as WooCommerce's Payment methods screen: gateways that keep payment
// methods (supports 'tokens'), enabled, give their own form.
//  filter rpshop_add_method_form ([], {user_id, currency, return_url}) -> add {gateway, html}: the gateway checks
//    context().fired_by === 'rp-shop' and context().user is user_id. html is the gateway's own markup (as
//    rpshop_payment_form), shown on the signed-in customer's own My account page (never cached).
async function addMethodForms(rp, userId, currency, returnUrl) {
  const keep = (await enabled(rp)).filter((g) => g.supports.includes('tokens'));
  if (!keep.length) return [];
  let list = [];
  try {
    list = await rp.applyFilters('rpshop_add_method_form', [], { user_id: Number(userId), currency: String(currency || ''), return_url: String(returnUrl || '') });
  } catch (e) {
    await rp.log('add payment method filter failed: ' + String((e && e.message) || e).slice(0, 200), 'error');
    return [];
  }
  const seen = new Set();
  return (Array.isArray(list) ? list : []).filter((x) => x && typeof x.html === 'string' && x.html && keep.some((g) => g.id === x.gateway) && !seen.has(x.gateway) && seen.add(x.gateway))
    .slice(0, 5).map((x) => ({ gateway: String(x.gateway), title: (keep.find((g) => g.id === x.gateway) || {}).title || '', html: x.html.slice(0, 20000) }));
}
// Can any enabled gateway add a payment method here?
async function canAddMethods(rp) {
  return (await enabled(rp)).some((g) => g.supports.includes('tokens'));
}

// Can this gateway refund from the order screen (filter rpshop_gateway_refund, refund-run.js)? {title} or null.
async function canRefund(rp, gatewayId) {
  const g = byId(await available(rp), gatewayId);
  return g && g.supports.includes('refunds') ? { id: g.id, title: g.title } : null;
}

function register(rp, settingsLoad) {
  require('./payment-events-register.js').register(rp, settingsLoad, trusted);
  // Order lines for the order's own gateway (0.31.0), e.g. Stripe's Level 3 card data (product codes, quantities,
  // amounts) and the shop's address:
  //  filter rpshop_order_lines (null, orderId) -> {currency, lines: [{product_id, name, qty, subtotal, total, tax}],
  //    fees: [{name, total, tax}], shipping, shipping_tax, store: {country, state, postcode}} (amounts 'n.nn') | null.
  //  Answered only when fired_by is the plugin of the order's gateway (aliases resolved). No customer data.
  rp.addFilter('rpshop_order_lines', async (res, orderId) => {
    try {
      const order = await require('./orders.js').get(rp, Number(orderId));
      if (!order) return res;
      const g = byId(await available(rp), String(order.meta._payment_method || ''));
      const by = (rp.context() || {}).fired_by;
      if (!g || !g.plugin || by !== g.plugin) return res;
      const s = await settingsLoad();
      const rows = await require('./orders.js').items(rp, order.id);
      const m = order.meta;
      const str = (v) => String(v === undefined || v === null ? '' : v);
      return {
        currency: str(m._order_currency || s.currency),
        lines: rows.filter((l) => l.type === 'line_item').slice(0, 100).map((l) => ({
          product_id: Number(l.meta._variation_id) > 0 ? Number(l.meta._variation_id) : Number(l.meta._product_id) || 0,
          name: str(l.name).slice(0, 200),
          qty: Math.max(0, parseInt(l.meta._qty, 10) || 0),
          subtotal: str(l.meta._line_subtotal || l.meta._line_total || '0'),
          total: str(l.meta._line_total || '0'),
          tax: str(l.meta._line_tax || '0'),
        })),
        fees: rows.filter((l) => l.type === 'fee').slice(0, 20).map((l) => ({ name: str(l.name).slice(0, 200), total: str(l.meta._line_total || l.meta._fee_amount || '0'), tax: str(l.meta._line_tax || '0') })),
        shipping: str(m._order_shipping || '0'),
        shipping_tax: str(m._order_shipping_tax || '0'),
        store: { country: s.base.country, state: s.base.state, postcode: s.base.postcode },
      };
    } catch (e) {
      await rp.log('order lines for the gateway not read: ' + String((e && e.message) || e).slice(0, 200), 'warning');
      return res;
    }
  }, 10, 2);
}

// What a gateway gets to build its payment form (no secrets; amounts as decimal strings).
// lines: products with unit price incl. discounts (as WooCommerce's line_total / qty); delivery: the shipping address.
function payload(s, order, lines, urls) {
  const m = order.meta;
  const products = lines.filter((l) => l.type === 'line_item');
  const str = (v) => String(v === undefined || v === null ? '' : v);
  return {
    gateway: str(m._payment_method),
    order_id: order.id,
    order_key: str(m._order_key),
    // Gateways take 2-decimal amounts whatever the store's display decimals are.
    amount: centsToDecimal(toCents(m._order_total, 2), 2),
    currency: str(m._order_currency || s.currency),
    items: products.map((l) => l.name + ' x ' + (l.meta._qty || 1)).join(', ').slice(0, 250),
    lines: products.slice(0, 10).map((l) => {
      const qty = Math.max(1, parseInt(l.meta._qty, 10) || 1);
      return { name: l.name.slice(0, 100), product_id: Number(l.meta._product_id) || 0, qty, unit: centsToDecimal(Math.round(toCents(l.meta._line_total || 0, 2) / qty), 2), tax: centsToDecimal(toCents(l.meta._line_tax || 0, 2), 2) };
    }),
    customer: {
      first_name: str(m._billing_first_name), last_name: str(m._billing_last_name), email: str(m._billing_email),
      phone: str(m._billing_phone), address: [m._billing_address_1, m._billing_address_2].filter(Boolean).join(', '),
      address_1: str(m._billing_address_1), address_2: str(m._billing_address_2),
      city: str(m._billing_city), state: str(m._billing_state), postcode: str(m._billing_postcode), country: str(m._billing_country),
    },
    delivery: {
      first_name: str(m._shipping_first_name), last_name: str(m._shipping_last_name),
      address: [m._shipping_address_1, m._shipping_address_2].filter(Boolean).join(', '),
      city: str(m._shipping_city), postcode: str(m._shipping_postcode), country: str(m._shipping_country),
    },
    return_url: urls.received,
    cancel_url: urls.cancel,
    // The order's customer account (0: guest). A gateway offers saved cards only when the signed-in visitor is
    // this account (it checks context().user itself) and saved_methods is true.
    user_id: Number(m._customer_user) > 0 ? Number(m._customer_user) : 0,
    // Owner's decision: saved cards only for orders placed on the store's /checkout/ page, never from funnel or
    // landing pages that embed the form ([rp_shop_checkout] on the home page) or the funnels add-on.
    saved_methods: str(m._created_via) === 'checkout' && str(m._rps_checkout_page) === 'checkout',
  };
}

async function paymentForm(rp, data) {
  try {
    const html = await rp.applyFilters('rpshop_payment_form', '', data);
    return typeof html === 'string' ? html : '';
  } catch (e) {
    // The order-pay page then shows its "not available" message instead of failing.
    await rp.log('payment form filter failed: ' + String((e && e.message) || e).slice(0, 300), 'error');
    return '';
  }
}

// Was this id in the cached form list? Only then is the list stale (a made-up id must not drop the shared cache).
async function cachedHas(rp, id) {
  try {
    const hit = await rp.cache.get(await require('./cache-gen.js').key(rp, 'gateways', SHOWN_KEY), 'rp-shop');
    return Array.isArray(hit) && hit.some((g) => g && g.id === id);
  } catch (e) { return false; }
}

module.exports = { available, enabled, shown, cachedHas, byId, SHOWN_KEY, register, payload, paymentForm, settingsFields, saveSettings, takes, canCapture, canRefund, orderActions, runOrderAction, addMethodForms, canAddMethods };
