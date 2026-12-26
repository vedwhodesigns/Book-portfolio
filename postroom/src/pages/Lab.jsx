import { useState, useEffect, useRef } from 'react';
import { api, relTime } from '../api.js';
import { useApp, Icon, Spinner, PfMark, Seg, Btn, Card, Chip, TextField } from '../ui.jsx';
import LabCompetitors from './LabCompetitors.jsx';

const OPEN = ['queued', 'reading', 'writing'];
const pfOf = (url) => (/youtu/.test(url) ? 'youtube' : /tiktok/.test(url) ? 'tiktok' : 'instagram');
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } } };

function JobCard({ j, onChange }) {
  const { toast, go } = useApp();
  const open = OPEN.includes(j.status);
  const report = async (share) => {
    try {
      const full = await api(`lab/jobs/${j.id}`);
      if (share && navigator.share) await navigator.share({ title: `Video Lab → ${j.brand}`, text: full.handoff });
      else { await navigator.clipboard.writeText(full.handoff); toast(`Report copied. Paste it into any chat`); }
    } catch (e) { if (e.name !== 'AbortError') toast(e.message, 'bad'); }
  };
  const retry = async () => { try { await api(`lab/jobs/${j.id}/retry`, { method: 'POST' }); onChange(); } catch (e) { toast(e.message, 'bad'); } };
  return (
    <div className={`lab-job ${j.status}`}>
      <div className="lab-job-top">
        {j.thumb_url ? <img src={j.thumb_url} alt="" /> : <span className="lab-job-ph"><PfMark platform={pfOf(j.url)} size={22} /></span>}
        <div className="grow" style={{ minWidth: 0 }}>
          <div className="lab-job-title">{j.topic || (j.author ? `@${j.author}` : j.url.replace(/^https:\/\/(www\.)?/, ''))}</div>
          <div className="tiny faint">{j.brand} · {relTime(j.created_at)}</div>
          <div className={`small ${j.status === 'failed' ? 'bad-text' : 'muted'}`} style={{ marginTop: 4 }}>
            {open && <Spinner />} {j.status === 'failed' ? j.error || 'Failed' : j.status === 'done' ? 'Report ready' : j.step || 'Waiting to start'}
          </div>
        </div>
      </div>
      {j.status === 'done' && (
        <div className="lab-job-actions">
          <Btn kind="primary" size="sm" onClick={() => go(`research?post=${j.research_post_id}`)}><Icon name="sparkle" size={14} /> Read</Btn>
          <Btn size="sm" onClick={() => report(false)}><Icon name="copy" size={14} /> Copy report</Btn>
          {typeof navigator !== 'undefined' && navigator.share && <Btn size="sm" iconOnly aria-label="Share report" onClick={() => report(true)}><Icon name="send" size={14} /></Btn>}
          {j.video_url && <Btn size="sm" iconOnly aria-label="Download video" href={j.video_url} download target="_blank" rel="noreferrer"><Icon name="download" size={14} /></Btn>}
        </div>
      )}
      {j.status === 'failed' && <div className="lab-job-actions"><Btn size="sm" onClick={retry}><Icon name="refresh" size={14} /> Try again</Btn></div>}
    </div>
  );
}

export default function Lab({ params = {} }) {
  const { accounts, toast } = useApp();
  const brands = [...new Set(accounts.map((a) => a.brand?.name).filter(Boolean))];
  const [link, setLink] = useState(params.url || '');
  const [brand, setBrand] = useState(store.get('lab-brand') || '');
  const [busy, setBusy] = useState(false);
  const [tab, setTabState] = useState(params.tab || store.get('lab-tab') || 'analyse');
  const setTab = (t) => { setTabState(t); store.set('lab-tab', t); };
  const [jobs, setJobs] = useState(null);
  const nudged = useRef(0);
  const load = async () => {
    try {
      const list = await api('lab/jobs', { query: { limit: 30 } });
      setJobs(list);
      // the server starts jobs itself; if one looks stuck while this page is open, give it a push
      const stale = list.some((j) => OPEN.includes(j.status) && Date.now() - new Date(j.updated_at) > 60000);
      if (stale && Date.now() - nudged.current > 60000) { nudged.current = Date.now(); api('lab/run', { method: 'POST' }).catch(() => {}); }
    } catch (e) { toast(e.message, 'bad'); }
  };
  useEffect(() => { load(); }, []);
  useEffect(() => { if (params.url) setLink(params.url); }, [params.url]);
  const anyOpen = jobs?.some((j) => OPEN.includes(j.status));
  useEffect(() => {
    if (!anyOpen) return undefined;
    const t = setInterval(() => { if (document.visibilityState === 'visible') load(); }, 4000);
    return () => clearInterval(t);
  }, [anyOpen]);
  const paste = async () => { try { setLink(await navigator.clipboard.readText()); } catch { toast('Long-press the box and paste', 'bad'); } };
  const start = async () => {
    if (!brand) { toast('Choose the channel first', 'bad'); return; }
    setBusy(true);
    try {
      await api('lab/jobs', { method: 'POST', body: { url: link, brand } });
      store.set('lab-brand', brand);
      setLink('');
      toast(`Started. The report for ${brand} is ready in a few minutes`);
      load();
    } catch (e) { toast(e.message, 'bad'); } finally { setBusy(false); }
  };
  return (
    <>
      <div className="page-head"><h1>Video Lab</h1><span className="sub">{tab === 'competitors' ? 'What the accounts you watch are posting, checked every couple of hours. Nothing is downloaded.' : 'Paste a reel or video link. Postroom downloads it, Claude studies it, and you get a report for your channel.'}</span></div>
      <div className="lab-page">
        <Seg value={tab} onChange={setTab} options={[{ value: 'analyse', label: 'Analyse a video' }, { value: 'competitors', label: 'Competitors' }]} />
        {tab === 'competitors' ? (
          <>
            <div className="lab-chips">{brands.map((b) => <Chip key={b} on={brand === b} onClick={() => { setBrand(b); store.set('lab-brand', b); }}>{b}</Chip>)}</div>
            <LabCompetitors brand={brand} onAnalyse={(url) => { setLink(url); setTab('analyse'); window.scrollTo(0, 0); }} />
          </>
        ) : (<>
        <Card pad className="lab-new">
          <div className="row" style={{ gap: 8 }}>
            <TextField className="grow" type="url" inputMode="url" placeholder="Paste a reel or video link" value={link} onChange={(e) => setLink(e.currentTarget.value)} />
            <Btn iconOnly aria-label="Paste" onClick={paste}><Icon name="copy" size={16} /></Btn>
          </div>
          <div className="label" style={{ marginTop: 4 }}>For which channel?</div>
          <div className="lab-chips">{brands.map((b) => <Chip key={b} on={brand === b} onClick={() => setBrand(b)}>{b}</Chip>)}</div>
          <Btn kind="primary" className="lab-go" disabled={busy || !link.trim() || !brand} onClick={start}>{busy ? <Spinner /> : <Icon name="sparkle" size={16} />} Download &amp; analyse</Btn>
          <div className="tiny faint">Takes 2–5 minutes; you can close the app. You get an alert when it's ready. In any Claude chat with the Postroom connector, say "get the latest Video Lab report" to bring it there.</div>
        </Card>
        <h2 className="lab-h">Recent</h2>
        {!jobs ? <Spinner /> : !jobs.length ? <p className="small muted">Nothing yet. Paste a link above.</p> : <div className="lab-jobs">{jobs.map((j) => <JobCard key={j.id} j={j} onChange={load} />)}</div>}
        </>)}
      </div>
    </>
  );
}
