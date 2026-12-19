// Images by attachment id for product cards, gallery and related products: one REST call per page view
// (the core's media route, sizes as WooCommerce made them). Missing or failed: no image, never an error page.
const SIZE_ORDER = ['woocommerce_gallery_thumbnail', 'thumbnail', 'medium', 'woocommerce_thumbnail', 'woocommerce_single', 'medium_large', 'large', 'full'];
// REST per_page limit. Callers put the ids that matter most first (cards: main photos, then hover photos).
const MAX = 100;

const idOk = (v) => /^[1-9]\d{0,9}$/.test(String(v || '').trim());
const httpUrl = (v) => (typeof v === 'string' && /^https?:\/\//i.test(v) ? v : '');

// One image: {url (large or full), thumb (gallery thumbnail) + thumb_width/height, card (woocommerce_thumbnail), srcset, width, height, alt}.
function shape(m) {
  const det = m.media_details || {};
  const sizes = det.sizes || {};
  const pick = (names) => {
    for (const n of names) if (sizes[n] && httpUrl(sizes[n].source_url)) return sizes[n];
    return null;
  };
  const full = httpUrl(m.source_url);
  if (!full) return null;
  const seen = new Set();
  const srcset = [];
  for (const n of SIZE_ORDER) {
    const z = sizes[n];
    const w = z && Number(z.width);
    if (!z || !w || seen.has(w) || !httpUrl(z.source_url)) continue;
    seen.add(w);
    srcset.push(z.source_url + ' ' + w + 'w');
  }
  const big = pick(['woocommerce_single', 'large', 'medium_large']) || { source_url: full, width: det.width, height: det.height };
  const card = pick(['woocommerce_thumbnail', 'medium', 'woocommerce_single']) || big;
  const thumb = pick(['woocommerce_gallery_thumbnail', 'thumbnail', 'medium']) || card;
  return {
    id: Number(m.id),
    full,
    url: big.source_url,
    width: Number(big.width) || Number(det.width) || 0,
    height: Number(big.height) || Number(det.height) || 0,
    card: card.source_url,
    card_width: Number(card.width) || 0,
    card_height: Number(card.height) || 0,
    thumb: thumb.source_url,
    thumb_width: Number(thumb.width) || 0,
    thumb_height: Number(thumb.height) || 0,
    srcset: srcset.join(', '),
    alt: String(m.alt_text || ''),
  };
}

// ids -> {id: image}. Unknown ids are left out.
async function load(rp, ids) {
  const list = [...new Set(ids.map(String).filter(idOk))].slice(0, MAX);
  if (!list.length) return {};
  try {
    // Images only: a gallery id may point at a PDF or video (WooCommerce imports); never give its address as a photo.
    const r = await rp.api('GET', '/wp/v2/media?include=' + list.join(',') + '&media_type=image&per_page=' + list.length + '&_fields=id,source_url,alt_text,media_type,media_details');
    const out = {};
    for (const m of Array.isArray(r) ? r : []) {
      const img = m && m.media_type === 'image' && shape(m); // media_type is requested, so it is always present
      if (img) out[img.id] = img;
    }
    return out;
  } catch (e) {
    await rp.log('product images: ' + String((e && e.message) || e).slice(0, 200), 'warning');
    return {};
  }
}

module.exports = { load, idOk };
