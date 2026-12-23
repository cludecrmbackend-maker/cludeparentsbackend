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
test('daysUntil counts by Tashkent date, not server UTC date', () => {
  const { daysUntil } = require('../server');
  // 2026-12-19T20:30Z = Toshkentda 2026-12-20 01:30
  const now = new Date('2026-12-19T20:30:00Z');
  assert.equal(daysUntil('2026-12-20', now), 0);
  assert.equal(daysUntil('2026-12-19', now), -1);
  assert.equal(daysUntil('2026-12-27', now), 7);
  // Timestamp ham Toshkent kuniga o'tkaziladi
  assert.equal(daysUntil('2026-12-19T20:30:00Z', now), 0);
});
test('daysUntil returns null for invalid dates (no NaN/null banner)', () => {
  const { daysUntil } = require('../server');
  assert.equal(daysUntil('garbage'), null);
  assert.equal(daysUntil('2026-02-30'), null);
  assert.equal(daysUntil(''), null);
  assert.equal(daysUntil(null), null);
});
test('normalizeDay maps uz/en/ru/abbr day names', () => {
  const { normalizeDay } = require('../server');
  assert.equal(normalizeDay('Dushanba'), 'Dushanba');
  assert.equal(normalizeDay('monday'), 'Dushanba');
  assert.equal(normalizeDay('SHAN'), 'Shanba');
  assert.equal(normalizeDay('Shanba kuni'), 'Shanba');
  assert.equal(normalizeDay('Воскресенье'), 'Yakshanba');
  assert.equal(normalizeDay(5), 'Juma');
});
test('normSchedule maps staff workdays (day/startTime/endTime)', () => {
  const { normSchedule } = require('../server');
  const out = normSchedule([{ day: 'monday', startTime: '09:00', endTime: '18:00', subject: 'Administrator' }]);
  assert.deepEqual(out, [{ day: 'Dushanba', startTime: '09:00', endTime: '18:00', subject: 'Administrator', group: '', room: '' }]);
});

test('obuna tugagan markaz ota-onani kiritmaydi, faol obuna o‘tadi', () => {
  const { subscriptionBlock } = require('../server');
  const now = new Date('2026-12-23T12:00:00Z');
  assert.equal(subscriptionBlock({ role: 'admin_customer', subscription: { type: 'monthly', status: 'active', endDate: '2027-01-22T00:00:00Z' } }, now), null);
  const expired = subscriptionBlock({ role: 'admin_customer', subscription: { type: 'monthly', status: 'inactive', endDate: '2026-12-01T00:00:00Z' } }, now);
  assert.equal(expired.code, 'subscription_expired');
  assert.match(expired.message, /o'chmagan/);
  assert.equal(subscriptionBlock({ role: 'admin_customer', subscription: { type: 'none' } }, now).code, 'no_subscription');
  assert.equal(subscriptionBlock(null, now).code, 'account_deleted');
});
