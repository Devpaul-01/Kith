// src/services/audit-subject.js
//
// Looks up the human-readable name of what an audited action touched, so the audit
// row can store it in its metadata at write time (ACT-06). A name read later would
// be wrong after a rename and missing after a delete.
//
// Best effort, like the audit write itself: a failed lookup is logged and returns
// null, and the entry is still written (without that detail). It never throws into
// the request that is being audited.

const { supabaseAdmin } = require('../config/supabase');
const logger = require('../utils/logger');

async function lookupName(table, column, id) {
  if (!id) return null;
  try {
    const { data, error } = await supabaseAdmin.from(table).select(column).eq('id', id).maybeSingle();
    if (error) throw new Error(error.message);
    return data?.[column] || null;
  } catch (err) {
    logger.warn('Audit subject name lookup failed', { table, error: err.message });
    return null;
  }
}

const containerName = (containerId) => lookupName('containers', 'name', containerId);
const memberName    = (memberId)    => lookupName('workspace_members', 'display_name', memberId);
const groupName     = (groupId)     => lookupName('groups', 'name', groupId);

module.exports = { containerName, memberName, groupName };
