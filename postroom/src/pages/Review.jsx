// Review (9 Dec 2026): the owner reviews film cuts, shots and storyboard panels on the phone. Notes (typed, spoken,
// drawn on the frame, photos, links) go to Claude, who answers each one; fixed notes come back here for ✓ or ✗.
// Phone first: one column, big targets, the player stays on top, actions sit under the thumb. See REVIEW.md.
import { useEffect, useMemo, useRef, useState, useCallback } from 'preact/hooks';
import { api, relTime } from '../api.js';
import { useApp, Icon, Spinner } from '../ui.jsx';

const FPS = 30;
// Unfolded Fold / tablet / desktop: picture | mode panel, full-width timeline, then navigation | actions (styles.css "Review v2").
const SPLIT_MQ = '(min-width: 600px) and (min-aspect-ratio: 7/10)';
// The review's own navigation: each mode is one job. Visuals first; captions only when you ask for them.
const MODES = [['visuals', 'Visuals', 'film'], ['storyboard', 'Storyboard', 'board'], ['captions', 'Captions', 'type'], ['notes', 'Notes', 'chat']];
const MODE_ALIAS = { visuals: 'visuals', shot: 'visuals', shots: 'visuals', storyboard: 'storyboard', board: 'storyboard', captions: 'captions', words: 'captions', notes: 'notes' };
const ZMIN = 4, ZMAX = 240; // timeline pixels per second
const LAYOUT0 = { col: 0.5, tl: 210, swap: false };
// Caption look, set in Captions mode and saved on the film (review_films.captions); the pipeline reads it via review_film.
// y = centre of the caption as a share of frame height; size = px at 1080 wide.
const CAP0 = { preset: 'house', y: 0.72, size: 52, per_line: 3, upper: true, fixes: {} };
const CAP_PRESETS = [['house', 'House', 'Plex Mono caps'], ['bold', 'Bold', 'Heavy, word pops'], ['clean', 'Clean', 'Soft box']];
const CAP_PLACES = [['Top', 0.2], ['Middle', 0.5], ['Low', 0.72]];
const capKey = (c) => JSON.stringify([c.preset, +(+c.y).toFixed(3), c.size, c.per_line, !!c.upper, Object.entries(c.fixes || {}).sort()]); // unfolded: picture share of the width, timeline height, picture on the right
const ST = {
  new: { label: 'New', cls: 'info' },
  fixing: { label: 'Fixing', cls: 'warn' },
  fixed: { label: 'Fixed: check it', cls: 'fix' },
  approved: { label: 'Approved', cls: 'good' },
  rejected: { label: 'Sent back', cls: 'bad' },
};
const FILTERS = [
  ['open', 'Open', (n) => ['new', 'fixing', 'rejected'].includes(n.status)],
  ['check', 'To check', (n) => n.status === 'fixed'],
  ['done', 'Done', (n) => n.status === 'approved'],
  ['all', 'All', () => true],
];
const tc = (s) => {
  if (s == null || !Number.isFinite(+s)) return '–';
  const m = Math.floor(s / 60), r = s - m * 60;
  return `${m}:${r < 10 ? '0' : ''}${r.toFixed(1)}`;
};
const shotAt = (shots, t) => { let hit = null; for (const s of shots) if (t >= s.start_s && t < s.end_s) hit = s; return hit; };
const wordAt = (words, t) => { for (let i = 0; i < words.length; i++) if (t >= words[i].s && t < words[i].e + 0.05) return i; return -1; };
const go = (q) => { location.hash = `#/review${q ? `?${new URLSearchParams(q)}` : ''}`; };

// ------------------------------------------------------------------ uploads and recording
async function upload(film, kind, blob, ext) {
  const res = await fetch(`/api/review/upload?film=${encodeURIComponent(film)}&kind=${kind}&ext=${ext}`, { method: 'POST', body: blob, credentials: 'same-origin', headers: { 'content-type': blob.type || 'application/octet-stream' } });
  const d = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(d.error || `Upload failed (${res.status})`);
  return d.file;
}
const voiceMime = () => {
  for (const m of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']) if (window.MediaRecorder?.isTypeSupported?.(m)) return m;
  return '';
};
const extOf = (mime) => (/mp4|m4a|aac/.test(mime) ? 'm4a' : /ogg/.test(mime) ? 'ogg' : 'webm');

function useRecorder() {
  const [rec, setRec] = useState(null); // { started }
  const [secs, setSecs] = useState(0);
  const r = useRef({});
  useEffect(() => {
    if (!rec) return undefined;
    const t = setInterval(() => setSecs(Math.round((Date.now() - rec.started) / 1000)), 250);
    return () => clearInterval(t);
  }, [rec]);
  const start = async () => {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) throw new Error('This browser cannot record here. Open Postroom from the installed app or the https link.');
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    const mime = voiceMime();
    const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks = [];
    mr.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    r.current = { mr, stream, chunks, mime: mr.mimeType || mime || 'audio/webm' };
    mr.start(250);
    setSecs(0);
    setRec({ started: Date.now() });
    navigator.vibrate?.(20);
  };
  const stop = () => new Promise((resolve) => {
    const { mr, stream, chunks, mime } = r.current;
    if (!mr) return resolve(null);
    mr.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      r.current = {};
      setRec(null);
      const blob = new Blob(chunks, { type: mime.split(';')[0] });
      resolve(blob.size > 800 ? { blob, ext: extOf(mime) } : null);
    };
    mr.stop();
  });
  const cancel = async () => { await stop(); };
  return { recording: !!rec, secs, start, stop, cancel };
}

// ------------------------------------------------------------------ drawing
function Ink({ strokes, setStrokes, color = '#ff3b30', width = 9, bg = null, live = true }) {
  const cv = useRef(null);
  const cur = useRef(null);
  useEffect(() => {
    const c = cv.current;
    if (!c) return;
    const g = c.getContext('2d');
    g.clearRect(0, 0, c.width, c.height);
    if (bg) { g.fillStyle = bg; g.fillRect(0, 0, c.width, c.height); }
    g.lineCap = 'round'; g.lineJoin = 'round';
    for (const s of [...strokes, ...(cur.current ? [cur.current] : [])]) {
      g.strokeStyle = s.c; g.lineWidth = s.w; g.beginPath();
      s.p.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
      if (s.p.length === 1) g.lineTo(s.p[0][0] + 0.1, s.p[0][1]);
      g.stroke();
    }
  });
  const pt = (e) => { const r = cv.current.getBoundingClientRect(); return [((e.clientX - r.left) / r.width) * 1080, ((e.clientY - r.top) / r.height) * 1920]; };
  const [, force] = useState(0);
  return (
    <canvas ref={cv} width={1080} height={1920} class={`rv-ink ${live ? 'live' : ''}`}
      onPointerDown={live ? (e) => { e.currentTarget.setPointerCapture(e.pointerId); cur.current = { c: color, w: width * 1.4, p: [pt(e)] }; force((x) => x + 1); } : undefined}
      onPointerMove={live ? (e) => { if (!cur.current) return; cur.current.p.push(pt(e)); force((x) => x + 1); } : undefined}
      onPointerUp={live ? () => { if (cur.current) setStrokes([...strokes, cur.current]); cur.current = null; } : undefined}
      onPointerCancel={live ? () => { cur.current = null; force((x) => x + 1); } : undefined} />
  );
}
function strokesToBlob(strokes, bg = null) {
  const c = document.createElement('canvas');
  c.width = 1080; c.height = 1920;
  const g = c.getContext('2d');
  if (bg) { g.fillStyle = bg; g.fillRect(0, 0, 1080, 1920); }
  g.lineCap = 'round'; g.lineJoin = 'round';
  for (const s of strokes) { g.strokeStyle = s.c; g.lineWidth = s.w; g.beginPath(); s.p.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.stroke(); }
  return new Promise((r) => c.toBlob(r, 'image/png'));
}

// ------------------------------------------------------------------ the page
export default function Review({ params }) {
  return params.film ? <FilmView key={params.film} slug={params.film} params={params} /> : <FilmList />;
}

function FilmList() {
  const [films, setFilms] = useState(null);
  const [err, setErr] = useState(null);
  useEffect(() => { api('review/films').then(setFilms).catch((e) => setErr(e.message)); }, []);
  return (
    <div class="rv-page">
      <div class="page-head"><h1>Review</h1><span class="sub">Cuts, shots and storyboards. Your notes go straight to Claude.</span></div>
      {err && <div class="notice bad">{err}</div>}
      {!films && !err && <Spinner />}
      {films && !films.length && <div class="empty"><div class="ic-big"><Icon name="play" /></div>No films to review yet. Claude adds one when a cut is ready.</div>}
      <div class="col" style={{ gap: 10 }}>
        {(films || []).map((f) => (
          <button class="card rv-film" key={f.id} onClick={() => go({ film: f.slug || f.id })}>
            <div class="rv-film-thumb">{f.latest_id ? <img loading="lazy" src={`/api/review/thumb?v=${f.latest_id}&t=1`} alt="" /> : <Icon name="play" />}</div>
            <div class="col" style={{ gap: 4, minWidth: 0, flex: 1, textAlign: 'left' }}>
              <b class="rv-ellip">{f.title}</b>
              <span class="small muted">{[f.brand, f.latest_n ? `v${f.latest_n}` : 'no cut yet', f.shots ? `${f.locked}/${f.shots} shots locked` : null].filter(Boolean).join(' · ')}</span>
              <div class="row wrap" style={{ gap: 6 }}>
                {f.to_check > 0 && <span class="pill fix">{f.to_check} to check</span>}
                {f.open > 0 && <span class="pill warn">{f.open} open</span>}
                {f.approved > 0 && <span class="pill good">{f.approved} approved</span>}
                {f.last_note_at && <span class="tiny faint">{relTime(f.last_note_at)}</span>}
              </div>
            </div>
            <Icon name="chevR" />
          </button>
        ))}
      </div>
    </div>
  );
}

function FilmView({ slug, params }) {
  const { toast, refreshCounts } = useApp();
  const [film, setFilm] = useState(null);
  const [err, setErr] = useState(null);
  const [vid, setVid] = useState(null);
  const [t, setT] = useState(0);
  const [dur, setDur] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [tab, setTab] = useState(MODE_ALIAS[params.tab] || 'visuals');
  const [zoom, setZoomRaw] = useState(MODE_ALIAS[params.tab] === 'captions' ? 64 : 24);
  const setZoom = (z) => setZoomRaw(Math.max(ZMIN, Math.min(ZMAX, Math.round(z * 10) / 10)));
  // unfolded layout: drag the handles to resize; remembered on this device
  const [lay, setLay] = useState(() => { try { return { ...LAYOUT0, ...JSON.parse(localStorage.getItem('rv_layout') || '{}') }; } catch { return LAYOUT0; } });
  useEffect(() => { try { localStorage.setItem('rv_layout', JSON.stringify(lay)); } catch { /* fine */ } }, [lay]);
  const rootRef = useRef(null);
  const dragSplit = (kind) => (e) => {
    const root = rootRef.current, el = e.currentTarget;
    if (!root) return;
    e.preventDefault();
    el.setPointerCapture(e.pointerId);
    const r = root.getBoundingClientRect(), y0 = e.clientY, tl0 = lay.tl;
    el.classList.add('dragging');
    const move = (ev) => {
      if (kind === 'v') setLay((l) => ({ ...l, col: Math.min(0.75, Math.max(0.25, (ev.clientX - r.left) / r.width)) }));
      else setLay((l) => ({ ...l, tl: Math.round(Math.min(r.height * 0.62, Math.max(150, tl0 - (ev.clientY - y0)))) }));
    };
    const up = () => { el.classList.remove('dragging'); el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); };
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  };
  const keySplit = (kind) => (e) => {
    const d = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: 1, ArrowDown: -1 }[e.key];
    if (!d) return;
    e.preventDefault();
    if (kind === 'v') setLay((l) => ({ ...l, col: Math.min(0.75, Math.max(0.25, l.col + d * 0.02)) }));
    else setLay((l) => ({ ...l, tl: Math.max(150, Math.min(600, l.tl + d * 16)) }));
  };
  const fitZoom = () => { const w = document.querySelector('.rv-tl-scroll')?.clientWidth || 600; setZoom((w - 24) / Math.max(1, length)); };
  const [filter, setFilter] = useState(params.filter || 'open');
  const [selWord, setSelWord] = useState(-1);
  const [composer, setComposer] = useState(null);
  const [drawing, setDrawing] = useState(null); // { strokes } while drawing on the frame
  const [overlay, setOverlay] = useState(null); // drawing url shown over the frame
  const [compare, setCompare] = useState(null); // { b: versionId, showB }
  const [busy, setBusy] = useState(false);
  const [panelOpen, setPanelOpen] = useState(null); // panel object or 'new'
  const [capDraft, setCapDraft] = useState(null); // caption look being changed, not saved yet
  const [capSaving, setCapSaving] = useState(false);
  const [fresh, setFresh] = useState(false); // false while showing the saved copy, before the live one arrives
  const va = useRef(null), vb = useRef(null), stopAt = useRef(null), wordsRef = useRef(null);
  const rec = useRecorder();
  const recCtx = useRef(null);

  // Show the last copy at once (the database link can be slow), then the live one.
  const cacheKey = `rv_film_${slug}`;
  useEffect(() => { try { const c = JSON.parse(localStorage.getItem(cacheKey) || 'null'); if (c) { setFilm((f) => f || c); setVid((v) => v || c.versions[0]?.id || null); } } catch { /* no copy */ } }, [cacheKey]);
  const lastJson = useRef('');
  const load = useCallback(() => api(`review/films/${encodeURIComponent(slug)}`).then((f) => {
    setErr(null); setFresh(true);
    const json = JSON.stringify(f);
    if (json === lastJson.current) return; // nothing changed: no redraw, no re-save
    lastJson.current = json;
    setFilm(f);
    try { localStorage.setItem(cacheKey, json); } catch { /* storage full: fine */ }
    setVid((v) => (v && f.versions.some((x) => x.id === v) ? v : f.versions[0]?.id || null));
  }).catch((e) => setErr(e.message)), [slug]);
  useEffect(() => { load(); }, [load]);
  // keep it live: transcripts, Claude's replies, new versions
  useEffect(() => {
    const iv = setInterval(() => { if (document.visibilityState === 'visible' && !composer && !rec.recording) load(); }, 12000);
    return () => clearInterval(iv);
  }, [load, composer, rec.recording]);

  const version = film?.versions.find((v) => v.id === vid) || null;
  const versionB = compare && film?.versions.find((v) => v.id === compare.b);
  // the phone copy plays first (small, quick to arrive); HD plays the full file. A cut keeps the link it started with, so a
  // phone copy that becomes ready mid-review doesn't restart the video.
  const [hd, setHd] = useState(() => { try { return localStorage.getItem('rv_hd') === '1'; } catch { return false; } });
  const srcs = useRef(new Map());
  const resume = useRef(null);
  const srcOf = (v) => {
    if (!v) return undefined;
    const key = `${v.id}|${hd ? 1 : 0}`;
    if (!srcs.current.has(key)) srcs.current.set(key, hd ? v.full_url || v.file_url : v.file_url);
    return srcs.current.get(key);
  };
  const toggleHd = () => {
    resume.current = active()?.currentTime ?? null;
    setHd((h) => { try { localStorage.setItem('rv_hd', h ? '0' : '1'); } catch { /* fine */ } return !h; });
  };
  const words = (version?.words?.length ? version.words : film?.words) || [];
  const shots = film?.shots || [];
  const active = () => (compare?.showB ? vb.current : va.current);
  const curShot = shotAt(shots, t);
  const curWord = wordAt(words, t);
  const length = dur || version?.duration_s || 60;

  // smooth clock while playing
  useEffect(() => {
    if (!playing) return undefined;
    let raf;
    const tick = () => {
      const v = active();
      if (v) {
        setT(v.currentTime);
        if (stopAt.current != null && v.currentTime >= stopAt.current) { v.pause(); stopAt.current = null; }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, compare?.showB]);
  // the current word stays in view in the word strip
  useEffect(() => {
    const box = wordsRef.current;
    const i = selWord >= 0 && !playing ? selWord : curWord;
    const el = box?.querySelector(`[data-i="${i}"]`);
    if (box && el) box.scrollTo({ top: el.offsetTop - box.clientHeight / 2 + el.offsetHeight / 2, behavior: playing ? 'auto' : 'smooth' });
  }, [curWord, selWord, playing, tab]);

  const seek = (s, { keepWord = false } = {}) => {
    const v = active();
    const x = Math.max(0, Math.min(length - 0.01, s));
    if (v) v.currentTime = x;
    setT(x);
    if (!keepWord) setSelWord(-1);
  };
  const togglePlay = () => {
    const v = active();
    if (!v) return;
    if (v.paused) { setOverlay(null); v.play().catch(() => {}); } else v.pause();
  };
  const step = (n) => { const v = active(); if (v) { v.pause(); seek(v.currentTime + n / FPS, { keepWord: true }); } };
  const playShot = (s) => { setOverlay(null); seek(s.start_s); stopAt.current = s.end_s; active()?.play().catch(() => {}); if (!window.matchMedia(SPLIT_MQ).matches) window.scrollTo({ top: 0, behavior: 'smooth' }); };

  // ---- notes
  const context = (extra = {}) => {
    const w = tab === 'captions' && selWord >= 0 ? words[selWord] : null;
    return { t: +t.toFixed(3), shot_key: curShot?.key || null, word: w ? w.w : null, target: w ? 'word' : 'frame', version_id: vid, ...extra };
  };
  const saveNote = async (n) => {
    const out = await api(`review/films/${encodeURIComponent(film.slug || film.id)}/notes`, { method: 'POST', body: n });
    await load();
    refreshCounts?.();
    return out;
  };
  const quickVoice = async () => {
    try {
      if (!rec.recording) {
        active()?.pause();
        recCtx.current = context();
        await rec.start();
        return;
      }
      const clip = await rec.stop();
      if (!clip) { toast('Too short: nothing saved', 'bad'); return; }
      setBusy(true);
      const file = await upload(film.slug || film.id, 'voice', clip.blob, clip.ext);
      await saveNote({ ...recCtx.current, voice: file });
      toast('Voice note saved. Writing out the words…');
      setFilter('open');
    } catch (e) { toast(e.message, 'bad'); } finally { setBusy(false); }
  };
  const startDraw = () => { active()?.pause(); setOverlay(null); setDrawing({ strokes: [] }); };
  const finishDraw = () => { setComposer({ ...context(), strokes: drawing.strokes }); setDrawing(null); };

  const decide = async (n, status, why) => {
    try {
      await api(`review/notes/${n.id}`, { method: 'PATCH', body: { status, why: why || undefined } });
      toast(status === 'approved' ? 'Approved ✓' : status === 'rejected' ? 'Sent back to Claude' : 'Updated');
      await load(); refreshCounts?.();
    } catch (e) { toast(e.message, 'bad'); }
  };
  const removeNote = async (n) => {
    try { await api(`review/notes/${n.id}`, { method: 'DELETE' }); await load(); } catch (e) { toast(e.message, 'bad'); }
  };
  const setShot = async (s, patch) => {
    try { await api(`review/shots/${s.id}`, { method: 'PATCH', body: patch }); await load(); } catch (e) { toast(e.message, 'bad'); }
  };

  // ---- compare: flip between two versions at the same moment of the same shot
  const timingsOf = (v) => (v?.shots?.length ? v.shots.map((s) => ({ key: s.key, start_s: s.start_s, end_s: s.end_s })) : shots);
  const mapTime = (from, to, x) => {
    const a = shotAt(timingsOf(from), x);
    const b = a && timingsOf(to).find((s) => s.key === a.key);
    return b ? Math.min(b.end_s - 0.01, b.start_s + (x - a.start_s)) : x;
  };
  const flip = () => {
    const a = va.current, b = vb.current;
    if (!a || !b || !compare) return;
    a.pause(); b.pause();
    if (compare.showB) { a.currentTime = mapTime(versionB, version, b.currentTime); setT(a.currentTime); }
    else { b.currentTime = mapTime(version, versionB, a.currentTime); setT(b.currentTime); }
    setCompare({ ...compare, showB: !compare.showB });
    navigator.vibrate?.(10);
  };
  const startCompare = () => {
    if (compare) { setCompare(null); return; }
    const other = film.versions.find((v) => v.id !== vid);
    if (!other) { toast('Compare needs two versions of this film.', 'bad'); return; }
    active()?.pause();
    setCompare({ b: other.id, showB: false });
  };
  useEffect(() => { if (compare && vb.current) vb.current.currentTime = mapTime(version, versionB, t); }, [compare?.b]);

  if (err && !film) return <div class="rv-page"><a class="btn ghost" href="#/review"><Icon name="chevL" /> Films</a><div class="notice bad" style={{ marginTop: 12 }}>{err}</div></div>;
  if (!film) return <div class="rv-page"><Spinner /></div>;

  const visibleNotes = film.notes.filter(FILTERS.find((f) => f[0] === filter)[2]).sort((a, b) => (a.t ?? 1e9) - (b.t ?? 1e9));
  const count = (key) => film.notes.filter(FILTERS.find((f) => f[0] === key)[2]).length;
  const toCheck = count('check');
  const focus = curShot || (t < (shots[0]?.start_s ?? 0) ? shots[0] : null) || null;
  const focusIdx = focus ? shots.findIndex((s) => s.id === focus.id) : -1;
  const goShot = (s) => { if (!s) return; active()?.pause(); setOverlay(null); seek(s.start_s + 0.01); };
  const noteSeek = (n) => () => {
    if (n.version_id && n.version_id !== vid && film.versions.some((v) => v.id === n.version_id)) { setCompare(null); setVid(n.version_id); }
    setTimeout(() => { active()?.pause(); seek(n.t ?? 0); setOverlay(n.drawing_url || null); if (!window.matchMedia(SPLIT_MQ).matches) window.scrollTo({ top: 0, behavior: 'smooth' }); }, 60);
  };
  const renderNote = (n) => <NoteCard key={n.id} n={n} highlight={params.note === n.id} onSeek={noteSeek(n)} onDecide={decide} onDelete={removeNote} />;
  const pickMode = (m) => { setTab(m); if (m === 'captions' && zoom < 64) setZoom(64); };
  const approvedShots = shots.filter((s) => s.status === 'approved').length;
  // ---- caption look (Captions mode)
  const capSaved = { ...CAP0, ...(film.captions || {}), fixes: { ...(film.captions?.fixes || {}) } };
  const cap = capDraft || capSaved;
  const capDirty = !!capDraft && capKey(capDraft) !== capKey(capSaved);
  const setCap = (patch) => setCapDraft({ ...cap, ...patch });
  const capWord = selWord >= 0 ? selWord : Math.max(0, curWord);
  const setFix = (i, val) => {
    const fixes = { ...cap.fixes };
    if (!val.trim() || val.trim() === words[i]?.w) delete fixes[i]; else fixes[i] = val;
    setCap({ fixes });
  };
  const saveCap = async () => {
    setCapSaving(true);
    try {
      await api(`review/films/${encodeURIComponent(film.slug || film.id)}`, { method: 'PATCH', body: { captions: cap } });
      await load(); setCapDraft(null);
      toast('Caption look saved. Claude uses it on the next render.');
    } catch (e) { toast(e.message, 'bad'); } finally { setCapSaving(false); }
  };

  return (
    <div class={`rv-page rv-film-view mode-${tab} ${lay.swap ? 'swap' : ''}`} ref={rootRef}
      style={{ '--rv-a': `${lay.col}fr`, '--rv-b': `${1 - lay.col}fr`, '--rv-tlh': `${lay.tl}px` }}>
      {/* ---------- stage: the picture only ---------- */}
      <section class="rv-stagearea">
        <div class="rv-top">
          <a class="rv-back" href="#/review" aria-label="All films"><Icon name="chevL" size={22} /></a>
          <div class="col" style={{ minWidth: 0, flex: 1 }}>
            <b class="rv-ellip">{film.title}</b>
            <span class="tiny muted rv-ellip">{[!fresh ? 'Syncing…' : null, film.brand, shots.length ? `${approvedShots}/${shots.length} shots approved` : null, shots.some((s) => s.locked) ? `${shots.filter((s) => s.locked).length} locked` : null].filter(Boolean).join(' · ')}</span>
          </div>
          {film.versions.length > 0 && (
            <label class="rv-vpick" title={version?.note || 'Version'}>
              <select value={vid || ''} onChange={(e) => { setCompare(null); setVid(e.currentTarget.value); setDur(0); }} aria-label="Version">
                {film.versions.map((v) => <option key={v.id} value={v.id}>v{v.n}{v.label ? ` · ${v.label}` : ''}</option>)}
              </select>
              <Icon name="chevD" size={16} />
            </label>
          )}
          {(version?.full_url || hd) && (
            <button class={`rv-ic rv-hd ${hd ? 'on' : ''}`} onClick={toggleHd} aria-pressed={hd} aria-label="Full quality" title={hd ? 'Full quality (slower to load)' : 'Quick copy: tap for full quality'}><b>HD</b></button>
          )}
          {film.versions.length > 1 && (
            <button class={`rv-ic ${compare ? 'on' : ''}`} onClick={startCompare} aria-pressed={!!compare} aria-label="Compare two versions" title="Compare two versions"><Icon name="compare" size={20} /></button>
          )}
        </div>
        <div class="rv-stage-wrap">
          {version ? (
            <div class="rv-stage">
              <video ref={va} class={compare?.showB ? 'off' : ''} src={srcOf(version)} playsInline preload="auto"
                onLoadedMetadata={(e) => { setDur(e.currentTarget.duration || 0); if (resume.current != null) { e.currentTarget.currentTime = resume.current; resume.current = null; } }} onPlay={() => setPlaying(true)} onPause={(e) => { setPlaying(false); setT(e.currentTarget.currentTime); }}
                onClick={drawing ? undefined : togglePlay} />
              {compare && versionB && <video ref={vb} class={compare.showB ? '' : 'off'} src={srcOf(versionB)} playsInline preload="auto"
                onPlay={() => setPlaying(true)} onPause={(e) => { setPlaying(false); setT(e.currentTarget.currentTime); }} onClick={togglePlay} />}
              {overlay && !drawing && <img class="rv-ink" src={overlay} alt="" />}
              {tab === 'captions' && !drawing && words.length > 0 && <CapOverlay cap={cap} words={words} i={capWord} playing={playing} onY={(y) => setCap({ y })} />}
              {drawing && <Ink strokes={drawing.strokes} setStrokes={(s) => setDrawing({ strokes: s })} />}
              {compare && <span class="rv-vtag">{compare.showB ? `v${versionB?.n}` : `v${version.n}`}</span>}
              {!playing && !drawing && tab !== 'captions' && <button class="rv-bigplay" onClick={togglePlay} aria-label="Play"><Icon name="play" size={30} /></button>}
            </div>
          ) : <div class="rv-stage empty-stage"><span class="small muted">No cut yet. Start with the storyboard.</span></div>}
        </div>
        {compare && (
          <div class="rv-compare">
            <span class="small">Showing <b>v{compare.showB ? versionB?.n : version.n}</b></span>
            <button class="btn primary rv-flip" onClick={flip}><Icon name="compare" size={18} /> Flip to v{compare.showB ? version.n : versionB?.n}</button>
            <select class="input" value={compare.b} onChange={(e) => setCompare({ b: e.currentTarget.value, showB: false })} aria-label="Compare with">
              {film.versions.filter((v) => v.id !== vid).map((v) => <option key={v.id} value={v.id}>with v{v.n}</option>)}
            </select>
          </div>
        )}
      </section>

      {/* resize handles (unfolded): drag, arrow keys, double-tap to reset */}
      <div class="rv-split-v" role="separator" aria-orientation="vertical" aria-label="Resize the picture and the panel" tabIndex={0}
        onPointerDown={dragSplit('v')} onKeyDown={keySplit('v')} onDblClick={() => setLay((l) => ({ ...l, col: LAYOUT0.col }))} />
      <div class="rv-split-h" role="separator" aria-orientation="horizontal" aria-label="Resize the timeline" tabIndex={0}
        onPointerDown={dragSplit('h')} onKeyDown={keySplit('h')} onDblClick={() => setLay((l) => ({ ...l, tl: LAYOUT0.tl }))} />

      {/* ---------- timeline ---------- */}
      <section class="rv-tlarea">
        {drawing ? (
          <div class="rv-drawbar">
            <span class="small"><Icon name="pen" size={16} /> Draw on the frame</span>
            <button class="btn" onClick={() => setDrawing({ strokes: drawing.strokes.slice(0, -1) })} disabled={!drawing.strokes.length}>Undo</button>
            <button class="btn" onClick={() => setDrawing(null)}>Cancel</button>
            <button class="btn primary" onClick={finishDraw} disabled={!drawing.strokes.length}>Next</button>
          </div>
        ) : (
          <>
            <div class="rv-controls">
              <button class="rv-ic" onClick={() => step(-1)} aria-label="Back one frame" disabled={!version}><Icon name="chevL" size={22} /></button>
              <button class="rv-ic rv-play" onClick={togglePlay} aria-label={playing ? 'Pause' : 'Play'} disabled={!version}><Icon name={playing ? 'pause' : 'play'} size={20} /></button>
              <button class="rv-ic" onClick={() => step(1)} aria-label="Forward one frame" disabled={!version}><Icon name="chevR" size={22} /></button>
              <span class="rv-time">{tc(t)}<span class="faint"> / {tc(length)}</span></span>
              <div class="rv-zoom" role="group" aria-label="Timeline zoom">
                <button class="rv-ic" onClick={() => setZoom(zoom / 1.5)} disabled={zoom <= ZMIN} aria-label="Zoom out" title="Zoom out (or pinch, or ctrl + scroll)"><b>−</b></button>
                <button class="rv-ic rv-fit" onClick={fitZoom} aria-label="Fit the whole film" title="Fit the whole film">Fit</button>
                <button class="rv-ic" onClick={() => setZoom(zoom * 1.5)} disabled={zoom >= ZMAX} aria-label="Zoom in" title="Zoom in (or pinch, or ctrl + scroll)"><b>+</b></button>
              </div>
              <div class="rv-zoom rv-split-only" role="group" aria-label="Layout">
                <button class="rv-ic" onClick={() => setLay((l) => ({ ...l, swap: !l.swap }))} aria-label="Swap the picture and the panel" title="Swap sides"><Icon name="swap" size={20} /></button>
                <button class="rv-ic rv-fit" onClick={() => setLay(LAYOUT0)} aria-label="Reset the layout" title="Reset sizes and sides">Reset</button>
              </div>
            </div>
            <Timeline t={t} length={length} pps={zoom} onZoom={setZoom} mode={tab} shots={shots} notes={film.notes} words={Object.keys(cap.fixes).length ? words.map((w, i) => (cap.fixes[i] ? { ...w, w: cap.fixes[i] } : w)) : words} panels={film.panels} version={version}
              cur={curShot} selWord={selWord}
              onSeek={(x) => { active()?.pause(); seek(x, { keepWord: true }); }}
              onPickShot={goShot}
              onPickWord={(i) => { active()?.pause(); seek(words[i].s + 0.01, { keepWord: true }); setSelWord(i === selWord ? -1 : i); }}
              onPickPanel={(p) => setPanelOpen(p)} />
          </>
        )}
      </section>

      {/* ---------- under the timeline: the review's own navigation + actions ---------- */}
      <div class="rv-foot">
      <nav class="rv-nav" role="tablist" aria-label="Review modes">
        {MODES.map(([k, l, i]) => (
          <button key={k} role="tab" aria-selected={tab === k} class={tab === k ? 'on' : ''} onClick={() => pickMode(k)}>
            <Icon name={i} size={20} /><span>{l}</span>{k === 'notes' && toCheck > 0 && <span class="badge" title="Fixed, waiting for your ✓">{toCheck}</span>}
          </button>
        ))}
      </nav>

      {/* ---------- actions under the thumb ---------- */}
      {!drawing && !composer && !panelOpen && (
        <div class={`rv-actions ${rec.recording ? 'recording' : ''}`}>
          {rec.recording ? (
            <>
              <button class="btn rv-act" onClick={async () => { await rec.cancel(); toast('Discarded'); }}><Icon name="x" /> Cancel</button>
              <button class="btn primary rv-act wide" onClick={quickVoice}><span class="rv-dot" /> {Math.floor(rec.secs / 60)}:{String(rec.secs % 60).padStart(2, '0')} · Save</button>
            </>
          ) : (
            <>
              <button class="btn primary rv-act wide" onClick={quickVoice} disabled={busy}>{busy ? <Spinner /> : <Icon name="mic" size={20} />} Voice note</button>
              <button class="btn rv-act" onClick={startDraw} disabled={!version}><Icon name="pen" size={20} /> Draw</button>
              <button class="btn rv-act" onClick={() => { active()?.pause(); setComposer(context()); }}><Icon name="note" size={20} /> Note</button>
            </>
          )}
          <div class="rv-actions-ctx tiny muted">
            {rec.recording ? 'Recording… talk freely, Hinglish is fine' : `On ${tc(t)}${curShot ? ` · ${curShot.key}` : ''}${tab === 'captions' && selWord >= 0 ? ` · “${words[selWord]?.w}”` : ''}`}
          </div>
        </div>
      )}
      </div>

      {/* ---------- what the mode is for ---------- */}
      <section class="rv-panelarea">
        {tab === 'visuals' && (shots.length ? (
          focus ? <ShotPanel s={focus} idx={focusIdx} total={shots.length} version={version} panel={film.panels.find((p) => p.shot_key === focus.key)}
            notes={film.notes.filter((n) => n.shot_key === focus.key).sort((a, b) => (a.t ?? 1e9) - (b.t ?? 1e9))} renderNote={renderNote}
            onPrev={() => goShot(shots[focusIdx - 1])} onNext={() => goShot(shots[focusIdx + 1])}
            onPlay={() => playShot(focus)} onPanel={(p) => setPanelOpen(p || 'new')}
            onStatus={(st) => setShot(focus, { status: focus.status === st ? 'review' : st })} onLock={() => setShot(focus, { locked: !focus.locked })} />
            : <div class="empty small">Move the playhead onto a shot.</div>
        ) : (
          <div class="col" style={{ gap: 12 }}>
            <div class="empty small">No shots yet. The pipeline sends them with set_shots; until then, notes go on the frame.</div>
            {visibleNotes.map(renderNote)}
          </div>
        ))}

        {tab === 'storyboard' && (
          <div class="col" style={{ gap: 12 }}>
            <div class="rv-sec-head"><b>Storyboard</b><span class="tiny muted">{film.panels.length} panels · draw with your finger or snap a paper sketch</span></div>
            <div class="rv-board">
              {film.panels.map((p, i) => (
                <button key={p.id} class={`rv-panel ${focus && p.shot_key === focus.key ? 'now' : ''}`} onClick={() => setPanelOpen(p)}>
                  <div class="rv-panel-img">{p.image_url || p.sketch_url ? <img loading="lazy" src={p.image_url || p.sketch_url} alt="" /> : <span class="faint">#{i + 1}</span>}</div>
                  <span class="tiny"><b>#{i + 1}</b>{p.shot_key ? ` · ${p.shot_key}` : ''}{p.start_s != null ? ` · ${tc(p.start_s)}` : ''}</span>
                  {p.vo && <span class="tiny muted rv-clamp">{p.vo}</span>}
                  {film.notes.some((n) => n.panel_id === p.id) && <span class="tiny"><Icon name="chat" size={13} /> {film.notes.filter((n) => n.panel_id === p.id).length}</span>}
                </button>
              ))}
              <button class="rv-panel add" onClick={() => setPanelOpen('new')}><div class="rv-panel-img"><Icon name="pen" size={28} /></div><span class="small">New panel{curShot ? ` for ${curShot.key}` : ''}</span></button>
            </div>
          </div>
        )}

        {tab === 'captions' && (
          <div class="col" style={{ gap: 14 }}>
            <CapEditor cap={cap} dirty={capDirty} saving={capSaving} savedAt={film.captions?.updated_at}
              onChange={setCap} onSave={saveCap} onUndo={() => setCapDraft(null)} onHouse={() => setCapDraft({ ...CAP0, fixes: cap.fixes })} />
            <div class="rv-sec-head"><b>Words</b><span class="tiny muted">Tap a word to jump there, fix its spelling or pin a note</span></div>
            {words.length ? (
              <div class="rv-script" ref={wordsRef}>
                {words.map((w, i) => (
                  <button key={i} data-i={i} class={`${i === curWord ? 'now' : ''} ${i === selWord ? 'sel' : ''} ${cap.fixes[i] ? 'fixed' : ''} ${film.notes.some((n) => n.word === w.w && Math.abs((n.t ?? -9) - w.s) < 0.4) ? 'noted' : ''}`}
                    onClick={() => { active()?.pause(); seek(w.s + 0.01, { keepWord: true }); setSelWord(i === selWord ? -1 : i); }}>{cap.fixes[i] || w.w}</button>
                ))}
              </div>
            ) : <div class="empty small">No word timings for this cut yet.</div>}
            {selWord >= 0 && words[selWord] && (
              <label class="rv-fix">
                <span class="small">Spell <b>“{words[selWord].w}”</b> as</span>
                <input class="input" value={cap.fixes[selWord] ?? words[selWord].w} onInput={(e) => setFix(selWord, e.currentTarget.value)} maxLength={60} autocomplete="off" />
              </label>
            )}
            <div class="rv-sec-head"><b>Notes on words</b></div>
            {film.notes.filter((n) => n.word).length ? film.notes.filter((n) => n.word).sort((a, b) => (a.t ?? 1e9) - (b.t ?? 1e9)).map(renderNote) : <div class="empty small">None yet.</div>}
          </div>
        )}

        {tab === 'notes' && (
          <div class="col" style={{ gap: 12 }}>
            <div class="row wrap" style={{ gap: 8 }}>
              {FILTERS.map(([k, l]) => <button key={k} class={`chip-filter ${filter === k ? 'on' : ''}`} onClick={() => setFilter(k)}>{l} {count(k)}</button>)}
            </div>
            {!visibleNotes.length && <div class="empty small">{filter === 'check' ? 'Nothing waiting for your ✓.' : 'No notes here. Pause anywhere and record or write one.'}</div>}
            {visibleNotes.map(renderNote)}
          </div>
        )}
      </section>

      {composer && <Composer film={film} ctx={composer} words={words} curShot={curShot} onClose={() => setComposer(null)}
        onSave={async (n) => { await saveNote(n); setComposer(null); setFilter('open'); toast('Note sent to Claude'); }} />}
      {panelOpen && <PanelSheet film={film} panel={panelOpen === 'new' ? null : panelOpen} t={t} curShot={curShot} words={words}
        onClose={() => setPanelOpen(null)} onChanged={load} saveNote={saveNote} notes={film.notes} onDecide={decide} />}
    </div>
  );
}

// ------------------------------------------------------------------ captions: live preview on the picture + the small editor
function CapOverlay({ cap, words, i, playing, onY }) {
  const n = Math.max(1, cap.per_line), start = Math.floor(i / n) * n;
  const line = words.slice(start, start + n).map((w, j) => ({ text: cap.fixes?.[start + j] || w.w, on: start + j === i }));
  const drag = (e) => {
    e.preventDefault(); e.stopPropagation();
    const el = e.currentTarget, box = el.parentElement.getBoundingClientRect();
    el.setPointerCapture(e.pointerId); el.classList.add('dragging');
    const move = (ev) => onY(Math.round(Math.min(0.92, Math.max(0.08, (ev.clientY - box.top) / box.height)) * 1000) / 1000);
    const up = () => { el.classList.remove('dragging'); el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); };
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  };
  return (
    <>
      {!playing && <div class="rv-safe" aria-hidden="true"><span>Instagram safe zone</span></div>}
      <div class={`rv-capline cap-${cap.preset}`} style={{ top: `${cap.y * 100}%`, '--cap': cap.size }} onPointerDown={drag} onClick={(e) => e.stopPropagation()}
        title="Drag up or down to place the captions">
        {line.map((w, j) => <span key={j} class={w.on ? 'on' : ''}>{cap.upper ? w.text.toUpperCase() : w.text}</span>)}
      </div>
    </>
  );
}

function Stepper({ label, value, unit, min, max, step = 1, onChange }) {
  return (
    <div class="rv-cap-row">
      <span class="small">{label}</span>
      <div class="rv-step" role="group" aria-label={label}>
        <button class="rv-ic" onClick={() => onChange(Math.max(min, value - step))} disabled={value <= min} aria-label={`Less ${label.toLowerCase()}`}><b>−</b></button>
        <output aria-live="polite">{value}{unit ? <span class="faint"> {unit}</span> : null}</output>
        <button class="rv-ic" onClick={() => onChange(Math.min(max, value + step))} disabled={value >= max} aria-label={`More ${label.toLowerCase()}`}><b>+</b></button>
      </div>
    </div>
  );
}

function CapEditor({ cap, dirty, saving, savedAt, onChange, onSave, onUndo, onHouse }) {
  const place = CAP_PLACES.find(([, y]) => Math.abs(cap.y - y) < 0.02)?.[0];
  return (
    <div class="rv-cap card">
      <div class="rv-sec-head">
        <b>Caption look</b>
        <span class={`tiny ${dirty ? 'rv-unsaved' : 'muted'}`}>{dirty ? 'Not saved yet' : savedAt ? `Saved ${relTime(savedAt)} · used on the next render` : 'House style'}</span>
      </div>
      <p class="tiny muted" style={{ margin: 0 }}>For every caption in this film. Drag the caption on the picture to move it.</p>
      <div class="rv-cap-presets" role="radiogroup" aria-label="Style">
        {CAP_PRESETS.map(([k, l, d]) => (
          <button key={k} role="radio" aria-checked={cap.preset === k} class={cap.preset === k ? 'on' : ''} onClick={() => onChange({ preset: k })}>
            <span class={`rv-cap-sample cap-${k}`}><span>AB</span> <span class="on">CD</span></span>
            <b>{l}</b><span class="tiny muted">{d}</span>
          </button>
        ))}
      </div>
      <div class="rv-cap-row">
        <span class="small">Place</span>
        <div class="rv-seg" role="radiogroup" aria-label="Place">
          {CAP_PLACES.map(([l, y]) => <button key={l} role="radio" aria-checked={place === l} class={place === l ? 'on' : ''} onClick={() => onChange({ y })}>{l}</button>)}
        </div>
      </div>
      <Stepper label="Size" value={cap.size} unit="px" min={28} max={120} step={4} onChange={(size) => onChange({ size })} />
      <Stepper label="Words per line" value={cap.per_line} min={1} max={6} onChange={(per_line) => onChange({ per_line })} />
      <div class="rv-cap-row">
        <span class="small">Letters</span>
        <div class="rv-seg" role="radiogroup" aria-label="Letters">
          <button role="radio" aria-checked={!cap.upper} class={!cap.upper ? 'on' : ''} onClick={() => onChange({ upper: false })}>Aa</button>
          <button role="radio" aria-checked={cap.upper} class={cap.upper ? 'on' : ''} onClick={() => onChange({ upper: true })}>AA</button>
        </div>
      </div>
      <div class="rv-cap-foot">
        <button class="btn rv-cap-house" onClick={onHouse}>Reset to house</button>
        {dirty && <button class="btn" onClick={onUndo}>Undo</button>}
        <button class="btn primary" onClick={onSave} disabled={!dirty || saving}>{saving ? <Spinner /> : null} Save</button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ timeline: fixed playhead in the middle, the film moves under it
function Timeline({ t, length, pps, onZoom, mode, shots, notes, words, panels, version, cur, selWord, onSeek, onPickShot, onPickWord, onPickPanel }) {
  const box = useRef(null);
  const prog = useRef(false);
  const live = useRef({});
  live.current = { pps, onZoom };
  // pinch with two fingers or ctrl/⌘ + wheel to zoom; a plain wheel scrolls the film
  useEffect(() => {
    const b = box.current;
    if (!b) return undefined;
    let pinch = null;
    const dist = (tt) => Math.hypot(tt[0].clientX - tt[1].clientX, tt[0].clientY - tt[1].clientY);
    const ts = (e) => { if (e.touches.length === 2) pinch = { d: dist(e.touches) || 1, z: live.current.pps }; };
    const tm = (e) => { if (pinch && e.touches.length === 2) { e.preventDefault(); live.current.onZoom?.(pinch.z * (dist(e.touches) / pinch.d)); } };
    const te = (e) => { if (e.touches.length < 2) pinch = null; };
    const wh = (e) => {
      if (e.ctrlKey || e.metaKey) { e.preventDefault(); live.current.onZoom?.(live.current.pps * Math.exp(-e.deltaY * 0.003)); }
      else if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { e.preventDefault(); b.scrollLeft += e.deltaY; }
    };
    b.addEventListener('touchstart', ts, { passive: true });
    b.addEventListener('touchmove', tm, { passive: false });
    b.addEventListener('touchend', te);
    b.addEventListener('wheel', wh, { passive: false });
    return () => { b.removeEventListener('touchstart', ts); b.removeEventListener('touchmove', tm); b.removeEventListener('touchend', te); b.removeEventListener('wheel', wh); };
  }, []);
  const drag = useRef(null);
  const [half, setHalf] = useState(160);
  useEffect(() => {
    const b = box.current;
    if (!b) return undefined;
    const ro = new ResizeObserver(() => setHalf(Math.round(b.clientWidth / 2)));
    ro.observe(b);
    return () => ro.disconnect();
  }, []);
  const W = Math.max(1, length * pps);
  useEffect(() => {
    const b = box.current;
    if (!b || drag.current?.active) return;
    const x = t * pps;
    if (Math.abs(b.scrollLeft - x) > 0.5) { prog.current = true; b.scrollLeft = x; }
  }, [t, pps, half]);
  const onScroll = () => {
    if (prog.current) { prog.current = false; return; }
    onSeek(Math.max(0, Math.min(length, box.current.scrollLeft / pps)));
  };
  // mouse: drag the film like a finger would
  const down = (e) => { if (e.pointerType !== 'mouse') return; drag.current = { x: e.clientX, s: box.current.scrollLeft, active: true, moved: false }; };
  const move = (e) => { const d = drag.current; if (!d?.active) return; const dx = e.clientX - d.x; if (Math.abs(dx) > 3) d.moved = true; box.current.scrollLeft = d.s - dx; };
  const up = () => { if (drag.current) drag.current.active = false; setTimeout(() => { drag.current = null; }, 0); };
  const tap = (fn) => (e) => { if (drag.current?.moved) { e.preventDefault(); return; } fn(); };
  const step = pps >= 40 ? 1 : pps >= 14 ? 2 : 5;
  const label = pps >= 40 ? 5 : 10;
  const ticks = [];
  for (let s = 0; s <= length + 0.001; s += step) ticks.push(s);
  return (
    <div class="rv-tl2">
      <div class="rv-tl-scroll" ref={box} onScroll={onScroll} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerLeave={up}>
        <div class="rv-tl-inner" style={{ width: `${W + half * 2}px`, paddingLeft: `${half}px` }}>
          <div class="rv-tl-tracks" style={{ width: `${W}px` }}>
            <div class="rv-ruler">
              {ticks.map((s) => <i key={s} class={s % label === 0 ? 'big' : ''} style={{ left: `${s * pps}px` }}>{s % label === 0 && <span>{s >= 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : `${s}s`}</span>}</i>)}
            </div>
            <div class="rv-track-shots">
              {shots.map((s) => {
                const w = Math.max(6, (s.end_s - s.start_s) * pps - 2);
                const img = s.still_url || (version ? `/api/review/thumb?v=${version.id}&t=${((s.start_s + s.end_s) / 2).toFixed(2)}` : null);
                const open = notes.filter((n) => n.shot_key === s.key && ['new', 'fixing', 'rejected'].includes(n.status)).length;
                return (
                  <button key={s.id} class={`rv-clip st-${s.status} ${s.locked ? 'locked' : ''} ${cur?.id === s.id ? 'now' : ''}`} style={{ left: `${s.start_s * pps}px`, width: `${w}px` }}
                    onClick={tap(() => onPickShot(s))} aria-label={`${s.key}${s.locked ? ', locked' : ''}${s.status === 'approved' ? ', approved' : ''}`}>
                    {img && w > 26 && <img src={img} alt="" loading="lazy" />}
                    <span class="rv-clip-key">{s.locked && <Icon name="lock" size={11} />}{w > 30 ? s.key : ''}</span>
                    {open > 0 && <span class="rv-clip-n">{open}</span>}
                  </button>
                );
              })}
            </div>
            <div class="rv-track-marks">
              {notes.filter((n) => n.t != null).map((n) => <i key={n.id} class={`rv-mark ${n.status}`} style={{ left: `${n.t * pps}px` }} />)}
            </div>
            {mode === 'captions' && (
              <div class="rv-track-words">
                {words.map((w, i) => (
                  <button key={i} class={`${i === selWord ? 'sel' : ''} ${t >= w.s && t < w.e ? 'now' : ''}`} style={{ left: `${w.s * pps}px`, width: `${Math.max(4, (w.e - w.s) * pps - 2)}px` }}
                    onClick={tap(() => onPickWord(i))}>{w.w}</button>
                ))}
              </div>
            )}
            {mode === 'storyboard' && (
              <div class="rv-track-panels">
                {panels.filter((p) => p.start_s != null).map((p) => (
                  <button key={p.id} style={{ left: `${p.start_s * pps}px`, width: `${Math.max(30, ((p.end_s ?? p.start_s + 1) - p.start_s) * pps - 2)}px` }} onClick={tap(() => onPickPanel(p))} aria-label="Storyboard panel">
                    {(p.image_url || p.sketch_url) && <img src={p.image_url || p.sketch_url} alt="" loading="lazy" />}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
      <b class="rv-playhead" aria-hidden="true" />
    </div>
  );
}

// ------------------------------------------------------------------ Visuals: one shot at a time, board next to the cut
function ShotPanel({ s, idx, total, version, panel, notes, renderNote, onPrev, onNext, onPlay, onPanel, onStatus, onLock }) {
  const frame = s.still_url || (version ? `/api/review/thumb?v=${version.id}&t=${((s.start_s + s.end_s) / 2).toFixed(2)}` : null);
  const board = panel?.image_url || panel?.sketch_url || null;
  const open = notes.filter((n) => ['new', 'fixing', 'rejected'].includes(n.status)).length;
  return (
    <div class="col rv-shotpanel">
      <div class="rv-shot-nav">
        <button class="rv-ic" onClick={onPrev} disabled={idx <= 0} aria-label="Previous shot"><Icon name="chevL" size={22} /></button>
        <div class="col rv-shot-title">
          <b>{s.key}{s.name && s.name !== `Shot ${s.key}` ? ` · ${s.name}` : ''}</b>
          <span class="small muted">{tc(s.start_s)}–{tc(s.end_s)} · {(s.end_s - s.start_s).toFixed(1)} s · {idx + 1} of {total}</span>
        </div>
        <button class="rv-ic" onClick={onNext} disabled={idx >= total - 1} aria-label="Next shot"><Icon name="chevR" size={22} /></button>
      </div>
      <div class="rv-pair">
        <button class="rv-pair-tile" onClick={() => onPanel(panel)}>
          <span class="rv-pair-img board">{board ? <img src={board} alt="" loading="lazy" /> : <span class="small muted col" style={{ alignItems: 'center', gap: 6 }}><Icon name="pen" size={22} />Draw a panel</span>}</span>
          <span class="small muted">Storyboard</span>
        </button>
        <button class="rv-pair-tile" onClick={onPlay} disabled={!frame}>
          <span class="rv-pair-img">{frame ? <img src={frame} alt="" loading="lazy" /> : null}<span class="rv-shot-play"><Icon name="play" size={16} /></span></span>
          <span class="small muted">Cut{version ? ` v${version.n}` : ''} · play shot</span>
        </button>
      </div>
      <div class="rv-status" role="group" aria-label="Shot status">
        {[['review', 'To review'], ['changes', 'Changes'], ['approved', 'Approved']].map(([k, l]) => (
          <button key={k} class={`btn st-${k} ${s.status === k ? 'on' : ''}`} onClick={() => onStatus(k)} aria-pressed={s.status === k}>{k === 'approved' && <Icon name="check" size={16} />}{l}</button>
        ))}
      </div>
      <button class={`btn rv-lock ${s.locked ? 'on-lock' : ''}`} onClick={onLock} aria-pressed={s.locked}>
        <Icon name={s.locked ? 'lock' : 'unlock'} size={18} />{s.locked ? 'Locked: Claude won’t touch this shot' : 'Lock this shot'}
      </button>
      {s.vo && <p class="small muted rv-clamp rv-shot-vo"><Icon name="type" size={14} /> {s.vo}</p>}
      <div class="rv-sec-head"><b>Notes on {s.key}</b><span class="tiny muted">{open ? `${open} open` : notes.length ? 'all handled' : ''}</span></div>
      {notes.length ? notes.map(renderNote) : <div class="empty small">No notes on this shot yet. Pause and use Voice note, Draw or Note below.</div>}
    </div>
  );
}

function NoteCard({ n, onSeek, onDecide, onDelete, highlight }) {
  const [why, setWhy] = useState(null);
  const [log, setLog] = useState(false);
  const [del, setDel] = useState(false);
  const ref = useRef(null);
  useEffect(() => { if (highlight) ref.current?.scrollIntoView({ block: 'center' }); }, [highlight]);
  const s = ST[n.status] || ST.new;
  return (
    <div class={`card rv-note ${n.status} ${highlight ? 'hl' : ''}`} ref={ref}>
      <div class="rv-note-head">
        {n.t != null && <button class="rv-tc" onClick={onSeek}>▶ {tc(n.t)}</button>}
        <span class="small muted rv-ellip">{[n.shot_key, n.word && `“${n.word}”`, n.target === 'panel' && 'panel', n.target === 'film' && 'whole film', n.version_n && `v${n.version_n}`].filter(Boolean).join(' · ')}</span>
        <span class={`pill ${s.cls}`}>{s.label}</span>
      </div>
      {n.text && <p class="rv-text">{n.text}</p>}
      {n.voice_url && (
        <div class="rv-voice">
          <audio controls preload="none" src={n.voice_url} />
          <p class={`rv-text small ${n.transcript ? '' : 'muted'}`}>🎙 {n.transcript || (n.transcript_status === 'pending' ? 'Writing out the words on the PC…' : n.transcript_status === 'failed' ? 'Could not write out the words; Claude will listen to the clip.' : '')}</p>
        </div>
      )}
      {(n.drawing_url || n.attachments?.length > 0) && (
        <div class="rv-media-row">
          {n.drawing_url && <button class="rv-thumbbtn" onClick={onSeek} title="Show the drawing on the frame"><img src={n.drawing_url} alt="Drawing" class="ink" /><span class="tiny">drawing</span></button>}
          {n.attachments.map((a, i) => (a.kind === 'link'
            ? <a key={i} class="rv-link small" href={a.url} target="_blank" rel="noopener noreferrer"><Icon name="link" size={14} /> {a.label || a.url.replace(/^https?:\/\/(www\.)?/, '').slice(0, 40)}</a>
            : <a key={i} class="rv-thumbbtn" href={a.url} target="_blank" rel="noopener"><img src={a.url} alt="" /><span class="tiny">{a.kind}</span></a>))}
        </div>
      )}
      {(n.reply || n.reply_media?.length > 0) && (
        <div class="rv-reply">
          <div class="tiny"><b>Claude</b> · {relTime(n.replied_at)}</div>
          {n.reply && <p class="rv-text small">{n.reply}</p>}
          {n.reply_media?.length > 0 && (
            <div class="rv-media-row">
              {n.reply_media.map((m, i) => (
                <figure key={i} class="rv-fig">
                  {/\.(mp4|mov|webm|m4v)(\?|$)/i.test(m.url || m.file || '') ? <video src={m.url} controls playsInline preload="metadata" /> : <a href={m.url} target="_blank" rel="noopener"><img src={m.url} alt="" /></a>}
                  <figcaption class="tiny">{m.label || m.kind}</figcaption>
                </figure>
              ))}
            </div>
          )}
        </div>
      )}
      {n.status === 'fixed' && why === null && (
        <div class="rv-decide">
          <button class="btn rv-no" onClick={() => setWhy('')}>✗ Not yet</button>
          <button class="btn rv-yes" onClick={() => onDecide(n, 'approved')}>✓ Approve</button>
        </div>
      )}
      {why !== null && (
        <div class="col" style={{ gap: 8 }}>
          <textarea class="input" rows={2} placeholder="What is still wrong? (optional)" value={why} onInput={(e) => setWhy(e.currentTarget.value)} />
          <div class="rv-decide">
            <button class="btn" onClick={() => setWhy(null)}>Back</button>
            <button class="btn rv-no" onClick={() => { onDecide(n, 'rejected', why); setWhy(null); }}>Send back to Claude</button>
          </div>
        </div>
      )}
      <div class="rv-note-foot tiny faint">
        <span>{relTime(n.created_at)}</span>
        {n.log?.length > 1 && <button class="linkbtn" onClick={() => setLog(!log)}>{log ? 'Hide' : 'History'} ({n.log.length})</button>}
        {['approved', 'rejected'].includes(n.status) && <button class="linkbtn" onClick={() => onDecide(n, 'new')}>Reopen</button>}
        {!del ? <button class="linkbtn" onClick={() => setDel(true)}>Delete</button>
          : <span>Delete this note? <button class="linkbtn danger" onClick={() => onDelete(n)}>Yes, delete</button> <button class="linkbtn" onClick={() => setDel(false)}>No</button></span>}
      </div>
      {log && (
        <ol class="rv-log tiny">
          {n.log.map((l, i) => <li key={i}><b>{l.by === 'claude' ? 'Claude' : 'You'}</b>{l.status ? ` → ${ST[l.status]?.label || l.status}` : ''}{l.text ? `: ${l.text}` : ''} <span class="faint">{relTime(l.at)}</span></li>)}
        </ol>
      )}
    </div>
  );
}

function Composer({ film, ctx, words, curShot, onClose, onSave }) {
  const { toast } = useApp();
  const [target, setTarget] = useState(ctx.target || 'frame');
  const [text, setText] = useState('');
  const [link, setLink] = useState('');
  const [photos, setPhotos] = useState([]); // { file, url }
  const [voice, setVoice] = useState(null); // { file, url }
  const [saving, setSaving] = useState(false);
  const rec = useRecorder();
  const fileIn = useRef(null);
  const slug = film.slug || film.id;
  const inkPreview = useMemo(() => (ctx.strokes?.length ? ctx.strokes : null), [ctx.strokes]);

  const addPhoto = async (e) => {
    const f = e.currentTarget.files?.[0];
    e.currentTarget.value = '';
    if (!f) return;
    try {
      const ext = (f.name.split('.').pop() || 'jpg').toLowerCase();
      const file = await upload(slug, 'photo', f, /^(jpe?g|png|webp|heic|gif)$/.test(ext) ? ext : 'jpg');
      setPhotos((p) => [...p, { file, url: URL.createObjectURL(f) }]);
    } catch (x) { toast(x.message, 'bad'); }
  };
  const toggleRec = async () => {
    try {
      if (!rec.recording) { await rec.start(); return; }
      const clip = await rec.stop();
      if (!clip) return;
      const file = await upload(slug, 'voice', clip.blob, clip.ext);
      setVoice({ file, url: URL.createObjectURL(clip.blob) });
    } catch (x) { toast(x.message, 'bad'); }
  };
  const save = async () => {
    setSaving(true);
    try {
      let drawing = null;
      if (inkPreview) drawing = await upload(slug, 'drawing', await strokesToBlob(inkPreview), 'png');
      const attachments = [...photos.map((p) => ({ kind: 'photo', file: p.file })), ...(link.trim() ? [{ kind: 'link', url: link.trim() }] : [])];
      await onSave({
        target, t: target === 'film' ? null : ctx.t, version_id: ctx.version_id, shot_key: target === 'film' ? null : ctx.shot_key,
        word: target === 'word' ? ctx.word : null, panel_id: ctx.panel_id || null, text: text.trim() || null, voice: voice?.file || null, drawing, attachments,
      });
    } catch (x) { toast(x.message, 'bad'); setSaving(false); }
  };
  const canSave = text.trim() || voice || inkPreview || photos.length || /^https?:\/\//.test(link.trim());
  return (
    <div class="rv-sheet-bg" onClick={(e) => e.target === e.currentTarget && !rec.recording && onClose()}>
      <div class="rv-sheet" role="dialog" aria-label="New note">
        <div class="rv-sheet-head"><b>New note</b><span class="small muted">{tc(ctx.t)}{ctx.shot_key ? ` · ${ctx.shot_key}` : ''}</span><button class="rv-ic" onClick={onClose} aria-label="Close"><Icon name="x" /></button></div>
        <div class="row wrap" style={{ gap: 6 }}>
          {[['frame', 'This frame'], ctx.shot_key && ['shot', `Shot ${ctx.shot_key}`], ctx.word && ['word', `“${ctx.word}”`], ctx.panel_id && ['panel', 'This panel'], ['film', 'Whole film']].filter(Boolean).map(([k, l]) => (
            <button key={k} class={`chip-filter ${target === k ? 'on' : ''}`} onClick={() => setTarget(k)}>{l}</button>
          ))}
        </div>
        <textarea class="input rv-textarea" rows={4} placeholder="What should change? Type, or tap 🎙 and say it." value={text} onInput={(e) => setText(e.currentTarget.value)} />
        <div class="rv-attach">
          <button class={`btn ${rec.recording ? 'primary' : ''}`} onClick={toggleRec}>{rec.recording ? <><span class="rv-dot" /> Stop {rec.secs}s</> : voice ? '🎙 Re-record' : '🎙 Voice'}</button>
          <button class="btn" onClick={() => fileIn.current?.click()}>📷 Photo</button>
          <input ref={fileIn} type="file" accept="image/*" hidden onChange={addPhoto} />
        </div>
        {voice && <audio controls src={voice.url} style={{ width: '100%' }} />}
        {(inkPreview || photos.length > 0) && (
          <div class="rv-media-row">
            {inkPreview && <div class="rv-thumbbtn"><div class="rv-ink-mini"><Ink strokes={inkPreview} setStrokes={() => {}} live={false} /></div><span class="tiny">drawing</span></div>}
            {photos.map((p, i) => <div key={i} class="rv-thumbbtn"><img src={p.url} alt="" /><span class="tiny">photo</span></div>)}
          </div>
        )}
        <input class="input" type="url" inputMode="url" placeholder="Reference link (optional)" value={link} onInput={(e) => setLink(e.currentTarget.value)} />
        <button class="btn primary rv-save" disabled={!canSave || saving || rec.recording} onClick={save}>{saving ? <Spinner /> : 'Send to Claude'}</button>
      </div>
    </div>
  );
}

function PanelSheet({ film, panel, t, curShot, words, onClose, onChanged, saveNote, notes, onDecide }) {
  const { toast } = useApp();
  const slug = film.slug || film.id;
  const [vo, setVo] = useState(panel?.vo || '');
  const [start, setStart] = useState(panel?.start_s ?? (panel ? '' : +t.toFixed(1)));
  const [end, setEnd] = useState(panel?.end_s ?? '');
  const [shotKey, setShotKey] = useState(panel?.shot_key || (panel ? '' : curShot?.key || ''));
  const [img, setImg] = useState(panel?.image_url || null);
  const [imgFile, setImgFile] = useState(undefined);
  const [sketch, setSketch] = useState(null); // strokes while sketching
  const [doneSketch, setDoneSketch] = useState(null); // the finished finger sketch, uploaded on save
  const [sketchUrl, setSketchUrl] = useState(panel?.sketch_url || null);
  const [saving, setSaving] = useState(false);
  const [del, setDel] = useState(false);
  const rec = useRecorder();
  const fileIn = useRef(null);
  const panelNotes = panel ? notes.filter((n) => n.panel_id === panel.id) : [];

  const pick = async (e) => {
    const f = e.currentTarget.files?.[0];
    e.currentTarget.value = '';
    if (!f) return;
    try {
      const ext = (f.name.split('.').pop() || 'jpg').toLowerCase();
      setImg(URL.createObjectURL(f)); setSketchUrl(null); setDoneSketch(null);
      setImgFile(await upload(slug, 'photo', f, /^(jpe?g|png|webp|heic|gif)$/.test(ext) ? ext : 'jpg'));
    } catch (x) { toast(x.message, 'bad'); }
  };
  const save = async () => {
    setSaving(true);
    try {
      let sketchFile;
      if (doneSketch?.length) sketchFile = await upload(slug, 'sketch', await strokesToBlob(doneSketch, '#ffffff'), 'png');
      const b = { film: slug, vo, start_s: start === '' ? null : +start, end_s: end === '' ? null : +end, shot_key: shotKey || null,
        ...(imgFile !== undefined ? { image: imgFile } : {}), ...(sketchFile ? { sketch: sketchFile } : {}) };
      if (panel) await api(`review/panels/${panel.id}`, { method: 'PATCH', body: b });
      else await api(`review/films/${encodeURIComponent(slug)}/panels`, { method: 'POST', body: b });
      await onChanged();
      toast('Panel saved');
      onClose();
    } catch (x) { toast(x.message, 'bad'); setSaving(false); }
  };
  const voiceNote = async () => {
    try {
      if (!rec.recording) { await rec.start(); return; }
      const clip = await rec.stop();
      if (!clip) return;
      const file = await upload(slug, 'voice', clip.blob, clip.ext);
      await saveNote({ target: 'panel', panel_id: panel.id, t: panel.start_s ?? null, shot_key: panel.shot_key || null, voice: file });
      toast('Voice note on this panel saved');
    } catch (x) { toast(x.message, 'bad'); }
  };
  const remove = async () => { try { await api(`review/panels/${panel.id}`, { method: 'DELETE' }); await onChanged(); onClose(); } catch (x) { toast(x.message, 'bad'); } };

  return (
    <div class="rv-sheet-bg" onClick={(e) => e.target === e.currentTarget && !rec.recording && !sketch && onClose()}>
      <div class="rv-sheet tall" role="dialog" aria-label="Storyboard panel">
        <div class="rv-sheet-head"><b>{panel ? 'Panel' : 'New panel'}</b><button class="rv-ic" onClick={onClose} aria-label="Close"><Icon name="x" /></button></div>
        {sketch ? (
          <>
            <div class="rv-sketchpad"><Ink strokes={sketch} setStrokes={setSketch} color="#111" width={7} bg="#ffffff" /></div>
            <div class="rv-attach">
              <button class="btn" onClick={() => setSketch(sketch.slice(0, -1))} disabled={!sketch.length}>Undo</button>
              <button class="btn" onClick={() => setSketch(null)}>Cancel</button>
              <button class="btn primary" disabled={!sketch.length} onClick={async () => { const done = sketch; setSketchUrl(URL.createObjectURL(await strokesToBlob(done, '#ffffff'))); setDoneSketch(done); setImg(null); setImgFile(null); setSketch(null); }}>Done</button>
            </div>
          </>
        ) : (
          <>
            <div class="rv-panel-big">
              {img ? <img src={img} alt="" /> : sketchUrl ? <img src={sketchUrl} alt="" /> : <span class="small muted">Photo of a paper sketch, or draw one with your finger</span>}
            </div>
            <div class="rv-attach">
              <button class="btn" onClick={() => fileIn.current?.click()}>📷 Photo of sketch</button>
              <input ref={fileIn} type="file" accept="image/*" capture="environment" hidden onChange={pick} />
              <button class="btn" onClick={() => setSketch([])}>✍️ Finger sketch</button>
            </div>
            <label class="small">Voice-over line<textarea class="input" rows={2} value={vo} onInput={(e) => setVo(e.currentTarget.value)} placeholder="What the voice says here" /></label>
            <div class="row" style={{ gap: 8 }}>
              <label class="small" style={{ flex: 1 }}>Start (s)<input class="input" inputMode="decimal" value={start} onInput={(e) => setStart(e.currentTarget.value)} /></label>
              <label class="small" style={{ flex: 1 }}>End (s)<input class="input" inputMode="decimal" value={end} onInput={(e) => setEnd(e.currentTarget.value)} /></label>
              <label class="small" style={{ flex: 1 }}>Shot<select class="input" value={shotKey} onChange={(e) => setShotKey(e.currentTarget.value)}><option value="">–</option>{film.shots.map((s) => <option key={s.key} value={s.key}>{s.key}</option>)}</select></label>
            </div>
            <button class="btn primary rv-save" onClick={save} disabled={saving}>{saving ? <Spinner /> : panel ? 'Save panel' : 'Add panel'}</button>
            {panel && (
              <>
                <button class={`btn rv-save ${rec.recording ? 'primary' : ''}`} onClick={voiceNote}>{rec.recording ? <><span class="rv-dot" /> {rec.secs}s · Save voice note</> : '🎙 Voice note on this panel'}</button>
                {panelNotes.map((n) => <NoteCard key={n.id} n={n} onSeek={() => {}} onDecide={onDecide} onDelete={async () => { await api(`review/notes/${n.id}`, { method: 'DELETE' }); onChanged(); }} />)}
                {!del ? <button class="linkbtn danger" onClick={() => setDel(true)}>Delete panel</button>
                  : <div class="small">Delete this panel? Its notes stay. <button class="linkbtn danger" onClick={remove}>Yes, delete</button> <button class="linkbtn" onClick={() => setDel(false)}>No</button></div>}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
