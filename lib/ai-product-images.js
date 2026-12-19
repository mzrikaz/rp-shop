// AI tool set_product_images (0.24.8, risk 'ask'): main photo and gallery of an existing product, stored as
// WooCommerce does (_thumbnail_id, _product_image_gallery "12,34,56"). The main photo goes through REST
// featured_media (the core refuses plugin writes of _thumbnail_id); the gallery is plugin meta.
// Conventions as lib/ai-products.js: every input checked again here, short replies, server errors logged.
const gen = require('./cache-gen.js');

const GALLERY_MAX = 20;
const STATUSES = ['publish', 'draft', 'pending', 'private', 'future'];
const fail = (error) => ({ ok: false, error });
const idOk = (v) => Number.isInteger(v) && v > 0 && v < 1e10;

async function oops(rp, what, detail) {
  await rp.log('AI product tool, ' + what + ': ' + String(detail || '').slice(0, 300), 'error');
}

// The product (any status but trash) with its current photo ids, or null. One query.
async function productOf(rp, id) {
  const r = await rp.queryPosts({ post_type: 'product', post_status: STATUSES, post__in: [id], posts_per_page: 1 }, { metaKeys: ['_thumbnail_id', '_product_image_gallery'], content: false });
  const p = (r.posts || [])[0];
  return p && Number(p.id) === id ? p : null;
}

// The ids that are images in the media library (one call), or null when it could not be read.
async function imagesAmong(rp, ids) {
  if (!ids.length) return new Set();
  const r = await rp.api('GET', '/wp/v2/media?include=' + ids.join(',') + '&media_type=image&per_page=' + ids.length + '&_fields=id,media_type').catch(() => null);
  // Checked here too, in case the filter is not applied: media_type is requested, so it is always present.
  return Array.isArray(r) ? new Set(r.filter((m) => m && m.media_type === 'image').map((m) => Number(m.id)).filter(idOk)) : null;
}

// Checks everything; returns {imageId (0: unchanged), gallery (null: unchanged)} or {error}.
function plan(a) {
  const hasImage = a.image_id !== undefined && a.image_id !== null;
  const hasGallery = a.gallery_ids !== undefined && a.gallery_ids !== null;
  if (!hasImage && !hasGallery) return { error: 'Give image_id, gallery_ids or both.' };
  const imageId = hasImage ? Number(a.image_id) : 0;
  if (hasImage && !idOk(imageId)) return { error: 'image_id must be a media id.' };
  let gallery = null;
  if (hasGallery) {
    if (!Array.isArray(a.gallery_ids)) return { error: 'gallery_ids must be a list of media ids ([] empties the gallery).' };
    if (a.gallery_ids.length > GALLERY_MAX) return { error: 'At most ' + GALLERY_MAX + ' gallery images.' };
    gallery = [];
    for (const v of a.gallery_ids) {
      const n = Number(v);
      if (!idOk(n)) return { error: 'gallery_ids must hold media ids only.' };
      if (!gallery.includes(n)) gallery.push(n);
    }
  }
  return { imageId, gallery };
}

async function setImages(rp, a) {
  const id = Number(a.product_id);
  if (!idOk(id)) return fail('product_id must be a product id.');
  const pl = plan(a);
  if (pl.error) return fail(pl.error);
  const row = await productOf(rp, id);
  if (!row) return fail('No product #' + id + '.');
  const m = row.meta || {};
  const current = Number(String(m._thumbnail_id || '').trim()) || 0;
  const want = [...(pl.imageId ? [pl.imageId] : []), ...(pl.gallery || [])];
  // The current main photo is checked too: re-posting a deleted one would make the product save fail.
  const found = await imagesAmong(rp, [...new Set([...want, ...(!pl.imageId && idOk(current) ? [current] : [])])]);
  if (!found) return fail('The media library could not be read. Try again.');
  const bad = want.filter((x) => !found.has(x));
  if (bad.length) return fail('Not images in the media library: ' + [...new Set(bad)].slice(0, 10).join(', ') + '.');

  if (pl.gallery) {
    const r = await rp.updatePostMeta(id, '_product_image_gallery', pl.gallery.join(','));
    if (r && r.error) { await oops(rp, 'gallery #' + id, r.error); return fail('The gallery was not saved. See Tools › Logs.'); }
  }
  // Always one product save (also for a gallery-only change): featured_media writes _thumbnail_id, and the
  // save runs the core's and this plugin's save_post_product hooks (cached pages and category lists).
  // A main photo that is no longer an image in the library is cleared (0), as the editor would show none.
  const thumb = pl.imageId || (found.has(current) ? current : 0);
  const r = await rp.api('POST', '/wp/v2/product/' + id, { featured_media: thumb }).catch((e) => ({ code: String((e && e.message) || e) }));
  if (!r || r.code) {
    await oops(rp, 'photo #' + id, r && (r.message || r.code));
    return fail(pl.gallery ? 'The gallery was saved but the main image was not. See Tools › Logs.' : 'The main image was not saved. See Tools › Logs.');
  }
  await gen.bump(rp, 'cats');
  return { ok: true, id, image_id: Number(r.featured_media) || thumb || null, gallery_ids: pl.gallery || String(m._product_image_gallery || '').split(',').map(Number).filter(idOk) };
}

function register(rp) {
  rp.registerAiTool('set_product_images', {
    description: 'Set an existing product\'s main image (image_id) and/or gallery (gallery_ids, in order, at most ' + GALLERY_MAX + '; [] empties it). Ids are image items from the media library. What is not given stays; the main image can be replaced, not removed. Waits for the owner\'s approval.',
    risk: 'ask',
    ability: 'content',
    inputSchema: {
      type: 'object',
      properties: {
        product_id: { type: 'integer', minimum: 1 },
        image_id: { type: 'integer', minimum: 1, description: 'Media library id of the main photo' },
        gallery_ids: { type: 'array', maxItems: GALLERY_MAX, items: { type: 'integer', minimum: 1 }, description: 'Media library ids of the extra photos, in order' },
      },
      required: ['product_id'],
      additionalProperties: false,
    },
  }, async (args) => {
    try { return await setImages(rp, args && typeof args === 'object' ? args : {}); } catch (e) {
      await oops(rp, 'set_product_images', (e && e.message) || e);
      return fail('The tool failed. See Tools › Logs.');
    }
  });
}

module.exports = { register };
