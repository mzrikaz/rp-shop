// Dashboard widget "Shop sales": sales today and in the last 7 days, and orders waiting for payment (Shop › Reports has
// the detail). Read only: reports.summary() over the order stats table. Shown only to users with
// view_woocommerce_reports (the Reports capability). The figures are shop-wide (the same for everyone allowed to
// see them), cached 5 minutes and cleared by forget() on order create, status change and refund (AGENTS.md › Caches).
const reports = require('./reports.js');
const orders = require('./orders.js');
const settings = require('./settings.js');
const store = require('./store-tables.js');
const { logOnce } = require('./util.js');

const CAP = 'view_woocommerce_reports';
const CACHE = { key: 'dashboard-sales', group: 'rp-shop', ttl: 300 };
// Orders that may still be paid (failed and cancelled ones won't be).
const WAITING = ['wc-pending', 'wc-on-hold', 'wc-phauthorized'];

// 'YYYY-MM-DD' minus n days (date arithmetic only, no time zone involved).
function daysBack(d, n) {
  const x = new Date(d + 'T00:00:00Z');
  x.setUTCDate(x.getUTCDate() - n);
  return x.toISOString().slice(0, 10);
}

// Called where the figures change (orders.create, orders.setStatus, refunds.record). Never throws.
async function forget(rp) {
  try { await rp.cache.delete(CACHE.key, CACHE.group); } catch (e) { /* the TTL ends it */ }
}

async function figures(rp, s) {
  const today = (await orders.siteTimes(rp)).local.slice(0, 10);
  try {
    const hit = await rp.cache.get(CACHE.key, CACHE.group);
    // A copy from yesterday, or made with other store decimals, is not used.
    if (hit && typeof hit === 'object' && hit.today && hit.week && hit.day === today && hit.decimals === s.decimals) return hit;
  } catch (e) { /* read the stats table */ }
  // Order tables missing or half there: say so (never zeros that look like no sales), and cache nothing.
  const st = await store.open(rp);
  if (!st.ready) throw new Error('order tables not ready');
  // One scan for the 7 days; today is that range's last period.
  const w = await reports.summary(rp, s, { from: daysBack(today, 6), to: today }, 'day', { coupons: false });
  const t = (w.periods || []).find((p) => p.key === today) || { orders: 0, gross: 0, refunds: 0 };
  const out = {
    day: today,
    decimals: s.decimals,
    today: { orders: t.orders, net: t.gross - t.refunds },
    week: { orders: w.orders, net: w.net, average: w.average },
    waiting: WAITING.reduce((n, k) => n + (Number((w.unpaid || {})[k]) || 0), 0),
    truncated: !!w.truncated,
  };
  try { await rp.cache.set(CACHE.key, out, { group: CACHE.group, ttl: CACHE.ttl }); } catch (e) { /* read again next time */ }
  return out;
}

async function html(rp) {
  // The core checks the capability before calling; checked again (the callback must never show figures otherwise).
  if (!(await rp.currentUserCan(CAP))) return '';
  const e = rp.esc;
  let s;
  let f;
  try {
    s = await settings.load(rp);
    f = await figures(rp, s);
  } catch (err) {
    await logOnce(rp, 'dashboard-sales', 'dashboard sales widget: ' + String((err && err.message) || err).slice(0, 200), 'warning');
    return '<p>' + e('Sales figures are not available right now. See Shop › Reports.') + '</p>';
  }
  const money = (c) => settings.formatPrice(s, c);
  const count = (n) => n + (n === 1 ? ' order' : ' orders');
  // All orders in Processing (any date): the same number as the menu bubble (admin-badge.js); null = not readable.
  // Order staff only (the Orders capability): Reports-only users see the sales cards, not the Orders card or button.
  const badge = require('./admin-badge.js');
  const staff = await rp.currentUserCan(badge.CAP);
  const todo = staff ? await badge.toProcess(rp) : undefined;
  // Icons are decoration (aria-hidden, muted); the words carry the meaning. Colour only where it means something:
  // a pill on the waiting count (ochre = needs a look, green = none waiting), always with words.
  const card = (icon, label, value, sub, pill) => '<li class="rps-dash-card"><span class="rps-dash-label">' + ICONS[icon] + e(label) + '</span>' +
    '<span class="rps-dash-value">' + e(value) + '</span>' +
    (pill ? '<span><span class="rp-pill rp-pill-' + pill[0] + '">' + e(pill[1]) + '</span></span>' : '') +
    '<span class="rps-dash-sub">' + e(sub) + '</span></li>';
  return '<ul class="rps-dash-cards" role="list" aria-label="' + e('Shop sales') + '">' +
    (!staff ? '' : todo === null
      ? card('todo', 'To process', 'Not available', 'Open Orders to see them')
      : card('todo', 'To process', count(todo), 'Paid, waiting for you to ship', todo ? ['warning', 'Needs attention'] : ['success', 'All done'])) +
    card('today', 'Today', money(f.today.net), count(f.today.orders)) +
    card('week', 'Last 7 days', money(f.week.net), count(f.week.orders) + (f.week.orders ? ', average ' + money(f.week.average) : '')) +
    card('waiting', 'Waiting for payment', count(f.waiting), 'Placed in the last 7 days: pending, on hold or authorized', f.waiting ? ['warning', 'Check these orders'] : ['success', 'None waiting']) +
    '</ul>' +
    (f.truncated ? '<p class="description">' + e('This store has many orders: totals may be cut. Shop › Reports shows the full figures.') + '</p>' : '') +
    '<p class="description">' + e('Sales after refunds.') + '</p>' +
    '<p class="rps-dash-actions"><a class="button" href="' + e(rp.adminUrl('page?page=rp-shop-reports')) + '">' + e('Reports') + '</a>' +
    (staff ? '<a class="button" href="' + e(rp.adminUrl('page?page=rp-shop-orders')) + '">' + e('Orders') + '</a>' : '') + '</p>';
}

// Lucide icons (ISC licence, as RP Shop's icon.svg): package, calendar, trending-up, clock. Fixed markup, no data in it.
const svg = (body) => '<span class="rps-dash-icon" aria-hidden="true"><svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" focusable="false">' + body + '</svg></span>';
const ICONS = {
  todo: svg('<path d="M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73z"/><path d="M12 22V12"/><path d="m3.3 7 7.703 4.734a2 2 0 0 0 1.994 0L20.7 7"/><path d="m7.5 4.27 9 5.15"/>'),
  today: svg('<path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/>'),
  week: svg('<polyline points="22 7 13.5 15.5 8.5 10.5 2 17"/><polyline points="16 7 22 7 22 13"/>'),
  waiting: svg('<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>'),
};

function register(rp) {
  // The box's stylesheet, on the dashboard only.
  rp.addAction('admin_enqueue_scripts', () => {
    if (/^\/rp-admin\/?(index\.php)?$/.test(String((rp.request() || {}).path || ''))) rp.enqueueStyle('rp-shop-admin-dashboard', 'assets/admin-dashboard.css', { where: 'admin' });
  });
  rp.addDashboardWidget('rp-shop-sales', 'Shop sales', () => html(rp), { capability: CAP, context: 'normal', priority: 'high' });
}

module.exports = { register, forget, daysBack };
