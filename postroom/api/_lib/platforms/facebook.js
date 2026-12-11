// Facebook Pages: the Page's reels and videos with their views, its followers, and comment replies you approve.
// Postroom never publishes posts here (reels reach Facebook through Instagram's own sharing).
import { env, fetchT, readJson, form, PlatformError } from '../core.js';

const V = () => env('META_API_VERSION', 'v27.0');
const GRAPH = () => `https://graph.facebook.com/${V()}`;
// pages_read_user_content: read comments on the Page's posts; pages_manage_engagement: post the replies you approve
const SCOPES = ['pages_show_list', 'pages_read_engagement', 'pages_read_user_content', 'pages_manage_engagement', 'read_insights', 'business_management'];
const TRANSIENT_CODES = [1, 2, 4, 17, 32, 341, 613];

function fbError(json, status) {
  const e = json.error || {};
  const code = e.code ?? json.code;
  return new PlatformError(`Facebook: ${e.error_user_msg || e.message || `HTTP ${status}`}`, {
    code,
    raw: e,
    tokenInvalid: code === 190 || code === 102,
    transient: !!e.is_transient || status >= 500 || status === 0 || TRANSIENT_CODES.includes(code),
    retryAfterSec: [4, 17, 32, 613].includes(code) ? 900 : null,
  });
}

async function call(url, init = {}) {
  const res = await fetchT(url, init, 45000);
  const json = await readJson(res);
  if (!res.ok || json.error) throw fbError(json, res.status);
  return json;
}
export const fbGet = (path, token, params = {}) => call(`${GRAPH()}/${path}?${form({ ...params, access_token: token })}`);
export const fbPost = (path, token, params = {}) => call(`${GRAPH()}/${path}`, { method: 'POST', body: form({ ...params, access_token: token }) });

const PAGE_FIELDS = 'id,name,username,link,followers_count,fan_count,picture.type(large){url}';
function pageProfile(p) {
  return {
    external_id: String(p.id),
    username: p.username || p.name,
    name: p.name,
    account_type: 'PAGE',
    profile_picture_url: p.picture?.data?.url || null,
    followers_count: p.followers_count ?? p.fan_count ?? null,
    profile_url: p.link || `https://www.facebook.com/${p.id}`,
    meta: { page: true },
  };
}

/** One number from a video_insights answer (values[0].value or total_value.value; reaction maps are summed). */
function num(d) {
  const v = d?.values?.[0]?.value ?? d?.total_value?.value;
  if (v == null) return null;
  if (typeof v === 'object') return Object.values(v).reduce((n, x) => n + (Number(x) || 0), 0);
  return Number.isFinite(Number(v)) ? Number(v) : null;
}

/** Reels and videos on the Page, newest first (both lists, as Instagram-shared reels can land in either). */
export async function pageVideos({ account, token, since, max = 100 }) {
  const out = new Map();
  for (const edge of ['video_reels', 'videos']) {
    let after = null;
    for (let page = 0; page < 4; page++) {
      let r;
      try {
        r = await fbGet(`${account.external_id}/${edge}`, token, {
          fields: 'id,description,title,created_time,permalink_url,length,picture', limit: 50, ...(after ? { after } : {}),
        });
      } catch (e) {
        if (e.tokenInvalid) throw e;
        break; // one list unavailable (e.g. no reels): use the other
      }
      let old = false;
      for (const v of r.data || []) {
        const at = v.created_time ? new Date(String(v.created_time).replace(/([+-]\d\d)(\d\d)$/, '$1:$2')) : null;
        if (since && at && at < since) { old = true; continue; }
        // the plain video list also holds blank copies of the reels (no caption, no title, no views): only real uploads
        // with words on them count from there
        if (edge === 'videos' && !(v.description || v.title)) continue;
        if (!out.has(String(v.id))) {
          out.set(String(v.id), {
            external_id: String(v.id), kind: edge === 'video_reels' || (v.length && v.length <= 90) ? 'reel' : 'video',
            caption: v.description || '', title: v.title || null, published_at: at,
            permalink: v.permalink_url ? (v.permalink_url.startsWith('http') ? v.permalink_url : `https://www.facebook.com${v.permalink_url}`) : null,
            thumb: v.picture || null, length: v.length || null,
          });
        }
      }
      after = r.paging?.cursors?.after;
      if (old || !after || !r.paging?.next || out.size >= max) break;
    }
  }
  // a carousel shared to the Page shows up as several captionless videos made in the same minute: those are slides, not reels
  const minute = (v) => (v.published_at ? Math.floor(v.published_at.getTime() / 60000) : null);
  const blankPerMinute = new Map();
  for (const v of out.values()) if (!v.caption && !v.title && minute(v) != null) blankPerMinute.set(minute(v), (blankPerMinute.get(minute(v)) || 0) + 1);
  const isSlide = (v) => !v.caption && !v.title && (blankPerMinute.get(minute(v)) || 0) >= 2;
  return [...out.values()].filter((v) => !isSlide(v)).sort((a, b) => (b.published_at || 0) - (a.published_at || 0));
}

// Breakdowns Facebook only gives when asked by name; each is tried on its own (unsupported ones are skipped).
const EXTRA_METRICS = ['post_impressions_unique', 'post_video_views_by_distribution_type', 'post_video_view_time_by_distribution_type',
  'post_video_view_time_by_age_bucket_and_gender', 'post_video_view_time_by_country_id', 'post_video_view_time_by_region_id',
  'post_video_complete_views_organic', 'post_video_views_organic', 'post_video_views_unique', 'post_video_views_15s', 'post_video_views_sound_on',
  'total_video_views_unique', 'total_video_10s_views', 'total_video_30s_views', 'total_video_complete_views'];
async function fullDetail(videoId, token, base) {
  const out = {};
  const keep = (d) => { const v = d?.values?.[0]?.value ?? d?.total_value?.value; if (v != null) out[d.name] = v; };
  for (const d of base) keep(d);
  for (const m of EXTRA_METRICS) {
    if (out[m] != null) continue;
    try { const r = await fbGet(`${videoId}/video_insights`, token, { metric: m }); for (const d of r.data || []) keep(d); } catch (e) { if (e.tokenInvalid) throw e; }
  }
  // keep it small: the long region list goes first if the whole thing gets too big
  for (const big of ['post_video_view_time_by_region_id', 'post_video_view_time_by_country_id']) if (JSON.stringify(out).length > 20000) delete out[big];
  return out;
}

export default {
  id: 'facebook',
  label: 'Facebook Page',
  kinds: [], // stats only: nothing is posted here
  statsOnly: true,
  redirectVia: 'instagram', // returns on /api/connect/instagram/callback, already allowed in the Meta app
  envVars: ['META_APP_ID', 'META_APP_SECRET'],
  configured: () => !!(env('META_APP_ID') && env('META_APP_SECRET')),
  missing: () => ['META_APP_ID', 'META_APP_SECRET'].filter((k) => !env(k)),

  authorizeUrl({ state, redirectUri }) {
    const cfg = env('META_PAGES_CONFIG_ID');
    return `https://www.facebook.com/${V()}/dialog/oauth?${form({
      client_id: env('META_APP_ID'),
      redirect_uri: redirectUri,
      response_type: 'code',
      state,
      ...(cfg ? { config_id: cfg } : { scope: SCOPES.join(',') }),
    })}`;
  },

  /** Login → long-lived user token → a Page token per Page picked (these don't expire). */
  async connect({ code, redirectUri }) {
    const t = await call(`${GRAPH()}/oauth/access_token?${form({
      client_id: env('META_APP_ID'), client_secret: env('META_APP_SECRET'), redirect_uri: redirectUri, code,
    })}`);
    let user = t.access_token;
    try {
      user = (await call(`${GRAPH()}/oauth/access_token?${form({
        grant_type: 'fb_exchange_token', client_id: env('META_APP_ID'), client_secret: env('META_APP_SECRET'), fb_exchange_token: t.access_token,
      })}`)).access_token || user;
    } catch { /* a short token still lists the Pages; its Page tokens just expire sooner */ }
    const pages = await fbGet('me/accounts', user, { fields: `access_token,${PAGE_FIELDS}`, limit: 100 });
    const list = (pages.data || []).filter((p) => p.access_token);
    if (!list.length) throw new PlatformError('Facebook: no Page was shared. Connect again and tick the Page you want Postroom to read.');
    const pageTokens = Object.fromEntries(list.map((p) => [String(p.id), p.access_token]));
    return {
      tokens: { access_token: list[0].access_token, expires_at: null, refresh_token: null, scopes: SCOPES.join(',') },
      tokenFor: (profile) => pageTokens[profile.external_id],
      profiles: list.map(pageProfile),
    };
  },

  needsRefresh: () => false,
  async refresh() { throw new PlatformError('Facebook: reconnect the Page.', { tokenInvalid: true }); },
  refreshProfile: async (token, account) => pageProfile(await fbGet(account.external_id, token, { fields: PAGE_FIELDS })),

  defaultKind: () => 'reel',
  validate() { return { ok: false, errors: ['Postroom only reads stats from Facebook Pages; it does not post to them.'] }; },
  async step() { throw new PlatformError('Postroom only reads stats from Facebook Pages.', { permanent: true }); },

  /** Views, reach, reactions, comments, shares and watch time per reel or video. */
  async fetchMetrics({ token, posts }) {
    const out = {};
    for (const p of posts) {
      try {
        const r = await fbGet(`${p.external_id}/video_insights`, token, {});
        const by = Object.fromEntries((r.data || []).map((d) => [d.name, num(d)]));
        const first = (...keys) => keys.map((k) => by[k]).find((x) => x != null) ?? null;
        let likes = first('post_video_likes_by_reaction_type');
        let comments = null;
        let shares = null;
        const social = (r.data || []).find((d) => d.name === 'post_video_social_actions');
        const sv = social?.values?.[0]?.value;
        if (sv && typeof sv === 'object') { comments = Number(sv.COMMENT ?? sv.comment ?? 0); shares = Number(sv.SHARE ?? sv.share ?? 0); }
        if (likes == null || comments == null) {
          // the post object carries the counts when the insight doesn't
          const o = await fbGet(p.external_id, token, { fields: 'likes.summary(true).limit(0),comments.summary(true).limit(0)' }).catch(() => null);
          if (likes == null) likes = o?.likes?.summary?.total_count ?? null;
          if (comments == null) comments = o?.comments?.summary?.total_count ?? null;
        }
        const avgMs = first('post_video_avg_time_watched');
        const totalMs = first('post_video_view_time');
        out[p.id] = {
          views: first('blue_reels_play_count', 'fb_reels_total_plays', 'total_video_views', 'post_video_views'),
          reach: first('post_impressions_unique', 'total_video_impressions_unique'),
          likes, comments, shares, saves: null,
          _insights: {
            ...(avgMs != null ? { avg_watch_s: Math.round(avgMs / 10) / 100 } : {}),
            ...(totalMs != null ? { total_watch_s: Math.round(totalMs / 1000) } : {}),
            ...(first('fb_reels_replay_count') != null ? { replays: first('fb_reels_replay_count') } : {}),
            ...(first('post_video_followers') != null ? { follows: first('post_video_followers') } : {}),
            fb_metric_names: Object.keys(by).slice(0, 40),
            // everything Facebook reports for the reel, kept as given (retention curve, follower split, where views
            // came from, age/gender, countries), for deeper comparisons between reels
            fb_detail: await fullDetail(p.external_id, token, r.data || []),
          },
        };
      } catch (e) {
        if (e.tokenInvalid) throw e;
      }
    }
    return out;
  },

  /**
   * Daily Page numbers for the last 30 days. Meta renames Page metrics often, so each is asked for on its own
   * and whatever answers is kept: reach (people reached), views (video plays), follows (new followers).
   */
  async fetchDaily({ account, token }) {
    const until = Math.floor(Date.now() / 1000);
    const since = until - 29 * 86400;
    const want = {
      reach: ['page_impressions_unique', 'page_total_media_view_unique', 'page_media_view'],
      views: ['page_video_views', 'page_media_view'],
      follows: ['page_daily_follows_unique', 'page_follows', 'page_fan_adds_unique'],
      engagement: ['page_post_engagements'],
    };
    const byDay = new Map();
    const used = {};
    const errors = [];
    for (const [key, names] of Object.entries(want)) {
      for (const metric of names) {
        try {
          const r = await fbGet(`${account.external_id}/insights`, token, { metric, period: 'day', since, until });
          const vals = r.data?.[0]?.values || [];
          if (!vals.length) continue;
          for (const v of vals) {
            const day = String(v.end_time || '').slice(0, 10);
            if (!day) continue;
            const row = byDay.get(day) || { day };
            row[key] = typeof v.value === 'object' ? Object.values(v.value || {}).reduce((n, x) => n + (Number(x) || 0), 0) : Number(v.value || 0);
            byDay.set(day, row);
          }
          used[key] = metric;
          break;
        } catch (e) {
          if (e.tokenInvalid) throw e;
          errors.push(`${metric}: ${String(e.message).slice(0, 120)}`);
        }
      }
    }
    if (!byDay.size && errors.length) throw new PlatformError(`Facebook: no Page insights (${errors.slice(0, 2).join('; ')})`);
    return { days: [...byDay.values()].sort((a, b) => a.day.localeCompare(b.day)), metrics: used };
  },

  async fetchFollowers({ account, token }) {
    const p = await fbGet(account.external_id, token, { fields: 'followers_count,fan_count' });
    return p.followers_count ?? p.fan_count ?? null;
  },

  permalinkFallback: (account) => account.profile_url || `https://www.facebook.com/${account.external_id}`,
};
