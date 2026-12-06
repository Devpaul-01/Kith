// tests/unit/routes/containerScope.routes.test.js
//
// Drives the REAL container.routes.js (and its nested participants / ledger /
// tasks routers) over HTTP. Only controllers and the rate limiter are stubbed,
// so what is verified is the routing + the container-scope guard itself:
// a request for another workspace's container must never reach a controller.
jest.mock('../../../src/config/supabase', () => {
  const { mockSupabase: createMock } = require('../../mocks/supabase.mock');
  const instance = createMock();
  return { supabaseAdmin: instance.client, supabase: instance.client, supabaseAuth: instance.client, __mockInstance: instance };
});
jest.mock('../../../src/utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));

// Every controller function answers 200 {handled: "<name>"} so a test can see whether it was reached.
const handlerProxy = () => new Proxy({}, { get: (_t, name) => (req, res) => res.status(200).json({ handled: String(name) }) });
jest.mock('../../../src/controllers/container.controller',   () => handlerProxy());
jest.mock('../../../src/controllers/participant.controller', () => handlerProxy());
jest.mock('../../../src/controllers/ledger.controller',      () => handlerProxy());
jest.mock('../../../src/controllers/dispute.controller',     () => handlerProxy());
jest.mock('../../../src/controllers/task.controller',        () => handlerProxy());
jest.mock('../../../src/middleware/rateLimiter', () => new Proxy({}, { get: () => (req, res, next) => next() }));

const express = require('express');
const request = require('supertest');
const mockSupabaseInstance = require('../../../src/config/supabase').__mockInstance;
const { errorHandler } = require('../../../src/middleware/errorHandler');

const WS_A = '11111111-1111-4111-8111-111111111111';
const CONTAINER = '33333333-3333-4333-8333-333333333333';
const ID = '44444444-4444-4444-8444-444444444444';

function buildApp() {
  const app = express();
  app.use(express.json());
  // stands in for requireMembership: the caller is an ADMIN of workspace A
  // same mount point as workspace.routes.js: router.use('/containers', container.routes)
  app.use('/v1/workspaces/:workspaceId/containers', (req, res, next) => { req.member = { id: 'admin-a', role: 'admin' }; next(); },
    require('../../../src/routes/container.routes'));
  app.use(errorHandler);
  return app;
}

// Each is a real route under /:containerId, reached through a different (nested) router.
const base = `/v1/workspaces/${WS_A}/containers/${CONTAINER}`;
const ROUTES = [
  ['GET',  base],
  ['GET',  `${base}/participants`],
  ['POST', `${base}/participants`],
  ['GET',  `${base}/ledger`],
  ['GET',  `${base}/tasks`],
  ['GET',  `${base}/cycles`],
  ['POST', `${base}/cycles/${ID}/override`],
  ['POST', `${base}/restore`],
];

describe('routes — container scope guard (container must belong to the URL\'s workspace)', () => {
  beforeEach(() => mockSupabaseInstance.reset());

  it.each(ROUTES)('SECURITY: %s %s with another workspace\'s container => 404, controller never reached', async (method, url) => {
    mockSupabaseInstance.mockNextResponse({ data: null, error: null }); // not in workspace A

    const res = await request(buildApp())[method.toLowerCase()](url).send({});

    expect(res.status).toBe(404);
    expect(res.body.handled).toBeUndefined();
  });

  it.each(ROUTES)('%s %s with the workspace\'s own container => reaches the controller', async (method, url) => {
    mockSupabaseInstance.mockNextResponse({ data: { id: CONTAINER }, error: null });

    const res = await request(buildApp())[method.toLowerCase()](url).send({});

    expect(res.status).toBe(200);
    expect(res.body.handled).toBeDefined();
  });

  it('checks the container once per request, scoped to the URL\'s workspace', async () => {
    mockSupabaseInstance.mockNextResponse({ data: { id: CONTAINER }, error: null });
    await request(buildApp()).get(`${base}/participants`);

    const eqs = mockSupabaseInstance.getCalls().filter((c) => c.method === 'eq').map((c) => [c.args[0], c.args[1]]);
    expect(eqs).toEqual(expect.arrayContaining([['id', CONTAINER], ['workspace_id', WS_A]]));
    expect(mockSupabaseInstance.getCalls().filter((c) => c.method === 'from')).toHaveLength(1);
  });

  it('listing containers (no :containerId) is unaffected and makes no extra query', async () => {
    const res = await request(buildApp()).get(`/v1/workspaces/${WS_A}/containers`);
    expect(res.status).toBe(200);
    expect(mockSupabaseInstance.getCalls()).toHaveLength(0);
  });

  it('a malformed container id is a 404 with no database query', async () => {
    const res = await request(buildApp()).get(`/v1/workspaces/${WS_A}/containers/not-a-uuid/participants`);
    expect(res.status).toBe(404);
    expect(mockSupabaseInstance.getCalls()).toHaveLength(0);
  });
});
