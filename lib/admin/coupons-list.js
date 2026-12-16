// Shop › Coupons list: All | Trash views, search by code, 20 per page, row actions (Edit, Trash / Restore).
// One posts query per page (+ one count for the Trash link).
const store = require('../coupon-store.js');
const price = require('../product-price.js');
const { formatPrice } = require('../settings.js');
const { toCents, field } = require('../util.js');
const { notice } = require('./format.js');

const PAGE = 'rp-shop-coupons';
const PER_PAGE = 20;
const TYPE = { percent: 'Percentage discount', fixed_cart: 'Fixed cart discount', fixed_product: 'Fixed product discount' };
const STATUS = { publish: ['Published', 'rp-pill-success'], draft: ['Draft', ''], pending: ['Pending', 'rp-pill-warning'], private: ['Private', ''], future: ['Scheduled', ''], trash: ['Trash', 'rp-pill-error'] };
const url = (rp, q = '') => rp.adminUrl('page?page=' + PAGE + (q ? '&' + q : ''));

function params(get) {
  const g = get || {};
  return { status: g.status === 'trash' ? 'trash' : 'all', paged: Math.min(10000, Math.max(1, parseInt(g.paged, 10) || 1)), search: field(g.s, 50) };
}
const listQuery = (p) => [p.status === 'trash' ? 'status=trash' : '', p.search ? 's=' + encodeURIComponent(p.search) : ''].filter(Boolean).join('&');

function row(rp, s, post, p, off, canEdit, canDelete) {
  const e = rp.esc;
  const m = post.meta || {};
  const id = Number(post.id);
  const code = String(post.title || '');
  const type = String(m.discount_type || 'fixed_cart');
  const amount = type === 'percent' ? (Number(m.coupon_amount) || 0) + '%' : formatPrice(s, toCents(m.coupon_amount, s.decimals));
  const used = Number(m.usage_count) || 0;
  const limit = Number(m.usage_limit) || 0;
  const exp = Number(m.date_expires) || 0;
  const expired = exp && exp < Math.floor(Date.now() / 1000);
  const [label, cls] = STATUS[post.status] || [String(post.status), ''];
  const back = listQuery(p) + (p.paged > 1 ? '&paged=' + p.paged : '');
  const actionForm = (action, text, danger) => '<form method="post" action="' + e(url(rp, back)) + '" class="rps-inline-form"><input type="hidden" name="rps_action" value="' + action + '"><input type="hidden" name="coupon" value="' + id + '"><button type="submit" class="button-link' + (danger ? ' button-link-delete' : '') + '" aria-label="' + e(text + ' coupon ' + code) + '">' + e(text) + '</button></form>';
  const actions = [];
  if (post.status !== 'trash' && canEdit) actions.push('<a href="' + e(url(rp, 'edit=' + id)) + '" aria-label="' + e('Edit coupon ' + code) + '">' + e('Edit') + '</a>');
  if (post.status !== 'trash' && canDelete) actions.push(actionForm('trash', 'Trash', true));
  if (post.status === 'trash' && canDelete) actions.push(actionForm('restore', 'Restore', false));
  const title = post.status !== 'trash' && canEdit ? '<a class="row-title" href="' + e(url(rp, 'edit=' + id)) + '">' + e(code) + '</a>' : e(code);
  return '<tr><td class="column-primary" data-colname="Code"><strong>' + title + '</strong>' + (actions.length ? '<div class="row-actions">' + actions.join(' | ') + '</div>' : '') + '</td>'
    + '<td data-colname="Type">' + e(TYPE[type] || type) + '</td>'
    + '<td data-colname="Amount">' + e(amount) + '</td>'
    + '<td data-colname="Usage">' + e(used + ' / ' + (limit || 'unlimited')) + '</td>'
    + '<td data-colname="Expiry date">' + (exp ? e(price.unixToDay(exp, off)) + (expired ? ' <span class="rp-pill rp-pill-error">' + e('Expired') + '</span>' : '') : e('Never')) + '</td>'
    + '<td data-colname="Status"><span class="rp-pill ' + cls + '">' + e(label) + '</span></td></tr>';
}

function pagination(rp, p, total, pages) {
  const e = rp.esc;
  const q = (n) => url(rp, [listQuery(p), 'paged=' + n].filter(Boolean).join('&'));
  const prev = p.paged > 1 ? '<a class="button" href="' + e(q(Math.min(p.paged - 1, Math.max(pages, 1)))) + '" aria-label="' + e('Previous page') + '">' + e('Previous') + '</a>' : '';
  const next = p.paged < pages ? '<a class="button" href="' + e(q(p.paged + 1)) + '" aria-label="' + e('Next page') + '">' + e('Next') + '</a>' : '';
  return '<nav class="tablenav-pages" aria-label="' + e('Coupon pages') + '"><span class="displaying-num">' + e(total + (total === 1 ? ' coupon' : ' coupons')) + '</span> ' + prev + ' <span class="paging-input">' + e('Page ' + Math.min(p.paged, Math.max(pages, 1)) + ' of ' + Math.max(pages, 1)) + '</span> ' + next + '</nav>';
}

async function render(rp, s, get, flash, can) {
  const e = rp.esc;
  const p = params(get);
  const off = await price.offsetSec(rp);
  const r = await store.list(rp, { status: p.status, search: p.search, paged: p.paged, perPage: PER_PAGE });
  const trashed = await store.trashCount(rp);
  const pages = r.pages || Math.ceil(r.total / PER_PAGE);
  const views = '<ul class="subsubsub"><li><a href="' + e(url(rp)) + '"' + (p.status === 'all' ? ' class="current" aria-current="page"' : '') + '>' + e('All') + '</a>' + (trashed ? ' |</li> <li><a href="' + e(url(rp, 'status=trash')) + '"' + (p.status === 'trash' ? ' class="current" aria-current="page"' : '') + '>' + e('Trash') + ' <span class="count">(' + trashed + ')</span></a>' : '') + '</li></ul>';
  const search = '<form method="get" action="' + e(rp.adminUrl('page')) + '" class="search-box" role="search"><input type="hidden" name="page" value="' + PAGE + '">' + (p.status === 'trash' ? '<input type="hidden" name="status" value="trash">' : '')
    + '<label class="screen-reader-text" for="rps-coupon-search">' + e('Search coupons') + '</label><input type="search" id="rps-coupon-search" name="s" value="' + e(p.search) + '" placeholder="' + e('Coupon code') + '"> <button type="submit" class="button">' + e('Search coupons') + '</button></form>';
  const off2 = s.coupons ? '' : notice(rp, { type: 'warning', text: 'Coupons are turned off in Shop › Settings › General: customers cannot use any code until you turn them on.' });
  const add = can.edit ? ' <a class="page-title-action" href="' + e(url(rp, 'edit=new')) + '">' + e('Add coupon') + '</a>' : '';
  const head = '<div class="wrap"><h1 class="wp-heading-inline">' + e('Coupons') + '</h1>' + add + '<hr class="wp-header-end">' + notice(rp, flash) + off2 + views + search;
  if (!r.posts.length) {
    const text = r.total > 0 ? 'No coupons on this page' : p.search ? 'No coupons match your search' : p.status === 'trash' ? 'The trash is empty' : 'No coupons yet';
    return head + '<div class="rp-empty"><h2>' + e(text) + '</h2>' + (r.total > 0 ? '<p><a class="button" href="' + e(url(rp, listQuery(p))) + '">' + e('Go to the first page') + '</a></p>' : can.edit && p.status !== 'trash' && !p.search ? '<p><a class="button button-primary" href="' + e(url(rp, 'edit=new')) + '">' + e('Add your first coupon') + '</a></p>' : '') + '</div></div>';
  }
  const table = '<table class="wp-list-table widefat striped"><thead><tr><th scope="col" class="column-primary">' + e('Code') + '</th><th scope="col">' + e('Type') + '</th><th scope="col">' + e('Amount') + '</th><th scope="col">' + e('Usage / limit') + '</th><th scope="col">' + e('Expiry date') + '</th><th scope="col">' + e('Status') + '</th></tr></thead><tbody>'
    + r.posts.map((post) => row(rp, s, post, p, off, can.edit, can.delete)).join('') + '</tbody></table>';
  return head + '<div class="tablenav top">' + pagination(rp, p, r.total, pages) + '</div>' + table + '<div class="tablenav bottom">' + pagination(rp, p, r.total, pages) + '</div></div>';
}

module.exports = { render, PAGE, url };
