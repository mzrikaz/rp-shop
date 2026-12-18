// Core sign-in screens: the site logo (Settings › General › Site Logo, core option site_logo = image id) in
// place of the core mark. No logo, or one that fails a check: nothing is added and the core mark and site
// name stay. Read live on each login view (two calls, login screens only): nothing cached, nothing to clear.
// Known: a media record whose file is gone still passes (CSS can't detect a failed background): blank header.
const { logOnce } = require('./util.js');

const MAX_W = 240;
const MAX_H = 96;
const MIME_RE = /^image\/(png|jpe?g|gif|webp|avif|svg\+xml)$/;

const idOk = (v) => /^[1-9]\d{0,9}$/.test(String(v == null ? '' : v).trim());

// The URL goes inside url("...") in a style tag: same-site path (not //), https, or http only when this page
// is http (no mixed content). None of the characters that could end the string, the url() or the style element.
function safeUrl(u, pageHttps) {
  if (typeof u !== 'string' || !u || u.length > 2000) return '';
  if (/["'()\\<>\s{};]/.test(u) || /[\u0000-\u001f\u007f]/.test(u)) return '';
  if (/^\/(?![/\\])/.test(u)) return u;
  if (/^https:\/\/[^/]/i.test(u)) return u;
  if (!pageHttps && /^http:\/\/[^/]/i.test(u)) return u;
  return '';
}

// Logo box: keeps the image's shape inside MAX_W x MAX_H; unknown size (SVG): the full box (background is contained).
function box(w, h) {
  w = Number(w) || 0;
  h = Number(h) || 0;
  if (w <= 0 || h <= 0) return { w: MAX_W, h: MAX_H };
  let bw = MAX_W;
  let bh = Math.round((MAX_W * h) / w);
  if (bh > MAX_H) { bh = MAX_H; bw = Math.round((MAX_H * w) / h); }
  return { w: Math.max(44, bw), h: Math.max(44, bh) };
}

function css(url, b) {
  return 'body.login #login h1 a{background-image:url("' + url + '");background-size:contain;background-position:center;'
    + 'background-repeat:no-repeat;width:' + b.w + 'px;height:' + b.h + 'px;max-width:100%;margin:0 auto 24px;'
    // Any link text (site name) is hidden visually; it stays the link's accessible name.
    + 'position:relative;overflow:hidden;font-size:0;line-height:0;color:transparent;text-indent:-9999px}'
    // The core mark (image, svg or pseudo-element) is hidden so only the logo shows; the img is hidden
    // visually only, so its alt stays the link's name for screen readers.
    + 'body.login #login h1{background-image:none}'
    + 'body.login #login h1::before,body.login #login h1::after,body.login #login h1 a::before,body.login #login h1 a::after{content:none;display:none}'
    + 'body.login #login h1 a>img,body.login #login h1 a>svg{position:absolute;width:1px;height:1px;padding:0;margin:-1px;'
    + 'overflow:hidden;clip:rect(0 0 0 0);clip-path:inset(50%);white-space:nowrap;border:0}';
}

async function logo(rp) {
  const id = await rp.getOption('site_logo');
  if (!idOk(id)) return null;
  const m = await rp.api('GET', '/wp/v2/media/' + String(id).trim() + '?_fields=id,source_url,media_type,mime_type,media_details');
  if (!m || typeof m !== 'object' || m.code) return null;
  const mime = String(m.mime_type || '').toLowerCase();
  if (m.media_type !== 'image' || !MIME_RE.test(mime)) return null;
  const d = m.media_details || {};
  // Raster images always have a size; none means a broken record (SVG may have none).
  if (mime !== 'image/svg+xml' && !(Number(d.width) > 0 && Number(d.height) > 0)) return null;
  const req = rp.request() || {};
  const url = safeUrl(m.source_url, req.https !== false);
  if (!url) return null;
  return { url, box: box(d.width, d.height) };
}

async function enqueue(rp) {
  try {
    const l = await logo(rp);
    if (l) rp.addInlineStyle('rp-shop-login-logo', css(l.url, l.box));
  } catch (e) {
    await logOnce(rp, 'login-logo', 'login logo: ' + String((e && e.message) || e).slice(0, 200), 'warning');
  }
}

function register(rp) {
  rp.addAction('login_enqueue_scripts', () => enqueue(rp), 10, 0);
}

module.exports = { register, safeUrl, box, css };
