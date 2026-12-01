const { z } = require('zod');
const { success } = require('../../utils/response');
const { ValidationError } = require('../../utils/errors');
const {
  listConversations, getConversation, renameConversation, deleteConversation,
} = require('../services/conversation-history.service');
const { CONVERSATION_LIMITS, conversationTitleSchema } = require('../validators/conversation.validator');

const idSchema = z.string().uuid().transform((id) => id.toLowerCase());
const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(CONVERSATION_LIMITS.maxPageSize).default(CONVERSATION_LIMITS.listPageSize),
  cursor: z.string().min(1).max(300).regex(/^[A-Za-z0-9_-]+$/).optional(),
}).strict();
const messagesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(CONVERSATION_LIMITS.maxPageSize).default(CONVERSATION_LIMITS.pageSize),
  before: z.string().regex(/^[1-9][0-9]{0,15}$/).transform(Number).optional(),
}).strict();
const renameSchema = z.object({ title: conversationTitleSchema }).strict();

function parse(schema, value, message) {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ValidationError(message, null, parsed.error.issues);
  return parsed.data;
}
const contextOf = (req) => ({ userId: req.user.id, member: req.member, workspace: req.workspace, requestId: req.requestId });

async function list(req, res, next) {
  try {
    const query = parse(listQuerySchema, req.query, 'Invalid conversation list query');
    const result = await listConversations({ context: contextOf(req), ...query });
    res.set('Cache-Control', 'no-store');
    success(res, result);
  } catch (err) { next(err); }
}

async function show(req, res, next) {
  try {
    const conversationId = parse(idSchema, req.params.conversationId, 'Invalid conversation ID');
    const query = parse(messagesQuerySchema, req.query, 'Invalid conversation query');
    const result = await getConversation({ context: contextOf(req), conversationId, ...query });
    res.set('Cache-Control', 'no-store');
    success(res, result);
  } catch (err) { next(err); }
}

async function rename(req, res, next) {
  try {
    const conversationId = parse(idSchema, req.params.conversationId, 'Invalid conversation ID');
    const { title } = parse(renameSchema, req.body, 'Invalid conversation title');
    const result = await renameConversation({ context: contextOf(req), conversationId, title });
    res.set('Cache-Control', 'no-store');
    success(res, result);
  } catch (err) { next(err); }
}

async function remove(req, res, next) {
  try {
    const conversationId = parse(idSchema, req.params.conversationId, 'Invalid conversation ID');
    await deleteConversation({ context: contextOf(req), conversationId });
    res.status(204).end();
  } catch (err) { next(err); }
}

module.exports = { list, show, rename, remove };
