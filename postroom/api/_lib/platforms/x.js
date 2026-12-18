// X (Twitter) via the official API v2 with OAuth 2.0 (authorization code + PKCE) user tokens.
// Posts: one image or one video per post, text under 280 characters (no links: X charges 13× more for a post with a
// link and shows it to fewer people). Pay-per-use API: every post and every stats read costs money, so stats are read
// only at about 1 hour, 1 day and 3 days after posting.
import { env, fetchT, readJson, form, PlatformError } from '../core.js';
import { fetchRange } from '../storage.js';
import { result, fmtDur } from './common.js';

const API = 'https://api.x.com/2';
const AUTHORIZE = 'https://x.com/i/oauth2/authorize';
const SCOPES = ['tweet.read', 'tweet.write', 'users.read', 'media.write', 'offline.access'];
const CHUNK = 4 * 1024 * 1024; // X allows up to 8 MB per multipart segment; 4 MB keeps each request short
export const X_LIMIT = 280;

/** X counts every URL as 23 characters and most emoji as 2; this is close enough to stay under the limit. */
export function xLength(text = '') {
  const s = String(text).replace(/https?:\/\/\S+/g, 'x'.repeat(23));
  let n = 0;
  for (const ch of s) n += ch.codePointAt(0) > 0x2fff ? 2 : 1;
  return n;
}

/** Shorten a caption to fit X without cutting a word: keeps whole lines, then whole words, then up to 2 hashtags. */
/** X's automation rules ban automated @mentions, and many tags in a row read as spam (X labelled the account on 18 Dec 2026
 *  after posts tagging big accounts): drop the @ from every handle (the name stays as text) and keep only the first hashtag. */
export function cleanForX(caption = '') {
  let first = null;
  return String(caption)
    .replace(/(^|[^\w@])@(\w{1,15})/g, '$1$2')
    .replace(/(^|\s)#([\p{L}\p{N}_]+)/gu, (m, sp, tag) => { if (first) return sp ? sp.replace(/\s+$/, '') : ''; first = tag; return `${sp}#${tag.toLowerCase()}`; })
    .replace(/[ \t]+\n/g, '\n').trim();
}

export function fitForX(caption = '', limit = X_LIMIT - 10) {
  const text = cleanForX(String(caption).replace(/https?:\/\/\S+/g, '')).trim();
  if (xLength(text) <= limit) return text;
  const tags = (text.match(/(^|\s)#[\p{L}\p{N}_]+/gu) || []).map((t) => t.trim()).slice(0, 2);
  const body = text.replace(/(^|\s)#[\p{L}\p{N}_]+/gu, ' ').split('\n').map((l) => l.trim()).filter(Boolean);
  const tail = tags.length ? `\n\n${tags.join(' ')}` : '';
  let out = '';
  for (const line of body) {
    const next = out ? `${out}\n\n${line}` : line;
    if (xLength(next + tail) > limit) {
      if (!out) { // even the first line is too long: cut at a word
        let cut = '';
        for (const w of line.split(/\s+/)) { if (xLength(`${cut} ${w}…${tail}`) > limit) break; cut = cut ? `${cut} ${w}` : w; }
        out = `${cut}…`;
      }
      break;
    }
    out = next;
  }
  return `${out}${tail}`.trim();
}

function xError(json, status) {
  const detail = json?.detail || json?.errors?.[0]?.message || json?.error_description || json?.title || json?.error || `HTTP ${status}`;
  const lower = String(detail).toLowerCase();
  let msg = String(detail);
  if (status === 402 || /credit|payment|usage cap|insufficient/.test(lower)) msg = 'X API credits have run out. Top up in the X Developer Console (Billing), then retry.';
  else if (/duplicate/.test(lower)) msg = 'X refused this as a duplicate of a recent post.';
  else if (/longer than/.test(lower)) msg = `X: ${detail}`;
  return new PlatformError(msg.startsWith('X') ? msg : `X: ${msg}`, {
    raw: json,
    tokenInvalid: status === 401 || json?.error === 'invalid_grant',
    transient: status >= 500 || status === 429 || status === 0,
    retryAfterSec: status === 429 ? 15 * 60 : null,
  });
}

async function call(path, token, { method = 'GET', json, query, body, headers = {} } = {}) {
  const res = await fetchT(`${API}${path}${query ? `?${form(query)}` : ''}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(json ? { 'content-type': 'application/json' } : {}), ...headers },
    body: json ? JSON.stringify(json) : body,
  }, 120000);
  const out = res.status === 204 ? {} : await readJson(res);
  if (!res.ok) throw xError(out, res.status);
  return out;
}

async function tokenRequest(params) {
  const basic = Buffer.from(`${env('X_CLIENT_ID')}:${env('X_CLIENT_SECRET')}`).toString('base64');
  const res = await fetchT(`${API}/oauth2/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: `Basic ${basic}` },
    body: form({ client_id: env('X_CLIENT_ID'), ...params }),
  });
  const out = await readJson(res);
  if (!res.ok || !out.access_token) throw xError(out, res.status || 400);
  return out;
}

async function me(token) {
  const d = await call('/users/me', token, { query: { 'user.fields': 'profile_image_url,public_metrics,name,username' } });
  const u = d.data || {};
  return {
    external_id: String(u.id),
    username: u.username,
    name: u.name || u.username,
    profile_picture_url: u.profile_image_url ? u.profile_image_url.replace('_normal.', '_400x400.') : null,
    followers_count: u.public_metrics?.followers_count ?? null,
    profile_url: u.username ? `https://x.com/${u.username}` : null,
    account_type: 'PERSONAL',
    meta: {},
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function uploadImage(m, token) {
  const got = await fetchT(m.url, {}, 60000);
  if (!got.ok) throw new PlatformError(`X: couldn't read the image (HTTP ${got.status}).`, { transient: true });
  let buf = Buffer.from(await got.arrayBuffer());
  let type = m.content_type || 'image/jpeg';
  if (buf.length > 4.8e6 || !/jpe?g|png|webp|gif/.test(type)) { // X: 5 MB images (JPG, PNG, GIF, WEBP)
    const sharp = (await import('sharp')).default;
    buf = await sharp(buf).rotate().resize({ width: 2048, height: 2048, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 86, mozjpeg: true }).toBuffer();
    type = 'image/jpeg';
  }
  const fd = new FormData();
  fd.append('media_category', 'tweet_image');
  fd.append('media', new Blob([buf], { type }), 'image');
  const d = await call('/media/upload', token, { method: 'POST', body: fd });
  return String(d.data?.id || d.media_id_string || d.id);
}

export default {
  id: 'x',
  label: 'X',
  kinds: ['image', 'video'],
  envVars: ['X_CLIENT_ID', 'X_CLIENT_SECRET'],
  configured: () => !!(env('X_CLIENT_ID') && env('X_CLIENT_SECRET')),
  pkce: true,

  authorizeUrl({ state, redirectUri, codeChallenge }) {
    return `${AUTHORIZE}?${form({
      response_type: 'code',
      client_id: env('X_CLIENT_ID'),
      redirect_uri: redirectUri,
      scope: SCOPES.join(' '),
      state,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
    })}`;
  },

  async connect({ code, redirectUri, codeVerifier }) {
    const t = await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: codeVerifier });
    if (!t.refresh_token) throw new PlatformError('X: no refresh token came back. Make sure the app asks for offline access, then connect again.');
    return {
      tokens: { access_token: t.access_token, refresh_token: t.refresh_token, expires_at: new Date(Date.now() + (t.expires_in || 7200) * 1000), scopes: t.scope || SCOPES.join(' ') },
      profile: await me(t.access_token),
    };
  },

  /** Access tokens last 2 hours; X rotates the refresh token on every refresh. */
  needsRefresh: (account) => !account.token_expires_at || new Date(account.token_expires_at) - Date.now() < 10 * 60e3,
  async refresh(account, { refresh_token }) {
    if (!refresh_token) throw new PlatformError('X: no refresh token stored. Reconnect the account.', { tokenInvalid: true });
    const t = await tokenRequest({ grant_type: 'refresh_token', refresh_token });
    return { access_token: t.access_token, refresh_token: t.refresh_token || refresh_token, expires_at: new Date(Date.now() + (t.expires_in || 7200) * 1000) };
  },
  refreshProfile: (token) => me(token),

  defaultKind(media) {
    return media[0]?.kind === 'video' ? 'video' : 'image';
  },

  validate({ kind, caption = '', media }) {
    const r = result();
    if (media.length !== 1) r.err(media.length ? 'Postroom posts one image or one video to X (no carousels).' : 'X needs an image or a video.');
    const m = media[0];
    if (m) {
      if (kind === 'video' && m.kind !== 'video') r.err('Choose a video for an X video post.');
      if (kind === 'image' && m.kind !== 'image') r.err('Choose an image for an X image post.');
      if (m.kind === 'video') {
        if (m.duration_s && m.duration_s > 140) r.warn(`This video is ${fmtDur(m.duration_s)}; accounts without X Premium can post videos up to 2 min 20 s.`);
        if (m.size_bytes && Number(m.size_bytes) > 512 * 1024 * 1024) r.err('X videos can be up to 512 MB.');
      }
    }
    if (/https?:\/\//.test(caption)) r.warn('Links are removed from X posts: X shows link posts to fewer people and charges 13× more for them.');
    if (xLength(caption) > X_LIMIT) r.warn(`The caption is ${xLength(caption)} characters; it will be shortened to fit X's ${X_LIMIT}.`);
    return r;
  },

  async step({ post, account, token, media, upload, save }) {
    if (post.options?.x_end_card === 'pending' && !upload.media_id) {
      const r = await (await import('../endcard.js')).ensureEndCard(post);
      if (r.wait) return { waitSec: 20 }; // ffmpeg is adding the "Follow on X" card (about a minute)
      if (r.media) media = [r.media];
    }
    const m = media[0];
    if (!m) throw new PlatformError('X: no media on this post.');
    const text = fitForX(post.caption || '');

    if (!upload.media_id) {
      if (m.kind === 'image') {
        await save({ media_id: await uploadImage(m, token), stage: 'uploaded' });
      } else {
        const total = Number(m.size_bytes);
        if (!total) throw new PlatformError('X: the video file size is unknown. Re-upload it.');
        const init = await call('/media/upload/initialize', token, { method: 'POST', json: { media_type: m.content_type || 'video/mp4', total_bytes: total, media_category: 'tweet_video' } });
        await save({ upload_id: String(init.data.id), segment: 0, offset: 0, total, stage: 'uploading' });
        let offset = 0;
        for (let seg = 0; offset < total; seg++) {
          const end = Math.min(offset + CHUNK, total) - 1;
          const chunk = await fetchRange(m.url, offset, end);
          const fd = new FormData();
          fd.append('segment_index', String(seg));
          fd.append('media', new Blob([chunk], { type: 'application/octet-stream' }), 'chunk');
          await call(`/media/upload/${upload.upload_id}/append`, token, { method: 'POST', body: fd });
          offset = end + 1;
          await save({ segment: seg + 1, offset });
        }
        const fin = await call(`/media/upload/${upload.upload_id}/finalize`, token, { method: 'POST' });
        await save({ media_id: upload.upload_id, stage: fin.data?.processing_info ? 'processing' : 'uploaded' });
      }
    }

    if (upload.stage === 'processing') {
      for (let i = 0; i < 12; i++) {
        const st = await call('/media/upload', token, { query: { command: 'STATUS', media_id: upload.media_id } });
        const pi = st.data?.processing_info || {};
        if (!pi.state || pi.state === 'succeeded') { await save({ stage: 'uploaded' }); break; }
        if (pi.state === 'failed') {
          await save({ media_id: null, upload_id: null, stage: null }); // upload again on the next try
          throw new PlatformError(`X couldn't process the video${pi.error?.message ? `: ${pi.error.message}` : ''}.`, { transient: true, retryAfterSec: 60 });
        }
        const wait = Math.min(Math.max(Number(pi.check_after_secs) || 3, 1), 15);
        if (i === 11) return { waitSec: wait };
        await sleep(wait * 1000);
      }
      if (upload.stage === 'processing') return { waitSec: 10 };
    }

    const d = await call('/tweets', token, { method: 'POST', json: { text, media: { media_ids: [upload.media_id] } } });
    const id = String(d.data.id);
    const username = account?.username || null;
    return { done: true, externalId: id, permalink: username ? `https://x.com/${username}/status/${id}` : `https://x.com/i/web/status/${id}` };
  },

  /** Stats only at about 1 h, 24 h and 72 h after posting (each read is billed); everything else waits. */
  async fetchMetrics({ token, posts }) {
    const now = Date.now();
    const due = posts.filter((p) => {
      if (!/^\d+$/.test(p.external_id || '') || !p.published_at) return false;
      const t0 = new Date(p.published_at).getTime();
      const last = p.metrics_at ? new Date(p.metrics_at).getTime() : 0;
      return [3600e3, 24 * 3600e3, 72 * 3600e3].some((h) => now - t0 >= h && last < t0 + h);
    });
    const out = {};
    for (let i = 0; i < due.length; i += 100) {
      const batch = due.slice(i, i + 100);
      const d = await call('/tweets', token, { query: { ids: batch.map((p) => p.external_id).join(','), 'tweet.fields': 'public_metrics' } });
      const byId = new Map((d.data || []).map((t) => [String(t.id), t.public_metrics || {}]));
      for (const p of batch) {
        const m = byId.get(p.external_id);
        if (m) out[p.id] = { views: m.impression_count, likes: m.like_count, comments: m.reply_count, shares: (m.retweet_count || 0) + (m.quote_count || 0), saves: m.bookmark_count };
      }
    }
    return out;
  },

  async fetchFollowers({ token }) {
    return (await me(token)).followers_count;
  },

  permalinkFallback: (account) => account.profile_url,
};
