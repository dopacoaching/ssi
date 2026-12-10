const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const batchModel = require('../models/batchModel');
const userModel = require('../models/userModel');
const studentModel = require('../models/studentModel');
const { Student, CERecord, BatchApproval, BatchWorkingDays, normalize } = require('../models/schemas');
const campusModel = require('../models/campusModel');
const { logAudit } = require('../utils/audit');
const { ok, created, badRequest, forbidden, notFound } = require('../views/response');

// Resolves a campusId from a request body. Returns { campus } or { error }.
// `currentCampusId` lets an unchanged (possibly since-deactivated) campus pass.
async function resolveCampus(campusId, currentCampusId = null) {
  if (campusId === null || campusId === '' || campusId === undefined) return { error: 'Campus is required' };
  if (typeof campusId !== 'string' || !mongoose.isValidObjectId(campusId)) return { error: 'Invalid campus' };
  const campus = await campusModel.findById(campusId);
  if (!campus) return { error: 'Campus not found' };
  if (!campus.isActive && String(currentCampusId) !== campus.id) return { error: 'Campus is inactive' };
  return { campus };
}

const MONTHS = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// Batches
async function listBatches(req, res) {
  const batches = await batchModel.findAll();
  return ok(res, batches);
}

async function createBatch(req, res) {
  const { year, campusId } = req.body;
  const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
  if (!name || !year) return badRequest(res, 'Name and year required');
  const { campus, error } = await resolveCampus(campusId);
  if (error) return badRequest(res, error);
  const batch = await batchModel.create({ name, year: Number(year), campusId: campus.id });
  logAudit(req, 'CREATE', 'Batch', batch.id, `Created batch "${batch.name}" (${batch.year}) in campus "${campus.name}"`);
  return created(res, batch);
}

async function updateBatch(req, res) {
  const batch = await batchModel.findById(req.params.id);
  if (!batch) return notFound(res, 'Batch not found');
  const { name, year, campusId, classTeacherId } = req.body;

  const data = {};
  let newCampus = null;
  if (classTeacherId !== undefined) {
    if (classTeacherId === null || classTeacherId === '') {
      data.classTeacherId = null;
    } else {
      if (typeof classTeacherId !== 'string' || !mongoose.isValidObjectId(classTeacherId)) return badRequest(res, 'Invalid class teacher');
      const teacher = await userModel.findById(classTeacherId);
      const assigned = teacher && (teacher.batchIds || []).map(String).includes(String(batch.id));
      if (!teacher || teacher.role !== 'TEACHER' || !teacher.isActive || !assigned) {
        return badRequest(res, 'Class teacher must be a teacher assigned to this batch');
      }
      data.classTeacherId = classTeacherId;
    }
  }
  if (campusId !== undefined) {
    const r = await resolveCampus(campusId, batch.campusId);
    if (r.error) return badRequest(res, r.error);
    newCampus = r.campus;
    data.campusId = r.campus.id;
  }
  if (name !== undefined) {
    if (typeof name !== 'string' || !name.trim()) return badRequest(res, 'Batch name cannot be empty');
    data.name = name.trim();
  }
  if (year !== undefined) {
    const y = Number(year);
    if (!Number.isFinite(y) || y < 2000) return badRequest(res, 'Year must be 2000 or later');
    data.year = y;
  }
  if (Object.keys(data).length === 0) return badRequest(res, 'No fields to update');

  const updated = await batchModel.update(req.params.id, data);
  const campusNote = newCampus && newCampus.id !== batch.campusId
    ? `, campus ${batch.campus ? `"${batch.campus.name}"` : 'none'} -> "${newCampus.name}"`
    : '';
  const teacherNote = data.classTeacherId !== undefined && String(data.classTeacherId || '') !== String(batch.classTeacherId || '')
    ? `, class teacher ${batch.classTeacherName ? `"${batch.classTeacherName}"` : 'none'} -> ${updated.classTeacherName ? `"${updated.classTeacherName}"` : 'none'}`
    : '';
  logAudit(req, 'UPDATE', 'Batch', updated.id, `Updated batch "${updated.name}"${campusNote}${teacherNote}`);
  return ok(res, updated);
}

// Teachers
async function listTeachers(req, res) {
  const teachers = await userModel.findAll();
  return ok(res, teachers.filter(u => u.role === 'TEACHER'));
}

async function createTeacher(req, res) {
  const email = typeof req.body.email === 'string' ? req.body.email.trim().toLowerCase() : '';
  const name  = typeof req.body.name  === 'string' ? req.body.name.trim()  : '';
  const { password, batchIds = [] } = req.body;
  if (!email || !password || !name) return badRequest(res, 'Username/Email, password, and name required');
  if (typeof password !== 'string') return badRequest(res, 'Invalid password');
  if (!Array.isArray(batchIds)) return badRequest(res, 'batchIds must be a list');
  if (password.length < 8) return badRequest(res, 'Password must be at least 8 characters');
  const exists = await userModel.findByEmail(email);
  if (exists) return badRequest(res, 'Username/Email already registered');
  const hashed = await bcrypt.hash(password, 12);
  const teacher = await userModel.create({ email, password: hashed, name, role: 'TEACHER', batchIds });
  logAudit(req, 'CREATE', 'Teacher', teacher.id, `Created teacher "${teacher.name}" (${teacher.email})`);
  return created(res, { id: teacher.id, email: teacher.email, name: teacher.name, batchIds: teacher.batchIds });
}

async function updateTeacher(req, res) {
  const existing = await userModel.findById(req.params.id);
  if (!existing || existing.role !== 'TEACHER') return notFound(res, 'Teacher not found');
  const { name, batchIds, isActive, password } = req.body;
  if (password !== undefined && password !== null && password !== '' && typeof password !== 'string')
    return badRequest(res, 'Password must be a string');
  if (password && password.length < 8) return badRequest(res, 'Password must be at least 8 characters');
  if (name !== undefined && (typeof name !== 'string' || !name.trim()))
    return badRequest(res, 'Name cannot be empty');
  if (batchIds !== undefined && !Array.isArray(batchIds))
    return badRequest(res, 'batchIds must be an array');
  if (isActive !== undefined && typeof isActive !== 'boolean')
    return badRequest(res, 'isActive must be a boolean');
  const data = {};
  if (name      !== undefined) data.name      = name.trim();
  if (batchIds  !== undefined) data.batchIds  = batchIds;
  if (isActive  !== undefined) data.isActive  = isActive;
  if (password)                data.password  = await bcrypt.hash(password, 12);
  const updated = await userModel.update(req.params.id, data);
  const changes = [];
  if (name      !== undefined) changes.push(`name → "${name}"`);
  if (batchIds  !== undefined) changes.push('batches updated');
  if (isActive  !== undefined) changes.push(isActive ? 'reactivated' : 'deactivated');
  if (password)                changes.push('password reset');
  logAudit(req, 'UPDATE', 'Teacher', existing.id,
    `Updated teacher "${existing.name}": ${changes.join(', ') || 'no changes'}`);
  return ok(res, { id: updated.id, email: updated.email, name: updated.name, batchIds: updated.batchIds, isActive: updated.isActive });
}

// All students (admin)
async function listAllStudents(req, res) {
  const students = await studentModel.findAllActive();
  return ok(res, students);
}

async function batchAnalytics(req, res) {
  const batch = await batchModel.findById(req.params.id);
  if (!batch) return notFound(res, 'Batch not found');

  if (req.user.role === 'TEACHER' && !req.user.batchIds.includes(req.params.id)) {
    return forbidden(res);
  }

  const studentDocs = await Student.find({ batchId: req.params.id, isActive: true })
    .select('fullName regNumber').sort({ regNumber: 1 }).lean();
  const ceRecords = await CERecord.find({ studentId: { $in: studentDocs.map(s => s._id) } })
    .sort({ year: 1, month: 1 }).lean();
  const ceByStudent = new Map();
  for (const r of ceRecords) {
    const k = String(r.studentId);
    if (!ceByStudent.has(k)) ceByStudent.set(k, []);
    ceByStudent.get(k).push(r);
  }
  const students = studentDocs.map(s => ({
    id: String(s._id),
    fullName: s.fullName,
    regNumber: s.regNumber,
    ceRecords: ceByStudent.get(String(s._id)) || [],
  }));

  const monthMap = {};
  students.forEach(s => {
    s.ceRecords.forEach(r => {
      const key = `${r.year}-${String(r.month).padStart(2, '0')}`;
      if (!monthMap[key]) monthMap[key] = { month: r.month, year: r.year, ceTotal: 0, attTotal: 0, attCount: 0, count: 0 };
      monthMap[key].ceTotal  += r.totalCE;
      // attendancePct is null while attendance hasn't been recorded: leave it out of the average
      if (r.attendancePct != null) { monthMap[key].attTotal += r.attendancePct; monthMap[key].attCount++; }
      monthMap[key].count++;
    });
  });
  const ceMonthly = Object.values(monthMap)
    .map(m => ({ month: m.month, year: m.year, avgCE: m.ceTotal / m.count, avgAttendance: m.attCount > 0 ? m.attTotal / m.attCount : null, studentCount: m.count }))
    .sort((a, b) => a.year !== b.year ? a.year - b.year : a.month - b.month);

  const subKeys = ['physics', 'chem', 'math', 'bio', 'lang1', 'lang2', 'psychology', 'computerScience'];
  const subSums = Object.fromEntries(subKeys.map(k => [k, { total: 0, count: 0 }]));
  students.forEach(s => {
    s.ceRecords.forEach(r => {
      subKeys.forEach(k => {
        const marks = r[`${k}Marks`], max = r[`${k}Max`];
        if (max > 0) { subSums[k].total += (marks / max) * 100; subSums[k].count++; }
      });
    });
  });
  const subjectAverages = Object.fromEntries(
    subKeys.map(k => [k, subSums[k].count > 0 ? subSums[k].total / subSums[k].count : 0])
  );

  const studentStats = students.map(s => {
    const count = s.ceRecords.length;
    const avgCE  = count > 0 ? s.ceRecords.reduce((a, r) => a + r.totalCE, 0)      / count : 0;
    const attRecs = s.ceRecords.filter(r => r.attendancePct != null);
    const avgAtt = attRecs.length > 0 ? attRecs.reduce((a, r) => a + r.attendancePct, 0) / attRecs.length : null;
    // Months with attendance/notes not yet entered have incomplete totals; judge risk on complete months.
    const done = s.ceRecords.filter(r => r.attendanceRecorded !== false && r.notesRecorded !== false);
    const avgCEComplete = done.length > 0 ? done.reduce((a, r) => a + r.totalCE, 0) / done.length : null;
    return { id: s.id, fullName: s.fullName, regNumber: s.regNumber, avgCE, avgAttendance: avgAtt, ceCount: count, avgCEComplete };
  });

  const topStudents = [...studentStats].filter(s => s.ceCount > 0).sort((a, b) => b.avgCE - a.avgCE).slice(0, 5)
    .map(({ avgCEComplete, ...s }) => s);
  const atRisk      = studentStats
    .filter(s => s.ceCount > 0 && ((s.avgCEComplete != null && s.avgCEComplete < 10) || (s.avgAttendance != null && s.avgAttendance < 90)))
    .map(({ avgCEComplete, ...s }) => s);

  return ok(res, { batch: { id: batch.id, name: batch.name }, studentCount: students.length, ceMonthly, subjectAverages, topStudents, atRisk });
}

async function alerts(req, res) {
  const batchIds = req.user.role === 'TEACHER' ? req.user.batchIds : null;
  const students = await studentModel.findAllWithLatestCE(batchIds);
  const atRisk = students
    .filter(s => {
      const latest = s.ceRecords[0];
      if (!latest) return false;
      // A month whose attendance/notes aren't entered yet has an incomplete
      // total, so only judge CE on fully recorded months.
      const complete = latest.attendanceRecorded !== false && latest.notesRecorded !== false;
      return (complete && latest.totalCE < 10) || (latest.attendancePct != null && latest.attendancePct < 90);
    })
    .map(s => ({ id: s.id, fullName: s.fullName, regNumber: s.regNumber, batch: s.batch, latestCE: s.ceRecords[0], prevCE: s.ceRecords[1] || null }));
  return ok(res, atRisk);
}

async function listBatchApprovals(req, res) {
  const { id } = req.params;
  if (req.user.role === 'TEACHER' && !req.user.batchIds.includes(id)) {
    return forbidden(res);
  }
  const approvals = await BatchApproval.find({ batchId: id })
    .sort({ year: -1, month: -1 }).lean();
  return ok(res, normalize(approvals));
}

async function toggleBatchApproval(req, res) {
  const { id } = req.params;
  const { month, year, isApproved } = req.body;

  if (month == null || year == null) {
    return badRequest(res, 'Month and year are required');
  }
  if (typeof isApproved !== 'boolean') {
    return badRequest(res, 'isApproved must be true or false');
  }

  const m = Number(month);
  const y = Number(year);
  if (!Number.isInteger(m) || m < 1 || m > 12 || !Number.isInteger(y) || y < 2000 || y > 2100) {
    return badRequest(res, 'Month must be 1-12 and year a valid year');
  }

  const batchInfo = await batchModel.findById(id);
  if (!batchInfo) return notFound(res, 'Batch not found');
  const batchName = batchInfo.name;

  if (isApproved) {
    const approval = await BatchApproval.findOneAndUpdate(
      { batchId: id, month: m, year: y },
      { $setOnInsert: { batchId: id, month: m, year: y } },
      { upsert: true, new: true }
    ).lean();
    logAudit(req, 'CREATE', 'BatchApproval', id,
      `Locked batch "${batchName}" for ${MONTHS[m]} ${y}`);
    return ok(res, normalize(approval), 'Batch approved and locked');
  } else {
    await BatchApproval.deleteMany({ batchId: id, month: m, year: y });
    logAudit(req, 'DELETE', 'BatchApproval', id,
      `Unlocked batch "${batchName}" for ${MONTHS[m]} ${y}`);
    return ok(res, null, 'Batch unlocked');
  }
}

async function listBatchWorkingDays(req, res) {
  const { id } = req.params;
  if (req.user.role === 'TEACHER' && !req.user.batchIds.includes(id)) {
    return forbidden(res);
  }
  const records = await BatchWorkingDays.find({ batchId: id })
    .sort({ year: -1, month: -1 }).lean();
  return ok(res, normalize(records));
}

async function setBatchWorkingDays(req, res) {
  const { id } = req.params;
  const { month, year, workingDays } = req.body;

  if (req.user.role === 'TEACHER' && !req.user.batchIds.includes(id)) {
    return forbidden(res);
  }
  if (!(await batchModel.findById(id))) return notFound(res, 'Batch not found');

  if (month == null || year == null || workingDays == null) {
    return badRequest(res, 'Month, year and working days are required');
  }

  const m = Number(month), y = Number(year), wd = Number(workingDays);
  if (!Number.isInteger(m) || m < 1 || m > 12) return badRequest(res, 'Month must be 1–12');
  if (!Number.isInteger(y) || y < 2000) return badRequest(res, 'Year must be 2000 or later');
  // No calendar-based ceiling — a batch's working days aren't necessarily bounded
  // by the month's day count, so only require a positive whole number.
  if (!Number.isInteger(wd) || wd < 1) return badRequest(res, 'Working days must be a whole number of 1 or more');

  const ist = new Date(Date.now() + 5.5 * 3600 * 1000);   // judge "future" on the IST calendar
  if (y > ist.getUTCFullYear() || (y === ist.getUTCFullYear() && m > ist.getUTCMonth() + 1)) {
    return badRequest(res, 'Cannot set working days for a future month');
  }

  // Teachers cannot edit a month the admin has approved and locked.
  if (req.user.role === 'TEACHER') {
    const approval = await BatchApproval.findOne({ batchId: id, month: m, year: y }).lean();
    if (approval) return forbidden(res, 'This month has been approved by admin and is locked');
  }

  const batchInfo = await batchModel.findById(id);
  const batchName = batchInfo?.name || id;

  // CE records already saved for this batch/month carry the old working days
  // and an attendance % derived from them: they must follow the new value.
  const batchStudentIds = (await Student.find({ batchId: id, isActive: true }).select('_id').lean()).map(s => s._id);
  const monthRecords = await CERecord.find({ studentId: { $in: batchStudentIds }, month: m, year: y })
    .select('_id studentId leaveDays attendanceRecorded').lean();
  const recorded = monthRecords.filter(r => r.attendanceRecorded !== false);
  const tooMany = recorded.filter(r => (Number(r.leaveDays) || 0) > wd);
  if (tooMany.length) {
    const most = Math.max(...tooMany.map(r => Number(r.leaveDays) || 0));
    return badRequest(res, `${tooMany.length} student(s) already have more leave days recorded (up to ${most}) than ${wd} working days. Correct their leave first.`);
  }

  const record = normalize(await BatchWorkingDays.findOneAndUpdate(
    { batchId: id, month: m, year: y },
    { $set: { workingDays: wd }, $setOnInsert: { batchId: id, month: m, year: y } },
    { upsert: true, new: true }
  ).lean());

  if (recorded.length) {
    await CERecord.bulkWrite(recorded.map(r => ({
      updateOne: {
        filter: { _id: r._id },
        update: { $set: { workingDays: wd, attendancePct: Math.round(((wd - (Number(r.leaveDays) || 0)) / wd) * 100) } },
      },
    })));
  }

  await logAudit(req, 'UPDATE', 'BatchWorkingDays', record.id,
    `Set working days for batch "${batchName}" ${MONTHS[m]} ${y} → ${wd} days${recorded.length ? ` (updated ${recorded.length} CE record(s))` : ''}`);
  return ok(res, record, 'Working days saved');
}

async function transferStudents(req, res) {
  const { studentIds, targetBatchId } = req.body;

  if (!studentIds || !Array.isArray(studentIds) || studentIds.length === 0) {
    return badRequest(res, 'No students selected for transfer');
  }

  if (!targetBatchId) {
    return badRequest(res, 'Target batch is required');
  }

  const targetBatch = await batchModel.findById(targetBatchId);
  if (!targetBatch) {
    return notFound(res, 'Target batch not found');
  }

  if (studentIds.length > 1000) return badRequest(res, 'At most 1000 students per transfer');
  const result = await Student.updateMany(
    { _id: { $in: studentIds }, isActive: true },
    { batchId: targetBatchId }
  );
  const moved = result.modifiedCount;

  logAudit(req, 'UPDATE', 'Student', '', `Transferred ${moved} student(s) to batch "${targetBatch.name}"`);
  return ok(res, null, `${moved} students transferred successfully`);
}

module.exports = {
  listBatches,
  createBatch,
  updateBatch,
  listTeachers,
  createTeacher,
  updateTeacher,
  listAllStudents,
  batchAnalytics,
  alerts,
  listBatchApprovals,
  toggleBatchApproval,
  listBatchWorkingDays,
  setBatchWorkingDays,
  transferStudents
};
