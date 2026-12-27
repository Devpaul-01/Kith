// src/routes/workspace.routes.js
//
// One small Router per resource (member/invite/group/container/
// participant/ledger/dispute/task/milestone .routes.js), each mounted
// here at the exact path prefix it occupies.
const router = require('express').Router({ mergeParams: true });

const wCtrl = require('../controllers/workspace.controller');
const dashboardCtrl = require('../controllers/dashboard.controller');
const auditCtrl = require('../controllers/audit.controller');
const searchCtrl = require('../controllers/search.controller');
const lCtrl = require('../controllers/ledger.controller'); // workspace-wide /ledger/export only

const { requireAuth, loadDbUser }   = require('../middleware/auth');
const { requireMembership }         = require('../middleware/workspace');
const { requireAdmin }              = require('../middleware/role');
const { uploadLimiter, userGeneralLimiter } = require('../middleware/rateLimiter');

// Apply auth + active-membership check to EVERY route in this router.
// userGeneralLimiter is mounted here (AFTER requireAuth has populated
// req.user) so it can genuinely key by user id.
router.use(requireAuth, loadDbUser, requireMembership, userGeneralLimiter);

// ── Workspace ──────────────────────────────────────────────────────
router.get('/',           wCtrl.getWorkspace);
router.patch('/',         requireAdmin, wCtrl.updateWorkspace);
router.delete('/',        requireAdmin, wCtrl.deleteWorkspace);
router.get('/dashboard',  dashboardCtrl.getDashboard);
router.get('/settings',   requireAdmin, wCtrl.getSettings);
router.patch('/settings', requireAdmin, wCtrl.updateSettings);

// Cross-entity search across members + containers
router.get('/search', searchCtrl.searchWorkspace);

// Admin broadcast — send admin_announcement to all (or role-filtered) members
router.post('/announce',  requireAdmin, wCtrl.announceToWorkspace);

// Paginated, filterable audit log. Members get a limited view (see audit_log.service);
// export and the people lookup stay admin-only.
router.get('/audit-log',        auditCtrl.getAuditLog);
router.get('/audit-log/export', requireAdmin, auditCtrl.exportAuditLog);
// Filter sources for the Activities page: every action the log can hold, and every
// person who can appear as an actor (removed members included).
router.get('/audit-log/actions', auditCtrl.getAuditActions);
router.get('/audit-log/actors',  requireAdmin, auditCtrl.getAuditActors);

// Overdue contribution summary across all active containers
router.get('/overdue-summary', requireAdmin, dashboardCtrl.getOverdueSummary);

// Workspace avatar upload
router.post('/avatar-upload-url', requireAdmin, uploadLimiter, wCtrl.getAvatarUploadUrl);

// Workspace-wide ledger export — filterable via ?container_id=.
router.get('/ledger/export', requireAdmin, lCtrl.exportLedger);

// ── Sub-resources ────────────────────────────────────────────────────
router.use('/members',    require('./member.routes'));
router.use('/invites',    require('./workspace-invites.routes'));
router.use('/groups',     require('./group.routes'));
router.use('/containers', require('./container.routes'));
router.use('/disputes',   require('./dispute.routes'));
router.use('/',           require('./milestone.routes'));

module.exports = router;
