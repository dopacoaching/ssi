// Tab Tracker — lazy overdue sweep. No scheduler: callers invoke sweep() before reading
// notifications / the tracker overview. Safe to call concurrently (atomic claim + upsert).
const crypto = require('crypto');
const { TabLog, Campus, Batch, Student, User, Notification } = require('../models/schemas');
const { DEFAULT_CUTOFF, isOverdue, formatDate } = require('./tabService');

const THROTTLE_MS = 60 * 1000;
let lastSweepStartedAt = 0;

const idStr = (v) => (v ? String(v) : null);

async function runSweep(now) {
  const candidates = await TabLog.find({ status: 'ISSUED', alertedAt: null })
    .select('studentId batchId campusId date status assetTag').lean();
  if (candidates.length === 0) return 0;

  const campusIds = [...new Set(candidates.map((l) => idStr(l.campusId)).filter(Boolean))];
  const campuses = await Campus.find({ _id: { $in: campusIds } }).select('tabCutoffTime principalUserId').lean();
  const campusById = new Map(campuses.map((c) => [String(c._id), c]));
  const cutoffOf = (log) => (log.campusId && campusById.get(String(log.campusId))?.tabCutoffTime) || DEFAULT_CUTOFF;

  const overdue = candidates.filter((l) => isOverdue(l, cutoffOf(l), now));
  if (overdue.length === 0) return 0;

  const token = crypto.randomBytes(12).toString('hex');
  await TabLog.updateMany(
    { _id: { $in: overdue.map((l) => l._id) }, alertedAt: null },
    { $set: { alertedAt: now, alertClaim: token } },
  );
  const claimed = await TabLog.find({ alertClaim: token }).select('studentId batchId campusId date assetTag').lean();
  if (claimed.length === 0) return 0;

  const batchIds = [...new Set(claimed.map((l) => String(l.batchId)))];
  const studentIds = [...new Set(claimed.map((l) => String(l.studentId)))];
  const [batches, students, admins] = await Promise.all([
    Batch.find({ _id: { $in: batchIds } }).select('name campusId classTeacherId').lean(),
    Student.find({ _id: { $in: studentIds } }).select('fullName regNumber').lean(),
    User.find({ role: 'ADMIN', isActive: true }).select('_id').lean(),
  ]);
  const batchById = new Map(batches.map((b) => [String(b._id), b]));
  const studentById = new Map(students.map((s) => [String(s._id), s]));
  const adminIds = admins.map((a) => String(a._id));

  // Only active users may receive alerts.
  const wanted = new Set();
  for (const b of batches) if (b.classTeacherId) wanted.add(String(b.classTeacherId));
  for (const c of campuses) if (c.principalUserId) wanted.add(String(c.principalUserId));
  const activeUsers = wanted.size
    ? await User.find({ _id: { $in: [...wanted] }, isActive: true }).select('_id').lean()
    : [];
  const activeSet = new Set(activeUsers.map((u) => String(u._id)));

  const groups = new Map();
  for (const l of claimed) {
    const key = `${l.batchId}|${l.date}`;
    if (!groups.has(key)) groups.set(key, { batchId: String(l.batchId), date: l.date, campusId: idStr(l.campusId), logs: [] });
    groups.get(key).logs.push(l);
  }

  for (const g of groups.values()) {
    const batch = batchById.get(g.batchId);
    const campus = g.campusId ? campusById.get(g.campusId) : null;
    const cutoff = (campus && campus.tabCutoffTime) || DEFAULT_CUTOFF;
    const recipients = new Set(adminIds);
    if (batch?.classTeacherId && activeSet.has(String(batch.classTeacherId))) recipients.add(String(batch.classTeacherId));
    if (campus?.principalUserId && activeSet.has(String(campus.principalUserId))) recipients.add(String(campus.principalUserId));

    const batchName = batch?.name || 'Batch';
    const studentsMeta = g.logs.map((l) => {
      const s = studentById.get(String(l.studentId));
      return { id: String(l.studentId), fullName: s?.fullName || '', regNumber: s?.regNumber || '', assetTag: l.assetTag || '' };
    });
    const dedupeKey = `tab:${g.batchId}:${g.date}`;

    for (const userId of recipients) {
      // $addToSet on whole objects: re-claims of the same student/tag don't duplicate.
      const doc = await Notification.findOneAndUpdate(
        { userId, dedupeKey },
        {
          $setOnInsert: { type: 'TAB_UNRETURNED', link: `/tabs?batchId=${g.batchId}&filter=PENDING` },
          $addToSet: { 'meta.students': { $each: studentsMeta } },
          $set: {
            readAt: null,
            title: `Tablets not returned — ${batchName}`,
            'meta.batchId': g.batchId,
            'meta.batchName': batchName,
            'meta.campusId': g.campusId,
            'meta.date': g.date,
          },
        },
        { upsert: true, new: true },
      ).lean();
      const n = (doc?.meta?.students || []).length;
      await Notification.updateOne({ _id: doc._id }, {
        $set: { body: `${n} ${n === 1 ? 'tablet' : 'tablets'} not returned by ${cutoff} — ${batchName}, ${formatDate(g.date)}` },
      });
    }
  }
  return claimed.length;
}

// Never throws; a failed sweep must not fail the request that triggered it.
async function sweep(now = new Date()) {
  const t = now.getTime();
  if (t - lastSweepStartedAt < THROTTLE_MS && t >= lastSweepStartedAt) return 0;
  lastSweepStartedAt = t;
  try {
    return await runSweep(now);
  } catch (err) {
    console.error('[tab-sweep]', err.message);
    return 0;
  }
}

// Test hook: forget the throttle.
const resetThrottle = () => { lastSweepStartedAt = 0; };

module.exports = { sweep, resetThrottle };
