// Postroom on your own computer: the whole app (web pages + /api) on one port, plus the scheduler that Vercel and
// Supabase's cron used to provide. Put it on the internet with ngrok (see scripts/host-pc.ps1).
//
//   node --env-file=.env.production scripts/serve.mjs
//
// Settings (in .env.production or the environment):
//   POSTROOM_PUBLIC_URL   the public https address (the ngrok domain); becomes APP_URL
//   PORT                  default 3000
//   POSTROOM_STORAGE      "local" (default: new files are kept in .data/media and served by this app) or "blob"
//                         (keep using Vercel Blob; needs BLOB_READ_WRITE_TOKEN and a paid-up Vercel account)
import http from 'node:http';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(ROOT);
const env = process.env;
// `vercel env pull` writes "[SENSITIVE]" (or nothing) for values it won't reveal; drop them so the real ones saved in
// the database (app password, encryption key, …) are used instead of a placeholder.
for (const [k, v] of Object.entries(env)) if (v === '' || /^\[?SENSITIVE\]?$/i.test(String(v).trim())) delete env[k];
if (env.POSTROOM_PUBLIC_URL) env.APP_URL = env.POSTROOM_PUBLIC_URL.replace(/\/$/, '');
if (!env.APP_URL) { console.error('Set POSTROOM_PUBLIC_URL (your ngrok address) in .env.production'); process.exit(1); }
env.POSTROOM_HOST = 'pc';
try { env.POSTROOM_VERSION = fs.readFileSync(path.join(ROOT, '.version'), 'utf8').trim().slice(0, 7); } catch { /* not installed by the updater */ }
if ((env.POSTROOM_STORAGE || 'local') === 'local') {
  delete env.BLOB_READ_WRITE_TOKEN;
  env.STORAGE = 'local';
  env.LOCAL_MEDIA_DIR = env.LOCAL_MEDIA_DIR || path.join(ROOT, '.data', 'media');
}
for (const k of ['VERCEL', 'VERCEL_ENV', 'VERCEL_URL', 'VERCEL_OIDC_TOKEN']) delete env[k];

const { default: handler } = await import('../api/router.js');
const core = await import('../api/_lib/core.js');
// load the settings saved in the database (encryption key, secrets) before anything runs; retry until the DB answers
for (let i = 0; ; i++) {
  try { await core.loadSettings({ force: true }); if (env.ENCRYPTION_KEY) break; } catch { core.resetDb(); /* fresh connections, retry */ }
  if (i === 0) console.log(`${new Date().toISOString()} waiting for the database / settings…`);
  await new Promise((r) => setTimeout(r, 5000));
}
// small schema updates this version needs (each checks first; a failure only logs)
try {
  const r = await (await import('../api/_lib/schema.js')).ensureSchema();
  if (r.applied.length) console.log(`${new Date().toISOString()} schema updated: ${r.applied.join(', ')}`);
} catch (e) { console.error(`${new Date().toISOString()} schema check failed: ${e.message}`); }
// remember (or check) the encryption key, so a copy run with the wrong key can never flag accounts as needing reconnect
try {
  const ok = await (await import('../api/_lib/accounts.js')).ensureKeyCanary();
  if (!ok) console.error(`${new Date().toISOString()} WARNING: this Postroom's ENCRYPTION_KEY doesn't match the one the saved logins use`);
} catch (e) { console.error(`${new Date().toISOString()} key check failed: ${e.message}`); }
const { LOCAL_DIR } = await import('../api/_lib/storage.js');
const { tick, housekeeping } = await import('../api/_lib/publisher.js');
// The PC only shows the app: no posting, backups, Lab jobs, heartbeat or link checks (core.js → standbyPc)
const standby = core.standbyPc();
if (standby) console.log(`${new Date().toISOString()} the server does the posting; this PC runs no background work (POSTROOM_PC_WORKS=on to change)`);
const lab = await import('../api/_lib/labjobs.js');

const PORT = Number(env.PORT || 3000);
const TYPES = { '.woff2': 'font/woff2', '.gif': 'image/gif', '.webm': 'video/webm', '.m4v': 'video/x-m4v', '.heic': 'image/heic', '.heif': 'image/heif', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webmanifest': 'application/manifest+json', '.md': 'text/markdown; charset=utf-8', '.ps1': 'text/plain; charset=utf-8', '.sh': 'text/plain; charset=utf-8', '.json': 'application/json' };
const MAX_JSON = 5 * 1024 * 1024;
const MEDIA_EXT = /\.(jpe?g|png|webp|gif|heic|heif|mp4|mov|m4v|webm)$/i;
const NO_CACHE = new Set(['index.html', 'app.js', 'app.css', 'sw.js', 'manifest.webmanifest']);
// files whose name changes with their contents (React + Astryx, the font), so a phone may keep them for good
const BUILT = /^(chunk|font)-[\w-]+\.(js|woff2)$/;

// Text files are sent gzip-compressed (about 4× smaller through the tunnel) with an ETag, so a phone that already has
// this version gets a tiny "not modified" instead of the whole file again.
const zipCache = new Map(); // file → { mtime, etag, gz }
const COMPRESS = /^(text\/|application\/(json|manifest|javascript))|svg/;
const wantsGzip = (req) => /\bgzip\b/.test(req.headers['accept-encoding'] || '');

// a file that changes or vanishes mid-request (an update replacing app.js, a media file being cleaned up) must only
// fail that one request, never the whole server
const stream = (res, file, opts) => fs.createReadStream(file, opts).on('error', () => res.destroy()).pipe(res);
function serveFile(req, res, file, { cache = false } = {}) {
  fs.stat(file, (err, st) => { try { serveStat(req, res, file, cache, err, st); } catch (e) {
    console.error(`${new Date().toISOString()} serving ${path.basename(file)} failed: ${e.message}`);
    if (!res.headersSent) { res.writeHead(503, { 'content-type': 'text/plain', 'retry-after': '2' }); res.end('Try again'); } else res.destroy();
  } });
}
function serveStat(req, res, file, cache, err, st) {
  {
    if (err || !st.isFile()) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('Not found'); }
    const type = TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
    if (COMPRESS.test(type) && st.size < 20 * 1024 * 1024 && !req.headers.range) {
      let c = zipCache.get(file);
      if (!c || c.mtime !== st.mtimeMs) {
        const raw = fs.readFileSync(file);
        c = { mtime: st.mtimeMs, etag: `"${crypto.createHash('sha1').update(raw).digest('base64url').slice(0, 20)}"`, raw, gz: zlib.gzipSync(raw, { level: 9 }) };
        zipCache.set(file, c);
      }
      const headers = { 'content-type': type, etag: c.etag, vary: 'accept-encoding', 'x-content-type-options': 'nosniff', 'cache-control': cache ? 'public, max-age=31536000, immutable' : 'no-cache' };
      if (req.headers['if-none-match'] === c.etag) { res.writeHead(304, headers); return res.end(); }
      const body = wantsGzip(req) ? c.gz : c.raw;
      res.writeHead(200, { ...headers, ...(body === c.gz ? { 'content-encoding': 'gzip' } : {}), 'content-length': body.length });
      return res.end(req.method === 'HEAD' ? undefined : body);
    }
    const base = { 'content-type': type, 'accept-ranges': 'bytes', 'x-content-type-options': 'nosniff', 'cache-control': cache ? 'public, max-age=31536000, immutable' : 'no-cache' };
    const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
    if (range && (range[1] || range[2])) {
      const start = range[1] ? Number(range[1]) : Math.max(0, st.size - Number(range[2]));
      const end = range[1] && range[2] ? Math.min(Number(range[2]), st.size - 1) : st.size - 1;
      if (start >= st.size) { res.writeHead(416, { 'content-range': `bytes */${st.size}` }); return res.end(); }
      res.writeHead(206, { ...base, 'content-length': end - start + 1, 'content-range': `bytes ${start}-${end}/${st.size}` });
      return req.method === 'HEAD' ? res.end() : stream(res, file, { start, end });
    }
    res.writeHead(200, { ...base, 'content-length': st.size });
    return req.method === 'HEAD' ? res.end() : stream(res, file);
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x');
    if (u.pathname.startsWith('/api/')) {
      if (u.pathname !== '/api/media/local-upload' && /json/.test(req.headers['content-type'] || '')) {
        // nobody needs to send more than a few MB of JSON; refuse bigger bodies before reading them into memory
        if (Number(req.headers['content-length'] || 0) > MAX_JSON) { res.writeHead(413, { 'content-type': 'application/json' }); return res.end('{"error":"Too large"}'); }
        const chunks = [];
        let size = 0;
        for await (const c of req) {
          size += c.length;
          if (size > MAX_JSON) { res.writeHead(413, { 'content-type': 'application/json' }); res.end('{"error":"Too large"}'); req.destroy(); return; }
          chunks.push(c);
        }
        req.body = Buffer.concat(chunks).toString('utf8') || undefined;
      }
      req.query = { ...Object.fromEntries(u.searchParams), __p: u.pathname.replace(/^\/api\//, '') };
      if (wantsGzip(req)) {
        // gzip JSON answers bigger than 1 KB (lists of posts, analytics, comments)
        const end = res.end.bind(res);
        res.end = (chunk, ...rest) => {
          const type = String(res.getHeader('content-type') || '');
          if (chunk && !res.headersSent && /json|html/.test(type) && Buffer.byteLength(chunk) > 1024 && !res.getHeader('content-encoding')) {
            const gz = zlib.gzipSync(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
            res.setHeader('content-encoding', 'gzip');
            res.setHeader('vary', 'accept-encoding');
            res.removeHeader('content-length');
            return end(gz);
          }
          return end(chunk, ...rest);
        };
      }
      return await handler(req, res);
    }
    res.setHeader('x-frame-options', 'DENY');
    res.setHeader('referrer-policy', 'strict-origin-when-cross-origin');
    if (u.pathname.startsWith('/dev-media/')) {
      // only picture and video files, never pages or scripts, and nothing they contain may run
      const name = path.basename(decodeURIComponent(u.pathname));
      if (!MEDIA_EXT.test(name)) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('Not found'); }
      res.setHeader('content-security-policy', "default-src 'none'; sandbox");
      return serveFile(req, res, path.join(LOCAL_DIR(), name), { cache: true });
    }
    if (u.pathname.startsWith('/review-file/')) {
      // film review media (renders, voice notes, stills) straight from this PC, signed-in owner only (REVIEW.md)
      if (!core.isAuthed(req)) { res.writeHead(401, { 'content-type': 'text/plain' }); return res.end('Sign in first'); }
      return (await import('../api/_lib/review.js')).serveReviewFile(req, res, u.pathname);
    }
    const rel = u.pathname === '/' ? 'index.html' : decodeURIComponent(u.pathname.slice(1));
    const safe = path.normalize(rel).replace(/^(\.\.[/\\])+/, '');
    return serveFile(req, res, path.join(ROOT, 'public', safe), { cache: !NO_CACHE.has(safe) && (/\.(png|svg|jpg)$/.test(safe) || BUILT.test(safe) || (safe === 'astryx.css' && u.searchParams.has('v'))) });
  } catch (e) {
    console.error(e);
    if (!res.headersSent) { res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: 'Server error' })); }
  }
});
server.requestTimeout = 0; // big uploads and long Claude calls
server.listen(PORT, () => console.log(`${new Date().toISOString()} Postroom on http://localhost:${PORT} → ${env.APP_URL}`));

// ---- the scheduler ----
// Posting has its own loop. It used to share one with the background jobs (DMs, comments, stats, trends…), so one slow
// job made every due post wait (23 Dec 2026: a post due 10:11 started 10:19).
let ticking = false;
async function runTick() {
  if (ticking) return;
  ticking = true;
  const t0 = Date.now();
  try {
    const out = await tick({ budgetMs: 50000, publishOnly: true });
    const did = Object.entries(out || {}).filter(([, v]) => v && (typeof v !== 'object' || Object.keys(v).length)).map(([k]) => k);
    if (out?.published || out?.failed || out?.claimed) console.log(`${new Date().toISOString()} tick ${Date.now() - t0}ms ${JSON.stringify({ claimed: out.claimed, published: out.published, failed: out.failed })}`);
    else if (env.POSTROOM_VERBOSE) console.log(`${new Date().toISOString()} tick ${Date.now() - t0}ms ${did.join(',')}`);
  } catch (e) {
    console.error(`${new Date().toISOString()} tick failed: ${e.message}`);
  } finally {
    ticking = false;
    writeBusy().catch(() => {});
  }
}
let keeping = false;
async function runJobs() {
  if (keeping) return;
  keeping = true;
  const t0 = Date.now();
  try {
    await core.loadSettings();
    // 4 minutes, not 50 s: the DM check alone takes over 30 s, and whatever came after it (new comments, stats, competitors,
    // trends) was skipped for lack of time (23 Dec 2026: comments every 10+ minutes instead of 5, competitors for hours)
    await housekeeping(Date.now() + 240000);
    if (Date.now() - t0 > 180000) console.log(`${new Date().toISOString()} background jobs took ${Math.round((Date.now() - t0) / 1000)}s (posting was not held up)`);
  } catch (e) {
    console.error(`${new Date().toISOString()} background jobs failed: ${e.message}`);
  } finally { keeping = false; }
}
// The updater reads this file: it never restarts Postroom while a post is going out or one is due within 20 minutes.
async function writeBusy() {
  const [r] = await core.db()`select
      count(*) filter (where status = 'processing')::int as going,
      count(*) filter (where status = 'scheduled' and approved_at is not null and scheduled_at < now() + interval '20 minutes')::int as soon
    from postroom.posts where status in ('processing', 'scheduled')`;
  const why = r.going ? `${r.going} going out` : r.soon ? `${r.soon} due within 20 min` : '';
  const file = path.join(ROOT, '.data', 'busy.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ written: Date.now(), until: why ? Date.now() + 5 * 60000 : 0, why }));
}
// ---- Video Lab jobs (download + analyse links pasted from anywhere) ----
let labbing = false;
async function runLab() {
  if (labbing) return;
  labbing = true;
  try {
    if (await lab.hasOpenJobs()) {
      const r = await lab.runJobs({ budgetMs: 20 * 60000 });
      if (r.length) console.log(`${new Date().toISOString()} video lab ${JSON.stringify(r)}`);
    }
  } catch (e) {
    console.error(`${new Date().toISOString()} video lab failed: ${e.message}`);
  } finally {
    labbing = false;
  }
}
// ---- health: heartbeat, database watchdog, outage diagnosis -------------------------------------------------------
// The cloud backup takes over when the heartbeat is 3 minutes old. Each gap is diagnosed here (asleep / internet down /
// database stalled / PC off / Postroom restarting) and saved, so the "back online" alert says what actually happened.
const os = await import('node:os');
const dns = await import('node:dns');
const failsafe = await import('../api/_lib/failsafe.js');
const EXIT_FILE = path.join(ROOT, '.data', 'last-exit.json');
let exitReason = 'stopped';
process.on('exit', (code) => {
  try { fs.mkdirSync(path.dirname(EXIT_FILE), { recursive: true }); fs.writeFileSync(EXIT_FILE, JSON.stringify({ at: Date.now(), code, reason: exitReason })); } catch { /* best effort */ }
});
const timeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error(`timed out after ${ms / 1000}s`), { code: 'ETIMEDOUT' })), ms))]);
async function internetUp() {
  try {
    await timeout(dns.promises.lookup('www.google.com'), 5000);
    const r = await timeout(fetch('https://www.gstatic.com/generate_204', { signal: AbortSignal.timeout(6000) }), 7000);
    return r.status < 500;
  } catch { return false; }
}
let lastOk = Date.now();
let down = null; // { since, causes: Set }
let slept = null; // { from, to }
let lastClock = Date.now();
setInterval(() => {
  const now = Date.now();
  // timers stop while Windows sleeps: a jump in the clock between two 5-second ticks means the PC was asleep
  if (now - lastClock > 45000) { slept = { from: lastClock, to: now }; console.log(`${new Date().toISOString()} woke up after ${Math.round((now - lastClock) / 60000)} min asleep`); }
  lastClock = now;
}, 5000).unref();

const fmtGap = (ms) => (ms >= 3600e3 ? `${Math.floor(ms / 3600e3)} h ${Math.round((ms % 3600e3) / 60e3)} min` : `${Math.max(1, Math.round(ms / 60e3))} min`);
async function recordOutage(since, cause, detail = '') {
  const until = Date.now();
  if (until - since < 90000) return; // too short for the backup to have noticed
  const msg = `PC was away ${fmtGap(until - since)}: ${cause}${detail ? ` (${detail})` : ''}`;
  console.log(`${new Date().toISOString()} ${msg}`);
  await core.kvSet('pc_outage', { since: new Date(since).toISOString(), until: new Date(until).toISOString(), cause, detail }).catch(() => {});
  await core.logEvent({ level: 'info', message: msg });
}

// at start-up: was there a gap, and why?
if (!standby) try {
  const st = await failsafe.hostStatus();
  const gapMs = (st.age_s ?? 0) * 1000;
  if (st.last && gapMs > 90000) {
    let prev = null;
    try { prev = JSON.parse(fs.readFileSync(EXIT_FILE, 'utf8')); } catch { /* first run */ }
    const since = Date.now() - gapMs;
    const cause = os.uptime() * 1000 < gapMs ? 'the PC was off or restarting'
      : prev && prev.at >= since - 60000 ? `Postroom was restarting (${prev.reason}${prev.code ? `, code ${prev.code}` : ''})`
      : 'Postroom was not running (the PC was on)';
    await recordOutage(since, cause);
  }
} catch (e) { console.error(`${new Date().toISOString()} start-up check failed: ${e.message}`); }

async function beat() {
  try {
    await timeout(core.withDb(() => failsafe.heartbeat('pc')), 12000);
    if (down || slept) {
      const since = Math.min(down?.since ?? Infinity, slept?.from ?? Infinity);
      const cause = slept && (!down || slept.from <= down.since + 60000) ? 'the PC was asleep'
        : down?.causes.has('internet') ? 'the PC\u2019s internet was down'
        : 'the database connection stalled (internet was fine)';
      await recordOutage(since, cause, down?.causes.has('internet') && down?.causes.has('database') ? 'internet dropped, then the database' : '');
      down = null; slept = null;
    }
    lastOk = Date.now();
  } catch (e) {
    core.resetDb(); // don't wait for the watchdog: fresh connections for the next try
    if (!down) down = { since: lastOk, causes: new Set() };
    down.causes.add((await internetUp()) ? 'database' : 'internet');
    console.error(`${new Date().toISOString()} heartbeat failed (${[...down.causes].join(', ')}): ${e.message}`);
  }
}

// watchdog: when the database stops answering, open fresh connections; only if that keeps failing for 5 minutes while
// the internet works, restart Postroom (the background task starts it again within seconds)
let dbFails = 0;
async function watchdog() {
  const ok = await timeout(core.db()`select 1`, 10000).then(() => true, () => false);
  if (ok) { dbFails = 0; return; }
  if (!(await internetUp())) { dbFails = 0; return; } // no internet: restarting won't help; wait for it
  dbFails++;
  console.error(`${new Date().toISOString()} database not answering (${dbFails}); reconnecting`);
  core.resetDb({ force: true });
  if (dbFails >= 10) {
    console.error(`${new Date().toISOString()} database still not answering; restarting Postroom`);
    exitReason = 'database stopped answering';
    process.exit(3);
  }
}
if (!standby) setInterval(watchdog, 30000);

// keep Windows from going to sleep while Postroom works there (the screen can still turn off); the helper ends with Postroom
if (process.platform === 'win32' && !standby) {
  try {
    const { spawn } = await import('node:child_process');
    const ps = `$s='[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);';$k=Add-Type -MemberDefinition $s -Name P -Namespace W -PassThru;$k::SetThreadExecutionState([uint32]2147483649)|Out-Null;while(Get-Process -Id ${process.pid} -ErrorAction SilentlyContinue){Start-Sleep -Seconds 30};$k::SetThreadExecutionState([uint32]2147483648)|Out-Null`;
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', ps], { stdio: 'ignore', windowsHide: true, detached: false });
    child.on('error', (e) => console.error(`keep-awake helper: ${e.message}`));
    process.on('exit', () => { try { child.kill(); } catch { /* gone */ } });
  } catch (e) { console.error(`keep-awake helper: ${e.message}`); }
}

// the public link (Tailscale Funnel / ngrok): if the app can't be reached from the internet while the internet works,
// start the tunnel again (Tailscale's own service sometimes drops the funnel after a network change)
let linkFails = 0;
async function checkLink() {
  try {
    const r = await fetch(`${env.APP_URL}/api/health`, { signal: AbortSignal.timeout(15000), headers: { 'ngrok-skip-browser-warning': '1' } });
    if (r.ok) { linkFails = 0; return; }
  } catch { /* counted below */ }
  if (!(await internetUp())) return;
  linkFails++;
  console.error(`${new Date().toISOString()} public link not answering (${linkFails})`);
  if (linkFails === 3 && /ts\.net/.test(env.APP_URL)) {
    const { execFile } = await import('node:child_process');
    const ts = process.platform === 'win32' ? ['C:\\Program Files\\Tailscale\\tailscale.exe', 'tailscale'] : ['tailscale'];
    for (const exe of ts) {
      const ok = await new Promise((res) => execFile(exe, ['funnel', '--bg', String(PORT)], { timeout: 30000, windowsHide: true }, (err) => res(!err)));
      if (ok) { console.log(`${new Date().toISOString()} restarted the Tailscale funnel`); await core.logEvent({ level: 'info', message: 'The public link stopped answering; Postroom restarted the Tailscale funnel' }); break; }
    }
  }
  if (linkFails >= 6) linkFails = 0; // try again later
}
if (!standby) { setTimeout(checkLink, 60000); setInterval(checkLink, 3 * 60000); }
let backingUp = false;
async function runBackup() {
  if (backingUp) return;
  backingUp = true;
  try {
    const r = await failsafe.backupUpcomingMedia();
    if (r.backedUp?.length) console.log(`${new Date().toISOString()} cloud copies ${JSON.stringify(r.backedUp)}`);
  } catch (e) {
    console.error(`${new Date().toISOString()} cloud copy failed: ${e.message}`);
  } finally {
    backingUp = false;
  }
}
if (!standby) {
  beat();
  setInterval(beat, 30000);
  setTimeout(runBackup, 15000);
  setInterval(runBackup, 120000);
}
// ---- slow jobs (YouTube comments, Claude's reply drafts, weekly reports) on their own timer, so posting never waits
let longRunning = false;
async function runLong() {
  if (longRunning) return;
  longRunning = true;
  try { await (await import('../api/_lib/publisher.js')).longJobs(Date.now() + 240000); }
  catch (e) { console.error(`${new Date().toISOString()} slow jobs failed: ${e.message}`); }
  finally { longRunning = false; }
}
lab.setLocalRunner(standby ? async () => {} : runLab); // a job started on the PC waits for the server's next look (30 s)
if (!standby) {
  setTimeout(runLong, 90000);
  setInterval(runLong, 3 * 60000);
  setTimeout(runTick, 5000);
  setInterval(runTick, 30000);
  setTimeout(runJobs, 12000);
  setInterval(runJobs, 60000);
  setInterval(runLab, 30000);
}

process.on('unhandledRejection', (e) => console.error('unhandled', e));
process.on('uncaughtException', (e) => {
  console.error(`${new Date().toISOString()} crashed: ${e?.stack || e}`);
  exitReason = `crashed: ${String(e?.message || e).slice(0, 120)}`;
  process.exit(1);
});
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { console.log('stopping'); exitReason = 'stopped for an update or by Windows'; server.close(); process.exit(0); });
