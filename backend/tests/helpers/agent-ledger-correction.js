const { context, OTHER_ID } = require('./agent-proposal');
const { CONTAINER_ID, ENTRY_ID, PARTICIPANT_ID } = require('./agent-ledger-proposal');
const { adminContext, adminMember } = require('./agent-ledger-confirmation');

const CORRECTION_ID = '99999999-9999-4999-8999-999999999999';
const CORRECTION_AMOUNT = '1500.00';
const CORRECTION_NOTE = 'Added the cash portion that was missed.';
const RECORDED_AT = '2026-11-14T12:01:00.000Z';
const CONFIRMED_AT = '2026-11-14T12:02:00.000Z';
const CORRECTED_AT = '2026-11-14T12:10:00.000Z';
const actorId = () => context().member.id;

// The confirmed source contribution exactly as reviewed.
const correctionSource = (overrides = {}) => ({
  entry_id: ENTRY_ID, workspace_id: context().workspace.id, container_id: CONTAINER_ID,
  contributor_id: OTHER_ID, entry_type: 'contribution', original_amount: '5000.00',
  original_currency: 'NGN', base_amount: '5000.00', payment_method: 'bank_transfer',
  note: 'Family groceries', cycle_id: null, is_crypto: false, status: 'confirmed',
  corrects_entry_id: null, recorded_by: OTHER_ID, recorded_at: RECORDED_AT,
  confirmed_at: CONFIRMED_AT, confirmed_by: actorId(), ...overrides,
});
const correctionContext = (overrides = {}) => ({
  ...correctionSource(), base_currency: 'NGN', container_name: 'Family groceries',
  container_type: 'event', container_status: 'active', enable_money: true,
  container_updated_at: '2026-11-14T12:00:00.000Z', actor_member_id: actorId(), member_role: 'admin',
  contributor_display_name: 'Emeka', contributor_role: 'member', participant_id: PARTICIPANT_ID,
  money_enabled: true, ...overrides,
});
const correctionArguments = (overrides = {}) => ({ amount: CORRECTION_AMOUNT, note: CORRECTION_NOTE, ...overrides });
const correctionParameters = (overrides = {}) => ({
  container_id: CONTAINER_ID, source_entry_id: ENTRY_ID, amount: CORRECTION_AMOUNT, note: CORRECTION_NOTE, ...overrides,
});
// The correction that approval would create.
const correctionAfter = (overrides = {}) => ({
  entry_type: 'correction', corrects_entry_id: ENTRY_ID, container_id: CONTAINER_ID, contributor_id: OTHER_ID,
  original_amount: CORRECTION_AMOUNT, original_currency: 'NGN', base_amount: CORRECTION_AMOUNT,
  note: CORRECTION_NOTE, payment_method: null, cycle_id: null, is_crypto: false, status: 'confirmed',
  recorded_by: actorId(), confirmed_by: actorId(), confirmed_at: 'on_approval', ...overrides,
});
const correctionResult = (overrides = {}) => ({
  ...correctionAfter(), entry_id: CORRECTION_ID, recorded_at: CORRECTED_AT, confirmed_at: CORRECTED_AT, ...overrides,
});
// Database rows as the ledger service reads them.
const sourceRow = (overrides = {}) => ({
  id: ENTRY_ID, workspace_id: context().workspace.id, container_id: CONTAINER_ID, contributor_id: OTHER_ID,
  entry_type: 'contribution', original_amount: 5000, original_currency: 'NGN', base_amount: 5000,
  payment_method: 'bank_transfer', note: 'Family groceries', cycle_id: null, is_crypto: false,
  status: 'confirmed', corrects_entry_id: null, recorded_by: OTHER_ID, recorded_at: RECORDED_AT,
  confirmed_at: CONFIRMED_AT, confirmed_by: actorId(), idempotency_key: null, ...overrides,
});
const correctionRow = (overrides = {}) => ({
  id: CORRECTION_ID, workspace_id: context().workspace.id, container_id: CONTAINER_ID, contributor_id: OTHER_ID,
  entry_type: 'correction', original_amount: 1500, original_currency: 'NGN', base_amount: 1500,
  payment_method: null, note: CORRECTION_NOTE, cycle_id: null, is_crypto: false, status: 'confirmed',
  corrects_entry_id: ENTRY_ID, recorded_by: actorId(), recorded_at: CORRECTED_AT,
  confirmed_at: CORRECTED_AT, confirmed_by: actorId(), idempotency_key: null, ...overrides,
});

module.exports = {
  CORRECTION_ID, CORRECTION_AMOUNT, CORRECTION_NOTE, CORRECTED_AT, CONTAINER_ID, ENTRY_ID,
  adminContext, adminMember, correctionSource, correctionContext, correctionArguments, correctionParameters,
  correctionAfter, correctionResult, sourceRow, correctionRow,
};
