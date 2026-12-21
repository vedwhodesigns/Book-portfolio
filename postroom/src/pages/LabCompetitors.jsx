// Video Lab → Competitors: what the accounts each brand watches are posting. Read only: Postroom re-reads their latest
// posts every couple of hours through the official APIs and never downloads a video (api/_lib/competitors.js).
import { useState } from 'preact/hooks';
import { api, fmtNum, relTime } from '../api.js';
import { useApp, useAsync, Icon, Spinner, PfMark, Empty, Seg } from '../ui.jsx';

const TYPE = { reel: 'Reel', carousel: 'Carousel', image: 'Photo', video: 'Video', short: 'Short' };
const signed = (n) => (n == null ? null : `${n > 0 ? '+' : n < 0 ? '−' : ''}${fmtNum(Math.abs(n))}`);

function PostCard({ p, onAnalyse }) {
  return (
    <div class={`cw-post ${p.standout ? 'standout' : ''}`}>
      <a class="cw-thumb" href={p.url} target="_blank" rel="noreferrer" aria-label="Open the post">
        {p.thumb_url ? <img src={p.thumb_url} alt="" loading="lazy" referrerpolicy="no-referrer" onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} /> : null}
        <span class="cw-pf"><PfMark platform={p.platform} size={14} /></span>
      </a>
      <div class="grow" style={{ minWidth: 0 }}>
        <div class="tiny faint">@{p.handle} · {TYPE[p.type] || p.type || 'Post'} · {relTime(p.posted_at)}</div>
        <div class="cw-line">{p.first_line || <span class="faint">No caption</span>}</div>
        <div class="cw-stats small">
          {p.views != null && <span><Icon name="play" size={12} /> {fmtNum(p.views)}</span>}
          {p.likes != null && <span>♥ {fmtNum(p.likes)}</span>}
          {p.comments != null && <span><Icon name="chat" size={12} /> {fmtNum(p.comments)}</span>}
          {p.vs_usual != null && <span class={`cw-vs ${p.standout ? 'hi' : p.vs_usual < 0.5 ? 'lo' : ''}`}>{p.vs_usual}× usual</span>}
        </div>
        <div class="row" style={{ gap: 6, marginTop: 6 }}>
          <a class="btn sm" href={p.url} target="_blank" rel="noreferrer"><Icon name="external" size={13} /> Open</a>
          {(p.type === 'reel' || p.type === 'video' || p.type === 'short') && <button class="btn sm" onClick={() => onAnalyse(p.url)}><Icon name="sparkle" size={13} /> Analyse</button>}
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
    <div class="col" style={{ gap: 12 }}>
      <section class="card pad col" style={{ gap: 8 }}>
        <div class="label">Watch an account</div>
        <Seg value={pf} onChange={setPf} options={[{ value: 'instagram', label: 'Instagram' }, { value: 'youtube', label: 'YouTube' }]} />
        <div class="row" style={{ gap: 8 }}>
          <input class="input grow" placeholder={pf === 'youtube' ? '@channel or channel link' : '@username or profile link'} value={handle} onInput={(e) => setHandle(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === 'Enter' && handle.trim()) add(pf, handle.trim()); }} />
          <button class="btn primary" disabled={!handle.trim() || !!busy} onClick={() => add(pf, handle.trim())}>{busy === `${pf}:${handle.trim()}` ? <Spinner /> : <Icon name="plus" size={15} />} Add</button>
        </div>
        <div class="tiny faint">Instagram shares Business and Creator accounts only. Postroom reads their latest posts every {data?.check_every_hours || 2} hours; nothing is downloaded.</div>
      </section>

      {!data.competitors.length ? <p class="small muted">Not watching anyone for {brand} yet.</p> : (
        <div class="cw-accounts">
          {data.competitors.map((c) => (
            <div key={c.id} class="cw-acc">
              {c.picture ? <img src={c.picture} alt="" referrerpolicy="no-referrer" /> : <span class="cw-av"><PfMark platform={c.platform} size={18} /></span>}
              <div class="grow" style={{ minWidth: 0 }}>
                <div class="row" style={{ gap: 6 }}><PfMark platform={c.platform} size={13} /><b class="ellipsis">@{c.handle}</b></div>
                <div class="tiny faint ellipsis">{c.name}</div>
                <div class="small">
                  {fmtNum(c.followers)} {c.platform === 'youtube' ? 'subscribers' : 'followers'}
                  {c.followers_change_7d != null && <span class={c.followers_change_7d >= 0 ? 'good-text' : 'bad-text'}> {signed(c.followers_change_7d)} this week</span>}
                </div>
                <div class="tiny faint">{c.per_week} posts a week · {c.last_post_at ? `last ${relTime(c.last_post_at)}` : 'no recent posts'} · usual {fmtNum(c.usual_engagement)} {c.usual_is}</div>
                {c.last_error && <div class="tiny bad-text">{c.last_error}</div>}
              </div>
              <div class="col" style={{ gap: 4 }}>
                <button class="btn sm icon" aria-label="Check now" disabled={busy === c.id} onClick={() => recheck(c)}>{busy === c.id ? <Spinner /> : <Icon name="refresh" size={14} />}</button>
                <button class="btn sm icon" aria-label="Stop watching" onClick={() => remove(c)}><Icon name="trash" size={14} /></button>
              </div>
            </div>
          ))}
        </div>
      )}

      {sug.data?.length > 0 && (
        <section class="col" style={{ gap: 6 }}>
          <div class="label">From your research: tap to watch</div>
          <div class="lab-chips">
            {sug.data.slice(0, 30).map((s) => (
              <button key={s.id} class="chip-filter" disabled={!!busy} onClick={() => add(s.platform, s.handle)}>
                <PfMark platform={s.platform} size={13} /> @{s.handle} {s.followers != null && <span class="faint">{fmtNum(Number(s.followers))}</span>}
              </button>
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
  if (!brand) return <p class="small muted">Choose a channel above.</p>;
  if (feed.loading && !feed.data) return <Spinner />;
  if (feed.error) return <p class="small bad-text">{feed.error.message}</p>;
  const d = feed.data;
  return (
    <div class="col" style={{ gap: 12 }}>
      <div class="row wrap" style={{ gap: 8 }}>
        <Seg value={view} onChange={setView} options={[{ value: 'feed', label: 'What they posted' }, { value: 'accounts', label: `Accounts${d.competitors.length ? ` (${d.competitors.length})` : ''}` }]} />
      </div>
      {view === 'accounts' ? <Accounts brand={brand} data={d} reload={() => feed.reload({ quiet: true })} /> : !d.competitors.length ? (
        <div class="card"><Empty icon="users" title={`No competitors for ${brand} yet`} action={<button class="btn primary" onClick={() => setView('accounts')}><Icon name="plus" size={15} /> Add accounts</button>}>Add the Instagram and YouTube accounts you want to keep an eye on. Postroom checks what they post every couple of hours.</Empty></div>
      ) : (
        <>
          <div class="row wrap" style={{ gap: 6 }}>
            <button class={`chip-filter ${!only ? 'on' : ''}`} onClick={() => setOnly(false)}>All posts</button>
            <button class={`chip-filter ${only ? 'on' : ''}`} onClick={() => setOnly(true)}>Standouts</button>
            <div class="grow" />
            {[7, 30].map((n) => <button key={n} class={`chip-filter ${days === n ? 'on' : ''}`} onClick={() => setDays(n)}>{n} days</button>)}
          </div>
          <div class="small muted">{d.summary.posts} posts from {d.summary.accounts} accounts in {d.days} days · {d.summary.standouts} standout{d.summary.standouts === 1 ? '' : 's'} (2× their usual or more)</div>
          {!d.posts.length ? <p class="small muted">{only ? 'No standouts in this period.' : 'No posts in this period.'}</p> : (
            <div class="cw-feed">{d.posts.map((p) => <PostCard key={p.id} p={p} onAnalyse={onAnalyse} />)}</div>
          )}
        </>
      )}
    </div>
  );
}
