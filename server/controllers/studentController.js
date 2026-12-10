const bcrypt = require('bcryptjs');
const cloudinary = require('../utils/cloudinary');
const studentModel = require('../models/studentModel');
const { logAudit } = require('../utils/audit');
const clearance = require('../services/clearanceService');
const { ok, created, badRequest, forbidden, notFound } = require('../views/response');

async function listByBatch(req, res) {
  const { batchId } = req.params;
  if (req.user.role === 'TEACHER' && !req.user.batchIds.includes(batchId)) {
    return forbidden(res);
  }
  const students = await studentModel.findByBatch(batchId);
  return ok(res, students);
}

async function getOne(req, res) {
  const student = await studentModel.findById(req.params.id, { withBatch: true });
  if (!student || !student.isActive) return notFound(res, 'Student not found');
  
  if (req.user.role === 'STUDENT' && req.user.id !== student.id) {
    return forbidden(res);
  }
  
  if (req.user.role === 'TEACHER' && !req.user.batchIds.includes(student.batchId)) {
    return forbidden(res);
  }
  return ok(res, student);
}

async function create(req, res) {
  const fullName  = typeof req.body.fullName  === 'string' ? req.body.fullName.trim()  : '';
  const regNumber = typeof req.body.regNumber === 'string' ? req.body.regNumber.trim() : '';
  const { batchId, password } = req.body;
  if (!fullName || !regNumber || !batchId) return badRequest(res, 'Missing required fields');
  if (password != null && password !== '' && typeof password !== 'string') return badRequest(res, 'Invalid password');
  if (req.user.role === 'TEACHER' && !req.user.batchIds.includes(batchId)) {
    return forbidden(res);
  }

  const hashedPassword = password ? await bcrypt.hash(password, 12) : null;

  const student = await studentModel.create({
    fullName, regNumber, batchId,
    password: hashedPassword,
  });
  logAudit(req, 'CREATE', 'Student', student.id, `Created student ${student.fullName} (${student.regNumber})`);
  return created(res, student);
}

// multer has already uploaded the image to Cloudinary before this handler runs,
// so every rejected request must delete it again (best effort).
function destroyUpload(publicId) {
  if (!publicId) return Promise.resolve();
  return cloudinary.uploader.destroy(publicId)
    .catch((err) => console.error('[students] cloudinary cleanup', err.message));
}

// "https://res.cloudinary.com/<cloud>/image/upload/v123/ssi/students/abc.jpg" -> "ssi/students/abc"
function publicIdFromUrl(url) {
  const m = typeof url === 'string' && url.match(/\/upload\/(?:v\d+\/)?(ssi\/students\/[^./]+)/);
  return m ? m[1] : null;
}

async function updatePhoto(req, res) {
  const newId = req.file?.filename;
  let student;
  try {
    student = await studentModel.findById(req.params.id);
  } catch (err) {
    await destroyUpload(newId);
    throw err;
  }
  if (!student || !student.isActive) { await destroyUpload(newId); return notFound(res, 'Student not found'); }
  if (req.user.role === 'TEACHER' && !req.user.batchIds.includes(student.batchId)) {
    await destroyUpload(newId);
    return forbidden(res);
  }
  if (!req.file) return badRequest(res, 'No image file provided');

  let updated;
  try {
    updated = await studentModel.update(req.params.id, { photo: req.file.path });
  } catch (err) {
    await destroyUpload(newId);
    throw err;
  }
  // The previous photo was never deleted; remove it now that it is replaced.
  const oldId = publicIdFromUrl(student.photo);
  if (oldId && oldId !== newId) await destroyUpload(oldId);
  logAudit(req, 'UPDATE', 'Student', student.id, `Updated photo for ${student.fullName} (${student.regNumber})`);
  return ok(res, updated);
}

async function update(req, res) {
  const student = await studentModel.findById(req.params.id);
  if (!student || !student.isActive) return notFound(res, 'Student not found');

  if (req.user.role === 'TEACHER' && !req.user.batchIds.includes(student.batchId)) {
    return forbidden(res);
  }
  const { 
    fullName, regNumber,
    password
  } = req.body;
  
  const updateData = {};
  if (fullName       !== undefined) updateData.fullName       = String(fullName).trim();
  if (regNumber      !== undefined) updateData.regNumber      = String(regNumber).trim();
  if (updateData.fullName === '' || updateData.regNumber === '')
    return badRequest(res, 'Name and Reg No. cannot be blank');
  if (password && typeof password !== 'string') return badRequest(res, 'Invalid password');

  if (password) {
    updateData.password = await bcrypt.hash(password, 12);
  }

  const updated = await studentModel.update(req.params.id, updateData);
  logAudit(req, 'UPDATE', 'Student', updated.id, `Updated student ${updated.fullName} (${updated.regNumber})`);
  return ok(res, updated);
}

const describeDuesFor = clearance.describeDues;

async function remove(req, res) {
  const student = await studentModel.findById(req.params.id);
  if (!student || !student.isActive) return notFound(res, 'Student not found');
  if (req.user.role === 'TEACHER' && !req.user.batchIds.includes(student.batchId)) {
    return forbidden(res);
  }
  await studentModel.softDelete(req.params.id);
  // Best effort: a failure to compute library dues never blocks deactivation.
  let duesNote = '';
  try {
    const d = describeDuesFor(await clearance.duesFor(student.id));
    if (d) duesNote = ` — library dues pending: ${d}`;
  } catch (err) { console.error('[students] library dues lookup', err.message); }
  await logAudit(req, 'DELETE', 'Student', student.id, `Deactivated student ${student.fullName} (${student.regNumber})${duesNote}`);
  return ok(res, null, 'Student deactivated');
}

async function batchReport(req, res) {
  const { batchId } = req.params;
  if (req.user.role === 'TEACHER' && !req.user.batchIds.includes(batchId)) {
    return forbidden(res);
  }
  const data = await studentModel.findBatchReport(batchId);
  return ok(res, data);
}

async function search(req, res) {
  const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
  if (q.length < 2) return ok(res, []);
  const batchIds = req.user.role === 'TEACHER' ? req.user.batchIds : null;
  const results = await studentModel.search(q, batchIds);
  return ok(res, results);
}

module.exports = { listByBatch, getOne, create, update, updatePhoto, remove, batchReport, search };
