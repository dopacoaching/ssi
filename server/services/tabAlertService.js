// Tab Tracker — lazy overdue sweep. No scheduler: callers invoke sweep() before reading
// notifications / the tracker overview. Safe to call concurrently (atomic claim + upsert).
const crypto = require('crypto');
const { TabLog, Campus, Batch, Student, User, Notification } = require('../models/schemas');
const { DEFAULT_CUTOFF, isOverdue, formatDate } = require('./tabService');

const THROTTLE_MS = 60 * 1000;
const CLAIM_STALE_MS = 5 * 60 * 1000;
let lastSweepStartedAt = 0;

const idStr = (v) => (v ? String(v) : null);

// Two instances upserting the same {userId, dedupeKey} at once: one insert loses with
// E11000 on the unique index; by then the document exists, so retrying updates it.
async function upsertWithRetry(filter, update) {
  try {
    return await Notification.findOneAndUpdate(filter, update, { upsert: true, new: true }).lean();
  } catch (err) {
    if (err && err.code === 11000) return Notification.findOneAndUpdate(filter, update, { upsert: true, new: true }).lean();
    throw err;
  }
}

// Rewrites a TAB_UNRETURNED notification's body from its current student list.
// Deletes it when the list is empty (every tablet came back).
async function refreshBody(notificationId) {
  const doc = await Notification.findById(notificationId).lean();
  if (!doc) return;
  const n = (doc.meta?.students || []).length;
  if (n === 0) { await Notification.deleteOne({ _id: doc._id }); return; }
  const cutoff = doc.meta?.cutoff || DEFAULT_CUTOFF;
  const dateLabel = doc.meta?.dateLabel || (doc.meta?.date ? formatDate(doc.meta.date) : '');
  await Notification.updateOne({ _id: doc._id }, {
    $set: { body: `${n} ${n === 1 ? 'tablet' : 'tablets'} not returned by ${cutoff} — ${doc.meta?.batchName || 'Batch'}, ${dateLabel}` },
  });
}

// A tablet came back (collected, or its issue was undone): take the student off that day's
// alert for every recipient, refresh the count, and drop alerts that are now empty.
async function resolveStudent({ batchId, date, studentId }) {
  const dedupeKey = `tab:${batchId}:${date}`;
  const docs = await Notification.find({ dedupeKey, 'meta.students.id': String(studentId) }).select('_id').lean();
  if (docs.length === 0) return;
  await Notification.updateMany({ _id: { $in: docs.map((d) => d._id) } }, { $pull: { 'meta.students': { id: String(studentId) } } });
  await Promise.all(docs.map((d) => refreshBody(d._id)));
}

async function runSweep(now) {
  const candidates = await TabLog.find({ status: 'ISSUED', alertedAt: null })
    .select('studentId batchId campusId date status assetTag').lean();
  if (candidates.length === 0) return 0;

  const campusIds = [...new Set(candidates.map((l) => idStr(l.campusId)).filter(Boolean))];
  const campuses = await Campus.find({ _id: { $in: campusIds } }).select('tabCutoffTime principalUserId').lean();
  const campusById = new Map(campuses.map((c) => [String(c._id), c]));
  const cutoffOf = (log) => (log.campusId && campusById.get(String(log.campusId))?.tabCutoffTime) || DEFAULT_CUTOFF;

  let overdue = candidates.filter((l) => isOverdue(l, cutoffOf(l), now));
  if (overdue.length === 0) return 0;

  // Deactivated students / batches are hidden from the tracker, so an alert about them could
  // never be cleared from the UI: leave their logs out of alerts.
  const [activeStudents, activeBatches] = await Promise.all([
    Student.find({ _id: { $in: [...new Set(overdue.map((l) => String(l.studentId)))] }, isActive: true }).select('_id').lean(),
    Batch.find({ _id: { $in: [...new Set(overdue.map((l) => String(l.batchId)))] }, isActive: true }).select('_id').lean(),
  ]);
  const okStudents = new Set(activeStudents.map((s) => String(s._id)));
  const okBatches = new Set(activeBatches.map((b) => String(b._id)));
  overdue = overdue.filter((l) => okStudents.has(String(l.studentId)) && okBatches.has(String(l.batchId)));
  if (overdue.length === 0) return 0;

  // Claim, notify, then mark alerted — in that order, so a failure part-way never leaves a
  // log marked "alerted" without its notification. A claim is released on failure; a claim
  // left by a crashed/frozen instance is taken over once it is CLAIM_STALE_MS old.
  const token = crypto.randomBytes(12).toString('hex');
  await TabLog.updateMany(
    {
      _id: { $in: overdue.map((l) => l._id) },
      status: 'ISSUED',
      alertedAt: null,
      $or: [{ alertClaim: null }, { alertClaimedAt: null }, { alertClaimedAt: { $lt: new Date(now.getTime() - CLAIM_STALE_MS) } }],
    },
    { $set: { alertClaim: token, alertClaimedAt: now } },
  );
  const claimed = await TabLog.find({ alertClaim: token }).select('studentId batchId campusId date assetTag').lean();
  if (claimed.length === 0) return 0;

  try {
    await notifyClaimed(claimed, campusById);
  } catch (err) {
    await TabLog.updateMany({ alertClaim: token, alertedAt: null }, { $set: { alertClaim: null, alertClaimedAt: null } })
      .catch((e) => console.error('[tab-sweep] release claim', e.message));
    throw err;
  }
  await TabLog.updateMany({ alertClaim: token }, { $set: { alertedAt: now } });

  // A tablet collected (or its issue undone) while we held the claim was never resolved by
  // collect/undo (alertedAt wasn't set yet), so take it back off the alert we just wrote.
  const stillOut = new Set((await TabLog.find({ alertClaim: token, status: 'ISSUED' }).select('_id').lean()).map((l) => String(l._id)));
  await Promise.all(claimed.filter((l) => !stillOut.has(String(l._id))).map((l) =>
    resolveStudent({ batchId: String(l.batchId), date: l.date, studentId: String(l.studentId) })));
  return claimed.length;
}

// Upserts one notification per recipient per (batch, date) for the claimed logs.
async function notifyClaimed(claimed, campusById) {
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
  for (const c of campusById.values()) if (c.principalUserId) wanted.add(String(c.principalUserId));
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
      const doc = await upsertWithRetry({ userId, dedupeKey },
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
            'meta.cutoff': cutoff,
            'meta.dateLabel': formatDate(g.date),
          },
        });
      await refreshBody(doc._id);
    }
  }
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

module.exports = { sweep, resetThrottle, resolveStudent };
