// Video Lab → Competitors: what the accounts each brand watches are posting. Read only: Postroom re-reads their latest
// posts every couple of hours through the official APIs and never downloads a video (api/_lib/competitors.js).
import { useState } from 'react';
import { api, fmtNum, relTime } from '../api.js';
import { useApp, useAsync, Icon, Spinner, PfMark, Empty, Seg, Btn, Card, Chip, TextField } from '../ui.jsx';

const TYPE = { reel: 'Reel', carousel: 'Carousel', image: 'Photo', video: 'Video', short: 'Short' };
const signed = (n) => (n == null ? null : `${n > 0 ? '+' : n < 0 ? '−' : ''}${fmtNum(Math.abs(n))}`);

function PostCard({ p, onAnalyse }) {
  return (
    <div className={`cw-post ${p.standout ? 'standout' : ''}`}>
      <a className="cw-thumb" href={p.url} target="_blank" rel="noreferrer" aria-label="Open the post">
        {p.thumb_url ? <img src={p.thumb_url} alt="" loading="lazy" referrerpolicy="no-referrer" onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} /> : null}
        <span className="cw-pf"><PfMark platform={p.platform} size={14} /></span>
      </a>
      <div className="grow" style={{ minWidth: 0 }}>
        <div className="tiny faint">@{p.handle} · {TYPE[p.type] || p.type || 'Post'} · {relTime(p.posted_at)}</div>
        <div className="cw-line">{p.first_line || <span className="faint">No caption</span>}</div>
        <div className="cw-stats small">
          {p.views != null && <span><Icon name="play" size={12} /> {fmtNum(p.views)}</span>}
          {p.likes != null && <span>♥ {fmtNum(p.likes)}</span>}
          {p.comments != null && <span><Icon name="chat" size={12} /> {fmtNum(p.comments)}</span>}
          {p.vs_usual != null && <span className={`cw-vs ${p.standout ? 'hi' : p.vs_usual < 0.5 ? 'lo' : ''}`}>{p.vs_usual}× usual</span>}
        </div>
        <div className="row" style={{ gap: 6, marginTop: 6 }}>
          <Btn size="sm" href={p.url} target="_blank" rel="noreferrer"><Icon name="external" size={13} /> Open</Btn>
          {(p.type === 'reel' || p.type === 'video' || p.type === 'short') && <Btn size="sm" onClick={() => onAnalyse(p.url)}><Icon name="sparkle" size={13} /> Analyse</Btn>}
        </div>
      </div>
    </div>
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
        <div className="tiny faint">Instagram shares Business and Creator accounts only. Postroom reads their latest posts every {data?.check_every_hours || 2} hours; nothing is downloaded.</div>
      </Card>

      {!data.competitors.length ? <p className="small muted">Not watching anyone for {brand} yet.</p> : (
        <div className="cw-accounts">
          {data.competitors.map((c) => (
            <div key={c.id} className="cw-acc">
              {c.picture ? <img src={c.picture} alt="" referrerpolicy="no-referrer" /> : <span className="cw-av"><PfMark platform={c.platform} size={18} /></span>}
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

export default function LabCompetitors({ brand, onAnalyse }) {
  const [view, setView] = useState('feed');
  const [days, setDays] = useState(7);
  const [only, setOnly] = useState(false);
  const feed = useAsync(() => (brand ? api('lab/competitors', { query: { brand, days, standouts: only ? '1' : '' } }) : Promise.resolve(null)), [brand, days, only]);
  if (!brand) return <p className="small muted">Choose a channel above.</p>;
  if (feed.loading && !feed.data) return <Spinner />;
  if (feed.error) return <p className="small bad-text">{feed.error.message}</p>;
  const d = feed.data;
  return (
    <div className="col" style={{ gap: 12 }}>
      <div className="row wrap" style={{ gap: 8 }}>
        <Seg value={view} onChange={setView} options={[{ value: 'feed', label: 'What they posted' }, { value: 'accounts', label: `Accounts${d.competitors.length ? ` (${d.competitors.length})` : ''}` }]} />
      </div>
      {view === 'accounts' ? <Accounts brand={brand} data={d} reload={() => feed.reload({ quiet: true })} /> : !d.competitors.length ? (
        <Card><Empty icon="users" title={`No competitors for ${brand} yet`} action={<Btn kind="primary" onClick={() => setView('accounts')}><Icon name="plus" size={15} /> Add accounts</Btn>}>Add the Instagram and YouTube accounts you want to keep an eye on. Postroom checks what they post every couple of hours.</Empty></Card>
      ) : (
        <>
          <div className="row wrap" style={{ gap: 6 }}>
            <Chip on={!only} onClick={() => setOnly(false)}>All posts</Chip>
            <Chip on={only} onClick={() => setOnly(true)}>Standouts</Chip>
            <div className="grow" />
            {[7, 30].map((n) => <Chip key={n} on={days === n} onClick={() => setDays(n)}>{n} days</Chip>)}
          </div>
          <div className="small muted">{d.summary.posts} posts from {d.summary.accounts} accounts in {d.days} days · {d.summary.standouts} standout{d.summary.standouts === 1 ? '' : 's'} (2× their usual or more)</div>
          {!d.posts.length ? <p className="small muted">{only ? 'No standouts in this period.' : 'No posts in this period.'}</p> : (
            <div className="cw-feed">{d.posts.map((p) => <PostCard key={p.id} p={p} onAnalyse={onAnalyse} />)}</div>
          )}
        </>
      )}
    </div>
  );
}
