// Tab Tracker — pure date / overdue helpers (fixed IST +05:30, no DST).
const { IST_OFFSET_MS, istDate } = require('./fineService');

const DEFAULT_CUTOFF = '21:00';
const CUTOFF_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const isValidCutoff = (v) => typeof v === 'string' && CUTOFF_RE.test(v);

// Strict YYYY-MM-DD that is also a real calendar day.
const isValidDate = (v) => {
  if (typeof v !== 'string' || !DATE_RE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};

// 'YYYY-MM-DD' of `now` in IST.
const todayIST = (now = new Date()) => istDate(now);

// The instant (UTC Date) when `cutoffTime` (IST) occurs on IST day `date`.
const cutoffInstant = (date, cutoffTime = DEFAULT_CUTOFF) => {
  const time = isValidCutoff(cutoffTime) ? cutoffTime : DEFAULT_CUTOFF;
  const [h, m] = time.split(':').map(Number);
  const istMidnightUtc = new Date(`${date}T00:00:00Z`).getTime() - IST_OFFSET_MS;
  return new Date(istMidnightUtc + (h * 60 + m) * 60 * 1000);
};

const isOverdue = (log, cutoffTime = DEFAULT_CUTOFF, now = new Date()) =>
  !!log && log.status === 'ISSUED' && new Date(now).getTime() >= cutoffInstant(log.date, cutoffTime).getTime();

// Human-friendly "10 Dec 2026" from 'YYYY-MM-DD'.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const formatDate = (date) => {
  const [y, m, d] = date.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
};

module.exports = {
  DEFAULT_CUTOFF, isValidCutoff, isValidDate, todayIST, cutoffInstant, isOverdue, formatDate,
};
