const { createFakeBucket } = require('../../helpers/fakeStorage');

const mockBucket = {};
jest.mock('../../../src/config/supabase', () => ({ supabase: { storage: { from: () => mockBucket } } }));

const { withSignedFileUrls } = require('../../../src/services/storage.service');

const opts = { workspaceId: 'ws1', folder: 'covers/c1' };
const PATH = 'workspaces/ws1/covers/c1/1-a.jpg';
const PUBLIC = `https://x.supabase.co/storage/v1/object/public/${process.env.STORAGE_BUCKET_NAME || 'kith-files'}/${PATH}`;

beforeEach(() => {
  Object.assign(mockBucket, createFakeBucket().bucket, {
    createSignedUrls: jest.fn(async (paths) => ({
      data: paths.map((p) => ({ signedUrl: `https://signed/${p}`, error: null })), error: null,
    })),
  });
});

test('replaces a stored public link with a signed one', async () => {
  const [file] = await withSignedFileUrls([{ path: PATH, url: PUBLIC }], opts);
  expect(file.url).toBe(`https://signed/${PATH}`);
});

test('signs older rows that only hold a URL', async () => {
  const [file] = await withSignedFileUrls([{ url: PUBLIC, name: 'a.jpg' }], opts);
  expect(file).toMatchObject({ url: `https://signed/${PATH}`, path: PATH, name: 'a.jpg' });
});

test('never signs a file from another folder', async () => {
  const [file] = await withSignedFileUrls([{ path: 'workspaces/ws2/covers/c1/1-a.jpg' }], opts);
  expect(file.url).toBeNull();
});

test('gives null links instead of failing when Storage is down', async () => {
  mockBucket.createSignedUrls = async () => ({ data: null, error: { message: 'down' } });
  const [file] = await withSignedFileUrls([{ path: PATH, url: PUBLIC }], opts);
  expect(file.url).toBeNull();
});
