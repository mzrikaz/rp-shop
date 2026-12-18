// Shop › Settings › Pages: the pages the shop uses (WooCommerce's option names, so migrated sites keep theirs).
// Shop and Cart follow the chosen page's address. Checkout and My account links, the no-cache rules and the
// order-pay / order-received rewrite rules (checkout.js, pagename=checkout) use the fixed addresses /checkout/ and
// /my-account/: a chosen page at another address is saved, and the tab shows a warning that says so.
// Thank-you: found by its [rp_shop_order_details] shortcode (thankyou.js), shown only.
// Unset options are filled on activation / first admin page by lib/shop-pages.js.
const f = require('./form.js');
const { urlFinder } = require('../thankyou.js');

const MAX_PAGES = 300;
// [field, option, label, description, fixed address slug or '']
const FIELDS = [
  ['shop_page', 'woocommerce_shop_page_id', 'Shop page', 'The product grid shows on this page. None: no Shop page.', ''],
  ['cart_page', 'woocommerce_cart_page_id', 'Cart page', 'Holds [woocommerce_cart]. Used in Cart mode; in Buy now mode it points to the checkout.', ''],
  ['checkout_page', 'woocommerce_checkout_page_id', 'Checkout page', 'Holds [woocommerce_checkout]. Checkout links and the order payment and order received addresses use /checkout/, so this page should have the address checkout.', 'checkout'],
  ['myaccount_page', 'woocommerce_myaccount_page_id', 'My account page', 'Holds [woocommerce_my_account]. Account links use /my-account/, so this page should have the address my-account.', 'my-account'],
  ['terms_page', 'woocommerce_terms_page_id', 'Terms and conditions', 'Customers agree to this page before they pay. None: no terms checkbox.', ''],
];

const home = (rp) => String((((rp.context() || {}).site || {}).url) || '/').replace(/\/?$/, '/');

async function pageList(rp) {
  const r = await rp.queryPosts({ post_type: 'page', post_status: 'publish', posts_per_page: MAX_PAGES, orderby: 'title', order: 'ASC' }, { content: false });
  return ((r && r.posts) || []).map((p) => ({ id: String(p.id), url: String(p.url || ''), slug: String(p.slug || ''), top: p.parent !== undefined && p.parent !== null && !Number(p.parent), label: String(p.title || '(no title)').slice(0, 120) + ' (#' + p.id + ')' }));
}

const stored = async (rp, option) => String(Number(await rp.getOption(option)) || '');
const info = (rp, label, html, description) => '<tr><th scope="row">' + rp.esc(label) + '</th><td>' + html + '<p class="description">' + rp.esc(description) + '</p></td></tr>';
const link = (rp, url) => '<a href="' + rp.esc(url) + '">' + rp.esc(url) + '</a>';

// Warning text when a page with a fixed address is chosen at another address ('' when fine).
function addressWarning(rp, label, slug, id, pages) {
  if (!slug || !id) return '';
  const p = pages.find((x) => x.id === id);
  const want = home(rp) + slug + '/';
  // By slug and parent, not url (permalink style, front page): what the rewrite rule pagename=checkout matches.
  if (p && p.slug === slug && p.top) return '';
  return label + ': links go to ' + want + ', but ' + (p ? 'the chosen page is at ' + p.url : 'the chosen page is not among the published pages listed here') + '. Give that page the address ' + slug + ', or choose the page at /' + slug + '/.';
}

async function render(rp, s, get, over) {
  const pages = await pageList(rp);
  const rows = [];
  const warnings = [];
  for (const [name, option, label, description, slug] of FIELDS) {
    const saved = await stored(rp, option);
    let choices = [['', 'None']].concat(pages.map((p) => [p.id, p.label]));
    // A saved page that is a draft or gone stays listed, so saving does not drop it silently.
    if (saved && !pages.some((p) => p.id === saved)) choices = choices.concat([[saved, 'Page #' + saved + ' (not published)']]);
    // After a refused save: the typed choice if it is still listed, else the saved one (never a silent None).
    const v = over && typeof over[name] === 'string' && choices.some(([id]) => id === over[name]) ? over[name] : saved;
    rows.push(f.select(rp, name, label, v, choices, { description }));
    const w = addressWarning(rp, label, slug, saved, pages);
    if (w) warnings.push(w);
  }
  let thanks = '';
  try { thanks = await urlFinder(rp)(); } catch (e) { thanks = ''; }
  rows.push(info(rp, 'Thank-you page', thanks ? link(rp, thanks) : rp.esc('None: customers see the built-in order received page.'), 'The published page holding the [rp_shop_order_details] shortcode. Found by itself.'));
  const notes = warnings.map((w) => '<div class="notice notice-warning inline"><p>' + rp.esc(w) + '</p></div>').join('');
  return f.heading(rp, 'Shop pages') + notes + f.table(rows);
}

async function save(rp, post) {
  const pages = await pageList(rp);
  const next = [];
  // All fields checked before any is saved.
  for (const [name, option, label] of FIELDS) {
    const v = f.one(post, name, 12);
    const saved = await stored(rp, option);
    if (v !== '' && v !== saved && !pages.some((p) => p.id === v)) return { type: 'error', text: 'Nothing was saved. Choose the ' + label.toLowerCase() + ' from the list.' };
    next.push([option, v === '' ? '' : String(Number(v))]);
  }
  // The owner chose the pages (None included): marked first, so a running installer (shop-pages.js) stops before
  // its next write and never fills them later.
  await require('../shop-pages.js').markDone(rp);
  // All 5 written, unchanged ones too: an installer write that slipped in after markDone is replaced by the owner's.
  for (const [option, v] of next) await rp.updateOption(option, v);
  // Page addresses (cart, shop, terms) are cached under the 'pages' generation: settings-page.js handlePost calls
  // settings.forget, which bumps settings, gateways and pages. Address warnings show in the tab itself (render).
  return { type: 'success', text: 'Settings saved.' };
}

module.exports = { render, save };
