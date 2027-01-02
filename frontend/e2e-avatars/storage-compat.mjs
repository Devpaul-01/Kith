// LOCAL TEST SHIM (known @supabase/lite gaps) in front of `@supabase/lite` (docs/e2e-local-setup.md). Lite's experimental
// Storage returns signed URLs as `{ signedUrl: "/storage/v1/..." }`; hosted Supabase (what
// supabase-js expects) returns `url` / `signedURL` relative to `/storage/v1`. Only those
// response bodies are rewritten; everything else is passed through untouched.
import http from 'node:http';

const PORT = Number(process.env.COMPAT_PORT || 54320);
const TARGET = Number(process.env.LITE_PORT || 54321);
const strip = (u) => u && u.replace(/^\/storage\/v1/, '');
// Lite also treats a partial unique index as one-to-one and embeds an object where PostgREST
// returns an array (the doc's "relationship-embedding" gap). Restore the array shape.
const asArrays = (v) => {
  if (Array.isArray(v)) return v.map(asArrays);
  if (!v || typeof v !== 'object') return v;
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === 'contributor_targets' && !Array.isArray(x) ? (x ? [x] : []) : asArrays(x)]));
};
const fix = (item) => (item?.signedUrl ? { ...item, url: strip(item.signedUrl), signedURL: strip(item.signedUrl) } : item);

// Lite has no batch signing (`createSignedUrls`), so sign each path with its single-object route.
const BATCH_SIGN = /^\/storage\/v1\/object\/sign\/[^/?]+$/;

async function signBatch(req, res) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const { paths, expiresIn } = JSON.parse(Buffer.concat(chunks).toString());
  const headers = { 'content-type': 'application/json' };
  for (const name of ['authorization', 'apikey']) if (req.headers[name]) headers[name] = req.headers[name];
  const rows = await Promise.all(paths.map(async (path) => {
    const r = await fetch(`http://127.0.0.1:${TARGET}${req.url}/${path}`, { method: 'POST', headers, body: JSON.stringify({ expiresIn }) });
    const body = await r.json();
    return r.ok ? { path, error: null, signedURL: strip(body.signedUrl ?? body.signedURL) } : { path, error: 'Object not found', signedURL: null };
  }));
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify(rows));
}

http.createServer((req, res) => {
  if (req.method === 'POST' && BATCH_SIGN.test(req.url)) return void signBatch(req, res).catch((e) => { res.writeHead(502); res.end(e.message); });
  const upstream = http.request({ host: '127.0.0.1', port: TARGET, path: req.url, method: req.method, headers: req.headers }, (r) => {
    const signing = req.method === 'POST' && req.url.startsWith('/storage/v1/object/') && req.url.includes('sign/');
    const embeds = req.url.startsWith('/rest/v1/') && req.url.includes('contributor_targets');
    if (!signing && !embeds) { res.writeHead(r.statusCode, r.headers); return r.pipe(res); }
    const chunks = [];
    r.on('data', (c) => chunks.push(c));
    r.on('end', () => {
      let body = Buffer.concat(chunks).toString();
      try { const json = JSON.parse(body); body = JSON.stringify(embeds ? asArrays(json) : Array.isArray(json) ? json.map(fix) : fix(json)); } catch { /* not JSON */ }
      const headers = { ...r.headers, 'content-length': Buffer.byteLength(body) };
      delete headers['transfer-encoding'];
      res.writeHead(r.statusCode, headers);
      res.end(body);
    });
  });
  upstream.on('error', (e) => { res.writeHead(502); res.end(e.message); });
  req.pipe(upstream);
}).listen(PORT, () => console.log(`storage compat shim on ${PORT} -> ${TARGET}`));
