// Daily X copies (owner, 14 Dec 2026: "post reels and statics on X as well, no carousels, post them every day").
// When an Instagram reel or single-image post of a brand goes live, the same file goes to that brand's X account,
// with a short X caption. It carries the Instagram post's approval: the owner asked for these copies every day.
import { db, logEvent, kvGet, kvSet, xPaused } from './core.js';
import { fitForX } from './platforms/x.js';
import { xCaption } from './ai.js';

const KIND = { reel: 'video', image: 'image' };
const GAP = 2 * 3600e3; // at least 2 hours between X posts of one account (X shows fewer of an author's posts in a row)

// When X copies go out, in India time (research, 14 Dec 2026: Indian X engagement peaks 9-11 am and 7-9 pm IST,
// with a smaller lunchtime bump; Tuesday and Wednesday are the strongest days).
const X_WINDOWS = [[9 * 60, 11 * 60], [12 * 60 + 30, 13 * 60 + 30], [19 * 60, 21 * 60 + 30]];
const IST_MIN = 330;
export function nextXSlot(t) {
  const step = 5 * 60000;
  let d = Math.ceil(new Date(t).getTime() / step) * step;
  for (let i = 0; i < 12 * 72; i++, d += step) {
    const m = (Math.floor(d / 60000) + IST_MIN) % 1440;
    if (X_WINDOWS.some(([a, b]) => m >= a && m < b)) return new Date(d);
  }
  return new Date(t);
}

export const inXWindow = (t) => { const m = (Math.floor(new Date(t).getTime() / 60000) + IST_MIN) % 1440; return X_WINDOWS.some(([a, b]) => m >= a && m < b); };

/**
 * When an X post goes out next to an Instagram/YouTube post: 2 to 4 hours later, in a good window, 2 hours clear of the
 * account's other X posts, at an uneven minute (owner, 22 Dec 2026, after X's spam label: X posts went out through the
 * API the same minute as Instagram, a bot pattern X's spam model looks for).
 */
export async function xTimeAfter(accountId, sourceTime, rnd = Math.random) {
  const t = new Date(new Date(sourceTime || Date.now()).getTime() + (2 + 2 * rnd()) * 3600e3);
  const slot = await freeXSlot(accountId, t);
  return new Date(slot.getTime() + (1 + Math.floor(rnd() * 4)) * 60000 + Math.floor(rnd() * 50) * 1000);
}

/** The first good X time at or after `when` that is 2 hours clear of the account's other X posts. */
async function freeXSlot(accountId, when) {
  const taken = (await db()`select coalesce(published_at, scheduled_at) as t from postroom.posts
    where account_id = ${accountId} and status in ('scheduled', 'processing', 'published')
      and coalesce(published_at, scheduled_at) > ${new Date(new Date(when).getTime() - GAP)}`).map((r) => new Date(r.t).getTime());
  let t = nextXSlot(when);
  for (let i = 0; i < 200; i++) {
    const clash = taken.filter((x) => Math.abs(x - t.getTime()) < GAP);
    if (!clash.length) break;
    t = nextXSlot(Math.max(...clash) + GAP);
  }
  return t;
}

/** Make the X copy of a published Instagram post (once). Returns the new post id, or null when nothing to do. */
export async function copyToX(post, { approve = true, when = null, writer = xCaption } = {}) {
  if (post.platform !== 'instagram' || !KIND[post.kind]) return null; // carousels and stories stay on Instagram
  if (xPaused()) return null; // X posting is paused (spam label, 18 Dec 2026)
  const [src] = await db()`select p.*, a.brand, a.username as account_username from postroom.posts p
    join postroom.accounts a on a.id = p.account_id where p.id = ${post.id}`;
  if (!src?.brand?.name || !src.media_ids?.length) return null;
  const [xa] = await db()`select * from postroom.accounts where platform = 'x' and status = 'active' and brand->>'name' = ${src.brand.name}
    order by connected_at limit 1`;
  if (!xa) return null;
  const [dup] = await db()`select id from postroom.posts where account_id = ${xa.id} and options->>'x_source_post' = ${String(src.id)} limit 1`;
  if (dup) return null;
  // the chat that made the post may already have made a proper X version (same cross-post): then no copy
  if (src.group_id) {
    const [own] = await db()`select id from postroom.posts where group_id = ${src.group_id} and platform = 'x' and status <> 'cancelled' limit 1`;
    if (own) return null;
  }
  when = when ? await freeXSlot(xa.id, when) : await xTimeAfter(xa.id, src.published_at || src.scheduled_at || new Date());
  let caption;
  try { caption = await writer({ caption: src.caption || '', brand: src.brand, kind: src.kind }); } catch { caption = null; }
  caption = fitForX(caption || src.caption || '');
  const [row] = await db()`insert into postroom.posts ${db()({
    group_id: src.group_id || null,
    account_id: xa.id,
    platform: 'x',
    kind: KIND[src.kind],
    caption,
    media_ids: src.media_ids,
    cover_media_id: null,
    // no "Follow on X" end card any more (owner, 22 Dec 2026: X can read it as engagement bait; it was added 14 Dec)
    options: db().json({ x_source_post: String(src.id) }),
    scheduled_at: when,
    status: 'scheduled',
    approved_at: approve ? (src.approved_at || new Date()) : null,
    created_by: 'app',
  })} returning id`;
  await logEvent({ postId: row.id, accountId: xa.id, message: `X copy of the Instagram ${src.kind} from @${src.account_username}${approve ? ' (goes out with its approval: daily X copies)' : ''}` });
  return row.id;
}

/** Once per X account, soon after it is connected: line up X copies of the brand's Instagram reels and single images
 *  from the last 3 days (newest first), each waiting for the owner's Approve. */
export async function backfillX({ hours = 72, max = 6 } = {}) {
  const out = [];
  if (xPaused()) return out;
  const xs = await db()`select * from postroom.accounts where platform = 'x' and status = 'active' and brand ? 'name'
    and connected_at > now() - interval '7 days'`;
  for (const xa of xs) {
    const key = `xbackfill:${xa.id}`;
    if (await kvGet(key)) continue;
    const posts = await db()`select p.* from postroom.posts p join postroom.accounts a on a.id = p.account_id
      where a.platform = 'instagram' and a.brand->>'name' = ${xa.brand.name} and p.status = 'published' and p.kind = 'reel'
        and p.published_at > now() - make_interval(hours => ${hours}) order by p.published_at desc limit ${max}`;
    const made = [];
    for (const p of posts) {
      const id = await copyToX(p, { approve: false }).catch((e) => { logEvent({ postId: p.id, level: 'warn', message: `X copy not made: ${e.message}` }); return null; });
      if (id) made.push(id);
    }
    await kvSet(key, { at: new Date().toISOString(), copies: made });
    out.push({ account: xa.username, copies: made.length });
  }
  return out;
}
