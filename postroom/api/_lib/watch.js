// How long people watched a video: one shape for every platform (owner, 29 Dec 2026: "it doesnt show the post curves,
// watch time, and how long people watched"). What each platform gives apps:
//   YouTube    average, total and a curve of all plays (above 100% = parts watched again), 1-2 days after posting
//   Facebook   average, total and a curve in 40 steps of the video's length. It only counts people who stayed past
//              3 seconds: on our reels of 38, 59, 60 and 120 s it sits at 100% until exactly 0:03 (checked 29 Dec 2026)
//   Instagram  average, total and the skip rate, no curve: the same video's YouTube or Facebook curve is shown instead
//   X          nothing we read (X charges for every read)
import { db } from './core.js';
import { sameVideo } from './videos.js';
import { hasAnalyticsScope } from './platforms/youtube.js';

const VIDEO_KINDS = ['reel', 'short', 'video'];
const pos = (v) => (Number(v) > 0 ? Number(v) : null);
const round1 = (v) => Math.round(v * 10) / 10;

/** Facebook's { "0": 0.99, … "40": 0.06 } as [[share of the length, share still watching], …]. */
export function facebookCurve(graph) {
  if (!graph || typeof graph !== 'object') return null;
  const keys = Object.keys(graph).map(Number).filter((k) => Number.isInteger(k) && k >= 0 && Number.isFinite(Number(graph[k]))).sort((a, b) => a - b);
  if (keys.length < 5) return null;
  const steps = Math.max(40, keys[keys.length - 1]); // it stops early when nobody got further, so the last key is not the end
  return keys.map((k) => [k / steps, Number(graph[k])]);
}

/** The curve read off at every second (or every 1% when the length isn't known), so curves of two platforms line up. */
export function curvePoints(curve, length) {
  const c = (curve || []).filter((p) => Array.isArray(p) && p.every((n) => Number.isFinite(Number(n)))).map(([x, y]) => [Number(x), Number(y)]).sort((a, b) => a[0] - b[0]);
  if (c.length < 2) return null;
  const end = length || 100;
  const step = length ? Math.max(1, Math.ceil(length / 180)) : 1;
  const last = c[c.length - 1][0];
  const out = [];
  for (let x = 0, i = 0; x <= end + 1e-9 && x / end <= last + 1e-9; x += step) {
    const at = x / end;
    while (i < c.length - 2 && c[i + 1][0] < at) i++;
    const [x0, y0] = c[i]; const [x1, y1] = c[i + 1];
    const y = at <= x0 ? y0 : at >= x1 ? y1 : y0 + ((at - x0) / (x1 - x0)) * (y1 - y0);
    out.push([x, round1(y * 100)]);
  }
  return out.length > 1 ? out : null;
}

/** What the curve says: when half the viewers have gone, and the steepest loss in the middle (not the opening or the end). */
export function readCurve(points) {
  const end = points[points.length - 1][0];
  const half = points.find(([, y]) => y <= 50);
  const w = Math.max(1, Math.round(points.length / 40));
  let drop = null;
  for (let i = 0; i + w < points.length; i++) {
    const [x0, y0] = points[i]; const [x1, y1] = points[i + w];
    if (x0 < end * 0.1 || x1 > end * 0.9) continue;
    if (y0 - y1 >= 3 && (!drop || y0 - y1 > drop.points)) drop = { from: x0, to: x1, points: round1(y0 - y1) };
  }
  return { half_at: half ? half[0] : null, drop };
}

const rawCurve = (p) => (p.platform === 'youtube' ? p.retention : p.platform === 'facebook' ? facebookCurve(p.insights?.fb_detail?.post_video_retention_graph) : null);

/** Why there is no number or curve, in words (null when there is nothing to explain). */
function why(p, { curve, avg, borrowed }) {
  const days = p.published_at ? (Date.now() - new Date(p.published_at)) / 86400e3 : 99;
  if (p.platform === 'x') return 'Postroom doesn\'t read watch time from X: X charges for every read.';
  if (p.platform === 'youtube') {
    if (curve && avg != null) return null;
    if (!hasAnalyticsScope(p)) return 'Reconnect this channel (Accounts → Reconnect) to see its watch time.';
    if (days < 3) return 'YouTube sends watch time 1 to 2 days after posting.';
    return curve || avg != null ? 'YouTube hasn\'t sent the curve for this video. It leaves it out when a video has few views.' : 'YouTube hasn\'t sent watch time for this video.';
  }
  if (p.platform === 'facebook') return curve || avg != null ? null : 'Facebook hasn\'t sent watch time for this reel yet.';
  if (p.platform === 'instagram') {
    if (avg == null) return days < 3 ? 'Instagram can take up to 2 days to send watch time.' : 'Instagram hasn\'t sent watch time for this reel.';
    return borrowed ? null : 'Instagram doesn\'t give other apps its curve. In Instagram: open the reel → View insights.';
  }
  return null;
}

/** Everything the post panel shows about watching, or null for posts that aren't videos. */
export async function watchOf(postId) {
  const load = (ids) => db()`select p.id, p.platform, p.kind, p.account_id, p.published_at, p.retention, p.insights, a.scopes, a.brand->>'name' as brand,
      coalesce(m.duration_s, (p.upload->>'duration_s')::numeric) as duration_s
    from postroom.posts p join postroom.accounts a on a.id = p.account_id left join postroom.media m on m.id = p.media_ids[1]
    where p.id = any(${ids}::uuid[])`;
  const [p] = await load([postId]);
  if (!p || !VIDEO_KINDS.includes(p.kind)) return null;
  const ins = p.insights || {};
  let length = pos(p.duration_s);
  let sources = rawCurve(p) ? [p] : [];
  // Instagram has no curve, and a Facebook reel's length may only be known from the copy we uploaded elsewhere
  if ((!sources.length && p.platform === 'instagram') || !length) {
    const others = await load(await sameVideo(p));
    if (!length) length = others.map((o) => pos(o.duration_s)).find(Boolean) || null;
    // a longer or shorter cut can share the title: its curve says nothing about this one
    const sameCut = (o) => !pos(o.duration_s) || !pos(p.duration_s) || Math.abs(o.duration_s - p.duration_s) <= 2;
    if (!sources.length && p.platform === 'instagram') sources = others.filter((o) => rawCurve(o) && sameCut(o)).sort((a, b) => (a.platform < b.platform ? 1 : -1)); // YouTube, then Facebook
  }
  const curves = sources.map((s) => {
    const points = curvePoints(rawCurve(s), length);
    return points && { platform: s.platform, post_id: s.id, own: s.id === p.id, points, ...readCurve(points) };
  }).filter(Boolean);
  const avg = pos(ins.avg_watch_s);
  return {
    length_s: length,
    avg_s: avg,
    avg_pct: pos(ins.avg_view_pct) ?? (avg && length ? round1((avg / length) * 100) : null),
    total_s: pos(ins.total_watch_s) ?? (pos(ins.watch_min) ? ins.watch_min * 60 : null),
    replays: pos(ins.replays),
    unit: length ? 's' : '%',
    curves,
    note: why(p, { curve: curves.some((c) => c.own), avg, borrowed: curves.some((c) => !c.own) }),
  };
}
