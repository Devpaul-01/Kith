// src/controllers/dispute.controller.js
//
// Dispute lifecycle logic lives in services/dispute.service.js.

const { withMemberAvatars, withMemberAvatar } = require('../services/avatar.service');
const { success, paginate } = require('../utils/response');
const {
  createDisputeSchema, addDisputeNoteSchema, resolveDisputeSchema, listDisputesQuerySchema,
} = require('../validators/ledger.validator');
const audit = require('../services/audit.service');
const { getPagination } = require('../utils/pagination');
const disputeService = require('../services/dispute.service');

const DISPUTE_PEOPLE = { raised_by: 'raised_by_avatar_url', resolved_by: 'resolved_by_avatar_url' };

/** A dispute with pictures for the people on it and on each of its notes. */
async function withDisputePictures(workspaceId, dispute) {
  if (!dispute) return dispute;
  const people = await withMemberAvatar(workspaceId, dispute, DISPUTE_PEOPLE);
  if (!Array.isArray(dispute.notes)) return people;
  return { ...people, notes: await withMemberAvatars(workspaceId, dispute.notes, { author_id: 'avatar_url' }) };
}

async function sendDisputePage(req, res, raisedBy) {
  const { workspaceId } = req.params;
  const { status } = listDisputesQuerySchema.parse(req.query);
  const { page, perPage, offset } = getPagination(req.query);

  const { disputes, count } = await disputeService.listDisputes({
    workspaceId, statusFilter: status, raisedBy, perPage, offset,
  });

  paginate(res, { disputes: await withMemberAvatars(workspaceId, disputes, DISPUTE_PEOPLE) }, count, page, perPage);
}

// Admin: every dispute in the workspace.
async function listDisputes(req, res, next) {
  try {
    await sendDisputePage(req, res);
  } catch (err) { next(err); }
}

// Any member: only the disputes they raised.
async function listMyDisputes(req, res, next) {
  try {
    await sendDisputePage(req, res, req.member.id);
  } catch (err) { next(err); }
}

async function getDispute(req, res, next) {
  try {
    const { workspaceId, disputeId } = req.params;
    const result = await disputeService.getDispute({
      workspaceId, disputeId,
      isAdmin: req.member.role === 'admin',
      callerId: req.member.id,
    });
    success(res, {
      ...result,
      dispute: await withDisputePictures(workspaceId, result.dispute),
      entry: await withMemberAvatar(workspaceId, result.entry, { contributor_id: 'contributor_avatar_url' }),
    });
  } catch (err) { next(err); }
}

async function raiseDispute(req, res, next) {
  try {
    const data                                  = createDisputeSchema.parse(req.body);
    const { workspaceId, containerId, entryId } = req.params;

    const result = await disputeService.raiseDispute({
      workspaceId, containerId, entryId,
      reason: data.reason,
      callerId: req.member.id,
      isAdmin: req.member.role === 'admin',
      actorDisplayName: req.member.displayName,
      actorCtx: audit.fromReq(req),
    });

    success(res, result, 201);
  } catch (err) { next(err); }
}

async function addDisputeNote(req, res, next) {
  try {
    const data                       = addDisputeNoteSchema.parse(req.body);
    const { workspaceId, disputeId } = req.params;

    const dispute = await disputeService.addDisputeNote({
      workspaceId, disputeId,
      note: data.note,
      isAdmin: req.member.role === 'admin',
      callerId: req.member.id,
    });

    success(res, { dispute: await withDisputePictures(workspaceId, dispute) });
  } catch (err) { next(err); }
}

async function resolveDispute(req, res, next) {
  try {
    const data                       = resolveDisputeSchema.parse(req.body);
    const { workspaceId, disputeId } = req.params;

    const dispute = await disputeService.resolveDispute({
      workspaceId, disputeId,
      resolutionNote: data.resolution_note,
      outcome: data.outcome,
      resolvedByMemberId: req.member.id,
      actorCtx: audit.fromReq(req),
    });

    success(res, { dispute: await withDisputePictures(workspaceId, dispute) });
  } catch (err) { next(err); }
}

module.exports = { listDisputes, listMyDisputes, getDispute, raiseDispute, addDisputeNote, resolveDispute };
