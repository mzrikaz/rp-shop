// Cart buying mode: POST /rp-shop/cart (add, update, remove), the cart page ([woocommerce_cart]), the menu badge,
// and emptying the cart once its order is paid. In Buy now mode the cart page points to the checkout instead.
const settings = require('./settings.js');
const products = require('./products.js');
const store = require('./cart-store.js');
const media = require('./media.js');
const users = require('./account/users.js');
const view = require('./checkout-view.js');
const { field, centsToDecimal } = require('./util.js');
const { render } = require('./views.js');

const PATH = '/rp-shop/cart';
const NONCE = 'rp-shop-cart';
const GROUP = 'rp-shop';
const home = (rp) => String((((rp.context() || {}).site || {}).url) || '/').replace(/\/?$/, '/');
const uid = (rp) => { const me = users.current(rp); return me ? me.id : 0; };

// Cart, Shop and Checkout page addresses (WooCommerce's page ids). Cached under one key with the ids it was
// built for (a changed page choice misses), under the 'pages' generation that lib/cache-clear.js bumps on page
// saves and trash; 10-min TTL is the safety net.
const PAGE_URLS_KEY = 'page-urls';
const isUrls = (u) => !!u && ['cart', 'shop', 'checkout', 'account'].every((k) => typeof u[k] === 'string' && u[k] !== '');
async function pageUrls(rp, s) {
  const key = await require('./cache-gen.js').key(rp, 'pages', PAGE_URLS_KEY);
  const idsKey = s.pages.cart + ':' + s.pages.shop + ':' + s.pages.account + ':' + s.pages.checkout;
  let hit = null;
  try { hit = await rp.cache.get(key, GROUP); } catch (e) { hit = null; }
  if (hit && typeof hit === 'object' && hit.ids === idsKey && isUrls(hit.urls)) return hit.urls;
  const ids = [s.pages.cart, s.pages.shop, s.pages.account, s.pages.checkout].filter((n) => n > 0);
  const r = ids.length ? await rp.queryPosts({ post_type: 'page', post_status: 'publish', post__in: ids, posts_per_page: 4 }, { content: false }) : { posts: [] };
  const byId = {};
  for (const p of r.posts || []) byId[Number(p.id)] = String(p.url || '');
  const out = { cart: byId[s.pages.cart] || home(rp) + 'cart/', shop: byId[s.pages.shop] || home(rp), checkout: byId[s.pages.checkout] || home(rp) + 'checkout/', account: byId[s.pages.account] || home(rp) + 'my-account/' };
  try { await rp.cache.set(key, { ids: idsKey, urls: out }, { group: GROUP, ttl: 600 }); } catch (e) { /* next view reads again */ }
  return out;
}

// Where to go back to after adding: an address on this site only.
function backTo(rp, v) {
  const h = home(rp);
  const raw = field(v, 300);
  if (raw.startsWith(h)) return raw;
  if (/^\/(?!\/)[^\s\\]*$/.test(raw)) return h + raw.slice(1);
  return h;
}
const withParam = (url, k, v) => { const u = url.replace(/#.*$/, '').replace(new RegExp('([?&])' + k + '=[^&]*&?'), '$1').replace(/[?&]$/, ''); return u + (u.includes('?') ? '&' : '?') + k + '=' + encodeURIComponent(v); };

// Posts from other sites are refused (same rule as the checkout).
function foreign(rp, req) {
  const h = req.headers || {};
  const site = String((home(rp).match(/^https?:\/\/[^/]+/i) || [''])[0]).toLowerCase();
  const origin = String(h.origin || h.Origin || '').toLowerCase();
  const fetchSite = String(h['sec-fetch-site'] || h['Sec-Fetch-Site'] || '').toLowerCase();
  return fetchSite ? fetchSite === 'cross-site' : site !== '' && origin !== '' && origin !== 'null' && origin !== site;
}

async function handle(rp, req) {
  const input = req.post || {};
  const s = await settings.load(rp);
  const urls = await pageUrls(rp, s);
  const back = backTo(rp, input.rps_back);
  if (s.buy_mode !== 'cart') return rp.redirect(urls.checkout, 303, { safe: true });
  if (foreign(rp, req)) return rp.redirect(withParam(urls.cart, 'rps_cart', 'expired'), 303, { safe: true });
  const ip = String((rp.request() || {}).ip || 'unknown');
  const rl = await rp.rateLimit('rp-shop-cart:' + ip, 120, 600);
  if (rl && rl.allowed === false) return rp.redirect(withParam(urls.cart, 'rps_cart', 'busy'), 303, { safe: true });
  const user = uid(rp);
  try {
    const cart = await store.read(rp, user);
    const remove = /^[1-9]\d{0,9}$/.test(String(input.rps_remove || '')) ? Number(input.rps_remove) : 0;
    const action = remove ? 'remove' : String(input.rps_action || '');
    if (action === 'add') {
      // No nonce on add (product pages are cached; as WooCommerce): same-site posts only, a cart line at worst.
      // product_id: a product or option id; a product with options also sends variation_id or attribute_<name>.
      const asked = Number(input.product_id) || 0;
      const vid = Number(input.variation_id) || 0;
      const found = asked > 0 ? await products.load(rp, s.decimals, vid > 0 ? [asked, vid] : [asked], { expand: true }) : [];
      const p = asked > 0 ? require('./variations.js').pick(found, asked, input) : null;
      if (!p && found.some((x) => x.parent_id === asked)) return rp.redirect(withParam(back, 'rps_cart', 'choose'), 303, { safe: true });
      if (!p || !p.in_stock) return rp.redirect(withParam(back, 'rps_cart', 'unavailable'), 303, { safe: true });
      const id = p.id;
      const max = Math.max(1, view.maxQty(p));
      const have = (cart.items.find((it) => it.id === id) || {}).qty || 0;
      const want = Math.max(1, parseInt(input.quantity, 10) || 1);
      if (have >= max) return rp.redirect(withParam(back, 'rps_cart', 'limit'), 303, { safe: true });
      if (!cart.row) {
        // New carts per address are limited separately: each is a table row kept 30 days.
        const nl = await rp.rateLimit('rp-shop-new-cart:' + ip, 200, 3600);
        if (nl && nl.allowed === false) return rp.redirect(withParam(back, 'rps_cart', 'busy'), 303, { safe: true });
      }
      const items = cart.items.filter((it) => it.id !== id).concat([{ id, qty: Math.min(max, have + want) }]);
      await store.write(rp, cart, items, user);
      return rp.redirect(s.cart_redirect ? withParam(urls.cart, 'rps_cart', 'added') : withParam(back, 'rps_added', String(id)), 303, { safe: true });
    }
    if (action !== 'update' && action !== 'remove') return rp.redirect(urls.cart, 303, { safe: true });
    if (!(await rp.verifyNonce(input._wpnonce, NONCE))) return rp.redirect(withParam(urls.cart, 'rps_cart', 'expired'), 303, { safe: true });
    const list = cart.items.length ? await products.load(rp, s.decimals, cart.items.map((it) => it.id)) : [];
    const byId = new Map(list.map((p) => [p.id, p]));
    // Products no longer for sale drop out; quantities stay within stock and "sold individually".
    const items = [];
    for (const it of cart.items) {
      const p = byId.get(it.id);
      if (!p || !p.in_stock || it.id === remove) continue;
      const raw = action === 'update' && input['qty_' + it.id] !== undefined ? parseInt(input['qty_' + it.id], 10) : it.qty;
      const q = Math.min(Math.max(1, view.maxQty(p)), Number.isFinite(raw) ? Math.max(0, raw) : it.qty);
      if (q > 0) items.push({ id: it.id, qty: q });
    }
    await store.write(rp, cart, items, user);
    return rp.redirect(withParam(urls.cart, 'rps_cart', action === 'remove' ? 'removed' : 'updated'), 303, { safe: true });
  } catch (e) {
    const msg = String((e && e.message) || e).slice(0, 300);
    // Two overlapping posts for one cart: expected now and then, not a fault.
    await rp.log('cart: ' + msg, msg === 'cart changed meanwhile' ? 'warning' : 'error');
    return rp.redirect(withParam(urls.cart, 'rps_cart', 'failed'), 303, { safe: true });
  }
}

const NOTICES = {
  added: ['success', 'The product was added to your cart.'],
  updated: ['success', 'Your cart was updated.'],
  removed: ['success', 'The product was removed from your cart.'],
  expired: ['error', 'Your session expired. Please try again.'],
  busy: ['error', 'Too many changes in a short time. Please wait a minute and try again.'],
  failed: ['error', 'Your cart could not be changed. Please try again.'],
};

// The cart's products and options with prices and images, in cart order: [{p, qty, img}]. An option shows its
// own photo, else the product's (image_id from products.load).
async function lines(rp, s, items) {
  if (!items.length) return [];
  const list = await products.load(rp, s.decimals, items.map((it) => it.id));
  const byId = new Map(list.map((p) => [p.id, p]));
  const imgs = await media.load(rp, list.map((p) => p.image_id));
  const out = [];
  for (const it of items) {
    const p = byId.get(it.id);
    if (!p) continue;
    out.push({ p, qty: it.qty, img: imgs[p.image_id] || null });
  }
  return out;
}

// templates/cart/cart.html (themes override it with templates/plugins/rp-shop/cart/cart.html).
async function cartPage(rp) {
  const s = await settings.load(rp);
  const urls = await pageUrls(rp, s);
  if (s.buy_mode !== 'cart') return render(rp, 'cart/cart.html', { mode: 'buy_now', checkout_url: urls.checkout });
  await require('./checkout.js').markUncacheable(rp);
  const cart = await store.read(rp, uid(rp));
  const ls = await lines(rp, s, cart.items);
  // Each line's quantity within stock; out-of-stock lines are shown but not counted or priced.
  for (const l of ls) {
    l.max = Math.max(1, view.maxQty(l.p));
    l.q = Math.min(l.qty, l.max);
  }
  const buyable = ls.filter((l) => l.p.in_stock);
  // Keep the menu badge right (products removed from the shop, carts emptied by a paid order).
  await store.setCountCookie(rp, buyable.map((l) => ({ id: l.p.id, qty: l.q })));
  const code = String(((rp.request() || {}).get || {}).rps_cart || '');
  const n = Object.prototype.hasOwnProperty.call(NOTICES, code) ? NOTICES[code] : null;
  const notice = n ? { kind: n[0], text: n[1] } : null;
  // subtotal_amount/item_count/currency_decimals: numbers for themes (free-shipping bar, cart drawer); buyable lines only.
  const ctx = { mode: 'cart', notice, shop_url: urls.shop, checkout_url: urls.checkout, lines: [], subtotal_amount: 0, item_count: 0, currency_decimals: s.decimals };
  if (!ls.length) return render(rp, 'cart/cart.html', ctx);
  let subtotal = 0;
  ctx.lines = ls.map((l) => {
    const out = !l.p.in_stock;
    const line = out ? 0 : l.p.price * l.q;
    subtotal += line;
    return {
      id: Number(l.p.id), url: l.p.url, title: l.p.title, thumb: l.img ? l.img.thumb : '', in_stock: !out, max: l.max, qty: l.q,
      unit: out ? '' : settings.formatPrice(s, l.p.price), sub: out ? '' : settings.formatPrice(s, line),
    };
  });
  ctx.action = home(rp) + PATH.slice(1);
  ctx.nonce = await rp.createNonce(NONCE);
  ctx.subtotal = settings.formatPrice(s, subtotal);
  ctx.subtotal_amount = Number(centsToDecimal(subtotal, s.decimals)) || 0;
  ctx.item_count = buyable.reduce((n, l) => n + l.q, 0);
  ctx.can_checkout = buyable.length > 0;
  return render(rp, 'cart/cart.html', ctx);
}

// The cart for the /checkout/ page in Cart mode: {qty: {id: n}, urls}.
async function forCheckout(rp, s) {
  const cart = await store.read(rp, uid(rp));
  const qty = {};
  for (const it of cart.items) qty[it.id] = it.qty;
  return { qty, urls: await pageUrls(rp, s), cart };
}

function register(rp) {
  rp.registerPage(PATH, (req) => handle(rp, req), ['POST']);
  rp.addShortcode('woocommerce_cart', () => cartPage(rp));
  // Once paid, the order's cart is emptied (token saved on the order at checkout). Only rp-shop fires this.
  rp.addAction('rpshop_order_paid', async (orderId) => {
    const by = (rp.context() || {}).fired_by;
    if (by && by !== 'rp-shop') return;
    try {
      const id = Number(orderId) || 0;
      const token = await rp.getPostMeta(id, '_rps_cart');
      if (!token) return;
      let ordered = await rp.getPostMeta(id, '_rps_cart_items');
      if (typeof ordered === 'string') { try { ordered = JSON.parse(ordered); } catch (e) { ordered = []; } }
      await store.takeOut(rp, token, ordered, Number(await rp.getPostMeta(id, '_customer_user')) || 0);
      // Done once: a repeated paid event can't take the same products out again.
      await rp.updatePostMeta(id, '_rps_cart', '');
    } catch (e) {
      await rp.log('order #' + Number(orderId) + ': cart not emptied: ' + String((e && e.message) || e).slice(0, 200), 'warning');
    }
  });
}

module.exports = { register, pageUrls, forCheckout, PATH, uid, PAGE_URLS_KEY };
