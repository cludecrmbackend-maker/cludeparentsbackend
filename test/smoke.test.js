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

test('studentExams faqat shu o‘quvchi bahosini beradi', () => {
  const { studentExams } = require('../server');
  const center = { telegramsettings: { exams: [
    { id: 'e1', name: 'Oraliq', date: '2026-12-20', groupId: 'g1', maxScore: 100, scores: { s1: 85, s2: 40 } },
    { id: 'e2', name: 'Yakuniy', date: '2026-12-22', groupId: 'g1', maxScore: 50, scores: { s2: 50 } },
    { id: 'e3', name: 'Eski', date: '2026-11-01', groupId: 'g9', maxScore: 10, scores: { s1: 7 } }
  ] } };
  const out = studentExams(center, 's1', [{ id: 'g1', name: 'CEFR gr', subject: 'Ingliz tili' }]);
  assert.equal(out.length, 2);
  assert.equal(out[0].id, 'e1');
  assert.equal(out[0].score, 85);
  assert.equal(out[0].percent, 85);
  assert.equal(out[0].groupName, 'CEFR gr');
  assert.equal(JSON.stringify(out).includes('40'), false);
  assert.deepEqual(studentExams(null, 's1', []), []);
  assert.deepEqual(studentExams({ telegramsettings: 'buzilgan' }, 's1', []), []);
});

test('dedupeLessons bir darsni ikki marta chiqarmaydi', () => {
  const { dedupeLessons } = require('../server');
  const out = dedupeLessons([
    { day: 'Dushanba', startTime: '09:00', endTime: '10:00', group: 'A' },
    { day: 'Dushanba', startTime: '09:00', endTime: '10:00', group: 'A' },
    { day: 'Dushanba', startTime: '11:00', endTime: '12:00', group: 'A' }
  ]);
  assert.equal(out.length, 2);
});
test('begona Origin 500 bermaydi, buzilgan JSON JSON xato qaytaradi', async () => {
  const app = require('../server');
  const srv = app.listen(0);
  try {
    const base = `http://127.0.0.1:${srv.address().port}`;
    const r1 = await fetch(base + '/health', { headers: { Origin: 'https://evil.example' } });
    assert.equal(r1.status, 200);
    assert.equal(r1.headers.get('access-control-allow-origin'), null);
    const r2 = await fetch(base + '/api/parent/login', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: '{buzilgan' });
    assert.equal(r2.status, 400);
    assert.equal((await r2.json()).success, false);
  } finally { srv.close(); }
});
