// Store settings, read from the WooCommerce options the site already has (kept as is).
// Cached for 10 minutes in the object cache: 1 call instead of ~20 option reads per checkout.
const { centsToDecimal } = require('./util.js');
const { readList } = require('./php.js');

const OPTION_KEYS = [
  'woocommerce_currency',
  'woocommerce_currency_pos',
  'woocommerce_price_thousand_sep',
  'woocommerce_price_decimal_sep',
  'woocommerce_price_num_decimals',
  'woocommerce_calc_taxes',
  'woocommerce_prices_include_tax',
  'woocommerce_enable_coupons',
  'woocommerce_allowed_countries',
  'woocommerce_all_except_countries',
  'woocommerce_specific_allowed_countries',
  'woocommerce_ship_to_countries',
  'woocommerce_specific_ship_to_countries',
  'woocommerce_default_country',
  'woocommerce_checkout_page_id',
  'woocommerce_cart_page_id',
  'woocommerce_myaccount_page_id',
  'woocommerce_terms_page_id',
  'woocommerce_email_from_address',
  'woocommerce_email_from_name',
  'woocommerce_rpshop_gateway_order',
  'woocommerce_default_customer_address',
  // Accounts & Privacy (WooCommerce's names and defaults; Shop › Settings › Accounts).
  'woocommerce_enable_guest_checkout',
  'woocommerce_enable_checkout_login_reminder',
  'woocommerce_enable_signup_and_login_from_checkout',
  'woocommerce_enable_myaccount_registration',
  'woocommerce_registration_generate_password',
  'woocommerce_registration_generate_username',
  // Catalog (Stage 2): shop page, grid size, default sort, hidden out-of-stock products.
  'woocommerce_shop_page_id',
  'woocommerce_catalog_columns',
  'woocommerce_catalog_rows',
  'woocommerce_default_catalog_orderby',
  'woocommerce_hide_out_of_stock_items',
  // Buying (0.13.0): 'cart' or 'buy_now' (unset: buy_now). Stored as BUY_KEY since 0.21.2 (the core never stored
  // the old rp_shop_buy_mode).
  'woocommerce_rpshop_buy_mode',
  'woocommerce_cart_redirect_after_add',
  // Reviews (0.14.0): WooCommerce's switch, default yes.
  'woocommerce_enable_reviews',
  // Tax (0.31.0): which address taxes follow, the shipping tax class, extra tax classes; the store's own address
  // (tax based on the shop address, and Level 3 card data for payment add-ons).
  'woocommerce_tax_based_on',
  'woocommerce_shipping_tax_class',
  'woocommerce_tax_classes',
  'woocommerce_store_city',
  'woocommerce_store_postcode',
];

// [option, default 'yes'|'no'] per account setting.
const ACCOUNT_KEYS = {
  guest: ['woocommerce_enable_guest_checkout', 'yes'],
  login: ['woocommerce_enable_checkout_login_reminder', 'no'],
  signup_checkout: ['woocommerce_enable_signup_and_login_from_checkout', 'no'],
  signup_account: ['woocommerce_enable_myaccount_registration', 'no'],
  gen_password: ['woocommerce_registration_generate_password', 'yes'],
  gen_username: ['woocommerce_registration_generate_username', 'yes'],
};
const clampInt = (v, min, max, def) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def; };
const yesNo = (v, def) => (v === 'yes' || v === 'no' ? v === 'yes' : def === 'yes');

const SYMBOLS = { USD: '$', LKR: 'Rs', EUR: '€', GBP: '£', AUD: 'A$', CAD: 'C$', INR: '₹', PKR: '₨', AED: 'د.إ', SAR: '﷼', SGD: 'S$', MYR: 'RM', NZD: 'NZ$' };

const CACHE = { group: 'rp-shop', ttl: 600 };

// After Shop › Settings saves: new generations, so the next request reads the options again (a request still
// building the old copy writes it under the old key). Payment choices and page addresses follow the new settings.
async function forget(rp) {
  const gen = require('./cache-gen.js');
  for (const name of ['settings', 'gateways', 'pages']) await gen.bump(rp, name);
}

async function load(rp) {
  const key = await require('./cache-gen.js').key(rp, 'settings', 'settings');
  let hit;
  try { hit = await rp.cache.get(key, CACHE.group); } catch (e) { hit = undefined; } // cache down: read the options
  // A copy cached by an older version (no catalog block, no tax block) is read again.
  if (hit && typeof hit === 'object' && hit.catalog && hit.buy_mode && typeof hit.reviews === 'boolean' && hit.tax && hit.base) return hit;
  const raw = {};
  // Bounded: fixed list of option names, once per 10 minutes.
  for (const k of OPTION_KEYS) raw[k] = await rp.getOption(k);
  const s = normalise(raw);
  try { await rp.cache.set(key, s, { group: CACHE.group, ttl: CACHE.ttl }); } catch (e) { /* next load reads again */ }
  return s;
}

// Country lists: arrays, maps or PHP-serialized text (as WooCommerce saved them).
const list = (v) => readList(v).filter((c) => /^[A-Z]{2}$/.test(c));

function normalise(o) {
  const currency = String(o.woocommerce_currency || 'USD').toUpperCase();
  const decimals = Math.min(4, Math.max(0, parseInt(o.woocommerce_price_num_decimals, 10) || 0));
  const sellMode = String(o.woocommerce_allowed_countries || 'all');
  const shipMode = String(o.woocommerce_ship_to_countries || '');
  return {
    currency,
    symbol: SYMBOLS[currency] || currency + ' ',
    currency_pos: String(o.woocommerce_currency_pos || 'left'),
    thousand_sep: o.woocommerce_price_thousand_sep === undefined || o.woocommerce_price_thousand_sep === null ? ',' : String(o.woocommerce_price_thousand_sep),
    decimal_sep: String(o.woocommerce_price_decimal_sep || '.'),
    // Never saved or saved empty: 2, as the settings screen shows.
    decimals: o.woocommerce_price_num_decimals === undefined || o.woocommerce_price_num_decimals === null || o.woocommerce_price_num_decimals === '' ? 2 : decimals,
    calc_taxes: o.woocommerce_calc_taxes === 'yes',
    prices_include_tax: o.woocommerce_prices_include_tax === 'yes',
    coupons: o.woocommerce_enable_coupons !== 'no',
    sell_mode: sellMode,
    sell_except: list(o.woocommerce_all_except_countries),
    sell_specific: list(o.woocommerce_specific_allowed_countries),
    ship_mode: shipMode,
    ship_specific: list(o.woocommerce_specific_ship_to_countries),
    default_country: String(o.woocommerce_default_country || '').split(':')[0],
    // The shop's address (WooCommerce's "CC:ST" country option plus city and postcode).
    base: {
      country: String(o.woocommerce_default_country || '').split(':')[0].toUpperCase().slice(0, 2),
      state: String(String(o.woocommerce_default_country || '').split(':')[1] || '').toUpperCase().slice(0, 20),
      city: String(o.woocommerce_store_city || '').slice(0, 100),
      postcode: String(o.woocommerce_store_postcode || '').slice(0, 20),
    },
    tax: {
      // WooCommerce's default: the shipping address (RP Shop's checkout uses one address for both).
      based_on: ['shipping', 'billing', 'base'].includes(o.woocommerce_tax_based_on) ? o.woocommerce_tax_based_on : 'shipping',
      // '' standard, 'inherit' (the cart's items), or a class slug.
      shipping_class: typeof o.woocommerce_shipping_tax_class === 'string' ? o.woocommerce_shipping_tax_class.slice(0, 100) : 'inherit',
    },
    tax_classes: typeof o.woocommerce_tax_classes === 'string' ? o.woocommerce_tax_classes.slice(0, 2000) : 'Reduced rate\nZero rate',
    default_customer: String(o.woocommerce_default_customer_address || ''),
    pages: {
      checkout: Number(o.woocommerce_checkout_page_id) || 0,
      cart: Number(o.woocommerce_cart_page_id) || 0,
      account: Number(o.woocommerce_myaccount_page_id) || 0,
      terms: Number(o.woocommerce_terms_page_id) || 0,
      shop: Number(o.woocommerce_shop_page_id) || 0,
    },
    catalog: {
      columns: clampInt(o.woocommerce_catalog_columns, 1, 6, 4),
      rows: clampInt(o.woocommerce_catalog_rows, 1, 12, 4),
      orderby: String(o.woocommerce_default_catalog_orderby || 'menu_order'),
      hide_out_of_stock: o.woocommerce_hide_out_of_stock_items === 'yes',
    },
    buy_mode: o.woocommerce_rpshop_buy_mode === 'cart' ? 'cart' : 'buy_now',
    cart_redirect: o.woocommerce_cart_redirect_after_add === 'yes',
    reviews: o.woocommerce_enable_reviews !== 'no',
    email_from: String(o.woocommerce_email_from_address || ''),
    email_from_name: String(o.woocommerce_email_from_name || ''),
    // Gateway ids in the order the owner set in Shop › Settings › Payments.
    gateway_order: readList(o.woocommerce_rpshop_gateway_order).filter((id) => /^[a-z0-9_-]{2,40}$/.test(id)).slice(0, 20),
    accounts: Object.fromEntries(Object.entries(ACCOUNT_KEYS).map(([k, [opt, def]]) => [k, yesNo(o[opt], def)])),
  };
}

// Countries a customer may ship to, as WooCommerce decides it.
function shipCountries(s, all) {
  let sell = Object.keys(all);
  if (s.sell_mode === 'specific') sell = s.sell_specific.filter((c) => all[c]);
  else if (s.sell_mode === 'all_except') sell = sell.filter((c) => !s.sell_except.includes(c));
  if (s.ship_mode === 'specific') return s.ship_specific.filter((c) => all[c]);
  if (s.ship_mode === 'all') return Object.keys(all);
  return sell;
}

// 899 -> "$8.99" in the store's format.
function formatPrice(s, cents) {
  const neg = cents < 0;
  const [int, frac] = centsToDecimal(Math.abs(cents), s.decimals).split('.');
  // Replacer function: a separator such as "$`" must stay literal text, not a replace() pattern.
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, () => s.thousand_sep);
  const amount = frac ? grouped + s.decimal_sep + frac : grouped;
  const sym = s.symbol;
  const out = s.currency_pos === 'right' ? amount + sym : s.currency_pos === 'right_space' ? amount + ' ' + sym : s.currency_pos === 'left_space' ? sym + ' ' + amount : sym + amount;
  return (neg ? '-' : '') + out;
}

const BUY_KEY = 'woocommerce_rpshop_buy_mode';

module.exports = { load, forget, formatPrice, shipCountries, SYMBOLS, ACCOUNT_KEYS, BUY_KEY };
