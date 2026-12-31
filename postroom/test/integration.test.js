// End-to-end: real Postgres (TEST_DATABASE_URL), fake platform APIs via a mocked fetch.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import postgres from 'postgres';

const URL_ = process.env.TEST_DATABASE_URL;
const skip = !URL_ && 'set TEST_DATABASE_URL to run integration tests';
Object.assign(process.env, {
  DATABASE_URL: URL_ || '', ENCRYPTION_KEY: 'k', SESSION_SECRET: 's', APP_URL: 'https://app.test', APP_PASSWORD: 'pw',
  CRON_SECRET: 'cron', MCP_KEY: 'mcpkey', IG_APP_ID: 'x', IG_APP_SECRET: 'y', GOOGLE_CLIENT_ID: 'g', GOOGLE_CLIENT_SECRET: 'h',
  TIKTOK_CLIENT_KEY: 't', TIKTOK_CLIENT_SECRET: 'u', RESEARCH_KEY: 'rk', STORAGE: 'local', LOCAL_MEDIA_DIR: '/var/tmp/pr-test-media',  
});
const MB = 1024 * 1024;
const VIDEO_SIZE = 70 * MB + 5;

// ---------- fake platforms ----------
const calls = [];
const state = { igStatusPolls: 0, ytReceived: 0, ttChunks: [], ttPolls: 0, igFail: null, ytFailOnce: false };
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } });
async function fakeFetch(input, init = {}) {
  const url = new URL(String(input));
  const method = init.method || 'GET';
  calls.push(`${method} ${url.host}${url.pathname}`);
  const h = Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
  if (url.host === 'media.test' && url.pathname.endsWith('.jpg')) return new Response(state.jpeg, { status: 200, headers: { 'content-type': 'image/jpeg' } });
  if (url.host === 'media.test') {
    const size = url.pathname.endsWith('.mp4') ? VIDEO_SIZE : 1000;
    const m = /bytes=(\d+)-(\d+)/.exec(h.range || '');
    const [s, e] = m ? [Number(m[1]), Math.min(Number(m[2]), size - 1)] : [0, size - 1];
    return new Response(Buffer.alloc(e - s + 1, 7), { status: m ? 206 : 200 });
  }
  // Meta Unified login (graph.facebook.com)
  if (url.host === 'graph.facebook.com') {
    const p = url.pathname.replace(/^\/v[\d.]+\//, '');
    if (state.fb) { const r = state.fb(p, url, method); if (r) return json(r); }
    if (p === 'oauth/access_token') {
      assert.equal(url.searchParams.get('client_id'), '999');
      return json({ access_token: 'bisu-token', token_type: 'bearer' });
    }
    if (p === 'me') return json({ client_business_id: 'cb1', id: 'su1' });
    if (p.endsWith('/messages') && method === 'POST') {
      const f = new URLSearchParams(String(init.body));
      const recipient = JSON.parse(f.get('recipient'));
      const message = JSON.parse(f.get('message'));
      (state.sent ||= []).push({ recipient, text: message.text });
      return json({ recipient_id: recipient.id || state.commentRecipient || 'igsid-commenter', message_id: `m_out_${state.outSeq = (state.outSeq || 0) + 1}` });
    }
    if (p.endsWith('/replies') && method === 'POST') { state.publicReplies = (state.publicReplies || 0) + 1; return json({ id: 'reply1' }); }
    if (p === '17841400000000001/conversations') return json({ data: state.convs || [] });
    if (p === '17841400000000001/media' && method === 'GET' && state.syncMedia && (url.searchParams.get('fields') || '').includes('media_product_type')) {
      const after = url.searchParams.get('after');
      return after ? json({ data: state.syncMedia.slice(2) }) : json({ data: state.syncMedia.slice(0, 2), paging: { cursors: { after: 'c2' }, next: 'https://graph.facebook.com/next' } });
    }
    if (p === '17841400000000001/media' && method === 'GET' && state.ghost?.published) return json({ data: [{ id: 'fbghost1', caption: state.ghost.caption, timestamp: new Date().toISOString().replace('Z', '+0000') }, { id: 'pmedia1', caption: 'older', timestamp: '2026-11-01T00:00:00+0000' }] });
    if (p === '17841400000000001/media' && method === 'GET') return json({ data: [{ id: 'pmedia1', timestamp: '2026-11-01T00:00:00+0000', comments: { data: state.comments || [] } }] });
    if (/\/(conversations|media)$/.test(p) && method === 'GET') return json({ data: [] });
    if (p.endsWith('/subscribed_apps') && method === 'POST') { state.subscribed = (state.subscribed || 0) + 1; return json({ success: true }); }
    if (p === 'igsid-1') return json({ username: 'fan.one', name: 'Fan One' });
    if (p === 'igsid-gate') return (url.searchParams.get('fields') || '').includes('is_user_follow_business') ? json({ is_user_follow_business: !!state.follows }) : json({ username: 'gate.fan' });
    if (p === 'me/assigned_instagram_accounts') return json({ data: [{ id: '17841400000000001', username: 'brand.one' }, { id: '17841400000000002', username: 'brand.two' }] });
    if (/^1784140000000000[12]$/.test(p) && (url.searchParams.get('fields') || '').startsWith('business_discovery')) {
      if (state.bdMissing) return json({ error: { message: 'Invalid user id', type: 'OAuthException', code: 110 } }, 400);
      if (state.noViews && url.searchParams.get('fields').includes('view_count')) return json({ error: { message: '(#100) Tried accessing nonexisting field (view_count)', type: 'OAuthException', code: 100 } }, 400);
      if (state.bd) return json({ business_discovery: state.bd });
      assert.match(url.searchParams.get('fields'), /username\(rival\.crime\)/);
      return json({ business_discovery: { username: 'rival.crime', followers_count: 50000, media: { data: [
        { id: 'b1', caption: 'Case 1 #TrueCrime #fyp', media_product_type: 'REELS', like_count: 900, comments_count: 100, view_count: 20000, timestamp: '2026-11-01T10:00:00+0000', permalink: 'https://www.instagram.com/reel/b1/' },
        { id: 'b2', caption: 'Case 2 #truecrime', media_type: 'CAROUSEL_ALBUM', like_count: 100, comments_count: 0, timestamp: '2026-11-02T10:00:00+0000' },
      ] } } });
    }
    if (/^1784140000000000[12]$/.test(p)) return json({ id: p, username: p.endsWith('1') ? 'brand.one' : 'brand.two', name: 'Brand', followers_count: 1234 });
    if (p.endsWith('content_publishing_limit')) return json({ data: [{ quota_usage: 0, config: { quota_total: 100 } }] });
    if (p.endsWith('/media') && method === 'POST') { state.fbPublish = true; (state.igCreates ||= []).push(Object.fromEntries(new URLSearchParams(String(init.body)))); return json({ id: 'fbcontainer' }); }
    if (p.endsWith('/comments') && method === 'POST') { (state.igComments ||= []).push(new URLSearchParams(String(init.body)).get('message')); return json({ id: 'cm1' }); }
    if (p === 'fbcontainer') return json({ status_code: state.ghost?.published ? 'PUBLISHED' : 'FINISHED' });
    if (p.endsWith('/media_publish') && state.ghost) { state.ghost.published = true; state.ghost.calls = (state.ghost.calls || 0) + 1; return json({ error: { message: 'An unexpected error has occurred. Please retry your request later.', type: 'OAuthException', code: 2, is_transient: true } }, 500); }
    if (p.endsWith('/media_publish')) return json({ id: 'fbmedia1' });
    if (p === 'fbghost1') return json({ permalink: 'https://www.instagram.com/reel/ghost/' });
    if (p === 'fbmedia1') return json({ permalink: 'https://www.instagram.com/reel/unified/' });
  }
  // Instagram
  if (url.host === 'graph.instagram.com') {
    const p = url.pathname.replace(/^\/v[\d.]+\//, '');
    if (state.igFail) return json({ error: state.igFail }, 400);
    if (p.endsWith('content_publishing_limit')) return json({ data: [{ quota_usage: 2, config: { quota_total: 100 } }] });
    if (p.endsWith('/media') && method === 'POST') return json({ id: 'container1' });
    if (p === 'container1') return json({ status_code: ++state.igStatusPolls < 2 ? 'IN_PROGRESS' : 'FINISHED' });
    if (p.endsWith('/media_publish')) return json({ id: 'igmedia1' });
    if (p === 'igmedia1') return json({ permalink: 'https://www.instagram.com/reel/abc/' });
    if (p === 'igmedia1/insights' && url.searchParams.get('metric') === 'reels_skip_rate') return json({ data: [{ name: 'reels_skip_rate', values: [{ value: 32.5 }] }] });
    if (p === 'igmedia1/insights' && url.searchParams.get('metric') === 'ig_reels_avg_watch_time') return json({ data: [{ name: 'ig_reels_avg_watch_time', values: [{ value: 8400 }] }] });
    if (p === 'igmedia1/insights' && !url.searchParams.get('metric').includes(',')) return json({ data: [] });
    if (p === '1789/insights' && url.searchParams.get('metric') === 'reach') return json({ data: [{ name: 'reach', values: [{ value: 40, end_time: '2026-11-01T08:00:00+0000' }, { value: 55, end_time: '2026-11-02T08:00:00+0000' }] }] });
    if (p === '1789/insights') return json({ error: { message: 'Not enough followers', code: 100 } }, 400);
    if (p === 'me/insights' && url.searchParams.get('metric') === 'reach') return json({ data: [{ name: 'reach', values: [{ value: 40, end_time: '2026-11-01T08:00:00+0000' }, { value: 55, end_time: '2026-11-02T08:00:00+0000' }] }] });
    if (p === 'me/insights') return json({ error: { message: '(#100) Not enough followers', code: 100 } }, 400);
    if (p === 'igmedia1/insights') return json({ data: [{ name: 'views', values: [{ value: 1200 }] }, { name: 'likes', values: [{ value: 80 }] }, { name: 'reach', values: [{ value: 900 }] }] });
    if (p === 'me') return json({ followers_count: 5100 });
  }
  // link previews for references
  if (url.host === 'www.youtube.com' && url.pathname === '/oembed') return json({ title: 'How A Lock Works', author_name: 'Lockmaker', thumbnail_url: 'https://i.ytimg.test/lock.jpg' });
  if (url.host === 'i.ytimg.test') return new Response(state.jpeg || Buffer.from('x'), { status: 200, headers: { 'content-type': 'image/jpeg' } });
  if (url.host === 'example.test') return new Response('<html><head><meta property="og:title" content="A great frame"><meta property="og:image" content="https://i.ytimg.test/og.jpg"></head></html>', { status: 200, headers: { 'content-type': 'text/html' } });
  // Web Push service
  if (url.host === 'push.test') {
    (state.pushes ||= []).push({ auth: h.authorization, ttl: h.ttl });
    return new Response('', { status: url.pathname === '/gone' ? 410 : 201 });
  }
  // Google / YouTube
  if (url.host === 'youtubeanalytics.googleapis.com') {
    const dims = url.searchParams.get('dimensions');
    const H = (names) => names.map((name) => ({ name }));
    if (dims === 'video') return json({ columnHeaders: H(['video', 'views', 'estimatedMinutesWatched', 'averageViewDuration', 'averageViewPercentage', 'subscribersGained', 'shares']), rows: [['ytvid1', 3000, 50, 21, 47.8, 3, 4]] });
    if (dims === 'elapsedVideoTimeRatio') return json({ columnHeaders: H(['elapsedVideoTimeRatio', 'audienceWatchRatio', 'relativeRetentionPerformance']), rows: [[0.01, 1.0, 0.5], [0.1, 0.82, 0.5], [0.5, 0.55, 0.5], [1, 0.31, 0.5]] });
    if (dims === 'day') return json({ columnHeaders: H(['day', 'views', 'estimatedMinutesWatched', 'subscribersGained', 'subscribersLost']), rows: [['2026-11-01', 120, 40, 3, 1], ['2026-11-02', 300, 90, 5, 0]] });
    if (dims === 'ageGroup,gender') return json({ columnHeaders: H(['ageGroup', 'gender', 'viewerPercentage']), rows: [['age18-24', 'male', 40], ['age18-24', 'female', 20], ['age25-34', 'male', 40]] });
    if (dims === 'country') return json({ columnHeaders: H(['country', 'views', 'estimatedMinutesWatched']), rows: [['IN', 900, 300], ['US', 400, 160]] });
    if (dims === 'insightTrafficSourceType') return json({ columnHeaders: H(['insightTrafficSourceType', 'views']), rows: [['SHORTS', 1000], ['YT_SEARCH', 200]] });
    if (dims === 'deviceType') return json({ columnHeaders: H(['deviceType', 'views']), rows: [['MOBILE', 1100]] });
  }
  if (url.host === 'www.googleapis.com' && url.pathname === '/upload/youtube/v3/thumbnails/set') {
    const meta = await (await import('sharp')).default(Buffer.from(init.body)).metadata();
    state.ytThumb = { videoId: url.searchParams.get('videoId'), width: meta.width, height: meta.height, bytes: init.body.length };
    return json({ items: [{}] });
  }
  if (url.host === 'www.googleapis.com' && url.pathname === '/youtube/v3/playlistItems' && method === 'POST') { state.ytPlaylist = JSON.parse(init.body).snippet; return json({ id: 'pli1' }); }
  if (state.ytText && url.host === 'www.googleapis.com' && url.pathname === '/youtube/v3/videos' && url.searchParams.get('part') === 'snippet') {
    if (method === 'GET') return json({ items: url.searchParams.get('id') === state.ytText.id ? [{ id: state.ytText.id, snippet: { ...state.ytText.snippet, localized: { title: 'x' }, channelId: 'UC1' } }] : [] });
    const b = JSON.parse(init.body); state.ytTextPut = b; state.ytText.snippet = b.snippet; return json(b);
  }
  if (url.host === 'www.googleapis.com' && url.pathname === '/youtube/v3/videos' && url.searchParams.get('part') === 'status' && method === 'GET') return json({ items: [{ id: url.searchParams.get('id'), status: { privacyStatus: state.ytPrivacy || 'public', selfDeclaredMadeForKids: false, embeddable: true, license: 'youtube' } }] });
  if (url.host === 'www.googleapis.com' && url.pathname === '/youtube/v3/videos' && method === 'PUT') { const b = JSON.parse(init.body); state.ytStatusPut = b; state.ytPrivacy = b.status.privacyStatus; return json(b); }
  if (url.host === 'www.googleapis.com' && url.pathname === '/youtube/v3/commentThreads' && method === 'GET') {
    if (state.ytQuota) return json({ error: { code: 403, message: 'The request cannot be completed because you have exceeded your quota.', errors: [{ reason: 'quotaExceeded' }] } }, 403);
    const ms = url.searchParams.get('moderationStatus');
    if (ms) return json({ items: state.ytHeld?.[ms] || [] });
    const vid = url.searchParams.get('videoId');
    if (vid) return json({ items: state.ytByVideo?.[vid] || [] });
    return json({ items: state.ytThreads || [] });
  }
  if (url.host === 'www.googleapis.com' && url.pathname === '/youtube/v3/comments' && method === 'POST') { state.ytReply = JSON.parse(init.body).snippet; return json({ id: 'ytreply1' }); }
  if (url.host === 'www.googleapis.com' && url.pathname === '/youtube/v3/comments/setModerationStatus' && method === 'POST') { (state.ytApproved ||= []).push(url.searchParams.get('id')); return new Response(null, { status: 204 }); }
  if (url.host === 'www.googleapis.com' && url.pathname === '/youtube/v3/commentThreads' && method === 'POST') { state.ytComment = JSON.parse(init.body).snippet; return json({ id: 'ct1' }); }
  if (url.host === 'oauth2.googleapis.com') return json({ access_token: 'yt-new', expires_in: 3600 });
  if (url.host === 'www.googleapis.com' && url.pathname === '/upload/youtube/v3/videos') {
    const meta = JSON.parse(init.body);
    state.ytMeta = meta;
    assert.equal(meta.status.selfDeclaredMadeForKids, false);
    assert.match(meta.snippet.description, /#Shorts/);
    assert.equal(h.authorization, 'Bearer yt-new', 'uses refreshed token');
    return new Response('', { status: 200, headers: { location: 'https://yt.upload.test/session1' } });
  }
  if (url.host === 'yt.upload.test') {
    if (state.ytFailOnce) { state.ytFailOnce = false; return json({ error: { message: 'backend', errors: [{ reason: 'backendError' }] } }, 503); }
    const m = /bytes (\d+)-(\d+)\/(\d+)/.exec(h['content-range']);
    if (!m) return new Response('', { status: 308, headers: state.ytReceived ? { range: `bytes=0-${state.ytReceived - 1}` } : {} });
    assert.equal(Number(m[1]), state.ytReceived, 'chunks arrive in order');
    state.ytReceived = Number(m[2]) + 1;
    if (state.ytReceived < Number(m[3])) return new Response('', { status: 308, headers: { range: `bytes=0-${state.ytReceived - 1}` } });
    return json({ id: 'ytvid1' }, 201);
  }
  if (url.host === 'www.googleapis.com' && url.pathname === '/youtube/v3/videos' && url.searchParams.get('part') === 'statistics') return json({ items: [{ id: 'ytvid1', statistics: { viewCount: '3000', likeCount: '150', commentCount: '12' } }] });
  if (url.host === 'www.googleapis.com' && url.pathname === '/youtube/v3/channels' && url.searchParams.get('forHandle')) {
    assert.equal(url.searchParams.get('forHandle'), '@someone');
    return json({ items: [{ id: 'UCother', snippet: { title: 'Someone', customUrl: '@someone', thumbnails: {} }, statistics: { subscriberCount: '50000', viewCount: '9000000', videoCount: '2' }, contentDetails: { relatedPlaylists: { uploads: 'UUother' } } }] });
  }
  if (url.host === 'www.googleapis.com' && url.pathname === '/youtube/v3/channels') return json({ items: [{ statistics: { subscriberCount: '880' } }] });
  if (url.host === 'www.googleapis.com' && url.pathname === '/youtube/v3/playlistItems') return json({ items: [{ contentDetails: { videoId: 'v1' } }, { contentDetails: { videoId: 'v2' } }] });
  if (url.host === 'www.googleapis.com' && url.pathname === '/youtube/v3/videos' && url.searchParams.get('part').includes('snippet')) {
    return json({ items: [
      { id: 'v1', snippet: { title: 'Short one', description: '', publishedAt: '2026-11-01T00:00:00Z', thumbnails: { medium: { url: 'https://i.ytimg.test/v1.jpg' } } }, statistics: { viewCount: '120000', likeCount: '4000', commentCount: '90' }, contentDetails: { duration: 'PT45S' } },
      { id: 'v2', snippet: { title: 'Long one', description: 'desc', publishedAt: '2026-10-01T00:00:00Z', thumbnails: {} }, statistics: { viewCount: '30000', likeCount: '900', commentCount: '40' }, contentDetails: { duration: 'PT12M3S' } },
    ] });
  }
  // TikTok
  if (url.host === 'open.tiktokapis.com') {
    const ok = (data) => json({ data, error: { code: 'ok', message: '' } });
    if (url.pathname === '/v2/post/publish/creator_info/query/') return ok({ creator_username: 'ttuser', privacy_level_options: ['PUBLIC_TO_EVERYONE', 'SELF_ONLY'], max_video_post_duration_sec: 600 });
    if (url.pathname === '/v2/post/publish/video/init/') {
      const b = JSON.parse(init.body);
      assert.equal(b.post_info.privacy_level, 'PUBLIC_TO_EVERYONE');
      assert.equal(b.source_info.video_size, VIDEO_SIZE);
      state.ttPlan = b.source_info;
      return ok({ publish_id: 'pub1', upload_url: 'https://tt.upload.test/u1' });
    }
    if (url.pathname === '/v2/post/publish/status/fetch/') return ok(++state.ttPolls < 2 ? { status: 'PROCESSING_UPLOAD' } : { status: 'PUBLISH_COMPLETE', publicaly_available_post_id: [7311] });
    if (url.pathname === '/v2/video/query/') return ok({ videos: [{ id: '7311', view_count: 9000, like_count: 700, comment_count: 30, share_count: 44 }] });
    if (url.pathname === '/v2/user/info/') return ok({ user: { follower_count: 12000 } });
  }
  if (url.host === 'tt.upload.test') {
    const m = /bytes (\d+)-(\d+)\/(\d+)/.exec(h['content-range']);
    state.ttChunks.push([Number(m[1]), Number(m[2])]);
    return new Response('', { status: Number(m[2]) + 1 === Number(m[3]) ? 201 : 206 });
  }
  if (url.host === 'api.x.com' && state.x) return json(state.x(url, method));
  if (url.host === 'sb.test' && url.pathname.startsWith('/storage/v1/object/upload/sign/')) {
    assert.equal(h.authorization, 'Bearer service-key');
    return json({ url: `${url.pathname.replace('/storage/v1', '')}?token=t1` });
  }
  throw new Error(`unmocked ${method} ${url}`);
}

let sql, core, posts, publisher, accounts, analytics, mcp, router;
before(async () => {
  if (skip) return;
  sql = postgres(URL_, { onnotice: () => {}, transform: { undefined: null } });
  await sql.unsafe('drop schema if exists postroom cascade');
  for (const f of ['001_base.sql', '002_multiplatform.sql', '003_research.sql', '004_inbox.sql', '005_alerts_brand.sql', '006_planning.sql', '007_insights.sql', '008_reports.sql', '009_videolab.sql', '010_comment_replies.sql', '011_report_share.sql', '012_archived.sql', '013_videolab_brand.sql', '014_lab_jobs.sql', '015_follow_gate.sql', '016_failsafe_test.sql', '017_final_yes.sql', '018_facebook_pages.sql', '019_lock_owner.sql', '020_reply_check.sql', '022_review.sql']) await sql.unsafe(fs.readFileSync(new URL(`../db/${f}`, import.meta.url), 'utf8'));
  globalThis.fetch = fakeFetch;
  core = await import('../api/_lib/core.js');
  posts = await import('../api/_lib/posts.js');
  publisher = await import('../api/_lib/publisher.js');
  accounts = await import('../api/_lib/accounts.js');
  analytics = await import('../api/_lib/analytics.js');
  mcp = await import('../api/_lib/mcp.js');
  router = (await import('../api/router.js')).default;
  const enc = core.encrypt;
  await sql`insert into postroom.accounts ${sql([
    { id: '00000000-0000-0000-0000-00000000000a', platform: 'instagram', external_id: '1789', ig_user_id: '1789', username: 'crimearchives', access_token_enc: enc('ig-tok'), token_expires_at: new Date(Date.now() + 50 * 864e5) },
    { id: '00000000-0000-0000-0000-00000000000b', platform: 'youtube', external_id: 'UC1', username: 'crimearchivesyt', access_token_enc: enc('yt-old'), refresh_token_enc: enc('yt-refresh'), token_expires_at: new Date(Date.now() - 1000) },
    { id: '00000000-0000-0000-0000-00000000000c', platform: 'tiktok', external_id: 'open1', username: 'ttuser', profile_url: 'https://www.tiktok.com/@ttuser', access_token_enc: enc('tt-tok'), refresh_token_enc: enc('tt-r'), token_expires_at: new Date(Date.now() + 20 * 3600e3) },
  ], 'id', 'platform', 'external_id', 'ig_user_id', 'username', 'profile_url', 'access_token_enc', 'refresh_token_enc', 'token_expires_at')}`;
  await sql`insert into postroom.media ${sql([
    { id: '00000000-0000-0000-0000-0000000000f1', url: 'https://media.test/v.mp4', pathname: 'v.mp4', kind: 'video', content_type: 'video/mp4', size_bytes: VIDEO_SIZE, width: 1080, height: 1920, duration_s: 45, filename: 'v.mp4' },
  ])}`;
});
after(async () => { if (sql) await sql.end(); if (core) await core.db().end(); });

async function drain(max = 30) {
  for (let i = 0; i < max; i++) {
    await sql`update postroom.posts set next_attempt_at = null where status = 'processing'`; // skip waits
    await publisher.tick({ budgetMs: 120000 });
    const left = await sql`select count(*)::int as n from postroom.posts where status = 'processing' or (status = 'scheduled' and scheduled_at <= now() and approved_at is not null)`;
    if (!left[0].n) return i + 1;
  }
  throw new Error('posts did not finish');
}

test('cross-post one video to Instagram, YouTube and TikTok', { skip }, async () => {
  const bad = await posts.checkTargets({
    media_ids: ['00000000-0000-0000-0000-0000000000f1'],
    caption: 'The case nobody solved',
    targets: [{ account: 'tiktok:ttuser', options: { mode: 'direct' } }],
  });
  assert.equal(bad.ok, false, 'TikTok direct post needs a privacy choice');

  const r = await posts.createPosts({
    mode: 'now',
    media_ids: ['00000000-0000-0000-0000-0000000000f1'],
    caption: 'The case nobody solved\n\n#truecrime',
    targets: [
      { account: '@crimearchives' },
      { account: 'youtube:crimearchivesyt', options: { privacy: 'public', made_for_kids: false } },
      { account: 'tiktok:ttuser', options: { mode: 'direct', privacy_level: 'PUBLIC_TO_EVERYONE' } },
    ],
  });
  assert.equal(r.posts.length, 3);
  assert.ok(r.group_id);
  assert.deepEqual(r.posts.map((p) => p.kind).sort(), ['reel', 'short', 'video']);

  const ticks = await drain();
  const rows = await sql`select platform, status, permalink, external_id, error from postroom.posts order by platform`;
  for (const row of rows) assert.equal(row.status, 'published', `${row.platform}: ${row.error}`);
  const by = Object.fromEntries(rows.map((x) => [x.platform, x]));
  assert.equal(by.instagram.permalink, 'https://www.instagram.com/reel/abc/');
  assert.equal(by.youtube.permalink, 'https://www.youtube.com/shorts/ytvid1');
  assert.equal(by.tiktok.permalink, 'https://www.tiktok.com/@ttuser/video/7311');
  assert.equal(state.ytReceived, VIDEO_SIZE, 'YouTube got every byte');
  assert.equal(state.ttChunks.length, state.ttPlan.total_chunk_count);
  assert.equal(state.ttChunks.at(-1)[1], VIDEO_SIZE - 1, 'last TikTok chunk ends at the final byte');
  assert.ok(ticks >= 2, 'used more than one tick (polling)');
  const [yt] = await sql`select token_expires_at from postroom.accounts where platform = 'youtube'`;
  assert.ok(new Date(yt.token_expires_at) > Date.now(), 'YouTube token refreshed and saved');
});

test('analytics are collected and rolled up', { skip }, async () => {
  await sql`update postroom.posts set metrics_at = null`; // housekeeping may already have run during the ticks
  const m = await publisher.collectMetrics();
  assert.equal(m.updated, 3);
  const f = await publisher.collectFollowers();
  assert.equal(f.updated, 3);
  const o = await analytics.overview({ days: 7 });
  assert.equal(o.totals.posts, 3);
  assert.equal(o.totals.views, 1200 + 3000 + 9000);
  assert.equal(o.top_posts[0].platform, 'tiktok');
  assert.equal(o.by_platform.length, 3);
  assert.equal(o.followers.length, 3);
});

test('a revoked Instagram login fails the post and flags the account', { skip }, async () => {
  state.igFail = { message: 'Error validating access token', code: 190 };
  const r = await posts.createPosts({ mode: 'now', media_ids: ['00000000-0000-0000-0000-0000000000f1'], caption: 'x', targets: [{ account: 'instagram:crimearchives' }] });
  await publisher.tick({ budgetMs: 60000 });
  const [p] = await sql`select status, error from postroom.posts where id = ${r.posts[0].id}`;
  assert.equal(p.status, 'failed');
  assert.match(p.error, /access token/);
  state.igFail = null;
  // account flagged → new posts are rejected at check time
  await sql`update postroom.accounts set status = 'needs_reconnect' where platform = 'instagram'`;
  const c = await posts.checkTargets({ media_ids: ['00000000-0000-0000-0000-0000000000f1'], targets: [{ account: 'instagram:crimearchives' }] });
  assert.match(c.targets[0].errors[0], /reconnect/);
  await sql`update postroom.accounts set status = 'active' where platform = 'instagram'`;
});

test('a YouTube server error is retried, then the upload resumes', { skip }, async () => {
  state.ytReceived = 0;
  state.ytFailOnce = true;
  const r = await posts.createPosts({ mode: 'now', media_ids: ['00000000-0000-0000-0000-0000000000f1'], caption: 'Again', targets: [{ account: 'youtube:crimearchivesyt', options: { privacy: 'unlisted', made_for_kids: false } }] });
  await publisher.tick({ budgetMs: 60000 });
  let [p] = await sql`select status, attempts, next_attempt_at from postroom.posts where id = ${r.posts[0].id}`;
  assert.equal(p.status, 'processing');
  assert.equal(p.attempts, 1);
  assert.ok(p.next_attempt_at > new Date());
  await drain();
  [p] = await sql`select status from postroom.posts where id = ${r.posts[0].id}`;
  assert.equal(p.status, 'published');
});

test('editing, rescheduling, cancelling', { skip }, async () => {
  const when = new Date(Date.now() + 3 * 864e5).toISOString();
  const r = await posts.createPosts({ mode: 'schedule', scheduled_at: when, media_ids: ['00000000-0000-0000-0000-0000000000f1'], caption: 'later', targets: [{ account: 'instagram:crimearchives' }] });
  const id = r.posts[0].id;
  const u = await posts.updatePost(id, { caption: 'later, edited', scheduled_at: new Date(Date.now() + 4 * 864e5).toISOString() });
  assert.equal(u.caption, 'later, edited');
  await assert.rejects(posts.updatePost(id, { caption: '#a '.repeat(40) }), /hashtags/);
  await posts.cancelPost(id);
  await assert.rejects(posts.updatePost(id, { caption: 'x' }), /cancelled/);
  await posts.deletePost(id);
});

// ---------- HTTP layer ----------
function call(method, path, { body, headers = {} } = {}) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200, headers: {},
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
      end(b) { resolve({ status: this.statusCode, headers: this.headers, body: b ? JSON.parse(b) : null }); },
    };
    router({ method, url: `/api/${path}`, headers, body, query: { ...Object.fromEntries(new URL(`http://x/api/${path}`).searchParams), __p: path.split('?')[0] } }, res);
  });
}

test('router: auth, cron secret, config', { skip }, async () => {
  assert.equal((await call('GET', 'accounts')).status, 401);
  assert.equal((await call('POST', 'login', { body: { password: 'nope' } })).status, 401);
  const ok = await call('POST', 'login', { body: { password: 'pw' } });
  assert.equal(ok.status, 200);
  const cookie = ok.headers['set-cookie'].split(';')[0];
  const cfg = await call('GET', 'config', { headers: { cookie } });
  assert.equal(cfg.status, 200);
  assert.deepEqual(cfg.body.platforms.map((p) => p.id), ['instagram', 'youtube', 'facebook', 'x'], 'TikTok is switched off for now');
  assert.ok(cfg.body.platforms.filter((p) => !['facebook', 'x'].includes(p.id)).every((p) => p.configured));
  assert.equal(cfg.body.platforms.find((p) => p.id === 'x').configured, false, 'X needs its keys first');
  const accs = await call('GET', 'accounts', { headers: { cookie } });
  assert.equal(accs.body.length, 3);
  assert.ok(!('access_token_enc' in accs.body[0]), 'tokens never leave the server');
  assert.equal((await call('POST', 'cron/tick', { headers: { 'x-cron-secret': 'wrong' } })).status, 401);
  assert.equal((await call('POST', 'cron/tick', { headers: { 'x-cron-secret': 'cron' } })).status, 200);
  assert.equal((await call('GET', 'connect/tiktok', { headers: { cookie } })).status, 400, 'TikTok is switched off for now');
  const conn = await call('GET', 'connect/youtube', { headers: { cookie } });
  assert.equal(conn.status, 302);
  assert.match(conn.headers.location, /^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?/);
  const bad = await call('GET', 'connect/youtube/callback?state=forged&code=1', { headers: { cookie } });
  assert.match(decodeURIComponent(bad.headers.location), /expired/);
});

test('MCP: Claude plans posts, user approves', { skip }, async () => {
  const rpc = (msg) => call('POST', 'mcp/mcpkey', { body: msg });
  assert.equal((await call('POST', 'mcp/wrong', { body: {} })).status, 404);
  const init = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } });
  assert.equal(init.body.result.serverInfo.name, 'postroom');
  const list = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.ok(list.body.result.tools.some((t) => t.name === 'create_plan'));
  const when = new Date(Date.now() + 2 * 864e5).toISOString();
  const res = await rpc({
    jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: { name: 'create_plan', arguments: { title: 'Next week', note: 'Two cross-posts', posts: [{ media_ids: ['00000000-0000-0000-0000-0000000000f1'], caption: 'Episode 5', scheduled_at: when, targets: [{ account: 'instagram:crimearchives' }, { account: 'tiktok:ttuser', options: { mode: 'inbox' } }] }] } },
  });
  assert.ok(!res.body.result.isError, res.body.result.content[0].text);
  const out = JSON.parse(res.body.result.content[0].text);
  assert.equal(out.posts, 2);
  const plans = await posts.listPlans();
  assert.equal(plans.length, 1);
  assert.ok(plans[0].posts.every((p) => p.status === 'draft'));
  const a = await posts.approvePlan(out.plan_id);
  assert.equal(a.scheduled, 2);
  const err = await rpc({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'check_posts', arguments: { media_ids: ['00000000-0000-0000-0000-0000000000f1'], targets: [{ account: 'nobody' }] } } });
  assert.equal(err.body.result.isError, true);
});

test('research: toolkit push, search, overview, MCP and YouTube lookup', { skip }, async () => {
  const td = (hook, views) => ({ teardown: { idea: { topic: 'Shelf view', format: 'Talking head' }, hook: { hook_type: hook, first_3s_spoken: 'Nobody looks at your logo.' }, replicate: { recipe_steps: ['Open wide', 'Claim', 'Prove'] } }, measure: { source: '/Users/x/a.mp4', cuts_per_10_seconds: 4.2 }, model: 'gemini' });
  const body = {
    project: { name: 'packaging', niche: 'Packaging design', searchTerms: ['packagingdesign'], competitors: [] },
    posts: [
      { postId: 'A1', author: '@studio', type: 'reel', fullCaption: 'Logo myth', viewsNum: 90000, likesNum: 5000, transcript: 'nobody looks at your logo', thumb_b64: Buffer.from('jpegbytes').toString('base64'), teardown: td('Contrarian', 90000) },
      { postId: 'A2', author: 'studio', type: 'reel', caption: 'Second', viewsNum: 10000, likesNum: 300, teardown: td('Question', 10000) },
      { postId: 'B1', author: 'other', type: 'image', caption: 'Carousel', likesNum: 800 },
    ],
  };
  assert.equal((await call('POST', 'research/ingest', { body, headers: { authorization: 'Bearer nope' } })).status, 401);
  const r1 = await call('POST', 'research/ingest', { body, headers: { authorization: 'Bearer rk' } });
  assert.equal(r1.status, 200, JSON.stringify(r1.body));
  assert.equal(r1.body.saved, 3);
  await call('POST', 'research/ingest', { body, headers: { authorization: 'Bearer rk' } }); // idempotent
  const research = await import('../api/_lib/research.js');
  const [{ n }] = await sql`select count(*)::int as n from postroom.research_posts`;
  assert.equal(n, 3);
  const [leak] = await sql`select count(*)::int as n from postroom.research_posts where measure ? 'source'`;
  assert.equal(leak.n, 0, 'local file paths are stripped');
  const o = await research.projectOverview(r1.body.project_id);
  assert.equal(o.stats.posts, 3);
  assert.equal(o.creators[0].author, 'studio');
  assert.equal(o.hooks[0].hook_type, 'Contrarian');
  const found = await research.searchPosts({ q: 'logo' });
  assert.equal(found[0].external_id, 'A1');
  assert.equal((await research.searchPosts({ hook_type: 'Question' }))[0].external_id, 'A2');
  const full = await research.getResearchPost(found[0].id);
  assert.match(research.inspirationBrief(full), /Contrarian/);

  const rpc = (msg) => call('POST', 'mcp/mcpkey', { body: msg });
  const s = await rpc({ jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'research_search', arguments: { author: '@studio', sort: 'views' } } });
  assert.equal(JSON.parse(s.body.result.content[0].text).length, 2);

  const yt = await rpc({ jsonrpc: '2.0', id: 10, method: 'tools/call', params: { name: 'research_youtube_channel', arguments: { channel: 'https://www.youtube.com/@someone' } } });
  assert.ok(!yt.body.result.isError, yt.body.result.content[0].text);
  const out = JSON.parse(yt.body.result.content[0].text);
  assert.equal(out.videos, 2);
  assert.equal(out.subscribers, 50000);
  const vids = await research.searchPosts({ project_id: out.project_id });
  assert.deepEqual(vids.map((v) => [v.external_id, v.type, v.views]), [['v1', 'short', 120000], ['v2', 'video', 30000]]);
});

test('settings stored in the database: save, apply, Vercel values win', { skip }, async () => {
  const login = await call('POST', 'login', { body: { password: 'pw' } });
  const cookie = login.headers['set-cookie'].split(';')[0];
  const saved = await call('POST', 'settings', { body: { TIKTOK_AUDITED: 'true', ANTHROPIC_API_KEY: 'sk-test' }, headers: { cookie } });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.settings.TIKTOK_AUDITED, 'postroom');
  const cfg = await call('GET', 'config', { headers: { cookie } });
  assert.equal(cfg.body.audited.tiktok, true);
  assert.equal(cfg.body.ai, true);
  assert.equal(cfg.body.settings.IG_APP_ID, 'vercel');
  assert.equal((await call('POST', 'settings', { body: { IG_APP_ID: 'x' }, headers: { cookie } })).status, 400, 'env vars win');
  assert.equal((await call('POST', 'settings', { body: { ENCRYPTION_KEY: 'x' }, headers: { cookie } })).status, 400, 'not editable');
  assert.equal((await call('POST', 'settings', { body: { TIKTOK_AUDITED: '' }, headers: { cookie } })).status, 200);
  await call('POST', 'settings', { body: { ANTHROPIC_API_KEY: '' }, headers: { cookie } });
  assert.equal((await call('GET', 'config', { headers: { cookie } })).body.audited.tiktok, false);
});

test('Instagram via Meta Unified login: one login connects several accounts and publishes', { skip }, async () => {
  const login = await call('POST', 'login', { body: { password: 'pw' } });
  const cookie = login.headers['set-cookie'].split(';')[0];
  assert.equal((await call('POST', 'settings', { body: { META_APP_ID: '999', META_APP_SECRET: 'sec', META_CONFIG_ID: 'cfg1' }, headers: { cookie } })).status, 200);
  const start = await call('GET', 'connect/instagram', { headers: { cookie } });
  const loc = new URL(start.headers.location);
  assert.equal(loc.host, 'www.facebook.com');
  assert.equal(loc.searchParams.get('config_id'), 'cfg1');
  const back = await call('GET', `connect/instagram/callback?code=abc&state=${loc.searchParams.get('state')}`, { headers: { cookie } });
  assert.match(decodeURIComponent(back.headers.location), /connected=instagram:brand\.one, @brand\.two/);
  const rows = await sql`select username, meta->>'login' as login, meta->>'client_business_id' as cb, token_expires_at from postroom.accounts where meta->>'login' = 'unified' order by username`;
  assert.deepEqual(rows.map((r) => [r.username, r.login, r.cb]), [['brand.one', 'unified', 'cb1'], ['brand.two', 'unified', 'cb1']]);
  assert.equal(rows[0].token_expires_at, null, 'unified tokens do not expire');

  const r = await posts.createPosts({ mode: 'now', media_ids: ['00000000-0000-0000-0000-0000000000f1'], caption: 'via unified', targets: [{ account: 'instagram:brand.one' }] });
  await drain();
  const [p] = await sql`select status, permalink, error from postroom.posts where id = ${r.posts[0].id}`;
  assert.equal(p.status, 'published', p.error);
  assert.equal(p.permalink, 'https://www.instagram.com/reel/unified/');
  assert.ok(state.fbPublish, 'published through graph.facebook.com');
  await call('POST', 'settings', { body: { META_APP_ID: '', META_APP_SECRET: '', META_CONFIG_ID: '' }, headers: { cookie } });
});

test('Instagram inbox: webhooks, auto-replies, comment-to-DM, 24h window, drafts', { skip }, async () => {
  const crypto = await import('node:crypto');
  await core.saveSettings({ META_APP_SECRET: 'appsecret', META_WEBHOOK_VERIFY_TOKEN: 'vt123' });
  const inbox = await import('../api/_lib/inbox.js');
  const [acct] = await sql`select * from postroom.accounts where username = 'brand.one'`;
  assert.ok(acct, 'unified account from the previous test');

  // verification handshake
  const bad = await call('GET', 'webhooks/meta?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=42');
  assert.equal(bad.status, 403);
  const ok = await new Promise((resolve) => {
    const res = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(b) { resolve({ status: this.statusCode, body: b }); } };
    router({ method: 'GET', url: '/api/webhooks/meta', headers: {}, query: { __p: 'webhooks/meta', 'hub.mode': 'subscribe', 'hub.verify_token': 'vt123', 'hub.challenge': '42' } }, res);
  });
  assert.deepEqual([ok.status, ok.body], [200, '42']);

  // automations
  await inbox.createRule({ kind: 'welcome', reply_text: 'Hi {username}, thanks for writing!' });
  await inbox.createRule({ kind: 'dm_keyword', keywords: 'price, cost', reply_text: 'Our price list: example' });
  await inbox.createRule({ kind: 'comment_keyword', keywords: ['LINK'], reply_text: 'Here is your link {username}', public_reply_text: 'Check your DMs!' });
  await assert.rejects(inbox.createRule({ kind: 'dm_keyword', keywords: '', reply_text: 'x' }), /keyword/);
  assert.equal(inbox.ruleMatches({ match: 'contains', keywords: ['link'] }, 'Send me the LINK please'), true);
  assert.equal(inbox.ruleMatches({ match: 'contains', keywords: ['link'] }, 'linkedin?'), false, 'whole words only');

  const post = async (payload, sig = true) => {
    const raw = JSON.stringify(payload);
    const h = sig ? `sha256=${crypto.createHmac('sha256', 'appsecret').update(raw).digest('hex')}` : 'sha256=bad';
    return call('POST', 'webhooks/meta', { body: raw, headers: { 'x-hub-signature-256': h } });
  };
  const now = Date.now();
  const dm = (mid, text) => ({ object: 'instagram', entry: [{ id: acct.external_id, time: Date.now(), messaging: [{ sender: { id: 'igsid-1' }, recipient: { id: acct.external_id }, timestamp: Date.now(), message: { mid, text } }] }] });

  assert.equal((await post(dm('m1', 'hello'), false)).status, 401, 'bad signature rejected');
  state.sent = [];
  assert.equal((await post(dm('m1', 'hello'))).status, 200);
  await post(dm('m1', 'hello')); // duplicate delivery is ignored
  assert.equal(state.sent.length, 1, 'welcome sent once');
  assert.match(state.sent[0].text, /Hi @fan\.one/);
  await post(dm('m2', 'what is the PRICE?'));
  assert.equal(state.sent.length, 2);
  assert.equal(state.sent[1].text, 'Our price list: example');

  // comment → private DM + public reply
  const comment = { object: 'instagram', entry: [{ id: acct.external_id, time: now, changes: [{ field: 'comments', value: { id: 'c123', text: 'LINK please', from: { id: 'igsid-9', username: 'commenter' }, media: { id: 'media1' } } }] }] };
  await post(comment);
  await post(comment);
  const last = state.sent.at(-1);
  assert.deepEqual(last.recipient, { comment_id: 'c123' });
  assert.equal(last.text, 'Here is your link @commenter');
  assert.equal(state.publicReplies, 1);
  const [c] = await sql`select dm_sent, public_replied from postroom.ig_comments where comment_id = 'c123'`;
  assert.deepEqual([c.dm_sent, c.public_replied], [true, true]);

  // threads via HTTP
  const login = await call('POST', 'login', { body: { password: 'pw' } });
  const cookie = login.headers['set-cookie'].split(';')[0];
  const threads = (await call('GET', 'inbox/threads', { headers: { cookie } })).body;
  const t = threads.find((x) => x.username === 'fan.one');
  assert.ok(t && t.can_reply);
  const full = (await call('GET', `inbox/threads/${t.id}`, { headers: { cookie } })).body;
  assert.deepEqual(full.messages.map((m) => m.direction), ['in', 'out', 'in', 'out']);
  const r = await call('POST', `inbox/threads/${t.id}/reply`, { body: { text: 'Anything else?' }, headers: { cookie } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(state.sent.at(-1).text, 'Anything else?');

  // 24h window
  await sql`update postroom.dm_threads set last_inbound_at = now() - interval '25 hours' where id = ${t.id}`;
  const late = await call('POST', `inbox/threads/${t.id}/reply`, { body: { text: 'late' }, headers: { cookie } });
  assert.equal(late.status, 409);

  // Claude drafts through MCP are saved, never sent
  const before = state.sent.length;
  const d = await call('POST', 'mcp/mcpkey', { body: { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'draft_dm_reply', arguments: { id: t.id, text: 'Happy to help!' } } } });
  assert.ok(!d.body.result.isError, d.body.result.content[0].text);
  assert.equal(state.sent.length, before);
  const [dt] = await sql`select draft_text, draft_by from postroom.dm_threads where id = ${t.id}`;
  assert.deepEqual([dt.draft_text, dt.draft_by], ['Happy to help!', 'claude']);
  const auto = await call('POST', 'mcp/mcpkey', { body: { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'create_automation', arguments: { kind: 'dm_keyword', keywords: ['hours'], reply_text: 'We are open 9–5' } } } });
  assert.equal(JSON.parse(auto.body.result.content[0].text).enabled, false, 'Claude-created automations start OFF');

  // subscribing accounts to webhooks
  const sub = await call('POST', 'inbox/subscribe', { headers: { cookie } });
  assert.ok(sub.body.some((x) => x.ok));
});

test('Instagram inbox polling: works without webhooks, never auto-replies to history', { skip }, async () => {
  const inbox = await import('../api/_lib/inbox.js');
  const [acct] = await sql`select * from postroom.accounts where username = 'brand.one'`;
  const metaTs = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, '+0000');
  const old = metaTs(Date.now() - 3600e3);
  const me = { id: acct.external_id, username: 'brand.one' };
  state.convs = [{ participants: { data: [me, { id: 'igsid-p', username: 'poller' }] }, updated_time: old,
    messages: { data: [{ id: 'pm1', message: 'price?', from: { id: 'igsid-p' }, created_time: old }] } }];
  state.comments = [{ id: 'pc1', text: 'LINK', timestamp: old, username: 'old.c', from: { id: 'u1', username: 'old.c' } }];
  state.sent = [];
  state.publicReplies = 0;

  await inbox.pollInbox();
  assert.equal(state.sent.length, 0, 'first pass only records history');
  const [h] = await sql`select count(*)::int as n from postroom.dm_messages where mid = 'pm1'`;
  assert.equal(h.n, 1);

  await sql`update postroom.accounts set meta = meta || ${sql.json({ inbox_poll_since: new Date(Date.now() - 20000).toISOString() })} where id = ${acct.id}`;
  const fresh = metaTs(Date.now() - 5000);
  state.convs[0].updated_time = fresh;
  state.convs[0].messages.data.unshift({ id: 'pm2', message: 'price please', from: { id: 'igsid-p' }, created_time: fresh });
  state.comments.unshift({ id: 'pc2', text: 'send LINK', timestamp: fresh, username: 'new.c', from: { id: 'u2', username: 'new.c' } });
  await inbox.pollInbox();
  assert.deepEqual(state.sent.map((x) => x.text), ['Our price list: example', 'Here is your link @new.c'], 'keyword reply, no welcome (not first DM), comment DM');
  assert.deepEqual(state.sent[1].recipient, { comment_id: 'pc2' });
  assert.equal(state.publicReplies, 1);
  const [t] = await sql`select unread, last_text from postroom.dm_threads where igsid = 'igsid-p'`;
  assert.deepEqual([t.unread, t.last_text], [1, 'Our price list: example']);

  await inbox.pollInbox();
  assert.equal(state.sent.length, 2, 'nothing is sent twice');
  const st = await inbox.inboxStatus();
  assert.ok(st.accounts.find((a) => a.username === 'brand.one').checked_at);
});

test('post styles: Instagram carousel extras + first comment, YouTube video with its own media, playlist and comment', { skip }, async () => {
  const img = (n) => ({ id: `00000000-0000-0000-0000-0000000000${n}`, url: `https://media.test/${n}.jpg`, pathname: `${n}.jpg`, kind: 'image', content_type: 'image/jpeg', size_bytes: 1000, width: 1080, height: 1350, duration_s: null, filename: `${n}.jpg` });
  await sql`insert into postroom.media ${sql([img('e2'), img('e3'),
    { id: '00000000-0000-0000-0000-0000000000e4', url: 'https://media.test/s.mp4', pathname: 's.mp4', kind: 'video', content_type: 'video/mp4', size_bytes: VIDEO_SIZE, width: 1080, height: 1920, duration_s: 6, filename: 's.mp4' },
  ], 'id', 'url', 'pathname', 'kind', 'content_type', 'size_bytes', 'width', 'height', 'duration_s', 'filename')}`;
  await sql`update postroom.accounts set scopes = 'youtube.upload youtube.readonly youtube.force-ssl' where platform = 'youtube'`;
  const images = ['00000000-0000-0000-0000-0000000000e2', '00000000-0000-0000-0000-0000000000e3'];
  state.jpeg = await (await import('sharp')).default({ create: { width: 1920, height: 1200, channels: 3, background: '#556' } }).jpeg().toBuffer();
  const yt = { account: 'youtube:crimearchivesyt', cover_media_id: '00000000-0000-0000-0000-0000000000e3', options: { privacy: 'public', made_for_kids: false, playlist_id: 'PL1', first_comment: 'Thanks for watching', category_id: '27' } };

  const noVideo = await posts.checkTargets({ media_ids: images, caption: 'x', targets: [yt] });
  assert.match(noVideo.targets[0].errors.join(' '), /only accepts videos/);
  const badIg = await posts.checkTargets({ media_ids: images, caption: 'x', targets: [{ account: 'instagram:brand.one', options: { collaborators: 'a b c d', trial: 'manual' } }] });
  assert.match(badIg.targets[0].errors.join(' '), /3 collaborators/);
  assert.match(badIg.targets[0].errors.join(' '), /trial reels/);

  state.igCreates = [];
  state.igComments = [];
  state.ytReceived = 0;
  const r = await posts.createPosts({
    mode: 'now', media_ids: images, caption: 'Case file #12\n\n#truecrime',
    targets: [
      { account: 'instagram:brand.one', options: { collaborators: '@partner, other', user_tags: '@detective', alt_texts: { [images[0]]: 'A case file on a desk' }, ai_generated: true, first_comment: 'Full story in bio' } },
      { ...yt, media_ids: ['00000000-0000-0000-0000-0000000000e4'] },
    ],
  });
  assert.deepEqual(r.posts.map((p) => p.kind).sort(), ['carousel', 'short']);
  await drain();
  const rows = await sql`select platform, status, error, note, media_ids from postroom.posts where group_id = ${r.group_id}`;
  for (const row of rows) assert.equal(row.status, 'published', `${row.platform}: ${row.error}`);
  const ytRow = rows.find((x) => x.platform === 'youtube');
  assert.deepEqual(ytRow.media_ids, ['00000000-0000-0000-0000-0000000000e4'], 'YouTube used its own video');
  assert.equal(ytRow.note, null, ytRow.note);
  assert.deepEqual(state.ytThumb && [state.ytThumb.videoId, state.ytThumb.width, state.ytThumb.height], ['ytvid1', 1280, 720], 'thumbnail cropped to 1280×720');
  const [igRow] = await sql`select cover_media_id from postroom.posts where group_id = ${r.group_id} and platform = 'instagram'`;
  assert.equal(igRow.cover_media_id, null, 'the YouTube thumbnail is not used as the Instagram cover');

  const [first, second, parent] = state.igCreates;
  assert.equal(first.alt_text, 'A case file on a desk');
  assert.deepEqual(JSON.parse(first.user_tags), [{ username: 'detective', x: 0.5, y: 0.5 }]);
  assert.equal(second.alt_text, undefined);
  assert.equal(parent.media_type, 'CAROUSEL');
  assert.deepEqual(JSON.parse(parent.collaborators), ['partner', 'other']);
  assert.equal(parent.is_ai_generated, 'true');
  assert.deepEqual(state.igComments, ['Full story in bio']);

  assert.equal(state.ytMeta.snippet.categoryId, '27');
  assert.deepEqual([state.ytPlaylist.playlistId, state.ytPlaylist.resourceId.videoId], ['PL1', 'ytvid1']);
  assert.equal(state.ytComment.topLevelComment.snippet.textOriginal, 'Thanks for watching');
});

test('alerts: published/failed notifications are stored and pushed with a valid VAPID signature', { skip }, async () => {
  const crypto = await import('node:crypto');
  const notify = await import('../api/_lib/notify.js');
  await notify.subscribe({ endpoint: 'https://push.test/dev1', keys: { p256dh: 'x', auth: 'y' }, device: 'Samsung Fold' });
  await notify.subscribe({ endpoint: 'https://push.test/gone', keys: {}, device: 'old phone' });
  state.pushes = [];
  const r = await posts.createPosts({ mode: 'now', media_ids: ['00000000-0000-0000-0000-0000000000f1'], caption: 'Alert me\nmore', targets: [{ account: 'instagram:brand.one' }] });
  await drain();
  const { items, unread } = await notify.listNotifications({ limit: 5 });
  const n = items.find((x) => x.post_id === r.posts[0].id);
  assert.ok(n, 'notification stored');
  assert.equal(n.kind, 'published');
  assert.match(n.title, /Live on @brand\.one/);
  assert.equal(n.url, 'https://www.instagram.com/reel/unified/');
  assert.ok(unread >= 1);
  assert.equal(state.pushes.length, 2, 'pushed to both devices');
  const [, t, k] = /vapid t=([^,]+), k=(.+)/.exec(state.pushes[0].auth);
  const [h, c, sig] = t.split('.');
  assert.equal(JSON.parse(Buffer.from(c, 'base64url')).aud, 'https://push.test');
  const pub = Buffer.from(k, 'base64url');
  const key = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: pub.subarray(1, 33).toString('base64url'), y: pub.subarray(33).toString('base64url') }, format: 'jwk' });
  assert.ok(crypto.verify('sha256', Buffer.from(`${h}.${c}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')), 'VAPID JWT verifies');
  const subs = await sql`select device from postroom.push_subscriptions`;
  assert.deepEqual(subs.map((x) => x.device), ['Samsung Fold'], 'expired subscription removed');
  await notify.markRead();
  assert.equal((await notify.listNotifications()).unread, 0);
});

test('brand kits and posting slots: next_slot fills free slots in order; Claude gets the kit', { skip }, async () => {
  const brand = await import('../api/_lib/brand.js');
  const [acct] = await sql`select * from postroom.accounts where username = 'brand.two'`;
  await assert.rejects(brand.updateBrand(acct.id, { slots: [{ time: '25:00' }] }), /isn't a time/);
  const saved = await brand.updateBrand(acct.id, {
    brand: { tone: 'Calm and factual', signoff: '— Brand Two', hashtag_sets: [{ name: 'Core', tags: 'truecrime, #coldcase' }] },
    slots: [{ time: '19:00' }, { time: '09:00', days: [1, 3, 5] }],
  });
  assert.deepEqual(saved.brand.hashtag_sets[0].tags, ['#truecrime', '#coldcase']);
  assert.equal(saved.slots[0].time, '09:00', 'sorted by time');
  const tz = process.env.APP_TIMEZONE || 'Asia/Kolkata';
  const wall = (d) => new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
  const a1 = await posts.createPosts({ mode: 'schedule', scheduled_at: 'next_slot', media_ids: ['00000000-0000-0000-0000-0000000000f1'], caption: 'one', targets: [{ account: 'instagram:brand.two' }] });
  const a2 = await posts.createPosts({ mode: 'schedule', scheduled_at: 'next_slot', media_ids: ['00000000-0000-0000-0000-0000000000f1'], caption: 'two', targets: [{ account: 'instagram:brand.two' }] });
  const t1 = new Date(a1.posts[0].scheduled_at);
  const t2 = new Date(a2.posts[0].scheduled_at);
  assert.ok(t2 > t1, 'second post takes a later slot');
  assert.ok(['09:00', '19:00'].includes(wall(t1)) && ['09:00', '19:00'].includes(wall(t2)), `${wall(t1)} ${wall(t2)}`);
  const noSlots = await posts.checkTargets({ media_ids: ['00000000-0000-0000-0000-0000000000f1'], scheduled_at: 'next_slot', targets: [{ account: 'instagram:brand.one' }] });
  assert.match(noSlots.targets[0].errors[0], /no posting slots/);
  const listed = (await accounts.listAccounts()).find((x) => x.id === acct.id);
  assert.equal(listed.brand.tone, 'Calm and factual');
  assert.match(brand.brandSummary(listed), /Sign-off: — Brand Two/);
  await sql`update postroom.posts set status = 'cancelled' where id = any(${[a1.posts[0].id, a2.posts[0].id]})`;
});

test('media cleanup: files are deleted 7 days after their posts are done, never while still needed', { skip }, async () => {
  const img = (n) => ({ id: `00000000-0000-0000-0000-0000000000${n}`, url: `https://media.test/${n}.jpg`, pathname: `${n}.jpg`, kind: 'image', content_type: 'image/jpeg', size_bytes: 1000, width: 1080, height: 1350, filename: `${n}.jpg` });
  await sql`insert into postroom.media ${sql([img('c1'), img('c2'), img('c3')], 'id', 'url', 'pathname', 'kind', 'content_type', 'size_bytes', 'width', 'height', 'filename')}`;
  const [acct] = await sql`select id from postroom.accounts where username = 'brand.one'`;
  const mk = (media, status, publishedDaysAgo) => sql`insert into postroom.posts (account_id, platform, kind, caption, media_ids, scheduled_at, status, published_at)
    values (${acct.id}, 'instagram', 'image', 'x', ${media}, now() - interval '10 days', ${status}, ${publishedDaysAgo == null ? null : new Date(Date.now() - publishedDaysAgo * 864e5)})`;
  await mk(['00000000-0000-0000-0000-0000000000c1'], 'published', 9); // old → delete
  await mk(['00000000-0000-0000-0000-0000000000c2'], 'published', 2); // recent → keep
  await mk(['00000000-0000-0000-0000-0000000000c3'], 'published', 9);
  await mk(['00000000-0000-0000-0000-0000000000c3'], 'scheduled', null); // still needed → keep
  const r = await publisher.cleanupMedia();
  assert.equal(r.deleted, 1);
  const rows = await sql`select id, deleted_at is not null as gone from postroom.media where id::text like '%0000000000c%' order by id`;
  assert.deepEqual(rows.map((x) => x.gone), [true, false, false]);
});

test('research: study any public Instagram account through Business Discovery', { skip }, async () => {
  const research = await import('../api/_lib/research.js');
  const r = await research.lookupInstagram({ username: '@rival.crime' });
  assert.equal(r.posts_read, 2);
  assert.deepEqual(r.top_hashtags[0], { tag: '#truecrime', posts: 2, avg_engagement: 550 });
  const read = () => sql`select type, views::int as views, likes::int as likes from postroom.research_posts where author = 'rival.crime' order by external_id`;
  assert.deepEqual((await read()).map((x) => ({ ...x })), [{ type: 'reel', views: 20000, likes: 900 }, { type: 'carousel', views: null, likes: 100 }]);
  // Instagram refusing view_count must not lose the rest, nor the views already saved
  state.noViews = true;
  try {
    assert.equal((await research.lookupInstagram({ username: 'rival.crime' })).posts_read, 2);
    assert.deepEqual((await read()).map((x) => x.views), [20000, null]);
  } finally { delete state.noViews; }
  await assert.rejects(research.lookupInstagram({ username: 'bad name!' }), /username/);
});

test('competitor watch: add by link, feed with standouts, scheduled re-check, follower change, remove', { skip }, async () => {
  const cw = await import('../api/_lib/competitors.js');
  const ts = (h) => new Date(Date.now() - h * 3600e3).toISOString().replace(/\.\d+Z$/, '+0000');
  const usual = Array.from({ length: 7 }, (_, i) => ({ id: `wu${i}`, caption: `Normal ${i}`, media_type: 'IMAGE', like_count: 95 + i, comments_count: 5, timestamp: ts(48 + i * 48), permalink: `https://www.instagram.com/p/wu${i}/` }));
  state.bd = { username: 'rival.watch', name: 'Rival', followers_count: 1000, profile_picture_url: 'https://cdn.test/p.jpg', media: { data: [
    { id: 'w1', caption: '\nBig one\nmore text', media_product_type: 'REELS', like_count: 900, comments_count: 100, timestamp: ts(5), permalink: 'https://www.instagram.com/reel/w1/', thumbnail_url: 'https://cdn.test/w1.jpg' },
    ...usual,
  ] } };
  try {
    const c = await cw.addCompetitor({ brand: 'Watch Brand', platform: 'youtube', handle: 'https://www.instagram.com/Rival.Watch/' });
    assert.equal(c.platform, 'instagram', 'a profile link decides the platform');
    assert.equal(c.handle, 'rival.watch');
    assert.equal(Number(c.followers), 1000);
    const f = await cw.competitorFeed({ brand: 'Watch Brand', days: 7 });
    assert.equal(f.summary.accounts, 1);
    assert.equal(f.posts[0].first_line, 'Big one');
    assert.equal(f.posts[0].type, 'reel');
    assert.equal(f.posts[0].thumb_url, 'https://cdn.test/w1.jpg', 'the platform\'s own picture link, nothing downloaded');
    assert.equal(f.posts[0].standout, true);
    assert.equal(f.posts[0].vs_usual, 9.7); // 1000 vs the median of its 8 posts (103)
    assert.ok(f.posts.slice(1).every((p) => !p.standout));
    assert.equal(f.competitors[0].usual_engagement, 103);
    assert.equal((await cw.competitorFeed({ brand: 'Watch Brand', standoutsOnly: true })).posts.length, 1);
    assert.deepEqual(await cw.watchTick({}), [], 'checked a moment ago: not due');
    await sql`update postroom.competitors set last_checked_at = now() - interval '3 hours' where handle = 'rival.watch'`;
    state.bd.followers_count = 1100;
    await sql`insert into postroom.competitor_followers (platform, handle, day, followers) values ('instagram', 'rival.watch', current_date - 8, 900)`;
    assert.deepEqual(await cw.watchTick({}), ['instagram:rival.watch']);
    const f2 = await cw.competitorFeed({ brand: 'Watch Brand' });
    assert.equal(f2.competitors[0].followers, 1100);
    assert.equal(f2.competitors[0].followers_change_7d, 200);
    // the same account for a second brand: one row each, one read
    await cw.addCompetitor({ brand: 'Other Brand', platform: 'instagram', handle: '@rival.watch' });
    assert.equal((await cw.competitorFeed({})).competitors.length, 2);
    // an account Instagram won't share is refused and not kept
    state.bdMissing = true;
    await assert.rejects(cw.addCompetitor({ brand: 'Watch Brand', platform: 'instagram', handle: '@private.one' }), /Business and Creator/);
    state.bdMissing = false;
    assert.equal((await sql`select count(*)::int as n from postroom.competitors where handle = 'private.one'`)[0].n, 0);
    const sug = await cw.suggestions({ brand: 'Watch Brand' });
    assert.ok(!sug.some((s) => s.handle === 'rival.watch'), 'already watched accounts are not suggested');
    assert.equal((await cw.removeCompetitor({ brand: 'Watch Brand', platform: 'instagram', handle: '@rival.watch' })).removed, 1);
    assert.equal((await cw.competitorFeed({ brand: 'Watch Brand' })).competitors.length, 0);
    assert.throws(() => cw.parseHandle('instagram', 'bad name!'), /username/);
    assert.deepEqual(cw.parseHandle('instagram', 'https://youtube.com/@WarIndex/shorts'), { platform: 'youtube', handle: 'warindex' });
  } finally {
    delete state.bd; delete state.bdMissing;
    await sql`delete from postroom.competitors where handle in ('rival.watch', 'private.one')`;
  }
});

test('competitors: every post is kept with its numbers over time; patterns next to our own; a weekly note from Claude', { skip }, async () => {
  const cw = await import('../api/_lib/competitors.js');
  const at = (d, h) => { const t = new Date(Date.now() - d * 86400e3); t.setUTCHours(h, 0, 0, 0); return t.toISOString().replace(/\.\d+Z$/, '+0000'); };
  const reel = (i, views, h, extra = {}) => ({ id: `kr${i}`, caption: `Reel ${i} kya hai? 😳\nline #a #b`, media_product_type: 'REELS', like_count: Math.round(views / 50), comments_count: 3, view_count: views, reposts_count: i, timestamp: at(i + 2, h), permalink: `https://www.instagram.com/reel/kr${i}/`, ...extra });
  // 1:30 UTC = 7 am in India, 14 UTC = 7:30 pm
  state.bd = { username: 'keep.watch', name: 'Keep', followers_count: 500, media: { data: [reel(0, 2000000, 1), reel(1, 1000, 14), reel(2, 3000, 14), reel(3, 5000, 14), reel(4, 40000, 1), reel(5, 60000, 1)] } };
  const [a] = await sql`insert into postroom.accounts (platform, external_id, username, access_token_enc, status, brand)
    values ('instagram', 'KEEP1', 'ourkeep', ${core.encrypt('t')}, 'disconnected', ${sql.json({ name: 'Keep Brand' })}) returning id`;
  await sql`insert into postroom.posts ${sql(Array.from({ length: 5 }, (_, i) => ({ account_id: a.id, platform: 'instagram', kind: 'reel', caption: 'Ours', status: 'published', scheduled_at: new Date(), published_at: new Date(Date.now() - (i + 3) * 86400e3), metrics: sql.json({ views: 100 * (i + 1), likes: 2, comments: 0 }) })))}`;
  try {
    const c = await cw.addCompetitor({ brand: 'Keep Brand', platform: 'instagram', handle: '@keep.watch' });
    const stats = () => sql`select p.external_id, s.views::int as views, s.reposts::int as reposts from postroom.competitor_post_stats s join postroom.research_posts p on p.id = s.post_id where p.author = 'keep.watch' order by p.external_id, s.at`;
    assert.equal((await stats()).length, 6, 'the first numbers of every post');
    assert.equal((await stats())[5].reposts, 5);
    await cw.checkAccount('instagram', 'keep.watch');
    assert.equal((await stats()).length, 6, 'nothing changed: nothing saved again');
    await sql`update postroom.competitor_post_stats set at = now() - interval '25 hours'`;
    state.bd.media.data[1].view_count = 9000;
    await cw.checkAccount('instagram', 'keep.watch');
    assert.deepEqual((await stats()).filter((x) => x.external_id === 'kr1').map((x) => x.views), [1000, 9000]);
    const f = await cw.competitorFeed({ brand: 'Keep Brand', days: 3650, sort: 'growth', limit: 2 });
    assert.deepEqual([f.total, f.posts.length, f.posts[0].views_day, f.posts[0].reposts], [6, 2, 8000, 1]);
    assert.equal(f.competitors[0].usual_is, 'views');
    assert.equal(f.competitors[0].per_week, 1.5, 'over a long period: the pace of the last four weeks');
    assert.equal((await cw.competitorFeed({ brand: 'Keep Brand', days: 3650, sort: 'views', handle: '@Keep.Watch' })).posts[0].views, 2000000);
    assert.equal((await cw.postHistory(f.posts[0].id)).points.length, 2);
    await assert.rejects(cw.postHistory('00000000-0000-0000-0000-000000000000'), /not found/);

    const p = await cw.competitorPatterns({ brand: 'Keep Brand' });
    const page = p.pages[0];
    assert.equal(page.usual, f.competitors[0].usual_engagement, 'the same usual on every screen');
    assert.deepEqual([page.posts, page.best, page.over_1m, page.measured_by], [6, 2000000, 1, 'views']);
    assert.deepEqual(page.times.map((t) => [t.part, t.posts, t.usual]), [['Early morning', 3, 60000], ['Evening', 3, 5000]]);
    assert.deepEqual([page.captions.usual_hashtags, page.captions.question_pct, page.captions.emoji_pct], [2, 100, 100]);
    assert.equal(page.top[0].views, 2000000);
    assert.deepEqual([p.ours[0].platform, p.ours[0].posts, p.ours[0].usual], ['instagram', 5, 300]);

    let asked;
    const ask = async (content) => { asked = content[0].text; return { model: 'test', out: { lesson: 'L', try_next: [] } }; };
    assert.deepEqual(await cw.learnTick({ ask }), { learned: 1, handle: 'keep.watch' });
    assert.match(asked, /2000000 views/);
    assert.match(asked, /Our own habits/);
    assert.equal((await cw.competitorPatterns({ brand: 'Keep Brand' })).pages[0].learnings.lesson, 'L');
    assert.equal((await cw.learnTick({ ask })).learned, 0, 'once a week');
    await sql`update postroom.competitors set learned_at = now() - interval '8 days' where id = ${c.id}`;
    assert.equal((await cw.learnTick({ ask: async () => { throw new Error('busy'); } })).error, 'busy');
    assert.equal((await cw.learnTick({ ask })).learned, 0, 'a failed note waits a day');
    assert.equal((await cw.competitorPatterns({ brand: 'Keep Brand' })).pages[0].learnings.lesson, 'L', 'the old note stays');
  } finally {
    delete state.bd;
    await sql`delete from postroom.competitors where handle = 'keep.watch'`;
    await sql`delete from postroom.research_projects where name = '@keep.watch'`;
    await sql`delete from postroom.kv where key like 'competitor-learn:%'`;
    await sql`delete from postroom.posts where account_id = ${a.id}`;
    await sql`delete from postroom.accounts where id = ${a.id}`;
  }
});

test('reminders: one heads-up ~1 day before and one 10 minutes before, per cross-post group', { skip }, async () => {
  const notify = await import('../api/_lib/notify.js');
  const media = ['00000000-0000-0000-0000-0000000000f1'];
  const r = await posts.createPosts({
    mode: 'schedule', scheduled_at: new Date(Date.now() + 5 * 3600e3).toISOString(), media_ids: media, caption: 'Reminder me\nmore',
    targets: [{ account: 'instagram:brand.one' }, { account: 'youtube:crimearchivesyt', options: { privacy: 'public', made_for_kids: false } }],
  });
  const ids = r.posts.map((p) => p.id);
  // pretend it was scheduled two days ago
  await sql`update postroom.posts set created_at = now() - interval '2 days' where id = any(${ids})`;
  const count = async (kind) => (await sql`select count(*)::int as n from postroom.notifications where kind = ${kind} and post_id = any(${ids})`)[0].n;
  await publisher.sendReminders();
  assert.equal(await count('upcoming'), 1, 'one day-before reminder for the whole group');
  await publisher.sendReminders();
  assert.equal(await count('upcoming'), 1, 'not repeated');
  await sql`update postroom.posts set scheduled_at = now() + interval '9 minutes' where id = any(${ids})`;
  await publisher.sendReminders();
  assert.equal(await count('soon'), 1, '10-minute reminder');
  const [n] = (await notify.listNotifications({ limit: 1 })).items;
  // not approved yet: the 10-minute reminder says it needs the user's OK instead of promising a post
  assert.match(n.title, /^Needs your OK in \d+ min: Reminder me/);
  assert.match(n.body, /won't post until you open it and tap Approve/);
  assert.match(n.body, /IG @brand\.one \+ YT @crimearchivesyt|YT @crimearchivesyt \+ IG @brand\.one/);
  // approved: it really is posting
  await sql`update postroom.posts set approved_at = now(), reminded_soon_at = null where id = any(${ids})`;
  await publisher.sendReminders();
  assert.match((await notify.listNotifications({ limit: 1 })).items[0].title, /^Posting in \d+ min: Reminder me/);
  // a post scheduled just now for in 3 hours gets no day-before ping
  const fresh = await posts.createPosts({ mode: 'schedule', scheduled_at: new Date(Date.now() + 3 * 3600e3).toISOString(), media_ids: media, caption: 'fresh', targets: [{ account: 'instagram:brand.one' }] });
  await publisher.sendReminders();
  assert.equal((await sql`select count(*)::int as n from postroom.notifications where post_id = ${fresh.posts[0].id}`)[0].n, 0);
  await sql`update postroom.posts set status = 'cancelled' where id = any(${[...ids, fresh.posts[0].id]})`;
});

test('drafts: schedule a cross-post draft in one step (both platforms), at its own time or a new one', { skip }, async () => {
  const media = ['00000000-0000-0000-0000-0000000000f1'];
  const later = new Date(Date.now() + 48 * 3600e3).toISOString();
  const r = await posts.createPosts({ mode: 'draft', scheduled_at: later, media_ids: media, caption: 'draft me',
    targets: [{ account: 'instagram:brand.one' }, { account: 'youtube:crimearchivesyt', options: { privacy: 'public', made_for_kids: false } }] });
  const out = await posts.schedulePost(r.posts[0].id);
  assert.equal(out.scheduled.length, 2, 'both platforms');
  const rows = await sql`select status, scheduled_at from postroom.posts where group_id = ${r.group_id}`;
  assert.deepEqual(rows.map((x) => x.status), ['scheduled', 'scheduled']);
  assert.ok(Math.abs(new Date(rows[0].scheduled_at) - new Date(later)) < 1000, 'kept the draft time');
  await assert.rejects(posts.schedulePost(r.posts[0].id), /not a draft/);
  const d2 = await posts.createPosts({ mode: 'draft', media_ids: media, caption: 'old time', targets: [{ account: 'instagram:brand.one' }] });
  await assert.rejects(posts.schedulePost(d2.posts[0].id), /time has passed/);
  const s2 = await posts.schedulePost(d2.posts[0].id, { scheduled_at: later });
  assert.equal(s2.scheduled[0].status, 'scheduled');
  await sql`update postroom.posts set status = 'cancelled' where group_id = ${r.group_id} or id = ${d2.posts[0].id}`;
});

test('planner: references, mood boards, series, ideas and the idea → post → posted link', { skip }, async () => {
  const planner = await import('../api/_lib/planner.js');
  const login = await call('POST', 'login', { body: { password: 'pw' } });
  const cookie = login.headers['set-cookie'].split(';')[0];
  const h = { headers: { cookie } };

  // references: link with preview, colour, note; Claude suggestion kept/discarded
  const yt = (await call('POST', 'planner/refs', { ...h, body: { url: 'https://www.youtube.com/watch?v=abc', brand: 'The Crime Archives', tags: 'Hook, #pacing' } })).body;
  assert.equal(yt.platform, 'youtube');
  assert.equal(yt.title, 'How A Lock Works');
  assert.deepEqual(yt.tags, ['hook', 'pacing']);
  const web = await planner.createRef({ url: 'https://example.test/page' });
  assert.equal(web.title, 'A great frame');
  await assert.rejects(planner.createRef({ kind: 'color', color: 'nope' }), /colour/);
  const col = await planner.createRef({ kind: 'color', color: '1a2b3c', brand: 'The Crime Archives' });
  assert.equal(col.color, '#1a2b3c');
  const sug = await planner.createRef({ kind: 'note', note: 'Open on the victim POV', status: 'suggested' }, { source: 'claude' });
  assert.equal((await planner.listRefs({ status: 'suggested' })).length, 1);
  await planner.updateRef(sug.id, { status: 'kept' });
  assert.equal((await planner.listRefs({ status: 'suggested' })).length, 0);
  assert.ok((await planner.listRefs({ tag: 'hook' })).some((r) => r.id === yt.id));
  assert.ok((await planner.refTags()).some((t) => t.tag === 'pacing'));

  // series + ideas
  const s = (await call('POST', 'planner/series', { ...h, body: { brand: 'The Crime Archives', name: 'What Would You Do', cadence: 'Daily' } })).body;
  const ep1 = await planner.createIdea({ title: 'Trunk of a car', series_id: s.id, choice_a: 'Kick the light', choice_b: 'Wait' }, { by: 'claude' });
  const ep2 = await planner.createIdea({ title: 'Locked basement', series_id: s.id });
  assert.deepEqual([ep1.episode, ep2.episode, ep1.brand], [1, 2, 'The Crime Archives'], 'episodes number themselves and inherit the brand');
  await assert.rejects(planner.updateIdea(ep1.id, { stage: 'nope' }), /Stage/);
  await planner.updateIdea(ep1.id, { stage: 'ready', choice_result: 'A (64%)', ref_ids: [yt.id] });
  const full = await planner.getIdea(ep1.id);
  assert.equal(full.refs.length, 1);

  // mood board
  const b = (await call('POST', 'planner/boards', { ...h, body: { name: 'WWYD night look', brand: 'The Crime Archives', idea_id: ep1.id } })).body;
  await planner.addBoardItem(b.id, { kind: 'ref', ref_id: yt.id });
  const note = await planner.addBoardItem(b.id, { kind: 'note', text: 'cold blue light' });
  await planner.addBoardItem(b.id, { kind: 'color', color: '#0b1d33' });
  const moved = (await call('PATCH', `planner/boards/${b.id}/items/${note.id}`, { ...h, body: { x: 500, y: 320, w: 30, content: { color: '#d9e8ff' } } })).body;
  assert.deepEqual([moved.x, moved.y, moved.w, moved.content.text, moved.content.color], [500, 320, 60, 'cold blue light', '#d9e8ff'], 'min width enforced, content merged');
  const board = await planner.getBoard(b.id);
  assert.equal(board.items.length, 3);
  assert.equal(board.items.find((i) => i.kind === 'ref').ref.title, 'How A Lock Works');
  assert.equal((await planner.getIdea(ep1.id)).board_id, b.id);
  const boards = await planner.listBoards({ brand: 'The Crime Archives' });
  assert.equal(boards[0].items, 3);

  // a post made from the idea moves it along
  const r = await posts.createPosts({ mode: 'schedule', scheduled_at: new Date(Date.now() - 1000).toISOString(), idea_id: ep1.id,
    media_ids: ['00000000-0000-0000-0000-0000000000f1'], caption: 'Trunk', targets: [{ account: 'instagram:brand.one' }] });
  assert.equal((await planner.getIdea(ep1.id)).stage, 'scheduled');
  await posts.approvePost(r.posts[0].id);
  await drain();
  const [p] = await sql`select status from postroom.posts where id = ${r.posts[0].id}`;
  assert.equal(p.status, 'published');
  assert.equal((await planner.getIdea(ep1.id)).stage, 'posted');

  // Claude's view
  const ov = await planner.overview({ brand: 'The Crime Archives' });
  assert.equal(ov.series[0].episodes, 2);
  assert.equal(ov.ideas.posted[0].title, 'Trunk of a car');
  assert.equal(ov.ideas.idea[0].title, 'Locked basement');
  const mcpOut = await call('POST', 'mcp/mcpkey', { body: { jsonrpc: '2.0', id: 9, method: 'tools/call', params: { name: 'save_reference', arguments: { note: 'Use red-blue police light flicker', suggest: true, brand: 'The Crime Archives', tags: ['lighting'] } } } });
  assert.equal(JSON.parse(mcpOut.body.result.content[0].text).status, 'suggested');
});

test('deep insights: reel skip rate & watch time, YouTube retention/hook, audience, daily, hook ranking', { skip }, async () => {
  const insights = await import('../api/_lib/insights.js');
  const hooks = await import('../api/_lib/hooks.js');
  // Instagram reel watch metrics (legacy-login crimearchives reel → igmedia1)
  await sql`update postroom.posts set metrics_at = null where external_id = 'igmedia1'`;
  await publisher.collectMetrics({ force: true });
  const [ig] = await sql`select insights from postroom.posts where external_id = 'igmedia1'`;
  assert.deepEqual([ig.insights.skip_rate, ig.insights.avg_watch_s], [32.5, 8.4]);
  assert.equal(hooks.hookScore(ig), 68, '100 − skip rate');

  // YouTube: needs the analytics scope; without it a clear message
  await sql`update postroom.accounts set scopes = 'youtube.upload youtube.readonly youtube.force-ssl' where username = 'crimearchivesyt'`;
  const [ytp] = await sql`select id from postroom.posts where external_id = 'ytvid1' and media_ids[1] = '00000000-0000-0000-0000-0000000000f1' and status = 'published' limit 1`;
  await insights.collectPostInsights({ postIds: [ytp.id] });
  const [ev] = await sql`select message from postroom.events where message like 'YouTube analytics:%' order by at desc limit 1`;
  assert.match(ev.message, /reconnect/i);
  await sql`update postroom.accounts set scopes = 'youtube.upload youtube.readonly youtube.force-ssl yt-analytics.readonly' where username = 'crimearchivesyt'`;
  const r = await insights.collectPostInsights({ postIds: [ytp.id] });
  assert.equal(r.updated, 1);
  const [yt] = await sql`select insights, retention from postroom.posts where id = ${ytp.id}`;
  assert.equal(yt.insights.avg_view_pct, 47.8);
  assert.equal(yt.insights.hold_3s, 82, 'retention at 3 s of a 45 s video');
  assert.equal(yt.retention.length, 4);

  // account audience + daily
  const acc = await insights.collectAccountInsights({ kinds: ['audience', 'daily'] });
  assert.equal(acc['crimearchivesyt/audience'], 'ok');
  const rows = await insights.getAccountInsights();
  const ytAud = rows.find((x) => x.username === 'crimearchivesyt' && x.kind === 'audience').data;
  assert.deepEqual(ytAud.age.map((a) => a.key), ['18–24', '25–34']);
  assert.equal(ytAud.age[0].value, 60);
  assert.equal(ytAud.traffic[0].key, 'SHORTS');
  const ytDaily = rows.find((x) => x.username === 'crimearchivesyt' && x.kind === 'daily').data;
  assert.equal(ytDaily.days[1].subs, 5);
  const igAud = rows.find((x) => x.username === 'crimearchives' && x.kind === 'audience').data;
  assert.equal(igAud.locked, true, 'Instagram demographics locked under 100 followers');
  const igDaily = rows.find((x) => x.username === 'crimearchives' && x.kind === 'daily').data;
  assert.deepEqual(igDaily.days.map((d) => d.reach), [40, 55]);

  // hook ranking
  const list = await hooks.listHooks({});
  const top = list.find((h) => h.score != null);
  assert.ok(top.score >= 68);
  assert.ok(list.some((h) => h.platform === 'youtube' && h.hold_3s === 82));

  // growth curve
  const g = await insights.postGrowth(ytp.id);
  assert.equal(g.retention.length, 4);
});

test('weekly reports: week numbers vs last week, Claude analysis with carried-forward learnings, Monday auto-run, API', { skip }, async () => {
  const reports = await import('../api/_lib/reports.js');
  const H = 3600e3, D = 864e5;
  const { start, end } = reports.lastWeek(new Date());
  const brand = { name: 'Test Brand', tone: 'Fun and quick' };
  const daily = [{ days: [1, 2, 3, 4, 5, 6, 7], time: '20:30' }];
  await sql`insert into postroom.accounts ${sql([
    { id: '00000000-0000-0000-0000-0000000000d1', platform: 'instagram', external_id: 'tb1', ig_user_id: 'tb1', username: 'tb.ig', access_token_enc: core.encrypt('t'), brand, slots: daily },
    { id: '00000000-0000-0000-0000-0000000000d2', platform: 'youtube', external_id: 'tb2', username: 'tbyt', access_token_enc: core.encrypt('t'), brand, slots: daily },
  ], 'id', 'platform', 'external_id', 'ig_user_id', 'username', 'access_token_enc', 'brand', 'slots')}`;
  const at = (ms) => new Date(start.getTime() + ms);
  const mk = async (acct, platform, kind, publishedAt, caption, metrics, insights, pm) => {
    const [p] = await sql`insert into postroom.posts (account_id, platform, kind, caption, title, scheduled_at, status, published_at, metrics, insights)
      values (${acct}, ${platform}, ${kind}, ${caption}, ${platform === 'youtube' ? caption.split('\n')[0] : null}, ${publishedAt}, 'published', ${publishedAt}, ${sql.json(metrics)}, ${sql.json(insights)}) returning id`;
    for (const [h, views] of pm) await sql`insert into postroom.post_metrics (post_id, at, views) values (${p.id}, ${new Date(publishedAt.getTime() + h * H)}, ${views})`;
    return p.id;
  };
  const igA = '00000000-0000-0000-0000-0000000000d1', ytA = '00000000-0000-0000-0000-0000000000d2';
  // this week: two IG reels (20:30 and 06:00 IST) and one YouTube Short (20:30 IST)
  await mk(igA, 'instagram', 'reel', at(D + 20.5 * H), 'Why Old Mice Had A Ball 🤔\n\nStory. #TestTag #fyp', { views: 2000, likes: 100, comments: 10, shares: 30, saves: 20 }, { skip_rate: 28 }, [[6, 800], [24, 1500], [72, 2000]]);
  await mk(igA, 'instagram', 'reel', at(3 * D + 6 * H), 'How A Clock Knows ⏰', { views: 200, likes: 5, comments: 0, shares: 0, saves: 0 }, { skip_rate: 55 }, [[6, 120], [24, 150]]);
  await mk(ytA, 'youtube', 'short', at(D + 20.5 * H), 'Why Old Mice Had A Ball 🤔', { views: 1200, likes: 40, comments: 4 }, { hold_3s: 80, avg_view_pct: 70 }, [[6, 600], [24, 1000]]);
  // last week: one IG reel
  await mk(igA, 'instagram', 'reel', new Date(start.getTime() - 5 * D), 'Old Post', { views: 500, likes: 10, comments: 1, shares: 0, saves: 0 }, {}, [[24, 400]]);
  const day = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d);
  await sql`insert into postroom.account_metrics (account_id, day, followers) values (${igA}, ${day(start)}, 10), (${igA}, ${day(new Date(end - 1))}, 25)`;

  const d = await reports.weekData({ brand: 'Test Brand', start, end });
  assert.equal(d.posts.length, 3);
  assert.equal(d.previous_posts.length, 1);
  assert.equal(d.totals.views, 3400);
  assert.equal(d.totals.median_views_24h, 1000);
  assert.equal(d.change.posts, 200, '3 posts vs 1 = +200%');
  assert.equal(d.posts.find((p) => p.ref === d.best[0]).views_24h, 1500);
  assert.equal(d.posts.find((p) => p.views_24h === 1500).views_6h, 800);
  assert.equal(d.posts.find((p) => p.views_24h === 150).hook_score, 45, '100 − 55% skip');
  const ig = d.accounts.find((a) => a.account === 'instagram:tb.ig');
  assert.equal(ig.followers_change, 15);
  assert.equal(ig.days_without_a_post, 5);
  assert.equal(ig.planned_slots, 7);
  assert.deepEqual(d.by_hour.map((b) => [b.label, b.avg_views_24h]), [['20:00', 1250], ['06:00', 150]]);
  assert.ok(d.posts[0].hashtags.includes('#testtag'));

  // Claude's analysis (faked): the prompt carries the numbers and the brand kit; the auto report is stored once per week
  const prompts = [];
  const fake = (headline, extra = {}) => async (prompt) => {
    prompts.push(prompt);
    return { headline, summary: 'S', what_worked: [{ finding: '20:30 posts did best', evidence: '1250 vs 150', refs: ['P1'] }], what_didnt: [], learnings: [{ learning: 'Evening beats morning', status: 'new', confidence: 'low', evidence: 'P1 vs P2' }], experiment_review: [], decisions: [{ decision: 'Post at 20:30', why: 'x', priority: 'high' }], experiments: [{ test: 'Question hooks on 3 posts', how: 'x', success_metric: 'hook score > 70' }], caveats: 'Small sample', ...extra };
  };
  const r1 = await reports.generateReport({ brand: 'Test Brand', start, end, kind: 'weekly', ask: fake('Week one') });
  assert.equal(r1.report.headline, 'Week one');
  assert.match(prompts[0], /P1 \[instagram:tb\.ig reel/);
  assert.match(prompts[0], /hook score 72 \(skip 28%\)/);
  assert.match(prompts[0], /Fun and quick/);
  assert.match(prompts[0], /This is the first report/);
  await reports.generateReport({ brand: 'Test Brand', start, end, kind: 'weekly', ask: fake('Week one again') });
  const [{ n }] = await sql`select count(*)::int as n from postroom.weekly_reports where brand = 'Test Brand' and kind = 'weekly'`;
  assert.equal(n, 1, 're-running the same week replaces it');

  // next week's report sees last week's learnings and experiments
  const r2 = await reports.generateReport({ brand: 'Test Brand', start: end, end: new Date(end.getTime() + 7 * D), kind: 'weekly', ask: fake('Week two') });
  assert.match(prompts.at(-1), /Earlier reports/);
  assert.match(prompts.at(-1), /Question hooks on 3 posts \(judge by: hook score > 70\)/);
  assert.match(prompts.at(-1), /Evening beats morning \[low, new\]/);
  assert.equal(r2.data.previous_posts.length, 3, 'the week before is the first week');
  assert.equal((await reports.learningLog({ brand: 'Test Brand' })).length, 1, 'same learning is listed once');

  // Monday auto-run: waits until 10:00 IST, then writes the missing week and sends a phone alert
  await sql`delete from postroom.weekly_reports where brand = 'Test Brand'`;
  assert.ok((await reports.runWeeklyReports({ now: new Date(end.getTime() + 2 * H), ask: fake('x') })).waiting);
  const run = await reports.runWeeklyReports({ now: new Date(end.getTime() + 10.5 * H), ask: fake('Auto') });
  assert.deepEqual(run.done.map((x) => [x.brand, x.ok]), [['Test Brand', true]]);
  const [alert] = await sql`select title, body, url from postroom.notifications where kind = 'report' order by created_at desc limit 1`;
  assert.equal(alert.title, 'Weekly report · Test Brand');
  assert.equal(alert.body, 'Auto');
  assert.match(alert.url, /tab=reports&id=/);
  assert.equal((await reports.runWeeklyReports({ now: new Date(end.getTime() + 11 * H), ask: fake('x') })).done.length, 0, 'not written twice');

  // without a Claude key the numbers are still saved, with a clear note
  delete process.env.ANTHROPIC_API_KEY;
  const plain = await reports.generateReport({ brand: 'Test Brand', start, end });
  assert.equal(plain.report, null);
  assert.match(plain.error, /Claude API key/);
  assert.equal(plain.data.totals.posts, 3);

  // API
  const login = await call('POST', 'login', { body: { password: 'pw' } });
  const h = { headers: { cookie: login.headers['set-cookie'].split(';')[0] } };
  const list = (await call('GET', 'reports?brand=Test%20Brand', h)).body;
  assert.ok(list.length >= 2);
  assert.ok(list.some((x) => x.headline === 'Auto'));
  const one = (await call('GET', `reports/${list[0].id}`, h)).body;
  assert.equal(one.brand, 'Test Brand');
  assert.equal((await call('GET', 'reports/learnings?brand=Test%20Brand', h)).body[0].learning, 'Evening beats morning');

  // download / print / share link
  const html = (url, headers = {}) => new Promise((resolve) => {
    const res = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, end(b) { resolve({ status: this.statusCode, headers: this.headers, body: String(b || '') }); } };
    router({ method: 'GET', url: `/api/${url}`, headers, query: { ...Object.fromEntries(new URL(`http://x/api/${url}`).searchParams), __p: url.split('?')[0] } }, res);
  });
  const auto = list.find((x) => x.headline === 'Auto');
  await sql`update postroom.weekly_reports set data = jsonb_set(data, '{posts,0,hook}', '"<script>alert(1)</script> hook"') where id = ${auto.id}`;
  const dl = await html(`reports/${auto.id}/export`, h.headers);
  assert.equal(dl.status, 200);
  assert.match(dl.headers['content-type'], /text\/html/);
  assert.match(dl.headers['content-disposition'], /attachment; filename="Test-Brand-weekly-report-.*\.html"/);
  assert.match(dl.body, /Test Brand · Weekly content report/);
  assert.match(dl.body, /&lt;script&gt;alert\(1\)&lt;\/script&gt; hook/, 'captions are escaped');
  assert.doesNotMatch(dl.body, /<script>alert/);
  const pr = await html(`reports/${auto.id}/export?print=1`, h.headers);
  assert.match(pr.body, /window\.print\(\)/);
  assert.equal(pr.headers['content-disposition'], undefined);
  assert.equal((await html(`reports/${auto.id}/export`)).status, 401, 'download needs sign-in');
  const sh = (await call('POST', `reports/${auto.id}/share`, h)).body;
  const token = sh.url.split('/').pop();
  const pub = await html(`share/report/${token}`);
  assert.equal(pub.status, 200, 'share link works without signing in');
  assert.match(pub.body, /Test Brand/);
  assert.equal((await call('POST', `reports/${auto.id}/share`, h)).body.url, sh.url, 'same link when shared again');
  await call('DELETE', `reports/${auto.id}/share`, h);
  assert.equal((await html(`share/report/${token}`)).status, 404, 'stopped links no longer open');
});

test('brand defaults: AI labels on every upload; YouTube links the channel\'s previous video', { skip }, async () => {
  const defaults = { instagram_ai_label: true, youtube_synthetic: true, link_previous_video: true };
  await sql`update postroom.accounts set brand = ${sql.json({ name: 'Defaults Test', defaults })}, status = 'active', status_detail = null
    where username = 'brand.one' or id = '00000000-0000-0000-0000-00000000000b'`;
  const [prev] = await sql`select title, caption, permalink from postroom.posts where account_id = '00000000-0000-0000-0000-00000000000b'
    and status = 'published' and permalink is not null order by published_at desc limit 1`;
  assert.ok(prev, 'an earlier published YouTube video exists');
  state.ytComment = null;
  state.igCreates = [];
  state.ytReceived = 0;
  const r = await posts.createPosts({
    mode: 'now', media_ids: ['00000000-0000-0000-0000-0000000000f1'], caption: 'Next episode', title: 'Episode 2',
    targets: [{ account: 'instagram:brand.one' }, { account_id: '00000000-0000-0000-0000-00000000000b', options: { made_for_kids: false } }],
  });
  const opts = Object.fromEntries((await sql`select platform, options from postroom.posts where group_id = ${r.group_id}`).map((x) => [x.platform, x.options]));
  assert.equal(opts.instagram.ai_generated, true);
  assert.equal(opts.youtube.synthetic, true);
  assert.equal(opts.youtube.link_previous, true);
  await posts.approvePost(r.posts[0].id);
  await drain();
  assert.equal(state.ytMeta.status.containsSyntheticMedia, true);
  assert.ok(state.ytMeta.snippet.description.includes(`▶ Previous video:`), state.ytMeta.snippet.description);
  assert.ok(state.ytMeta.snippet.description.includes(prev.permalink));
  assert.equal(state.ytComment.topLevelComment.snippet.textOriginal, `▶ Watch the previous one: ${prev.permalink}`);
  assert.equal(state.igCreates.at(-1).is_ai_generated, 'true');

  // a chat can't switch the label off where the brand kit has it on, not when planning and not when editing; the owner can, in the app
  const chat = await posts.createPosts({ mode: 'draft', scheduled_at: new Date(Date.now() + 864e5).toISOString(), media_ids: ['00000000-0000-0000-0000-0000000000f1'], caption: 'By a chat', options: { instagram: { ai_generated: false } }, targets: [{ account: 'instagram:brand.one', options: { ai_generated: false } }] }, { createdBy: 'claude' });
  const label = async () => (await sql`select options from postroom.posts where id = ${chat.posts[0].id}`)[0].options.ai_generated;
  assert.equal(await label(), true);
  await posts.updatePost(chat.posts[0].id, { options: { ai_generated: false } }, { by: 'claude' }); assert.equal(await label(), true);
  await posts.updatePost(chat.posts[0].id, { options: { ai_generated: false } }); assert.equal(await label(), false);
  await sql`delete from postroom.posts where id = ${chat.posts[0].id}`;
  // a post can still switch them off
  const off = await posts.checkTargets({ media_ids: ['00000000-0000-0000-0000-0000000000f1'], caption: 'x', title: 'y', targets: [{ account_id: '00000000-0000-0000-0000-00000000000b', options: { made_for_kids: false, synthetic: false, link_previous: false } }] });
  assert.deepEqual([off.targets[0].options.synthetic, off.targets[0].options.link_previous], [false, false]);
  await sql`update postroom.accounts set brand = '{}'::jsonb where username = 'brand.one' or id = '00000000-0000-0000-0000-00000000000b'`;
});

test('Video Lab: grabbed video is stored with 12 fps frames; read per block; learnings for one channel; channel analysis', { skip }, async () => {
  const research = await import('../api/_lib/research.js');
  const vl = await import('../api/_lib/videolab.js');
  // two of our channels
  const accts = await sql`select id from postroom.accounts where status <> 'disconnected' order by id limit 2`;
  await sql`update postroom.accounts set brand = ${sql.json({ name: 'Bharat in 8bit', tone: 'fun Hinglish' })} where id = ${accts[0].id}`;
  await sql`update postroom.accounts set brand = ${sql.json({ name: 'How It Clicks', tone: 'calm explainer' })} where id = ${accts[1].id}`;
  assert.equal(await vl.resolveBrand('c8'), 'Bharat in 8bit');
  assert.equal(await vl.resolveBrand('how it clicks'), 'How It Clicks');
  await assert.rejects(vl.resolveBrand(''), /Which channel is this for\? Choose one: Bharat in 8bit, How It Clicks/);

  const seconds = Array.from({ length: 23 }, (_, i) => ({ url: `https://blob.test/s${i}.jpg`, start: i, end: i + 1, fps: 12 }));
  const frames = { hook: 'https://blob.test/h.jpg', shots: 'https://blob.test/s.jpg', overview: 'https://blob.test/o.jpg', hook_times: [0, 0.25], shot_times: [1, 2.8], overview_times: [0.3], seconds };
  const sound = { tool: 'earshot', describe: 'synth pad, 120 BPM, A minor (z +3.4)', timeline: '0:00 riser; 0:02 hit lands on the cut' };
  const r = await research.ingest({
    project: { name: 'Video Lab', source: 'video-lab', niche: 'Videos sent for analysis' },
    posts: [{ postId: 'vid123', platform: 'youtube', url: 'https://youtu.be/vid123', author: '@someone', type: 'short', caption: 'Why X happens', viewsNum: 50000, likesNum: 2000, transcript: '[00:00] Hello', brand: 'Bharat in 8bit', measure: { shot_count: 4, cuts: [2, 3.5], cuts_per_10_seconds: 3.3, frames, motion: [0.1, 0.5], sound, transcript_source: 'captions' } }],
  });
  const id = r.ids.vid123;
  assert.ok(id, 'ingest returns the research post id');
  let row = await research.getResearchPost(id);
  assert.equal(row.brand, 'Bharat in 8bit');
  assert.deepEqual(vl.missingBlocks(row), [0, 20]);

  // the 12 fps sheets are read in blocks of 20
  const blockCalls = [];
  const fakeSeconds = async (content, schema) => {
    assert.equal(schema, vl.SECONDS_SCHEMA);
    const imgs = content.filter((c) => c.type === 'image');
    blockCalls.push(imgs.length);
    assert.match(content.at(-1).text, /12 frames per second/);
    return { model: 'test', out: { seconds: imgs.map((_, i) => ({ t: `0:${String(i).padStart(2, '0')}`, visual: `frame block ${i}`, camera_motion: 'push in', on_screen_text: i === 0 ? 'WAIT' : '', edit_event: i === 1 ? 'punch-in' : '' })), notes: '' } };
  };
  await vl.analyzeSeconds(id, { from: 0, ask: fakeSeconds });
  row = await research.getResearchPost(id);
  assert.deepEqual(vl.missingBlocks(row), [20]);

  let seen;
  const fakeVideo = async (content, schema) => {
    if (schema === vl.SECONDS_SCHEMA) return fakeSeconds(content, schema);
    if (schema === vl.LESSONS_SCHEMA) {
      assert.match(content.at(-1).text, /YOUR TASK: what Bharat in 8bit should learn/);
      return { model: 'test', out: {
        lessons: [{ area: 'scripting', lesson: 'Open on a question', evidence: '0:00 "Hello"', how_to_apply: 'Start with a Hinglish question' }, { area: 'music_and_sound', lesson: 'Hit on every cut', evidence: '0:02', how_to_apply: 'Place a hit on each cut' }],
        for_brand: { next_video_idea: 'How a jet lands on a carrier', hook_line: 'Ye kaise?', script_outline: ['Question', 'Answer'], visual_plan: 'pixel art', music_plan: 'chiptune, 120 BPM', do: ['short lines'], dont: ['long intro'] },
      } };
    }
    assert.equal(schema, vl.BREAKDOWN_SCHEMA);
    seen = content;
    return { model: 'test', out: {
      idea: { topic: 'X', angle: 'a', why_it_works: 'w', format: 'explainer' },
      hook: { first_3s_visual: 'v', first_3s_spoken: 'Hello', first_3s_onscreen_text: 't', hook_type: 'Question', why_it_stops_scroll: 'y' },
      sound: { music: { genre_and_mood: 'tense synthwave', instruments: 'pad', bpm_and_key: '120 BPM, A minor', energy_curve: 'up', sync_with_cuts: 'hits on cuts' }, sfx: ['whoosh'], voice: 'calm' },
    } };
  };
  // the channel is required
  await assert.rejects(vl.analyzeVideo(id, { ask: fakeVideo }), /Which channel/);
  const a = await vl.analyzeVideo(id, { brand: 'curious', ask: fakeVideo, auto: true });
  assert.deepEqual(blockCalls, [20, 3], 'auto reads the missing block before writing');
  assert.equal(a.brand, 'Bharat in 8bit');
  assert.equal(a.teardown.for_brand.brand, 'Bharat in 8bit');
  assert.equal(a.model, 'claude:test');
  assert.deepEqual(seen.filter((c) => c.type === 'image').map((c) => c.source.url), [frames.hook, frames.shots, frames.overview]);
  const text = seen.find((c) => c.type === 'text').text;
  assert.match(text, /3\.3 cuts per 10 s/);
  assert.match(text, /Image 1 = the first 3 seconds/);
  assert.match(text, /\[00:00\] Hello/);
  assert.match(text, /12 frames per second/);
  assert.match(text, /0:00 \| frame block 0 \| camera: push in \| text: "WAIT"/);
  assert.match(text, /earshot/);
  assert.match(text, /120 BPM, A minor/);
  assert.match(text, /Motion energy per second/);
  assert.match(text, /for our channel Bharat in 8bit/);
  assert.match(text, /Tone: fun Hinglish/);
  assert.match(a.handoff, /# Video Lab → Bharat in 8bit/);
  assert.match(a.handoff, /### Scripting\n- \*\*Open on a question\*\*/);
  assert.match(a.handoff, /→ Place a hit on each cut/);
  assert.match(a.handoff, /## For Bharat in 8bit: next video/);
  assert.match(a.handoff, /120 BPM, A minor/);
  // everything learned for a channel, for that channel's chat
  const L = await vl.brandLearnings({ brand: 'C8' });
  assert.equal(L.brand, 'Bharat in 8bit');
  assert.equal(L.videos, 1);
  assert.match(L.markdown, /Open on a question/);
  assert.equal((await vl.brandLearnings({ brand: 'How It Clicks' })).videos, 0);
  // the tested rules: saved once, read by every chat, never mixed between channels
  assert.equal(L.proven, null);
  await vl.brandLearnings({ brand: 'C8', save: '- Question last' });
  const P = await vl.brandLearnings({ brand: 'Bharat in 8bit' });
  assert.equal(P.proven.text, '- Question last');
  assert.match(P.markdown, /^# Proven on Bharat in 8bit[\s\S]*Question last[\s\S]*Open on a question/);
  assert.equal((await vl.brandLearnings({ brand: 'How It Clicks' })).proven, null);
  // a post without frames can't be broken down
  const noFrames = await research.ingest({ project: { name: 'Video Lab', source: 'video-lab' }, posts: [{ postId: 'plain1', caption: 'x' }] });
  await assert.rejects(vl.analyzeVideo(noFrames.ids.plain1, { brand: 'C8', ask: fakeVideo }), /grab/);
  await assert.rejects(vl.analyzeSeconds(noFrames.ids.plain1, { ask: fakeSeconds }), /12 fps/);
  // channel analysis needs 3+ posts, then saves on the project
  await assert.rejects(vl.analyzeChannel(r.project_id, { ask: async () => ({}) }), /at least 3/);
  await research.ingest({ project: { name: 'Video Lab', source: 'video-lab' }, posts: [{ postId: 'p3', caption: 'Third', viewsNum: 10 }] });
  let chText;
  const ch = await vl.analyzeChannel(r.project_id, { brand: 'How It Clicks', ask: async (c) => { chText = c[0].text; return { model: 'test', out: { summary: 'S', opportunities_for_us: [] } }; } });
  assert.equal(ch.analysis.summary, 'S');
  assert.match(chText, /50,000 views/);
  const ov = await research.projectOverview(r.project_id);
  assert.equal(ov.project.meta.analysis.summary, 'S');
  assert.equal(ov.project.meta.analysis_brand, 'How It Clicks');
  await sql`update postroom.accounts set brand = '{}'::jsonb where id in ${sql(accts.map((x) => x.id))}`;
});

test('Instagram publishes but answers with an error: Postroom finds the live post instead of posting twice', { skip }, async () => {
  const caption = 'Ghost publish test caption';
  state.ghost = { caption };
  const r = await posts.createPosts({ mode: 'now', media_ids: ['00000000-0000-0000-0000-0000000000f1'], caption, targets: [{ account: 'instagram:brand.one' }] });
  await drain();
  const [row] = await sql`select status, external_id, permalink, error from postroom.posts where id = ${r.posts[0].id}`;
  assert.equal(row.status, 'published', row.error);
  assert.equal(row.external_id, 'fbghost1');
  assert.equal(row.permalink, 'https://www.instagram.com/reel/ghost/');
  assert.equal(state.ghost.calls, 1, 'media_publish is called only once');
  state.ghost = null;
});

test('Facebook comments: a post Facebook refuses is skipped and the other posts\' comments still come in', { skip }, async () => {
  const cr = await import('../api/_lib/commentreplies.js');
  const [a] = await sql`insert into postroom.accounts (platform, external_id, username, name, access_token_enc, status, brand)
    values ('facebook', 'PAGE10', 'page10', 'Page Ten', ${core.encrypt('page10-tok')}, 'active', ${sql.json({ name: 'Brand Ten', defaults: { comment_replies: 'review' } })})
    on conflict (platform, external_id) do update set status = 'active', brand = excluded.brand returning *`;
  for (const id of ['FB10_good', 'FB10_bad']) {
    await sql`insert into postroom.posts (account_id, platform, kind, caption, status, external_id, published_at, scheduled_at)
      values (${a.id}, 'facebook', 'video', 'x', 'published', ${id}, now() - interval '1 hour', now() - interval '1 hour')`;
  }
  let badCalls = 0;
  state.fb = (p, url, method) => {
    if (p === 'FB10_bad/comments') { badCalls++; return { error: { message: '(#100) Tried accessing nonexisting field (comments) on node type (Photo)', type: 'OAuthException', code: 100 } }; }
    if (p === 'FB10_good/comments') return { data: [{ id: 'FB10_c1', message: 'Great video', created_time: '2026-12-22T09:00:00+0000', from: { id: 'fan', name: 'Fan' } }] };
    return null;
  };
  try {
    const r = await cr.pollFacebookComments();
    assert.equal(r.page10, 1, JSON.stringify(r));
    assert.equal((await sql`select count(*)::int as n from postroom.ig_comments where comment_id = 'FB10_c1'`)[0].n, 1);
    await cr.pollFacebookComments();
    assert.equal(badCalls, 1, 'the refused post is not asked again for a day');
    assert.equal((await sql`select count(*)::int as n from postroom.events where account_id = ${a.id} and message like 'Facebook comments:%'`)[0].n, 0, 'no warning for a post without comments');
    assert.equal((await core.kvGet(`fb-comments:${a.id}`)).skipped, 1);
    // every post refused: a real problem, warned and not remembered
    await core.kvDel(`fb-skip-comments2:${a.id}`);
    state.fb = (p) => (p.endsWith('/comments') ? { error: { message: '(#100) Tried accessing nonexisting field (comments)', type: 'OAuthException', code: 100 } } : null);
    const r3 = await cr.pollFacebookComments();
    assert.match(r3.page10, /refused the comments of all 2/);
    assert.equal(await core.kvGet(`fb-skip-comments2:${a.id}`), null);
    assert.equal((await sql`select count(*)::int as n from postroom.events where account_id = ${a.id} and message like 'Facebook comments:%'`)[0].n, 1);
  } finally {
    state.fb = null;
    await sql`delete from postroom.ig_comments where comment_id = 'FB10_c1'`;
    await sql`delete from postroom.posts where account_id = ${a.id}`;
    await sql`update postroom.accounts set status = 'disconnected' where id = ${a.id}`;
  }
});

test('YouTube comments: each video from the last 3 days is also asked directly; a used-up daily limit is reported plainly', { skip }, async () => {
  const cr = await import('../api/_lib/commentreplies.js');
  const ytId = '00000000-0000-0000-0000-00000000000b';
  const [before] = await sql`select brand, status from postroom.accounts where id = ${ytId}`;
  await sql`update postroom.accounts set brand = ${sql.json({ name: 'Short Brand', defaults: { comment_replies: 'review' } })}, status = 'active' where id = ${ytId}`;
  const [p] = await sql`insert into postroom.posts (account_id, platform, kind, caption, status, external_id, published_at, scheduled_at)
    values (${ytId}, 'youtube', 'video', 'Trains short', 'published', 'shortvid1', now() - interval '1 hour', now() - interval '1 hour') returning id`;
  const c = (id, text) => ({ snippet: { videoId: 'shortvid1', topLevelComment: { id, snippet: { authorDisplayName: '@viewer', authorChannelId: { value: 'UCv' }, textOriginal: text, publishedAt: new Date().toISOString() } } } });
  state.ytThreads = []; // the channel-wide list leaves the Short's comments out
  state.ytByVideo = { shortvid1: [c('ytshort1', 'Duranto, Tejas, Garib Rath'), c('ytshort2', 'Rajdhani!')] };
  try {
    const r = await cr.pollYoutubeComments();
    assert.ok(Object.values(r).includes(2), JSON.stringify(r));
    assert.equal((await sql`select count(*)::int as n from postroom.ig_comments where comment_id in ('ytshort1', 'ytshort2') and media_external_id = 'shortvid1'`)[0].n, 2);
    const ok = await core.kvGet(`yt-comments:${ytId}`);
    assert.equal(ok.error, null);
    // held for review / likely spam: fetched too, marked, and approved on Send before the reply
    state.ytHeld = { heldForReview: [c('ytheld1', 'Tejas, Duronto, Garib Rath 🔥')], likelySpam: [c('ytspam1', 'nice')] };
    await cr.pollYoutubeComments();
    const [h] = await sql`select id, reply_note from postroom.ig_comments where comment_id = 'ytheld1'`;
    assert.match(h.reply_note, /^Held for review on YouTube/);
    assert.equal((await sql`select count(*)::int as n from postroom.ig_comments where comment_id = 'ytspam1'`)[0].n, 1);
    state.ytApproved = [];
    await cr.sendCommentReply(h.id, 'Sahi jawab!');
    assert.deepEqual(state.ytApproved, ['ytheld1'], 'approved first');
    assert.equal((await sql`select reply_status, reply_note from postroom.ig_comments where id = ${h.id}`)[0].reply_status, 'sent');
    delete state.ytHeld;
    state.ytQuota = true;
    const r2 = await cr.pollYoutubeComments();
    assert.ok(Object.values(r2).some((v) => /daily limit is used up/.test(v)), JSON.stringify(r2));
    assert.match((await core.kvGet(`yt-comments:${ytId}`)).error, /1:30 pm IST/);
    await cr.pollYoutubeComments();
    const warned = await sql`select count(*)::int as n from postroom.events where account_id = ${ytId} and message like 'YouTube comments: YouTube''s daily limit%'`;
    assert.equal(warned[0].n, 1, 'one warning an hour, not one every 5 minutes');
  } finally {
    delete state.ytQuota; delete state.ytByVideo;
    delete state.ytHeld; delete state.ytComment; delete state.ytReply; delete state.ytApproved;
    await sql`delete from postroom.ig_comments where comment_id in ('ytshort1', 'ytshort2', 'ytheld1', 'ytspam1')`;
    await sql`delete from postroom.posts where id = ${p.id}`;
    await sql`update postroom.accounts set brand = ${before.brand ? sql.json(before.brand) : null}, status = ${before.status} where id = ${ytId}`;
  }
});

test('comment replies: YouTube comments collected, Claude drafts per brand, nothing posts until approved', { skip }, async () => {
  const cr = await import('../api/_lib/commentreplies.js');
  const brand = { name: 'Reply Brand', tone: 'Curious and warm', defaults: { comment_replies: 'review' } };
  await sql`update postroom.accounts set brand = ${sql.json(brand)}, status = 'active' where id = '00000000-0000-0000-0000-00000000000b' or username = 'brand.one'`;
  const [yt] = await sql`select id, external_id from postroom.accounts where id = '00000000-0000-0000-0000-00000000000b'`;
  const [ig] = await sql`select id from postroom.accounts where username = 'brand.one'`;
  state.ytThreads = [
    { snippet: { videoId: 'ytvid1', topLevelComment: { id: 'ytc1', snippet: { authorDisplayName: 'Viewer', authorChannelId: { value: 'UCviewer' }, textOriginal: 'This blew my mind!', publishedAt: new Date().toISOString() } } } },
    { snippet: { videoId: 'ytvid1', topLevelComment: { id: 'ytc-own', snippet: { authorDisplayName: 'Us', authorChannelId: { value: yt.external_id }, textOriginal: 'our own', publishedAt: new Date().toISOString() } } } },
  ];
  await sql`update postroom.ig_comments set reply_status = 'skipped' where reply_status is null`; // earlier tests' comments
  const polled = await cr.pollYoutubeComments();
  assert.equal(Object.values(polled)[0], 1, 'own comments are ignored');
  await sql`insert into postroom.ig_comments (account_id, comment_id, media_external_id, username, text) values
    (${ig.id}, 'igc1', 'fbmedia1', 'fan', 'Is part 2 coming?'), (${ig.id}, 'igc2', 'fbmedia1', 'spammer', 'Follow me for free followers'),
    (${ig.id}, 'igc3', 'fbmedia1', 'fan2', 'reply in thread')`;
  await sql`update postroom.ig_comments set is_reply = true where comment_id = 'igc3'`;
  let prompt;
  const ask = async (p) => {
    prompt = p;
    const refs = [...p.matchAll(/- (C\d+) \[(\w+)\][^\n]*\n {2}@[^:]*: "([^"]*)"/g)].map((m) => ({ ref: m[1], text: m[3] }));
    return { replies: refs.map((r) => r.text.includes('Follow me') ? { ref: r.ref, action: 'skip', reply: '', note: 'spam' }
      : r.text.includes('part 2') ? { ref: r.ref, action: 'needs_you', reply: 'Soon!', note: 'asks about a future post' }
      : { ref: r.ref, action: 'reply', reply: 'Glad it clicked!', note: '' }) };
  };
  const d = await cr.draftCommentReplies({ ask });
  assert.equal(d.drafted, 2);
  assert.match(prompt, /Curious and warm/);
  assert.doesNotMatch(prompt, /reply in thread/, 'replies inside threads are not drafted');
  const st = Object.fromEntries((await sql`select comment_id, reply_status, reply_draft from postroom.ig_comments where comment_id in ('ytc1','igc1','igc2')`).map((r) => [r.comment_id, r]));
  assert.deepEqual([st.ytc1.reply_status, st.igc1.reply_status, st.igc2.reply_status], ['draft', 'needs_you', 'skipped']);
  assert.equal(state.ytReply, undefined, 'nothing posted before approval');
  const [n] = await sql`select title from postroom.notifications where kind = 'comment' order by created_at desc limit 1`;
  assert.match(n.title, /2 new comment replies to review/);
  assert.match(prompt, /reply length: (TINY|SHORT|A LITTLE LONGER)/, 'each comment gets a length to aim for');
  assert.match(prompt, /NO TEMPLATE/);
  // a later comment on the same post sees what we already wrote there, so it doesn't repeat it
  await sql`insert into postroom.ig_comments (account_id, comment_id, media_external_id, username, text) values (${ig.id}, 'igc4', 'fbmedia1', 'fan3', 'Loved it')`;
  await cr.draftCommentReplies({ ask });
  assert.match(prompt, /Replies we already wrote on these posts[^]*- Soon!/);
  assert.doesNotMatch(prompt, /Replies we already wrote[^]*Loved it/);
  const mix = cr.lengthMix(8);
  assert.equal(mix.length, 8);
  assert.ok(['tiny', 'short', 'longer'].every((l) => mix.includes(l)), 'a batch mixes tiny, short and longer replies');

  // approve: YouTube + Instagram
  const [ytRow] = await sql`select id from postroom.ig_comments where comment_id = 'ytc1'`;
  const sent = await cr.sendCommentReply(ytRow.id, 'Glad it clicked!');
  assert.equal(sent.reply_status, 'sent');
  assert.deepEqual(state.ytReply, { parentId: 'ytc1', textOriginal: 'Glad it clicked!' });
  await assert.rejects(cr.sendCommentReply(ytRow.id, 'again'), /Already replied/);
  const before = state.publicReplies || 0;
  const [igRow] = await sql`select id from postroom.ig_comments where comment_id = 'igc1'`;
  await cr.sendCommentReply(igRow.id, 'Part 2 is in the works!');
  assert.equal(state.publicReplies, before + 1);
  const review = await (await import('../api/_lib/inbox.js')).listComments({ review: true });
  assert.ok(!review.some((r) => ['ytc1', 'igc1'].includes(r.comment_id)), 'sent replies leave the review list');
  await sql`update postroom.accounts set brand = '{}'::jsonb where id = '00000000-0000-0000-0000-00000000000b' or username = 'brand.one'`;
  state.ytThreads = null;
});

test('archive: a published YouTube video goes Private (keeping its other settings) and back; Instagram is marked in Postroom', { skip }, async () => {
  const { archivePost } = posts;
  await sql`update postroom.accounts set status = 'active' where id = '00000000-0000-0000-0000-00000000000b'`;
  const [yt] = await sql`select id from postroom.posts where platform = 'youtube' and status = 'published' and external_id is not null limit 1`;
  const a = await archivePost(yt.id);
  assert.equal(a.privacy, 'private');
  assert.deepEqual(state.ytStatusPut.status, { privacyStatus: 'private', license: 'youtube', embeddable: true, selfDeclaredMadeForKids: false });
  assert.equal(a.upload.archived, true);
  const b = await archivePost(yt.id, { undo: true });
  assert.equal(b.privacy, 'public');
  const [ig] = await sql`select id from postroom.posts where platform = 'instagram' and status = 'published' and external_id is not null limit 1`;
  const igA = await archivePost(ig.id);
  assert.match(igA.note, /archive it in the Instagram app too/);
  assert.ok((await sql`select archived_at from postroom.posts where id = ${ig.id}`)[0].archived_at);
  await archivePost(ig.id, { undo: true });
  state.ytPrivacy = null;
});

test('archived posts: Instagram archives are detected and archived posts leave analytics', { skip }, async () => {
  const [acct] = await sql`select id from postroom.accounts where username = 'brand.one'`;
  await sql`update postroom.accounts set status = 'active' where id = ${acct.id}`;
  const [p] = await sql`insert into postroom.posts (account_id, platform, kind, caption, scheduled_at, status, published_at, external_id, metrics)
    values (${acct.id}, 'instagram', 'reel', 'archived one', now(), 'published', now() - interval '1 minute', 'gone123', ${sql.json({ views: 999999 })}) returning id`;
  const before = await analytics.overview({ days: 30 });
  assert.ok(before.top_posts.some((x) => x.id === p.id), 'counted while live');
  const r = await posts.syncInstagramArchive();
  assert.ok(r['brand.one'].archived >= 1, JSON.stringify(r));
  const [row] = await sql`select archived_at from postroom.posts where id = ${p.id}`;
  assert.ok(row.archived_at, 'missing from the Instagram media list → archived');
  const after = await analytics.overview({ days: 30 });
  assert.ok(!after.top_posts.some((x) => x.id === p.id), 'archived posts leave analytics');
  assert.ok(after.totals.views < before.totals.views);
  // a post marked archived by hand stays archived even though Instagram still lists it
  const [live] = await sql`select id from postroom.posts where account_id = ${acct.id} and external_id = 'pmedia1' limit 1`;
  if (live) {
    await posts.archivePost(live.id);
    await posts.syncInstagramArchive();
    assert.ok((await sql`select archived_at from postroom.posts where id = ${live.id}`)[0].archived_at, 'manual archive kept');
  }
});

test('Video Lab from a link (Vercel): job downloads, saves the video, reads 12 fps frames, writes the report; failures are clear', { skip }, async () => {
  const lj = await import('../api/_lib/labjobs.js');
  const vl = await import('../api/_lib/videolab.js');
  const { spawnSync } = await import('node:child_process');
  if (spawnSync('ffmpeg', ['-version']).status !== 0) return;
  const accts = await sql`select id from postroom.accounts where status <> 'disconnected' order by id limit 1`;
  await sql`update postroom.accounts set brand = ${sql.json({ name: 'Bharat in 8bit' })} where id = ${accts[0].id}`;
  const src = '/tmp/postroom-lab-job.mp4';
  spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=red:s=360x640:d=2', '-f', 'lavfi', '-i', 'testsrc2=s=360x640:d=3', '-f', 'lavfi', '-i', 'sine=f=440:d=5',
    '-filter_complex', '[0][1]concat=n=2:v=1:a=0[v]', '-map', '[v]', '-map', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', src]);

  // the link is cleaned; YouTube needs a proxy; channel links and unknown channels are refused
  assert.equal(lj.cleanLink('Check this out https://www.instagram.com/reel/ABC123/?igsh=xyz'), 'https://www.instagram.com/reel/ABC123/');
  await assert.rejects(lj.createJob({ url: 'https://youtube.com/shorts/x1', brand: 'c8' }), /YTDLP_PROXY/);
  await assert.rejects(lj.createJob({ url: 'https://www.instagram.com/someaccount/', brand: 'c8' }), /whole channel/);
  await assert.rejects(lj.createJob({ url: 'https://www.instagram.com/reel/ABC123/', brand: '' }), /Which channel/);
  const job = await lj.createJob({ url: 'https://www.instagram.com/reel/ABC123/?igsh=1', brand: 'c8' });
  assert.equal(job.brand, 'Bharat in 8bit');
  assert.equal((await lj.createJob({ url: 'https://www.instagram.com/reel/ABC123/', brand: 'C8' })).id, job.id, 'same link + channel in progress → same job');

  // picking files: one file with sound if there is one, else video + audio
  assert.equal(lj.chooseFormats([{ format_id: 'a', vcodec: 'none', acodec: 'aac' }, { format_id: '1' }, { format_id: '3' }]).single.format_id, '3');
  const pair = lj.chooseFormats([{ format_id: 'v1', vcodec: 'vp9', acodec: 'none', height: 1920 }, { format_id: 'v2', vcodec: 'vp9', acodec: 'none', height: 720 }, { format_id: 'a', vcodec: 'none', acodec: 'aac', tbr: 90 }]);
  assert.deepEqual([pair.video.format_id, pair.audio.format_id], ['v2', 'a']);

  const extract = async (url) => {
    assert.equal(url, 'https://www.instagram.com/reel/ABC123/');
    return { id: 'ABC123', extractor_key: 'Instagram', channel: 'somecreator', description: 'Why ships fly', like_count: 50, timestamp: 1795618864, formats: [{ format_id: '3', url: 'https://cdn.test/v.mp4', ext: 'mp4' }], subtitles: {} };
  };
  const download = async (f, file) => { assert.equal(f.url, 'https://cdn.test/v.mp4'); fs.copyFileSync(src, file); };
  const calls = [];
  const ask = async (content, schema) => {
    if (schema === vl.SECONDS_SCHEMA) { calls.push('seconds'); const n = content.filter((c) => c.type === 'image').length; return { model: 'test', out: { seconds: Array.from({ length: n }, (_, i) => ({ t: `0:0${i}`, visual: 'red', camera_motion: '', on_screen_text: '', edit_event: '' })), notes: '' } }; }
    if (schema === vl.LESSONS_SCHEMA) { calls.push('lessons'); return { model: 'test', out: { lessons: [{ area: 'hook', lesson: 'Open on colour', evidence: '0:00', how_to_apply: 'Do it' }], for_brand: { next_video_idea: 'Idea', hook_line: '', script_outline: [], visual_plan: '', music_plan: '', do: [], dont: [] } } }; }
    calls.push('breakdown');
    return { model: 'test', out: { idea: { topic: 'Ships', angle: '', why_it_works: 'w', format: '' } } };
  };
  const ran = await lj.runJobs({ budgetMs: 600000, extract, download, ask });
  assert.deepEqual(ran, [{ id: job.id, status: 'done' }], JSON.stringify(ran));
  assert.deepEqual(calls.sort(), ['breakdown', 'lessons', 'seconds']);
  const done = await lj.getJob(job.id);
  assert.equal(done.status, 'done');
  assert.equal(done.topic, 'Ships');
  assert.match(done.video_url, /ABC123\.mp4$/, 'the video file is saved');
  assert.match(done.handoff, /# Video Lab → Bharat in 8bit/);
  assert.match(done.handoff, /Open on colour/);
  const [r] = await sql`select brand, measure from postroom.research_posts where id = ${done.research_post_id}`;
  assert.equal(r.brand, 'Bharat in 8bit');
  assert.equal(r.measure.frames.seconds.length, 5);
  assert.equal(r.measure.grabbed_by, 'vercel');

  // a link that can't be downloaded fails with the reason, and can be retried
  const bad = await lj.createJob({ url: 'https://www.instagram.com/reel/PRIVATE1/', brand: 'c8' });
  await lj.runJobs({ budgetMs: 600000, extract: async () => { throw Object.assign(new Error('This content is private'), { permanent: true }); }, download, ask });
  const failed = await lj.getJob(bad.id);
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /private/);
  assert.equal((await lj.retryJob(bad.id)).status, 'queued');
  await sql`delete from postroom.lab_jobs`;
  await sql`update postroom.accounts set brand = '{}'::jsonb where id = ${accts[0].id}`;
});

test('DMs: Meta sends one message under two IDs (webhook vs inbox check); it is stored once, real repeats still show', { skip }, async () => {
  const inbox = await import('../api/_lib/inbox.js');
  const [account] = await sql`select * from postroom.accounts where platform = 'instagram' and status <> 'disconnected' order by id limit 1`;
  const at = Date.parse('2026-11-26T07:47:15.492Z');
  const a = await inbox._storeMessage(account, 'dup-user-1', { mid: 'aWdfZAG1faXRlbToxOklHTWVzc2FnZAUlEOjE3ODQxx', direction: 'in', text: 'Subhe acha response', at, source: 'webhook' });
  assert.equal(a.inserted, true);
  const b = await inbox._storeMessage(account, 'dup-user-1', { mid: 'bmV3X2lnX2RtX2l0ZAW06MTpJR01lc3NhZA2VJRDoxNzg0yy', direction: 'in', text: 'Subhe acha response', at: at - 492, source: 'poll' });
  assert.equal(b.inserted, false, 'the inbox check finds the same message under the other ID');
  // our reply: sent from Postroom (send API id), then echoed by the webhook under the other family
  assert.equal((await inbox._storeMessage(account, 'dup-user-1', { mid: 'bmV3X2lnX2RtX2l0ZAW06out1', direction: 'out', text: 'okay', at: at + 60000, source: 'manual' })).inserted, true);
  assert.equal((await inbox._storeMessage(account, 'dup-user-1', { mid: 'aWdfZAG1faXRlbToxout1', direction: 'out', text: 'okay', at: at + 60700, source: 'sync' })).inserted, false);
  // the person really sends the same text twice: same ID family → both kept
  assert.equal((await inbox._storeMessage(account, 'dup-user-1', { mid: 'aWdfZAG1faXRlbToxrep1', direction: 'in', text: 'hi', at: at + 120000 })).inserted, true);
  assert.equal((await inbox._storeMessage(account, 'dup-user-1', { mid: 'aWdfZAG1faXRlbToxrep2', direction: 'in', text: 'hi', at: at + 121000 })).inserted, true);
  const rows = await sql`select m.text from postroom.dm_messages m join postroom.dm_threads t on t.id = m.thread_id where t.igsid = 'dup-user-1' order by m.created_at`;
  assert.deepEqual(rows.map((r) => r.text), ['Subhe acha response', 'okay', 'hi', 'hi']);
  const [t] = await sql`select unread from postroom.dm_threads where igsid = 'dup-user-1'`;
  assert.equal(t.unread, 3, 'unread counts each real message once');
  await sql`delete from postroom.dm_threads where igsid = 'dup-user-1'`;
});

test('follow to unlock: commenters get a DM asking them to follow; the link goes out only once Instagram says they follow', { skip }, async () => {
  const inbox = await import('../api/_lib/inbox.js');
  const [acct] = await sql`select * from postroom.accounts where external_id = '17841400000000001'`;
  await sql`update postroom.accounts set status = 'active' where id = ${acct.id}`;
  await assert.rejects(inbox.createRule({ kind: 'comment_keyword', match: 'any', reply_text: 'x', follow_gate: true }), /link they get after following/);
  const rule = await inbox.createRule({ kind: 'comment_keyword', account_id: acct.id, match: 'any', media_external_id: 'gmedia',
    reply_text: 'Hey {username}! Follow {account}, then reply here for the link', public_reply_text: 'Check your DMs 📩',
    follow_gate: true, link_text: 'Thanks for the follow! Here it is: https://link.amazon/x' });
  // someone commented before the rule existed (and someone on another reel, who is left alone)
  await sql`insert into postroom.ig_comments (account_id, comment_id, media_external_id, from_id, username, text, created_at) values
    (${acct.id}, 'gc1', 'gmedia', 'igsid-gate', 'gate.fan', 'Hack', now() - interval '1 day'),
    (${acct.id}, 'gc2', 'othermedia', 'igsid-x', 'other', 'nice', now() - interval '1 day'),
    (${acct.id}, 'gc3', 'gmedia', 'igsid-old', 'old', 'late', now() - interval '9 days')`;
  state.sent = []; state.publicReplies = 0; state.commentRecipient = 'igsid-gate'; state.follows = false;
  const run = await inbox.runRuleOnExisting(rule.id);
  assert.equal(run.comments, 1, 'only this reel, only within 7 days');
  assert.deepEqual(state.sent[0], { recipient: { comment_id: 'gc1' }, text: 'Hey @gate.fan! Follow @brand.one, then reply here for the link' });
  assert.equal(state.publicReplies, 1);
  const [c] = await sql`select dm_sent, public_replied, reply_status, reply_sent_text from postroom.ig_comments where comment_id = 'gc1'`;
  assert.deepEqual([c.dm_sent, c.public_replied, c.reply_status, c.reply_sent_text], [true, true, 'sent', 'Check your DMs 📩']);
  assert.equal((await inbox.runRuleOnExisting(rule.id)).comments, 0, 'never twice');

  const dm = (mid, text) => ({ object: 'instagram', entry: [{ id: acct.external_id, time: Date.now(), messaging: [{ sender: { id: 'igsid-gate' }, recipient: { id: acct.external_id }, timestamp: Date.now(), message: { mid, text } }] }] });
  // they reply without following → asked again, no link
  await inbox.processWebhook(dm('g1', 'done'));
  assert.equal(state.sent.length, 2);
  assert.match(state.sent[1].text, /can't see your follow yet/);
  assert.ok(!state.sent.some((m) => /link\.amazon/.test(m.text)));
  // they follow and reply → link
  await sql`update postroom.link_gates set last_nudge_at = now() - interval '5 minutes'`;
  state.follows = true;
  await inbox.processWebhook(dm('g2', 'followed!'));
  assert.equal(state.sent.at(-1).text, 'Thanks for the follow! Here it is: https://link.amazon/x');
  const [g] = await sql`select status from postroom.link_gates where igsid = 'igsid-gate'`;
  assert.equal(g.status, 'sent');
  // later messages don't resend the link
  const n = state.sent.length;
  await inbox.processWebhook(dm('g3', 'thanks'));
  assert.ok(!state.sent.slice(n).some((m) => /link\.amazon/.test(m.text)));
  state.commentRecipient = null;
  await sql`delete from postroom.auto_rules where id = ${rule.id}`;
});

test('fail-safe: while the PC is alive the cloud does nothing; when it goes quiet, due posts go out from the cloud copies', { skip }, async () => {
  const failsafe = await import('../api/_lib/failsafe.js');
  const acct = '00000000-0000-0000-0000-00000000000a';
  await sql`update postroom.accounts set status = 'active', access_token_enc = ${core.encrypt('ig-tok')}, token_expires_at = now() + interval '50 days' where id = ${acct}`;
  fs.mkdirSync('/var/tmp/pr-test-media', { recursive: true });
  fs.writeFileSync('/var/tmp/pr-test-media/fs1.mp4', Buffer.alloc(2048, 3));
  await sql`insert into postroom.media (id, url, pathname, kind, content_type, size_bytes, duration_s, filename) values
    ('00000000-0000-0000-0000-0000000000a1', 'https://app.test/dev-media/fs1.mp4', 'fs1.mp4', 'video', 'video/mp4', 2048, 20, 'fs1.mp4'),
    ('00000000-0000-0000-0000-0000000000a2', 'https://app.test/dev-media/fs2.mp4', 'fs2.mp4', 'video', 'video/mp4', 2048, 20, 'fs2.mp4')`;
  const mk = async (media, mins) => (await sql`insert into postroom.posts (account_id, platform, kind, caption, media_ids, status, scheduled_at, approved_at)
    values (${acct}, 'instagram', 'reel', 'Backup test', ${[media]}::uuid[], 'scheduled', now() + make_interval(mins => ${mins}), now()) returning id`)[0].id;
  const covered = await mk('00000000-0000-0000-0000-0000000000a1', 30);
  const uncovered = await mk('00000000-0000-0000-0000-0000000000a2', 30);

  // the PC copies the first file to the cloud (the second can't be read, so it waits)
  await core.kvSet('failsafe_config', { fn_url: 'https://fn.test/postroom-failsafe' });
  const puts = [];
  const fakeFn = async (u, init) => {
    if (String(u).endsWith('/sign')) {
      assert.equal(init.headers['x-postroom-secret'], 'cron');
      const { path } = JSON.parse(init.body);
      return json({ signedUrl: `https://sb.test/upload/${path}?token=t`, publicUrl: `https://backup.test/${path}` });
    }
    puts.push({ url: String(u), bytes: init.body.length });
    return new Response('{}', { status: 200 });
  };
  await sql`update postroom.posts set status = 'cancelled' where status in ('draft', 'scheduled') and not (${'00000000-0000-0000-0000-0000000000a1'}::uuid = any(media_ids) or ${'00000000-0000-0000-0000-0000000000a2'}::uuid = any(media_ids))`;
  const b = await failsafe.backupUpcomingMedia({ fetchImpl: fakeFn });
  assert.equal(b.backedUp.length, 2);
  assert.ok(b.backedUp.find((x) => x.id.endsWith('a1')).url.startsWith('https://backup.test/'));
  assert.ok(b.backedUp.find((x) => x.id.endsWith('a2')).error, 'missing file is reported, not fatal');
  assert.deepEqual(puts.map((p) => p.bytes), [2048]);
  assert.equal((await failsafe.backupUpcomingMedia({ fetchImpl: fakeFn })).backedUp.length, 0, 'done once; failed ones wait an hour');

  // the PC is alive: the cloud does nothing, even with a post due
  await sql`update postroom.posts set scheduled_at = now() - interval '1 minute' where id in (${covered}, ${uncovered})`;
  const notes = [];
  const notifyFn = async (n) => { notes.push(n); };
  await failsafe.heartbeat('pc');
  assert.deepEqual(await failsafe.failsafeTick({ notifyFn }), { host: 'alive', age_s: 0 });
  assert.equal((await sql`select status from postroom.posts where id = ${covered}`)[0].status, 'scheduled');
  assert.equal(notes.length, 0);

  // the PC goes quiet for 4 minutes: the cloud posts what it has a copy of, and says so
  await sql`update postroom.kv set updated_at = now() - interval '4 minutes' where key = 'host_heartbeat'`;
  state.igStatusPolls = 5;
  try {
    for (let i = 0; i < 4; i++) {
      await sql`update postroom.posts set next_attempt_at = null where id = ${covered}`;
      const r = await failsafe.failsafeTick({ notifyFn, budgetMs: 120000 });
      assert.equal(r.host, 'offline');
      assert.equal(r.maintenance, null, 'only posting, no housekeeping');
    }
  } finally {
    delete process.env.POSTROOM_FAILSAFE;
  }
  const [c] = await sql`select status, upload, error from postroom.posts where id = ${covered}`;
  assert.equal(c.status, 'published', c.error);
  assert.equal(c.upload.src, 'cloud');
  const [u] = await sql`select status, attempts, next_attempt_at from postroom.posts where id = ${uncovered}`;
  assert.equal(u.status, 'scheduled', 'no cloud copy: waits for the PC instead of failing');
  assert.equal(u.attempts, 0);
  assert.ok(u.next_attempt_at);
  assert.equal(notes.filter((n) => /offline/.test(n.title)).length, 1, 'told once that the PC is offline');
  assert.equal(notes.filter((n) => /at risk/.test(n.title)).length, 1, 'warned once about the post it cannot cover');

  // the PC comes back: told once, and it posts the waiting one itself
  await failsafe.heartbeat('pc');
  await failsafe.failsafeTick({ notifyFn });
  assert.equal(notes.filter((n) => /back online/.test(n.title)).length, 1);
  assert.equal((await failsafe.failsafeTick({ notifyFn })).host, 'alive');
  assert.equal(notes.filter((n) => /back online/.test(n.title)).length, 1);
  await sql`update postroom.posts set status = 'cancelled' where id = ${uncovered}`;

  // the Edge Function's door: secret required; hands out signed upload slots
  const req = (route, secret, body) => new Request(`https://fn.test/postroom-failsafe/${route}`, { method: 'POST', headers: { 'x-postroom-secret': secret }, body: JSON.stringify(body) });
  const ctx = { supabaseUrl: 'https://sb.test', serviceKey: 'service-key' };
  assert.equal((await failsafe.handle(req('status', 'wrong', {}), ctx)).status, 401);
  assert.equal((await failsafe.handle(req('sign', 'cron', { path: '../etc' }), ctx)).status, 400);
  const sign = await (await failsafe.handle(req('sign', 'cron', { path: 'abc-1.mp4' }), ctx)).json();
  assert.equal(sign.signedUrl, 'https://sb.test/storage/v1/object/upload/sign/postroom-backup/abc-1.mp4?token=t1');
  assert.equal(sign.publicUrl, 'https://sb.test/storage/v1/object/public/postroom-backup/abc-1.mp4');
  assert.equal((await (await failsafe.handle(req('status', 'cron', {}), ctx)).json()).alive, true);
});

test('final yes: scheduled posts wait for the user\'s Approve; any edit needs it again; Claude cannot approve; Post now counts as yes', { skip }, async () => {
  await sql`update postroom.accounts set status = 'active' where external_id in ('17841400000000001', '17841400000000002')`;
  await sql`update postroom.posts set status = 'cancelled' where status in ('scheduled', 'draft')`;
  state.ghost = null; state.igFail = null;
  // scheduled from the app: waits, and the user is told once, about an hour before
  const r = await posts.createPosts({ mode: 'schedule', scheduled_at: new Date(Date.now() + 30 * 60000).toISOString(),
    media_ids: ['00000000-0000-0000-0000-0000000000f1'], caption: 'Gate test', targets: [{ account: 'instagram:brand.one' }, { account: 'instagram:brand.two' }] });
  const ids = r.posts.map((x) => x.id);
  const [g] = await sql`select count(*) filter (where approved_at is null)::int as waiting from postroom.posts where id = any(${ids}::uuid[])`;
  assert.equal(g.waiting, 2);
  assert.equal((await posts.getPost(ids[0])).needs_ok, true);
  const before = (await sql`select count(*)::int as n from postroom.notifications where title like 'Needs your OK%'`)[0].n;
  await publisher.tick({ budgetMs: 60000, publishOnly: true });
  await publisher.tick({ budgetMs: 60000, publishOnly: true });
  assert.equal((await sql`select count(*)::int as n from postroom.notifications where title like 'Needs your OK%'`)[0].n - before, 2, 'one nudge per post, not repeated');
  // due, still not approved: nothing goes out
  await sql`update postroom.posts set scheduled_at = now() - interval '1 minute' where id = any(${ids}::uuid[])`;
  const t = await publisher.tick({ budgetMs: 60000, publishOnly: true });
  assert.equal(t.claimed, 0);
  // Claude has no way to approve
  assert.ok(mcp.TOOLS.length > 20 && !mcp.TOOLS.some((x) => /approve/i.test(x.name)), 'no approve tool for Claude');
  // the user approves the cross-post (both platforms at once)
  assert.equal((await posts.approvePost(ids[0])).approved, 2);
  // a Claude edit after approval needs the user's yes again
  await posts.updatePost(ids[0], { caption: 'Gate test, edited' }, { by: 'claude' });
  assert.equal((await posts.getPost(ids[0])).needs_ok, true);
  assert.equal((await posts.getPost(ids[1])).needs_ok, false, 'the other platform keeps its own yes');
  await posts.approvePost(ids[0], { group: false });
  await drain();
  for (const id of ids) { const [row] = await sql`select platform, status, error from postroom.posts where id = ${id}`; assert.equal(row.status, 'published', `${row.platform}: ${row.error}`); }
  // "Post now" pressed in the app is the yes; the same from Claude is not
  const now1 = await posts.createPosts({ mode: 'now', media_ids: ['00000000-0000-0000-0000-0000000000f1'], caption: 'Now from app', targets: [{ account: 'instagram:brand.one' }] });
  assert.equal((await posts.getPost(now1.posts[0].id)).needs_ok, false);
  const now2 = await posts.createPosts({ mode: 'now', media_ids: ['00000000-0000-0000-0000-0000000000f1'], caption: 'Now from Claude', targets: [{ account: 'instagram:brand.one' }] }, { createdBy: 'claude' });
  assert.equal((await posts.getPost(now2.posts[0].id)).needs_ok, true);
  await sql`update postroom.posts set status = 'cancelled' where id in (${now1.posts[0].id}, ${now2.posts[0].id})`;
});

test('sync: reels posted straight in Instagram join Postroom once, with their picture and stats; old ones and known ones are left alone', { skip }, async () => {
  const sync = await import('../api/_lib/sync.js');
  await sql`update postroom.accounts set status = 'active' where external_id in ('17841400000000001')`;
  await sql`update postroom.accounts set status = 'disconnected' where platform <> 'instagram' or external_id <> '17841400000000001'`;
  const ts = (d) => new Date(Date.now() - d * 864e5).toISOString().replace('Z', '+0000');
  const [known] = await sql`select external_id from postroom.posts where account_id = (select id from postroom.accounts where external_id = '17841400000000001') and external_id is not null limit 1`;
  state.syncMedia = [
    { id: 'man1', caption: 'Posted by hand', media_type: 'VIDEO', media_product_type: 'REELS', timestamp: ts(1), permalink: 'https://www.instagram.com/reel/man1/', thumbnail_url: 'https://cdn.test/man1.jpg' },
    { id: known?.external_id || 'fbmedia1', caption: 'already in Postroom', media_type: 'VIDEO', media_product_type: 'REELS', timestamp: ts(2) },
    { id: 'man2', caption: 'Carousel by hand', media_type: 'CAROUSEL_ALBUM', timestamp: ts(3), permalink: 'https://www.instagram.com/p/man2/', media_url: 'https://cdn.test/man2.jpg' },
    { id: 'old1', caption: 'too old', media_type: 'IMAGE', timestamp: ts(90) },
  ];
  const r = await sync.syncExternalPosts({ days: 60 });
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.posts.map((x) => x.kind).sort(), ['carousel', 'reel']);
  const rows = await sql`select kind, status, created_by, permalink, upload->>'thumb_url' as thumb, approved_at is not null as ok from postroom.posts where external_id in ('man1', 'man2') order by external_id`;
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((x) => [x.kind, x.status, x.created_by, x.ok]), [['reel', 'published', 'manual', true], ['carousel', 'published', 'manual', true]]);
  assert.equal(rows[0].thumb, 'https://cdn.test/man1.jpg');
  const listed = await posts.listPosts({ status: 'published' });
  assert.equal(listed.find((x) => x.external_id === 'man1').thumb, 'https://cdn.test/man1.jpg');
  assert.equal((await sync.syncExternalPosts({ days: 60 })).added, 0, 'added once only');
  state.syncMedia = null;
  await sql`update postroom.accounts set status = 'active' where status = 'disconnected'`;
});

test('a copy of Postroom with the wrong encryption key never flags accounts (the saved key check catches it)', { skip }, async () => {
  const acc = await import('../api/_lib/accounts.js');
  assert.equal(await acc.ensureKeyCanary(), true);
  const [a] = await sql`select * from postroom.accounts where external_id = '17841400000000001'`;
  await sql`update postroom.accounts set status = 'active' where id = ${a.id}`;
  const real = process.env.ENCRYPTION_KEY;
  process.env.ENCRYPTION_KEY = 'some-other-key';
  try {
    await assert.rejects(acc.accessToken({ ...a }), (e) => e.transient && /wrong encryption key/.test(e.message));
    process.env.ENCRYPTION_KEY = '[SENSITIVE]';
    await assert.rejects(acc.accessToken({ ...a }), (e) => e.transient);
  } finally { process.env.ENCRYPTION_KEY = real; }
  assert.equal((await sql`select status from postroom.accounts where id = ${a.id}`)[0].status, 'active', 'still active');
  // with the right key, a login that really can't be read is still flagged
  await sql`update postroom.accounts set access_token_enc = 'garbage' where id = ${a.id}`;
  await assert.rejects(acc.accessToken({ ...a, access_token_enc: 'garbage' }), (e) => e.tokenInvalid);
  assert.equal((await sql`select status from postroom.accounts where id = ${a.id}`)[0].status, 'needs_reconnect');
  await sql`update postroom.accounts set access_token_enc = ${a.access_token_enc}, status = 'active', status_detail = null where id = ${a.id}`;
});

test('reliability: a dropped database connection is retried (not failed); Retry never reposts something already live; own files are read from disk', { skip }, async () => {
  const [acct] = await sql`select id from postroom.accounts where username = 'brand.one'`;
  const [p] = await sql`insert into postroom.posts (account_id, platform, kind, caption, scheduled_at, status, approved_at)
    values (${acct.id}, 'instagram', 'reel', 'db hiccup', now(), 'processing', now()) returning *`;
  const dbErr = Object.assign(new Error('write CONNECTION_DESTROYED aws-0-ap-south-1.pooler.supabase.com:6543'), { code: 'CONNECTION_DESTROYED' });
  assert.match(await publisher.handleError(p, dbErr), /retry/);
  assert.equal((await sql`select status from postroom.posts where id = ${p.id}`)[0].status, 'processing');
  // the database cancelling a slow query (statement timeout, code 57014) is the same kind of hiccup
  const timeout = Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
  assert.match(await publisher.handleError({ ...p, attempts: 0 }, timeout), /retry/);
  // a failed post that Instagram already published: Retry keeps that, so it can't go out twice
  await sql`update postroom.posts set status = 'failed', upload = ${sql.json({ stage: 'published', media_id: 'live1', container_id: 'c1' })} where id = ${p.id}`;
  await posts.retryPost(p.id);
  const [r] = await sql`select upload from postroom.posts where id = ${p.id}`;
  assert.equal(r.upload.media_id, 'live1');
  // nothing published yet: Retry starts clean
  await sql`update postroom.posts set status = 'failed', upload = ${sql.json({ container_id: 'c2' })} where id = ${p.id}`;
  await posts.retryPost(p.id);
  assert.deepEqual((await sql`select upload from postroom.posts where id = ${p.id}`)[0].upload, {});
  await sql`update postroom.posts set status = 'cancelled' where id = ${p.id}`;
  // the PC reads its own media from disk (not back through the public tunnel), whatever address it was saved under
  const storage = await import('../api/_lib/storage.js');
  fs.mkdirSync('/var/tmp/pr-test-media', { recursive: true });
  fs.writeFileSync('/var/tmp/pr-test-media/disk1.mp4', Buffer.from('0123456789'));
  assert.equal((await storage.fetchRange('https://old-address.example/dev-media/disk1.mp4', 2, 5)).toString(), '2345');
  assert.equal((await storage.fetchWhole('https://app.test/dev-media/disk1.mp4')).toString(), '0123456789');
});

test('DMs: reels shared in a conversation are kept (the inbox check returns them as "shares"); empty ones get filled in; Claude can list them', { skip }, async () => {
  const inbox = await import('../api/_lib/inbox.js');
  const atts = inbox.msgAttachments({ shares: { data: [{ link: 'https://www.instagram.com/reel/ABC123/', name: 'Caption of the reel' }] } });
  assert.deepEqual(atts, [{ type: 'ig_reel', payload: { url: 'https://www.instagram.com/reel/ABC123/', title: 'Caption of the reel' } }]);
  assert.equal(inbox.msgAttachments({}), null);
  const [acct] = await sql`select * from postroom.accounts where external_id = '17841400000000001'`;
  // stored empty first (the old way), then the same message again with its reel: filled in, not duplicated
  await inbox._storeMessage(acct, 'igsid-share', { mid: 'mid-share-1', direction: 'out', text: null, attachments: null, at: new Date(), source: 'sync' });
  await inbox._storeMessage(acct, 'igsid-share', { mid: 'mid-share-1', direction: 'out', text: null, attachments: atts, at: new Date(), source: 'sync' });
  const rows = await sql`select m.attachments, m.thread_id from postroom.dm_messages m where m.mid = 'mid-share-1'`;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].attachments[0].payload.url, 'https://www.instagram.com/reel/ABC123/');
  const links = await inbox.sharedLinks(rows[0].thread_id);
  assert.deepEqual(links.map((l) => [l.type, l.url, l.from]), [['ig_reel', 'https://www.instagram.com/reel/ABC123/', 'us']]);
});

test('Facebook Page (stats only): connects on the Instagram address, brings in its reels with views, reach and followers; never posts', { skip }, async () => {
  const sync = await import('../api/_lib/sync.js');
  const ts = (d) => new Date(Date.now() - d * 864e5).toISOString().replace('Z', '+0000');
  const tokens = new Set();
  state.fb = (p, url) => {
    if (p !== 'oauth/access_token') tokens.add(url.searchParams.get('access_token'));
    if (p === 'oauth/access_token') return { access_token: url.searchParams.get('grant_type') === 'fb_exchange_token' ? 'fb-user-long' : 'fb-user' };
    if (p === 'me/accounts') return { data: [{ id: 'PAGE1', name: 'Bharat in 8bit', username: 'bharatin8bit', link: 'https://www.facebook.com/bharatin8bit', followers_count: 1200, access_token: 'page-tok', picture: { data: { url: 'https://media.test/fbpic.jpg' } } }] };
    if (p === 'PAGE1/video_reels') return { data: [{ id: 'FBV1', description: 'RudraM-2 reel', created_time: ts(1), permalink_url: '/reel/FBV1', length: 57, picture: 'https://media.test/fbv1.jpg' }] };
    if (p === 'PAGE1/videos') return { data: [{ id: 'FBV1', description: 'RudraM-2 reel', created_time: ts(1) }, { id: 'FBBLANK', created_time: ts(1) }, { id: 'FBV0', description: 'too old', created_time: ts(90) }] };
    if (p === 'FBV1/video_insights') return { data: [
      { name: 'blue_reels_play_count', values: [{ value: 5400 }] },
      { name: 'post_impressions_unique', values: [{ value: 4100 }] },
      { name: 'post_video_avg_time_watched', values: [{ value: 21500 }] },
      { name: 'post_video_likes_by_reaction_type', values: [{ value: { REACTION_LIKE: 90, REACTION_LOVE: 10 } }] },
      { name: 'post_video_social_actions', values: [{ value: { COMMENT: 6, SHARE: 14 } }] },
    ] };
    if (p === 'PAGE1' && (url.searchParams.get('fields') || '').includes('followers_count')) return { followers_count: 1250, fan_count: 1100 };
    return null;
  };
  const envBefore = { id: process.env.META_APP_ID, secret: process.env.META_APP_SECRET };
  process.env.META_APP_ID = '999';
  process.env.META_APP_SECRET = 'meta-secret';
  try {
    const link = new URL(await accounts.startConnect('facebook'));
    assert.match(link.searchParams.get('redirect_uri'), /\/api\/connect\/instagram\/callback$/, 'reuses the address the Meta app allows');
    assert.match(link.searchParams.get('scope'), /pages_read_engagement/);
    await sql`update postroom.accounts set username = 'bharatin8bit', brand = ${sql.json({ name: 'Bharat in 8bit' })} where external_id = '17841400000000002'`;
    const r = await accounts.finishConnect('instagram', { code: 'fbcode', state: link.searchParams.get('state') });
    assert.deepEqual(r.connected, ['bharatin8bit']);
    const [a] = await sql`select * from postroom.accounts where platform = 'facebook'`;
    assert.equal(a.external_id, 'PAGE1');
    assert.equal(a.brand.name, 'Bharat in 8bit', 'joins the Instagram account\'s brand');
    assert.equal(core.decrypt(a.access_token_enc), 'page-tok', 'the Page token is kept, not the user token');
    const s = await sync.syncExternalPosts({ days: 60, accountId: a.id });
    assert.deepEqual(s.errors, []);
    assert.equal(s.added, 1, 'one reel, listed twice; the blank copy and the old one skipped');
    const [post] = await sql`select * from postroom.posts where account_id = ${a.id}`;
    assert.equal(post.kind, 'reel');
    assert.equal(post.permalink, 'https://www.facebook.com/reel/FBV1');
    assert.deepEqual([post.metrics.views, post.metrics.reach, post.metrics.likes, post.metrics.comments, post.metrics.shares], [5400, 4100, 100, 6, 14]);
    assert.equal(post.insights.avg_watch_s, 21.5);
    assert.deepEqual([...tokens], ['fb-user-long', 'page-tok'].filter((t) => tokens.has(t)));
    assert.ok(tokens.has('page-tok'));
    await publisher.collectFollowers();
    assert.equal((await sql`select followers_count from postroom.accounts where id = ${a.id}`)[0].followers_count, 1250);
    // never a posting target
    const p = (await import('../api/_lib/platforms/index.js')).platform('facebook');
    assert.deepEqual(p.kinds, []);
  } finally {
    for (const [k, v] of [['META_APP_ID', envBefore.id], ['META_APP_SECRET', envBefore.secret]]) { if (v == null) delete process.env[k]; else process.env[k] = v; }
    state.fb = null;
    await sql`update postroom.accounts set status = 'disconnected' where platform = 'facebook'`;
  }
});

test('fail-safe alerts: a short blip with nothing due stays quiet; a long one names the cause when the PC is back', { skip }, async () => {
  const failsafe = await import('../api/_lib/failsafe.js');
  const core2 = await import('../api/_lib/core.js');
  await sql`update postroom.posts set status = 'cancelled' where status in ('scheduled', 'processing')`;
  await core2.kvSet('failsafe_state', { offline: false });
  const notes = [];
  const notifyFn = async (n) => { notes.push(n); };
  // 4 minutes quiet, nothing due: logged, no phone alert, and none when it's back
  await sql`update postroom.kv set updated_at = now() - interval '4 minutes' where key = 'host_heartbeat'`;
  assert.equal((await failsafe.failsafeTick({ notifyFn })).host, 'offline');
  assert.equal(notes.length, 0, 'no alert for a 4-minute blip');
  await failsafe.heartbeat('pc');
  await failsafe.failsafeTick({ notifyFn });
  assert.equal(notes.length, 0, 'no back-online alert either');
  const [ev] = await sql`select message from postroom.events where message like 'PC back online%' order by at desc limit 1`;
  assert.ok(ev, 'but it is logged');
  // 12 minutes quiet: one alert; back online names the cause the PC saved
  await sql`update postroom.kv set updated_at = now() - interval '12 minutes' where key = 'host_heartbeat'`;
  await failsafe.failsafeTick({ notifyFn });
  await failsafe.failsafeTick({ notifyFn });
  assert.equal(notes.filter((n) => /offline/.test(n.title)).length, 1);
  await core2.kvSet('pc_outage', { since: new Date(Date.now() - 12 * 60e3).toISOString(), until: new Date().toISOString(), cause: 'the PC was asleep' });
  await failsafe.heartbeat('pc');
  await failsafe.failsafeTick({ notifyFn });
  const back = notes.find((n) => /back online/.test(n.title));
  assert.match(back.body, /because the PC was asleep/);
  delete process.env.POSTROOM_FAILSAFE;
});

test('database: a dropped connection is retried on fresh connections; a real query error is not', { skip }, async () => {
  const core2 = await import('../api/_lib/core.js');
  let n = 0;
  const r = await core2.withDb(async () => { n++; if (n === 1) throw Object.assign(new Error('write CONNECTION_DESTROYED pooler:6543'), { code: 'CONNECTION_DESTROYED' }); return core2.db()`select 1 as one`; });
  assert.equal(r[0].one, 1);
  assert.equal(n, 2);
  let m = 0;
  await assert.rejects(core2.withDb(async () => { m++; throw Object.assign(new Error('syntax error'), { code: '42601' }); }));
  assert.equal(m, 1, 'not retried');
  assert.ok(core2.isNetBlip(new Error('Network error reaching graph.facebook.com (fetch failed: ECONNRESET)')));
  assert.ok(!core2.isNetBlip(new Error('Instagram: The user cannot be accessed')));
});

test('publishing locks: a run that lost its lock can neither undo nor overwrite the run that took over; waits and edits are safe', { skip }, async () => {
  const [acct] = await sql`select id from postroom.accounts where username = 'brand.one'`;
  await sql`update postroom.accounts set status = 'active' where id = ${acct.id}`;
  const mk = async (extra = {}) => (await sql`insert into postroom.posts ${sql({ account_id: acct.id, platform: 'instagram', kind: 'reel', caption: 'lock test',
    media_ids: ['00000000-0000-0000-0000-0000000000f1'], status: 'processing', scheduled_at: new Date(), approved_at: new Date(), processing_started_at: new Date(), ...extra })} returning *`)[0];

  // 1. the cloud took the post over (its lock): the PC's late error handling changes nothing
  const p1 = await mk({ lock_owner: 'cloud-run', locked_until: new Date(Date.now() + 5 * 60e3) });
  const out = await publisher.handleError({ ...p1, lock_owner: 'pc-run' }, Object.assign(new Error('fetch failed'), { transient: true }));
  assert.equal(out, 'handed over');
  const [r1] = await sql`select lock_owner, locked_until, attempts from postroom.posts where id = ${p1.id}`;
  assert.equal(r1.lock_owner, 'cloud-run');
  assert.ok(r1.locked_until, 'the cloud keeps its lock');
  assert.equal(r1.attempts, 0);

  // 2. a run whose lock was taken mid-upload stops at its next save instead of writing over the other's progress
  const p2 = await mk({ lock_owner: 'someone-else', locked_until: new Date(Date.now() + 5 * 60e3) });
  await assert.rejects(publisher.advance({ ...p2, lock_owner: 'stale-run' }, Date.now() + 60000), (e) => e.lockLost === true);

  // 3. stuck = no progress for 6 hours: a long deliberate wait that just ended is not stuck; a silent one is
  const old = new Date(Date.now() - 8 * 3600e3);
  const waited = await mk({ processing_started_at: old, next_attempt_at: new Date(Date.now() + 3600e3) });
  const stuck = await mk({ processing_started_at: old });
  await sql`update postroom.posts set updated_at = ${old} where id in (${waited.id}, ${stuck.id})`;
  await publisher.tick({ budgetMs: 1000, publishOnly: true });
  assert.equal((await sql`select status from postroom.posts where id = ${waited.id}`)[0].status, 'processing');
  assert.equal((await sql`select status from postroom.posts where id = ${stuck.id}`)[0].status, 'failed');

  // 4. an edit can't land while the publisher holds the post
  const p4 = (await sql`insert into postroom.posts ${sql({ account_id: acct.id, platform: 'instagram', kind: 'reel', caption: 'edit race',
    media_ids: ['00000000-0000-0000-0000-0000000000f1'], status: 'scheduled', scheduled_at: new Date(Date.now() + 3600e3), approved_at: new Date(),
    locked_until: new Date(Date.now() + 5 * 60e3), lock_owner: 'pc-run' })} returning *`)[0];
  await assert.rejects(posts.updatePost(p4.id, { caption: 'new words' }), (e) => e.status === 409);
  assert.equal((await sql`select caption from postroom.posts where id = ${p4.id}`)[0].caption, 'edit race');

  // 5. Retry keeps an Instagram container that may already be live (the "published" reply was lost)
  const p5 = await mk({ status: 'failed', upload: sql.json({ stage: 'processing', container_id: 'cont-lost', src: 'pc' }) });
  await posts.retryPost(p5.id);
  const [r5] = await sql`select upload from postroom.posts where id = ${p5.id}`;
  assert.equal(r5.upload.container_id, 'cont-lost', 'checked again, not posted twice');

  await sql`update postroom.posts set status = 'cancelled', locked_until = null where id in (${p1.id}, ${p2.id}, ${waited.id}, ${p4.id}, ${p5.id})`;
});

test('typical range: a post is judged against the middle half of its format on the same page', { skip }, async () => {
  const an = await import('../api/_lib/analytics.js');
  assert.equal(an.vsTypical(5000, { n: 3, p25: 1, p50: 2, p75: 3 }), null, 'needs 5 earlier posts');
  assert.deepEqual(an.vsTypical(9000, { n: 12, p25: 2000, p50: 3000, p75: 4000 }), { ratio: 3, band: 'above' });
  assert.equal(an.vsTypical(3500, { n: 12, p25: 2000, p50: 3000, p75: 4000 }).band, 'typical');
  assert.equal(an.vsTypical(900, { n: 12, p25: 2000, p50: 3000, p75: 4000 }).band, 'below');
});

test('Facebook Page comments: new ones are collected for review (not the Page\'s own), and an approved reply posts under the comment', { skip }, async () => {
  const cr = await import('../api/_lib/commentreplies.js');
  const [a] = await sql`insert into postroom.accounts (platform, external_id, username, name, access_token_enc, status, brand)
    values ('facebook', 'PAGE9', 'page9', 'Page Nine', ${core.encrypt('page9-tok')}, 'active', ${sql.json({ name: 'Brand Nine', defaults: { comment_replies: 'review' } })})
    on conflict (platform, external_id) do update set status = 'active' returning *`;
  await sql`insert into postroom.posts (account_id, platform, kind, caption, media_ids, status, scheduled_at, published_at, approved_at, external_id, created_by)
    values (${a.id}, 'facebook', 'reel', 'A reel about jets', '{}', 'published', now() - interval '1 day', now() - interval '1 day', now(), 'FBV9', 'manual')`;
  const posted = [];
  state.fb = (p, url, method) => {
    if (p === 'FBV9/comments' && method === 'GET') return { data: [
      { id: 'FBV9_c1', message: 'How fast does it go?', created_time: '2026-12-07T10:00:00+0000', from: { id: 'U1', name: 'Asha' } },
      { id: 'FBV9_c2', message: 'Thanks all!', created_time: '2026-12-07T10:05:00+0000', from: { id: 'PAGE9', name: 'Page Nine' } },
    ] };
    if (p === 'FBV9_c1/comments' && method === 'POST') { posted.push(url.searchParams.get('access_token') || 'tok'); return { id: 'FBV9_c1_r1' }; }
    return null;
  };
  try {
    const r = await cr.pollFacebookComments();
    assert.equal(r.page9, 1, 'one new comment; the Page\'s own is left out');
    assert.equal((await cr.pollFacebookComments()).page9, 0, 'stored once');
    const [c] = await sql`select * from postroom.ig_comments where comment_id = 'FBV9_c1'`;
    assert.equal(c.platform, 'facebook');
    assert.equal(c.username, 'Asha');
    const sent = await cr.sendCommentReply(c.id, 'Around 2,000 km/h at full speed!');
    assert.equal(sent.reply_status, 'sent');
    assert.equal(sent.reply_external_id, 'FBV9_c1_r1');
    assert.equal(posted.length, 1);
  } finally {
    state.fb = null;
    await sql`update postroom.accounts set status = 'disconnected' where id = ${a.id}`;
  }
});

test('comments: clear chosen ones or all waiting (by brand); replied ones are never touched', { skip }, async () => {
  const cr = await import('../api/_lib/commentreplies.js');
  const [a] = await sql`select id from postroom.accounts where username = 'brand.one'`;
  await sql`update postroom.accounts set status = 'active', brand = ${sql.json({ name: 'Brand One' })} where id = ${a.id}`;
  const mk = async (id, status) => (await sql`insert into postroom.ig_comments (account_id, platform, comment_id, text, reply_status)
    values (${a.id}, 'instagram', ${id}, 'hi', ${status}) returning id`)[0].id;
  const c1 = await mk('clr1', 'draft'), c2 = await mk('clr2', null), c3 = await mk('clr3', 'needs_you'), sent = await mk('clr4', 'sent');
  assert.equal((await cr.clearComments({ ids: [c1] })).cleared, 1);
  assert.equal((await sql`select reply_status from postroom.ig_comments where id = ${c1}`)[0].reply_status, 'skipped');
  await assert.rejects(cr.clearComments({}), (e) => e.status === 400);
  assert.equal((await cr.clearComments({ all: true, brand: 'Someone Else' })).cleared, 0, 'other brand untouched');
  assert.equal((await cr.clearComments({ all: true, platform: 'youtube' })).cleared >= 0, true);
  assert.equal((await sql`select reply_status from postroom.ig_comments where id = ${c2}`)[0].reply_status, null, 'a YouTube-only clear leaves Instagram comments');
  const inbox2 = await import('../api/_lib/inbox.js');
  assert.ok((await inbox2.listComments({ platform: 'instagram', account_id: a.id })).every((x) => x.account_id === a.id && (x.platform || 'instagram') === 'instagram'));
  const r = await cr.clearComments({ all: true, brand: 'Brand One' });
  assert.ok(r.cleared >= 2);
  assert.deepEqual((await sql`select reply_status from postroom.ig_comments where id in (${c2}, ${c3}) order by comment_id`).map((x) => x.reply_status), ['skipped', 'skipped']);
  assert.equal((await sql`select reply_status from postroom.ig_comments where id = ${sent}`)[0].reply_status, 'sent', 'replied stays');
});

test('comments answered straight in Instagram/Facebook leave the queue, and Postroom never posts a second reply', { skip }, async () => {
  const cr = await import('../api/_lib/commentreplies.js');
  const [a] = await sql`insert into postroom.accounts (platform, external_id, username, name, access_token_enc, status, brand)
    values ('facebook', 'PAGE8', 'page8', 'Page Eight', ${core.encrypt('page8-tok')}, 'active', ${sql.json({ name: 'Brand Eight' })})
    on conflict (platform, external_id) do update set status = 'active' returning *`;
  const mk = async (id) => (await sql`insert into postroom.ig_comments (account_id, platform, comment_id, text, reply_status, reply_draft)
    values (${a.id}, 'facebook', ${id}, 'nice!', 'draft', 'Thank you!') returning id`)[0].id;
  const answered = await mk('FB8_c1');
  const open = await mk('FB8_c2');
  let posts = 0;
  state.fb = (p, url, method) => {
    if (p === 'FB8_c1/comments' && method === 'GET') return { data: [{ id: 'FB8_r1', message: 'Glad you liked it', created_time: '2026-12-08T09:00:00+0000', from: { id: 'PAGE8' } }] };
    if (p === 'FB8_c2/comments' && method === 'GET') return { data: [{ id: 'FB8_x', message: 'me too', from: { id: 'SOMEONE' } }] };
    if (p.endsWith('/comments') && method === 'POST') { posts++; return { id: 'new-reply' }; }
    return null;
  };
  try {
    const r = await cr.sweepRepliedElsewhere();
    assert.ok(r.marked >= 1);
    const [x] = await sql`select reply_status, reply_sent_text, reply_note from postroom.ig_comments where id = ${answered}`;
    assert.deepEqual([x.reply_status, x.reply_sent_text, x.reply_note], ['sent', 'Glad you liked it', 'Replied directly in the app']);
    assert.equal((await sql`select reply_status from postroom.ig_comments where id = ${open}`)[0].reply_status, 'draft', 'a stranger\'s reply doesn\'t count');
    // a reply made in the app after the last check is caught at Send time
    await sql`update postroom.ig_comments set reply_status = 'draft' where id = ${answered}`;
    await assert.rejects(cr.sendCommentReply(answered, 'Thank you!'), (e) => e.status === 409 && /already replied/.test(e.message));
    assert.equal(posts, 0, 'nothing posted twice');
    await cr.sendCommentReply(open, 'Thank you!');
    assert.equal(posts, 1);
  } finally {
    state.fb = null;
    await sql`update postroom.accounts set status = 'disconnected' where id = ${a.id}`;
  }
});

test('a comment the commenter deleted leaves the list with a plain message, at Send time and in the background check', { skip }, async () => {
  const cr = await import('../api/_lib/commentreplies.js');
  const [a] = await sql`insert into postroom.accounts (platform, external_id, username, name, access_token_enc, status, brand)
    values ('facebook', 'PAGE9', 'page9', 'Page Nine', ${core.encrypt('page9-tok')}, 'active', ${sql.json({ name: 'Brand Nine' })})
    on conflict (platform, external_id) do update set status = 'active' returning *`;
  const mk = async (id) => (await sql`insert into postroom.ig_comments (account_id, platform, comment_id, username, text, reply_status, reply_draft)
    values (${a.id}, 'facebook', ${id}, 'narasingh', '1 Garib Rath', 'draft', 'Number 1 right!') returning id`)[0].id;
  const del1 = await mk('FB9_gone1');
  const del2 = await mk('FB9_gone2');
  const perm = await mk('FB9_perm');
  const gone = { error: { message: "Unsupported post request. Object with ID 'x' does not exist, cannot be loaded due to missing permissions, or does not support this operation.", type: 'GraphMethodException', code: 100, error_subcode: 33 } };
  let posts = 0;
  state.fb = (p, url, method) => {
    if (p.startsWith('FB9_gone')) return gone;
    // the same words for a comment that does exist: not treated as deleted
    if (p === 'FB9_perm/comments' && method === 'POST') { posts++; return gone; }
    if (p === 'FB9_perm/comments') return { data: [] };
    if (p === 'FB9_perm') return { id: 'FB9_perm' };
    return null;
  };
  try {
    await assert.rejects(cr.sendCommentReply(del1, 'Number 1 right!'), (e) => e.status === 410 && /@narasingh deleted this comment/.test(e.message));
    assert.deepEqual(Object.values((await sql`select reply_status, reply_note from postroom.ig_comments where id = ${del1}`)[0]), ['skipped', 'Deleted by the commenter']);
    await assert.rejects(cr.sendCommentReply(perm, 'Thanks'), (e) => e.status === 502 && /does not exist/.test(e.message));
    assert.equal((await sql`select reply_status from postroom.ig_comments where id = ${perm}`)[0].reply_status, 'draft', 'still there: kept');
    const r = await cr.sweepRepliedElsewhere({ force: true });
    assert.ok(r.deleted >= 1);
    assert.equal((await sql`select reply_status from postroom.ig_comments where id = ${del2}`)[0].reply_status, 'skipped', 'the background check clears deleted ones too');
    assert.equal(posts, 1);
  } finally {
    state.fb = null;
    await sql`update postroom.accounts set status = 'disconnected' where id = ${a.id}`;
  }
});

test('X: the schema updates itself; an Instagram reel or single image gets one X copy (never carousels), carrying its approval', { skip }, async () => {
  const { ensureSchema } = await import('../api/_lib/schema.js');
  assert.deepEqual((await ensureSchema()).applied, ['accounts_platform_check: x']);
  assert.deepEqual((await ensureSchema()).applied, [], 'nothing to do the second time');
  const brand = sql.json({ name: 'Bharat Test' });
  const [ig] = await sql`insert into postroom.accounts (platform, external_id, username, access_token_enc, status, brand)
    values ('instagram', 'IGX1', 'bharattest', ${core.encrypt('t')}, 'active', ${brand}) returning *`;
  const [xa] = await sql`insert into postroom.accounts (platform, external_id, username, access_token_enc, status, brand)
    values ('x', 'X777', 'bharattest', ${core.encrypt('t')}, 'active', ${brand}) returning *`;
  await sql`insert into postroom.media (id, url, pathname, kind, content_type, size_bytes, width, height, filename)
    values ('00000000-0000-0000-0000-0000000000f9', 'https://media.test/x.jpg', 'x.jpg', 'image', 'image/jpeg', 1000, 1080, 1350, 'x.jpg')`;
  const mk = async (kind, media) => (await sql`insert into postroom.posts (account_id, platform, kind, caption, media_ids, status, scheduled_at, published_at, approved_at, external_id)
    values (${ig.id}, 'instagram', ${kind}, ${`Hook line\n\n${'lambi baat '.repeat(40)}\n\n#one #two #three`}, ${media}, 'published', now(), now(), now() - interval '1 hour', ${`ig-${kind}`}) returning *`)[0];
  const { copyToX } = await import('../api/_lib/xcopy.js');
  const writer = async () => 'Short X hook #brahmastra';
  try {
    const reel = await mk('reel', ['00000000-0000-0000-0000-0000000000f1']);
    const id = await copyToX(reel, { writer });
    const [x] = await sql`select * from postroom.posts where id = ${id}`;
    assert.deepEqual([x.platform, x.kind, x.status, x.caption, x.account_id], ['x', 'video', 'scheduled', 'Short X hook #brahmastra', xa.id]);
    assert.ok(x.approved_at, 'goes out with the Instagram approval');
    assert.equal(x.options.x_source_post, reel.id);
    assert.equal(x.options.x_end_card, undefined, 'no "Follow on X" end card (owner, 22 Dec 2026)');
    const lag = new Date(x.scheduled_at) - new Date(reel.published_at);
    assert.ok(lag >= 2 * 3600e3, `goes 2+ hours after Instagram, not the same minute (${Math.round(lag / 60000)} min)`);
    assert.notEqual(new Date(x.scheduled_at).getUTCMinutes() % 5, 0, 'at an uneven minute');
    assert.equal(await copyToX(reel, { writer }), null, 'never twice');
    assert.equal(await copyToX(await mk('carousel', ['00000000-0000-0000-0000-0000000000f9', '00000000-0000-0000-0000-0000000000f9']), { writer }), null, 'no carousels');
    const img = await mk('image', ['00000000-0000-0000-0000-0000000000f9']);
    const id2 = await copyToX(img, { approve: false, writer: async () => { throw new Error('no Claude'); } });
    const [y] = await sql`select * from postroom.posts where id = ${id2}`;
    assert.equal(y.kind, 'image');
    assert.equal(y.approved_at, null, 'a manual copy waits for Approve');
    assert.match(y.caption, /^Hook line/, 'without Claude the caption is trimmed to fit');
    assert.ok(y.caption.length <= 280);
    // the "Post on X" button in the post drawer
    const cookie = (await call('POST', 'login', { body: { password: 'pw' } })).headers['set-cookie'].split(';')[0];
    const reel2 = await mk('reel', ['00000000-0000-0000-0000-0000000000f1']);
    const b1 = await call('POST', `posts/${reel2.id}/copy-x`, { headers: { cookie } });
    assert.equal(b1.status, 200);
    assert.equal(b1.body.existed, false);
    const [z] = await sql`select * from postroom.posts where id = ${b1.body.id}`;
    assert.deepEqual([z.platform, z.status, z.approved_at], ['x', 'scheduled', null], 'the button\'s copy waits for Approve');
    assert.deepEqual((await call('POST', `posts/${reel2.id}/copy-x`, { headers: { cookie } })).body, { id: b1.body.id, existed: true }, 'a second tap opens the same copy');
    const car = await mk('carousel', ['00000000-0000-0000-0000-0000000000f9', '00000000-0000-0000-0000-0000000000f9']);
    assert.equal((await call('POST', `posts/${car.id}/copy-x`, { headers: { cookie } })).status, 400, 'no carousels on X');
    // X times: India windows 9-11 am, 12:30-1:30 pm, 7-9:30 pm, and 2 hours between X posts
    const { nextXSlot, backfillX, inXWindow } = await import('../api/_lib/xcopy.js');
    assert.equal(nextXSlot('2026-12-14T06:51:00Z').toISOString(), '2026-12-14T07:00:00.000Z', '12:21 pm → 12:30 pm');
    assert.equal(nextXSlot('2026-12-14T08:10:00Z').toISOString(), '2026-12-14T13:30:00.000Z', '1:40 pm → 7 pm');
    assert.equal(nextXSlot('2026-12-14T16:30:00Z').toISOString(), '2026-12-15T03:30:00.000Z', '10 pm → 9 am next day');
    assert.equal(nextXSlot('2026-12-14T04:00:00Z').toISOString(), '2026-12-14T04:00:00.000Z', '9:30 am is already good');
    const times = (await sql`select scheduled_at from postroom.posts where account_id = ${xa.id} and status = 'scheduled' order by scheduled_at`).map((r) => new Date(r.scheduled_at).getTime());
    assert.equal(times.length, 3);
    for (let i = 1; i < times.length; i++) assert.ok(times[i] - times[i - 1] >= 2 * 3600e3, 'two hours apart');
    for (const t of times) assert.ok(inXWindow(t), 'each inside a good window');
    // a post whose chat already made a proper X version (same cross-post) gets no copy
    const [g] = await sql`insert into postroom.posts (account_id, platform, kind, caption, media_ids, status, scheduled_at, group_id)
      values (${xa.id}, 'x', 'image', 'own X version', ${['00000000-0000-0000-0000-0000000000f9']}, 'scheduled', now() + interval '1 day', gen_random_uuid()) returning group_id`;
    const grouped = await mk('image', ['00000000-0000-0000-0000-0000000000f9']);
    await sql`update postroom.posts set group_id = ${g.group_id} where id = ${grouped.id}`;
    assert.equal(await copyToX({ ...grouped, group_id: g.group_id }, { writer }), null, 'no copy next to an own X version');
    await sql`update postroom.posts set status = 'cancelled' where group_id = ${g.group_id} and platform = 'x'`;
    await sql`update postroom.posts set status = 'cancelled' where id = ${grouped.id}`;
    // once per X account: the last 3 days' reels and single images are lined up, waiting for Approve
    const img2 = await mk('reel', ['00000000-0000-0000-0000-0000000000f1']); // only reels are lined up
    await mk('image', ['00000000-0000-0000-0000-0000000000f9']);
    const bf = await backfillX();
    assert.deepEqual(bf, [{ account: 'bharattest', copies: 1 }], 'only the one not copied yet');
    const [b] = await sql`select * from postroom.posts where account_id = ${xa.id} and options->>'x_source_post' = ${img2.id}`;
    assert.equal(b.approved_at, null);
    assert.deepEqual(await backfillX(), [], 'never again for that account');
    // a plan with Instagram and X at the same minute: X moves 2-4 hours later, into a good window, at an uneven minute
    const at = new Date(Date.now() + 3 * 86400e3);
    const plan = await posts.createPosts({ mode: 'plan', scheduled_at: at.toISOString(), media_ids: ['00000000-0000-0000-0000-0000000000f9'], caption: 'Hook line',
      targets: [{ account: 'instagram:bharattest' }, { account: 'x:bharattest' }] }, { createdBy: 'claude' });
    const px = plan.posts.find((p) => p.platform === 'x');
    const pi = plan.posts.find((p) => p.platform === 'instagram');
    assert.ok(new Date(px.scheduled_at) - new Date(pi.scheduled_at) >= 2 * 3600e3, 'X goes at least 2 hours after Instagram');
    assert.ok(inXWindow(px.scheduled_at));
  } finally {
    await sql`delete from postroom.posts where account_id in (${xa.id}, ${ig.id})`;
    await sql`update postroom.accounts set status = 'disconnected' where id in (${ig.id}, ${xa.id})`;
  }
});

test('stats: a blank or 0 from a platform never wipes a total already counted; real new numbers still come in', { skip }, async () => {
  const [xa] = await sql`insert into postroom.accounts (platform, external_id, username, access_token_enc, token_expires_at, status)
    values ('x', 'X888', 'statstest', ${core.encrypt('xa1')}, now() + interval '1 hour', 'active') returning *`;
  const [p] = await sql`insert into postroom.posts (account_id, platform, kind, caption, status, scheduled_at, published_at, approved_at, external_id, metrics)
    values (${xa.id}, 'x', 'video', 'hi', 'published', now() - interval '2 hours', now() - interval '2 hours', now(), '5551', ${sql.json({ views: 500, likes: 20, saves: 4 })}) returning *`;
  state.x = (url) => (url.pathname === '/2/tweets' ? { data: [{ id: '5551', public_metrics: { impression_count: 0, like_count: 25, reply_count: 1, retweet_count: 0, quote_count: 0 } }] } : null);
  try {
    await publisher.collectMetrics({ postIds: [p.id], force: true });
    const [after] = await sql`select metrics from postroom.posts where id = ${p.id}`;
    assert.equal(after.metrics.views, 500, 'a 0 from a bad answer keeps the old total');
    assert.equal(after.metrics.saves, 4, 'a missing number keeps the old total');
    assert.equal(after.metrics.likes, 25, 'real new numbers still come in');
  } finally {
    state.x = null;
    await sql`delete from postroom.posts where id = ${p.id}`;
    await sql`update postroom.accounts set status = 'disconnected' where id = ${xa.id}`;
  }
});

test('retries: a platform that fails every time gives up after 10 tries in total, even when each try looked like progress', { skip }, async () => {
  const [p] = await sql`insert into postroom.posts (account_id, platform, kind, caption, media_ids, status, scheduled_at, approved_at, attempts, upload, lock_owner)
    values ('00000000-0000-0000-0000-00000000000a', 'instagram', 'image', 'loop test', '{}', 'processing', now(), now(), 1,
      ${sql.json({ errors_total: 8, container_id: 'c1', stage: 'container' })}, null) returning *`;
  try {
    const e = () => new core.PlatformError('Instagram: An unknown error has occurred.', { transient: true });
    assert.match(await publisher.handleError(p, e()), /^retry/, 'the 9th failure still retries');
    const [mid] = await sql`select * from postroom.posts where id = ${p.id}`;
    assert.equal(mid.upload.errors_total, 9);
    assert.equal(await publisher.handleError(mid, e()), 'failed', 'the 10th gives up');
    const [end] = await sql`select status, error from postroom.posts where id = ${p.id}`;
    assert.equal(end.status, 'failed');
    assert.match(end.error, /gave up after 10 tries/);
  } finally {
    await sql`delete from postroom.posts where id = ${p.id}`;
  }
});

test('trend alert: India X trends + headlines, picks become phone alerts once, nothing new means no Claude call', { skip }, async () => {
  const tr = await import('../api/_lib/trends.js');
  const html = `<ol class=trend-card__list><li><span class=trend-name><a href="x" class=trend-link>#Agni6Test</a><span class=tweet-count data-count=42000>42K</span></span></li>`
    + `<li><span class=trend-name><a href="x" class=trend-link>#GrowthWith_Brand</a><span class=tweet-count data-count=""></span></span></li>`
    + `<li><span class=trend-name><a href="x" class=trend-link>#Agni6Test</a></span></li></ol><ol class=trend-card__list><li><a class=trend-link>Older</a></li></ol>`;
  assert.deepEqual(tr.parseTrends24(html), [{ name: '#Agni6Test', count: 42000 }, { name: '#GrowthWith_Brand', count: null }], 'newest snapshot only, no repeats');
  const rss = (title, src) => `<rss><channel><item><title>${title} - ${src}</title><pubDate>${new Date().toUTCString()}</pubDate><source url="https://x">${src}</source></item>`
    + `<item><title>Old story - Paper</title><pubDate>${new Date(Date.now() - 5 * 86400e3).toUTCString()}</pubDate><source url="https://x">Paper</source></item></channel></rss>`;
  assert.deepEqual(tr.parseNewsRss(rss('DRDO tests Agni-6 &amp; more', 'The Hindu')).map((n) => [n.title, n.source]), [['DRDO tests Agni-6 & more', 'The Hindu']], 'fresh headlines only, outlet split off');

  const fetchImpl = async (url) => ({ ok: true, status: 200, text: async () => (url.includes('trends24') ? html : url.includes('Agni6Test') ? rss('DRDO tests Agni-6', 'The Hindu') : rss('Brand sale', 'Ads Daily')) });
  let calls = 0;
  const picker = async (trends) => { calls++; assert.deepEqual(trends.map((t) => t.name), ['#Agni6Test', '#GrowthWith_Brand']); return [{ trend: '#Agni6Test', category: 'defence', what: 'DRDO tested Agni-6.', angle: 'Agni-6: what it can reach', sources: ['The Hindu'] }]; };
  const noon = new Date('2026-12-14T06:30:00Z'); // 12 pm IST
  await sql`delete from postroom.kv where key like 'trends:%'`;
  const r1 = await tr.checkTrends({ fetchImpl, picker, now: noon });
  assert.deepEqual(r1, { trends: 2, new: 2, picks: ['#Agni6Test'] });
  const [n] = await sql`select * from postroom.notifications where kind = 'trend' order by created_at desc limit 1`;
  assert.equal(n.title, 'Trending: #Agni6Test (42K posts)');
  assert.match(n.body, /DRDO tested Agni-6\.\nStatic idea: Agni-6: what it can reach\nSources: The Hindu/);
  const r2 = await tr.checkTrends({ fetchImpl, picker, now: new Date(noon.getTime() + 3600e3) });
  assert.deepEqual(r2, { trends: 2, new: 0, picks: [] });
  assert.equal(calls, 1, 'nothing new: no Claude call, no second alert');
  assert.deepEqual(await tr.checkTrends({ fetchImpl, picker, now: new Date('2026-12-14T20:00:00Z') }), { skipped: 'night (alerts run 7 am to 11 pm)' });
  const rep = await tr.trendReport();
  assert.equal(rep.picks_last_24h[0].trend, '#Agni6Test');
  assert.equal(rep.picks_last_24h[0].headlines[0].source, 'The Hindu');
  assert.equal(rep.latest.trends.length, 2);
  await sql`delete from postroom.notifications where kind = 'trend'`;
});

test('comments: newest first by default; oldest first or needs-you first when picked', { skip }, async () => {
  const [a] = await sql`insert into postroom.accounts (platform, external_id, username, access_token_enc, status)
    values ('instagram', 'SORT1', 'sorttest', ${core.encrypt('t')}, 'active') returning *`;
  await sql`insert into postroom.ig_comments (account_id, platform, comment_id, media_external_id, text, created_at, reply_status)
    values (${a.id}, 'instagram', 'c-old', 'm1', 'old one', now() - interval '3 days', 'draft'),
           (${a.id}, 'instagram', 'c-new', 'm1', 'new one', now() - interval '5 minutes', null),
           (${a.id}, 'instagram', 'c-mid', 'm1', 'needs you', now() - interval '1 day', 'needs_you')`;
  const { listComments } = await import('../api/_lib/inbox.js');
  const ids = async (sort) => (await listComments({ account_id: a.id, ...(sort ? { sort } : {}) })).map((c) => c.comment_id);
  assert.deepEqual(await ids(), ['c-new', 'c-mid', 'c-old']);
  assert.deepEqual(await ids('old'), ['c-old', 'c-mid', 'c-new']);
  assert.deepEqual(await ids('needs_you'), ['c-mid', 'c-new', 'c-old']);
  await sql`delete from postroom.ig_comments where account_id = ${a.id}`;
  await sql`update postroom.accounts set status = 'disconnected' where id = ${a.id}`;
});

test('phone uploads arrive in 8 MB pieces: retries and gaps resume, done joins them into the file', { skip }, async () => {
  const { Readable } = await import('node:stream');
  const fs = await import('node:fs');
  const cookie = (await call('POST', 'login', { body: { password: 'pw' } })).headers['set-cookie'].split(';')[0];
  const piece = (path, buf) => new Promise((resolve) => {
    const req = Readable.from(buf ? [buf] : []);
    Object.assign(req, { method: 'POST', url: `/api/${path}`, headers: { cookie, 'content-length': String(buf ? buf.length : 0) },
      query: { ...Object.fromEntries(new URL(`http://x/api/${path}`).searchParams), __p: path.split('?')[0] } });
    const res = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, end(b) { resolve({ status: this.statusCode, body: b ? JSON.parse(b) : null }); } };
    router(req, res);
  });
  const a = Buffer.alloc(1000, 'a'); const b = Buffer.alloc(500, 'b');
  const base = 'media/local-upload?filename=clip.mp4&upload_id=testup1';
  assert.deepEqual((await piece(`${base}&offset=0`, a)).body, { have: 1000 });
  assert.deepEqual((await piece(`${base}&offset=0`, a)).body, { have: 1000 }, 'the same piece again (a retry) is fine');
  const gap = await piece(`${base}&offset=1500`, b);
  assert.deepEqual([gap.status, gap.body.have], [409, 1000], 'a gap says where to carry on from');
  assert.deepEqual((await piece(`${base}&offset=1000`, b)).body, { have: 1500 });
  const early = await piece(`${base}&done=1&size=2000`);
  assert.equal(early.status, 409, 'not done until every byte is in');
  const done = await piece(`${base}&done=1&size=1500`);
  assert.equal(done.status, 200);
  assert.match(done.body.url, /\/dev-media\/\w+-clip\.mp4$/);
  const file = fs.readFileSync(`/var/tmp/pr-test-media/${done.body.pathname}`);
  assert.equal(file.length, 1500);
  assert.equal(file.toString('utf8', 995, 1005), 'aaaaabbbbb');
});

test('replies switched to Copy & open: Instagram/Facebook replies and DMs are not sent through the API, YouTube still is', { skip }, async () => {
  const { sendCommentReply } = await import('../api/_lib/commentreplies.js');
  const inbox = await import('../api/_lib/inbox.js');
  const [a] = await sql`insert into postroom.accounts (platform, external_id, username, access_token_enc, status)
    values ('instagram', 'LIVE1', 'livetest', ${core.encrypt('t')}, 'active') returning *`;
  const [c] = await sql`insert into postroom.ig_comments (account_id, platform, comment_id, media_external_id, text, created_at)
    values (${a.id}, 'instagram', 'c-live', 'm1', 'nice', now()) returning *`;
  process.env.META_APP_LIVE = 'false';
  try {
    await assert.rejects(sendCommentReply(c.id, 'thanks'), /switched off/);
    await assert.rejects(inbox.sendDM(a, { igsid: '123', text: 'hi' }), /switched off/);
    // Live without messaging approval: comment replies post, DMs still wait
    process.env.META_APP_LIVE = ''; process.env.META_DM_API = 'false';
    await assert.rejects(inbox.sendDM(a, { igsid: '123', text: 'hi' }), /switched off/);
    process.env.META_APP_LIVE = 'false';
    const login = await call('POST', 'login', { body: { password: 'pw' } });
    const cfg = await call('GET', 'config', { headers: { cookie: login.headers['set-cookie'].split(';')[0] } });
    assert.equal(cfg.body.meta_live, false, 'the app shows Copy & open instead of Send');
  } finally {
    process.env.META_APP_LIVE = ''; process.env.META_DM_API = '';
    await sql`delete from postroom.ig_comments where account_id = ${a.id}`;
    await sql`update postroom.accounts set status = 'disconnected' where id = ${a.id}`;
  }
});

test('X: at most 2 news statics a day; a 3rd is refused, reels are not counted, another day is fine', { skip }, async () => {
  await (await import('../api/_lib/schema.js')).ensureSchema();
  const [xa] = await sql`insert into postroom.accounts (platform, external_id, username, access_token_enc, status)
    values ('x', 'XCAP1', 'captest', ${core.encrypt('t')}, 'active') returning *`;
  const [cm] = await sql`insert into postroom.media (url, pathname, kind, content_type, size_bytes, width, height, filename)
    values ('https://media.test/c.jpg', 'c.jpg', 'image', 'image/jpeg', 1000, 1080, 1440, 'c.jpg') returning id`;
  const day = new Date(Date.now() + 3 * 86400e3).toISOString().slice(0, 10);
  const mk = (hh, d = day) => posts.createPosts({ caption: 'news', media_ids: [cm.id], scheduled_at: `${d}T${hh}:00`, targets: [{ account: xa.id, kind: 'image' }] });
  try {
    await mk('09'); await mk('13');
    await assert.rejects(mk('19'), /at most 2 news statics a day/);
    const next = new Date(Date.now() + 4 * 86400e3).toISOString().slice(0, 10);
    await mk('09', next);
  } finally {
    await sql`delete from postroom.posts where account_id = ${xa.id}`;
    await sql`update postroom.accounts set status = 'disconnected' where id = ${xa.id}`;
  }
});

test('X paused (spam label): approved X posts wait, no automatic copies, new X posts refused; captions never @mention', { skip }, async () => {
  await (await import('../api/_lib/schema.js')).ensureSchema();
  const { fitForX } = await import('../api/_lib/platforms/x.js');
  assert.equal(fitForX('Big news from @isro today 🚀\nSources: PIB\n#isro #space #india'), 'Big news from isro today 🚀\nSources: PIB\n#isro', 'no @mentions, one hashtag');
  const [xa] = await sql`insert into postroom.accounts (platform, external_id, username, access_token_enc, status)
    values ('x', 'XPAUSE1', 'pausetest', ${core.encrypt('t')}, 'active') returning *`;
  const [m] = await sql`insert into postroom.media (url, pathname, kind, content_type, size_bytes, width, height, filename)
    values ('https://media.test/p.jpg', 'p.jpg', 'image', 'image/jpeg', 1000, 1080, 1440, 'p.jpg') returning id`;
  const [p] = await sql`insert into postroom.posts (account_id, platform, kind, caption, media_ids, status, scheduled_at, approved_at)
    values (${xa.id}, 'x', 'image', 'hi', ${[m.id]}, 'scheduled', now() - interval '1 minute', now()) returning *`;
  process.env.X_PAUSED = 'true';
  try {
    await publisher.tick({ budgetMs: 20000, publishOnly: true });
    const [after] = await sql`select status, upload from postroom.posts where id = ${p.id}`;
    assert.equal(after.status, 'scheduled', 'waits while X is paused');
    await assert.rejects(posts.createPosts({ caption: 'x', media_ids: [m.id], scheduled_at: 'now', targets: [{ account: xa.id, kind: 'image' }] }), /X posting is paused/);
    const { copyToX } = await import('../api/_lib/xcopy.js');
    assert.equal(await copyToX({ platform: 'instagram', kind: 'reel', id: p.id }), null, 'no automatic copies');
  } finally {
    process.env.X_PAUSED = '';
    await sql`delete from postroom.posts where account_id = ${xa.id}`;
    await sql`update postroom.accounts set status = 'disconnected' where id = ${xa.id}`;
  }
});

test('X: a 3rd news static due today is cancelled at posting time, not posted (videos still go)', { skip }, async () => {
  await (await import('../api/_lib/schema.js')).ensureSchema();
  const [xa] = await sql`insert into postroom.accounts (platform, external_id, username, access_token_enc, status)
    values ('x', 'XCAP2', 'captest2', ${core.encrypt('t')}, 'active') returning *`;
  const [m] = await sql`insert into postroom.media (url, pathname, kind, content_type, size_bytes, width, height, filename)
    values ('https://media.test/q.jpg', 'q.jpg', 'image', 'image/jpeg', 1000, 1080, 1440, 'q.jpg') returning id`;
  for (let i = 0; i < 2; i++) {
    await sql`insert into postroom.posts (account_id, platform, kind, caption, media_ids, status, scheduled_at, published_at, approved_at, external_id)
      values (${xa.id}, 'x', 'image', 'done', ${[m.id]}, 'published', now() - interval '1 hour', now() - interval '1 hour', now(), ${`pub${i}`})`;
  }
  const [third] = await sql`insert into postroom.posts (account_id, platform, kind, caption, media_ids, status, scheduled_at, approved_at)
    values (${xa.id}, 'x', 'image', 'third', ${[m.id]}, 'scheduled', now() - interval '1 minute', now()) returning *`;
  try {
    await publisher.tick({ budgetMs: 20000, publishOnly: true });
    const [r] = await sql`select status, note from postroom.posts where id = ${third.id}`;
    assert.deepEqual([r.status, r.note], ['cancelled', 'Over the daily X limit (2 news posts a day)']);
  } finally {
    await sql`delete from postroom.posts where account_id = ${xa.id}`;
    await sql`update postroom.accounts set status = 'disconnected' where id = ${xa.id}`;
  }
});

test('the PC never posts or runs background work: a due post is left for the server', { skip }, async () => {
  const failsafe = await import('../api/_lib/failsafe.js');
  const [a] = await sql`insert into postroom.accounts (platform, external_id, username, access_token_enc, status)
    values ('instagram', 'IGPC1', 'pctest', ${core.encrypt('t')}, 'active') returning id`;
  const [p] = await sql`insert into postroom.posts (account_id, platform, kind, caption, media_ids, status, scheduled_at, approved_at)
    values (${a.id}, 'instagram', 'image', 'due', ${['00000000-0000-0000-0000-0000000000f1']}, 'scheduled', now() - interval '1 minute', now()) returning id`;
  const real = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...real, value: 'win32' });
  try {
    assert.equal((await publisher.tick({ budgetMs: 60000, publishOnly: true })).standby, true);
    assert.equal((await publisher.housekeeping()).standby, true);
    assert.equal((await publisher.longJobs()).standby, true);
    assert.match((await failsafe.backupUpcomingMedia()).skipped, /server/, 'and it never downloads the videos to back them up');
    const [r] = await sql`select status, locked_until, lock_owner from postroom.posts where id = ${p.id}`;
    assert.deepEqual([r.status, r.locked_until, r.lock_owner], ['scheduled', null, null], 'not even claimed');
    process.env.POSTROOM_PC_WORKS = 'on';
    assert.equal(core.standbyPc(), false, 'can be switched back on for a time without a server');
  } finally {
    delete process.env.POSTROOM_PC_WORKS;
    Object.defineProperty(process, 'platform', real);
    await sql`delete from postroom.posts where id = ${p.id}`;
    await sql`update postroom.accounts set status = 'disconnected' where id = ${a.id}`;
  }
  assert.equal(core.standbyPc(), false, 'the Linux server always works');
});

test('posted videos are cleaned from the server: only when every post using them is out, preview kept, never-posted kept', { skip }, async () => {
  const { cleanPostedVideos } = await import('../api/_lib/publisher.js');
  const [acct] = await sql`select id from postroom.accounts where platform = 'instagram' order by id limit 1`;
  const dir = '/var/tmp/pr-test-media';
  fs.mkdirSync(dir, { recursive: true });
  const ids = { old: '00000000-0000-0000-0000-0000000000c1', fresh: '00000000-0000-0000-0000-0000000000c2', upcoming: '00000000-0000-0000-0000-0000000000c3', never: '00000000-0000-0000-0000-0000000000c4' };
  await sql`delete from postroom.posts where caption = 'Cleanup test'`;
  await sql`delete from postroom.media where id = any(${Object.values(ids)}::uuid[])`;
  for (const [k, id] of Object.entries(ids)) {
    fs.writeFileSync(`${dir}/cl-${k}.mp4`, Buffer.alloc(4096, 1));
    fs.writeFileSync(`${dir}/cl-${k}.jpg`, Buffer.alloc(100, 1));
    await sql`insert into postroom.media (id, url, pathname, kind, content_type, size_bytes, filename, poster_url)
      values (${id}, ${`https://app.test/dev-media/cl-${k}.mp4`}, ${`cl-${k}.mp4`}, 'video', 'video/mp4', 4096, ${`cl-${k}.mp4`}, ${`https://app.test/dev-media/cl-${k}.jpg`})`;
  }
  const post = (media, status, at) => sql`insert into postroom.posts (account_id, platform, kind, caption, media_ids, status, scheduled_at, published_at)
    values (${acct.id}, 'instagram', 'reel', 'Cleanup test', ${[media]}::uuid[], ${status}, ${at}, ${status === 'published' ? at : null})`;
  const daysAgo = (d) => new Date(Date.now() - d * 86400e3);
  await post(ids.old, 'published', daysAgo(8));
  await post(ids.fresh, 'published', daysAgo(3)); // posted 3 days ago: kept until 7 days have passed
  await post(ids.upcoming, 'published', daysAgo(3));
  await post(ids.upcoming, 'scheduled', daysAgo(-1)); // the same video still has a post to go out
  try {
    const dry = await cleanPostedVideos({ dryRun: true });
    assert.equal(dry.deleted, 0);
    assert.ok(fs.existsSync(`${dir}/cl-old.mp4`), 'a dry run deletes nothing');
    const r = await cleanPostedVideos({});
    assert.ok(r.deleted >= 1);
    assert.ok(!fs.existsSync(`${dir}/cl-old.mp4`), 'posted 8 days ago: deleted');
    assert.ok(fs.existsSync(`${dir}/cl-old.jpg`), 'its preview picture stays for the post card');
    for (const k of ['fresh', 'upcoming', 'never']) assert.ok(fs.existsSync(`${dir}/cl-${k}.mp4`), `${k} is kept`);
    const [m] = await sql`select deleted_at from postroom.media where id = ${ids.old}`;
    assert.ok(m.deleted_at);
    // leftovers: a video file nothing points at (older than 2 days) goes; a fresh one and a live one stay
    fs.writeFileSync(`${dir}/cl-orphan.mp4`, Buffer.alloc(4096, 1));
    fs.utimesSync(`${dir}/cl-orphan.mp4`, daysAgo(3), daysAgo(3));
    fs.writeFileSync(`${dir}/cl-orphan-new.mp4`, Buffer.alloc(4096, 1));
    fs.utimesSync(`${dir}/cl-never.mp4`, daysAgo(3), daysAgo(3));
    const o = await cleanPostedVideos({ orphans: true });
    assert.ok(o.orphan_files >= 1);
    assert.ok(!fs.existsSync(`${dir}/cl-orphan.mp4`), 'old leftover deleted');
    assert.ok(fs.existsSync(`${dir}/cl-orphan-new.mp4`) && fs.existsSync(`${dir}/cl-never.mp4`), 'new leftovers and library videos stay');
    assert.ok(o.kept_files.in_library >= 1 && o.kept_files.new >= 1, 'it reports why files were kept');
    fs.rmSync(`${dir}/cl-orphan-new.mp4`, { force: true });
    // a failed post keeps its file for a week (it may be retried); after that the leftover goes
    for (const k of ['failold', 'failnew']) {
      fs.writeFileSync(`${dir}/cl-${k}.mp4`, Buffer.alloc(4096, 1));
      fs.utimesSync(`${dir}/cl-${k}.mp4`, daysAgo(10), daysAgo(10));
    }
    for (const [k, d] of [['failold', 10], ['failnew', 2]]) {
      await sql`insert into postroom.posts (account_id, platform, kind, caption, status, scheduled_at, options, updated_at)
        values (${acct.id}, 'instagram', 'reel', 'Cleanup test', 'failed', ${daysAgo(d)}, ${sql.json({ file: `cl-${k}.mp4` })}, ${daysAgo(d)})`;
    }
    const f = await cleanPostedVideos({ orphans: true });
    assert.ok(!fs.existsSync(`${dir}/cl-failold.mp4`), 'failed 10 days ago: its leftover is deleted');
    assert.ok(fs.existsSync(`${dir}/cl-failnew.mp4`), 'failed 2 days ago: kept for a retry');
    assert.ok(f.kept_files.for_posts >= 1);
    const { lastCleanup } = await import('../api/_lib/publisher.js');
    assert.ok(lastCleanup?.at && lastCleanup.kept_files, 'the health check can show the last cleanup');
    fs.rmSync(`${dir}/cl-failnew.mp4`, { force: true });
    const now0 = await cleanPostedVideos({ hours: 0 });
    assert.ok(now0.deleted >= 1);
    assert.ok(!fs.existsSync(`${dir}/cl-fresh.mp4`), 'hours: 0 cleans everything posted');
    assert.ok(fs.existsSync(`${dir}/cl-upcoming.mp4`) && fs.existsSync(`${dir}/cl-never.mp4`));
  } finally {
    await sql`delete from postroom.posts where caption = 'Cleanup test'`;
    await sql`delete from postroom.media where id = any(${Object.values(ids)}::uuid[])`;
  }
});

test('comments by video: the same reel on every app is one video; list, counts, drafts and clearing can be limited to it', { skip }, async () => {
  const cr = await import('../api/_lib/commentreplies.js');
  const { listComments, commentVideos } = await import('../api/_lib/inbox.js');
  const br = await import('../api/_lib/briefs.js');
  const kit = { name: 'Vid Brand', defaults: { comment_replies: 'review' } };
  const acct = {};
  for (const pf of ['instagram', 'youtube', 'facebook']) {
    [acct[pf]] = await sql`insert into postroom.accounts (platform, external_id, username, access_token_enc, status, brand)
      values (${pf}, ${`VID-${pf}`}, ${`vid.${pf}`}, ${core.encrypt('t')}, 'active', ${sql.json(kit)}) returning *`;
  }
  const group = '00000000-0000-4000-8000-0000000000aa';
  const mk = async (pf, ext, caption, hoursAgo, extra = {}) => (await sql`insert into postroom.posts (account_id, platform, kind, caption, title, status, external_id, group_id, published_at, scheduled_at)
    values (${acct[pf].id}, ${pf}, ${pf === 'youtube' ? 'short' : 'reel'}, ${caption}, ${extra.title || null}, 'published', ${ext}, ${extra.group || null}, now() - ${hoursAgo} * interval '1 hour', now() - ${hoursAgo} * interval '1 hour') returning id`)[0].id;
  const long = 'x'.repeat(600);
  const drone = await mk('instagram', 'VD1', `Yeh drone kya karta hai? 🇮🇳 | (3D Animation)\n${long}\nAap 10 mein se kitne number doge?`, 20, { group });
  await mk('youtube', 'VD2', 'A different first line for YouTube', 20, { group, title: 'VIKRA drone explained #shorts' });
  await mk('facebook', 'VD3', 'Yeh drone kya karta hai? 🇮🇳 | (3D Animation)\n\nsame caption', 19.9); // read back from the Page: no group
  const train = await mk('instagram', 'VT1', 'Red signal par train kyun chali? 🚦', 10);
  let n = 0;
  const say = (pf, ext, text, status = null) => sql`insert into postroom.ig_comments (account_id, platform, comment_id, media_external_id, text, reply_status, created_at)
    values (${acct[pf].id}, ${pf}, ${`vid-c${++n}`}, ${ext}, ${text}, ${status}, now() - interval '1 hour')`;
  await say('instagram', 'VD1', '10/10'); await say('facebook', 'VD3', '8'); await say('youtube', 'VD2', 'nice');
  await say('instagram', 'VT1', 'Gate signal'); await say('instagram', 'VT1', 'Green', 'needs_you');
  await say('instagram', 'GONE', 'on a post Postroom does not have');
  try {
    const f = { review: true, brand: 'Vid Brand' };
    const vids = await commentVideos(f);
    assert.deepEqual(vids.filter((v) => !v.key.startsWith('m:')).map((v) => [v.key, v.title, v.count, v.needs_you]),
      [[train, 'Red signal par train kyun chali? 🚦', 2, 1], [drone, 'Yeh drone kya karta hai? 🇮🇳', 3, 0]], 'newest video first; one entry for all three apps');
    const loose = vids.find((v) => v.key.startsWith('m:'));
    assert.equal(loose.count, 1, 'a comment on an unknown post still has its own group');
    const only = async (video) => (await listComments({ ...f, video })).map((c) => c.text).sort();
    assert.deepEqual(await only(drone), ['10/10', '8', 'nice']);
    assert.deepEqual(await only(loose.key), ['on a post Postroom does not have']);
    assert.deepEqual(await only('00000000-0000-4000-8000-00000000dead'), [], 'an unknown video shows nothing, never everything');
    assert.ok((await listComments(f)).filter((c) => ['10/10', '8', 'nice'].includes(c.text)).every((c) => c.video_key === drone && c.video_title === 'Yeh drone kya karta hai? 🇮🇳'));
    // study view: words per video, no names, and never another brand's or our own comments
    await sql`insert into postroom.ig_comments (account_id, platform, comment_id, media_external_id, username, text, created_at) values (${acct.instagram.id}, 'instagram', 'vid-own', 'VT1', 'vid.instagram', 'our own line', now())`;
    const study = await (await import('../api/_lib/inbox.js')).commentsByVideo({ brand: 'Vid Brand' });
    await sql`delete from postroom.ig_comments where comment_id = 'vid-own'`;
    const t = study.find((v) => v.title.startsWith('Red signal'));
    assert.equal(t.count, 2); assert.deepEqual([...t.comments].sort(), ['Gate signal', 'Green']);
    assert.equal(study.reduce((x, v) => x + v.count, 0), 6); assert.ok(!('username' in t));
    // through the app's own address
    const cookie = (await call('POST', 'login', { body: { password: 'pw' } })).headers['set-cookie'].split(';')[0];
    const viaApp = await call('GET', 'inbox/comments/videos?review=true&brand=Vid%20Brand', { headers: { cookie } });
    assert.equal(viaApp.body.length, vids.length);

    // what the reply writer reads: only this video's comments, its brief, and the caption to its very end
    await br.saveBrief([drone], 'WATCHED: VIKRA rams the enemy drone', 'watched');
    let prompt = '';
    const ask = async (p) => { prompt = p; return { replies: [...p.matchAll(/^- (C\d+) \[/gm)].map((m) => ({ ref: m[1], action: 'reply', reply: `Reply ${m[1]}`, note: '' })) }; };
    assert.deepEqual(await cr.draftAllWaiting({ video: drone, ask }), { drafted: 3, waiting: 3 });
    assert.match(prompt, /WATCHED: VIKRA rams the enemy drone/);
    assert.match(prompt, /10 mein se kitne number doge\?/, 'the question at the end of a long caption is there (it was cut at 500 characters)');
    assert.match(prompt, /C1 \[\w+\] on V1 /);
    assert.doesNotMatch(prompt, /Gate signal/);
    assert.equal((await sql`select count(*)::int as n from postroom.ig_comments where account_id = ${acct.instagram.id} and media_external_id = 'VT1' and reply_status = 'draft'`)[0].n, 0, 'the other video is untouched');

    // the owner's words beat the plan's, the plan's beat what Claude saw; empty puts the earlier one back
    await br.saveBrief([drone], 'PLAN: script', 'plan');
    assert.equal((await br.videoBrief(drone)).about, 'PLAN: script');
    const saved = await call('POST', 'inbox/comments/video-brief', { headers: { cookie }, body: { video: drone, about: 'OWNER: 4 km range' } });
    assert.equal(saved.body.source, 'owner');
    assert.equal((await cr.draftAllWaiting({ video: drone, redo: true, ask })).drafted, 3, 'waiting suggestions are written again');
    assert.match(prompt, /OWNER: 4 km range/);
    assert.doesNotMatch(prompt, /PLAN: script/);
    assert.equal((await br.setVideoBrief(drone, '')).about, 'PLAN: script');

    assert.equal((await cr.clearComments({ all: true, video: drone })).cleared, 3);
    assert.equal((await commentVideos(f)).find((v) => v.key === train).count, 2, 'clearing one video leaves the others');
    assert.equal((await cr.clearComments({ all: true, video: '00000000-0000-4000-8000-00000000dead' })).cleared, 0, 'an unknown video clears nothing');
  } finally {
    const ids = Object.values(acct).map((a) => a.id);
    await sql`delete from postroom.ig_comments where account_id = any(${ids}::uuid[])`;
    await sql`delete from postroom.posts where account_id = any(${ids}::uuid[])`;
    await sql`delete from postroom.accounts where id = any(${ids}::uuid[])`;
  }
});

test('video briefs: Claude goes through the frames once per video, before it goes out; a planned one is left alone', { skip }, async () => {
  const fs = await import('node:fs');
  const { execFileSync } = await import('node:child_process');
  const { LOCAL_DIR } = await import('../api/_lib/storage.js');
  const br = await import('../api/_lib/briefs.js');
  const wasStorage = process.env.STORAGE;
  process.env.STORAGE = 'local';
  const dir = LOCAL_DIR();
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=108x192:rate=10:duration=3', `${dir}/brief-test.mp4`]);
  const [a] = await sql`insert into postroom.accounts (platform, external_id, username, access_token_enc, status, brand)
    values ('instagram', 'BRIEF1', 'brieftest', ${core.encrypt('t')}, 'active', ${sql.json({ name: 'Brief Brand', defaults: { comment_replies: 'review' } })}) returning id`;
  const [m] = await sql`insert into postroom.media (url, pathname, kind, content_type, size_bytes) values ('http://x/dev-media/brief-test.mp4', 'brief-test.mp4', 'video', 'video/mp4', 1000) returning id`;
  const mk = async (caption, mins, approved = true) => (await sql`insert into postroom.posts (account_id, platform, kind, caption, status, scheduled_at, approved_at, media_ids)
    values (${a.id}, 'instagram', 'reel', ${caption}, 'scheduled', now() + ${mins} * interval '1 minute', ${approved ? new Date() : null}, array[${m.id}]::uuid[]) returning id`)[0].id;
  const soon = await mk('Brief soon', 60), planned = await mk('Brief planned', 50), later = await mk('Brief later', 600), notOk = await mk('Brief not approved', 40, false);
  try {
    await br.saveBrief([planned], 'the script', 'plan');
    const seen = [];
    const ask = async ({ prompt, sheets }) => { seen.push({ prompt, sheets }); return { summary: 'A test clip', says: 'hello', facts: ['3 seconds'], quiz: '', careful: '' }; };
    let failed = 0;
    assert.equal((await br.makeBriefs({ limit: 5, ask: async () => { failed++; throw new Error('Claude is busy'); } })).failed, 1);
    assert.deepEqual(await br.makeBriefs({ limit: 5, ask }), { made: 0, failed: 0, waiting: 0 }, 'after a failure it waits before trying again');
    await sql`update postroom.video_briefs set updated_at = now() - interval '11 minutes' where post_id = ${soon}`;
    assert.equal((await br.makeBriefs({ limit: 5, ask })).made, 1);
    assert.equal(failed, 1);
    assert.equal(seen.length, 1, 'only the approved video going out soon that had no brief');
    assert.match(seen[0].prompt, /Brief soon/);
    assert.ok(seen[0].sheets.length >= 1 && Buffer.from(seen[0].sheets[0], 'base64').subarray(0, 2).toString('hex') === 'ffd8', 'real JPEG frames');
    assert.match((await br.briefOf([soon])).about, /In short: A test clip[\s\S]*- 3 seconds/);
    assert.equal((await br.briefOf([planned])).source, 'plan');
    assert.equal(await br.briefOf([later, notOk]), null);
    assert.equal((await br.makeBriefs({ limit: 5, ask })).made, 0, 'once per video');
    const health = await call('GET', 'health');
    assert.ok(health.body.video_briefs?.at && health.body.video_briefs.made === 0, 'the last run shows in the health check');
  } finally {
    await sql`delete from postroom.posts where account_id = ${a.id}`;
    await sql`delete from postroom.media where id = ${m.id}`;
    await sql`delete from postroom.accounts where id = ${a.id}`;
    fs.rmSync(`${dir}/brief-test.mp4`, { force: true });
    if (wasStorage === undefined) delete process.env.STORAGE; else process.env.STORAGE = wasStorage;
  }
});

test('create_plan keeps `about` for the comment replies, and asks for it when a video comes without one', { skip }, async () => {
  const br = await import('../api/_lib/briefs.js');
  const [a] = await sql`insert into postroom.accounts (platform, external_id, username, access_token_enc, status, brand)
    values ('instagram', 'ABOUT1', 'abouttest', ${core.encrypt('t')}, 'active', ${sql.json({ name: 'About Brand' })}) returning id`;
  const [m] = await sql`insert into postroom.media (url, pathname, kind, content_type, size_bytes, width, height, duration_s) values ('http://x/dev-media/about.mp4', 'about.mp4', 'video', 'video/mp4', 1000, 1080, 1920, 30) returning id`;
  const tool = async (name, args) => {
    const r = await call('POST', 'mcp/mcpkey', { body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } });
    assert.ok(!r.body.result?.isError, JSON.stringify(r.body));
    return JSON.parse(r.body.result.content[0].text);
  };
  const plan = (caption, about) => tool('create_plan', { title: 'About test', posts: [{ media_ids: [m.id], caption, scheduled_at: new Date(Date.now() + 86400e3).toISOString(), targets: [{ account: a.id }], ...(about ? { about } : {}) }] });
  try {
    const withIt = await plan('With', 'Script: G means gate');
    assert.doesNotMatch(withIt.next, /without/);
    const [p1] = await sql`select id from postroom.posts where account_id = ${a.id} and caption = 'With'`;
    assert.deepEqual(await br.briefOf([p1.id]).then((b) => [b.about, b.source]), ['Script: G means gate', 'plan']);
    assert.match((await plan('Without')).next, /1 video\(s\) came without `about`: call video_brief/);
    const [p2] = await sql`select id from postroom.posts where account_id = ${a.id} and caption = 'Without'`;
    assert.equal((await tool('video_brief', { post_id: p2.id })).about, null);
    assert.equal((await tool('video_brief', { post_id: p2.id, about: 'Added later' })).about, 'Added later');
  } finally {
    await sql`delete from postroom.posts where account_id = ${a.id}`;
    await sql`delete from postroom.media where id = ${m.id}`;
    await sql`delete from postroom.accounts where id = ${a.id}`;
  }
});

test('MCP: list_posts shows followers per post; post_insights leaves out the brand kit and raw repeats but keeps the curve', { skip }, async () => {
  const [a] = await sql`insert into postroom.accounts (platform, external_id, username, access_token_enc, status, brand)
    values ('facebook', 'SLIM1', 'slimtest', ${core.encrypt('t')}, 'active', ${sql.json({ name: 'Slim Brand', notes: 'LONG KIT' })}) returning id`;
  const graph = Object.fromEntries(Array.from({ length: 41 }, (_, i) => [i, 1 - i / 50]));
  const [p] = await sql`insert into postroom.posts ${sql({ account_id: a.id, platform: 'facebook', kind: 'reel', caption: 'Slim', status: 'published', scheduled_at: new Date(), published_at: new Date(),
    metrics: sql.json({ views: 1000 }), insights: sql.json({ follows: 7, avg_watch_s: 20, total_watch_s: 20000, fb_detail: { post_video_retention_graph: graph } }) })} returning id`;
  const tool = async (name, args) => {
    const r = await call('POST', 'mcp/mcpkey', { body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } });
    assert.ok(!r.body.result?.isError, JSON.stringify(r.body));
    return JSON.parse(r.body.result.content[0].text);
  };
  try {
    const row = (await tool('list_posts', { platform: 'facebook' })).find((x) => x.id === p.id);
    assert.deepEqual([row.follows, row.avg_watch_s, row.metrics.views], [7, 20, 1000]);
    const out = await tool('post_insights', { id: p.id });
    assert.equal(out.post.insights.follows, 7);
    assert.equal(out.post.account.username, 'slimtest');
    assert.doesNotMatch(JSON.stringify(out), /LONG KIT|post_video_retention_graph|metrics_history/);
    assert.ok(out.growth.watch?.curves?.length || out.growth.watch?.avg_s === 20, 'the watch numbers stay');
  } finally {
    await sql`delete from postroom.posts where account_id = ${a.id}`;
    await sql`delete from postroom.accounts where id = ${a.id}`;
  }
});

test('Review tables (db/022): a cut, shots, a panel and notes are saved and read back; running the file again changes nothing', { skip }, async () => {
  const dir = fs.mkdtempSync('/var/tmp/pr-review-');
  const was = Object.fromEntries(['REVIEW_ROOTS', 'REVIEW_PUSH', 'REVIEW_PREMAKE', 'REVIEW_PROXY'].map((k) => [k, process.env[k]]));
  Object.assign(process.env, { REVIEW_ROOTS: dir, REVIEW_PUSH: 'off', REVIEW_PREMAKE: 'off', REVIEW_PROXY: 'off' });
  const rv = await import('../api/_lib/review.js');
  const [idea] = await sql`insert into postroom.plan_ideas (title, brand) values ('Review idea', 'Review Brand') returning id`;
  try {
    for (const f of ['v1.mp4', 'v2.mp4', 'after.jpg']) fs.writeFileSync(`${dir}/${f}`, 'x');
    const shots = [{ key: 'S1', name: 'Hook', start: 0, end: 2.704, vo: 'Red signal' }, { key: 'S2', start: 2.704, end: 59.133333 }];
    const words = [{ w: 'Red', s: 0.5, e: 1.144 }, { w: 'signal', s: 1.144, e: 1.829 }];
    const v1 = await rv.addVersion({ film: 'rv-film', title: 'Review film', brand: 'Review Brand', idea_id: idea.id, folder: dir, file: 'v1.mp4', label: 'rough', shots, words });
    assert.deepEqual([v1.film, v1.version.n, v1.shots.saved], ['rv-film', 1, 2], 'a new film is made with its first cut');

    let f = await rv.filmDetail('rv-film');
    assert.equal(f.status, 'active'); assert.equal(f.idea.id, idea.id); assert.deepEqual(f.words, words); assert.deepEqual(f.versions[0].words, words);
    assert.deepEqual(f.shots.map((s) => [s.key, s.start_s, s.end_s, s.status, s.locked]), [['S1', 0, 2.704, 'review', false], ['S2', 2.704, 59.133333, 'review', false]], 'times come back as exact numbers');

    // a locked shot keeps its timing when the next cut moves it
    assert.ok((await rv.updateShot(f.shots[0].id, { locked: true, status: 'approved' })).locked_at);
    const v2 = await rv.addVersion({ film: 'rv-film', file: 'v2.mp4', shots: [{ ...shots[0], end: 3 }, { ...shots[1], start: 3 }] });
    assert.equal(v2.version.n, 2); assert.deepEqual(v2.shots.held_locked.map((h) => h.key), ['S1']);

    const panel = await rv.savePanel('rv-film', { shot_key: 'S1', vo: 'Lamp', start_s: 0.5, end_s: 2.5 });
    assert.deepEqual([panel.idx, panel.start_s, panel.end_s, panel.created_by], [1, 0.5, 2.5, 'owner']);
    assert.equal((await rv.savePanel('rv-film', { idx: 1.5 })).idx, 1.5, 'a panel fits between two others');
    const note = await rv.addNote('rv-film', { t: 1.2, text: 'Too late here', attachments: [{ url: 'https://example.test/ref' }] });
    assert.deepEqual([note.status, note.target, note.shot_key, note.t, note.transcript_status, note.version_id], ['new', 'frame', 'S1', 1.2, 'none', v2.version.id]);
    const onPanel = await rv.addNote('rv-film', { target: 'panel', panel_id: panel.id, text: 'Bigger lamp' });
    await rv.replyNote({ id: note.id, reply: 'Moved earlier', status: 'fixed', media: { kind: 'after', file: 'after.jpg', t: 1 }, notify: false });
    assert.equal((await rv.ownerNote(note.id, { status: 'rejected', why: 'Still late' })).log.length, 3);
    const open = await rv.listNotes({ film: 'rv-film' });
    assert.deepEqual(open.map((n) => [n.id, n.version, n.panel?.vo]), [[note.id, 'v2', undefined], [onPanel.id, 'v2', 'Lamp']]);
    assert.equal(open[0].reply_media[0].file, `${dir}/after.jpg`); assert.equal(open[0].shot.locked, true);
    assert.equal((await rv.listFilms()).find((x) => x.slug === 'rv-film').open, 2);

    // every other value the app writes is allowed too: the owner's tick, work in progress, voice notes being written out
    for (const target of ['shot', 'word', 'film']) assert.equal((await rv.addNote('rv-film', { target, text: 'x' })).target, target);
    assert.equal((await rv.replyNote({ id: onPanel.id, reply: 'On it', status: 'fixing' })).status, 'fixing');
    assert.ok((await rv.ownerNote(note.id, { status: 'approved' })).decided_at);
    assert.equal((await rv.updateShot(f.shots[1].id, { status: 'changes' })).status, 'changes');
    for (const st of ['pending', 'done', 'failed']) await sql`update postroom.review_notes set transcript = 'x', transcript_status = ${st} where id = ${note.id}`;
    await sql`update postroom.review_versions set duration_s = 59.133333 where id = ${v1.version.id}`;
    assert.equal((await rv.filmDetail('rv-film')).versions.find((v) => v.n === 1).duration_s, 59.133333);

    // the caption look is empty until the owner saves one, and saving it leaves the word clock alone
    await rv.saveFilm({ slug: 'rv-film', captions: { preset: 'bold', y: 0.5 } });
    f = await rv.filmDetail('rv-film');
    assert.equal(f.captions.preset, 'bold'); assert.deepEqual(f.words, words);

    const tables = ['review_films', 'review_versions', 'review_shots', 'review_panels', 'review_notes'];
    const all = async () => JSON.stringify([
      await sql`select table_name, column_name, data_type, is_nullable, column_default from information_schema.columns where table_schema = 'postroom' and table_name = any(${tables}) order by 1, ordinal_position`,
      await sql`select indexdef from pg_indexes where schemaname = 'postroom' and tablename = any(${tables}) order by 1`,
      await sql`select conrelid::regclass::text as t, conname, pg_get_constraintdef(oid) as d from pg_constraint where conrelid::regclass::text = any(${tables.map((t) => `postroom.${t}`)}) order by 1, 2`,
      ...await Promise.all(tables.map((t) => sql.unsafe(`select * from postroom.${t} order by id`)))]);
    const before = await all();
    await sql.unsafe(fs.readFileSync(new URL('../db/022_review.sql', import.meta.url), 'utf8'));
    assert.equal(await all(), before, 'the second run changes nothing');

    // deleting a Planner idea keeps its film, deleting a panel keeps the note about it; deleting a film takes everything along
    await sql`delete from postroom.plan_ideas where id = ${idea.id}`;
    assert.equal((await rv.filmDetail('rv-film')).idea_id, null);
    await rv.deletePanel(panel.id);
    assert.equal((await rv.filmDetail('rv-film')).notes.find((n) => n.id === onPanel.id).panel_id, null);
    // voice notes: written down on the server; a failed one is tried again while its note still waits
    fs.writeFileSync(`${dir}/voice-a.webm`, 'x');
    const [vn] = await sql`insert into postroom.review_notes (film_id, version_id, target, voice, transcript_status, status) select id, ${v2.version.id}, 'film', ${`${dir}/voice-a.webm`}, 'failed', 'new' from postroom.review_films where slug = 'rv-film' returning id`;
    const heardAs = async () => (await sql`select transcript, transcript_status from postroom.review_notes where id = ${vn.id}`)[0];
    await rv.rehearNotes({ write: async () => { throw new Error('no ears'); } });
    assert.deepEqual({ ...await heardAs() }, { transcript: null, transcript_status: 'failed' });
    assert.equal((await rv.rehearNotes({ write: async (file, lang) => ({ text: ` ${file.endsWith('voice-a.webm')} ${lang} ` }) })).tried, 1);
    assert.deepEqual({ ...await heardAs() }, { transcript: 'true auto', transcript_status: 'done' });

    // deleting finished films: not while a note waits, only files the film names, and none another film uses
    fs.writeFileSync(`${dir}/source.blend`, 'x');
    await rv.addVersion({ film: 'rv-other', title: 'Other', folder: dir, file: 'v1.mp4' });
    assert.match((await rv.deleteFilms({ films: ['rv-film'] })).films[0].skipped, /still waiting/);
    await sql`update postroom.review_notes set status = 'approved' where film_id = (select id from postroom.review_films where slug = 'rv-film')`;
    const plan = (await rv.deleteFilms({ films: '["rv-film"]', dryRun: true })).films[0];
    assert.deepEqual([plan.kept_shared, plan.cuts], [1, ['v2.mp4']]); assert.ok(fs.existsSync(`${dir}/v2.mp4`), 'looking deletes nothing');
    await assert.rejects(rv.deleteFilms({ films: [] }), /Which films/); await assert.rejects(rv.deleteFilms({ films: ['rv-none'] }), /No review film/);
    await rv.deleteFilms({ films: ['rv-film', 'rv-film'] });
    assert.deepEqual(['v1.mp4', 'v2.mp4', 'after.jpg', 'voice-a.webm', 'source.blend'].map((x) => fs.existsSync(`${dir}/${x}`)), [true, false, false, false, true]);
    assert.equal((await rv.listFilms({ status: 'all' })).filter((x) => x.slug.startsWith('rv-')).map((x) => x.slug).join(), 'rv-other');
    await sql`delete from postroom.review_films where slug = 'rv-other'`;
    for (const t of tables.slice(1)) assert.equal((await sql.unsafe(`select count(*)::int as n from postroom.${t}`))[0].n, 0, t);
  } finally {
    await sql`delete from postroom.review_films where slug in ('rv-film', 'rv-other')`;
    await sql`delete from postroom.plan_ideas where id = ${idea.id}`;
    for (const [k, v] of Object.entries(was)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('live posts: YouTube text is changed on YouTube (everything else kept), the other apps say how, Claude can\'t, and the saved copy follows', { skip }, async () => {
  const live = await import('../api/_lib/livepost.js');
  const brand = sql.json({ name: 'Live Edit' });
  const acct = async (platform, ext, scopes) => (await sql`insert into postroom.accounts (platform, external_id, username, access_token_enc, refresh_token_enc, token_expires_at, status, brand, scopes, meta)
    values (${platform}, ${ext}, ${`live-${platform}`}, ${core.encrypt('t')}, ${core.encrypt('r')}, now() + interval '30 days', 'active', ${brand}, ${scopes}, ${sql.json({ login: 'unified' })}) returning *`)[0];
  const yt = await acct('youtube', 'UCLIVE', 'youtube.upload youtube.readonly youtube.force-ssl');
  const ig = await acct('instagram', 'IGLIVE', 'instagram_basic');
  const x = await acct('x', 'XLIVE', 'tweet.read');
  const post = async (a, o) => (await sql`insert into postroom.posts ${sql({ account_id: a.id, platform: a.platform, kind: 'reel', caption: 'Purana caption', status: 'published', media_ids: [],
    scheduled_at: new Date(), published_at: new Date(), external_id: `${a.platform}-live`, permalink: 'https://example.test/p', options: sql.json({ privacy: 'public', tags: ['a', 'b'] }), ...o })} returning *`)[0];
  try {
    const desc = 'Line one\n\n#train\n\n▶ Previous video: Old one https://youtu.be/old';
    state.ytText = { id: 'youtube-live', snippet: { title: 'Train colours', description: desc, tags: ['a', 'b'], categoryId: '27', defaultLanguage: 'hi', defaultAudioLanguage: 'hi' } };
    const p = await post(yt, { kind: 'short', title: 'Train colours', caption: 'Line one\n\n#train' });

    const t = await live.liveText(p.id);
    assert.deepEqual([t.editable, t.title, t.caption, t.tags], [true, 'Train colours', desc, ['a', 'b']]);
    assert.equal((await posts.getPost(p.id)).caption, 'Line one\n\n#train', 'our own "Previous video" line is not a change');
    const base = { title: t.title, caption: t.caption, tags: t.tags };

    // nothing touched: YouTube isn't written to
    state.ytTextPut = null;
    assert.deepEqual((await live.editLive(p.id, { title: t.title, caption: t.caption, tags: ['a', ' b '], base })).changed, []);
    assert.equal(state.ytTextPut, null);

    // through the app's own address: only the title changes, the rest goes back exactly as it was
    const r = await call('PATCH', `posts/${p.id}/live`, { headers: { cookie: core.sessionCookie().split(';')[0] }, body: { title: ' Train colours 2 ', caption: t.caption, tags: ['a', 'b'], base } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(r.body.changed, ['title']);
    assert.deepEqual(state.ytTextPut, { id: 'youtube-live', snippet: { title: 'Train colours 2', description: desc, tags: ['a', 'b'], categoryId: '27', defaultLanguage: 'hi', defaultAudioLanguage: 'hi' } });
    let row = await posts.getPost(p.id);
    assert.deepEqual([row.title, row.caption, row.status, row.options.privacy, row.options.tags], ['Train colours 2', 'Line one\n\n#train', 'published', 'public', ['a', 'b']]);
    assert.ok(row.events.some((e) => /Changed on YouTube \(title\) by app/.test(e.message)));

    // someone changed the description in YouTube Studio meanwhile: that field is refused, another field still saves and keeps it
    state.ytText.snippet = { ...state.ytText.snippet, description: 'Studio text' };
    await assert.rejects(live.editLive(p.id, { title: 'Train colours 2', caption: 'mine', tags: ['a', 'b'], base: { ...base, title: 'Train colours 2' } }), /description was changed on YouTube/);
    await live.editLive(p.id, { title: 'Train colours 2', caption: t.caption, tags: '#rail, trains, rail', base: { ...base, title: 'Train colours 2' } });
    assert.deepEqual([state.ytText.snippet.description, state.ytText.snippet.tags], ['Studio text', ['rail', 'trains']]);

    // tags nobody touched stay as they are, even with a #; a title-only save leaves the saved caption alone
    state.ytText.snippet = { ...state.ytText.snippet, tags: ['#shorts', 'india'], description: `${desc}\n\n#Shorts` };
    const kept = (await posts.getPost(p.id)).caption;
    assert.deepEqual((await live.editLive(p.id, { title: 'Train colours 3', caption: `${desc}\n\n#Shorts`, tags: '#shorts, india', base: { title: 'Train colours 2', caption: `${desc}\n\n#Shorts`, tags: ['#shorts', 'india'] } })).changed, ['title']);
    assert.deepEqual(state.ytText.snippet.tags, ['#shorts', 'india']);
    assert.equal((await posts.getPost(p.id)).caption, kept);

    // YouTube's rules, and who may do it
    await assert.rejects(live.editLive(p.id, { title: '' }), /needs a title/);
    await assert.rejects(live.editLive(p.id, { title: 'x'.repeat(101) }), /101 characters/);
    await assert.rejects(live.editLive(p.id, { caption: 'a < b' }), /can't contain/);
    await assert.rejects(live.editLive(p.id, { title: 'By Claude' }, { by: 'claude' }), /Only the owner/);
    await assert.rejects(posts.updatePost(p.id, { caption: 'x' }, { by: 'claude' }), /Only the owner can change it/);
    await sql`update postroom.accounts set scopes = 'youtube.upload youtube.readonly' where id = ${yt.id}`;
    assert.match((await live.liveText(p.id)).how, /Reconnect/);

    // Instagram: read what is live (its missing @ is not a change), never pretend to save
    const q = await post(ig, { caption: 'Hello @someone' });
    state.fb = (path) => (path === 'instagram-live' ? { caption: state.igCaption } : null);
    state.igCaption = 'Hello someone';
    let l = await live.liveText(q.id);
    assert.deepEqual([l.editable, l.caption], [false, 'Hello @someone']);
    assert.match(l.how, /paste it in Instagram/);
    state.igCaption = 'Hello, new words';
    l = await live.liveText(q.id);
    assert.equal(l.caption, 'Hello, new words');
    row = await posts.getPost(q.id);
    assert.equal(row.caption, 'Hello, new words');
    assert.ok(row.events.some((e) => /caption was changed on Instagram/.test(e.message)));
    await assert.rejects(live.editLive(q.id, { caption: 'x' }), /paste it in Instagram/);

    // X is never read for this (every read costs money); a post that isn't out yet has nothing live
    const z = await post(x, { kind: 'video' });
    assert.match((await live.liveText(z.id)).how, /its own app/);
    const d = await post(ig, { status: 'draft', external_id: null, permalink: null });
    await assert.rejects(live.liveText(d.id), /isn't live yet/);
  } finally {
    state.fb = null; state.ytText = null; state.igCaption = null;
    await sql`delete from postroom.posts where account_id in (${yt.id}, ${ig.id}, ${x.id})`;
    await sql`delete from postroom.accounts where id in (${yt.id}, ${ig.id}, ${x.id})`;
  }
});

test('watch time: YouTube and Facebook curves in seconds, an Instagram reel borrows its copies\' curve, and a missing one says why', { skip }, async () => {
  const { postGrowth } = await import('../api/_lib/insights.js');
  const brand = sql.json({ name: 'Watch Test' });
  const ids = {};
  for (const platform of ['instagram', 'youtube', 'facebook', 'x']) {
    ids[platform] = (await sql`insert into postroom.accounts (platform, external_id, username, access_token_enc, status, brand, scopes)
      values (${platform}, ${`W-${platform}`}, ${`w-${platform}`}, ${core.encrypt('t')}, 'active', ${brand}, 'yt-analytics.readonly') returning id`)[0].id;
  }
  const [m] = await sql`insert into postroom.media (url, pathname, kind, duration_s) values ('https://x.test/w.mp4', 'w.mp4', 'video', 60) returning id`;
  const at = new Date(Date.now() - 6 * 86400e3);
  const post = async (platform, o) => (await sql`insert into postroom.posts ${sql({ account_id: ids[platform], platform, kind: 'reel', caption: 'Indian trains itne colours mein kyun? | (3D Explained)', status: 'published',
    media_ids: [], scheduled_at: at, published_at: at, external_id: `w-${platform}-${Math.random()}`, ...o })} returning id`)[0].id;
  const watch = async (id) => (await postGrowth(id)).watch;
  try {
    // flat to 0:03 (2 of 40 steps), then down; it stops at step 38 because nobody got further
    const graph = Object.fromEntries(Array.from({ length: 39 }, (_, i) => [i, i < 3 ? 1 : Math.round((0.9 - i * 0.02) * 1000) / 1000]));
    const fb = await post('facebook', { insights: sql.json({ avg_watch_s: 24, total_watch_s: 7200, replays: 5, fb_detail: { post_video_retention_graph: graph } }) });
    const ig = await post('instagram', { media_ids: [m.id], insights: sql.json({ avg_watch_s: 30, total_watch_s: 31896952, skip_rate: 27.3 }) });

    let w = await watch(fb);
    assert.deepEqual([w.length_s, w.avg_s, w.avg_pct, w.total_s, w.replays, w.unit, w.note], [60, 24, 40, 7200, 5, 's', null], 'the length comes from the copy we uploaded to Instagram');
    assert.equal(w.curves.length, 1);
    assert.deepEqual([w.curves[0].own, w.curves[0].points[0], w.curves[0].points[3], w.curves[0].points.at(-1)], [true, [0, 100], [3, 100], [57, 14]]);
    assert.equal(w.curves[0].half_at, 30);

    const yt = await post('youtube', { kind: 'short', title: 'Indian trains itne colours mein kyun?', media_ids: [m.id], retention: sql.json([[0.01, 1.14], [0.5, 0.8], [0.52, 0.6], [1, 0.2]]), insights: sql.json({ avg_watch_s: 40, avg_view_pct: 67.3, watch_min: 22054 }) });
    w = await watch(yt);
    assert.deepEqual([w.avg_pct, w.total_s, w.curves.length, w.curves[0].points[0], w.curves[0].points.at(-1), w.note], [67.3, 22054 * 60, 1, [0, 114], [60, 20], null]);
    assert.equal(w.curves[0].drop.from, 30, 'the steep part is found');

    w = await watch(ig);
    assert.deepEqual([w.avg_pct, w.total_s, w.curves.map((c) => [c.platform, c.own]), w.note], [50, 31896952, [['youtube', false], ['facebook', false]], null]);

    // a longer cut with the same title lends nothing
    await sql`update postroom.posts set media_ids = '{}', upload = '{"duration_s":480}'::jsonb where id = ${yt}`;
    assert.deepEqual((await watch(ig)).curves.map((c) => c.platform), ['facebook']);

    // nothing to borrow, nothing yet, not a video
    const alone = await post('instagram', { caption: 'Kuch bilkul alag video hai yeh', insights: sql.json({ avg_watch_s: 12.5 }) });
    w = await watch(alone);
    assert.deepEqual([w.length_s, w.avg_pct, w.curves], [null, null, []]);
    assert.match(w.note, /View insights/);
    const fresh = await post('youtube', { caption: 'Naya video abhi abhi aaya hai', published_at: new Date() });
    assert.match((await watch(fresh)).note, /1 to 2 days/);
    await sql`update postroom.accounts set scopes = 'youtube.upload' where id = ${ids.youtube}`;
    assert.match((await watch(fresh)).note, /Reconnect/);
    assert.match((await watch(await post('x', { kind: 'video' }))).note, /X charges/);
    assert.equal(await watch(await post('instagram', { kind: 'image' })), null);
  } finally {
    await sql`delete from postroom.posts where account_id = any(${Object.values(ids)}::uuid[])`;
    await sql`delete from postroom.accounts where id = any(${Object.values(ids)}::uuid[])`;
    await sql`delete from postroom.media where id = ${m.id}`;
  }
});

test('a reel Instagram can\'t process keeps its trial setting and first comment; options saved as a list are put back', { skip }, async () => {
  const { PLATFORMS } = await import('../api/_lib/platforms/index.js');
  const [a] = await sql`insert into postroom.accounts (platform, external_id, username, access_token_enc, status, scopes, meta)
    values ('instagram', 'IGOPT', 'opts', ${core.encrypt('t')}, 'active', 'instagram_basic', ${sql.json({ login: 'unified' })}) returning *`;
  const add = async (options, status) => (await sql`insert into postroom.posts ${sql({ account_id: a.id, platform: 'instagram', kind: 'reel', caption: 'x', status, media_ids: [], scheduled_at: new Date(), options: sql.json(options) })} returning *`)[0];
  try {
    const post = await add({ trial: 'manual', first_comment: 'Hi' }, 'processing');
    state.fb = (path) => (path === 'BADC' ? { status_code: 'ERROR', status: 'Error: Media upload has failed with error code 2207077' } : null);
    await assert.rejects(PLATFORMS.instagram.step({ post, account: a, token: 't', media: [{ kind: 'video', url: 'https://x.test/a.mp4' }], cover: null, upload: { stage: 'processing', container_id: 'BADC' }, save: async () => {} }), /Instagram-safe copy/);
    await new Promise((r) => setTimeout(r, 200));
    const [after] = await sql`select options, jsonb_typeof(options) as t from postroom.posts where id = ${post.id}`;
    assert.equal(after.t, 'object');
    assert.deepEqual([after.options.trial, after.options.first_comment], ['manual', 'Hi']);

    // the reel of 29 Dec 2026, as it was saved
    const broken = await add([{ trial: 'manual', first_comment: 'Welcome' }, '{"ig_safe":"pending"}', { ig_safe: 'done' }, '{"ig_safe":"pending"}', { ig_safe: 'done' }], 'published');
    const { ensureSchema } = await import('../api/_lib/schema.js');
    assert.deepEqual((await ensureSchema()).applied, ['post options: 1 repaired']);
    assert.deepEqual((await sql`select options from postroom.posts where id = ${broken.id}`)[0].options, { trial: 'manual', first_comment: 'Welcome', ig_safe: 'done' });
    assert.deepEqual((await ensureSchema()).applied, []);
  } finally {
    state.fb = null;
    await sql`delete from postroom.posts where account_id = ${a.id}`;
    await sql`delete from postroom.accounts where id = ${a.id}`;
  }
});

test('algorithm brain: guesses from earlier reels only, scored against the real numbers; script check with advice', { skip }, async () => {
  const br = await import('../api/_lib/brain.js');
  const [a] = await sql`insert into postroom.accounts (platform, external_id, username, access_token_enc, status, brand)
    values ('instagram', 'BRAIN1', 'ourbrain', ${core.encrypt('t')}, 'active', ${sql.json({ name: 'Brain Brand' })}) returning id`;
  const day = (d) => new Date(Date.now() - d * 86400e3);
  const mk = (i, d, insights = { skip_rate: 20 + i, avg_watch_s: 25 }) => ({ account_id: a.id, platform: 'instagram', kind: 'reel', caption: `Reel-${i}-title\nsecret #tag`, status: 'published', scheduled_at: day(d), published_at: day(d), metrics: sql.json({ reach: 100000 - i * 1000, likes: 50 }), insights: sql.json(insights) });
  const ids = (await sql`insert into postroom.posts ${sql(Array.from({ length: 16 }, (_, i) => mk(i, 20 - i)))} returning id`).map((r) => r.id);
  const asked = [], learned = [];
  const ask = async (content, kind) => {
    const text = content.at(-1).text;
    if (kind === 'advice') return { out: { good: ['g'], risks: [{ line: 'l', problem: 'p', fix: 'f' }], first_lines: ['a', 'b', 'c', 'd'] }, model: 'fake' };
    if (kind === 'learn') { learned.push(text); return { out: { rules: [{ rule: `Rule ${learned.length}`, points: -4, reels: 3 }], notes: [{ reel: 1, note: 'Because.' }, { reel: 99, note: 'nobody' }] }, model: 'fake' }; }
    asked.push(text);
    const n = Number(/THE NEW REEL\nReel-(\d+)/.exec(text)?.[1] ?? 3);
    if (n === 12 && !ask.failed) { ask.failed = true; throw new Error('busy'); }
    return { out: { skip: 20 + n, pass_chance: 20, reach: 100000 - n * 1000, reach_low: 200000, reach_high: 5, why: 'w', like: ask.like || [99], topic: 'railways', angle: 'why colours', same_topic: [2, 1], watch: 30, look: { known: 9, odd: 3, motion: 4, bright: 50, clear: 6 } }, model: 'fake' };
  };
  try {
    await assert.rejects(br.checkScript({ brand: 'Brain Brand', script: 'too short' }, { ask }), /full script/);
    assert.deepEqual(await br.startTest({ brand: 'Brain Brand' }), { brand: 'Brain Brand', reels: 8 });
    await assert.rejects(br.startTest({ brand: 'Brain Brand' }), /already running/);
    const r = await br.brainTick({ ask, deadline: Date.now() + 120000 });
    assert.deepEqual([r.guessed, r.failed], [8, 1], 'a failed guess is tried again');
    for (const t of asked) {
      const n = Number(/THE NEW REEL\nReel-(\d+)/.exec(t)[1]);
      const seen = [...t.split('THE NEW REEL')[0].matchAll(/^#\d+ Reel-(\d+)-/gm)].map((m) => Number(m[1]));
      assert.deepEqual(seen, Array.from({ length: n }, (_, i) => i), 'only the reels before it');
      assert.ok(!t.split('THE NEW REEL')[1].includes(`reached ${100000 - n * 1000}`), 'its own result is never in the question');
    }
    let o = await br.overview({ brand: 'Brain Brand' });
    // the rules grow in the order the reels went out: 8 reels first, then one more result before each next guess
    assert.equal(learned.filter((t) => /no rules yet/.test(t)).length, 2, 'once for the test, once for real');
    assert.match(learned[1], /Rule 1 \(-4 points, 3 reels\)[\s\S]*#1 Reel-8-title[\s\S]*REAL: skipped 28%[\s\S]*GUESSED: skip 28%/);
    assert.ok(!/Reel-9-/.test(learned[1]), 'only results that were in');
    assert.match(asked.at(-1), /learned about the skip rate[\s\S]*Rule \d/);
    assert.equal(o.rules.length, 1);
    assert.equal(o.guesses.find((g) => g.title === 'Reel-9-title').note, 'Because.');
    assert.equal(o.testing, 0);
    assert.equal(o.score.reels, 8);
    assert.equal(o.score.skip_pairs, 100);
    assert.equal(o.score.reach_pairs, 100);
    assert.equal(o.score.skip_miss, 0);
    assert.equal(o.score.close, 8);
    assert.equal(o.score.hook_right, 8);
    assert.equal(o.score.saw_video, 0);
    assert.equal(o.guesses[0].real.reach, 85000);
    assert.ok(o.guesses[0].guess.reach_low <= o.guesses[0].guess.reach && o.guesses[0].guess.reach_high >= o.guesses[0].guess.reach);
    assert.equal(o.guesses[0].guess.like.length, 0, 'numbers that are not a past reel are dropped');
    // a reel that just went out is guessed once, and only counts when it is a day old
    await sql`insert into postroom.posts ${sql(mk(16, 0.1))}`;
    assert.equal((await br.brainTick({ ask, deadline: Date.now() + 120000 })).guessed, 1);
    assert.equal((await br.brainTick({ ask, deadline: Date.now() + 120000 })).guessed, 0);
    o = await br.overview({ brand: 'Brain Brand' });
    assert.equal(o.score.reels, 8);
    assert.deepEqual([o.guesses[0].mode, o.guesses[0].real], ['live', null]);
    // a script check with the finished video: its first seconds and those of past reels are shown; the most similar reels pull the guess
    const [v] = await sql`insert into postroom.media (url, pathname, kind, content_type, size_bytes, duration_s, filename) values ('https://x.example/a.mp4', 'a.mp4', 'video', 'video/mp4', 5, 55, 'a.mp4') returning id`;
    await sql`update postroom.posts set media_ids = ${[v.id]} where id = ${ids[2]}`;
    ask.like = [1, 1, 3];
    let pictures = 0;
    const look = async (content, kind) => { if (kind === 'guess') pictures = content.filter((x) => x.type === 'image').length; return ask(content, kind); };
    const c = await br.checkScript({ brand: 'brain brand', title: 'New one', script: 'Red signal par bhi train kyun chal padi? Yeh galti nahi, rule hai.', media_id: v.id }, { ask: look, strip: async () => Buffer.from('jpg') });
    assert.equal(c.guess.skip, 22, 'half the guess (23), half the similar reels (20 and 22)');
    assert.equal(c.guess.saw_video, true);
    assert.equal(pictures, 1, 'the new video; the past reel could not be read here');
    assert.deepEqual([c.guess.topic, c.guess.angle, c.guess.look.bright, c.guess.watch], ['railways', 'why colours', 10, 27.5]);
    assert.deepEqual(c.guess.same_topic.map((r) => r.skip), [20, 21], 'every past reel on the topic, lowest skip first');
    // overall patterns from studying other reels: in the question for every guess, never a page name or a link
    await assert.rejects(br.savePatterns({ brand: 'brain brand', patterns: ['as @somepage does'] }), /no page names/);
    assert.deepEqual(await br.savePatterns({ brand: 'brain brand', patterns: ['Daylight beats  night.', ''] }), { brand: 'Brain Brand', patterns: 1 });
    await assert.rejects(br.savePatterns({ brand: 'brain brand', patterns: 'not a list' }), /as a list/);
    assert.equal((await br.savePatterns({ brand: 'brain brand', patterns: '["Daylight beats night."]' })).patterns, 1, 'a list sent as text');
    let saw = '';
    const pat = await br.checkScript({ brand: 'brain brand', title: 'New one', script: 'Red signal par bhi train kyun chal padi? Yeh galti nahi, rule hai.' }, { ask: async (content, kind) => { if (kind === 'guess') saw = content.at(-1).text; return ask(content, kind); } });
    assert.match(saw, /Overall patterns[\s\S]*- Daylight beats night\.[\s\S]*THE NEW REEL/);
    assert.deepEqual((await br.overview({ brand: 'Brain Brand' })).patterns, ['Daylight beats night.']);
    await br.removeCheck(pat.id);
    assert.equal((await br.savePatterns({ brand: 'Brain Brand', patterns: [] })).patterns, 0);
    assert.equal(await core.kvGet('brain:patterns:Brain Brand'), null);
    // the checklist: with the video, the skip rate is worked out from plain answers; the older guess is kept next to it
    await assert.rejects(br.saveWeights({ brand: 'brain brand', weights: { base: 30, step: { nonsense: 5 } } }), /not a question/);
    await assert.rejects(br.saveWeights({ brand: 'brain brand', weights: 'x' }), /as an object/);
    assert.deepEqual(await br.saveWeights({ brand: 'brain brand', weights: JSON.stringify({ base: 30, step: { dark: 10, big: -5 }, reels: 40, miss: 4.5 }) }), { brand: 'Brain Brand', weights: 2 });
    const S0 = 'Red signal par bhi train kyun chal padi? Yeh galti nahi, rule hai.';
    let lists = 0;
    const facts = async (content, kind) => { if (kind !== 'checklist') return ask(content, kind); lists++; assert.ok(!/RESULT|skipped/.test(content.at(-1).text), 'no real numbers in the question'); return { out: { dark: 2, big: 1 } }; };
    const cl = await br.checkScript({ brand: 'brain brand', script: S0, media_id: v.id }, { ask: facts, strip: async () => Buffer.from('jpg') });
    assert.deepEqual([cl.guess.skip, cl.guess.method, cl.guess.similar_skip, cl.guess.tested.reels], [34.5, 'checklist', 22, 40]);
    assert.equal(cl.guess.why, 'Keeps people: one big object. Loses people: a dark picture.');
    const noVideo = await br.checkScript({ brand: 'brain brand', script: S0 }, { ask: facts });
    assert.deepEqual([noVideo.guess.skip, noVideo.guess.method, lists], [22, undefined, 1], 'the script alone cannot answer the picture questions');
    const down = await br.checkScript({ brand: 'brain brand', script: S0, media_id: v.id }, { ask: async (content, kind) => { if (kind === 'checklist') throw new Error('busy'); return ask(content, kind); }, strip: async () => Buffer.from('jpg') });
    assert.equal(down.guess.skip, 22, 'the older way when the checklist fails');
    for (const x of [cl, noVideo, down]) await br.removeCheck(x.id);
    assert.equal((await br.saveWeights({ brand: 'brain brand', weights: {} })).weights, 0);
    // the measured predictor: the video is measured and written down, every number comes with its reasons, and new reels teach it
    const MODEL = { features: [['light', 100, 20], ['q_dark', 0, 1], ['cap_tags', 0, 2]], weights: { skip: { light: -0.1, q_dark: 0.1 }, watched: { light: 0.05 }, reach: { cap_tags: 0.1 } }, spread: { skip: 0.3, watched: 0.3, reach: 1 }, score: { mid: 0, sd: 0.3 }, tested: { skip: { own: 68 } }, reels: 90 };
    await assert.rejects(br.saveWeights({ brand: 'brain brand', weights: { model: { features: [] } } }), /list of signals/);
    assert.deepEqual(await br.saveWeights({ brand: 'brain brand', weights: JSON.stringify({ model: MODEL }) }), { brand: 'Brain Brand', signals: 3, numbers: ['skip', 'watched', 'reach'] });
    // the watch curve's patterns are saved on their own and stay when a new model comes
    const CURVE = { base: -6, slow: 0, start: 3, filler: 1, ask: 1.5, follow: 2.5, notes: ['The follow line ends the reel.'] };
    await assert.rejects(br.saveWeights({ brand: 'brain brand', weights: { model: { curve: { base: 1 } } } }), /slow/);
    assert.equal((await br.saveWeights({ brand: 'brain brand', weights: { model: { curve: CURVE } } })).curve, true);
    assert.equal((await br.saveWeights({ brand: 'brain brand', weights: { model: MODEL } })).curve, true);
    let measured = 0, wrote = 0;
    const seconds = Array.from({ length: 50 }, () => ({ move: 0.2, colour: 0.5, light: 0.6, turn: 0, sound: 1, cut: false }));
    const eyes = async () => { measured++; return { kind: 'video', signals: { dur: 50, light: 140 }, seconds, cuts: [3], stills: [{ from: 10, to: 22 }] }; };
    const pen = async () => { wrote++; return { text: S0, words: [[0.2, 'Red'], [0.6, 'signal']] }; };
    const claude = async (content, kind) => { if (kind !== 'read') return ask(content, kind); assert.ok(!/RESULT|skipped/.test(content.at(-1).text), 'no real numbers in the question'); return { out: { beats: [{ s: 0, what: 'x' }], hook_type: 'question', hook_pull: 'none', topic: 'railway', names_object_s: 1, first_answer_s: 9, asks_viewer: false, call: false, loops: false, feel: { gap: 8 }, first: { dark: 0 } } }; };
    const tools = { ask: claude, strip: async () => Buffer.from('jpg'), measure: eyes, write: pen, sheet: async () => null };
    const full = await br.checkScript({ brand: 'brain brand', media_id: v.id, caption: 'Kya? #a #b' }, tools);
    assert.equal(full.script, S0, 'written down from the voice');
    assert.deepEqual([full.guess.method, full.guess.had.script, full.guess.had.caption, full.guess.brain.seconds.length, full.guess.brain.stills.length, full.guess.stats.skip.better], ['measured', 'heard', true, 50, 1, 1]);
    assert.ok(full.guess.skip < full.guess.stats.skip.usual && full.guess.skip === full.guess.stats.skip.value && full.guess.score > 50);
    assert.deepEqual([full.guess.curve.points[0], full.guess.curve.points.length, full.guess.curve.falls.at(-1).kind !== undefined], [[0, 100], 51, true], 'who is still watching at each second');
    assert.ok(Math.abs(100 - full.guess.curve.points[3][1] - full.guess.skip) < 0.2, 'the curve starts with the skip rate');
    assert.ok(full.guess.stats.reach.why.some((x) => x.k === 'cap_tags' && x.good));
    const pasted = await br.checkScript({ brand: 'brain brand', script: S0, media_id: v.id }, tools);
    assert.deepEqual([measured, wrote, pasted.guess.had.script], [1, 1, 'pasted'], 'a video is measured and written down once');
    const voiceOnly = await br.checkScript({ brand: 'brain brand', script: S0, voice: Array(100).fill(-18) }, tools);
    assert.deepEqual([voiceOnly.guess.brain.kind, voiceOnly.guess.length_s ?? 50, voiceOnly.guess.had.video], ['voice', 50, false]);
    await assert.rejects(br.checkScript({ brand: 'brain brand', script: S0, cover: 'data:image/png;base64,aGk=' }, tools), /thumbnail/);
    assert.equal(await br.keepSenses('Brain Brand', tools), 1, 'our reel whose video is still there');
    assert.equal(await br.keepSenses('Brain Brand', tools), 0);
    const seen2 = await br.overview({ brand: 'Brain Brand' });
    assert.deepEqual([seen2.numbers.learned_since, seen2.numbers.study, seen2.numbers.good.skip.study.own, seen2.numbers.lessons.skip.helps], [1, 90, 68, ['A bright reel']]);
    assert.deepEqual(seen2.numbers.curve.notes, CURVE.notes);
    // after posting: the prediction next to the real curve
    const [lp] = await sql`select post_id from postroom.script_checks where brand = 'Brain Brand' and mode = 'live' and post_id is not null limit 1`;
    await assert.rejects(br.realCurve({ post_id: lp.post_id }), /No curve was predicted/);
    await sql`update postroom.script_checks set guess = coalesce(guess, '{}'::jsonb) || ${sql.json({ curve: full.guess.curve })} where post_id = ${lp.post_id} and mode = 'live'`;
    const rc = await br.realCurve({ post_id: lp.post_id });
    assert.deepEqual([rc.match, /not in yet/.test(rc.note), rc.curve.points.length], [null, true, 51]);
    for (const x of [full, pasted, voiceOnly]) await br.removeCheck(x.id);
    // a trained model is enough: new reels are guessed without anyone starting a test first
    await sql`delete from postroom.kv where key = 'brain:on:Brain Brand'`;
    const [fresh] = await sql`insert into postroom.posts ${sql(mk(17, 0.05))} returning id`;
    assert.equal((await br.brainTick({ ask, deadline: Date.now() + 120000 })).guessed, 1);
    assert.equal((await sql`select mode from postroom.script_checks where post_id = ${fresh.id} and guess is not null`)[0].mode, 'live');
    await sql`delete from postroom.script_checks where post_id = ${fresh.id}`; await sql`delete from postroom.posts where id = ${fresh.id}`;
    assert.equal((await br.saveWeights({ brand: 'brain brand', weights: { model: null } })).model, null);
    // two openings of one video: each guessed, the lower skip first
    const [w] = await sql`insert into postroom.media (url, pathname, kind, content_type, size_bytes, duration_s, filename) values ('https://x.example/b.mp4', 'b.mp4', 'video', 'video/mp4', 5, 55, 'a.mp4') returning id`;
    let turn = 0;
    const two = async (content, kind) => { const r = await ask(content, kind); return kind === 'guess' ? { ...r, out: { ...r.out, skip: turn++ ? 11 : 31 } } : r; };
    const cmp = await br.checkScript({ brand: 'brain brand', script: 'Red signal par bhi train kyun chal padi? Yeh galti nahi, rule hai.', media_ids: [v.id, w.id] }, { ask: two, strip: async () => Buffer.from('jpg') });
    assert.deepEqual(cmp.guess.openings.map((x) => x.skip), [16, 26]);
    assert.equal(cmp.guess.skip, 16);
    await br.removeCheck(cmp.id);
    // another page the owner asked to study: only its big reels, only the opening picture
    const [pr] = await sql`insert into postroom.research_projects (source, name, niche) values ('instagram-api', '@brainpage', 'x') returning id`;
    const big = await sql`insert into postroom.research_posts ${sql([['r0', 'reel', 900], ['r1', 'reel', 200000], ['r2', 'reel', 90000], ['r3', 'reel', 150000], ['r4', 'image', 900000]].map(([external_id, type, views]) => ({ project_id: pr.id, platform: 'instagram', external_id, type, views, author: 'BrainPage', posted_at: external_id === 'r2' ? new Date() : day(9) })))} returning id, external_id`;
    const lookup = async () => ({ files: { r0: 'https://cdn.example/0.mp4', r1: 'https://cdn.example/1.mp4', r2: 'https://cdn.example/2.mp4' } });
    assert.equal(await br.keepPageOpenings({ lookup }), 0, 'nothing until a page is switched on');
    await br.studyPage({ handle: '@BrainPage' });
    assert.equal(await br.keepPageOpenings({ lookup, strip: async () => Buffer.from('jpg') }), 2, 'the big one and the weak one; r3 has no file, r2 is too new to be called weak');
    assert.equal(await br.keepPageOpenings({ lookup: async () => { throw new Error('asked twice'); } }), 0);
    assert.match((await br.pageOpenings(big.map((x) => x.id)))[big[1].id], /opening-r1\.jpg$/);
    await br.studyPage({ handle: 'brainpage', off: true });
    await sql`delete from postroom.research_projects where id = ${pr.id}`;
    await sql`update postroom.reel_openings set jpg = 'x' where post_id = ${ids[2]}`;
    assert.equal(await br.keepOpenings('Brain Brand', { strip: async () => { throw new Error('asked twice'); } }), 0, 'each reel is looked at once');
    await br.checkScript({ brand: 'brain brand', title: 'Again', script: 'Red signal par bhi train kyun chal padi? Yeh galti nahi, rule hai.' }, { ask: look }).then((x) => br.removeCheck(x.id));
    assert.equal(pictures, 1, 'without a video only the past reels are shown');
    await assert.rejects(br.checkScript({ brand: 'brain brand', script: 'Red signal par bhi train kyun chal padi? Yeh galti nahi.', media_id: v.id }, { ask, strip: async () => { throw new Error('x'); } }), /could not be read/);
    assert.equal(c.guess.learned_from, 16);
    assert.equal(c.advice.first_lines.length, 3);
    assert.equal(c.score.reels, 8);
    assert.equal((await br.overview({ brand: 'Brain Brand' })).checks[0].title, 'New one');
    assert.equal((await br.removeCheck(c.id)).removed, 1);
    assert.equal((await br.removeCheck(o.guesses[0].id)).removed, 0, 'the scoreboard cannot be tidied by hand');
  } finally {
    await sql`delete from postroom.script_checks where brand = 'Brain Brand'`;
    await sql`delete from postroom.media where filename = 'a.mp4' and url like 'https://x.example/%'`;
    await sql`delete from postroom.kv where key like 'brain:%Brain Brand'`;
    await sql`delete from postroom.posts where account_id = ${a.id}`;
    await sql`delete from postroom.accounts where id = ${a.id}`;
  }
});

test('forecast: a new reel is read against the same account\'s finished reels at the same age', { skip }, async () => {
  const [a] = await sql`insert into postroom.accounts (platform, external_id, username, access_token_enc, status) values ('instagram', 'FORE1', 'foretest', ${core.encrypt('t')}, 'active') returning id`;
  const add = async (hoursAgo, reads) => {
    const [p] = await sql`insert into postroom.posts (account_id, platform, kind, status, scheduled_at, published_at) values (${a.id}, 'instagram', 'reel', 'published', now(), now() - make_interval(hours => ${hoursAgo})) returning id, published_at`;
    for (const [h, v] of reads) await sql`insert into postroom.post_metrics (post_id, at, views) values (${p.id}, ${new Date(p.published_at.getTime() + h * 3600e3)}, ${v})`;
    return p.id;
  };
  try {
    for (let i = 0; i < 9; i++) await add(200 + i, [[1, 100], [10, 1000], [80, 2000]]);
    const ins = await import('../api/_lib/insights.js');
    const f = (await ins.postGrowth(await add(11, [[1, 200], [10, 5000]]))).forecast;
    assert.equal(f.reels, 9); assert.ok(f.views > 9000 && f.views <= 10000, `${f.views}`);
    assert.equal((await ins.postGrowth(await add(2, [[1, 200]]))).forecast.wait_h, 8);
    assert.equal((await ins.postGrowth(await add(100, [[1, 200], [90, 900]]))).forecast, null, 'after day 3 there is nothing left to say');
  } finally {
    await sql`delete from postroom.posts where account_id = ${a.id}`; await sql`delete from postroom.accounts where id = ${a.id}`;
  }
});
