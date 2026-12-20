const { success } = require('../../utils/response');
const { getUsage } = require('../services/usage.service');

async function show(req, res, next) {
  try {
    const result = await getUsage({
      context: { userId: req.user.id, member: req.member, workspace: req.workspace, requestId: req.requestId },
    });
    res.set('Cache-Control', 'no-store');
    success(res, result);
  } catch (err) { next(err); }
}

module.exports = { show };
