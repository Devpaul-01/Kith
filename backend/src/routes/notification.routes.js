// src/routes/notification.routes.js
const router = require('express').Router();
const { uuidParams } = require('../middleware/uuidParams');
uuidParams(router, ['notificationId']);
const ctrl   = require('../controllers/notification.controller');
const { requireAuth, loadDbUser } = require('../middleware/auth');
const logger = require('../utils/logger');

const { supabaseAdmin } = require('../config/supabase');
const { NotFoundError } = require('../utils/errors');
const { parseIsRead, parseWorkspaceId, parsePositiveInt } = require('../utils/notificationQuery');

/**
 * Validates every notification query/body parameter up front so malformed
 * input is a 400 instead of being silently coerced (audit F-08) or reaching
 * Postgres as an invalid uuid literal. Parsed values are left on req.query /
 * req.body untouched; controllers re-parse what they use.
 */
function validateNotificationParams(req, res, next) {
  try {
    parseWorkspaceId(req.query.workspace_id, 'workspace_id');
    parseWorkspaceId(req.body?.workspace_id, 'workspace_id');
    parseIsRead(req.query.is_read);
    parsePositiveInt(req.query.page, 'page');
    parsePositiveInt(req.query.per_page, 'per_page');
    next();
  } catch (err) {
    next(err);
  }
}

/**
 * Notifications are user-scoped but operations need a workspace_member id
 * (notifications reference a recipient_id which is a workspace_members.id).
 *
 * This middleware resolves the caller's member id from their active memberships.
 * Optionally scoped to a specific workspace via ?workspace_id=<id>.
 */
async function resolveMember(req, res, next) {
  try {
    const workspaceId =
      req.params.workspaceId ||
      parseWorkspaceId(req.query.workspace_id) ||
      parseWorkspaceId(req.body?.workspace_id) ||
      null;

    let query = supabaseAdmin
      .from('workspace_members')
      .select('id, role, workspace_id, display_name')
      .eq('user_id', req.user.id)
      .eq('is_active', true)
      .is('deleted_at', null);

    if (workspaceId) {
      query = query.eq('workspace_id', workspaceId);
    }

    const { data, error } = await query
      .order('joined_at', { ascending: false })
      .limit(1);

    if (error) {
      logger.error('resolveMember query failed', { userId: req.user?.id, error: error.message });
      return next(error);
    }

    const member = data?.[0];

    if (!member) {
      return next(new NotFoundError('No active membership found'));
    }

    req.member = {
      id:          member.id,
      role:        member.role,
      workspaceId: member.workspace_id,
      displayName: member.display_name,
    };

    next();
  } catch (err) {
    logger.error('resolveMember error', { userId: req.user?.id, error: err.message });
    next(err);
  }
}

// ── Routes ────────────────────────────────────────────────────────

router.get('/count',      requireAuth, loadDbUser, validateNotificationParams, resolveMember, ctrl.getUnreadCount);
router.get('/',           requireAuth, loadDbUser, validateNotificationParams, resolveMember, ctrl.listNotifications);
router.patch('/read-all', requireAuth, loadDbUser, validateNotificationParams, resolveMember, ctrl.markAllAsRead);
// Mark-as-read deliberately does NOT use resolveMember. That middleware falls back to the
// caller's most recently joined workspace, which made a notification from any other
// workspace answer 404 (audit F-01). The controller authorises through the notification
// itself: it must belong to one of the caller's own active memberships (and to the
// requested workspace, if one is given).
router.patch('/:notificationId/read', requireAuth, loadDbUser, validateNotificationParams, ctrl.markAsRead);

module.exports = router;
