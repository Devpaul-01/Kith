const { z } = require('zod');
const { AppError, ValidationError } = require('../../utils/errors');
const { assertAgentContext } = require('./context.service');
const { conversationStore } = require('./conversation-store');
const { getProposalStatuses } = require('./proposal.service');
const { CONVERSATION_LIMITS } = require('../validators/conversation.validator');

const notFound = () => new AppError('Conversation not found.', 404, 'AGENT_CONVERSATION_NOT_FOUND');
const listCursorSchema = z.tuple([z.string().datetime({ offset: true }), z.string().uuid()]);

function ownerOf(context) {
  assertAgentContext(context);
  return Object.freeze({ workspaceId: context.workspace.id, memberId: context.member.id, userId: context.userId });
}

function encodeListCursor(row) {
  return Buffer.from(JSON.stringify([row.last_message_at, row.id]), 'utf8').toString('base64url');
}

function decodeListCursor(cursor) {
  if (cursor === undefined) return null;
  try {
    const [at, id] = listCursorSchema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
    return { at, id };
  } catch { throw new ValidationError('Invalid cursor'); }
}

/** The caller's own conversations in this workspace, most recent first. */
async function listConversations({ context, limit = CONVERSATION_LIMITS.listPageSize, cursor, store = conversationStore }) {
  const owner = ownerOf(context);
  const rows = await store.list({ owner, limit, before: decodeListCursor(cursor) });
  const page = rows.slice(0, limit);
  return {
    conversations: page,
    next_cursor: rows.length > limit && page.length > 0 ? encodeListCursor(page.at(-1)) : null,
  };
}

/**
 * One conversation with a page of display messages, oldest to newest. Cards
 * carry their current status so the client never shows a stale Approve button.
 */
async function getConversation({
  context, conversationId, limit = CONVERSATION_LIMITS.pageSize, before, store = conversationStore,
  statuses = getProposalStatuses,
}) {
  const owner = ownerOf(context);
  const result = await store.get({ owner, conversationId, limit, beforeSeq: before ?? null });
  if (!result) throw notFound();
  // The store returns newest first, one extra row to signal an older page.
  const newestFirst = result.messages.slice(0, limit);
  const oldest = newestFirst.at(-1);
  const proposalIds = newestFirst.filter((row) => row.proposal).map((row) => row.proposal.id);
  const current = proposalIds.length ? await statuses({ context, proposalIds }) : new Map();
  const messages = [...newestFirst].reverse().map(({ seq, ...row }) => (row.proposal
    ? { ...row, proposal_status: current.get(row.proposal.id) ?? null } : row));
  return {
    conversation: result.conversation,
    messages,
    next_cursor: result.messages.length > limit && oldest ? String(oldest.seq) : null,
  };
}

async function renameConversation({ context, conversationId, title, store = conversationStore }) {
  const owner = ownerOf(context);
  const row = await store.rename({ owner, conversationId, title });
  if (!row) throw notFound();
  return row;
}

async function deleteConversation({ context, conversationId, store = conversationStore }) {
  const owner = ownerOf(context);
  if (!(await store.remove({ owner, conversationId }))) throw notFound();
}

module.exports = {
  listConversations, getConversation, renameConversation, deleteConversation, encodeListCursor, decodeListCursor,
};
