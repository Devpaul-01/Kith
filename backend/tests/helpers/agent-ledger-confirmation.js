const crypto = require('crypto');
const { context, member, OTHER_ID } = require('./agent-proposal');
const {
  CONTAINER_ID, PARTICIPANT_ID, ENTRY_ID, CYCLE_ID, submittedEntry, participantRow,
} = require('./agent-ledger-proposal');

const adminContext = () => ({ ...context(), member: { ...context().member, role: 'admin' } });
const adminMember = (overrides = {}) => ({ ...member(), role: 'admin', is_proxy: false, deleted_at: null, ...overrides });
const contributor = (overrides = {}) => ({
  id: OTHER_ID, workspace_id: context().workspace.id,
  user_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', display_name: 'Emeka',
  role: 'member', is_active: true, is_proxy: false, deleted_at: null, ...overrides,
});
const confirmationParticipant = (overrides = {}) => participantRow({ workspace_member_id: OTHER_ID, ...overrides });
const confirmationEntry = (overrides = {}) => submittedEntry({
  contributor_id: OTHER_ID, recorded_by: OTHER_ID, proofs: [], ...overrides,
});
const confirmationSnapshot = (overrides = {}) => ({
  entry_id: ENTRY_ID, workspace_id: context().workspace.id, container_id: CONTAINER_ID,
  contributor_id: OTHER_ID, entry_type: 'contribution', original_amount: '5000.00',
  original_currency: 'NGN', base_amount: '5000.00', payment_method: 'bank_transfer',
  note: 'Family groceries', cycle_id: null, is_crypto: false, proofs: [], status: 'pending',
  corrects_entry_id: null, recorded_by: OTHER_ID, recorded_at: '2026-11-14T12:01:00.000Z',
  confirmed_at: null, confirmed_by: null, ...overrides,
});
const confirmationContext = (overrides = {}) => ({
  ...confirmationSnapshot(), base_currency: 'NGN', container_name: 'Family groceries',
  container_type: 'event', container_status: 'active', enable_money: true,
  container_updated_at: '2026-11-14T12:00:00.000Z',
  actor_member_id: context().member.id, member_role: 'admin',
  contributor_display_name: 'Emeka', contributor_role: 'member',
  participant_id: PARTICIPANT_ID, money_enabled: true, ...overrides,
});
const confirmationAfter = (overrides = {}) => confirmationSnapshot({
  status: 'confirmed', confirmed_by: context().member.id, confirmed_at: 'on_approval', ...overrides,
});
const confirmationResult = (overrides = {}) => confirmationAfter({
  confirmed_at: '2026-11-14T12:02:00.000Z', ...overrides,
});
const confirmedEntry = (overrides = {}) => confirmationEntry({
  status: 'confirmed', confirmed_by: context().member.id,
  confirmed_at: '2026-11-14T12:02:00.000Z', ...overrides,
});

// Extended confirmation: attached proofs and/or a recurring cycle. Raw stored
// proofs carry a private storage path that must never reach a card or receipt.
const storedProofs = (count = 1) => Array.from({ length: count }, (_value, index) => ({
  url: `workspaces/${context().workspace.id}/proofs/${ENTRY_ID}/PRIVATE_PROOF_PATH_${index}.png`,
  name: `receipt-${index}.png`, size: 2048 + index, mime_type: 'image/png',
  uploaded_by: OTHER_ID, uploaded_at: '2026-11-14T12:05:00.000Z',
}));
const safeProofs = (raw) => raw.map(({ url, ...rest }) => rest);
const proofsDigest = (raw) => crypto.createHash('sha256').update(JSON.stringify(raw)).digest('hex');
const extendedSnapshot = ({ raw = storedProofs(1), recurring = false, overrides = {} } = {}) => {
  const { proofs, ...rest } = confirmationSnapshot();
  return {
    ...rest, cycle_id: recurring ? CYCLE_ID : null, proofs: safeProofs(raw), proofs_digest: proofsDigest(raw),
    status: raw.length ? 'proof_uploaded' : 'pending', ...overrides,
  };
};
const extendedContext = ({ raw = storedProofs(1), recurring = false, overrides = {} } = {}) => ({
  ...extendedSnapshot({ raw, recurring }), base_currency: 'NGN',
  container_name: recurring ? 'Monthly dues' : 'Family groceries',
  container_type: recurring ? 'recurring' : 'event', container_status: 'active', enable_money: true,
  container_updated_at: '2026-11-14T12:00:00.000Z', actor_member_id: context().member.id, member_role: 'admin',
  contributor_display_name: 'Emeka', contributor_role: 'member', participant_id: PARTICIPANT_ID, money_enabled: true,
  cycle_number: recurring ? 3 : null, cycle_start: recurring ? '2026-11-01' : null,
  cycle_end: recurring ? '2026-11-30' : null, cycle_status: recurring ? 'open' : null, ...overrides,
});
const extendedAfter = ({ raw = storedProofs(1), recurring = false, overrides = {} } = {}) => extendedSnapshot({
  raw, recurring, overrides: { status: 'confirmed', confirmed_by: context().member.id, confirmed_at: 'on_approval', ...overrides },
});
const extendedResult = (options = {}) => extendedAfter({
  ...options, overrides: { confirmed_at: '2026-11-14T12:02:00.000Z', ...(options.overrides ?? {}) },
});
// The raw row the ledger service returns after the guarded UPDATE.
const extendedConfirmedRow = ({ raw = storedProofs(1), recurring = false, overrides = {} } = {}) => confirmationEntry({
  proofs: raw, cycle_id: recurring ? CYCLE_ID : null, status: 'confirmed', confirmed_by: context().member.id,
  confirmed_at: '2026-11-14T12:02:00.000Z', ...overrides,
});

module.exports = {
  storedProofs, safeProofs, proofsDigest, extendedSnapshot, extendedContext, extendedAfter, extendedResult,
  extendedConfirmedRow,
  CONTAINER_ID, PARTICIPANT_ID, ENTRY_ID, adminContext, adminMember, contributor,
  confirmationParticipant, confirmationEntry, confirmationSnapshot, confirmationContext,
  confirmationAfter, confirmationResult, confirmedEntry,
};
