// A brain page for other creators (owner, 30 Dec 2026: "give access to … their brain model… whatever new reel they make they
// test on this… on the page we ask them for a consent when uploading").
// Each guest has a private link, and that link opens nothing but their own page: they put a reel in before posting it and see the
// numbers it should get next to THEIR usual results, never ours. Once it is posted they type in what really happened, and their own
// predictions learn from it.
//   consent   asked at every upload. Using the page needs a yes. Letting the reel teach the shared predictor is a second question,
//             off until they tick it; only those reels reach anyone else's predictions, as distances from the guest's usual.
//   video     never enters the media library, never gets a web address, and is deleted as soon as the test is done.
//   ours      our numbers, our learnings and other guests are never sent to a guest.
import path from 'node:path';
import fs from 'node:fs/promises';
import { db, HttpError, APP_URL, randomId, body, logEvent } from './core.js';
import { storageMode, LOCAL_DIR } from './storage.js';
import { resolveBrand } from './videolab.js';
import { advise, openingStrip } from './brain.js';
import { measureVideo } from './signals.js';
import { STATS } from './predictor.js';
import * as sense from './senses.js';

export const A_DAY = 5; // each test costs a Claude call and a few minutes of this server
const MAX_BYTES = 300 * 1024 * 1024, PIECE = 9 * 1024 * 1024;
const OWN = 8, BORROWED = 3; // how many reels the usual counts for: their own numbers, or ours while theirs are unknown
const DIR = () => path.join(path.dirname(LOCAL_DIR()), 'guest-uploads');
const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

let ready;
export function ensureGuests() {
  ready ||= db().unsafe(`
    create table if not exists postroom.brain_guests (
      id uuid primary key default gen_random_uuid(),
      name text not null,
      token text not null unique,
      base text not null,
      active boolean not null default true,
      usual jsonb,
      middles jsonb,
      runs jsonb not null default '{}',
      created_at timestamptz not null default now()
    );
    create table if not exists postroom.guest_reels (
      id uuid primary key default gen_random_uuid(),
      guest_id uuid not null references postroom.brain_guests(id) on delete cascade,
      title text,
      caption text,
      script text,
      cover bytea,
      status text not null default 'working' check (status in ('working', 'ready', 'failed')),
      consent jsonb not null,
      signals jsonb,
      guess jsonb,
      advice jsonb,
      real jsonb,
      real_at timestamptz,
      error text,
      created_at timestamptz not null default now()
    );
    create index if not exists guest_reels_guest on postroom.guest_reels (guest_id, created_at desc);
    alter table postroom.brain_guests enable row level security;
    alter table postroom.guest_reels enable row level security;
    do $$ begin
      if exists (select 1 from pg_roles where rolname = 'postroom_app') then
        drop policy if exists postroom_app_all on postroom.brain_guests;
        create policy postroom_app_all on postroom.brain_guests for all to postroom_app using (true) with check (true);
        drop policy if exists postroom_app_all on postroom.guest_reels;
        create policy postroom_app_all on postroom.guest_reels for all to postroom_app using (true) with check (true);
        grant select, insert, update, delete on postroom.brain_guests, postroom.guest_reels to postroom_app;
      end if;
    end $$;`).catch((e) => { ready = null; throw e; });
  return ready;
}

// ---------- the owner's side ----------
// after the # the token is never sent to a server or to another site as part of an address
const linkOf = (g) => `${APP_URL()}/#/reel-test/${g.token}`;
const numbers = (o, keep) => { const r = Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, num(v)]).filter(([k, v]) => v != null && keep(k, v))); return Object.keys(r).length ? r : null; };
const parsed = (v) => { if (typeof v !== 'string') return v; try { return JSON.parse(v); } catch { throw new HttpError(400, 'Send the usual numbers as an object.'); } };
const cleanName = (v) => { const n = String(v || '').trim().slice(0, 60); if (!n) throw new HttpError(400, 'Who is it for? Give a name.'); return n; };
export async function listGuests() {
  await ensureGuests();
  const rows = await db()`select g.*, count(r.id)::int as tests, count(r.id) filter (where r.real is not null)::int as results,
      count(r.id) filter (where r.real is not null and r.signals is not null and (r.consent->>'train')::boolean)::int as teaching, max(r.created_at) as last_test
    from postroom.brain_guests g left join postroom.guest_reels r on r.guest_id = g.id group by g.id order by g.created_at`;
  return rows.map((g) => ({ id: g.id, name: g.name, base: g.base, active: g.active, link: linkOf(g), knows_usual: !!g.usual, tests: g.tests, results: g.results, teaching: g.teaching, last_test: g.last_test }));
}
/** `usual`: the page's usual numbers (skip, watched, likes …). `middles`: the usual value of each signal. Both are middles, never one reel. */
export async function createGuest({ name, brand, usual = null, middles = null }) {
  await ensureGuests();
  const base = await resolveBrand(brand), model = await sense.modelOf(base);
  if (!model) throw new HttpError(400, `The brain has no predictor for ${base} yet.`);
  const n = cleanName(name);
  if ((await db()`select 1 from postroom.brain_guests where lower(name) = ${n.toLowerCase()}`).length) throw new HttpError(400, `${n} already has a link.`);
  const names = new Set(model.features.map((f) => f[0]));
  await db()`insert into postroom.brain_guests (name, token, base, usual, middles) values (${n}, ${randomId(24)}, ${base}, ${json(numbers(parsed(usual), (k, v) => STATS[k] && v > 0))}, ${json(numbers(parsed(middles), (k) => names.has(k)))})`;
  return (await listGuests()).find((g) => g.name === n);
}
const json = (v) => (v ? db().json(v) : null);
/** From a chat (mcp.js): make a creator's link, or change it when that name already has one. */
export async function setGuest({ name, brand, ...rest }) {
  const g = (await listGuests()).find((x) => x.name.toLowerCase() === String(name || '').trim().toLowerCase());
  return g ? updateGuest(g.id, rest) : createGuest({ name, brand, ...rest });
}
export async function updateGuest(id, { name, active, usual, middles, new_link } = {}) {
  await ensureGuests();
  const [g] = await db()`select * from postroom.brain_guests where id = ${uuid(id)}`;
  if (!g) throw new HttpError(404, 'That person has no link.');
  await db()`update postroom.brain_guests set name = ${name === undefined ? g.name : cleanName(name)}, active = ${active === undefined ? g.active : !!active}, token = ${new_link ? randomId(24) : g.token},
    usual = ${usual === undefined ? json(g.usual) : json(numbers(parsed(usual), (k, v) => STATS[k] && v > 0))}, middles = ${middles === undefined ? json(g.middles) : json(numbers(parsed(middles), () => true))} where id = ${g.id}`;
  return (await listGuests()).find((x) => x.id === g.id);
}
export async function removeGuest(id) {
  await ensureGuests();
  const reels = await db()`select id from postroom.guest_reels where guest_id = ${uuid(id)}`;
  const r = await db()`delete from postroom.brain_guests where id = ${uuid(id)}`;
  await Promise.all(reels.map((x) => drop(x.id)));
  return { removed: r.count };
}
const uuid = (v) => { if (!/^[0-9a-f-]{36}$/i.test(String(v || ''))) throw new HttpError(404, 'Not found'); return String(v); };

// ---------- learning ----------
const settled = (r) => r.signals && r.real;
const modelFor = (g, base) => ({ ...base, features: base.features.map(([k, mid, spread]) => [k, num(g.middles?.[k]) ?? mid, spread]) });
const usualFor = (g, base) => Object.fromEntries(Object.keys(STATS).map((k) => [k, num(g.usual?.[k]) ?? num(base.usual?.[k])]).filter(([, v]) => v != null));
/** The guest's own finished reels, held steady by their usual numbers so that the first few reels don't swing everything. */
function rowsFor(g, base, reels) {
  const usual = usualFor(g, base), theirs = Object.fromEntries(Object.entries(usual).filter(([k]) => num(g.usual?.[k]) != null));
  const hold = (real, n) => Array.from({ length: n }, () => ({ signals: null, real, fresh: false }));
  return [...hold(usual, BORROWED), ...hold(theirs, OWN - BORROWED), ...reels.filter(settled).map((r) => ({ signals: r.signals, real: r.real, fresh: true }))];
}
/** Reels whose makers said yes to teaching the shared predictor, for a brand of ours or (`except`) for another guest. */
export async function lentTo(brand, except = null) {
  await ensureGuests();
  const rows = await db()`select g.id, g.usual, g.middles, r.signals, r.real from postroom.guest_reels r join postroom.brain_guests g on g.id = r.guest_id
    where g.base = ${brand} and r.real is not null and r.signals is not null and (r.consent->>'train')::boolean and g.id is distinct from ${except}`;
  if (!rows.length) return [];
  const base = await sense.modelOf(brand);
  if (!base) return [];
  const by = new Map();
  for (const r of rows) { if (!by.has(r.id)) by.set(r.id, { usual: r.middles || {}, mids: usualFor(r, base), rows: [] }); by.get(r.id).rows.push({ signals: r.signals, real: r.real }); }
  return [...by.values()];
}

// ---------- one test ----------
const fileOf = (id) => path.join(DIR(), `${id}.video`);
const drop = (id) => fs.rm(fileOf(id), { force: true }).catch(() => {});
const TOOLS = { ask: null, strip: openingStrip, measure: measureVideo, write: sense.writeDown, sheet: sense.contactSheet };
async function run(id, tools) {
  const [r] = await db()`select r.*, g.name, g.base, g.usual, g.middles from postroom.guest_reels r join postroom.brain_guests g on g.id = r.guest_id where r.id = ${id} and r.status = 'working'`;
  if (!r) return drop(id);
  const { ask, strip, measure, write, sheet } = { ...TOOLS, ...tools }, file = fileOf(id);
  try {
    const base = await sense.modelOf(r.base);
    if (!base) throw new HttpError(503, 'The brain is switched off right now. Try again later.');
    const [seen, opening] = await Promise.all([measure(file), strip(file)]).catch((e) => { throw new HttpError(400, /shorter than/.test(e.message) ? e.message : 'That video could not be read. Export it as MP4 and try again.'); });
    let heard = null;
    if (!r.script && (write !== sense.writeDown || sense.canHear())) heard = await write(file).catch(() => null);
    const text = r.script || heard?.text || '';
    const [g, tips] = await Promise.all([
      sense.gather({ seen, heard, script: r.script || '', caption: r.caption || '', cover: r.cover, title: r.title, opening, sheet: await sheet(file, seen.signals.dur).catch(() => null), ask }),
      text.length >= 40 ? advise(r.name, text.slice(0, 8000), r.title, opening, ask, { proven: false }).catch(() => null) : null,
    ]);
    const mine = await db()`select signals, real from postroom.guest_reels where guest_id = ${r.guest_id} and real is not null and id <> ${id}`;
    const { learned_from, ...n } = sense.numbersFor(modelFor(r, base), g.signals, rowsFor(r, base, mine), await lentTo(r.base, r.guest_id));
    // where their own usual is not known yet, the one used is ours: it helps the prediction, but it is not theirs to see
    const rough = Object.keys(n.stats).filter((k) => num(r.usual?.[k]) == null && mine.filter((x) => num(x.real?.[k]) != null).length <= BORROWED);
    for (const k of rough) n.stats[k] = { ...n.stats[k], usual: null };
    const guess = { ...n, watch: n.watch_s, brain: g.brain, had: { caption: !!r.caption, cover: !!r.cover, script: r.script ? 'pasted' : heard?.text ? 'heard' : null }, rough };
    await db()`update postroom.guest_reels set status = 'ready', signals = ${db().json(g.signals)}, guess = ${db().json(guess)}, advice = ${json(tips)}, script = ${text.slice(0, 8000) || null}, cover = null, error = null where id = ${id}`;
  } catch (e) {
    const said = e instanceof HttpError ? e.message : 'The test stopped halfway. Please upload the reel again.';
    await db()`update postroom.guest_reels set status = 'failed', cover = null, error = ${said} where id = ${id}`;
    // a test that failed does not count for today
    await db()`update postroom.brain_guests set runs = runs - ${id}::text where id = ${r.guest_id}`;
    if (!(e instanceof HttpError)) await logEvent({ level: 'warn', message: `Reel test for ${r.name} failed: ${String(e.message).slice(0, 160)}` });
  } finally { await drop(id); }
}
// one at a time, so guests never slow down posting
let line = Promise.resolve();
const waiting = new Set();
function queue(id, tools) {
  if (waiting.has(id)) return line;
  waiting.add(id);
  line = line.then(() => run(id, tools)).catch((e) => console.error(`reel test ${id}: ${e.message}`)).finally(() => waiting.delete(id));
  return line;
}
/** After a restart: carry on with tests that were cut off, and clear away uploads nobody finished. */
export async function resumeGuests(tools = {}) {
  if (storageMode() !== 'local') return; // the uploads live on the server only
  await ensureGuests();
  const files = await fs.readdir(DIR()).catch(() => []);
  for (const f of files) {
    const st = await fs.stat(path.join(DIR(), f)).catch(() => null);
    if (st && Date.now() - st.mtimeMs > 24 * 3600e3 && !waiting.has(f.replace(/\.video$/, ''))) await fs.rm(path.join(DIR(), f), { force: true }).catch(() => {});
  }
  for (const r of await db()`select id, created_at from postroom.guest_reels where status = 'working' order by created_at`) {
    if (waiting.has(r.id)) continue;
    if (await fs.stat(fileOf(r.id)).catch(() => null)) queue(r.id, tools);
    else if (Date.now() - +new Date(r.created_at) > 15 * 60e3) await db()`update postroom.guest_reels set status = 'failed', error = 'The test was interrupted. Please upload the reel again.' where id = ${r.id} and status = 'working'`;
  }
}
/** For the tests: resolves once every queued reel is done. */
export const idle = () => line;

// ---------- the guest's side ----------
async function guestOf(token) {
  await ensureGuests();
  if (!/^[\w-]{24,64}$/.test(String(token || ''))) throw new HttpError(404, 'This link does not work. Ask for a new one.');
  const [g] = await db()`select * from postroom.brain_guests where token = ${String(token)} and active`;
  if (!g) throw new HttpError(404, 'This link was switched off or never existed. Ask for a new one.');
  return g;
}
// runs: { reel id: when }, kept apart from the reels so deleting a test does not give a new one
const today = (g) => Object.values(g.runs || {}).filter((t) => Date.now() - Date.parse(t) < 24 * 3600e3).length;
export async function guestView(token) {
  const g = await guestOf(token);
  const reels = await db()`select id, title, script, status, consent, guess, advice, real, real_at, error, created_at from postroom.guest_reels where guest_id = ${g.id} order by created_at desc limit 60`;
  return {
    name: g.name, a_day: A_DAY, left: Math.max(0, A_DAY - today(g)), can_hear: sense.canHear(), knows_usual: !!g.usual,
    labels: Object.fromEntries(Object.entries(STATS).map(([k, s]) => [k, { label: s.label }])),
    reels: reels.map(({ consent, ...r }) => ({ ...r, train: !!consent?.train })),
  };
}
/** One piece of the video. The same rules as our own uploads: a piece that arrived twice is fine, a gap says where to go on. */
async function piece(g, req, q) {
  const uid = String(q.upload_id || '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 40), offset = num(q.offset) || 0, len = num(req.headers['content-length']) || 0;
  if (uid.length < 8) throw new HttpError(400, 'Bad upload id');
  if (today(g) >= A_DAY) throw new HttpError(429, `That is ${A_DAY} tests today. Come back tomorrow.`);
  await fs.mkdir(DIR(), { recursive: true, mode: 0o700 });
  const mine = `${g.id}-`, part = path.join(DIR(), `${mine}${uid}.part`);
  const have = (await fs.stat(part).catch(() => null))?.size || 0;
  if (!have) for (const f of await fs.readdir(DIR())) if (f.startsWith(mine) && f !== path.basename(part)) await fs.rm(path.join(DIR(), f), { force: true }); // one upload at a time
  if (offset !== have) { req.resume?.(); if (len && offset + len <= have) return { have }; throw new HttpError(409, 'Out of order', { have }); }
  if (len > PIECE || have + len > MAX_BYTES) { req.resume?.(); throw new HttpError(413, 'That video is too big. Keep it under 300 MB.'); }
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > PIECE || have + size > MAX_BYTES) throw new HttpError(413, 'That video is too big. Keep it under 300 MB.'); chunks.push(c); }
  await fs.appendFile(part, Buffer.concat(chunks), { mode: 0o600 });
  return { have: have + size };
}
/** Only real MP4, MOV or WebM files reach ffmpeg: a playlist dressed up as a video could make it open other files. */
async function isVideo(file) {
  const h = await fs.open(file, 'r'), b = Buffer.alloc(12);
  try { await h.read(b, 0, 12, 0); } finally { await h.close(); }
  return b.toString('latin1', 4, 8) === 'ftyp' || b.readUInt32BE(0) === 0x1a45dfa3;
}
async function start(g, b, tools) {
  if (b.consent !== true) throw new HttpError(400, 'Please tick the first box: without your OK the reel is not tested.');
  const uid = String(b.upload_id || '').replace(/[^a-zA-Z0-9]/g, '').slice(0, 40), part = path.join(DIR(), `${g.id}-${uid}.part`);
  const st = await fs.stat(part).catch(() => null);
  if (!st || !st.size || (num(b.size) && st.size !== num(b.size))) throw new HttpError(409, 'The upload is not complete. Please choose the reel again.');
  if (!(await isVideo(part))) { await fs.rm(part, { force: true }); throw new HttpError(400, 'That is not a video this page can read. Use MP4 or MOV.'); }
  const cover = b.cover ? Buffer.from(String(b.cover).replace(/^data:image\/\w+;base64,/, ''), 'base64') : null;
  if (cover && (cover.length > 3e6 || cover.length < 200)) throw new HttpError(400, 'That thumbnail could not be read. Use a JPG or PNG.');
  const consent = { use: true, train: b.train === true, at: new Date().toISOString() };
  const id = await db().begin(async (tx) => {
    const [now] = await tx`select runs from postroom.brain_guests where id = ${g.id} for update`;
    if (today(now) >= A_DAY) throw new HttpError(429, `That is ${A_DAY} tests today. Come back tomorrow.`);
    const [r] = await tx`insert into postroom.guest_reels (guest_id, title, caption, script, cover, consent)
      values (${g.id}, ${String(b.title || '').trim().slice(0, 200) || 'Untitled reel'}, ${String(b.caption || '').trim().slice(0, 3000) || null}, ${String(b.script || '').trim().slice(0, 8000) || null}, ${cover}, ${tx.json(consent)}) returning id`;
    const kept = Object.fromEntries(Object.entries(now.runs).filter(([, t]) => Date.now() - Date.parse(t) < 24 * 3600e3));
    await tx`update postroom.brain_guests set runs = ${tx.json({ ...kept, [r.id]: consent.at })} where id = ${g.id}`;
    await fs.rename(part, fileOf(r.id));
    return r.id;
  });
  queue(id, tools);
  return { id };
}
const REAL = { skip: [0, 100, 'skip rate'], watch: [0, 600, 'watch time'], reach: [1, 1e9, 'accounts reached'], likes: [0, 1e8, 'likes'], comments: [0, 1e8, 'comments'], shares: [0, 1e8, 'shares'], saves: [0, 1e8, 'saves'] };
/** What really happened, as the numbers stand in Insights. Kept the way the predictor wants them: per 100 people reached. */
async function setReal(g, id, b) {
  const [r] = await db()`select id, status, guess from postroom.guest_reels where id = ${uuid(id)} and guest_id = ${g.id}`;
  if (!r) throw new HttpError(404, 'That test is gone.');
  if (r.status !== 'ready') throw new HttpError(400, 'Wait until the test is done.');
  const v = {};
  for (const [k, [lo, hi, label]] of Object.entries(REAL)) { const x = num(b[k]); if (x == null) continue; if (x < lo || x > hi) throw new HttpError(400, `Check the ${label}: ${x} cannot be right.`); v[k] = x; }
  if (v.skip == null && v.reach == null) throw new HttpError(400, 'Fill in at least the skip rate or the accounts reached.');
  const dur = num(r.guess?.length_s), per = (k) => (v.reach && v[k] != null ? Math.round((v[k] / v.reach) * 10000) / 100 : null);
  const real = Object.fromEntries(Object.entries({ skip: v.skip, watch: v.watch, watched: v.watch && dur ? Math.round((1000 * v.watch) / dur) / 10 : null, reach: v.reach, likes: per('likes'), comments: per('comments'), shares: per('shares'), saves: per('saves') }).filter(([, x]) => x != null));
  await db()`update postroom.guest_reels set real = ${db().json(real)}, real_at = now() where id = ${r.id}`;
  return { real };
}
async function setTrain(g, id, train) {
  const r = await db()`update postroom.guest_reels set consent = consent || ${db().json({ train: train === true, changed: new Date().toISOString() })} where id = ${uuid(id)} and guest_id = ${g.id}`;
  if (!r.count) throw new HttpError(404, 'That test is gone.');
  return { train: train === true };
}
async function removeReel(g, id) {
  const r = await db()`delete from postroom.guest_reels where id = ${uuid(id)} and guest_id = ${g.id}`;
  if (r.count && !waiting.has(id)) await drop(id);
  return { removed: r.count };
}
/** Everything a guest link can do: /api/guest/… with the token in the x-guest header. Nothing here reaches the rest of Postroom. */
export async function guestApi(req, seg, m, q, tools = {}) {
  if (storageMode() !== 'local') throw new HttpError(404, 'Not found');
  const g = await guestOf(req.headers['x-guest']);
  if (!seg[1] && m === 'GET') return guestView(g.token);
  if (seg[1] === 'upload' && m === 'POST') return piece(g, req, q);
  if (seg[1] === 'check' && m === 'POST') return start(g, await body(req), tools);
  if (seg[1] === 'reels' && seg[2] && m === 'DELETE') return removeReel(g, seg[2]);
  if (seg[1] === 'reels' && seg[2] && m === 'PATCH') { const b = await body(req); return 'train' in b ? setTrain(g, seg[2], b.train) : setReal(g, seg[2], b); }
  throw new HttpError(404, 'Not found');
}
