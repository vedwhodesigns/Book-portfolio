import { useState } from 'react';
import { api, fmtNum, fmtDur, relTime, fmtDate } from '../api.js';
import { useApp, useAsync, Icon, Spinner, Empty, PfMark, Avatar, PF, Btn, Card, Notice, Pill } from '../ui.jsx';
import { LineChart, HBars, HourStrip } from '../charts.jsx';

const scoreClass = (s) => (s == null ? '' : s >= 70 ? 'good' : s >= 50 ? 'warn' : 'bad');
const TRAFFIC = {
  SHORTS: 'Shorts feed', YT_SEARCH: 'YouTube search', RELATED_VIDEO: 'Suggested videos', SUBSCRIBER: 'Subscriptions / home', BROWSE: 'Browse / home',
  YT_CHANNEL: 'Your channel page', EXT_URL: 'External sites', NO_LINK_OTHER: 'Direct / unknown', PLAYLIST: 'Playlists', NOTIFICATION: 'Notifications',
  YT_OTHER_PAGE: 'Other YouTube pages', END_SCREEN: 'End screens', HASHTAGS: 'Hashtags', SOUND_PAGE: 'Sound pages', ADVERTISING: 'Ads',
};
const nice = (s) => String(s || '').toLowerCase().replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
const countryName = (cc) => { try { return new Intl.DisplayNames(['en'], { type: 'region' }).of(cc); } catch { return cc; } };

// ======================= Hooks =======================
export function HooksTab({ brands }) {
  const { toast, openPost } = useApp();
  const [brand, setBrand] = useState('');
  const { data, loading, reload } = useAsync(() => api('analytics/hooks', { query: { brand } }), [brand]);
  const [busy, setBusy] = useState(false);
  const analyze = async () => {
    setBusy(true);
    try { await api('analytics/hooks/analyze', { method: 'POST', body: { brand: brand || null } }); await reload(); toast('Claude analysed your hooks'); } catch (e) { toast(e.message, 'bad'); } finally { setBusy(false); }
  };
  const hooks = data?.hooks || [];
  const scored = hooks.filter((h) => h.score != null);
  const rep = data?.report?.report;
  return (
    <>
      <div className="row wrap" style={{ gap: 8, marginBottom: 12 }}>
        <select className="select" style={{ width: 'auto' }} value={brand} onChange={(e) => setBrand(e.currentTarget.value)} aria-label="Brand">
          <option value="">All brands</option>{brands.map((b) => <option key={b} value={b}>{b}</option>)}
        </select>
        <span className="grow" />
        <Btn kind="primary" size="sm" disabled={busy || hooks.length < 3} onClick={analyze} title={hooks.length < 3 ? 'Needs at least 3 published videos with stats' : ''}>{busy ? <Spinner /> : <Icon name="sparkle" size={14} />} What makes my hooks work?</Btn>
      </div>
      <p className="small muted" style={{ marginTop: 0 }}>
        <b>Hook score</b> = % of viewers who stayed past the first 3 seconds. Instagram: 100 − skip rate. YouTube: % still watching at 3 s. 70+ is strong.
        {' '}Stats come from Instagram & YouTube with a delay of a few hours (skip rate and retention can take 1–2 days).
      </p>

      {rep && (
        <Card pad style={{ marginBottom: 14 }}>
          <div className="row"><h2 className="row grow" style={{ margin: 0 }}><Icon name="sparkle" size={15} /> Hook learnings{brand ? ` · ${brand}` : ''}</h2><span className="tiny faint">{data.report.posts} videos · {relTime(data.report.created_at)}</span></div>
          <p className="small" style={{ margin: '10px 0' }}>{rep.summary}</p>
          {rep.patterns?.length > 0 && (
            <div className="col" style={{ gap: 6, marginBottom: 10 }}>
              {rep.patterns.map((p, i) => (
                <div key={i} className="row small" style={{ alignItems: 'flex-start', gap: 8 }}>
                  <Pill tone={p.effect === 'helps' ? 'good' : p.effect === 'hurts' ? 'bad' : ''} style={{ flex: 'none' }}>{p.effect === 'helps' ? 'Helps' : p.effect === 'hurts' ? 'Hurts' : 'Unclear'}</Pill>
                  <span><b>{p.pattern}</b> <span className="muted">— {p.evidence}</span></span>
                </div>
              ))}
            </div>
          )}
          <div className="grid2">
            <div><div className="label">Keep doing</div><ul className="small tight">{(rep.keep_doing || []).map((x, i) => <li key={i}>{x}</li>)}</ul></div>
            <div><div className="label">Stop doing</div><ul className="small tight">{(rep.stop_doing || []).map((x, i) => <li key={i}>{x}</li>)}</ul></div>
          </div>
          {rep.try_next?.length > 0 && (<><div className="label" style={{ marginTop: 8 }}>Hooks to try next</div><ul className="small tight">{rep.try_next.map((x, i) => <li key={i}>“{x}”</li>)}</ul></>)}
        </Card>
      )}

      {loading && !data ? <div className="empty"><Spinner /></div> : !hooks.length ? (
        <Card><Empty icon="chart" title="No published videos yet">Once reels and Shorts go out, each one's hook appears here with how many viewers it held.</Empty></Card>
      ) : (
        <Card>
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Hook</th><th className="r">Hook score</th><th className="r hide-sm">Avg watched</th><th className="r">Views</th><th className="r hide-sm">vs usual</th></tr></thead>
              <tbody>
                {hooks.map((h) => (
                  <tr key={h.id} style={{ cursor: 'pointer' }} onClick={() => openPost(h.id)}>
                    <td>
                      <div className="row" style={{ alignItems: 'flex-start' }}>
                        {h.thumb ? <img src={h.thumb} alt="" style={{ width: 30, height: 40, objectFit: 'cover', borderRadius: 6, flex: 'none' }} /> : <span style={{ width: 30 }} />}
                        <div style={{ minWidth: 0 }}>
                          <div className="small" style={{ fontWeight: 600 }}>{h.hook || <span className="faint">(no hook text)</span>}</div>
                          <div className="row tiny faint" style={{ gap: 5 }}><PfMark platform={h.platform} size={12} />@{h.account} · {relTime(h.published_at)}{h.duration_s ? ` · ${Math.round(h.duration_s)}s` : ''}</div>
                        </div>
                      </div>
                    </td>
                    <td className="r">{h.score != null ? <Pill tone={scoreClass(h.score)}>{h.score}</Pill> : <span className="tiny faint">pending</span>}
                      <div className="tiny faint">{h.skip_rate != null ? `skip ${h.skip_rate}%` : h.hold_3s != null ? `held ${h.hold_3s}% at 3s` : ''}</div></td>
                    <td className="r hide-sm">{h.avg_view_pct != null ? `${h.avg_view_pct}%` : h.avg_watch_s != null ? `${h.avg_watch_s}s` : '—'}</td>
                    <td className="r"><b>{fmtNum(h.views)}</b></td>
                    <td className="r hide-sm">{h.views_vs_median != null ? `${h.views_vs_median}×` : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {scored.length === 0 && <p className="tiny faint" style={{ margin: 10 }}>Hook scores fill in once Instagram/YouTube report skip rate or retention for these videos.</p>}
        </Card>
      )}
    </>
  );
}

// ======================= Audience =======================
export function AccountAudience({ acct, items, bare = false }) {
  const aud = items.find((i) => i.kind === 'audience');
  const daily = items.find((i) => i.kind === 'daily');
  const d = aud?.data || {};
  const err = aud?.error || daily?.error;
  const yt = acct.platform === 'youtube';
  const fb = acct.platform === 'facebook';
  const f = d.followers || {};
  const days = (daily?.data?.days || []).filter((r) => r.day);
  const pts = (key) => days.map((r) => ({ x: new Date(`${r.day}T12:00:00Z`).getTime(), y: r[key] ?? null }));
  const fbKey = fb && days.some((r) => r.views != null) ? 'views' : 'reach';
  const chartKey = yt ? 'views' : fb ? fbKey : 'reach';
  const chartLabel = chartKey === 'views' ? 'Views' : 'Reach';
  return (
    <section className={bare ? '' : 'card pad'} style={{ marginBottom: bare ? 0 : 14 }}>
      {!bare && <div className="row" style={{ marginBottom: 10 }}>
        <Avatar src={acct.avatar} name={acct.username} platform={acct.platform} size={30} />
        <div className="grow"><b>@{acct.username}</b> <span className="tiny faint">{PF[acct.platform]?.label}{acct.brand ? ` · ${acct.brand}` : ''} · {fmtNum(acct.followers_count)} {yt ? 'subscribers' : 'followers'}</span></div>
        {aud && <span className="tiny faint">updated {relTime(aud.fetched_at)}</span>}
      </div>}
      {err && /reconnect|scope|insufficient|not been used|disabled|accessNotConfigured/i.test(err) && (
        <Notice tone="warn" className="small" style={{ marginBottom: 10 }}><Icon name="alert" size={15} /><span>{yt ? 'Reconnect this channel once (Accounts → Reconnect) and make sure the "YouTube Analytics API" is enabled in your Google Cloud project.' : fb ? 'Facebook did not return Page insights. Reconnect the Page (Accounts) and keep "read insights" ticked.' : 'Instagram did not return insights for this account.'} <span className="faint">({err.slice(0, 160)})</span></span></Notice>
      )}
      {days.length > 1 && (
        <div style={{ marginBottom: 12 }}>
          <div className="label">Daily {chartLabel.toLowerCase()} (last 30 days)</div>
          <LineChart series={[{ key: 'v', label: chartLabel, color: 'var(--series-total)', points: pts(chartKey) }]} area height={160}
            xFmt={(x, long) => fmtDate(new Date(x), long ? { weekday: 'short', day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short' })} ariaLabel={`Daily ${chartLabel.toLowerCase()} for @${acct.username}`} />
          {fb && <p className="tiny faint" style={{ margin: '4px 0 0' }}>30 days: reach <b>{fmtNum(days.reduce((n, r) => n + (r.reach || 0), 0))}</b> · video views <b>{fmtNum(days.reduce((n, r) => n + (r.views || 0), 0))}</b> · new followers <b>{fmtNum(days.reduce((n, r) => n + (r.follows || 0), 0))}</b></p>}
          {yt && <p className="tiny faint" style={{ margin: '4px 0 0' }}>Net subscribers in 30 days: <b>{fmtNum(days.reduce((n, r) => n + (r.subs || 0), 0))}</b> · watch time {fmtNum(days.reduce((n, r) => n + (r.watch_min || 0), 0))} min</p>}
        </div>
      )}
      {yt ? (
        <div className="aud-grid">
          <div><div className="label">Age</div><HBars rows={d.age} /></div>
          <div><div className="label">Gender</div><HBars rows={(d.gender || []).map((g) => ({ ...g, label: nice(g.key) }))} /></div>
          <div><div className="label">Top countries (views)</div><HBars rows={(d.country || []).slice(0, 8).map((c) => ({ ...c, label: countryName(c.key) }))} fmt={fmtNum} /></div>
          <div><div className="label">Where views come from</div><HBars rows={(d.traffic || []).slice(0, 8).map((t) => ({ ...t, label: TRAFFIC[t.key] || nice(t.key) }))} fmt={fmtNum} /></div>
        </div>
      ) : fb ? (
        !daily ? <p className="small muted" style={{ margin: 0 }}>Not fetched yet — tap <b>Refresh now</b> at the top.</p>
          : <p className="small muted" style={{ margin: 0 }}>Facebook doesn't share Page audience age, gender or location through its API any more; see them in Meta Business Suite → Insights → Audience.</p>
      ) : acct.platform === 'tiktok' ? (
        <p className="small muted" style={{ margin: 0 }}>TikTok doesn't share audience demographics through its API — see them in the TikTok app (Creator tools → Analytics).</p>
      ) : !aud ? (
        <p className="small muted" style={{ margin: 0 }}>Not fetched yet — tap <b>Refresh now</b> at the top.</p>
      ) : d.locked && (acct.followers_count ?? 0) < 100 ? (
        <p className="small muted" style={{ margin: 0 }}>Age, gender, country, city and the hours your followers are online unlock on Instagram once the account has <b>100 followers</b> (currently {fmtNum(acct.followers_count)}).</p>
      ) : d.locked ? (
        <p className="small muted" style={{ margin: 0 }}>Instagram hasn't returned audience details for this account yet (they can take up to 48 hours). Postroom checks again twice a day.</p>
      ) : (
        <>
          <div className="aud-grid">
            <div><div className="label">Age</div><HBars rows={[...(f.age || [])].sort((a, b) => String(a.key).localeCompare(String(b.key)))} fmt={fmtNum} /></div>
            <div><div className="label">Gender</div><HBars rows={(f.gender || []).map((g) => ({ ...g, label: g.key === 'M' ? 'Male' : g.key === 'F' ? 'Female' : 'Unknown' }))} fmt={fmtNum} /></div>
            <div><div className="label">Top countries</div><HBars rows={(f.country || []).slice(0, 8).map((c) => ({ ...c, label: countryName(c.key) }))} fmt={fmtNum} /></div>
            <div><div className="label">Top cities</div><HBars rows={(f.city || []).slice(0, 8)} fmt={fmtNum} /></div>
          </div>
          {d.online_hours && <div style={{ marginTop: 12 }}><div className="label">When your followers are online</div><HourStrip hours={d.online_hours} /></div>}
        </>
      )}
    </section>
  );
}

export function AudienceTab() {
  const { accounts } = useApp();
  const { data, loading } = useAsync(() => api('analytics/accounts'), []);
  if (loading && !data) return <div className="empty"><Spinner /></div>;
  const list = accounts.filter((a) => a.status === 'active');
  if (!list.length) return <Card><Empty icon="users" title="No accounts">Connect an account first.</Empty></Card>;
  return (
    <>
      <p className="small muted" style={{ marginTop: 0 }}>Audience refreshes twice a day, daily charts every 3 hours. Tap <b>Refresh now</b> at the top to pull everything immediately.</p>
      {list.map((a) => <AccountAudience key={a.id} acct={{ ...a, avatar: a.profile_picture_url, brand: a.brand?.name }} items={(data || []).filter((i) => i.account_id === a.id)} />)}
    </>
  );
}

// ======================= Post growth & retention (used in the post drawer) =======================
const spent = (s) => (s < 90 ? `${Math.round(s)} s` : s < 5400 ? `${Math.round(s / 60)} min` : s < 36e4 ? `${(s / 3600).toFixed(s < 36e3 ? 1 : 0)} hours` : `${fmtNum(Math.round(s / 3600))} hours`);
const Chips = ({ items }) => items.length > 0 && <div className="kv-chips">{items.map(([k, v]) => <div key={k} className="kv-chip"><span className="tiny faint">{k}</span><b>{v}</b></div>)}</div>;

/** How long people watched: average, total and the curve, or in plain words why a platform hasn't sent it. */
function WatchTime({ watch: w, ins, platform }) {
  const at = (x) => (w.unit === 's' ? fmtDur(x) : `${x}%`);
  const chips = [
    w.avg_s != null && ['Average watch time', w.length_s ? `${fmtDur(w.avg_s)} of ${fmtDur(w.length_s)}` : fmtDur(w.avg_s)],
    w.avg_pct != null && ['Watched on average', `${Math.round(w.avg_pct)}%`],
    w.total_s != null && ['Total watch time', spent(w.total_s)],
    ins.skip_rate != null && ['Skip rate (first 3 s)', `${ins.skip_rate}%`],
    ins.hold_3s != null && ['Still watching at 3 s', ins.hold_3s > 100 ? '100%+' : `${ins.hold_3s}%`],
    w.replays != null && ['Replays', fmtNum(w.replays)],
  ].filter(Boolean);
  const main = w.curves[0];
  const borrowed = main && !main.own;
  const names = w.curves.map((c) => PF[c.platform].label).join(' and ');
  const notes = [
    borrowed && `${PF[platform].label} doesn't give other apps its curve, so this is the same video on ${names}.`,
    w.curves.some((c) => c.platform === 'facebook') && 'Facebook leaves out people who skipped in the first 3 seconds.',
    w.curves.some((c) => c.platform === 'youtube' && c.points.some((p) => p[1] > 100)) && 'Above 100% means parts were watched again.',
    w.note,
  ].filter(Boolean);
  return (
    <div className="col watch" style={{ gap: 10 }}>
      <div className="label">How long people watched</div>
      <Chips items={chips} />
      {main && (
        <div>
          <LineChart series={w.curves.map((c) => ({ key: c.platform, label: PF[c.platform].label, color: w.curves.length > 1 ? PF[c.platform].color : 'var(--series-total)', points: c.points.map(([x, y]) => ({ x, y })) }))}
            area width={440} height={180} yMax={Math.max(100, Math.ceil(Math.max(...w.curves.flatMap((c) => c.points.map((p) => p[1]))) / 20) * 20)}
            xFmt={(x) => at(x)} yFmt={(y) => `${Math.round(y)}%`} ariaLabel="Share of viewers still watching, second by second" />
          {(main.half_at != null || main.drop) && (
            <p className="small" style={{ margin: '6px 0 0' }}>
              {[main.half_at != null && `Half have left by ${at(main.half_at)}`, main.drop && `Biggest drop in the middle: ${at(main.drop.from)} to ${at(main.drop.to)} (−${Math.round(main.drop.points)}%)`].filter(Boolean).join(' · ')}
              {w.curves.length > 1 ? ` (${PF[main.platform].label})` : ''}
            </p>
          )}
        </div>
      )}
      {notes.length > 0 && <p className="tiny muted" style={{ margin: 0 }}>{notes.join(' ')}</p>}
    </div>
  );
}

/** One number for where the views will be on day 3, and how far off this has been on past reels. */
function Forecast({ f }) {
  if (f.wait_h) return <p className="small muted" style={{ margin: 0 }}>Too early to say where this will end. A number appears {f.wait_h} hours after posting.</p>;
  return (
    <div>
      <div className="label">Where this is heading</div>
      <p style={{ margin: '4px 0 0' }}><b>About {fmtNum(f.views)} views by day {Math.round(f.end_h / 24)}</b></p>
      <p className="tiny muted" style={{ margin: '4px 0 0' }}>From how your last {f.reels} videos here grew after the same number of hours. On half of those it landed within {Math.max(1, Math.round((f.off_times - 1) * 100))}%. A late jump can't be seen coming.</p>
    </div>
  );
}

export function PostGrowth({ id, platform }) {
  const { data, error, reload } = useAsync(() => api(`analytics/posts/${id}`), [id]);
  if (error) return <Notice tone="warn" action={<Btn size="sm" onClick={reload}>Try again</Btn>}>Couldn't load the watch time.</Notice>;
  if (!data) return <span className="tiny faint">Loading watch time…</span>;
  const pts = (data.points || []).filter((p) => p.views != null && p.hours != null).map((p) => ({ x: Math.round(p.hours * 10) / 10, y: p.views }));
  const ins = data.insights || {};
  const chips = [
    ins.fb_views != null && ['Facebook views', fmtNum(ins.fb_views)],
    ins.ig_fb_views != null && ['Instagram + Facebook views', fmtNum(ins.ig_fb_views)],
    ins.all_views != null && ['Views everywhere', fmtNum(ins.all_views)],
    ins.subs_gained != null && ['Subscribers gained', fmtNum(ins.subs_gained)],
    ins.interactions != null && ['Interactions', fmtNum(ins.interactions)],
  ].filter(Boolean);
  if (!pts.length && !chips.length && !data.watch) return null;
  return (
    <div className="col" style={{ gap: 14 }}>
      {data.watch && <WatchTime watch={data.watch} ins={ins} platform={platform} />}
      {pts.length > 1 && (
        <div><div className="label">Views since publishing</div>
          <LineChart series={[{ key: 'v', label: 'Views', color: 'var(--series-total)', points: pts }]} area width={440} height={170} xFmt={(x) => (x < 48 ? `${Math.round(x)}h` : `${Math.round(x / 24)}d`)} ariaLabel="Views since publishing" /></div>
      )}
      {data.forecast && <Forecast f={data.forecast} />}
      <Chips items={chips} />
    </div>
  );
}
