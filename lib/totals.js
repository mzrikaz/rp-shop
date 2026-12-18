// Order totals in integer cents: lines, coupon, shipping (zones, lib/shipping-zones.js), tax (tax rates table, store-tables.js).
const { rowsOf, missingTable, logOnce } = require('./util.js');
const store = require('./store-tables.js');
const coupons = require('./coupons.js');
const zones = require('./shipping-zones.js');

// Taxes on but the WooCommerce tax rates table is missing from a half-present set: refuse rather than charge no tax.
// (Fresh install: own tax_rates table, empty until rates are added: no rate matches, no tax, as a new WooCommerce store.)
const NO_TAX_TABLE = 'Sorry, we cannot work out the tax for this order. Please contact us.';
const NO_SHIPPING = 'Sorry, we have no shipping option for this order to that country. Please check the country, or contact us.';

// Free shipping's conditions (as WooCommerce): the minimum counts the subtotal as displayed (with tax only when prices
// are shown with tax), after coupons unless the method ignores discounts.
function freeOk(s, m, lines, coupon) {
  const withTax = s.prices_include_tax;
  const spend = lines.reduce((t, l) => t + (m.ignore_discounts ? l.subtotal + (withTax ? l.subtotal_tax : 0) : l.total + (withTax ? l.tax : 0)), 0);
  const meetsMin = !m.min_amount || spend >= m.min_amount;
  const hasCoupon = !!(coupon && coupon.free_shipping);
  if (m.requires === 'min_amount') return meetsMin;
  if (m.requires === 'coupon') return hasCoupon;
  if (m.requires === 'either') return meetsMin || hasCoupon;
  if (m.requires === 'both') return meetsMin && hasCoupon;
  return true;
}

// Standard-rate tax for a country/state (first match by WooCommerce order). Null when taxes are off.
async function taxRate(rp, s, country, state) {
  if (!s.calc_taxes) return null;
  const st = await store.open(rp);
  const res = await st.select('taxRates', { tax_rate_class: '' }, { orderBy: 'tax_rate_order', order: 'asc', limit: 100 });
  if (!st.ready || missingTable(res)) {
    const why = st.ready ? 'the tax rates table is missing (' + st.name('taxRates') + ')' : store.brokenText(st);
    await logOnce(rp, 'no-tax-' + st.source, 'tax: taxes are on but ' + why + '; orders are refused until this is fixed or taxes are off');
    return { error: NO_TAX_TABLE };
  }
  const rows = rowsOf(res);
  // Fresh install: taxes on but no rates yet; no tax is charged (as a new WooCommerce store). Said in the log.
  if (!rows.length) await logOnce(rp, 'no-tax-rates', 'tax: taxes are on but there are no tax rates (' + st.name('taxRates') + ' is empty); no tax is charged', 'warning');
  const r = rows.find((x) => (!x.tax_rate_country || x.tax_rate_country === country) && (!x.tax_rate_state || x.tax_rate_state === state));
  if (!r) return null;
  return { id: Number(r.tax_rate_id), label: String(r.tax_rate_name || 'Tax'), rate: Number(r.tax_rate) || 0, shipping: Number(r.tax_rate_shipping) === 1, compound: Number(r.tax_rate_compound) === 1 };
}

// Tax on an amount in cents; prices that include tax are split into net + tax.
function splitTax(amount, rate, inclusive) {
  if (!rate || !rate.rate) return { net: amount, tax: 0 };
  if (inclusive) {
    const net = Math.round(amount / (1 + rate.rate / 100));
    return { net, tax: amount - net };
  }
  return { net: amount, tax: Math.round((amount * rate.rate) / 100) };
}

// items: [{product, qty}] already validated. Returns {error} or the full breakdown.
// quote: true on visitor-facing previews (quote route, checkout render): per-customer coupon uses are counted only
// for a signed-in visitor, by account only (a typed email must not reveal whether that address used a code);
// guests are checked when the order is placed (quote false), with the same REFUSED text.
// shipping_method: the customer's choice "method_id:instance_id"; not offered (or none): the cheapest.
async function calculate(rp, s, items, { coupon_code = '', email = '', country = '', state = '', quote = false, shipping_method = '' } = {}) {
  let lines = items.map((it) => ({ product: it.product, qty: it.qty, subtotal: it.product.price * it.qty, total: it.product.price * it.qty }));
  let coupon = null;
  if (coupon_code && s.coupons) {
    const c = await coupons.find(rp, coupon_code, s.decimals);
    if (!c) return { error: coupons.REFUSED, field: 'coupon_code' };
    if (c.per_user) {
      const uid = Number((((rp.context() || {}).user) || {}).id) || 0;
      c.user_uses = quote ? (uid ? await coupons.usesBy(rp, c, '', uid) : 0) : await coupons.usesBy(rp, c, email, uid);
    }
    const res = coupons.apply(c, lines, email, Math.floor(Date.now() / 1000));
    if (res.error) return { error: res.error, field: 'coupon_code' };
    lines = lines.map((l) => ({ ...l, total: l.total - (res.per_line[l.product.id] || 0) }));
    coupon = { id: c.id, code: c.code, discount: res.discount, free_shipping: res.free_shipping };
  }

  const rate = await taxRate(rp, s, country, state);
  if (rate && rate.error) return { error: rate.error, field: '' };
  const inclusive = s.prices_include_tax;
  lines = lines.map((l) => {
    const sub = l.product.taxable ? splitTax(l.subtotal, rate, inclusive) : { net: l.subtotal, tax: 0 };
    const tot = l.product.taxable ? splitTax(l.total, rate, inclusive) : { net: l.total, tax: 0 };
    return { ...l, subtotal: sub.net, subtotal_tax: sub.tax, total: tot.net, tax: tot.tax };
  });

  const goods = lines.reduce((t, l) => t + l.subtotal, 0);
  const offer = await zones.offered(rp, s, country, state);
  if (offer.partial) return { error: zones.NO_SHIPPING_SETUP, field: '' };
  const shipping_options = offer.methods.filter((m) => m.method_id !== 'free_shipping' || freeOk(s, m, lines, coupon)).map((m) => {
    const st = m.taxable && rate && rate.shipping ? splitTax(m.cost, rate, false) : { net: m.cost, tax: 0 };
    return { id: m.id, method_id: m.method_id, instance_id: m.instance_id, title: m.title, cost: st.net, tax: st.tax };
  });
  // The store ships (some method exists) but nothing fits this address and order: no order, as WooCommerce.
  // Before a country is chosen (quotes only) the price waits for it instead of showing an error.
  const pending = offer.any && !shipping_options.length && quote && !country;
  if (offer.any && !shipping_options.length && !pending) return { error: NO_SHIPPING, field: 'rps_country' };
  // The cheapest first; equal prices keep the zone's order.
  const cheapest = shipping_options.reduce((best, o) => (!best || o.cost + o.tax < best.cost + best.tax ? o : best), null);
  const shipping = shipping_options.find((o) => o.id === String(shipping_method || '')) || cheapest;

  const discount = lines.reduce((t, l) => t + (l.subtotal - l.total), 0);
  const discount_tax = lines.reduce((t, l) => t + (l.subtotal_tax - l.tax), 0);
  const cart_tax = lines.reduce((t, l) => t + l.tax, 0);
  const shipping_tax = shipping ? shipping.tax : 0;
  const total = lines.reduce((t, l) => t + l.total + l.tax, 0) + (shipping ? shipping.cost + shipping.tax : 0);
  // Free orders aren't sold online (nothing to pay through a gateway): a coupon that empties the total is refused.
  if (total <= 0 && coupon) return { error: coupons.REFUSED, field: 'coupon_code' };
  return {
    lines,
    goods,
    coupon,
    discount,
    discount_tax,
    shipping,
    shipping_options,
    shipping_pending: pending,
    tax: rate && (cart_tax || shipping_tax) ? { rate_id: rate.id, label: rate.label, rate: rate.rate, compound: rate.compound, cart: cart_tax, shipping: shipping_tax } : null,
    cart_tax,
    shipping_tax,
    total,
  };
}

module.exports = { calculate };
