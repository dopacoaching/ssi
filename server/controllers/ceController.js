const ceModel = require('../models/ceModel');
const studentModel = require('../models/studentModel');
const testModel = require('../models/testModel');
const mongoose = require('mongoose');
const { BatchApproval, BatchWorkingDays, CERecord, Student } = require('../models/schemas');
const { computeCE, resolveMedCertDays, isRecorded } = require('../utils/ceScoring');
const { logAudit, logAuditMany } = require('../utils/audit');
const { ok, created, badRequest, forbidden, notFound } = require('../views/response');

// "Future" is judged on the IST calendar (the server runs in UTC on Vercel), matching the
// test endpoints — otherwise 00:00–05:30 IST on the 1st rejects the new month.
function isFutureMonthIST(m, y) {
  const d = new Date(Date.now() + 5.5 * 3600 * 1000);
  const cy = d.getUTCFullYear(), cm = d.getUTCMonth() + 1;
  return y > cy || (y === cy && m > cm);
}

const MONTHS = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const VALID_NOTES_STATUSES = new Set(['COMPLETE', 'PARTIAL', 'INCOMPLETE']);

async function isBatchLocked(studentId, month, year) {
  const student = await studentModel.findById(studentId);
  if (!student) return false;
  const approval = await BatchApproval.findOne({ batchId: student.batchId, month, year }).lean();
  return !!approval;
}

async function guardStudent(req, res) {
  const student = await studentModel.findById(req.params.id);
  if (!student || !student.isActive) { notFound(res, 'Student not found'); return null; }

  if (req.user.role === 'STUDENT' && req.user.id !== student.id) {
    forbidden(res); return null;
  }

  if (req.user.role === 'TEACHER' && !req.user.batchIds.includes(student.batchId)) {
    forbidden(res); return null;
  }
  return student;
}

async function aggregateTestMarks(studentId, month, year) {
  const [weekly, monthly] = await Promise.all([
    testModel.findWeeklyByStudentAndMonth(studentId, month, year),
    testModel.findMonthlyByStudentAndMonth(studentId, month, year),
  ]);

  const inMonth = [...weekly, ...monthly];

  let physicsMarks = 0, physicsMax = 0;
  let chemMarks = 0,    chemMax    = 0;
  let mathMarks = 0,    mathMax    = 0;
  let bioMarks = 0,     bioMax     = 0;
  let lang1Marks = 0,   lang1Max   = 0;
  let lang2Marks = 0,   lang2Max   = 0;
  let psychologyMarks = 0, psychologyMax = 0;
  let computerScienceMarks = 0, computerScienceMax = 0;
  let mcqMarks = 0,     mcqMax     = 0;

  for (const t of inMonth) {
    if (t.testType === 'MCQ') {
      mcqMarks += t.marks; mcqMax += t.maxMarks;
    } else {
      switch (t.subject.toLowerCase()) {
        case 'physics':           physicsMarks += t.marks; physicsMax += t.maxMarks; break;
        case 'chemistry':         chemMarks    += t.marks; chemMax    += t.maxMarks; break;
        case 'math':
        case 'mathematics':       mathMarks    += t.marks; mathMax    += t.maxMarks; break;
        case 'biology':           bioMarks     += t.marks; bioMax     += t.maxMarks; break;
        case 'language 1':        lang1Marks   += t.marks; lang1Max   += t.maxMarks; break;
        case 'language 2':        lang2Marks   += t.marks; lang2Max   += t.maxMarks; break;
        case 'psychology':
        case 'physchology':       psychologyMarks     += t.marks; psychologyMax     += t.maxMarks; break;
        case 'computer science':  computerScienceMarks += t.marks; computerScienceMax += t.maxMarks; break;
      }
    }
  }

  return {
    physicsMarks, physicsMax,
    chemMarks,    chemMax,
    mathMarks,    mathMax,
    bioMarks,     bioMax,
    lang1Marks,   lang1Max,
    lang2Marks,   lang2Max,
    psychologyMarks, psychologyMax,
    computerScienceMarks, computerScienceMax,
    mcqMarks,     mcqMax,
  };
}

// Builds the full CERecord payload for one student-month: aggregates that
// month's test marks and computes every CE score server-side.
async function buildCEPayload(studentId, m, y, {
  workingDays, leaveDays, medCertDays, notesStatus,
  attendanceRecorded = true, notesRecorded = true,
}) {
  // Derived percentage (rounded to a whole percent) kept for charts/at-risk alerts.
  // It counts actual presence, so medically certified leave still counts as absent;
  // only the attendance score excuses certified days. null = not recorded yet.
  const att = !attendanceRecorded ? null
    : workingDays > 0 ? Math.round(((workingDays - leaveDays) / workingDays) * 100) : 100;

  const marks = await aggregateTestMarks(studentId, m, y);
  const mcqPct = marks.mcqMax > 0 ? (marks.mcqMarks / marks.mcqMax) * 100 : 0;

  const scores = computeCE({ ...marks, mcqPct, leaveDays, medCertDays, notesStatus, attendanceRecorded, notesRecorded });

  const payload = {
    month: m, year: y,
    ...marks, mcqPct,
    attendancePct: att,
    workingDays,
    leaveDays,
    medCertDays,
    hasMedCert: medCertDays > 0,
    notesStatus,
    attendanceRecorded,
    notesRecorded,
    ...scores,
  };
  return { payload, scores };
}

// Parses certified leave days from a request. Accepts medCertDays (a number,
// half-days allowed, at most leaveDays) or, from clients that predate it, the
// old hasMedCert flag (true = every leave day certified).
// Returns { value } or { error }.
function parseMedCertDays(body, leave) {
  const { medCertDays, hasMedCert } = body;
  if (medCertDays == null || medCertDays === '') {
    if (hasMedCert != null && typeof hasMedCert !== 'boolean') return { error: 'hasMedCert must be true or false' };
    return { value: hasMedCert === true ? leave : 0 };
  }
  const med = Number(medCertDays);
  if (!Number.isFinite(med) || med < 0) return { error: 'Medical certificate days must be a number of 0 or more' };
  if (med > leave) return { error: `Medical certificate days (${med}) cannot exceed the leave days (${leave})` };
  return { value: med };
}

// Adds medCertDays to records sent to clients, resolving legacy records.
const withMedCertDays = (r) => ({ ...r, medCertDays: resolveMedCertDays(r) });

async function list(req, res) {
  const student = await guardStudent(req, res);
  if (!student) return;

  const records = await ceModel.findByStudent(req.params.id);

  const approvals = await BatchApproval.find({ batchId: student.batchId }).lean();

  const approvalSet = new Set(approvals.map(a => `${a.year}-${a.month}`));

  const mapped = records.map(r => ({
    ...withMedCertDays(r),
    isApproved: approvalSet.has(`${r.year}-${r.month}`)
  }));

  return ok(res, mapped);
}

async function upsert(req, res) {
  const student = await guardStudent(req, res);
  if (!student) return;

  const { month, year, leaveDays, notesStatus } = req.body;

  if ([month, year, leaveDays, notesStatus].some(v => v == null)) {
    return badRequest(res, 'Missing required CE fields');
  }

  if (!VALID_NOTES_STATUSES.has(notesStatus)) {
    return badRequest(res, "notesStatus must be 'COMPLETE', 'PARTIAL', or 'INCOMPLETE'");
  }

  const m = Number(month), y = Number(year);
  if (!Number.isInteger(m) || m < 1 || m > 12) return badRequest(res, 'Month must be 1–12');
  if (!Number.isInteger(y) || y < 2000) return badRequest(res, 'Year must be 2000 or later');
  const leave = Number(leaveDays);
  // Half-days are allowed, so leave days may be fractional (e.g. 1.5).
  if (!Number.isFinite(leave) || leave < 0)
    return badRequest(res, 'Leave days must be a number of 0 or more');
  const medParsed = parseMedCertDays(req.body, leave);
  if (medParsed.error) return badRequest(res, medParsed.error);

  if (isFutureMonthIST(m, y)) {
    return badRequest(res, 'CE record month cannot be in the future');
  }

  const isLocked = await isBatchLocked(req.params.id, m, y);
  if (req.user.role === 'TEACHER' && isLocked) {
    return forbidden(res, 'This month has been approved by admin and is locked');
  }

  // Working days are set once per batch per month; attendance can't be graded without them.
  const wdRecord = await BatchWorkingDays.findOne({ batchId: student.batchId, month: m, year: y }).lean();
  if (!wdRecord) {
    return badRequest(res, `Set the total working days for this batch for ${MONTHS[m]} ${y} before recording attendance`);
  }
  const workingDays = wdRecord.workingDays;
  if (leave > workingDays) {
    return badRequest(res, `Leave days (${leave}) cannot exceed the ${workingDays} working days for ${MONTHS[m]} ${y}`);
  }

  const { payload, scores } = await buildCEPayload(req.params.id, m, y, {
    workingDays, leaveDays: leave, medCertDays: medParsed.value, notesStatus,
  });

  const existing = await ceModel.findOne(req.params.id, m, y);
  if (existing) {
    const updated = await ceModel.update(existing.id, payload);
    logAudit(req, 'UPDATE', 'CERecord', updated.id,
      `Updated CE record ${MONTHS[m]} ${y} — ${student.fullName} (${student.regNumber}) — CE: ${scores.totalCE.toFixed(1)}/20`);
    return ok(res, updated, 'CE record updated');
  }
  const record = await ceModel.create({ studentId: req.params.id, ...payload });
  logAudit(req, 'CREATE', 'CERecord', record.id,
    `Created CE record ${MONTHS[m]} ${y} — ${student.fullName} (${student.regNumber}) — CE: ${scores.totalCE.toFixed(1)}/20`);
  return created(res, record, 'CE record created');
}

async function remove(req, res) {
  const student = await guardStudent(req, res);
  if (!student) return;

  const { ceId } = req.params;
  const existing = await ceModel.findById(ceId);
  if (!existing) return notFound(res, 'CE record not found');

  if (existing.studentId !== student.id) {
    return forbidden(res, 'Record does not belong to this student');
  }

  const isLocked = await isBatchLocked(student.id, existing.month, existing.year);
  if (isLocked) {
    return forbidden(res, 'This month has been approved by admin and is locked');
  }

  await ceModel.remove(ceId);
  logAudit(req, 'DELETE', 'CERecord', ceId,
    `Deleted CE record ${MONTHS[existing.month]} ${existing.year} — ${student.fullName} (${student.regNumber})`);
  return ok(res, null, 'CE record deleted');
}

// Validates batch scope + month/year shared by the batch-level CE endpoints.
// Returns { m, y } or sends an error response and returns null.
function parseBatchMonth(req, res, month, year) {
  const { batchId } = req.params;
  if (req.user.role === 'TEACHER' && !req.user.batchIds.includes(batchId)) {
    forbidden(res); return null;
  }
  const m = Number(month), y = Number(year);
  if (!Number.isInteger(m) || m < 1 || m > 12) { badRequest(res, 'Month must be 1–12'); return null; }
  if (!Number.isInteger(y) || y < 2000) { badRequest(res, 'Year must be 2000 or later'); return null; }
  if (isFutureMonthIST(m, y)) {
    badRequest(res, 'CE record month cannot be in the future'); return null;
  }
  return { m, y };
}

// GET /batches/:batchId/ce?month=&year=
// Current attendance/notes for every active student in the batch for one month,
// used to prefill the bulk entry grid.
async function batchMonth(req, res) {
  const parsed = parseBatchMonth(req, res, req.query.month, req.query.year);
  if (!parsed) return;
  const { m, y } = parsed;
  const { batchId } = req.params;

  const students = await Student.find({ batchId, isActive: true }).select('_id').lean();
  const [records, wdRecord, approval] = await Promise.all([
    CERecord.find({ studentId: { $in: students.map(s => s._id) }, month: m, year: y })
      .select('studentId leaveDays medCertDays hasMedCert notesStatus attendanceRecorded notesRecorded').lean(),
    BatchWorkingDays.findOne({ batchId, month: m, year: y }).lean(),
    BatchApproval.findOne({ batchId, month: m, year: y }).lean(),
  ]);

  return ok(res, {
    workingDays: wdRecord ? wdRecord.workingDays : null,
    isLocked: !!approval,
    records: records.map(r => ({
      studentId: String(r.studentId),
      // null = not entered yet (the record exists only because a test was added)
      leaveDays: isRecorded(r.attendanceRecorded) ? r.leaveDays : null,
      medCertDays: isRecorded(r.attendanceRecorded) ? resolveMedCertDays(r) : null,
      notesStatus: isRecorded(r.notesRecorded) ? r.notesStatus : null,
    })),
  });
}

// POST /batches/:batchId/ce/bulk
// body: { month, year, entries: [{ studentId, leaveDays?, medCertDays?, notesStatus? }] }
// Each entry may carry attendance (leaveDays [+ medCertDays]), notes
// (notesStatus) or both; only the halves given are changed. A half that has
// never been entered stays "not recorded" (scores 0) until a teacher enters it.
// (A legacy `kind` field and per-entry `hasMedCert` flag are still accepted.)
async function bulkUpsert(req, res) {
  const { month, year, entries } = req.body;
  if (!Array.isArray(entries) || entries.length === 0) {
    return badRequest(res, 'No entries provided');
  }
  const parsed = parseBatchMonth(req, res, month, year);
  if (!parsed) return;
  const { m, y } = parsed;
  const { batchId } = req.params;

  if (req.user.role === 'TEACHER') {
    const approval = await BatchApproval.findOne({ batchId, month: m, year: y }).lean();
    if (approval) return forbidden(res, 'This month has been approved by admin and is locked');
  }

  const wdRecord = await BatchWorkingDays.findOne({ batchId, month: m, year: y }).lean();
  if (!wdRecord) {
    return badRequest(res, `Set the total working days for this batch for ${MONTHS[m]} ${y} before recording attendance or notes`);
  }
  const workingDays = wdRecord.workingDays;

  // Validate every entry up front — reject the whole request on any bad value.
  const seen = new Set();
  const changes = new Map(); // studentId -> { attendance?: { leaveDays, medCertDays }, notesStatus? }
  for (const e of entries) {
    if (!e || typeof e.studentId !== 'string') return badRequest(res, 'Each entry needs a studentId');
    if (seen.has(e.studentId)) return badRequest(res, `Duplicate entry for student ${e.studentId}`);
    seen.add(e.studentId);
    const change = {};
    const hasLeave = e.leaveDays != null && e.leaveDays !== '';
    if (hasLeave) {
      const leave = Number(e.leaveDays);
      if (!Number.isFinite(leave) || leave < 0) {
        return badRequest(res, `Invalid leave days for student ${e.studentId}`);
      }
      if (leave > workingDays) {
        return badRequest(res, `Leave days (${leave}) cannot exceed the ${workingDays} working days for ${MONTHS[m]} ${y}`);
      }
      const med = parseMedCertDays(e, leave);
      if (med.error) return badRequest(res, `${med.error} for student ${e.studentId}`);
      change.attendance = { leaveDays: leave, medCertDays: med.value };
    } else if (e.medCertDays != null && e.medCertDays !== '') {
      return badRequest(res, `Enter leave days along with medical certificate days for student ${e.studentId}`);
    }
    if (e.notesStatus != null && e.notesStatus !== '') {
      if (!VALID_NOTES_STATUSES.has(e.notesStatus)) {
        return badRequest(res, `notesStatus must be 'COMPLETE', 'PARTIAL', or 'INCOMPLETE' for student ${e.studentId}`);
      }
      change.notesStatus = e.notesStatus;
    }
    if (!change.attendance && !change.notesStatus) {
      return badRequest(res, `Entry for student ${e.studentId} has neither leave days nor a notes status`);
    }
    changes.set(e.studentId, change);
  }

  // Critical auth check: only active students of this batch may be written.
  const validIds = [...seen].filter(id => mongoose.isValidObjectId(id));
  const batchStudents = await Student.find({ _id: { $in: validIds }, batchId, isActive: true })
    .select('_id fullName regNumber').lean();
  const studentById = new Map(batchStudents.map(s => [String(s._id), s]));

  const existingRecords = await CERecord.find({
    studentId: { $in: batchStudents.map(s => s._id) }, month: m, year: y,
  }).lean();
  const existingByStudent = new Map(existingRecords.map(r => [String(r.studentId), r]));

  let createdCount = 0, updatedCount = 0, skippedCount = 0;
  const audits = [];

  for (const [studentId, change] of changes) {
    const student = studentById.get(studentId);
    if (!student) { skippedCount++; continue; }
    const existing = existingByStudent.get(studentId);

    const attendance = change.attendance
      ? { ...change.attendance, attendanceRecorded: true }
      : existing
        ? { leaveDays: existing.leaveDays, medCertDays: resolveMedCertDays(existing), attendanceRecorded: isRecorded(existing.attendanceRecorded) }
        : { leaveDays: 0, medCertDays: 0, attendanceRecorded: false };
    const notes = change.notesStatus
      ? { notesStatus: change.notesStatus, notesRecorded: true }
      : existing
        ? { notesStatus: existing.notesStatus, notesRecorded: isRecorded(existing.notesRecorded) }
        : { notesStatus: 'INCOMPLETE', notesRecorded: false };

    const { payload, scores } = await buildCEPayload(studentId, m, y, { workingDays, ...attendance, ...notes });

    let recordId;
    if (existing) {
      const updated = await ceModel.update(String(existing._id), payload);
      recordId = updated.id;
      updatedCount++;
    } else {
      const rec = await ceModel.create({ studentId, ...payload });
      recordId = rec.id;
      createdCount++;
    }
    const label = [change.attendance && 'attendance', change.notesStatus && 'notes'].filter(Boolean).join(' & ');
    audits.push({
      action: existing ? 'UPDATE' : 'CREATE',
      entity: 'CERecord',
      entityId: recordId,
      description: `Bulk ${label} ${MONTHS[m]} ${y} — ${student.fullName} (${student.regNumber}) — CE: ${scores.totalCE.toFixed(1)}/20`,
    });
  }

  logAuditMany(req, audits);
  return ok(res, { created: createdCount, updated: updatedCount, skipped: skippedCount },
    'Attendance & notes saved');
}

module.exports = { list, upsert, remove, batchMonth, bulkUpsert };
