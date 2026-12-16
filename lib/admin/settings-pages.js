// Shop › Settings › Pages: the pages the shop uses.
// Editable: terms and conditions (woocommerce_terms_page_id, read by checkout.js termsUrl).
// Shown only, because RP Shop does not use a page choice for them yet:
//  checkout (fixed address /checkout/: the order-pay and order-received rules point at the page named "checkout"),
//  my account (comes with customer accounts and saved cards), thank-you (found by its [rp_shop_order_details] shortcode).
const f = require('./form.js');
const { urlFinder } = require('../thankyou.js');

const TERMS = 'woocommerce_terms_page_id';
const MAX_PAGES = 300;

async function pageList(rp) {
  const r = await rp.queryPosts({ post_type: 'page', post_status: 'publish', posts_per_page: MAX_PAGES, orderby: 'title', order: 'ASC' }, { content: false });
  return ((r && r.posts) || []).map((p) => [String(p.id), String(p.title || '(no title)').slice(0, 120) + ' (#' + p.id + ')']);
}

const info = (rp, label, html, description) => '<tr><th scope="row">' + rp.esc(label) + '</th><td>' + html + '<p class="description">' + rp.esc(description) + '</p></td></tr>';
const link = (rp, url) => '<a href="' + rp.esc(url) + '">' + rp.esc(url) + '</a>';

async function render(rp, s, get, over) {
  const pages = await pageList(rp);
  const stored = String(Number(await rp.getOption(TERMS)) || '');
  const v = over && typeof over.terms_page === 'string' ? over.terms_page.slice(0, 12) : stored;
  let choices = [['', 'None']].concat(pages);
  // A saved page that is a draft or gone stays listed, so saving does not drop it silently.
  if (stored && !pages.some(([id]) => id === stored)) choices = choices.concat([[stored, 'Page #' + stored + ' (not published)']]);
  const home = String((((rp.context() || {}).site || {}).url) || '/').replace(/\/?$/, '/');
  let thanks = '';
  try { thanks = await urlFinder(rp)(); } catch (e) { thanks = ''; }
  return f.heading(rp, 'Shop pages') + f.table([
    f.select(rp, 'terms_page', 'Terms and conditions', v, choices, { description: 'Customers agree to this page before they pay. None: no terms checkbox.' }),
    info(rp, 'Checkout page', link(rp, home + 'checkout/'), 'Fixed address: the page with the address checkout, holding the checkout form ([woocommerce_checkout] or [rp_shop_checkout]).'),
    info(rp, 'Thank-you page', thanks ? link(rp, thanks) : rp.esc('None: customers see the built-in order received page.'), 'The published page holding the [rp_shop_order_details] shortcode. Found by itself.'),
    info(rp, 'My account page', rp.esc('Not used yet.'), 'Comes with customer accounts and saved cards.'),
  ]);
}

async function save(rp, post) {
  const v = f.one(post, 'terms_page', 12);
  const stored = String(Number(await rp.getOption(TERMS)) || '');
  if (v !== '' && v !== stored && !(await pageList(rp)).some(([id]) => id === v)) return { type: 'error', text: 'Nothing was saved. Choose the terms page from the list.' };
  await rp.updateOption(TERMS, v === '' ? '' : String(Number(v)));
  return { type: 'success', text: 'Settings saved.' };
}

module.exports = { render, save };
