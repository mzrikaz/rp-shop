// Shop › Settings › General: store address, where you sell and ship, currency and price format, coupons.
// Edits WooCommerce's own options in place (same names and values), so nothing moves.
const f = require('./form.js');
const { COUNTRIES } = require('../countries.js');
const { CURRENCIES } = require('../currencies.js');
const { readList } = require('../php.js');
const { formatPrice, SYMBOLS, BUY_KEY } = require('../settings.js');
const { toCents } = require('../util.js');
const gateways = require('../gateways.js');

// BUY_KEY: stored under woocommerce_ (written fine with the other settings); rp_shop_buy_mode was never stored, see settings.js.
const KEYS = [
  'woocommerce_store_address', 'woocommerce_store_address_2', 'woocommerce_store_city', 'woocommerce_default_country', 'woocommerce_store_postcode',
  'woocommerce_allowed_countries', 'woocommerce_all_except_countries', 'woocommerce_specific_allowed_countries',
  'woocommerce_ship_to_countries', 'woocommerce_specific_ship_to_countries', 'woocommerce_default_customer_address',
  'woocommerce_enable_coupons', 'woocommerce_currency', 'woocommerce_currency_pos', 'woocommerce_price_thousand_sep',
  'woocommerce_price_decimal_sep', 'woocommerce_price_num_decimals',
  // Buying (0.13.0): Buy now (straight to checkout) or a cart; WooCommerce's "go to the cart after adding".
  BUY_KEY, 'woocommerce_cart_redirect_after_add',
  // Reviews (0.14.0).
  'woocommerce_enable_reviews',
];
const BUY = [['buy_now', 'Buy now: buttons go straight to checkout'], ['cart', 'Cart: customers add products to a cart, then check out']];

const SELL = [['all', 'Sell to all countries'], ['all_except', 'Sell to all countries, except for...'], ['specific', 'Sell to specific countries']];
const SHIP = [['', 'Ship to all countries you sell to'], ['all', 'Ship to all countries'], ['specific', 'Ship to specific countries only']];
const LOCATION = [['', 'No location by default'], ['base', 'Shop country']];
const POS = [['left', 'Left'], ['right', 'Right'], ['left_space', 'Left with space'], ['right_space', 'Right with space']];

const countryOptions = () => Object.keys(COUNTRIES).map((c) => [c, COUNTRIES[c]]).sort((a, b) => a[1].localeCompare(b[1]));
const str = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');

async function read(rp) {
  const o = {};
  // Bounded: fixed list of option names (KEYS), admin screen only.
  for (const k of KEYS) o[k] = await rp.getOption(k);
  return o;
}

// A saved value that is not one of the choices stays selectable, so saving never changes it silently.
const withCurrent = (choices, value, label) => (choices.some(([v]) => v === value) ? choices : choices.concat([[value, label]]));

const MULTI = ['all_except_countries', 'specific_allowed_countries', 'specific_ship_to_countries'];
const PREFIX = 'woocommerce_';

// Posted values over the stored ones (form names are the option names without woocommerce_).
function applyOver(o, over) {
  for (const k of KEYS) {
    const name = k.slice(PREFIX.length);
    if (MULTI.includes(name)) o[k] = f.many(over, name);
    else if (name === 'enable_coupons' || name === 'cart_redirect_after_add' || name === 'enable_reviews') o[k] = f.on(over, name) ? 'yes' : 'no';
    else if (k === BUY_KEY) o[k] = f.one(over, 'buy_mode', 20);
    else if (Object.prototype.hasOwnProperty.call(over, name) && !Array.isArray(over[name])) o[k] = String(over[name]).slice(0, 200);
  }
}

async function render(rp, s, get, over) {
  const o = await read(rp);
  if (over) applyOver(o, over);
  const countries = countryOptions();
  const base = str(o.woocommerce_default_country);
  const baseCode = base.split(':')[0];
  const currency = str(o.woocommerce_currency) || 'USD';
  const currencies = Object.keys(CURRENCIES).map((c) => [c, CURRENCIES[c] + ' (' + (SYMBOLS[c] || c) + ')']);
  const location = str(o.woocommerce_default_customer_address);
  const ship = str(o.woocommerce_ship_to_countries);
  // Payment methods that are on but cannot take this currency are hidden at checkout: say so here.
  let cannot = [];
  try { cannot = (await gateways.available(rp)).filter((g) => g.enabled && !gateways.takes(g, currency)).map((g) => g.title); } catch (e) { cannot = []; }
  const currencyWarning = cannot.length ? '<div class="notice notice-warning inline"><p>' + rp.esc('Not offered at checkout in ' + currency + ': ' + cannot.join(', ') + '. Customers cannot pay online with them in this currency.') + '</p></div>' : '';
  return f.heading(rp, 'Store address', 'Where your business is located. Used for the shop country.') + f.table([
    f.text(rp, 'store_address', 'Address line 1', str(o.woocommerce_store_address), { maxlength: 200, autocomplete: 'address-line1' }),
    f.text(rp, 'store_address_2', 'Address line 2', str(o.woocommerce_store_address_2), { maxlength: 200, autocomplete: 'address-line2' }),
    f.text(rp, 'store_city', 'City', str(o.woocommerce_store_city), { maxlength: 100, autocomplete: 'address-level2' }),
    f.select(rp, 'default_country', 'Country / Region', baseCode, withCurrent([['', 'Choose a country...']].concat(countries), baseCode, baseCode)),
    f.text(rp, 'store_postcode', 'Postcode / ZIP', str(o.woocommerce_store_postcode), { maxlength: 20, autocomplete: 'postal-code' }),
  ]) + f.heading(rp, 'Selling and shipping') + f.table([
    f.select(rp, 'allowed_countries', 'Selling location(s)', str(o.woocommerce_allowed_countries) || 'all', withCurrent(SELL, str(o.woocommerce_allowed_countries) || 'all', str(o.woocommerce_allowed_countries))),
    f.select(rp, 'all_except_countries', 'Sell to all countries, except for', readList(o.woocommerce_all_except_countries), countries, { multiple: true, description: 'Used with "Sell to all countries, except for...". Hold Ctrl (Cmd on a Mac) to choose more than one.' }),
    f.select(rp, 'specific_allowed_countries', 'Sell to specific countries', readList(o.woocommerce_specific_allowed_countries), countries, { multiple: true, description: 'Used with "Sell to specific countries".' }),
    f.select(rp, 'ship_to_countries', 'Shipping location(s)', ship, withCurrent(SHIP, ship, ship)),
    f.select(rp, 'specific_ship_to_countries', 'Ship to specific countries', readList(o.woocommerce_specific_ship_to_countries), countries, { multiple: true, description: 'Used with "Ship to specific countries only". The checkout lists these countries.' }),
    f.select(rp, 'default_customer_address', 'Default customer location', location, withCurrent(LOCATION, location, 'Geolocate (not used by RP Shop: works as no location)'), { description: 'Shop country: the checkout starts with your shop country chosen.' }),
  ]) + f.heading(rp, 'Buying', 'How customers buy. The 2-step order form on funnel pages always works the same way.') + f.table([
    f.select(rp, 'buy_mode', 'Buying mode', str(o[BUY_KEY]) === 'cart' ? 'cart' : 'buy_now', BUY, { description: 'Buy now suits a shop with one or a few products. Cart suits a shop where customers pick several products.' }),
    f.checkbox(rp, 'cart_redirect_after_add', 'After adding to cart', str(o.woocommerce_cart_redirect_after_add) === 'yes', 'Go to the cart page', { description: 'Cart mode only. Unticked: the customer stays on the page and sees a message.' }),
  ]) + f.heading(rp, 'Reviews') + f.table([
    f.checkbox(rp, 'enable_reviews', 'Enable product reviews', str(o.woocommerce_enable_reviews) !== 'no', 'Let buyers rate and review products', { description: 'Only verified buyers can review: from their completed order page, or the link in the order completed email. Reviews wait for your approval under Comments.' }),
  ]) + f.heading(rp, 'Coupons') + f.table([
    f.checkbox(rp, 'enable_coupons', 'Enable coupons', str(o.woocommerce_enable_coupons) !== 'no', 'Show the coupon code field at checkout'),
  ]) + f.heading(rp, 'Currency options', 'How prices are shown in the shop. Example now: ' + formatPrice(s, toCents('1234.56', s.decimals))) + currencyWarning + f.table([
    f.select(rp, 'currency', 'Currency', currency, withCurrent(currencies, currency, currency), { description: 'Change it only before you take orders in it: existing orders keep their currency.' }),
    f.select(rp, 'currency_pos', 'Currency position', str(o.woocommerce_currency_pos) || 'left', POS),
    f.text(rp, 'price_thousand_sep', 'Thousand separator', o.woocommerce_price_thousand_sep === null || o.woocommerce_price_thousand_sep === undefined ? ',' : str(o.woocommerce_price_thousand_sep), { maxlength: 3, small: true }),
    f.text(rp, 'price_decimal_sep', 'Decimal separator', str(o.woocommerce_price_decimal_sep) || '.', { maxlength: 3, small: true }),
    f.text(rp, 'price_num_decimals', 'Number of decimals', o.woocommerce_price_num_decimals === null || o.woocommerce_price_num_decimals === undefined || o.woocommerce_price_num_decimals === '' ? '2' : str(o.woocommerce_price_num_decimals), { type: 'number', min: 0, max: 4, small: true }),
  ]);
}

// Checks every field first; saves only when all are valid. Returns {type, text}.
async function save(rp, post) {
  const o = await read(rp);
  const errors = [];
  const pick = (name, choices, current) => {
    const v = f.one(post, name, 40);
    if (choices.some(([c]) => c === v) || v === current) return v;
    errors.push('Choose a value from the list for ' + name.replace(/_/g, ' ') + '.');
    return current;
  };
  const codes = (name) => f.many(post, name).filter((c) => COUNTRIES[c]);

  const country = f.one(post, 'default_country', 2);
  const oldBase = str(o.woocommerce_default_country);
  if (country && !COUNTRIES[country] && country !== oldBase.split(':')[0]) errors.push('Choose the shop country from the list.');
  // Keep a saved state (US:CA) while the country stays the same.
  const base = country && oldBase.split(':')[0] === country ? oldBase : country;

  const sell = pick('allowed_countries', SELL, str(o.woocommerce_allowed_countries));
  const except = codes('all_except_countries');
  const specific = codes('specific_allowed_countries');
  if (sell === 'specific' && !specific.length) errors.push('Choose at least one country to sell to.');
  const ship = pick('ship_to_countries', SHIP, str(o.woocommerce_ship_to_countries));
  const shipSpecific = codes('specific_ship_to_countries');
  if (ship === 'specific' && !shipSpecific.length) errors.push('Choose at least one country to ship to.');
  const location = pick('default_customer_address', LOCATION, str(o.woocommerce_default_customer_address));
  const buyMode = f.one(post, 'buy_mode', 20) === 'cart' ? 'cart' : 'buy_now';

  const currency = f.one(post, 'currency', 3).toUpperCase();
  if (!CURRENCIES[currency] && currency !== str(o.woocommerce_currency)) errors.push('Choose a currency from the list.');
  const pos = pick('currency_pos', POS, str(o.woocommerce_currency_pos));
  // Separators: up to 3 characters, no digits (they would make prices unreadable).
  const thousand = String(post.price_thousand_sep === undefined || post.price_thousand_sep === null || Array.isArray(post.price_thousand_sep) ? '' : post.price_thousand_sep).replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 3);
  const decimal = f.one(post, 'price_decimal_sep', 3);
  if (/\d/.test(thousand) || /\d/.test(decimal)) errors.push('Separators cannot be numbers.');
  if (/\$/.test(thousand) || /\$/.test(decimal)) errors.push('Separators cannot contain $.');
  if (!decimal) errors.push('Enter a decimal separator.');
  if (decimal && decimal === thousand) errors.push('The thousand and decimal separators must differ.');
  const decimals = f.one(post, 'price_num_decimals', 2);
  if (!/^[0-4]$/.test(decimals)) errors.push('Number of decimals: 0 to 4.');

  if (errors.length) return { type: 'error', text: 'Nothing was saved. ' + errors.join(' ') };

  const values = {
    woocommerce_store_address: f.one(post, 'store_address', 200),
    woocommerce_store_address_2: f.one(post, 'store_address_2', 200),
    woocommerce_store_city: f.one(post, 'store_city', 100),
    woocommerce_default_country: base,
    woocommerce_store_postcode: f.one(post, 'store_postcode', 20),
    woocommerce_allowed_countries: sell,
    woocommerce_all_except_countries: except,
    woocommerce_specific_allowed_countries: specific,
    woocommerce_ship_to_countries: ship,
    woocommerce_specific_ship_to_countries: shipSpecific,
    woocommerce_default_customer_address: location,
    woocommerce_enable_coupons: f.on(post, 'enable_coupons') ? 'yes' : 'no',
    woocommerce_currency: currency,
    woocommerce_currency_pos: pos,
    woocommerce_price_thousand_sep: thousand,
    woocommerce_price_decimal_sep: decimal,
    woocommerce_price_num_decimals: decimals,
    [BUY_KEY]: buyMode,
    woocommerce_cart_redirect_after_add: f.on(post, 'cart_redirect_after_add') ? 'yes' : 'no',
    woocommerce_enable_reviews: f.on(post, 'enable_reviews') ? 'yes' : 'no',
  };
  // Bounded: fixed names (KEYS). A refused write is reported, never shown as saved.
  const failed = [];
  for (const k of Object.keys(values)) {
    const r = await rp.updateOption(k, values[k]);
    // Only an explicit error counts (an unchanged value may come back as not-ok); the read-back below catches silent drops.
    if (r && r.error) failed.push(k);
  }
  // Read one back: a write the host drops without an error still shows up here.
  if (!failed.length && String((await rp.getOption(BUY_KEY)) || '') !== buyMode) failed.push(BUY_KEY);
  if (failed.length) {
    await rp.log('shop settings (general): not stored: ' + failed.join(', ').slice(0, 300), 'error');
    return { type: 'error', text: 'Some settings could not be saved. See Tools › Logs.' };
  }
  return { type: 'success', text: 'Settings saved.' };
}

module.exports = { render, save };
