// src/services/ledger.service.js
//
// Preserves the idempotency-key flow, the fail-loud idempotency lookup,
// the duplicate-detection window, the correction-restricted-to-confirmed-
// entries rule, and file verification exactly as designed.

const { supabaseAdmin } = require('../config/supabase');
const { AppError, NotFoundError, BusinessRuleError, ConflictError, ForbiddenError, ValidationError } = require('../utils/errors');
const { z } = require('zod');
const { SUPPORTED_CURRENCIES } = require('../validators/auth.validator');
const {
  selfLedgerContextSchema, selfLedgerSubmissionDataSchema, normalizeSelfLedgerAmount,
  entryConfirmationSnapshotSchema, entryConfirmationContextSchema, selfLedgerRecurringContextSchema, selfLedgerAnyContextSchema, selfLedgerAnySubmissionDataSchema,
  entryConfirmationExtendedSnapshotSchema, entryConfirmationExtendedContextSchema,
  entryConfirmationAnyContextSchema, entryConfirmationExtendedConsistent, projectEntryProofs,
} = require('../validators/ledger.validator');
const { correctionSourceSchema, correctionContextSchema, correctionDataSchema } = require('../validators/ledger-correction.validator');
const { deletionContextSchema } = require('../validators/ledger-deletion.validator');
const { proofDeletionContextSchema } = require('../validators/ledger-proof-deletion.validator');
const { onBehalfContextSchema, onBehalfParametersSchema } = require('../validators/ledger-on-behalf.validator');
const { generateUploadUrl, generateDownloadUrl, verifyUploadedFile, assertUploadPath } = require('./storage.service');
const notification = require('./notification.service');
const audit        = require('./audit.service');
const { exportLedgerCSV } = require('./export.service');
const logger = require('../utils/logger');
const { AUDIT_ACTIONS } = require('../constants/audit-actions');
const { getSort } = require('../utils/sorting');
const { PAID_STATUSES, PENDING_STATUSES } = require('../constants/ledger-status');

// Defaults to enabled now that the schema confirms the idempotency_key
// column + unique constraint already exist in production.
const IDEMPOTENCY_ENABLED = process.env.IDEMPOTENCY_ENABLED !== 'false';
const DUPLICATE_WINDOW_MS = 10 * 60 * 1000; // matches p_dup_window below
if (!IDEMPOTENCY_ENABLED) {
  logger.warn('Ledger idempotency-key checking is explicitly DISABLED via IDEMPOTENCY_ENABLED=false.');
}

async function assertWorkspaceContainer({ workspaceId, containerId }) {
  const { data: container, error } = await supabaseAdmin.from('containers').select('id')
    .eq('id', containerId).eq('workspace_id', workspaceId).is('deleted_at', null).maybeSingle();
  if (error) throw new AppError('Ledger entries are unavailable. Please try again.', 503, 'LEDGER_UNAVAILABLE');
  if (!container) throw new NotFoundError('Container not found');
}

async function listEntries({ workspaceId, containerId, isAdmin, callerId, query = {}, page, perPage, offset }) {
  await assertWorkspaceContainer({ workspaceId, containerId });
  let dbQuery = supabaseAdmin
    .from('ledger_entries')
    .select(`
      *, 
      contributor:workspace_members!contributor_id(display_name),
      recorded_by_member:workspace_members!recorded_by(display_name),
      confirmed_by_member:workspace_members!confirmed_by(display_name)
    `, { count: 'exact' })
    .eq('workspace_id', workspaceId)
    .eq('container_id', containerId);

  if (!isAdmin) {
    dbQuery = dbQuery.eq('contributor_id', callerId);
  } else {
    const contributorFilter = query.contributor_id || query['filter[contributor_id]'];
    if (contributorFilter) dbQuery = dbQuery.eq('contributor_id', contributorFilter);
  }

  const statusFilter = query.status || query['filter[status]'];
  if (statusFilter) dbQuery = dbQuery.eq('status', statusFilter);

  const fromDate = query.from;
  const toDate   = query.to;
  if (fromDate) dbQuery = dbQuery.gte('recorded_at', fromDate);
  if (toDate)   dbQuery = dbQuery.lte('recorded_at', toDate);

  const { field: safeSort, ascending } = getSort(query, {
    allowed: ['recorded_at', 'base_amount', 'status', 'original_amount'],
    defaultField: 'recorded_at',
    defaultDescending: true,
  });

  dbQuery = dbQuery.order(safeSort, { ascending }).order('id', { ascending: true }).range(offset, offset + perPage - 1);

  const { data, error, count } = await dbQuery;
  if (error || !Array.isArray(data) || !Number.isSafeInteger(count) || count < 0) {
    throw new AppError('Ledger entries are unavailable. Please try again.', 503, 'LEDGER_UNAVAILABLE');
  }

  const entries = data.map((le) => ({
    ...le,
    contributor_name:   le.contributor?.display_name,
    recorded_by_name:   le.recorded_by_member?.display_name,
    confirmed_by_name:  le.confirmed_by_member?.display_name,
    contributor:         undefined,
    recorded_by_member:  undefined,
    confirmed_by_member: undefined,
  }));

  return { entries, count };
}

async function getEntry({ workspaceId, containerId, entryId, isAdmin, callerId }) {
  await assertWorkspaceContainer({ workspaceId, containerId });
  const { data: entry, error } = await supabaseAdmin
    .from('ledger_entries')
    .select(`
      *,
      contributor:workspace_members!contributor_id(display_name),
      recorded_by_member:workspace_members!recorded_by(display_name),
      confirmed_by_member:workspace_members!confirmed_by(display_name)
    `)
    .eq('id', entryId)
    .eq('container_id', containerId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();

  if (error) throw new AppError('Ledger entries are unavailable. Please try again.', 503, 'LEDGER_UNAVAILABLE');
  if (!entry) throw new NotFoundError('Ledger entry not found');
  if (!isAdmin && entry.contributor_id !== callerId) throw new ForbiddenError('Access denied');

  return {
    ...entry,
    contributor_name:   entry.contributor?.display_name,
    recorded_by_name:   entry.recorded_by_member?.display_name,
    confirmed_by_name:  entry.confirmed_by_member?.display_name,
    contributor:         undefined,
    recorded_by_member:  undefined,
    confirmed_by_member: undefined,
  };
}

// Validates that `contributorId` is a money-enabled participant in this
// container, and that a non-admin caller isn't recording/reassigning an
// entry to a proxy member. Returns the participant row (so callers that
// also need participant.money_enabled etc. don't have to re-fetch it).
//
// Factored out of createEntry so updateEntry can run the identical check
// when an admin reassigns contributor_id on a pending entry — previously
// updateEntry only validated contributor_id as a well-formed UUID (via
// Zod), so an admin could reassign a pending entry to someone who wasn't
// even a participant in the container, had money tracking disabled, or
// was a proxy member (bypassing the proxy-admin-only rule that createEntry
// enforces up front).
async function validateContributorForContainer({ workspaceId, containerId, contributorId, isAdmin }) {
  if (!contributorId) {
    throw new BusinessRuleError('Contributor ID is required');
  }

  const { data: participant, error: pErr } = await supabaseAdmin
    .from('container_participants')
    .select('*, workspace_member_id')
    .eq('container_id', containerId)
    .eq('workspace_member_id', contributorId)
    .maybeSingle();

  if (pErr) throw new Error(pErr.message);
  if (!participant) throw new BusinessRuleError('Contributor is not a participant in this container');

  const { data: member, error: mErr } = await supabaseAdmin
    .from('workspace_members')
    .select('is_proxy')
    .eq('id', participant.workspace_member_id)
    .eq('workspace_id', workspaceId)
    .maybeSingle();

  if (mErr) throw new Error(mErr.message);

  if (member?.is_proxy && !isAdmin) {
    throw new ForbiddenError('Only admins can record contributions for proxy members');
  }

  if (!participant.money_enabled) {
    throw new BusinessRuleError(
      'Money tracking is not enabled for this participant. ' +
      'Enable it from the Participants tab before recording a ledger entry.'
    );
  }

  return { participant, isProxy: !!member?.is_proxy };
}

const selfLedgerCallerSchema = z.object({
  workspaceId: z.string().uuid(), containerId: z.string().uuid(),
  callerId: z.string().uuid(), userId: z.string().uuid(), isAdmin: z.boolean(),
  cycleId: z.string().uuid().optional(),
}).strict();
const selfSubmissionSchema = z.object({
  userId: z.string().uuid(), expected: selfLedgerAnyContextSchema,
}).strict();
const agentLedgerKeySchema = z.string().length(42)
  .regex(/^agent:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/);
const selfLedgerWorkspaceRowSchema = z.object({
  id: z.string().uuid(), base_currency: z.enum(SUPPORTED_CURRENCIES),
});
const selfLedgerMemberRowSchema = z.object({
  id: z.string().uuid(), workspace_id: z.string().uuid(), user_id: z.string().uuid(),
  role: z.enum(['member', 'admin']), is_active: z.boolean(), is_proxy: z.boolean(),
});
const selfLedgerContainerRowSchema = z.object({
  id: z.string().uuid(), workspace_id: z.string().uuid(), name: z.string().min(1).max(200),
  container_type: z.enum(['event', 'recurring']),
  status: z.enum(['active', 'completed', 'archived', 'cancelled']),
  enable_money: z.boolean(), updated_at: z.string().datetime({ offset: true }),
});
const selfLedgerCycleRowSchema = z.object({
  id: z.string().uuid(), container_id: z.string().uuid(), cycle_number: z.number().int().positive(),
  cycle_start: z.string().date(), cycle_end: z.string().date(),
  status: z.enum(['upcoming', 'open', 'closed', 'skipped']),
});
const selfLedgerParticipantRowSchema = z.object({
  id: z.string().uuid(), container_id: z.string().uuid(),
  workspace_member_id: z.string().uuid(), money_enabled: z.boolean(),
});
const selfLedgerStoredIdentitySchema = z.object({
  id: z.string().uuid(), recorded_at: z.string().datetime({ offset: true }),
});
const selfLedgerUnavailable = () => new AppError(
  'Ledger submissions are unavailable. Please try again.', 503, 'LEDGER_UNAVAILABLE',
);

async function selfLedgerOperation(operation, unavailable = selfLedgerUnavailable) {
  let response;
  try { response = await operation(); } catch { throw unavailable(); }
  if (!response || typeof response !== 'object'
      || !Object.hasOwn(response, 'data') || !Object.hasOwn(response, 'error')) {
    throw unavailable();
  }
  return response;
}

async function readSelfLedgerRow(operation, unavailable = selfLedgerUnavailable) {
  const response = await selfLedgerOperation(operation, unavailable);
  if (response.error !== null || (response.data !== null
      && (typeof response.data !== 'object' || Array.isArray(response.data)))) {
    throw unavailable();
  }
  return response.data;
}

/** Read only the caller's submission eligibility; tools never query directly. */
async function getSelfSubmissionContext({ workspaceId, containerId, callerId, userId, isAdmin, cycleId }) {
  if (!selfLedgerCallerSchema.safeParse({ workspaceId, containerId, callerId, userId, isAdmin, cycleId }).success) {
    throw new ValidationError('Invalid self ledger context');
  }
  const workspaceRaw = await readSelfLedgerRow(() => supabaseAdmin.from('workspaces')
    .select('id, base_currency').eq('id', workspaceId).is('deleted_at', null).maybeSingle());
  if (!workspaceRaw) throw new NotFoundError('Workspace not found');
  const workspace = selfLedgerWorkspaceRowSchema.safeParse(workspaceRaw);
  if (!workspace.success || workspace.data.id !== workspaceId) throw selfLedgerUnavailable();

  const memberRaw = await readSelfLedgerRow(() => supabaseAdmin.from('workspace_members')
    .select('id, workspace_id, user_id, role, is_active, is_proxy')
    .eq('id', callerId).eq('workspace_id', workspaceId).eq('user_id', userId)
    .eq('is_active', true).eq('is_proxy', false).is('deleted_at', null).maybeSingle());
  if (!memberRaw) throw new ForbiddenError('Active workspace membership required');
  const member = selfLedgerMemberRowSchema.safeParse(memberRaw);
  if (!member.success) throw selfLedgerUnavailable();
  if (member.data.id !== callerId || member.data.workspace_id !== workspaceId
      || member.data.user_id !== userId || !member.data.is_active || member.data.is_proxy
      || member.data.role !== (isAdmin ? 'admin' : 'member')) {
    throw new ForbiddenError('Workspace membership changed. Please retry.');
  }

  const containerRaw = await readSelfLedgerRow(() => supabaseAdmin.from('containers')
    .select('id, workspace_id, name, container_type, status, enable_money, updated_at')
    .eq('id', containerId).eq('workspace_id', workspaceId).is('deleted_at', null).maybeSingle());
  if (!containerRaw) throw new NotFoundError('Container not found');
  const container = selfLedgerContainerRowSchema.safeParse(containerRaw);
  if (!container.success || container.data.id !== containerId || container.data.workspace_id !== workspaceId) {
    throw selfLedgerUnavailable();
  }
  if (container.data.status !== 'active' || !container.data.enable_money) {
    throw new BusinessRuleError('Self contributions require an active container with money tracking enabled');
  }
  const isRecurring = container.data.container_type === 'recurring';
  if (!isRecurring && cycleId !== undefined) {
    throw new BusinessRuleError('A cycle can only be selected for a recurring container');
  }
  if (isRecurring && cycleId === undefined) {
    throw new BusinessRuleError('Select the open cycle you are contributing to');
  }

  const participantRaw = await readSelfLedgerRow(() => supabaseAdmin.from('container_participants')
    .select('id, container_id, workspace_member_id, money_enabled')
    .eq('container_id', containerId).eq('workspace_member_id', callerId).maybeSingle());
  if (!participantRaw) throw new BusinessRuleError('You must be a participant in this container');
  const participant = selfLedgerParticipantRowSchema.safeParse(participantRaw);
  if (!participant.success || participant.data.container_id !== containerId || participant.data.workspace_member_id !== callerId) {
    throw selfLedgerUnavailable();
  }
  if (!participant.data.money_enabled) throw new BusinessRuleError('Money tracking must be enabled for your participation');

  let cycle = null;
  if (isRecurring) {
    // The cycle must belong to this exact container; its ID is never taken on trust.
    const cycleRaw = await readSelfLedgerRow(() => supabaseAdmin.from('container_cycles')
      .select('id, container_id, cycle_number, cycle_start, cycle_end, status')
      .eq('id', cycleId).eq('container_id', containerId).maybeSingle());
    if (!cycleRaw) throw new NotFoundError('Cycle not found in this container');
    const parsedCycle = selfLedgerCycleRowSchema.safeParse(cycleRaw);
    if (!parsedCycle.success || parsedCycle.data.id !== cycleId || parsedCycle.data.container_id !== containerId) {
      throw selfLedgerUnavailable();
    }
    if (parsedCycle.data.status !== 'open') {
      throw new BusinessRuleError('Contributions can only be submitted to an open cycle');
    }
    cycle = parsedCycle.data;
  }

  const base = {
    workspace_id: workspaceId, base_currency: workspace.data.base_currency,
    container_id: containerId, container_name: container.data.name,
    container_type: container.data.container_type, container_status: container.data.status,
    enable_money: container.data.enable_money, container_updated_at: container.data.updated_at,
    contributor_id: callerId, member_role: member.data.role,
    participant_id: participant.data.id, money_enabled: participant.data.money_enabled,
  };
  if (!isRecurring) return selfLedgerContextSchema.parse(base);
  return selfLedgerRecurringContextSchema.parse({
    ...base, cycle_id: cycle.id, cycle_number: cycle.cycle_number,
    cycle_start: cycle.cycle_start, cycle_end: cycle.cycle_end, cycle_status: cycle.status,
  });
}

async function assertSelfSubmissionCurrent({ workspaceId, containerId, callerId, isAdmin, selfSubmission }) {
  let current;
  try {
    current = await getSelfSubmissionContext({ workspaceId, containerId, callerId, isAdmin, userId: selfSubmission.userId,
      cycleId: selfSubmission.expected.cycle_id });
  } catch (err) {
    if (['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION'].includes(err.code)) {
      throw new ConflictError('The reviewed ledger submission is no longer available');
    }
    throw err;
  }
  const fields = Object.keys(selfSubmission.expected);
  if (fields.length !== Object.keys(current).length
      || fields.some((field) => !Object.is(current[field], selfSubmission.expected[field]))) {
    throw new ConflictError('The ledger submission context changed since it was reviewed');
  }
}

function verifySelfLedgerEntry({ entry, workspaceId, containerId, callerId, data, idempotencyKey, inserted = false }) {
  const matches = selfLedgerStoredIdentitySchema.safeParse(entry).success
    && entry.workspace_id === workspaceId && entry.container_id === containerId
    && entry.contributor_id === callerId && entry.recorded_by === callerId
    && entry.entry_type === data.entry_type && entry.original_currency === data.original_currency
    && normalizeSelfLedgerAmount(entry.original_amount) === data.original_amount
    && normalizeSelfLedgerAmount(entry.base_amount) === data.base_amount
    && entry.payment_method === data.payment_method && entry.note === data.note
    && entry.cycle_id === (data.cycle_id ?? null) && entry.is_crypto === false && entry.status === 'pending'
    && entry.confirmed_at === null && entry.confirmed_by === null && entry.corrects_entry_id === null
    && entry.idempotency_key === idempotencyKey;
  if (!matches) {
    if (inserted) {
      throw new AppError('The ledger submission result could not be verified.', 503, 'LEDGER_SUBMISSION_INDETERMINATE');
    }
    throw new ConflictError('The ledger submission key belongs to a different or changed entry');
  }
}

/**
 * A keyed insert bypasses create_ledger_entry_checked, which is where the
 * "possible duplicate" warning comes from. The key stops one submission being
 * recorded twice; this keeps the warning for a second, separate submission.
 */
async function assertNoRecentDuplicate({ containerId, contributorId, amount }) {
  const { data: duplicate, error } = await supabaseAdmin
    .from('ledger_entries')
    .select('id')
    .eq('container_id', containerId)
    .eq('contributor_id', contributorId)
    .eq('original_amount', amount)
    .gte('recorded_at', new Date(Date.now() - DUPLICATE_WINDOW_MS).toISOString())
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (duplicate) throw duplicateContribution(duplicate.id);
}

const duplicateContribution = (existingEntryId) => new ConflictError(
  'Possible duplicate contribution detected within the last 10 minutes. Use ?force=true to override.',
  { existing_entry_id: existingEntryId },
);

async function createEntry({ workspaceId, containerId, data, isAdmin, callerId, force, idempotencyKey, actorDisplayName, actorCtx, selfSubmission }) {
  if (selfSubmission !== undefined) {
    const options = selfSubmissionSchema.safeParse(selfSubmission);
    const submission = selfLedgerAnySubmissionDataSchema.safeParse(data);
    if (!options.success || !submission.success
        || !selfLedgerCallerSchema.safeParse({ workspaceId, containerId, callerId, isAdmin, userId: options.data?.userId }).success
        || (force !== undefined && force !== false) || !agentLedgerKeySchema.safeParse(idempotencyKey).success) {
      throw new ValidationError('Invalid self ledger submission');
    }
    selfSubmission = options.data;
    data = submission.data;
    if (selfSubmission.expected.workspace_id !== workspaceId || selfSubmission.expected.container_id !== containerId
        || selfSubmission.expected.contributor_id !== callerId || data.contributor_id !== callerId
        || selfSubmission.expected.member_role !== (isAdmin ? 'admin' : 'member')) {
      throw new ForbiddenError('Only your own contribution can use self submission');
    }
    if ((data.cycle_id ?? null) !== (selfSubmission.expected.cycle_id ?? null)) {
      throw new ValidationError('The contribution cycle must match the reviewed selection');
    }
    if (data.original_currency !== selfSubmission.expected.base_currency || data.original_amount !== data.base_amount) {
      throw new ValidationError('Self contributions must use the workspace base currency without conversion');
    }
    if (!IDEMPOTENCY_ENABLED) throw selfLedgerUnavailable();
    await assertSelfSubmissionCurrent({ workspaceId, containerId, callerId, isAdmin, selfSubmission });
  }

  if (idempotencyKey && IDEMPOTENCY_ENABLED) {
    const lookup = () => supabaseAdmin
      .from('ledger_entries')
      .select('*')
      .eq('idempotency_key', idempotencyKey)
      .eq('workspace_id', workspaceId)
      .maybeSingle();
    let existing;
    if (selfSubmission) {
      existing = await readSelfLedgerRow(lookup);
    } else {
      const { data: existingRow, error: idempErr } = await lookup();
      if (idempErr) {
        logger.error('Idempotency-key lookup failed', { idempotencyKey, workspaceId, error: idempErr.message });
        throw new Error(idempErr.message);
      }
      existing = existingRow;
    }

    if (existing) {
      if (selfSubmission) verifySelfLedgerEntry({ entry: existing, workspaceId, containerId, callerId, data, idempotencyKey });
      return { entry: existing, idempotent: true };
    }
  }

  // A non-admin always records for themselves, but if they explicitly
  // target a proxy member, reject that up front — otherwise the request
  // silently falls through to "caller is not a participant" (422) and the
  // proxy-admin-only rule is never enforced.
  if (!isAdmin && data.contributor_id && data.contributor_id !== callerId) {
    const { data: target, error: tErr } = await supabaseAdmin
      .from('workspace_members')
      .select('is_proxy')
      .eq('id', data.contributor_id)
      .eq('workspace_id', workspaceId)
      .maybeSingle();
    if (tErr) throw new Error(tErr.message);
    if (target?.is_proxy) {
      throw new ForbiddenError('Only admins can record contributions for proxy members');
    }
  }

  const contributorId = isAdmin ? data.contributor_id : callerId;

  let isProxy = false;
  if (!selfSubmission) {
    ({ isProxy } = await validateContributorForContainer({ workspaceId, containerId, contributorId, isAdmin }));
    if (data.cycle_id) {
      const { data: cycle } = await supabaseAdmin
        .from('container_cycles')
        .select('id')
        .eq('id', data.cycle_id)
        .eq('container_id', containerId)
        .maybeSingle();
      if (!cycle) throw new BusinessRuleError('Cycle does not belong to this container');
    }
  }

  const now    = new Date().toISOString();
  const status = selfSubmission ? 'pending' : (isAdmin ? 'confirmed' : 'pending');

  let entry;

  if (idempotencyKey && IDEMPOTENCY_ENABLED) {
    // Idempotency-key path: a plain INSERT, backed by the real UNIQUE
    // constraint on idempotency_key. Two concurrent requests sharing a
    // key race on the INSERT itself (not a separate check), and the
    // loser's 23505 is caught below and turned into a clean idempotent
    // replay. This path was independently verified under concurrency
    // (scripts/experiments/m2-idempotency-race.js — 9/9 runs, 0
    // violations) and is unchanged by this fix.
    if (selfSubmission) await assertSelfSubmissionCurrent({ workspaceId, containerId, callerId, isAdmin, selfSubmission });
    else if (!force) await assertNoRecentDuplicate({ containerId, contributorId, amount: data.original_amount });
    const insert = () => supabaseAdmin
      .from('ledger_entries')
      .insert({
        workspace_id:      workspaceId,
        container_id:      containerId,
        cycle_id:          data.cycle_id || null,
        entry_type:        data.entry_type,
        contributor_id:    contributorId,
        original_amount:   data.original_amount,
        original_currency: data.original_currency,
        base_amount:       data.base_amount,
        payment_method:    data.payment_method || null,
        note:              data.note           || null,
        is_crypto:         data.is_crypto      || false,
        idempotency_key:   idempotencyKey,
        status,
        recorded_by:       callerId,
        confirmed_at:      status === 'confirmed' ? now : null,
        confirmed_by:      status === 'confirmed' ? callerId : null,
      })
      .select()
      .single();
    const { data: inserted, error: entryErr } = selfSubmission
      ? await selfLedgerOperation(insert) : await insert();

    if (entryErr) {
      // Lost an idempotency race: a concurrent request with the same key inserted first.
      // Return that entry (idempotent replay) instead of surfacing a 409.
      if (entryErr.code === '23505') {
        const findWinner = () => supabaseAdmin
          .from('ledger_entries').select('*')
          .eq('idempotency_key', idempotencyKey).eq('workspace_id', workspaceId).maybeSingle();
        const winner = selfSubmission ? await readSelfLedgerRow(findWinner) : (await findWinner()).data;
        if (winner) {
          if (selfSubmission) verifySelfLedgerEntry({ entry: winner, workspaceId, containerId, callerId, data, idempotencyKey });
          return { entry: winner, idempotent: true };
        }
      }
      if (selfSubmission) throw selfLedgerUnavailable();
      throw new Error(entryErr.message);
    }
    if (selfSubmission) {
      if (entryErr !== null) throw selfLedgerUnavailable();
      verifySelfLedgerEntry({ entry: inserted, workspaceId, containerId, callerId, data, idempotencyKey, inserted: true });
    }
    entry = inserted;
  } else {
    // No idempotency key: the 10-minute duplicate-detection window has
    // no database constraint behind it, so the check and the insert
    // must happen atomically under a lock, or two concurrent identical
    // submissions (e.g. a double-tapped submit button) both pass the
    // check and both insert. create_ledger_entry_checked takes a
    // pg_advisory_xact_lock keyed on (container_id, contributor_id)
    // around the check-then-insert so concurrent callers for the same
    // contributor serialize instead of racing past the check. See
    // migrations/004_fix_ledger_entry_duplicate_check_race.sql.
    const { data: rpcResult, error: rpcErr } = await supabaseAdmin.rpc('create_ledger_entry_checked', {
      p_workspace_id:      workspaceId,
      p_container_id:      containerId,
      p_cycle_id:          data.cycle_id || null,
      p_entry_type:        data.entry_type,
      p_contributor_id:    contributorId,
      p_original_amount:   data.original_amount,
      p_original_currency: data.original_currency,
      p_base_amount:       data.base_amount,
      p_payment_method:    data.payment_method || null,
      p_note:              data.note           || null,
      p_is_crypto:         data.is_crypto      || false,
      p_status:            status,
      p_recorded_by:       callerId,
      p_confirmed_at:      status === 'confirmed' ? now : null,
      p_confirmed_by:      status === 'confirmed' ? callerId : null,
      p_dup_window:        '10 minutes',
      p_force:             !!force,
    });

    if (rpcErr) throw new Error(rpcErr.message);

    if (rpcResult.duplicate) {
      throw duplicateContribution(rpcResult.existing_entry_id);
    }
    entry = rpcResult.entry;
  }

  if (isProxy) {
    await supabaseAdmin.from('proxy_actions').insert({
      workspace_id:    workspaceId,
      proxy_member_id: contributorId,
      managed_by_id:   callerId,
      action_type:     'ledger_entry',
      target_id:       entry.id,
      action_details:  { amount: data.original_amount, currency: data.original_currency },
    });
  }

  if (status === 'pending') {
    const findAdmins = () => supabaseAdmin
      .from('workspace_members')
      .select('id')
      .eq('workspace_id', workspaceId)
      .eq('role', 'admin')
      .eq('is_active', true);
    const adminResponse = selfSubmission ? await selfLedgerOperation(findAdmins) : await findAdmins();
    if (selfSubmission && (adminResponse.error !== null || !Array.isArray(adminResponse.data)
        || adminResponse.data.some((member) => !z.object({ id: z.string().uuid() }).safeParse(member).success))) {
      throw selfLedgerUnavailable();
    }
    const admins = adminResponse.data;

    try {
      await notification.send({
        type:          'contribution_submitted',
        workspaceId,
        recipientIds:  (admins || []).map((a) => a.id),
        referenceType: 'ledger_entry',
        referenceId:   entry.id,
        variables: {
          actor:     actorDisplayName,
          amount:    `${data.original_amount} ${data.original_currency}`,
          container: containerId,
        },
      });
    } catch (err) {
      if (selfSubmission) throw selfLedgerUnavailable();
      throw err;
    }
  }

  try {
    await audit.log({
      ...actorCtx,
      action:     status === 'confirmed' ? AUDIT_ACTIONS.LEDGER_CONFIRMED : AUDIT_ACTIONS.LEDGER_SUBMITTED,
      targetType: 'ledger_entry',
      targetId:   entry.id,
    });
  } catch (err) {
    if (selfSubmission) throw selfLedgerUnavailable();
    throw err;
  }

  return { entry, idempotent: false };
}

async function updateEntry({ workspaceId, containerId, entryId, data, isAdmin, callerId }) {
  const { data: entry, error: fetchErr } = await supabaseAdmin
    .from('ledger_entries').select('*').eq('id', entryId).eq('container_id', containerId).maybeSingle();

  if (fetchErr) throw new Error(fetchErr.message);
  if (!entry) throw new NotFoundError('Ledger entry not found');
  if (entry.status !== 'pending') throw new BusinessRuleError('Only pending entries can be edited');
  if (!isAdmin && entry.contributor_id !== callerId) throw new ForbiddenError('You can only edit your own entries');
  if (!isAdmin && data.contributor_id !== undefined) throw new ForbiddenError('Only admins can change the contributor');

  // Reassigning contributor_id used to skip validation entirely (Zod only
  // checked it was a UUID) — an admin could move a pending entry onto a
  // workspace member who isn't even a participant in this container, has
  // money tracking disabled, or is a proxy member. createEntry already
  // runs this exact check when an entry is first recorded; a reassignment
  // is no different and needs the same guarantee to hold.
  if (isAdmin && data.contributor_id !== undefined && data.contributor_id !== entry.contributor_id) {
    await validateContributorForContainer({
      workspaceId, containerId, contributorId: data.contributor_id, isAdmin,
    });
  }

  const allowedFields = isAdmin
    ? ['original_amount','original_currency','base_amount','payment_method','note','contributor_id']
    : ['original_amount','original_currency','base_amount','payment_method','note'];

  const updates = {};
  for (const field of allowedFields) {
    if (data[field] !== undefined) updates[field] = data[field];
  }

  if (!Object.keys(updates).length) return entry;

  const { data: updated, error } = await supabaseAdmin.from('ledger_entries').update(updates).eq('id', entryId).select().single();
  if (error) throw new Error(error.message);

  return updated;
}

async function deleteEntry({ containerId, entryId, isAdmin, callerId, actorCtx }) {
  const { data: entry, error: fetchErr } = await supabaseAdmin
    .from('ledger_entries')
    .select('id, status, contributor_id')
    .eq('id', entryId)
    .eq('container_id', containerId)
    .maybeSingle();

  if (fetchErr) throw new Error(fetchErr.message);
  if (!entry) throw new NotFoundError('Ledger entry not found');

  if (!['pending', 'proof_uploaded'].includes(entry.status)) {
    throw new BusinessRuleError('Only pending or proof-uploaded entries can be deleted. Use corrections to adjust confirmed entries.');
  }

  if (!isAdmin && entry.contributor_id !== callerId) {
    throw new ForbiddenError('You can only delete your own entries');
  }

  const { error: delErr } = await supabaseAdmin
    .from('ledger_entries')
    .delete()
    .eq('id', entryId)
    .eq('container_id', containerId);

  if (delErr) throw new Error(delErr.message);

  await audit.log({
    ...actorCtx,
    action:     AUDIT_ACTIONS.LEDGER_DELETED,
    targetType: 'ledger_entry',
    targetId:   entryId,
  });
}

async function getLedgerSummary({ workspaceId, containerId, isAdmin, callerId }) {
  let query = supabaseAdmin
    .from('ledger_entries')
    .select('status, base_amount')
    .eq('workspace_id', workspaceId)
    .eq('container_id', containerId);

  if (!isAdmin) query = query.eq('contributor_id', callerId);

  const { data, error } = await query;
  if (error) throw new Error(error.message);

  const entries = data || [];

  // "confirmed" here means PAID_STATUSES (confirmed + resolved), not just
  // status === 'confirmed' — a resolved dispute is still money the
  // contributor has credit for. See constants/ledger-status.js.
  const confirmed     = entries.filter((e) => PAID_STATUSES.includes(e.status));
  const pending       = entries.filter((e) => e.status === 'pending');
  const proofUploaded = entries.filter((e) => e.status === 'proof_uploaded');
  const disputed      = entries.filter((e) => e.status === 'disputed');

  const sum = (arr) => arr.reduce((s, e) => s + parseFloat(e.base_amount || 0), 0);

  return {
    confirmed_count:        confirmed.length,
    confirmed_base_total:   sum(confirmed),
    pending_count:          pending.length + proofUploaded.length,
    pending_base_total:     sum([...pending, ...proofUploaded]),
    disputed_count:         disputed.length,
    disputed_base_total:    sum(disputed),
    total_count:            entries.length,
    total_base_amount:      sum(entries),
  };
}

async function getUploadProofUrl({ workspaceId, containerId, entryId, isAdmin, callerId, filename, contentType, fileSize }) {
  const { data: entry } = await supabaseAdmin.from('ledger_entries').select('contributor_id').eq('id', entryId).eq('container_id', containerId).maybeSingle();
  if (!entry) throw new NotFoundError('Entry not found');
  if (!isAdmin && entry.contributor_id !== callerId) throw new ForbiddenError('Access denied');

  return generateUploadUrl({ workspaceId, folder: `proofs/${entryId}`, filename, contentType, fileSize, fileType: 'proof' });
}

async function confirmProof({ workspaceId, containerId, entryId, isAdmin, callerId, filePayload, actorDisplayName }) {
  const { data: entry } = await supabaseAdmin.from('ledger_entries').select('*').eq('id', entryId).eq('container_id', containerId).maybeSingle();
  if (!entry) throw new NotFoundError('Entry not found');
  if (!isAdmin && entry.contributor_id !== callerId) throw new ForbiddenError('Access denied');

  // Verify the uploaded file's actual bytes match its declared content
  // type before trusting it as proof.
  assertUploadPath(filePayload.file_path, `workspaces/${workspaceId}/proofs/${entryId}/`);
  await verifyUploadedFile(filePayload.file_path, filePayload.mime_type);

  const fileObject    = { url: filePayload.file_path, name: filePayload.name, size: filePayload.size, mime_type: filePayload.mime_type, uploaded_by: callerId, uploaded_at: new Date().toISOString() };
  const currentProofs = Array.isArray(entry.proofs) ? entry.proofs : [];
  const newStatus     = entry.status === 'pending' ? 'proof_uploaded' : entry.status;

  const { data: updated, error } = await supabaseAdmin
    .from('ledger_entries')
    .update({ proofs: [...currentProofs, fileObject], status: newStatus })
    .eq('id', entryId)
    .select()
    .single();

  if (error) throw new Error(error.message);

  if (newStatus === 'proof_uploaded') {
    const { data: admins } = await supabaseAdmin.from('workspace_members').select('id').eq('workspace_id', workspaceId).eq('role', 'admin').eq('is_active', true);
    await notification.send({ type: 'contribution_submitted', workspaceId, recipientIds: (admins || []).map((a) => a.id), referenceType: 'ledger_entry', referenceId: entryId, variables: { actor: actorDisplayName, amount: '', container: containerId } });
  }

  return updated;
}

const entryConfirmationCallerSchema = selfLedgerCallerSchema.extend({ entryId: z.string().uuid() });
const reviewedEntryConfirmationSchema = z.object({
  userId: z.string().uuid(), isAdmin: z.boolean(), expected: entryConfirmationAnyContextSchema,
}).strict();
const entryConfirmationRowSchema = entryConfirmationSnapshotSchema.omit({ entry_id: true }).extend({
  id: z.string().uuid(), contributor_id: z.string().uuid().nullable(),
  entry_type: z.enum(['contribution', 'expense', 'correction', 'reversal', 'carry_forward']),
  original_amount: z.union([z.string(), z.number()]), original_currency: z.string().min(1),
  base_amount: z.union([z.string(), z.number()]),
  payment_method: z.enum(['cash', 'bank_transfer', 'mobile_money', 'crypto', 'other']).nullable(),
  cycle_id: z.string().uuid().nullable(), is_crypto: z.boolean(), proofs: z.array(z.unknown()),
  status: z.enum(['pending', 'proof_uploaded', 'confirmed', 'disputed', 'resolved', 'reversed']),
  corrects_entry_id: z.string().uuid().nullable(), recorded_by: z.string().uuid().nullable(),
  confirmed_at: z.string().datetime({ offset: true }).nullable(), confirmed_by: z.string().uuid().nullable(),
}).strip();
const entryConfirmationContributorSchema = selfLedgerMemberRowSchema.extend({
  user_id: z.string().uuid().nullable(), display_name: z.string().min(1).max(100),
});
const entryConfirmationFields = Object.freeze(Object.keys(entryConfirmationSnapshotSchema.shape));
const entryConfirmationUnavailable = () => new AppError(
  'Ledger confirmations are unavailable. Please try again.', 503, 'LEDGER_CONFIRMATION_UNAVAILABLE',
);
const readConfirmationRow = (operation) => readSelfLedgerRow(operation, entryConfirmationUnavailable);

function confirmationEntryFields(entry) {
  return Object.fromEntries(entryConfirmationFields.map((field) => [
    field, field === 'entry_id' ? entry.id
      : ['original_amount', 'base_amount'].includes(field) ? normalizeSelfLedgerAmount(entry[field]) : entry[field],
  ]));
}

/** Fresh, scoped eligibility for one admin-reviewed contribution. */
async function getEntryConfirmationContext(args) {
  return (await readEntryConfirmation(args)).context;
}

// Internal read that also returns the raw stored proofs (storage paths) so the
// guarded UPDATE can condition on them. Raw proofs never leave the service.
async function readEntryConfirmation({ workspaceId, containerId, entryId, callerId, userId, isAdmin }) {
  if (!entryConfirmationCallerSchema.safeParse({ workspaceId, containerId, entryId, callerId, userId, isAdmin }).success) {
    throw new ValidationError('Invalid ledger confirmation context');
  }
  if (!isAdmin) throw new ForbiddenError('Only workspace admins can confirm ledger entries');

  const workspaceRaw = await readConfirmationRow(() => supabaseAdmin.from('workspaces')
    .select('id, base_currency').eq('id', workspaceId).is('deleted_at', null).maybeSingle());
  if (!workspaceRaw) throw new NotFoundError('Workspace not found');
  const workspace = selfLedgerWorkspaceRowSchema.safeParse(workspaceRaw);
  if (!workspace.success || workspace.data.id !== workspaceId) throw entryConfirmationUnavailable();

  const actorRaw = await readConfirmationRow(() => supabaseAdmin.from('workspace_members')
    .select('id, workspace_id, user_id, role, is_active, is_proxy')
    .eq('id', callerId).eq('workspace_id', workspaceId).eq('user_id', userId)
    .eq('role', 'admin').eq('is_active', true).eq('is_proxy', false).is('deleted_at', null).maybeSingle());
  if (!actorRaw) throw new ForbiddenError('Active admin membership required');
  const actor = selfLedgerMemberRowSchema.safeParse(actorRaw);
  if (!actor.success) throw entryConfirmationUnavailable();
  if (actor.data.id !== callerId || actor.data.workspace_id !== workspaceId || actor.data.user_id !== userId
      || actor.data.role !== 'admin' || !actor.data.is_active || actor.data.is_proxy) {
    throw new ForbiddenError('Workspace admin membership changed. Please retry.');
  }

  const containerRaw = await readConfirmationRow(() => supabaseAdmin.from('containers')
    .select('id, workspace_id, name, container_type, status, enable_money, updated_at')
    .eq('id', containerId).eq('workspace_id', workspaceId).is('deleted_at', null).maybeSingle());
  if (!containerRaw) throw new NotFoundError('Container not found');
  const container = selfLedgerContainerRowSchema.safeParse(containerRaw);
  if (!container.success || container.data.id !== containerId || container.data.workspace_id !== workspaceId) {
    throw entryConfirmationUnavailable();
  }
  if (container.data.status !== 'active' || !container.data.enable_money) {
    throw new BusinessRuleError('Ledger confirmation requires an active container with money tracking enabled');
  }
  const isRecurring = container.data.container_type === 'recurring';

  const entryRaw = await readConfirmationRow(() => supabaseAdmin.from('ledger_entries')
    .select(entryConfirmationFields.map((field) => field === 'entry_id' ? 'id' : field).join(', '))
    .eq('id', entryId).eq('workspace_id', workspaceId).eq('container_id', containerId).maybeSingle());
  if (!entryRaw) throw new NotFoundError('Ledger entry not found');
  const entry = entryConfirmationRowSchema.safeParse(entryRaw);
  if (!entry.success || entry.data.id !== entryId || entry.data.workspace_id !== workspaceId
      || entry.data.container_id !== containerId) throw entryConfirmationUnavailable();
  // Proof-free pending event contributions keep the original reviewed shape.
  const baseFields = confirmationEntryFields(entry.data);
  const legacy = isRecurring ? null : entryConfirmationSnapshotSchema.safeParse(baseFields);
  let snapshot = legacy;
  let extended = false;
  if (!legacy?.success) {
    const projected = projectEntryProofs(entry.data.proofs);
    if (!projected) throw new BusinessRuleError('This entry has proof records that cannot be reviewed by this tool');
    snapshot = entryConfirmationExtendedSnapshotSchema.safeParse({ ...baseFields, ...projected });
    extended = true;
  }
  if (!snapshot.success || snapshot.data.original_currency !== workspace.data.base_currency
      || snapshot.data.original_amount !== snapshot.data.base_amount) {
    throw new BusinessRuleError('Only pending or proof-uploaded base-currency contributions can be confirmed by this tool');
  }
  if (!isRecurring && extended && snapshot.data.cycle_id !== null) {
    throw new BusinessRuleError('Event contributions cannot belong to a cycle');
  }
  if (extended && (snapshot.data.status === 'proof_uploaded') !== (snapshot.data.proofs.length > 0)) {
    throw new BusinessRuleError('This entry has inconsistent proof state and cannot be confirmed by this tool');
  }

  const contributorRaw = await readConfirmationRow(() => supabaseAdmin.from('workspace_members')
    .select('id, workspace_id, user_id, role, is_active, is_proxy, display_name')
    .eq('id', snapshot.data.contributor_id).eq('workspace_id', workspaceId)
    .eq('is_active', true).eq('is_proxy', false).is('deleted_at', null).maybeSingle());
  if (!contributorRaw) throw new BusinessRuleError('The contributor must have active non-proxy membership');
  const contributor = entryConfirmationContributorSchema.safeParse(contributorRaw);
  if (!contributor.success || contributor.data.id !== snapshot.data.contributor_id
      || contributor.data.workspace_id !== workspaceId) throw entryConfirmationUnavailable();
  if (!contributor.data.is_active || contributor.data.is_proxy) {
    throw new BusinessRuleError('The contributor must have active non-proxy membership');
  }

  const participantRaw = await readConfirmationRow(() => supabaseAdmin.from('container_participants')
    .select('id, container_id, workspace_member_id, money_enabled')
    .eq('container_id', containerId).eq('workspace_member_id', snapshot.data.contributor_id).maybeSingle());
  if (!participantRaw) throw new BusinessRuleError('The contributor must participate in this container');
  const participant = selfLedgerParticipantRowSchema.safeParse(participantRaw);
  if (!participant.success || participant.data.container_id !== containerId
      || participant.data.workspace_member_id !== snapshot.data.contributor_id) throw entryConfirmationUnavailable();
  if (!participant.data.money_enabled) throw new BusinessRuleError('Money tracking must be enabled for the contributor');

  let cycle = null;
  if (isRecurring) {
    if (snapshot.data.cycle_id === null) throw new BusinessRuleError('Recurring contributions must belong to a cycle');
    const cycleRaw = await readConfirmationRow(() => supabaseAdmin.from('container_cycles')
      .select('id, container_id, cycle_number, cycle_start, cycle_end, status')
      .eq('id', snapshot.data.cycle_id).eq('container_id', containerId).maybeSingle());
    if (!cycleRaw) throw new NotFoundError('Cycle not found in this container');
    const parsedCycle = selfLedgerCycleRowSchema.safeParse(cycleRaw);
    if (!parsedCycle.success || parsedCycle.data.id !== snapshot.data.cycle_id
        || parsedCycle.data.container_id !== containerId) throw entryConfirmationUnavailable();
    if (parsedCycle.data.status !== 'open') {
      throw new BusinessRuleError('Only contributions in an open cycle can be confirmed by this tool');
    }
    cycle = parsedCycle.data;
  }

  const common = {
    ...snapshot.data, base_currency: workspace.data.base_currency,
    container_name: container.data.name, container_type: container.data.container_type,
    container_status: container.data.status, enable_money: container.data.enable_money,
    container_updated_at: container.data.updated_at, actor_member_id: callerId, member_role: actor.data.role,
    contributor_display_name: contributor.data.display_name, contributor_role: contributor.data.role,
    participant_id: participant.data.id, money_enabled: participant.data.money_enabled,
  };
  if (!extended) return { context: entryConfirmationContextSchema.parse(common), rawProofs: entry.data.proofs };
  const context = entryConfirmationExtendedContextSchema.parse({
    ...common, cycle_number: cycle?.cycle_number ?? null, cycle_start: cycle?.cycle_start ?? null,
    cycle_end: cycle?.cycle_end ?? null, cycle_status: cycle?.status ?? null,
  });
  if (!entryConfirmationExtendedConsistent(context)) {
    throw new BusinessRuleError('This entry is in a state that this tool cannot confirm');
  }
  return { context, rawProofs: entry.data.proofs };
}

async function confirmReviewedEntry({ workspaceId, containerId, entryId, actorMemberId, actorCtx, reviewedConfirmation }) {
  const reviewed = reviewedEntryConfirmationSchema.safeParse(reviewedConfirmation);
  if (!reviewed.success || !entryConfirmationCallerSchema.safeParse({
    workspaceId, containerId, entryId, callerId: actorMemberId,
    userId: reviewed.data?.userId, isAdmin: reviewed.data?.isAdmin,
  }).success) throw new ValidationError('Invalid reviewed ledger confirmation');
  if (!reviewed.data.isAdmin) throw new ForbiddenError('Only workspace admins can confirm ledger entries');
  const expected = reviewed.data.expected;
  if (expected.workspace_id !== workspaceId || expected.container_id !== containerId
      || expected.entry_id !== entryId || expected.actor_member_id !== actorMemberId) {
    throw new ForbiddenError('Ledger confirmation must use the reviewed workspace, entry and admin');
  }
  if (expected.original_currency !== expected.base_currency || expected.original_amount !== expected.base_amount) {
    throw new ValidationError('Ledger confirmation must use base currency without conversion');
  }

  let current;
  let rawProofs;
  try {
    ({ context: current, rawProofs } = await readEntryConfirmation({ workspaceId, containerId, entryId,
      callerId: actorMemberId, userId: reviewed.data.userId, isAdmin: reviewed.data.isAdmin }));
  } catch (err) {
    if (['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION'].includes(err.code)) {
      throw new ConflictError('The reviewed ledger confirmation is no longer available');
    }
    throw err;
  }
  if (JSON.stringify(current) !== JSON.stringify(expected)) {
    throw new ConflictError('The ledger entry or confirmation eligibility changed since review');
  }

  // The guarded UPDATE conditions on the exact stored proofs just verified
  // against the reviewed digest, never on the path-free projection.
  const snapshot = Object.fromEntries(entryConfirmationFields.map((field) => [
    field, field === 'proofs' ? rawProofs : expected[field],
  ]));
  const confirmedAt = new Date().toISOString();
  let updateQuery = supabaseAdmin.from('ledger_entries')
    .update({ status: 'confirmed', confirmed_at: confirmedAt, confirmed_by: actorMemberId });
  for (const [field, value] of Object.entries(snapshot)) {
    const column = field === 'entry_id' ? 'id' : field;
    updateQuery = value === null ? updateQuery.is(column, null)
      : updateQuery.eq(column, field === 'proofs' ? JSON.stringify(value) : value);
  }
  const response = await selfLedgerOperation(() => updateQuery.select().maybeSingle(), entryConfirmationUnavailable);
  if (response.error !== null) throw entryConfirmationUnavailable();
  if (response.data === null) throw new ConflictError('The ledger entry changed since it was reviewed');

  const updated = entryConfirmationRowSchema.safeParse(response.data);
  const actual = updated.success ? confirmationEntryFields(updated.data) : null;
  const unchanged = actual && entryConfirmationFields
    .filter((field) => !['status', 'confirmed_at', 'confirmed_by'].includes(field))
    .every((field) => JSON.stringify(actual[field]) === JSON.stringify(snapshot[field]));
  if (!unchanged || actual.status !== 'confirmed' || actual.confirmed_by !== actorMemberId
      || actual.confirmed_at === null || Date.parse(actual.confirmed_at) !== Date.parse(confirmedAt)) {
    throw entryConfirmationUnavailable();
  }

  try {
    await notification.send({ type: 'contribution_confirmed', workspaceId,
      recipientIds: [snapshot.contributor_id], referenceType: 'ledger_entry', referenceId: entryId,
      variables: { amount: `${snapshot.original_amount} ${snapshot.original_currency}`, container: containerId } });
    await audit.log({
      ...actorCtx, workspaceId, actorUserId: reviewed.data.userId, actorMemberId,
      action: AUDIT_ACTIONS.LEDGER_CONFIRMED, targetType: 'ledger_entry', targetId: entryId,
    });
  } catch { throw entryConfirmationUnavailable(); }
  return response.data;
}

async function confirmEntry({ workspaceId, containerId, entryId, actorMemberId, actorCtx, reviewedConfirmation }) {
  if (reviewedConfirmation !== undefined) {
    return confirmReviewedEntry({ workspaceId, containerId, entryId, actorMemberId, actorCtx, reviewedConfirmation });
  }
  // Ordinary HTTP callers retain their existing route-gated behavior.
  const { data: entry } = await supabaseAdmin.from('ledger_entries').select('*').eq('id', entryId).eq('container_id', containerId).maybeSingle();
  if (!entry) throw new NotFoundError('Entry not found');
  if (!['pending','proof_uploaded'].includes(entry.status)) throw new BusinessRuleError('Only pending or proof_uploaded entries can be confirmed');

  const { data: updated, error } = await supabaseAdmin
    .from('ledger_entries')
    .update({ status: 'confirmed', confirmed_at: new Date().toISOString(), confirmed_by: actorMemberId })
    .eq('id', entryId)
    .select()
    .single();

  if (error) throw new Error(error.message);

  await notification.send({ type: 'contribution_confirmed', workspaceId, recipientIds: [entry.contributor_id], referenceType: 'ledger_entry', referenceId: entryId, variables: { amount: `${entry.original_amount} ${entry.original_currency}`, container: containerId } });
  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.LEDGER_CONFIRMED, targetType: 'ledger_entry', targetId: entryId });

  return updated;
}

// Corrections may only be attached to confirmed entries — non-confirmed
// entries can simply be edited (updateEntry) or deleted (deleteEntry)
// instead.
async function addCorrection({ workspaceId, containerId, entryId, data, actorMemberId, actorCtx }) {
  const { data: source } = await supabaseAdmin.from('ledger_entries').select('*').eq('id', entryId).eq('container_id', containerId).maybeSingle();
  if (!source) throw new NotFoundError('Entry not found');

  if (source.status !== 'confirmed') {
    throw new BusinessRuleError(
      'Only confirmed entries can be corrected. Pending or proof-uploaded entries can be edited or deleted directly instead.'
    );
  }

  const { data: corrParticipant } = await supabaseAdmin
    .from('container_participants')
    .select('money_enabled')
    .eq('container_id', containerId)
    .eq('workspace_member_id', source.contributor_id)
    .maybeSingle();

  if (!corrParticipant?.money_enabled) {
    throw new BusinessRuleError('Cannot add a correction: money tracking is not enabled for this participant.');
  }

  const now = new Date().toISOString();
  const { data: correction, error } = await supabaseAdmin
    .from('ledger_entries')
    .insert({
      workspace_id: workspaceId, container_id: containerId, entry_type: 'correction',
      contributor_id: source.contributor_id, original_amount: data.original_amount,
      original_currency: data.original_currency, base_amount: data.base_amount,
      note: data.note, status: 'confirmed', recorded_by: actorMemberId,
      corrects_entry_id: entryId, confirmed_at: now, confirmed_by: actorMemberId,
    })
    .select()
    .single();

  if (error) throw new Error(error.message);

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.LEDGER_CORRECTED, targetType: 'ledger_entry', targetId: entryId, metadata: { correction_entry_id: correction.id } });

  return correction;
}

// ── Agent add_correction (reviewed, additive, positive, confirmed) ────────
// The ordinary HTTP addCorrection above is unchanged. These functions serve the
// agent's reviewed path: an additional positive CONFIRMED correction linked to
// one eligible confirmed base-currency contribution. The source is never edited,
// replaced or reversed, and no totals are computed here.
const CORRECTION_COLUMNS = 'id, workspace_id, container_id, contributor_id, entry_type, original_amount, original_currency, base_amount, payment_method, note, cycle_id, is_crypto, status, corrects_entry_id, recorded_by, recorded_at, confirmed_at, confirmed_by, idempotency_key';
const correctionUnavailable = () => new AppError(
  'Ledger corrections are unavailable. Please try again.', 503, 'LEDGER_CORRECTION_UNAVAILABLE',
);
const correctionIndeterminate = () => new AppError(
  'The ledger correction result could not be verified.', 503, 'LEDGER_CORRECTION_INDETERMINATE',
);
const readCorrectionRow = (operation) => readSelfLedgerRow(operation, correctionUnavailable);
const correctionEntryRowSchema = z.object({
  id: z.string().uuid(), workspace_id: z.string().uuid(), container_id: z.string().uuid(),
  contributor_id: z.string().uuid().nullable(), entry_type: z.string(),
  original_amount: z.union([z.string(), z.number()]), original_currency: z.string().min(1),
  base_amount: z.union([z.string(), z.number()]), payment_method: z.string().nullable(), note: z.string().nullable(),
  cycle_id: z.string().uuid().nullable(), is_crypto: z.boolean(), status: z.string(),
  corrects_entry_id: z.string().uuid().nullable(), recorded_by: z.string().uuid().nullable(),
  recorded_at: z.string().datetime({ offset: true }), confirmed_at: z.string().datetime({ offset: true }).nullable(),
  confirmed_by: z.string().uuid().nullable(), idempotency_key: z.string().nullable().optional(),
}).strip();
const correctionCallerSchema = selfLedgerCallerSchema.extend({ entryId: z.string().uuid() });
const reviewedCorrectionSchema = z.object({
  userId: z.string().uuid(), isAdmin: z.boolean(), expected: correctionContextSchema,
}).strict();
const correctionKeySchema = z.string().regex(/^agent:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

/** Fresh, scoped eligibility of one confirmed contribution for an admin's correction. */
async function getCorrectionContext({ workspaceId, containerId, entryId, callerId, userId, isAdmin }) {
  if (!correctionCallerSchema.safeParse({ workspaceId, containerId, entryId, callerId, userId, isAdmin }).success) {
    throw new ValidationError('Invalid ledger correction context');
  }
  if (!isAdmin) throw new ForbiddenError('Only workspace admins can add ledger corrections');

  const workspaceRaw = await readCorrectionRow(() => supabaseAdmin.from('workspaces')
    .select('id, base_currency').eq('id', workspaceId).is('deleted_at', null).maybeSingle());
  if (!workspaceRaw) throw new NotFoundError('Workspace not found');
  const workspace = selfLedgerWorkspaceRowSchema.safeParse(workspaceRaw);
  if (!workspace.success || workspace.data.id !== workspaceId) throw correctionUnavailable();

  const actorRaw = await readCorrectionRow(() => supabaseAdmin.from('workspace_members')
    .select('id, workspace_id, user_id, role, is_active, is_proxy')
    .eq('id', callerId).eq('workspace_id', workspaceId).eq('user_id', userId)
    .eq('role', 'admin').eq('is_active', true).eq('is_proxy', false).is('deleted_at', null).maybeSingle());
  if (!actorRaw) throw new ForbiddenError('Active admin membership required');
  const actor = selfLedgerMemberRowSchema.safeParse(actorRaw);
  if (!actor.success) throw correctionUnavailable();
  if (actor.data.id !== callerId || actor.data.workspace_id !== workspaceId || actor.data.user_id !== userId
      || actor.data.role !== 'admin' || !actor.data.is_active || actor.data.is_proxy) {
    throw new ForbiddenError('Workspace admin membership changed. Please retry.');
  }

  const containerRaw = await readCorrectionRow(() => supabaseAdmin.from('containers')
    .select('id, workspace_id, name, container_type, status, enable_money, updated_at')
    .eq('id', containerId).eq('workspace_id', workspaceId).is('deleted_at', null).maybeSingle());
  if (!containerRaw) throw new NotFoundError('Container not found');
  const container = selfLedgerContainerRowSchema.safeParse(containerRaw);
  if (!container.success || container.data.id !== containerId || container.data.workspace_id !== workspaceId) {
    throw correctionUnavailable();
  }
  if (container.data.container_type !== 'event' || container.data.status !== 'active' || !container.data.enable_money) {
    throw new BusinessRuleError('Corrections require an active event container with money tracking enabled');
  }

  const entryRaw = await readCorrectionRow(() => supabaseAdmin.from('ledger_entries')
    .select(CORRECTION_COLUMNS)
    .eq('id', entryId).eq('workspace_id', workspaceId).eq('container_id', containerId).maybeSingle());
  if (!entryRaw) throw new NotFoundError('Ledger entry not found');
  const entry = correctionEntryRowSchema.safeParse(entryRaw);
  if (!entry.success || entry.data.id !== entryId || entry.data.workspace_id !== workspaceId
      || entry.data.container_id !== containerId) throw correctionUnavailable();
  const source = correctionSourceSchema.safeParse({
    entry_id: entry.data.id, workspace_id: entry.data.workspace_id, container_id: entry.data.container_id,
    contributor_id: entry.data.contributor_id, entry_type: entry.data.entry_type,
    original_amount: normalizeSelfLedgerAmount(entry.data.original_amount),
    original_currency: entry.data.original_currency, base_amount: normalizeSelfLedgerAmount(entry.data.base_amount),
    payment_method: entry.data.payment_method, note: entry.data.note, cycle_id: entry.data.cycle_id,
    is_crypto: entry.data.is_crypto, status: entry.data.status, corrects_entry_id: entry.data.corrects_entry_id,
    recorded_by: entry.data.recorded_by, recorded_at: entry.data.recorded_at,
    confirmed_at: entry.data.confirmed_at, confirmed_by: entry.data.confirmed_by,
  });
  if (!source.success || source.data.original_currency !== workspace.data.base_currency
      || source.data.original_amount !== source.data.base_amount) {
    throw new BusinessRuleError('Only confirmed, non-crypto base-currency contributions in event containers can be corrected by this tool');
  }

  const contributorRaw = await readCorrectionRow(() => supabaseAdmin.from('workspace_members')
    .select('id, workspace_id, user_id, role, is_active, is_proxy, display_name')
    .eq('id', source.data.contributor_id).eq('workspace_id', workspaceId)
    .eq('is_active', true).eq('is_proxy', false).is('deleted_at', null).maybeSingle());
  if (!contributorRaw) throw new BusinessRuleError('The contributor must have active non-proxy membership');
  const contributor = entryConfirmationContributorSchema.safeParse(contributorRaw);
  if (!contributor.success || contributor.data.id !== source.data.contributor_id
      || contributor.data.workspace_id !== workspaceId) throw correctionUnavailable();
  if (!contributor.data.is_active || contributor.data.is_proxy) {
    throw new BusinessRuleError('The contributor must have active non-proxy membership');
  }

  const participantRaw = await readCorrectionRow(() => supabaseAdmin.from('container_participants')
    .select('id, container_id, workspace_member_id, money_enabled')
    .eq('container_id', containerId).eq('workspace_member_id', source.data.contributor_id).maybeSingle());
  if (!participantRaw) throw new BusinessRuleError('The contributor must participate in this container');
  const participant = selfLedgerParticipantRowSchema.safeParse(participantRaw);
  if (!participant.success || participant.data.container_id !== containerId
      || participant.data.workspace_member_id !== source.data.contributor_id) throw correctionUnavailable();
  if (!participant.data.money_enabled) throw new BusinessRuleError('Money tracking must be enabled for the contributor');

  return correctionContextSchema.parse({
    ...source.data, base_currency: workspace.data.base_currency,
    container_name: container.data.name, container_type: container.data.container_type,
    container_status: container.data.status, enable_money: container.data.enable_money,
    container_updated_at: container.data.updated_at, actor_member_id: callerId, member_role: actor.data.role,
    contributor_display_name: contributor.data.display_name, contributor_role: contributor.data.role,
    participant_id: participant.data.id, money_enabled: participant.data.money_enabled,
  });
}

function verifyCorrectionRow({ entry, expected, amount, note, actorMemberId, idempotencyKey, inserted }) {
  const parsed = correctionEntryRowSchema.safeParse(entry);
  const matches = parsed.success
    && entry.workspace_id === expected.workspace_id && entry.container_id === expected.container_id
    && entry.entry_type === 'correction' && entry.corrects_entry_id === expected.entry_id
    && entry.contributor_id === expected.contributor_id
    && entry.original_currency === expected.base_currency
    && normalizeSelfLedgerAmount(entry.original_amount) === amount
    && normalizeSelfLedgerAmount(entry.base_amount) === amount
    && entry.note === note && entry.payment_method === null && entry.cycle_id === null && entry.is_crypto === false
    && entry.status === 'confirmed' && entry.recorded_by === actorMemberId && entry.confirmed_by === actorMemberId
    && entry.confirmed_at !== null && entry.idempotency_key === idempotencyKey;
  if (!matches) {
    if (inserted) throw correctionIndeterminate();
    throw new ConflictError('The correction key belongs to a different or changed entry');
  }
}

/**
 * Records one additional, positive, confirmed correction for an admin-reviewed
 * source contribution. Replays of the same key return the stored correction
 * without a second write; an uncertain insert is indeterminate, never replayed.
 */
async function addReviewedCorrection({
  workspaceId, containerId, entryId, data, actorMemberId, actorCtx, idempotencyKey, reviewedCorrection,
}) {
  const reviewed = reviewedCorrectionSchema.safeParse(reviewedCorrection);
  const request = correctionDataSchema.safeParse(data);
  if (!reviewed.success || !request.success || !correctionKeySchema.safeParse(idempotencyKey).success
      || !correctionCallerSchema.safeParse({ workspaceId, containerId, entryId, callerId: actorMemberId,
        userId: reviewed.data?.userId, isAdmin: reviewed.data?.isAdmin }).success) {
    throw new ValidationError('Invalid reviewed ledger correction');
  }
  if (!reviewed.data.isAdmin) throw new ForbiddenError('Only workspace admins can add ledger corrections');
  const expected = reviewed.data.expected;
  if (expected.workspace_id !== workspaceId || expected.container_id !== containerId
      || expected.entry_id !== entryId || expected.actor_member_id !== actorMemberId) {
    throw new ForbiddenError('Ledger correction must use the reviewed workspace, entry and admin');
  }
  if (expected.original_currency !== expected.base_currency || expected.original_amount !== expected.base_amount) {
    throw new ValidationError('Ledger correction must use base currency without conversion');
  }
  const { amount, note } = request.data;
  const verify = { expected, amount, note, actorMemberId, idempotencyKey };

  // A replay returns the real stored correction even if the source later changed.
  const existing = await readCorrectionRow(() => supabaseAdmin.from('ledger_entries')
    .select(CORRECTION_COLUMNS).eq('idempotency_key', idempotencyKey).maybeSingle());
  if (existing) {
    verifyCorrectionRow({ entry: existing, ...verify, inserted: false });
    return { entry: existing, idempotent: true };
  }

  let current;
  try {
    current = await getCorrectionContext({ workspaceId, containerId, entryId, callerId: actorMemberId,
      userId: reviewed.data.userId, isAdmin: reviewed.data.isAdmin });
  } catch (err) {
    if (['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION'].includes(err.code)) {
      throw new ConflictError('The reviewed ledger correction is no longer available');
    }
    throw err;
  }
  if (JSON.stringify(current) !== JSON.stringify(expected)) {
    throw new ConflictError('The ledger entry or correction eligibility changed since review');
  }

  const now = new Date().toISOString();
  // A transport failure here may have committed: it surfaces as indeterminate and is never replayed.
  const response = await selfLedgerOperation(() => supabaseAdmin.from('ledger_entries').insert({
    workspace_id: workspaceId, container_id: containerId, entry_type: 'correction',
    contributor_id: expected.contributor_id, original_amount: amount, original_currency: expected.base_currency,
    base_amount: amount, note, status: 'confirmed', recorded_by: actorMemberId, corrects_entry_id: entryId,
    confirmed_at: now, confirmed_by: actorMemberId, idempotency_key: idempotencyKey,
  }).select(CORRECTION_COLUMNS).single(), correctionIndeterminate);
  if (response.error !== null) {
    if (response.error?.code === '23505') {
      // A concurrent identical request won the unique key; verify and return it.
      const winner = await readCorrectionRow(() => supabaseAdmin.from('ledger_entries')
        .select(CORRECTION_COLUMNS).eq('idempotency_key', idempotencyKey).maybeSingle());
      if (!winner) throw correctionIndeterminate();
      verifyCorrectionRow({ entry: winner, ...verify, inserted: false });
      return { entry: winner, idempotent: true };
    }
    throw correctionUnavailable();
  }
  verifyCorrectionRow({ entry: response.data, ...verify, inserted: true });

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.LEDGER_CORRECTED, targetType: 'ledger_entry',
    targetId: entryId, metadata: { correction_entry_id: response.data.id } });
  return { entry: response.data, idempotent: false };
}

// ── Agent delete_ledger_entry (reviewed hard delete of an unconfirmed entry) ──
// The ordinary HTTP deleteEntry above is unchanged. The reviewed path deletes one
// pending/proof_uploaded base-currency contribution with a single conditional
// DELETE whose WHERE clause carries every reviewed field (including the exact
// stored proofs), so any competing writer makes it a deterministic no-op.
const DELETION_COLUMNS = 'id, workspace_id, container_id, contributor_id, entry_type, original_amount, original_currency, base_amount, payment_method, note, cycle_id, is_crypto, proofs, status, corrects_entry_id, recorded_by, recorded_at, confirmed_at, confirmed_by';
const deletionUnavailable = () => new AppError(
  'Ledger deletion is unavailable. Please try again.', 503, 'LEDGER_DELETION_UNAVAILABLE',
);
const deletionIndeterminate = () => new AppError(
  'The ledger deletion result could not be verified.', 503, 'LEDGER_DELETION_INDETERMINATE',
);
const readDeletionRow = (operation) => readSelfLedgerRow(operation, deletionUnavailable);
const deletionRowSchema = correctionEntryRowSchema.extend({ proofs: z.array(z.unknown()) }).strip();
const deletionCallerSchema = selfLedgerCallerSchema.extend({ entryId: z.string().uuid() });
const reviewedDeletionSchema = z.object({
  userId: z.string().uuid(), isAdmin: z.boolean(), expected: deletionContextSchema,
}).strict();
const deletionContributorRowSchema = z.object({
  id: z.string().uuid(), workspace_id: z.string().uuid(), display_name: z.string().min(1).max(100),
});

/** Fresh, scoped eligibility for one owner/admin-reviewed deletion. */
async function getDeletionContext(args) {
  return (await readDeletion(args)).context;
}

async function readDeletion({ workspaceId, containerId, entryId, callerId, userId, isAdmin }) {
  if (!deletionCallerSchema.safeParse({ workspaceId, containerId, entryId, callerId, userId, isAdmin }).success) {
    throw new ValidationError('Invalid ledger deletion context');
  }
  const workspaceRaw = await readDeletionRow(() => supabaseAdmin.from('workspaces')
    .select('id, base_currency').eq('id', workspaceId).is('deleted_at', null).maybeSingle());
  if (!workspaceRaw) throw new NotFoundError('Workspace not found');
  const workspace = selfLedgerWorkspaceRowSchema.safeParse(workspaceRaw);
  if (!workspace.success || workspace.data.id !== workspaceId) throw deletionUnavailable();

  const actorRaw = await readDeletionRow(() => supabaseAdmin.from('workspace_members')
    .select('id, workspace_id, user_id, role, is_active, is_proxy')
    .eq('id', callerId).eq('workspace_id', workspaceId).eq('user_id', userId)
    .eq('is_active', true).eq('is_proxy', false).is('deleted_at', null).maybeSingle());
  if (!actorRaw) throw new ForbiddenError('Active workspace membership required');
  const actor = selfLedgerMemberRowSchema.safeParse(actorRaw);
  if (!actor.success) throw deletionUnavailable();
  if (actor.data.id !== callerId || actor.data.workspace_id !== workspaceId || actor.data.user_id !== userId
      || !actor.data.is_active || actor.data.is_proxy || (actor.data.role === 'admin') !== isAdmin) {
    throw new ForbiddenError('Workspace membership changed. Please retry.');
  }

  const containerRaw = await readDeletionRow(() => supabaseAdmin.from('containers')
    .select('id, workspace_id, name, container_type, status, enable_money, updated_at')
    .eq('id', containerId).eq('workspace_id', workspaceId).is('deleted_at', null).maybeSingle());
  if (!containerRaw) throw new NotFoundError('Container not found');
  const container = selfLedgerContainerRowSchema.safeParse(containerRaw);
  if (!container.success || container.data.id !== containerId || container.data.workspace_id !== workspaceId) {
    throw deletionUnavailable();
  }
  if (container.data.status !== 'active' || !container.data.enable_money) {
    throw new BusinessRuleError('Ledger deletion requires an active container with money tracking enabled');
  }

  const entryRaw = await readDeletionRow(() => supabaseAdmin.from('ledger_entries')
    .select(DELETION_COLUMNS)
    .eq('id', entryId).eq('workspace_id', workspaceId).eq('container_id', containerId).maybeSingle());
  if (!entryRaw) throw new NotFoundError('Ledger entry not found');
  const entry = deletionRowSchema.safeParse(entryRaw);
  if (!entry.success || entry.data.id !== entryId || entry.data.workspace_id !== workspaceId
      || entry.data.container_id !== containerId) throw deletionUnavailable();
  const projected = projectEntryProofs(entry.data.proofs);
  if (!projected) throw new BusinessRuleError('This entry has proof records that cannot be reviewed by this tool');
  const snapshot = entryConfirmationExtendedSnapshotSchema.safeParse({
    entry_id: entry.data.id, workspace_id: entry.data.workspace_id, container_id: entry.data.container_id,
    contributor_id: entry.data.contributor_id, entry_type: entry.data.entry_type,
    original_amount: normalizeSelfLedgerAmount(entry.data.original_amount),
    original_currency: entry.data.original_currency, base_amount: normalizeSelfLedgerAmount(entry.data.base_amount),
    payment_method: entry.data.payment_method, note: entry.data.note, cycle_id: entry.data.cycle_id,
    is_crypto: entry.data.is_crypto, ...projected, status: entry.data.status,
    corrects_entry_id: entry.data.corrects_entry_id, recorded_by: entry.data.recorded_by,
    recorded_at: entry.data.recorded_at, confirmed_at: entry.data.confirmed_at, confirmed_by: entry.data.confirmed_by,
  });
  if (!snapshot.success || snapshot.data.original_currency !== workspace.data.base_currency
      || snapshot.data.original_amount !== snapshot.data.base_amount) {
    throw new BusinessRuleError('Only pending or proof-uploaded, non-crypto base-currency contributions can be deleted by this tool');
  }
  if (!isAdmin && snapshot.data.contributor_id !== callerId) {
    throw new ForbiddenError('You can only delete your own entries');
  }

  const contributorRaw = await readDeletionRow(() => supabaseAdmin.from('workspace_members')
    .select('id, workspace_id, display_name')
    .eq('id', snapshot.data.contributor_id).eq('workspace_id', workspaceId).maybeSingle());
  if (!contributorRaw) throw new BusinessRuleError('The contributor could not be found in this workspace');
  const contributor = deletionContributorRowSchema.safeParse(contributorRaw);
  if (!contributor.success || contributor.data.id !== snapshot.data.contributor_id
      || contributor.data.workspace_id !== workspaceId) throw deletionUnavailable();

  // Deleting must not orphan or invalidate linked records.
  const dispute = await readDeletionRow(() => supabaseAdmin.from('disputes')
    .select('id').eq('ledger_entry_id', entryId).limit(1).maybeSingle());
  const correction = await readDeletionRow(() => supabaseAdmin.from('ledger_entries')
    .select('id').eq('corrects_entry_id', entryId).limit(1).maybeSingle());
  if (dispute || correction) {
    throw new BusinessRuleError('This entry has linked disputes or corrections and cannot be deleted by this tool');
  }

  return {
    context: deletionContextSchema.parse({
      ...snapshot.data, base_currency: workspace.data.base_currency,
      container_name: container.data.name, container_type: container.data.container_type,
      container_status: container.data.status, enable_money: container.data.enable_money,
      container_updated_at: container.data.updated_at, actor_member_id: callerId, member_role: actor.data.role,
      contributor_display_name: contributor.data.display_name,
    }),
    rawProofs: entry.data.proofs,
  };
}

const deletionComparedFields = Object.freeze([
  'contributor_id', 'entry_type', 'original_amount', 'original_currency', 'base_amount', 'payment_method',
  'note', 'cycle_id', 'is_crypto', 'status', 'corrects_entry_id', 'recorded_by', 'recorded_at',
  'confirmed_at', 'confirmed_by',
]);

/** Deletes one reviewed unconfirmed contribution; an uncertain outcome is never replayed. */
async function deleteReviewedEntry({ workspaceId, containerId, entryId, actorMemberId, actorCtx, reviewedDeletion }) {
  const reviewed = reviewedDeletionSchema.safeParse(reviewedDeletion);
  if (!reviewed.success || !deletionCallerSchema.safeParse({
    workspaceId, containerId, entryId, callerId: actorMemberId,
    userId: reviewed.data?.userId, isAdmin: reviewed.data?.isAdmin,
  }).success) throw new ValidationError('Invalid reviewed ledger deletion');
  const expected = reviewed.data.expected;
  if (expected.workspace_id !== workspaceId || expected.container_id !== containerId
      || expected.entry_id !== entryId || expected.actor_member_id !== actorMemberId
      || (expected.member_role === 'admin') !== reviewed.data.isAdmin) {
    throw new ForbiddenError('Ledger deletion must use the reviewed workspace, entry and member');
  }
  if (expected.original_currency !== expected.base_currency || expected.original_amount !== expected.base_amount) {
    throw new ValidationError('Ledger deletion must use base currency without conversion');
  }
  if (!reviewed.data.isAdmin && expected.contributor_id !== actorMemberId) {
    throw new ForbiddenError('You can only delete your own entries');
  }

  let current;
  let rawProofs;
  try {
    ({ context: current, rawProofs } = await readDeletion({ workspaceId, containerId, entryId,
      callerId: actorMemberId, userId: reviewed.data.userId, isAdmin: reviewed.data.isAdmin }));
  } catch (err) {
    if (['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION'].includes(err.code)) {
      throw new ConflictError('The reviewed ledger deletion is no longer available');
    }
    throw err;
  }
  if (JSON.stringify(current) !== JSON.stringify(expected)) {
    throw new ConflictError('The ledger entry or deletion eligibility changed since review');
  }

  // Every reviewed field plus the exact stored proofs condition the one statement.
  const comparison = Object.fromEntries(deletionComparedFields.map((field) => [field, expected[field]]));
  let deleteQuery = supabaseAdmin.from('ledger_entries').delete()
    .eq('id', entryId).eq('workspace_id', workspaceId).eq('container_id', containerId);
  for (const [field, value] of Object.entries({ ...comparison, proofs: rawProofs })) {
    deleteQuery = value === null ? deleteQuery.is(field, null)
      : deleteQuery.eq(field, field === 'proofs' ? JSON.stringify(value) : value);
  }
  const response = await selfLedgerOperation(() => deleteQuery.select(DELETION_COLUMNS), deletionIndeterminate);
  if (response.error !== null) throw deletionUnavailable();
  if (!Array.isArray(response.data)) throw deletionIndeterminate();
  if (response.data.length === 0) throw new ConflictError('The ledger entry changed since it was reviewed');
  if (response.data.length !== 1) throw deletionIndeterminate();

  const deleted = deletionRowSchema.safeParse(response.data[0]);
  const actual = deleted.success ? deleted.data : null;
  const same = actual && actual.id === entryId && actual.workspace_id === workspaceId
    && actual.container_id === containerId
    && deletionComparedFields.every((field) => {
      const value = ['original_amount', 'base_amount'].includes(field)
        ? normalizeSelfLedgerAmount(actual[field]) : actual[field];
      return Object.is(value, expected[field]);
    })
    && JSON.stringify(actual.proofs) === JSON.stringify(rawProofs);
  if (!same) throw deletionIndeterminate();

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.LEDGER_DELETED, targetType: 'ledger_entry', targetId: entryId,
    metadata: { proof_records_deleted: rawProofs.length } });
  return { entry: response.data[0] };
}

// ── Agent delete_proof (reviewed removal of one attached proof record) ────
// The ordinary HTTP deleteProof above is unchanged. The reviewed path removes the
// metadata record of exactly one proof via a single conditional UPDATE that
// carries the reviewed status, fields and the exact stored proofs array. Stored
// files are not deleted and the entry's status is not changed.
const proofDeletionUnavailable = () => new AppError(
  'Proof removal is unavailable. Please try again.', 503, 'LEDGER_PROOF_DELETION_UNAVAILABLE',
);
const proofDeletionIndeterminate = () => new AppError(
  'The proof removal result could not be verified.', 503, 'LEDGER_PROOF_DELETION_INDETERMINATE',
);
const readProofDeletionRow = (operation) => readSelfLedgerRow(operation, proofDeletionUnavailable);
const proofDeletionCallerSchema = deletionCallerSchema.extend({ proofIndex: z.number().int().min(0).max(9) });
const reviewedProofDeletionSchema = z.object({
  userId: z.string().uuid(), isAdmin: z.boolean(), expected: proofDeletionContextSchema,
}).strict();

/** Fresh, scoped eligibility of one attached proof for removal. */
async function getProofDeletionContext(args) {
  return (await readProofDeletion(args)).context;
}

async function readProofDeletion({ workspaceId, containerId, entryId, proofIndex, callerId, userId, isAdmin }) {
  if (!proofDeletionCallerSchema.safeParse({ workspaceId, containerId, entryId, proofIndex, callerId, userId, isAdmin }).success) {
    throw new ValidationError('Invalid proof removal context');
  }
  const workspaceRaw = await readProofDeletionRow(() => supabaseAdmin.from('workspaces')
    .select('id, base_currency').eq('id', workspaceId).is('deleted_at', null).maybeSingle());
  if (!workspaceRaw) throw new NotFoundError('Workspace not found');
  const workspace = selfLedgerWorkspaceRowSchema.safeParse(workspaceRaw);
  if (!workspace.success || workspace.data.id !== workspaceId) throw proofDeletionUnavailable();

  const actorRaw = await readProofDeletionRow(() => supabaseAdmin.from('workspace_members')
    .select('id, workspace_id, user_id, role, is_active, is_proxy')
    .eq('id', callerId).eq('workspace_id', workspaceId).eq('user_id', userId)
    .eq('is_active', true).eq('is_proxy', false).is('deleted_at', null).maybeSingle());
  if (!actorRaw) throw new ForbiddenError('Active workspace membership required');
  const actor = selfLedgerMemberRowSchema.safeParse(actorRaw);
  if (!actor.success) throw proofDeletionUnavailable();
  if (actor.data.id !== callerId || actor.data.workspace_id !== workspaceId || actor.data.user_id !== userId
      || !actor.data.is_active || actor.data.is_proxy || (actor.data.role === 'admin') !== isAdmin) {
    throw new ForbiddenError('Workspace membership changed. Please retry.');
  }

  const containerRaw = await readProofDeletionRow(() => supabaseAdmin.from('containers')
    .select('id, workspace_id, name, container_type, status, enable_money, updated_at')
    .eq('id', containerId).eq('workspace_id', workspaceId).is('deleted_at', null).maybeSingle());
  if (!containerRaw) throw new NotFoundError('Container not found');
  const container = selfLedgerContainerRowSchema.safeParse(containerRaw);
  if (!container.success || container.data.id !== containerId || container.data.workspace_id !== workspaceId) {
    throw proofDeletionUnavailable();
  }
  if (container.data.status !== 'active' || !container.data.enable_money) {
    throw new BusinessRuleError('Proof removal requires an active container with money tracking enabled');
  }

  const entryRaw = await readProofDeletionRow(() => supabaseAdmin.from('ledger_entries')
    .select(DELETION_COLUMNS)
    .eq('id', entryId).eq('workspace_id', workspaceId).eq('container_id', containerId).maybeSingle());
  if (!entryRaw) throw new NotFoundError('Ledger entry not found');
  const entry = deletionRowSchema.safeParse(entryRaw);
  if (!entry.success || entry.data.id !== entryId || entry.data.workspace_id !== workspaceId
      || entry.data.container_id !== containerId) throw proofDeletionUnavailable();
  const projected = projectEntryProofs(entry.data.proofs);
  if (!projected) throw new BusinessRuleError('This entry has proof records that cannot be reviewed by this tool');
  if (proofIndex >= projected.proofs.length) throw new NotFoundError(`No proof at index ${proofIndex}`);
  const remaining = projectEntryProofs(entry.data.proofs.filter((_proof, index) => index !== proofIndex));

  const confirmed = entry.data.status === 'confirmed';
  if (!isAdmin && (entry.data.contributor_id !== callerId || confirmed)) {
    throw new ForbiddenError('Only your own unconfirmed entry proofs can be removed; an admin is required for confirmed entries');
  }
  const snapshot = proofDeletionContextSchema.pick({
    entry_id: true, workspace_id: true, container_id: true, contributor_id: true, entry_type: true,
    original_amount: true, original_currency: true, base_amount: true, payment_method: true, note: true,
    cycle_id: true, is_crypto: true, status: true, corrects_entry_id: true, recorded_by: true,
    recorded_at: true, confirmed_at: true, confirmed_by: true,
  }).safeParse({
    entry_id: entry.data.id, workspace_id: entry.data.workspace_id, container_id: entry.data.container_id,
    contributor_id: entry.data.contributor_id, entry_type: entry.data.entry_type,
    original_amount: normalizeSelfLedgerAmount(entry.data.original_amount),
    original_currency: entry.data.original_currency, base_amount: normalizeSelfLedgerAmount(entry.data.base_amount),
    payment_method: entry.data.payment_method, note: entry.data.note, cycle_id: entry.data.cycle_id,
    is_crypto: entry.data.is_crypto, status: entry.data.status, corrects_entry_id: entry.data.corrects_entry_id,
    recorded_by: entry.data.recorded_by, recorded_at: entry.data.recorded_at,
    confirmed_at: entry.data.confirmed_at, confirmed_by: entry.data.confirmed_by,
  });
  if (!snapshot.success || snapshot.data.original_currency !== workspace.data.base_currency
      || snapshot.data.original_amount !== snapshot.data.base_amount) {
    throw new BusinessRuleError('Only pending, proof-uploaded or confirmed, non-crypto base-currency contribution proofs can be removed by this tool');
  }

  const contributorRaw = await readProofDeletionRow(() => supabaseAdmin.from('workspace_members')
    .select('id, workspace_id, display_name')
    .eq('id', snapshot.data.contributor_id).eq('workspace_id', workspaceId).maybeSingle());
  if (!contributorRaw) throw new BusinessRuleError('The contributor could not be found in this workspace');
  const contributor = deletionContributorRowSchema.safeParse(contributorRaw);
  if (!contributor.success || contributor.data.id !== snapshot.data.contributor_id
      || contributor.data.workspace_id !== workspaceId) throw proofDeletionUnavailable();

  const context = proofDeletionContextSchema.parse({
    ...snapshot.data, proofs: projected.proofs, proofs_digest: projected.proofs_digest,
    proof_index: proofIndex, proof: projected.proofs[proofIndex], remaining_proofs_digest: remaining.proofs_digest,
    base_currency: workspace.data.base_currency, container_name: container.data.name,
    container_type: container.data.container_type, container_status: container.data.status,
    enable_money: container.data.enable_money, container_updated_at: container.data.updated_at,
    actor_member_id: callerId, member_role: actor.data.role, contributor_display_name: contributor.data.display_name,
  });
  return { context, rawProofs: entry.data.proofs };
}

/** Removes one reviewed proof record; an uncertain outcome is never replayed. */
async function deleteReviewedProof({ workspaceId, containerId, entryId, actorMemberId, reviewedProofDeletion }) {
  const reviewed = reviewedProofDeletionSchema.safeParse(reviewedProofDeletion);
  if (!reviewed.success || !proofDeletionCallerSchema.safeParse({
    workspaceId, containerId, entryId, proofIndex: reviewed.data?.expected.proof_index, callerId: actorMemberId,
    userId: reviewed.data?.userId, isAdmin: reviewed.data?.isAdmin,
  }).success) throw new ValidationError('Invalid reviewed proof removal');
  const expected = reviewed.data.expected;
  if (expected.workspace_id !== workspaceId || expected.container_id !== containerId
      || expected.entry_id !== entryId || expected.actor_member_id !== actorMemberId
      || (expected.member_role === 'admin') !== reviewed.data.isAdmin) {
    throw new ForbiddenError('Proof removal must use the reviewed workspace, entry and member');
  }
  if (expected.original_currency !== expected.base_currency || expected.original_amount !== expected.base_amount
      || JSON.stringify(expected.proofs[expected.proof_index]) !== JSON.stringify(expected.proof)) {
    throw new ValidationError('Proof removal must match the reviewed proof');
  }

  let current;
  let rawProofs;
  try {
    ({ context: current, rawProofs } = await readProofDeletion({ workspaceId, containerId, entryId,
      proofIndex: expected.proof_index, callerId: actorMemberId, userId: reviewed.data.userId, isAdmin: reviewed.data.isAdmin }));
  } catch (err) {
    if (['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION'].includes(err.code)) {
      throw new ConflictError('The reviewed proof removal is no longer available');
    }
    throw err;
  }
  if (JSON.stringify(current) !== JSON.stringify(expected)) {
    throw new ConflictError('The ledger entry or its proofs changed since review');
  }

  const remainingRaw = rawProofs.filter((_proof, index) => index !== expected.proof_index);
  const comparison = Object.fromEntries(deletionComparedFields.map((field) => [field, expected[field]]));
  let updateQuery = supabaseAdmin.from('ledger_entries').update({ proofs: remainingRaw })
    .eq('id', entryId).eq('workspace_id', workspaceId).eq('container_id', containerId);
  for (const [field, value] of Object.entries({ ...comparison, proofs: rawProofs })) {
    updateQuery = value === null ? updateQuery.is(field, null)
      : updateQuery.eq(field, field === 'proofs' ? JSON.stringify(value) : value);
  }
  const response = await selfLedgerOperation(() => updateQuery.select(DELETION_COLUMNS), proofDeletionIndeterminate);
  if (response.error !== null) throw proofDeletionUnavailable();
  if (!Array.isArray(response.data)) throw proofDeletionIndeterminate();
  if (response.data.length === 0) throw new ConflictError('The ledger entry or its proofs changed since review');
  if (response.data.length !== 1) throw proofDeletionIndeterminate();

  const updated = deletionRowSchema.safeParse(response.data[0]);
  const actual = updated.success ? updated.data : null;
  const same = actual && actual.id === entryId && actual.workspace_id === workspaceId
    && actual.container_id === containerId
    && deletionComparedFields.every((field) => {
      const value = ['original_amount', 'base_amount'].includes(field)
        ? normalizeSelfLedgerAmount(actual[field]) : actual[field];
      return Object.is(value, expected[field]);
    })
    && JSON.stringify(actual.proofs) === JSON.stringify(remainingRaw);
  if (!same) throw proofDeletionIndeterminate();
  return { entry: response.data[0] };
}

// ── Agent record_contribution_for_member (reviewed, admin-only, Tier 4) ───
// The ordinary createEntry above is unchanged. This reviewed path lets an admin record
// a base-currency contribution for ANOTHER member of an active event container. As in
// createEntry an admin-recorded entry is CONFIRMED immediately. For a proxy member the
// acting admin must be that proxy's manager and a proxy_actions record is written
// (createEntry ignores that insert's result; here it is checked and compensated).
const ON_BEHALF_COLUMNS = 'id, workspace_id, container_id, cycle_id, entry_type, contributor_id, original_amount, original_currency, base_amount, payment_method, note, is_crypto, status, recorded_by, recorded_at, confirmed_at, confirmed_by, idempotency_key';
const onBehalfUnavailable = () => new AppError('Recording contributions is unavailable. Please try again.', 503, 'ON_BEHALF_UNAVAILABLE');
const onBehalfIndeterminate = () => new AppError('The recorded contribution could not be verified.', 503, 'ON_BEHALF_INDETERMINATE');
const readOnBehalfRow = (operation) => readSelfLedgerRow(operation, onBehalfUnavailable);
const onBehalfCallerSchema = selfLedgerCallerSchema.extend({ contributorId: z.string().uuid() });
const onBehalfContributorRowSchema = z.object({
  id: z.string().uuid(), workspace_id: z.string().uuid(), role: z.enum(['member', 'admin']), is_active: z.boolean(),
  is_proxy: z.boolean(), proxy_managed_by: z.string().uuid().nullable(), display_name: z.string().min(1).max(100),
}).strip();
const onBehalfEntryRowSchema = z.object({
  id: z.string().uuid(), workspace_id: z.string().uuid(), container_id: z.string().uuid(), cycle_id: z.string().uuid().nullable(),
  entry_type: z.string(), contributor_id: z.string().uuid().nullable(), original_amount: z.union([z.string(), z.number()]),
  original_currency: z.string(), base_amount: z.union([z.string(), z.number()]), payment_method: z.string().nullable(),
  note: z.string().nullable(), is_crypto: z.boolean(), status: z.string(), recorded_by: z.string().uuid().nullable(),
  recorded_at: z.string().datetime({ offset: true }), confirmed_at: z.string().datetime({ offset: true }).nullable(),
  confirmed_by: z.string().uuid().nullable(), idempotency_key: z.string().nullable(),
}).strip();
const reviewedOnBehalfSchema = z.object({ userId: z.string().uuid(), expected: onBehalfContextSchema }).strict();
const onBehalfKeySchema = correctionKeySchema;

/** Fresh admin-scoped eligibility for recording a contribution for another member. */
async function getOnBehalfContext({ workspaceId, containerId, contributorId, callerId, userId }) {
  if (!onBehalfCallerSchema.safeParse({ workspaceId, containerId, contributorId, callerId, userId, isAdmin: true }).success) {
    throw new ValidationError('Invalid contribution context');
  }
  if (contributorId === callerId) {
    throw new BusinessRuleError('Record your own contribution through the normal self contribution flow');
  }
  const workspaceRaw = await readOnBehalfRow(() => supabaseAdmin.from('workspaces')
    .select('id, base_currency').eq('id', workspaceId).is('deleted_at', null).maybeSingle());
  if (!workspaceRaw) throw new NotFoundError('Workspace not found');
  const workspace = selfLedgerWorkspaceRowSchema.safeParse(workspaceRaw);
  if (!workspace.success || workspace.data.id !== workspaceId) throw onBehalfUnavailable();

  const actorRaw = await readOnBehalfRow(() => supabaseAdmin.from('workspace_members')
    .select('id, workspace_id, user_id, role, is_active, is_proxy')
    .eq('id', callerId).eq('workspace_id', workspaceId).eq('user_id', userId)
    .eq('role', 'admin').eq('is_active', true).eq('is_proxy', false).is('deleted_at', null).maybeSingle());
  if (!actorRaw) throw new ForbiddenError('Active admin membership required');
  const actor = selfLedgerMemberRowSchema.safeParse(actorRaw);
  if (!actor.success) throw onBehalfUnavailable();
  if (actor.data.id !== callerId || actor.data.workspace_id !== workspaceId || actor.data.user_id !== userId
      || actor.data.role !== 'admin' || !actor.data.is_active || actor.data.is_proxy) {
    throw new ForbiddenError('Workspace admin membership changed. Please retry.');
  }

  const containerRaw = await readOnBehalfRow(() => supabaseAdmin.from('containers')
    .select('id, workspace_id, name, container_type, status, enable_money, updated_at')
    .eq('id', containerId).eq('workspace_id', workspaceId).is('deleted_at', null).maybeSingle());
  if (!containerRaw) throw new NotFoundError('Container not found');
  const container = selfLedgerContainerRowSchema.safeParse(containerRaw);
  if (!container.success || container.data.id !== containerId || container.data.workspace_id !== workspaceId) {
    throw onBehalfUnavailable();
  }
  if (container.data.container_type !== 'event' || container.data.status !== 'active' || !container.data.enable_money) {
    throw new BusinessRuleError('Recording for a member requires an active event container with money tracking enabled');
  }

  const contributorRaw = await readOnBehalfRow(() => supabaseAdmin.from('workspace_members')
    .select('id, workspace_id, role, is_active, is_proxy, proxy_managed_by, display_name')
    .eq('id', contributorId).eq('workspace_id', workspaceId).eq('is_active', true).is('deleted_at', null).maybeSingle());
  if (!contributorRaw) throw new BusinessRuleError('The contributor must be an active member of this workspace');
  const contributor = onBehalfContributorRowSchema.safeParse(contributorRaw);
  if (!contributor.success || contributor.data.id !== contributorId || contributor.data.workspace_id !== workspaceId) {
    throw onBehalfUnavailable();
  }
  if (contributor.data.is_proxy && contributor.data.proxy_managed_by !== callerId) {
    throw new ForbiddenError('Only the proxy member\'s manager can record contributions for them');
  }

  const participantRaw = await readOnBehalfRow(() => supabaseAdmin.from('container_participants')
    .select('id, container_id, workspace_member_id, money_enabled')
    .eq('container_id', containerId).eq('workspace_member_id', contributorId).maybeSingle());
  if (!participantRaw) throw new BusinessRuleError('The contributor must participate in this container');
  const participant = selfLedgerParticipantRowSchema.safeParse(participantRaw);
  if (!participant.success || participant.data.container_id !== containerId
      || participant.data.workspace_member_id !== contributorId) throw onBehalfUnavailable();
  if (!participant.data.money_enabled) throw new BusinessRuleError('Money tracking must be enabled for the contributor');

  return onBehalfContextSchema.parse({
    workspace_id: workspaceId, base_currency: workspace.data.base_currency, container_id: containerId,
    container_name: container.data.name, container_type: container.data.container_type,
    container_status: container.data.status, enable_money: container.data.enable_money,
    container_updated_at: container.data.updated_at, actor_member_id: callerId, member_role: actor.data.role,
    contributor_id: contributorId, contributor_display_name: contributor.data.display_name,
    contributor_role: contributor.data.role, contributor_is_proxy: contributor.data.is_proxy,
    proxy_managed_by: contributor.data.is_proxy ? contributor.data.proxy_managed_by : null,
    participant_id: participant.data.id, money_enabled: participant.data.money_enabled,
  });
}

function verifyOnBehalfRow({ entry, expected, data, actorMemberId, idempotencyKey, entryId, inserted }) {
  const parsed = onBehalfEntryRowSchema.safeParse(entry);
  const matches = parsed.success
    && entry.id === entryId && entry.workspace_id === expected.workspace_id && entry.container_id === expected.container_id
    && entry.contributor_id === expected.contributor_id && entry.entry_type === 'contribution'
    && entry.original_currency === data.currency && normalizeSelfLedgerAmount(entry.original_amount) === data.amount
    && normalizeSelfLedgerAmount(entry.base_amount) === data.amount && entry.payment_method === data.payment_method
    && entry.note === data.note && entry.cycle_id === null && entry.is_crypto === false && entry.status === 'confirmed'
    && entry.recorded_by === actorMemberId && entry.confirmed_by === actorMemberId && entry.confirmed_at !== null
    && entry.idempotency_key === idempotencyKey;
  if (!matches) {
    if (inserted) throw onBehalfIndeterminate();
    throw new ConflictError('The contribution key belongs to a different or changed entry');
  }
}

/** Records one confirmed contribution for the reviewed member (and the proxy audit record). */
async function createReviewedOnBehalfEntry({
  workspaceId, containerId, entryId, actorMemberId, actorCtx, reviewedOnBehalf, data,
}) {
  const reviewed = reviewedOnBehalfSchema.safeParse(reviewedOnBehalf);
  const request = onBehalfParametersSchema.safeParse(data);
  const idempotencyKey = `agent:${entryId}`;
  if (!reviewed.success || !request.success || !onBehalfKeySchema.safeParse(idempotencyKey).success
      || !onBehalfCallerSchema.safeParse({ workspaceId, containerId, contributorId: reviewed.data?.expected.contributor_id,
        callerId: actorMemberId, userId: reviewed.data?.userId, isAdmin: true }).success) {
    throw new ValidationError('Invalid reviewed contribution');
  }
  const expected = reviewed.data.expected;
  const params = request.data;
  if (expected.workspace_id !== workspaceId || expected.container_id !== containerId || expected.actor_member_id !== actorMemberId
      || params.container_id !== containerId || params.contributor_id !== expected.contributor_id) {
    throw new ForbiddenError('The contribution must use the reviewed workspace, container, member and admin');
  }
  if (params.currency !== expected.base_currency) throw new ValidationError('Only the workspace base currency is supported');
  const verify = { expected, data: params, actorMemberId, idempotencyKey, entryId };

  // A replay returns the real stored entry; a proxy action must exist for a proxy member.
  const existing = await readOnBehalfRow(() => supabaseAdmin.from('ledger_entries').select(ON_BEHALF_COLUMNS)
    .eq('id', entryId).maybeSingle());
  if (existing) {
    verifyOnBehalfRow({ entry: existing, ...verify, inserted: false });
    if (expected.contributor_is_proxy) {
      const action = await readOnBehalfRow(() => supabaseAdmin.from('proxy_actions').select('id')
        .eq('target_id', entryId).eq('proxy_member_id', expected.contributor_id).maybeSingle());
      if (!action) throw onBehalfIndeterminate();
    }
    return { entry: existing, idempotent: true };
  }

  let current;
  try {
    current = await getOnBehalfContext({ workspaceId, containerId, contributorId: expected.contributor_id,
      callerId: actorMemberId, userId: reviewed.data.userId });
  } catch (err) {
    if (['NOT_FOUND', 'FORBIDDEN', 'BUSINESS_RULE_VIOLATION'].includes(err.code)) {
      throw new ConflictError('The reviewed contribution is no longer available');
    }
    throw err;
  }
  if (JSON.stringify(current) !== JSON.stringify(expected)) {
    throw new ConflictError('The member, container or eligibility changed since review');
  }
  // Same "possible duplicate" guard as a keyed HTTP insert: a second, separate recording of the
  // same amount for the same member within the window is refused (a replay returned earlier).
  await assertNoRecentDuplicate({ containerId, contributorId: expected.contributor_id, amount: params.amount });

  let proxyActionId = null;
  if (expected.contributor_is_proxy) {
    const action = await selfLedgerOperation(() => supabaseAdmin.from('proxy_actions').insert({
      workspace_id: workspaceId, proxy_member_id: expected.contributor_id, managed_by_id: actorMemberId,
      action_type: 'ledger_entry', target_id: entryId, action_details: { amount: params.amount, currency: params.currency },
    }).select('id').single(), onBehalfIndeterminate);
    if (action.error !== null || !z.object({ id: z.string().uuid() }).safeParse(action.data).success) throw onBehalfUnavailable();
    proxyActionId = action.data.id;
  }

  const now = new Date().toISOString();
  let response;
  try {
    response = await supabaseAdmin.from('ledger_entries').insert({
      id: entryId, workspace_id: workspaceId, container_id: containerId, cycle_id: null, entry_type: 'contribution',
      contributor_id: expected.contributor_id, original_amount: params.amount, original_currency: params.currency,
      base_amount: params.amount, payment_method: params.payment_method, note: params.note, is_crypto: false,
      idempotency_key: idempotencyKey, status: 'confirmed', recorded_by: actorMemberId, confirmed_at: now,
      confirmed_by: actorMemberId,
    }).select(ON_BEHALF_COLUMNS).single();
  } catch {
    throw onBehalfIndeterminate(); // May have committed: never replayed, no compensation guess.
  }
  if (response.error !== null) {
    if (response.error?.code === '23505') {
      const winner = await readOnBehalfRow(() => supabaseAdmin.from('ledger_entries').select(ON_BEHALF_COLUMNS)
        .eq('id', entryId).maybeSingle());
      if (!winner) throw onBehalfIndeterminate();
      verifyOnBehalfRow({ entry: winner, ...verify, inserted: false });
      return { entry: winner, idempotent: true };
    }
    // A definite failure: remove the proxy action recorded moments ago.
    if (proxyActionId) {
      let cleaned = false;
      try {
        const removal = await supabaseAdmin.from('proxy_actions').delete().eq('id', proxyActionId).eq('target_id', entryId);
        cleaned = !removal.error;
      } catch { cleaned = false; }
      if (!cleaned) throw onBehalfIndeterminate();
    }
    throw onBehalfUnavailable();
  }
  verifyOnBehalfRow({ entry: response.data, ...verify, inserted: true });

  await audit.log({ ...actorCtx, action: AUDIT_ACTIONS.LEDGER_CONFIRMED, targetType: 'ledger_entry', targetId: entryId });
  return { entry: response.data, idempotent: false };
}

async function getProofUrl({ containerId, entryId, fileIndex, isAdmin, callerId }) {
  const { data: entry } = await supabaseAdmin.from('ledger_entries').select('contributor_id, proofs').eq('id', entryId).eq('container_id', containerId).maybeSingle();
  if (!entry) throw new NotFoundError('Entry not found');
  if (!isAdmin && entry.contributor_id !== callerId) throw new ForbiddenError('Access denied');

  const proofs = entry.proofs || [];
  if (fileIndex >= proofs.length) throw new NotFoundError(`No proof file at index ${fileIndex}`);

  return generateDownloadUrl(proofs[fileIndex].url, 900);
}

async function deleteProof({ containerId, entryId, proofIndex, isAdmin, callerId }) {
  if (isNaN(proofIndex) || proofIndex < 0) {
    throw new BusinessRuleError('Invalid proof index');
  }

  const { data: entry, error: fetchErr } = await supabaseAdmin
    .from('ledger_entries')
    .select('contributor_id, proofs, status')
    .eq('id', entryId)
    .eq('container_id', containerId)
    .maybeSingle();

  if (fetchErr) throw new Error(fetchErr.message);
  if (!entry) throw new NotFoundError('Ledger entry not found');
  if (!isAdmin && entry.contributor_id !== callerId) throw new ForbiddenError('Access denied');

  // Only pending/proof_uploaded entries are freely editable by their
  // owner. Previously this only blocked 'confirmed' — a non-admin could
  // still delete proofs on a 'disputed' or 'resolved' entry (the
  // immutability trigger exempts `proofs` from its lock), which is just
  // as settled/evidentiary as 'confirmed' and should get the same
  // protection.
  if (!isAdmin && !PENDING_STATUSES.includes(entry.status)) {
    throw new ForbiddenError('Only pending entry proofs can be removed by their owner; an admin is required once an entry is confirmed, disputed, or resolved');
  }

  const proofs = Array.isArray(entry.proofs) ? entry.proofs : [];
  if (proofIndex >= proofs.length) throw new NotFoundError(`No proof file at index ${proofIndex}`);

  const updatedProofs = proofs.filter((_, i) => i !== proofIndex);

  const { data: updated, error } = await supabaseAdmin
    .from('ledger_entries')
    .update({ proofs: updatedProofs })
    .eq('id', entryId)
    .select()
    .single();

  if (error) throw new Error(error.message);

  return updated;
}

async function exportLedger({ workspaceId, containerId, from, to }) {
  return exportLedgerCSV({ workspaceId, containerId, from, to });
}

module.exports = {
  listEntries,
  getEntry,
  getSelfSubmissionContext,
  getEntryConfirmationContext,
  createEntry,
  updateEntry,
  deleteEntry,
  getLedgerSummary,
  getUploadProofUrl,
  confirmProof,
  confirmEntry,
  addCorrection,
  getCorrectionContext,
  addReviewedCorrection,
  getDeletionContext,
  deleteReviewedEntry,
  getProofDeletionContext,
  deleteReviewedProof,
  getOnBehalfContext,
  createReviewedOnBehalfEntry,
  getProofUrl,
  deleteProof,
  exportLedger,
};
