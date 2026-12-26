// A reminder an admin asks for, limited per member (once a day per container) and
// per workspace. Only unpaid contribution targets are reminded.
const { supabaseAdmin, read, readContainer, unavailable } = require('./shared');
const { BusinessRuleError } = require('../../utils/errors');
const { PAID_STATUSES } = require('../../constants/ledger-status');
const audit = require('../audit.service');
const { AUDIT_ACTIONS } = require('../../constants/audit-actions');
const cap = require('./daily-cap');

const MAX_RECIPIENTS = 50;
const COOLDOWN_MS = 24 * 60 * 60 * 1000;
const limit = () => cap.limitFor('AGENT_REMINDER_DAILY_CAP', 5);

async function load({ workspaceId, ids }) {
  await cap.assertCapAvailable({ kind: 'remind', workspaceId, limit: limit() });
  const container = await readContainer({ workspaceId, containerId: ids.container_id });
  if (container.status !== 'active' || !container.enable_money) {
    throw new BusinessRuleError('Reminders need an active container that tracks money');
  }
  // A recurring pool is owed per open cycle; an event is owed once.
  let cycleIds = [];
  if (container.container_type === 'recurring') {
    cycleIds = (await read(supabaseAdmin.from('container_cycles').select('id')
      .eq('container_id', ids.container_id).eq('status', 'open'))).map((cycle) => cycle.id);
    if (!cycleIds.length) throw new BusinessRuleError('This pool has no open cycle to remind about');
  }
  const scoped = (query) => (cycleIds.length ? query.in('cycle_id', cycleIds) : query.is('cycle_id', null));
  const targets = await read(scoped(supabaseAdmin.from('contributor_targets')
    .select('workspace_member_id, target_amount, target_currency').eq('container_id', ids.container_id).eq('is_current', true)));
  const entries = await read(scoped(supabaseAdmin.from('ledger_entries')
    .select('contributor_id, base_amount').eq('container_id', ids.container_id).eq('entry_type', 'contribution')
    .in('status', PAID_STATUSES)));
  const owed = new Map();
  for (const target of targets) {
    const current = owed.get(target.workspace_member_id) ?? { amount: 0, currency: target.target_currency };
    current.amount += Number(target.target_amount);
    owed.set(target.workspace_member_id, current);
  }
  for (const entry of entries) {
    const current = owed.get(entry.contributor_id);
    if (current) current.amount -= Number(entry.base_amount);
  }
  const unpaid = [...owed].filter(([, value]) => value.amount >= 0.005);
  if (!unpaid.length) throw new BusinessRuleError('Nobody has an unpaid contribution here');
  const unpaidIds = unpaid.map(([id]) => id);
  // Proxy members cannot read notifications, so they are not counted as reminded.
  const members = await read(supabaseAdmin.from('workspace_members').select('id, display_name')
    .eq('workspace_id', workspaceId).in('id', unpaidIds).eq('is_active', true).eq('is_proxy', false).is('deleted_at', null).order('id'));
  const recent = await read(supabaseAdmin.from('notifications').select('recipient_id')
    .eq('workspace_id', workspaceId).eq('type', 'manual_reminder').eq('reference_id', ids.container_id)
    .gte('created_at', new Date(Date.now() - COOLDOWN_MS).toISOString()));
  const cooling = new Set(recent.map((row) => row.recipient_id));
  const recipients = members.filter((member) => !cooling.has(member.id)).map((member) => ({
    id: member.id, name: member.display_name.slice(0, 40),
    amount: Math.round(owed.get(member.id).amount * 100) / 100, currency: owed.get(member.id).currency,
  }));
  if (!recipients.length) {
    throw new BusinessRuleError(cooling.size ? 'Everyone unpaid was already reminded in the last 24 hours' : 'Nobody unpaid can receive a reminder');
  }
  if (recipients.length > MAX_RECIPIENTS) throw new BusinessRuleError(`At most ${MAX_RECIPIENTS} members can be reminded at once`);
  return { container_name: container.name, recipients, recently_reminded: members.length - recipients.length,
    not_reachable: unpaid.length - members.length };
}

async function apply({ workspaceId, ids, view, proposalId, actorCtx }) {
  await cap.claimCap({ kind: 'remind', workspaceId, limit: limit() });
  const notification = require('../notification.service');
  // One per member, container and day, enforced by the notification's unique key.
  const day = new Date().toISOString().slice(0, 10);
  const dedupKey = `manual_reminder:${ids.container_id}:${day}`;
  for (const recipient of view.recipients) {
    await notification.send({ type: 'manual_reminder', workspaceId, recipientIds: [recipient.id], referenceType: 'container',
      referenceId: ids.container_id, variables: { amount: `${recipient.amount} ${recipient.currency}`, container: view.container_name }, dedupKey });
  }
  const { count, error } = await supabaseAdmin.from('notifications').select('*', { count: 'exact', head: true })
    .eq('workspace_id', workspaceId).like('dedup_key', `${dedupKey}:%`);
  if (error || !count) throw unavailable();
  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.CONTRIBUTION_REMINDER_SENT, targetType: 'container',
    targetId: ids.container_id, metadata: { proposal_id: proposalId, recipient_count: view.recipients.length } });
  return { target_id: ids.container_id };
}

module.exports = { load, apply };
