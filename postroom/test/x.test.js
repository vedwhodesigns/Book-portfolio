// X (Twitter) adapter against a fake api.x.com: PKCE connect, image post, chunked video post, billed stats schedule.
import { test } from 'node:test';
import assert from 'node:assert/strict';

Object.assign(process.env, { X_CLIENT_ID: 'xcid', X_CLIENT_SECRET: 'xsec', ENCRYPTION_KEY: 'k', APP_URL: 'https://app.test' });
const x = (await import('../api/_lib/platforms/x.js')).default;
const { fitForX, xLength } = await import('../api/_lib/platforms/x.js');

const MB = 1024 * 1024;
const calls = [];
const state = { appends: [], statusPolls: 0, tweets: [] };
const json = (d, status = 200) => new Response(JSON.stringify(d), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(String(input));
  const method = init.method || 'GET';
  calls.push(`${method} ${url.host}${url.pathname}`);
  if (url.host === 'media.test') {
    const size = url.pathname.endsWith('.mp4') ? 9 * MB + 3 : 2000;
    const m = /bytes=(\d+)-(\d+)/.exec(init.headers?.range || '');
    const [s, e] = m ? [Number(m[1]), Math.min(Number(m[2]), size - 1)] : [0, size - 1];
    return new Response(Buffer.alloc(e - s + 1, 1), { status: m ? 206 : 200, headers: { 'content-type': url.pathname.endsWith('.mp4') ? 'video/mp4' : 'image/jpeg' } });
  }
  assert.equal(url.host, 'api.x.com');
  const p = url.pathname;
  if (p === '/2/oauth2/token') {
    const f = new URLSearchParams(String(init.body));
    assert.match(init.headers.authorization, /^Basic /);
    if (f.get('grant_type') === 'authorization_code') {
      assert.equal(f.get('code_verifier'), 'verifier-123');
      return json({ access_token: 'xa1', refresh_token: 'xr1', expires_in: 7200, scope: 'tweet.read tweet.write users.read media.write offline.access' });
    }
    assert.equal(f.get('refresh_token'), 'xr1');
    return json({ access_token: 'xa2', refresh_token: 'xr2', expires_in: 7200 });
  }
  assert.match(init.headers?.authorization || '', /^Bearer xa/);
  if (p === '/2/users/me') return json({ data: { id: '777', username: 'bharatin8bit', name: 'Bharat in 8bit', profile_image_url: 'https://pbs.twimg.com/a_normal.jpg', public_metrics: { followers_count: 12 } } });
  if (p === '/2/media/upload' && method === 'POST') { assert.ok(init.body instanceof FormData); assert.equal(init.body.get('media_category'), 'tweet_image'); return json({ data: { id: 'img1' } }); }
  if (p === '/2/media/upload/initialize') {
    const b = JSON.parse(init.body);
    assert.deepEqual([b.media_type, b.media_category], ['video/mp4', 'tweet_video']);
    assert.equal(b.total_bytes, 9 * MB + 3);
    return json({ data: { id: 'vid1', expires_after_secs: 86400 } });
  }
  if (p === '/2/media/upload/vid1/append') { state.appends.push(Number(init.body.get('segment_index'))); return new Response(null, { status: 204 }); }
  if (p === '/2/media/upload/vid1/finalize') return json({ data: { id: 'vid1', processing_info: { state: 'pending', check_after_secs: 1 } } });
  if (p === '/2/media/upload' && method === 'GET') {
    assert.equal(url.searchParams.get('command'), 'STATUS');
    state.statusPolls++;
    return json({ data: { id: 'vid1', processing_info: state.statusPolls < 2 ? { state: 'in_progress', check_after_secs: 1 } : { state: 'succeeded' } } });
  }
  if (p === '/2/tweets' && method === 'POST') {
    const b = JSON.parse(init.body);
    state.tweets.push(b);
    return json({ data: { id: String(1000 + state.tweets.length), text: b.text } }, 201);
  }
  if (p === '/2/tweets' && method === 'GET') {
    state.metricsIds = url.searchParams.get('ids');
    return json({ data: url.searchParams.get('ids').split(',').map((id) => ({ id, public_metrics: { impression_count: 500, like_count: 20, reply_count: 3, retweet_count: 4, quote_count: 1, bookmark_count: 6 } })) });
  }
  throw new Error(`unexpected ${method} ${url}`);
};

test('X captions are cut to fit 280, keep the hook and only the first hashtag, and drop links', () => {
  const long = `Brahmastra: India ka hypersonic missile, China ke glider ki barabari? 🇮🇳\n\n${'Bahut lambi kahani hai. '.repeat(20)}\n\nhttps://example.com\n\n#brahmastra #drdo #india #defence`;
  const out = fitForX(long);
  assert.ok(xLength(out) <= 270, `too long: ${xLength(out)}`);
  assert.match(out, /^Brahmastra: India ka hypersonic missile/);
  assert.ok(!/https?:/.test(out));
  assert.equal((out.match(/#/g) || []).length, 1, 'one hashtag (spam label, 18 Dec)');
  assert.equal(fitForX('Short one #x'), 'Short one #x');
});

test('X: PKCE connect, refresh, image post, chunked video post, stats only at 1 h / 24 h / 72 h', async () => {
  const url = x.authorizeUrl({ state: 's1', redirectUri: 'https://app.test/api/connect/x/callback', codeChallenge: 'ch' });
  assert.match(url, /^https:\/\/x\.com\/i\/oauth2\/authorize\?/);
  assert.match(url, /code_challenge=ch/);
  assert.match(url, /code_challenge_method=S256/);
  assert.match(decodeURIComponent(url), /media\.write/);
  assert.match(decodeURIComponent(url), /offline\.access/);

  const c = await x.connect({ code: 'code1', redirectUri: 'https://app.test/api/connect/x/callback', codeVerifier: 'verifier-123' });
  assert.equal(c.tokens.refresh_token, 'xr1');
  assert.equal(c.profile.username, 'bharatin8bit');
  assert.equal(c.profile.profile_url, 'https://x.com/bharatin8bit');
  assert.match(c.profile.profile_picture_url, /_400x400\./);
  const r = await x.refresh({}, { refresh_token: 'xr1' });
  assert.equal(r.refresh_token, 'xr2');

  const account = { username: 'bharatin8bit' };
  const caption = `Line one hook\n\n${'word '.repeat(80)}\n\n#a #b #c`;
  const v = x.validate({ kind: 'image', caption, media: [{ kind: 'image' }] });
  assert.equal(v.errors.length, 0);
  assert.ok(v.warnings.some((w) => /shortened/.test(w)));
  assert.ok(x.validate({ kind: 'image', caption: 'hi', media: [{ kind: 'image' }, { kind: 'image' }] }).errors.length, 'no carousels');

  let upload = {};
  const save = async (patch) => Object.assign(upload, patch);
  const img = await x.step({ post: { caption }, account, token: 'xa1', media: [{ kind: 'image', url: 'https://media.test/a.jpg', content_type: 'image/jpeg' }], upload, save });
  assert.equal(img.done, true);
  assert.equal(img.permalink, 'https://x.com/bharatin8bit/status/1001');
  assert.deepEqual(state.tweets[0].media.media_ids, ['img1']);
  assert.ok(xLength(state.tweets[0].text) <= 280);

  upload = {};
  const vid = await x.step({ post: { caption: 'Video hook #brahmastra' }, account, token: 'xa1', media: [{ kind: 'video', url: 'https://media.test/v.mp4', content_type: 'video/mp4', size_bytes: 9 * MB + 3 }], upload, save });
  assert.equal(vid.done, true);
  assert.deepEqual(state.appends, [0, 1, 2], '9 MB in 4 MB segments');
  assert.ok(state.statusPolls >= 2, 'waits for X to finish processing');
  assert.deepEqual(state.tweets[1], { text: 'Video hook #brahmastra', media: { media_ids: ['vid1'] } });

  const now = Date.now();
  const posts = [
    { id: 'p-new', external_id: '11', published_at: new Date(now - 20 * 60e3) }, // 20 min old: not yet
    { id: 'p-1h', external_id: '12', published_at: new Date(now - 70 * 60e3) }, // first read due
    { id: 'p-done', external_id: '13', published_at: new Date(now - 5 * 3600e3), metrics_at: new Date(now - 2 * 3600e3) }, // read after 1 h, next at 24 h
    { id: 'p-24h', external_id: '14', published_at: new Date(now - 25 * 3600e3), metrics_at: new Date(now - 20 * 3600e3) }, // 24 h read due
  ];
  const m = await x.fetchMetrics({ token: 'xa1', posts });
  assert.equal(state.metricsIds, '12,14', 'only the due posts are read (each read is billed)');
  assert.deepEqual(m['p-1h'], { views: 500, likes: 20, comments: 3, shares: 5, saves: 6 });
  assert.equal(m['p-new'], undefined);
});
