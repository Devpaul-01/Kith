const { supabaseAdmin, read, unavailable } = require('./shared');
const { BusinessRuleError } = require('../../utils/errors');
const cap = require('./daily-cap');

const limit = () => cap.limitFor('AGENT_ANNOUNCE_DAILY_CAP', 3);

async function load({ workspaceId }) {
  await cap.assertCapAvailable({ kind: 'announce', workspaceId, limit: limit() });
  const members = await read(supabaseAdmin.from('workspace_members').select('role')
    .eq('workspace_id', workspaceId).eq('is_active', true).is('deleted_at', null));
  if (!members.length) throw new BusinessRuleError('There is nobody to announce to');
  const admins = members.filter((member) => member.role === 'admin').length;
  return { recipients: { all: members.length, admin: admins, member: members.length - admins } };
}

async function apply({ workspaceId, parameters, proposalId, actorCtx }) {
  await cap.claimCap({ kind: 'announce', workspaceId, limit: limit() });
  const workspaces = require('../workspace.service');
  const dedupKey = `announce:${proposalId}`;
  await workspaces.announceToWorkspace({ workspaceId, ...parameters, actorCtx, dedupKey });
  // Notification sending swallows per-recipient failures, so confirm something arrived.
  if (!await delivered(workspaceId, dedupKey)) throw unavailable();
  return { target_id: workspaceId };
}

async function delivered(workspaceId, dedupKey) {
  const { count, error } = await supabaseAdmin.from('notifications').select('*', { count: 'exact', head: true })
    .eq('workspace_id', workspaceId).like('dedup_key', `${dedupKey}:%`);
  return !error && count > 0;
}

async function reconcile({ workspaceId, proposalId }) {
  return await delivered(workspaceId, `announce:${proposalId}`) ? { target_id: workspaceId } : null;
}

module.exports = { load, apply, reconcile };
