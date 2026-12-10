const mongoose = require('mongoose');
const campusModel = require('../models/campusModel');
const librarySettingsModel = require('../models/librarySettingsModel');
const { assertCampusAccess } = require('../middleware/libraryScope');
const { cleanStringList, MAX_LIST_ENTRIES } = require('../utils/validation');
const { listKey } = require('../utils/catalogValidation');
const { logAudit, logError } = require('../utils/audit');
const { ok, badRequest, forbidden, notFound } = require('../views/response');

async function me(req, res) {
  const { isAdmin, campusId } = req.library;
  const [settings, campuses] = await Promise.all([
    librarySettingsModel.get(),
    isAdmin
      ? campusModel.findAll()
      : campusModel.findById(campusId).then((c) => (c && c.isActive ? [c] : [])),
  ]);
  return ok(res, {
    isAdmin,
    campus: isAdmin ? null : (campuses[0] || null),
    campuses,
    settings,
  });
}

async function listCampuses(req, res) {
  const { isAdmin, campusId } = req.library;
  const campuses = isAdmin
    ? await campusModel.findAll()
    : await campusModel.findById(campusId).then((c) => (c && c.isActive ? [c] : []));
  return ok(res, campuses);
}

async function updateCatalogSettings(req, res) {
  const { id } = req.params;
  if (!mongoose.isValidObjectId(id)) return notFound(res, 'Campus not found');
  if (!assertCampusAccess(req, id)) {
    logError(req, 403, `Library user attempted to edit another campus (${id}) — ${req.method} ${req.originalUrl}`);
    return forbidden(res, 'You can only manage your own campus');
  }
  const existing = await campusModel.findById(id);
  if (!existing || !existing.isActive) return notFound(res, 'Campus not found');

  const body = req.body || {};
  const data = {};
  for (const f of ['shelfLocations', 'categories']) {
    if (body[f] === undefined) continue;
    const r = cleanStringList(body[f], f);
    if (r.error) return badRequest(res, r.error);
    data[f] = r.value;
  }
  if (Object.keys(data).length === 0) return badRequest(res, 'No fields to update');

  // Optional `original`: the lists as the client loaded them. When given, only the client's diff
  // (entries it removed / added) is applied on top of the CURRENT stored list, so entries added
  // meanwhile (e.g. by a bulk import) survive. Without it the full list replaces the stored one.
  const original = body.original && typeof body.original === 'object' ? body.original : {};
  const originals = {};
  for (const f of Object.keys(data)) {
    if (original[f] === undefined) continue;
    const r = cleanStringList(original[f], `original ${f}`);
    if (r.error) return badRequest(res, r.error);
    originals[f] = r.value;
  }

  let current = existing;
  let updated = null;
  for (let attempt = 0; attempt < 3 && !updated; attempt++) {
    const set = { ...data };
    for (const f of Object.keys(originals)) {
      const nextKeys = new Set(data[f].map(listKey));
      const origKeys = new Set(originals[f].map(listKey));
      const kept = current[f].filter((v) => origKeys.has(listKey(v)) ? nextKeys.has(listKey(v)) : true);
      const keptKeys = new Set(kept.map(listKey));
      const added = data[f].filter((v) => !origKeys.has(listKey(v)) && !keptKeys.has(listKey(v)));
      set[f] = [...kept, ...added];
      if (set[f].length > MAX_LIST_ENTRIES) return badRequest(res, `${f} can have at most ${MAX_LIST_ENTRIES} entries`);
    }
    const expected = {};
    for (const f of Object.keys(originals)) expected[f] = current[f];
    if (Object.keys(expected).length === 0) {
      updated = await campusModel.update(id, set);
    } else {
      updated = await campusModel.updateIfUnchanged(id, set, expected);
      if (!updated) {
        current = await campusModel.findById(id);   // changed concurrently: re-merge on fresh state
        if (!current || !current.isActive) return notFound(res, 'Campus not found');
      }
    }
    if (updated) Object.assign(data, Object.fromEntries(Object.keys(originals).map((f) => [f, set[f]])));
  }
  if (!updated) return res.status(409).json({ success: false, message: 'Settings changed while saving — please reload and try again' });

  const changes = Object.keys(data)
    .filter((f) => JSON.stringify(data[f]) !== JSON.stringify(existing[f]))
    .map((f) => `${f} updated (${existing[f].length} -> ${data[f].length} entries)`);
  await logAudit(req, 'UPDATE', 'Campus', id,
    `Updated catalog settings for campus "${existing.name}": ${changes.join(', ') || 'no changes'}`);
  return ok(res, updated);
}

module.exports = { me, listCampuses, updateCatalogSettings };
