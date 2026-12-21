const mongoose = require('mongoose');
const { Student, Batch, Campus, TabLog } = require('../models/schemas');
const { isValidDate, todayIST, entriesClosed } = require('../services/tabService');
const { logAudit } = require('../utils/audit');
const { ok, badRequest, forbidden, notFound } = require('../views/response');

const MAX_IDS = 500;
const NOT_IN_SCOPE = 'Not in your campus';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const isAdmin = (req) => req.user.role === 'ADMIN';

// Teachers can't issue, collect or undo from 11 PM IST until midnight; admins can, to fix mistakes.
const CLOSED_MSG = 'Tablet entries are closed after 11 PM. Ask an admin to make this change.';
function refuseIfClosed(req, res, now) {
  if (isAdmin(req) || !entriesClosed(now)) return false;
  forbidden(res, CLOSED_MSG);
  return true;
}

// Teacher scope (Revision 2b): every batch on the campus of any of their assigned batches, plus their own
// campus-less batches. Computed once per request (req.tabScope = Set of batch ids; null = admin, everything).
async function loadScope(req) {
  if (req.tabScope !== undefined) return req.tabScope;
  if (isAdmin(req)) { req.tabScope = null; return null; }
  const own = (req.user.batchIds || []).map(String).filter((i) => mongoose.isValidObjectId(i));
  // Only active batches count, both for the teacher's own batches and for the campus expansion.
  const scope = new Set();
  if (own.length) {
    const ownRows = await Batch.find({ _id: { $in: own }, isActive: true }).select('campusId').lean();
    for (const b of ownRows) scope.add(String(b._id));
    const campusIds = [...new Set(ownRows.map((b) => b.campusId).filter(Boolean).map(String))];
    if (campusIds.length) {
      const rows = await Batch.find({ campusId: { $in: campusIds }, isActive: true }).select('_id').lean();
      for (const b of rows) scope.add(String(b._id));
    }
  }
  req.tabScope = scope;
  return scope;
}
const canSeeBatch = (req, batchId) => req.tabScope === null || req.tabScope.has(String(batchId));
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

function logView(log) {
  return {
    id: String(log._id), studentId: String(log.studentId), date: log.date, status: log.status, assetTag: log.assetTag || '',
    issuedAt: iso(log.issuedAt),
    issuedBy: log.issuedBy ? { id: log.issuedBy.id, name: log.issuedBy.name } : { id: '', name: '' },
    collectedAt: iso(log.collectedAt),
    collectedBy: log.collectedBy && log.collectedBy.name ? { id: log.collectedBy.id || '', name: log.collectedBy.name } : null,
  };
}

const actor = (req) => ({ id: String(req.user.id), name: req.user.name || '' });

function auditList(tags) {
  const shown = tags.slice(0, 20).join(', ');
  return tags.length > 20 ? `${shown} (+${tags.length - 20} more)` : shown;
}

// Students + their batches for a request: Map<id, student>, Map<batchId, batch>.
async function loadStudents(ids) {
  const students = await Student.find({ _id: { $in: ids } }).select('fullName regNumber batchId isActive isDayScholar noTablet').lean();
  const batchIds = [...new Set(students.map((s) => String(s.batchId)))];
  const batches = await Batch.find({ _id: { $in: batchIds } }).select('name campusId isActive').lean();
  return {
    byId: new Map(students.map((s) => [String(s._id), s])),
    batchById: new Map(batches.map((b) => [String(b._id), b])),
  };
}

// ---------------------------------------------------------------------------
// GET /overview
// ---------------------------------------------------------------------------

async function overview(req, res) {
  await loadScope(req);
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
  if (!isAdmin(req)) batchFilter._id = { $in: [...req.tabScope] };
  const allBatches = await Batch.find(batchFilter).select('name campusId').sort({ name: 1 }).lean();

  const campusRows = await Campus.find({ _id: { $in: allBatches.map((b) => b.campusId).filter(Boolean) }, isActive: true })
    .select('name code').sort({ name: 1 }).lean();
  const scope = {
    batches: allBatches.map((b) => ({ id: String(b._id), name: b.name, campusId: str(b.campusId) })),
    campuses: campusRows.map((c) => ({ id: String(c._id), name: c.name, code: c.code })),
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
        .select('fullName regNumber photo batchId isDayScholar noTablet').lean()
    : [];
  const studentIds = students.map((s) => s._id);
  const logs = studentIds.length
    ? await TabLog.find({ studentId: { $in: studentIds }, $or: [{ date }, { status: 'ISSUED' }] }).lean()
    : [];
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

  const counts = { total: students.length, eligible: 0, issued: 0, collected: 0, pending: 0, dayScholars: 0, noTab: 0 };
  const rows = students.map((s) => {
    const k = String(s._id);
    const batch = batchById.get(String(s.batchId));
    const dayLog = dayLogByStudent.get(k) || null;
    const openLog = openLogByStudent.get(k) || null;
    const dayView = dayLog ? logView(dayLog) : null;
    const openView = openLog ? (openLog === dayLog ? dayView : logView(openLog)) : null;

    let category;
    if (openLog) category = 'ISSUED';
    else if (dayLog && dayLog.status === 'COLLECTED') category = 'COLLECTED';
    else if (s.isDayScholar) category = 'DAY_SCHOLAR';
    else if (s.noTablet) category = 'NO_TAB';
    else category = 'NOT_ISSUED';

    // Day-scholar / no-tab counts follow the row category, so they match the filter pill.
    if (category === 'DAY_SCHOLAR') counts.dayScholars++;
    else if (category === 'NO_TAB') counts.noTab++;
    if (!s.isDayScholar && !s.noTablet) counts.eligible++;
    if (dayLog) { counts.issued++; if (dayLog.status === 'COLLECTED') counts.collected++; }
    if (openView) counts.pending++;

    return {
      id: k, fullName: s.fullName, regNumber: s.regNumber, photo: s.photo || null,
      batchId: String(s.batchId), batchName: batch ? batch.name : '', campusId: batch ? str(batch.campusId) : null,
      isDayScholar: !!s.isDayScholar,
      noTablet: !!s.noTablet,
      dayLog: dayView, openLog: openView, category,
    };
  });
  rows.sort((a, b) => a.batchName.localeCompare(b.batchName) || a.regNumber.localeCompare(b.regNumber, undefined, { numeric: true }));

  return ok(res, { date, today, entriesClosed: !isAdmin(req) && entriesClosed(now), scope, counts, students: rows });
}

// ---------------------------------------------------------------------------
// POST /issue
// ---------------------------------------------------------------------------

async function issue(req, res) {
  await loadScope(req);
  const parsed = parseIds((req.body || {}).studentIds);
  if (parsed.error) return badRequest(res, parsed.error);
  const now = new Date();
  if (refuseIfClosed(req, res, now)) return;
  const today = todayIST(now);

  const { byId, batchById } = await loadStudents(parsed.ids);
  const logs = await TabLog.find({ studentId: { $in: parsed.ids }, $or: [{ date: today }, { status: 'ISSUED' }] }).select('studentId date status').lean();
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
    if (s.noTablet) { skip('Marked as no tablet'); continue; }
    const mine = logsByStudent.get(id) || [];
    if (mine.some((l) => l.status === 'ISSUED' && l.date !== today)) { skip('Previous tablet not collected yet'); continue; }
    if (mine.some((l) => l.date === today)) { skip('Already issued today'); continue; }
    toCreate.push({ s, batch });
  }

  const by = actor(req);
  const results = await Promise.all(toCreate.map(async ({ s, batch }) => {
    try {
      const doc = await TabLog.create({
        studentId: s._id, batchId: s.batchId,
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
    if (r.log) issued.push(logView(r.log));
    else skipped.push(r.skip);
  }

  if (issued.length) {
    await logAudit(req, 'TAB_ISSUE', 'TabLog', '', `Issued ${issued.length} tablet${issued.length === 1 ? '' : 's'}: ${auditList(issued.map((l) => (byId.get(l.studentId) || {}).fullName || l.studentId))}`);
  }
  return ok(res, { issued, skipped });
}

// ---------------------------------------------------------------------------
// POST /collect
// ---------------------------------------------------------------------------

async function collect(req, res) {
  await loadScope(req);
  const parsed = parseIds((req.body || {}).studentIds);
  if (parsed.error) return badRequest(res, parsed.error);
  const now = new Date();
  if (refuseIfClosed(req, res, now)) return;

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
  const collected = [];
  for (const r of results) {
    if (r.log) collected.push(logView(r.log));
    else skipped.push(r.skip);
  }

  if (collected.length) {
    await logAudit(req, 'TAB_COLLECT', 'TabLog', '', `Collected ${collected.length} tablet${collected.length === 1 ? '' : 's'}: ${auditList(collected.map((l) => (byId.get(l.studentId) || {}).fullName || l.studentId))}`);
  }
  return ok(res, { collected, skipped });
}

// ---------------------------------------------------------------------------
// POST /logs/:id/undo
// ---------------------------------------------------------------------------

async function undo(req, res) {
  await loadScope(req);
  if (!mongoose.isValidObjectId(req.params.id)) return notFound(res, 'Log not found');
  const action = (req.body || {}).action;
  if (action !== 'issue' && action !== 'collect') return badRequest(res, "action must be 'issue' or 'collect'");
  if (refuseIfClosed(req, res, new Date())) return;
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
    await logAudit(req, 'TAB_UNDO_ISSUE', 'TabLog', String(log._id), `Undid issue of tablet to ${who} (${log.date})`);
    return ok(res, { deleted: true });
  }

  const msg = 'Only a tablet issued and collected today can be un-collected';
  if (log.status !== 'COLLECTED' || log.date !== today) return badRequest(res, msg);
  const other = await TabLog.exists({ studentId: log.studentId, status: 'ISSUED', _id: { $ne: log._id } });
  if (other) return badRequest(res, 'Student has another tablet out');
  const updated = await TabLog.findOneAndUpdate(
    { _id: log._id, status: 'COLLECTED', date: today },
    { $set: { status: 'ISSUED', collectedAt: null, collectedBy: null } },
    { new: true },
  ).lean();
  if (!updated) return badRequest(res, msg);
  await logAudit(req, 'TAB_UNDO_COLLECT', 'TabLog', String(log._id), `Undid collection of tablet from ${who} (${log.date})`);
  return ok(res, logView(updated));
}

// ---------------------------------------------------------------------------
// PATCH /students/flags
// ---------------------------------------------------------------------------

async function setFlags(req, res) {
  await loadScope(req);
  const body = req.body || {};
  const parsed = parseIds(body.studentIds);
  if (parsed.error) return badRequest(res, parsed.error);
  const set = {};
  for (const key of ['isDayScholar', 'noTablet']) {
    if (body[key] === undefined) continue;
    if (typeof body[key] !== 'boolean') return badRequest(res, `${key} must be a boolean`);
    set[key] = body[key];
  }
  if (Object.keys(set).length === 0) return badRequest(res, 'Provide isDayScholar and/or noTablet');
  const settingTrue = Object.values(set).some(Boolean);

  const { byId } = await loadStudents(parsed.ids);
  const open = settingTrue
    ? await TabLog.find({ studentId: { $in: parsed.ids }, status: 'ISSUED' }).select('studentId').lean()
    : [];
  const hasOpen = new Set(open.map((l) => String(l.studentId)));

  const skipped = [];
  const eligible = [];
  for (const id of parsed.ids) {
    const s = byId.get(id);
    if (!s || !s.isActive) { skipped.push({ studentId: id, reason: 'Student not found' }); continue; }
    if (!canSeeBatch(req, s.batchId)) { skipped.push({ studentId: id, fullName: s.fullName, reason: NOT_IN_SCOPE }); continue; }
    if (settingTrue && hasOpen.has(id)) { skipped.push({ studentId: id, fullName: s.fullName, reason: 'Collect their tablet first' }); continue; }
    eligible.push(id);
  }

  if (eligible.length) {
    await Student.updateMany({ _id: { $in: eligible } }, { $set: set });
    const what = Object.entries(set).map(([k, v]) => `${k === 'isDayScholar' ? 'day scholar' : 'no tablet'}=${v}`).join(', ');
    await logAudit(req, 'TAB_FLAGS', 'Student', '',
      `Set ${what} for ${eligible.length} student${eligible.length === 1 ? '' : 's'}: ${auditList(eligible.map((id) => byId.get(id).fullName))}`);
  }
  return ok(res, { updated: eligible, skipped });
}

// ---------------------------------------------------------------------------
// GET /students/:id
// ---------------------------------------------------------------------------

async function studentTab(req, res) {
  await loadScope(req);
  if (!mongoose.isValidObjectId(req.params.id)) return notFound(res, 'Student not found');
  const s = await Student.findById(req.params.id).select('batchId isDayScholar noTablet').lean();
  if (!s) return notFound(res, 'Student not found');
  if (!canSeeBatch(req, s.batchId)) return forbidden(res, NOT_IN_SCOPE);

  const logs = await TabLog.find({ studentId: s._id }).sort({ date: -1, issuedAt: -1 }).limit(30).lean();
  return ok(res, {
    isDayScholar: !!s.isDayScholar,
    noTablet: !!s.noTablet,
    logs: logs.map(logView),
  });
}

module.exports = { overview, issue, collect, undo, setFlags, studentTab };
