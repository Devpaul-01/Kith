const { context, OTHER_ID } = require('./agent-proposal');
const { CONTAINER_ID, ENTRY_ID } = require('./agent-ledger-proposal');
const { adminContext, adminMember, storedProofs, safeProofs, proofsDigest } = require('./agent-ledger-confirmation');
const { actorFor } = require('./agent-ledger-deletion');

const RECORDED_AT = '2026-11-14T12:01:00.000Z';
const CONFIRMED_AT = '2026-11-14T12:02:00.000Z';
const memberId = () => context().member.id;
const ownerFor = (role) => (role === 'admin' ? OTHER_ID : memberId());
const without = (list, index) => list.filter((_item, i) => i !== index);

// status: pending/proof_uploaded for owners; confirmed only for admins.
const proofContext = ({ raw = storedProofs(2), index = 0, role = 'member', confirmed = false, overrides = {} } = {}) => ({
  entry_id: ENTRY_ID, workspace_id: context().workspace.id, container_id: CONTAINER_ID, contributor_id: ownerFor(role),
  entry_type: 'contribution', original_amount: '5000.00', original_currency: 'NGN', base_amount: '5000.00',
  payment_method: 'bank_transfer', note: 'Family groceries', cycle_id: null, is_crypto: false,
  status: confirmed ? 'confirmed' : 'proof_uploaded', corrects_entry_id: null, recorded_by: ownerFor(role),
  recorded_at: RECORDED_AT, confirmed_at: confirmed ? CONFIRMED_AT : null, confirmed_by: confirmed ? memberId() : null,
  proofs: safeProofs(raw), proofs_digest: proofsDigest(raw), proof_index: index, proof: safeProofs(raw)[index],
  remaining_proofs_digest: proofsDigest(without(raw, index)),
  base_currency: 'NGN', container_name: 'Family groceries', container_type: 'event', container_status: 'active',
  enable_money: true, container_updated_at: '2026-11-14T12:00:00.000Z', actor_member_id: memberId(), member_role: role,
  contributor_display_name: role === 'admin' ? 'Emeka' : 'Adaeze', ...overrides,
});
const proofPlan = ({ raw = storedProofs(2), index = 0, role = 'member', confirmed = false, overrides = {} } = {}) => ({
  entry_id: ENTRY_ID, container_id: CONTAINER_ID, contributor_id: ownerFor(role),
  status: confirmed ? 'confirmed' : 'proof_uploaded', removed_proof_index: index, removed_proof: safeProofs(raw)[index],
  proofs_before_digest: proofsDigest(raw), proofs_remaining: raw.length - 1,
  proofs_remaining_digest: proofsDigest(without(raw, index)), entry_status_unchanged: true, ...overrides,
});
// The stored row (raw proofs carry private paths), as read and as returned by the update.
const proofEntryRow = ({ raw = storedProofs(2), role = 'member', confirmed = false, overrides = {} } = {}) => ({
  id: ENTRY_ID, workspace_id: context().workspace.id, container_id: CONTAINER_ID, contributor_id: ownerFor(role),
  entry_type: 'contribution', original_amount: 5000, original_currency: 'NGN', base_amount: 5000,
  payment_method: 'bank_transfer', note: 'Family groceries', cycle_id: null, is_crypto: false, proofs: raw,
  status: confirmed ? 'confirmed' : 'proof_uploaded', corrects_entry_id: null, recorded_by: ownerFor(role),
  recorded_at: RECORDED_AT, confirmed_at: confirmed ? CONFIRMED_AT : null, confirmed_by: confirmed ? memberId() : null,
  ...overrides,
});

module.exports = {
  CONTAINER_ID, ENTRY_ID, adminContext, adminMember, actorFor, storedProofs, safeProofs, proofsDigest, without,
  proofContext, proofPlan, proofEntryRow,
};
