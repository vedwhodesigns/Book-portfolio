// Algorithm brain: paste a script before recording. Postroom compares it with our own past reels and their real numbers, and
// shows next to every guess how often such guesses were right (api/_lib/brain.js).
import { useEffect, useState } from 'react';
import { api, fmtNum, fmtDate, relTime } from '../api.js';
import { useApp, useAsync, Icon, Spinner, Btn, Card, Chip, TextField, TextBox, Notice } from '../ui.jsx';

const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } } };
const Fact = ({ label, value, sub }) => <div className="cw-fact"><div className="tiny faint">{label}</div><b>{value}</b>{sub && <div className="tiny faint">{sub}</div>}</div>;

/** One sentence the owner can act on: how far to trust the guess. */
const trust = (s) => (!s?.enough ? 'The brain has not been tested on enough of your reels yet, so treat this as a first opinion.'
  : `On ${s.hook_right} of your last ${s.reels} finished reels it was right about better or worse than usual, and its skip guess was off by ${s.skip_miss} points on average.`);

function Result({ c, score }) {
  const { toast } = useApp();
  const g = c.guess, a = c.advice || {};
  const gap = Math.round(g.usual_skip) - Math.round(g.skip);
  const verdict = gap >= 3 ? 'Fewer people should skip than usual' : gap <= -3 ? 'More people may skip than usual' : 'About your usual skip rate';
  const copy = async (t) => { try { await navigator.clipboard.writeText(t); toast('Copied'); } catch { toast('Copying is blocked in this browser', 'bad'); } };
  return (
    <Card pad className="col" style={{ gap: 14 }}>
      <div>
        <div className="tiny faint ellipsis">{c.title} · {relTime(c.created_at)}</div>
        <h2 style={{ margin: '4px 0 0' }}>{verdict}</h2>
        <p className="small muted" style={{ margin: '4px 0 0' }}>{g.why}</p>
        {g.topic && <div className="row wrap" style={{ gap: 6, marginTop: 8 }}><span className="tag">Topic: {g.topic}</span>{g.angle && <span className="tag">Angle: {g.angle}</span>}</div>}
      </div>
      <div className="cw-facts">
        <Fact label="Skip in first 3 s" value={`${Math.round(g.skip)}%`} sub={`your usual ${Math.round(g.usual_skip)}%`} />
        {g.watch != null && <Fact label="Seconds watched" value={`${Math.round(g.watch)} s`} sub={g.usual_watch != null ? `your usual ${Math.round(g.usual_watch)} s` : null} />}
        <Fact label="Likely reach" value={fmtNum(g.reach)} sub={`${fmtNum(g.reach_low)} to ${fmtNum(g.reach_high)}`} />
      </div>
      <p className="small muted" style={{ margin: 0 }}>{g.method === 'checklist' ? `Worked out from 18 checks of the first 3 seconds.${g.tested?.reels ? ` Tested on ${g.tested.reels} reels: off by about ${g.tested.miss} points.` : ''} The older way says ${Math.round(g.similar_skip)}%.` : trust(score)}{!g.saw_video && ' It has only read the script. Add the finished video for a better guess.'}</p>
      {g.openings?.length > 1 && (
        <section><h3>Openings, best first</h3>
          {g.openings.map((o, i) => <div key={i} className="br-row"><div style={{ minWidth: 0 }}><div className="ellipsis" style={{ fontWeight: i ? 400 : 600 }}>{o.name}</div><div className="tiny faint">{o.why}</div></div><span /><span className="br-n">{Math.round(o.skip)}% skip</span></div>)}
          {g.openings[1].skip - g.openings[0].skip < 5 && <p className="tiny faint" style={{ margin: '6px 0 0' }}>Less than 5 points apart: too close to call.</p>}
        </section>
      )}
      {[['Same topic before', g.same_topic], ['Most like these reels of yours', g.like]].map(([h, list]) => list?.length > 0 && (
        <section key={h}><h3>{h}</h3>
          {list.map((r) => <div key={r.id} className="br-row"><a className="ellipsis" href={r.permalink} target="_blank" rel="noreferrer">{r.title}</a><span className="br-n small">{Math.round(r.skip)}% skip</span><span className="br-n small">{fmtNum(r.reach)}</span></div>)}
        </section>
      ))}
      {a.risks?.length > 0 && (
        <section><h3>Where people may leave</h3>
          <div className="col" style={{ gap: 8 }}>{a.risks.map((r, i) => <div key={i} className="br-line"><div style={{ fontWeight: 600 }}>“{r.line}”</div><div className="small muted">{r.problem}</div><div className="small">{r.fix}</div></div>)}</div>
        </section>
      )}
      {a.first_lines?.length > 0 && (
        <section><h3>Stronger first lines</h3>
          {a.first_lines.map((l, i) => <div key={i} className="row" style={{ gap: 8, padding: '4px 0' }}><span className="grow">{l}</span><Btn size="sm" iconOnly aria-label="Copy this line" onClick={() => copy(l)}><Icon name="copy" size={13} /></Btn></div>)}
        </section>
      )}
      {a.good?.length > 0 && <section><h3>Keep</h3><ul className="cw-try">{a.good.map((x, i) => <li key={i}>{x}</li>)}</ul></section>}
    </Card>
  );
}

function Score({ d, onTest, busy }) {
  const s = d.score;
  const can = d.finished_reels > d.needs;
  return (
    <Card pad className="col" style={{ gap: 12 }}>
      <div className="row" style={{ gap: 8 }}>
        <h2 className="grow" style={{ margin: 0 }}>How often it is right</h2>
        <Btn size="sm" disabled={busy || d.testing > 0 || !can} onClick={onTest}>{d.testing > 0 ? <Spinner /> : <Icon name="refresh" size={13} />} {d.testing > 0 ? `${d.testing} reels to go` : s.enough ? 'Test again' : 'Test on past reels'}</Btn>
      </div>
      {!can ? <p className="small muted" style={{ margin: 0 }}>The brain needs more than {d.needs} finished Instagram reels with numbers. {d.brand} has {d.finished_reels}.</p> : !s.enough ? (
        <p className="small muted" style={{ margin: 0 }}>The test hides the numbers of your last 20 reels, guesses each one from the reels before it, then compares with what really happened. It looks at the first 3 seconds too, when the video is still there. It takes about 15 minutes and uses up to 40 Claude calls, because it also learns from each result.</p>
      ) : (
        <>
          <div><span className="br-big">{s.hook_right} of {s.reels}</span> <span className="muted">reels right: better or worse than your usual skip rate</span></div>
          <p className="small muted" style={{ margin: 0 }}>Always giving the same answer would get {s.hook_same_answer}. {s.reels < 40 ? 'With this few reels, a small difference can be luck. ' : ''}{s.saw_video < s.reels && `It saw the first seconds of ${s.saw_video} of them; the other videos were already deleted.`}</p>
          <div className="cw-facts">
            <Fact label="Skip guess is off by" value={`${s.skip_miss} points`} sub={`guessing your usual: ${s.skip_miss_usual}`} />
            {s.watch_miss > 0 && <Fact label="Seconds watched off by" value={`${s.watch_miss} s`} />}
            <Fact label="Within 5 points" value={`${s.close} of ${s.reels}`} />
            <Fact label="Picks the lower skip of two" value={`${s.skip_pairs}%`} sub={`coin toss 50%, likely ${s.skip_pairs_low} to ${s.skip_pairs_high}%`} />
            <Fact label="Picks the bigger reach of two" value={`${s.reach_pairs}%`} sub="coin toss 50%" />
          </div>
        </>
      )}
      {d.failed > 0 && !d.testing && <p className="small bad-text" style={{ margin: 0 }}>{d.failed} reel{d.failed === 1 ? '' : 's'} could not be guessed{d.last_error ? `: ${d.last_error}` : '.'}</p>}
    </Card>
  );
}

export default function Brain() {
  const { accounts, toast } = useApp();
  const brands = [...new Set(accounts.map((a) => a.brand?.name).filter(Boolean))];
  const [picked, setPicked] = useState(store.get('lab-brand') || '');
  const brand = brands.includes(picked) ? picked : brands[0] || '';
  const [title, setTitle] = useState('');
  const [script, setScript] = useState(store.get('brain-draft') || '');
  const [sec, setSec] = useState('');
  const [video, setVideo] = useState('');
  const [others, setOthers] = useState([]);
  const lib = useAsync(() => api('media', { query: { limit: 60 } }).catch(() => []), []);
  const videos = (lib.data || []).filter((m) => m.kind === 'video').slice(0, 30);
  const [busy, setBusy] = useState('');
  const [open, setOpen] = useState(null);
  const [all, setAll] = useState(false);
  const d = useAsync(() => (brand ? api('lab/brain', { query: { brand } }) : Promise.resolve(null)), [brand]);
  const testing = d.data?.testing > 0;
  useEffect(() => { setOpen(null); setAll(false); }, [brand]);
  useEffect(() => {
    if (!testing) return undefined;
    const t = setInterval(() => { if (document.visibilityState === 'visible') d.reload({ quiet: true }); }, 10000);
    return () => clearInterval(t);
  }, [testing, d.reload]);
  const write = (v) => { setScript(v); store.set('brain-draft', v); };
  const check = async () => {
    setBusy('check');
    try {
      const r = await api('lab/brain/check', { method: 'POST', body: { brand, title, script, length_s: Number(sec) || null, media_ids: [video, ...others].filter(Boolean) } });
      setOpen(r); d.reload({ quiet: true });
    } catch (e) { toast(e.message, 'bad'); } finally { setBusy(''); }
  };
  const test = async () => {
    setBusy('test');
    try { const r = await api('lab/brain/test', { method: 'POST', body: { brand } }); toast(`Testing on ${r.reels} reels. You can close the app`); await d.reload({ quiet: true }); } catch (e) { toast(e.message, 'bad'); } finally { setBusy(''); }
  };
  const remove = async (c) => { try { await api(`lab/brain/${c.id}`, { method: 'DELETE' }); if (open?.id === c.id) setOpen(null); d.reload({ quiet: true }); } catch (e) { toast(e.message, 'bad'); } };
  const guesses = d.data?.guesses || [];
  return (
    <>
      <div className="page-head"><h1>Algorithm brain</h1><span className="sub">Guess the skip rate before you post. The brain compares your script and first 3 seconds with your own reels and what really happened to them.</span></div>
      <div className="lab-page">
        {brands.length > 1 && <div className="lab-chips">{brands.map((b) => <Chip key={b} on={brand === b} onClick={() => { setPicked(b); store.set('lab-brand', b); }}>{b}</Chip>)}</div>}
        <Card pad className="lab-new">
          <TextField label="Title" placeholder="First line of the caption" value={title} onChange={(e) => setTitle(e.currentTarget.value)} />
          <TextBox label="Script" rows={8} placeholder="Paste the full spoken script" value={script} onChange={(e) => write(e.currentTarget.value)} />
          <label className="field"><span className="small">Finished video, if you have it (better guess)</span>
            <select className="select" value={video} onChange={(e) => { setVideo(e.currentTarget.value); setOthers([]); }}>
              <option value="">Script only</option>
              {videos.map((m) => <option key={m.id} value={m.id}>{m.filename} · {fmtDate(m.created_at, { day: 'numeric', month: 'short' })}</option>)}
            </select>
          </label>
          {video && [0, 1].slice(0, others.filter(Boolean).length + 1).map((i) => (
            <label key={i} className="field"><span className="small">{i ? 'And a third opening' : 'Compare with another opening'}</span>
              <select className="select" value={others[i] || ''} onChange={(e) => { const v = e.currentTarget.value; setOthers((o) => (i ? [o[0], v] : v ? [v, o[1]] : [])); }}>
                <option value="">None</option>
                {videos.filter((m) => m.id !== video && m.id !== others[1 - i]).map((m) => <option key={m.id} value={m.id}>{m.filename} · {fmtDate(m.created_at, { day: 'numeric', month: 'short' })}</option>)}
              </select>
            </label>
          ))}
          {!video && <TextField label="Length in seconds" inputMode="numeric" placeholder="55" value={sec} onChange={(e) => setSec(e.currentTarget.value.replace(/[^\d]/g, ''))} style={{ maxWidth: 180 }} />}
          <Btn kind="primary" className="lab-go" disabled={!!busy || !brand || script.trim().length < 40} onClick={check}>{busy === 'check' ? <Spinner /> : <Icon name="sparkle" size={16} />} {busy === 'check' ? 'Reading, up to a minute' : 'Guess the skip rate'}</Btn>
        </Card>
        {open && <Result c={open} score={open.score || d.data?.score} />}
        {d.error && !d.data ? <Notice tone="bad" action={<Btn size="sm" onClick={() => d.reload()}>Try again</Btn>}>{d.error.message}</Notice> : !d.data ? <Spinner /> : (
          <>
            <Score d={d.data} onTest={test} busy={!!busy} />
            {d.data.rules?.length > 0 && (
              <Card pad>
                <h2 style={{ margin: '0 0 6px' }}>What it has learned about your skip rate</h2>
                {d.data.rules.map((r, i) => <div key={i} className="row" style={{ gap: 12, padding: '6px 0', alignItems: 'baseline' }}><b style={{ minWidth: 38, textAlign: 'right' }}>{r.points > 0 ? '+' : r.points < 0 ? '−' : ''}{Math.abs(r.points)}</b><span className="grow">{r.rule} <span className="tiny faint">{r.reels} reel{r.reels === 1 ? ', weak' : 's'}</span></span></div>)}
                <p className="tiny faint" style={{ margin: '8px 0 0' }}>Points added to or taken off your usual skip rate; minus is better. It rewrites these when a reel is a day old{d.data.learned_at ? `, last ${relTime(d.data.learned_at)}` : ''}.</p>
              </Card>
            )}
            {d.data.patterns?.length > 0 && (
              <Card pad>
                <h2 style={{ margin: '0 0 6px' }}>Overall patterns it checks</h2>
                <ul className="cw-try">{d.data.patterns.map((x, i) => <li key={i}>{x}</li>)}</ul>
              </Card>
            )}
            {guesses.length > 0 && (
              <Card pad>
                <h2 style={{ margin: '0 0 6px' }}>Guess next to real</h2>
                {(all ? guesses : guesses.slice(0, 8)).map((g) => (
                  <div key={g.id} className="br-row">
                    <div style={{ minWidth: 0 }}>
                      <a className="ellipsis" style={{ display: 'block' }} href={g.permalink} target="_blank" rel="noreferrer">{g.title}</a>
                      <div className="tiny faint">{g.guess.topic ? `${g.guess.topic} · ` : ''}{fmtDate(g.at, { day: 'numeric', month: 'short' })} · {g.mode === 'live' ? 'guessed when it went out' : 'test'}{g.from_caption ? ' · no script kept' : ''}</div>
                      {g.note && <div className="tiny">{g.note}</div>}
                    </div>
                    <div className="br-n"><div className="tiny faint">Skip</div><div className="small">{Math.round(g.guess.skip)}% → {g.real ? <b>{Math.round(g.real.skip)}%</b> : '…'}</div></div>
                    <div className="br-n"><div className="tiny faint">Reach</div><div className="small">{fmtNum(g.guess.reach)} → {g.real ? <b>{fmtNum(g.real.reach)}</b> : '…'}</div></div>
                  </div>
                ))}
                {!all && guesses.length > 8 && <Btn size="sm" onClick={() => setAll(true)}>Show all {guesses.length}</Btn>}
                <p className="tiny faint" style={{ margin: '8px 0 0' }}>Left is the guess, right is what happened. A reel counts once it is a day old.</p>
              </Card>
            )}
            {d.data.checks.length > 0 && (
              <Card pad>
                <h2 style={{ margin: '0 0 6px' }}>Scripts you checked</h2>
                {d.data.checks.map((c) => (
                  <div key={c.id} className="row" style={{ gap: 8, padding: '6px 0' }}>
                    <div className="grow" style={{ minWidth: 0 }}><div className="ellipsis">{c.title}</div><div className="tiny faint">{relTime(c.created_at)} · skip {Math.round(c.guess.skip)}% · reach {fmtNum(c.guess.reach)}</div></div>
                    <Btn size="sm" onClick={() => { setOpen(c); window.scrollTo({ top: 0, behavior: 'smooth' }); }}>Open</Btn>
                    <Btn size="sm" iconOnly aria-label="Delete this check" onClick={() => remove(c)}><Icon name="trash" size={13} /></Btn>
                  </div>
                ))}
              </Card>
            )}
          </>
        )}
      </div>
    </>
  );
}
