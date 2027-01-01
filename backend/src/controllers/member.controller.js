// src/controllers/member.controller.js
//
// Member CRUD/profile/engagement logic lives in services/member.service.js.

const { getFilter } = require('../utils/queryFilter');
const { withMemberAvatars, withMemberAvatar } = require('../services/avatar.service');
const { success } = require('../utils/response');
const { createMemberSchema, updateMemberSchema } = require('../validators/workspace.validator');
const audit = require('../services/audit.service');
const memberService = require('../services/member.service');

async function listMembers(req, res, next) {
  try {
    const { workspaceId }     = req.params;
    const isAdmin             = req.member.role === 'admin';
    const { search }          = req.query;
    const filterRole          = getFilter(req.query, 'role');
    const filterProxy         = getFilter(req.query, 'is_proxy');

    const result = await memberService.listMembers({
      workspaceId, isAdmin, viewerMemberId: req.member.id, search, filterRole, filterProxy, sortQuery: req.query,
    });

    const members = await withMemberAvatars(workspaceId, result.members, { id: 'avatar_url' });
    success(res, { ...result, members });
  } catch (err) { next(err); }
}

async function createMember(req, res, next) {
  try {
    const data            = createMemberSchema.parse(req.body);
    const { workspaceId } = req.params;
    const member = await memberService.createMember({ workspaceId, data, actorCtx: audit.fromReq(req) });
    success(res, { member }, 201);
  } catch (err) { next(err); }
}

async function getMember(req, res, next) {
  try {
    const { workspaceId, memberId } = req.params;
    const isAdmin = req.member.role === 'admin';
    const member = await memberService.getMember({ workspaceId, memberId, isAdmin, viewerMemberId: req.member.id });
    // proxy_managed_by is only present for viewers allowed to know who manages a proxy.
    const withPictures = await withMemberAvatars(workspaceId, [member], { id: 'avatar_url', proxy_managed_by: 'proxy_manager_avatar_url' });
    success(res, { member: withPictures[0] });
  } catch (err) { next(err); }
}

async function updateMember(req, res, next) {
  try {
    const data                      = updateMemberSchema.parse(req.body);
    const { workspaceId, memberId } = req.params;
    const isAdmin                   = req.member.role === 'admin';

    const member = await memberService.updateMember({
      workspaceId, memberId, data, isAdmin, actorMemberId: req.member.id, actorCtx: audit.fromReq(req),
    });

    success(res, { member });
  } catch (err) { next(err); }
}

async function deleteMember(req, res, next) {
  try {
    const { workspaceId, memberId } = req.params;
    const { force }                 = req.query;

    await memberService.deleteMember({
      workspaceId, memberId,
      callerMemberId: req.member.id,
      force,
      workspaceName: req.workspace?.name,
      actorCtx: audit.fromReq(req),
    });

    success(res, { message: 'Member removed.' });
  } catch (err) { next(err); }
}

async function getProfileHistory(req, res, next) {
  try {
    const { workspaceId, memberId } = req.params;
    const history = await memberService.getProfileHistory({ workspaceId, memberId });
    success(res, { history: await withMemberAvatars(workspaceId, history, { changed_by: 'changed_by_avatar_url' }) });
  } catch (err) { next(err); }
}

async function getContributionSummary(req, res, next) {
  try {
    const { workspaceId, memberId } = req.params;
    const result = await memberService.getContributionSummary({ workspaceId, memberId, timezone: req.workspace?.timezone });
    success(res, result);
  } catch (err) { next(err); }
}

async function getMemberEngagement(req, res, next) {
  try {
    const { workspaceId } = req.params;
    const members = await memberService.getMemberEngagement({ workspaceId, timezone: req.workspace?.timezone });
    success(res, { members: await withMemberAvatars(workspaceId, members, { member_id: 'avatar_url' }) });
  } catch (err) { next(err); }
}

module.exports = {
  listMembers,
  createMember,
  getMember,
  updateMember,
  deleteMember,
  getProfileHistory,
  getContributionSummary,
  getMemberEngagement,
};
