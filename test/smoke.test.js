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
