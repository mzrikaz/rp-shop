// Small display helpers for the order screens (admin design system classes only).
const { LABEL, STATUS_NAMES } = require('../orders.js');

const PAGE = 'rp-shop-orders';
// Statuses staff can set (checkout drafts are internal).
// Payment authorized is set by the gateway only (capture moves it on).
const SETTABLE = STATUS_NAMES.filter((s) => s !== 'wc-checkout-draft' && s !== 'wc-phauthorized');
// Statuses the orders list shows and filters by (staff must find authorized orders to capture them).
const LISTABLE = STATUS_NAMES.filter((s) => s !== 'wc-checkout-draft');
const PILL = { 'wc-completed': 'rp-pill-success', 'wc-processing': 'rp-pill-info', 'wc-phauthorized': 'rp-pill-warning', 'wc-pending': 'rp-pill-warning', 'wc-on-hold': 'rp-pill-warning', 'wc-failed': 'rp-pill-error' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const pill = (rp, status) => '<span class="rp-pill ' + (PILL[status] || '') + '">' + rp.esc(LABEL[status] || status.replace(/^wc-/, '')) + '</span>';

// '2024-02-16T22:27:27' or '2024-02-16 22:27:27' (site time) -> '16 Feb 2024, 22:27'.
function date(v) {
  const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
  return m ? Number(m[3]) + ' ' + MONTHS[Number(m[2]) - 1] + ' ' + m[1] + ', ' + m[4] + ':' + m[5] : '';
}

const pageUrl = (rp, query = '') => rp.adminUrl('page?page=' + PAGE + (query ? '&' + query : ''));
const name = (m) => [m._billing_first_name, m._billing_last_name].filter(Boolean).join(' ');
const NOTICE = { error: 'error', warning: 'warning', success: 'success' };
const notice = (rp, n) => (n ? '<div class="notice notice-' + (NOTICE[n.type] || 'success') + '" role="' + (n.type === 'success' ? 'status' : 'alert') + '"><p>' + rp.esc(n.text) + '</p></div>' : '');

module.exports = { PAGE, SETTABLE, LISTABLE, pill, date, pageUrl, name, notice };
