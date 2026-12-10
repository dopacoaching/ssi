// Per-account login lockout state, stored in the database so it holds across
// serverless instances (express-rate-limit's MemoryStore is per instance).
const MAX_FAILED_LOGINS = 10;
const LOCK_MS = 15 * 60 * 1000;

const isLocked = (account) =>
  !!account.lockUntil && new Date(account.lockUntil).getTime() > Date.now();

// Atomic: increments failedLogins; at MAX_FAILED_LOGINS sets lockUntil and resets the counter.
function recordFailure(Model, id) {
  const reached = { $gte: [{ $add: [{ $ifNull: ['$failedLogins', 0] }, 1] }, MAX_FAILED_LOGINS] };
  return Model.updateOne({ _id: id }, [
    { $set: {
      lockUntil: { $cond: [reached, new Date(Date.now() + LOCK_MS), '$lockUntil'] },
      failedLogins: { $cond: [reached, 0, { $add: [{ $ifNull: ['$failedLogins', 0] }, 1] }] },
    } },
  ]);
}

function clearFailures(Model, account) {
  if (!account.failedLogins && !account.lockUntil) return Promise.resolve();
  return Model.updateOne({ _id: account.id }, { $set: { failedLogins: 0, lockUntil: null } });
}

module.exports = { isLocked, recordFailure, clearFailures, MAX_FAILED_LOGINS, LOCK_MS };
