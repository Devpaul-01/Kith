// tests/unit/controllers/audit.controller.test.js
jest.mock('../../../src/services/audit_log.service');

const { ZodError } = require('zod');
const auditLogService = require('../../../src/services/audit_log.service');
const ctrl = require('../../../src/controllers/audit.controller');
const { mockReq, mockRes } = require('../../helpers/mockReqRes');

const WS = '11111111-1111-4111-8111-111111111111';
const run = async (fn, req) => {
  const res = mockRes();
  const next = jest.fn();
  await fn(req, res, next);
  return { res, next };
};
const headersSet = (res) => Object.fromEntries(res.setHeader.mock.calls);

describe('controllers/audit.controller', () => {
  beforeEach(() => jest.clearAllMocks());

  describe('getAuditLog', () => {
    it('passes validated filters and pagination to the service', async () => {
      auditLogService.getAuditLog.mockResolvedValue({ entries: [], count: 0 });

      const { next } = await run(ctrl.getAuditLog, mockReq({ params: { workspaceId: WS }, query: { page: '2', per_page: '10', from: '2026-03-10', action: '' } }));

      expect(next).not.toHaveBeenCalled();
      expect(auditLogService.getAuditLog).toHaveBeenCalledWith(expect.objectContaining({
        workspaceId: WS, page: 2, perPage: 10, offset: 10,
        filters: expect.objectContaining({ from: '2026-03-10', action: undefined }),
      }));
    });

    it('an invalid filter becomes a validation error (400) and never reaches the service', async () => {
      const { next } = await run(ctrl.getAuditLog, mockReq({ params: { workspaceId: WS }, query: { actor_member_id: 'not-a-uuid' } }));

      expect(next).toHaveBeenCalledWith(expect.any(ZodError));
      expect(auditLogService.getAuditLog).not.toHaveBeenCalled();
    });
  });

  describe('exportAuditLog', () => {
    const query = { from: '2026-03-10', limit: '500' };

    it('sends the CSV with the truncation headers (ACT-04)', async () => {
      auditLogService.exportAuditLogCsv.mockResolvedValue({ csv: 'a,b', total: 1200, exported: 500, truncated: true });

      const { res } = await run(ctrl.exportAuditLog, mockReq({ params: { workspaceId: WS }, query }));

      expect(auditLogService.exportAuditLogCsv).toHaveBeenCalledWith({ workspaceId: WS, filters: expect.objectContaining({ from: '2026-03-10' }), limit: 500 });
      const h = headersSet(res);
      expect(h['Content-Type']).toBe('text/csv');
      expect(h['Content-Disposition']).toMatch(/^attachment; filename="audit-log-\d+\.csv"$/);
      expect(h['X-Total-Count']).toBe('1200');
      expect(h['X-Exported-Count']).toBe('500');
      expect(h['X-Truncated']).toBe('true');
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.send).toHaveBeenCalledWith('a,b');
    });

    it('says X-Truncated: false for a complete export', async () => {
      auditLogService.exportAuditLogCsv.mockResolvedValue({ csv: 'h', total: 0, exported: 0, truncated: false });

      const { res } = await run(ctrl.exportAuditLog, mockReq({ params: { workspaceId: WS }, query: {} }));

      expect(headersSet(res)['X-Truncated']).toBe('false');
    });

    it('does not pass the limit into the filters', async () => {
      auditLogService.exportAuditLogCsv.mockResolvedValue({ csv: 'h', total: 0, exported: 0, truncated: false });

      await run(ctrl.exportAuditLog, mockReq({ params: { workspaceId: WS }, query }));

      expect(auditLogService.exportAuditLogCsv.mock.calls[0][0].filters).not.toHaveProperty('limit');
    });

    it.each(['abc', '0', '-5', '50001'])('limit=%s is a validation error (400), not an empty or unbounded export', async (limit) => {
      const { next, res } = await run(ctrl.exportAuditLog, mockReq({ params: { workspaceId: WS }, query: { limit } }));

      expect(next).toHaveBeenCalledWith(expect.any(ZodError));
      expect(res.send).not.toHaveBeenCalled();
      expect(auditLogService.exportAuditLogCsv).not.toHaveBeenCalled();
    });

    it('a bad filter on export is a validation error, like the list endpoint', async () => {
      const { next } = await run(ctrl.exportAuditLog, mockReq({ params: { workspaceId: WS }, query: { from: 'garbage' } }));

      expect(next).toHaveBeenCalledWith(expect.any(ZodError));
    });

    it('forwards a service failure to the error handler instead of sending a file', async () => {
      const boom = new Error('db down');
      auditLogService.exportAuditLogCsv.mockRejectedValue(boom);

      const { next, res } = await run(ctrl.exportAuditLog, mockReq({ params: { workspaceId: WS }, query: {} }));

      expect(next).toHaveBeenCalledWith(boom);
      expect(res.send).not.toHaveBeenCalled();
    });
  });

  describe('filter sources', () => {
    it('getAuditActions returns { actions }', async () => {
      auditLogService.getAuditActions.mockReturnValue([{ value: 'a.b', label: 'A B' }]);

      const { res } = await run(ctrl.getAuditActions, mockReq({ params: { workspaceId: WS } }));

      expect(res.json).toHaveBeenCalledWith({ data: { actions: [{ value: 'a.b', label: 'A B' }] } });
    });

    it('getAuditActors is scoped to the workspace from the route', async () => {
      auditLogService.getAuditActors.mockResolvedValue([{ id: 'm1', display_name: 'A', removed: false }]);

      const { res } = await run(ctrl.getAuditActors, mockReq({ params: { workspaceId: WS } }));

      expect(auditLogService.getAuditActors).toHaveBeenCalledWith({ workspaceId: WS });
      expect(res.json).toHaveBeenCalledWith({ data: { actors: [{ id: 'm1', display_name: 'A', removed: false }] } });
    });
  });
});
