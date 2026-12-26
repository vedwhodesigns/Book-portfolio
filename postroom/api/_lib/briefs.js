// What each video says, handed to the Claude that answers its comments (owner, 26 Dec 2026: "it is replying sometimes
// without context… knowledge transfer should be there"). Before this it only got the first 500 characters of the caption.
// A brief comes from, in this order: the owner (Comments → About this video), the chat that planned the post (create_plan
// → about), or Claude going through the video itself: its frames carry the narration as captions.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import Anthropic from '@anthropic-ai/sdk';
import { jsonSchemaOutputFormat } from '@anthropic-ai/sdk/helpers/json-schema';
import { db, env, HttpError, logEvent, kvSet, hostName } from './core.js';
import { localFileFor } from './storage.js';
import { loadVideos } from './videos.js';

const MAX = 6000;
const TRIES = 5; // each a little later than the last, so a short Claude or network outage doesn't use them all up
const RANK = { owner: 0, plan: 1, watched: 2 };

let ready;
export function ensureTable() {
  ready ||= db().unsafe(`
    create table if not exists postroom.video_briefs (
      post_id uuid not null references postroom.posts(id) on delete cascade,
      source text not null check (source in ('owner', 'plan', 'watched')),
      about text,
      tries int not null default 0,
      error text,
      updated_at timestamptz not null default now(),
      primary key (post_id, source)
    );
    alter table postroom.video_briefs enable row level security;
    do $$ begin
      if exists (select 1 from pg_roles where rolname = 'postroom_app') then
        drop policy if exists postroom_app_all on postroom.video_briefs;
        create policy postroom_app_all on postroom.video_briefs for all to postroom_app using (true) with check (true);
        grant select, insert, update, delete on postroom.video_briefs to postroom_app;
      end if;
    end $$;`).catch((e) => { ready = null; throw e; });
  return ready;
}

export async function saveBrief(postIds, about, source) {
  await ensureTable();
  const text = String(about || '').trim().slice(0, MAX);
  for (const id of postIds) {
    if (!text) await db()`delete from postroom.video_briefs where post_id = ${id} and source = ${source}`;
    else await db()`insert into postroom.video_briefs (post_id, source, about) values (${id}, ${source}, ${text})
      on conflict (post_id, source) do update set about = excluded.about, error = null, updated_at = now()`;
  }
  return text;
}

/** The best brief among a video's posts: { about, source } or null. */
export async function briefOf(postIds) {
  if (!postIds?.length) return null;
  await ensureTable();
  const rows = await db()`select about, source, updated_at from postroom.video_briefs where post_id = any(${postIds}::uuid[]) and about is not null`;
  rows.sort((a, b) => RANK[a.source] - RANK[b.source] || new Date(b.updated_at) - new Date(a.updated_at));
  return rows[0] || null;
}

const findVideo = async (key) => (await loadVideos()).find((v) => v.ids.includes(String(key || '')));
/** Comments → About this video: read it, or save the owner's own words (empty puts the automatic one back). */
export async function videoBrief(key) {
  const v = await findVideo(key);
  if (!v) return { about: null, source: null, editable: false };
  return { title: v.title, editable: true, ...((await briefOf(v.ids)) || { about: null, source: null }) };
}
export async function setVideoBrief(key, about, source = 'owner') {
  const v = await findVideo(key);
  if (!v) throw new HttpError(404, 'That video is not in Postroom.');
  await ensureTable();
  await db()`delete from postroom.video_briefs where post_id = any(${v.ids}::uuid[]) and source = ${source}`;
  await saveBrief([v.key], about, source);
  return videoBrief(key);
}

// ---------- going through the video itself ----------
const run = (cmd, args, ms) => new Promise((res, rej) => execFile(cmd, args, { timeout: ms, maxBuffer: 4e6 }, (e, out) => (e ? rej(e) : res(out))));
/** The video as contact sheets: 12 frames a sheet in reading order, up to 96 frames, big enough to read the captions. */
export async function frameSheets(file, dir) {
  const dur = Number((await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], 20000)).trim()) || 60;
  const fps = Math.min(2, 96 / dur);
  await run('nice', ['-n', '15', 'ffmpeg', '-v', 'error', '-y', '-i', file, '-threads', '2', '-vf',
    `fps=${fps.toFixed(4)},scale=360:640:force_original_aspect_ratio=decrease,pad=360:640:-1:-1,tile=4x3`, '-frames:v', '8', '-q:v', '4', path.join(dir, 's%02d.jpg')], 180000);
  const names = (await fs.readdir(dir)).filter((f) => /^s\d+\.jpg$/.test(f)).sort();
  return { fps, sheets: await Promise.all(names.map(async (n) => (await fs.readFile(path.join(dir, n))).toString('base64'))) };
}

const SCHEMA = {
  type: 'object', additionalProperties: false, required: ['summary', 'says', 'facts', 'quiz', 'careful'],
  properties: {
    summary: { type: 'string', description: 'What the video is about, 1-2 sentences.' },
    says: { type: 'string', description: 'The narration in order, complete, in the language of the video.' },
    facts: { type: 'array', items: { type: 'string' }, description: 'Every fact, number, name and source it gives.' },
    quiz: { type: 'string', description: 'The question it asks the viewer (often the last line of the caption), the options, and the right answer if given. For an opinion question (a rating, which do you like) say it has no wrong answer. Empty if it asks nothing.' },
    careful: { type: 'string', description: 'What a reply must not claim: illustrations, estimates, things not true yet.' },
  },
};
async function askClaude({ prompt, sheets }) {
  const client = new Anthropic({ timeout: 150000, maxRetries: 1 });
  const res = await client.beta.messages.parse({
    model: env('CLAUDE_MODEL', 'claude-opus-5-5'), max_tokens: 6000, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
    output_config: { effort: 'low', format: jsonSchemaOutputFormat(SCHEMA) },
    messages: [{ role: 'user', content: [...sheets.map((data) => ({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data } })), { type: 'text', text: prompt }] }],
  });
  if (!res.parsed_output) throw new Error('Claude returned an unexpected answer.');
  return res.parsed_output;
}
export const briefText = (o) => [
  o.summary && `In short: ${o.summary}`, o.says && `What it says: ${o.says}`,
  o.facts?.length && `Facts:\n${o.facts.map((f) => `- ${f}`).join('\n')}`, o.quiz && `Question to the viewer: ${o.quiz}`, o.careful && `Careful: ${o.careful}`,
].filter(Boolean).join('\n\n').slice(0, MAX);

export async function watchVideo({ file, caption = '', notes = '', ask = askClaude }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'brief-'));
  try {
    const { fps, sheets } = await frameSheets(file, dir);
    if (!sheets.length) throw new Error('no frames could be read');
    const prompt = [
      `These sheets are frames of our own video in order (left to right, top to bottom, ${fps.toFixed(1)} a second). The words low in the frame are the narration as captions, appearing word by word; other text is labels and sources.`,
      'Write a brief for the person who answers the comments on it and has not seen it.',
      'Use only what the frames, the caption and the notes say. Never guess. For a question to the viewer, give the right answer only if the video, caption or notes state it; otherwise describe what is shown and write "Right answer not given".',
      caption && `Caption we posted with it:\n${caption.slice(0, 4000)}`, notes && `Our notes and script:\n${notes.slice(0, 6000)}`,
    ].filter(Boolean).join('\n\n');
    return briefText(await ask({ prompt, sheets }));
  } finally { await fs.rm(dir, { recursive: true, force: true }).catch(() => {}); }
}

/**
 * Write the missing briefs: approved videos going out within 3 hours, then those of the last 7 days (their files are
 * kept that long). Only brands whose comments get suggested replies. One at a time.
 */
let making = null;
export function makeBriefs(opts = {}) {
  // the last run is kept for /api/health: a job nobody can see is a job nobody notices failing
  making ||= make(opts).then(status, (e) => status({ error: String(e.message).slice(0, 200) }).then(() => { throw e; })).finally(() => { making = null; });
  return making;
}
const status = async (r) => { await kvSet('briefs:last', { at: new Date().toISOString(), host: hostName(), ...r }).catch(() => {}); return r; };
async function make({ limit = 1, ask = askClaude, deadline = Date.now() + 170000 } = {}) {
  if (!env('ANTHROPIC_API_KEY') && ask === askClaude) return { skipped: 'no Claude key' };
  await ensureTable();
  const posts = await db()`select p.id, p.group_id, p.caption, p.status, m.url, i.hook, i.notes, i.title as idea
    from postroom.posts p join postroom.accounts a on a.id = p.account_id join postroom.media m on m.id = p.media_ids[1]
    left join postroom.plan_ideas i on i.id = p.idea_id
    where p.platform in ('instagram', 'youtube') and m.kind = 'video' and m.deleted_at is null and p.kind <> 'story'
      and a.brand->'defaults'->>'comment_replies' = 'review'
      and ((p.status = 'published' and p.published_at > now() - interval '7 days')
        or (p.status in ('scheduled', 'processing') and p.approved_at is not null and p.scheduled_at < now() + interval '3 hours'))
    order by (p.status <> 'published') desc, p.platform, coalesce(p.published_at, p.scheduled_at) desc limit 60`;
  if (!posts.length) return { made: 0, failed: 0, waiting: 0 };
  const videos = await loadVideos();
  const seen = new Set();
  const out = { made: 0, failed: 0, waiting: 0 };
  let full = false;
  for (const p of posts) {
    full ||= out.made + out.failed >= limit || Date.now() > deadline - 60000;
    const ids = [...new Set([p.id, ...posts.filter((q) => q.group_id && q.group_id === p.group_id).map((q) => q.id), ...(videos.find((v) => v.ids.includes(p.id))?.ids || [])])];
    if (ids.some((x) => seen.has(x))) continue;
    ids.forEach((x) => seen.add(x));
    const rows = await db()`select about, tries >= ${TRIES} or updated_at > now() - tries * interval '10 minutes' as wait
      from postroom.video_briefs where post_id = any(${ids}::uuid[])`;
    if (rows.some((r) => r.about || r.wait)) continue;
    const file = localFileFor(p.url);
    if (!file) { out.no_file = (out.no_file || 0) + 1; continue; }
    if (full) { out.waiting++; continue; }
    const t0 = Date.now();
    try {
      await saveBrief([p.id], await watchVideo({ file, caption: p.caption || '', notes: [p.idea, p.hook, p.notes].filter(Boolean).join('\n'), ask }), 'watched');
      out.made++;
    } catch (e) {
      out.failed++;
      out.error = String(e.message).slice(0, 200);
      await db()`insert into postroom.video_briefs (post_id, source, tries, error) values (${p.id}, 'watched', 1, ${String(e.message).slice(0, 300)})
        on conflict (post_id, source) do update set tries = postroom.video_briefs.tries + 1, error = excluded.error, updated_at = now()`;
      await logEvent({ postId: p.id, level: 'warn', message: `Video brief for replies not written: ${String(e.message).slice(0, 160)}` });
    }
    out.seconds = Math.round((Date.now() - t0) / 1000);
  }
  return out;
}

/** The videos a set of comments is on, for the reply prompt: Map video_key → { ref: 'V1', title, caption, about }. */
export async function videoContext(comments) {
  const videos = await loadVideos();
  const byMedia = new Map(videos.flatMap((v) => v.media.map((m) => [m, v])));
  const out = new Map(); const keyOf = new Map();
  for (const c of comments) {
    const v = byMedia.get(`${c.account_id}:${c.media_external_id || ''}`);
    if (!v) continue;
    keyOf.set(c.id, v.key);
    if (!out.has(v.key)) out.set(v.key, { ref: `V${out.size + 1}`, title: v.title, published_at: v.published_at, ids: v.ids });
  }
  for (const v of out.values()) {
    const b = await briefOf(v.ids).catch(() => null); // the caption is enough to go on
    const caps = await db()`select platform, caption from postroom.posts where id = any(${v.ids}::uuid[]) and caption is not null order by (platform = 'instagram') desc, length(caption) desc`;
    v.caption = String(caps[0]?.caption || '').replace(/(^|\s)#[\p{L}\p{N}\p{M}_]+/gu, '').trim().slice(0, 2200);
    v.about = b?.about || null;
  }
  return { videos: out, keyOf };
}
