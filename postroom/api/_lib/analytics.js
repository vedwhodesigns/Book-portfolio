// Analytics rollups for the dashboard and the MCP tool.
import { db } from './core.js';

export async function overview({ days = 30, platform: pf = null, account_id = null } = {}) {
  days = Math.min(Math.max(Number(days) || 30, 1), 365);
  const since = new Date(Date.now() - days * 864e5);
  const prevSince = new Date(Date.now() - 2 * days * 864e5);
  const filt = (alias = 'p') => db()`
    ${pf ? db()`and ${db()(alias)}.platform = ${pf}` : db()``}
    ${account_id ? db()`and ${db()(alias)}.account_id = ${account_id}` : db()``}`;

  const sumQuery = (from, to) => db()`select
      count(*)::int as posts,
      coalesce(sum((metrics->>'views')::bigint), 0)::bigint as views,
      coalesce(sum((metrics->>'likes')::bigint), 0)::bigint as likes,
      coalesce(sum((metrics->>'comments')::bigint), 0)::bigint as comments,
      coalesce(sum((metrics->>'shares')::bigint), 0)::bigint as shares,
      coalesce(sum((metrics->>'saves')::bigint), 0)::bigint as saves,
      coalesce(sum((metrics->>'reach')::bigint), 0)::bigint as reach,
      round(avg((insights->>'skip_rate')::numeric), 1) as skip_rate,
      round(avg((insights->>'avg_watch_s')::numeric), 1) as avg_watch_s
    from postroom.posts p where status = 'published' and archived_at is null and published_at >= ${from} and published_at < ${to} ${filt()}`;
  const [[cur], [prev]] = await Promise.all([sumQuery(since, new Date()), sumQuery(prevSince, since)]);

  const byPlatform = await db()`select platform, count(*)::int as posts,
      coalesce(sum((metrics->>'views')::bigint), 0)::bigint as views,
      coalesce(sum((metrics->>'likes')::bigint), 0)::bigint as likes,
      coalesce(sum((metrics->>'comments')::bigint), 0)::bigint as comments,
      coalesce(sum((metrics->>'shares')::bigint), 0)::bigint as shares
    from postroom.posts p where status = 'published' and archived_at is null and published_at >= ${since} ${filt()}
    group by platform order by views desc`;

  const byAccount = await db()`select a.id, a.platform, a.username, a.profile_picture_url, a.followers_count,
      count(p.id)::int as posts,
      coalesce(sum((p.metrics->>'views')::bigint), 0)::bigint as views,
      coalesce(sum((p.metrics->>'likes')::bigint), 0)::bigint as likes,
      coalesce(sum((p.metrics->>'comments')::bigint), 0)::bigint as comments,
      (select coalesce(sum((q.metrics->>'views')::bigint), 0) from postroom.posts q where q.account_id = a.id and q.status = 'published'
        and q.archived_at is null and q.published_at >= ${prevSince} and q.published_at < ${since})::bigint as prev_views
    from postroom.accounts a
    left join postroom.posts p on p.account_id = a.id and p.status = 'published' and p.archived_at is null and p.published_at >= ${since}
    where a.status <> 'disconnected' ${pf ? db()`and a.platform = ${pf}` : db()``} ${account_id ? db()`and a.id = ${account_id}` : db()``}
    group by a.id order by views desc`;

  const daily = await db()`select date_trunc('day', published_at)::date as day, count(*)::int as posts,
      coalesce(sum((metrics->>'views')::bigint), 0)::bigint as views,
      coalesce(sum(coalesce((metrics->>'likes')::bigint, 0) + coalesce((metrics->>'comments')::bigint, 0) + coalesce((metrics->>'shares')::bigint, 0) + coalesce((metrics->>'saves')::bigint, 0)), 0)::bigint as engagements
    from postroom.posts p where status = 'published' and archived_at is null and published_at >= ${since} ${filt()}
    group by 1 order by 1`;

  const followers = await db()`select m.account_id, m.day, m.followers from postroom.account_metrics m
    join postroom.accounts a on a.id = m.account_id
    where m.day >= ${since} and a.status <> 'disconnected'
      ${pf ? db()`and a.platform = ${pf}` : db()``} ${account_id ? db()`and a.id = ${account_id}` : db()``}
    order by m.day`;

  const top = await db()`select p.id, p.platform, p.kind, p.caption, p.title, p.permalink, p.published_at, p.metrics, p.insights,
      a.username,
      coalesce((select coalesce(m.poster_url, case when m.kind = 'image' then m.url end) from postroom.media m where m.id = p.media_ids[1]), p.upload->>'thumb_url') as thumb
    from postroom.posts p join postroom.accounts a on a.id = p.account_id
    where p.status = 'published' and p.archived_at is null and p.published_at >= ${since} ${filt()}
    order by coalesce((p.metrics->>'views')::bigint, 0) desc, p.published_at desc limit ${account_id ? 12 : 10}`;

  const bestHours = await db()`select extract(hour from published_at at time zone ${process.env.APP_TIMEZONE || 'Asia/Kolkata'})::int as hour,
      count(*)::int as posts, round(avg(coalesce((metrics->>'views')::bigint, 0)))::bigint as avg_views
    from postroom.posts p where status = 'published' and archived_at is null and published_at >= ${new Date(Date.now() - 90 * 864e5)} and metrics ? 'views' ${filt()}
    group by 1 order by avg_views desc limit 5`;

  const n = (x) => Number(x || 0);
  const totals = (r) => ({ posts: n(r.posts), views: n(r.views), likes: n(r.likes), comments: n(r.comments), shares: n(r.shares), saves: n(r.saves),
    reach: n(r.reach), skip_rate: r.skip_rate == null ? null : Number(r.skip_rate), avg_watch_s: r.avg_watch_s == null ? null : Number(r.avg_watch_s) });
  return {
    days,
    totals: totals(cur),
    previous: totals(prev),
    by_platform: byPlatform.map((r) => ({ ...r, posts: n(r.posts), views: n(r.views), likes: n(r.likes), comments: n(r.comments), shares: n(r.shares) })),
    by_account: byAccount.map((r) => ({ ...r, followers_count: r.followers_count == null ? null : n(r.followers_count), posts: n(r.posts), views: n(r.views), likes: n(r.likes), comments: n(r.comments), prev_views: n(r.prev_views) })),
    daily: daily.map((r) => ({ day: r.day, posts: n(r.posts), views: n(r.views), engagements: n(r.engagements) })),
    followers: followers.map((r) => ({ account_id: r.account_id, day: r.day, followers: n(r.followers) })),
    top_posts: top,
    best_hours: bestHours.map((r) => ({ hour: r.hour, posts: n(r.posts), avg_views: n(r.avg_views) })),
    updated_at: (await db()`select max(metrics_at) as t from postroom.posts where status = 'published'`)[0]?.t || null,
  };
}

const SORTS = {
  published_at: 'published_at', views: "coalesce((metrics->>'views')::bigint, -1)", reach: "coalesce((metrics->>'reach')::bigint, -1)",
  likes: "coalesce((metrics->>'likes')::bigint, -1)", comments: "coalesce((metrics->>'comments')::bigint, -1)",
  shares: "coalesce((metrics->>'shares')::bigint, -1)", saves: "coalesce((metrics->>'saves')::bigint, -1)",
  skip_rate: "coalesce((insights->>'skip_rate')::numeric, 999)", avg_watch_s: "coalesce((insights->>'avg_watch_s')::numeric, -1)",
  eng_rate: "coalesce((coalesce((metrics->>'likes')::numeric,0) + coalesce((metrics->>'comments')::numeric,0) + coalesce((metrics->>'shares')::numeric,0) + coalesce((metrics->>'saves')::numeric,0)) / nullif((metrics->>'views')::numeric, 0), -1)",
};

/**
 * Every published post of one page, for the content table: sortable, filterable, searchable, paged.
 * Each row also gets how it did against the page's median views over the same period.
 */
export async function content({ account_id, days = 90, kind = null, q = null, sort = 'published_at', dir = 'desc', limit = 25, offset = 0 } = {}) {
  if (!account_id) return { rows: [], total: 0 };
  days = Math.min(Math.max(Number(days) || 90, 1), 3650);
  const since = new Date(Date.now() - days * 864e5);
  const order = SORTS[sort] || SORTS.published_at;
  const direction = String(dir).toLowerCase() === 'asc' ? 'asc' : 'desc';
  limit = Math.min(Math.max(Number(limit) || 25, 1), 100);
  offset = Math.max(Number(offset) || 0, 0);
  const where = db()`p.account_id = ${account_id} and p.status = 'published' and p.archived_at is null and p.published_at >= ${since}
    ${kind ? db()`and p.kind = ${kind}` : db()``}
    ${q ? db()`and (p.caption ilike ${`%${q}%`} or p.title ilike ${`%${q}%`})` : db()``}`;
  const [{ total, median, kinds }] = await db()`select count(*)::int as total,
      percentile_cont(0.5) within group (order by (p.metrics->>'views')::numeric) as median,
      (select coalesce(json_agg(distinct k.kind), '[]') from postroom.posts k where k.account_id = ${account_id} and k.status = 'published' and k.archived_at is null and k.published_at >= ${since}) as kinds
    from postroom.posts p where ${where}`;
  const rows = await db()`select p.id, p.platform, p.kind, p.caption, p.title, p.permalink, p.published_at, p.metrics, p.insights,
      coalesce((select coalesce(m.poster_url, case when m.kind = 'image' then m.url end) from postroom.media m where m.id = p.media_ids[1]), p.upload->>'thumb_url') as thumb
    from postroom.posts p where ${where}
    order by ${db().unsafe(order)} ${db().unsafe(direction)}, p.published_at desc
    limit ${limit} offset ${offset}`;
  const med = median == null ? null : Number(median);
  return {
    total, median_views: med, kinds,
    rows: rows.map((r) => {
      const m = r.metrics || {};
      const eng = ['likes', 'comments', 'shares', 'saves'].reduce((n, k) => n + (Number(m[k]) || 0), 0);
      return { ...r, eng_rate: m.views ? Math.round((eng / m.views) * 1000) / 10 : null, vs_median: med && m.views != null ? Math.round((m.views / med) * 100) / 100 : null };
    }),
  };
}
