// Shop › Customers (submenu of rp-shop-orders): people who ordered, grouped by billing email, read-only. Search,
// sort, 25 per page; CSV of all customers for manage_woocommerce only (made on request, not on every view).
const settings = require('../settings.js');
const customers = require('../customers.js');
const { field } = require('../util.js');
const { notice, pageUrl } = require('./format.js');

const PAGE = 'rp-shop-customers';
const CAP = 'edit_shop_orders';
const EXPORT_CAP = 'manage_woocommerce';
const PER_PAGE = 25;
const SORTS = { last: 'Last order', spent: 'Total spent', orders: 'Paid orders', name: 'Name' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const BOM = String.fromCharCode(0xfeff);
const errText = (e) => String((e && e.message) || e).slice(0, 300);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

const url = (rp, query = '') => rp.adminUrl('page?page=' + PAGE + (query ? '&' + query : ''));
const day = (v) => {
  const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? Number(m[3]) + ' ' + MONTHS[Number(m[2]) - 1] + ' ' + m[1] : '';
};

function params(get) {
  const g = get || {};
  return {
    sort: own(SORTS, String(g.sort)) ? String(g.sort) : 'last',
    search: field(g.s, 100),
    paged: Math.min(10000, Math.max(1, parseInt(g.paged, 10) || 1)),
  };
}
const listQuery = (p) => [p.sort !== 'last' ? 'sort=' + p.sort : '', p.search ? 's=' + encodeURIComponent(p.search) : ''].filter(Boolean).join('&');

function filterSort(list, p) {
  const q = p.search.toLowerCase();
  // Phones are typed in many formats: 4+ digits also match the phone's digits only.
  const digits = q.replace(/\D/g, '');
  const hit = (c) => [c.name, c.email, c.phone, c.city].some((v) => String(v).toLowerCase().includes(q))
    || (digits.length >= 4 && c.phone.replace(/\D/g, '').includes(digits));
  const out = q ? list.filter(hit) : list.slice();
  const byLast = (a, b) => (a.last < b.last ? 1 : a.last > b.last ? -1 : 0);
  const by = {
    last: byLast,
    spent: (a, b) => b.spent - a.spent || byLast(a, b),
    orders: (a, b) => b.paid - a.paid || b.spent - a.spent || byLast(a, b),
    name: (a, b) => (a.name || a.email).localeCompare(b.name || b.email) || a.email.localeCompare(b.email),
  }[p.sort];
  return out.sort(by);
}

// A cell starting with = + - @ (or tab / CR) gets a ' so spreadsheets never run it; numbers stay numbers.
function csvCell(v) {
  let s = String(v);
  if (typeof v !== 'number' && !/^-?\d+(\.\d+)?$/.test(s) && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",;\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function csv(s, list) {
  const money = (c) => (c / Math.pow(10, s.decimals)).toFixed(s.decimals);
  const rows = [['Name', 'Email', 'Phone', 'City', 'Country', 'Account', 'Paid orders', 'All orders', 'Total spent', 'First order', 'Last order']];
  for (const c of list) rows.push([c.name, c.email, c.phone, c.city, c.country, c.account ? 'yes' : 'no', c.paid, c.orders, money(c.spent), c.first.slice(0, 10), c.last.slice(0, 10)]);
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

function pagination(rp, p, total, pages) {
  const e = rp.esc;
  const q = (n) => url(rp, [listQuery(p), 'paged=' + n].filter(Boolean).join('&'));
  const prev = p.paged > 1 ? '<a class="button" href="' + e(q(Math.min(p.paged - 1, Math.max(pages, 1)))) + '" aria-label="' + e('Previous page') + '">' + e('Previous') + '</a>' : '';
  const next = p.paged < pages ? '<a class="button" href="' + e(q(p.paged + 1)) + '" aria-label="' + e('Next page') + '">' + e('Next') + '</a>' : '';
  return '<nav class="tablenav-pages" aria-label="' + e('Customer pages') + '"><span class="displaying-num">' + e(total + (total === 1 ? ' customer' : ' customers')) + '</span> ' + prev + ' <span class="paging-input">' + e('Page ' + Math.min(p.paged, Math.max(pages, 1)) + ' of ' + Math.max(pages, 1)) + '</span> ' + next + '</nav>';
}

function row(rp, s, c) {
  const e = rp.esc;
  const who = c.name || c.email || 'No name';
  const ordersLink = c.email && c.email.length <= 100 ? pageUrl(rp, 's=' + encodeURIComponent(c.email)) : '';
  return '<tr><td class="column-primary" data-colname="Customer"><strong>' + (ordersLink ? '<a class="row-title" href="' + e(ordersLink) + '">' + e(who) + '</a>' : e(who)) + '</strong>'
    + (c.email && c.name ? '<br><span class="rps-customer-email">' + e(c.email) + '</span>' : '')
    + (c.phone ? '<br><span class="description">' + e(c.phone) + '</span>' : '') + '</td>'
    + '<td data-colname="Location">' + e([c.city, c.country].filter(Boolean).join(', ')) + '</td>'
    + '<td data-colname="Paid orders">' + e(String(c.paid)) + (c.orders > c.paid ? ' <span class="description">' + e('of ' + c.orders) + '</span>' : '') + '</td>'
    + '<td data-colname="Total spent">' + e(settings.formatPrice(s, c.spent)) + '</td>'
    + '<td data-colname="Last order">' + e(day(c.last)) + '</td>'
    + '<td data-colname="Account">' + (c.account ? '<span class="rp-pill rp-pill-success">' + e('Account') + '</span>' : '<span class="rp-pill">' + e('Guest') + '</span>') + '</td></tr>';
}

async function render(rp, get) {
  const e = rp.esc;
  const s = await settings.load(rp);
  const p = params(get);
  const canExport = await rp.currentUserCan(EXPORT_CAP);
  const exporting = get && get.export === 'csv';
  // Refused before any order is read.
  if (exporting && !canExport) return '<div class="wrap"><h1>' + e('Customers') + '</h1>' + notice(rp, { type: 'error', text: 'You are not allowed to export customers.' }) + '</div>';
  const { list, truncated } = await customers.all(rp, s);
  const head = '<div class="wrap rps-customers"><h1 class="wp-heading-inline">' + e('Customers') + '</h1>'
    + (canExport && list.length && !exporting ? ' <a class="page-title-action" href="' + e(url(rp, 'export=csv')) + '">' + e('Export CSV') + '</a>' : '')
    + '<hr class="wp-header-end">'
    // A standing fact, not news: no alert role (it would be announced on every load).
    + (truncated ? '<div class="notice notice-warning"><p>' + e('Only the newest ' + customers.MAX_ORDERS + ' orders are read, so older customers and totals are missing.') + '</p></div>' : '');

  // The CSV holds every customer's contact details: built only when asked, for manage_woocommerce.
  if (exporting) {
    const sorted = filterSort(list, { sort: 'last', search: '' });
    return head + '<p>' + e(sorted.length + ' customers. The file holds names, emails and phone numbers: keep it private and delete it when you are done.') + '</p>'
      + '<p><a class="button button-primary" download="customers.csv" href="' + e('data:text/csv;charset=utf-8,' + encodeURIComponent(BOM + csv(s, sorted))) + '">' + e('Download CSV') + '</a> '
      + '<a class="button" href="' + e(url(rp)) + '">' + e('Back to customers') + '</a></p></div>';
  }

  if (!list.length) {
    return head + '<div class="rp-empty"><h2>' + e('No customers yet') + '</h2><p>' + e('People appear here after they place an order.') + '</p></div></div>';
  }
  const found = filterSort(list, p);
  const total = found.length;
  const pages = Math.ceil(total / PER_PAGE);
  const shown = found.slice((p.paged - 1) * PER_PAGE, p.paged * PER_PAGE);

  const sortOpts = Object.entries(SORTS).map(([v, l]) => '<option value="' + e(v) + '"' + (v === p.sort ? ' selected' : '') + '>' + e(l) + '</option>').join('');
  const tools = '<form method="get" action="' + e(rp.adminUrl('page')) + '" class="rps-customer-tools" role="search"><input type="hidden" name="page" value="' + e(PAGE) + '">'
    + '<p><label for="rps-customer-search">' + e('Search') + '</label> <input type="search" id="rps-customer-search" name="s" value="' + e(p.search) + '" placeholder="' + e('Name, email, phone or city') + '"></p>'
    + '<p><label for="rps-customer-sort">' + e('Sort by') + '</label> <select id="rps-customer-sort" name="sort">' + sortOpts + '</select></p>'
    + '<p><button type="submit" class="button">' + e('Show') + '</button></p></form>';

  if (!shown.length) {
    return head + tools + '<div class="rp-empty"><h2>' + e(total ? 'No customers on this page' : 'No customers match your search') + '</h2>'
      + (total ? '<p><a class="button" href="' + e(url(rp, listQuery(p))) + '">' + e('Go to the first page') + '</a></p>' : '<p>' + e('Try part of a name, an email address or a phone number.') + '</p>') + '</div></div>';
  }
  const caption = 'Customers, sorted by ' + SORTS[p.sort].toLowerCase() + (p.search ? ', matching "' + p.search + '"' : '');
  const table = '<table class="wp-list-table widefat striped"><caption class="screen-reader-text">' + e(caption) + '</caption><thead><tr><th scope="col" class="column-primary">' + e('Customer') + '</th><th scope="col">' + e('Location') + '</th><th scope="col">' + e('Paid orders') + '</th><th scope="col">' + e('Total spent') + '</th><th scope="col">' + e('Last order') + '</th><th scope="col">' + e('Account') + '</th></tr></thead><tbody>'
    + shown.map((c) => row(rp, s, c)).join('') + '</tbody></table>';
  return head + tools
    + '<div class="tablenav top">' + pagination(rp, p, total, pages) + '</div>' + table + '<div class="tablenav bottom">' + pagination(rp, p, total, pages) + '</div>'
    + '<p class="description">' + e('Total spent counts processing and completed orders, before partial refunds. Details come from the newest paid order. The name links to that customer\'s orders.') + '</p></div>';
}

function register(rp, parent) {
  rp.addAction('admin_enqueue_scripts', () => {
    const get = (rp.request() || {}).get || {};
    if (get.page === PAGE) rp.enqueueStyle('rp-shop-admin-customers', 'assets/admin-customers.css');
  });
  rp.addSubmenuPage(parent, PAGE, 'Customers', async (req) => {
    try {
      return await render(rp, (req && req.get) || {});
    } catch (e) {
      await rp.log('customers screen: ' + errText(e), 'error');
      return '<div class="wrap"><h1>' + rp.esc('Customers') + '</h1><div class="notice notice-error"><p>' + rp.esc('The customers could not be loaded. See Tools › Logs.') + '</p></div></div>';
    }
  }, { capability: CAP });
}

module.exports = { register, csvCell, params, PAGE };
