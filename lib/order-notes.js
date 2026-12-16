// Order notes (admin only). Old WooCommerce notes stay where they are (comments of type order_note,
// read through REST, never changed); new notes go to the plugin's own table order_notes (the core keeps
// plugin tables apart; no rp_ name: the core reserves that prefix).
const { rowsOf, ok } = require('./util.js');

const TABLE = 'order_notes';
const NO_PAGES = { affectsPages: false };
const MAX_LEN = 2000;

// Created on activation; also when a read or write finds it missing (an update may not run activation).
async function ensure(rp) {
  ok(await rp.db.createTable(TABLE, { order_id: 'int', created: 'string', author: 'string', content: 'text', kind: 'string' }, ['order_id']), 'create notes table');
}
// Run op; on an error result, create the table and try once more.
async function withTable(rp, op) {
  const r = await op();
  if (!(r && r.error)) return r;
  await rp.log('order notes: ' + JSON.stringify(r.error).slice(0, 200) + ' (creating the table and retrying)', 'warning');
  await ensure(rp);
  return op();
}

const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#039;': "'", '&#39;': "'", '&nbsp;': ' ', '&ndash;': '-', '&mdash;': '-', '&#8211;': '-', '&#8217;': "'" };
// WooCommerce notes arrive as rendered HTML: keep the words and line breaks only (escaped again when shown).
function plainText(html) {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>\s*/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(?:amp|lt|gt|quot|#0?39|nbsp|ndash|mdash|#8211|#8217);/g, (m) => ENTITIES[m] || m)
    .trim();
}

// Newest first, at most 100 old + 100 new.
async function list(rp, orderId) {
  const id = Number(orderId);
  const old = await rp.api('GET', '/wp/v2/comments?post=' + id + '&type=order_note&per_page=100&orderby=date&order=desc&_fields=id,date,content,author_name');
  if (!Array.isArray(old)) await rp.log('order #' + id + ': old WooCommerce notes could not be read', 'warning');
  const out = (Array.isArray(old) ? old : []).map((c) => ({
    date: String(c.date || '').replace('T', ' ').slice(0, 19),
    author: String(c.author_name || ''),
    text: plainText(c.content && c.content.rendered),
    kind: 'woocommerce',
  }));
  const rows = rowsOf(await withTable(rp, () => rp.db.select(TABLE, { order_id: id }, { orderBy: 'id', order: 'desc', limit: 100 })), 'order notes');
  for (const r of rows) out.push({ date: String(r.created || ''), author: String(r.author || ''), text: String(r.content || ''), kind: String(r.kind || 'private') });
  return out.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

// kind: 'private' (typed by staff) or 'system' (status changes, payments). created: site-local 'YYYY-MM-DD HH:MM:SS'.
async function add(rp, orderId, text, author, kind, created) {
  const content = String(text || '').replace(/\r\n?/g, '\n').trim().slice(0, MAX_LEN);
  if (!content) return false;
  const row = { order_id: Number(orderId), created: String(created || ''), author: String(author || '').slice(0, 100), content, kind: kind === 'system' ? 'system' : 'private' };
  ok(await withTable(rp, () => rp.db.insert(TABLE, row, NO_PAGES)), 'add order note');
  return true;
}

module.exports = { list, add, ensure, plainText, MAX_LEN, TABLE };
