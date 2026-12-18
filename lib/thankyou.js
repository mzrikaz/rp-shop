// Thank-you page (CartFlows "Thank You" step): the published page holding [rp_shop_order_details].
// No such page: the built-in /checkout/order-received/{id}/ view. No setting needed (works on any site).
// Found by the core search once, then cached (empty answers too) under the 'pages' generation that lib/cache-clear.js
// bumps on page saves and trash; 10-min TTL as safety net.
const { memo } = require('./util.js');

const CACHE = { key: 'thankyou-url', group: 'rp-shop', ttl: 600 };
const TAG = /\[rp_shop_order_details[\s\]\/]/;

// The order key goes to this address: only ever this site's own pages (shared cache servers, odd URLs).
function onSite(rp, url) {
  const home = String((((rp.context() || {}).site || {}).url) || '').replace(/\/?$/, '/');
  return home !== '/' && url.startsWith(home) && !url.includes('#') ? url : '';
}

function urlFinder(rp) {
  return memo(rp, async () => {
    const key = await require('./cache-gen.js').key(rp, 'pages', CACHE.key);
    let hit;
    try { hit = await rp.cache.get(key, CACHE.group); } catch (e) { hit = undefined; }
    if (typeof hit === 'string') return onSite(rp, hit);
    let r;
    try {
      r = await rp.queryPosts({ post_type: 'page', post_status: 'publish', s: 'rp_shop_order_details', posts_per_page: 20, orderby: 'ID', order: 'ASC' }, { content: true });
    } catch (e) {
      await rp.log('thank-you page lookup failed: ' + String((e && e.message) || e).slice(0, 200), 'warning');
      return ''; // not cached: tried again next time
    }
    // Only a page whose content really holds the tag (a title mentioning it is not enough).
    const page = ((r && r.posts) || []).find((p) => p.url && TAG.test(String(p.content || '')));
    const url = page ? onSite(rp, String(page.url)) : '';
    try { await rp.cache.set(key, url, { group: CACHE.group, ttl: CACHE.ttl }); } catch (e) { /* uncached: looked up again next time */ }
    return url;
  });
}

module.exports = { urlFinder };
