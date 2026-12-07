// Analytics per page: every Instagram account, YouTube channel and Facebook Page gets its own dashboard.
// Built on what the best analytics tools do:
//  - metric tabs over one chart, previous period as a faint line, a tick for each post (YouTube Studio, Plausible, Stripe)
//  - every post judged against the page's own typical range for its format, and at the same age (24 h) (YouTube)
//  - a content table that scales: sort on any column incl. "fastest growing" (TikTok), format chips, search,
//    column picker saved per page and CSV export (Metricool, Sprout), cards on phones.
import { useState, useEffect } from 'preact/hooks';
import { api, fmtNum, fmtDate, relTime } from '../api.js';
import { useApp, useAsync, Seg, PF, Avatar, Empty, Spinner, KIND, Icon } from '../ui.jsx';
import { LineChart } from '../charts.jsx';
import { AccountAudience } from './Insights.jsx';

const PERIODS = [{ value: 7, label: '7d' }, { value: 28, label: '28d' }, { value: 90, label: '90d' }, { value: 365, label: '1y' }];
export const pageHref = (id) => `#/analytics?page=${id}`;
export const pageName = (a) => (a.platform === 'facebook' ? a.name || a.username : `@${a.username}`);
const followerWord = (a) => (a.platform === 'youtube' ? 'subscribers' : 'followers');
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const pct = (cur, prev) => (prev ? ((cur - prev) / prev) * 100 : null);
const dayX = (d) => new Date(`${String(d).slice(0, 10)}T12:00:00Z`).getTime();
const xFmt = (x, long) => fmtDate(new Date(x), long ? { weekday: 'short', day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short' });
const fmtSec = (s) => (s == null ? '–' : s >= 60 ? `${Math.floor(s / 60)}m ${Math.round(s % 60)}s` : `${Math.round(s * 10) / 10}s`);
const per = (n) => (n == null ? '–' : `${Math.round(n * 10) / 10}%`);
const exact = (n) => (n == null ? '' : Number(n).toLocaleString('en-IN'));
const store = { get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } } };

function Change({ value, invert = false, suffix = '%' }) {
  if (value == null || !Number.isFinite(value)) return <span class="chg flat">–</span>;
  const flat = Math.abs(value) < 0.5;
  const good = invert ? value < 0 : value > 0;
  return <span class={`chg ${flat ? 'flat' : good ? 'up' : 'down'}`}>{flat ? '±0' : `${value > 0 ? '▲' : '▼'} ${Math.abs(Math.round(value))}`}{suffix}</span>;
}

/** "2.3× typical" / "Typical" / "Below typical": the page's own range for this format. */
function Typical({ v, short = false }) {
  if (!v) return null;
  const txt = v.band === 'above' ? `${v.ratio}× typical` : v.band === 'below' ? (short ? 'Below' : 'Below typical') : 'Typical';
  return <span class={`vs ${v.band === 'above' ? (v.ratio >= 2 ? 'hot' : 'up') : v.band === 'below' ? 'down' : 'mid'}`} title="Against this page's usual range (middle half of its last 30 posts of this format)">{txt}</span>;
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
  const [pf, setPf] = useState('');
  const [sortBy, setSortBy] = useState(() => store.get('pr:pages-sort', 'brand'));
  const { data, loading } = useAsync(() => api('analytics', { query: { days } }), [days]);
  const all = accounts.filter((a) => a.status !== 'disconnected');
  const list = all.filter((a) => !pf || a.platform === pf);
  const stat = (id) => data?.by_account.find((x) => x.id === id) || {};
  const totalViews = (data?.by_account || []).filter((a) => list.some((l) => l.id === a.id)).reduce((n, a) => n + (a.views || 0), 0);
  const pfs = [...new Set(all.map((a) => a.platform))];
  const groups = sortBy === 'brand'
    ? [...new Set(list.map((a) => a.brand?.name || 'Other pages'))].map((b) => [b, list.filter((a) => (a.brand?.name || 'Other pages') === b)])
    : [[null, [...list].sort((a, b) => (sortBy === 'views' ? (stat(b.id).views || 0) - (stat(a.id).views || 0) : (b.followers_count || 0) - (a.followers_count || 0)))]];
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
        <span class="small muted">{list.length} page{list.length === 1 ? '' : 's'} · <b title={exact(totalViews)}>{fmtNum(totalViews)}</b> views in {days} days</span>
        <span class="grow" />
        {pfs.length > 1 && <Seg value={pf} onChange={setPf} options={[{ value: '', label: 'All' }, ...pfs.map((p) => ({ value: p, label: PF[p]?.label || p }))]} />}
        <Seg value={sortBy} onChange={(v) => { setSortBy(v); store.set('pr:pages-sort', v); }} options={[{ value: 'brand', label: 'By brand' }, { value: 'views', label: 'Most views' }, { value: 'followers', label: 'Most followers' }]} />
        <Seg value={days} onChange={setDays} options={PERIODS} />
      </div>
      {!all.length && <div class="card"><Empty icon="users" title="No pages connected">Connect an Instagram account, YouTube channel or Facebook Page in Accounts. Each one gets its own dashboard here.</Empty></div>}
      {groups.map(([b, items]) => (
        <section key={b || 'all'} class="pages-brand">
          {b && <h2 class="pages-brand-title">{b}</h2>}
          <div class="page-cards">
            {items.map((a) => {
              const st = stat(a.id);
              const f = (data?.followers || []).filter((x) => x.account_id === a.id);
              const gained = f.length > 1 ? f[f.length - 1].followers - f[0].followers : null;
              return (
                <a key={a.id} class="card page-card" href={pageHref(a.id)}>
                  <div class="page-card-top">
                    <Avatar src={a.profile_picture_url} name={a.username} platform={a.platform} size={40} />
                    <div class="grow" style={{ minWidth: 0 }}>
                      <b class="ellipsis" style={{ display: 'block' }}>{pageName(a)}</b>
                      <span class="tiny faint">{PF[a.platform]?.label}</span>
                    </div>
                    {a.status !== 'active' ? <span class="pill warn tiny">Reconnect</span> : <Icon name="chevR" size={16} />}
                  </div>
                  <div class="page-card-main">
                    <div>
                      <div class="tiny faint">Views · {days}d</div>
                      <div class="big num" title={exact(st.views)}>{fmtNum(st.views)}</div>
                      <span class="row" style={{ gap: 6 }}><Change value={pct(st.views || 0, st.prev_views)} /><span class="tiny faint">vs prior {days}d</span></span>
                    </div>
                    <Sparkline points={f.map((x) => ({ y: x.followers }))} />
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
      {all.length > 1 && <a class="btn sm" href={pageHref('all')}><Icon name="chart" size={14} /> All pages combined</a>}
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
  const [compare, setCompare] = useState(() => store.get('pr:compare', true));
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
            <span class="tiny faint">{PF[acct.platform]?.label}{acct.brand?.name ? ` · ${acct.brand.name}` : ''}{data?.updated_at ? ` · updated ${relTime(data.updated_at)}` : ''}{acct.profile_url ? <> · <a href={acct.profile_url} target="_blank" rel="noreferrer">open ↗</a></> : null}</span>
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
  const shift = days * 864e5;
  const prevPts = (fn) => (data.daily_prev || []).map((r) => ({ x: dayX(r.day) + shift, y: fn(r) }));
  const engOf = (r) => (r.views ? Math.round((r.engagements / r.views) * 1000) / 10 : null);

  const metrics = [
    { key: 'views', label: 'Views', value: t.views, change: pct(t.views, pv.views),
      note: hasDailyViews ? 'Daily views on the whole page' : 'Views so far on posts published each day',
      points: hasDailyViews ? insIn.map((r) => ({ x: dayX(r.day), y: r.views })) : data.daily.map((r) => ({ x: dayX(r.day), y: r.views })),
      prev: hasDailyViews ? null : prevPts((r) => r.views) },
    acct.platform !== 'youtube' && { key: 'reach', label: 'Reach', value: reachTotal, change: null,
      note: 'People who saw the page’s content each day', points: insIn.map((r) => ({ x: dayX(r.day), y: r.reach ?? null })) },
    { key: 'followers', label: cap(followerWord(acct)), value: acct.followers_count,
      sub: gained != null ? `${gained >= 0 ? '+' : ''}${fmtNum(gained)} in ${days}d` : null, change: null,
      note: `${cap(followerWord(acct))} over time`, points: f.map((x) => ({ x: dayX(x.day), y: x.followers })) },
    { key: 'eng', label: 'Engagement rate', display: per(eng(t)), change: eng(t) != null && eng(pv) != null ? eng(t) - eng(pv) : null, suffix: ' pts',
      note: 'Likes, comments, shares and saves per 100 views, by publish day',
      points: data.daily.map((r) => ({ x: dayX(r.day), y: engOf(r) })), prev: prevPts(engOf), yFmt: (y) => `${y}%` },
    { key: 'posts', label: 'Posts', value: t.posts, change: pct(t.posts, pv.posts), note: 'Posts published each day',
      points: data.daily.map((r) => ({ x: dayX(r.day), y: r.posts })), prev: prevPts((r) => r.posts) },
  ].filter(Boolean);
  const cur = metrics.find((m) => m.key === metric) || metrics[0];
  const showPrev = compare && cur.prev?.some((p) => p.y != null);
  const series = [
    { key: cur.key, label: `This ${days} days`, color: 'var(--series-total)', points: cur.points },
    ...(showPrev ? [{ key: 'prev', label: `Previous ${days} days`, color: 'var(--text-3)', points: cur.prev, ghost: true, dashed: true }] : []),
  ];
  const marks = (data.marks || []).map((m) => ({ x: dayX(m.published_at), label: `${KIND[m.kind] || m.kind}: ${m.label || 'post'}` }));
  const kinds = Object.keys(data.typical || {});

  return (
    <>
      {head}
      <section class="card hero">
        <div class="metric-tabs" role="tablist" aria-label="Metrics">
          {metrics.map((m) => (
            <button key={m.key} role="tab" aria-selected={m.key === cur.key} class={`metric-tab ${m.key === cur.key ? 'on' : ''}`} onClick={() => setMetric(m.key)}>
              <span class="mt-label">{m.label}</span>
              <span class="mt-value num" title={exact(m.value)}>{m.display ?? fmtNum(m.value)}</span>
              <span class="mt-sub">{m.sub ? <span class="faint">{m.sub}</span> : m.change != null ? <><Change value={m.change} suffix={m.suffix} /><span class="faint"> vs prior {days}d</span></> : <span class="faint">&nbsp;</span>}</span>
            </button>
          ))}
        </div>
        <div class="hero-chart">
          {cur.points.filter((p) => p.y != null).length > 1
            ? <LineChart series={series} area height={240} xFmt={xFmt} yFmt={cur.yFmt} markers={cur.key === 'followers' || cur.key === 'reach' || cur.key === 'views' ? marks : null} ariaLabel={`${cur.label} for ${pageName(acct)}`} />
            : <p class="small muted" style={{ margin: '40px 0', textAlign: 'center' }}>Not enough data for this chart yet. It fills in as posts go out and stats come back.</p>}
          <div class="row wrap" style={{ gap: 12, marginTop: 6 }}>
            <span class="tiny faint grow">{cur.note}{cur.key === 'reach' || (cur.key === 'views' && hasDailyViews) ? ' (Meta and Google share the last 30 days)' : ''}. {marks.length > 0 && (cur.key !== 'eng' && cur.key !== 'posts') ? 'Ticks on the axis mark each post.' : ''}</span>
            {cur.prev && <label class="tiny row" style={{ gap: 6, cursor: 'pointer' }}><input type="checkbox" checked={compare} onChange={(e) => { setCompare(e.currentTarget.checked); store.set('pr:compare', e.currentTarget.checked); }} /> Compare with previous {days} days</label>}
          </div>
        </div>
      </section>

      {data.recent?.length > 0 && (
        <section class="card pad" style={{ marginBottom: 14 }}>
          <div class="row"><h2 class="grow" style={{ margin: 0 }}>Latest posts</h2><span class="tiny faint">views at 24 hours, against this page's typical</span></div>
          <div class="recent-strip">
            {data.recent.map((p) => {
              const fresh = p.age_h < 24;
              return (
                <button key={p.id} class="recent-card" onClick={() => openPost(p.id)} title={p.title || p.caption}>
                  <span class="recent-thumb">{p.thumb ? <img src={p.thumb} alt="" loading="lazy" /> : <span class="top-ph">{KIND[p.kind]}</span>}{fresh && <span class="live-dot" title="Under 24 hours old">LIVE</span>}</span>
                  <span class="recent-body">
                    <span class="tiny faint">{KIND[p.kind]} · {relTime(p.published_at)}</span>
                    <b class="num" title={exact(fresh ? p.metrics?.views : p.views_24h)}>{fmtNum(fresh ? p.metrics?.views : p.views_24h ?? p.metrics?.views)}</b>
                    <span class="tiny faint">{fresh ? `so far · typical at 24 h ${p.typical_24h != null ? fmtNum(p.typical_24h) : '–'}` : p.views_24h != null ? `at 24 h · now ${fmtNum(p.metrics?.views)}` : `views · now`}</span>
                    {fresh ? (p.typical_24h ? <span class="recent-bar"><span style={{ width: `${Math.min(100, ((p.metrics?.views || 0) / p.typical_24h) * 100)}%` }} /></span> : null) : <Typical v={p.vs_typical_24h} />}
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}

      <div class="an-grid">
        <section class="card pad">
          <div class="row"><h2 class="grow">Top content</h2><span class="tiny faint">most views · {days}d</span></div>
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
            {acct.platform === 'instagram' && <div><span class="faint small">Avg skip rate (first 3 s)</span><b class="num">{per(t.skip_rate)}</b><Change value={t.skip_rate != null && pv.skip_rate != null ? t.skip_rate - pv.skip_rate : null} invert suffix=" pts" /></div>}
            <div><span class="faint small">Avg watch time</span><b class="num">{fmtSec(t.avg_watch_s)}</b><Change value={pv.avg_watch_s ? pct(t.avg_watch_s, pv.avg_watch_s) : null} /></div>
            {acct.platform !== 'youtube' && <div><span class="faint small">Shares</span><b class="num">{fmtNum(t.shares)}</b><Change value={pct(t.shares, pv.shares)} /></div>}
            {acct.platform === 'instagram' && <div><span class="faint small">Saves</span><b class="num">{fmtNum(t.saves)}</b><Change value={pct(t.saves, pv.saves)} /></div>}
            <div><span class="faint small">{acct.platform === 'facebook' ? 'Reactions' : 'Likes'}</span><b class="num">{fmtNum(t.likes)}</b><Change value={pct(t.likes, pv.likes)} /></div>
            <div><span class="faint small">Comments</span><b class="num">{fmtNum(t.comments)}</b><Change value={pct(t.comments, pv.comments)} /></div>
          </div>
          {data.formats?.length > 0 && (
            <>
              <div class="divider" />
              <div class="label">By format · {days}d</div>
              <table class="table compact">
                <thead><tr><th>Format</th><th class="r">Posts</th><th class="r">Median views</th><th class="r">Eng.</th></tr></thead>
                <tbody>{data.formats.map((x) => <tr key={x.kind}><td>{KIND[x.kind] || x.kind}</td><td class="r">{x.posts}</td><td class="r num">{fmtNum(x.median_views)}</td><td class="r">{per(x.eng_rate)}</td></tr>)}</tbody>
              </table>
            </>
          )}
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

      <ContentTable acct={acct} days={days} onOpen={openPost} typicalKinds={kinds} />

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
  { key: 'trending', label: '+24h', title: 'Views gained in the last 24 hours' },
  { key: 'reach', label: 'Reach', hide: (pf) => pf === 'youtube' },
  { key: 'likes', label: 'Likes', pfLabel: { facebook: 'Reactions' } },
  { key: 'comments', label: 'Comments' },
  { key: 'shares', label: 'Shares', hide: (pf) => pf === 'youtube' },
  { key: 'saves', label: 'Saves', hide: (pf) => pf !== 'instagram' },
  { key: 'eng_rate', label: 'Eng. rate' },
  { key: 'skip_rate', label: 'Skip', hide: (pf) => pf !== 'instagram', title: 'Skip rate: left in the first 3 seconds' },
  { key: 'avg_watch_s', label: 'Avg watch' },
];
const DEFAULT_HIDDEN = ['reach', 'shares', 'saves'];
const SORTS = [{ value: 'published_at', label: 'Newest' }, { value: 'views', label: 'Most views' }, { value: 'trending', label: 'Fastest growing' }, { value: 'eng_rate', label: 'Most engaging' }];

function ContentTable({ acct, days, onOpen }) {
  const [sort, setSort] = useState({ key: 'published_at', dir: 'desc' });
  const [kind, setKind] = useState('');
  const [q, setQ] = useState('');
  const [qLive, setQLive] = useState('');
  const [page, setPage] = useState(0);
  const [size, setSize] = useState(() => store.get('pr:ct-size', 25));
  const [hidden, setHidden] = useState(() => store.get(`pr:ct-cols:${acct.id}`, DEFAULT_HIDDEN));
  const [picker, setPicker] = useState(false);
  const [exporting, setExporting] = useState(false);
  useEffect(() => { const tm = setTimeout(() => { setQ(qLive.trim()); setPage(0); }, 300); return () => clearTimeout(tm); }, [qLive]);
  useEffect(() => setPage(0), [days, kind, sort.key, sort.dir, size]);
  const query = { account_id: acct.id, days, kind: kind || null, q: q || null, sort: sort.key, dir: sort.dir };
  const { data, loading } = useAsync(() => api('analytics/content', { query: { ...query, limit: size, offset: page * size } }), [acct.id, days, kind, q, sort.key, sort.dir, page, size]);
  const avail = COLS.filter((c) => !c.hide?.(acct.platform));
  const cols = avail.filter((c) => !hidden.includes(c.key));
  const label = (c) => c.pfLabel?.[acct.platform] || c.label;
  const toggleCol = (k) => { const next = hidden.includes(k) ? hidden.filter((x) => x !== k) : [...hidden, k]; setHidden(next); store.set(`pr:ct-cols:${acct.id}`, next); };
  const head = (k, text, title) => (
    <th class={`r sortable ${sort.key === k ? 'on' : ''}`} aria-sort={sort.key === k ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'} title={title}>
      <button onClick={() => setSort((s) => ({ key: k, dir: s.key === k && s.dir === 'desc' ? 'asc' : 'desc' }))}>{text}{sort.key === k ? (sort.dir === 'asc' ? ' ↑' : ' ↓') : ''}</button>
    </th>
  );
  const raw = (r, k) => (k === 'eng_rate' ? r.eng_rate : k === 'skip_rate' ? r.insights?.skip_rate : k === 'avg_watch_s' ? r.insights?.avg_watch_s : k === 'trending' ? r.gained_24h : r.metrics?.[k]);
  const val = (r, k) => {
    const v = raw(r, k);
    if (v == null) return '–';
    if (k === 'eng_rate' || k === 'skip_rate') return `${v}%`;
    if (k === 'avg_watch_s') return fmtSec(v);
    if (k === 'trending') return v > 0 ? `+${fmtNum(v)}` : '0';
    return fmtNum(v);
  };
  const exportCsv = async () => {
    setExporting(true);
    try {
      const all = await api('analytics/content', { query: { ...query, all: 1, limit: 2000, offset: 0 } });
      const keys = avail.map((c) => c.key);
      const esc = (x) => `"${String(x ?? '').replace(/"/g, '""')}"`;
      const lines = [['Posted', 'Format', 'Caption', 'Link', 'Vs typical', ...avail.map(label)].map(esc).join(',')];
      for (const r of all.rows) lines.push([new Date(r.published_at).toISOString().slice(0, 16).replace('T', ' '), KIND[r.kind] || r.kind, (r.title || r.caption || '').replace(/\s+/g, ' ').slice(0, 300), r.permalink || '', r.vs_typical ? `${r.vs_typical.band} (${r.vs_typical.ratio}x)` : '', ...keys.map((k) => raw(r, k))].map(esc).join(','));
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' }));
      a.download = `${acct.username}-posts-${days}d.csv`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    } finally { setExporting(false); }
  };
  const pages = data ? Math.max(1, Math.ceil(data.total / size)) : 1;
  return (
    <section class="card pad content-table" style={{ marginTop: 14 }}>
      <div class="ct-bar">
        <h2 style={{ margin: 0 }}>All content <span class="faint small">{data ? `${fmtNum(data.total)} posts · ${days}d` : ''}</span></h2>
        {loading && <Spinner />}
        <span class="grow" />
        <input class="input sm" type="search" placeholder="Search captions" value={qLive} onInput={(e) => setQLive(e.currentTarget.value)} aria-label="Search captions" />
        <select class="select sm" value={sort.key} onChange={(e) => setSort({ key: e.currentTarget.value, dir: 'desc' })} aria-label="Sort">
          {SORTS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          {!SORTS.some((o) => o.value === sort.key) && <option value={sort.key}>By {label(COLS.find((c) => c.key === sort.key) || { label: sort.key })}</option>}
        </select>
        <span class="ct-pick">
          <button class="btn sm" onClick={() => setPicker((v) => !v)} aria-expanded={picker}>Columns</button>
          {picker && (
            <span class="ct-pick-menu card">
              {avail.map((c) => <label key={c.key} class="row small" style={{ gap: 8 }}><input type="checkbox" checked={!hidden.includes(c.key)} onChange={() => toggleCol(c.key)} />{label(c)}</label>)}
            </span>
          )}
        </span>
        <button class="btn sm" disabled={exporting || !data?.total} onClick={exportCsv} title="Download every post in this view as CSV">{exporting ? <Spinner /> : <Icon name="download" size={14} />}<span class="hide-sm"> CSV</span></button>
      </div>
      {data?.kinds?.length > 1 && (
        <div class="row wrap" style={{ gap: 6, margin: '10px 0 0' }}>
          {[{ value: '', label: 'All formats' }, ...data.kinds.map((k) => ({ value: k, label: KIND[k] || k }))].map((o) => <button key={o.value} class={`chip-filter ${kind === o.value ? 'on' : ''}`} onClick={() => setKind(o.value)}>{o.label}</button>)}
        </div>
      )}
      <p class="tiny faint" style={{ margin: '10px 0 8px' }}>The badge compares each post with this page's usual range for that format (the middle half of its last 30 posts). Pages need 5 earlier posts of a format before it shows.</p>

      <div class="table-wrap ct-table">
        <table class="table">
          <thead>
            <tr>
              <th>Post</th>
              {head('published_at', 'Posted')}
              {cols.map((c) => head(c.key, label(c), c.title))}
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
                      <div class="row" style={{ gap: 6 }}><span class="tiny faint">{KIND[r.kind]}</span><Typical v={r.vs_typical} /></div>
                    </div>
                  </div>
                </td>
                <td class="r small faint" title={new Date(r.published_at).toLocaleString()}>{fmtDate(new Date(r.published_at), { day: 'numeric', month: 'short' })}</td>
                {cols.map((c) => <td key={c.key} class={`r num ${c.key === sort.key ? 'sorted' : ''} ${c.key === 'trending' && r.gained_24h > 0 ? 'up' : ''}`} title={exact(raw(r, c.key))}>{val(r, c.key)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div class="ct-cards">
        {(data?.rows || []).map((r) => (
          <button key={r.id} class="ct-card" onClick={() => onOpen(r.id)}>
            {r.thumb ? <img class="ct-thumb" src={r.thumb} alt="" loading="lazy" /> : <span class="ct-thumb" />}
            <span class="grow" style={{ minWidth: 0 }}>
              <span class="small ellipsis" style={{ display: 'block' }}>{r.title || r.caption || 'No caption'}</span>
              <span class="row tiny faint" style={{ gap: 6 }}>{KIND[r.kind]} · {fmtDate(new Date(r.published_at), { day: 'numeric', month: 'short' })}<Typical v={r.vs_typical} short /></span>
              <span class="ct-card-stats">{cols.slice(0, 4).map((c) => <span key={c.key}><b class="num">{val(r, c.key)}</b> <span class="faint">{label(c).toLowerCase()}</span></span>)}</span>
            </span>
          </button>
        ))}
      </div>

      {data && data.total === 0 && <p class="small muted" style={{ textAlign: 'center' }}>No posts match. Try a longer period or clear the search.</p>}
      {data && data.total > 0 && (
        <div class="row wrap" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 10 }}>
          <select class="select sm" value={size} onChange={(e) => { const n = Number(e.currentTarget.value); setSize(n); store.set('pr:ct-size', n); }} aria-label="Posts per page">
            {[10, 25, 50, 100].map((n) => <option key={n} value={n}>{n} per page</option>)}
          </select>
          <span class="tiny faint">{page * size + 1}–{Math.min(data.total, (page + 1) * size)} of {fmtNum(data.total)}</span>
          <button class="btn sm" disabled={page === 0} onClick={() => setPage((p) => p - 1)} aria-label="Previous page"><Icon name="chevL" size={14} /></button>
          <button class="btn sm" disabled={page + 1 >= pages} onClick={() => setPage((p) => p + 1)} aria-label="Next page"><Icon name="chevR" size={14} /></button>
        </div>
      )}
    </section>
  );
}
