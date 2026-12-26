// Deletes assistant conversations that have been idle past the retention window (B-02).
// Messages go with them (ON DELETE CASCADE). A member can delete their own conversation
// at any time through DELETE /agent/conversations/:id; this is only the backstop.
const { supabaseAdmin } = require('../../config/supabase');
const logger = require('../../utils/logger');

const DEFAULT_RETENTION_DAYS = 90;
const MAX_RETENTION_DAYS = 3650;
const BATCH_SIZE = 200;
const MAX_BATCHES = 50;
const DAY_MS = 86400000;

// AGENT_RETENTION_DAYS: whole days, 1-3650. 0 turns the purge off. Anything else (unset,
// blank, negative, fractional, text) falls back to the default rather than guessing, so a
// typo cannot silently disable it or shorten it to a day.
function retentionDays(raw = process.env.AGENT_RETENTION_DAYS) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return DEFAULT_RETENTION_DAYS;
  const text = String(raw).trim();
  if (!/^\d+$/.test(text)) return DEFAULT_RETENTION_DAYS;
  const days = Number(text);
  if (days === 0) return 0;
  return days > MAX_RETENTION_DAYS ? DEFAULT_RETENTION_DAYS : days;
}

async function purgeExpiredConversations({ now = Date.now(), days = retentionDays() } = {}) {
  if (days === 0) {
    logger.info('Agent retention purge skipped', { reason: 'disabled' });
    return { deleted: 0, skipped: true };
  }
  const cutoff = new Date(now - days * DAY_MS).toISOString();
  const nowIso = new Date(now).toISOString();
  let deleted = 0;

  for (let batch = 0; batch < MAX_BATCHES; batch += 1) {
    // A conversation with a live lease is mid-turn; leave it for the next run.
    const notLeased = `lease_expires_at.is.null,lease_expires_at.lt.${nowIso}`;
    const { data: rows, error: readError } = await supabaseAdmin
      .from('agent_conversations')
      .select('id')
      .lt('last_message_at', cutoff)
      .or(notLeased)
      .order('last_message_at', { ascending: true })
      .limit(BATCH_SIZE);
    if (readError) throw new Error(readError.message);
    const ids = (rows || []).map((row) => row.id);
    if (ids.length === 0) break;

    // Re-check both on delete: a turn that started after the read holds a lease but has
    // not moved last_message_at yet.
    const { data: removed, error: deleteError } = await supabaseAdmin
      .from('agent_conversations')
      .delete()
      .in('id', ids)
      .lt('last_message_at', cutoff)
      .or(notLeased)
      // PostgREST only applies an or() filter on a delete to columns it returns.
      .select('id, lease_expires_at');
    if (deleteError) throw new Error(deleteError.message);
    deleted += (removed || []).length;
    if (ids.length < BATCH_SIZE) break;
  }

  logger.info('Agent retention purge complete', { deleted, retention_days: days });
  return { deleted, skipped: false };
}

module.exports = { purgeExpiredConversations, retentionDays, DEFAULT_RETENTION_DAYS, MAX_RETENTION_DAYS };
