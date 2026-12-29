// Competitors: the pages each of our channels learns from. Every post is kept and its numbers are saved over time, next to our
// own habits. Read only: Postroom asks the official APIs every couple of hours and downloads no video (api/_lib/competitors.js).
import { useEffect, useState } from 'react';
import { api, fmtNum, fmtDate, fmtTime, relTime } from '../api.js';
import { useApp, useAsync, Icon, Spinner, PfMark, Empty, Seg, Btn, Card, Chip, TextField, Notice } from '../ui.jsx';
import { HBars, LineChart } from '../charts.jsx';

const TYPE = { reel: 'Reel', carousel: 'Carousel', image: 'Photo', video: 'Video', short: 'Short' };
const SORTS = [['recent', 'Newest'], ['views', 'Most views'], ['growth', 'Growing now'], ['likes', 'Most likes'], ['comments', 'Most comments']];
const PERIODS = [[7, '7 days'], [30, '30 days'], [3650, 'All']];
const signed = (n) => (n == null ? null : `${n > 0 ? '+' : n < 0 ? '−' : ''}${fmtNum(Math.abs(n))}`);
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } } };
const Pic = ({ src }) => (src ? <img src={src} alt="" loading="lazy" referrerPolicy="no-referrer" onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} /> : null);

/** One post's views since Postroom started watching it. */
function Growth({ id }) {
  const h = useAsync(() => api(`lab/competitors/posts/${id}`), [id]);
  if (h.loading && !h.data) return <Spinner />;
  if (h.error) return <p className="small bad-text">{h.error.message}</p>;
  const key = h.data.points.some((p) => p.views != null) ? 'views' : 'likes';
  const points = h.data.points.filter((p) => p[key] != null).map((p) => ({ x: +new Date(p.at), y: p[key] }));
  if (points.length < 2) return <p className="small muted" style={{ margin: 0 }}>The chart starts once there are two readings. Postroom reads the numbers every 2 hours.</p>;
  return (
    <div>
      <div className="tiny faint">{key === 'views' ? 'Views' : 'Likes'} since {fmtDate(new Date(points[0].x), { day: 'numeric', month: 'short' })}</div>
      <LineChart series={[{ key, label: key === 'views' ? 'Views' : 'Likes', color: 'var(--series-total)', points }]} area width={440} height={150}
        xFmt={(x, long) => (long ? `${fmtDate(new Date(x), { day: 'numeric', month: 'short' })}, ${fmtTime(new Date(x))}` : fmtDate(new Date(x), { day: 'numeric', month: 'short' }))} ariaLabel={`${key} over time`} />
    </div>
  );
}

function PostCard({ p, onAnalyse }) {
  const [open, setOpen] = useState(false);
  const day = p.views_day ?? p.likes_day;
  return (
    <div className={`cw-post ${p.standout ? 'standout' : ''}`}>
      <a className="cw-thumb" href={p.url} target="_blank" rel="noreferrer" aria-label="Open the post">
        <Pic src={p.thumb_url} />
        <span className="cw-pf"><PfMark platform={p.platform} size={14} /></span>
      </a>
      <div className="grow" style={{ minWidth: 0 }}>
        <div className="tiny faint">@{p.handle} · {TYPE[p.type] || p.type || 'Post'} · {fmtDate(p.posted_at, { day: 'numeric', month: 'short' })}, {fmtTime(p.posted_at)}</div>
        <div className="cw-line">{p.first_line || <span className="faint">No caption</span>}</div>
        <div className="cw-stats small">
          {p.views != null && <span title="Views"><Icon name="play" size={12} /> {fmtNum(p.views)}</span>}
          {p.likes != null && <span title="Likes">♥ {fmtNum(p.likes)}</span>}
          {p.comments != null && <span title="Comments"><Icon name="chat" size={12} /> {fmtNum(p.comments)}</span>}
          {p.reposts != null && <span title="Reposts"><Icon name="swap" size={12} /> {fmtNum(p.reposts)}</span>}
          {p.vs_usual != null && <span className={`cw-vs ${p.standout ? 'hi' : p.vs_usual < 0.5 ? 'lo' : ''}`}>{p.vs_usual}× usual</span>}
          {day > 0 && <span className="good-text">{signed(day)} {p.views_day != null ? 'views' : 'likes'} in a day</span>}
        </div>
        <div className="row wrap" style={{ gap: 6, marginTop: 6 }}>
          <Btn size="sm" href={p.url} target="_blank" rel="noreferrer"><Icon name="external" size={13} /> Open</Btn>
          <Btn size="sm" aria-expanded={open} onClick={() => setOpen(!open)}><Icon name="chart" size={13} /> Growth</Btn>
          {(p.type === 'reel' || p.type === 'video' || p.type === 'short') && <Btn size="sm" onClick={() => onAnalyse(p.url)}><Icon name="sparkle" size={13} /> Analyse</Btn>}
        </div>
        {open && <div style={{ marginTop: 8 }}><Growth id={p.id} /></div>}
      </div>
    </div>
  );
}

const ASPECTS = [['topics', 'Topics'], ['hooks', 'Hooks'], ['captions', 'Captions'], ['timing', 'Posting times'], ['weak_spots', 'What fails for them'], ['compared_with_us', 'Next to us']];

function Lesson({ page, onDone }) {
  const { toast } = useApp();
  const [busy, setBusy] = useState(false);
  const l = page.learnings;
  const write = async () => {
    setBusy(true);
    try { await api(`lab/competitors/${page.id}/learn`, { method: 'POST' }); await onDone(); } catch (e) { toast(e.message, 'bad'); } finally { setBusy(false); }
  };
  return (
    <section className="cw-lesson">
      <div className="row" style={{ gap: 8 }}>
        <h3 className="grow">What we can learn</h3>
        <Btn size="sm" disabled={busy || page.posts < 5} onClick={write}>{busy ? <Spinner /> : <Icon name="sparkle" size={13} />} {busy ? 'Writing, about a minute' : l ? 'Write again' : 'Write it now'}</Btn>
      </div>
      {!l ? <p className="small muted">Claude writes this once a week from their posts and your own numbers. The first one comes by itself soon.</p> : (
        <>
          <p className="cw-lead">{l.lesson}</p>
          <dl className="cw-aspects">{ASPECTS.filter(([k]) => l[k]).map(([k, label]) => <div key={k}><dt>{label}</dt><dd>{l[k]}</dd></div>)}</dl>
          {l.try_next?.length > 0 && <><div className="label">Try next</div><ol className="cw-try">{l.try_next.map((t, i) => <li key={i}><b>{t.idea}</b><div className="muted small">{t.why}</div></li>)}</ol></>}
          <p className="tiny faint">Written {relTime(page.learned_at)} from {l.posts} posts. {l.caveat}</p>
        </>
      )}
    </section>
  );
}

const Fact = ({ label, value, sub }) => <div className="cw-fact"><div className="tiny faint">{label}</div><b>{value}</b>{sub && <div className="tiny faint">{sub}</div>}</div>;

function Page({ page, us, onDone }) {
  const unit = page.measured_by;
  const c = page.captions;
  return (
    <Card pad className="col" style={{ gap: 14 }}>
      <div className="row" style={{ gap: 10 }}>
        {page.picture ? <img className="cw-av" src={page.picture} alt="" referrerPolicy="no-referrer" /> : <span className="cw-av"><PfMark platform={page.platform} size={18} /></span>}
        <div className="grow" style={{ minWidth: 0 }}>
          <h2 className="ellipsis" style={{ margin: 0 }}>@{page.handle}</h2>
          <div className="small muted">{fmtNum(page.followers)} {page.platform === 'youtube' ? 'subscribers' : 'followers'} · {page.posts} {page.videos_only ? 'videos' : 'posts'} kept</div>
        </div>
      </div>
      {!page.posts ? <p className="small muted">No posts read yet.</p> : (
        <>
          <div className="cw-facts">
            <Fact label="Usual post" value={fmtNum(page.usual)} sub={us ? `you ${fmtNum(us.usual)}` : unit} />
            <Fact label="Best post" value={fmtNum(page.best)} sub={us ? `you ${fmtNum(us.best)}` : unit} />
            {page.over_1m != null && <Fact label="Over 1 million" value={`${page.over_1m} of ${page.posts}`} sub={us ? `you ${us.over_1m ?? 0} of ${us.posts}` : null} />}
            <Fact label="Posts a week" value={page.per_week} sub={us ? `you ${us.per_week}` : null} />
          </div>
          <Lesson page={page} onDone={onDone} />
          <section>
            <h3>Usual {unit} by posting time</h3>
            <HBars rows={page.times.map((t) => ({ key: t.part, label: `${t.part} (${t.posts})`, value: t.usual }))} fmt={fmtNum} />
            <p className="tiny faint" style={{ margin: '6px 0 0' }}>The number in brackets is how many posts. Under 5 is only a hint.</p>
          </section>
          {c && (
            <section>
              <h3>Captions</h3>
              <p className="small" style={{ margin: 0 }}>Usually {c.usual_length} letters and {c.usual_hashtags} hashtag{c.usual_hashtags === 1 ? '' : 's'}. {c.question_pct}% ask a question, {c.emoji_pct}% use emoji, {c.sources_pct}% name their sources.{us?.captions ? ` Yours: ${us.captions.usual_length} letters, ${us.captions.usual_hashtags} hashtags, ${us.captions.question_pct}% ask a question.` : ''}</p>
            </section>
          )}
          <section>
            <h3>Their best posts</h3>
            <div className="cw-top">
              {page.top.map((t) => (
                <a key={t.id} href={t.url} target="_blank" rel="noreferrer">
                  <span className="cw-top-pic"><Pic src={t.thumb_url} /><b>{fmtNum(t.views ?? t.likes)}</b></span>
                  <span className="small cw-top-line">{t.first_line || 'No caption'}</span>
                  <span className="tiny faint">{fmtDate(t.posted_at, { day: 'numeric', month: 'short' })}, {fmtTime(t.posted_at)}</span>
                </a>
              ))}
            </div>
          </section>
        </>
      )}
    </Card>
  );
}

function Learn({ brand }) {
  const d = useAsync(() => api('lab/competitors/patterns', { query: { brand } }), [brand]);
  if (d.loading && !d.data) return <Spinner />;
  if (d.error) return <Notice tone="bad" action={<Btn size="sm" onClick={() => d.reload()}>Try again</Btn>}>{d.error.message}</Notice>;
  return (
    <div className="col" style={{ gap: 12 }}>
      {d.data.pages.map((p) => <Page key={p.id} page={p} us={d.data.ours.find((o) => o.platform === p.platform)} onDone={() => d.reload({ quiet: true })} />)}
      <p className="tiny faint">Instagram never shows another page's shares, saves, watch time or their replies to comments, so those can't be tracked for anyone but you.</p>
    </div>
  );
}

function Feed({ brand, data, days, setDays, only, setOnly, sort, setSort, handle, setHandle, limit, setLimit, onAnalyse, busy }) {
  const pages = [...new Set(data.competitors.map((c) => c.handle))];
  return (
    <>
      <div className="lab-chips">{PERIODS.map(([n, l]) => <Chip key={n} on={days === n} onClick={() => setDays(n)}>{l}</Chip>)}<Chip on={only} onClick={() => setOnly(!only)}>Standouts only</Chip></div>
      <div className="lab-chips">{SORTS.map(([k, l]) => <Chip key={k} on={sort === k} onClick={() => setSort(k)}>{l}</Chip>)}</div>
      {pages.length > 1 && <div className="lab-chips"><Chip on={!handle} onClick={() => setHandle('')}>Every page</Chip>{pages.map((h) => <Chip key={h} on={handle === h} onClick={() => setHandle(h)}>@{h}</Chip>)}</div>}
      <div className="small muted">{data.total} post{data.total === 1 ? '' : 's'} · a standout did at least twice that page's usual {busy && <Spinner />}</div>
      {!data.posts.length ? <p className="small muted">{only ? 'No standouts here.' : 'No posts in this period.'}</p> : <div className="cw-feed">{data.posts.map((p) => <PostCard key={p.id} p={p} onAnalyse={onAnalyse} />)}</div>}
      {data.total > data.posts.length && <Btn onClick={() => setLimit(limit + 40)} disabled={busy}>Show more</Btn>}
    </>
  );
}

function Accounts({ brand, data, reload }) {
  const { toast } = useApp();
  const [pf, setPf] = useState('instagram');
  const [handle, setHandle] = useState('');
  const [busy, setBusy] = useState('');
  const sug = useAsync(() => (brand ? api('lab/competitors/suggest', { query: { brand } }) : Promise.resolve([])), [brand, data?.competitors?.length]);
  const add = async (platform, h) => {
    setBusy(`${platform}:${h}`);
    try {
      await api('lab/competitors', { method: 'POST', body: { brand, platform, handle: h } });
      toast(`Watching @${String(h).replace(/^@/, '')} for ${brand}`);
      setHandle('');
      reload();
    } catch (e) { toast(e.message, 'bad'); } finally { setBusy(''); }
  };
  const remove = async (c) => {
    if (!confirm(`Stop watching @${c.handle} for ${brand}?`)) return;
    try { await api(`lab/competitors/${c.id}`, { method: 'DELETE' }); reload(); } catch (e) { toast(e.message, 'bad'); }
  };
  const recheck = async (c) => {
    setBusy(c.id);
    try { const r = await api(`lab/competitors/${c.id}/check`, { method: 'POST' }); if (!r.ok) toast(r.error, 'bad'); reload(); } catch (e) { toast(e.message, 'bad'); } finally { setBusy(''); }
  };
  return (
    <div className="col" style={{ gap: 12 }}>
      <Card pad className="col" style={{ gap: 8 }}>
        <div className="label">Watch an account</div>
        <Seg value={pf} onChange={setPf} options={[{ value: 'instagram', label: 'Instagram' }, { value: 'youtube', label: 'YouTube' }]} />
        <div className="row" style={{ gap: 8 }}>
          <TextField className="grow" placeholder={pf === 'youtube' ? '@channel or channel link' : '@username or profile link'} value={handle} onChange={(e) => setHandle(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === 'Enter' && handle.trim()) add(pf, handle.trim()); }} />
          <Btn kind="primary" disabled={!handle.trim() || !!busy} onClick={() => add(pf, handle.trim())}>{busy === `${pf}:${handle.trim()}` ? <Spinner /> : <Icon name="plus" size={15} />} Add</Btn>
        </div>
        <div className="tiny faint">Instagram shares Business and Creator accounts only. Postroom keeps every post it finds and updates the numbers every {data?.check_every_hours || 2} hours; no video is downloaded.</div>
      </Card>

      {!data.competitors.length ? <p className="small muted">Not watching anyone for {brand} yet.</p> : (
        <div className="cw-accounts">
          {data.competitors.map((c) => (
            <div key={c.id} className="cw-acc">
              {c.picture ? <img src={c.picture} alt="" referrerPolicy="no-referrer" /> : <span className="cw-av"><PfMark platform={c.platform} size={18} /></span>}
              <div className="grow" style={{ minWidth: 0 }}>
                <div className="row" style={{ gap: 6 }}><PfMark platform={c.platform} size={13} /><b className="ellipsis">@{c.handle}</b></div>
                <div className="tiny faint ellipsis">{c.name}</div>
                <div className="small">
                  {fmtNum(c.followers)} {c.platform === 'youtube' ? 'subscribers' : 'followers'}
                  {c.followers_change_7d != null && <span className={c.followers_change_7d >= 0 ? 'good-text' : 'bad-text'}> {signed(c.followers_change_7d)} this week</span>}
                </div>
                <div className="tiny faint">{c.per_week} posts a week · {c.last_post_at ? `last ${relTime(c.last_post_at)}` : 'no recent posts'} · usual {fmtNum(c.usual_engagement)} {c.usual_is}</div>
                {c.last_error && <div className="tiny bad-text">{c.last_error}</div>}
              </div>
              <div className="col" style={{ gap: 4 }}>
                <Btn size="sm" iconOnly aria-label="Check now" disabled={busy === c.id} onClick={() => recheck(c)}>{busy === c.id ? <Spinner /> : <Icon name="refresh" size={14} />}</Btn>
                <Btn size="sm" iconOnly aria-label="Stop watching" onClick={() => remove(c)}><Icon name="trash" size={14} /></Btn>
              </div>
            </div>
          ))}
        </div>
      )}

      {sug.data?.length > 0 && (
        <section className="col" style={{ gap: 6 }}>
          <div className="label">From your research: tap to watch</div>
          <div className="lab-chips">
            {sug.data.slice(0, 30).map((s) => (
              <Chip key={s.id} disabled={!!busy} onClick={() => add(s.platform, s.handle)}>
                <PfMark platform={s.platform} size={13} /> @{s.handle} {s.followers != null && <span className="faint">{fmtNum(Number(s.followers))}</span>}
              </Chip>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

export default function Competitors() {
  const { accounts, go } = useApp();
  const brands = [...new Set(accounts.map((a) => a.brand?.name).filter(Boolean))];
  const [picked, setPicked] = useState(store.get('cw-brand') || store.get('lab-brand') || '');
  const brand = brands.includes(picked) ? picked : brands[0] || '';
  const [view, setView] = useState('feed');
  const [days, setDays] = useState(7);
  const [only, setOnly] = useState(false);
  const [sort, setSort] = useState('recent');
  const [handle, setHandle] = useState('');
  const [limit, setLimit] = useState(40);
  useEffect(() => { setLimit(40); }, [brand, days, only, sort, handle]);
  const feed = useAsync(() => (brand ? api('lab/competitors', { query: { brand, days, standouts: only ? '1' : '', sort, handle, limit } }) : Promise.resolve(null)), [brand, days, only, sort, handle, limit]);
  // keep the last list on screen while the next one loads
  const [shown, setShown] = useState(null);
  useEffect(() => { if (feed.data) setShown({ brand, d: feed.data }); }, [feed.data]);
  const d = feed.data || (shown?.brand === brand ? shown.d : null);
  const pick = (b) => { setPicked(b); setHandle(''); store.set('cw-brand', b); };
  return (
    <>
      <div className="page-head"><h1>Competitors</h1><span className="sub">Every post from the pages you follow, with numbers updated every 2 hours, and what your channel can learn from them.</span></div>
      <div className="lab-page">
        {brands.length > 1 && <div className="lab-chips">{brands.map((b) => <Chip key={b} on={brand === b} onClick={() => pick(b)}>{b}</Chip>)}</div>}
        {feed.error && !d ? <Notice tone="bad" action={<Btn size="sm" onClick={() => feed.reload()}>Try again</Btn>}>{feed.error.message}</Notice> : !d ? <Spinner /> : (
          <>
            <Seg value={view} onChange={setView} options={[{ value: 'feed', label: 'Posts' }, { value: 'learn', label: 'What works' }, { value: 'accounts', label: `Pages${d.competitors.length ? ` (${d.competitors.length})` : ''}` }]} />
            {view === 'accounts' ? <Accounts brand={brand} data={d} reload={() => feed.reload({ quiet: true })} /> : !d.competitors.length ? (
              <Card><Empty icon="compare" title={`No pages for ${brand} yet`} action={<Btn kind="primary" onClick={() => setView('accounts')}><Icon name="plus" size={15} /> Add pages</Btn>}>Add the Instagram pages and YouTube channels you want to learn from.</Empty></Card>
            ) : view === 'learn' ? <Learn brand={brand} /> : (
              <Feed {...{ brand, data: d, days, setDays, only, setOnly, sort, setSort, handle, setHandle, limit, setLimit }} busy={feed.loading} onAnalyse={(url) => go(`lab?url=${encodeURIComponent(url)}`)} />
            )}
          </>
        )}
      </div>
    </>
  );
}
