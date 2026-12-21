// Tab Tracker date helpers. Run from server/:  node --test tests/tabService.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { todayIST, isValidDate, entriesClosed } = require('../services/tabService');

test('todayIST: rolls over at 18:30 UTC', () => {
  assert.equal(todayIST(new Date('2026-12-10T18:29:59Z')), '2026-12-10');
  assert.equal(todayIST(new Date('2026-12-10T18:30:00Z')), '2026-12-11');
  assert.equal(todayIST(new Date('2026-12-31T20:00:00Z')), '2027-01-01');
});

test('entriesClosed: from 11 PM IST until midnight', () => {
  assert.equal(entriesClosed(new Date('2026-12-10T17:29:59Z')), false); // 10:59:59 PM IST
  assert.equal(entriesClosed(new Date('2026-12-10T17:30:00Z')), true);  // 11:00 PM IST
  assert.equal(entriesClosed(new Date('2026-12-10T18:29:59Z')), true);  // 11:59:59 PM IST
  assert.equal(entriesClosed(new Date('2026-12-10T18:30:00Z')), false); // midnight IST, new day
  assert.equal(entriesClosed(new Date('2026-12-10T05:30:00Z')), false); // 11:00 AM IST
});

test('isValidDate', () => {
  assert.equal(isValidDate('2026-12-10'), true);
  assert.equal(isValidDate('2026-02-30'), false);
  assert.equal(isValidDate('2026-1-1'), false);
  assert.equal(isValidDate(undefined), false);
});
