const { AuditLog } = require('../models/schemas');

// On Vercel the function can freeze right after the response, dropping
// fire-and-forget writes; waitUntil keeps it alive until they finish.
// Optional so local dev works without the package.
let vercelWaitUntil = null;
try { ({ waitUntil: vercelWaitUntil } = require('@vercel/functions')); } catch (_) { /* local dev */ }

function keepAlive(promise) {
  if (vercelWaitUntil) {
    try { vercelWaitUntil(promise); } catch (_) { /* no request context */ }
  }
  return promise;
}

function logAudit(...args) { return keepAlive(writeAudit(...args)); }
function logAuditMany(...args) { return keepAlive(writeAuditMany(...args)); }
function logError(...args) { return keepAlive(writeError(...args)); }
function logFailedLogin(...args) { return keepAlive(writeFailedLogin(...args)); }

async function writeAudit(req, action, entity, entityId, description) {
  try {
    await AuditLog.create({
      userId:   req.user?.id   ?? null,
      userName: req.user?.name ?? null,
      userRole: req.user?.role ?? null,
      action,
      entity,
      entityId: entityId || '',
      description,
    });
  } catch (err) {
    console.error('[audit]', err.message);
  }
}

// Batched variant: entries = [{ action, entity, entityId, description }].
// Same fields as logAudit; errors are swallowed.
async function writeAuditMany(req, entries) {
  if (!entries || entries.length === 0) return;
  try {
    const docs = entries.map((e) => ({
      userId:   req.user?.id   ?? null,
      userName: req.user?.name ?? null,
      userRole: req.user?.role ?? null,
      action:   e.action,
      entity:   e.entity,
      entityId: e.entityId ? String(e.entityId) : '',
      description: e.description,
    }));
    await AuditLog.insertMany(docs, { ordered: false });
  } catch (err) {
    console.error('[audit]', err.message);
  }
}

async function writeError(req, statusCode, message) {
  try {
    const method = req?.method || '';
    const path   = req?.originalUrl || '';
    await AuditLog.create({
      userId:   req?.user?.id   ?? null,
      userName: req?.user?.name ?? null,
      userRole: req?.user?.role ?? null,
      action:      'ERROR',
      entity:      'System',
      entityId:    '',
      description: `${statusCode} ${method} ${path} — ${message}`,
    });
  } catch (err) {
    console.error('[audit]', err.message);
  }
}

async function writeFailedLogin(identifier, reason) {
  try {
    await AuditLog.create({
      userId:   null,
      userName: null,
      userRole: null,
      action:      'FAILED_LOGIN',
      entity:      'Auth',
      entityId:    '',
      description: `Failed login for "${identifier}" — ${reason}`,
    });
  } catch (err) {
    console.error('[audit]', err.message);
  }
}

module.exports = { logAudit, logAuditMany, logError, logFailedLogin };
