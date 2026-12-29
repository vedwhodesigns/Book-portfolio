// Posts made outside Postroom (straight from the Instagram app, YouTube Studio, the phone) are brought in, so stats,
// hooks and reports cover everything on the account. Each is added once, marked as posted "manually".
import { db, logEvent } from './core.js';
import { accessToken } from './accounts.js';
import { igGet } from './platforms/instagram.js';
import { listUploads } from './platforms/youtube.js';
import { pageVideos } from './platforms/facebook.js';
import { noteLive } from './livepost.js';

const igTime = (t) => new Date(String(t).replace(/([+-]\d\d)(\d\d)$/, '$1:$2'));
const IG_KIND = (m) => (m.media_product_type === 'REELS' || m.media_type === 'VIDEO' ? 'reel' : m.media_type === 'CAROUSEL_ALBUM' ? 'carousel' : 'image');

async function instagramPosts(account, token, since) {
  const out = [];
  let after = null;
  for (let page = 0; page < 6; page++) {
    const r = await igGet(`${account.external_id}/media`, token, {
      fields: 'id,caption,media_type,media_product_type,timestamp,permalink,thumbnail_url,media_url', limit: 50, ...(after ? { after } : {}),
    }, account);
    for (const m of r.data || []) {
      const at = m.timestamp ? igTime(m.timestamp) : null;
      if (at && at < since) return out;
      out.push({ external_id: m.id, kind: IG_KIND(m), caption: m.caption || '', title: null, published_at: at, permalink: m.permalink || null,
        thumb: m.thumbnail_url || (m.media_type === 'IMAGE' ? m.media_url : null) || null });
    }
    after = r.paging?.cursors?.after;
    if (!after || !r.paging?.next) break;
  }
  return out;
}

/** Add every post made on connected accounts in the last `days` days that Postroom doesn't know about yet. */
export async function syncExternalPosts({ days = 60, accountId = null } = {}) {
  const since = new Date(Date.now() - days * 864e5);
  const accounts = await db()`select * from postroom.accounts where status = 'active' and platform in ('instagram', 'youtube', 'facebook')
    ${accountId ? db()`and id = ${accountId}` : db()``}`;
  const added = [];
  const errors = [];
  for (const a of accounts) {
    try {
      const token = await accessToken(a);
      const items = a.platform === 'instagram'
        ? await instagramPosts(a, token, since)
        : a.platform === 'facebook'
          ? await pageVideos({ account: a, token, since })
          : (await listUploads({ token, channelId: a.external_id, max: 50 })).filter((v) => new Date(v.published_at) >= since)
          .map((v) => ({ ...v, published_at: new Date(v.published_at) }));
      if (!items.length) continue;
      const known = new Map((await db()`select * from postroom.posts where account_id = ${a.id}
        and (external_id = any(${items.map((x) => x.external_id)}) or ig_media_id = any(${items.map((x) => x.external_id)}))`)
        .flatMap((r) => [[r.external_id, r], [r.ig_media_id, r]]).filter(([k]) => k));
      for (const it of items) {
        const duration_s = Number(it.duration_s ?? it.length) || null; // for the watch-time curve (we have no file to measure)
        const row = known.get(it.external_id);
        if (row) {
          // keep the picture fresh (Instagram's picture links expire)
          const fresh = { ...(it.thumb && row.created_by === 'manual' ? { thumb_url: it.thumb } : {}), ...(duration_s && !row.upload?.duration_s ? { duration_s } : {}) };
          if (Object.keys(fresh).length) await db()`update postroom.posts set upload = upload || ${db().json(fresh)} where id = ${row.id}`;
          if (row.status === 'published') await noteLive(row, { title: it.title, caption: it.caption });
          continue;
        }
        const [made] = await db()`insert into postroom.posts ${db()({
          account_id: a.id, platform: a.platform, kind: it.kind, caption: it.caption || '', title: it.title || null,
          media_ids: [], status: 'published', scheduled_at: it.published_at, published_at: it.published_at, approved_at: it.published_at,
          external_id: it.external_id, ig_media_id: a.platform === 'instagram' ? it.external_id : null, permalink: it.permalink,
          created_by: 'manual', upload: db().json({ thumb_url: it.thumb || null, synced: true, ...(duration_s ? { duration_s } : {}) }),
        })} returning id`;
        added.push({ id: made.id, account: a.username, platform: a.platform, kind: it.kind });
      }
    } catch (e) {
      errors.push({ account: `${a.platform}:${a.username}`, error: e.message });
    }
  }
  if (added.length) {
    await logEvent({ message: `Synced ${added.length} post(s) made outside Postroom` });
    const { collectMetrics } = await import('./publisher.js');
    await collectMetrics({ force: true, postIds: added.map((x) => x.id), deadline: Date.now() + 120000 }).catch(() => {});
  }
  return { added: added.length, posts: added, errors };
}
