// Where a reel's views will end up, from how it is doing now (owner, 31 Dec 2026: "based on numbers and past numbers what is
// the prediction on how will this reel perform?"). Every past reel of the same account is read at the same age: how much more
// had it by day 3? The middle one of those is used. Adding likes, skip rate or pace was tried and did not predict better.
// Kept apart from the Algorithm brain on purpose: the brain judges a script and never sees these numbers.
import { db } from './core.js';

export const FROM_H = 8;   // before this it is a guess: past reels ended 1.5 to 2 times higher or lower than said
export const END_H = 72;
const MIN_REELS = 8;
const mid = (a) => { const s = [...a].sort((x, y) => x - y), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };

/** Views at an hour, read between two readings; null outside them. Views never fall, so a lower reading is a platform hiccup. */
export function viewsAt(points, h) {
  let top = 0, before = null;
  for (const [x, v] of points) {
    top = Math.max(top, v);
    if (x === h) return top;
    if (x > h) return before && before[1] + ((top - before[1]) * (h - before[0])) / (x - before[0]);
    before = [x, top];
  }
  return null;
}
/** points: [[hours, views], …] of this reel; past: the same for finished reels. One number, and how far off it usually was. */
export function forecast(points, past) {
  const p = points.filter(([h, v]) => h >= 0 && v != null).sort((a, b) => a[0] - b[0]);
  if (!p.length) return null;
  const hours = p[p.length - 1][0], now = Math.max(...p.map((x) => x[1]));
  if (hours >= END_H) return null;
  const grew = [];
  for (const q of past) {
    const then = viewsAt(q, Math.max(hours, FROM_H)), end = viewsAt(q, END_H);
    if (then >= 100 && end) grew.push(Math.log(end / then));
  }
  if (grew.length < MIN_REELS) return null;
  if (hours < FROM_H) return { wait_h: FROM_H, hours, reels: grew.length };
  // each past reel said from the others only, as if it were new
  const off = grew.map((g, i) => Math.abs(g - mid(grew.filter((_, k) => k !== i))));
  const views = now * Math.exp(mid(grew)), step = 10 ** Math.max(0, Math.floor(Math.log10(views)) - 1);
  return { views: Math.max(now, Math.round(views / step) * step), now, hours, end_h: END_H, reels: grew.length, off_times: Math.round(Math.exp(mid(off)) * 10) / 10 };
}

const kept = new Map(); // account → its finished reels, read again after half an hour
async function pastReels(accountId) {
  const had = kept.get(accountId);
  if (had && Date.now() - had.at < 30 * 60000) return had.list;
  const rows = await db()`select m.post_id, extract(epoch from m.at - p.published_at)::float8 / 3600 as h, m.views::float8 as v
    from postroom.posts p join postroom.post_metrics m on m.post_id = p.id
    where p.account_id = ${accountId} and p.status = 'published' and p.kind in ('reel', 'short', 'video') and m.views is not null
      and p.published_at between now() - interval '120 days' and now() - make_interval(hours => ${END_H})
      and m.at between p.published_at and p.published_at + make_interval(hours => ${END_H + 24})
    order by m.post_id, m.at`;
  const by = new Map();
  for (const r of rows) by.set(r.post_id, [...(by.get(r.post_id) || []), [r.h, r.v]]);
  const list = [...by.values()];
  if (kept.size > 50) kept.clear();
  kept.set(accountId, { at: Date.now(), list });
  return list;
}
/** The forecast for one posted video in its first 3 days; null for anything else. */
export async function forecastOf(post, points) {
  if (!['reel', 'short', 'video'].includes(post.kind) || !post.published_at || Date.now() - new Date(post.published_at) > END_H * 3600e3) return null;
  return forecast(points.filter((p) => p.hours != null && p.views != null).map((p) => [p.hours, p.views]), await pastReels(post.account_id));
}
