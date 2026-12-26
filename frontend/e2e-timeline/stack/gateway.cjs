// Stand-in for Supabase's public endpoints during E2E:
//   /rest/v1/*    -> the local PostgREST
//   /storage/v1/* -> an in-memory PRIVATE bucket: objects are readable only through
//                    a signed, expiring token. This is not real Supabase Storage.
const http = require('http');
const crypto = require('crypto');

let signingDown = false; // toggled by a test to simulate a Storage signing outage
const objects = new Map();
const tokens = new Map();
const sign = (key, seconds) => {
  const token = crypto.randomBytes(16).toString('hex');
  tokens.set(token, { key, expires: Date.now() + seconds * 1000 });
  return token;
};
const valid = (token, key) => tokens.get(token)?.key === key && tokens.get(token).expires > Date.now();
const read = (req) => new Promise((resolve) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => resolve(Buffer.concat(chunks)));
});
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET,PUT,POST,DELETE,OPTIONS', 'access-control-allow-headers': '*' };
const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json', ...cors }); res.end(JSON.stringify(body)); };

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname.startsWith('/rest/v1')) {
    const upstream = http.request({ host: 'localhost', port: 3002, path: req.url.slice('/rest/v1'.length), method: req.method, headers: req.headers }, (r) => {
      res.writeHead(r.statusCode, r.headers);
      r.pipe(res);
    });
    upstream.on('error', (e) => json(res, 502, { message: e.message }));
    return req.pipe(upstream);
  }
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
  if (url.pathname === '/__signing' && req.method === 'POST') {
    signingDown = url.searchParams.get('down') === '1';
    return json(res, 200, { down: signingDown });
  }

  const path = decodeURIComponent(url.pathname.replace('/storage/v1/object/', ''));
  let m;
  if ((m = /^upload\/sign\/([^/]+)\/(.+)$/.exec(path))) {
    const key = `${m[1]}/${m[2]}`;
    if (req.method === 'POST') return json(res, 200, { url: `/object/upload/sign/${key}?token=${sign(key, 900)}` });
    if (!valid(url.searchParams.get('token'), key)) return json(res, 400, { message: 'bad token' });
    let body = await read(req);
    // supabase-js style uploads may be multipart; the app PUTs raw bytes.
    objects.set(key, { body, type: req.headers['content-type'] });
    return json(res, 200, { Key: key });
  }
  if ((m = /^sign\/([^/]+)$/.exec(path)) && req.method === 'POST') {
    const { paths, expiresIn } = JSON.parse(await read(req));
    if (signingDown) return json(res, 500, { message: 'storage down' });
    return json(res, 200, paths.map((p) => {
      const key = `${m[1]}/${p}`;
      return objects.has(key)
        ? { path: p, signedURL: `/object/sign/${key}?token=${sign(key, expiresIn)}`, error: null }
        : { path: p, signedURL: null, error: 'Object not found' };
    }));
  }
  if ((m = /^sign\/(.+)$/.exec(path)) && req.method === 'GET') {
    const found = objects.get(m[1]);
    if (!found || !valid(url.searchParams.get('token'), m[1])) return json(res, 400, { message: 'invalid signature' });
    res.writeHead(200, { 'content-type': found.type, ...cors });
    return res.end(found.body);
  }
  if (path.startsWith('public/')) return json(res, 400, { message: 'Bucket not found' }); // private bucket
  if (req.method === 'GET') {
    const found = objects.get(path);
    if (!found) return json(res, 404, { message: 'Object not found' });
    res.writeHead(200, { 'content-type': found.type });
    return res.end(found.body);
  }
  if (req.method === 'DELETE') {
    const { prefixes = [] } = JSON.parse((await read(req)) || '{}');
    prefixes.forEach((p) => objects.delete(`${path}/${p}`));
    return json(res, 200, []);
  }
  return json(res, 404, { message: 'not found' });
}).listen(3005, () => console.log('gateway :3005'));
