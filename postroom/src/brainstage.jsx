// The brain on the Algorithm brain page: it plays along with the reel and lights up with what the video does at that second.
import { useEffect, useMemo, useRef, useState } from 'react';
import { fmtDur } from './api.js';
import { Btn, Icon } from './ui.jsx';
import { brainOn, PLACES } from './brain3d.js';

const css = (c) => `rgb(${c.map((x) => Math.round(x * 255)).join(' ')})`;
const mean = (a) => a.reduce((t, x) => t + x, 0) / Math.max(1, a.length);
/** How awake the whole brain is at each second. */
const overall = (seconds) => seconds.map((r) => mean([...r].sort((a, b) => b - a).slice(0, 4)));

export default function BrainStage({ brain, src }) {
  const canvas = useRef(null), video = useRef(null), scene = useRef(null), clock = useRef(null);
  const [flat, setFlat] = useState(false);
  const [at, setAt] = useState(0);
  const [on, setOn] = useState(false);
  const [gone, setGone] = useState(false);
  const rows = brain?.seconds || [], n = rows.length, line = useMemo(() => overall(rows), [rows]);
  const film = src && !gone;
  const now = rows[Math.min(n - 1, Math.floor(at))];
  useEffect(() => {
    const b = brainOn(canvas.current, { still: matchMedia('(prefers-reduced-motion: reduce)').matches });
    scene.current = b; setFlat(!b);
    return () => { b?.stop(); scene.current = null; };
  }, []);
  useEffect(() => { setAt(0); setOn(false); setGone(false); }, [brain, src]);
  // between two seconds the light glides, so it moves with the video and not in steps
  useEffect(() => {
    if (!n) { scene.current?.set(null); return; }
    const i = Math.min(n - 1, Math.floor(at)), k = at - Math.floor(at), a = rows[i], b = rows[Math.min(n - 1, i + 1)];
    scene.current?.set(Object.fromEntries((brain.places || PLACES.map((p) => p.key)).map((key, j) => [key, (a[j] + (b[j] - a[j]) * k) / 100])), on);
  }, [at, on, rows, n, brain]);
  useEffect(() => {
    if (!on) return undefined;
    let from = performance.now(), start = at, id;
    const step = (t) => {
      const v = film ? video.current : null, s = v ? v.currentTime : start + (t - from) / 1000;
      if (v ? v.ended : s >= n) { setOn(false); setAt(0); return; }
      setAt(Math.min(s, n - 0.01)); id = requestAnimationFrame(step);
    };
    clock.current = (s) => { from = performance.now(); start = s; };
    id = requestAnimationFrame(step);
    return () => { cancelAnimationFrame(id); clock.current = null; };
  }, [on, film, n]);
  const seek = (s) => { const x = Math.max(0, Math.min(n - 0.05, s)); setAt(x); clock.current?.(x); if (video.current) video.current.currentTime = x; };
  const play = () => { const v = video.current; if (on) { v?.pause(); setOn(false); return; } if (film && v) v.play().then(() => setOn(true)).catch(() => setGone(true)); else setOn(true); };
  const X = (s) => (s / Math.max(1, n)) * 1000, Y = (v) => 78 - v * 0.7;
  const path = line.map((v, i) => `${i ? 'L' : 'M'}${X(i + 0.5).toFixed(1)} ${Y(v).toFixed(1)}`).join('');
  const point = (e) => { const r = e.currentTarget.getBoundingClientRect(); seek(((e.clientX - r.left) / r.width) * n); };
  const beat = brain?.beats?.filter((b) => b.s <= at + 0.3).at(-1);
  return (
    <div className="bs">
      <div className={`bs-top${film ? '' : ' alone'}`}>
        <div className="bs-brain">
          <canvas ref={canvas} aria-label="A 3D brain. Its parts light up with what the video does." role="img" hidden={flat} />
          {flat && <p className="small muted" style={{ padding: 16 }}>This browser cannot draw the 3D brain. The bars show the same numbers.</p>}
        </div>
        {film && <video ref={video} src={src} playsInline preload="metadata" onError={() => setGone(true)} onClick={play} />}
      </div>
      {n > 0 ? (
        <>
          <div className="bs-line">
            <Btn iconOnly aria-label={on ? 'Pause' : 'Play'} onClick={play}><Icon name={on ? 'pause' : 'play'} size={16} /></Btn>
            <svg viewBox="0 0 1000 96" preserveAspectRatio="none" onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); point(e); }} onPointerMove={(e) => { if (e.buttons) point(e); }} role="slider" aria-label="Second of the reel" aria-valuemin={0} aria-valuemax={n} aria-valuenow={Math.floor(at)} tabIndex={0} onKeyDown={(e) => { const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (d) { e.preventDefault(); seek(at + d); } }}>
              {(brain.stills || []).map((s) => <rect key={s.from} className="still" x={X(s.from)} width={X(s.to - s.from)} y="0" height="96" />)}
              <path className="area" d={`${path}L${X(n - 0.5)} 80L${X(0.5)} 80Z`} /><path className="curve" d={path} />
              {(brain.cuts || []).map((c) => <line key={c} className="cut" x1={X(c)} x2={X(c)} y1="84" y2="94" />)}
              <line className="now" x1={X(at)} x2={X(at)} y1="0" y2="96" />
            </svg>
            <span className="tiny faint bs-t">{fmtDur(Math.floor(at))} / {fmtDur(n)}</span>
          </div>
          {beat && <p className="small" style={{ margin: 0 }}><span className="faint">Now: </span>{beat.what}</p>}
          <div className="bs-bars">
            {PLACES.map((p, j) => (
              <div key={p.key} title={p.what}><span className="bs-dot" style={{ background: css(p.color) }} /><span className="small">{p.label}</span><i><b style={{ width: `${now?.[j] || 0}%`, background: css(p.color) }} /></i></div>
            ))}
          </div>
          <p className="tiny faint" style={{ margin: 0 }}>The line is how much happens each second. {brain.cuts?.length > 0 && 'Small marks are cuts. '}{brain.stills?.length > 0 && 'Shaded parts keep the same colours for 6 seconds or more. '}This is a drawing lit by what was measured in your reel, not a scan of real viewers.</p>
        </>
      ) : <p className="small muted" style={{ margin: 0, textAlign: 'center' }}>Add a reel and this brain shows what each second does to a viewer.</p>}
    </div>
  );
}

/** A voiceover's loudness, twice a second, worked out on this device: the file itself is not uploaded. */
export async function loudnessOf(file) {
  const ctx = new OfflineAudioContext(1, 1, 8000), a = await ctx.decodeAudioData(await file.arrayBuffer()), d = a.getChannelData(0), step = Math.round(a.sampleRate / 2), out = [];
  for (let i = 0; i + step <= d.length && out.length < 360; i += step) { let s = 0; for (let k = i; k < i + step; k++) s += d[k] * d[k]; out.push(Math.round(200 * Math.log10(Math.sqrt(s / step) + 1e-6)) / 10); }
  return out;
}
/** A thumbnail small enough to send along. */
export async function smallPicture(file) {
  const b = await createImageBitmap(file), k = Math.min(1, 540 / b.width), c = document.createElement('canvas');
  c.width = Math.round(b.width * k); c.height = Math.round(b.height * k); c.getContext('2d').drawImage(b, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.88);
}
