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
  const page = account_id ? await pageExtras({ account_id, since, prevSince, days }) : null;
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
    updated_at: (await db()`select max(metrics_at) as t from postroom.posts where status = 'published' ${account_id ? db()`and account_id = ${account_id}` : db()``}`)[0]?.t || null,
    ...(page || {}),
  };
}

const SORTS = {
  published_at: 'published_at', views: "coalesce((metrics->>'views')::bigint, -1)", reach: "coalesce((metrics->>'reach')::bigint, -1)",
  likes: "coalesce((metrics->>'likes')::bigint, -1)", comments: "coalesce((metrics->>'comments')::bigint, -1)",
  shares: "coalesce((metrics->>'shares')::bigint, -1)", saves: "coalesce((metrics->>'saves')::bigint, -1)",
  skip_rate: "coalesce((insights->>'skip_rate')::numeric, 999)", avg_watch_s: "coalesce((insights->>'avg_watch_s')::numeric, -1)",
  trending: 'coalesce(gained_24h, -1)',
  eng_rate: "coalesce((coalesce((metrics->>'likes')::numeric,0) + coalesce((metrics->>'comments')::numeric,0) + coalesce((metrics->>'shares')::numeric,0) + coalesce((metrics->>'saves')::numeric,0)) / nullif((metrics->>'views')::numeric, 0), -1)",
};

/**
 * Every published post of one page, for the content table: sortable, filterable, searchable, paged.
 * Each row also gets how it did against the page's median views over the same period.
 */
export async function content({ account_id, days = 90, kind = null, q = null, sort = 'published_at', dir = 'desc', limit = 25, offset = 0, all = null } = {}) {
  if (!account_id) return { rows: [], total: 0 };
  days = Math.min(Math.max(Number(days) || 90, 1), 3650);
  const since = new Date(Date.now() - days * 864e5);
  const order = SORTS[sort] || SORTS.published_at;
  const direction = String(dir).toLowerCase() === 'asc' ? 'asc' : 'desc';
  limit = Math.min(Math.max(Number(limit) || 25, 1), all ? 2000 : 100);
  offset = Math.max(Number(offset) || 0, 0);
  const where = db()`p.account_id = ${account_id} and p.status = 'published' and p.archived_at is null and p.published_at >= ${since}
    ${kind ? db()`and p.kind = ${kind}` : db()``}
    ${q ? db()`and (p.caption ilike ${`%${q}%`} or p.title ilike ${`%${q}%`})` : db()``}`;
  const [{ total, median, kinds }] = await db()`select count(*)::int as total,
      percentile_cont(0.5) within group (order by (p.metrics->>'views')::numeric) as median,
      (select coalesce(json_agg(distinct k.kind), '[]') from postroom.posts k where k.account_id = ${account_id} and k.status = 'published' and k.archived_at is null and k.published_at >= ${since}) as kinds
    from postroom.posts p where ${where}`;
  const rows = await db()`select * from (select p.id, p.platform, p.kind, p.caption, p.title, p.permalink, p.published_at, p.metrics, p.insights,
      case when p.published_at > now() - interval '24 hours' then (p.metrics->>'views')::bigint
        else (p.metrics->>'views')::bigint - (select m.views from postroom.post_metrics m where m.post_id = p.id and m.at <= now() - interval '24 hours' and m.views is not null order by m.at desc limit 1) end as gained_24h,
      coalesce((select coalesce(m.poster_url, case when m.kind = 'image' then m.url end) from postroom.media m where m.id = p.media_ids[1]), p.upload->>'thumb_url') as thumb
    from postroom.posts p where ${where}) x
    order by ${db().unsafe(order.replace(/\bp\./g, ''))} ${db().unsafe(direction)}, published_at desc
    limit ${limit} offset ${offset}`;
  const typical = await typicalByKind(account_id);
  const med = median == null ? null : Number(median);
  return {
    total, median_views: med, kinds,
    rows: rows.map((r) => {
      const m = r.metrics || {};
      const eng = ['likes', 'comments', 'shares', 'saves'].reduce((n, k) => n + (Number(m[k]) || 0), 0);
      return { ...r, gained_24h: r.gained_24h == null ? null : Number(r.gained_24h), eng_rate: m.views ? Math.round((eng / m.views) * 1000) / 10 : null,
        vs_median: med && m.views != null ? Math.round((m.views / med) * 100) / 100 : null, vs_typical: vsTypical(m.views, typical[r.kind]) };
    }),
    typical,
  };
}

/** Views a post had when it was ~24 hours old (from the stats history), the fair way to compare new and old posts. */
const VIEWS_24H = (alias) => db()`(select m.views from postroom.post_metrics m where m.post_id = ${db()(alias)}.id
  and m.at <= ${db()(alias)}.published_at + interval '24 hours' and m.views is not null order by m.at desc limit 1)`;

/** The page's typical range per format: 25th–75th percentile of views (lifetime and at 24 h) over its last 30 posts of that format. */
export async function typicalByKind(account_id) {
  const rows = await db()`with recent as (
      select p.*, row_number() over (partition by p.kind order by p.published_at desc) as rn
      from postroom.posts p where p.account_id = ${account_id} and p.status = 'published' and p.archived_at is null
        and p.published_at < now() - interval '24 hours' and p.metrics ? 'views')
    select kind, count(*)::int as n,
      percentile_cont(0.25) within group (order by (metrics->>'views')::numeric) as p25,
      percentile_cont(0.5) within group (order by (metrics->>'views')::numeric) as p50,
      percentile_cont(0.75) within group (order by (metrics->>'views')::numeric) as p75,
      percentile_cont(0.25) within group (order by ${VIEWS_24H('recent')}) as d25,
      percentile_cont(0.5) within group (order by ${VIEWS_24H('recent')}) as d50,
      percentile_cont(0.75) within group (order by ${VIEWS_24H('recent')}) as d75
    from recent where rn <= 30 group by kind`;
  const out = {};
  for (const r of rows) {
    const num = (x) => (x == null ? null : Math.round(Number(x)));
    out[r.kind] = { n: r.n, p25: num(r.p25), p50: num(r.p50), p75: num(r.p75), d25: num(r.d25), d50: num(r.d50), d75: num(r.d75) };
  }
  return out;
}
export const MIN_TYPICAL = 5;
/** 'above' / 'typical' / 'below' against the page's usual range for that format (needs 5+ earlier posts). */
export function vsTypical(views, t) {
  if (views == null || !t || t.n < MIN_TYPICAL || t.p50 == null) return null;
  const ratio = t.p50 ? Math.round((views / t.p50) * 10) / 10 : null;
  const band = views > t.p75 ? 'above' : views < t.p25 ? 'below' : 'typical';
  return { ratio, band };
}

async function pageExtras({ account_id, since, prevSince, days }) {
  const typical = await typicalByKind(account_id);
  const dailyPrev = await db()`select date_trunc('day', published_at)::date as day, count(*)::int as posts,
      coalesce(sum((metrics->>'views')::bigint), 0)::bigint as views,
      coalesce(sum(coalesce((metrics->>'likes')::bigint, 0) + coalesce((metrics->>'comments')::bigint, 0) + coalesce((metrics->>'shares')::bigint, 0) + coalesce((metrics->>'saves')::bigint, 0)), 0)::bigint as engagements
    from postroom.posts p where account_id = ${account_id} and status = 'published' and archived_at is null and published_at >= ${prevSince} and published_at < ${since}
    group by 1 order by 1`;
  const marks = await db()`select id, kind, published_at, left(coalesce(nullif(title, ''), caption, ''), 70) as label
    from postroom.posts where account_id = ${account_id} and status = 'published' and archived_at is null and published_at >= ${since}
    order by published_at limit 300`;
  const formats = await db()`select kind, count(*)::int as posts,
      percentile_cont(0.5) within group (order by (metrics->>'views')::numeric) as median_views,
      round(avg((coalesce((metrics->>'likes')::numeric,0) + coalesce((metrics->>'comments')::numeric,0) + coalesce((metrics->>'shares')::numeric,0) + coalesce((metrics->>'saves')::numeric,0)) / nullif((metrics->>'views')::numeric, 0)) * 100, 1) as eng_rate
    from postroom.posts where account_id = ${account_id} and status = 'published' and archived_at is null and published_at >= ${since} and metrics ? 'views'
    group by kind order by posts desc`;
  const recent = await db()`select p.id, p.kind, p.title, p.caption, p.permalink, p.published_at, p.metrics, p.insights,
      ${VIEWS_24H('p')} as views_24h,
      coalesce((select coalesce(m.poster_url, case when m.kind = 'image' then m.url end) from postroom.media m where m.id = p.media_ids[1]), p.upload->>'thumb_url') as thumb
    from postroom.posts p where p.account_id = ${account_id} and p.status = 'published' and p.archived_at is null
    order by p.published_at desc limit 8`;
  return {
    typical,
    daily_prev: dailyPrev.map((r) => ({ day: r.day, posts: Number(r.posts), views: Number(r.views), engagements: Number(r.engagements) })),
    marks: marks.map((m) => ({ ...m, label: m.label || '' })),
    formats: formats.map((f) => ({ kind: f.kind, posts: f.posts, median_views: f.median_views == null ? null : Math.round(Number(f.median_views)), eng_rate: f.eng_rate == null ? null : Number(f.eng_rate) })),
    recent: recent.map((r) => {
      const ageH = (Date.now() - new Date(r.published_at)) / 3600e3;
      const t = typical[r.kind];
      // under a day old: compare what it has now with what posts usually have at 24 h; older: its 24 h number
      const v24 = r.views_24h == null ? null : Number(r.views_24h);
      const cmp = ageH < 24 ? r.metrics?.views : v24;
      const tt = t && t.d50 != null ? { n: t.n, p25: t.d25, p50: t.d50, p75: t.d75 } : null;
      return { ...r, views_24h: v24, age_h: Math.round(ageH * 10) / 10, vs_typical_24h: ageH >= 24 ? vsTypical(cmp, tt) : null, typical_24h: tt?.p50 ?? null };
    }),
  };
}
