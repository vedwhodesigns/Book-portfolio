import crypto from 'node:crypto';
// The publisher. Supabase pg_cron calls /api/cron/tick every minute.
// Each due post advances through its platform's steps (upload → processing → published),
// as far as the time budget allows, and picks up where it left off on the next tick.
import { db, logEvent, throttle, PlatformError, loadSettings, fetchT, isNetBlip, xPaused, env, TZ, standbyPc, hostName } from './core.js';
import { platform, KIND_LABEL } from './platforms/index.js';
import { accessToken } from './accounts.js';
import { loadMedia } from './media.js';
import { MISSED_SLOT_HOURS } from './posts.js';
import { pollInbox } from './inbox.js';
import { notify } from './notify.js';
import { ideaPublished } from './planner.js';
import { collectPostInsights, collectAccountInsights } from './insights.js';
import { deleteMedia } from './media.js';

const MAX_ATTEMPTS = 6;
// failed tries in total, never reset by progress: a platform that accepts the file and then fails every time (Instagram
// 'unknown error', 14 Dec) must not retry forever, blocking updates and the queue
const MAX_TOTAL_ERRORS = 10;
const PROCESSING_TIMEOUT_HOURS = 6;
const TICK_BUDGET_MS = 250000; // function maxDuration is 300s
const CLAIM_LIMIT = 6;

/** When this copy last looked for posts and last ran the background jobs, for /api/health (times only). */
export const scheduler = { host: hostName(), posting_at: null, jobs_started_at: null, jobs_finished_at: null };

export async function tick({ budgetMs = TICK_BUDGET_MS, publishOnly = false } = {}) {
  if (standbyPc()) return { standby: true, claimed: 0, results: [] }; // the server posts, never the PC
  scheduler.posting_at = new Date().toISOString();
  await loadSettings(); // keys saved in the database (encryption key, app secrets) must be loaded before any work
  const started = Date.now();
  const deadline = started + budgetMs;
  const sql = db();

  await failMissed();
  await nudgeUnapproved().catch((e) => console.error('approval nudge failed', e.message));

  // Each claim is stamped with its own owner id: every later write checks it, so if this run stalls past the lock and
  // another (the cloud backup, or the next tick) takes over, this one can't overwrite or undo the other's work.
  // X: at most 2 news statics a day go out, however many were approved (owner, 18 Dec 2026); extras are cancelled, not delayed
  const xCap = Number(env('X_DAILY_STATICS') || 2);
  const over = await sql`update postroom.posts p set status = 'cancelled', note = ${`Over the daily X limit (${xCap} news posts a day)`}, updated_at = now()
    where p.platform = 'x' and p.kind = 'image' and p.status = 'scheduled' and p.approved_at is not null and p.scheduled_at <= now()
      and (select count(*) from postroom.posts q where q.account_id = p.account_id and q.platform = 'x' and q.kind = 'image'
        and q.status in ('published', 'processing')
        and (coalesce(q.published_at, q.scheduled_at) at time zone ${TZ()})::date = (now() at time zone ${TZ()})::date) >= ${xCap}
    returning id, account_id`;
  for (const o of over) await logEvent({ postId: o.id, accountId: o.account_id, level: 'warn', message: `Not posted: X already had ${xCap} news posts today` });
  const owner = crypto.randomUUID();
  const xOn = !xPaused(); // X posts wait (stay scheduled) while X posting is paused
  const claimed = await sql`update postroom.posts set locked_until = now() + interval '5 minutes', lock_owner = ${owner}
    where id in (
      select id from postroom.posts
      where status in ('scheduled', 'processing') and approved_at is not null and (${xOn} or platform <> 'x')
        and (status = 'processing' or scheduled_at <= now())
        and (next_attempt_at is null or next_attempt_at <= now())
        and (locked_until is null or locked_until < now())
      order by scheduled_at
      limit ${CLAIM_LIMIT}
      for update skip locked)
    returning *`;

  const results = [];
  for (let i = 0; i < claimed.length; i++) {
    const post = claimed[i];
    const remaining = deadline - Date.now();
    if (remaining < 40000) {
      await sql`update postroom.posts set locked_until = null where id = ${post.id} and lock_owner = ${owner}`;
      continue;
    }
    // Share the remaining time fairly between the posts still to go.
    const share = Math.max(40000, Math.floor(remaining / (claimed.length - i)));
    try {
      results.push({ id: post.id, outcome: await advance(post, Date.now() + share) });
    } catch (e) {
      // lost the lock (this run stalled and another took over): leave the post to it
      if (e.lockLost) { results.push({ id: post.id, outcome: 'handed over' }); continue; }
      results.push({ id: post.id, outcome: await handleError(post, e).catch((e2) => `error handling failed: ${e2.message}`) });
    }
  }

  let maintenance = null;
  if (!publishOnly && deadline - Date.now() > 30000) {
    try {
      maintenance = await housekeeping(deadline);
    } catch (e) {
      maintenance = { error: e.message };
    }
  }
  return { claimed: claimed.length, results, maintenance, ms: Date.now() - started };
}

/** A post coming up without the user's final yes: tell them once, about an hour before (it won't go out without it). */
async function nudgeUnapproved() {
  const rows = await db()`update postroom.posts p set approve_nudged_at = now()
    from postroom.accounts a
    where a.id = p.account_id and p.status = 'scheduled' and p.approved_at is null and p.approve_nudged_at is null
      and p.scheduled_at < now() + interval '65 minutes'
    returning p.id, p.scheduled_at, p.kind, a.username,
      coalesce(nullif(p.title, ''), split_part(p.caption, E'\n', 1)) as title`;
  for (const r of rows) {
    const at = new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' }).format(new Date(r.scheduled_at));
    await notify({ kind: 'reminder', postId: r.id, url: '/#/queue', title: `Needs your OK: ${KIND_LABEL[r.kind] || r.kind} at ${at} on @${r.username}`,
      body: `${(r.title || '').slice(0, 80)}. It won't post until you open it and tap Approve.` });
  }
}

async function failMissed() {
  const missed = await db()`update postroom.posts set status = 'failed',
      error = case when approved_at is null then ${`Not posted: it never got your OK. Retry to post it now.`}
        else ${`Missed its slot by more than ${MISSED_SLOT_HOURS}h (was the publisher down?). Retry to post now.`} end, updated_at = now()
    where status = 'scheduled' and scheduled_at < now() - make_interval(hours => ${MISSED_SLOT_HOURS})
    returning id, account_id`;
  for (const p of missed) await logEvent({ postId: p.id, accountId: p.account_id, level: 'error', message: 'Missed its slot' });
  const stuck = await db()`update postroom.posts set status = 'failed',
      error = 'Upload took too long and was stopped. Retry to start again.', locked_until = null, updated_at = now()
    where status = 'processing'
      -- stuck = no progress for 6 hours: counted from the last save or the end of a deliberate wait (YouTube's daily
      -- limit can be most of a day), never while a run holds the lock
      and greatest(processing_started_at, coalesce(next_attempt_at, processing_started_at), updated_at) < now() - make_interval(hours => ${PROCESSING_TIMEOUT_HOURS})
      and (locked_until is null or locked_until < now())
    returning id, account_id`;
  for (const p of stuck) await logEvent({ postId: p.id, accountId: p.account_id, level: 'error', message: 'Processing timed out' });
}

export async function advance(post, deadline) {
  const sql = db();
  const [account] = await sql`select * from postroom.accounts where id = ${post.account_id}`;
  const p = platform(post.platform);
  if (!account || account.status !== 'active') {
    throw new PlatformError(`@${account?.username || 'account'} needs reconnecting before this can post.`, { tokenInvalid: false });
  }
  // Read the files first: when the cloud backup is posting and a file has no cloud copy, this stops before anything starts.
  const media = await loadMedia(post.media_ids);
  const cover = post.cover_media_id ? (await loadMedia([post.cover_media_id]))[0] : null;
  const owner = post.lock_owner;
  const mine = async (q) => { const r = await q; if (!r.length) throw Object.assign(new Error('Another run took over this post'), { lockLost: true }); return r; };
  if (post.status === 'scheduled') {
    await mine(sql`update postroom.posts set status = 'processing', processing_started_at = now(), updated_at = now() where id = ${post.id} and lock_owner = ${owner} returning id`);
    post.status = 'processing';
    await logEvent({ postId: post.id, accountId: account.id, message: `Started publishing ${KIND_LABEL[post.kind]} to ${p.label} @${account.username} (from the ${hostName()})` });
  }
  const token = await accessToken(account);
  const upload = { ...(post.upload || {}) };
  // A YouTube upload started from one copy of the file (PC or cloud) can't be finished from the other: start it again.
  const src = process.env.POSTROOM_FAILSAFE === '1' ? 'cloud' : 'pc';
  if (upload.session_uri && !upload.video_id && (upload.src || 'pc') !== src) {
    // First ask YouTube whether the other copy already finished (the PC may have sent the last piece and then gone
    // quiet before saving it): if so, keep that video instead of uploading a second one.
    if (post.platform === 'youtube' && upload.total) {
      try {
        const q = await fetchT(upload.session_uri, { method: 'PUT', headers: { authorization: `Bearer ${token}`, 'content-length': '0', 'content-range': `bytes */${upload.total}` } }, 30000);
        if (q.status === 200 || q.status === 201) { const v = await q.json().catch(() => ({})); if (v.id) upload.video_id = v.id; }
      } catch { /* can't tell: start again */ }
    }
    if (!upload.video_id) Object.assign(upload, { session_uri: null, offset: 0 });
  }
  upload.src = src;
  // every save also renews the lock (so a long upload keeps it) and, when the upload moved forward, clears the count of
  // failed tries: only blips in a row should fail a post, not six harmless ones spread over a long upload
  const save = async (patch) => {
    const before = { offset: upload.offset, stage: upload.stage, n: (upload.children || []).length };
    Object.assign(upload, patch);
    const progressed = (patch.offset != null && Number(patch.offset) > Number(before.offset || 0)) || (patch.stage && patch.stage !== before.stage)
      || (patch.children && patch.children.length > before.n) || !!patch.video_id || !!patch.container_id;
    await mine(sql`update postroom.posts set upload = ${sql.json(upload)}, updated_at = now(), locked_until = now() + interval '5 minutes',
        attempts = case when ${progressed} then 0 else attempts end
      where id = ${post.id} and lock_owner = ${owner} returning id`);
    if (progressed) post.attempts = 0;
  };

  for (let guard = 0; guard < 50; guard++) {
    const r = await p.step({ post, account, token, media, cover, upload, save, deadline });
    if (r.done) {
      await sql`update postroom.posts set status = 'published', published_at = now(), external_id = ${r.externalId},
          ig_media_id = ${post.platform === 'instagram' ? r.externalId : null},
          permalink = ${r.permalink || null}, note = ${r.note || null}, error = null, locked_until = null,
          next_attempt_at = null, upload = ${sql.json({ ...upload, progress: 1 })}, lock_owner = null, updated_at = now()
        where id = ${post.id} and status <> 'published'`; // it is live: record it even if this run's lock lapsed
      await logEvent({ postId: post.id, accountId: account.id, message: `Published${r.permalink ? `: ${r.permalink}` : ''}${r.note ? ` — ${r.note}` : ''}` });
      await ideaPublished(post).catch(() => {});
      // daily X copy of Instagram reels and single images (only when the brand has an X account connected)
      if (post.platform === 'instagram' && post.kind === 'reel') { // only videos go to X automatically (owner, 18 Dec 2026)
        await (await import('./xcopy.js')).copyToX(post).catch((e) => logEvent({ postId: post.id, accountId: account.id, level: 'warn', message: `X copy not made: ${e.message}` }));
      }
      await notify({
        kind: 'published', postId: post.id, accountId: account.id, url: r.permalink || '/#/queue',
        image: cover?.url || media[0]?.poster_url || (media[0]?.kind === 'image' ? media[0].url : null),
        title: `Live on @${account.username} · ${KIND_LABEL[post.kind] || post.kind}`,
        body: [(post.title || post.caption || '').split('\n')[0].slice(0, 90), r.note].filter(Boolean).join(' — '),
      });
      return 'published';
    }
    if (r.waitSec) {
      await mine(sql`update postroom.posts set next_attempt_at = now() + make_interval(secs => ${r.waitSec}), locked_until = null, updated_at = now()
        where id = ${post.id} and lock_owner = ${owner} returning id`);
      return `waiting ${r.waitSec}s`;
    }
    if (r.progress != null) await save({ progress: r.progress });
    if (Date.now() > deadline - 30000) break;
  }
  await sql`update postroom.posts set locked_until = null where id = ${post.id} and lock_owner = ${owner}`;
  return 'continuing next tick';
}

export async function handleError(post, e) {
  const sql = db();
  const attempts = (post.attempts || 0) + 1;
  const msg = e.message || String(e);
  if (e.waitForHost) {
    // only the PC has this file: try again in a minute, without counting it as a failed attempt
    if (!(await sql`update postroom.posts set next_attempt_at = now() + interval '1 minute', locked_until = null, updated_at = now() where id = ${post.id} and lock_owner is not distinct from ${post.lock_owner ?? null} returning id`).length) return 'handed over';
    return 'waiting for the PC';
  }
  console.error('publish error', post.id, msg);
  // A dropped database connection (or similar) says nothing about the post: try again, keeping its progress.
  if (!(e instanceof PlatformError) && !e.status && (/^(08|57|53|40001|40P01)/.test(String(e.code || '')) || /CONNECTION|ECONN|EPIPE|ETIMEDOUT|terminat|statement timeout|canceling statement|timeout/i.test(`${e.code} ${msg}`))) e.transient = true;
  if (e.tokenInvalid) {
    if (!(await sql`update postroom.posts set status = 'failed', error = ${msg}, attempts = ${attempts}, locked_until = null, updated_at = now() where id = ${post.id} and lock_owner is not distinct from ${post.lock_owner ?? null} returning id`).length) return 'handed over';
    await logEvent({ postId: post.id, accountId: post.account_id, level: 'error', message: msg });
    await notify({ kind: 'reconnect', postId: post.id, accountId: post.account_id, url: '/#/accounts', title: 'Post failed: account needs reconnecting', body: msg.slice(0, 200) });
    return 'failed: reconnect needed';
  }
  const errorsTotal = Number(post.upload?.errors_total || 0) + 1;
  await sql`update postroom.posts set upload = coalesce(upload, '{}'::jsonb) || ${sql.json({ errors_total: errorsTotal })}
    where id = ${post.id} and lock_owner is not distinct from ${post.lock_owner ?? null}`;
  if ((e.transient || e.retryAfterSec) && attempts < MAX_ATTEMPTS && errorsTotal < MAX_TOTAL_ERRORS) {
    const wait = e.retryAfterSec || Math.min(60 * 2 ** attempts, 3600);
    if (!(await sql`update postroom.posts set attempts = ${attempts}, error = ${msg},
        next_attempt_at = now() + make_interval(secs => ${wait}), locked_until = null, updated_at = now()
      where id = ${post.id} and lock_owner is not distinct from ${post.lock_owner ?? null} returning id`).length) return 'handed over';
    await logEvent({ postId: post.id, accountId: post.account_id, level: 'warn', message: `${msg} — retrying in ${Math.round(wait / 60)} min` });
    return `retry in ${wait}s`;
  }
  const why = errorsTotal >= MAX_TOTAL_ERRORS && (e.transient || e.retryAfterSec) ? `${msg} (gave up after ${errorsTotal} tries; tap Retry to try again)` : msg;
  if (!(await sql`update postroom.posts set status = 'failed', error = ${why}, attempts = ${attempts}, locked_until = null, updated_at = now() where id = ${post.id} and lock_owner is not distinct from ${post.lock_owner ?? null} returning id`).length) return 'handed over';
  await logEvent({ postId: post.id, accountId: post.account_id, level: 'error', message: `Failed: ${why}` });
  await notify({ kind: 'failed', postId: post.id, accountId: post.account_id, url: '/#/queue', title: 'A post failed', body: msg.slice(0, 200) });
  return 'failed';
}

/** Jobs that take minutes. Each one only starts if its time fits. */
export async function longJobs(deadline = Date.now() + 240000) {
  const out = {};
  if (standbyPc()) return { standby: true };

  // once (owner, 22 Dec 2026: "the replies are really really long… no heart emoji… stop using bro"): the suggestions
  // still waiting were written under the old rules, so they are written again under the new ones (nothing is sent)
  if (Date.now() < deadline - 120000) {
    out.redraft = await throttle('redraft-short-2026-12-22', 365 * 86400, async () => {
      const reset = await db()`update postroom.ig_comments set reply_status = null, reply_draft = null
        where reply_status in ('draft', 'needs_you') and not is_reply and created_at > now() - interval '14 days' returning id`;
      const r = await (await import('./commentreplies.js')).draftAllWaiting({ deadline: deadline - 10000 });
      return { reset: reset.length, ...r };
    }).catch((e) => ({ error: e.message }));
  }

  // Weekly report (Monday 10:00 IST onward): about 2 minutes per brand.
  if (Date.now() < deadline - 150000) {
    out.weekly = await throttle('weekly-reports', 9 * 60, async () => {
      const { runWeeklyReports } = await import('./reports.js');
      return runWeeklyReports({ deadline });
    }).catch((e) => ({ error: e.message }));
  }

  // what each new video says, for the Claude that answers its comments (briefs.js): one video per run, ahead of its post
  if (Date.now() < deadline - 120000) {
    out.briefs = await throttle('video-briefs', 120, async () => (await import('./briefs.js')).makeBriefs({ deadline })).catch((e) => ({ error: e.message }));
  }
  return out;
}

// ---------- housekeeping: token refresh, analytics, cleanup ----------
export async function housekeeping(deadline = Date.now() + 60000) {
  if (standbyPc()) return { standby: true };
  scheduler.jobs_started_at = new Date().toISOString();
  try { return await runJobs(deadline); } finally { scheduler.jobs_finished_at = new Date().toISOString(); }
}

async function runJobs(deadline) {
  const out = {};
  const cap = (ms) => Math.min(deadline, Date.now() + ms); // no single job may take the whole round
  out.tokens = await throttle('tokens', 3600, refreshTokens);
  // posts made straight in Instagram / YouTube (not through Postroom) join the stats every hour
  if (Date.now() < deadline - 30000) out.synced = await throttle('sync-posts', 3600, async () => (await import('./sync.js')).syncExternalPosts({ days: 14 })).catch((e) => ({ error: e.message }));
  // Instagram DMs every minute, comments every ~3 minutes (works while the Meta app is unpublished).
  // DMs stored without their contents (shared reels before 'shares' were read): re-read those conversations, hourly
  if (Date.now() < deadline - 35000) out.dmFill = await throttle('dm-backfill', 3600, async () => {
    const inbox = await import('./inbox.js');
    const threads = await db()`select distinct thread_id from postroom.dm_messages where text is null and attachments is null limit 3`;
    const r = [];
    for (const t of threads) r.push(await inbox.backfillThread(t.thread_id, { maxPages: 10 }).catch((e) => ({ error: e.message })));
    return r;
  }).catch((e) => ({ error: e.message }));
  out.inbox = await throttle('inbox-dms', 50, () => pollInbox({ dms: true, comments: false, deadline: deadline - 15000 }));
  // only Instagram accounts with a live comment automation (comment → DM) are checked on a timer: those must answer
  // people within minutes. Everything else waits for the Comments screen.
  // new comments on every app every 5 minutes, so the Comments screen is current without a refresh (owner, 14 Dec 2026:
  // "fresh comments from any app not updating"). Checking for replies made in the apps still runs on refresh.
  if (Date.now() < deadline - 30000) out.freshComments = await throttle('fresh-comments', 300, async () => {
    const cr = await import('./commentreplies.js');
    const [ig, yt, fb] = await Promise.all([
      pollInbox({ dms: false, comments: true, deadline: deadline - 15000 }).catch((e) => ({ error: e.message })),
      cr.pollYoutubeComments().catch((e) => ({ error: e.message })),
      cr.pollFacebookComments().catch((e) => ({ error: e.message })),
    ]);
    return { instagram: Array.isArray(ig) ? ig.reduce((n, r) => n + (r.comments?.fresh || 0), 0) : ig, youtube: yt, facebook: fb };
  }).catch((e) => ({ error: e.message }));
  if (Date.now() < deadline - 25000) out.comments = await throttle('inbox-comments', 170, () => pollInbox({ dms: false, comments: true, onlyWithCommentRules: true, deadline: deadline - 15000 }));
  // Stats: checked every ~10 min; each post is refreshed on an age-based schedule (see collectMetrics).
  if (Date.now() < deadline - 20000) out.metrics = await throttle('metrics', 9 * 60, () => collectMetrics({ deadline: cap(60000) }));
  if (Date.now() < deadline - 20000) out.followers = await throttle('followers', 2 * 3600, collectFollowers);
  // profile pictures: Instagram's links expire, so names/pictures are re-read and a copy kept, twice a day
  if (Date.now() < deadline - 25000) out.profiles = await throttle('profiles', 12 * 3600, async () => (await import('./accounts.js')).refreshProfiles()).catch((e) => ({ error: e.message }));
  if (Date.now() < deadline - 20000) out.archive = await throttle('ig-archive', 30 * 60, async () => (await import('./posts.js')).syncInstagramArchive()).catch((e) => ({ error: e.message }));
  if (Date.now() < deadline - 25000) out.postInsights = await throttle('post-insights', 3 * 3600, () => collectPostInsights({ deadline: cap(60000) }));
  if (Date.now() < deadline - 25000) out.daily = await throttle('account-daily', 3 * 3600, () => collectAccountInsights({ kinds: ['daily'] }));
  if (Date.now() < deadline - 25000) out.audience = await throttle('account-audience', 12 * 3600, () => collectAccountInsights({ kinds: ['audience'] }));
  out.reminders = await sendReminders().catch((e) => ({ error: e.message }));
  // The slow jobs (YouTube comments, Claude's reply drafts, weekly reports) need minutes: where the tick is long
  // enough they run here; on the PC they have their own timer (scripts/serve.mjs → longJobs).
  if (Date.now() < deadline - 60000 && !process.env.POSTROOM_HOST) Object.assign(out, await longJobs(deadline));
  out.lab = await throttle('lab-kick', 50, async () => { const lj = await import('./labjobs.js'); return (await lj.hasOpenJobs()) ? lj.kick() : false; }).catch((e) => ({ error: e.message }));
  // competitors' latest posts, a few accounts per run, each every couple of hours (read only, nothing downloaded)
  if (Date.now() < deadline - 30000) out.competitors = await throttle('competitor-watch', 300, async () => (await import('./competitors.js')).watchTick({ deadline })).catch((e) => ({ error: e.message }));
  if (Date.now() < deadline - 30000) out.trends = await throttle('india-trends', 3600, async () => (await import('./trends.js')).checkTrends()).catch((e) => ({ error: e.message }));
  // X reel copies get their "Follow on X" end card ahead of time, so the owner sees the finished video before approving
  if (env('X_END_CARD') === 'on') out.xEndCards = await throttle('x-endcards', 120, async () => {
    const rows = await db()`select * from postroom.posts where platform = 'x' and kind = 'video' and status = 'scheduled'
      and options->>'x_end_card' = 'pending' order by scheduled_at limit 2`;
    const ec = await import('./endcard.js');
    return Promise.all(rows.map((p) => ec.ensureEndCard(p).then((r) => (r.wait ? 'rendering' : r.skip || 'done')).catch((e) => e.message)));
  }).catch((e) => ({ error: e.message }));
  out.xBackfill = await throttle('x-backfill', 600, async () => (await import('./xcopy.js')).backfillX()).catch((e) => ({ error: e.message }));
  // File cleanups run on the server only, with their own timers: the PC shares the database, so on a shared timer it took
  // the turn and deleted only its own copies, leaving the server's files behind (21 Dec 2026: the Dec 12-14 videos).
  if (process.platform !== 'win32') {
    out.cleanup = await throttle('server-media-cleanup', 6 * 3600, cleanupMedia).catch((e) => ({ error: e.message }));
    out.postedVideos = await throttle('server-videos', 3600, () => cleanPostedVideos({ orphans: true }))
      .catch((e) => { lastCleanup = { at: new Date().toISOString(), error: e.message }; return { error: e.message }; });
    // once: the owner asked (21 Dec 2026) to delete everything in Review (films, notes, and the server's Review files)
    out.reviewWipe = await throttle('owner-review-wipe-2026-12-21b', 365 * 86400, // b: the first try stopped at a cut copy it may not delete
       async () => {
      reviewWipe = { at: new Date().toISOString(), ...(await (await import('./review.js')).wipeReview()) };
      return reviewWipe;
    }).catch((e) => { reviewWipe = { at: new Date().toISOString(), error: e.message }; return reviewWipe; });
  }
  out.prune = await throttle('prune', 86400, async () => {
    const r = await db()`delete from postroom.events where at < now() - interval '90 days'`;
    const m = await db()`delete from postroom.post_metrics where at < now() - interval '180 days'`;
    const n = await db()`delete from postroom.notifications where created_at < now() - interval '60 days'`;
    return { events: r.count, metrics: m.count, notifications: n.count };
  });
  return out;
}

const PF_SHORT = { instagram: 'IG', youtube: 'YT', tiktok: 'TT' };
const fmtWhen = (d) => new Intl.DateTimeFormat('en-IN', { timeZone: process.env.APP_TIMEZONE || 'Asia/Kolkata', weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(d));

/** Heads-up notifications: ~1 day before and ~10 minutes before scheduled posts (one per cross-post group). */
export async function sendReminders() {
  const sql = db();
  const rows = await sql`select p.id, p.group_id, p.platform, p.kind, p.title, p.caption, p.scheduled_at, p.created_at, p.cover_media_id,
      (p.approved_at is null) as needs_ok, p.reminded_day_at, p.reminded_soon_at, a.username,
      (select coalesce(c.url) from postroom.media c where c.id = p.cover_media_id and c.deleted_at is null) as cover_url,
      coalesce((select coalesce(m.poster_url, case when m.kind = 'image' then m.url end) from postroom.media m where m.id = p.media_ids[1]), p.upload->>'thumb_url') as thumb
    from postroom.posts p join postroom.accounts a on a.id = p.account_id
    where p.status = 'scheduled' and p.scheduled_at > now() and p.scheduled_at <= now() + interval '24 hours'
      and (p.reminded_soon_at is null or p.reminded_day_at is null)
    order by p.scheduled_at limit 200`;
  const groups = new Map();
  for (const r of rows) {
    const k = r.group_id || r.id;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  let sent = 0;
  for (const list of groups.values()) {
    const first = list[0];
    const at = new Date(first.scheduled_at);
    const mins = (at - Date.now()) / 60e3;
    const where = list.map((r) => `${PF_SHORT[r.platform] || r.platform} @${r.username}`).join(' + ');
    const what = ((first.title || first.caption || '').split('\n')[0] || 'Untitled').slice(0, 80);
    const image = list.find((r) => r.thumb)?.thumb || list.find((r) => r.cover_url)?.cover_url || null;
    const ids = list.map((r) => r.id);
    if (mins <= 11 && list.some((r) => !r.reminded_soon_at)) {
      // never promise a post that won't go out: without the user's OK it says so instead
      const waiting = list.some((r) => r.needs_ok);
      await notify({ kind: 'soon', postId: first.id, url: '/#/queue', image,
        title: waiting ? `Needs your OK in ${Math.max(1, Math.round(mins))} min: ${what}` : `Posting in ${Math.max(1, Math.round(mins))} min: ${what}`,
        body: waiting ? `${where}. It won't post until you open it and tap Approve.` : where });
      await sql`update postroom.posts set reminded_soon_at = now(), reminded_day_at = coalesce(reminded_day_at, now()) where id = any(${ids})`;
      sent++;
    } else if (mins > 60 && list.some((r) => !r.reminded_day_at)) {
      // only when it was scheduled well in advance — no heads-up for something you just scheduled
      if (list.every((r) => at - new Date(r.created_at) > 23 * 3600e3)) {
        await notify({ kind: 'upcoming', postId: first.id, url: '/#/queue', image, title: `Coming up ${fmtWhen(at)}: ${what}`, body: where });
        sent++;
      }
      await sql`update postroom.posts set reminded_day_at = now() where id = any(${ids})`;
    }
  }
  return { sent };
}

/** Delete media files N days after every post that used them is done (default 7). Library files never used are kept. */
export async function cleanupMedia() {
  // upload pieces of a phone upload that never finished (older than a day)
  try {
    const fs = await import('node:fs'); const path = await import('node:path');
    const dir = process.env.LOCAL_MEDIA_DIR || path.resolve('.data/media');
    for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
      if (f.startsWith('.part-') && Date.now() - fs.statSync(path.join(dir, f)).mtimeMs > 86400e3) fs.rmSync(path.join(dir, f), { force: true });
    }
  } catch { /* not a local store */ }
  const days = Number(process.env.MEDIA_RETENTION_DAYS || 7);
  if (!days || days < 0) return { skipped: 'retention off' };
  const rows = await db()`select m.id from postroom.media m where m.deleted_at is null
    and exists (select 1 from postroom.posts p where m.id = any(p.media_ids) or p.cover_media_id = m.id)
    and not exists (select 1 from postroom.posts p where (m.id = any(p.media_ids) or p.cover_media_id = m.id)
      and (p.status in ('draft','scheduled','processing')
        or (p.status in ('published','failed') and coalesce(p.published_at, p.updated_at) > now() - make_interval(days => ${days}))))
    limit 200`;
  let deleted = 0;
  for (const r of rows) {
    try { await deleteMedia(r.id); deleted++; } catch { /* in use or already gone */ }
  }
  return { deleted };
}

/**
 * Posted videos (owner, 21 Dec 2026: "the ones that are posted, you can delete them"): once every post using a video has
 * gone out (published, or cancelled with at least one published), the video file and its cloud backup are deleted from the
 * server after VIDEO_RETENTION_HOURS (default 7 days; owner, 21 Dec 2026: "once the video is posted keep it on the server for 7 days"). The preview picture stays, so post cards keep their thumbnail. Anything
 * a draft, an upcoming, processing or failed post uses is kept, and so is every video that was never posted.
 * orphans: also video files in the media folder that no live media row or unfinished post points at (older than 2 days).
 */
/** What the server's last cleanup did (counts only), shown by /api/health so it can be checked from outside. */
export let lastCleanup = null;
/** What the one-time Review wipe did (counts only), also shown by /api/health. */
export let reviewWipe = null;
// a failed post keeps its video for a week, in case it is retried (the same week cleanupMedia gives it)
const FAILED_KEEP_DAYS = 7;

export async function cleanPostedVideos({ hours = Number(env('VIDEO_RETENTION_HOURS') || 7 * 24), dryRun = false, orphans = false } = {}) {
  const fs = await import('node:fs'); const path = await import('node:path');
  const { deleteFile } = await import('./storage.js');
  const dir = process.env.LOCAL_MEDIA_DIR || path.resolve('.data/media');
  const free = () => { try { const st = fs.statfsSync(dir); return Math.round((st.bavail * st.bsize) / 1e8) / 10; } catch { return null; } };
  const before = free();
  const h = Math.max(0, Number(hours) || 0);
  const rows = await db()`select m.id, m.url, m.filename, m.size_bytes, m.backup_path from postroom.media m
    where m.deleted_at is null and m.kind = 'video'
      and exists (select 1 from postroom.posts p where (m.id = any(p.media_ids) or p.cover_media_id = m.id) and p.status = 'published')
      and not exists (select 1 from postroom.posts p where (m.id = any(p.media_ids) or p.cover_media_id = m.id)
        and (p.status not in ('published', 'cancelled', 'failed')
          or (p.status = 'failed' and p.updated_at > now() - make_interval(days => ${FAILED_KEEP_DAYS}))
          or coalesce(p.published_at, p.updated_at) > now() - make_interval(hours => ${h})))
    order by m.created_at limit 1000`;
  let bytes = 0, deleted = 0;
  for (const m of rows) {
    let size = Number(m.size_bytes) || 0;
    try { if (m.url?.includes('/dev-media/')) size = fs.statSync(path.join(dir, path.basename(new URL(m.url).pathname))).size; } catch { size = 0; } // already gone
    bytes += size;
    if (dryRun) continue;
    const [gone] = await db()`update postroom.media set deleted_at = now() where id = ${m.id} and deleted_at is null returning id`;
    if (!gone) continue;
    await deleteFile(m.url);
    if (m.backup_path) await (await import('./failsafe.js')).deleteBackup(m).catch(() => {});
    deleted++;
  }
  const out = { posted_videos: rows.length, deleted, freed_mb: Math.round(bytes / 1e6), sample: rows.slice(0, 15).map((m) => m.filename || m.id) };
  if (orphans) {
    const live = new Set((await db()`select url, poster_url from postroom.media where deleted_at is null`)
      .flatMap((r) => [r.url, r.poster_url]).filter(Boolean).map((u) => { try { return path.basename(new URL(u, 'http://x').pathname); } catch { return ''; } }));
    const pending = (await db()`select coalesce(options::text, '') || coalesce(upload::text, '') as t from postroom.posts
      where status in ('draft', 'scheduled', 'processing')
        or (status = 'failed' and updated_at > now() - make_interval(days => ${FAILED_KEEP_DAYS}))`).map((r) => r.t).join('\n');
    let n = 0, ob = 0;
    const kept = { in_library: 0, for_posts: 0, new: 0 };
    for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
      if (!/\.(mp4|mov|m4v|webm)$/i.test(f)) continue;
      if (live.has(f)) { kept.in_library++; continue; }
      if (pending.includes(f)) { kept.for_posts++; continue; }
      const full = path.join(dir, f);
      let st; try { st = fs.statSync(full); } catch { continue; }
      if (!st.isFile()) continue;
      if (Date.now() - st.mtimeMs < 2 * 86400e3) { kept.new++; continue; }
      n++; ob += st.size;
      if (!dryRun) fs.rmSync(full, { force: true });
    }
    out.orphan_files = n; out.orphan_mb = Math.round(ob / 1e6); out.kept_files = kept;
  }
  if (!dryRun && (deleted || out.orphan_files)) await logEvent({ message: `Cleaned ${deleted} posted video(s)${out.orphan_files ? ` and ${out.orphan_files} leftover file(s)` : ''} from the server` });
  const result = { ...out, dry_run: !!dryRun, disk_free_gb_before: before, disk_free_gb_after: dryRun ? before : free() };
  if (!dryRun) lastCleanup = { at: new Date().toISOString(), deleted, orphan_files: out.orphan_files ?? null, freed_mb: out.freed_mb + (out.orphan_mb || 0), kept_files: out.kept_files ?? null, disk_free_gb: result.disk_free_gb_after };
  return result;
}

async function refreshTokens() {
  const accounts = await db()`select * from postroom.accounts where status = 'active'`;
  let refreshed = 0;
  for (const a of accounts) {
    const p = platform(a.platform);
    if (!p.needsRefresh(a)) continue;
    try {
      await accessToken(a);
      refreshed++;
    } catch { /* accessToken marks the account and logs */ }
  }
  return { refreshed };
}

/**
 * Refresh post stats. Fresh posts are refreshed most often:
 *   first 6 hours → every 10 min · first 2 days → hourly · first week → every 3 h · up to 45 days → every 12 h.
 * force = refresh now regardless of schedule (optionally only postIds).
 */
export async function collectMetrics({ deadline = Date.now() + 120000, force = false, postIds = null } = {}) {
  if (typeof arguments[0] === 'number') deadline = arguments[0];
  const posts = await db()`select * from postroom.posts
    where status = 'published' and archived_at is null and external_id is not null and coalesce((upload->>'inbox')::boolean, false) = false
      and published_at > now() - interval '45 days'
      ${postIds?.length ? db()`and id = any(${postIds}::uuid[])` : db()``}
      ${force ? db()`` : db()`and (metrics_at is null or metrics_at < now() - case
        when published_at > now() - interval '6 hours' then interval '9 minutes'
        when published_at > now() - interval '48 hours' then interval '55 minutes'
        when published_at > now() - interval '7 days' then interval '3 hours'
        else interval '12 hours' end)`}
    order by published_at desc limit 150`;
  const byAccount = new Map();
  // at most 25 posts per account per run (newest first): the rest follow on the next run, so posting never waits long
  for (const p of posts) { const l = byAccount.get(p.account_id) || []; if (l.length < 25) byAccount.set(p.account_id, [...l, p]); }
  let updated = 0;
  for (const [accountId, list] of byAccount) {
    if (Date.now() > deadline - 15000) break;
    const [a] = await db()`select * from postroom.accounts where id = ${accountId} and status = 'active'`;
    if (!a) continue;
    try {
      const token = await accessToken(a);
      const m = await platform(a.platform).fetchMetrics({ account: a, token, posts: list });
      for (const p of list) {
        const v = m[p.id];
        if (!v) {
          await db()`update postroom.posts set metrics_at = now() where id = ${p.id}`;
          continue;
        }
        const { _insights, ...core } = v;
        const clean = Object.fromEntries(Object.entries(core).filter(([, x]) => x != null).map(([k, x]) => [k, Number(x)]));
        // lifetime totals: a blank or 0 from a platform having a bad moment never wipes a number already counted
        for (const [k, old] of Object.entries(p.metrics || {})) {
          if (Number(old) > 0 && !(Number(clean[k]) > 0)) clean[k] = Number(old);
        }
        await db()`insert into postroom.post_metrics ${db()({ post_id: p.id, ...clean })}`;
        await db()`update postroom.posts set metrics = ${db().json(clean)}, metrics_at = now(),
            insights = insights || ${db().json(_insights || {})}, insights_at = case when ${!!_insights} then now() else insights_at end
          where id = ${p.id}`;
        updated++;
      }
    } catch (e) {
      if (isNetBlip(e)) console.error(`analytics: ${e.message} (will retry)`);
      else await logEvent({ accountId, level: 'warn', message: `Couldn't fetch analytics: ${e.message}` });
    }
  }
  return { updated };
}

export async function collectFollowers({ accountIds = null } = {}) {
  const accounts = await db()`select * from postroom.accounts where status = 'active' ${accountIds?.length ? db()`and id = any(${accountIds}::uuid[])` : db()``}`;
  let updated = 0;
  for (const a of accounts) {
    try {
      const token = await accessToken(a);
      const n = await platform(a.platform).fetchFollowers({ account: a, token });
      if (n == null) continue;
      await db()`insert into postroom.account_metrics (account_id, day, followers) values (${a.id}, current_date, ${n})
        on conflict (account_id, day) do update set followers = excluded.followers`;
      await db()`update postroom.accounts set followers_count = ${n}, updated_at = now() where id = ${a.id}`;
      updated++;
    } catch (e) {
      if (!e.tokenInvalid && !isNetBlip(e)) await logEvent({ accountId: a.id, level: "warn", message: `Couldn't fetch follower count: ${e.message}` });
    }
  }
  return { updated };
}
