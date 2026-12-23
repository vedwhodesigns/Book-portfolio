// Fail-safe for a PC-hosted Postroom.
//  • The PC writes a heartbeat every 30 s (heartbeat()).
//  • A Supabase Edge Function runs failsafeTick() every minute (pg_cron). While the heartbeat is fresh it does nothing.
//    When the PC has been silent for 3 minutes it posts whatever is due, from the cloud copies of the media, and tells
//    the user (once when the PC goes offline, once when it's back, and ahead of any post it can't cover).
//  • The PC keeps a cloud copy of every upcoming post's media (backupUpcomingMedia(), runs on the PC).
// Posts are claimed with a row lock (locked_until), so the PC and the backup never publish the same post twice.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { db, env, kvGet, kvSet, loadSettings, logEvent, safeEqual, APP_URL, standbyPc } from './core.js';

const HB_KEY = 'host_heartbeat';
const STATE_KEY = 'failsafe_state';
export const STALE_MS = 3 * 60 * 1000;
export const BUCKET = 'postroom-backup';
const MAX_BACKUP_BYTES = 48 * 1024 * 1024; // Supabase free plan: 50 MB per file

export async function heartbeat(host = 'pc') {
  await kvSet(HB_KEY, { at: new Date().toISOString(), host });
}

export async function hostStatus() {
  // measured by the database's own clock (when the row was written), so a PC clock that's off can't fool it
  const [row] = await db()`select value, updated_at, extract(epoch from now() - updated_at) * 1000 as age_ms from postroom.kv where key = ${HB_KEY}`;
  const age = row ? Number(row.age_ms) : Infinity;
  return { alive: age < STALE_MS, age_s: Number.isFinite(age) ? Math.round(age / 1000) : null, last: row ? new Date(row.updated_at).toISOString() : null };
}

const hhmm = (d) => new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' }).format(new Date(d));

/** One run of the backup (called by the Edge Function every minute). */
export async function failsafeTick({ budgetMs = 100000, notifyFn = null } = {}) {
  await loadSettings({ force: true });
  const notify = notifyFn || (await import('./notify.js')).notify;
  const st = await hostStatus();
  if (!st.last) return { host: 'not seen yet' }; // the PC hasn't run a version with the heartbeat yet: nothing to cover for
  const state = (await kvGet(STATE_KEY)) || {};
  if (st.alive) {
    if (state.offline) {
      // the PC saves why it was away (asleep, internet down, database stalled, off, restarting) when it comes back
      const o = await kvGet('pc_outage');
      const why = o && new Date(o.until) > new Date(Date.now() - 15 * 60e3) ? o.cause : null;
      const span = `${hhmm(state.since)}–${hhmm(new Date())}`;
      await logEvent({ level: 'info', message: `PC back online (away ${span}${why ? `: ${why}` : ''})` });
      // only tell the user it's back if they were told it was gone
      if (state.notified) await notify({ kind: 'reminder', title: 'Postroom PC is back online', body: `It was away ${span}${why ? ` because ${why}` : ''}. The PC is posting again.`, url: '/#/queue' });
      await kvSet(STATE_KEY, { offline: false });
    }
    return { host: 'alive', age_s: st.age_s };
  }
  if (!state.offline) {
    state.offline = true;
    state.since = st.last || new Date().toISOString();
    state.warned = {};
    state.notified = false;
    await logEvent({ level: 'warn', message: 'PC offline: the cloud backup is covering scheduled posts' });
  }
  // A short blip (Wi-Fi, a restart) isn't worth a phone alert: tell the user once it's lasted 10 minutes, or straight
  // away if something is due within the hour.
  if (!state.notified) {
    const [{ due }] = await db()`select count(*)::int as due from postroom.posts where status in ('scheduled', 'processing') and scheduled_at < now() + interval '60 minutes'`;
    if (Date.now() - new Date(state.since).getTime() >= 10 * 60e3 || due > 0) {
      state.notified = true;
      await notify({ kind: 'reminder', title: 'Postroom PC is offline', body: `Since ${hhmm(state.since)}. The cloud backup will post anything that is due. Check the PC's power and internet when you can.`, url: '/#/queue' });
    }
  }
  // Warn (once per post) about posts in the next hour whose media has no cloud copy: those can only go out from the PC.
  const soon = await db()`select p.id, p.scheduled_at, p.media_ids, p.cover_media_id, a.username
    from postroom.posts p join postroom.accounts a on a.id = p.account_id
    where p.status = 'scheduled' and p.scheduled_at < now() + interval '60 minutes'`;
  state.warned ||= {};
  for (const p of soon) {
    if (state.warned[p.id]) continue;
    const ids = [...(p.media_ids || []), ...(p.cover_media_id ? [p.cover_media_id] : [])];
    const [{ missing }] = await db()`select count(*)::int as missing from postroom.media where id = any(${ids}::uuid[]) and backup_url is null`;
    if (missing) {
      state.warned[p.id] = true;
      await notify({ kind: 'failed', postId: p.id, title: `Post at ${hhmm(p.scheduled_at)} on @${p.username} is at risk`, body: 'The PC is offline and this video has no cloud copy yet, so it can only post from the PC. Turn the PC on.', url: '/#/queue' });
    }
  }
  await kvSet(STATE_KEY, state);
  process.env.POSTROOM_FAILSAFE = '1'; // media is read from the cloud copies
  const { tick } = await import('./publisher.js');
  const r = await tick({ budgetMs, publishOnly: true });
  return { host: 'offline', age_s: st.age_s, ...r };
}

// ---------- cloud copies of upcoming media (runs on the PC) ----------
async function fnUrl() {
  const cfg = (await kvGet('failsafe_config')) || {};
  return cfg.fn_url || null;
}

/** Copy the media of posts scheduled in the next 7 days to Supabase Storage. Returns what it did. */
export async function backupUpcomingMedia({ limit = 4, fetchImpl = fetch } = {}) {
  if (standbyPc()) return { skipped: 'the server makes the cloud copies' }; // the PC would first download every video
  const url = await fnUrl();
  if (!url) return { skipped: 'no failsafe function configured' };
  const rows = await db()`select m.*, min(p.scheduled_at) as due from postroom.media m
    join postroom.posts p on m.id = any(p.media_ids) or m.id = p.cover_media_id
    where (p.status = 'scheduled' or (p.status = 'draft' and p.scheduled_at > now()))
      and p.scheduled_at < now() + interval '7 days'
      and m.deleted_at is null and m.backup_url is null
      and (m.backup_error is null or (m.backup_error not like 'permanent:%' and (m.backup_at is null or m.backup_at < now() - interval '1 hour')))
    group by m.id order by due limit ${limit}`;
  const out = [];
  for (const m of rows) {
    try {
      out.push({ id: m.id, url: await backupOne(m, url, fetchImpl) });
    } catch (e) {
      await db()`update postroom.media set backup_error = ${String(e.message).slice(0, 300)}, backup_at = now() where id = ${m.id}`;
      out.push({ id: m.id, error: e.message });
    }
  }
  return { backedUp: out };
}

async function readMediaFile(m, dir) {
  const local = env('STORAGE') === 'local' && m.url.startsWith(`${APP_URL()}/dev-media/`);
  const file = path.join(dir, 'in' + (path.extname(new URL(m.url).pathname) || ''));
  const src = local && path.join(env('LOCAL_MEDIA_DIR', path.resolve('.data/media')), path.basename(new URL(m.url).pathname));
  if (src && fs.existsSync(src)) fs.copyFileSync(src, file);
  else { // stored on the other machine (the PC backing up a file that is on the server): read it over the web
    const r = await fetch(m.url, { signal: AbortSignal.timeout(5 * 60000) });
    if (!r.ok) throw new Error(`couldn't read the file (HTTP ${r.status})`);
    fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
  }
  return file;
}

/** Make a video fit the 50 MB cloud limit (only the backup copy; the original stays as it is). */
async function shrinkVideo(file, dir, durationS) {
  // runs in the background (never freezes the server, whose heartbeat must keep going)
  const { spawn } = require_cp();
  const ffmpeg = env('FFMPEG_PATH') || 'ffmpeg';
  const seconds = Math.max(1, Number(durationS) || 60);
  const videoKbps = Math.max(300, Math.floor(((MAX_BACKUP_BYTES * 0.92 * 8) / seconds) / 1000) - 128);
  const out = path.join(dir, 'small.mp4');
  const code = await new Promise((resolve) => {
    const p = spawn(ffmpeg, ['-y', '-hide_banner', '-loglevel', 'error', '-i', file, '-c:v', 'libx264', '-preset', 'veryfast', '-b:v', `${videoKbps}k`, '-maxrate', `${videoKbps}k`, '-bufsize', `${videoKbps * 2}k`, '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', out], { windowsHide: true, stdio: 'ignore' });
    p.on('error', () => resolve(-1));
    p.on('close', resolve);
  });
  if (code !== 0 || !fs.existsSync(out)) throw new Error('could not make a smaller copy for the cloud');
  return out;
}
let _cp = null;
function require_cp() { if (!_cp) throw new Error('child_process not loaded'); return _cp; }

async function backupOne(m, url, fetchImpl) {
  _cp ||= await import('node:child_process');
  if (!process.env.FFMPEG_PATH) {
    try { process.env.FFMPEG_PATH = (await import('ffmpeg-static')).default; } catch { /* ffmpeg on PATH */ }
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-backup-'));
  try {
    let file = await readMediaFile(m, dir);
    if (fs.statSync(file).size > MAX_BACKUP_BYTES) {
      if (m.kind !== 'video') throw new Error('image is over 48 MB');
      // the smallest copy is about 430 kbps: a video too long for that can never fit, so don't try (or retry) it
      if ((Number(m.duration_s) || 0) * 428000 / 8 > MAX_BACKUP_BYTES) throw new Error('permanent: video is too long for a cloud copy (only posts from the PC)');
      file = await shrinkVideo(file, dir, m.duration_s);
      if (fs.statSync(file).size > MAX_BACKUP_BYTES) throw new Error('still over 48 MB after shrinking');
    }
    const ext = path.extname(file) || (m.kind === 'video' ? '.mp4' : '.jpg');
    const objectPath = `${m.id}${ext}`;
    const secret = env('CRON_SECRET');
    const s = await fetchImpl(`${url}/sign`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-postroom-secret': secret }, body: JSON.stringify({ path: objectPath }), signal: AbortSignal.timeout(30000) });
    const signed = await s.json().catch(() => ({}));
    if (!s.ok || !signed.signedUrl) throw new Error(`couldn't get an upload slot (${signed.error || s.status})`);
    const contentType = m.content_type || (m.kind === 'video' ? 'video/mp4' : 'image/jpeg');
    const put = await fetchImpl(signed.signedUrl, { method: 'PUT', headers: { 'content-type': contentType, 'x-upsert': 'true' }, body: fs.readFileSync(file), signal: AbortSignal.timeout(10 * 60000) }); // one stalled upload must not hold up the others
    if (!put.ok) throw new Error(`upload failed (HTTP ${put.status}: ${(await put.text().catch(() => '')).slice(0, 120)})`);
    await db()`update postroom.media set backup_url = ${signed.publicUrl}, backup_path = ${objectPath}, backup_bytes = ${fs.statSync(file).size},
        backup_at = now(), backup_error = null where id = ${m.id}`;
    return signed.publicUrl;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Remove the cloud copy when the media itself is cleaned up. Best effort. */
export async function deleteBackup(m) {
  if (!m?.backup_path) return;
  const url = await fnUrl();
  if (!url) return;
  try {
    await fetch(`${url}/delete`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-postroom-secret': env('CRON_SECRET') }, body: JSON.stringify({ path: m.backup_path }), signal: AbortSignal.timeout(30000) });
  } catch { /* the bucket is cleaned by retention anyway */ }
}

// ---------- the Edge Function's request handler ----------
/** Handles /tick, /sign and /delete. `ctx` comes from the Edge Function's environment. */
export async function handle(req, ctx) {
  const json = (status, data) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  try {
    await loadSettings({ force: true });
    if (!env('CRON_SECRET') || !safeEqual(String(req.headers.get('x-postroom-secret') || ''), env('CRON_SECRET'))) return json(401, { error: 'Bad secret' });
    const route = new URL(req.url).pathname.split('/').pop();
    if (route === 'tick') return json(200, await failsafeTick({ budgetMs: ctx.budgetMs || 100000 }));
    if (route === 'status') return json(200, await hostStatus());
    if (route === 'sign' || route === 'delete') {
      const { path: p } = await req.json();
      if (!/^[\w-]+\.[a-z0-9]{2,5}$/i.test(String(p || ''))) return json(400, { error: 'Bad path' });
      const base = `${ctx.supabaseUrl}/storage/v1/object`;
      const auth = { authorization: `Bearer ${ctx.serviceKey}`, apikey: ctx.serviceKey };
      if (route === 'delete') {
        const r = await fetch(`${base}/${BUCKET}/${p}`, { method: 'DELETE', headers: auth });
        return json(r.ok ? 200 : 502, { ok: r.ok });
      }
      const r = await fetch(`${base}/upload/sign/${BUCKET}/${p}`, { method: 'POST', headers: { ...auth, 'x-upsert': 'true' } });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || !j.url) return json(502, { error: j.message || `storage answered ${r.status}` });
      return json(200, { signedUrl: `${ctx.supabaseUrl}/storage/v1${j.url}`, publicUrl: `${base}/public/${BUCKET}/${p}` });
    }
    return json(404, { error: 'Not found' });
  } catch (e) {
    return json(500, { error: String(e.message || e).slice(0, 300) });
  }
}
