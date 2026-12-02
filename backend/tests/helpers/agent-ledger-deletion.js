const { context, OTHER_ID } = require('./agent-proposal');
const { CONTAINER_ID, ENTRY_ID, PARTICIPANT_ID } = require('./agent-ledger-proposal');
const { adminContext, adminMember, storedProofs, safeProofs, proofsDigest } = require('./agent-ledger-confirmation');

const RECORDED_AT = '2026-11-14T12:01:00.000Z';
const memberId = () => context().member.id;
// A member deletes their own entry; an admin deletes another member's.
const ownerFor = (role) => (role === 'admin' ? OTHER_ID : memberId());
const actorFor = (role) => (role === 'admin' ? adminContext() : context());

const deletionSnapshot = ({ raw = [], role = 'member', overrides = {} } = {}) => ({
  entry_id: ENTRY_ID, workspace_id: context().workspace.id, container_id: CONTAINER_ID,
  contributor_id: ownerFor(role), entry_type: 'contribution', original_amount: '5000.00',
  original_currency: 'NGN', base_amount: '5000.00', payment_method: 'bank_transfer', note: 'Family groceries',
  cycle_id: null, is_crypto: false, proofs: safeProofs(raw), proofs_digest: proofsDigest(raw),
  status: raw.length ? 'proof_uploaded' : 'pending', corrects_entry_id: null, recorded_by: ownerFor(role),
  recorded_at: RECORDED_AT, confirmed_at: null, confirmed_by: null, ...overrides,
});
const deletionContext = ({ raw = [], role = 'member', overrides = {} } = {}) => ({
  ...deletionSnapshot({ raw, role }), base_currency: 'NGN', container_name: 'Family groceries',
  container_type: 'event', container_status: 'active', enable_money: true,
  container_updated_at: '2026-11-14T12:00:00.000Z', actor_member_id: memberId(), member_role: role,
  contributor_display_name: role === 'admin' ? 'Emeka' : 'Adaeze', ...overrides,
});
const deletionPlan = ({ raw = [], role = 'member', overrides = {} } = {}) => ({
  entry_id: ENTRY_ID, container_id: CONTAINER_ID, contributor_id: ownerFor(role), proofs_digest: proofsDigest(raw),
  deleted: true, effects: { ledger_entries_deleted: 1, proof_records_deleted: raw.length }, ...overrides,
});
// The row as the database stores and the delete returns it (raw proofs carry private paths).
const entryRow = ({ raw = [], role = 'member', overrides = {} } = {}) => ({
  id: ENTRY_ID, workspace_id: context().workspace.id, container_id: CONTAINER_ID, contributor_id: ownerFor(role),
  entry_type: 'contribution', original_amount: 5000, original_currency: 'NGN', base_amount: 5000,
  payment_method: 'bank_transfer', note: 'Family groceries', cycle_id: null, is_crypto: false, proofs: raw,
  status: raw.length ? 'proof_uploaded' : 'pending', corrects_entry_id: null, recorded_by: ownerFor(role),
  recorded_at: RECORDED_AT, confirmed_at: null, confirmed_by: null, ...overrides,
});

module.exports = {
  CONTAINER_ID, ENTRY_ID, PARTICIPANT_ID, adminContext, adminMember, actorFor, storedProofs, safeProofs, proofsDigest,
  deletionContext, deletionPlan, entryRow,
};
