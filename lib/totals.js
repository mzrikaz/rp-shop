// Order totals in integer cents: lines, coupon, shipping (zones, lib/shipping-zones.js), tax (lib/tax.js: WooCommerce's
// rates, several at once by priority, compound, per tax class, postcode and city rules).
const coupons = require('./coupons.js');
const zones = require('./shipping-zones.js');
const tax = require('./tax.js');

const NO_SHIPPING = 'Sorry, we have no shipping option for this order to that address. Please check the address, or contact us.';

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

// The address taxes follow (WooCommerce's "Calculate tax based on"): the customer's, or the shop's own.
const taxAddress = (s, a) => (s.tax && s.tax.based_on === 'base' ? s.base : a);

// items: [{product, qty}] already validated. Returns {error} or the full breakdown.
// quote: true on visitor-facing previews (quote route, checkout render): per-customer coupon uses are counted only
// for a signed-in visitor, by account only (a typed email must not reveal whether that address used a code);
// guests are checked when the order is placed (quote false), with the same REFUSED text.
// shipping_method: the customer's choice "method_id:instance_id"; not offered (or none): the cheapest.
// postcode, city (0.31.0): for shipping zones and tax rates with postcode or city rules.
async function calculate(rp, s, items, { coupon_code = '', email = '', country = '', state = '', postcode = '', city = '', quote = false, shipping_method = '' } = {}) {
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

  // Rates per tax class for the address (one lookup per class used in the order; the rates are cached).
  const where = taxAddress(s, { country, state, postcode, city });
  const byClass = new Map();
  const ratesFor = async (cls) => {
    // A product option's 'parent' class means its product's: the standard class here (options carry their own class
    // in RP Shop's product editor).
    const k = String(cls || '') === 'parent' ? '' : String(cls || '');
    if (!byClass.has(k)) byClass.set(k, await tax.matched(rp, s, where, k));
    return byClass.get(k);
  };
  const inclusive = s.prices_include_tax;
  const summary = new Map();
  const add = (rates, taxes, part) => {
    for (const r of rates) {
      const v = taxes[r.id] || 0;
      if (!v) continue;
      const x = summary.get(r.id) || { rate_id: r.id, label: r.name, rate: r.rate, compound: r.compound, country: r.country, state: r.state, priority: r.priority, cart: 0, shipping: 0 };
      x[part] += v;
      summary.set(r.id, x);
    }
  };
  // Prices entered with tax, for a customer whose rates differ from the shop's own (WooCommerce's default
  // adjust_non_base_location_prices): the shop's tax comes off first, then the customer's rates are added on top.
  const baseByClass = new Map();
  const baseRatesFor = async (cls) => {
    const k = String(cls || '') === 'parent' ? '' : String(cls || '');
    if (!baseByClass.has(k)) baseByClass.set(k, await tax.matched(rp, s, s.base || {}, k));
    return baseByClass.get(k);
  };
  const sameRates = (a, b) => a.length === b.length && a.every((r, i) => r.id === b[i].id);
  const out = [];
  for (const l of lines) {
    if (!l.product.taxable) { out.push({ ...l, subtotal_tax: 0, tax: 0, taxes: {}, subtotal_taxes: {} }); continue; }
    const m = await ratesFor(l.product.tax_class);
    if (m.error) return { error: m.error, field: '' };
    let sub;
    let tot;
    let subNet;
    let totNet;
    const base = inclusive ? await baseRatesFor(l.product.tax_class) : null;
    if (inclusive && base && !base.error && !sameRates(base.rates, m.rates)) {
      subNet = l.subtotal - tax.calc(l.subtotal, base.rates, true).total;
      totNet = l.total - tax.calc(l.total, base.rates, true).total;
      sub = tax.calc(subNet, m.rates, false);
      tot = tax.calc(totNet, m.rates, false);
    } else {
      sub = tax.calc(l.subtotal, m.rates, inclusive);
      tot = tax.calc(l.total, m.rates, inclusive);
      subNet = inclusive ? l.subtotal - sub.total : l.subtotal;
      totNet = inclusive ? l.total - tot.total : l.total;
    }
    add(m.rates, tot.taxes, 'cart');
    out.push({ ...l, subtotal: subNet, subtotal_tax: sub.total, subtotal_taxes: sub.taxes, total: totNet, tax: tot.total, taxes: tot.taxes });
  }
  lines = out;

  // Shipping's tax class, as WooCommerce's get_shipping_tax_rates: a set class, or 'inherit': the classes of the items
  // that are taxable or "shipping only" (none: shipping isn't taxed; one: that one; several: standard when present,
  // else the first in the shop's class order; an inherited class without shipping rates falls back to standard).
  // Items that don't ship (virtual) don't count. A class the owner set keeps its own rates (none: no shipping tax).
  let shipRates = [];
  if (s.calc_taxes) {
    let shipClass = s.tax ? s.tax.shipping_class : 'inherit';
    const inherited = shipClass === 'inherit';
    let taxShipping = true;
    if (inherited) {
      const used = [...new Set(lines.filter((l) => !l.product.virtual && (l.product.taxable || l.product.tax_status === 'shipping')).map((l) => (String(l.product.tax_class || '') === 'parent' ? '' : String(l.product.tax_class || ''))))];
      if (!used.length) taxShipping = false;
      else if (used.length === 1) shipClass = used[0];
      else if (used.includes('')) shipClass = '';
      else {
        const order = tax.classes(s, await tax.load(rp)).map((c) => c.slug);
        shipClass = used.slice().sort((a, b) => order.indexOf(a) - order.indexOf(b))[0];
      }
    }
    if (taxShipping) {
      const m = await ratesFor(shipClass);
      if (m.error) return { error: m.error, field: '' };
      shipRates = m.rates.filter((r) => r.shipping);
      if (inherited && !shipRates.length && shipClass !== '') {
        const std = await ratesFor('');
        if (std.error) return { error: std.error, field: '' };
        shipRates = std.rates.filter((r) => r.shipping);
      }
    }
  }

  const goods = lines.reduce((t, l) => t + l.subtotal, 0);
  const offer = await zones.offered(rp, s, country, state, postcode);
  if (offer.partial) return { error: zones.NO_SHIPPING_SETUP, field: '' };
  const shipping_options = offer.methods.filter((m) => m.method_id !== 'free_shipping' || freeOk(s, m, lines, coupon)).map((m) => {
    const st = m.taxable ? tax.calc(m.cost, shipRates, false) : { taxes: {}, total: 0 };
    return { id: m.id, method_id: m.method_id, instance_id: m.instance_id, title: m.title, cost: m.cost, tax: st.total, taxes: st.taxes };
  });
  // The store ships (some method exists) but nothing fits this address and order: no order, as WooCommerce.
  // Before a country is chosen (quotes only) the price waits for it instead of showing an error.
  const pending = offer.any && !shipping_options.length && quote && !country;
  if (offer.any && !shipping_options.length && !pending) return { error: NO_SHIPPING, field: 'rps_country' };
  // The cheapest first; equal prices keep the zone's order.
  const cheapest = shipping_options.reduce((best, o) => (!best || o.cost + o.tax < best.cost + best.tax ? o : best), null);
  const shipping = shipping_options.find((o) => o.id === String(shipping_method || '')) || cheapest;
  if (shipping) add(shipRates, shipping.taxes, 'shipping');

  const discount = lines.reduce((t, l) => t + (l.subtotal - l.total), 0);
  const discount_tax = lines.reduce((t, l) => t + (l.subtotal_tax - l.tax), 0);
  const cart_tax = lines.reduce((t, l) => t + l.tax, 0);
  const shipping_tax = shipping ? shipping.tax : 0;
  const total = lines.reduce((t, l) => t + l.total + l.tax, 0) + (shipping ? shipping.cost + shipping.tax : 0);
  // Free orders aren't sold online (nothing to pay through a gateway): a coupon that empties the total is refused.
  if (total <= 0 && coupon) return { error: coupons.REFUSED, field: 'coupon_code' };
  // One entry per rate charged (WooCommerce's tax lines), priority order.
  const taxes = [...summary.values()];
  return {
    lines,
    goods,
    coupon,
    discount,
    discount_tax,
    shipping,
    shipping_options,
    shipping_pending: pending,
    taxes,
    // The first rate (older callers' single-rate view; labels for one-line summaries).
    tax: taxes.length ? Object.assign({}, taxes[0], { label: taxes.length > 1 ? 'Tax' : taxes[0].label }) : null,
    cart_tax,
    shipping_tax,
    total,
  };
}

module.exports = { calculate };
