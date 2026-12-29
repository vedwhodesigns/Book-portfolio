// What a reel does to the senses, second by second (owner, 29 Dec 2026: "words per minute, how many cuts, colours and change of
// colours, how colourful, how bright… that is what the things are stimulating"). Nothing here is guessed: ffmpeg reads the video
// 8 times a second as tiny pictures, the sound in half seconds, and the script and caption are counted. predictor.js turns these
// signals into numbers; the page plays them back on the brain.
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { ffmpegBin } from './endcard.js';

const W = 54, H = 96, FPS = 8, PX = W * H, SIZE = PX * 3;
const MAX_S = 180; // Instagram's longest reel
const mean = (a) => (a.length ? a.reduce((t, x) => t + x, 0) / a.length : 0);
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : 0; };
const spread = (a) => { const m = mean(a); return Math.sqrt(mean(a.map((x) => (x - m) ** 2))); };
const round = (x, d = 2) => Math.round(x * 10 ** d) / 10 ** d;

/** Light, colour and detail of one small RGB picture. */
export function look(px, w = W, h = H) {
  const n = w * h, bins = new Float64Array(64);
  let L = 0, L2 = 0, sat = 0, warm = 0, rg = 0, rg2 = 0, yb = 0, yb2 = 0, edge = 0;
  for (let i = 0; i < n; i++) {
    const r = px[i * 3], g = px[i * 3 + 1], b = px[i * 3 + 2];
    const l = 0.299 * r + 0.587 * g + 0.114 * b, a = r - g, y = 0.5 * (r + g) - b;
    L += l; L2 += l * l; sat += Math.max(r, g, b) - Math.min(r, g, b); warm += r - b;
    rg += a; rg2 += a * a; yb += y; yb2 += y * y;
    if (i % w) edge += Math.abs(l - (0.299 * px[i * 3 - 3] + 0.587 * px[i * 3 - 2] + 0.114 * px[i * 3 - 1]));
    bins[(r >> 6) * 16 + (g >> 6) * 4 + (b >> 6)] += 1 / n;
  }
  const sd = (s, s2) => Math.sqrt(Math.max(0, s2 / n - (s / n) ** 2));
  return { light: L / n, contrast: sd(L, L2), sat: sat / n, warm: warm / n, detail: edge / (n - h), bins, colour: Math.hypot(sd(rg, rg2), sd(yb, yb2)) + 0.3 * Math.hypot(rg / n, yb / n) };
}
/** How much of the picture took on another colour: 0 = none, 1 = all of it. */
export const colourChange = (a, b) => { let t = 0; for (let i = 0; i < 64; i++) t += Math.abs(a.bins[i] - b.bins[i]); return t / 2; };

function pipe(bin, args, onData, ms = 120000) {
  return new Promise((res, rej) => {
    const p = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let err = '';
    const t = setTimeout(() => p.kill('SIGKILL'), ms);
    p.stdout.on('data', onData);
    p.stderr.on('data', (d) => { err = (err + d).slice(-400); });
    p.on('error', (e) => { clearTimeout(t); rej(e); });
    p.on('close', (c) => { clearTimeout(t); if (c === 0) res(); else rej(new Error(err.trim().split('\n').pop() || `ffmpeg stopped (${c})`)); });
  });
}

/** Every small picture of the video, read as it streams: only its numbers are kept, never the pictures. */
async function readPictures(input) {
  const frames = [], diff = [];
  let left = Buffer.alloc(0), prev = null;
  await pipe(await ffmpegBin(), ['-v', 'error', '-threads', '2', '-t', String(MAX_S), '-i', input, '-an', '-vf', `fps=${FPS},scale=${W}:${H}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], (d) => {
    left = left.length ? Buffer.concat([left, d]) : d;
    let at = 0;
    for (; left.length - at >= SIZE; at += SIZE) {
      const px = left.subarray(at, at + SIZE);
      frames.push(look(px));
      if (prev) { let s = 0; for (let i = 0; i < SIZE; i++) s += Math.abs(px[i] - prev[i]); diff.push(s / SIZE); }
      prev = Buffer.from(px);
    }
    left = Buffer.from(left.subarray(at));
  });
  return { frames, diff };
}
/** Loudness in dB, twice a second. A video without sound gives an empty list. */
async function readSound(input) {
  const parts = [];
  try { await pipe(await ffmpegBin(), ['-v', 'error', '-t', String(MAX_S), '-i', input, '-vn', '-ac', '1', '-ar', '8000', '-f', 'f32le', '-'], (d) => parts.push(d)); } catch { return []; }
  const b = Buffer.concat(parts), n = Math.floor(b.length / 4), out = [];
  for (let i = 0; i + 4000 <= n; i += 4000) { let s = 0; for (let k = i; k < i + 4000; k++) { const v = b.readFloatLE(k * 4); s += v * v; } out.push(20 * Math.log10(Math.sqrt(s / 4000) + 1e-6)); }
  return out;
}

/** The longest run (in seconds) in which the sound stays 14 dB under its usual level. */
function longestPause(loud) {
  const floor = median(loud) - 14; let run = 0, best = 0;
  for (const x of loud) { run = x < floor ? run + 0.5 : 0; best = Math.max(best, run); }
  return best;
}

/** Measure a finished video: `signals` for the prediction, `seconds` for the brain. */
export async function measureVideo(input) {
  const [{ frames, diff }, loud] = await Promise.all([readPictures(input), readSound(input)]);
  if (frames.length < FPS * 3) throw new Error('The video is shorter than 3 seconds.');
  return { ...summary(frames, diff, loud), kind: 'video' };
}

export function summary(frames, diff, loud) {
  const dur = frames.length / FPS;
  const cuts = [];
  diff.forEach((d, i) => { if (d > 28 && d > 3 * median(diff.slice(Math.max(0, i - 8), i + 9)) + 4) { const t = (i + 1) / FPS; if (!cuts.length || t - cuts.at(-1) > 0.3) cuts.push(t); } });
  const open = Array.from({ length: 9 }, (_, i) => frames[Math.min(frames.length - 1, Math.round((i * FPS) / 3))]); // first 3 s, 3 a second
  const each = Array.from({ length: Math.floor(dur) }, (_, i) => frames[i * FPS]); // one a second
  const steps = (list) => list.slice(1).map((f, i) => colourChange(list[i], f));
  const jumps = (list) => list.slice(1).map((f, i) => Math.abs(f.light - list[i].light));
  const a = steps(open), v = steps(each);
  const fresh = [0, ...v.map((x, i) => (x > 0.35 ? i + 1 : 0)).filter(Boolean), each.length], still = fresh.slice(1).map((x, i) => x - fresh[i]);
  const of = (list, k) => mean(list.map((f) => f[k]));
  const signals = {
    dur, cuts10: (10 * cuts.length) / dur, cuts3: cuts.filter((c) => c <= 3).length, move3: mean(diff.slice(0, 24)), move: median(diff),
    turns10: (10 * v.filter((x) => x > 0.35).length) / dur, open_change: a.reduce((t, x) => t + x, 0), open_jump: Math.max(...a), open_flash: jumps(open).reduce((t, x) => t + x, 0),
    change: mean(v), flash: mean(jumps(each)), still_max: Math.max(...still), still_mean: mean(still), colour_range: spread(each.map((f) => f.colour)),
    ...Object.fromEntries(['light', 'contrast', 'sat', 'warm', 'detail', 'colour'].flatMap((k) => [[`open_${k}`, of(open, k)], [k, of(each, k)]])),
    ...(loud.length && { loud3: mean(loud.slice(0, 6)), loud: mean(loud), pause: longestPause(loud) }),
  };
  const top = (list) => Math.max(1e-6, ...list);
  const quiet = median(loud);
  const seconds = Array.from({ length: Math.ceil(dur) }, (_, s) => {
    const d = diff.slice(s * FPS, (s + 1) * FPS), f = frames.slice(s * FPS, (s + 1) * FPS);
    const turn = f.length > 1 ? Math.max(...steps(f), s && frames[s * FPS - 1] ? colourChange(frames[s * FPS - 1], f[0]) : 0) : 0;
    const l = loud.slice(s * 2, s * 2 + 2);
    return { move: round(mean(d) / top([20, mean(d)])), colour: round(Math.min(1, of(f, 'colour') / 90)), light: round(of(f, 'light') / 255), turn: round(Math.min(1, turn * 1.4)), sound: l.length ? round(Math.min(1, Math.max(0, (mean(l) - quiet + 20) / 30))) : 0, cut: cuts.some((c) => c >= s && c < s + 1) };
  });
  return { signals: Object.fromEntries(Object.entries(signals).map(([k, x]) => [k, round(x, 3)])), seconds, cuts: cuts.map((c) => round(c)), stills: deadStretches(v, each.length) };
}
/** Stretches in which the picture hardly takes on new colours, longest first: the places to add a change. */
export function deadStretches(v, total, min = 6) {
  const out = []; let from = 0;
  for (let i = 0; i <= v.length; i++) if (i === v.length || v[i] > 0.35) { const to = i === v.length ? total : i + 1; if (to - from >= min) out.push({ from, to }); from = i + 1; }
  return out.sort((a, b) => b.to - b.from - (a.to - a.from)).slice(0, 5);
}

/** A voiceover on its own, before there is a picture. `loud`: dB twice a second, worked out on the phone (the file is not uploaded). */
export function readVoice(list) {
  const loud = (Array.isArray(list) ? list : []).slice(0, MAX_S * 2).map((x) => Math.max(-120, Math.min(0, Number(x) || 0)));
  if (loud.length < 6) throw new Error('No sound could be read from that voiceover.');
  const quiet = median(loud);
  const seconds = Array.from({ length: Math.ceil(loud.length / 2) }, (_, s) => { const l = loud.slice(s * 2, s * 2 + 2); return { move: 0, colour: 0, light: 0, turn: 0, cut: false, sound: round(Math.min(1, Math.max(0, (mean(l) - quiet + 20) / 30))) }; });
  return { kind: 'voice', signals: { dur: loud.length / 2, loud3: round(mean(loud.slice(0, 6))), loud: round(mean(loud)), pause: longestPause(loud) }, seconds, cuts: [], stills: [] };
}

/** The thumbnail (a jpg): the same light and colour numbers. */
export async function measureCover(jpg) {
  const parts = [], dir = await fs.mkdtemp(path.join(os.tmpdir(), 'cover-'));
  try {
    await fs.writeFile(path.join(dir, 'c.jpg'), jpg);
    await pipe(await ffmpegBin(), ['-v', 'error', '-i', path.join(dir, 'c.jpg'), '-frames:v', '1', '-vf', `scale=${W}:${H}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], (d) => parts.push(d), 30000);
  } finally { await fs.rm(dir, { recursive: true, force: true }).catch(() => {}); }
  const px = Buffer.concat(parts);
  if (px.length < SIZE) throw new Error('The thumbnail could not be read.');
  const s = look(px);
  return Object.fromEntries(['light', 'contrast', 'sat', 'warm', 'detail', 'colour'].map((k) => [`cover_${k}`, round(s[k], 3)]));
}

const wordsOf = (t) => String(t || '').split(/\s+/).filter((x) => /[\p{L}\p{N}]/u.test(x));
const ASKS = /\?|क्या|क्यों|क्यूं|कैसे|कौन|कितन|\b(kya|kyun|kyu|kyon|kaise|kaun|kitn[aei]|kahan|kab|why|how|what|which|who)\b/iu;
/** The spoken words. `dur` in seconds gives the pace; without it the length is worked out at `pace` words a minute. */
export function readScript(script, dur = null, pace = 165) {
  const w = wordsOf(script);
  if (w.length < 5) return {};
  const lines = String(script).split(/(?<=[.!?।…])\s+|\n+/).filter((x) => wordsOf(x).length);
  const opening = w.slice(0, 14).join(' ');
  return {
    words: w.length, ...(dur > 0 ? { wpm: round((60 * w.length) / dur) } : { dur: round((60 * w.length) / pace) }), first_line: wordsOf(lines[0]).length, line: round(w.length / lines.length),
    numbers: w.filter((x) => /\d/.test(x)).length, number_open: +/\d/.test(opening), asks_open: +ASKS.test(opening), asks: lines.filter((x) => /\?/.test(x)).length,
  };
}
export function readCaption(caption) {
  const c = String(caption || '').trim();
  if (!c) return {};
  const lines = c.split('\n').filter((x) => x.trim());
  return {
    cap_chars: c.length, cap_first: lines[0].length, cap_asks: +/\?/.test(lines[0]), cap_tags: (c.match(/#[^\s#]+/g) || []).length, cap_emoji: +/\p{Extended_Pictographic}/u.test(c),
    cap_comment: +/comment|batao|bolo|likho|👇/i.test(c), cap_share: +/\bbhejo|send this|share|tag /i.test(c),
  };
}
