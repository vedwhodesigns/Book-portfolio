import { useState, useMemo } from 'react';
import { api, fmtNum, fmtDate, addDays, todayKey, relTime } from '../api.js';
import { useApp, useAsync, Seg, PF, PfMark, Avatar, Empty, Spinner, KIND, Icon, Btn, Card, Pill } from '../ui.jsx';
import { HooksTab, AudienceTab } from './Insights.jsx';
import { ReportsTab } from './Reports.jsx';
import { PagesHome, PageDashboard } from './PageAnalytics.jsx';

function Delta({ cur, prev }) {
  if (!prev) return null;
  const d = (cur - prev) / prev;
  const up = d >= 0;
  return <span className={`delta ${up ? 'up' : 'down'}`}>{up ? '▲' : '▼'} {Math.abs(Math.round(d * 100))}% <span className="faint" style={{ fontWeight: 500 }}>vs prev.</span></span>;
}

/** Daily views: single-series bar chart with a hover tooltip per bar. */
function DailyChart({ daily, days }) {
  const [hover, setHover] = useState(null);
  const series = useMemo(() => {
    const byDay = new Map(daily.map((d) => [String(d.day).slice(0, 10), d]));
    const end = todayKey();
    return Array.from({ length: days }, (_, i) => {
      const k = addDays(end, i - days + 1);
      const r = byDay.get(k);
      return { k, views: r?.views || 0, posts: r?.posts || 0 };
    });
  }, [daily, days]);
  const W = 720, H = 220, L = 44, B = 24, T = 10;
  const max = Math.max(10, ...series.map((s) => s.views));
  const nice = niceMax(max);
  const bw = (W - L) / series.length;
  const y = (v) => T + (H - T - B) * (1 - v / nice);
  const ticks = [0, nice / 2, nice];
  const every = Math.ceil(series.length / 7);
  return (
    <div style={{ position: 'relative' }}>
      <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Views per day for the last ${days} days`}>
        <g className="grid">{ticks.map((t) => <line key={t} x1={L} x2={W} y1={y(t)} y2={y(t)} strokeWidth="1" />)}</g>
        <g className="axis">
          {ticks.map((t) => <text key={t} x={L - 8} y={y(t) + 3.5} textAnchor="end">{fmtNum(t)}</text>)}
          {series.map((s, i) => (i % every === 0 ? <text key={s.k} x={L + i * bw + bw / 2} y={H - 6} textAnchor="middle">{fmtDate(`${s.k}T12:00:00Z`)}</text> : null))}
        </g>
        {series.map((s, i) => {
          const x = L + i * bw + 1;
          const w = Math.max(1, bw - 2);
          const h = Math.max(0, y(0) - y(s.views));
          const r = Math.min(4, w / 2, h);
          return (
            <g key={s.k} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <rect x={L + i * bw} y={T} width={bw} height={H - T - B} fill="transparent" />
              {h > 0 && <path d={`M${x},${y(0)} v${-(h - r)} q0,${-r} ${r},${-r} h${w - 2 * r} q${r},0 ${r},${r} v${h - r} z`} fill="var(--series-total)" opacity={hover == null || hover === i ? 1 : 0.45} />}
            </g>
          );
        })}
      </svg>
      {hover != null && (
        <div className="chart-tip" style={{ left: `${((L + hover * bw + bw / 2) / W) * 100}%`, top: `${(y(series[hover].views) / H) * 100}%` }}>
          <b>{fmtDate(`${series[hover].k}T12:00:00Z`, { weekday: 'short', day: 'numeric', month: 'short' })}</b> · {fmtNum(series[hover].views)} views · {series[hover].posts} post{series[hover].posts === 1 ? '' : 's'}
        </div>
      )}
    </div>
  );
}
function niceMax(v) {
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

function Spark({ points }) {
  if (points.length < 2) return <span className="tiny faint">collecting…</span>;
  const W = 60, H = 24;
  const vals = points.map((p) => p.followers);
  const min = Math.min(...vals), max = Math.max(...vals);
  const x = (i) => (i / (points.length - 1)) * (W - 4) + 2;
  const y = (v) => (max === min ? H / 2 : H - 3 - ((v - min) / (max - min)) * (H - 6));
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.followers).toFixed(1)}`).join(' ');
  const delta = vals[vals.length - 1] - vals[0];
  return (
    <span className="row" style={{ gap: 6 }}>
      <svg className="spark" width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden="true"><path d={d} fill="none" stroke="var(--text-2)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" /></svg>
      <span className={`delta ${delta >= 0 ? 'up' : 'down'}`}>{delta >= 0 ? '+' : ''}{fmtNum(delta)}</span>
    </span>
  );
}

const TABS = [{ value: 'overview', label: 'Overview' }, { value: 'reports', label: 'Weekly report' }, { value: 'hooks', label: 'Hooks' }, { value: 'audience', label: 'Audience' }];

function RefreshButton({ onDone, accountId = null }) {
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const r = await api('analytics/refresh', { method: 'POST', body: accountId ? { account_id: accountId } : {} });
      toast(`Updated ${r.metrics.updated} post${r.metrics.updated === 1 ? '' : 's'}${accountId ? ' on this page' : ` on ${r.pages} pages`}`);
      onDone?.();
    } catch (e) { toast(e.message, 'bad'); } finally { setBusy(false); }
  };
  return <Btn size="sm" disabled={busy} onClick={run} title="Pull the latest numbers">{busy ? <Spinner /> : <Icon name="refresh" size={14} />}<span className="hide-sm"> Refresh now</span></Btn>;
}

export default function Analytics({ params = {} }) {
  const { accounts } = useApp();
  const tab = TABS.some((t) => t.value === params.tab) ? params.tab : 'overview';
  const [bump, setBump] = useState(0);
  const tabs = <Seg value={tab} onChange={(v) => { location.hash = `#/analytics?tab=${v}`; }} options={TABS} />;
  if (tab === 'overview') {
    if (params.page === 'all') return <Overview tabs={tabs} />;
    const acct = params.page && accounts.find((a) => a.id === params.page);
    if (acct) return <PageDashboard key={`${acct.id}-${bump}`} acct={acct} tabs={tabs} refresh={<RefreshButton accountId={acct.id} onDone={() => setBump((b) => b + 1)} />} />;
    return <PagesHome key={bump} tabs={tabs} refresh={<RefreshButton onDone={() => setBump((b) => b + 1)} />} />;
  }
  const brands = [...new Set(accounts.map((a) => a.brand?.name).filter(Boolean))];
  return (
    <>
      <div className="page-head"><h1>Analytics</h1><div className="grow" /><RefreshButton onDone={() => setBump((b) => b + 1)} />{tabs}</div>
      {tab === 'hooks' && <HooksTab key={bump} brands={brands} />}
      {tab === 'audience' && <AudienceTab key={bump} />}
      {tab === 'reports' && <ReportsTab key={bump} brands={brands} params={params} />}
    </>
  );
}

function Overview({ tabs }) {
  const { accounts, openPost, toast } = useApp();
  const [days, setDays] = useState(30);
  const [pf, setPf] = useState('');
  const { data, loading, reload } = useAsync(() => api('analytics', { query: { days, platform: pf || null } }), [days, pf]);
  const [refreshing, setRefreshing] = useState(false);
  const refreshNow = async () => {
    setRefreshing(true);
    try {
      const r = await api('analytics/refresh', { method: 'POST', body: {} });
      toast(`Updated ${r.metrics.updated} post${r.metrics.updated === 1 ? '' : 's'} from Instagram & YouTube`);
      await reload();
    } catch (e) { toast(e.message, 'bad'); } finally { setRefreshing(false); }
  };
  const pfs = [...new Set(accounts.map((a) => a.platform))];

  const head = (
    <>
      <div className="page-head">
        <Btn size="sm" kind="ghost" href="#/analytics" title="All pages"><Icon name="chevL" size={14} /><span className="hide-sm"> Pages</span></Btn>
        <h1>All pages</h1>
        {loading && <Spinner />}
        <div className="grow" />
        <Btn size="sm" disabled={refreshing} onClick={refreshNow} title="Pull the latest numbers from Instagram & YouTube">{refreshing ? <Spinner /> : <Icon name="refresh" size={14} />}<span className="hide-sm"> Refresh now</span></Btn>
        {tabs}
      </div>
      <div className="an-filters">
        {pfs.length > 1 && <Seg value={pf} onChange={setPf} options={[{ value: '', label: 'All' }, ...pfs.map((p) => ({ value: p, label: PF[p].label }))]} />}
        <Seg value={days} onChange={setDays} options={[{ value: 7, label: '7d' }, { value: 30, label: '30d' }, { value: 90, label: '90d' }]} />
        <span className="grow" />
        {data?.updated_at && <span className="tiny faint" title="New posts refresh every 10 min for 6 hours, hourly for 2 days, then every 3–12 hours">Updated {relTime(data.updated_at)}</span>}
      </div>
    </>
  );
  if (!data) return <>{head}<div className="skeleton" style={{ height: 300 }} /></>;
  const t = data.totals, pv = data.previous;
  if (!t.posts && !data.by_account.some((a) => a.followers_count)) {
    return <>{head}<Card><Empty icon="chart" title="No published posts yet">Views, likes and follower growth appear here a few hours after your first post goes out. New posts refresh every 10 minutes for their first 6 hours, hourly for 2 days, then every few hours — or tap Refresh now.</Empty></Card></>;
  }
  const maxPf = Math.max(1, ...data.by_platform.map((r) => r.views));
  const followersBy = (id) => data.followers.filter((f) => f.account_id === id);

  return (
    <>
      {head}
      <div className="kpis">
        {[['views', 'Views'], ['likes', 'Likes'], ['comments', 'Comments'], ['shares', 'Shares'], ['posts', 'Posts published']].map(([k, l]) => (
          <Card className={`kpi kpi-${k}`} key={k}>
            <div className="k">{l}</div>
            <div className="v num">{fmtNum(t[k])}</div>
            <Delta cur={t[k]} prev={pv[k]} />
          </Card>
        ))}
      </div>

      <div className="an-grid">
        <Card pad>
          <h2>Views by publish day</h2>
          <DailyChart daily={data.daily} days={days} />
          <p className="tiny faint" style={{ margin: '6px 0 0' }}>Views so far on posts published each day.</p>
        </Card>
        <Card pad>
          <h2>By platform</h2>
          {data.by_platform.length === 0 ? <p className="small muted">No posts in this period.</p> : (
            <>
              {data.by_platform.map((r) => (
                <div className="hbar" key={r.platform}>
                  <span className="row small"><PfMark platform={r.platform} size={16} />{PF[r.platform].label}</span>
                  <span className="track"><span className="fill" style={{ display: 'block', width: `${(r.views / maxPf) * 100}%`, background: PF[r.platform].color }} /></span>
                  <span className="small num" style={{ textAlign: 'right' }}><b>{fmtNum(r.views)}</b></span>
                </div>
              ))}
              <div className="table-wrap" style={{ marginTop: 10 }}>
                <table className="table">
                  <thead><tr><th>Platform</th><th className="r">Posts</th><th className="r">Views</th><th className="r">Likes</th><th className="r">Comments</th></tr></thead>
                  <tbody>{data.by_platform.map((r) => <tr key={r.platform}><td>{PF[r.platform].label}</td><td className="r">{r.posts}</td><td className="r">{fmtNum(r.views)}</td><td className="r">{fmtNum(r.likes)}</td><td className="r">{fmtNum(r.comments)}</td></tr>)}</tbody>
                </table>
              </div>
            </>
          )}
        </Card>
      </div>

      <div className="an-grid">
        <Card pad>
          <h2>Top posts</h2>
          {data.top_posts.length === 0 ? <p className="small muted">No posts in this period.</p> : (
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Post</th><th className="r">Views</th><th className="r">Likes</th><th className="r">Comments</th></tr></thead>
                <tbody>
                  {data.top_posts.map((p) => (
                    <tr key={p.id} style={{ cursor: 'pointer' }} onClick={() => openPost(p.id)}>
                      <td>
                        <div className="row">
                          {p.thumb ? <img src={p.thumb} alt="" style={{ width: 30, height: 38, objectFit: 'cover', borderRadius: 6 }} /> : <span style={{ width: 30 }} />}
                          <div style={{ minWidth: 0 }}>
                            <div className="row small" style={{ gap: 5 }}><PfMark platform={p.platform} size={14} /><b>@{p.username}</b><span className="faint tiny">{KIND[p.kind]} · {relTime(p.published_at)}</span></div>
                            <div className="small ellipsis" style={{ maxWidth: 320 }}>{p.title || p.caption}</div>
                          </div>
                        </div>
                      </td>
                      <td className="r"><b>{fmtNum(p.metrics?.views)}</b></td>
                      <td className="r">{fmtNum(p.metrics?.likes)}</td>
                      <td className="r">{fmtNum(p.metrics?.comments)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
        <Card pad>
          <h2>Accounts</h2>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Account</th><th className="r">Followers</th><th>Trend</th></tr></thead>
              <tbody>
                {data.by_account.map((a) => (
                  <tr key={a.id} style={{ cursor: 'pointer' }} onClick={() => { location.hash = `#/analytics?page=${a.id}`; }}>
                    <td><div className="row"><Avatar src={a.profile_picture_url} name={a.username} platform={a.platform} size={26} /><span className="small ellipsis" style={{ maxWidth: 120 }}>@{a.username}</span></div></td>
                    <td className="r">{fmtNum(a.followers_count)}</td>
                    <td><Spark points={followersBy(a.id)} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {data.best_hours.length > 0 && (
            <>
              <div className="divider" />
              <h2 className="row"><Icon name="clock" size={16} /> Best hours to post</h2>
              <div className="row wrap">
                {data.best_hours.map((h) => <Pill key={h.hour} title={`${h.posts} posts`}>{new Intl.DateTimeFormat('en', { hour: 'numeric' }).format(new Date(2020, 0, 1, h.hour))} · {fmtNum(h.avg_views)} avg views</Pill>)}
              </div>
              <p className="tiny faint">From your last 90 days, by average views.</p>
            </>
          )}
        </Card>
      </div>
    </>
  );
}
