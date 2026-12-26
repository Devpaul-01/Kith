// Regression tests for the Timeline audit findings that are easiest to prove with
// injected failures: TL-02, TL-07, TL-10, TL-11.
jest.mock('../../../src/config/supabase', () => {
  const { mockSupabase } = require('../../mocks/supabase.mock');
  const instance = mockSupabase();
  return { supabaseAdmin: instance.client, supabase: instance.client, supabaseAuth: instance.client, __mock: instance };
});
jest.mock('../../../src/utils/logger', () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../../../src/services/dashboard-cache.service', () => ({ invalidateDashboard: jest.fn() }));
jest.mock('../../../src/services/storage.service', () => ({
  ...jest.requireActual('../../../src/services/storage.service'),
  generateDownloadUrls: jest.fn(),
  generateUploadUrl: jest.fn(),
}));

const db = require('../../../src/config/supabase').__mock;
const logger = require('../../../src/utils/logger');
const storage = require('../../../src/services/storage.service');
const service = require('../../../src/services/milestone.service');
const { withSignedPhotoUrls } = require('../../../src/services/milestone-photos.service');

const ws = 'ws-1';
const ids = { workspaceId: ws, milestoneId: 'm1' };
const failure = { data: null, error: { message: 'connection reset' } };
const ok = (data) => ({ data, error: null });

beforeEach(() => {
  db.reset();
  jest.clearAllMocks();
  storage.generateDownloadUrls.mockResolvedValue(new Map());
});

describe('TL-02: database errors are never reported as success or "empty"', () => {
  it.each([
    ['completed-event query', [failure, ok([])], () => service.getTimeline({ workspaceId: ws })],
    ['milestone query', [ok([]), failure], () => service.getTimeline({ workspaceId: ws })],
    ['single lookup', [failure], () => service.getMilestone(ids)],
    ['empty PATCH lookup', [failure], () => service.updateMilestone({ ...ids, data: {} })],
    ['update', [failure], () => service.updateMilestone({ ...ids, data: { title: 'x' } })],
    ['delete', [failure], () => service.deleteMilestone(ids)],
    ['create', [failure], () => service.createMilestone({ workspaceId: ws, title: 't' })],
  ])('%s failure rejects and is logged', async (_name, responses, run) => {
    responses.forEach((r) => db.mockNextResponse(r));
    await expect(run()).rejects.toThrow('connection reset');
    expect(logger.error).toHaveBeenCalled();
  });
});

describe('TL-07: photo URLs are signed on read', () => {
  const path = `workspaces/${ws}/milestones/m1/123-a.png`;

  it('signs bare paths in one batch and keeps absolute URLs', async () => {
    storage.generateDownloadUrls.mockResolvedValue(new Map([[path, 'https://signed.example/a']]));
    const [m] = await withSignedPhotoUrls(ws, [{ id: 'm1', photos: [{ url: path }, { url: 'https://old.example/b.png' }] }]);
    expect(m.photos.map((p) => p.url)).toEqual(['https://signed.example/a', 'https://old.example/b.png']);
    expect(storage.generateDownloadUrls).toHaveBeenCalledTimes(1);
  });

  it("never signs a path outside this milestone's folder", async () => {
    const foreign = 'workspaces/ws-2/milestones/m1/a.png';
    const [m] = await withSignedPhotoUrls(ws, [{ id: 'm1', photos: [{ url: foreign }, { url: `${path}/../x` }] }]);
    expect(storage.generateDownloadUrls).toHaveBeenCalledWith([]);
    expect(m.photos.every((p) => p.url === null && p.unavailable)).toBe(true);
  });

  it('marks photos unavailable and logs when signing as a whole fails', async () => {
    storage.generateDownloadUrls.mockRejectedValue(new Error('Storage error: down'));
    const [m] = await withSignedPhotoUrls(ws, [{ id: 'm1', photos: [{ url: path }] }]);
    expect(m.photos).toEqual([{ url: null, unavailable: true }]);
    expect(logger.error).toHaveBeenCalled();
  });
});

describe('TL-10: confirm accepts only a plain generated file name', () => {
  const prefix = `workspaces/${ws}/milestones/m1/`;
  it.each(['a.png?download=1', 'sub/dir/a.png', 'my photo (1).png', '%2e%2e%2fother.png', 'a.png#x', 'noextension', 'a.', '.hidden.png', 'a..png', ''])(
    'rejects "%s"', (name) => {
      expect(() => storage.assertStoredFileName(prefix + name, prefix)).toThrow();
    });
  it.each(['1766500000000-k3j9x.png', 'photo_1.jpeg', 'a-b.c.webp'])('accepts "%s"', (name) => {
    expect(() => storage.assertStoredFileName(prefix + name, prefix)).not.toThrow();
  });
});

describe('TL-11: no upload URL without a live milestone in this workspace', () => {
  it('does not ask Storage for a URL', async () => {
    db.mockNextResponse(ok(null));
    await expect(service.getMilestonePhotoUploadUrl({ ...ids, filename: 'a.png' })).rejects.toThrow('Milestone not found');
    expect(storage.generateUploadUrl).not.toHaveBeenCalled();
  });
});

describe('Redis outage', () => {
  it('a committed write still returns when cache invalidation never settles', async () => {
    const { invalidateDashboard } = require('../../../src/services/dashboard-cache.service');
    invalidateDashboard.mockReturnValueOnce(new Promise(() => {}));
    db.mockNextResponse(ok({ id: 'm1', title: 't' }));
    await expect(service.deleteMilestone(ids)).resolves.toEqual({ id: 'm1', title: 't' });
    expect(logger.warn).toHaveBeenCalledWith('Dashboard invalidation skipped', expect.any(Object));
  });
});
