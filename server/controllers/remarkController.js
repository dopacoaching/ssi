const remarkModel = require('../models/remarkModel');
const studentModel = require('../models/studentModel');
const { logAudit } = require('../utils/audit');
const { ok, created, badRequest, forbidden, notFound } = require('../views/response');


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

async function list(req, res) {
  if (!await guardStudent(req, res)) return;
  const remarks = await remarkModel.findByStudent(req.params.id);
  return ok(res, remarks);
}

async function add(req, res) {
  const student = await guardStudent(req, res);
  if (!student) return;
  const { category, text, isFlagged = false } = req.body;
  if (typeof category !== 'string' || !category.trim() || typeof text !== 'string' || !text.trim())
    return badRequest(res, 'Category and text required');
  if (category.length > 100)  return badRequest(res, 'Category must be 100 characters or fewer');
  if (text.length > 2000)     return badRequest(res, 'Remark text must be 2000 characters or fewer');
  const remark = await remarkModel.create({
    studentId: req.params.id,
    teacherId: req.user.id,
    category, text, isFlagged,
  });
  logAudit(req, 'CREATE', 'Remark', remark.id,
    `Added "${category}" remark for ${student.fullName} (${student.regNumber})`);
  return created(res, remark);
}

async function flag(req, res) {
  const student = await guardStudent(req, res);
  if (!student) return;
  const { remarkId } = req.params;
  const existing = await remarkModel.findById(remarkId);
  if (!existing) return notFound(res, 'Remark not found');
  if (existing.studentId !== student.id) return forbidden(res, 'Remark does not belong to this student');
  const remark = await remarkModel.update(remarkId, { isFlagged: !existing.isFlagged });
  logAudit(req, 'UPDATE', 'Remark', remarkId,
    `${remark.isFlagged ? 'Flagged' : 'Unflagged'} remark for ${student.fullName} (${student.regNumber})`);
  return ok(res, remark);
}

module.exports = { list, add, flag };
