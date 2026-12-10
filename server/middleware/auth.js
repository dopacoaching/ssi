const jwt = require('jsonwebtoken');
const { unauthorized, forbidden } = require('../views/response');
const { logError } = require('../utils/audit');
const { User, Student } = require('../models/schemas');

// Verifies the access token, then re-reads the account so a deactivation, password
// reset (tokenVersion bump) or batch reassignment takes effect on the next request
// instead of when the 15-minute token expires. Role, batches and library campus come
// from the database, not the token.
async function verifyToken(req, res, next) {
  const token = req.cookies?.accessToken;
  if (!token) return unauthorized(res, 'Not authenticated');

  let payload;
  try {
    payload = jwt.verify(token, process.env.JWT_SECRET);
  } catch {
    return unauthorized(res, 'Invalid or expired token');
  }

  try {
    const isStudent = payload.role === 'STUDENT';
    const account = isStudent
      ? await Student.findById(payload.id).select('fullName batchId isActive tokenVersion').lean()
      : await User.findById(payload.id).select('name role batchIds libraryCampusId isActive tokenVersion').lean();
    if (!account || !account.isActive) return unauthorized(res, 'Account not found');
    if ((account.tokenVersion || 0) !== (payload.tv || 0)) return unauthorized(res, 'Session expired');

    req.user = isStudent
      ? { ...payload, id: String(account._id), role: 'STUDENT', name: account.fullName,
          batchIds: account.batchId ? [String(account.batchId)] : [], libraryCampusId: null }
      : { ...payload, id: String(account._id), role: account.role, name: account.name,
          batchIds: (account.batchIds || []).map(String),
          libraryCampusId: account.libraryCampusId ? String(account.libraryCampusId) : null };
    next();
  } catch (err) {
    next(err);
  }
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!roles.includes(req.user?.role)) {
      logError(req, 403, `Role "${req.user?.role}" attempted to access route restricted to [${roles.join(', ')}] — ${req.method} ${req.originalUrl}`);
      return forbidden(res, 'Insufficient permissions');
    }
    next();
  };
}

module.exports = { verifyToken, requireRole };
