// Product prices as WooCommerce keeps them: _regular_price, _sale_price, _sale_price_dates_from/_to (unix seconds,
// from = 00:00:00 and to = 23:59:59 of the chosen day in site time) and _price = the active price, which
// products.js, the checkout and theme lists read. A daily job (rpshop_scheduled_sales) starts and ends dated
// sales as WooCommerce's wc_scheduled_sales does.
const { toCents, centsToDecimal } = require('./util.js');

const HOOK = 'rpshop_scheduled_sales';
const BATCH = 100;
const pad = (n) => String(n).padStart(2, '0');

const offsetSec = async (rp) => Math.round((Number(await rp.getOption('gmt_offset')) || 0) * 3600);

// 'YYYY-MM-DD' (site time) -> unix seconds at the start (or end) of that day; null when blank; NaN when invalid.
function dayToUnix(v, offset, endOfDay) {
  const s = String(v || '').trim();
  if (!s) return null;
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return NaN;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const t = Date.UTC(y, mo - 1, d, endOfDay ? 23 : 0, endOfDay ? 59 : 0, endOfDay ? 59 : 0);
  const back = new Date(t);
  if (y < 2000 || y > 2100 || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return NaN;
  return Math.floor(t / 1000) - offset;
}

// unix seconds -> 'YYYY-MM-DD' in site time ('' for none).
function unixToDay(v, offset) {
  const n = Number(v);
  if (!n || !isFinite(n)) return '';
  const d = new Date((n + offset) * 1000);
  return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
}

// Cents or null for each; dates unix seconds or 0. Returns the active price in cents, or null (no price).
function active(regular, sale, from, to, now) {
  const onSale = sale !== null && (regular === null || sale < regular) && (!from || from <= now) && (!to || to >= now);
  if (onSale) return sale;
  return regular;
}

// Daily: dated sales that started (price = sale, start date cleared) or ended (sale price and dates cleared,
// price = regular), as WooCommerce. Bounded: 100 products per kind per run; the rest the next day.
async function runScheduled(rp) {
  const now = Math.floor(Date.now() / 1000);
  const decimals = 4;
  const metaKeys = ['_regular_price', '_sale_price', '_sale_price_dates_from', '_sale_price_dates_to'];
  const statuses = ['publish', 'draft', 'pending', 'private', 'future'];
  const q = (key) => rp.queryPosts({ post_type: 'product', post_status: statuses, posts_per_page: BATCH, meta_query: [{ key, value: 0, compare: '>', type: 'NUMERIC' }, { key, value: now, compare: key.endsWith('_to') ? '<' : '<=', type: 'NUMERIC' }] }, { metaKeys, content: false });
  const money = (v) => (v === undefined || v === null || String(v) === '' ? null : toCents(v, decimals));
  const dec = (c) => (c === null ? '' : centsToDecimal(c, decimals).replace(/\.?0+$/, ''));
  for (const p of ((await q('_sale_price_dates_to')).posts || [])) {
    const m = p.meta || p;
    await rp.updatePostMeta(p.id, '_sale_price', '');
    await rp.updatePostMeta(p.id, '_sale_price_dates_from', '');
    await rp.updatePostMeta(p.id, '_sale_price_dates_to', '');
    await rp.updatePostMeta(p.id, '_price', dec(money(m._regular_price)));
  }
  for (const p of ((await q('_sale_price_dates_from')).posts || [])) {
    const m = p.meta || p;
    const regular = money(m._regular_price);
    const sale = money(m._sale_price);
    const to = Number(m._sale_price_dates_to) || 0;
    await rp.updatePostMeta(p.id, '_sale_price_dates_from', '');
    await rp.updatePostMeta(p.id, '_price', dec(active(regular, sale, 0, to, now)));
  }
}

// Daily job: scheduled on activation; product saves re-schedule it if it went missing (an update may skip activation).
async function ensureSchedule(rp) {
  try {
    if (await rp.nextScheduled(HOOK)) return;
    // Next 00:05 in site time (sale days are site-time days), as unix seconds.
    const off = await offsetSec(rp);
    const local = new Date(Date.now() + off * 1000);
    const early = local.getUTCHours() === 0 && local.getUTCMinutes() < 5;
    const at = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + (early ? 0 : 1), 0, 5) / 1000 - off;
    await rp.scheduleEvent(at, 'daily', HOOK);
  } catch (e) {
    await rp.log('scheduled sales job not scheduled: ' + String((e && e.message) || e).slice(0, 200), 'warning');
  }
}

function register(rp) {
  rp.addAction(HOOK, async () => {
    try {
      await runScheduled(rp);
    } catch (e) {
      await rp.log('scheduled sales: ' + String((e && e.message) || e).slice(0, 300), 'error');
    }
  });
}

module.exports = { register, ensureSchedule, active, dayToUnix, unixToDay, offsetSec, HOOK };
