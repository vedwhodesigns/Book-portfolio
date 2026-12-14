// Daily X copies (owner, 14 Dec 2026: "post reels and statics on X as well, no carousels, post them every day").
// When an Instagram reel or single-image post of a brand goes live, the same file goes to that brand's X account,
// with a short X caption. It carries the Instagram post's approval: the owner asked for these copies every day.
import { db, logEvent } from './core.js';
import { fitForX } from './platforms/x.js';
import { xCaption } from './ai.js';

const KIND = { reel: 'video', image: 'image' };

/** Make the X copy of a published Instagram post (once). Returns the new post id, or null when nothing to do. */
export async function copyToX(post, { approve = true, when = new Date(), writer = xCaption } = {}) {
  if (post.platform !== 'instagram' || !KIND[post.kind]) return null; // carousels and stories stay on Instagram
  const [src] = await db()`select p.*, a.brand, a.username as account_username from postroom.posts p
    join postroom.accounts a on a.id = p.account_id where p.id = ${post.id}`;
  if (!src?.brand?.name || !src.media_ids?.length) return null;
  const [xa] = await db()`select * from postroom.accounts where platform = 'x' and status = 'active' and brand->>'name' = ${src.brand.name}
    order by connected_at limit 1`;
  if (!xa) return null;
  const [dup] = await db()`select id from postroom.posts where account_id = ${xa.id} and options->>'x_source_post' = ${String(src.id)} limit 1`;
  if (dup) return null;
  // at least 2 hours between X posts of one account (X shows fewer of an author's posts in a row)
  const [last] = await db()`select max(coalesce(published_at, scheduled_at)) as t from postroom.posts
    where account_id = ${xa.id} and status in ('scheduled', 'processing', 'published')`;
  if (last?.t && new Date(last.t).getTime() + 2 * 3600e3 > new Date(when).getTime()) when = new Date(new Date(last.t).getTime() + 2 * 3600e3);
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
    options: db().json({ x_source_post: String(src.id) }),
    scheduled_at: when,
    status: 'scheduled',
    approved_at: approve ? (src.approved_at || new Date()) : null,
    created_by: 'app',
  })} returning id`;
  await logEvent({ postId: row.id, accountId: xa.id, message: `X copy of the Instagram ${src.kind} from @${src.account_username}${approve ? ' (goes out with its approval: daily X copies)' : ''}` });
  return row.id;
}
