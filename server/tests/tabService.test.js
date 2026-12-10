// Tab Tracker date / overdue helpers. Run from server/:  node --test tests/tabService.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  todayIST, cutoffInstant, isOverdue, isValidCutoff, isValidDate, formatDate,
} = require('../services/tabService');

test('todayIST: rolls over at 18:30 UTC', () => {
  assert.equal(todayIST(new Date('2026-12-10T18:29:59Z')), '2026-12-10');
  assert.equal(todayIST(new Date('2026-12-10T18:30:00Z')), '2026-12-11');
  assert.equal(todayIST(new Date('2026-12-31T20:00:00Z')), '2027-01-01');
});

test('cutoffInstant: IST midnight + HH:MM', () => {
  assert.equal(cutoffInstant('2026-12-10', '21:00').toISOString(), '2026-12-10T15:30:00.000Z');
  assert.equal(cutoffInstant('2026-12-10', '00:00').toISOString(), '2026-12-09T18:30:00.000Z');
  assert.equal(cutoffInstant('2026-12-10', '05:30').toISOString(), '2026-12-10T00:00:00.000Z');
  assert.equal(cutoffInstant('2026-12-10').toISOString(), '2026-12-10T15:30:00.000Z'); // default 21:00
  assert.equal(cutoffInstant('2026-12-10', 'junk').toISOString(), '2026-12-10T15:30:00.000Z');
});

test('isOverdue: boundary, status, earlier days', () => {
  const log = { status: 'ISSUED', date: '2026-12-10' };
  assert.equal(isOverdue(log, '21:00', new Date('2026-12-10T15:29:59Z')), false);
  assert.equal(isOverdue(log, '21:00', new Date('2026-12-10T15:30:00Z')), true);
  assert.equal(isOverdue({ ...log, status: 'COLLECTED' }, '21:00', new Date('2026-12-12T00:00:00Z')), false);
  assert.equal(isOverdue(log, '21:00', new Date('2026-12-11T01:00:00Z')), true);   // earlier day, still open
  assert.equal(isOverdue(log, undefined, new Date('2026-12-10T16:00:00Z')), true); // missing cutoff -> 21:00
  assert.equal(isOverdue(null, '21:00', new Date()), false);
});

test('validators', () => {
  for (const ok of ['00:00', '09:05', '21:00', '23:59']) assert.equal(isValidCutoff(ok), true, ok);
  for (const bad of ['24:00', '9:00', '21:60', '21', '', null, undefined, 2100]) assert.equal(isValidCutoff(bad), false, String(bad));
  assert.equal(isValidDate('2026-12-10'), true);
  assert.equal(isValidDate('2026-02-30'), false);
  assert.equal(isValidDate('2026-1-1'), false);
  assert.equal(isValidDate(undefined), false);
  assert.equal(formatDate('2026-12-10'), '10 Dec 2026');
});
