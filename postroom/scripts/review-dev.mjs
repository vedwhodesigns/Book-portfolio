// Test harness for the Review page (9 Dec 2026): the API, /review-file and the app on http://localhost:3011 WITHOUT the
// scheduler, heartbeat or any posting, so review code can be tried without restarting the real Postroom (port 3000).
//   node --env-file=.env.production scripts/review-dev.mjs
// /__dev-login signs in the browser on this PC only (no forwarded requests); the session cookie is the normal one.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);
for (const [k, v] of Object.entries(process.env)) if (v === '' || /^\[?SENSITIVE\]?$/i.test(String(v).trim())) delete process.env[k];
if (process.env.POSTROOM_PUBLIC_URL) process.env.APP_URL = process.env.POSTROOM_PUBLIC_URL.replace(/\/$/, '');
process.env.STORAGE = 'local';
process.env.REVIEW_PUSH = 'off'; // never push to the owner's phone from tests
delete process.env.BLOB_READ_WRITE_TOKEN;
for (const k of ['VERCEL', 'VERCEL_ENV', 'VERCEL_URL', 'VERCEL_OIDC_TOKEN']) delete process.env[k];
const core = await import('../api/_lib/core.js');
await core.loadSettings({ force: true });
const { default: handler } = await import('../api/router.js');
const rv = await import('../api/_lib/review.js');
const TYPES = { '.woff2': 'font/woff2', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };
const local = (req) => /^(::1|127\.0\.0\.1|::ffff:127\.0\.0\.1)$/.test(req.socket.remoteAddress || '') && !req.headers['x-forwarded-for'] && !req.headers['tailscale-user-login'];

http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/__dev-login') {
      if (!local(req)) { res.writeHead(403); return res.end('local only'); }
      res.writeHead(302, { 'set-cookie': core.sessionCookie(), location: '/#/review' });
      return res.end();
    }
    if (u.pathname.startsWith('/api/')) {
      if (/json/.test(req.headers['content-type'] || '')) {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        req.body = Buffer.concat(chunks).toString('utf8') || undefined;
      }
      const p = u.pathname.replace(/^\/api\//, '');
      if (/^(run|cron\/|lab\/run|posts|plans|accounts\/.+\/sync)/.test(p) && req.method !== 'GET') { res.writeHead(403, { 'content-type': 'application/json' }); return res.end('{"error":"not on the test harness"}'); }
      req.query = { ...Object.fromEntries(u.searchParams), __p: p };
      return await handler(req, res);
    }
    if (u.pathname.startsWith('/review-file/')) {
      if (!core.isAuthed(req)) { res.writeHead(401); return res.end('Sign in first'); }
      return rv.serveReviewFile(req, res, u.pathname);
    }
    const rel = u.pathname === '/' ? 'index.html' : decodeURIComponent(u.pathname.slice(1));
    const file = path.join(ROOT, 'public', path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) { res.writeHead(500); res.end('error'); }
  }
}).listen(3011, '127.0.0.1', () => console.log('review test harness on http://localhost:3011'));
// like serve.mjs: fresh database connections when the pooler stops answering
setInterval(async () => {
  const ok = await Promise.race([core.db()`select 1`.then(() => true, () => false), new Promise((r) => setTimeout(() => r(false), 8000))]);
  if (!ok) { console.log('database stalled; reconnecting'); core.resetDb({ force: true }); }
}, 15000);
