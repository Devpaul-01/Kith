const { executeReadTool } = require('./tool-registry.service');

const LIMIT = 10;
const lower = (value) => String(value ?? '').trim().toLowerCase();

/** exact beats substring; anything else is not a match. */
function matchType(query, ...fields) {
  const needle = lower(query);
  const values = fields.map(lower).filter(Boolean);
  if (values.includes(needle)) return 'exact';
  return values.some((value) => value.includes(needle)) ? 'substring' : null;
}

const rank = (a, b) => Number(b.match_type === 'exact') - Number(a.match_type === 'exact');

/**
 * Candidate sources for purposes that have no ranked search. Each one reuses the
 * read tool of the same name, so scoping, role checks and argument validation are
 * exactly those the model's own read calls get. Results are {candidates, has_more, listing}.
 */
async function searchNotifications({ context, query }) {
  const { notifications, pagination } = await executeReadTool({
    name: 'list_notifications', args: { is_read: false, per_page: 50 }, context });
  const hits = query
    ? notifications.map((n) => ({ ...n, match_type: matchType(query, n.title, n.body) })).filter((n) => n.match_type).sort(rank)
    : notifications.map((n) => ({ ...n, match_type: null }));
  return { candidates: hits.slice(0, LIMIT), has_more: hits.length > LIMIT || Boolean(pagination?.next_page), listing: !query };
}

async function searchInvites({ context }) {
  const { invites, pagination } = await executeReadTool({
    name: 'list_invites', args: { status: 'available', per_page: 50 }, context });
  const hits = invites.map((invite) => ({ ...invite, match_type: null }));
  return { candidates: hits.slice(0, LIMIT), has_more: hits.length > LIMIT || Boolean(pagination?.next_page), listing: true };
}

async function searchMilestones({ context, query }) {
  const { items, has_more: more } = await executeReadTool({ name: 'get_timeline', args: { limit: 100 }, context });
  const hits = items.filter((item) => item.type === 'milestone')
    .map((item) => ({ id: item.reference_id, title: item.title, date: item.date, description: item.description,
      match_type: matchType(query, item.title) }))
    .filter((item) => item.match_type).sort(rank);
  return { candidates: hits.slice(0, LIMIT), has_more: hits.length > LIMIT || Boolean(more), listing: false };
}

module.exports = { searchNotifications, searchInvites, searchMilestones, matchType, LIMIT };
