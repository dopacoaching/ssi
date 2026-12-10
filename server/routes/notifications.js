const router = require('express').Router();
const { verifyToken, requireRole } = require('../middleware/auth');
const ctrl = require('../controllers/notificationController');
const asyncHandler = require('../middleware/asyncHandler');

const staff = [verifyToken, requireRole('ADMIN', 'TEACHER')];

router.get('/',               ...staff, asyncHandler(ctrl.list));
router.get('/unread-count',   ...staff, asyncHandler(ctrl.unreadCount));
router.post('/read-all',      ...staff, asyncHandler(ctrl.markAllRead));
router.post('/:id/read',      ...staff, asyncHandler(ctrl.markRead));

module.exports = router;
