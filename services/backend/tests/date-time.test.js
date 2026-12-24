process.env.TZ = 'Asia/Kolkata';
const test = require('node:test');
const assert = require('node:assert/strict');
const { formatLocalDate, formatLocalDateTime, localDateString } = require('../src/utils/dateTime');

test('naive SQLite UTC timestamps render in local time (IST = UTC+5:30)', () => {
  // 2026-12-23 19:00 UTC is 2026-12-24 00:30 in IST — date must roll over.
  assert.equal(formatLocalDateTime('2026-12-23 19:00:00'), '2026-12-24 00:30:00');
  assert.equal(formatLocalDate('2026-12-23 19:00:00'), '2026-12-24');
  assert.equal(formatLocalDateTime('2026-12-24T08:48:39Z'), '2026-12-24 14:18:39');
});

test('localDateString uses the local calendar date, not UTC', () => {
  assert.equal(localDateString(new Date('2026-12-23T19:00:00Z')), '2026-12-24');
  assert.equal(formatLocalDateTime(null), '');
  assert.equal(formatLocalDate('not-a-date'), 'not-a-date');
});
