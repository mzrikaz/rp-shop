// Storefront views: every shop template is rendered through render() so a broken template (or a theme's
// override of one) shows a short message and a log line instead of failing the whole page.
async function render(rp, name, ctx) {
  try {
    return await rp.renderTemplate(name, ctx);
  } catch (e) {
    await rp.log('template ' + String(name).slice(0, 80) + ': ' + String((e && e.message) || e).slice(0, 300), 'error');
    return '<div class="rps-wrap"><p class="rps-notice rps-notice-error" role="alert">' + rp.esc('This part of the page could not be shown. Please try again later.') + '</p></div>';
  }
}

// A short notice in place of a shop page (templates/notice.html). kind 'info' (default) or 'error'; link {url, text, small}.
// message and link.text must be fixed strings (they are translated with __()).
async function notice(rp, message, link, kind) {
  return render(rp, 'notice.html', { message: String(message || ''), link: link || null, kind: kind === 'error' ? 'error' : 'info', wide: false });
}

module.exports = { render, notice };
