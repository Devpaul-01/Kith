const { success } = require('../../utils/response');
const audit = require('../../services/audit.service');
const { decideProposal, confirmProposal, getProposalStatus, checkProposal } = require('../services/proposal.service');
const { recordAgentFailure } = require('../services/failure-log.service');
const { emptyApprovalSchema, secondaryConfirmationSchema, proposalIdSchema } = require('../validators/proposal.validator');

async function failed(err, req, next) {
  const id = proposalIdSchema.safeParse(req.params.proposalId);
  await recordAgentFailure({ source: 'card', err, req, proposalId: id.success ? id.data : null });
  next(err);
}

const decision = (action) => async (req, res, next) => {
  try {
    const result = await decideProposal({
      context: { userId: req.user.id, member: req.member, workspace: req.workspace, requestId: req.requestId },
      proposalId: proposalIdSchema.parse(req.params.proposalId), data: emptyApprovalSchema.parse(req.body),
      decision: action, actorCtx: audit.fromReq(req),
    });
    res.set('Cache-Control', 'no-store');
    success(res, result);
  } catch (err) { await failed(err, req, next); }
};

async function status(req, res, next) {
  try {
    const result = await getProposalStatus({
      context: { userId: req.user.id, member: req.member, workspace: req.workspace, requestId: req.requestId },
      proposalId: proposalIdSchema.parse(req.params.proposalId),
    });
    res.set('Cache-Control', 'no-store');
    success(res, result);
  } catch (err) { await failed(err, req, next); }
}

async function check(req, res, next) {
  try {
    emptyApprovalSchema.parse(req.body);
    const result = await checkProposal({
      context: { userId: req.user.id, member: req.member, workspace: req.workspace, requestId: req.requestId },
      proposalId: proposalIdSchema.parse(req.params.proposalId), actorCtx: audit.fromReq(req),
    });
    res.set('Cache-Control', 'no-store');
    success(res, result);
  } catch (err) { await failed(err, req, next); }
}

async function confirm(req, res, next) {
  try {
    const result = await confirmProposal({
      context: { userId: req.user.id, member: req.member, workspace: req.workspace, requestId: req.requestId },
      proposalId: proposalIdSchema.parse(req.params.proposalId), data: secondaryConfirmationSchema.parse(req.body),
      actorCtx: audit.fromReq(req),
    });
    res.set('Cache-Control', 'no-store');
    success(res, result);
  } catch (err) { await failed(err, req, next); }
}

module.exports = { approve: decision('approve'), reject: decision('reject'), confirm, status, check };
