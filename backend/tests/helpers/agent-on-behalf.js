const { OTHER_ID } = require('./agent-proposal');
const { CONTAINER_ID, PARTICIPANT_ID } = require('./agent-ledger-proposal');
const { adminContext, adminMember } = require('./agent-ledger-confirmation');

const PROXY_ID = '88888888-8888-4888-8888-888888888888';
const ENTRY_NEW_ID = '99999999-9999-4999-8999-999999999991';
const RECORDED_AT = '2026-11-20T10:00:00.000Z';
const actorId = () => adminContext().member.id;
const workspaceId = () => adminContext().workspace.id;

const onBehalfContext = ({ proxy = false, overrides = {} } = {}) => ({
  workspace_id: workspaceId(), base_currency: 'NGN', container_id: CONTAINER_ID, container_name: 'Family groceries',
  container_type: 'event', container_status: 'active', enable_money: true, container_updated_at: '2026-11-14T12:00:00.000Z',
  actor_member_id: actorId(), member_role: 'admin', contributor_id: proxy ? PROXY_ID : OTHER_ID,
  contributor_display_name: proxy ? 'Grandma (proxy)' : 'Emeka', contributor_role: 'member', contributor_is_proxy: proxy,
  proxy_managed_by: proxy ? actorId() : null, participant_id: PARTICIPANT_ID, money_enabled: true, ...overrides,
});
const onBehalfArguments = (overrides = {}) => ({ amount: '2500.00', currency: 'NGN', payment_method: 'cash', note: 'Cash handed over', ...overrides });
const onBehalfParameters = ({ proxy = false, overrides = {} } = {}) => ({
  container_id: CONTAINER_ID, contributor_id: proxy ? PROXY_ID : OTHER_ID, amount: '2500.00', currency: 'NGN',
  payment_method: 'cash', note: 'Cash handed over', ...overrides,
});
const onBehalfPlan = ({ proxy = false, overrides = {} } = {}) => ({
  container_id: CONTAINER_ID, contributor_id: proxy ? PROXY_ID : OTHER_ID, entry_type: 'contribution', original_amount: '2500.00',
  original_currency: 'NGN', base_amount: '2500.00', payment_method: 'cash', note: 'Cash handed over', cycle_id: null,
  is_crypto: false, status: 'confirmed', recorded_by: actorId(), confirmed_by: actorId(), confirmed_at: 'on_approval',
  proxy_action_recorded: proxy, ...overrides,
});
const onBehalfResult = ({ proxy = false, entryId = ENTRY_NEW_ID, overrides = {} } = {}) => ({
  ...onBehalfPlan({ proxy }), entry_id: entryId, recorded_at: RECORDED_AT, confirmed_at: RECORDED_AT, ...overrides,
});
// Rows as the service reads them.
const contributorRow = ({ proxy = false, overrides = {} } = {}) => ({
  id: proxy ? PROXY_ID : OTHER_ID, workspace_id: workspaceId(), role: 'member', is_active: true, is_proxy: proxy,
  proxy_managed_by: proxy ? actorId() : null, display_name: proxy ? 'Grandma (proxy)' : 'Emeka', ...overrides,
});
const entryRow = ({ proxy = false, entryId = ENTRY_NEW_ID, overrides = {} } = {}) => ({
  id: entryId, workspace_id: workspaceId(), container_id: CONTAINER_ID, cycle_id: null, entry_type: 'contribution',
  contributor_id: proxy ? PROXY_ID : OTHER_ID, original_amount: 2500, original_currency: 'NGN', base_amount: 2500,
  payment_method: 'cash', note: 'Cash handed over', is_crypto: false, status: 'confirmed', recorded_by: actorId(),
  recorded_at: RECORDED_AT, confirmed_at: RECORDED_AT, confirmed_by: actorId(), idempotency_key: `agent:${entryId}`, ...overrides,
});

module.exports = {
  CONTAINER_ID, PARTICIPANT_ID, PROXY_ID, OTHER_ID, ENTRY_NEW_ID, RECORDED_AT, adminContext, adminMember,
  onBehalfContext, onBehalfArguments, onBehalfParameters, onBehalfPlan, onBehalfResult, contributorRow, entryRow,
};
