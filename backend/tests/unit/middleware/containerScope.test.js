// tests/unit/middleware/containerScope.test.js
jest.mock('../../../src/config/supabase', () => {
  const { mockSupabase: createMock } = require('../../mocks/supabase.mock');
  const instance = createMock();
  return { supabaseAdmin: instance.client, supabase: instance.client, supabaseAuth: instance.client, __mockInstance: instance };
});
jest.mock('../../../src/utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));

const { requireContainerInWorkspace } = require('../../../src/middleware/containerScope');
const { NotFoundError } = require('../../../src/utils/errors');
const { mockReq, mockNext } = require('../../helpers/mockReqRes');
const mockSupabaseInstance = require('../../../src/config/supabase').__mockInstance;

const WS_A = '11111111-1111-4111-8111-111111111111';
const CONTAINER_OF_B = '33333333-3333-4333-8333-333333333333';

const run = async (req, id) => {
  const next = mockNext();
  await requireContainerInWorkspace(req, {}, next, id);
  return next;
};

describe('middleware/containerScope — requireContainerInWorkspace', () => {
  beforeEach(() => mockSupabaseInstance.reset());

  it('lets the request through when the container belongs to the URL\'s workspace', async () => {
    mockSupabaseInstance.mockNextResponse({ data: { id: CONTAINER_OF_B }, error: null });
    const next = await run(mockReq({ params: { workspaceId: WS_A } }), CONTAINER_OF_B);
    expect(next).toHaveBeenCalledWith();
  });

  it('looks the container up by BOTH id and the URL\'s workspace', async () => {
    mockSupabaseInstance.mockNextResponse({ data: { id: CONTAINER_OF_B }, error: null });
    await run(mockReq({ params: { workspaceId: WS_A } }), CONTAINER_OF_B);

    const eqs = mockSupabaseInstance.getCalls().filter((c) => c.method === 'eq').map((c) => [c.args[0], c.args[1]]);
    expect(eqs).toEqual(expect.arrayContaining([['id', CONTAINER_OF_B], ['workspace_id', WS_A]]));
  });

  it('SECURITY: another workspace\'s container is a 404, indistinguishable from one that does not exist (no existence leak)', async () => {
    // the lookup is scoped by workspace, so a container of workspace B yields no row for workspace A
    mockSupabaseInstance.mockNextResponse({ data: null, error: null });
    const next = await run(mockReq({ params: { workspaceId: WS_A } }), CONTAINER_OF_B);

    expect(next).toHaveBeenCalledWith(expect.any(NotFoundError));
    expect(next.mock.calls[0][0].message).toBe('Container not found');
  });

  it('does not exclude soft-deleted containers (the restore endpoint must still work)', async () => {
    mockSupabaseInstance.mockNextResponse({ data: { id: CONTAINER_OF_B }, error: null });
    await run(mockReq({ params: { workspaceId: WS_A } }), CONTAINER_OF_B);
    expect(mockSupabaseInstance.getCalls().some((c) => c.args?.[0] === 'deleted_at')).toBe(false);
  });

  it('a malformed id is a 404 without touching the database (keeps the old invalid-uuid guard)', async () => {
    const next = await run(mockReq({ params: { workspaceId: WS_A } }), 'not-a-uuid');
    expect(next).toHaveBeenCalledWith(expect.any(NotFoundError));
    expect(mockSupabaseInstance.getCalls()).toHaveLength(0);
  });

  it('a database error is passed on as an error (never silently allowed through)', async () => {
    mockSupabaseInstance.mockNextResponse({ data: null, error: { message: 'connection reset' } });
    const next = await run(mockReq({ params: { workspaceId: WS_A } }), CONTAINER_OF_B);

    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0][0]).toBeInstanceOf(Error);
    expect(next.mock.calls[0][0]).not.toBeInstanceOf(NotFoundError);
  });

  it('fails closed when the workspace id is missing from the request', async () => {
    const next = await run(mockReq({ params: {} }), CONTAINER_OF_B);
    expect(next).toHaveBeenCalledWith(expect.any(NotFoundError));
    expect(mockSupabaseInstance.getCalls()).toHaveLength(0);
  });
});
