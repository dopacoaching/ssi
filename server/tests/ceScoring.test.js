// Attendance scoring with medically certified leave. Run from server/:  node --test tests/ceScoring.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const { computeAttendanceScore, resolveMedCertDays } = require('../utils/ceScoring');

test('attendance: only uncertified leave days cost marks', () => {
  assert.equal(computeAttendanceScore(0, 0), 3);
  assert.equal(computeAttendanceScore(1, 0), 2);
  assert.equal(computeAttendanceScore(1.5, 0), 1.5);
  assert.equal(computeAttendanceScore(3, 0), 0);
  assert.equal(computeAttendanceScore(5, 0), 0);
  assert.equal(computeAttendanceScore(4, 2), 1);   // 4 leave, 2 certified → 2 uncertified
  assert.equal(computeAttendanceScore(4, 4), 3);   // all certified
  assert.equal(computeAttendanceScore(2.5, 1), 1.5);
  assert.equal(computeAttendanceScore(0.3, 0.1), 2.8); // float noise rounded away
  assert.equal(computeAttendanceScore(2), 1);      // medCertDays defaults to 0
});

test('resolveMedCertDays: new field, legacy flag, clamping', () => {
  assert.equal(resolveMedCertDays({ leaveDays: 4, medCertDays: 2 }), 2);
  assert.equal(resolveMedCertDays({ leaveDays: 4, medCertDays: 0, hasMedCert: true }), 0); // field wins once set
  assert.equal(resolveMedCertDays({ leaveDays: 4, hasMedCert: true }), 4);   // legacy tick = all certified
  assert.equal(resolveMedCertDays({ leaveDays: 4, hasMedCert: false }), 0);
  assert.equal(resolveMedCertDays({ leaveDays: 4 }), 0);
  assert.equal(resolveMedCertDays({ leaveDays: 2, medCertDays: 5 }), 2);    // clamped to leave
  assert.equal(resolveMedCertDays({ leaveDays: 2, medCertDays: -1 }), 0);
});
