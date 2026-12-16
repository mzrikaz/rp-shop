// Shop › Coupons › Add / Edit: the form and its checks (all fields checked before anything is saved).
// Values in WooCommerce's formats: money as decimal strings, date_expires unix seconds (00:00 of the day, site
// time, as WooCommerce: "expires at 00:00:00 of this date"), customer_email a PHP-serialized list, yes/no switches,
// product ids comma separated.
const f = require('./form.js');
const price = require('../product-price.js');
const store = require('../coupon-store.js');
const { parseMoney, centsToDecimal, phpSerialize, field, EMAIL_RE } = require('../util.js');
const { emailList, MAX_STARS } = require('../coupons.js');

const TYPES = [['percent', 'Percentage discount'], ['fixed_cart', 'Fixed cart discount'], ['fixed_product', 'Fixed product discount']];
const STATUSES = [['publish', 'Published (customers can use it)'], ['draft', 'Draft (not usable)']];
const WILDCARD_RE = /^[A-Za-z0-9._%+'*-]{1,64}@[A-Za-z0-9.*-]{1,190}$/;
const MAX_EMAILS = 50;
const str = (v) => (v === undefined || v === null ? '' : String(v));
const yes = (v) => str(v) === 'yes';
const ids = (v) => str(v).split(',').map((x) => x.trim()).filter((x) => /^[1-9]\d{0,9}$/.test(x));
// One choice per product (field rps_prod_<id>), so a product can never be both included and excluded.
const RULES = [['', 'Any (default)'], ['in', 'Only these'], ['out', 'Never']];
const PROD_RE = /^rps_prod_([1-9]\d{0,9})$/;
const ruled = (post, rule) => Object.keys(post).map((k) => { const m = PROD_RE.exec(k); return m && f.one(post, k, 4) === rule ? m[1] : null; }).filter(Boolean);

// Products row: a filterable table, one select per product (admin-coupons.js adds the filter and live counts).
// m: the stored coupon meta (rules for products not listed are kept on save; old overlaps get a warning).
function productRules(rp, v, products, m) {
  const e = rp.esc;
  const only = new Set(v.products);
  const never = new Set(v.exclude);
  const listed = new Set(products.map(([pid]) => pid));
  const oldIn = ids(m.product_ids);
  const oldOut = new Set(ids(m.exclude_product_ids));
  const kept = new Set([...oldIn, ...oldOut].filter((pid) => !listed.has(pid))).size;
  // Only listed products are "shown"; unlisted overlaps fall under the kept line.
  const both = oldIn.filter((pid) => oldOut.has(pid) && listed.has(pid));
  // Old WooCommerce data may list a product in both: checkout treats it as excluded, so the form shows Never.
  const ruleOf = (pid) => (never.has(pid) ? 'out' : only.has(pid) ? 'in' : '');
  const counts = products.reduce((c, [pid]) => { const r = ruleOf(pid); if (r) c[r] += 1; return c; }, { in: 0, out: 0 });
  // No Only these left (on the form, as posted, or kept): saving opens the coupon to all other products.
  const noneLeft = counts.in === 0 && !oldIn.some((pid) => !listed.has(pid) && !oldOut.has(pid));
  let notes = '';
  if (both.length) {
    notes += '<div class="notice notice-warning inline"><p>' + e(both.length + ' product(s) were in both Products and Exclude products in the old data and are shown as Never.' + (noneLeft ? ' No product is left as Only these, so after saving the coupon works on all other products. Set the products it is meant for to Only these.' : '')) + '</p></div>';
  }
  if (kept) notes += '<p>' + e(kept + ' more product rule(s) are kept for products not listed here (in the trash or beyond the first 300).') + '</p>';
  const desc = 'Choose per product. If any product is set to Only these, the coupon works only on those. Never: that product is never discounted.';
  const head = '<tr><th scope="row">' + e('Products') + '</th><td><p class="description" id="rps-prod-desc">' + e(desc) + '</p>' + notes;
  if (!products.length) return head + '<p>' + e('No products yet.') + '</p></td></tr>';
  const rows = products.map(([pid, title]) => {
    const sid = e('rps-prod-' + pid);
    const cur = ruleOf(pid);
    const opts = RULES.map(([val, label]) => '<option value="' + val + '"' + (val === cur ? ' selected' : '') + '>' + e(label) + '</option>').join('');
    return '<tr data-rps-prod><td><label for="' + sid + '">' + e(title) + '</label></td><td><select id="' + sid + '" name="' + e('rps_prod_' + pid) + '">' + opts + '</select></td></tr>';
  });
  return head
    + '<p class="rps-prod-find" hidden><label for="rps-prod-filter">' + e('Find a product') + '</label> <input type="search" id="rps-prod-filter" class="regular-text" autocomplete="off" aria-describedby="rps-prod-desc"></p>'
    + '<p class="rps-prod-count" data-rps-prod-count aria-live="polite">' + e('Only these: ' + counts.in + '. Never: ' + counts.out + '.') + '</p>'
    + '<div class="rps-prod-box" role="region" aria-label="' + e('Product rules') + '" aria-describedby="rps-prod-desc" tabindex="0"><table class="widefat striped rps-prod-table"><thead><tr><th scope="col">' + e('Product') + '</th><th scope="col">' + e('Coupon applies') + '</th></tr></thead><tbody>'
    + rows.join('') + '</tbody></table><p class="rps-prod-none" data-rps-prod-none role="status" hidden>' + e('No product matches.') + '</p></div></td></tr>';
}

// Products to pick from: [[id, title]] (any status but trash, at most 300, one query).
async function productOptions(rp) {
  const r = await rp.queryPosts({ post_type: 'product', post_status: store.LIVE, posts_per_page: 300, orderby: 'title', order: 'ASC' }, { content: false });
  return (r.posts || []).map((p) => [String(p.id), field(p.title, 120) + ' (#' + p.id + ')']);
}

// Form values: from the posted form after a refused save (over), else from the coupon.
function current(rp, s, coupon, over, off) {
  if (over) {
    return {
      code: str(over.rps_code), status: str(over.rps_status), description: str(over.rps_description), type: str(over.rps_type), amount: str(over.rps_amount),
      expires: str(over.rps_expires), limit: str(over.rps_usage_limit), per_user: str(over.rps_usage_limit_per_user), min: str(over.rps_min), max: str(over.rps_max),
      emails: str(over.rps_emails), individual: f.on(over, 'rps_individual_use'), free: f.on(over, 'rps_free_shipping'), exclude_sale: f.on(over, 'rps_exclude_sale_items'),
      products: ruled(over, 'in'), exclude: ruled(over, 'out'),
    };
  }
  const m = (coupon && coupon.meta) || {};
  return {
    code: coupon ? coupon.code : '', status: coupon ? (coupon.status === 'publish' ? 'publish' : 'draft') : 'publish', description: coupon ? coupon.description : '',
    type: str(m.discount_type) || 'fixed_cart', amount: str(m.coupon_amount), expires: price.unixToDay(str(m.date_expires), off),
    limit: Number(m.usage_limit) > 0 ? String(Number(m.usage_limit)) : '', per_user: Number(m.usage_limit_per_user) > 0 ? String(Number(m.usage_limit_per_user)) : '',
    min: str(m.minimum_amount), max: str(m.maximum_amount), emails: emailList(m.customer_email).join(', '),
    individual: yes(m.individual_use), free: yes(m.free_shipping), exclude_sale: yes(m.exclude_sale_items), products: ids(m.product_ids), exclude: ids(m.exclude_product_ids),
  };
}

async function render(rp, s, coupon, over, action) {
  const e = rp.esc;
  const off = await price.offsetSec(rp);
  const v = current(rp, s, coupon, over, off);
  const products = await productOptions(rp);
  const m = (coupon && coupon.meta) || {};
  const money = { inputmode: 'decimal', maxlength: 14, small: true };
  const unsupported = store.UNSUPPORTED.filter((k) => { const x = str(m[k]); return x && x !== '0' && x !== 'a:0:{}' && x !== '[]'; });
  const warn = unsupported.length ? '<div class="notice notice-warning inline"><p>' + e('This coupon has restrictions RP Shop does not support yet (product categories or an item limit). Checkout refuses it until they are removed in the database or support is added.') + '</p></div>' : '';
  const used = coupon ? '<p>' + e('Used ' + (Number(m.usage_count) || 0) + ' times.') + '</p>' : '';
  return warn + used + '<form method="post" action="' + e(action) + '"><input type="hidden" name="rps_action" value="save"><input type="hidden" name="coupon" value="' + (coupon ? coupon.id : 0) + '">'
    + f.heading(rp, 'General')
    + f.table([
      f.text(rp, 'rps_code', 'Coupon code', v.code, { maxlength: 50, required: true, autocomplete: 'off', description: 'Letters, numbers, - and _. Customers type it at checkout; capitals do not matter.' }),
      f.textarea(rp, 'rps_description', 'Description (staff only)', v.description, { maxlength: 500 }),
      f.select(rp, 'rps_status', 'Status', v.status, STATUSES),
      f.select(rp, 'rps_type', 'Discount type', v.type, TYPES),
      f.text(rp, 'rps_amount', 'Coupon amount', v.amount, Object.assign({}, money, { required: true, description: 'Percent (up to 100) or an amount in ' + s.currency + '.' })),
      f.checkbox(rp, 'rps_free_shipping', 'Free shipping', v.free, 'Allow free shipping', { description: 'Needs a free shipping method that accepts coupons (Shipping settings).' }),
      f.text(rp, 'rps_expires', 'Expiry date', v.expires, { type: 'date', description: 'Optional. The coupon stops working at 00:00 of this day (site time).' }),
    ])
    + f.heading(rp, 'Usage restriction')
    + f.table([
      f.text(rp, 'rps_min', 'Minimum spend', v.min, Object.assign({}, money, { description: 'Optional. Order subtotal needed to use the coupon.' })),
      f.text(rp, 'rps_max', 'Maximum spend', v.max, Object.assign({}, money, { description: 'Optional. Highest subtotal the coupon works for.' })),
      f.checkbox(rp, 'rps_individual_use', 'Individual use only', v.individual, 'Cannot be used with other coupons'),
      f.checkbox(rp, 'rps_exclude_sale_items', 'Exclude sale items', v.exclude_sale, 'Not for products on sale'),
      productRules(rp, v, products, m),
      f.textarea(rp, 'rps_emails', 'Allowed emails', v.emails, { maxlength: 5000, description: 'Optional. Billing emails that may use it, separated by commas. * works as a wildcard, for example *@example.com.' }),
    ])
    + f.heading(rp, 'Usage limits')
    + f.table([
      f.text(rp, 'rps_usage_limit', 'Usage limit per coupon', v.limit, { type: 'number', min: 0, small: true, description: 'Optional. Leave empty for unlimited.' }),
      f.text(rp, 'rps_usage_limit_per_user', 'Usage limit per customer', v.per_user, { type: 'number', min: 0, small: true, description: 'Optional. Counted by billing email and account over paid orders.' }),
    ])
    + f.submit(rp, coupon ? 'Update coupon' : 'Publish coupon') + '</form>';
}

// Returns {values: {code, status, description, meta}, errors: [text]}. productIds: ids that may be chosen.
async function read(rp, s, post, old, productIds) {
  const errors = [];
  const off = await price.offsetSec(rp);
  const code = f.one(post, 'rps_code', 60);
  if (!code) errors.push('Enter a coupon code.');
  else if (!(old && old.code === code) && !store.CODE_RE.test(code)) errors.push('Coupon code: use 1 to 50 letters, numbers, - or _.');
  else {
    const taken = await store.codeTaken(rp, code, old ? old.id : 0);
    if (taken) errors.push('Coupon code "' + code + '" already exists (coupon #' + taken.id + (taken.status === 'publish' ? '' : ', ' + taken.status) + '). Codes must be unique, capitals ignored.');
  }
  const status = STATUSES.some(([x]) => x === f.one(post, 'rps_status')) ? f.one(post, 'rps_status') : 'draft';
  const type = TYPES.some(([x]) => x === f.one(post, 'rps_type')) ? f.one(post, 'rps_type') : '';
  if (!type) errors.push('Choose a discount type.');
  const amount = parseMoney(f.one(post, 'rps_amount', 20), s.decimals);
  if (amount === null || Number.isNaN(amount) || amount <= 0) errors.push('Coupon amount: enter an amount above 0.');
  else if (type === 'percent' && amount > 100 * Math.pow(10, s.decimals)) errors.push('A percentage discount can be at most 100.');
  const expires = price.dayToUnix(f.one(post, 'rps_expires', 20), off, false);
  if (Number.isNaN(expires)) errors.push('Expiry date: pick a valid date.');
  const count = (name, label) => {
    const raw = f.one(post, name, 12);
    if (raw === '') return '0';
    if (!/^\d{1,9}$/.test(raw)) { errors.push(label + ': enter a whole number, or leave it empty.'); return '0'; }
    return String(Number(raw));
  };
  const limit = count('rps_usage_limit', 'Usage limit per coupon');
  const perUser = count('rps_usage_limit_per_user', 'Usage limit per customer');
  const min = parseMoney(f.one(post, 'rps_min', 20), s.decimals);
  const max = parseMoney(f.one(post, 'rps_max', 20), s.decimals);
  if (Number.isNaN(min)) errors.push('Minimum spend: enter an amount, or leave it empty.');
  if (Number.isNaN(max)) errors.push('Maximum spend: enter an amount, or leave it empty.');
  if (min !== null && max !== null && !Number.isNaN(min) && !Number.isNaN(max) && max > 0 && min > max) errors.push('The minimum spend is higher than the maximum spend.');
  // Runs of * collapse to one; more than MAX_STARS * per pattern is refused (matching cost).
  const emails = [...new Set(f.one(post, 'rps_emails', 5000).split(/[\s,;]+/).map((x) => x.trim().toLowerCase().replace(/\*+/g, '*')).filter(Boolean))];
  const bad = emails.filter((x) => !(x.includes('*') ? WILDCARD_RE.test(x) && x.split('*').length - 1 <= MAX_STARS : EMAIL_RE.test(x)));
  if (emails.some((x) => x.split('*').length - 1 > MAX_STARS)) errors.push('Allowed emails: use at most ' + MAX_STARS + ' * in each email.');
  if (bad.length) errors.push('Allowed emails: check ' + bad.slice(0, 3).join(', ') + (bad.length > 3 ? ' and ' + (bad.length - 3) + ' more' : '') + '.');
  if (emails.length > MAX_EMAILS) errors.push('Allowed emails: at most ' + MAX_EMAILS + '.');
  // One field per product: included and excluded can never overlap.
  const rule = (want) => [...productIds].filter((pid) => f.one(post, 'rps_prod_' + pid, 4) === want);
  // Rules for products not on the form (trashed, beyond the 300 listed) are kept, never silently dropped.
  const keep = (k) => (old ? ids((old.meta || {})[k]).filter((pid) => !productIds.has(pid)) : []);
  const exclude = [...new Set([...rule('out'), ...keep('exclude_product_ids')])];
  const products = [...new Set([...rule('in'), ...keep('product_ids')])].filter((pid) => !exclude.includes(pid));
  const dec = (c) => (c === null || Number.isNaN(c) ? '' : centsToDecimal(c, s.decimals));
  return {
    errors,
    values: {
      code,
      status,
      description: f.one(post, 'rps_description', 500),
      meta: {
        discount_type: type,
        coupon_amount: dec(amount),
        date_expires: expires ? String(expires) : '',
        usage_limit: limit,
        usage_limit_per_user: perUser,
        minimum_amount: dec(min),
        maximum_amount: dec(max),
        customer_email: phpSerialize(emails.slice(0, MAX_EMAILS)),
        individual_use: f.on(post, 'rps_individual_use') ? 'yes' : 'no',
        free_shipping: f.on(post, 'rps_free_shipping') ? 'yes' : 'no',
        exclude_sale_items: f.on(post, 'rps_exclude_sale_items') ? 'yes' : 'no',
        product_ids: products.join(','),
        exclude_product_ids: exclude.join(','),
      },
    },
  };
}

module.exports = { render, read, productOptions, TYPES };
