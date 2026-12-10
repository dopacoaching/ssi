// Login lockout, stored in the database so it holds across serverless instances
// (express-rate-limit's MemoryStore is per instance).
//
// State is keyed by account + client IP, not by account alone: an attacker hammering
// someone's account from their own address locks only themselves out, so they can't
// keep a real user (e.g. an admin) locked out of their own account.
//
// A locked attempt gets the same "Invalid credentials" reply as a wrong password, so
// the lock can't be used to tell which emails / reg numbers exist.
const { LoginLock } = require('../models/schemas');

const MAX_FAILED_LOGINS = 10;
const LOCK_MS = 15 * 60 * 1000;
const STATE_TTL_MS = 24 * 60 * 60 * 1000;   // forget idle counters after a day (TTL index on expiresAt)

const lockKey = (kind, accountId, ip) => `${kind}:${accountId}:${ip || 'unknown'}`;

async function isLocked(key) {
  const row = await LoginLock.findOne({ key }).select('lockUntil').lean();
  return !!row?.lockUntil && new Date(row.lockUntil).getTime() > Date.now();
}

// Atomic: increments `failed`; at MAX_FAILED_LOGINS sets lockUntil and resets the counter.
function recordFailure(key) {
  const now = Date.now();
  const reached = { $gte: [{ $add: [{ $ifNull: ['$failed', 0] }, 1] }, MAX_FAILED_LOGINS] };
  return LoginLock.updateOne({ key }, [
    { $set: {
      key,
      lockUntil: { $cond: [reached, new Date(now + LOCK_MS), { $ifNull: ['$lockUntil', null] }] },
      failed: { $cond: [reached, 0, { $add: [{ $ifNull: ['$failed', 0] }, 1] }] },
      expiresAt: new Date(now + STATE_TTL_MS),
    } },
  ], { upsert: true });
}

function clearFailures(key) {
  return LoginLock.deleteOne({ key });
}

// Drops every lock on an account (all IPs) — used when an admin resets its password.
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function clearAccount(kind, accountId) {
  return LoginLock.deleteMany({ key: { $regex: `^${escapeRe(`${kind}:${accountId}:`)}` } });
}

module.exports = { lockKey, isLocked, recordFailure, clearFailures, clearAccount, MAX_FAILED_LOGINS, LOCK_MS };
