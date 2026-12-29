// One video, several posts: the same reel goes out on Instagram, Facebook and YouTube (often two videos a day), and its
// comments belong together (owner, 26 Dec 2026: "it's getting confusing which video I'm replying to in the comments").
// Posts are one video when they were planned together (group_id), or when the same brand posted the same first line on
// another app within a week (Facebook reels are read back from the Page, so they have no group).
import { db } from './core.js';

const WEEK = 7 * 86400e3;
const firstLine = (t) => String(t || '').split('\n').map((l) => l.trim()).find(Boolean) || '';
const TAIL = /[\s|]*\(?\s*3d\s+(?:explained|animation|animated)\s*\)?/giu;

/** The first line reduced to its words, to match the same video across apps (emoji, "(3D Explained)", hashtags don't count). */
export const titleKey = (text) => firstLine(text).normalize('NFKC').toLowerCase()
  .replace(/#[\p{L}\p{N}\p{M}_]+/gu, ' ').replace(TAIL, ' ').replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim();
/** The first line as shown on screen, without "| (3D Explained)" and hashtags. */
export const videoTitle = (text) => firstLine(text).replace(/#[\p{L}\p{N}\p{M}_]+/gu, '').replace(TAIL, '').replace(/[\s|]+$/u, '').replace(/\s{2,}/g, ' ').trim();

const ORDER = { instagram: 0, youtube: 1, facebook: 2 };
const mediaKey = (accountId, externalId) => `${accountId}:${externalId || ''}`;

/** Group posts into videos (pure, so it can be tested on its own). */
export function groupVideos(posts) {
  const parent = new Map(posts.map((p) => [p.id, p.id]));
  const accounts = new Map(posts.map((p) => [p.id, new Set([p.account_id])])); // per video: which accounts it is on
  const root = (x) => { while (parent.get(x) !== x) { parent.set(x, parent.get(parent.get(x))); x = parent.get(x); } return x; };
  const join = (a, b) => {
    const x = root(a); const y = root(b);
    if (x === y) return;
    parent.set(x, y);
    for (const id of accounts.get(x)) accounts.get(y).add(id);
  };
  const byGroup = new Map(); const byExternal = new Map(); const byTitle = new Map(); const pairs = [];
  for (const p of posts) {
    if (p.group_id) { if (byGroup.has(p.group_id)) join(p.id, byGroup.get(p.group_id)); else byGroup.set(p.group_id, p.id); }
    const ext = mediaKey(p.account_id, p.external_id);
    if (byExternal.has(ext)) join(p.id, byExternal.get(ext)); else byExternal.set(ext, p.id);
    for (const k of new Set([p.caption, p.title, p.first_text?.caption, p.first_text?.title].map(titleKey))) { // first_text: how it went out, so fixing a typo on one app doesn't split the video
      if (k.length < 10) continue; // "Brownies." says nothing about which post it is
      const key = `${p.brand || p.account_id}|${k}`;
      for (const q of byTitle.get(key) || []) {
        const apart = Math.abs(new Date(q.published_at) - new Date(p.published_at));
        if (q.platform !== p.platform && apart < WEEK) pairs.push([apart, p.id, q.id]);
      }
      byTitle.set(key, [...(byTitle.get(key) || []), p]);
    }
  }
  // closest in time first; two posts on one account are always two videos, even with the same line
  for (const [, x, y] of pairs.sort((a, b) => a[0] - b[0])) {
    const inX = accounts.get(root(x)); const inY = accounts.get(root(y));
    if (![...inX].some((id) => inY.has(id))) join(x, y);
  }
  const sets = new Map();
  for (const p of posts) { const r = root(p.id); if (!sets.has(r)) sets.set(r, []); sets.get(r).push(p); }
  return [...sets.values()].map((list) => {
    const early = [...list].sort((a, b) => new Date(a.published_at) - new Date(b.published_at) || (a.id < b.id ? -1 : 1));
    const best = [...list].sort((a, b) => (ORDER[a.platform] ?? 9) - (ORDER[b.platform] ?? 9));
    const yt = list.find((p) => p.platform === 'youtube');
    return {
      key: early[0].id, title: best.map((p) => videoTitle(p.caption) || videoTitle(p.title)).find(Boolean) || 'Untitled post',
      // our own cover first; Instagram's and Facebook's picture links expire, YouTube's don't
      thumb: best.map((p) => p.cover).find(Boolean) || (yt ? `https://i.ytimg.com/vi/${yt.external_id}/mqdefault.jpg` : null) || best.map((p) => p.thumb_url).find(Boolean) || null,
      published_at: early[0].published_at, brand: early[0].brand || null, ids: list.map((p) => p.id), media: list.map((p) => mediaKey(p.account_id, p.external_id)),
    };
  });
}

export async function loadVideos({ near = null } = {}) {
  return groupVideos(await db()`select p.id, p.account_id, p.platform, p.external_id, p.group_id, p.title, left(p.caption, 400) as caption, p.published_at,
      a.brand->>'name' as brand, p.upload->>'thumb_url' as thumb_url, p.upload->'first_text' as first_text,
      coalesce((select x.url from postroom.media x where x.id = p.cover_media_id and x.deleted_at is null), m.poster_url,
        case when m.kind = 'image' and m.deleted_at is null then m.url end) as cover
    from postroom.posts p join postroom.accounts a on a.id = p.account_id left join postroom.media m on m.id = p.media_ids[1]
    where p.status = 'published' and p.external_id is not null and p.published_at is not null and p.platform in ('instagram', 'youtube', 'facebook')
      ${near ? db()`and p.published_at between ${new Date(near.at - WEEK)} and ${new Date(near.at + WEEK)} and (a.id = ${near.account_id} or a.brand->>'name' = ${near.brand || ''})` : db()``}
    order by p.published_at desc limit 1500`);
}

/** The ids of the same video on the other apps. */
export async function sameVideo(p) {
  if (!p.published_at) return [];
  const list = await loadVideos({ near: { at: new Date(p.published_at).getTime(), account_id: p.account_id, brand: p.brand } });
  return (list.find((v) => v.ids.includes(p.id))?.ids || []).filter((id) => id !== p.id);
}

/** Comments on something Postroom has no post for still get their own group. */
export const looseKey = (accountId, externalId) => `m:${mediaKey(accountId, externalId)}`;

/** The "account:media" pairs of one video, for a comment query. Unknown video: none, never "all". */
export async function videoMedia(key, videos = null) {
  const k = String(key || '');
  if (k.startsWith('m:')) return [k.slice(2)];
  const v = (videos || await loadVideos()).find((x) => x.ids.includes(k));
  return v ? v.media : [];
}
