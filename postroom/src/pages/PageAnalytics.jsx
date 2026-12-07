// Analytics per page: every Instagram account, YouTube channel and Facebook Page gets its own dashboard.
// Layout follows the best analytics tools: metric tabs over one big chart (YouTube Studio), top content as
// thumbnails (Instagram's professional dashboard), and a full sortable content table that keeps working as posts pile up.
import { useState, useEffect } from 'preact/hooks';
import { api, fmtNum, fmtDate, relTime } from '../api.js';
import { useApp, useAsync, Seg, PF, Avatar, Empty, Spinner, KIND, Icon } from '../ui.jsx';
import { LineChart } from '../charts.jsx';
import { AccountAudience } from './Insights.jsx';

const PERIODS = [{ value: 7, label: '7d' }, { value: 28, label: '28d' }, { value: 90, label: '90d' }, { value: 365, label: '1y' }];
export const pageHref = (id) => `#/analytics?page=${id}`;
export const pageName = (a) => (a.platform === 'facebook' ? a.name || a.username : `@${a.username}`);
const followerWord = (a) => (a.platform === 'youtube' ? 'subscribers' : 'followers');
const pct = (cur, prev) => (prev ? ((cur - prev) / prev) * 100 : null);
const dayX = (d) => new Date(`${String(d).slice(0, 10)}T12:00:00Z`).getTime();
const xFmt = (x, long) => fmtDate(new Date(x), long ? { weekday: 'short', day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short' });
const fmtSec = (s) => (s == null ? '–' : s >= 60 ? `${Math.floor(s / 60)}m ${Math.round(s % 60)}s` : `${Math.round(s * 10) / 10}s`);
const per = (n) => (n == null ? '–' : `${Math.round(n * 10) / 10}%`);

function Change({ value, invert = false, suffix = '' }) {
  if (value == null || !Number.isFinite(value)) return <span class="chg flat">–</span>;
  const good = invert ? value < 0 : value > 0;
  const flat = Math.abs(value) < 0.5;
  return <span class={`chg ${flat ? 'flat' : good ? 'up' : 'down'}`}>{flat ? '' : value > 0 ? '▲ ' : '▼ '}{Math.abs(Math.round(value))}{suffix || '%'}</span>;
}

function Sparkline({ points, w = 120, h = 32 }) {
  const ys = points.map((p) => p.y).filter((y) => y != null);
  if (ys.length < 2) return <svg width={w} height={h} />;
  const min = Math.min(...ys), max = Math.max(...ys);
  const d = points.filter((p) => p.y != null).map((p, i, a) => `${i ? 'L' : 'M'}${((i / (a.length - 1)) * (w - 2) + 1).toFixed(1)},${(h - 2 - ((p.y - min) / (max - min || 1)) * (h - 4)).toFixed(1)}`).join(' ');
  return <svg width={w} height={h} class="spark" aria-hidden="true"><path d={d} fill="none" stroke="var(--series-total)" stroke-width="1.6" stroke-linejoin="round" /></svg>;
}

// ============================== Pages home ==============================
export function PagesHome({ tabs, refresh }) {
  const { accounts } = useApp();
  const [days, setDays] = useState(28);
  const { data, loading } = useAsync(() => api('analytics', { query: { days } }), [days]);
  const list = accounts.filter((a) => a.status !== 'disconnected');
  const stat = (id) => data?.by_account.find((x) => x.id === id) || {};
  const brands = [...new Set(list.map((a) => a.brand?.name || 'Other pages'))];
  const totalViews = (data?.by_account || []).reduce((n, a) => n + (a.views || 0), 0);
  return (
    <>
      <div class="page-head">
        <h1>Analytics</h1>
        {loading && <Spinner />}
        <div class="grow" />
        {refresh}
        {tabs}
      </div>
      <div class="an-filters">
        <span class="small muted">{list.length} pages · <b>{fmtNum(totalViews)}</b> views in {days} days. Open a page for its own dashboard.</span>
        <span class="grow" />
        <Seg value={days} onChange={setDays} options={PERIODS} />
      </div>
      {!list.length && <div class="card"><Empty icon="users" title="No pages connected">Connect an Instagram account, YouTube channel or Facebook Page in Accounts.</Empty></div>}
      {brands.map((b) => (
        <section key={b} class="pages-brand">
          <h2 class="pages-brand-title">{b}</h2>
          <div class="page-cards">
            {list.filter((a) => (a.brand?.name || 'Other pages') === b).map((a) => {
              const st = stat(a.id);
              const f = (data?.followers || []).filter((x) => x.account_id === a.id);
              const gained = f.length > 1 ? f[f.length - 1].followers - f[0].followers : null;
              return (
                <a key={a.id} class="card page-card" href={pageHref(a.id)}>
                  <div class="page-card-top">
                    <Avatar src={a.profile_picture_url} name={a.username} platform={a.platform} size={40} />
                    <div class="grow" style={{ minWidth: 0 }}>
                      <b class="ellipsis" style={{ display: 'block' }}>{pageName(a)}</b>
                      <span class="tiny faint">{PF[a.platform]?.label}{a.status !== 'active' ? ' · needs reconnecting' : ''}</span>
                    </div>
                    <Icon name="chevR" size={16} />
                  </div>
                  <div class="page-card-main">
                    <div>
                      <div class="tiny faint">Views · {days}d</div>
                      <div class="big num">{fmtNum(st.views)}</div>
                      <Change value={pct(st.views || 0, st.prev_views)} />
                    </div>
                    <Sparkline points={(data?.followers || []).filter((x) => x.account_id === a.id).map((x) => ({ y: x.followers }))} />
                  </div>
                  <div class="page-card-foot">
                    <span><b class="num">{fmtNum(a.followers_count)}</b> <span class="faint">{followerWord(a)}</span>{gained ? <span class={gained > 0 ? 'up' : 'down'}> {gained > 0 ? '+' : ''}{fmtNum(gained)}</span> : null}</span>
                    <span><b class="num">{fmtNum(st.posts)}</b> <span class="faint">posts</span></span>
                  </div>
                </a>
              );
            })}
          </div>
        </section>
      ))}
      {list.length > 1 && <a class="btn sm" href={pageHref('all')}><Icon name="chart" size={14} /> All pages combined</a>}
    </>
  );
}

// ============================== One page ==============================
function PageSwitcher({ current }) {
  const { accounts } = useApp();
  const list = accounts.filter((a) => a.status !== 'disconnected');
  if (list.length < 2) return null;
  return (
    <nav class="page-switch" aria-label="Pages">
      {list.map((a) => (
        <a key={a.id} class={`page-switch-item ${a.id === current ? 'on' : ''}`} href={pageHref(a.id)} aria-current={a.id === current ? 'page' : undefined}>
          <Avatar src={a.profile_picture_url} name={a.username} platform={a.platform} size={20} /><span class="ellipsis">{pageName(a)}</span>
        </a>
      ))}
    </nav>
  );
}

export function PageDashboard({ acct, tabs, refresh }) {
  const { openPost } = useApp();
  const [days, setDays] = useState(28);
  const { data, loading } = useAsync(() => api('analytics', { query: { days, account_id: acct.id } }), [days, acct.id]);
  const { data: ins } = useAsync(() => api('analytics/accounts', { query: { account_id: acct.id } }), [acct.id]);
  const items = (ins || []).filter((i) => i.account_id === acct.id);
  const dailyIns = (items.find((i) => i.kind === 'daily')?.data?.days || []).filter((r) => r.day);
  const [metric, setMetric] = useState('views');

  const head = (
    <>
      <div class="page-head">
        <a class="btn sm ghost" href="#/analytics" title="All pages"><Icon name="chevL" size={14} /><span class="hide-sm"> Pages</span></a>
        <div class="row page-title">
          <Avatar src={acct.profile_picture_url} name={acct.username} platform={acct.platform} size={40} />
          <div style={{ minWidth: 0 }}>
            <h1 class="ellipsis">{pageName(acct)}</h1>
            <span class="tiny faint">{PF[acct.platform]?.label}{acct.brand?.name ? ` · ${acct.brand.name}` : ''}{acct.profile_url ? <> · <a href={acct.profile_url} target="_blank" rel="noreferrer">open</a></> : null}</span>
          </div>
        </div>
        {loading && <Spinner />}
        <div class="grow" />
        <Seg value={days} onChange={setDays} options={PERIODS} />
        {refresh}
        {tabs}
      </div>
      <PageSwitcher current={acct.id} />
    </>
  );
  if (!data) return <>{head}<div class="skeleton" style={{ height: 340 }} /></>;

  const t = data.totals, pv = data.previous;
  const f = data.followers.filter((x) => x.account_id === acct.id);
  const gained = f.length > 1 ? f[f.length - 1].followers - f[0].followers : null;
  const eng = (x) => (x.views ? ((x.likes + x.comments + x.shares + x.saves) / x.views) * 100 : null);
  const cutoff = Date.now() - days * 864e5;
  const insIn = dailyIns.filter((r) => dayX(r.day) >= cutoff);
  const sumIns = (k) => (insIn.some((r) => r[k] != null) ? insIn.reduce((n, r) => n + (r[k] || 0), 0) : null);
  const hasDailyViews = insIn.some((r) => r.views != null) && acct.platform !== 'instagram';
  const reachTotal = sumIns('reach') ?? (t.reach || null);

  const metrics = [
    { key: 'views', label: 'Views', value: fmtNum(t.views), change: pct(t.views, pv.views),
      note: hasDailyViews ? 'Daily views on the whole page' : 'Views so far on posts published each day',
      points: hasDailyViews ? insIn.map((r) => ({ x: dayX(r.day), y: r.views })) : data.daily.map((r) => ({ x: dayX(r.day), y: r.views })) },
    acct.platform !== 'youtube' && { key: 'reach', label: 'Reach', value: fmtNum(reachTotal), change: null,
      note: 'People who saw the page’s content each day', points: insIn.map((r) => ({ x: dayX(r.day), y: r.reach ?? null })) },
    { key: 'followers', label: acct.platform === 'youtube' ? 'Subscribers' : 'Followers', value: fmtNum(acct.followers_count),
      sub: gained != null ? `${gained >= 0 ? '+' : ''}${fmtNum(gained)} in ${days}d` : null, change: null,
      note: `${followerWord(acct)[0].toUpperCase()}${followerWord(acct).slice(1)} over time`, points: f.map((x) => ({ x: dayX(x.day), y: x.followers })) },
    { key: 'eng', label: 'Engagement rate', value: per(eng(t)), change: eng(t) != null && eng(pv) != null ? eng(t) - eng(pv) : null, changeSuffix: ' pts',
      note: 'Likes, comments, shares and saves per 100 views, by publish day',
      points: data.daily.map((r) => ({ x: dayX(r.day), y: r.views ? Math.round((r.engagements / r.views) * 1000) / 10 : null })), yFmt: (y) => `${y}%` },
    { key: 'posts', label: 'Posts', value: fmtNum(t.posts), change: pct(t.posts, pv.posts), note: 'Posts published each day', points: data.daily.map((r) => ({ x: dayX(r.day), y: r.posts })) },
  ].filter(Boolean);
  const cur = metrics.find((m) => m.key === metric) || metrics[0];

  return (
    <>
      {head}
      <section class="card hero">
        <div class="metric-tabs" role="tablist">
          {metrics.map((m) => (
            <button key={m.key} role="tab" aria-selected={m.key === cur.key} class={`metric-tab ${m.key === cur.key ? 'on' : ''}`} onClick={() => setMetric(m.key)}>
              <span class="mt-label">{m.label}</span>
              <span class="mt-value num">{m.value}</span>
              <span class="mt-sub">{m.sub ? <span class="faint">{m.sub}</span> : <Change value={m.change} suffix={m.changeSuffix} />}{m.change != null && !m.sub ? <span class="faint"> vs previous {days}d</span> : null}</span>
            </button>
          ))}
        </div>
        <div class="hero-chart">
          {cur.points.filter((p) => p.y != null).length > 1
            ? <LineChart series={[{ key: cur.key, label: cur.label, color: 'var(--series-total)', points: cur.points }]} area height={230} xFmt={xFmt} yFmt={cur.yFmt} ariaLabel={`${cur.label} for ${pageName(acct)}`} />
            : <p class="small muted" style={{ margin: '40px 0', textAlign: 'center' }}>Not enough data for this chart yet.</p>}
          <p class="tiny faint" style={{ margin: '4px 0 0' }}>{cur.note}{cur.key === 'reach' || (cur.key === 'views' && hasDailyViews) ? ' (last 30 days available)' : ''}.</p>
        </div>
      </section>

      <div class="an-grid">
        <section class="card pad">
          <div class="row"><h2 class="grow">Top content</h2><span class="tiny faint">by views · {days}d</span></div>
          {data.top_posts.length === 0 ? <p class="small muted">No posts in this period.</p> : (
            <div class="top-grid">
              {data.top_posts.slice(0, 8).map((p, i) => (
                <button key={p.id} class="top-tile" onClick={() => openPost(p.id)} title={p.title || p.caption}>
                  {p.thumb ? <img src={p.thumb} alt="" loading="lazy" /> : <span class="top-ph">{KIND[p.kind]}</span>}
                  <span class="top-rank">{i + 1}</span>
                  <span class="top-over"><b class="num">{fmtNum(p.metrics?.views)}</b><span>{relTime(p.published_at)}</span></span>
                </button>
              ))}
            </div>
          )}
        </section>
        <section class="card pad">
          <h2>How people watch</h2>
          <div class="stat-list">
            {acct.platform === 'instagram' && <div><span class="faint small">Avg skip rate (first 3 s)</span><b class="num">{per(t.skip_rate)}</b>{t.skip_rate != null && <Change value={pv.skip_rate != null ? t.skip_rate - pv.skip_rate : null} invert suffix=" pts" />}</div>}
            <div><span class="faint small">Avg watch time</span><b class="num">{fmtSec(t.avg_watch_s)}</b>{t.avg_watch_s != null && <Change value={pv.avg_watch_s ? pct(t.avg_watch_s, pv.avg_watch_s) : null} />}</div>
            <div><span class="faint small">Shares</span><b class="num">{fmtNum(t.shares)}</b><Change value={pct(t.shares, pv.shares)} /></div>
            {acct.platform !== 'youtube' && <div><span class="faint small">{acct.platform === 'facebook' ? 'Reactions' : 'Saves'}</span><b class="num">{fmtNum(acct.platform === 'facebook' ? t.likes : t.saves)}</b><Change value={acct.platform === 'facebook' ? pct(t.likes, pv.likes) : pct(t.saves, pv.saves)} /></div>}
            <div><span class="faint small">Comments</span><b class="num">{fmtNum(t.comments)}</b><Change value={pct(t.comments, pv.comments)} /></div>
          </div>
          {data.best_hours.length > 0 && (
            <>
              <div class="divider" />
              <div class="label">Best hours to post (last 90 days)</div>
              <div class="row wrap" style={{ gap: 6 }}>
                {data.best_hours.map((h) => <span key={h.hour} class="pill" title={`${h.posts} posts`}>{new Intl.DateTimeFormat('en', { hour: 'numeric' }).format(new Date(2020, 0, 1, h.hour))} · {fmtNum(h.avg_views)}</span>)}
              </div>
            </>
          )}
        </section>
      </div>

      <ContentTable acct={acct} days={days} onOpen={openPost} />

      <section class="card pad" style={{ marginTop: 14 }}>
        <h2>Audience & daily activity</h2>
        <AccountAudience bare acct={{ ...acct, avatar: acct.profile_picture_url, brand: acct.brand?.name }} items={items} />
      </section>
    </>
  );
}

// ============================== Content table ==============================
const COLS = [
  { key: 'views', label: 'Views' },
  { key: 'reach', label: 'Reach', hide: (pf) => pf === 'youtube' },
  { key: 'likes', label: 'Likes', pfLabel: { facebook: 'Reactions' } },
  { key: 'comments', label: 'Comments' },
  { key: 'shares', label: 'Shares', hide: (pf) => pf === 'youtube' },
  { key: 'saves', label: 'Saves', hide: (pf) => pf !== 'instagram' },
  { key: 'eng_rate', label: 'Eng. rate' },
  { key: 'skip_rate', label: 'Skip', hide: (pf) => pf !== 'instagram' },
  { key: 'avg_watch_s', label: 'Avg watch' },
];

function ContentTable({ acct, days, onOpen }) {
  const [sort, setSort] = useState({ key: 'published_at', dir: 'desc' });
  const [kind, setKind] = useState('');
  const [q, setQ] = useState('');
  const [qLive, setQLive] = useState('');
  const [page, setPage] = useState(0);
  const size = 25;
  useEffect(() => { const t = setTimeout(() => { setQ(qLive.trim()); setPage(0); }, 300); return () => clearTimeout(t); }, [qLive]);
  useEffect(() => setPage(0), [days, kind, sort.key, sort.dir]);
  const { data, loading } = useAsync(() => api('analytics/content', { query: { account_id: acct.id, days: Math.max(days, 90) === days ? days : days, kind: kind || null, q: q || null, sort: sort.key, dir: sort.dir, limit: size, offset: page * size } }), [acct.id, days, kind, q, sort.key, sort.dir, page]);
  const cols = COLS.filter((c) => !c.hide?.(acct.platform));
  const head = (c, label) => (
    <th class={`r sortable ${sort.key === c ? 'on' : ''}`} aria-sort={sort.key === c ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button onClick={() => setSort((s) => ({ key: c, dir: s.key === c && s.dir === 'desc' ? 'asc' : 'desc' }))}>{label}{sort.key === c ? (sort.dir === 'asc' ? ' ↑' : ' ↓') : ''}</button>
    </th>
  );
  const val = (r, k) => {
    if (k === 'eng_rate') return r.eng_rate == null ? '–' : `${r.eng_rate}%`;
    if (k === 'skip_rate') return r.insights?.skip_rate == null ? '–' : `${r.insights.skip_rate}%`;
    if (k === 'avg_watch_s') return fmtSec(r.insights?.avg_watch_s);
    return fmtNum(r.metrics?.[k]);
  };
  const pages = data ? Math.max(1, Math.ceil(data.total / size)) : 1;
  return (
    <section class="card pad content-table" style={{ marginTop: 14 }}>
      <div class="row wrap" style={{ gap: 10, marginBottom: 10 }}>
        <h2 class="grow" style={{ margin: 0 }}>All content <span class="faint small">{data ? `${fmtNum(data.total)} posts · ${days}d` : ''}</span></h2>
        {loading && <Spinner />}
        <input class="input sm" type="search" placeholder="Search captions" value={qLive} onInput={(e) => setQLive(e.currentTarget.value)} style={{ maxWidth: 200 }} aria-label="Search captions" />
        {data?.kinds?.length > 1 && <Seg value={kind} onChange={setKind} options={[{ value: '', label: 'All' }, ...data.kinds.map((k) => ({ value: k, label: KIND[k] || k }))]} />}
      </div>
      {data && data.median_views != null && <p class="tiny faint" style={{ margin: '0 0 8px' }}>Median post: <b>{fmtNum(data.median_views)}</b> views. The coloured badge shows each post against it.</p>}
      <div class="table-wrap">
        <table class="table">
          <thead>
            <tr>
              <th>Post</th>
              {head('published_at', 'Posted')}
              {cols.map((c) => head(c.key, c.pfLabel?.[acct.platform] || c.label))}
            </tr>
          </thead>
          <tbody>
            {(data?.rows || []).map((r) => (
              <tr key={r.id} class="click" onClick={() => onOpen(r.id)}>
                <td>
                  <div class="row" style={{ gap: 8 }}>
                    {r.thumb ? <img class="ct-thumb" src={r.thumb} alt="" loading="lazy" /> : <span class="ct-thumb" />}
                    <div style={{ minWidth: 0 }}>
                      <div class="small ellipsis ct-cap">{r.title || r.caption || <span class="faint">No caption</span>}</div>
                      <div class="row" style={{ gap: 6 }}>
                        <span class="tiny faint">{KIND[r.kind]}</span>
                        {r.vs_median != null && <span class={`vs ${r.vs_median >= 2 ? 'hot' : r.vs_median >= 1 ? 'up' : 'down'}`}>{r.vs_median >= 1 ? `${r.vs_median}×` : `${Math.round(r.vs_median * 100)}%`}</span>}
                      </div>
                    </div>
                  </div>
                </td>
                <td class="r small faint" title={new Date(r.published_at).toLocaleString()}>{fmtDate(new Date(r.published_at), { day: 'numeric', month: 'short' })}</td>
                {cols.map((c) => <td key={c.key} class={`r num ${c.key === sort.key ? 'sorted' : ''}`}>{val(r, c.key)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {data && data.total === 0 && <p class="small muted" style={{ textAlign: 'center' }}>No posts match.</p>}
      {data && data.total > size && (
        <div class="row" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 10 }}>
          <span class="tiny faint">{page * size + 1}–{Math.min(data.total, (page + 1) * size)} of {fmtNum(data.total)}</span>
          <button class="btn sm" disabled={page === 0} onClick={() => setPage((p) => p - 1)} aria-label="Previous page"><Icon name="chevL" size={14} /></button>
          <button class="btn sm" disabled={page + 1 >= pages} onClick={() => setPage((p) => p + 1)} aria-label="Next page"><Icon name="chevR" size={14} /></button>
        </div>
      )}
    </section>
  );
}
