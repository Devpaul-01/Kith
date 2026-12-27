// src/controllers/milestone.controller.js
//
// Timeline/milestone logic lives in services/milestone.service.js.

const { noContent, success } = require('../utils/response');
const { createMilestoneSchema, updateMilestoneSchema, uploadFileSchema, confirmProofSchema, timelineQuerySchema } = require('../validators/ledger.validator');
const milestoneService = require('../services/milestone.service');
const audit = require('../services/audit.service');
const { AUDIT_ACTIONS } = require('../constants/audit-actions');
const { ALLOWED_TYPES } = require('../constants/file-types');
const { ValidationError } = require('../utils/errors');

// Best-effort, like every other audit write: audit.log never throws, so a failed
// audit insert cannot turn a committed change into an error response.
const record = (req, action, targetId, metadata) =>
  audit.log({ ...audit.fromReq(req), action, targetType: 'milestone', targetId, metadata });

async function getTimeline(req, res, next) {
  try {
    const { workspaceId } = req.params;
    const query = timelineQuerySchema.parse(req.query);
    const result = await milestoneService.getTimeline({
      workspaceId,
      limit: query.limit,
      before: query.before,
      beforeContainer: query.before_container,
      beforeMilestone: query.before_milestone,
    });
    success(res, result);
  } catch (err) { next(err); }
}

async function createMilestone(req, res, next) {
  try {
    const data            = createMilestoneSchema.parse(req.body);
    const { workspaceId } = req.params;
    const milestone = await milestoneService.createMilestone({
      workspaceId,
      title: data.title,
      milestone_date: data.milestone_date,
      description: data.description,
      milestone_type: data.milestone_type,
      actorMemberId: req.member.id,
    });
    await record(req, AUDIT_ACTIONS.MILESTONE_CREATED, milestone.id, { title: milestone.title });
    success(res, { milestone }, 201);
  } catch (err) { next(err); }
}

async function getMilestone(req, res, next) {
  try {
    const { workspaceId, milestoneId } = req.params;
    const milestone = await milestoneService.getMilestone({ workspaceId, milestoneId });
    success(res, { milestone });
  } catch (err) { next(err); }
}

async function updateMilestone(req, res, next) {
  try {
    const data                         = updateMilestoneSchema.parse(req.body);
    const { workspaceId, milestoneId } = req.params;
    const milestone = await milestoneService.updateMilestone({ workspaceId, milestoneId, data });
    const fields = Object.keys(data).filter((k) => data[k] !== undefined);
    if (fields.length) await record(req, AUDIT_ACTIONS.MILESTONE_UPDATED, milestone.id, { title: milestone.title, fields });
    success(res, { milestone });
  } catch (err) { next(err); }
}

async function deleteMilestone(req, res, next) {
  try {
    const { workspaceId, milestoneId } = req.params;
    const deleted = await milestoneService.deleteMilestone({ workspaceId, milestoneId });
    await record(req, AUDIT_ACTIONS.MILESTONE_DELETED, deleted.id, { title: deleted.title });
    noContent(res);
  } catch (err) { next(err); }
}

async function getMilestonePhotoUploadUrl(req, res, next) {
  try {
    const data                         = uploadFileSchema.parse(req.body);
    const { workspaceId, milestoneId } = req.params;
    const result = await milestoneService.getMilestonePhotoUploadUrl({
      workspaceId, milestoneId,
      filename: data.filename, contentType: data.content_type, fileSize: data.file_size,
    });
    success(res, result);
  } catch (err) { next(err); }
}

async function confirmMilestonePhoto(req, res, next) {
  try {
    const data                         = confirmProofSchema.parse(req.body);
    const { workspaceId, milestoneId } = req.params;
    if (!ALLOWED_TYPES.milestone_photo.includes(data.mime_type)) {
      throw new ValidationError('That file type is not allowed for milestone photos', 'mime_type');
    }
    const milestone = await milestoneService.confirmMilestonePhoto({
      workspaceId, milestoneId, filePayload: data, actorMemberId: req.member.id,
    });
    await record(req, AUDIT_ACTIONS.MILESTONE_PHOTO_ADDED, milestone.id, { title: milestone.title });
    success(res, { milestone });
  } catch (err) { next(err); }
}

module.exports = {
  getTimeline,
  createMilestone,
  getMilestone,
  updateMilestone,
  deleteMilestone,
  getMilestonePhotoUploadUrl,
  confirmMilestonePhoto,
};
