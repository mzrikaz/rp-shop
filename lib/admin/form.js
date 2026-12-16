// Form rows for Shop › Settings (admin design system: form-table, regular-text, description). All output escaped.
// Field names are fixed by the code (never from input); ids are rps- + name.

const id = (name) => 'rps-' + String(name).replace(/[^a-z0-9_-]/gi, '-');

function row(rp, name, label, control, description) {
  return '<tr><th scope="row"><label for="' + rp.esc(id(name)) + '">' + rp.esc(label) + '</label></th><td>' + control +
    (description ? '<p class="description" id="' + rp.esc(id(name)) + '-desc">' + rp.esc(description) + '</p>' : '') + '</td></tr>';
}

const described = (rp, name, description) => (description ? ' aria-describedby="' + rp.esc(id(name)) + '-desc"' : '');

function text(rp, name, label, value, o = {}) {
  const type = o.type || 'text';
  const extra = (o.maxlength ? ' maxlength="' + Number(o.maxlength) + '"' : '') + (o.min !== undefined ? ' min="' + Number(o.min) + '"' : '') +
    (o.max !== undefined ? ' max="' + Number(o.max) + '"' : '') + (o.placeholder ? ' placeholder="' + rp.esc(o.placeholder) + '"' : '') +
    (o.autocomplete ? ' autocomplete="' + rp.esc(o.autocomplete) + '"' : '') + (o.inputmode ? ' inputmode="' + rp.esc(o.inputmode) + '"' : '') +
    (o.step ? ' step="' + rp.esc(String(o.step)) + '"' : '') + (o.required ? ' required' : '');
  const cls = o.small ? 'small-text' : 'regular-text';
  return row(rp, name, label, '<input type="' + rp.esc(type) + '" class="' + cls + '" id="' + rp.esc(id(name)) + '" name="' + rp.esc(name) + '" value="' + rp.esc(value === undefined || value === null ? '' : String(value)) + '"' + extra + described(rp, name, o.description) + '>', o.description);
}

function textarea(rp, name, label, value, o = {}) {
  return row(rp, name, label, '<textarea class="large-text" rows="' + Math.min(12, Math.max(2, Number(o.rows) || 3)) + '" id="' + rp.esc(id(name)) + '" name="' + rp.esc(name) + '" maxlength="' + Number(o.maxlength || 1000) + '"' + described(rp, name, o.description) + '>' + rp.esc(String(value || '')) + '</textarea>', o.description);
}

// options: [[value, label], ...]
function select(rp, name, label, value, options, o = {}) {
  const multi = !!o.multiple;
  const chosen = multi ? new Set((value || []).map(String)) : null;
  const opts = options.map(([v, l]) => '<option value="' + rp.esc(v) + '"' + ((multi ? chosen.has(String(v)) : String(v) === String(value)) ? ' selected' : '') + '>' + rp.esc(l) + '</option>').join('');
  const attrs = multi ? ' multiple size="8" name="' + rp.esc(name) + '[]"' : ' name="' + rp.esc(name) + '"';
  return row(rp, name, label, '<select id="' + rp.esc(id(name)) + '"' + attrs + described(rp, name, o.description) + '>' + opts + '</select>', o.description);
}

// The row heading is repeated as the fieldset legend for screen readers (the visible text alone may be short).
function checkbox(rp, name, label, checked, text, o = {}) {
  const control = '<fieldset><legend class="screen-reader-text">' + rp.esc(label) + '</legend><label for="' + rp.esc(id(name)) + '"><input type="checkbox" id="' + rp.esc(id(name)) + '" name="' + rp.esc(name) + '" value="1"' + (checked ? ' checked' : '') + described(rp, name, o.description) + '> ' + rp.esc(text) + '</label>' +
    (o.description ? '<p class="description" id="' + rp.esc(id(name)) + '-desc">' + rp.esc(o.description) + '</p>' : '') + '</fieldset>';
  return '<tr><th scope="row">' + rp.esc(label) + '</th><td>' + control + '</td></tr>';
}

// Secret: never printed. Empty keeps the stored value.
function password(rp, name, label, isSet, o = {}) {
  const note = (isSet ? 'Saved. Leave empty to keep it.' : 'Not saved yet.') + (o.description ? ' ' + o.description : '');
  return row(rp, name, label, '<input type="password" class="regular-text" id="' + rp.esc(id(name)) + '" name="' + rp.esc(name) + '" value="" autocomplete="new-password" maxlength="500"' + described(rp, name, note) + '>', note);
}

// Image by media ID. Without JavaScript: the ID field. With it: Choose / Remove buttons and a preview (admin-settings.js).
function image(rp, name, label, value, preview, o = {}) {
  const v = /^[1-9]\d{0,9}$/.test(String(value || '')) ? String(value) : '';
  const control = '<div class="rps-media" data-rps-media>' +
    '<img class="rps-media-preview" alt=""' + (preview ? ' src="' + rp.esc(preview) + '"' : ' hidden') + '>' +
    '<input type="number" min="1" class="small-text" id="' + rp.esc(id(name)) + '" name="' + rp.esc(name) + '" value="' + rp.esc(v) + '"' + described(rp, name, o.description) + '>' +
    '<span class="rps-media-buttons" hidden><button type="button" class="button" id="' + rp.esc(id(name)) + '-choose" data-rps-media-choose>Choose image</button> ' +
    '<button type="button" class="button" data-rps-media-remove' + (v ? '' : ' hidden') + '>Remove</button></span></div>';
  return row(rp, name, label, control, o.description || 'Media library ID of the image.');
}

const table = (rows) => '<table class="form-table" role="presentation"><tbody>' + rows.join('') + '</tbody></table>';
const heading = (rp, text, intro) => '<h2>' + rp.esc(text) + '</h2>' + (intro ? '<p>' + rp.esc(intro) + '</p>' : '');
const submit = (rp, label = 'Save changes') => '<p class="submit"><button type="submit" class="button button-primary">' + rp.esc(label) + '</button></p>';

// Reading the POST body.
const one = (post, name, max = 200) => String(post[name] === undefined || post[name] === null || Array.isArray(post[name]) ? '' : post[name]).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max);
const many = (post, name, max = 300) => {
  const raw = post[name + '[]'] !== undefined ? post[name + '[]'] : post[name];
  return [...new Set((Array.isArray(raw) ? raw : raw === undefined || raw === null || raw === '' ? [] : [raw]).map((x) => String(x).trim()))].slice(0, max);
};
const on = (post, name) => post[name] === '1' || post[name] === 'on' || post[name] === 'yes';

module.exports = { text, textarea, select, checkbox, password, image, table, heading, submit, one, many, on };
