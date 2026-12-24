// tests/unit/middleware/uuidParams.test.js
const { uuidParams } = require('../../../src/middleware/uuidParams');
const { NotFoundError } = require('../../../src/utils/errors');

const UUID = '33333333-3333-4333-8333-333333333333';

function captureHandlers(names) {
  const handlers = {};
  const router = { param: (name, fn) => { handlers[name] = fn; } };
  uuidParams(router, names);
  return handlers;
}

describe('middleware/uuidParams', () => {
  it('registers one router.param handler per name', () => {
    expect(Object.keys(captureHandlers(['entryId', 'taskId']))).toEqual(['entryId', 'taskId']);
  });

  it('lets a valid UUID through', () => {
    const next = jest.fn();
    captureHandlers(['entryId']).entryId({}, {}, next, UUID);
    expect(next).toHaveBeenCalledWith();
  });

  it('hands later code the lower-case spelling of the id (audit F-21)', () => {
    const req = { params: { entryId: 'ABCDEF00-0000-4000-8000-00000000000A' } };
    captureHandlers(['entryId']).entryId(req, {}, jest.fn(), req.params.entryId);
    expect(req.params.entryId).toBe('abcdef00-0000-4000-8000-00000000000a');
  });

  it.each(['undefined', 'not-a-uuid', '123', '', "' OR 1=1 --", `${UUID}x`])('turns %j into a 404 instead of letting it reach Postgres', (bad) => {
    const next = jest.fn();
    captureHandlers(['entryId']).entryId({}, {}, next, bad);
    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0][0]).toBeInstanceOf(NotFoundError);
  });
});
