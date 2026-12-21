// Competitor watch (owner, 21 Dec 2026: "keep a watch on what they are posting, do not download the video").
// Each brand keeps a list of Instagram and YouTube accounts. Every couple of hours Postroom re-reads their latest posts
// through the official APIs (Instagram Business Discovery, YouTube Data API), the same lookups Research uses: captions,
// type, time, likes, comments, views and the platform's own thumbnail link. Nothing is downloaded.
import { db, HttpError, kvSet } from './core.js';
import { lookupInstagram, lookupYoutube } from './research.js';

export const CHECK_EVERY_H = 2;
const FIRST_READ = 30; // posts read when an account is added, so "their usual" has a baseline
const NEXT_READ = 12; // posts read on each later check (new posts plus fresh numbers on recent ones)
const STANDOUT = 2; // a post with at least twice the account's usual engagement

let ready;
/** The two tables are created the first time they are needed (no manual migration step). */
export function ensureTables() {
  ready ||= db().unsafe(`
    create table if not exists postroom.competitors (
      id uuid primary key default gen_random_uuid(),
      brand text not null,
      platform text not null check (platform in ('instagram', 'youtube')),
      handle text not null,
      name text,
      picture text,
      followers bigint,
      project_id uuid references postroom.research_projects(id) on delete set null,
      last_checked_at timestamptz,
      last_error text,
      added_at timestamptz not null default now(),
      unique (brand, platform, handle)
    );
    create table if not exists postroom.competitor_followers (
      platform text not null,
      handle text not null,
      day date not null,
      followers bigint,
      primary key (platform, handle, day)
    );
    do $$
    declare t text;
    begin
      foreach t in array array['competitors', 'competitor_followers'] loop
        execute format('alter table postroom.%I enable row level security', t);
        if exists (select 1 from pg_roles where rolname = 'postroom_app') then
          execute format('drop policy if exists postroom_app_all on postroom.%I', t);
          execute format('create policy postroom_app_all on postroom.%I for all to postroom_app using (true) with check (true)', t);
          execute format('grant select, insert, update, delete on postroom.%I to postroom_app', t);
        end if;
      end loop;
    end $$;`).catch((e) => { ready = null; throw e; });
  return ready;
}

/** "@Name", a profile or channel link, or a bare name → the platform and a lowercase handle. */
export function parseHandle(platform, input) {
  let s = String(input || '').trim();
  let pf = platform;
  if (/youtube\.com|youtu\.be/i.test(s)) pf = 'youtube';
  else if (/instagram\.com/i.test(s)) pf = 'instagram';
  if (!['instagram', 'youtube'].includes(pf)) throw new HttpError(400, 'Choose Instagram or YouTube.');
  s = s.replace(/^https?:\/\/(www\.|m\.)?(instagram\.com|youtube\.com)\//i, '').replace(/[?#].*$/, '').replace(/\/+$/, '');
  if (pf === 'youtube') {
    const id = /(UC[\w-]{22})/.exec(s);
    if (id) return { platform: pf, handle: id[1] };
    s = s.replace(/^c\/|^user\//i, '');
  }
  s = s.replace(/^@/, '').split('/')[0].toLowerCase();
  if (!/^[\w.-]{1,100}$/.test(s)) throw new HttpError(400, `Give a ${pf === 'youtube' ? 'YouTube @handle or channel link' : 'Instagram @username or profile link'}.`);
  return { platform: pf, handle: s };
}

/** Read one account's latest posts and numbers, and save them on every brand's row for it. */
export async function checkAccount(platform, handle, { limit = NEXT_READ } = {}) {
  await ensureTables();
  try {
    let project_id, followers;
    if (platform === 'instagram') ({ project_id, followers } = await lookupInstagram({ username: handle, limit, quiet: true }));
    else ({ project_id, subscribers: followers } = await lookupYoutube({ channel: /^UC[\w-]{22}$/.test(handle) ? handle : `@${handle}`, limit, quiet: true }));
    const [p] = await db()`select niche, meta from postroom.research_projects where id = ${project_id}`;
    await db()`update postroom.competitors set project_id = ${project_id}, followers = ${followers ?? null}, name = ${p?.niche || null},
      picture = ${p?.meta?.thumbnail || null}, last_checked_at = now(), last_error = null where platform = ${platform} and handle = ${handle}`;
    if (followers != null) {
      await db()`insert into postroom.competitor_followers (platform, handle, day, followers) values (${platform}, ${handle}, current_date, ${followers})
        on conflict (platform, handle, day) do update set followers = excluded.followers`;
    }
    return { ok: true, project_id, followers };
  } catch (e) {
    await db()`update postroom.competitors set last_checked_at = now(), last_error = ${String(e.message).slice(0, 300)} where platform = ${platform} and handle = ${handle}`;
    return { ok: false, error: e.message };
  }
}

export async function addCompetitor({ brand, platform, handle }) {
  await ensureTables();
  if (!brand) throw new HttpError(400, 'Which channel is this competitor for?');
  const h = parseHandle(platform, handle);
  const [row] = await db()`insert into postroom.competitors (brand, platform, handle) values (${String(brand).slice(0, 100)}, ${h.platform}, ${h.handle})
    on conflict (brand, platform, handle) do update set brand = excluded.brand returning *`;
  // an account another brand already watches needs no new read
  const [seen] = await db()`select project_id from postroom.competitors where platform = ${h.platform} and handle = ${h.handle} and project_id is not null and last_error is null limit 1`;
  const r = seen ? await checkAccount(h.platform, h.handle, { limit: NEXT_READ }) : await checkAccount(h.platform, h.handle, { limit: FIRST_READ });
  if (!r.ok && !seen) {
    await db()`delete from postroom.competitors where id = ${row.id}`;
    throw new HttpError(400, r.error);
  }
  const [out] = await db()`select * from postroom.competitors where id = ${row.id}`;
  return out;
}

export async function removeCompetitor({ id, brand, platform, handle }) {
  await ensureTables();
  if (id) return { removed: (await db()`delete from postroom.competitors where id = ${id}`).count };
  const h = parseHandle(platform, handle);
  return { removed: (await db()`delete from postroom.competitors where brand = ${brand} and platform = ${h.platform} and handle = ${h.handle}`).count };
}

/** Scheduler: re-read the accounts not checked for CHECK_EVERY_H hours, a few per run. */
/** The scheduler's last run (counts only), kept in the database so /api/health shows it whichever machine ran it. */
const saveStatus = (s) => kvSet('competitor-watch:last', { at: new Date().toISOString(), host: process.platform === 'win32' ? 'pc' : 'server', ...s }).catch(() => {});
export async function watchTick({ deadline = Date.now() + 40000, max = 4 } = {}) {
  try { await ensureTables(); } catch (e) { await saveStatus({ error: e.message }); throw e; }
  const due = await db()`select platform, handle from postroom.competitors group by platform, handle
    having max(last_checked_at) is null or max(last_checked_at) < now() - make_interval(hours => ${CHECK_EVERY_H})
    order by max(last_checked_at) nulls first limit ${max}`;
  const out = [];
  for (const c of due) {
    if (Date.now() > deadline - 8000) break;
    const r = await checkAccount(c.platform, c.handle);
    out.push(`${c.platform}:${c.handle}${r.ok ? '' : ' failed'}`);
  }
  const [{ n }] = await db()`select count(*)::int as n from postroom.competitors`;
  await saveStatus({ watching: n, checked: out.length, failed: out.filter((x) => x.endsWith(' failed')).length });
  return out;
}

const median = (xs) => { const a = xs.filter((x) => x != null).sort((x, y) => x - y); return a.length ? a[Math.floor((a.length - 1) / 2)] : null; };
const engagement = (p) => (p.platform === 'youtube' ? (p.views != null ? Number(p.views) : null) : (p.likes == null && p.comments == null ? null : Number(p.likes || 0) + Number(p.comments || 0)));

/**
 * What a brand's competitors posted in the last `days` days, newest first, with each account's usual engagement
 * (median of its last 30 posts: likes + comments on Instagram, views on YouTube) and how each post compares to it.
 */
export async function competitorFeed({ brand, days = 7, standoutsOnly = false, limit = 150 } = {}) {
  await ensureTables();
  const d = Math.min(Math.max(Number(days) || 7, 1), 60);
  const list = await db()`select c.*, (select f.followers from postroom.competitor_followers f where f.platform = c.platform and f.handle = c.handle
      and f.day <= current_date - 7 order by f.day desc limit 1) as followers_week_ago
    from postroom.competitors c where ${brand ? db()`c.brand = ${brand}` : db()`true`} order by c.added_at`;
  const ids = [...new Set(list.map((c) => c.project_id).filter(Boolean))];
  const recent = ids.length ? await db()`select project_id, platform, likes, comments, views from (
      select r.*, row_number() over (partition by project_id order by posted_at desc nulls last) as rn
      from postroom.research_posts r where project_id = any(${ids}::uuid[])) x where rn <= 30` : [];
  const usual = new Map(ids.map((id) => [id, median(recent.filter((r) => r.project_id === id).map(engagement))]));
  const posts = ids.length ? await db()`select id, project_id, platform, external_id, url, author, type, posted_at, caption, likes, comments, views,
      duration_s, thumb_url, created_at as first_seen_at
    from postroom.research_posts where project_id = any(${ids}::uuid[]) and posted_at > now() - make_interval(days => ${d})
    order by posted_at desc limit 500` : [];
  const byProject = new Map(list.filter((c) => c.project_id).map((c) => [c.project_id, c]));
  const out = posts.map((p) => {
    const e = engagement(p);
    const u = usual.get(p.project_id);
    const c = byProject.get(p.project_id);
    return {
      id: p.id, competitor_id: c?.id, handle: c?.handle || p.author, platform: p.platform, type: p.type, url: p.url, posted_at: p.posted_at,
      first_line: String(p.caption || '').split('\n').find((x) => x.trim()) || '', caption: p.caption, thumb_url: p.thumb_url,
      likes: p.likes == null ? null : Number(p.likes), comments: p.comments == null ? null : Number(p.comments), views: p.views == null ? null : Number(p.views),
      duration_s: p.duration_s == null ? null : Number(p.duration_s),
      vs_usual: e != null && u ? Math.round((e / u) * 10) / 10 : null,
      standout: e != null && !!u && e >= STANDOUT * u && recent.filter((r) => r.project_id === p.project_id).length >= 6,
    };
  }).filter((p) => !standoutsOnly || p.standout).slice(0, limit);
  const competitors = list.map((c) => {
    const mine = posts.filter((p) => p.project_id && p.project_id === c.project_id);
    const top = out.filter((p) => p.competitor_id === c.id).sort((a, b) => (b.vs_usual || 0) - (a.vs_usual || 0))[0] || null;
    return {
      id: c.id, brand: c.brand, platform: c.platform, handle: c.handle, name: c.name, picture: c.picture,
      followers: c.followers == null ? null : Number(c.followers),
      followers_change_7d: c.followers != null && c.followers_week_ago != null ? Number(c.followers) - Number(c.followers_week_ago) : null,
      posts_in_period: mine.length, per_week: Math.round((mine.length / d) * 7 * 10) / 10,
      last_post_at: mine[0]?.posted_at || null, usual_engagement: c.project_id ? usual.get(c.project_id) ?? null : null,
      usual_is: c.platform === 'youtube' ? 'views' : 'likes + comments',
      top_post: top && top.vs_usual ? { url: top.url, first_line: top.first_line, vs_usual: top.vs_usual } : null,
      last_checked_at: c.last_checked_at, last_error: c.last_error, added_at: c.added_at,
    };
  });
  return {
    brand: brand || null, days: d, check_every_hours: CHECK_EVERY_H,
    summary: { accounts: competitors.length, posts: posts.length, standouts: out.filter((p) => p.standout).length },
    competitors, posts: out,
  };
}

/** Accounts already looked up in Research that this brand doesn't watch yet (one tap to add). */
export async function suggestions({ brand }) {
  await ensureTables();
  return db()`select p.id, case when p.source = 'youtube' then 'youtube' else 'instagram' end as platform,
      lower(regexp_replace(p.name, '^@', '')) as handle, p.niche as name, coalesce((p.meta->>'followers')::bigint, (p.meta->>'subscribers')::bigint) as followers,
      p.meta->>'thumbnail' as picture, p.scraped_at
    from postroom.research_projects p
    where p.source in ('instagram-api', 'youtube') and p.name like '@%'
      and not exists (select 1 from postroom.competitors c where c.brand = ${brand || ''}
        and c.platform = case when p.source = 'youtube' then 'youtube' else 'instagram' end and c.handle = lower(regexp_replace(p.name, '^@', '')))
      and not exists (select 1 from postroom.accounts a where lower(a.username) = lower(regexp_replace(p.name, '^@', '')))
    order by p.scraped_at desc nulls last limit 60`;
}
