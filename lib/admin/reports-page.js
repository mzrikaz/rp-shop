// Shop › Reports (submenu of rp-shop-orders): sales totals for a date range, per day or month, payment methods,
// coupons and unpaid counts, with a CSV download. Read-only (GET only); capability view_woocommerce_reports.
const settings = require('../settings.js');
const reports = require('../reports.js');
const orders = require('../orders.js');
const gateways = require('../gateways.js');
const { notice } = require('./format.js');

const PAGE = 'rp-shop-reports';
const CAP = 'view_woocommerce_reports';
const RANGES = { '7d': 'Last 7 days', '30d': 'Last 30 days', month: 'This month', 'last-month': 'Last month', year: 'This year', all: 'All time', custom: 'Custom' };
const KNOWN_METHODS = { cod: 'Cash on delivery', bacs: 'Direct bank transfer', cheque: 'Check payments', other: 'Other' };
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_MONTHS = 600;
// Byte order mark so spreadsheet apps read the CSV as UTF-8.
const BOM = String.fromCharCode(0xfeff);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const errText = (e) => String((e && e.message) || e).slice(0, 300);

const url = (rp, query = '') => rp.adminUrl('page?page=' + PAGE + (query ? '&' + query : ''));
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
// Real calendar date only: '2026-13-45' (Invalid Date) and '2026-02-30' (rolls over) are refused.
const realDate = (d) => {
  // Years 1970..9998 only: past 9999 dates print as '+010000-...' and string compares break (endless day loop).
  if (!DATE_RE.test(d) || Number(d.slice(0, 4)) < 1970 || Number(d.slice(0, 4)) > 9998) return false;
  const ms = Date.parse(d + 'T00:00:00Z');
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === d;
};
const addDays = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
const daysBetween = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
const monthIndex = (d) => Number(d.slice(0, 4)) * 12 + Number(d.slice(5, 7)) - 1;
const MONTH_KEY = /^(19[7-9]\d|[2-9]\d{3})-(0[1-9]|1[0-2])$/;
const label = (key) => {
  const m = key.split('-').map(Number);
  return m.length === 3 ? m[2] + ' ' + MONTHS[m[1] - 1] + ' ' + m[0] : MONTHS[m[1] - 1] + ' ' + m[0];
};

// get -> {range, from, to (inclusive, '' = open), by, error}. today: site-local 'YYYY-MM-DD'.
function readRange(get, today) {
  let range = own(RANGES, String(get.range)) ? String(get.range) : '30d';
  const y = today.slice(0, 4);
  const mo = today.slice(0, 7);
  let from = '';
  let to = today;
  let error = '';
  if (range === '7d') from = addDays(today, -6);
  else if (range === '30d') from = addDays(today, -29);
  else if (range === 'month') from = mo + '-01';
  else if (range === 'last-month') { to = addDays(mo + '-01', -1); from = to.slice(0, 7) + '-01'; }
  else if (range === 'year') from = y + '-01-01';
  else if (range === 'all') to = '';
  else {
    const f = String(get.from || '');
    const t = String(get.to || '');
    if (!realDate(f) || !realDate(t)) error = 'Choose a start and an end date.';
    else if (f > t) error = 'The start date is after the end date.';
    else if (monthIndex(t) - monthIndex(f) + 1 > MAX_MONTHS) error = 'Choose a range of 50 years or less.';
    if (error) { range = '30d'; from = addDays(today, -29); } else { from = f; to = t; }
  }
  const by = !from || !to || daysBetween(from, to) > 62 ? 'month' : 'day';
  return { range, from, to, by, error };
}

// Every day or month of the range, zeros where nothing sold (the table and chart have no gaps).
function fillPeriods(t, r) {
  const have = new Map(t.periods.map((p) => [p.key, p]));
  const keys = [];
  if (r.by === 'day') {
    // Day view is at most 63 days (readRange); the count is a backstop.
    for (let d = r.from, i = 0; d <= r.to && i < 63; d = addDays(d, 1), i++) keys.push(d);
  } else {
    // All time starts at the first real month (a blank or zero date can't make 600 empty rows).
    const firstSold = t.periods.find((p) => MONTH_KEY.test(p.key));
    const first = r.from ? r.from.slice(0, 7) : (firstSold ? firstSold.key : '');
    const last = r.to ? r.to.slice(0, 7) : (first ? r.today.slice(0, 7) : '');
    if (first && last) {
      let [yy, mm] = first.split('-').map(Number);
      for (let i = 0; i < MAX_MONTHS; i++) {
        const k = String(yy).padStart(4, '0') + '-' + String(mm).padStart(2, '0');
        if (k > last) break;
        keys.push(k);
        mm += 1;
        if (mm > 12) { mm = 1; yy += 1; }
      }
      if (keys.length >= MAX_MONTHS && keys[keys.length - 1] < last) r.cut = true;
    }
  }
  return keys.map((k) => have.get(k) || { key: k, orders: 0, gross: 0, refunds: 0 });
}

async function methodNames(rp) {
  const out = Object.assign(Object.create(null), KNOWN_METHODS);
  try {
    for (const g of await gateways.available(rp)) if (g && g.id && g.title) out[g.id] = String(g.title).slice(0, 100);
  } catch (e) { /* ids are shown instead */ }
  return out;
}

// CSV text: a cell starting with = + - @ (or tab / CR) is prefixed with ' so spreadsheets never run it.
function csvCell(v) {
  let s = String(v);
  if (typeof v !== 'number' && !/^-?\d+(\.\d+)?$/.test(s) && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",;\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function csv(s, t, periods, names) {
  const money = (c) => (c / Math.pow(10, s.decimals)).toFixed(s.decimals);
  const rows = [['Period', 'Orders', 'Gross sales', 'Refunds', 'Net sales']];
  for (const p of periods) rows.push([p.key, p.orders, money(p.gross), money(p.refunds), money(p.gross - p.refunds)]);
  rows.push([]);
  rows.push(['Total', t.orders, money(t.gross), money(t.refunds), money(t.net)]);
  rows.push([]);
  rows.push(['Payment method', 'Orders', 'Gross sales']);
  for (const [id, m] of Object.entries(t.methods)) rows.push([names[id] || id, m.orders, money(m.gross)]);
  rows.push([]);
  rows.push(['Coupon', 'Uses', 'Discount']);
  for (const c of t.coupons) rows.push([c.code, c.uses, money(c.discount)]);
  return rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

function rangeForm(rp, r, get) {
  const e = rp.esc;
  const opts = Object.entries(RANGES).map(([v, l]) => '<option value="' + e(v) + '"' + (v === r.range ? ' selected' : '') + '>' + e(l) + '</option>').join('');
  const custom = r.range === 'custom';
  const f = custom ? r.from : (realDate(String(get.from || '')) ? String(get.from) : '');
  const t = custom ? r.to : (realDate(String(get.to || '')) ? String(get.to) : '');
  return '<form method="get" class="rps-report-range" action="' + e(rp.adminUrl('page')) + '">'
    + '<input type="hidden" name="page" value="' + e(PAGE) + '">'
    + '<p><label for="rps-range">' + e('Date range') + '</label> <select id="rps-range" name="range">' + opts + '</select></p>'
    + '<p><label for="rps-from">' + e('From') + '</label> <input type="date" id="rps-from" name="from" value="' + e(f) + '" aria-describedby="rps-range-help"></p>'
    + '<p><label for="rps-to">' + e('To') + '</label> <input type="date" id="rps-to" name="to" value="' + e(t) + '" aria-describedby="rps-range-help"></p>'
    + '<p><button type="submit" class="button">' + e('Show') + '</button></p>'
    + '<p class="description" id="rps-range-help">' + e('From and To are used when the date range is Custom.') + '</p></form>';
}

function cards(rp, s, t) {
  const e = rp.esc;
  const money = (c) => settings.formatPrice(s, c);
  const items = [
    ['Net sales', money(t.net), 'Gross sales minus refunds'],
    ['Gross sales', money(t.gross), 'Paid orders, with shipping and tax'],
    ['Refunds', money(t.refunds), 'By the date of the refund'],
    ['Orders', String(t.orders), 'Processing, completed or refunded'],
    ['Average order', money(t.average), 'Gross sales per order'],
    ['Items sold', String(t.items), 'Before refunds'],
    ['Shipping', money(t.shipping), 'Included in gross sales'],
  ];
  return '<ul class="rps-report-cards">' + items.map(([l, v, h]) => '<li class="rps-report-card"><span class="rps-report-label">' + e(l) + '</span><strong class="rps-report-value">' + e(v) + '</strong>'
    + (h ? '<span class="description">' + e(h) + '</span>' : '') + '</li>').join('') + '</ul>';
}

function periodTable(rp, s, periods, by) {
  const e = rp.esc;
  const money = (c) => settings.formatPrice(s, c);
  const max = Math.max(1, ...periods.map((p) => p.gross));
  const body = periods.map((p) => {
    // Width in 5% steps by class (no inline styles under the admin CSP).
    const w = Math.round((p.gross / max) * 20);
    return '<tr><td class="column-primary" data-colname="' + e(by === 'day' ? 'Day' : 'Month') + '">' + e(label(p.key)) + '</td>'
      + '<td data-colname="Orders">' + e(String(p.orders)) + '</td>'
      + '<td data-colname="Gross sales"><span class="rps-bar-cell"><span class="rps-bar rps-w' + w + '" aria-hidden="true"></span><span>' + e(money(p.gross)) + '</span></span></td>'
      + '<td data-colname="Refunds">' + e(money(p.refunds)) + '</td>'
      + '<td data-colname="Net sales">' + e(money(p.gross - p.refunds)) + '</td></tr>';
  }).join('');
  return '<h2>' + e(by === 'day' ? 'Sales by day' : 'Sales by month') + '</h2>'
    + '<table class="wp-list-table widefat striped rps-report-table"><thead><tr><th scope="col" class="column-primary">' + e(by === 'day' ? 'Day' : 'Month') + '</th><th scope="col">' + e('Orders') + '</th><th scope="col">' + e('Gross sales') + '</th><th scope="col">' + e('Refunds') + '</th><th scope="col">' + e('Net sales') + '</th></tr></thead><tbody>' + body + '</tbody></table>';
}

function breakdowns(rp, s, t, names) {
  const e = rp.esc;
  const money = (c) => settings.formatPrice(s, c);
  const methods = Object.entries(t.methods).sort((a, b) => b[1].gross - a[1].gross);
  const mt = methods.length
    ? '<table class="wp-list-table widefat striped"><thead><tr><th scope="col" class="column-primary">' + e('Payment method') + '</th><th scope="col">' + e('Orders') + '</th><th scope="col">' + e('Gross sales') + '</th></tr></thead><tbody>'
      + methods.map(([id, m]) => '<tr><td class="column-primary" data-colname="Payment method">' + e(names[id] || id) + '</td><td data-colname="Orders">' + e(String(m.orders)) + '</td><td data-colname="Gross sales">' + e(money(m.gross)) + '</td></tr>').join('') + '</tbody></table>'
    : '<p>' + e('No paid orders in this range.') + '</p>';
  const ct = t.coupons.length
    ? '<table class="wp-list-table widefat striped"><thead><tr><th scope="col" class="column-primary">' + e('Coupon') + '</th><th scope="col">' + e('Uses') + '</th><th scope="col">' + e('Discount') + '</th></tr></thead><tbody>'
      + t.coupons.map((c) => '<tr><td class="column-primary" data-colname="Coupon"><code>' + e(c.code) + '</code></td><td data-colname="Uses">' + e(String(c.uses)) + '</td><td data-colname="Discount">' + e(money(c.discount)) + '</td></tr>').join('') + '</tbody></table>'
    : '<p>' + e('No coupons were used on paid orders in this range.') + '</p>';
  const unpaid = Object.entries(reports.UNPAID).filter(([st]) => t.unpaid[st]);
  const ut = unpaid.length
    ? '<ul class="rps-report-unpaid">' + unpaid.map(([st, l]) => '<li><a href="' + e(rp.adminUrl('page?page=rp-shop-orders&status=' + encodeURIComponent(st))) + '">' + e(l) + '</a>: ' + e(String(t.unpaid[st])) + '</li>').join('') + '</ul>'
      + '<p class="description">' + e('Not counted in the sales figures. The links open all orders with that status.') + '</p>'
    : '<p>' + e('None in this range.') + '</p>';
  return '<div class="rps-report-grid">'
    + '<section><h2>' + e('Payment methods') + '</h2>' + mt + '</section>'
    + '<section><h2>' + e('Coupons') + '</h2>' + ct + '</section>'
    + '<section><h2>' + e('Orders not paid') + '</h2>' + ut + '</section></div>';
}

async function render(rp, get) {
  const e = rp.esc;
  const s = await settings.load(rp);
  const today = String((await orders.siteTimes(rp)).local).slice(0, 10);
  const r = readRange(get, today);
  r.today = today;
  const t = await reports.summary(rp, s, { from: r.from, to: r.to }, r.by);
  const periods = fillPeriods(t, r);
  const names = await methodNames(rp);
  const shown = r.from ? label(r.from) + ' to ' + label(r.to || today) : 'All time' + (r.to ? '' : ', to ' + label(today));
  let html = '<div class="wrap rps-reports"><h1 class="wp-heading-inline">' + e('Reports') + '</h1><hr class="wp-header-end">'
    + (r.error ? notice(rp, { type: 'error', text: r.error + ' Showing the last 30 days.' }) : '')
    + (t.truncated ? notice(rp, { type: 'warning', text: 'This range has too many orders to count at once (over ' + reports.MAX_ROWS + ' records), so the figures are incomplete. Choose a shorter range.' }) : '')
    + (r.cut ? notice(rp, { type: 'warning', text: 'The table shows the first ' + MAX_MONTHS + ' months only. The totals cover the whole range.' }) : '')
    + rangeForm(rp, r, get)
    + '<p class="rps-report-shown">' + e(shown) + '. ' + e('Dates are in the site\'s time zone.') + '</p>';
  if (!t.orders && !t.refunds) {
    html += '<div class="rp-empty"><h2>' + e('No sales in this range') + '</h2><p>' + e('Paid orders and refunds appear here. Try a longer range.') + '</p>'
      + (r.range === 'all' ? '' : '<a class="button" href="' + e(url(rp, 'range=all')) + '">' + e('Show all time') + '</a>') + '</div>';
    if (Object.keys(t.unpaid).length) html += breakdowns(rp, s, t, names);
    return html + '</div>';
  }
  const file = 'sales-' + (r.from || 'all') + '-to-' + (r.to || today) + '.csv';
  html += cards(rp, s, t)
    + '<p><a class="button" download="' + e(file) + '" href="' + e('data:text/csv;charset=utf-8,' + encodeURIComponent(BOM + csv(s, t, periods, names))) + '">' + e('Download CSV') + '</a></p>'
    + periodTable(rp, s, periods, r.by)
    + breakdowns(rp, s, t, names);
  return html + '</div>';
}

const CAPS_V = 'woocommerce_rpshop_caps_v';

function register(rp, parent) {
  // Updates don't run activation: give shop_manager the new report capability (only that one) until it worked;
  // then the option stops it.
  rp.addAction('admin_init', async () => {
    try {
      // woocommerce_ name: the core never stored rp_shop_caps_v (0.21.3), so this ran on every admin page.
      const v = String((await rp.getOption(CAPS_V)) || '');
      if (v === '2') return;
      // After a failure: wait an hour ('r' + time of the next try) so a broken role doesn't cost every admin page.
      if (v.startsWith('r') && Date.now() < Number(v.slice(1))) return;
      const ok = await require('../caps.js').ensure(rp, [CAP]);
      await rp.updateOption(CAPS_V, ok ? '2' : 'r' + (Date.now() + 3600000));
    } catch (e) {
      // A thrown error waits an hour too (no log line on every admin page).
      try { await rp.updateOption(CAPS_V, 'r' + (Date.now() + 3600000)); } catch (e2) { /* logged below */ }
      await rp.log('shop manager capabilities: ' + errText(e), 'warning');
    }
  });
  rp.addAction('admin_enqueue_scripts', () => {
    const get = (rp.request() || {}).get || {};
    if (get.page === PAGE) rp.enqueueStyle('rp-shop-admin-reports', 'assets/admin-reports.css');
  });
  rp.addSubmenuPage(parent, PAGE, 'Reports', async (req) => {
    try {
      return await render(rp, (req && req.get) || {});
    } catch (e) {
      await rp.log('reports screen: ' + errText(e), 'error');
      return '<div class="wrap"><h1>' + rp.esc('Reports') + '</h1><div class="notice notice-error"><p>' + rp.esc('The report could not be loaded. See Tools › Logs.') + '</p></div></div>';
    }
  }, { capability: CAP });
}

module.exports = { register, readRange, csvCell, PAGE };
