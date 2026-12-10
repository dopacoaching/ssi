const { User, Batch, normalize } = require('./schemas');
const { clearAccount } = require('../utils/loginLock');
const { orNotFound } = require('../utils/errors');
const campusModel = require('./campusModel');

const STAFF_ROLES = ['TEACHER', 'LIBRARIAN'];

// Case-insensitive, anchored, regex-escaped match (no data migration needed).
const findByEmail = (email) => {
  const escaped = String(email).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return User.findOne({ email: new RegExp(`^${escaped}$`, 'i') }).lean().then(normalize);
};

const findById = (id) =>
  User.findById(id).lean().then(normalize);

const create = (data) =>
  User.create(data).then((doc) => normalize(doc.toObject()));

const findAll = () =>
  User.find()
    .select('email name role batchIds isActive libraryCampusId createdAt')
    .lean()
    .then(normalize);

// A password change or deactivation revokes existing refresh tokens (tokenVersion bump)
// and clears any login lockout when the password changes.
const update = (id, data) => {
  const set = { ...data };
  const revoke = set.password !== undefined || set.isActive === false;
  const upd = revoke ? { $set: set, $inc: { tokenVersion: 1 } } : set;
  return User.findByIdAndUpdate(id, upd, { new: true }).lean().then(normalize).then(orNotFound('User'))
    .then(async (u) => {
      if (set.password !== undefined) await clearAccount('User', id).catch((e) => console.error('[lock] clear', e.message));
      // Class teacher must stay an active TEACHER assigned to the batch: clear any batch this
      // user no longer qualifies for (taken off the batch, deactivated, or role changed).
      if (set.batchIds !== undefined || set.isActive !== undefined || set.role !== undefined) {
        const keep = u.isActive && u.role === 'TEACHER' ? (u.batchIds || []) : [];
        await Batch.updateMany({ classTeacherId: id, _id: { $nin: keep } }, { $set: { classTeacherId: null } });
      }
      return u;
    });
};

// Client-facing staff shape (no password), with the library campus stitched on.
async function toStaff(users) {
  const campuses = await campusModel.summariesByIds(users.map((u) => u.libraryCampusId));
  return users.map((u) => ({
    id: u.id,
    email: u.email,
    name: u.name,
    role: u.role,
    batchIds: u.role === 'LIBRARIAN' ? [] : (u.batchIds || []),
    libraryCampusId: u.libraryCampusId || null,
    libraryCampus: (u.libraryCampusId && campuses.get(String(u.libraryCampusId))) || null,
    isActive: u.isActive,
    createdAt: u.createdAt,
  }));
}

const findAllStaff = async () => {
  const users = await User.find({ role: { $in: STAFF_ROLES } })
    .select('email name role batchIds isActive libraryCampusId createdAt')
    .sort({ name: 1 })
    .lean()
    .then(normalize);
  return toStaff(users);
};

module.exports = { findByEmail, findById, create, findAll, update, toStaff, findAllStaff, STAFF_ROLES };
