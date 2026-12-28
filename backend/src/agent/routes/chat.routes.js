// Mounted only inside workspace.routes, after auth and active membership.
const router = require('express').Router({ mergeParams: true });
const { agentLimiter, agentActionLimiter, agentHistoryLimiter } = require('../../middleware/rateLimiter');
const { chat } = require('../controllers/chat.controller');
const { approve, reject, confirm, status, check } = require('../controllers/proposal.controller');
const conversations = require('../controllers/conversation.controller');
const usage = require('../controllers/usage.controller');

// Model turns have the tightest allowance; card actions and history reads
// never call the model and have their own, so polling cannot block chatting.
router.post('/chat', agentLimiter, chat);
// Reads one Redis hash and never calls the model, so it shares the history allowance.
router.get('/usage', agentHistoryLimiter, usage.show);
router.get('/proposals/:proposalId', agentActionLimiter, status);
router.post('/proposals/:proposalId/check', agentActionLimiter, check);
router.post('/proposals/:proposalId/approve', agentActionLimiter, approve);
router.post('/proposals/:proposalId/reject', agentActionLimiter, reject);
router.post('/proposals/:proposalId/confirm', agentActionLimiter, confirm);
router.get('/conversations', agentHistoryLimiter, conversations.list);
router.get('/conversations/:conversationId', agentHistoryLimiter, conversations.show);
router.patch('/conversations/:conversationId', agentHistoryLimiter, conversations.rename);
router.delete('/conversations/:conversationId', agentHistoryLimiter, conversations.remove);

module.exports = router;
