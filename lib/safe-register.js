// Load-time registration guard: one module that throws must not drop the ones after it (0.24.1). Failures are kept
// (bounded: one entry per module, filled once at load) and logged from admin_init, at most once an hour.
const { logOnce } = require('./util.js');

const MAX = 40;
const failures = [];

function safe(name, fn) {
  try {
    fn();
  } catch (e) {
    if (failures.length >= MAX) failures.shift();
    failures.push(name + ': ' + String((e && e.message) || e).slice(0, 200));
  }
}

// Call once, before rp.run(). No hook when everything loaded.
function report(rp) {
  if (!failures.length) return;
  rp.addAction('admin_init', async () => {
    await logOnce(rp, 'register-failed', 'parts not loaded (fix and re-install): ' + failures.join('; ').slice(0, 1500), 'error');
  });
}

module.exports = { safe, report };
