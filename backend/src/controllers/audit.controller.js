// src/controllers/audit.controller.js
//
// Thin HTTP adapter: validates the query, calls the service, and shapes
// the HTTP response (pagination envelope vs. CSV attachment headers).

const { paginate, success } = require('../utils/response');
const { getPagination } = require('../utils/pagination');
const { auditLogQuerySchema, auditLogExportQuerySchema } = require('../validators/workspace.validator');
const auditLogService = require('../services/audit_log.service');

async function getAuditLog(req, res, next) {
  try {
    const { workspaceId }           = req.params;
    const filters                   = auditLogQuerySchema.parse(req.query);
    const { page, perPage, offset } = getPagination(req.query);

    const { entries, count } = await auditLogService.getAuditLog({
      workspaceId, filters, page, perPage, offset,
      memberView: req.member?.role !== 'admin', // anything but admin gets the limited view
    });

    paginate(res, { entries }, count, page, perPage);
  } catch (err) { next(err); }
}

async function exportAuditLog(req, res, next) {
  try {
    const { workspaceId }   = req.params;
    const { limit, ...filters } = auditLogExportQuerySchema.parse(req.query);

    const { csv, total, exported, truncated } = await auditLogService.exportAuditLogCsv({
      workspaceId, filters, limit,
    });

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="audit-log-${Date.now()}.csv"`);
    res.setHeader('X-Total-Count', String(total));
    res.setHeader('X-Exported-Count', String(exported));
    res.setHeader('X-Truncated', truncated ? 'true' : 'false');
    res.status(200).send(csv);
  } catch (err) { next(err); }
}

async function getAuditActions(req, res, next) {
  try {
    success(res, { actions: auditLogService.getAuditActions({ memberView: req.member?.role !== 'admin' }) });
  } catch (err) { next(err); }
}

async function getAuditActors(req, res, next) {
  try {
    const actors = await auditLogService.getAuditActors({ workspaceId: req.params.workspaceId });
    success(res, { actors });
  } catch (err) { next(err); }
}

module.exports = {
  getAuditLog,
  exportAuditLog,
  getAuditActions,
  getAuditActors,
};
