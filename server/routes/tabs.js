const router = require('express').Router();
const { verifyToken, requireRole } = require('../middleware/auth');
const ctrl = require('../controllers/tabController');
const asyncHandler = require('../middleware/asyncHandler');

const staff = [verifyToken, requireRole('ADMIN', 'TEACHER')];

router.get('/overview',            ...staff, asyncHandler(ctrl.overview));
router.post('/issue',              ...staff, asyncHandler(ctrl.issue));
router.post('/collect',            ...staff, asyncHandler(ctrl.collect));
router.post('/logs/:id/undo',      ...staff, asyncHandler(ctrl.undo));
router.patch('/students/flags',    ...staff, asyncHandler(ctrl.setFlags));
router.get('/students/:id',        ...staff, asyncHandler(ctrl.studentTab));

module.exports = router;
