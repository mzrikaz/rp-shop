// Orders list: status views with counts, search, 20 per page, bulk status change. One posts query per page.
const orders = require('../orders.js');
const { formatPrice } = require('../settings.js');
const { toCents, field } = require('../util.js');
const { PAGE, LISTABLE, pill, date, pageUrl, name, notice } = require('./format.js');

const PER_PAGE = 20;
const LIST_META = ['_billing_first_name', '_billing_last_name', '_billing_email', '_billing_country', '_order_total', '_payment_method_title'];
const BULK = { 'wc-processing': 'Change status to processing', 'wc-on-hold': 'Change status to on hold', 'wc-completed': 'Change status to completed', 'wc-cancelled': 'Change status to cancelled', 'wc-refunded': 'Change status to refunded' };

// Query parameters, checked: status from the known list, page 1..10000, search up to 100 characters.
function params(get) {
  const g = get || {};
  const status = LISTABLE.includes(String(g.status)) ? String(g.status) : 'all';
  const paged = Math.min(10000, Math.max(1, parseInt(g.paged, 10) || 1));
  const search = field(g.s, 100);
  return { status, paged, search };
}

// byId: '#123' or up to 7 digits is first tried as an order number (longer numbers are phones).
const idOf = (search) => { const m = search.match(/^#?(\d{1,7})$/) || search.match(/^#(\d{1,10})$/); return m ? Number(m[1]) : 0; };

function queryArgs(p, byId) {
  const args = { post_type: 'shop_order', post_status: p.status === 'all' ? LISTABLE : [p.status], posts_per_page: PER_PAGE, paged: p.paged, orderby: 'date', order: 'DESC' };
  if (byId) args.post__in = [byId];
  // Name, email, phone, address: WooCommerce's billing address index holds them all (RP Shop writes it too).
  else if (p.search) args.meta_query = [{ key: '_billing_address_index', value: p.search.replace(/^#/, ''), compare: 'LIKE' }];
  return args;
}

const listQuery = (p) => [p.status !== 'all' ? 'status=' + p.status : '', p.search ? 's=' + encodeURIComponent(p.search) : ''].filter(Boolean).join('&');

function views(rp, p, counts) {
  const e = rp.esc;
  const link = (status, label) => {
    const n = counts[status] || 0;
    if (status !== 'all' && !n) return '';
    const current = p.status === status ? ' class="current" aria-current="page"' : '';
    return '<a href="' + e(pageUrl(rp, status === 'all' ? '' : 'status=' + status)) + '"' + current + '>' + e(label) + ' <span class="count">(' + n + ')</span></a>';
  };
  const items = [link('all', 'All')].concat(LISTABLE.map((s) => link(s, orders.LABEL[s]))).filter(Boolean);
  return '<ul class="subsubsub">' + items.map((a, i) => '<li>' + a + (i < items.length - 1 ? ' |' : '') + '</li>').join(' ') + '</ul>';
}

function pagination(rp, p, total, pages) {
  const e = rp.esc;
  const q = (n) => pageUrl(rp, [listQuery(p), 'paged=' + n].filter(Boolean).join('&'));
  const prev = p.paged > 1 ? '<a class="button" href="' + e(q(Math.min(p.paged - 1, Math.max(pages, 1)))) + '" aria-label="' + e('Previous page') + '">' + e('Previous') + '</a>' : '';
  const next = p.paged < pages ? '<a class="button" href="' + e(q(p.paged + 1)) + '" aria-label="' + e('Next page') + '">' + e('Next') + '</a>' : '';
  return '<nav class="tablenav-pages" aria-label="' + e('Order pages') + '"><span class="displaying-num">' + e(total + (total === 1 ? ' order' : ' orders')) + '</span> ' + prev + ' <span class="paging-input">' + e('Page ' + Math.min(p.paged, Math.max(pages, 1)) + ' of ' + Math.max(pages, 1)) + '</span> ' + next + '</nav>';
}

function row(rp, s, post) {
  const e = rp.esc;
  const m = post.meta || {};
  const id = Number(post.id);
  const who = name(m) || String(m._billing_email || '') || 'Guest';
  const country = m._billing_country ? ' <span class="description">(' + e(String(m._billing_country)) + ')</span>' : '';
  return '<tr><th scope="row" class="check-column" data-colname="Select"><label class="screen-reader-text" for="rps-o-' + id + '">' + e('Select order ' + id) + '</label><input type="checkbox" id="rps-o-' + id + '" name="ids[]" value="' + id + '"></th>'
    + '<td class="column-primary" data-colname="Order"><strong><a class="row-title" href="' + e(pageUrl(rp, 'order=' + id)) + '">#' + id + ' ' + e(who) + '</a></strong>' + country + '</td>'
    + '<td data-colname="Date">' + e(date(post.date)) + '</td>'
    + '<td data-colname="Status">' + pill(rp, String(post.status)) + '</td>'
    + '<td data-colname="Total">' + e(formatPrice(s, toCents(m._order_total, s.decimals))) + (m._payment_method_title ? '<br><span class="description">' + e(String(m._payment_method_title)) + '</span>' : '') + '</td></tr>';
}

async function render(rp, s, get, flash) {
  const e = rp.esc;
  const p = params(get);
  const counts = await orders.counts(rp);
  // Half-present WooCommerce tables: say so here (checkout refuses orders until fixed). Fresh installs: own tables.
  const st = await require('../store-tables.js').open(rp);
  const tablesNote = st.ready ? '' : '<div class="notice notice-error"><p>' + e(require('../store-tables.js').brokenText(st) + ' ' + orders.NO_TABLES_TEXT) + '</p></div>';
  const opts = { metaKeys: LIST_META, content: false };
  const byId = idOf(p.search);
  let r = await rp.queryPosts(queryArgs(p, byId), opts);
  // No order with that number: search it as text (part of a phone number, postcode).
  if (byId && !(Number(r && r.found_posts) > 0)) r = await rp.queryPosts(queryArgs(p, 0), opts);
  const posts = (r && r.posts) || [];
  const total = Number(r && r.found_posts) || 0;
  const pages = Number(r && r.max_num_pages) || Math.ceil(total / PER_PAGE);

  const search = '<form method="get" action="' + e(rp.adminUrl('page')) + '" class="search-box" role="search"><input type="hidden" name="page" value="' + PAGE + '">'
    + (p.status !== 'all' ? '<input type="hidden" name="status" value="' + e(p.status) + '">' : '')
    + '<label class="screen-reader-text" for="rps-order-search">' + e('Search orders') + '</label><input type="search" id="rps-order-search" name="s" value="' + e(p.search) + '" placeholder="' + e('Order number, name, email or phone') + '"> <button type="submit" class="button">' + e('Search orders') + '</button></form>';

  const empty = total > 0
    ? '<div class="rp-empty"><h2>' + e('No orders on this page') + '</h2><p><a class="button" href="' + e(pageUrl(rp, listQuery(p))) + '">' + e('Go to the first page') + '</a></p></div>'
    : '<div class="rp-empty"><h2>' + e(p.search ? 'No orders match your search' : 'No orders here yet') + '</h2><p>' + e(p.search ? 'Try an order number, a last name, an email address or a phone number.' : 'Orders appear here when customers check out.') + '</p></div>';

  const bulk = '<div class="tablenav top"><div class="alignleft actions bulkactions"><label class="screen-reader-text" for="rps-bulk">' + e('Bulk action') + '</label><select id="rps-bulk" name="bulk_status"><option value="">' + e('Bulk actions') + '</option>'
    + Object.entries(BULK).map(([v, l]) => '<option value="' + v + '">' + e(l) + '</option>').join('') + '</select> <button type="submit" class="button">' + e('Apply') + '</button></div>' + pagination(rp, p, total, pages) + '</div>';

  const table = '<table class="wp-list-table widefat striped"><thead><tr><td class="check-column" data-colname="Select"><span class="screen-reader-text">' + e('Select') + '</span></td><th scope="col" class="column-primary">' + e('Order') + '</th><th scope="col">' + e('Date') + '</th><th scope="col">' + e('Status') + '</th><th scope="col">' + e('Total') + '</th></tr></thead><tbody>'
    + posts.map((post) => row(rp, s, post)).join('') + '</tbody></table>';

  const list = posts.length
    ? '<form method="post" action="' + e(pageUrl(rp, [listQuery(p), p.paged > 1 ? 'paged=' + p.paged : ''].filter(Boolean).join('&'))) + '"><input type="hidden" name="rps_action" value="bulk">' + bulk + table + '<div class="tablenav bottom">' + pagination(rp, p, total, pages) + '</div></form>'
    : empty;

  return '<div class="wrap"><h1 class="wp-heading-inline">' + e('Orders') + '</h1><hr class="wp-header-end">' + tablesNote + notice(rp, flash) + views(rp, p, counts) + search + list + '</div>';
}

module.exports = { render, BULK };
