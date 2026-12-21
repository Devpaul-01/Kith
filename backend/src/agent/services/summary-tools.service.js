const { ForbiddenError, ValidationError } = require('../../utils/errors');
const { assertAgentContext } = require('./context.service');
const { contributionReportArgsSchema, containerSummaryArgsSchema, memberSummaryArgsSchema, memberEngagementArgsSchema } = require('../validators/summary-tools.validator');

function summaryParameters(context, args) {
  // Both handlers require active membership, even without the registry gate.
  assertAgentContext(context);
  const parsed = containerSummaryArgsSchema.safeParse(args);
  if (!parsed.success) throw new ValidationError('Invalid summary arguments', null, parsed.error.issues);
  // Capture primitives before awaiting a service; model arguments cannot
  // supply identity, permissions, or a different workspace.
  return {
    workspaceId: context.workspace.id,
    containerId: parsed.data.container_id,
    isAdmin: context.member.role === 'admin',
    callerId: context.member.id,
  };
}

async function getContainerSummary({ context, args }) {
  const parameters = summaryParameters(context, args);
  // Load domain services only when selected, not during tool discovery.
  const containerService = require('../../services/container.service');
  return containerService.getSummary(parameters);
}

async function getLedgerSummary({ context, args }) {
  const parameters = summaryParameters(context, args);
  const containerService = require('../../services/container.service');
  const ledgerService = require('../../services/ledger.service');
  // The aggregate alone returns zero for an unknown container. First require
  // a live container in this workspace through the existing service boundary.
  // Discard its broader detail payload; only ledger aggregates reach the model.
  await containerService.getContainer({
    workspaceId: parameters.workspaceId,
    containerId: parameters.containerId,
    callerMemberId: parameters.callerId,
  });
  return ledgerService.getLedgerSummary(parameters);
}

const dayOf = (year, month, day) => new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10);

/** The period as UTC calendar days, both ends inclusive; null means unbounded on that side. */
function resolvePeriod({ period, from, to }, now = new Date()) {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  if (period === 'this_month') return { label: period, from: dayOf(year, month, 1), to: dayOf(year, month + 1, 0) };
  if (period === 'last_month') return { label: period, from: dayOf(year, month - 1, 1), to: dayOf(year, month, 0) };
  if (period === 'this_year') return { label: period, from: dayOf(year, 0, 1), to: dayOf(year, 11, 31) };
  if (from || to) return { label: 'custom', from: from ?? null, to: to ?? null };
  return { label: 'all_time', from: null, to: null };
}

async function getContributionReport({ context, args, now = new Date() }) {
  assertAgentContext(context);
  const parsed = contributionReportArgsSchema.safeParse(args);
  if (!parsed.success) throw new ValidationError('Invalid report arguments', null, parsed.error.issues);
  const workspaceId = context.workspace.id;
  const callerId = context.member.id;
  const isAdmin = context.member.role === 'admin';
  const { scope } = parsed.data;

  // Whose entries are read is decided here from the authenticated member, never from the model:
  // a member's report is always their own entries, whatever scope they ask for.
  let contributorId = isAdmin ? null : callerId;
  if (scope === 'member') {
    const target = parsed.data.member_id ?? callerId;
    if (!isAdmin && target !== callerId) throw new ForbiddenError('You can only view your own contributions');
    if (isAdmin) {
      const memberService = require('../../services/member.service');
      await memberService.getMember({ workspaceId, memberId: target, isAdmin });
    }
    contributorId = target;
  }
  let containerId = null;
  if (scope === 'container') {
    const containerService = require('../../services/container.service');
    // Requires a live container in this workspace; only the totals reach the model.
    await containerService.getContainer({ workspaceId, containerId: parsed.data.container_id, callerMemberId: callerId });
    containerId = parsed.data.container_id;
  }

  const period = resolvePeriod(parsed.data, now);
  const nextDay = period.to ? new Date(`${period.to}T00:00:00Z`) : null;
  if (nextDay) nextDay.setUTCDate(nextDay.getUTCDate() + 1);
  const reportService = require('../../services/contribution-report.service');
  const report = await reportService.getContributionReport({
    workspaceId, containerId, contributorId,
    fromIso: period.from ? `${period.from}T00:00:00.000Z` : null,
    toExclusiveIso: nextDay ? nextDay.toISOString() : null,
  });
  return {
    scope,
    ...(containerId ? { container_id: containerId } : {}),
    ...(scope === 'member' ? { member_id: contributorId } : {}),
    visibility: isAdmin ? 'all_members' : 'own_entries_only',
    period: { ...period, timezone: 'UTC' },
    base_currency: context.workspace.baseCurrency ?? null,
    entry_types: [...reportService.REPORT_ENTRY_TYPES],
    ...report,
  };
}

async function getMemberContributionSummary({ context, args }) {
  // Match the member-summary HTTP route: any active workspace member may
  // read a member's summary. No caller-supplied role or workspace is accepted.
  assertAgentContext(context);
  const parsed = memberSummaryArgsSchema.safeParse(args);
  if (!parsed.success) throw new ValidationError('Invalid summary arguments', null, parsed.error.issues);
  const parameters = {
    workspaceId: context.workspace.id,
    memberId: parsed.data.member_id,
  };
  const isAdmin = context.member.role === 'admin';
  const memberService = require('../../services/member.service');

  // Verify workspace ownership and non-deletion before reading aggregates.
  // Discard profile details; only the service-calculated summary reaches the model.
  await memberService.getMember({ ...parameters, isAdmin });
  return memberService.getContributionSummary(parameters);
}

async function getMemberEngagement({ context, args = {} }) {
  // The member service relies on the HTTP route's admin gate.
  assertAgentContext(context, 'admin');
  const parsed = memberEngagementArgsSchema.safeParse(args);
  if (!parsed.success) throw new ValidationError('Invalid engagement arguments', null, parsed.error.issues);
  const workspaceId = context.workspace.id;
  const memberService = require('../../services/member.service');
  const members = await memberService.getMemberEngagement({ workspaceId });

  // The legacy service's overdue_count is a hard-coded placeholder. Expose
  // only calculated fields, preserving their values without doing arithmetic.
  return members.map((member) => ({
    member_id: member.member_id,
    display_name: member.display_name,
    last_activity: member.last_activity,
    confirmed_contributions_count: member.confirmed_contributions_count,
    pending_contributions_count: member.pending_contributions_count,
    engagement_level: member.engagement_level,
  }));
}

module.exports = { getContainerSummary, getLedgerSummary, getContributionReport, resolvePeriod, getMemberContributionSummary, getMemberEngagement };
