// src/services/notification_inbox.service.js
//
// Named notification_inbox.service.js (not notification.service.js)
// because that name is already taken by the central notification
// *sender*. This module is the distinct concern of a recipient
// reading/managing their own inbox — list, unread count, mark-as-read,
// mark-all-as-read.

const { supabaseAdmin } = require('../config/supabase');
const { NotFoundError } = require('../utils/errors');

async function listNotifications({ memberId, perPage, offset, isRead, workspaceId }) {
  let query = supabaseAdmin
    .from('notifications')
    .select('*', { count: 'exact' })
    .eq('recipient_id', memberId)
    .order('created_at', { ascending: false })
    .range(offset, offset + perPage - 1);

  if (isRead     !== undefined) query = query.eq('is_read', isRead === true || isRead === 'true');
  if (workspaceId)              query = query.eq('workspace_id', workspaceId);

  const [{ data: notifications, count }, { count: unreadCount }] = await Promise.all([
    query,
    supabaseAdmin.from('notifications').select('*', { count: 'exact', head: true }).eq('recipient_id', memberId).eq('is_read', false),
  ]);

  return {
    notifications: notifications || [],
    unread_count:  unreadCount || 0,
    count:         count || 0,
  };
}

async function getUnreadCount({ memberId }) {
  const { count, error } = await supabaseAdmin
    .from('notifications').select('*', { count: 'exact', head: true }).eq('recipient_id', memberId).eq('is_read', false);

  if (error) throw new Error(error.message);
  return count || 0;
}

/**
 * Marks ONE notification read.
 *
 * Authorisation comes from the notification itself, not from a "current
 * workspace" guess: the notification's recipient must be one of the CALLER'S
 * OWN active memberships. A client-supplied workspaceId is never trusted on
 * its own - it only narrows that set (a notification from a different workspace
 * is then invisible). Every failure is the same 404 so ids cannot be probed
 * for existence across users or workspaces.
 *
 * Removed members (is_active=false / soft-deleted) own no active membership,
 * so they can mark nothing read (audit F-03: their member_removed
 * notification is push-only, see TEMPLATES).
 */
async function markAsRead({ notificationId, userId, workspaceId }) {
  let membershipQuery = supabaseAdmin
    .from('workspace_members')
    .select('id')
    .eq('user_id', userId)
    .eq('is_active', true)
    .is('deleted_at', null);
  if (workspaceId) membershipQuery = membershipQuery.eq('workspace_id', workspaceId);

  const { data: memberships, error: memberErr } = await membershipQuery;
  if (memberErr) throw new Error(memberErr.message);

  const memberIds = (memberships || []).map((m) => m.id);
  if (memberIds.length === 0) throw new NotFoundError('Notification not found');

  let update = supabaseAdmin
    .from('notifications')
    .update({ is_read: true, read_at: new Date().toISOString() })
    .eq('id', notificationId)
    .in('recipient_id', memberIds);
  if (workspaceId) update = update.eq('workspace_id', workspaceId);

  const { data, error } = await update.select().maybeSingle();

  if (error) throw new Error(error.message);
  if (!data) throw new NotFoundError('Notification not found');

  return data;
}

async function markAllAsRead({ memberId, workspaceId }) {
  const now = new Date().toISOString();

  let query = supabaseAdmin
    .from('notifications')
    .update({ is_read: true, read_at: now })
    .eq('recipient_id', memberId)
    .eq('is_read', false)
    .select('id');

  if (workspaceId) query = query.eq('workspace_id', workspaceId);

  const { data, error } = await query;
  if (error) throw new Error(error.message);

  return (data || []).length;
}

module.exports = { listNotifications, getUnreadCount, markAsRead, markAllAsRead };
