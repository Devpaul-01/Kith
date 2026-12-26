// tests/unit/services/ledger.service.test.js
//
// Highest business/financial risk service in the app. createEntry's
// guard chain (idempotency -> contributor resolution -> participant
// lookup -> proxy check -> money-enabled check -> cycle validation ->
// duplicate-window check -> insert -> proxy-action insert ->
// notification -> audit log) is tested per Doc 3 Section 3.6's ~15-case
// matrix.

jest.mock('../../../src/config/supabase', () => {
  const { mockSupabase: createMock } = require('../../mocks/supabase.mock');
  const instance = createMock();
  return {
    supabaseAdmin: instance.client,
    supabase: instance.client,
    supabaseAuth: instance.client,
    __mockInstance: instance,
  };
});

jest.mock('../../../src/config/redis', () => require('../../mocks/redis.mock'));
jest.mock('../../../src/utils/logger', () => ({
  info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(),
}));
jest.mock('../../../src/services/notification.service');
jest.mock('../../../src/services/audit.service');
jest.mock('../../../src/services/storage.service');

const ledgerService = require('../../../src/services/ledger.service');
const notification = require('../../../src/services/notification.service');
const audit = require('../../../src/services/audit.service');
const storage = require('../../../src/services/storage.service');
const {
  NotFoundError, BusinessRuleError, ConflictError, ForbiddenError,
} = require('../../../src/utils/errors');
const mockSupabaseInstance = require('../../../src/config/supabase').__mockInstance;

const WORKSPACE_ID = 'ws-1';
const CONTAINER_ID = 'container-1';
const CALLER_ID = 'member-caller';
const ACTOR_CTX = { workspaceId: WORKSPACE_ID, actorUserId: 'user-1', actorMemberId: CALLER_ID };

const openContainer = { status: 'active', deleted_at: null, enable_money: true };
const validParticipant = { id: 'p1', workspace_member_id: CALLER_ID, money_enabled: true, containers: openContainer };
const nonProxyMember = { is_proxy: false };
const proxyMember = { is_proxy: true };

const baseEntryData = {
  entry_type: 'contribution',
  original_amount: 50,
  original_currency: 'USD',
  base_amount: 50,
};

describe('services/ledger.service', () => {
  beforeEach(() => {
    mockSupabaseInstance.reset();
    jest.clearAllMocks();
    notification.send.mockResolvedValue();
    audit.log.mockResolvedValue();
  });

  describe('createEntry', () => {
    it('1. idempotency key match on an existing entry -> returns existing entry, idempotent:true, no new insert', async () => {
      const existingEntry = { id: 'existing-1', status: 'confirmed', original_amount: 50, entry_type: 'contribution' };
      mockSupabaseInstance.mockNextResponse({ data: existingEntry, error: null }); // idempotency lookup

      const result = await ledgerService.createEntry({
        baseCurrency: 'USD',
        workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, data: baseEntryData,
        isAdmin: false, callerId: CALLER_ID, force: false, idempotencyKey: 'idem-key-1',
        actorDisplayName: 'Bob', actorCtx: ACTOR_CTX,
      });

      expect(result).toEqual({ entry: existingEntry, idempotent: true });
      const insertCalls = mockSupabaseInstance.getCalls().filter((c) => c.method === 'insert');
      expect(insertCalls.length).toBe(0);
    });

    it('1b. same key reused for a DIFFERENT payment -> rejected, not silently replayed', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'existing-1', status: 'confirmed', original_amount: 999, entry_type: 'contribution' }, error: null });

      await expect(ledgerService.createEntry({
        baseCurrency: 'USD',
        workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, data: baseEntryData,
        isAdmin: false, callerId: CALLER_ID, force: false, idempotencyKey: 'idem-key-1',
        actorDisplayName: 'Bob', actorCtx: ACTOR_CTX,
      })).rejects.toThrow(/already used for a different payment/);
    });

    it('1c. the stored key is namespaced by workspace and caller (no cross-tenant collision)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });
      await ledgerService.createEntry({
        baseCurrency: 'USD', workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, data: baseEntryData,
        isAdmin: false, callerId: CALLER_ID, force: false, idempotencyKey: 'idem-key-1',
        actorDisplayName: 'Bob', actorCtx: ACTOR_CTX,
      }).catch(() => {});
      const eqCall = mockSupabaseInstance.getCalls().find((c) => c.method === 'eq' && c.args[0] === 'idempotency_key');
      expect(eqCall.args[1]).toBe(`${WORKSPACE_ID}:${CALLER_ID}:idem-key-1`);
    });

    it('contribution without cycle_id in a recurring pool is linked to the open cycle (BUG-008)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: validParticipant, error: null });
      mockSupabaseInstance.mockNextResponse({ data: nonProxyMember, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { id: 'cycle-open' }, error: null }); // open cycle lookup
      mockSupabaseInstance.mockNextRpcResponse({ data: { duplicate: false, entry: { id: 'e', status: 'pending' } }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });

      await ledgerService.createEntry({
        baseCurrency: 'USD', workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, data: baseEntryData,
        isAdmin: false, callerId: CALLER_ID, force: false, idempotencyKey: null,
        actorDisplayName: 'Bob', actorCtx: ACTOR_CTX,
      });

      expect(mockSupabaseInstance.getRpcCalls().find((c) => c.fnName === 'create_ledger_entry_checked').params.p_cycle_id).toBe('cycle-open');
    });

    it('2. idempotency key present but no match -> proceeds to create normally', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: null }); // idempotency lookup: no match
      mockSupabaseInstance.mockNextResponse({ data: validParticipant, error: null }); // participant lookup
      mockSupabaseInstance.mockNextResponse({ data: nonProxyMember, error: null }); // member lookup
      mockSupabaseInstance.mockNextResponse({ data: null, error: null }); // no open cycle (non-recurring pool)
      mockSupabaseInstance.mockNextResponse({ data: null, error: null, count: 1 }); // sole admin -> self entry auto-confirms
      mockSupabaseInstance.mockNextResponse({ data: { id: 'entry-new' }, error: null }); // insert

      const result = await ledgerService.createEntry({
        baseCurrency: 'USD',
        workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID,
        data: { ...baseEntryData, contributor_id: CALLER_ID },
        isAdmin: true, callerId: CALLER_ID, force: false, idempotencyKey: 'idem-key-2',
        actorDisplayName: 'Bob', actorCtx: ACTOR_CTX,
      });

      expect(result.idempotent).toBe(false);
      expect(result.entry.id).toBe('entry-new');
    });

    it('3. IDEMPOTENCY_ENABLED=false override: key accepted but ignored, no idempotency lookup performed', async () => {
      jest.resetModules();
      process.env.IDEMPOTENCY_ENABLED = 'false';

      jest.doMock('../../../src/config/supabase', () => {
        const { mockSupabase: createMock } = require('../../mocks/supabase.mock');
        const instance = createMock();
        return {
          supabaseAdmin: instance.client,
          supabase: instance.client,
          supabaseAuth: instance.client,
          __mockInstance: instance,
        };
      });
      jest.doMock('../../../src/config/redis', () => require('../../mocks/redis.mock'));
      jest.doMock('../../../src/utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
      jest.doMock('../../../src/services/notification.service');
      jest.doMock('../../../src/services/audit.service');
      jest.doMock('../../../src/services/storage.service');

      const freshLedgerService = require('../../../src/services/ledger.service');
      const freshAudit = require('../../../src/services/audit.service');
      freshAudit.log.mockResolvedValue();
      const freshSupabaseInstance = require('../../../src/config/supabase').__mockInstance;

      freshSupabaseInstance.mockNextResponse({ data: validParticipant, error: null }); // participant lookup (no idempotency lookup first)
      freshSupabaseInstance.mockNextResponse({ data: nonProxyMember, error: null }); // member lookup
      // No idempotency key (or disabled): createEntry goes through the
      // create_ledger_entry_checked RPC, which does the duplicate-window
      // check and the insert atomically under an advisory lock. See
      // migrations/004_fix_ledger_entry_duplicate_check_race.sql.
      freshSupabaseInstance.mockNextRpcResponse({ data: { duplicate: false, entry: { id: 'entry-x' } }, error: null });

      await freshLedgerService.createEntry({
        baseCurrency: 'USD',
        workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID,
        data: { ...baseEntryData, contributor_id: CALLER_ID },
        isAdmin: true, callerId: CALLER_ID, force: false, idempotencyKey: 'ignored-key',
        actorDisplayName: 'Bob', actorCtx: ACTOR_CTX,
      });

      const idemLookupCalls = freshSupabaseInstance.getCalls().filter((c) => c.method === 'eq' && c.args[0] === 'idempotency_key');
      expect(idemLookupCalls.length).toBe(0);

      delete process.env.IDEMPOTENCY_ENABLED;
      jest.resetModules();
    });

    it('4a. non-admin omitting contributor_id -> defaults to self (callerId)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: validParticipant, error: null }); // participant lookup
      mockSupabaseInstance.mockNextResponse({ data: nonProxyMember, error: null });
      mockSupabaseInstance.mockNextRpcResponse({ data: { duplicate: false, entry: { id: 'entry-1', contributor_id: CALLER_ID } }, error: null });

      await ledgerService.createEntry({
        baseCurrency: 'USD',
        workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, data: baseEntryData,
        isAdmin: false, callerId: CALLER_ID, force: false, idempotencyKey: null,
        actorDisplayName: 'Bob', actorCtx: ACTOR_CTX,
      });

      const participantEq = mockSupabaseInstance.getCalls().find(
        (c) => c.method === 'eq' && c.args[0] === 'workspace_member_id'
      );
      expect(participantEq.args[1]).toBe(CALLER_ID);
    });

    it('4b. admin omitting contributor_id -> BusinessRuleError', async () => {
      await expect(
        ledgerService.createEntry({
        baseCurrency: 'USD',
          workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, data: baseEntryData,
          isAdmin: true, callerId: CALLER_ID, force: false, idempotencyKey: null,
          actorDisplayName: 'Bob', actorCtx: ACTOR_CTX,
        })
      ).rejects.toBeInstanceOf(BusinessRuleError);
    });

    it('5. contributor_id not a participant -> BusinessRuleError', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: null }); // participant lookup: not found

      await expect(
        ledgerService.createEntry({
        baseCurrency: 'USD',
          workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID,
          data: { ...baseEntryData, contributor_id: 'not-a-participant' },
          isAdmin: true, callerId: CALLER_ID, force: false, idempotencyKey: null,
          actorDisplayName: 'Bob', actorCtx: ACTOR_CTX,
        })
      ).rejects.toBeInstanceOf(BusinessRuleError);
    });

    it('6a. proxy contributor, non-admin caller -> ForbiddenError', async () => {
      mockSupabaseInstance.mockNextResponse({ data: validParticipant, error: null });
      mockSupabaseInstance.mockNextResponse({ data: proxyMember, error: null });

      await expect(
        ledgerService.createEntry({
        baseCurrency: 'USD',
          workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, data: baseEntryData,
          isAdmin: false, callerId: CALLER_ID, force: false, idempotencyKey: null,
          actorDisplayName: 'Bob', actorCtx: ACTOR_CTX,
        })
      ).rejects.toBeInstanceOf(ForbiddenError);
    });

    it('6b. proxy contributor, admin caller -> succeeds and inserts a proxy_actions audit row', async () => {
      mockSupabaseInstance.mockNextResponse({ data: validParticipant, error: null });
      mockSupabaseInstance.mockNextResponse({ data: proxyMember, error: null });
      mockSupabaseInstance.mockNextRpcResponse({ data: { duplicate: false, entry: { id: 'entry-proxy' } }, error: null }); // check+insert entry
      mockSupabaseInstance.mockNextResponse({ data: null, error: null }); // proxy_actions insert

      await ledgerService.createEntry({
        baseCurrency: 'USD',
        workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID,
        data: { ...baseEntryData, contributor_id: CALLER_ID },
        isAdmin: true, callerId: 'admin-1', force: false, idempotencyKey: null,
        actorDisplayName: 'Admin', actorCtx: ACTOR_CTX,
      });

      const proxyInsert = mockSupabaseInstance.getCalls().find(
        (c) => c.method === 'from' && c.args[0] === 'proxy_actions'
      );
      expect(proxyInsert).toBeDefined();
    });

    it('7. money_enabled:false on the participant -> BusinessRuleError with a specific message', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { ...validParticipant, money_enabled: false }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: nonProxyMember, error: null });

      await expect(
        ledgerService.createEntry({
        baseCurrency: 'USD',
          workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, data: baseEntryData,
          isAdmin: false, callerId: CALLER_ID, force: false, idempotencyKey: null,
          actorDisplayName: 'Bob', actorCtx: ACTOR_CTX,
        })
      ).rejects.toThrow('Money tracking is not enabled for this participant');
    });

    it('8. cycle_id not belonging to this container -> BusinessRuleError', async () => {
      mockSupabaseInstance.mockNextResponse({ data: validParticipant, error: null });
      mockSupabaseInstance.mockNextResponse({ data: nonProxyMember, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null }); // cycle lookup: not found

      await expect(
        ledgerService.createEntry({
        baseCurrency: 'USD',
          workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID,
          data: { ...baseEntryData, cycle_id: 'foreign-cycle' },
          isAdmin: false, callerId: CALLER_ID, force: false, idempotencyKey: null,
          actorDisplayName: 'Bob', actorCtx: ACTOR_CTX,
        })
      ).rejects.toBeInstanceOf(BusinessRuleError);
    });

    it('9a. duplicate-window hit, no force/idempotency -> ConflictError with existing_entry_id', async () => {
      mockSupabaseInstance.mockNextResponse({ data: validParticipant, error: null });
      mockSupabaseInstance.mockNextResponse({ data: nonProxyMember, error: null });
      // The duplicate-window check and the insert happen atomically inside
      // create_ledger_entry_checked (under a pg_advisory_xact_lock keyed on
      // container_id+contributor_id), so a hit is reported as a single RPC
      // result rather than a separate SELECT response. See
      // migrations/004_fix_ledger_entry_duplicate_check_race.sql.
      mockSupabaseInstance.mockNextRpcResponse({ data: { duplicate: true, existing_entry_id: 'dup-entry-1' }, error: null });

      let caught;
      try {
        await ledgerService.createEntry({
        baseCurrency: 'USD',
          workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, data: baseEntryData,
          isAdmin: false, callerId: CALLER_ID, force: false, idempotencyKey: null,
          actorDisplayName: 'Bob', actorCtx: ACTOR_CTX,
        });
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(ConflictError);
      expect(caught.details).toEqual({ existing_entry_id: 'dup-entry-1' });
    });

    it('9b. force=true bypasses the duplicate-window check', async () => {
      mockSupabaseInstance.mockNextResponse({ data: validParticipant, error: null });
      mockSupabaseInstance.mockNextResponse({ data: nonProxyMember, error: null });
      mockSupabaseInstance.mockNextRpcResponse({ data: { duplicate: false, entry: { id: 'entry-forced' } }, error: null });

      await ledgerService.createEntry({
        baseCurrency: 'USD',
        workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, data: baseEntryData,
        isAdmin: false, callerId: CALLER_ID, force: true, idempotencyKey: null,
        actorDisplayName: 'Bob', actorCtx: ACTOR_CTX,
      });

      // force=true is passed through as p_force: true, so
      // create_ledger_entry_checked skips its internal duplicate check
      // entirely — assert the RPC was called with the force flag set,
      // rather than asserting the absence of a separate .gte() call
      // (there no longer is one on this path).
      const rpcCall = mockSupabaseInstance.getRpcCalls().find((c) => c.fnName === 'create_ledger_entry_checked');
      expect(rpcCall.params.p_force).toBe(true);
    });

    it('10a. admin-created entry -> status confirmed immediately, no admin notification sent', async () => {
      mockSupabaseInstance.mockNextResponse({ data: validParticipant, error: null });
      mockSupabaseInstance.mockNextResponse({ data: nonProxyMember, error: null });
      mockSupabaseInstance.mockNextRpcResponse({ data: { duplicate: false, entry: { id: 'entry-admin', status: 'confirmed' } }, error: null });

      await ledgerService.createEntry({
        baseCurrency: 'USD',
        workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID,
        data: { ...baseEntryData, contributor_id: CALLER_ID },
        isAdmin: true, callerId: 'admin-1', force: false, idempotencyKey: null,
        actorDisplayName: 'Admin', actorCtx: ACTOR_CTX,
      });

      const rpcCall = mockSupabaseInstance.getRpcCalls().find((c) => c.fnName === 'create_ledger_entry_checked');
      expect(rpcCall.params.p_status).toBe('confirmed');
      expect(notification.send).not.toHaveBeenCalled();
    });

    it('10c. admin recording their OWN payment while another admin exists -> pending, other admins notified', async () => {
      mockSupabaseInstance.mockNextResponse({ data: validParticipant, error: null });
      mockSupabaseInstance.mockNextResponse({ data: nonProxyMember, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null }); // no open cycle (non-recurring pool)
      mockSupabaseInstance.mockNextResponse({ data: null, error: null, count: 2 }); // two active admins
      mockSupabaseInstance.mockNextRpcResponse({ data: { duplicate: false, entry: { id: 'entry-self', status: 'pending' } }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'admin-2' }], error: null }); // admins to notify

      await ledgerService.createEntry({
        baseCurrency: 'USD',
        workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID,
        data: { ...baseEntryData, contributor_id: 'admin-1' },
        isAdmin: true, callerId: 'admin-1', force: false, idempotencyKey: null,
        actorDisplayName: 'Admin', actorCtx: ACTOR_CTX,
      });

      const rpcCall = mockSupabaseInstance.getRpcCalls().find((c) => c.fnName === 'create_ledger_entry_checked');
      expect(rpcCall.params.p_status).toBe('pending');
      expect(rpcCall.params.p_confirmed_by).toBeNull();
    });

    it('10b. non-admin-created entry -> status pending, admins notified', async () => {
      mockSupabaseInstance.mockNextResponse({ data: validParticipant, error: null });
      mockSupabaseInstance.mockNextResponse({ data: nonProxyMember, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null }); // no open cycle (non-recurring pool)
      mockSupabaseInstance.mockNextRpcResponse({ data: { duplicate: false, entry: { id: 'entry-pending', status: 'pending' } }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'admin-1' }], error: null }); // admins lookup

      await ledgerService.createEntry({
        baseCurrency: 'USD',
        workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, data: baseEntryData,
        isAdmin: false, callerId: CALLER_ID, force: false, idempotencyKey: null,
        actorDisplayName: 'Bob', actorCtx: ACTOR_CTX,
      });

      // Points at the container: an entry id cannot be turned into a page URL on its own
      expect(notification.send).toHaveBeenCalledWith(expect.objectContaining({
        type: 'contribution_submitted',
        recipientIds: ['admin-1'],
        referenceType: 'container', referenceId: CONTAINER_ID,
      }));
    });

    it('11a. resulting status confirmed -> audit action is LEDGER_CONFIRMED', async () => {
      mockSupabaseInstance.mockNextResponse({ data: validParticipant, error: null });
      mockSupabaseInstance.mockNextResponse({ data: nonProxyMember, error: null });
      mockSupabaseInstance.mockNextRpcResponse({ data: { duplicate: false, entry: { id: 'entry-1', status: 'confirmed' } }, error: null });

      await ledgerService.createEntry({
        baseCurrency: 'USD',
        workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID,
        data: { ...baseEntryData, contributor_id: CALLER_ID },
        isAdmin: true, callerId: 'admin-1', force: false, idempotencyKey: null,
        actorDisplayName: 'Admin', actorCtx: ACTOR_CTX,
      });

      expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'ledger.confirmed' }));
    });

    it('11b. resulting status pending -> audit action is LEDGER_SUBMITTED', async () => {
      mockSupabaseInstance.mockNextResponse({ data: validParticipant, error: null });
      mockSupabaseInstance.mockNextResponse({ data: nonProxyMember, error: null });
      mockSupabaseInstance.mockNextRpcResponse({ data: { duplicate: false, entry: { id: 'entry-2', status: 'pending' } }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null }); // admins lookup (empty, no notif needed but still queried)

      await ledgerService.createEntry({
        baseCurrency: 'USD',
        workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, data: baseEntryData,
        isAdmin: false, callerId: CALLER_ID, force: false, idempotencyKey: null,
        actorDisplayName: 'Bob', actorCtx: ACTOR_CTX,
      });

      expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'ledger.submitted' }));
    });

    it('idempotency-lookup DB error is fail-loud (throws), not silently ignored', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: { message: 'connection lost' } });

      await expect(
        ledgerService.createEntry({
        baseCurrency: 'USD',
          workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, data: baseEntryData,
          isAdmin: false, callerId: CALLER_ID, force: false, idempotencyKey: 'key-err',
          actorDisplayName: 'Bob', actorCtx: ACTOR_CTX,
        })
      ).rejects.toThrow('connection lost');
    });
  });

  describe('createEntry — container must be open for money (EP-11)', () => {
    const create = () => ledgerService.createEntry({
      baseCurrency: 'USD', workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, data: { ...baseEntryData },
      isAdmin: true, callerId: CALLER_ID, force: false, actorDisplayName: 'Admin', actorCtx: ACTOR_CTX,
    });
    const withData = { ...baseEntryData, contributor_id: CALLER_ID };

    it.each([
      ['completed',  { status: 'completed', deleted_at: null, enable_money: true },  /completed/],
      ['archived',   { status: 'archived',  deleted_at: null, enable_money: true },  /archived/],
      ['cancelled',  { status: 'cancelled', deleted_at: null, enable_money: true },  /cancelled/],
      ['deleted',    { status: 'active',    deleted_at: '2026-01-01', enable_money: true }, /deleted/],
    ])('rejects new money on a %s container with a 409 and inserts nothing', async (_n, container, message) => {
      mockSupabaseInstance.mockNextResponse({ data: { ...validParticipant, containers: container }, error: null });

      await expect(ledgerService.createEntry({
        baseCurrency: 'USD', workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, data: withData,
        isAdmin: true, callerId: CALLER_ID, force: false, actorDisplayName: 'Admin', actorCtx: ACTOR_CTX,
      })).rejects.toMatchObject({ statusCode: 409, message: expect.stringMatching(message) });

      expect(mockSupabaseInstance.getCalls().some((c) => c.method === 'rpc' || c.method === 'insert')).toBe(false);
    });

    it('rejects new money when money tracking is switched off for the container', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { ...validParticipant, containers: { status: 'active', deleted_at: null, enable_money: false } }, error: null });

      await expect(ledgerService.createEntry({
        baseCurrency: 'USD', workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, data: withData,
        isAdmin: true, callerId: CALLER_ID, force: false, actorDisplayName: 'Admin', actorCtx: ACTOR_CTX,
      })).rejects.toBeInstanceOf(BusinessRuleError);
    });

    it('maps the database guard (container closed between check and insert) to a 409, on the RPC path', async () => {
      mockSupabaseInstance.mockNextResponse({ data: validParticipant, error: null });
      mockSupabaseInstance.mockNextResponse({ data: nonProxyMember, error: null });
      mockSupabaseInstance.mockNextRpcResponse({ data: null, error: { code: 'P0001', message: 'Failed to create ledger entry: Container c1 is not open for new money entries' } });

      await expect(ledgerService.createEntry({
        baseCurrency: 'USD', workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, data: withData,
        isAdmin: true, callerId: CALLER_ID, force: false, actorDisplayName: 'Admin', actorCtx: ACTOR_CTX,
      })).rejects.toBeInstanceOf(ConflictError);
    });
  });

  describe('updateEntry', () => {
    it('only pending entries can be edited', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'e1', status: 'confirmed', contributor_id: CALLER_ID }, error: null });

      await expect(
        ledgerService.updateEntry({ containerId: CONTAINER_ID, entryId: 'e1', data: { note: 'x' }, isAdmin: false, callerId: CALLER_ID })
      ).rejects.toBeInstanceOf(BusinessRuleError);
    });

    it('non-owner non-admin cannot edit -> ForbiddenError', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'e1', status: 'pending', contributor_id: 'someone-else' }, error: null });

      await expect(
        ledgerService.updateEntry({ containerId: CONTAINER_ID, entryId: 'e1', data: { note: 'x' }, isAdmin: false, callerId: CALLER_ID })
      ).rejects.toBeInstanceOf(ForbiddenError);
    });

    it('non-admin attempting to change contributor_id -> ForbiddenError', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'e1', status: 'pending', contributor_id: CALLER_ID }, error: null });

      await expect(
        ledgerService.updateEntry({ containerId: CONTAINER_ID, entryId: 'e1', data: { contributor_id: 'x' }, isAdmin: false, callerId: CALLER_ID })
      ).rejects.toBeInstanceOf(ForbiddenError);
    });

    it('entry not found -> NotFoundError', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await expect(
        ledgerService.updateEntry({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, entryId: 'missing', data: {}, isAdmin: true, callerId: CALLER_ID })
      ).rejects.toBeInstanceOf(NotFoundError);
    });

    it('REGRESSION: admin reassigning contributor_id to a non-participant -> BusinessRuleError, not silently accepted', async () => {
      // Previously updateEntry only validated contributor_id as a
      // well-formed UUID (via Zod) — this reassignment ran NO
      // participant/money_enabled/proxy check at all, unlike createEntry.
      mockSupabaseInstance.mockNextResponse({ data: { id: 'e1', status: 'pending', contributor_id: CALLER_ID }, error: null }); // entry fetch
      mockSupabaseInstance.mockNextResponse({ data: null, error: null }); // container_participants lookup: not a participant

      await expect(
        ledgerService.updateEntry({
          workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, entryId: 'e1',
          data: { contributor_id: 'not-a-participant' }, isAdmin: true, callerId: 'admin-1',
        })
      ).rejects.toBeInstanceOf(BusinessRuleError);
    });

    it('REGRESSION: admin reassigning contributor_id to a participant with money_enabled: false -> BusinessRuleError', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'e1', status: 'pending', contributor_id: CALLER_ID }, error: null }); // entry fetch
      mockSupabaseInstance.mockNextResponse({ data: { id: 'p2', workspace_member_id: 'member-2', money_enabled: false }, error: null }); // participant lookup
      mockSupabaseInstance.mockNextResponse({ data: nonProxyMember, error: null }); // member lookup

      await expect(
        ledgerService.updateEntry({
          workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, entryId: 'e1',
          data: { contributor_id: 'member-2' }, isAdmin: true, callerId: 'admin-1',
        })
      ).rejects.toBeInstanceOf(BusinessRuleError);
    });

    it('admin reassigning contributor_id to a different, valid money-enabled participant -> succeeds', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'e1', status: 'pending', contributor_id: CALLER_ID }, error: null }); // entry fetch (original contributor: CALLER_ID)
      mockSupabaseInstance.mockNextResponse({ data: validParticipant, error: null }); // participant lookup for the NEW contributor
      mockSupabaseInstance.mockNextResponse({ data: nonProxyMember, error: null }); // member lookup
      mockSupabaseInstance.mockNextResponse({ data: { id: 'e1', contributor_id: 'member-2' }, error: null }); // update

      await expect(
        ledgerService.updateEntry({
          workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, entryId: 'e1',
          data: { contributor_id: 'member-2' }, isAdmin: true, callerId: 'admin-1',
        })
      ).resolves.toEqual({ id: 'e1', contributor_id: 'member-2' });
    });

    it('reassigning contributor_id to the SAME contributor does not re-run the participant validation query', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'e1', status: 'pending', contributor_id: CALLER_ID }, error: null }); // entry fetch
      mockSupabaseInstance.mockNextResponse({ data: { id: 'e1', note: 'x' }, error: null }); // update (no participant lookup in between)

      await expect(
        ledgerService.updateEntry({
          workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, entryId: 'e1',
          data: { contributor_id: CALLER_ID, note: 'x' }, isAdmin: true, callerId: 'admin-1',
        })
      ).resolves.toEqual({ id: 'e1', note: 'x' });
    });
  });

  describe('deleteEntry', () => {
    it('only pending/proof_uploaded entries can be deleted', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'e1', status: 'confirmed', contributor_id: CALLER_ID }, error: null });

      await expect(
        ledgerService.deleteEntry({ containerId: CONTAINER_ID, entryId: 'e1', isAdmin: false, callerId: CALLER_ID, actorCtx: ACTOR_CTX })
      ).rejects.toBeInstanceOf(BusinessRuleError);
    });

    it('non-owner non-admin cannot delete -> ForbiddenError', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'e1', status: 'pending', contributor_id: 'someone-else' }, error: null });

      await expect(
        ledgerService.deleteEntry({ containerId: CONTAINER_ID, entryId: 'e1', isAdmin: false, callerId: CALLER_ID, actorCtx: ACTOR_CTX })
      ).rejects.toBeInstanceOf(ForbiddenError);
    });

    it('success: deletes and writes an audit log entry', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'e1', status: 'pending', contributor_id: CALLER_ID }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null }); // delete

      await ledgerService.deleteEntry({ containerId: CONTAINER_ID, entryId: 'e1', isAdmin: false, callerId: CALLER_ID, actorCtx: ACTOR_CTX });

      expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ action: 'ledger.deleted' }));
    });
  });

  describe('getLedgerSummary', () => {
    it('correctly sums confirmed/pending/disputed counts and totals', async () => {
      mockSupabaseInstance.mockNextResponse({
        data: [
          { status: 'confirmed', base_amount: 100 },
          { status: 'confirmed', base_amount: 50 },
          { status: 'pending', base_amount: 25 },
          { status: 'proof_uploaded', base_amount: 10 },
          { status: 'disputed', base_amount: 5 },
        ],
        error: null,
      });

      const result = await ledgerService.getLedgerSummary({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, isAdmin: true, callerId: CALLER_ID });

      expect(result).toEqual({
        confirmed_count: 2,
        spent_base_total: 0,
        confirmed_base_total: 150,
        pending_count: 2,
        pending_base_total: 35,
        disputed_count: 1,
        disputed_base_total: 5,
        total_count: 5,
        total_base_amount: 190,
      });
    });

    it('handles zero entries without error (all-zero shape)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });

      const result = await ledgerService.getLedgerSummary({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, isAdmin: true, callerId: CALLER_ID });

      expect(result.total_count).toBe(0);
      expect(result.total_base_amount).toBe(0);
    });

    it('REGRESSION (float drift): totals are exact 2dp values', async () => {
      mockSupabaseInstance.mockNextResponse({
        data: [
          { status: 'confirmed', base_amount: 0.1 },
          { status: 'confirmed', base_amount: 0.2 },
          { status: 'pending', base_amount: 0.7 },
          { status: 'proof_uploaded', base_amount: 0.1 },
          { status: 'disputed', base_amount: 1500.1 },
          { status: 'disputed', base_amount: 2300.2 },
        ],
        error: null,
      });

      const result = await ledgerService.getLedgerSummary({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, isAdmin: true, callerId: CALLER_ID });

      expect(result.confirmed_base_total).toBe(0.3);
      expect(result.pending_base_total).toBe(0.8);
      expect(result.disputed_base_total).toBe(3800.3);
      expect(result.total_base_amount).toBe(3801.4);
    });

    it('REGRESSION: a resolved (disputed-then-resolved) entry counts toward confirmed_count/confirmed_base_total, not just status === confirmed', async () => {
      // A dispute that is raised and then resolved moves the entry to a
      // third terminal status, 'resolved' — distinct from 'confirmed'.
      // It is still money the contributor has credit for and must be
      // included in the confirmed bucket, or it silently disappears from
      // every "money received" total in the app.
      mockSupabaseInstance.mockNextResponse({
        data: [
          { status: 'confirmed', base_amount: 100 },
          { status: 'resolved',  base_amount: 40 },
          { status: 'disputed',  base_amount: 5 },
        ],
        error: null,
      });

      const result = await ledgerService.getLedgerSummary({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, isAdmin: true, callerId: CALLER_ID });

      expect(result.confirmed_count).toBe(2);
      expect(result.confirmed_base_total).toBe(140);
      // 'resolved' is a paid status, not a disputed one, even though it
      // originated from a dispute — only the still-open dispute counts here.
      expect(result.disputed_count).toBe(1);
      expect(result.disputed_base_total).toBe(5);
    });
  });

  describe('addCorrection', () => {
    const args = (corrected) => ({
      baseCurrency: 'USD',
      workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, entryId: 'e1',
      data: { corrected_amount: corrected, note: 'wrong amount entered' },
      actorMemberId: 'admin-1', actorCtx: ACTOR_CTX,
    });
    const source = (over = {}) => ({ id: 'e1', status: 'confirmed', entry_type: 'contribution', base_amount: 100, original_currency: 'USD', contributor_id: CALLER_ID, cycle_id: null, ...over });
    const inserts = () => mockSupabaseInstance.getCalls().filter((c) => c.method === 'insert').map((c) => c.args[0]);

    it('rejects correcting a non-confirmed entry', async () => {
      mockSupabaseInstance.mockNextResponse({ data: source({ status: 'pending' }), error: null });
      await expect(ledgerService.addCorrection(args(10))).rejects.toBeInstanceOf(BusinessRuleError);
    });

    it('rejects correcting a correction', async () => {
      mockSupabaseInstance.mockNextResponse({ data: source({ entry_type: 'correction' }), error: null });
      await expect(ledgerService.addCorrection(args(10))).rejects.toBeInstanceOf(BusinessRuleError);
    });

    it('rejects when the participant no longer has money_enabled', async () => {
      mockSupabaseInstance.mockNextResponse({ data: source(), error: null });
      mockSupabaseInstance.mockNextResponse({ data: { money_enabled: false }, error: null });
      await expect(ledgerService.addCorrection(args(10))).rejects.toBeInstanceOf(BusinessRuleError);
    });

    it('lowering a payment inserts a NEGATIVE correction (100 -> 70 = -30)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: source(), error: null });
      mockSupabaseInstance.mockNextResponse({ data: { money_enabled: true }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null }); // no earlier corrections
      mockSupabaseInstance.mockNextResponse({ data: { id: 'correction-1' }, error: null });

      const result = await ledgerService.addCorrection(args(70));

      expect(result.id).toBe('correction-1');
      const row = inserts()[0];
      expect(row.entry_type).toBe('correction');
      expect(row.base_amount).toBe(-30);
      expect(row.original_amount).toBe(-30);
      expect(row.corrects_entry_id).toBe('e1');
      expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({
        metadata: expect.objectContaining({ correction_entry_id: 'correction-1', previous_amount: 100, corrected_amount: 70 }),
      }));
      // ACT-06: the entry also records which pool and member it was about.
      const meta = audit.log.mock.calls.find(([a]) => a.action === 'ledger.corrected')[0].metadata;
      expect(meta).toHaveProperty('container_name');
      expect(meta).toHaveProperty('contributor_name');
    });

    it('takes earlier corrections into account (100, -30 already applied, should be 120 => +50)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: source(), error: null });
      mockSupabaseInstance.mockNextResponse({ data: { money_enabled: true }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [{ base_amount: -30 }], error: null });
      mockSupabaseInstance.mockNextResponse({ data: { id: 'c2' }, error: null });

      await ledgerService.addCorrection(args(120));
      expect(inserts()[0].base_amount).toBe(50);
    });

    it('correcting to 0 cancels the payment entirely', async () => {
      mockSupabaseInstance.mockNextResponse({ data: source(), error: null });
      mockSupabaseInstance.mockNextResponse({ data: { money_enabled: true }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });
      mockSupabaseInstance.mockNextResponse({ data: { id: 'c3' }, error: null });

      await ledgerService.addCorrection(args(0));
      expect(inserts()[0].base_amount).toBe(-100);
    });

    it('rejects a no-op correction (same amount)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: source(), error: null });
      mockSupabaseInstance.mockNextResponse({ data: { money_enabled: true }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });
      await expect(ledgerService.addCorrection(args(100))).rejects.toThrow(/already counts for 100/);
      expect(inserts()).toHaveLength(0);
    });

    it('correcting an expense is recorded as a signed expense so spend totals stay right', async () => {
      mockSupabaseInstance.mockNextResponse({ data: source({ entry_type: 'expense', base_amount: 40 }), error: null });
      mockSupabaseInstance.mockNextResponse({ data: { money_enabled: true }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: [], error: null });
      mockSupabaseInstance.mockNextResponse({ data: { id: 'c4' }, error: null });

      await ledgerService.addCorrection(args(25));
      const row = inserts()[0];
      expect(row.entry_type).toBe('expense');
      expect(row.base_amount).toBe(-15);
    });

    it('rejects a correction in another currency than the workspace currency', async () => {
      await expect(
        ledgerService.addCorrection({ ...args(10), data: { corrected_amount: 10, original_currency: 'EUR', note: 'wrong amount entered' } })
      ).rejects.toThrow(/records all amounts in USD/);
    });
  });

  describe('deleteProof', () => {
    it('rejects a negative proofIndex', async () => {
      await expect(
        ledgerService.deleteProof({ containerId: CONTAINER_ID, entryId: 'e1', proofIndex: -1, isAdmin: true, callerId: CALLER_ID })
      ).rejects.toBeInstanceOf(BusinessRuleError);
    });

    it('non-admin cannot remove a proof from a confirmed entry', async () => {
      mockSupabaseInstance.mockNextResponse({
        data: { contributor_id: CALLER_ID, proofs: [{ url: 'x' }], status: 'confirmed' },
        error: null,
      });

      await expect(
        ledgerService.deleteProof({ containerId: CONTAINER_ID, entryId: 'e1', proofIndex: 0, isAdmin: false, callerId: CALLER_ID })
      ).rejects.toBeInstanceOf(ForbiddenError);
    });

    it('out-of-range proofIndex -> NotFoundError', async () => {
      mockSupabaseInstance.mockNextResponse({
        data: { contributor_id: CALLER_ID, proofs: [{ url: 'x' }], status: 'pending' },
        error: null,
      });

      await expect(
        ledgerService.deleteProof({ containerId: CONTAINER_ID, entryId: 'e1', proofIndex: 5, isAdmin: false, callerId: CALLER_ID })
      ).rejects.toBeInstanceOf(NotFoundError);
    });
  });

  describe('confirmProof', () => {
    it('propagates a magic-byte mismatch from storage.verifyUploadedFile without advancing status', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'e1', contributor_id: CALLER_ID, status: 'pending', proofs: [] }, error: null });
      storage.verifyUploadedFile.mockRejectedValueOnce(new BusinessRuleError('type mismatch'));

      await expect(
        ledgerService.confirmProof({
          workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, entryId: 'e1',
          isAdmin: false, callerId: CALLER_ID,
          filePayload: { file_path: 'p', mime_type: 'image/png', name: 'a.png', size: 10 },
          actorDisplayName: 'Bob',
        })
      ).rejects.toBeInstanceOf(BusinessRuleError);

      const updateCalls = mockSupabaseInstance.getCalls().filter((c) => c.method === 'update');
      expect(updateCalls.length).toBe(0);
    });

    it('successful confirm on pending -> proof_uploaded status', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'e1', contributor_id: CALLER_ID, status: 'pending', proofs: [], original_amount: 75, original_currency: 'USD' }, error: null });
      storage.verifyUploadedFile.mockResolvedValueOnce(true);
      mockSupabaseInstance.mockNextResponse({ data: { id: 'e1', status: 'proof_uploaded' }, error: null }); // update
      mockSupabaseInstance.mockNextResponse({ data: [{ id: 'admin-1' }], error: null }); // admins
      mockSupabaseInstance.mockNextResponse({ data: { name: 'Family Rent' }, error: null }); // container name

      const result = await ledgerService.confirmProof({
        workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, entryId: 'e1',
        isAdmin: false, callerId: CALLER_ID,
        filePayload: { file_path: 'p', mime_type: 'image/png', name: 'a.png', size: 10 },
        actorDisplayName: 'Bob',
      });

      expect(result.status).toBe('proof_uploaded');
      // F-05: a proof is its own event - never a second, malformed contribution_submitted.
      expect(notification.send).toHaveBeenCalledTimes(1);
      expect(notification.send).toHaveBeenCalledWith(expect.objectContaining({
        type: 'proof_uploaded',
        recipientIds: ['admin-1'],
        referenceType: 'container',
        referenceId: CONTAINER_ID,
        dedupKey: 'proof_uploaded:e1',
        variables: { actor: 'Bob', amount: '75 USD', container: 'Family Rent' },
      }));
      expect(notification.send).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'contribution_submitted' }));
    });
  });

  describe('confirmEntry', () => {
    it('notifies the contributor, pointing at the container', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'e1', status: 'pending', contributor_id: 'm1', original_amount: 50, original_currency: 'USD' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { id: 'e1', status: 'confirmed' }, error: null });

      await ledgerService.confirmEntry({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, entryId: 'e1', actorMemberId: 'admin-1', actorCtx: ACTOR_CTX });

      expect(notification.send).toHaveBeenCalledWith(expect.objectContaining({ type: 'contribution_confirmed', recipientIds: ['m1'], referenceType: 'container', referenceId: CONTAINER_ID }));
    });

    it('refuses to confirm a payment into a soft-deleted container (EP-12b)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'e1', status: 'pending', contributor_id: 'm1', containers: { deleted_at: '2026-01-01' } }, error: null });

      await expect(
        ledgerService.confirmEntry({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, entryId: 'e1', actorMemberId: 'admin-1', actorCtx: ACTOR_CTX })
      ).rejects.toBeInstanceOf(ConflictError);

      expect(mockSupabaseInstance.getCalls().some((c) => c.method === 'update')).toBe(false);
      expect(notification.send).not.toHaveBeenCalled();
    });

    it('still lets an admin settle a payment that was submitted before the container completed', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'e1', status: 'pending', contributor_id: 'm1', original_amount: 5, original_currency: 'USD', containers: { deleted_at: null } }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { id: 'e1', status: 'confirmed' }, error: null });

      const result = await ledgerService.confirmEntry({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, entryId: 'e1', actorMemberId: 'admin-1', actorCtx: ACTOR_CTX });
      expect(result.status).toBe('confirmed');
    });

    it('an admin cannot confirm their own payment when another admin exists', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'e1', status: 'pending', contributor_id: 'admin-1' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null, count: 2 });

      await expect(
        ledgerService.confirmEntry({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, entryId: 'e1', actorMemberId: 'admin-1', actorCtx: ACTOR_CTX })
      ).rejects.toBeInstanceOf(ForbiddenError);
    });

    it('a sole admin can confirm their own payment', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'e1', status: 'pending', contributor_id: 'admin-1', original_amount: 5, original_currency: 'USD' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null, count: 1 });
      mockSupabaseInstance.mockNextResponse({ data: { id: 'e1', status: 'confirmed' }, error: null });

      const result = await ledgerService.confirmEntry({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, entryId: 'e1', actorMemberId: 'admin-1', actorCtx: ACTOR_CTX });
      expect(result.status).toBe('confirmed');
    });

    it('losing a confirm race (row no longer in the status we read) -> ConflictError, no notification', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'e1', status: 'pending', contributor_id: 'm1' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null }); // conditional update matched nothing

      await expect(
        ledgerService.confirmEntry({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, entryId: 'e1', actorMemberId: 'admin-1', actorCtx: ACTOR_CTX })
      ).rejects.toBeInstanceOf(ConflictError);
      expect(notification.send).not.toHaveBeenCalled();
      const upd = mockSupabaseInstance.getCalls().find((c) => c.method === 'eq' && c.args[0] === 'status');
      expect(upd.args[1]).toBe('pending');
    });

    it('only pending/proof_uploaded entries can be confirmed', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'e1', status: 'disputed' }, error: null });

      await expect(
        ledgerService.confirmEntry({ workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, entryId: 'e1', actorMemberId: 'admin-1', actorCtx: ACTOR_CTX })
      ).rejects.toBeInstanceOf(BusinessRuleError);
    });
  });

  describe('rejectEntry', () => {
    const base = { workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID, entryId: 'e1', reason: 'No transfer received', actorMemberId: 'admin-1', actorCtx: ACTOR_CTX };

    it('marks a pending entry reversed (kept for history), audits and notifies the member', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'e1', status: 'pending', contributor_id: 'm1', original_amount: 50, original_currency: 'USD' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: { id: 'e1', status: 'reversed' }, error: null });

      const result = await ledgerService.rejectEntry(base);

      expect(result.status).toBe('reversed');
      expect(notification.send).toHaveBeenCalledWith(expect.objectContaining({ type: 'contribution_rejected', recipientIds: ['m1'] }));
      expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({
        action: 'ledger.rejected',
        metadata: expect.objectContaining({ reason: 'No transfer received', amount: '50 USD' }),
      }));
    });

    it('cannot reject a confirmed entry (use a correction or dispute)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'e1', status: 'confirmed' }, error: null });
      await expect(ledgerService.rejectEntry(base)).rejects.toBeInstanceOf(BusinessRuleError);
    });

    it('losing a race -> ConflictError', async () => {
      mockSupabaseInstance.mockNextResponse({ data: { id: 'e1', status: 'pending', contributor_id: 'm1' }, error: null });
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });
      await expect(ledgerService.rejectEntry(base)).rejects.toBeInstanceOf(ConflictError);
    });
  });

  // ── listEntries ────────────────────────────────────────────────────
  //
  // Previously untested despite being the primary read path every ledger
  // UI screen hits. Covers the admin/non-admin visibility split (the
  // single most important access-control branch in this function), the
  // joined-name reshaping, query filters, and the fail-loud error path.
  describe('listEntries', () => {
    it('non-admin caller is scoped to their own contributor_id regardless of query filters', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [], error: null, count: 0 });

      await ledgerService.listEntries({
        workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID,
        isAdmin: false, callerId: CALLER_ID,
        query: { contributor_id: 'someone-else' }, // a non-admin trying to view another member's entries
        page: 1, perPage: 20, offset: 0,
      });

      const eqCalls = mockSupabaseInstance.builder.eq.mock.calls;
      expect(eqCalls).toContainEqual(['contributor_id', CALLER_ID]);
      expect(eqCalls).not.toContainEqual(['contributor_id', 'someone-else']);
    });

    it('admin caller may filter by an explicit contributor_id', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [], error: null, count: 0 });

      await ledgerService.listEntries({
        workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID,
        isAdmin: true, callerId: CALLER_ID,
        query: { contributor_id: 'target-member' },
        page: 1, perPage: 20, offset: 0,
      });

      expect(mockSupabaseInstance.builder.eq.mock.calls).toContainEqual(['contributor_id', 'target-member']);
    });

    it('admin caller with no contributor_id filter sees the whole container (no contributor_id eq applied)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [], error: null, count: 0 });

      await ledgerService.listEntries({
        workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID,
        isAdmin: true, callerId: CALLER_ID,
        query: {}, page: 1, perPage: 20, offset: 0,
      });

      const contributorEqCalls = mockSupabaseInstance.builder.eq.mock.calls.filter((c) => c[0] === 'contributor_id');
      expect(contributorEqCalls).toHaveLength(0);
    });

    it('applies status and date-range filters when present in query', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [], error: null, count: 0 });

      await ledgerService.listEntries({
        workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID,
        isAdmin: true, callerId: CALLER_ID,
        query: { status: 'confirmed', from: '2026-01-01', to: '2026-02-01' },
        page: 1, perPage: 20, offset: 0,
      });

      expect(mockSupabaseInstance.builder.eq.mock.calls).toContainEqual(['status', 'confirmed']);
      expect(mockSupabaseInstance.builder.gte.mock.calls).toContainEqual(['recorded_at', '2026-01-01']);
      expect(mockSupabaseInstance.builder.lte.mock.calls).toContainEqual(['recorded_at', '2026-02-01']);
    });

    it('reshapes joined contributor/recorder/confirmer rows into flat *_name fields and strips the nested objects', async () => {
      mockSupabaseInstance.mockNextResponse({
        data: [{
          id: 'e1',
          contributor: { display_name: 'Alice' },
          recorded_by_member: { display_name: 'Bob' },
          confirmed_by_member: { display_name: 'Carol' },
        }],
        error: null,
        count: 1,
      });

      const { entries, count } = await ledgerService.listEntries({
        workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID,
        isAdmin: true, callerId: CALLER_ID,
        query: {}, page: 1, perPage: 20, offset: 0,
      });

      expect(count).toBe(1);
      expect(entries[0]).toMatchObject({
        id: 'e1',
        contributor_name: 'Alice',
        recorded_by_name: 'Bob',
        confirmed_by_name: 'Carol',
      });
      expect(entries[0].contributor).toBeUndefined();
      expect(entries[0].recorded_by_member).toBeUndefined();
      expect(entries[0].confirmed_by_member).toBeUndefined();
    });

    it('a null count from Postgres is normalized to 0, not passed through as null', async () => {
      mockSupabaseInstance.mockNextResponse({ data: [], error: null, count: null });

      const { count } = await ledgerService.listEntries({
        workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID,
        isAdmin: true, callerId: CALLER_ID,
        query: {}, page: 1, perPage: 20, offset: 0,
      });

      expect(count).toBe(0);
    });

    it('query error is fail-loud (throws rather than returning an empty page)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: { message: 'relation does not exist' } });

      await expect(
        ledgerService.listEntries({
          workspaceId: WORKSPACE_ID, containerId: CONTAINER_ID,
          isAdmin: true, callerId: CALLER_ID,
          query: {}, page: 1, perPage: 20, offset: 0,
        })
      ).rejects.toThrow('relation does not exist');
    });
  });

  // ── getEntry ──────────────────────────────────────────────────────
  //
  // Single-entry read, gated by the same admin/owner access rule as
  // every mutating ledger endpoint — but previously the only ledger
  // service function with that rule that had no direct test.
  describe('getEntry', () => {
    it('returns the reshaped entry for its own contributor (non-admin)', async () => {
      mockSupabaseInstance.mockNextResponse({
        data: {
          id: 'e1',
          contributor_id: CALLER_ID,
          contributor: { display_name: 'Alice' },
          recorded_by_member: null,
          confirmed_by_member: null,
        },
        error: null,
      });

      const entry = await ledgerService.getEntry({
        containerId: CONTAINER_ID, entryId: 'e1', isAdmin: false, callerId: CALLER_ID,
      });

      expect(entry.id).toBe('e1');
      expect(entry.contributor_name).toBe('Alice');
      expect(entry.contributor).toBeUndefined();
    });

    it('non-admin requesting a DIFFERENT contributor\'s entry is rejected with ForbiddenError', async () => {
      mockSupabaseInstance.mockNextResponse({
        data: { id: 'e1', contributor_id: 'someone-else', contributor: null },
        error: null,
      });

      await expect(
        ledgerService.getEntry({ containerId: CONTAINER_ID, entryId: 'e1', isAdmin: false, callerId: CALLER_ID })
      ).rejects.toBeInstanceOf(ForbiddenError);
    });

    it('admin may read any contributor\'s entry', async () => {
      mockSupabaseInstance.mockNextResponse({
        data: { id: 'e1', contributor_id: 'someone-else', contributor: null },
        error: null,
      });

      const entry = await ledgerService.getEntry({
        containerId: CONTAINER_ID, entryId: 'e1', isAdmin: true, callerId: CALLER_ID,
      });

      expect(entry.id).toBe('e1');
    });

    it('non-existent entry -> NotFoundError', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: null });

      await expect(
        ledgerService.getEntry({ containerId: CONTAINER_ID, entryId: 'missing', isAdmin: true, callerId: CALLER_ID })
      ).rejects.toBeInstanceOf(NotFoundError);
    });

    it('query error is fail-loud (throws)', async () => {
      mockSupabaseInstance.mockNextResponse({ data: null, error: { message: 'connection reset' } });

      await expect(
        ledgerService.getEntry({ containerId: CONTAINER_ID, entryId: 'e1', isAdmin: true, callerId: CALLER_ID })
      ).rejects.toThrow('connection reset');
    });
  });
});
