// src/controllers/notification.controller.js
//
// Inbox logic lives in services/notification_inbox.service.js (kept
// distinct from services/notification.service.js, the central sender
// used elsewhere in the app).

const { success, paginate } = require('../utils/response');
const { getPagination } = require('../utils/pagination');
const inboxService = require('../services/notification_inbox.service');
const { parseIsRead, parseWorkspaceId } = require('../utils/notificationQuery');

async function listNotifications(req, res, next) {
  try {
    const memberId = req.member.id;
    const { page, perPage, offset } = getPagination(req.query);

    const { notifications, unread_count, count } = await inboxService.listNotifications({
      memberId, page, perPage, offset,
      isRead: parseIsRead(req.query.is_read),
      // resolveMember already pinned req.member to this workspace; pass the resolved one so the
      // list can never be filtered by a different workspace than the member row belongs to.
      workspaceId: req.member.workspaceId,
    });

    paginate(res, { notifications, unread_count }, count, page, perPage);
  } catch (err) { next(err); }
}

async function getUnreadCount(req, res, next) {
  try {
    const count = await inboxService.getUnreadCount({ memberId: req.member.id });
    success(res, { unread_count: count });
  } catch (err) { next(err); }
}

async function markAsRead(req, res, next) {
  try {
    const { notificationId } = req.params;
    const notification = await inboxService.markAsRead({
      notificationId,
      userId:      req.user.id,
      workspaceId: parseWorkspaceId(req.query.workspace_id) || parseWorkspaceId(req.body?.workspace_id),
    });
    success(res, { notification });
  } catch (err) { next(err); }
}

async function markAllAsRead(req, res, next) {
  try {
    const updatedCount = await inboxService.markAllAsRead({
      memberId: req.member.id,
      workspaceId: parseWorkspaceId(req.body?.workspace_id),
    });
    success(res, { updated_count: updatedCount });
  } catch (err) { next(err); }
}

module.exports = { listNotifications, getUnreadCount, markAsRead, markAllAsRead };
