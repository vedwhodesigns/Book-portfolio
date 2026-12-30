// A creator's own reel test page, opened by a private link (api/_lib/guests.js). They upload a reel before posting it, see what it
// should do next to their usual, and once it is posted they fill in what really happened.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useToast } from '@astryxdesign/core/Toast';
import { api, guestUpload, relTime, fmtNum } from '../api.js';
import { Icon, Spinner, Btn, Card, Check, TextField, TextBox, Notice } from '../ui.jsx';
import BrainStage, { smallPicture } from '../brainstage.jsx';
import { Numbers } from './Brain.jsx';

const ASK = [['skip', 'Skip rate, %'], ['watch', 'Average watch time, seconds'], ['reach', 'Accounts reached'], ['likes', 'Likes'], ['comments', 'Comments'], ['shares', 'Shares'], ['saves', 'Saves']];
const DAY = 24 * 3600e3;
const say = (k, v) => (v == null ? '—' : k === 'reach' ? fmtNum(v) : k === 'skip' || k === 'watched' ? `${Math.round(v)}%` : String(v));

/** What really happened, typed in from Insights. */
function RealNumbers({ r, call, done }) {
  const [v, setV] = useState({});
  const [busy, setBusy] = useState(false);
  const send = async (e) => { e.preventDefault(); setBusy(true); if (await call(`reels/${r.id}`, { method: 'PATCH', body: v }, 'Saved. Your next predictions learn from it')) done(); setBusy(false); };
  return (
    <form className="col" style={{ gap: 10 }} onSubmit={send}>
      <p className="small muted" style={{ margin: 0 }}>Open the reel in Instagram, tap View insights and copy the numbers. About a day after posting is best. Leave out what you can't find.</p>
      <div className="gb-fields">{ASK.map(([k, l]) => <TextField key={k} label={l} inputMode="decimal" value={v[k] || ''} onChange={(e) => { const x = e.currentTarget.value.replace(/[^\d.]/g, ''); setV((o) => ({ ...o, [k]: x })); }} />)}</div>
      <Btn type="submit" kind="primary" disabled={busy || !(v.skip || v.reach)}>{busy ? <Spinner /> : 'Save the real numbers'}</Btn>
    </form>
  );
}

function Tips({ a, onCopy }) {
  return (
    <>
      {a.risks?.length > 0 && <section><h3>Where people may leave</h3><div className="col" style={{ gap: 8 }}>{a.risks.map((r, i) => <div key={i} className="br-line"><div style={{ fontWeight: 600 }}>“{r.line}”</div><div className="small muted">{r.problem}</div><div className="small">{r.fix}</div></div>)}</div></section>}
      {a.first_lines?.length > 0 && <section><h3>Stronger first lines</h3>{a.first_lines.map((l, i) => <div key={i} className="row" style={{ gap: 8, padding: '4px 0' }}><span className="grow">{l}</span><Btn size="sm" iconOnly aria-label="Copy this line" onClick={() => onCopy(l)}><Icon name="copy" size={13} /></Btn></div>)}</section>}
      {a.good?.length > 0 && <section><h3>Keep</h3><ul className="cw-try">{a.good.map((x, i) => <li key={i}>{x}</li>)}</ul></section>}
    </>
  );
}

function Reel({ r, labels, call, film, onCopy }) {
  const [form, setForm] = useState(false);
  const [sure, setSure] = useState(false);
  const g = r.guess, old = Date.now() - new Date(r.created_at) > DAY;
  const rough = (g?.rough || []).map((k) => labels[k]?.label.toLowerCase()).filter(Boolean);
  return (
    <>
      <Card pad><BrainStage brain={g.brain} src={film} /></Card>
      <Card pad className="col lab-page" style={{ gap: 14 }}>
        <div className="tiny faint ellipsis">{r.title} · {relTime(r.created_at)}</div>
        <Numbers g={g} good={labels} />
        {rough.length > 0 && <p className="tiny faint" style={{ margin: 0 }}>Less sure: {rough.join(', ')}. We don't know your usual numbers for {rough.length === 1 ? 'it' : 'these'} yet, so {rough.length === 1 ? 'it is a rough start' : 'they are a rough start'}. Your real numbers fix that.</p>}
        {r.advice && <Tips a={r.advice} onCopy={onCopy} />}
      </Card>
      <Card pad className="col" style={{ gap: 12 }}>
        <h2 style={{ margin: 0 }}>{r.real ? 'Predicted next to real' : 'Is it posted?'}</h2>
        {r.real && !form ? (
          <>
            <div>{Object.keys(labels).filter((k) => r.real[k] != null && g.stats[k]).map((k) => <div key={k} className="br-row"><span>{labels[k].label}{['likes', 'comments', 'shares', 'saves'].includes(k) && <span className="faint"> per 100 reached</span>}</span><span className="br-n small muted">{say(k, g.stats[k].value)}</span><b className="br-n">{say(k, r.real[k])}</b></div>)}</div>
            <p className="tiny faint" style={{ margin: 0 }}>Left is the prediction, right is what happened.</p>
            <Btn size="sm" onClick={() => setForm(true)}>Change the numbers</Btn>
          </>
        ) : form || (old && !r.real) ? <RealNumbers key={r.id} r={r} call={call} done={() => setForm(false)} /> : (
          <><p className="small muted" style={{ margin: 0 }}>Come back about a day after posting and add the real numbers. That is how your predictions get better.</p><Btn onClick={() => setForm(true)}>Add the real numbers</Btn></>
        )}
      </Card>
      <Card pad className="col" style={{ gap: 10 }}>
        <Check checked={r.train} label="Patterns from this reel may improve the predictor for others" onChange={(v) => call(`reels/${r.id}`, { method: 'PATCH', body: { train: v } }, v ? 'Thank you' : 'Stopped. This reel no longer counts for others')} />
        {sure ? <div className="row wrap" style={{ gap: 8 }}><span className="small grow">Delete this test and everything kept about it?</span><Btn size="sm" onClick={() => setSure(false)}>Keep it</Btn><Btn size="sm" danger onClick={() => call(`reels/${r.id}`, { method: 'DELETE' }, 'Deleted')}>Delete</Btn></div>
          : <Btn size="sm" onClick={() => setSure(true)} style={{ alignSelf: 'flex-start' }}><Icon name="trash" size={13} /> Delete this test</Btn>}
      </Card>
    </>
  );
}

export default function GuestBrain({ token }) {
  const showToast = useToast();
  const toast = useCallback((body, bad) => showToast({ body: String(body), type: bad ? 'error' : 'info', isAutoHide: true, autoHideDuration: bad ? 6000 : 3200, uniqueID: String(body) }), [showToast]);
  const [d, setD] = useState(null);
  const [error, setError] = useState(null);
  const [film, setFilm] = useState(null); // the chosen file
  const [films, setFilms] = useState({}); // test id → the video on this device, so the brain can play along (the server deletes its copy)
  const [title, setTitle] = useState('');
  const [caption, setCaption] = useState('');
  const [script, setScript] = useState('');
  const [cover, setCover] = useState(null);
  const [use, setUse] = useState(false);
  const [train, setTrain] = useState(false);
  const [up, setUp] = useState(null);
  const [open, setOpen] = useState(null);
  const file = useRef(null), pic = useRef(null), top = useRef(null);
  const load = useCallback(async () => {
    try { setD(await api('guest', { headers: { 'x-guest': token } })); setError(null); } catch (e) { setError(e); }
  }, [token]);
  useEffect(() => { document.title = 'Reel test'; load(); }, [load]);
  const working = d?.reels.some((r) => r.status === 'working');
  useEffect(() => { if (!working) return undefined; const t = setInterval(() => { if (document.visibilityState === 'visible') load(); }, 5000); return () => clearInterval(t); }, [working, load]);
  const call = async (path, o, said) => { try { const r = await api(`guest/${path}`, { ...o, headers: { 'x-guest': token } }); if (said) toast(said); await load(); return r; } catch (e) { toast(e.message, true); return null; } };
  const copy = async (t) => { try { await navigator.clipboard.writeText(t); toast('Copied'); } catch { toast('Copying is blocked in this browser', true); } };
  const choose = (f) => {
    if (!f) return;
    if (!f.type.startsWith('video/') && !/\.(mp4|mov)$/i.test(f.name)) { toast('Choose a video file', true); return; }
    if (f.size > 300 * 1024 * 1024) { toast('That video is too big. Keep it under 300 MB', true); return; }
    setFilm(f); if (!title) setTitle(f.name.replace(/\.\w+$/, '').replace(/[_-]+/g, ' ').slice(0, 80));
  };
  const test = async () => {
    setUp(0);
    try {
      const id = await guestUpload(film, token, setUp);
      const r = await api('guest/check', { method: 'POST', headers: { 'x-guest': token }, body: { upload_id: id, size: film.size, title, caption, script, cover, consent: use, train } });
      setFilms((o) => ({ ...o, [r.id]: URL.createObjectURL(film) }));
      setOpen(r.id); setFilm(null); setTitle(''); setCaption(''); setScript(''); setCover(null); setUse(false); setTrain(false);
      await load(); window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (e) { toast(e.message, true); } finally { setUp(null); }
  };
  if (!d) return <div className="login">{error ? <Card pad className="col" style={{ gap: 10, maxWidth: 420 }}><h2 style={{ margin: 0 }}>This page didn't open</h2><span className="small muted">{error.message}</span><Btn onClick={load}>Try again</Btn></Card> : <Spinner />}</div>;
  const reel = d.reels.find((r) => r.id === open) || null;
  const due = d.reels.filter((r) => r.status === 'ready' && !r.real && Date.now() - new Date(r.created_at) > DAY);
  const show = (id) => { setOpen(id); window.scrollTo({ top: 0, behavior: 'smooth' }); };
  return (
    <main className="gb">
      <div className="lab-page" ref={top}>
        <div className="page-head" style={{ marginBottom: 0 }}><h1>Reel test for {d.name}</h1></div>
        {!reel && <p className="muted" style={{ margin: 0 }}>Upload a reel before you post it. You see the skip rate, watch time and reach it should get, next to your usual.</p>}
        {reel && <Btn size="sm" onClick={() => setOpen(null)} style={{ alignSelf: 'flex-start' }}><Icon name="chevL" size={14} /> Test another reel</Btn>}
        {reel?.status === 'working' && <Card pad className="gb-wait"><Spinner /><b>Watching, listening and reading</b><span className="small muted">This takes 2 to 4 minutes. You can close the page: the result will be here when you come back.</span></Card>}
        {reel?.status === 'failed' && <Notice tone="bad" action={<Btn size="sm" onClick={() => call(`reels/${reel.id}`, { method: 'DELETE' }).then(() => setOpen(null))}>Upload again</Btn>}>{reel.error}</Notice>}
        {reel?.status === 'ready' && <Reel key={reel.id} r={reel} labels={d.labels} call={call} film={films[reel.id] || null} onCopy={copy} />}
        {!reel && due.map((r) => <Notice key={r.id} action={<Btn size="sm" onClick={() => show(r.id)}>Add numbers</Btn>}>Is “{r.title}” posted? Add its real numbers.</Notice>)}
        {!reel && (
          <Card pad className="lab-new">
            <input ref={file} type="file" accept="video/mp4,video/quicktime" hidden onChange={(e) => { choose(e.currentTarget.files[0]); e.currentTarget.value = ''; }} />
            <input ref={pic} type="file" accept="image/*" hidden onChange={async (e) => { const f = e.currentTarget.files[0]; e.currentTarget.value = ''; if (f) try { setCover(await smallPicture(f)); } catch { toast('That picture could not be read', true); } }} />
            <button type="button" className="bn-drop" disabled={up != null} onClick={() => file.current.click()} onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); choose(e.dataTransfer.files[0]); }}>
              {film ? <><Icon name="check" size={18} /> <b className="ellipsis">{film.name}</b><span className="small muted">Tap to change it</span></> : <><Icon name="upload" size={20} /> <b>Choose the reel</b><span className="small muted">MP4 or MOV, up to 3 minutes</span></>}
            </button>
            <TextField label="Title" placeholder="What the reel is about" value={title} onChange={(e) => setTitle(e.currentTarget.value)} />
            <TextBox label="Caption with hashtags" rows={3} placeholder="The caption you will post" value={caption} onChange={(e) => setCaption(e.currentTarget.value)} />
            <TextBox label={d.can_hear ? 'Script (optional)' : 'Script'} rows={3} placeholder={d.can_hear ? 'Leave this empty and it is written down from the voice' : 'Paste the full spoken script'} value={script} onChange={(e) => setScript(e.currentTarget.value)} />
            <div className="row" style={{ gap: 8, alignItems: 'center' }}>{cover && <img src={cover} alt="Your thumbnail" className="bn-cover" />}<Btn onClick={() => (cover ? setCover(null) : pic.current.click())}><Icon name={cover ? 'x' : 'image'} size={15} /> {cover ? 'Remove thumbnail' : 'Add thumbnail'}</Btn></div>
            <fieldset className="gb-ok">
              <legend>Your permission for this reel</legend>
              <Check checked={use} onChange={setUse} label="Test my reel (needed)" />
              <p className="small muted">The video is measured on this server, and pictures from it, the script and the caption go to Claude, an AI by Anthropic, for the prediction. The video is deleted right after the test. The results stay on this page until you delete them.</p>
              <Check checked={train} onChange={setTrain} label="Also let it improve the predictor for others (optional)" />
              <p className="small muted">Only overall patterns are used, such as “a bright opening helps”. Your video, script and numbers are not shown to other creators. You can change this later.</p>
            </fieldset>
            <Btn kind="primary" className="lab-go" disabled={!film || !use || up != null || d.left < 1 || (!d.can_hear && script.trim().length < 40)} onClick={test}>{up != null ? <><Spinner /> {up < 0.99 ? `Uploading ${Math.round(up * 100)}%` : 'Starting the test'}</> : 'Test this reel'}</Btn>
            <p className="tiny faint" style={{ margin: 0 }}>{d.left < 1 ? `You have used your ${d.a_day} tests for today. Come back tomorrow.` : `${d.left} of ${d.a_day} tests left today.`}</p>
          </Card>
        )}
        {d.reels.length > 0 && !reel && (
          <Card pad>
            <h2 style={{ margin: '0 0 6px' }}>Your tests</h2>
            {d.reels.map((r) => (
              <div key={r.id} className="row" style={{ gap: 8, padding: '6px 0' }}>
                <div className="grow" style={{ minWidth: 0 }}><div className="ellipsis">{r.title}</div><div className="tiny faint">{relTime(r.created_at)} · {r.status === 'working' ? 'testing now' : r.status === 'failed' ? 'did not work' : `skip ${Math.round(r.guess.stats.skip?.value)}%${r.real?.skip != null ? `, really ${Math.round(r.real.skip)}%` : ''}`}</div></div>
                <Btn size="sm" onClick={() => show(r.id)}>Open</Btn>
              </div>
            ))}
          </Card>
        )}
        <p className="tiny faint" style={{ margin: 0 }}>This page is private to this link, so don't pass it on. The person who sent it to you runs the server and can see what is kept here. Predictions are estimates, not promises.</p>
      </div>
    </main>
  );
}
