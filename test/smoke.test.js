const test = require('node:test');
const assert = require('node:assert');
test('server loads without env and reports unconfigured', async () => {
  const app = require('../server');
  const srv = app.listen(0);
  try {
    const r = await fetch(`http://127.0.0.1:${srv.address().port}/health`);
    const j = await r.json();
    assert.equal(j.success, true);
  } finally { srv.close(); }
});
test('phone normalization matches +998 / 998 / bare formats', () => {
  const { normalizePhone } = require('../server');
  assert.equal(normalizePhone('+998 90 123 45 67'), '901234567');
  assert.equal(normalizePhone('998901234567'), '901234567');
  assert.equal(normalizePhone('90 123-45-67'), '901234567');
});
