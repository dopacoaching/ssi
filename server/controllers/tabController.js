const mongoose = require('mongoose');
const { Student, Batch, Campus, Tablet, TabLog, containsInsensitive } = require('../models/schemas');
const { sweep, resolveStudent } = require('../services/tabAlertService');
const { DEFAULT_CUTOFF, isValidDate, todayIST, isOverdue } = require('../services/tabService');
const { logAudit } = require('../utils/audit');
const { ok, created, badRequest, forbidden, notFound } = require('../views/response');

// A tablet that already triggered an overdue alert is back: update that alert.
// Best effort — a failure here must not undo the collection itself.
async function resolveAlerts(logs) {
  const alerted = logs.filter((l) => l && l.alertedAt);
  if (alerted.length === 0) return;
  await Promise.all(alerted.map((l) =>
    resolveStudent({ batchId: String(l.batchId), date: l.date, studentId: String(l.studentId) })
      .catch((e) => console.error('[tabs] resolve alert', e.message))));
}

const MAX_IDS = 500;
const MAX_TEXT = 100;
const ASSET_TAG_RE = /^[A-Z0-9\-_/ ]+$/;
const NOT_IN_SCOPE = 'Not in your batches';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const isAdmin = (req) => req.user.role === 'ADMIN';
const teacherBatches = (req) => new Set((req.user.batchIds || []).map(String));
const canSeeBatch = (req, batchId) => isAdmin(req) || teacherBatches(req).has(String(batchId));
const str = (v) => (v == null ? null : String(v));
const iso = (d) => (d ? new Date(d).toISOString() : null);

// Validates a studentIds array -> { ids } (de-duplicated, order kept) or { error }.
function parseIds(raw, label = 'studentIds') {
  if (!Array.isArray(raw) || raw.length === 0) return { error: `${label} must be a non-empty array` };
  if (raw.length > MAX_IDS) return { error: `At most ${MAX_IDS} students per request` };
  const seen = new Set();
  const ids = [];
  for (const v of raw) {
    if (typeof v !== 'string' || !mongoose.isValidObjectId(v)) return { error: 'Invalid student id' };
    if (!seen.has(v)) { seen.add(v); ids.push(v); }
  }
  return { ids };
}

// Optional text field: returns { value } | { error }. Undefined -> { value: undefined }.
function textField(body, key, label) {
  if (body[key] === undefined) return { value: undefined };
  if (body[key] !== null && typeof body[key] !== 'string') return { error: `${label} must be text` };
  const v = (body[key] || '').trim();
  if (v.length > MAX_TEXT) return { error: `${label} must be ${MAX_TEXT} characters or fewer` };
  return { value: v };
}

// Map<campusId, cutoffTime>
async function cutoffMap(campusIds) {
  const unique = [...new Set(campusIds.filter(Boolean).map(String))];
  if (!unique.length) return new Map();
  const rows = await Campus.find({ _id: { $in: unique } }).select('tabCutoffTime').lean();
  return new Map(rows.map((c) => [String(c._id), c.tabCutoffTime || DEFAULT_CUTOFF]));
}

function logView(log, cutoffs, now) {
  const cutoff = (log.campusId && cutoffs.get(String(log.campusId))) || DEFAULT_CUTOFF;
  return {
    id: String(log._id), studentId: String(log.studentId), date: log.date, status: log.status, assetTag: log.assetTag || '',
    issuedAt: iso(log.issuedAt),
    issuedBy: log.issuedBy ? { id: log.issuedBy.id, name: log.issuedBy.name } : { id: '', name: '' },
    collectedAt: iso(log.collectedAt),
    collectedBy: log.collectedBy && log.collectedBy.id ? { id: log.collectedBy.id, name: log.collectedBy.name } : null,
    overdue: isOverdue(log, cutoff, now),
    alertedAt: iso(log.alertedAt),
  };
}

const actor = (req) => ({ id: String(req.user.id), name: req.user.name || '' });

function auditList(tags) {
  const shown = tags.slice(0, 20).join(', ');
  return tags.length > 20 ? `${shown} (+${tags.length - 20} more)` : shown;
}

// Students + their batches for a request: Map<id, student>, Map<batchId, batch>.
async function loadStudents(ids) {
  const students = await Student.find({ _id: { $in: ids } }).select('fullName regNumber batchId isActive isDayScholar').lean();
  const batchIds = [...new Set(students.map((s) => String(s.batchId)))];
  const batches = await Batch.find({ _id: { $in: batchIds } }).select('name campusId isActive').lean();
  return {
    byId: new Map(students.map((s) => [String(s._id), s])),
    batchById: new Map(batches.map((b) => [String(b._id), b])),
  };
}

// Returns an error string if `studentId` can't hold a tablet, else null.
async function checkAssignable(req, studentId, excludeTabletId = null) {
  if (typeof studentId !== 'string' || !mongoose.isValidObjectId(studentId)) return 'Invalid student';
  const s = await Student.findById(studentId).select('fullName batchId isActive isDayScholar').lean();
  if (!s || !s.isActive) return 'Student not found';
  if (!canSeeBatch(req, s.batchId)) return NOT_IN_SCOPE;
  if (s.isDayScholar) return 'Student is a day scholar';
  const filter = { studentId: s._id };
  if (excludeTabletId) filter._id = { $ne: excludeTabletId };
  const existing = await Tablet.findOne(filter).select('assetTag').lean();
  if (existing) return `Student already has tablet ${existing.assetTag}`;
  return null;
}

// ---------------------------------------------------------------------------
// GET /overview
// ---------------------------------------------------------------------------

async function overview(req, res) {
  await sweep();
  const now = new Date();
  const today = todayIST(now);
  const date = req.query.date === undefined || req.query.date === '' ? today : req.query.date;
  if (!isValidDate(date)) return badRequest(res, 'date must be YYYY-MM-DD');
  if (date > today) return badRequest(res, 'date cannot be in the future');

  const { batchId, campusId } = req.query;
  if (batchId && !mongoose.isValidObjectId(batchId)) return badRequest(res, 'Invalid batch');
  if (campusId && !mongoose.isValidObjectId(campusId)) return badRequest(res, 'Invalid campus');
  if (batchId && !canSeeBatch(req, batchId)) return forbidden(res, NOT_IN_SCOPE);

  const batchFilter = { isActive: true };
  if (!isAdmin(req)) batchFilter._id = { $in: [...teacherBatches(req)].filter((i) => mongoose.isValidObjectId(i)) };
  const allBatches = await Batch.find(batchFilter).select('name campusId').sort({ name: 1 }).lean();

  const campusRows = await Campus.find({ _id: { $in: allBatches.map((b) => b.campusId).filter(Boolean) }, isActive: true })
    .select('name code tabCutoffTime').sort({ name: 1 }).lean();
  const cutoffs = new Map(campusRows.map((c) => [String(c._id), c.tabCutoffTime || DEFAULT_CUTOFF]));
  const scope = {
    batches: allBatches.map((b) => ({ id: String(b._id), name: b.name, campusId: str(b.campusId) })),
    campuses: campusRows.map((c) => ({ id: String(c._id), name: c.name, code: c.code, tabCutoffTime: c.tabCutoffTime || DEFAULT_CUTOFF })),
  };

  let batches = allBatches;
  if (batchId) {
    batches = batches.filter((b) => String(b._id) === batchId);
    if (!batches.length) return notFound(res, 'Batch not found');
  }
  if (campusId) batches = batches.filter((b) => str(b.campusId) === campusId);
  const batchById = new Map(batches.map((b) => [String(b._id), b]));

  const students = batches.length
    ? await Student.find({ batchId: { $in: batches.map((b) => b._id) }, isActive: true })
        .select('fullName regNumber photo batchId isDayScholar').lean()
    : [];
  const studentIds = students.map((s) => s._id);
  const [tablets, logs] = studentIds.length
    ? await Promise.all([
        Tablet.find({ studentId: { $in: studentIds }, isActive: true }).select('assetTag serialNumber model studentId').lean(),
        TabLog.find({ studentId: { $in: studentIds }, $or: [{ date }, { status: 'ISSUED' }] }).lean(),
      ])
    : [[], []];
  const logCutoffs = await cutoffMap(logs.map((l) => l.campusId));
  const tabletByStudent = new Map(tablets.map((t) => [String(t.studentId), t]));
  const dayLogByStudent = new Map();
  const openLogByStudent = new Map();
  for (const l of logs) {
    const k = String(l.studentId);
    if (l.date === date) dayLogByStudent.set(k, l);
    if (l.status === 'ISSUED') {
      const cur = openLogByStudent.get(k);
      if (!cur || l.date > cur.date) openLogByStudent.set(k, l);
    }
  }

  const counts = { total: students.length, eligible: 0, issued: 0, collected: 0, pending: 0, overdue: 0, dayScholars: 0, noTab: 0 };
  const rows = students.map((s) => {
    const k = String(s._id);
    const batch = batchById.get(String(s.batchId));
    const tablet = tabletByStudent.get(k) || null;
    const dayLog = dayLogByStudent.get(k) || null;
    const openLog = openLogByStudent.get(k) || null;
    const dayView = dayLog ? logView(dayLog, logCutoffs, now) : null;
    const openView = openLog ? (openLog === dayLog ? dayView : logView(openLog, logCutoffs, now)) : null;

    let category;
    if (openLog) category = 'ISSUED';
    else if (dayLog && dayLog.status === 'COLLECTED') category = 'COLLECTED';
    else if (s.isDayScholar) category = 'DAY_SCHOLAR';
    else if (!tablet) category = 'NO_TAB';
    else category = 'NOT_ISSUED';

    // Day-scholar / no-tab counts follow the row category, so they match the filter pill.
    if (category === 'DAY_SCHOLAR') counts.dayScholars++;
    else if (category === 'NO_TAB') counts.noTab++;
    if (!s.isDayScholar && tablet) counts.eligible++;
    if (dayLog) { counts.issued++; if (dayLog.status === 'COLLECTED') counts.collected++; }
    if (openView) { counts.pending++; if (openView.overdue) counts.overdue++; }

    return {
      id: k, fullName: s.fullName, regNumber: s.regNumber, photo: s.photo || null,
      batchId: String(s.batchId), batchName: batch ? batch.name : '', campusId: batch ? str(batch.campusId) : null,
      cutoffTime: (batch && batch.campusId && cutoffs.get(String(batch.campusId))) || DEFAULT_CUTOFF,
      isDayScholar: !!s.isDayScholar,
      tablet: tablet ? { id: String(tablet._id), assetTag: tablet.assetTag, serialNumber: tablet.serialNumber || '', model: tablet.model || '' } : null,
      dayLog: dayView, openLog: openView, category,
    };
  });
  rows.sort((a, b) => a.batchName.localeCompare(b.batchName) || a.regNumber.localeCompare(b.regNumber, undefined, { numeric: true }));

  return ok(res, { date, today, scope, counts, students: rows });
}

// ---------------------------------------------------------------------------
// POST /issue
// ---------------------------------------------------------------------------

async function issue(req, res) {
  const parsed = parseIds((req.body || {}).studentIds);
  if (parsed.error) return badRequest(res, parsed.error);
  const now = new Date();
  const today = todayIST(now);

  const { byId, batchById } = await loadStudents(parsed.ids);
  const [tablets, logs] = await Promise.all([
    Tablet.find({ studentId: { $in: parsed.ids }, isActive: true }).select('assetTag studentId').lean(),
    TabLog.find({ studentId: { $in: parsed.ids }, $or: [{ date: today }, { status: 'ISSUED' }] }).select('studentId date status').lean(),
  ]);
  const tabletByStudent = new Map(tablets.map((t) => [String(t.studentId), t]));
  const logsByStudent = new Map();
  for (const l of logs) {
    const k = String(l.studentId);
    if (!logsByStudent.has(k)) logsByStudent.set(k, []);
    logsByStudent.get(k).push(l);
  }

  const skipped = [];
  const toCreate = [];
  for (const id of parsed.ids) {
    const s = byId.get(id);
    const batch = s && batchById.get(String(s.batchId));
    if (!s || !s.isActive || !batch || !batch.isActive) { skipped.push({ studentId: id, reason: 'Student not found' }); continue; }
    const skip = (reason) => skipped.push({ studentId: id, fullName: s.fullName, reason });
    if (!canSeeBatch(req, s.batchId)) { skip(NOT_IN_SCOPE); continue; }
    if (s.isDayScholar) { skip('Day scholar'); continue; }
    const tablet = tabletByStudent.get(id);
    if (!tablet) { skip('No tablet assigned'); continue; }
    const mine = logsByStudent.get(id) || [];
    if (mine.some((l) => l.status === 'ISSUED' && l.date !== today)) { skip('Previous tablet not collected yet'); continue; }
    if (mine.some((l) => l.date === today)) { skip('Already issued today'); continue; }
    toCreate.push({ s, batch, tablet });
  }

  const by = actor(req);
  const cutoffs = await cutoffMap(toCreate.map((x) => x.batch.campusId));
  const results = await Promise.all(toCreate.map(async ({ s, batch, tablet }) => {
    try {
      const doc = await TabLog.create({
        studentId: s._id, tabletId: tablet._id, assetTag: tablet.assetTag, batchId: s.batchId,
        campusId: batch.campusId || null, date: today, status: 'ISSUED', issuedAt: now, issuedBy: by,
      });
      return { log: doc.toObject() };
    } catch (err) {
      if (err && err.code === 11000) return { skip: { studentId: String(s._id), fullName: s.fullName, reason: 'Already issued today' } };
      throw err;
    }
  }));
  const issued = [];
  for (const r of results) {
    if (r.log) issued.push(logView(r.log, cutoffs, now));
    else skipped.push(r.skip);
  }

  if (issued.length) {
    await logAudit(req, 'TAB_ISSUE', 'TabLog', '', `Issued ${issued.length} tablet${issued.length === 1 ? '' : 's'}: ${auditList(issued.map((l) => l.assetTag))}`);
  }
  return ok(res, { issued, skipped });
}

// ---------------------------------------------------------------------------
// POST /collect
// ---------------------------------------------------------------------------

async function collect(req, res) {
  const parsed = parseIds((req.body || {}).studentIds);
  if (parsed.error) return badRequest(res, parsed.error);
  const now = new Date();

  const { byId } = await loadStudents(parsed.ids);
  const open = await TabLog.find({ studentId: { $in: parsed.ids }, status: 'ISSUED' }).lean();
  const openByStudent = new Map();
  for (const l of open) {
    const k = String(l.studentId);
    const cur = openByStudent.get(k);
    if (!cur || l.date < cur.date) openByStudent.set(k, l);
  }

  const skipped = [];
  const targets = [];
  for (const id of parsed.ids) {
    const s = byId.get(id);
    if (!s) { skipped.push({ studentId: id, reason: 'Student not found' }); continue; }
    if (!canSeeBatch(req, s.batchId)) { skipped.push({ studentId: id, fullName: s.fullName, reason: NOT_IN_SCOPE }); continue; }
    const log = openByStudent.get(id);
    if (!log) { skipped.push({ studentId: id, fullName: s.fullName, reason: 'No tablet out' }); continue; }
    targets.push({ s, log });
  }

  const by = actor(req);
  const results = await Promise.all(targets.map(async ({ s, log }) => {
    const updated = await TabLog.findOneAndUpdate(
      { _id: log._id, status: 'ISSUED' },
      { $set: { status: 'COLLECTED', collectedAt: now, collectedBy: by } },
      { new: true },
    ).lean();
    return updated ? { log: updated } : { skip: { studentId: String(s._id), fullName: s.fullName, reason: 'No tablet out' } };
  }));
  const cutoffs = await cutoffMap(results.filter((r) => r.log).map((r) => r.log.campusId));
  const collected = [];
  for (const r of results) {
    if (r.log) collected.push(logView(r.log, cutoffs, now));
    else skipped.push(r.skip);
  }

  await resolveAlerts(results.filter((r) => r.log).map((r) => r.log));

  if (collected.length) {
    await logAudit(req, 'TAB_COLLECT', 'TabLog', '', `Collected ${collected.length} tablet${collected.length === 1 ? '' : 's'}: ${auditList(collected.map((l) => l.assetTag))}`);
  }
  return ok(res, { collected, skipped });
}

// ---------------------------------------------------------------------------
// POST /logs/:id/undo
// ---------------------------------------------------------------------------

async function undo(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) return notFound(res, 'Log not found');
  const action = (req.body || {}).action;
  if (action !== 'issue' && action !== 'collect') return badRequest(res, "action must be 'issue' or 'collect'");
  const log = await TabLog.findById(req.params.id).lean();
  if (!log) return notFound(res, 'Log not found');

  const student = await Student.findById(log.studentId).select('fullName batchId').lean();
  const scopeBatch = student ? student.batchId : log.batchId;
  if (!canSeeBatch(req, scopeBatch)) return forbidden(res, NOT_IN_SCOPE);

  const now = new Date();
  const today = todayIST(now);
  const who = student ? student.fullName : String(log.studentId);

  if (action === 'issue') {
    const msg = 'Only a tablet issued today and not yet collected can be undone';
    if (log.status !== 'ISSUED' || log.date !== today) return badRequest(res, msg);
    const r = await TabLog.deleteOne({ _id: log._id, status: 'ISSUED', date: today });
    if (r.deletedCount === 0) return badRequest(res, msg);
    await resolveAlerts([log]);
    await logAudit(req, 'TAB_UNDO_ISSUE', 'TabLog', String(log._id), `Undid issue of tablet ${log.assetTag} to ${who} (${log.date})`);
    return ok(res, { deleted: true });
  }

  const msg = 'Only a tablet issued and collected today can be un-collected';
  if (log.status !== 'COLLECTED' || log.date !== today) return badRequest(res, msg);
  const other = await TabLog.exists({ studentId: log.studentId, status: 'ISSUED', _id: { $ne: log._id } });
  if (other) return badRequest(res, 'Student has another tablet out');
  const updated = await TabLog.findOneAndUpdate(
    { _id: log._id, status: 'COLLECTED', date: today },
    // The tablet is out again: clear the alert state so the sweep re-alerts if it is still overdue
    // (its earlier alert entry was removed when it was collected).
    { $set: { status: 'ISSUED', collectedAt: null, collectedBy: null, alertedAt: null, alertClaim: null, alertClaimedAt: null } },
    { new: true },
  ).lean();
  if (!updated) return badRequest(res, msg);
  await logAudit(req, 'TAB_UNDO_COLLECT', 'TabLog', String(log._id), `Undid collection of tablet ${log.assetTag} from ${who} (${log.date})`);
  const cutoffs = await cutoffMap([updated.campusId]);
  return ok(res, logView(updated, cutoffs, now));
}

// ---------------------------------------------------------------------------
// PATCH /students/day-scholar
// ---------------------------------------------------------------------------

async function setDayScholar(req, res) {
  const body = req.body || {};
  const parsed = parseIds(body.studentIds);
  if (parsed.error) return badRequest(res, parsed.error);
  if (typeof body.isDayScholar !== 'boolean') return badRequest(res, 'isDayScholar must be a boolean');
  const value = body.isDayScholar;

  const { byId } = await loadStudents(parsed.ids);
  const open = value
    ? await TabLog.find({ studentId: { $in: parsed.ids }, status: 'ISSUED' }).select('studentId').lean()
    : [];
  const hasOpen = new Set(open.map((l) => String(l.studentId)));

  const skipped = [];
  const eligible = [];
  for (const id of parsed.ids) {
    const s = byId.get(id);
    if (!s || !s.isActive) { skipped.push({ studentId: id, reason: 'Student not found' }); continue; }
    if (!canSeeBatch(req, s.batchId)) { skipped.push({ studentId: id, fullName: s.fullName, reason: NOT_IN_SCOPE }); continue; }
    if (value && hasOpen.has(id)) { skipped.push({ studentId: id, fullName: s.fullName, reason: 'Collect their tablet first' }); continue; }
    eligible.push(id);
  }

  let unassignedTablets = [];
  if (eligible.length) {
    if (value) {
      const held = await Tablet.find({ studentId: { $in: eligible } }).select('assetTag').lean();
      if (held.length) {
        await Tablet.updateMany({ _id: { $in: held.map((t) => t._id) } }, { $set: { studentId: null } });
        unassignedTablets = held.map((t) => t.assetTag);
      }
    }
    await Student.updateMany({ _id: { $in: eligible } }, { $set: { isDayScholar: value } });
    await logAudit(req, 'TAB_DAY_SCHOLAR', 'Student', '',
      `${value ? 'Marked' : 'Unmarked'} ${eligible.length} student${eligible.length === 1 ? '' : 's'} as day scholar: ${auditList(eligible.map((id) => byId.get(id).fullName))}`
      + (unassignedTablets.length ? `; unassigned tablets ${auditList(unassignedTablets)}` : ''));
  }
  return ok(res, { updated: eligible, unassignedTablets, skipped });
}

// ---------------------------------------------------------------------------
// GET /students/:id
// ---------------------------------------------------------------------------

async function studentTab(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) return notFound(res, 'Student not found');
  const s = await Student.findById(req.params.id).select('batchId isDayScholar').lean();
  if (!s) return notFound(res, 'Student not found');
  if (!canSeeBatch(req, s.batchId)) return forbidden(res, NOT_IN_SCOPE);

  const batch = await Batch.findById(s.batchId).select('campusId').lean();
  const [tablet, logs, cutoffs] = await Promise.all([
    Tablet.findOne({ studentId: s._id, isActive: true }).select('assetTag serialNumber model').lean(),
    TabLog.find({ studentId: s._id }).sort({ date: -1, issuedAt: -1 }).limit(30).lean(),
    cutoffMap([batch && batch.campusId]),
  ]);
  const now = new Date();
  return ok(res, {
    isDayScholar: !!s.isDayScholar,
    tablet: tablet ? { id: String(tablet._id), assetTag: tablet.assetTag, serialNumber: tablet.serialNumber || '', model: tablet.model || '' } : null,
    logs: logs.map((l) => logView(l, cutoffs, now)),
    cutoffTime: (batch && batch.campusId && cutoffs.get(String(batch.campusId))) || DEFAULT_CUTOFF,
  });
}

// ---------------------------------------------------------------------------
// Tablets register
// ---------------------------------------------------------------------------

async function tabletViews(tablets) {
  const studentIds = tablets.map((t) => t.studentId).filter(Boolean);
  const students = studentIds.length
    ? await Student.find({ _id: { $in: studentIds } }).select('fullName regNumber batchId').lean()
    : [];
  const batches = await Batch.find({ _id: { $in: [...new Set(students.map((s) => String(s.batchId)))] } }).select('name').lean();
  const batchName = new Map(batches.map((b) => [String(b._id), b.name]));
  const studentById = new Map(students.map((s) => [String(s._id), s]));
  const openTablets = tablets.length
    ? new Set((await TabLog.distinct('tabletId', { tabletId: { $in: tablets.map((t) => t._id) }, status: 'ISSUED' })).map(String))
    : new Set();
  return tablets.map((t) => {
    const s = t.studentId ? studentById.get(String(t.studentId)) : null;
    return {
      id: String(t._id), assetTag: t.assetTag, serialNumber: t.serialNumber || '', model: t.model || '', notes: t.notes || '',
      isActive: !!t.isActive,
      student: s ? { id: String(s._id), fullName: s.fullName, regNumber: s.regNumber, batchId: String(s.batchId), batchName: batchName.get(String(s.batchId)) || '' } : null,
      openLog: openTablets.has(String(t._id)),
    };
  });
}

async function listTablets(req, res) {
  const { q, batchId } = req.query;
  const status = ['assigned', 'unassigned', 'inactive', 'all'].includes(req.query.status) ? req.query.status : 'all';
  if (batchId) {
    if (!mongoose.isValidObjectId(batchId)) return badRequest(res, 'Invalid batch');
    if (!canSeeBatch(req, batchId)) return forbidden(res, NOT_IN_SCOPE);
  }

  const filter = {};
  if (status === 'assigned') Object.assign(filter, { isActive: true, studentId: { $ne: null } });
  else if (status === 'unassigned') Object.assign(filter, { isActive: true, studentId: null });
  else if (status === 'inactive') filter.isActive = false;

  if (typeof q === 'string' && q.trim()) {
    const rx = containsInsensitive(q.trim().slice(0, 100));
    const matched = await Student.find({ $or: [{ fullName: rx }, { regNumber: rx }] }).select('_id').limit(500).lean();
    filter.$or = [{ assetTag: rx }, { serialNumber: rx }, { model: rx }, { studentId: { $in: matched.map((s) => s._id) } }];
  }

  const tablets = await Tablet.find(filter).sort({ assetTag: 1 }).limit(5000).lean();
  let views = await tabletViews(tablets);
  if (!isAdmin(req)) views = views.filter((v) => !v.student || canSeeBatch(req, v.student.batchId));
  if (batchId) views = views.filter((v) => v.student && v.student.batchId === batchId);
  return ok(res, views);
}

async function createTablet(req, res) {
  const body = req.body || {};
  if (typeof body.assetTag !== 'string') return badRequest(res, 'Asset tag is required');
  const assetTag = body.assetTag.trim().toUpperCase();
  if (!assetTag || assetTag.length > 40) return badRequest(res, 'Asset tag must be 1-40 characters');
  if (!ASSET_TAG_RE.test(assetTag)) return badRequest(res, 'Asset tag may only contain letters, digits, space, - _ /');

  const fields = {};
  for (const [key, label] of [['serialNumber', 'Serial number'], ['model', 'Model'], ['notes', 'Notes']]) {
    const r = textField(body, key, label);
    if (r.error) return badRequest(res, r.error);
    if (r.value !== undefined) fields[key] = r.value;
  }

  let student = null;
  if (body.studentId !== undefined && body.studentId !== null && body.studentId !== '') {
    const err = await checkAssignable(req, body.studentId);
    if (err) return err === NOT_IN_SCOPE ? forbidden(res, err) : badRequest(res, err);
    student = await Student.findById(body.studentId).select('fullName').lean();
  }
  if (await Tablet.exists({ assetTag })) return badRequest(res, 'Asset tag already exists');

  let doc;
  try {
    doc = await Tablet.create({ assetTag, ...fields, studentId: student ? student._id : null });
  } catch (err) {
    if (err && err.code === 11000) {
      return badRequest(res, err.keyPattern && err.keyPattern.studentId ? 'Student already has a tablet' : 'Asset tag already exists');
    }
    throw err;
  }
  await logAudit(req, 'TAB_TABLET_CREATE', 'Tablet', String(doc._id), `Added tablet ${assetTag}${student ? ` assigned to ${student.fullName}` : ''}`);
  const [view] = await tabletViews([doc.toObject()]);
  return created(res, view);
}

async function updateTablet(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) return notFound(res, 'Tablet not found');
  const tablet = await Tablet.findById(req.params.id).lean();
  if (!tablet) return notFound(res, 'Tablet not found');
  const body = req.body || {};

  const set = {};
  for (const [key, label] of [['serialNumber', 'Serial number'], ['model', 'Model'], ['notes', 'Notes']]) {
    const r = textField(body, key, label);
    if (r.error) return badRequest(res, r.error);
    if (r.value !== undefined) set[key] = r.value;
  }
  if (body.isActive !== undefined) {
    if (typeof body.isActive !== 'boolean') return badRequest(res, 'isActive must be a boolean');
    set.isActive = body.isActive;
  }
  const hasStudentField = body.studentId !== undefined;
  let newStudentId = null;
  if (hasStudentField && body.studentId !== null && body.studentId !== '') newStudentId = body.studentId;
  if (Object.keys(set).length === 0 && !hasStudentField) return badRequest(res, 'No fields to update');

  // Scope: a teacher may edit a tablet only if it is unassigned or held by a student in one of
  // their batches. Deactivating / reactivating a tablet is admin-only.
  if (!isAdmin(req)) {
    if (set.isActive !== undefined && set.isActive !== tablet.isActive) {
      return forbidden(res, 'Only an admin can deactivate or reactivate a tablet');
    }
    if (tablet.studentId) {
      const holder = await Student.findById(tablet.studentId).select('batchId').lean();
      if (holder && !canSeeBatch(req, holder.batchId)) return forbidden(res, NOT_IN_SCOPE);
    }
  }

  const nextActive = set.isActive !== undefined ? set.isActive : tablet.isActive;
  if (newStudentId && !nextActive) return badRequest(res, 'A deactivated tablet cannot be assigned');

  const currentHolder = tablet.studentId ? String(tablet.studentId) : null;
  let nextHolder = hasStudentField ? newStudentId : currentHolder;
  if (set.isActive === false) nextHolder = null;   // deactivating also unassigns
  const holderChanges = nextHolder !== currentHolder;

  if (holderChanges) {
    if (await TabLog.exists({ tabletId: tablet._id, status: 'ISSUED' })) return badRequest(res, 'Tablet is out — collect it first');
    if (nextHolder) {
      const err = await checkAssignable(req, nextHolder, tablet._id);
      if (err) return err === NOT_IN_SCOPE ? forbidden(res, err) : badRequest(res, err);
    }
    set.studentId = nextHolder;
  }

  let updated;
  try {
    updated = await Tablet.findByIdAndUpdate(tablet._id, { $set: set }, { new: true }).lean();
  } catch (err) {
    if (err && err.code === 11000) return badRequest(res, 'Student already has a tablet');
    throw err;
  }

  const names = await Student.find({ _id: { $in: [currentHolder, nextHolder].filter(Boolean) } }).select('fullName').lean();
  const nameOf = (id) => (names.find((n) => String(n._id) === id) || {}).fullName || id;
  const changes = [];
  if (holderChanges) {
    changes.push(nextHolder
      ? `assigned to ${nameOf(nextHolder)}${currentHolder ? ` (was ${nameOf(currentHolder)})` : ''}`
      : `unassigned from ${nameOf(currentHolder)}`);
  }
  if (set.isActive !== undefined && set.isActive !== tablet.isActive) changes.push(set.isActive ? 'reactivated' : 'deactivated');
  for (const k of ['serialNumber', 'model', 'notes']) if (set[k] !== undefined && set[k] !== (tablet[k] || '')) changes.push(`${k} updated`);
  await logAudit(req, 'TAB_TABLET_UPDATE', 'Tablet', String(tablet._id), `Updated tablet ${tablet.assetTag}: ${changes.join(', ') || 'no changes'}`);
  const [view] = await tabletViews([updated]);
  return ok(res, view);
}

module.exports = { overview, issue, collect, undo, setDayScholar, studentTab, listTablets, createTablet, updateTablet };
