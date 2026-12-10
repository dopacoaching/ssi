const mongoose = require('mongoose');
const { Notification, normalize } = require('../models/schemas');
const { sweep } = require('../services/tabAlertService');
const { ok, notFound } = require('../views/response');

const view = (n) => {
  const x = normalize(n);
  return {
    id: x.id, type: x.type, title: x.title, body: x.body || '', link: x.link || '',
    meta: x.meta || {}, readAt: x.readAt || null, createdAt: x.createdAt, updatedAt: x.updatedAt,
  };
};

const unreadOf = (userId) => Notification.countDocuments({ userId, readAt: null });

async function list(req, res) {
  await sweep();
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 30));
  const [rows, unreadCount] = await Promise.all([
    Notification.find({ userId: req.user.id }).sort({ updatedAt: -1 }).limit(limit).lean(),
    unreadOf(req.user.id),
  ]);
  return ok(res, { items: rows.map(view), unreadCount });
}

async function unreadCount(req, res) {
  await sweep();
  return ok(res, { count: await unreadOf(req.user.id) });
}

async function markRead(req, res) {
  if (!mongoose.isValidObjectId(req.params.id)) return notFound(res, 'Notification not found');
  const n = await Notification.findOneAndUpdate(
    { _id: req.params.id, userId: req.user.id },
    [{ $set: { readAt: { $ifNull: ['$readAt', '$$NOW'] } } }],
    { new: true, timestamps: false },
  ).lean();
  if (!n) return notFound(res, 'Notification not found');
  return ok(res, view(n));
}

async function markAllRead(req, res) {
  const r = await Notification.updateMany(
    { userId: req.user.id, readAt: null },
    { $set: { readAt: new Date() } },
    { timestamps: false },
  );
  return ok(res, { updated: r.modifiedCount });
}

module.exports = { list, unreadCount, markRead, markAllRead };
