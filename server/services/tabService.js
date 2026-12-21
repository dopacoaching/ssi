// Tab Tracker — pure date helpers (fixed IST +05:30, no DST).
const { IST_OFFSET_MS, istDate } = require('./fineService');

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

// Teachers may not issue or collect from this IST hour until midnight (user decision 2026-12-21).
const ENTRY_CLOSE_HOUR = 23;

// Strict YYYY-MM-DD that is also a real calendar day.
const isValidDate = (v) => {
  if (typeof v !== 'string' || !DATE_RE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};

// 'YYYY-MM-DD' of `now` in IST.
const todayIST = (now = new Date()) => istDate(now);

// True from 11:00 PM IST until midnight.
const entriesClosed = (now = new Date()) =>
  new Date(new Date(now).getTime() + IST_OFFSET_MS).getUTCHours() >= ENTRY_CLOSE_HOUR;

module.exports = { ENTRY_CLOSE_HOUR, isValidDate, todayIST, entriesClosed };
