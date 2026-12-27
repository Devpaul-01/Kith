// P-01: everything an admin would otherwise check in five places, read in one call.
// Counts are exact; each list shows the oldest or most urgent few.
const { supabaseAdmin, read } = require('../../services/reviewed/shared');
const { AppError } = require('../../utils/errors');
const dashboardService = require('../../services/dashboard.service');
const { assertAgentContext } = require('./context.service');

const SHOWN = 8;
const text = (value) => String(value ?? '').slice(0, 80);

async function readPage(query) {
  let response;
  try { response = await query; } catch { response = null; }
  if (!response || response.error || !Array.isArray(response.data) || !Number.isInteger(response.count)) {
    throw new AppError('Workspace information is unavailable. Please try again.', 503, 'AGENT_TOOL_FAILED');
  }
  return response;
}

async function getAttentionItems({ context }) {
  assertAgentContext(context, 'admin');
  const workspaceId = context.workspace.id;
  const today = new Date().toISOString().slice(0, 10);

  const containers = await read(supabaseAdmin.from('containers').select('id, name')
    .eq('workspace_id', workspaceId).is('deleted_at', null).eq('status', 'active'));
  const containerNames = new Map(containers.map((row) => [row.id, row.name]));
  const containerIds = containers.map((row) => row.id);
  const tasks = () => supabaseAdmin.from('container_tasks')
    .select('id, container_id, title, assigned_to, due_date, completed_at', { count: 'exact' })
    .in('container_id', containerIds).is('deleted_at', null);
  const none = { data: [], count: 0 };

  const [overdue, payments, disputes, toConfirm, late] = await Promise.all([
    dashboardService.getOverdueSummaryData({ workspaceId }),
    containerIds.length ? readPage(supabaseAdmin.from('ledger_entries')
      .select('id, container_id, contributor_id, base_amount, status, recorded_at', { count: 'exact' })
      .eq('workspace_id', workspaceId).in('container_id', containerIds).eq('entry_type', 'contribution')
      .in('status', ['pending', 'proof_uploaded']).order('recorded_at', { ascending: true }).range(0, SHOWN - 1)) : none,
    readPage(supabaseAdmin.from('disputes').select('id, raised_by, reason, raised_at', { count: 'exact' })
      .eq('workspace_id', workspaceId).eq('status', 'open').order('raised_at', { ascending: true }).range(0, SHOWN - 1)),
    containerIds.length ? readPage(tasks().eq('status', 'completed').is('admin_confirmed_at', null)
      .order('completed_at', { ascending: true }).range(0, SHOWN - 1)) : none,
    containerIds.length ? readPage(tasks().in('status', ['pending', 'in_progress', 'overdue']).lt('due_date', today)
      .order('due_date', { ascending: true }).range(0, SHOWN - 1)) : none,
  ]);

  const memberIds = [...new Set([
    ...payments.data.map((row) => row.contributor_id), ...disputes.data.map((row) => row.raised_by),
    ...toConfirm.data.map((row) => row.assigned_to), ...late.data.map((row) => row.assigned_to),
  ].filter(Boolean))];
  const members = memberIds.length ? await read(supabaseAdmin.from('workspace_members').select('id, display_name')
    .eq('workspace_id', workspaceId).in('id', memberIds)) : [];
  const names = new Map(members.map((row) => [row.id, row.display_name]));

  const taskItem = (row) => ({ task_id: row.id, container_id: row.container_id, title: text(row.title),
    container: text(containerNames.get(row.container_id)), assignee: row.assigned_to ? text(names.get(row.assigned_to)) : null,
    due_date: row.due_date });
  return {
    base_currency: context.workspace.baseCurrency,
    overdue_contributions: {
      member_count: overdue.overdue_count,
      items: overdue.overdue.slice(0, SHOWN).map((member) => ({
        member_id: member.member_id, member: text(member.display_name),
        containers: member.containers.slice(0, 3).map((row) => ({ container_id: row.container_id,
          container: text(row.container_name), outstanding: row.outstanding, currency: row.currency, due_date: row.due_date })),
      })),
      note: 'Dated targets in active events only; recurring pool cycles are not included.',
    },
    payments_awaiting_confirmation: { count: payments.count, items: payments.data.map((row) => ({
      entry_id: row.id, container_id: row.container_id, container: text(containerNames.get(row.container_id)),
      member: text(names.get(row.contributor_id)), amount: row.base_amount, proof_uploaded: row.status === 'proof_uploaded',
      recorded_at: row.recorded_at })) },
    open_disputes: { count: disputes.count, items: disputes.data.map((row) => ({
      dispute_id: row.id, raised_by: text(names.get(row.raised_by)), reason: text(row.reason), raised_at: row.raised_at })) },
    tasks_awaiting_confirmation: { count: toConfirm.count, items: toConfirm.data.map(taskItem) },
    overdue_tasks: { count: late.count, items: late.data.map(taskItem) },
  };
}

module.exports = { getAttentionItems };
