// Film review (9 Dec 2026): the owner reviews cuts, shots and storyboard panels on the phone and leaves notes (typed,
// drawn, spoken, photos, links); Claude reads them through MCP (review_notes) and answers each one (reply_note) with a
// status: new → fixing → fixed → approved (owner ✓) or rejected (owner ✗, back to Claude).
// Renders stay on this PC: versions point at mp4 files by path and are streamed with byte ranges from /review-file/…
// Owner uploads (voice clips, drawings, photos, finger sketches) are kept in .data/review/<film>/.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { db, HttpError } from './core.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const REVIEW_DIR = path.join(ROOT, '.data', 'review');
const VIDEOS = process.env.REVIEW_VIDEOS_DIR || 'C:\\Users\\This PC\\Videos';
/** Folders /review-file may serve from. Anything else is refused. */
export const ROOTS = () => [VIDEOS, REVIEW_DIR, ...String(process.env.REVIEW_ROOTS || '').split(';').filter(Boolean)].map((r) => path.resolve(r));
// Server copy (15 Dec): the database is shared, so stored paths are the PC's Windows paths. Off Windows, a path under the
// PC's Videos folder (REVIEW_PC_VIDEOS) is read from REVIEW_VIDEOS_DIR, and one under the PC's .data/review (REVIEW_PC_DATA)
// from this copy's .data/review. Links keep the original path, so they stay valid on both machines.
const PC_MAP = () => [
  [process.env.REVIEW_PC_VIDEOS || 'C:\\Users\\This PC\\Videos', VIDEOS],
  [process.env.REVIEW_PC_DATA || 'C:\\Users\\This PC\\postroom-server\\.data\\review', REVIEW_DIR],
];
/** Where a stored file actually is on this machine (same path on the PC). */
export function localPath(file) {
  if (!file || process.platform === 'win32' || /^https?:\/\//.test(file)) return file;
  const s = String(file).replace(/\\/g, '/');
  // STABLE_LINKS: a link saved on the phone may name an older release folder; its .data/review is this one's (shared)
  const old = /^\/opt\/postroom\/releases\/[0-9a-f]{7,40}\/\.data\/review\/(.+)$/.exec(s);
  if (old && !old[1].split('/').includes('..')) return path.join(REVIEW_DIR, old[1]);
  for (const [from, to] of PC_MAP()) {
    const pre = String(from).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    if (s.toLowerCase() === pre || s.toLowerCase().startsWith(pre + '/')) return path.join(to, ...s.slice(pre.length).split('/').filter(Boolean));
  }
  return file;
}

const STATUSES = ['new', 'fixing', 'fixed', 'approved', 'rejected'];
const OPEN = ['new', 'fixing', 'rejected'];
const isUuid = (s) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(s || ''));
const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? null : Number(v));
const now = () => new Date().toISOString();

// ---------------------------------------------------------------- files
const MEDIA_TYPES = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm',
  '.m4a': 'audio/mp4', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.aac': 'audio/aac',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif',
};
const under = (file, roots = ROOTS()) => {
  const f = path.resolve(file).toLowerCase();
  return roots.some((r) => f === r.toLowerCase() || f.startsWith(r.toLowerCase() + path.sep));
};
/** Absolute path for a file the pipeline names: absolute as given, or relative to the film's folder. */
export function resolveFile(p, folder) {
  if (!p) return null;
  const s = String(p).trim().replace(/^file:\/\//, '');
  if (/^https?:\/\//.test(s)) return s;
  return path.isAbsolute(s) ? path.resolve(s) : path.resolve(folder || VIDEOS, s);
}
/** URL the app uses for a stored file (relative, so it works on localhost and over Tailscale). */
export function fileUrl(file) {
  if (!file) return null;
  if (/^https?:\/\//.test(file)) return file;
  let v = '';
  try { v = `?m=${Math.round(fs.statSync(localPath(file)).mtimeMs).toString(36)}`; } catch { /* missing file: still give a link */ }
  // STABLE_LINKS: never put this release's folder in a link: the next app update would kill links the phone has saved
  let ref = String(file);
  if (process.platform !== 'win32' && ref.startsWith(REVIEW_DIR + '/')) ref = `${String(PC_MAP()[1][0]).replace(/\\/g, '/')}/${ref.slice(REVIEW_DIR.length + 1)}`;
  return `/review-file/${Buffer.from(ref, 'utf8').toString('base64url')}/${encodeURIComponent(path.basename(file))}${v}`;
}

/** Stream a file under the review roots with byte ranges (video seeking). Called by scripts/serve.mjs; auth checked there. */
export function serveReviewFile(req, res, pathname) {
  const m = /^\/review-file\/([A-Za-z0-9_-]+)(?:\/|$)/.exec(pathname);
  let file = null;
  try { file = m ? localPath(Buffer.from(m[1], 'base64url').toString('utf8')) : null; } catch { /* bad link */ }
  const type = file && MEDIA_TYPES[path.extname(file).toLowerCase()];
  if (!file || !type || !path.isAbsolute(file) || !under(file)) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('Not found'); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('Not found'); }
    // links carry ?m=<mtime>, so a changed file gets a new link: the phone can keep these and never download a cut twice
    const versioned = /[?&]m=/.test(req.url || '');
    const etag = `"${st.size.toString(36)}-${Math.round(st.mtimeMs).toString(36)}"`;
    const base = { 'content-type': type, 'accept-ranges': 'bytes', 'x-content-type-options': 'nosniff',
      'cache-control': versioned ? 'private, max-age=31536000, immutable' : 'private, no-cache', etag,
      'content-security-policy': "default-src 'none'; sandbox", 'last-modified': st.mtime.toUTCString() };
    const since = Date.parse(req.headers['if-modified-since'] || '');
    if (req.headers['if-none-match'] === etag || (!req.headers['if-none-match'] && since && Math.floor(st.mtimeMs / 1000) * 1000 <= since)) {
      res.writeHead(304, base); return res.end();
    }
    const pipe = (opts) => fs.createReadStream(file, opts).on('error', () => res.destroy()).pipe(res);
    const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || '');
    if (range && (range[1] || range[2])) {
      const start = range[1] ? Number(range[1]) : Math.max(0, st.size - Number(range[2]));
      const end = range[1] && range[2] ? Math.min(Number(range[2]), st.size - 1) : st.size - 1;
      if (start >= st.size) { res.writeHead(416, { 'content-range': `bytes */${st.size}` }); return res.end(); }
      res.writeHead(206, { ...base, 'content-length': end - start + 1, 'content-range': `bytes ${start}-${end}/${st.size}` });
      return req.method === 'HEAD' ? res.end() : pipe({ start, end });
    }
    res.writeHead(200, { ...base, 'content-length': st.size });
    return req.method === 'HEAD' ? res.end() : pipe();
  });
}

const EXT_OK = /^(webm|m4a|mp4|ogg|wav|mp3|aac|png|jpg|jpeg|webp|heic|gif)$/;
/** Owner upload from the phone (raw body): a voice clip, a drawing, a photo, a finger sketch. Returns the stored path. */
export async function saveUpload(req, { film, kind, ext }) {
  const f = await getFilm(film);
  const e = String(ext || '').toLowerCase().replace(/^\./, '').replace(/;.*$/, '');
  if (!EXT_OK.test(e)) throw new HttpError(400, 'That file type is not accepted here.');
  const k = ['voice', 'drawing', 'photo', 'sketch', 'clip'].includes(kind) ? kind : 'file';
  const dir = path.join(REVIEW_DIR, f.slug || f.id);
  await fsp.mkdir(dir, { recursive: true });
  const file = path.join(dir, `${k}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}.${e}`);
  let size = 0;
  const cap = 200 * 1024 * 1024;
  await pipeline(req, async function* (src) { for await (const c of src) { size += c.length; if (size > cap) throw new HttpError(413, 'Too large'); yield c; } }, fs.createWriteStream(file));
  if (!size) { await fsp.rm(file, { force: true }); throw new HttpError(400, 'The upload was empty.'); }
  return { file, url: fileUrl(file), size };
}

// ---------------------------------------------------------------- tools on this PC (ffmpeg, whisper)
const exe = (name) => {
  const winget = path.join(process.env.LOCALAPPDATA || 'C:\\Users\\This PC\\AppData\\Local', 'Microsoft', 'WinGet', 'Links', `${name}.exe`);
  return fs.existsSync(winget) ? winget : name;
};
const run = (cmd, args, ms = 60000) => new Promise((resolve, reject) => {
  execFile(cmd, args, { timeout: ms, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => (err ? reject(Object.assign(err, { stderr })) : resolve(String(stdout))));
});
async function probeDuration(file) {
  try { return num((await run(exe('ffprobe'), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file], 20000)).trim()); } catch { return null; }
}
// Thumbnails: a film opens with one request per shot (30+). Each used to look the version up in the database and start its
// own ffmpeg, all at once, which held up the video and the page. Now: versions are remembered, the same still is made only
// once, at most two ffmpeg run at a time, and a new version's stills are made as soon as it is added.
const versionFiles = new Map(); // version id -> file
const making = new Map(); // out path -> promise
let thumbSlots = 2;
const thumbWaiters = [];
async function thumbSlot(fn) {
  if (thumbSlots > 0) thumbSlots--; else await new Promise((r) => thumbWaiters.push(r));
  try { return await fn(); } finally { const next = thumbWaiters.shift(); if (next) next(); else thumbSlots++; }
}
/** A small still of a version at time t (cached). */
export async function thumb(versionId, t) {
  let file = versionFiles.get(versionId);
  if (!file) {
    const [v] = isUuid(versionId) ? await db()`select id, file from postroom.review_versions where id = ${versionId}` : [];
    if (!v) throw new HttpError(404, 'Version not found.');
    file = v.file;
    if (versionFiles.size > 500) versionFiles.clear();
    versionFiles.set(versionId, file);
  }
  const sec = Math.max(0, num(t) || 0);
  const dir = path.join(REVIEW_DIR, 'thumbs');
  let mt = 0;
  const src = localPath(file);
  try { mt = Math.round((await fsp.stat(src)).mtimeMs / 1000); } catch { throw new HttpError(404, 'The render file is missing on the PC.'); }
  const out = path.join(dir, `${versionId}-${mt.toString(36)}-${Math.round(sec * 1000)}.jpg`);
  if (fs.existsSync(out)) return out;
  if (!making.has(out)) {
    making.set(out, thumbSlot(async () => {
      if (fs.existsSync(out)) return;
      await fsp.mkdir(dir, { recursive: true });
      const tmp = `${out}.${process.pid}.tmp.jpg`;
      await run(exe('ffmpeg'), ['-v', 'error', '-y', '-ss', String(sec), '-i', src, '-frames:v', '1', '-vf', 'scale=360:-2', '-q:v', '4', tmp], 30000);
      await fsp.rename(tmp, out);
    }).finally(() => making.delete(out)));
  }
  await making.get(out);
  return out;
}
// Phone copies (20 Dec 2026): the link from the server to the phone runs at about 1-3 MB/s, so a full cut (70+ MB) took up to
// a minute to arrive. Each cut also gets a 720p copy (about 10-15 MB a minute, a keyframe every second so scrubbing is quick)
// that the page plays first; the full file stays one tap away (HD). Made one at a time, in the background, on the server
// only (the PC serves its own files over its own network). REVIEW_PROXY=off switches it off.
const PROXY_DIR = () => path.join(REVIEW_DIR, 'proxies');
const proxyOn = () => process.platform !== 'win32' && process.env.REVIEW_PROXY !== 'off';
const proxyMaking = new Map(); // out path -> promise
let proxyQueue = Promise.resolve();
function proxyFor(versionId, src) {
  let st;
  try { st = fs.statSync(src); } catch { return null; }
  return { out: path.join(PROXY_DIR(), `${versionId}-${Math.round(st.mtimeMs / 1000).toString(36)}.mp4`), size: st.size };
}
/** The phone copy of a version if it is ready; otherwise starts making it and returns null. */
export function phoneCopy(versionId, file) {
  if (!proxyOn() || !file || /^https?:\/\//.test(file)) return null;
  const src = localPath(file);
  const p = proxyFor(versionId, src);
  if (!p) return null;
  if (p.size < 12 * 1024 * 1024) return null; // small already: nothing to gain
  if (fs.existsSync(p.out)) return p.out;
  if (!proxyMaking.has(p.out)) {
    const job = proxyQueue.then(async () => {
      if (fs.existsSync(p.out)) return;
      await fsp.mkdir(PROXY_DIR(), { recursive: true });
      const tmp = `${p.out}.${process.pid}.tmp.mp4`;
      try {
        await run('nice', ['-n', '15', exe('ffmpeg'), '-v', 'error', '-y', '-i', src, '-map', '0:v:0', '-map', '0:a:0?',
          '-vf', "scale='min(720,iw)':-2", '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '27', '-maxrate', '2000k', '-bufsize', '4000k',
          '-pix_fmt', 'yuv420p', '-g', '30', '-keyint_min', '30', '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', '-threads', '2', tmp], 15 * 60000);
        const small = (await fsp.stat(tmp)).size;
        if (small >= p.size * 0.8) { await fsp.rm(tmp, { force: true }); await fsp.copyFile(src, p.out).catch(() => {}); return; } // no saving: use the original
        await fsp.rename(tmp, p.out);
      } catch (e) {
        await fsp.rm(tmp, { force: true }).catch(() => {});
        console.error(`${new Date().toISOString()} review phone copy ${versionId}: ${String(e.stderr || e.message).slice(-300)}`);
      }
    });
    proxyQueue = job.catch(() => {});
    proxyMaking.set(p.out, job.finally(() => proxyMaking.delete(p.out)));
  }
  return null;
}

/** Make a version's stills in the background (the film list's t=1 and the middle of every shot, as the page asks for them). */
export function premakeThumbs(versionId, shots = []) {
  const times = [1, ...shots.map((s) => Number(((Number(s.start_s) + Number(s.end_s)) / 2).toFixed(2)))];
  (async () => { for (const t of times) await thumb(versionId, t).catch(() => {}); })();
}

// Voice notes are written out one clip at a time: on the PC by scripts/review_transcribe.py (kept there, not in this repo), on
// the server by the same Whisper the Algorithm brain uses. Until 31 Dec 2026 the server looked for the PC's script, so every
// voice note left since the move came out as "failed".
let voiceQueue = Promise.resolve();
/** Write one voice note down on the server, in whatever language it is spoken. */
export async function hearNote(noteId, file, { write } = {}) {
  let text = null;
  try {
    const senses = await import('./senses.js');
    if (!write && !senses.canHear()) throw new Error('Whisper is not installed here');
    text = (await (write || senses.writeDown)(file, 'auto')).text?.trim() || '';
  } catch (e) { console.error(`${now()} voice note ${noteId} not written down: ${String(e.message).slice(0, 300)}`); }
  await db()`update postroom.review_notes set transcript = ${text || null}, transcript_status = ${text == null ? 'failed' : 'done'}, updated_at = now() where id = ${noteId}`
    .catch((e) => console.error(`voice note ${noteId}: ${e.message}`));
}
/** Notes still waiting for an answer whose voice could not be written down: try again (once a day, by the server's housekeeping). */
export async function rehearNotes({ write } = {}) {
  if (process.platform === 'win32' || (!write && !(await import('./senses.js')).canHear())) return { tried: 0 };
  const rows = await db()`select id, voice from postroom.review_notes where voice is not null and transcript_status = 'failed' and status = any(${OPEN}) order by created_at limit 20`;
  const here = rows.filter((n) => fs.existsSync(localPath(n.voice)));
  for (const n of here) voiceQueue = voiceQueue.then(() => hearNote(n.id, localPath(n.voice), { write }));
  if (write) await voiceQueue;
  return { tried: here.length, voice_missing: rows.length - here.length };
}
function transcribe(noteId, file, hint) {
  if (process.platform !== 'win32') { voiceQueue = voiceQueue.then(() => hearNote(noteId, localPath(file))); return voiceQueue; }
  voiceQueue = voiceQueue.then(() => new Promise((done) => {
    const out = `${file}.txt`;
    const p = spawn(process.env.PYTHON || 'python', [path.join(ROOT, 'scripts', 'review_transcribe.py'), file, out, hint || ''], { cwd: ROOT, windowsHide: true, env: { ...process.env, PATH: `${path.dirname(exe('ffmpeg'))};${process.env.PATH || ''}` } });
    let err = '';
    p.stderr.on('data', (d) => { err += d; if (err.length > 4000) err = err.slice(-4000); });
    const finish = async (ok) => {
      try {
        const text = ok && fs.existsSync(out) ? fs.readFileSync(out, 'utf8').trim() : '';
        await db()`update postroom.review_notes set transcript = ${text || null}, transcript_status = ${ok ? 'done' : 'failed'}, updated_at = now() where id = ${noteId}`;
        if (!ok) console.error(`${new Date().toISOString()} voice note ${noteId} not transcribed: ${err.slice(-400)}`);
      } catch (e) { console.error(`voice note ${noteId}: ${e.message}`); }
      done();
    };
    p.on('error', () => finish(false));
    p.on('close', (code) => finish(code === 0));
  }));
  return voiceQueue;
}

// ---------------------------------------------------------------- shapes
function normWords(w) {
  if (!Array.isArray(w)) return [];
  return w.map((x) => (Array.isArray(x) ? { w: String(x[0]), s: num(x[1]), e: num(x[2]) } : { w: String(x.w ?? x.word ?? x.text ?? ''), s: num(x.s ?? x.start), e: num(x.e ?? x.end) }))
    .filter((x) => x.w && x.s != null).map((x) => ({ ...x, e: x.e ?? x.s + 0.3 }));
}
function normShots(list) {
  // an array of shots, {shots: [...]}, or a map {T01: [start, end], …} / {shots: {T01: [start, end]}} (overlay timing files)
  const src = Array.isArray(list) ? list : list?.shots ?? list;
  const arr = Array.isArray(src) ? src : src && typeof src === 'object'
    ? Object.entries(src).filter(([k, v]) => !k.startsWith('_') && (Array.isArray(v) || (v && typeof v === 'object'))).map(([k, v]) => (Array.isArray(v) ? { key: k, start: v[0], end: v[1] } : { key: k, ...v }))
    : [];
  return arr.map((s, i) => ({
    key: String(s.key ?? s.id ?? s.shot ?? `S${String(i + 1).padStart(2, '0')}`).slice(0, 40),
    idx: i,
    name: s.name ?? s.title ?? null,
    start_s: num(s.start_s ?? s.start ?? s.s) ?? 0,
    end_s: num(s.end_s ?? s.end ?? s.e) ?? 0,
    vo: s.vo ?? s.line ?? s.voice ?? null,
    still: s.still ?? s.image ?? s.panel ?? null,
  }));
}
const withUrls = (o, keys) => { const r = { ...o }; for (const k of keys) r[`${k}_url`] = fileUrl(o[k]); return r; };
const mediaList = (list) => (Array.isArray(list) ? list : []).map((m) => ({ ...m, url: m.file ? fileUrl(m.file) : m.url || null }));
function noteOut(n) {
  return { ...withUrls(n, ['voice', 'drawing']), attachments: mediaList(n.attachments), reply_media: mediaList(n.reply_media) };
}

// ---------------------------------------------------------------- films
export async function getFilm(ref) {
  if (!ref) throw new HttpError(400, 'Which film? Give its id or slug.');
  const r = String(ref).trim();
  const [f] = isUuid(r) ? await db()`select * from postroom.review_films where id = ${r}`
    : await db()`select * from postroom.review_films where lower(slug) = ${r.toLowerCase()} or lower(title) = ${r.toLowerCase()} limit 1`;
  if (!f) throw new HttpError(404, `No review film "${r}".`);
  return f;
}
const slugify = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);

/** Create a film, or update it when its slug (or id) exists. */
// Caption settings the owner sets in Review → Captions. Positions are fractions of the 9:16 frame; size is px at 1080 wide.
const CAPTION_PRESETS = ['house', 'bold', 'clean'];
export function normCaptions(c = {}) {
  const num = (v, lo, hi, d) => (Number.isFinite(+v) ? Math.min(hi, Math.max(lo, +v)) : d);
  const fixes = {};
  for (const [k, v] of Object.entries(c.fixes || {})) if (/^\d+$/.test(k) && String(v).trim()) fixes[k] = String(v).trim().slice(0, 60);
  return {
    preset: CAPTION_PRESETS.includes(c.preset) ? c.preset : 'house',
    y: num(c.y, 0.08, 0.92, 0.72),
    size: Math.round(num(c.size, 28, 120, 52)),
    per_line: Math.round(num(c.per_line, 1, 6, 3)),
    upper: c.upper !== false,
    fixes,
    note: c.note ? String(c.note).slice(0, 500) : undefined,
  };
}

export async function saveFilm(input = {}) {
  const slug = slugify(input.slug || input.title);
  if (!slug) throw new HttpError(400, 'A film needs a title or slug.');
  let existing = null;
  try { existing = await getFilm(input.id || slug); } catch { /* new */ }
  const words = input.words ? normWords(input.words) : null;
  const idea = input.idea_id && isUuid(input.idea_id) ? input.idea_id : null;
  if (existing) {
    const [f] = await db()`update postroom.review_films set
        title = ${input.title ?? existing.title}, brand = ${input.brand ?? existing.brand},
        idea_id = ${idea ?? existing.idea_id}, folder = ${input.folder ? path.resolve(input.folder) : existing.folder},
        words = ${words ? db().json(words) : existing.words}, status = ${input.status ?? existing.status},
        captions = ${input.captions ? db().json({ ...normCaptions(input.captions), updated_at: new Date().toISOString() }) : db().json(existing.captions ?? {})}, updated_at = now()
      where id = ${existing.id} returning *`;
    return f;
  }
  const [f] = await db()`insert into postroom.review_films (slug, title, brand, idea_id, folder, words)
    values (${slug}, ${input.title || slug}, ${input.brand || null}, ${idea}, ${input.folder ? path.resolve(input.folder) : null}, ${db().json(words || [])}) returning *`;
  return f;
}

export async function listFilms({ status = 'active' } = {}) {
  const rows = await db()`select f.*, i.title as idea_title, i.stage as idea_stage,
      (select count(*)::int from postroom.review_versions v where v.film_id = f.id) as versions,
      (select max(n) from postroom.review_versions v where v.film_id = f.id) as latest_n,
      (select v.id from postroom.review_versions v where v.film_id = f.id order by n desc limit 1) as latest_id,
      (select count(*)::int from postroom.review_shots s where s.film_id = f.id) as shots,
      (select count(*)::int from postroom.review_shots s where s.film_id = f.id and s.locked) as locked,
      (select count(*)::int from postroom.review_notes n where n.film_id = f.id and n.status = any(${OPEN})) as open,
      (select count(*)::int from postroom.review_notes n where n.film_id = f.id and n.status = 'fixed') as to_check,
      (select count(*)::int from postroom.review_notes n where n.film_id = f.id and n.status = 'approved') as approved,
      (select max(greatest(n.updated_at, n.created_at)) from postroom.review_notes n where n.film_id = f.id) as last_note_at
    from postroom.review_films f left join postroom.plan_ideas i on i.id = f.idea_id
    where ${status === 'all' ? db()`true` : db()`f.status = ${status}`}
    order by f.updated_at desc`;
  return rows;
}

export async function filmDetail(ref) {
  const f = await getFilm(ref);
  const [versions, shots, panels, notes, idea] = await Promise.all([
    db()`select * from postroom.review_versions where film_id = ${f.id} order by n desc`,
    db()`select * from postroom.review_shots where film_id = ${f.id} order by start_s, idx`,
    db()`select * from postroom.review_panels where film_id = ${f.id} order by idx, created_at`,
    db()`select n.*, v.n as version_n from postroom.review_notes n left join postroom.review_versions v on v.id = n.version_id
      where n.film_id = ${f.id} order by n.created_at desc`,
    f.idea_id ? db()`select id, title, stage, brand from postroom.plan_ideas where id = ${f.idea_id}` : [],
  ]);
  return {
    ...f,
    words: normWords(f.words),
    idea: idea[0] || null,
    versions: versions.map((v) => {
      const out = { ...withUrls(v, ['file']), words: v.words ? normWords(v.words) : null };
      const copy = phoneCopy(v.id, v.file);
      if (copy) { out.full_url = out.file_url; out.file_url = fileUrl(copy); }
      return out;
    }),
    shots: shots.map((s) => withUrls(s, ['still'])),
    panels: panels.map((p) => withUrls(p, ['image', 'sketch'])),
    notes: notes.map(noteOut),
  };
}

// ---------------------------------------------------------------- versions and shots (the pipeline writes these)
/** Add a render as the film's next version. Creates the film when `film` is new and a title is given. */
export async function addVersion({ film, title, brand, idea_id, folder, file, label, note, shots, shots_file, words, notify: wantNotify = true }) {
  let f;
  try { f = await getFilm(film); } catch (e) {
    if (e.status !== 404) throw e;
    f = await saveFilm({ slug: film, title: title || film, brand, idea_id, folder });
  }
  if (folder || idea_id || brand) f = await saveFilm({ id: f.id, slug: f.slug, folder, idea_id, brand });
  const abs = resolveFile(file, f.folder);
  if (!abs || !fs.existsSync(abs)) throw new HttpError(400, `Render not found on the PC: ${abs || file}`);
  if (!under(abs)) throw new HttpError(400, `Renders must live under ${ROOTS().join(' or ')}.`);
  const [{ n }] = await db()`select coalesce(max(n), 0)::int + 1 as n from postroom.review_versions where film_id = ${f.id}`;
  const dur = await probeDuration(abs);
  const w = words ? normWords(typeof words === 'string' ? JSON.parse(fs.readFileSync(resolveFile(words, f.folder), 'utf8')) : words) : null;
  const [v] = await db()`insert into postroom.review_versions (film_id, n, label, file, note, duration_s, words)
    values (${f.id}, ${n}, ${label || null}, ${abs}, ${note || null}, ${dur}, ${w ? db().json(w) : null}) returning *`;
  if (w) await db()`update postroom.review_films set words = ${db().json(w)} where id = ${f.id}`;
  let shotResult = null;
  if (shots || shots_file) shotResult = await setShots({ film: f.id, shots, file: shots_file, version: v.id });
  await db()`update postroom.review_films set updated_at = now() where id = ${f.id}`;
  if (process.env.REVIEW_PREMAKE !== 'off') {
    const list = shotResult ? await db()`select start_s, end_s from postroom.review_shots where film_id = ${f.id}` : [];
    premakeThumbs(v.id, list);
  }
  phoneCopy(v.id, abs);
  if (wantNotify !== false && process.env.REVIEW_PUSH !== 'off') {
    const { notify } = await import('./notify.js');
    await notify({ kind: 'review', title: `${f.title}: v${n} ready${label ? ` (${label})` : ''}`, body: note ? String(note).slice(0, 300) : 'Tap to review it.', url: `/#/review?film=${encodeURIComponent(f.slug || f.id)}` });
  }
  return { film: f.slug || f.id, version: { id: v.id, n, label: v.label, file: abs, duration_s: dur, url: fileUrl(abs) }, shots: shotResult };
}

/**
 * Set the film's shots from the pipeline's JSON (array of {key|id, name, start, end, vo, still}, or {shots:[…]}), given
 * inline or as a file path. Locked shots are never changed unless force=true; the answer lists what was held back.
 */
export async function setShots({ film, shots, file, version, force = false }) {
  const f = await getFilm(film);
  let list = shots;
  if (!list && file) {
    const abs = resolveFile(file, f.folder);
    try { list = JSON.parse(fs.readFileSync(abs, 'utf8')); } catch (e) { throw new HttpError(400, `Could not read shots JSON ${abs}: ${e.message}`); }
  }
  if (typeof list === 'string') list = JSON.parse(list);
  const norm = normShots(list);
  if (!norm.length) throw new HttpError(400, 'No shots given.');
  const existing = new Map((await db()`select * from postroom.review_shots where film_id = ${f.id}`).map((s) => [s.key, s]));
  const held = [];
  let saved = 0;
  for (const s of norm) {
    const old = existing.get(s.key);
    const still = s.still ? resolveFile(s.still, f.folder) : null;
    if (old?.locked && !force) {
      const changed = Math.abs(old.start_s - s.start_s) > 0.02 || Math.abs(old.end_s - s.end_s) > 0.02 || (s.vo ?? old.vo) !== old.vo;
      if (changed) held.push({ key: s.key, locked_at: old.locked_at, was: { start: old.start_s, end: old.end_s, vo: old.vo }, asked: { start: s.start_s, end: s.end_s, vo: s.vo } });
      continue;
    }
    await db()`insert into postroom.review_shots (film_id, key, idx, name, start_s, end_s, vo, still)
      values (${f.id}, ${s.key}, ${s.idx}, ${s.name}, ${s.start_s}, ${s.end_s}, ${s.vo}, ${still})
      on conflict (film_id, key) do update set idx = excluded.idx, name = coalesce(excluded.name, postroom.review_shots.name),
        start_s = excluded.start_s, end_s = excluded.end_s, vo = coalesce(excluded.vo, postroom.review_shots.vo),
        still = coalesce(excluded.still, postroom.review_shots.still), updated_at = now()`;
    saved++;
  }
  const v = version ? (await db()`select id from postroom.review_versions where (id::text = ${String(version)} or (film_id = ${f.id} and n::text = ${String(version).replace(/^v/i, '')})) limit 1`)[0]
    : (await db()`select id from postroom.review_versions where film_id = ${f.id} order by n desc limit 1`)[0];
  if (v) await db()`update postroom.review_versions set shots = ${db().json(norm)} where id = ${v.id}`;
  await db()`update postroom.review_films set updated_at = now() where id = ${f.id}`;
  return { saved, held_locked: held, note: held.length ? `${held.length} locked shot(s) were NOT changed. Ask the owner to unlock them first.` : undefined };
}

export async function updateShot(id, patch = {}) {
  const [s] = await db()`select * from postroom.review_shots where id = ${id}`;
  if (!s) throw new HttpError(404, 'Shot not found.');
  const locked = patch.locked == null ? s.locked : !!patch.locked;
  const status = ['review', 'changes', 'approved'].includes(patch.status) ? patch.status : s.status;
  const [r] = await db()`update postroom.review_shots set locked = ${locked}, locked_at = ${locked ? (s.locked ? s.locked_at : new Date()) : null},
      status = ${status}, updated_at = now() where id = ${id} returning *`;
  return withUrls(r, ['still']);
}

// ---------------------------------------------------------------- storyboard panels
export async function savePanel(filmRef, input = {}, id = null) {
  const f = await getFilm(filmRef);
  const pick = (k) => (input[k] === undefined ? undefined : input[k]);
  if (id) {
    const [p] = await db()`select * from postroom.review_panels where id = ${id} and film_id = ${f.id}`;
    if (!p) throw new HttpError(404, 'Panel not found.');
    const v = (k, d) => (pick(k) === undefined ? d : pick(k));
    const [r] = await db()`update postroom.review_panels set idx = ${num(v('idx', p.idx)) ?? p.idx}, shot_key = ${v('shot_key', p.shot_key)},
        image = ${input.image !== undefined ? resolveFile(input.image, f.folder) : p.image}, sketch = ${input.sketch !== undefined ? resolveFile(input.sketch, f.folder) : p.sketch},
        vo = ${v('vo', p.vo)}, start_s = ${num(v('start_s', p.start_s))}, end_s = ${num(v('end_s', p.end_s))}, note = ${v('note', p.note)}, updated_at = now()
      where id = ${id} returning *`;
    return withUrls(r, ['image', 'sketch']);
  }
  const [{ next }] = await db()`select coalesce(max(idx), 0) + 1 as next from postroom.review_panels where film_id = ${f.id}`;
  const [r] = await db()`insert into postroom.review_panels (film_id, idx, shot_key, image, sketch, vo, start_s, end_s, note, created_by)
    values (${f.id}, ${num(input.idx) ?? next}, ${input.shot_key || null}, ${resolveFile(input.image, f.folder)}, ${resolveFile(input.sketch, f.folder)},
      ${input.vo || null}, ${num(input.start_s)}, ${num(input.end_s)}, ${input.note || null}, ${input.created_by || 'owner'}) returning *`;
  return withUrls(r, ['image', 'sketch']);
}
export async function deletePanel(id) {
  await db()`delete from postroom.review_panels where id = ${id}`;
  return { ok: true };
}

// ---------------------------------------------------------------- notes
export async function addNote(filmRef, input = {}, { by = 'owner' } = {}) {
  const f = await getFilm(filmRef);
  const target = ['frame', 'shot', 'panel', 'word', 'film'].includes(input.target) ? input.target : 'frame';
  const text = input.text ? String(input.text).slice(0, 8000) : null;
  const voice = input.voice ? resolveFile(input.voice, f.folder) : null;
  const drawing = input.drawing ? resolveFile(input.drawing, f.folder) : null;
  for (const p of [voice, drawing]) if (p && !under(p)) throw new HttpError(400, 'File is outside the review folders.');
  const attachments = (Array.isArray(input.attachments) ? input.attachments : []).slice(0, 12).map((a) => (
    a.file ? { kind: a.kind || 'photo', file: resolveFile(a.file, f.folder), label: a.label || null } : { kind: 'link', url: String(a.url || '').slice(0, 1000), label: a.label || null }
  )).filter((a) => a.file || /^https?:\/\//.test(a.url || ''));
  if (!text && !voice && !drawing && !attachments.length) throw new HttpError(400, 'A note needs words, a voice clip, a drawing or an attachment.');
  let versionId = input.version_id && isUuid(input.version_id) ? input.version_id : null;
  if (!versionId) versionId = (await db()`select id from postroom.review_versions where film_id = ${f.id} order by n desc limit 1`)[0]?.id || null;
  let shotKey = input.shot_key || null;
  const t = num(input.t);
  if (!shotKey && t != null) shotKey = (await db()`select key from postroom.review_shots where film_id = ${f.id} and start_s <= ${t} and end_s > ${t} order by start_s desc limit 1`)[0]?.key || null;
  const [n] = await db()`insert into postroom.review_notes (film_id, version_id, target, shot_key, panel_id, word, t, text, drawing, voice, transcript_status, attachments, author, log)
    values (${f.id}, ${versionId}, ${target}, ${shotKey}, ${input.panel_id && isUuid(input.panel_id) ? input.panel_id : null}, ${input.word || null}, ${t},
      ${text}, ${drawing}, ${voice}, ${voice ? 'pending' : 'none'}, ${db().json(attachments)}, ${by},
      ${db().json([{ at: now(), by, status: 'new', text: text ? text.slice(0, 200) : voice ? '(voice note)' : '(drawing)' }])}) returning *`;
  await db()`update postroom.review_films set updated_at = now() where id = ${f.id}`;
  if (voice) transcribe(n.id, voice, `${f.title}${f.brand ? `, ${f.brand}` : ''}`);
  return noteOut(n);
}

/** Owner side: ✓ (approved), ✗ (rejected, with why), or edit the words; also reopen. */
export async function ownerNote(id, patch = {}) {
  const [n] = await db()`select * from postroom.review_notes where id = ${id}`;
  if (!n) throw new HttpError(404, 'Note not found.');
  const log = Array.isArray(n.log) ? n.log : [];
  let status = n.status;
  if (patch.status) {
    if (!STATUSES.includes(patch.status)) throw new HttpError(400, 'Unknown status.');
    status = patch.status;
    log.push({ at: now(), by: 'owner', status, text: patch.why ? String(patch.why).slice(0, 2000) : undefined });
  }
  const text = patch.text !== undefined ? String(patch.text || '').slice(0, 8000) : n.text;
  if (patch.why && !patch.status) log.push({ at: now(), by: 'owner', text: String(patch.why).slice(0, 2000) });
  const [r] = await db()`update postroom.review_notes set status = ${status}, text = ${text}, log = ${db().json(log)},
      decided_at = ${['approved', 'rejected'].includes(status) && status !== n.status ? new Date() : n.decided_at}, updated_at = now()
    where id = ${id} returning *`;
  return noteOut(r);
}
export async function deleteNote(id) {
  await db()`delete from postroom.review_notes where id = ${id}`;
  return { ok: true };
}

// "6 notes fixed" pushes: Claude's replies are gathered for a minute, then one notification per film
const pendingFixed = new Map(); // film id → { count, timer, title, slug }
async function sendFixedPush(f, count) {
  pendingFixed.delete(f.id);
  const { notify } = await import('./notify.js');
  await notify({ kind: 'review', title: `${f.title}: ${count} note${count === 1 ? '' : 's'} fixed`, body: 'Tap to check them: ✓ or ✗ each one.', url: `/#/review?film=${encodeURIComponent(f.slug || f.id)}&tab=notes&filter=check` });
}
function queueFixedPush(f) {
  if (process.env.REVIEW_PUSH === 'off') return; // the test harness never pushes
  const cur = pendingFixed.get(f.id) || { count: 0, f };
  clearTimeout(cur.timer);
  cur.count += 1;
  cur.timer = setTimeout(() => sendFixedPush(f, cur.count).catch(() => {}), Number(process.env.REVIEW_PUSH_DELAY_MS || 60000));
  cur.timer.unref?.();
  pendingFixed.set(f.id, cur);
}
/** Send the gathered "N notes fixed" pushes now (the command line calls this before it exits). */
export async function flushFixedPushes() {
  for (const cur of [...pendingFixed.values()]) { clearTimeout(cur.timer); await sendFixedPush(cur.f, cur.count); }
}

/** Claude side: reply to a note ("heard / changed"), move its status, attach before/after media. */
export async function replyNote({ id, reply, status, media, notify: wantNotify = true }) {
  const [n] = await db()`select * from postroom.review_notes where id = ${id}`;
  if (!n) throw new HttpError(404, 'Note not found.');
  if (status && !['new', 'fixing', 'fixed'].includes(status)) throw new HttpError(400, 'Claude can set new, fixing or fixed. Only the owner approves or rejects.');
  const [f] = await db()`select * from postroom.review_films where id = ${n.film_id}`;
  const add = (Array.isArray(media) ? media : media ? [media] : []).map((m) => {
    const file = m.file ? resolveFile(m.file, f.folder) : null;
    if (file && (!under(localPath(file)) || !fs.existsSync(localPath(file)))) throw new HttpError(400, `Media not found under the review folders: ${file}`);
    return { kind: m.kind || 'after', file, url: file ? null : m.url || null, label: m.label || null, t: num(m.t) };
  });
  const log = Array.isArray(n.log) ? n.log : [];
  log.push({ at: now(), by: 'claude', status: status || undefined, text: reply ? String(reply).slice(0, 2000) : undefined });
  const [r] = await db()`update postroom.review_notes set reply = ${reply != null ? String(reply).slice(0, 8000) : n.reply},
      status = ${status || n.status}, reply_media = ${db().json([...(Array.isArray(n.reply_media) ? n.reply_media : []), ...add])},
      log = ${db().json(log)}, replied_at = now(), updated_at = now() where id = ${id} returning *`;
  if (status === 'fixed' && n.status !== 'fixed' && wantNotify !== false) queueFixedPush(f);
  return noteOut(r);
}

/** Notes for Claude: by film and status ("open" = new, fixing, rejected; "check" = fixed, waiting for the owner). */
export async function listNotes({ film, status = 'open', shot, since, limit = 100 } = {}) {
  const f = film ? await getFilm(film) : null;
  const st = String(status || 'open');
  const want = st === 'all' ? STATUSES : st === 'open' ? OPEN : st === 'check' ? ['fixed'] : st.split(',').map((s) => s.trim()).filter((s) => STATUSES.includes(s));
  const rows = await db()`select n.*, f.title as film_title, f.slug as film_slug, f.folder as film_folder, v.n as version_n, v.file as version_file,
      p.vo as panel_vo, p.image as panel_image, p.sketch as panel_sketch, s.name as shot_name, s.start_s as shot_start, s.end_s as shot_end, s.vo as shot_vo, s.locked as shot_locked
    from postroom.review_notes n join postroom.review_films f on f.id = n.film_id
    left join postroom.review_versions v on v.id = n.version_id
    left join postroom.review_panels p on p.id = n.panel_id
    left join postroom.review_shots s on s.film_id = n.film_id and s.key = n.shot_key
    where n.status = any(${want}) ${f ? db()`and n.film_id = ${f.id}` : db()``} ${shot ? db()`and n.shot_key = ${shot}` : db()``}
      ${since ? db()`and greatest(n.updated_at, n.created_at) > ${new Date(since)}` : db()``}
    order by n.t nulls last, n.created_at limit ${Math.min(Number(limit) || 100, 500)}`;
  return rows.map((n) => ({
    id: n.id, film: n.film_slug || n.film_title, status: n.status, target: n.target, version: n.version_n ? `v${n.version_n}` : null,
    t: n.t, shot: n.shot_key ? { key: n.shot_key, name: n.shot_name, start: n.shot_start, end: n.shot_end, vo: n.shot_vo, locked: n.shot_locked } : null,
    word: n.word, text: n.text, transcript: n.transcript, transcript_status: n.transcript_status !== 'none' ? n.transcript_status : undefined,
    voice_file: n.voice || undefined, drawing_file: n.drawing || undefined,
    panel: n.panel_id ? { id: n.panel_id, vo: n.panel_vo, image: n.panel_image, sketch: n.panel_sketch } : undefined,
    attachments: (n.attachments || []).length ? n.attachments : undefined, version_file: n.version_file || undefined,
    reply: n.reply || undefined, reply_media: (n.reply_media || []).length ? n.reply_media : undefined,
    log: n.log, created_at: n.created_at, updated_at: n.updated_at,
  }));
}

export async function counts() {
  const [r] = await db()`select count(*) filter (where n.status = 'fixed')::int as to_check, count(*) filter (where n.status = any(${OPEN}))::int as open
    from postroom.review_notes n join postroom.review_films f on f.id = n.film_id where f.status = 'active'`;
  return r;
}

// ---------------------------------------------------------------- delete finished films
/**
 * Delete films from Review with everything that belongs to them (owner, 31 Dec 2026: "manage server and delete old review
 * files"): the film, its versions, shots, panels and notes, the uploads and stills, and the server's copies of its cuts. Only
 * the files these rows name are touched, never the film's own folder. A film with notes still waiting is left alone, and so
 * is a file another film uses. Never on the PC, and no cut is deleted if the folder could be the PC's own (see below).
 */
export async function deleteFilms({ films = [], dryRun = false } = {}) {
  if (process.platform === 'win32') throw new HttpError(400, 'Only on the server.');
  // a chat that started before this option existed sends the list as text
  if (typeof films === 'string') films = films.replace(/[[\]"']/g, ' ').split(/[\s,]+/).filter(Boolean);
  if (!Array.isArray(films) || !films.length) throw new HttpError(400, 'Which films? Give their slugs.');
  const linked = videosLinkedToPc(path.resolve(VIDEOS));
  const filesOf = async (id) => {
    const paths = new Set();
    const walk = (v) => {
      if (typeof v === 'string') { if (/^([A-Za-z]:[\\/]|\/)/.test(v) && MEDIA_TYPES[path.extname(v).toLowerCase()]) paths.add(path.resolve(localPath(v))); }
      else if (v && typeof v === 'object') Object.values(v).forEach(walk);
    };
    for (const t of ['review_notes', 'review_panels', 'review_shots', 'review_versions']) (await db().unsafe(`select row_to_json(x) as r from postroom.${t} x where film_id = $1`, [id])).forEach((x) => walk(x.r));
    return paths;
  };
  const chosen = [];
  for (const ref of films) { const f = await getFilm(ref); if (!chosen.some((x) => x.id === f.id)) chosen.push(f); }
  const others = new Set();
  for (const o of await db()`select id from postroom.review_films where not (id = any(${chosen.map((f) => f.id)}::uuid[]))`) for (const p of await filesOf(o.id)) others.add(p);
  const out = [];
  for (const f of chosen) {
    const [{ n: waiting }] = await db()`select count(*)::int as n from postroom.review_notes where film_id = ${f.id} and status = any(${OPEN})`;
    if (waiting) { out.push({ film: f.slug, skipped: `${waiting} note(s) still waiting for an answer` }); continue; }
    const versions = (await db()`select id from postroom.review_versions where film_id = ${f.id}`).map((v) => v.id);
    const own = path.join(REVIEW_DIR, f.slug || f.id);
    const made = [path.join(REVIEW_DIR, 'thumbs'), PROXY_DIR()].flatMap((d) => (fs.existsSync(d) ? fs.readdirSync(d) : []).filter((x) => versions.some((v) => x.startsWith(v))).map((x) => path.join(d, x)));
    const uploads = fs.existsSync(own) ? fs.readdirSync(own, { recursive: true }).map((x) => path.join(own, String(x))) : [];
    const r = { film: f.slug, versions: versions.length, files: 0, mb: 0, kept_shared: 0, kept_linked_to_pc: 0, no_permission: 0, cuts: [] };
    for (const file of new Set([...await filesOf(f.id), ...made, ...uploads])) {
      if (!under(file)) continue;
      let st; try { st = fs.statSync(file); } catch { continue; }
      if (!st.isFile()) continue;
      if (others.has(file)) { r.kept_shared++; continue; }
      const inReview = under(file, [path.resolve(REVIEW_DIR)]);
      if (linked && !inReview) { r.kept_linked_to_pc++; continue; }
      try { if (dryRun) fs.accessSync(path.dirname(file), fs.constants.W_OK); else fs.rmSync(file); } catch { r.no_permission++; continue; }
      r.files++; r.mb += st.size / 1e6;
      if (!inReview && /\.(mp4|mov|m4v)$/i.test(file)) r.cuts.push(path.basename(file));
    }
    r.mb = Math.round(r.mb);
    if (!dryRun) {
      if (fs.existsSync(own)) try { fs.rmSync(own, { recursive: true, force: true }); } catch { /* a file we may not delete is counted above */ }
      versions.forEach((v) => versionFiles.delete(v));
      await db()`delete from postroom.review_films where id = ${f.id}`; // versions, shots, panels and notes go with it
    }
    out.push(r);
  }
  return { films: out, freed_mb: out.reduce((a, r) => a + (r.mb || 0), 0), linked_reason: linked, dry_run: !!dryRun };
}

/** Why the server's cut folder might be the PC's own files (then nothing in it is deleted), or null. */
function videosLinkedToPc(dir) {
  try {
    const mounts = fs.readFileSync('/proc/mounts', 'utf8').split('\n').map((l) => l.split(' ')).filter((x) => x[1]);
    const mount = mounts.filter(([, mp]) => dir === mp || dir.startsWith(mp.replace(/\/$/, '') + '/')).sort((a, b) => b[1].length - a[1].length)[0];
    if (mount && /^(nfs|nfs4|cifs|smb|smb3|9p|davfs|fuse)/.test(mount[2])) return `a network folder (${mount[2]})`;
  } catch { /* no /proc */ }
  for (let d = dir; ; d = path.dirname(d)) {
    for (const m of ['.stfolder', '.stignore', '.sync', '.resilio-sync', '.unison']) if (fs.existsSync(path.join(d, m))) return `a synced folder (${m})`;
    if (path.dirname(d) === d) break;
  }
  try {
    for (const pid of fs.readdirSync('/proc').filter((x) => /^\d+$/.test(x))) {
      let c = ''; try { c = fs.readFileSync(`/proc/${pid}/comm`, 'utf8').trim(); } catch { continue; }
      if (/^(syncthing|unison|lsyncd|rclone|resilio|rslsync|mutagen)/i.test(c)) return `a sync program is running (${c})`;
    }
  } catch { /* no /proc */ }
  return null;
}
