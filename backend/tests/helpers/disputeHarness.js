// tests/helpers/disputeHarness.js
//
// Shared seeding + request helpers for the Disputes remediation integration
// suites. Everything here goes through the REAL Express app (supertest) and the
// REAL Postgres schema (via PostgREST). A direct `pg` connection is exposed for
// the assertions that PostgREST cannot express (triggers, constraints, locks,
// reading rows a trigger forbids us to change).
//
// Each call to seedTenant() creates a brand-new workspace, so tests never share
// rows or Redis-cached membership state (see dbHelper.js's ID NAMESPACING note).

const request = require('supertest');
const crypto = require('crypto');
const { Pool } = require('pg');
const { getTestApp } = require('./testApp');
const { supabaseAdmin } = require('../../src/config/supabase');
const { mockAuthenticatedRequest } = require('./authHelper');
const { seedWorkspaceWithAdmin, seedAdditionalMember, seedLedgerEntry, cleanupWorkspace } = require('./dbHelper');
const { buildContainer } = require('../fixtures/factories');

const DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://postgres:test@localhost:54322/kith_test';

function createDisputeHarness() {
  const app = getTestApp();
  const workspaceIds = [];
  let pool = null;

  const getPool = () => {
    if (!pool) pool = new Pool({ connectionString: DATABASE_URL, max: 10, idleTimeoutMillis: 1000, allowExitOnIdle: true });
    return pool;
  };
  const sql = (text, params) => getPool().query(text, params);

  /** A workspace with one admin. `base_currency` is the workspace currency. */
  async function seedTenant({ currency = 'USD', adminName = 'Admin Ada' } = {}) {
    const { workspace, user, member } = await seedWorkspaceWithAdmin(supabaseAdmin, {
      workspace: { base_currency: currency },
      member: { display_name: adminName },
    });
    workspaceIds.push(workspace.id);
    const { authHeader } = mockAuthenticatedRequest({ supabaseAdmin, userId: user.id, email: user.email });
    return { workspace, admin: { user, member, authHeader } };
  }

  /** Another member (default role: member) in an existing tenant. */
  async function addMember(tenant, { role = 'member', displayName } = {}) {
    const { user, member } = await seedAdditionalMember(supabaseAdmin, tenant.workspace.id, {
      member: { role, ...(displayName ? { display_name: displayName } : {}) },
    });
    const { authHeader } = mockAuthenticatedRequest({ supabaseAdmin, userId: user.id, email: user.email });
    return { user, member, authHeader };
  }

  /** A money-enabled container with the given members as participants. */
  async function seedContainer(tenant, members = [], { name = 'Cousin Wedding Fund' } = {}) {
    const container = buildContainer({
      workspace_id: tenant.workspace.id, created_by: tenant.admin.member.id, enable_money: true, name,
    });
    const { error } = await supabaseAdmin.from('containers').insert(container);
    if (error) throw new Error(`seedContainer: ${error.message}`);
    for (const m of members) {
      const { error: pErr } = await supabaseAdmin.from('container_participants').insert({
        container_id: container.id, workspace_member_id: m.member.id, money_enabled: true,
      });
      if (pErr) throw new Error(`seedContainer participant: ${pErr.message}`);
    }
    return container;
  }

  /** A confirmed ledger entry for `contributor` (so it can be disputed). */
  async function seedConfirmedEntry(tenant, container, contributor, overrides = {}) {
    return seedLedgerEntry(supabaseAdmin, {
      workspace_id: tenant.workspace.id,
      container_id: container.id,
      contributor_id: contributor.member.id,
      recorded_by: contributor.member.id,
      status: 'confirmed',
      confirmed_at: new Date().toISOString(),
      confirmed_by: tenant.admin.member.id,
      ...overrides,
    });
  }

  const base = (tenant) => `/v1/workspaces/${tenant.workspace.id}`;
  const as = (caller) => caller.authHeader;

  const raiseReq = (tenant, container, entry, caller, reason = 'This amount does not look right to me at all.') =>
    request(app)
      .post(`${base(tenant)}/containers/${container.id}/ledger/${entry.id}/dispute`)
      .set('Authorization', as(caller))
      .send({ reason });

  const getReq = (tenant, disputeId, caller) =>
    request(app).get(`${base(tenant)}/disputes/${disputeId}`).set('Authorization', as(caller));

  const listReq = (tenant, caller, query = '') =>
    request(app).get(`${base(tenant)}/disputes${query}`).set('Authorization', as(caller));

  const mineReq = (tenant, caller, query = '') =>
    request(app).get(`${base(tenant)}/disputes/mine${query}`).set('Authorization', as(caller));

  const noteReq = (tenant, disputeId, caller, note) =>
    request(app).post(`${base(tenant)}/disputes/${disputeId}/note`).set('Authorization', as(caller)).send({ note });

  const resolveReq = (tenant, disputeId, caller, body = {}) =>
    request(app)
      .post(`${base(tenant)}/disputes/${disputeId}/resolve`)
      .set('Authorization', as(caller))
      .send({ outcome: 'payment_valid', resolution_note: 'Checked the bank statement together.', ...body });

  /**
   * Full happy-path fixture: tenant + admin + a raiser member with a confirmed
   * entry on which a dispute is already raised (through the real API).
   */
  async function seedOpenDispute({ currency = 'USD', entryOverrides = {}, raiserName = 'Bayo Raiser', containerName } = {}) {
    const tenant = await seedTenant({ currency });
    const raiser = await addMember(tenant, { displayName: raiserName });
    const container = await seedContainer(tenant, [raiser], containerName ? { name: containerName } : {});
    const entry = await seedConfirmedEntry(tenant, container, raiser, entryOverrides);
    const res = await raiseReq(tenant, container, entry, raiser);
    if (res.status !== 201) throw new Error(`seedOpenDispute: raise failed ${res.status} ${JSON.stringify(res.body)}`);
    return { tenant, admin: tenant.admin, raiser, container, entry, dispute: res.body.data.dispute };
  }

  async function dbDispute(disputeId) {
    const { rows } = await sql('SELECT * FROM public.disputes WHERE id = $1', [disputeId]);
    return rows[0];
  }
  async function dbEntry(entryId) {
    const { rows } = await sql('SELECT * FROM public.ledger_entries WHERE id = $1', [entryId]);
    return rows[0];
  }
  async function dbNotifications(workspaceId, type) {
    const { rows } = await sql(
      'SELECT * FROM public.notifications WHERE workspace_id = $1 AND type = $2 ORDER BY created_at', [workspaceId, type]);
    return rows;
  }
  async function dbAudit(workspaceId, action) {
    const { rows } = await sql(
      'SELECT * FROM public.audit_log WHERE workspace_id = $1 AND action = $2 ORDER BY created_at', [workspaceId, action]);
    return rows;
  }

  async function cleanup() {
    for (const id of workspaceIds.splice(0)) await cleanupWorkspace(supabaseAdmin, id).catch(() => {});
    if (pool) { await pool.end().catch(() => {}); pool = null; }
  }

  return {
    app, request, crypto, supabaseAdmin, sql, getPool,
    seedTenant, addMember, seedContainer, seedConfirmedEntry, seedOpenDispute,
    raiseReq, getReq, listReq, mineReq, noteReq, resolveReq,
    dbDispute, dbEntry, dbNotifications, dbAudit, cleanup,
  };
}

module.exports = { createDisputeHarness };
