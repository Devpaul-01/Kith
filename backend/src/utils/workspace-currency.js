// src/utils/workspace-currency.js
//
// Kith records every amount in the workspace's own (base) currency.
// There is deliberately NO currency conversion: exchange rates change
// constantly and an app-side rate table would silently misstate what
// people actually paid. A member who sent money in another currency
// records the amount their group actually received, in the workspace
// currency, and can say how it was sent in the note.
//
// `original_currency` / `base_currency` columns are kept for schema
// compatibility; the server always sets them to the workspace currency
// and sets base_amount === original_amount. Clients never choose them.

const { supabaseAdmin } = require('../config/supabase');
const { NotFoundError, BusinessRuleError } = require('./errors');

async function getBaseCurrency(workspaceId) {
  const { data, error } = await supabaseAdmin
    .from('workspaces')
    .select('base_currency')
    .eq('id', workspaceId)
    .is('deleted_at', null)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new NotFoundError('Workspace not found');
  return data.base_currency;
}

// A client may still send a currency (older clients, scripts). It is only
// accepted if it is the workspace currency; anything else is rejected with
// a message that says what to do instead of being silently re-labelled.
function assertWorkspaceCurrency(provided, baseCurrency) {
  if (provided === undefined || provided === null || provided === '') return baseCurrency;
  if (String(provided).trim().toUpperCase() !== baseCurrency) {
    throw new BusinessRuleError(
      `This workspace records all amounts in ${baseCurrency}. ` +
      `Enter the amount in ${baseCurrency} (you can mention the original currency in the note).`
    );
  }
  return baseCurrency;
}

// Convenience: validate a client-supplied currency against the workspace's,
// using the already-loaded workspace currency when the caller has it.
async function resolveCurrency(provided, workspaceId, knownBaseCurrency) {
  const base = knownBaseCurrency || await getBaseCurrency(workspaceId);
  return assertWorkspaceCurrency(provided, base);
}

module.exports = { getBaseCurrency, assertWorkspaceCurrency, resolveCurrency };
