// Analytics per page: every Instagram account, YouTube channel and Facebook Page gets its own dashboard.
// Built on what the best analytics tools do:
//  - metric tabs over one chart, previous period as a faint line, a tick for each post (YouTube Studio, Plausible, Stripe)
//  - every post judged against the page's own typical range for its format, and at the same age (24 h) (YouTube)
//  - a content table that scales: sort on any column incl. "fastest growing" (TikTok), format chips, search,
//    column picker saved per page and CSV export (Metricool, Sprout), cards on phones.
import { useState, useEffect } from 'react';
import { api, fmtNum, fmtDate, relTime } from '../api.js';
import { useApp, useAsync, Seg, PF, Avatar, Empty, Spinner, KIND, Icon, Btn, Card, Chip, Pill, TextField, Check } from '../ui.jsx';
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
  if (value == null || !Number.isFinite(value)) return <span className="chg flat">–</span>;
  const flat = Math.abs(value) < 0.5;
  const good = invert ? value < 0 : value > 0;
  return <span className={`chg ${flat ? 'flat' : good ? 'up' : 'down'}`}>{flat ? '±0' : `${value > 0 ? '▲' : '▼'} ${Math.abs(Math.round(value))}`}{suffix}</span>;
}

/** "2.3× typical" / "Typical" / "Below typical": the page's own range for this format. */
function Typical({ v, short = false }) {
  if (!v) return null;
  const txt = v.band === 'above' ? `${v.ratio}× typical` : v.band === 'below' ? (short ? 'Below' : 'Below typical') : 'Typical';
  return <span className={`vs ${v.band === 'above' ? (v.ratio >= 2 ? 'hot' : 'up') : v.band === 'below' ? 'down' : 'mid'}`} title="Against this page's usual range (middle half of its last 30 posts of this format)">{txt}</span>;
}

function Sparkline({ points, w = 120, h = 32 }) {
  const ys = points.map((p) => p.y).filter((y) => y != null);
  if (ys.length < 2) return <svg width={w} height={h} />;
  const min = Math.min(...ys), max = Math.max(...ys);
  const d = points.filter((p) => p.y != null).map((p, i, a) => `${i ? 'L' : 'M'}${((i / (a.length - 1)) * (w - 2) + 1).toFixed(1)},${(h - 2 - ((p.y - min) / (max - min || 1)) * (h - 4)).toFixed(1)}`).join(' ');
  return <svg width={w} height={h} className="spark" aria-hidden="true"><path d={d} fill="none" stroke="var(--series-total)" strokeWidth="1.6" strokeLinejoin="round" /></svg>;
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
      <div className="page-head">
        <h1>Analytics</h1>
        {loading && <Spinner />}
        <div className="grow" />
        {refresh}
        {tabs}
      </div>
      <div className="an-filters">
        <span className="small muted">{list.length} page{list.length === 1 ? '' : 's'} · <b title={exact(totalViews)}>{fmtNum(totalViews)}</b> views in {days} days</span>
        <span className="grow" />
        {pfs.length > 1 && <Seg value={pf} onChange={setPf} options={[{ value: '', label: 'All' }, ...pfs.map((p) => ({ value: p, label: PF[p]?.label || p }))]} />}
        <Seg value={sortBy} onChange={(v) => { setSortBy(v); store.set('pr:pages-sort', v); }} options={[{ value: 'brand', label: 'By brand' }, { value: 'views', label: 'Most views' }, { value: 'followers', label: 'Most followers' }]} />
        <Seg value={days} onChange={setDays} options={PERIODS} />
      </div>
      {!all.length && <Card><Empty icon="users" title="No pages connected">Connect an Instagram account, YouTube channel or Facebook Page in Accounts. Each one gets its own dashboard here.</Empty></Card>}
      {groups.map(([b, items]) => (
        <section key={b || 'all'} className="pages-brand">
          {b && <h2 className="pages-brand-title">{b}</h2>}
          <div className="page-cards">
            {items.map((a) => {
              const st = stat(a.id);
              const f = (data?.followers || []).filter((x) => x.account_id === a.id);
              const gained = f.length > 1 ? f[f.length - 1].followers - f[0].followers : null;
              return (
                <a key={a.id} className="card page-card" href={pageHref(a.id)}>
                  <div className="page-card-top">
                    <Avatar src={a.profile_picture_url} name={a.username} platform={a.platform} size={40} />
                    <div className="grow" style={{ minWidth: 0 }}>
                      <b className="ellipsis" style={{ display: 'block' }}>{pageName(a)}</b>
                      <span className="tiny faint">{PF[a.platform]?.label}</span>
                    </div>
                    {a.status !== 'active' ? <Pill tone="warn">Reconnect</Pill> : <Icon name="chevR" size={16} />}
                  </div>
                  <div className="page-card-main">
                    <div>
                      <div className="tiny faint">Views · {days}d</div>
                      <div className="big num" title={exact(st.views)}>{fmtNum(st.views)}</div>
                      <span className="row" style={{ gap: 6 }}><Change value={pct(st.views || 0, st.prev_views)} /><span className="tiny faint">vs prior {days}d</span></span>
                    </div>
                    <Sparkline points={f.map((x) => ({ y: x.followers }))} />
                  </div>
                  <div className="page-card-foot">
                    <span><b className="num">{fmtNum(a.followers_count)}</b> <span className="faint">{followerWord(a)}</span>{gained ? <span className={gained > 0 ? 'up' : 'down'}> {gained > 0 ? '+' : ''}{fmtNum(gained)}</span> : null}</span>
                    <span><b className="num">{fmtNum(st.posts)}</b> <span className="faint">posts</span></span>
                  </div>
                </a>
              );
            })}
          </div>
        </section>
      ))}
      {all.length > 1 && <Btn size="sm" href={pageHref('all')}><Icon name="chart" size={14} /> All pages combined</Btn>}
    </>
  );
}

// ============================== One page ==============================
function PageSwitcher({ current }) {
  const { accounts } = useApp();
  const list = accounts.filter((a) => a.status !== 'disconnected');
  if (list.length < 2) return null;
  return (
    <nav className="page-switch" aria-label="Pages">
      {list.map((a) => (
        <a key={a.id} className={`page-switch-item ${a.id === current ? 'on' : ''}`} href={pageHref(a.id)} aria-current={a.id === current ? 'page' : undefined}>
          <Avatar src={a.profile_picture_url} name={a.username} platform={a.platform} size={20} /><span className="ellipsis">{pageName(a)}</span>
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
      <div className="page-head">
        <Btn size="sm" kind="ghost" href="#/analytics" title="All pages"><Icon name="chevL" size={14} /><span className="hide-sm"> Pages</span></Btn>
        <div className="row page-title">
          <Avatar src={acct.profile_picture_url} name={acct.username} platform={acct.platform} size={40} />
          <div style={{ minWidth: 0 }}>
            <h1 className="ellipsis">{pageName(acct)}</h1>
            <span className="tiny faint">{PF[acct.platform]?.label}{acct.brand?.name ? ` · ${acct.brand.name}` : ''}{data?.updated_at ? ` · updated ${relTime(data.updated_at)}` : ''}{acct.profile_url ? <> · <a href={acct.profile_url} target="_blank" rel="noreferrer">open ↗</a></> : null}</span>
          </div>
        </div>
        {loading && <Spinner />}
        <div className="grow" />
        <Seg value={days} onChange={setDays} options={PERIODS} />
        {refresh}
        {tabs}
      </div>
      <PageSwitcher current={acct.id} />
    </>
  );
  if (!data) return <>{head}<div className="skeleton" style={{ height: 340 }} /></>;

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
      <Card className="hero">
        <div className="metric-tabs" role="tablist" aria-label="Metrics">
          {metrics.map((m) => (
            <button key={m.key} role="tab" aria-selected={m.key === cur.key} className={`metric-tab ${m.key === cur.key ? 'on' : ''}`} onClick={() => setMetric(m.key)}>
              <span className="mt-label">{m.label}</span>
              <span className="mt-value num" title={exact(m.value)}>{m.display ?? fmtNum(m.value)}</span>
              <span className="mt-sub">{m.sub ? <span className="faint">{m.sub}</span> : m.change != null ? <><Change value={m.change} suffix={m.suffix} /><span className="faint"> vs prior {days}d</span></> : <span className="faint">&nbsp;</span>}</span>
            </button>
          ))}
        </div>
        <div className="hero-chart">
          {cur.points.filter((p) => p.y != null).length > 1
            ? <LineChart series={series} area height={240} xFmt={xFmt} yFmt={cur.yFmt} markers={cur.key === 'followers' || cur.key === 'reach' || cur.key === 'views' ? marks : null} ariaLabel={`${cur.label} for ${pageName(acct)}`} />
            : <p className="small muted" style={{ margin: '40px 0', textAlign: 'center' }}>Not enough data for this chart yet. It fills in as posts go out and stats come back.</p>}
          <div className="row wrap" style={{ gap: 12, marginTop: 6 }}>
            <span className="tiny faint" style={{ flex: '1 1 240px' }}>{cur.note}{cur.key === 'reach' || (cur.key === 'views' && hasDailyViews) ? ' (Meta and Google share the last 30 days)' : ''}. {marks.length > 0 && (cur.key !== 'eng' && cur.key !== 'posts') ? 'Ticks on the axis mark each post.' : ''}</span>
            {cur.prev && <Check label={`Compare with previous ${days} days`} checked={compare} onChange={(on) => { setCompare(on); store.set('pr:compare', on); }} />}
          </div>
        </div>
      </Card>

      {data.recent?.length > 0 && (
        <Card pad style={{ marginBottom: 14 }}>
          <div className="row"><h2 className="grow" style={{ margin: 0 }}>Latest posts</h2><span className="tiny faint">views at 24 hours, against this page's typical</span></div>
          <div className="recent-strip">
            {data.recent.map((p) => {
              const fresh = p.age_h < 24;
              return (
                <button key={p.id} className="recent-card" onClick={() => openPost(p.id)} title={p.title || p.caption}>
                  <span className="recent-thumb">{p.thumb ? <img src={p.thumb} alt="" loading="lazy" /> : <span className="top-ph">{KIND[p.kind]}</span>}{fresh && <span className="live-dot" title="Under 24 hours old">LIVE</span>}</span>
                  <span className="recent-body">
                    <span className="tiny faint">{KIND[p.kind]} · {relTime(p.published_at)}</span>
                    <b className="num" title={exact(fresh ? p.metrics?.views : p.views_24h)}>{fmtNum(fresh ? p.metrics?.views : p.views_24h ?? p.metrics?.views)}</b>
                    <span className="tiny faint">{fresh ? `so far · typical at 24 h ${p.typical_24h != null ? fmtNum(p.typical_24h) : '–'}` : p.views_24h != null ? `at 24 h · now ${fmtNum(p.metrics?.views)}` : `views · now`}</span>
                    {fresh ? (p.typical_24h ? <span className="recent-bar"><span style={{ width: `${Math.min(100, ((p.metrics?.views || 0) / p.typical_24h) * 100)}%` }} /></span> : null) : <Typical v={p.vs_typical_24h} />}
                  </span>
                </button>
              );
            })}
          </div>
        </Card>
      )}

      <div className="an-grid">
        <Card pad>
          <div className="row"><h2 className="grow">Top content</h2><span className="tiny faint">most views · {days}d</span></div>
          {data.top_posts.length === 0 ? <p className="small muted">No posts in this period.</p> : (
            <div className="top-grid">
              {data.top_posts.slice(0, 8).map((p, i) => (
                <button key={p.id} className="top-tile" onClick={() => openPost(p.id)} title={p.title || p.caption}>
                  {p.thumb ? <img src={p.thumb} alt="" loading="lazy" /> : <span className="top-ph">{KIND[p.kind]}</span>}
                  <span className="top-rank">{i + 1}</span>
                  <span className="top-over"><b className="num">{fmtNum(p.metrics?.views)}</b><span>{relTime(p.published_at)}</span></span>
                </button>
              ))}
            </div>
          )}
        </Card>
        <Card pad>
          <h2>How people watch</h2>
          <div className="stat-list">
            {acct.platform === 'instagram' && <div><span className="faint small">Avg skip rate (first 3 s)</span><b className="num">{per(t.skip_rate)}</b><Change value={t.skip_rate != null && pv.skip_rate != null ? t.skip_rate - pv.skip_rate : null} invert suffix=" pts" /></div>}
            <div><span className="faint small">Avg watch time</span><b className="num">{fmtSec(t.avg_watch_s)}</b><Change value={pv.avg_watch_s ? pct(t.avg_watch_s, pv.avg_watch_s) : null} /></div>
            {acct.platform !== 'youtube' && <div><span className="faint small">Shares</span><b className="num">{fmtNum(t.shares)}</b><Change value={pct(t.shares, pv.shares)} /></div>}
            {acct.platform === 'instagram' && <div><span className="faint small">Saves</span><b className="num">{fmtNum(t.saves)}</b><Change value={pct(t.saves, pv.saves)} /></div>}
            <div><span className="faint small">{acct.platform === 'facebook' ? 'Reactions' : 'Likes'}</span><b className="num">{fmtNum(t.likes)}</b><Change value={pct(t.likes, pv.likes)} /></div>
            <div><span className="faint small">Comments</span><b className="num">{fmtNum(t.comments)}</b><Change value={pct(t.comments, pv.comments)} /></div>
          </div>
          {data.formats?.length > 0 && (
            <>
              <div className="divider" />
              <div className="label">By format · {days}d</div>
              <table className="table compact">
                <thead><tr><th>Format</th><th className="r">Posts</th><th className="r">Median views</th><th className="r">Eng.</th></tr></thead>
                <tbody>{data.formats.map((x) => <tr key={x.kind}><td>{KIND[x.kind] || x.kind}</td><td className="r">{x.posts}</td><td className="r num">{fmtNum(x.median_views)}</td><td className="r">{per(x.eng_rate)}</td></tr>)}</tbody>
              </table>
            </>
          )}
          {data.best_hours.length > 0 && (
            <>
              <div className="divider" />
              <div className="label">Best hours to post (last 90 days)</div>
              <div className="row wrap" style={{ gap: 6 }}>
                {data.best_hours.map((h) => <Pill key={h.hour} title={`${h.posts} posts`}>{new Intl.DateTimeFormat('en', { hour: 'numeric' }).format(new Date(2020, 0, 1, h.hour))} · {fmtNum(h.avg_views)}</Pill>)}
              </div>
            </>
          )}
        </Card>
      </div>

      <ContentTable acct={acct} days={days} onOpen={openPost} typicalKinds={kinds} />

      <Card pad style={{ marginTop: 14 }}>
        <h2>Audience & daily activity</h2>
        <AccountAudience bare acct={{ ...acct, avatar: acct.profile_picture_url, brand: acct.brand?.name }} items={items} />
      </Card>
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
    <th className={`r sortable ${sort.key === k ? 'on' : ''}`} aria-sort={sort.key === k ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'} title={title}>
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
    <Card pad className="content-table" style={{ marginTop: 14 }}>
      <div className="ct-bar">
        <h2 style={{ margin: 0 }}>All content <span className="faint small">{data ? `${fmtNum(data.total)} posts · ${days}d` : ''}</span></h2>
        {loading && <Spinner />}
        <span className="grow" />
        <TextField className="sm" type="search" placeholder="Search captions" value={qLive} onChange={(e) => setQLive(e.currentTarget.value)} aria-label="Search captions" />
        <select className="select sm" value={sort.key} onChange={(e) => setSort({ key: e.currentTarget.value, dir: 'desc' })} aria-label="Sort">
          {SORTS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          {!SORTS.some((o) => o.value === sort.key) && <option value={sort.key}>By {label(COLS.find((c) => c.key === sort.key) || { label: sort.key })}</option>}
        </select>
        <span className="ct-pick">
          <Btn size="sm" onClick={() => setPicker((v) => !v)} aria-expanded={picker}>Columns</Btn>
          {picker && (
            <span className="ct-pick-menu card">
              {avail.map((c) => <Check key={c.key} label={label(c)} checked={!hidden.includes(c.key)} onChange={() => toggleCol(c.key)} />)}
            </span>
          )}
        </span>
        <Btn size="sm" disabled={exporting || !data?.total} onClick={exportCsv} title="Download every post in this view as CSV">{exporting ? <Spinner /> : <Icon name="download" size={14} />}<span className="hide-sm"> CSV</span></Btn>
      </div>
      {data?.kinds?.length > 1 && (
        <div className="row wrap" style={{ gap: 6, margin: '10px 0 0' }}>
          {[{ value: '', label: 'All formats' }, ...data.kinds.map((k) => ({ value: k, label: KIND[k] || k }))].map((o) => <Chip key={o.value} on={kind === o.value} onClick={() => setKind(o.value)}>{o.label}</Chip>)}
        </div>
      )}
      <p className="tiny faint" style={{ margin: '10px 0 8px' }}>The badge compares each post with this page's usual range for that format (the middle half of its last 30 posts). Pages need 5 earlier posts of a format before it shows.</p>

      <div className="table-wrap ct-table">
        <table className="table">
          <thead>
            <tr>
              <th>Post</th>
              {head('published_at', 'Posted')}
              {cols.map((c) => head(c.key, label(c), c.title))}
            </tr>
          </thead>
          <tbody>
            {(data?.rows || []).map((r) => (
              <tr key={r.id} className="click" onClick={() => onOpen(r.id)}>
                <td>
                  <div className="row" style={{ gap: 8 }}>
                    {r.thumb ? <img className="ct-thumb" src={r.thumb} alt="" loading="lazy" /> : <span className="ct-thumb" />}
                    <div style={{ minWidth: 0 }}>
                      <div className="small ellipsis ct-cap">{r.title || r.caption || <span className="faint">No caption</span>}</div>
                      <div className="row" style={{ gap: 6 }}><span className="tiny faint">{KIND[r.kind]}</span><Typical v={r.vs_typical} /></div>
                    </div>
                  </div>
                </td>
                <td className="r small faint" title={new Date(r.published_at).toLocaleString()}>{fmtDate(new Date(r.published_at), { day: 'numeric', month: 'short' })}</td>
                {cols.map((c) => <td key={c.key} className={`r num ${c.key === sort.key ? 'sorted' : ''} ${c.key === 'trending' && r.gained_24h > 0 ? 'up' : ''}`} title={exact(raw(r, c.key))}>{val(r, c.key)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="ct-cards">
        {(data?.rows || []).map((r) => (
          <button key={r.id} className="ct-card" onClick={() => onOpen(r.id)}>
            {r.thumb ? <img className="ct-thumb" src={r.thumb} alt="" loading="lazy" /> : <span className="ct-thumb" />}
            <span className="grow" style={{ minWidth: 0 }}>
              <span className="small ellipsis" style={{ display: 'block' }}>{r.title || r.caption || 'No caption'}</span>
              <span className="row tiny faint" style={{ gap: 6 }}>{KIND[r.kind]} · {fmtDate(new Date(r.published_at), { day: 'numeric', month: 'short' })}<Typical v={r.vs_typical} short /></span>
              <span className="ct-card-stats">{cols.slice(0, 4).map((c) => <span key={c.key}><b className="num">{val(r, c.key)}</b> <span className="faint">{label(c).toLowerCase()}</span></span>)}</span>
            </span>
          </button>
        ))}
      </div>

      {data && data.total === 0 && <p className="small muted" style={{ textAlign: 'center' }}>No posts match. Try a longer period or clear the search.</p>}
      {data && data.total > 0 && (
        <div className="row wrap" style={{ justifyContent: 'flex-end', gap: 8, marginTop: 10 }}>
          <select className="select sm" value={size} onChange={(e) => { const n = Number(e.currentTarget.value); setSize(n); store.set('pr:ct-size', n); }} aria-label="Posts per page">
            {[10, 25, 50, 100].map((n) => <option key={n} value={n}>{n} per page</option>)}
          </select>
          <span className="tiny faint">{page * size + 1}–{Math.min(data.total, (page + 1) * size)} of {fmtNum(data.total)}</span>
          <Btn size="sm" disabled={page === 0} onClick={() => setPage((p) => p - 1)} aria-label="Previous page"><Icon name="chevL" size={14} /></Btn>
          <Btn size="sm" disabled={page + 1 >= pages} onClick={() => setPage((p) => p + 1)} aria-label="Next page"><Icon name="chevR" size={14} /></Btn>
        </div>
      )}
    </Card>
  );
}
