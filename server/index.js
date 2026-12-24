import http from 'node:http';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, extname, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync, brotliCompressSync } from 'node:zlib';
import { openDb } from './db.js';
import { createApi, HttpError } from './api.js';
import { readSession, SESSION_DAYS } from './auth.js';

const PUBLIC = fileURLToPath(new URL('../public', import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const MAX_BODY = 1.5 * 1024 * 1024;
const sha = (b) => createHash('sha256').update(b).digest('base64url').slice(0, 22);

/** All app files are read, compressed and kept in memory at start. They are small on purpose. */
function loadStatic() {
  const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
  const raw = new Map(walk(PUBLIC).map((f) => ['/' + relative(PUBLIC, f).replaceAll('\\', '/'), readFileSync(f)]));
  const version = sha(Buffer.concat([...raw.values()]));
  const shell = ['/', ...[...raw.keys()].filter((p) => p !== '/sw.js' && p !== '/index.html')];
  raw.set('/sw.js', Buffer.from(raw.get('/sw.js').toString().replace('__VERSION__', version).replace("['__SHELL__']", JSON.stringify(shell))));
  raw.set('/', raw.get('/index.html'));
  raw.delete('/index.html');
  return new Map([...raw].map(([p, body]) => {
    const type = TYPES[p === '/' ? '.html' : extname(p)] ?? 'application/octet-stream', small = type !== 'image/png';
    return [p, { body, type, etag: `"${sha(body)}"`, br: small && brotliCompressSync(body), gz: small && gzipSync(body) }];
  }));
}

export function createServer({ dbFile = ':memory:', secure = false, trustProxy = false } = {}) {
  const db = openDb(dbFile), api = createApi(db), files = loadStatic();
  const COOKIE = secure ? '__Host-sid' : 'sid';

  const server = http.createServer(async (req, res) => {
    const headers = {
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; connect-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Resource-Policy': 'same-origin',
      'Permissions-Policy': 'geolocation=(), microphone=(), camera=(self)',
      ...(secure ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}),
    };
    const send = (status, body, extra = {}) => { res.writeHead(status, { ...headers, ...extra }); res.end(req.method === 'HEAD' ? undefined : body); };
    const accepts = (enc) => (req.headers['accept-encoding'] ?? '').includes(enc);

    try {
      const url = new URL(req.url, 'http://x');
      if (!url.pathname.startsWith('/api/')) {
        if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, '');
        const f = files.get(url.pathname);
        if (!f) return send(404, 'Not found', { 'Content-Type': 'text/plain' });
        const cache = { ETag: f.etag, 'Cache-Control': 'no-cache', Vary: 'Accept-Encoding' };
        if (req.headers['if-none-match'] === f.etag) return send(304, undefined, cache);
        const [body, enc] = f.br && accepts('br') ? [f.br, 'br'] : f.gz && accepts('gzip') ? [f.gz, 'gzip'] : [f.body, null];
        return send(200, body, { ...cache, 'Content-Type': f.type, 'Content-Length': body.length, ...(enc ? { 'Content-Encoding': enc } : {}) });
      }

      const isGet = req.method === 'GET';
      // Other websites cannot set this header without a CORS preflight, which we never approve.
      if (!isGet && (req.headers['x-edu'] !== '1' || !['same-origin', undefined].includes(req.headers['sec-fetch-site']))) throw new HttpError(403, 'This request was blocked.');

      const cookies = Object.fromEntries((req.headers.cookie ?? '').split(/; */).map((c) => [c.slice(0, c.indexOf('=')), c.slice(c.indexOf('=') + 1)]));
      const setSession = (t) => {
        headers['Set-Cookie'] = `${COOKIE}=${t}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${t ? SESSION_DAYS * 86400 : 0}${secure ? '; Secure' : ''}`;
      };
      const user = readSession(db, cookies[COOKIE]);
      if (user?.renewed) setSession(cookies[COOKIE]);

      let sent = false;
      const ctx = {
        method: req.method, path: url.pathname.slice(4), query: url.searchParams, user, setSession,
        ip: (trustProxy && req.headers['x-forwarded-for']?.split(',').at(-1).trim()) || req.socket.remoteAddress,
        raw(data, type) { sent = true; send(200, data, { 'Content-Type': type, 'Content-Length': data.length, 'Cache-Control': 'private, no-store', 'Content-Disposition': 'inline' }); },
      };
      const readBody = async () => {
        const chunks = []; let size = 0;
        for await (const c of req) { if ((size += c.length) > MAX_BODY) throw new HttpError(413, 'That is too big to send.'); chunks.push(c); }
        if (!size) return {};
        try { const b = JSON.parse(Buffer.concat(chunks)); if (b && typeof b === 'object' && !Array.isArray(b)) return b; } catch { /* handled below */ }
        throw new HttpError(400, 'The request was not valid.');
      };
      const out = await api(ctx, readBody);
      if (sent) return;
      let body = Buffer.from(JSON.stringify(out));
      const extra = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Vary: 'Accept-Encoding' };
      if (isGet) {
        extra.ETag = `"${sha(body)}"`;
        if (req.headers['if-none-match'] === extra.ETag) return send(304, undefined, extra);
      }
      if (body.length > 1000 && accepts('gzip')) { body = gzipSync(body); extra['Content-Encoding'] = 'gzip'; }
      return send(200, body, { ...extra, 'Content-Length': body.length });
    } catch (e) {
      const known = e instanceof HttpError;
      if (!known && e?.code !== 'ECONNRESET') console.error(req.method, req.url, e);
      if (res.headersSent) return res.destroy();
      if (known && e.status === 413) headers.Connection = 'close';
      return send(known ? e.status : 500, JSON.stringify({ error: known ? e.message : 'The server had a problem. Please try again.' }), { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    }
  });
  server.requestTimeout = 180e3; // slow uploads are normal here
  server.on('close', () => db.close());
  return { server, db };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { PORT = '3000', HOST = '127.0.0.1', DB_FILE = 'data/edu.db', NODE_ENV, TRUST_PROXY } = process.env;
  const secure = NODE_ENV === 'production';
  const { server, db } = createServer({ dbFile: DB_FILE, secure, trustProxy: TRUST_PROXY === '1' });
  server.listen(+PORT, HOST, () => {
    console.log(`Liberia Learns is running at http://${HOST}:${PORT}  (database: ${DB_FILE})`);
    if (!db.get("SELECT 1 FROM users WHERE role = 'admin'")) console.log('No admin yet. Create one with:  npm run admin -- <username> "<Full Name>"');
    if (!secure) console.log('Development mode: cookies are not marked Secure. Set NODE_ENV=production behind HTTPS.');
  });
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { server.close(() => process.exit(0)); server.closeIdleConnections(); setTimeout(() => process.exit(0), 5000).unref(); });
}
