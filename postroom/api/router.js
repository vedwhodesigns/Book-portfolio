// Single entry point for every /api/* route (vercel.json rewrites here).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { APP_URL, TZ, env, HttpError, body, send, redirect, isAuthed, sessionCookie, clearCookie, safeEqual, db, loadSettings, saveSettings, settingSource, randomId, parseDbUrl, kvGet, logEvent, throttle } from './_lib/core.js';
import { listAccounts, platformStatus, startConnect, finishConnect, syncAccount, disconnectAccount, getAccount, accessToken } from './_lib/accounts.js';
import { listMedia, registerMedia, importFromUrl, deleteMedia, updateMediaMeta, uploadConfig, ALLOWED_TYPES, MAX_UPLOAD_BYTES } from './_lib/media.js';
import { checkTargets, summariseCheck, createPosts, listPosts, getPost, updatePost, schedulePost, cancelPost, retryPost, deletePost, listPlans, approvePlan, discardPlan } from './_lib/posts.js';
import { tick, lastCleanup, scheduler } from './_lib/publisher.js';
import { overview } from './_lib/analytics.js';
import { writeCaptions, aiEnabled, draftDMReply } from './_lib/ai.js';
import * as inbox from './_lib/inbox.js';
import * as notifyLib from './_lib/notify.js';
import { updateBrand } from './_lib/brand.js';
import * as planner from './_lib/planner.js';
import { handleMcp } from './_lib/mcp.js';
import { platform } from './_lib/platforms/index.js';
import { storageMode, LOCAL_DIR } from './_lib/storage.js';
import { ingest, listProjects, projectOverview, searchPosts, getResearchPost, deleteProject, lookupYoutube, lookupInstagram, inspirationBrief } from './_lib/research.js';

// Settings the owner can paste into Postroom → Settings (stored in the database).
const EDITABLE_SETTINGS = [
  'META_APP_ID', 'META_APP_SECRET', 'META_CONFIG_ID', 'IG_APP_ID', 'IG_APP_SECRET', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET', 'X_CLIENT_ID', 'X_CLIENT_SECRET',
  'YOUTUBE_AUDITED', 'TIKTOK_AUDITED', 'ANTHROPIC_API_KEY', 'MCP_AUTO_APPROVE', 'APP_PASSWORD', 'META_APP_LIVE', 'X_PAUSED',
];

function routePath(req) {
  if (req.query && typeof req.query.__p === 'string') return req.query.__p.replace(/^\/+|\/+$/g, '');
  const u = new URL(req.url, 'http://x');
  return u.pathname.replace(/^\/api\/?/, '').replace(/\/+$/, '');
}
/** The competitor watch's and the video briefs' last run for /api/health, once it has run (counts only). */
async function competitorStatus() {
  const [last, briefs] = await Promise.all(['competitor-watch:last', 'briefs:last'].map((k) => kvGet(k).catch(() => null)));
  return { ...(last ? { competitor_watch: last } : {}), ...(briefs ? { video_briefs: briefs } : {}) };
}

function query(req) {
  if (req.query) return req.query;
  return Object.fromEntries(new URL(req.url, 'http://x').searchParams);
}
/** Raw request body (needed to check Meta's webhook signature). */
async function readRaw(req) {
  if (req[Symbol.asyncIterator] && req.readable !== false) {
    const chunks = [];
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    if (chunks.length) return Buffer.concat(chunks);
  }
  const b = req.body;
  if (Buffer.isBuffer(b)) return b;
  if (typeof b === 'string') return Buffer.from(b);
  return Buffer.from(b ? JSON.stringify(b) : '');
}

function requireAuth(req) {
  if (!isAuthed(req)) throw new HttpError(401, 'Sign in to Postroom first.');
}

// Login guessing: only failed attempts count. Per address (pruned), plus a cap for everyone together, because the
// address can be faked through the tunnel. A correct password always resets the caller's count.
const loginFails = new Map();
let globalFails = [];
const WINDOW = 15 * 60e3;
function clientKey(req) {
  return String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',').pop().trim() || 'unknown';
}
function rateLimitLogin(req) {
  const now = Date.now();
  globalFails = globalFails.filter((t) => now - t < WINDOW);
  for (const [k, v] of loginFails) { const keep = v.filter((t) => now - t < WINDOW); if (keep.length) loginFails.set(k, keep); else loginFails.delete(k); }
  if ((loginFails.get(clientKey(req)) || []).length >= 10 || globalFails.length >= 40) throw new HttpError(429, 'Too many wrong passwords. Try again in 15 minutes.');
}
function recordLoginFail(req) {
  const now = Date.now();
  globalFails.push(now);
  const k = clientKey(req);
  if (loginFails.size < 5000 || loginFails.has(k)) loginFails.set(k, [...(loginFails.get(k) || []), now]);
}

function parseSignedRequest(sr) {
  const [sig, payload] = String(sr || '').split('.');
  if (!sig || !payload) throw new HttpError(400, 'Bad signed_request');
  if (!env('IG_APP_SECRET')) throw new HttpError(404, 'Not found'); // never accept a signature made with an empty key
  const expected = crypto.createHmac('sha256', env('IG_APP_SECRET')).update(payload).digest('base64url');
  if (!safeEqual(sig, expected)) throw new HttpError(400, 'Bad signature');
  return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
}

function sendHtml(res, html, headers = {}) {
  res.statusCode = 200;
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.setHeader('content-security-policy', "default-src 'none'; img-src https: data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'");
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end(html);
}

export default async function handler(req, res) {
  const p = routePath(req);
  const seg = p.split('/');
  const m = req.method;
  try {
    await loadSettings();
    // ---------- public ----------
    if (seg[0] === 'mcp') {
      if (!seg[1] || !env('MCP_KEY') || !safeEqual(seg[1], env('MCP_KEY'))) return send(res, 404, { error: 'Not found' });
      return handleMcp(req, res);
    }
    // Meta webhooks: Instagram DMs and comments.
    if (p === 'webhooks/meta') {
      if (m === 'GET') {
        const challenge = inbox.verifyChallenge(query(req));
        if (challenge == null) return send(res, 403, { error: 'Bad verify token' });
        res.statusCode = 200;
        res.setHeader('content-type', 'text/plain');
        return res.end(challenge);
      }
      const raw = await readRaw(req);
      if (!inbox.verifySignature(raw, req.headers['x-hub-signature-256'])) return send(res, 401, { error: 'Bad signature' });
      let payload;
      try { payload = JSON.parse(raw.toString('utf8')); } catch { return send(res, 400, { error: 'Bad JSON' }); }
      const r = await inbox.processWebhook(payload);
      return send(res, 200, { ok: true, ...r });
    }
    // Video Lab jobs run in their own invocation: kicked by the API, the cron tick, or the page (signed in)
    if (p === 'lab/run' && m === 'POST') {
      const secret = req.headers['x-cron-secret'] || '';
      if (!(env('CRON_SECRET') && safeEqual(String(secret), env('CRON_SECRET'))) && !isAuthed(req)) return send(res, 401, { error: 'Sign in first.' });
      const lj = await import('./_lib/labjobs.js');
      return send(res, 200, { ran: await lj.runJobs({ budgetMs: 270000 }) });
    }
    if (p === 'cron/tick') {
      const secret = req.headers['x-cron-secret'] || String(req.headers.authorization || '').replace(/^Bearer /, '');
      if (!safeEqual(String(secret), env('CRON_SECRET'))) return send(res, 401, { error: 'Bad cron secret' });
      return send(res, 200, await tick());
    }
    if (p === 'login' && m === 'POST') {
      rateLimitLogin(req);
      const { password } = await body(req);
      if (!env('APP_PASSWORD')) throw new HttpError(500, 'APP_PASSWORD is not set in Vercel.');
      if (!safeEqual(String(password || ''), env('APP_PASSWORD'))) { recordLoginFail(req); throw new HttpError(401, 'Wrong password.'); }
      loginFails.delete(clientKey(req));
      return send(res, 200, { ok: true }, { 'set-cookie': sessionCookie() });
    }
    if (p === 'logout') return send(res, 200, { ok: true }, { 'set-cookie': clearCookie() });
    if (p === 'session') return send(res, 200, { authed: isAuthed(req) });
    if (p === 'health') {
      try {
        await db()`select 1`;
        // which version this copy runs (first 7 characters of the commit), so an update can be confirmed from outside
        // and what the server's last video cleanup did (counts only, no file names)
        return send(res, 200, { ok: true, ...(process.env.POSTROOM_VERSION ? { version: process.env.POSTROOM_VERSION } : {}), ...(lastCleanup ? { cleanup: lastCleanup } : {}), ...(await competitorStatus()), scheduler });
      } catch (e) {
        // Details only for the signed-in owner; outsiders just learn it's down.
        if (!isAuthed(req)) return send(res, 503, { ok: false, error: 'Database not reachable' });
        // Shape of the connection settings only — never values.
        const h = env('DB_HOST');
        return send(res, 500, {
          error: e.message,
          db: {
            host: h ? h.replace(/^[^.]+/, '…') : null, host_parts: h ? h.split('.').length : 0,
            user_has_project_suffix: env('DB_USER').includes('.'), user_len: env('DB_USER').length,
            port: env('DB_PORT') || '(default 6543)', has_password: !!env('DB_PASSWORD'),
            has_database_url: !!env('DATABASE_URL'),
            database_url_shape: env('DATABASE_URL') ? (() => { const u = env('DATABASE_URL').trim(); const q = parseDbUrl(u); return q ? { parsed: true, host: q.host.replace(/^[^.]+/, '…'), port: q.port, user_has_project_suffix: q.username.includes('.'), password_len: q.password.length, has_brackets: /\[|\]/.test(u), has_space: /\s/.test(u) } : { parsed: false, starts_with: u.slice(0, 13), has_at: u.includes('@'), has_space: /\s/.test(u), length: u.length }; })() : null, db_ssl: env('DB_SSL') || '(default require)', db_name: env('DB_NAME') || '(default postgres)',
            other_db_vars: Object.keys(process.env).filter((k) => /^(PG|POSTGRES|SUPABASE)/.test(k)),
          },
        });
      }
    }

    // Meta-required callbacks (set these URLs in the Meta app dashboard).
    if (p === 'ig/deauthorize' && m === 'POST') {
      const data = parseSignedRequest((await body(req)).signed_request);
      await db()`update postroom.accounts set status = 'needs_reconnect', status_detail = 'Removed Postroom in Instagram settings'
        where platform = 'instagram' and (external_id = ${String(data.user_id)} or app_scoped_id = ${String(data.user_id)})`;
      return send(res, 200, { ok: true });
    }
    if (p === 'ig/data-deletion' && m === 'POST') {
      const data = parseSignedRequest((await body(req)).signed_request);
      const code = crypto.randomUUID();
      await db()`update postroom.accounts set status = 'disconnected', access_token_enc = '', refresh_token_enc = null,
          status_detail = 'Data deletion requested via Meta'
        where platform = 'instagram' and (external_id = ${String(data.user_id)} or app_scoped_id = ${String(data.user_id)})`;
      return send(res, 200, { url: `${APP_URL()}/privacy.html#deletion`, confirmation_code: code });
    }

    // OAuth callbacks come back to the browser (session cookie present).
    if (seg[0] === 'connect' && seg[2] === 'callback') {
      // every failed connect is logged, so "it didn't work" can be traced to the reason Meta/Google gave
      if (!isAuthed(req)) {
        await logEvent({ level: 'warn', message: `Connect (${seg[1]}) came back to a browser that isn't signed in to Postroom; sign in there and connect again` });
        return redirect(res, `/?error=${encodeURIComponent('Sign in, then connect the account again.')}#/accounts`);
      }
      try {
        const row = await finishConnect(seg[1], query(req));
        return redirect(res, `/?connected=${encodeURIComponent(`${row.platform}:${(row.connected || [row.username]).join(', @')}`)}#/accounts`);
      } catch (e) {
        await logEvent({ level: 'error', message: `Connect failed (${seg[1]}): ${e.message}` });
        return redirect(res, `/?error=${encodeURIComponent(e.message)}#/accounts`);
      }
    }

    // Blob client-upload token exchange (browser → Vercel Blob directly).
    if (p === 'media/upload' && m === 'POST') {
      requireAuth(req);
      const { handleUpload } = await import('@vercel/blob/client');
      const json = await handleUpload({
        body: await body(req),
        request: req,
        onBeforeGenerateToken: async () => ({ allowedContentTypes: ALLOWED_TYPES, maximumSizeInBytes: MAX_UPLOAD_BYTES, addRandomSuffix: true }),
      });
      return send(res, 200, json);
    }

    // Research ingest: the ig-research toolkit pushes with `Authorization: Bearer RESEARCH_KEY`.
    if (p === 'research/ingest' && m === 'POST') {
      const bearer = String(req.headers.authorization || '').replace(/^Bearer /, '');
      if (!isAuthed(req) && !(env('RESEARCH_KEY') && safeEqual(bearer, env('RESEARCH_KEY')))) return send(res, 401, { error: 'Bad research key' });
      return send(res, 200, await ingest(await body(req)));
    }

    // Shared weekly report (private link, no sign-in): /api/share/report/<token>
    if (seg[0] === 'share' && seg[1] === 'report' && seg[2] && m === 'GET') {
      const [r] = await db()`select * from postroom.weekly_reports where share_token = ${String(seg[2])}`;
      if (!r) { res.statusCode = 404; res.setHeader('content-type', 'text/plain; charset=utf-8'); return res.end('This report link was switched off or never existed.'); }
      const { renderReportHtml } = await import('./_lib/reportpage.js');
      return sendHtml(res, renderReportHtml(r, { shared: true }), { 'x-robots-tag': 'noindex', 'referrer-policy': 'no-referrer' });
    }

    // A creator's private brain page (guests.js): the token in x-guest opens that one page and nothing else
    if (seg[0] === 'guest') {
      res.setHeader('x-robots-tag', 'noindex');
      return send(res, 200, await (await import('./_lib/guests.js')).guestApi(req, seg, m, query(req)));
    }

    // ---------- everything below needs a session ----------
    requireAuth(req);

    if (p === 'failsafe') {
      const fs_ = await import('./_lib/failsafe.js');
      const host = await fs_.hostStatus();
      const cfg = (await kvGet('failsafe_config')) || {};
      const [m] = await db()`select count(distinct m.id)::int as files, count(distinct m.id) filter (where m.backup_url is not null)::int as copied
        from postroom.media m join postroom.posts p on m.id = any(p.media_ids) or m.id = p.cover_media_id
        where p.status = 'scheduled' and m.deleted_at is null`;
      return send(res, 200, { on: !!cfg.fn_url, pc: host, upcoming_files: m.files, cloud_copies: m.copied, state: (await kvGet('failsafe_state')) || {} });
    }

    if (p === 'config') {
      return send(res, 200, {
        app_url: APP_URL(),
        timezone: TZ(),
        platforms: platformStatus(),
        ai: aiEnabled(),
        storage: uploadConfig(),
        mcp_url: env('MCP_KEY') ? `${APP_URL()}/api/mcp/${env('MCP_KEY')}` : null,
        audited: { youtube: env('YOUTUBE_AUDITED') === 'true', tiktok: env('TIKTOK_AUDITED') === 'true' },
        cron: !!env('CRON_SECRET'),
        meta_live: env('META_APP_LIVE') !== 'false',
        x_paused: env('X_PAUSED') === 'true',
        meta_dms: env('META_APP_LIVE') !== 'false' && env('META_DM_API') !== 'false',
        research: { ingest_url: `${APP_URL()}/api/research/ingest`, key_set: !!env('RESEARCH_KEY') },
        settings: Object.fromEntries(EDITABLE_SETTINGS.map((k) => [k, settingSource(k)])),
      });
    }
    if (p === 'settings' && m === 'POST') {
      const patch = await body(req);
      for (const k of Object.keys(patch)) if (!EDITABLE_SETTINGS.includes(k)) throw new HttpError(400, `${k} can't be changed here.`);
      await saveSettings(patch);
      return send(res, 200, { ok: true, settings: Object.fromEntries(EDITABLE_SETTINGS.map((k) => [k, settingSource(k)])) });
    }

    // planner: references, mood boards, ideas, series
    if (seg[0] === 'planner') {
      const q = query(req);
      const [, what, id, sub, subId] = seg;
      if (what === 'overview' && m === 'GET') return send(res, 200, await planner.overview(q));
      if (what === 'brands' && m === 'GET') return send(res, 200, await planner.listBrands());
      if (what === 'preview' && m === 'GET') return send(res, 200, await planner.linkPreview(String(q.url || '')));
      if (what === 'tags' && m === 'GET') return send(res, 200, await planner.refTags());
      if (what === 'refs') {
        if (!id && m === 'GET') return send(res, 200, await planner.listRefs(q));
        if (!id && m === 'POST') return send(res, 200, await planner.createRef(await body(req)));
        if (id && m === 'PATCH') return send(res, 200, await planner.updateRef(id, await body(req)));
        if (id && m === 'DELETE') return send(res, 200, await planner.deleteRef(id));
      }
      if (what === 'boards') {
        if (!id && m === 'GET') return send(res, 200, await planner.listBoards(q));
        if (!id && m === 'POST') return send(res, 200, await planner.createBoard(await body(req)));
        if (id && !sub && m === 'GET') return send(res, 200, await planner.getBoard(id));
        if (id && !sub && m === 'PATCH') return send(res, 200, await planner.updateBoard(id, await body(req)));
        if (id && !sub && m === 'DELETE') return send(res, 200, await planner.deleteBoard(id));
        if (id && sub === 'items' && !subId && m === 'POST') return send(res, 200, await planner.addBoardItem(id, await body(req)));
        if (id && sub === 'items' && subId && m === 'PATCH') return send(res, 200, await planner.updateBoardItem(subId, await body(req)));
        if (id && sub === 'items' && subId && m === 'DELETE') return send(res, 200, await planner.deleteBoardItem(subId));
      }
      if (what === 'series') {
        if (!id && m === 'GET') return send(res, 200, await planner.listSeries(q));
        if (!id && m === 'POST') return send(res, 200, await planner.createSeries(await body(req)));
        if (id && m === 'PATCH') return send(res, 200, await planner.updateSeries(id, await body(req)));
        if (id && m === 'DELETE') return send(res, 200, await planner.deleteSeries(id));
      }
      if (what === 'ideas') {
        if (!id && m === 'GET') return send(res, 200, await planner.listIdeas(q));
        if (!id && m === 'POST') return send(res, 200, await planner.createIdea(await body(req)));
        if (id && m === 'GET') return send(res, 200, await planner.getIdea(id));
        if (id && m === 'PATCH') return send(res, 200, await planner.updateIdea(id, await body(req)));
        if (id && m === 'DELETE') return send(res, 200, await planner.deleteIdea(id));
      }
    }

    // phone notifications
    if (p === 'notifications' && m === 'GET') return send(res, 200, await notifyLib.listNotifications(query(req)));
    if (p === 'notifications/read' && m === 'POST') return send(res, 200, await notifyLib.markRead());
    if (p === 'notifications' && m === 'POST') {
      const b = await body(req);
      if (!b.title) throw new HttpError(400, 'title is required.');
      return send(res, 200, await notifyLib.notify({ kind: String(b.kind || 'reminder').slice(0, 30), title: String(b.title).slice(0, 140), body: b.body ? String(b.body).slice(0, 500) : null, url: b.url || '/#/queue' }));
    }
    if (p === 'push/status' && m === 'GET') return send(res, 200, await notifyLib.pushStatus());
    if (p === 'push/subscribe' && m === 'POST') return send(res, 200, await notifyLib.subscribe(await body(req)));
    if (p === 'push/unsubscribe' && m === 'POST') return send(res, 200, await notifyLib.unsubscribe(await body(req)));
    if (p === 'push/test' && m === 'POST') {
      await notifyLib.notify({ kind: 'test', title: 'Postroom notifications are on', body: 'You will get a message here when posts go live, fail, or a DM arrives.', url: '/#/alerts' });
      return send(res, 200, await notifyLib.pushStatus());
    }

    // accounts
    if (p === 'accounts' && m === 'GET') return send(res, 200, await listAccounts(query(req)));
    if (seg[0] === 'connect' && seg[1] && !seg[2]) return redirect(res, await startConnect(seg[1]));
    if (seg[0] === 'accounts' && seg[1]) {
      if (seg[2] === 'sync' && m === 'POST') return send(res, 200, await syncAccount(seg[1]));
      if (seg[2] === 'creator-info' && m === 'GET') {
        const a = await getAccount(seg[1]);
        if (a.platform !== 'tiktok') throw new HttpError(400, 'Only TikTok has creator info.');
        return send(res, 200, await platform('tiktok').creatorInfo(await accessToken(a)));
      }
      if (seg[2] === 'brand' && (m === 'PATCH' || m === 'POST')) return send(res, 200, await updateBrand(seg[1], await body(req)));
      if (seg[2] === 'playlists' && m === 'GET') {
        const a = await getAccount(seg[1]);
        if (a.platform !== 'youtube') throw new HttpError(400, 'Only YouTube has playlists.');
        const yt = platform('youtube');
        return send(res, 200, { playlists: await yt.playlists({ token: await accessToken(a) }), can_manage: String(a.scopes || '').includes('youtube.force-ssl') });
      }
      if (!seg[2] && m === 'DELETE') return send(res, 200, await disconnectAccount(seg[1]));
    }

    // media
    if (p === 'media' && m === 'GET') return send(res, 200, await listMedia(query(req)));
    if (p === 'media' && m === 'POST') return send(res, 200, await registerMedia(await body(req)));
    if (p === 'media/import' && m === 'POST') return send(res, 200, await importFromUrl(await body(req)));
    if (p === 'media/local-upload' && m === 'POST') {
      if (storageMode() !== 'local') throw new HttpError(404, 'Not found');
      const q = query(req);
      // Phones upload in 8 MB pieces (owner, 15 Dec 2026: posting "keeps crashing": one 150 MB request through the
      // tunnel failed on any blip). Each piece names its offset; a piece already received is acknowledged again, and a
      // gap answers 409 with the size we have, so the phone carries on from there. done=1 turns the parts into the file.
      if (q.upload_id) {
        const uid = String(q.upload_id).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
        if (!uid) throw new HttpError(400, 'Bad upload id');
        fs.mkdirSync(LOCAL_DIR(), { recursive: true });
        const part = path.join(LOCAL_DIR(), `.part-${uid}`);
        const have = fs.existsSync(part) ? fs.statSync(part).size : 0;
        if (q.done === '1') {
          if (Number(q.size) && have !== Number(q.size)) return send(res, 409, { error: 'Upload incomplete', have });
          const name = `${Date.now().toString(36)}-${String(q.filename || 'upload').replace(/[^a-zA-Z0-9._-]/g, '_')}`;
          fs.renameSync(part, path.join(LOCAL_DIR(), name));
          return send(res, 200, { url: `${APP_URL()}/dev-media/${name}`, pathname: name });
        }
        const offset = Number(q.offset) || 0;
        const len = Number(req.headers['content-length']) || 0;
        if (offset !== have) {
          req.resume();
          if (len && offset + len <= have) return send(res, 200, { have }); // already got this piece (a retry)
          return send(res, 409, { error: 'Out of order', have });
        }
        const chunks = [];
        for await (const c of req) chunks.push(c);
        fs.appendFileSync(part, Buffer.concat(chunks));
        return send(res, 200, { have: fs.statSync(part).size });
      }
      const name = `${Date.now().toString(36)}-${String(q.filename || 'upload').replace(/[^a-zA-Z0-9._-]/g, '_')}`;
      fs.mkdirSync(LOCAL_DIR(), { recursive: true });
      await pipeline(req, fs.createWriteStream(path.join(LOCAL_DIR(), name)));
      return send(res, 200, { url: `${APP_URL()}/dev-media/${name}`, pathname: name });
    }
    if (seg[0] === 'media' && seg[1] && m === 'DELETE') return send(res, 200, await deleteMedia(seg[1]));
    if (seg[0] === 'media' && seg[1] && !seg[2] && m === 'PATCH') return send(res, 200, await updateMediaMeta(seg[1], await body(req)));

    // posts
    if (p === 'posts/check' && m === 'POST') return send(res, 200, summariseCheck(await checkTargets(await body(req))));
    if (p === 'posts' && m === 'POST') return send(res, 200, await createPosts(await body(req)));
    if (p === 'posts' && m === 'GET') return send(res, 200, await listPosts(query(req)));
    if (seg[0] === 'posts' && seg[1]) {
      const id = seg[1];
      if (!seg[2] && m === 'GET') return send(res, 200, await getPost(id));
      if (!seg[2] && m === 'PATCH') return send(res, 200, await updatePost(id, await body(req)));
      if (!seg[2] && m === 'DELETE') return send(res, 200, await deletePost(id));
      if (seg[2] === 'cancel' && m === 'POST') return send(res, 200, await cancelPost(id));
      if (seg[2] === 'schedule' && m === 'POST') return send(res, 200, await schedulePost(id, await body(req)));
      if (seg[2] === 'retry' && m === 'POST') return send(res, 200, await retryPost(id));
      if (seg[2] === 'approve' && m === 'POST') {
        const { approvePost } = await import('./_lib/posts.js');
        return send(res, 200, await approvePost(id, { group: (await body(req)).group !== false }));
      }
      if (seg[2] === 'copy-x' && m === 'POST') {
        // "Post on X" button: an X copy of a published Instagram reel or single image. It waits for the owner's Approve
        // like any post (they see the X caption first); copies made automatically after a publish carry its approval.
        const { copyToX } = await import('./_lib/xcopy.js');
        const [post] = await db()`select p.*, a.brand from postroom.posts p join postroom.accounts a on a.id = p.account_id where p.id = ${id}`;
        if (!post) throw new HttpError(404, 'Post not found.');
        if (post.platform !== 'instagram' || !['reel', 'image'].includes(post.kind)) throw new HttpError(400, 'Only Instagram reels and single images go to X (no carousels or stories).');
        const [xa] = await db()`select id from postroom.accounts where platform = 'x' and status = 'active' and brand->>'name' = ${post.brand?.name || ''} limit 1`;
        if (!xa) throw new HttpError(400, 'Connect this brand\'s X account first (Accounts → X).');
        const [dup] = await db()`select id from postroom.posts where account_id = ${xa.id} and options->>'x_source_post' = ${String(id)} limit 1`;
        if (dup) return send(res, 200, { id: dup.id, existed: true });
        const xid = await copyToX(post, { approve: false, when: new Date(Date.now() + 10 * 60000) });
        if (!xid) throw new HttpError(400, 'Could not make the X copy (the post has no media file left).');
        return send(res, 200, { id: xid, existed: false });
      }
      if (seg[2] === 'live' && (m === 'GET' || m === 'PATCH')) {
        // the words on a post that is already out: read them, or (YouTube) change them
        const live = await import('./_lib/livepost.js');
        return send(res, 200, m === 'GET' ? await live.liveText(id) : await live.editLive(id, await body(req)));
      }
      if (seg[2] === 'archive' && m === 'POST') {
        const { archivePost } = await import('./_lib/posts.js');
        return send(res, 200, await archivePost(id, { undo: !!(await body(req)).undo }));
      }
    }

    if (p === 'client-error' && m === 'POST') {
      // a screen crashed on a phone: keep the error and the screen, so it can be found and fixed (15 Dec 2026)
      const b = await body(req);
      const ok = await throttle(`client-error:${String(b.message || '').slice(0, 40)}`, 60, async () => true).catch(() => false);
      if (ok) await logEvent({ level: 'error', message: `App crash on ${String(b.page || '?').slice(0, 60)}: ${String(b.message || '').slice(0, 300)}${b.stack ? ` | ${String(b.stack).slice(0, 900)}` : ''}${b.ua ? ` | ${String(b.ua).slice(0, 160)}` : ''}` });
      return send(res, 200, { ok: true });
    }
    if (p === 'home' && m === 'GET') return send(res, 200, await (await import('./_lib/home.js')).homeData());

    // plans
    if (p === 'plans' && m === 'GET') return send(res, 200, await listPlans(query(req)));
    if (seg[0] === 'plans' && seg[2] === 'approve' && m === 'POST') return send(res, 200, await approvePlan(seg[1]));
    if (seg[0] === 'plans' && seg[2] === 'discard' && m === 'POST') return send(res, 200, await discardPlan(seg[1]));

    // inbox (Instagram DMs, comments, automations)
    if (seg[0] === 'inbox') {
      if (p === 'inbox/status' && m === 'GET') {
        const st = await inbox.inboxStatus();
        const [{ n }] = await db()`select coalesce(sum(unread), 0)::int as n from postroom.dm_threads`;
        return send(res, 200, { ...st, webhook_url: `${APP_URL()}/api/webhooks/meta`, verify_token: env('META_WEBHOOK_VERIFY_TOKEN') || null, unread: n });
      }
      // While the DM screen is open, Instagram is asked for new messages every 15 s (in the background: the page gets
      // what's stored now and the next refresh shows anything new). Instant webhooks need the Meta app to be Live.
      const pollSoon = () => { throttle('inbox-dms', 15, () => inbox.pollInbox({ dms: true, comments: false, deadline: Date.now() + 40000 })).catch(() => {}); };
      if (p === 'inbox/threads' && m === 'GET') { pollSoon(); return send(res, 200, await inbox.listThreads(query(req))); }
      if (seg[1] === 'threads' && seg[2]) {
        const id = seg[2];
        if (!seg[3] && m === 'GET') pollSoon();
        if (!seg[3] && m === 'GET') return send(res, 200, await inbox.getThread(id));
        if (seg[3] === 'reply' && m === 'POST') return send(res, 200, await inbox.replyInThread(id, (await body(req)).text));
        if (seg[3] === 'draft' && m === 'POST') {
          const t = await inbox.getThread(id, { markRead: false });
          const text = await draftDMReply({ thread: t, accountName: t.account_username, guidance: (await body(req)).guidance || '' });
          await inbox.saveDraft(id, text, 'claude');
          return send(res, 200, { text });
        }
        if (seg[3] === 'draft' && m === 'DELETE') return send(res, 200, await inbox.saveDraft(id, null));
      }
      if (p === 'inbox/sync' && m === 'POST') {
        const { account_id } = await body(req);
        const ids = account_id ? [account_id] : (await db()`select id from postroom.accounts where platform = 'instagram' and status = 'active'`).map((a) => a.id);
        const out = [];
        for (const a of ids) {
          try { out.push({ account_id: a, ...(await inbox.syncConversations(a)) }); } catch (e) { out.push({ account_id: a, error: e.message }); }
        }
        return send(res, 200, out);
      }
      if (p === 'inbox/subscribe' && m === 'POST') return send(res, 200, await inbox.subscribeAll());
      if (p === 'inbox/comments' && m === 'GET') return send(res, 200, await inbox.listComments(query(req)));
      if (seg[1] === 'comments' && seg[2]) {
        const cr = await import('./_lib/commentreplies.js');
        if (seg[2] === 'counts' && m === 'GET') return send(res, 200, await cr.replyCounts());
        if (seg[2] === 'video-brief') { // what the reply writer knows about one video; the owner can correct it
          const br = await import('./_lib/briefs.js');
          if (m === 'GET') return send(res, 200, await br.videoBrief(query(req).video));
          if (m === 'POST') { const b = await body(req); return send(res, 200, await br.setVideoBrief(b.video, b.about)); }
        }
        if (seg[2] === 'videos' && m === 'GET') return send(res, 200, await inbox.commentVideos(query(req)));
        if (seg[2] === 'clear' && m === 'POST') return send(res, 200, await cr.clearComments(await body(req)));
        if (seg[2] === 'draft-all' && m === 'POST') return send(res, 200, await cr.draftAllWaiting(await body(req)));
        if (seg[2] === 'check' && m === 'POST') {
          // fetch new comments from all three at once and answer straight away; checking for your own replies and
          // drafting suggestions carry on in the background (the list refreshes itself when they're ready)
          const [ig, yt, fb] = await Promise.all([
            inbox.pollInbox({ dms: false, comments: true, deadline: Date.now() + 20000 }).catch((e) => ({ error: e.message })),
            cr.pollYoutubeComments().catch((e) => ({ error: e.message })),
            cr.pollFacebookComments().catch((e) => ({ error: e.message })),
          ]);
          const count = (o) => Object.values(o || {}).reduce((n, v) => n + (typeof v === 'number' ? v : 0), 0);
          const igNew = Array.isArray(ig) ? ig.reduce((n, r) => n + (r.comments?.fresh || 0), 0) : 0;
          // every refresh: comments already answered in Instagram / Facebook / YouTube themselves are marked replied
          // (all of them, not only those unchecked for 30 min). Claude writes nothing here: only "Reply to all" does.
          const swept = await cr.sweepRepliedElsewhere({ limit: 300, force: true, deadline: Date.now() + 25000 }).catch((e) => ({ error: e.message }));
          return send(res, 200, { new: igNew + count(yt) + count(fb), replied_elsewhere: swept.marked || 0, youtube: yt, facebook: fb });
        }
        if (seg[3] === 'reply' && m === 'POST') return send(res, 200, await cr.sendCommentReply(seg[2], (await body(req)).text));
        if (seg[3] === 'skip' && m === 'POST') return send(res, 200, await cr.skipComment(seg[2]));
        if (seg[3] === 'redraft' && m === 'POST') return send(res, 200, await cr.redraftComment(seg[2], { guidance: (await body(req)).guidance || '' }));
      }
      if (p === 'inbox/rules' && m === 'GET') return send(res, 200, await inbox.listRules());
      if (p === 'inbox/rules' && m === 'POST') return send(res, 200, await inbox.createRule(await body(req)));
      if (seg[1] === 'rules' && seg[2] && m === 'PATCH') return send(res, 200, await inbox.updateRule(seg[2], await body(req)));
      if (seg[1] === 'rules' && seg[2] && m === 'DELETE') return send(res, 200, await inbox.deleteRule(seg[2]));
      if (seg[1] === 'rules' && seg[2] && seg[3] === 'run' && m === 'POST') return send(res, 200, await inbox.runRuleOnExisting(seg[2]));
    }

    // research extension
    if (p === 'research/projects' && m === 'GET') return send(res, 200, await listProjects());
    // Video Lab: Claude's breakdown of a grabbed video / a whole channel
    if (seg[0] === 'research' && seg[2] && seg[3] === 'analyze' && m === 'POST') {
      const vl = await import('./_lib/videolab.js');
      const b = await body(req);
      if (seg[1] === 'posts') return send(res, 200, await vl.analyzeVideo(seg[2], { brand: b.brand || null, auto: !!b.auto }));
      if (seg[1] === 'projects') return send(res, 200, await vl.analyzeChannel(seg[2], { brand: b.brand || null }));
    }
    // Competitors: what the accounts a brand watches are posting and what works for them (competitors.js; read only, nothing downloaded)
    if (seg[0] === 'lab' && seg[1] === 'competitors') {
      const cw = await import('./_lib/competitors.js');
      const q = query(req);
      if (!seg[2] && m === 'GET') return send(res, 200, await cw.competitorFeed({ brand: q.brand || null, days: q.days, standoutsOnly: q.standouts === '1', handle: q.handle || null, sort: q.sort, limit: q.limit }));
      if (seg[2] === 'patterns' && m === 'GET') return send(res, 200, await cw.competitorPatterns({ brand: q.brand }));
      if (seg[2] === 'posts' && seg[3] && m === 'GET') return send(res, 200, await cw.postHistory(seg[3]));
      if (seg[2] && seg[3] === 'learn' && m === 'POST') return send(res, 200, await cw.learnFrom(seg[2]));
      if (seg[2] === 'suggest' && m === 'GET') return send(res, 200, await cw.suggestions({ brand: q.brand }));
      if (!seg[2] && m === 'POST') return send(res, 200, await cw.addCompetitor(await body(req)));
      if (seg[2] && !seg[3] && m === 'DELETE') return send(res, 200, await cw.removeCompetitor({ id: seg[2] }));
      if (seg[2] && seg[3] === 'check' && m === 'POST') {
        const [c] = await db()`select platform, handle from postroom.competitors where id = ${seg[2]}`;
        if (!c) return send(res, 404, { error: 'Not found' });
        return send(res, 200, await cw.checkAccount(c.platform, c.handle));
      }
    }
    // Algorithm brain: a script judged against our own past reels, and how often it was right (brain.js)
    if (seg[0] === 'lab' && seg[1] === 'brain') {
      const br = await import('./_lib/brain.js');
      if (!seg[2] && m === 'GET') return send(res, 200, await br.overview({ brand: query(req).brand }));
      if (seg[2] === 'check' && m === 'POST') return send(res, 200, await br.checkScript(await body(req)));
      if (seg[2] === 'see' && m === 'POST') return send(res, 200, await br.see(await body(req)));
      if (seg[2] === 'hear' && m === 'POST') return send(res, 200, await br.hear(await body(req)));
      if (seg[2] === 'curve' && m === 'GET') return send(res, 200, await br.realCurve({ post_id: query(req).post_id }));
      if (seg[2] === 'guests') {
        const gs = await import('./_lib/guests.js');
        if (!seg[3] && m === 'GET') return send(res, 200, await gs.listGuests());
        if (!seg[3] && m === 'POST') return send(res, 200, await gs.createGuest(await body(req)));
        if (seg[3] && m === 'PATCH') return send(res, 200, await gs.updateGuest(seg[3], await body(req)));
        if (seg[3] && m === 'DELETE') return send(res, 200, await gs.removeGuest(seg[3]));
      }
      if (seg[2] === 'test' && m === 'POST') { const b = await body(req); return send(res, 200, await br.startTest({ brand: b.brand })); }
      if (seg[2] && !seg[3] && m === 'DELETE') return send(res, 200, await br.removeCheck(seg[2]));
    }
    // Video Lab from a link: Vercel downloads + analyses it (labjobs.js)
    if (seg[0] === 'lab' && seg[1] === 'jobs') {
      const lj = await import('./_lib/labjobs.js');
      if (!seg[2] && m === 'POST') { const b = await body(req); const job = await lj.createJob({ url: b.url, brand: b.brand }); await lj.kick(); return send(res, 200, job); }
      if (!seg[2] && m === 'GET') return send(res, 200, await lj.listJobs({ limit: query(req).limit }));
      if (seg[2] && !seg[3] && m === 'GET') return send(res, 200, await lj.getJob(seg[2]));
      if (seg[2] && seg[3] === 'retry' && m === 'POST') { const j = await lj.retryJob(seg[2]); await lj.kick(); return send(res, 200, j); }
    }
    // Video Lab: read one block of the 12 fps frame sheets (the CLI / web page call this in parallel before /analyze)
    if (seg[0] === 'research' && seg[1] === 'posts' && seg[2] && seg[3] === 'seconds' && m === 'POST') {
      const vl = await import('./_lib/videolab.js');
      const b = await body(req);
      return send(res, 200, await vl.analyzeSeconds(seg[2], { from: b.from || 0 }));
    }
    if (seg[0] === 'research' && seg[1] === 'posts' && seg[2] && seg[3] === 'handoff' && m === 'GET') {
      const vl = await import('./_lib/videolab.js');
      const r = await getResearchPost(seg[2]);
      return send(res, 200, { brand: r.brand, markdown: vl.handoffMarkdown(r), missing_blocks: vl.missingBlocks(r), sheets: r.measure?.frames?.seconds?.length || 0, per_call: vl.SECONDS_PER_CALL });
    }
    if (p === 'research/learnings' && m === 'GET') {
      const vl = await import('./_lib/videolab.js');
      const q = query(req);
      return send(res, 200, await vl.brandLearnings({ brand: q.brand, limit: q.limit, days: q.days }));
    }
    if (p === 'research/brands' && m === 'GET') {
      const vl = await import('./_lib/videolab.js');
      return send(res, 200, await vl.brandNames());
    }
    if (seg[0] === 'research' && seg[1] === 'projects' && seg[2]) {
      if (m === 'GET') return send(res, 200, await projectOverview(seg[2]));
      if (m === 'DELETE') return send(res, 200, await deleteProject(seg[2]));
    }
    if (p === 'research/posts' && m === 'GET') return send(res, 200, await searchPosts(query(req)));
    if (seg[0] === 'research' && seg[1] === 'posts' && seg[2] && m === 'GET') {
      const r = await getResearchPost(seg[2]);
      return send(res, 200, { ...r, brief: inspirationBrief(r) });
    }
    if (p === 'research/youtube' && m === 'POST') return send(res, 200, await lookupYoutube(await body(req)));
    if (p === 'research/instagram' && m === 'POST') return send(res, 200, await lookupInstagram(await body(req)));

    // analytics, AI, manual publish run
    if (p === 'analytics' && m === 'GET') return send(res, 200, await overview(query(req)));
    if (p === 'analytics/content' && m === 'GET') return send(res, 200, await (await import('./_lib/analytics.js')).content(query(req)));
    if (p === 'posts/sync' && m === 'POST') return send(res, 200, await (await import('./_lib/sync.js')).syncExternalPosts({ days: Number((await body(req)).days) || 60 }));
    if (p === 'analytics/refresh' && m === 'POST') {
      // "Refresh now": pull the latest numbers from Instagram/YouTube immediately
      // Only analytics (never comments), only the page asked for (or every page from the pages list), all pages at the
      // same time. Postroom already keeps every post's history, so a refresh fetches only what moves: posts made in the
      // last 2 days (new ones join) and the numbers of posts from the last 7 days. Older posts barely change and stay
      // on their own slow background schedule (every 3–12 hours).
      const b = await body(req);
      const ids = Array.isArray(b.post_ids) ? b.post_ids : b.post_id ? [b.post_id] : null;
      const { collectMetrics, collectFollowers } = await import('./_lib/publisher.js');
      const ins = await import('./_lib/insights.js');
      const sync = await import('./_lib/sync.js');
      const accts = ids ? [] : await db()`select id from postroom.accounts where status = 'active' and platform in ('instagram', 'youtube', 'facebook', 'tiktok')
        ${b.account_id ? db()`and id = ${b.account_id}` : db()``}`;
      const deadline = Date.now() + 60000;
      const one = async (accountId) => {
        const synced = await sync.syncExternalPosts({ days: 2, accountId }).catch((e) => ({ error: e.message }));
        const postIds = (await db()`select id from postroom.posts where account_id = ${accountId} and status = 'published' and archived_at is null
          and external_id is not null and published_at > now() - interval '7 days'`).map((r) => r.id);
        const metrics = postIds.length ? await collectMetrics({ force: true, postIds, deadline }).catch((e) => ({ error: e.message })) : { updated: 0 };
        const deep = postIds.length ? await ins.collectPostInsights({ postIds, deadline }).catch((e) => ({ error: e.message })) : null;
        const daily = await ins.collectAccountInsights({ kinds: ['daily'], accountIds: [accountId] }).catch((e) => ({ error: e.message }));
        return { synced, metrics, deep, daily };
      };
      if (ids) {
        const metrics = await collectMetrics({ force: true, postIds: ids, deadline });
        const deep = await ins.collectPostInsights({ postIds: ids, deadline }).catch((e) => ({ error: e.message }));
        return send(res, 200, { metrics, insights: deep });
      }
      const [results, followers] = await Promise.all([
        Promise.all(accts.map((a) => one(a.id))),
        collectFollowers({ accountIds: accts.map((a) => a.id) }).catch((e) => ({ error: e.message })),
      ]);
      const updated = results.reduce((n, r) => n + (r.metrics?.updated || 0), 0);
      return send(res, 200, { pages: accts.length, metrics: { updated }, followers, results });
    }
    if (p === 'analytics/hooks' && m === 'GET') {
      const hk = await import('./_lib/hooks.js');
      const q = query(req);
      return send(res, 200, { hooks: await hk.listHooks(q), report: await hk.latestHookReport({ brand: q.brand || null }) });
    }
    if (p === 'analytics/hooks/analyze' && m === 'POST') {
      const hk = await import('./_lib/hooks.js');
      return send(res, 200, await hk.analyzeHooks(await body(req)));
    }
    if (p === 'analytics/accounts' && m === 'GET') {
      const ins = await import('./_lib/insights.js');
      return send(res, 200, await ins.getAccountInsights(query(req)));
    }
    if (seg[0] === 'analytics' && seg[1] === 'posts' && seg[2] && m === 'GET') {
      const ins = await import('./_lib/insights.js');
      return send(res, 200, await ins.postGrowth(seg[2]));
    }
    // weekly content reports
    if (seg[0] === 'reports') {
      const rp = await import('./_lib/reports.js');
      if (p === 'reports' && m === 'GET') return send(res, 200, await rp.listReports(query(req)));
      if (p === 'reports/generate' && m === 'POST') {
        const b = await body(req);
        const days = Math.min(Math.max(Number(b.days) || 7, 1), 90);
        return send(res, 200, await rp.generateReport({ brand: b.brand, end: new Date(), start: new Date(Date.now() - days * 864e5) }));
      }
      if (p === 'reports/learnings' && m === 'GET') return send(res, 200, await rp.learningLog({ brand: query(req).brand }));
      if (seg[1] && seg[2] === 'rewrite' && m === 'POST') return send(res, 200, await rp.rewriteReport(seg[1]));
      if (seg[1] && seg[2] === 'export' && m === 'GET') {
        const r = await rp.getReport(seg[1]);
        const pg = await import('./_lib/reportpage.js');
        const print = query(req).print === '1';
        return sendHtml(res, pg.renderReportHtml(r, { print, appUrl: APP_URL() }), print ? {} : { 'content-disposition': `attachment; filename="${pg.reportFilename(r)}"` });
      }
      if (seg[1] && seg[2] === 'share' && m === 'POST') {
        const [r] = await db()`update postroom.weekly_reports set share_token = coalesce(share_token, ${randomId(18)}) where id = ${seg[1]} returning share_token`;
        if (!r) return send(res, 404, { error: 'Report not found.' });
        return send(res, 200, { url: `${APP_URL()}/api/share/report/${r.share_token}` });
      }
      if (seg[1] && seg[2] === 'share' && m === 'DELETE') {
        await db()`update postroom.weekly_reports set share_token = null where id = ${seg[1]}`;
        return send(res, 200, { ok: true });
      }
      if (seg[1] && !seg[2] && m === 'GET') return send(res, 200, await rp.getReport(seg[1]));
    }
    // film review (REVIEW.md): films, versions, shots, storyboard panels, notes and Claude's replies
    if (seg[0] === 'review') {
      const rv = await import('./_lib/review.js');
      const q = query(req);
      const [, what, id, sub] = seg;
      if (what === 'counts' && m === 'GET') return send(res, 200, await rv.counts());
      if (what === 'upload' && m === 'POST') return send(res, 200, await rv.saveUpload(req, { film: q.film, kind: q.kind, ext: q.ext }));
      if (what === 'thumb' && m === 'GET') {
        const file = await rv.thumb(String(q.v || ''), q.t);
        return redirect(res, rv.fileUrl(file), { 'cache-control': 'private, max-age=3600' });
      }
      if (what === 'films') {
        if (!id && m === 'GET') return send(res, 200, await rv.listFilms({ status: q.status || 'active' }));
        if (!id && m === 'POST') return send(res, 200, await rv.saveFilm(await body(req)));
        if (id && !sub && m === 'GET') return send(res, 200, await rv.filmDetail(id));
        if (id && !sub && m === 'PATCH') { const f = await rv.getFilm(id); return send(res, 200, await rv.saveFilm({ ...(await body(req)), id: f.id, slug: f.slug })); }
        if (id && sub === 'versions' && m === 'POST') return send(res, 200, await rv.addVersion({ ...(await body(req)), film: id }));
        if (id && sub === 'shots' && m === 'POST') return send(res, 200, await rv.setShots({ ...(await body(req)), film: id }));
        if (id && sub === 'notes' && m === 'POST') return send(res, 200, await rv.addNote(id, await body(req)));
        if (id && sub === 'panels' && m === 'POST') return send(res, 200, await rv.savePanel(id, await body(req)));
      }
      if (what === 'notes' && id) {
        if (!sub && m === 'PATCH') return send(res, 200, await rv.ownerNote(id, await body(req)));
        if (!sub && m === 'DELETE') return send(res, 200, await rv.deleteNote(id));
      }
      if (what === 'shots' && id && m === 'PATCH') return send(res, 200, await rv.updateShot(id, await body(req)));
      if (what === 'panels' && id) {
        if (m === 'PATCH') { const b = await body(req); return send(res, 200, await rv.savePanel(b.film, b, id)); }
        if (m === 'DELETE') return send(res, 200, await rv.deletePanel(id));
      }
    }
    if (p === 'ai/captions' && m === 'POST') return send(res, 200, await writeCaptions(await body(req)));
    if (p === 'run' && m === 'POST') return send(res, 200, await tick({ budgetMs: 200000 }));

    return send(res, 404, { error: 'Not found' });
  } catch (e) {
    const status = e.status || (e.transient ? 503 : e.tokenInvalid ? 409 : e.code === '23505' ? 409 : 500);
    if (status >= 500) console.error(p, e);
    return send(res, status, { error: e.message || 'Something went wrong', ...(e.extra || {}) });
  }
}
