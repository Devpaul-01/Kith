const { success } = require('../../utils/response');
const { transcribe } = require('../services/transcription.service');
const { recordAgentFailure } = require('../services/failure-log.service');

async function create(req, res, next) {
  try {
    const result = await transcribe({
      context: { userId: req.user.id, member: req.member, workspace: req.workspace, requestId: req.requestId },
      audio: req.body, contentType: req.get('content-type'),
    });
    res.set('Cache-Control', 'no-store');
    success(res, result);
  } catch (err) {
    await recordAgentFailure({ source: 'transcription', err, req });
    next(err);
  }
}

module.exports = { create };
