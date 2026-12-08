const ceModel = require('../models/ceModel');
const studentModel = require('../models/studentModel');
const testModel = require('../models/testModel');
const mongoose = require('mongoose');
const { BatchApproval, BatchWorkingDays, CERecord, Student } = require('../models/schemas');
const { computeCE } = require('../utils/ceScoring');
const { logAudit, logAuditMany } = require('../utils/audit');
const { ok, created, badRequest, forbidden, notFound } = require('../views/response');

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
async function buildCEPayload(studentId, m, y, { workingDays, leaveDays, hasMedCert, notesStatus }) {
  // Derived percentage (rounded to a whole percent) kept for charts/at-risk alerts;
  // the score itself is driven by leave days.
  const att = workingDays > 0 ? Math.round(((workingDays - leaveDays) / workingDays) * 100) : 100;

  const marks = await aggregateTestMarks(studentId, m, y);
  const mcqPct = marks.mcqMax > 0 ? (marks.mcqMarks / marks.mcqMax) * 100 : 0;

  const scores = computeCE({ ...marks, mcqPct, leaveDays, hasMedCert, notesStatus });

  const payload = {
    month: m, year: y,
    ...marks, mcqPct,
    attendancePct: att,
    workingDays,
    leaveDays,
    hasMedCert,
    notesStatus,
    ...scores,
  };
  return { payload, scores };
}

async function list(req, res) {
  const student = await guardStudent(req, res);
  if (!student) return;

  const records = await ceModel.findByStudent(req.params.id);

  const approvals = await BatchApproval.find({ batchId: student.batchId }).lean();

  const approvalSet = new Set(approvals.map(a => `${a.year}-${a.month}`));

  const mapped = records.map(r => ({
    ...r,
    isApproved: approvalSet.has(`${r.year}-${r.month}`)
  }));

  return ok(res, mapped);
}

async function upsert(req, res) {
  const student = await guardStudent(req, res);
  if (!student) return;

  const { month, year, leaveDays, hasMedCert = false, notesStatus } = req.body;

  if ([month, year, leaveDays, notesStatus].some(v => v == null)) {
    return badRequest(res, 'Missing required CE fields');
  }

  if (!VALID_NOTES_STATUSES.has(notesStatus)) {
    return badRequest(res, "notesStatus must be 'COMPLETE', 'PARTIAL', or 'INCOMPLETE'");
  }

  const m = Number(month), y = Number(year);
  if (!isFinite(m) || m < 1 || m > 12) return badRequest(res, 'Month must be 1–12');
  if (!isFinite(y) || y < 2000) return badRequest(res, 'Year must be 2000 or later');
  const leave = Number(leaveDays);
  // Half-days are allowed, so leave days may be fractional (e.g. 1.5).
  if (!Number.isFinite(leave) || leave < 0)
    return badRequest(res, 'Leave days must be a number of 0 or more');

  const now = new Date();
  if (y > now.getFullYear() || (y === now.getFullYear() && m > now.getMonth() + 1)) {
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
    workingDays, leaveDays: leave, hasMedCert, notesStatus,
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
  const now = new Date();
  if (y > now.getFullYear() || (y === now.getFullYear() && m > now.getMonth() + 1)) {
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
      .select('studentId leaveDays hasMedCert notesStatus').lean(),
    BatchWorkingDays.findOne({ batchId, month: m, year: y }).lean(),
    BatchApproval.findOne({ batchId, month: m, year: y }).lean(),
  ]);

  return ok(res, {
    workingDays: wdRecord ? wdRecord.workingDays : null,
    isLocked: !!approval,
    records: records.map(r => ({
      studentId: String(r.studentId),
      leaveDays: r.leaveDays,
      hasMedCert: !!r.hasMedCert,
      notesStatus: r.notesStatus,
    })),
  });
}

// POST /batches/:batchId/ce/bulk
// body: { kind: 'attendance' | 'notes', month, year, entries }
//   attendance entries: { studentId, leaveDays, hasMedCert? }
//   notes entries:      { studentId, notesStatus }
// Only the given half of each CE record is changed. A student with no record
// for the month gets the other half defaulted (notes → COMPLETE, leave → 0),
// matching the single-student CE form's defaults.
async function bulkUpsert(req, res) {
  const { kind, month, year, entries } = req.body;
  if (kind !== 'attendance' && kind !== 'notes') {
    return badRequest(res, "kind must be 'attendance' or 'notes'");
  }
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
  for (const e of entries) {
    if (!e || typeof e.studentId !== 'string') return badRequest(res, 'Each entry needs a studentId');
    if (seen.has(e.studentId)) return badRequest(res, `Duplicate entry for student ${e.studentId}`);
    seen.add(e.studentId);
    if (kind === 'attendance') {
      const leave = Number(e.leaveDays);
      if (e.leaveDays == null || e.leaveDays === '' || !Number.isFinite(leave) || leave < 0) {
        return badRequest(res, `Invalid leave days for student ${e.studentId}`);
      }
      if (leave > workingDays) {
        return badRequest(res, `Leave days (${leave}) cannot exceed the ${workingDays} working days for ${MONTHS[m]} ${y}`);
      }
      if (e.hasMedCert != null && typeof e.hasMedCert !== 'boolean') {
        return badRequest(res, `hasMedCert must be true or false for student ${e.studentId}`);
      }
    } else if (!VALID_NOTES_STATUSES.has(e.notesStatus)) {
      return badRequest(res, `notesStatus must be 'COMPLETE', 'PARTIAL', or 'INCOMPLETE' for student ${e.studentId}`);
    }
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
  const label = kind === 'attendance' ? 'attendance' : 'notes';

  for (const e of entries) {
    const student = studentById.get(e.studentId);
    if (!student) { skippedCount++; continue; }
    const existing = existingByStudent.get(e.studentId);

    const halves = kind === 'attendance'
      ? {
          leaveDays: Number(e.leaveDays),
          hasMedCert: e.hasMedCert === true,
          notesStatus: existing ? existing.notesStatus : 'COMPLETE',
        }
      : {
          leaveDays: existing ? existing.leaveDays : 0,
          hasMedCert: existing ? !!existing.hasMedCert : false,
          notesStatus: e.notesStatus,
        };

    const { payload, scores } = await buildCEPayload(e.studentId, m, y, { workingDays, ...halves });

    let recordId;
    if (existing) {
      const updated = await ceModel.update(String(existing._id), payload);
      recordId = updated.id;
      updatedCount++;
    } else {
      const rec = await ceModel.create({ studentId: e.studentId, ...payload });
      recordId = rec.id;
      createdCount++;
    }
    audits.push({
      action: existing ? 'UPDATE' : 'CREATE',
      entity: 'CERecord',
      entityId: recordId,
      description: `Bulk ${label} ${MONTHS[m]} ${y} — ${student.fullName} (${student.regNumber}) — CE: ${scores.totalCE.toFixed(1)}/20`,
    });
  }

  logAuditMany(req, audits);
  return ok(res, { created: createdCount, updated: updatedCount, skipped: skippedCount },
    `Bulk ${label} saved`);
}

module.exports = { list, upsert, remove, batchMonth, bulkUpsert };
