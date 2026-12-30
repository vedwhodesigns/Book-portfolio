// Algorithm brain: a reel goes here before it is posted. Postroom watches it, listens to it, reads the script, caption and
// thumbnail, and works out how it will do (api/_lib/senses.js, predictor.js, brain.js). Next to every number stands how often such
// numbers were right.
import { useEffect, useRef, useState } from 'react';
import { api, uploadFile, fmtNum, fmtDate, relTime } from '../api.js';
import { useApp, useAsync, Icon, Spinner, Btn, Card, Chip, TextField, TextBox, Notice } from '../ui.jsx';
import GuestLinks from './GuestLinks.jsx';
import { LineChart } from '../charts.jsx';
import BrainStage, { loudnessOf, smallPicture } from '../brainstage.jsx';

const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } } };
const Fact = ({ label, value, sub }) => <div className="cw-fact"><div className="tiny faint">{label}</div><b>{value}</b>{sub && <div className="tiny faint">{sub}</div>}</div>;

/** One sentence the owner can act on: how far to trust the guess. */
const trust = (s) => (!s?.enough ? 'The brain has not been tested on enough of your reels yet, so treat this as a first opinion.'
  : `On ${s.hook_right} of your last ${s.reels} finished reels it was right about better or worse than usual, and its skip guess was off by ${s.skip_miss} points on average.`);

const clock = (x) => `${Math.floor(x / 60)}:${String(Math.round(x % 60)).padStart(2, '0')}`;
const line = (key, label, points, more) => ({ key, label, points: points.map(([x, y]) => ({ x, y })), color: 'var(--series-total)', ...more });
const FALL = { second: 'Line 2', filler: 'Filler line', ask: 'Comment request', follow: 'The end' };
/** The predicted watch curve, and each place where people leave: the line spoken there and what to do about it. */
function Curve({ c }) {
  const end = c.points.at(-1);
  return (
    <section>
      <h3>Where people will leave</h3>
      <LineChart series={[line('said', 'Still watching', c.points)]} area width={440} height={190} yMax={100} xFmt={clock} yFmt={(y) => `${Math.round(y)}%`} markers={c.falls.map((f) => ({ x: f.from, label: FALL[f.kind] }))} ariaLabel={`Predicted share still watching, second by second. ${Math.round(end[1])}% are left at the end.`} />
      <div className="col" style={{ gap: 8, marginTop: 8 }}>{c.falls.map((f) => (
        <div key={`${f.kind}${f.from}`} className="br-line">
          <div className="row" style={{ gap: 8, alignItems: 'baseline' }}><b className="grow">{FALL[f.kind]}, {clock(f.from)} to {clock(f.to)}</b><span className="small muted">{Math.round(f.lost)} of 100 leave</span></div>
          {f.line && <div className="small muted">“{f.line}”</div>}
          <div className="small">{f.fix}</div>
        </div>
      ))}</div>
      {!c.timed && <p className="tiny faint" style={{ margin: '8px 0 0' }}>The seconds are worked out from the script. With the script box empty, it listens to the video and gets them exactly.</p>}
    </section>
  );
}
/** After posting: the same prediction with the real curve on top. */
function RealCurve({ id }) {
  const { data, error } = useAsync(() => api('lab/brain/curve', { query: { post_id: id } }), [id]);
  if (error) return <p className="small muted" style={{ margin: '6px 0' }}>{error.message}</p>;
  if (!data) return <Spinner />;
  const m = data.match;
  if (!m) return <p className="small muted" style={{ margin: '6px 0' }}>{data.note || 'The two curves could not be compared.'}</p>;
  return (
    <div style={{ padding: '6px 0 10px' }}>
      <LineChart series={[line('real', 'Real', m.real), line('said', 'Predicted', m.said, { dashed: true, color: 'var(--text-2)' })]} width={440} height={190} yMax={100} xFmt={clock} yFmt={(y) => `${Math.round(y)}%`} ariaLabel="Predicted and real share still watching" />
      <p className="small" style={{ margin: '6px 0 0' }}>Off by {Math.round(m.off)} points on average. {m.worst[0] != null && m.worst[1] != null && `Biggest drop: predicted ${clock(m.worst[0])}, real ${clock(m.worst[1])}.`}</p>
      <p className="tiny faint" style={{ margin: '4px 0 0' }}>Line = real, dashes = predicted. Both start at 0:03, because Facebook only counts people who stayed past 3 seconds.</p>
    </div>
  );
}

const ORDER = ['skip', 'watched', 'reach', 'likes', 'comments', 'shares', 'saves'];
const show = (k, v) => (v == null ? '—' : k === 'reach' ? fmtNum(v) : k === 'skip' || k === 'watched' ? `${Math.round(v)}%` : v >= 10 ? String(Math.round(v)) : String(Math.round(v * 10 ** (v < 1 ? 2 : 1)) / 10 ** (v < 1 ? 2 : 1)));
/** The measured numbers, each with why, and one score. */
export function Numbers({ g, good }) {
  const [pick, setPick] = useState('skip');
  const keys = ORDER.filter((k) => g.stats[k]), s = g.stats[pick], t = good?.[pick], own = t?.study;
  const verdict = g.score >= 65 ? 'Stronger than your usual reel' : g.score <= 35 ? 'Weaker than your usual reel' : 'About as strong as your usual reel';
  const step = (w) => (pick === 'reach' ? fmtNum(Math.abs(w.points)) : pick === 'skip' || pick === 'watched' ? `${Math.abs(w.points).toFixed(1)} points` : Math.abs(w.points).toFixed(2));
  return (
    <>
      <div className="bn-score">
        <div className="bn-ring" style={{ '--p': g.score }}><b>{g.score}</b><span className="tiny faint">of 100</span></div>
        <div style={{ minWidth: 0 }}><h2 style={{ margin: 0 }}>{verdict}</h2><p className="small muted" style={{ margin: '4px 0 0' }}>50 is your usual reel. {g.watch != null && g.length_s !== 0 && `People should watch about ${Math.round(g.watch)} seconds.`}</p></div>
      </div>
      <div className="bn-grid" role="group" aria-label="Predicted numbers">
        {keys.map((k) => { const x = g.stats[k]; return (
          <button key={k} type="button" className="bn-stat" aria-pressed={pick === k} onClick={() => setPick(k)}>
            <span className="tiny faint">{good?.[k]?.label || k}{['likes', 'comments', 'shares', 'saves'].includes(k) && ' per 100'}</span>
            <b>{show(k, x.value)}</b>
            <span className={`tiny ${x.better > 0 ? 'good-text' : x.better < 0 ? 'bad-text' : 'faint'}`}>{x.better > 0 ? 'better than' : x.better < 0 ? 'worse than' : 'like'} usual{x.usual != null && ` ${show(k, x.usual)}`}</span>
          </button>
        ); })}
      </div>
      <section>
        <h3>Why this {(t?.label || pick).toLowerCase()}</h3>
        {s.why.length ? s.why.map((w) => <div key={w.k} className="bn-why"><Icon name={w.good ? 'check' : 'alert'} size={14} className={w.good ? 'good-text' : 'bad-text'} /><span className="grow">{w.say}</span><span className="small muted">{w.points > 0 ? '+' : '−'}{step(w)}</span></div>) : <p className="small muted" style={{ margin: 0 }}>Nothing in this reel moves it away from your usual.</p>}
        {own && <p className="tiny faint" style={{ margin: '8px 0 0' }}>How far to trust it: shown two of your reels, it picks the better one {own.own ?? own.pairs}% of the time (coin toss 50%).{t.live?.reels > 0 && ` New reels since: right about better or worse on ${t.live.right} of ${t.live.reels}.`}</p>}
      </section>
      {g.curve && <Curve c={g.curve} />}
      {g.brain?.stills?.length > 0 && (
        <section><h3>Add a change here</h3>
          {g.brain.stills.map((x) => <div key={x.from} className="br-line" style={{ marginBottom: 6 }}><b>{x.from} to {x.to} s</b> <span className="small muted">the picture keeps the same colours for {x.to - x.from} seconds. Cut, move closer or change the scene.</span></div>)}
        </section>
      )}
    </>
  );
}

function Result({ c, score, good }) {
  const { toast } = useApp();
  const g = c.guess, a = c.advice || {};
  const gap = Math.round(g.usual_skip) - Math.round(g.skip);
  const verdict = gap >= 3 ? 'Fewer people should skip than usual' : gap <= -3 ? 'More people may skip than usual' : 'About your usual skip rate';
  const copy = async (t) => { try { await navigator.clipboard.writeText(t); toast('Copied'); } catch { toast('Copying is blocked in this browser', 'bad'); } };
  return (
    <Card pad className="col" style={{ gap: 14 }}>
      {g.stats && <><div className="tiny faint ellipsis">{c.title} · {relTime(c.created_at)}</div><Numbers g={g} good={good} /></>}
      <div>
        {g.stats ? <h3 style={{ margin: 0 }}>What Claude sees in it</h3> : <><div className="tiny faint ellipsis">{c.title} · {relTime(c.created_at)}</div><h2 style={{ margin: '4px 0 0' }}>{verdict}</h2></>}
        <p className="small muted" style={{ margin: '4px 0 0' }}>{g.why}</p>
        {g.topic && <div className="row wrap" style={{ gap: 6, marginTop: 8 }}><span className="tag">Topic: {g.topic}</span>{g.angle && <span className="tag">Angle: {g.angle}</span>}</div>}
      </div>
 {!g.stats && <><div className="cw-facts">
        <Fact label="Skip in first 3 s" value={`${Math.round(g.skip)}%`} sub={`your usual ${Math.round(g.usual_skip)}%`} />
        {g.watch != null && <Fact label="Seconds watched" value={`${Math.round(g.watch)} s`} sub={g.usual_watch != null ? `your usual ${Math.round(g.usual_watch)} s` : null} />}
        <Fact label="Likely reach" value={fmtNum(g.reach)} sub={`${fmtNum(g.reach_low)} to ${fmtNum(g.reach_high)}`} />
      </div>
      <p className="small muted" style={{ margin: 0 }}>{g.method === 'checklist' ? `Worked out from 18 checks of the first 3 seconds.${g.tested?.reels ? ` Tested on ${g.tested.reels} reels: off by about ${g.tested.miss} points.` : ''} The older way says ${Math.round(g.similar_skip)}%.` : trust(score)}{!g.saw_video && ' It has only read the script. Add the finished video for a better guess.'}</p>
      </>}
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

/** The measured predictor's report card, and what it has found out about reels like ours. */
function HowGood({ n }) {
  const [pick, setPick] = useState('skip');
  const keys = ORDER.filter((k) => n.good[k]), l = n.lessons[pick];
  return (
    <>
      <Card pad className="col" style={{ gap: 10 }}>
        <h2 style={{ margin: 0 }}>How often it is right</h2>
        <p className="small muted" style={{ margin: 0 }}>Tested on {n.study} real reels, each one predicted without its own numbers. Of two reels, how often it picks the better one:</p>
        <div className="bn-tests">{keys.map((k) => { const t = n.good[k].study || {}, v = t.own ?? t.pairs; return <div key={k}><span className="small">{n.good[k].label}</span><i><b style={{ width: `${v}%` }} /></i><span className="small bn-n">{v}%</span></div>; })}</div>
        <p className="tiny faint" style={{ margin: 0 }}>These are for your page. The line in the middle is a coin toss. {n.learned_since > 0 ? `${n.learned_since} new reel${n.learned_since === 1 ? ' has' : 's have'} taught it since.` : 'Every new reel teaches it once it is a day old.'}</p>
      </Card>
      <Card pad className="col" style={{ gap: 10 }}>
        <h2 style={{ margin: 0 }}>What works and what doesn't</h2>
        <div className="lab-chips">{keys.map((k) => <Chip key={k} on={pick === k} onClick={() => setPick(k)}>{n.good[k].label}</Chip>)}</div>
        {l && <div className="bn-two"><div><h3 className="good-text">Helps</h3><ul className="cw-try">{l.helps.map((x) => <li key={x}>{x}</li>)}</ul></div><div><h3 className="bad-text">Hurts</h3><ul className="cw-try">{l.hurts.map((x) => <li key={x}>{x}</li>)}</ul></div></div>}
      </Card>
      {n.curve?.notes.length > 0 && (
        <Card pad className="col" style={{ gap: 8 }}>
          <h2 style={{ margin: 0 }}>How a watch curve works</h2>
          <ul className="cw-try">{n.curve.notes.map((x) => <li key={x}>{x}</li>)}</ul>
          {n.curve.tested && <p className="tiny faint" style={{ margin: 0 }}>Tested on {n.curve.tested.reels} reels it had never seen: the curve was off by {Math.round(n.curve.tested.off)} points on average, and it found the biggest drop to within 2 seconds on {n.curve.tested.found} of them.</p>}
        </Card>
      )}
    </>
  );
}

export default function Brain() {
  const { accounts, toast, config } = useApp();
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
  const [caption, setCaption] = useState('');
  const [cover, setCover] = useState(null);
  const [voice, setVoice] = useState(null);
  const [up, setUp] = useState(null); // the upload: 0 to 1
  const [seen, setSeen] = useState(null); // { id, brain }: measured, before the full check
  const file = useRef(null), pic = useRef(null), audio = useRef(null);
  const [open, setOpen] = useState(null);
  const [all, setAll] = useState(false);
  const [curve, setCurve] = useState(null); // the reel whose predicted and real curve are open
  const d = useAsync(() => (brand ? api('lab/brain', { query: { brand } }) : Promise.resolve(null)), [brand]);
  const testing = d.data?.testing > 0;
  useEffect(() => { setOpen(null); setAll(false); }, [brand]);
  useEffect(() => {
    if (!testing) return undefined;
    const t = setInterval(() => { if (document.visibilityState === 'visible') d.reload({ quiet: true }); }, 10000);
    return () => clearInterval(t);
  }, [testing, d.reload]);
  const write = (v) => { setScript(v); store.set('brain-draft', v); };
  const film = (lib.data || []).find((m) => m.id === video);
  // as soon as a video is chosen it is measured, so the brain can already play it while the script is still being typed
  useEffect(() => {
    if (!video) { setSeen(null); return undefined; }
    let on2 = true; setSeen({ id: video, brain: null });
    api('lab/brain/see', { method: 'POST', body: { media_id: video } }).then((r) => on2 && setSeen({ id: video, brain: r.brain, hears: r.can_hear })).catch((e) => { if (on2) { setSeen(null); toast(e.message, 'bad'); } });
    return () => { on2 = false; };
  }, [video]);
  const upload = async (f) => {
    if (!f) return;
    if (!f.type.startsWith('video/') && !/\.(mp4|mov)$/i.test(f.name)) { toast('Choose a video file', 'bad'); return; }
    setUp(0); setOpen(null);
    try { const m = await uploadFile(f, config.storage.mode, setUp); lib.reload({ quiet: true }); setVideo(m.id); setOthers([]); if (!title) setTitle(f.name.replace(/\.\w+$/, '').replace(/[_-]+/g, ' ')); }
    catch (e) { toast(e.message, 'bad'); } finally { setUp(null); }
  };
  const hears = d.data?.can_hear;
  const check = async () => {
    setBusy('check'); setOpen(null);
    try {
      const r = await api('lab/brain/check', { method: 'POST', body: { brand, title, script, caption, cover, voice: video ? null : voice?.loud, length_s: Number(sec) || null, media_ids: [video, ...others].filter(Boolean) } });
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
      <div className="page-head"><h1>Algorithm brain</h1><span className="sub">Put a reel here before you post it. It watches, listens and reads everything, then works out the numbers.</span></div>
      <div className="lab-page">
        {brands.length > 1 && <div className="lab-chips">{brands.map((b) => <Chip key={b} on={brand === b} onClick={() => { setPicked(b); store.set('lab-brand', b); }}>{b}</Chip>)}</div>}
        <Card pad><BrainStage brain={open?.guess?.brain || seen?.brain} src={(open?.guess ? open.guess.media_id && (lib.data || []).find((m) => m.id === open.guess.media_id)?.url : film?.url) || null} /></Card>
        <Card pad className="lab-new">
          <input ref={file} type="file" accept="video/mp4,video/quicktime" hidden onChange={(e) => { upload(e.currentTarget.files[0]); e.currentTarget.value = ''; }} />
          <input ref={pic} type="file" accept="image/*" hidden onChange={async (e) => { const f = e.currentTarget.files[0]; e.currentTarget.value = ''; if (f) try { setCover(await smallPicture(f)); } catch { toast('That picture could not be read', 'bad'); } }} />
          <input ref={audio} type="file" accept="audio/*" hidden onChange={async (e) => { const f = e.currentTarget.files[0]; e.currentTarget.value = ''; if (f) try { setVoice({ name: f.name, loud: await loudnessOf(f) }); } catch { toast('That voiceover could not be read', 'bad'); } }} />
          <button type="button" className="bn-drop" disabled={up != null} onClick={() => file.current.click()} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); upload(e.dataTransfer.files[0]); }}>
            {up != null ? <><Spinner /> <b>Uploading {Math.round(up * 100)}%</b></> : film ? <><Icon name="check" size={18} /> <b className="ellipsis">{film.filename}</b><span className="small muted">{seen?.brain ? 'Measured. Tap to change it' : 'Measuring colours, light, cuts and sound'}</span></> : <><Icon name="upload" size={20} /> <b>Upload the reel</b><span className="small muted">or drop it here</span></>}
          </button>
          <label className="field"><span className="small">Or pick one from the library</span>
            <select className="select" value={video} onChange={(e) => { setVideo(e.currentTarget.value); setOthers([]); setOpen(null); }}>
              <option value="">No video yet</option>
              {videos.map((m) => <option key={m.id} value={m.id}>{m.filename} · {fmtDate(m.created_at, { day: 'numeric', month: 'short' })}</option>)}
            </select>
          </label>
          <TextField label="Title" placeholder="What the reel is about" value={title} onChange={(e) => setTitle(e.currentTarget.value)} />
          <TextBox label="Script" rows={6} placeholder={video && hears ? 'Leave this empty and it writes the script down from the voice' : 'Paste the full spoken script'} value={script} onChange={(e) => write(e.currentTarget.value)} />
          <TextBox label="Caption with hashtags" rows={3} placeholder="The caption you will post" value={caption} onChange={(e) => setCaption(e.currentTarget.value)} />
          <div className="row wrap" style={{ gap: 8, alignItems: 'center' }}>
            {cover && <img src={cover} alt="Your thumbnail" className="bn-cover" />}
            <Btn onClick={() => (cover ? setCover(null) : pic.current.click())}><Icon name={cover ? 'x' : 'image'} size={15} /> {cover ? 'Remove thumbnail' : 'Add thumbnail'}</Btn>
            {!video && <Btn onClick={() => (voice ? setVoice(null) : audio.current.click())}><Icon name={voice ? 'x' : 'upload'} size={15} /> {voice ? voice.name.slice(0, 24) : 'Add voiceover'}</Btn>}
          </div>
          {!video && !voice && <TextField label="Length in seconds" inputMode="numeric" placeholder="55" value={sec} onChange={(e) => setSec(e.currentTarget.value.replace(/[^\d]/g, ''))} style={{ maxWidth: 180 }} />}
          {video && [0, 1].slice(0, others.filter(Boolean).length + 1).map((i) => (
            <label key={i} className="field"><span className="small">{i ? 'And a third opening' : 'Compare with another opening'}</span>
              <select className="select" value={others[i] || ''} onChange={(e) => { const v = e.currentTarget.value; setOthers((o) => (i ? [o[0], v] : v ? [v, o[1]] : [])); }}>
                <option value="">None</option>
                {videos.filter((m) => m.id !== video && m.id !== others[1 - i]).map((m) => <option key={m.id} value={m.id}>{m.filename} · {fmtDate(m.created_at, { day: 'numeric', month: 'short' })}</option>)}
              </select>
            </label>
          ))}
          <Btn kind="primary" className="lab-go" disabled={!!busy || up != null || !brand || (script.trim().length < 40 && !(video && hears))} onClick={check}>{busy === 'check' ? <Spinner /> : <Icon name="sparkle" size={16} />} {busy === 'check' ? (script.trim().length < 40 ? 'Listening, watching and reading: 2 to 3 minutes' : 'Watching and reading, about a minute') : 'Predict the numbers'}</Btn>
        </Card>
        {open && <Result c={open} score={open.score || d.data?.score} good={d.data?.numbers?.good} />}
        {d.error && !d.data ? <Notice tone="bad" action={<Btn size="sm" onClick={() => d.reload()}>Try again</Btn>}>{d.error.message}</Notice> : !d.data ? <Spinner /> : (
          <>
            {d.data.numbers ? <HowGood n={d.data.numbers} /> : <Score d={d.data} onTest={test} busy={!!busy} />}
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
                      {g.guess.curve && <Btn size="sm" style={{ marginTop: 4 }} aria-expanded={curve === g.id} onClick={() => setCurve(curve === g.id ? null : g.id)}>{curve === g.id ? 'Hide the curve' : 'Curve: predicted and real'}</Btn>}
                    </div>
                    <div className="br-n"><div className="tiny faint">Skip</div><div className="small">{Math.round(g.guess.skip)}% → {g.real ? <b>{Math.round(g.real.skip)}%</b> : '…'}</div></div>
                    <div className="br-n"><div className="tiny faint">Reach</div><div className="small">{fmtNum(g.guess.reach)} → {g.real ? <b>{fmtNum(g.real.reach)}</b> : '…'}</div></div>
                    {curve === g.id && <div style={{ gridColumn: '1 / -1' }}><RealCurve id={g.post_id} /></div>}
                  </div>
                ))}
                {!all && guesses.length > 8 && <Btn size="sm" onClick={() => setAll(true)}>Show all {guesses.length}</Btn>}
                <p className="tiny faint" style={{ margin: '8px 0 0' }}>Left is the guess, right is what happened. A reel counts once it is a day old.</p>
              </Card>
            )}
            {d.data.numbers && <GuestLinks brand={brand} />}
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
