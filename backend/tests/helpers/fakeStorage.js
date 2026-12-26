// tests/helpers/fakeStorage.js
//
// An in-memory stand-in for ONE Supabase Storage bucket. It models only the
// calls storage.service.js makes (createSignedUploadUrl, createSignedUrl,
// download, remove, list). It is NOT Supabase: signed-URL format, expiry and
// bucket permissions are not emulated, so tests using it prove our logic, not
// Supabase's behaviour.

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);
const HTML = Buffer.from('<html><script>alert(1)</script></html>');

function createFakeBucket() {
  const objects = new Map();
  const errors = {}; // method -> message, to force a failure
  const calls = { remove: [] };
  const fail = (method) => (errors[method] ? { data: null, error: { message: errors[method] } } : null);

  const bucket = {
    createSignedUploadUrl: async (path) =>
      fail('createSignedUploadUrl') || { data: { signedUrl: `https://storage.test/upload/${path}` }, error: null },
    createSignedUrl: async (path, ttl) =>
      fail('createSignedUrl')
      || (objects.has(path)
        ? { data: { signedUrl: `https://storage.test/sign/${path}?ttl=${ttl}` }, error: null }
        : { data: null, error: { message: 'Object not found' } }),
    download: async (path) =>
      fail('download')
      || (objects.has(path)
        ? { data: { arrayBuffer: async () => Uint8Array.from(objects.get(path)).buffer }, error: null }
        : { data: null, error: { message: 'Object not found' } }),
    remove: async (paths) => {
      calls.remove.push(paths);
      if (fail('remove')) return fail('remove');
      paths.forEach((p) => objects.delete(p));
      return { data: paths.map((name) => ({ name })), error: null };
    },
    list: async (folder) => {
      if (fail('list')) return fail('list');
      const prefix = `${folder}/`;
      const names = [...objects.keys()].filter((p) => p.startsWith(prefix) && !p.slice(prefix.length).includes('/'))
        .map((p) => ({ name: p.slice(prefix.length) }));
      return { data: names, error: null };
    },
  };

  return {
    from: () => bucket,
    put: (path, bytes = PNG) => objects.set(path, Buffer.from(bytes)),
    has: (path) => objects.has(path),
    paths: () => [...objects.keys()].sort(),
    failNext: (method, message = 'storage down') => { errors[method] = message; },
    heal: () => { for (const k of Object.keys(errors)) delete errors[k]; },
    calls,
  };
}

module.exports = { createFakeBucket, PNG, JPEG, HTML };
