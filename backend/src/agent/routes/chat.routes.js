// Mounted only inside workspace.routes, after auth and active membership.
const express = require('express');
const router = express.Router({ mergeParams: true });
const { agentLimiter, agentActionLimiter, agentHistoryLimiter, agentVoiceLimiter } = require('../../middleware/rateLimiter');
const { chat } = require('../controllers/chat.controller');
const { approve, reject, confirm, status, check } = require('../controllers/proposal.controller');
const conversations = require('../controllers/conversation.controller');
const transcription = require('../controllers/transcription.controller');
const { MAX_AUDIO_BYTES } = require('../services/transcription.service');
const usage = require('../controllers/usage.controller');

// Model turns have the tightest allowance; card actions and history reads
// never call the model and have their own, so polling cannot block chatting.
router.post('/chat', agentLimiter, chat);
// The recording is the raw request body; the JSON parser leaves audio types alone.
router.post('/transcribe', agentVoiceLimiter, express.raw({ type: 'audio/*', limit: MAX_AUDIO_BYTES }), transcription.create);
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
