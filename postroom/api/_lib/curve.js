// The watch curve, predicted before posting (owner, 30 Dec 2026: "you write how curves work, what is the CTA, what is the
// information, and then you predict a curve and then match it with my real data").
// How it is drawn: the predicted skip rate gives the first 3 seconds. After that some people leave every second, fewer and fewer,
// and certain lines make them leave faster: a filler line, a request to comment, the follow line. How much faster is an overall
// pattern kept with the model in the private database; no curve of any single reel is stored in it or in this file.
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const ok = (x) => typeof x === 'number' && Number.isFinite(x);
const round = (x, d = 1) => Math.round(x * 10 ** d) / 10 ** d;

export const KINDS = {
  filler: /चलिए|चलिये|समझते|समझाते|chaliye|chaliey|samajhte|samjhte/i,
  ask: /comment|कमेंट|कॉमेंट|कमेन्ट|बताओ|बताइ|batao|bataiye|bataye/i,
  follow: /follow|फॉलो|फालो|फौलो|फ़ॉलो/i,
};
/** Seconds before and after the word itself in which it is felt. */
const FELT = { filler: [0.5, 2], ask: [1, 3] };
const END_S = 3; // without a follow line, the last seconds are the end

/** Words with the second each starts: from the voice when it was written down, else the script spread evenly over the reel. */
export function timedWords({ words = null, script = '', dur }) {
  if (words?.length >= 5) return words.filter((w) => ok(w?.[0]) && w[1]).map(([s, w]) => [s, String(w)]);
  const w = String(script || '').split(/\s+/).filter((x) => /[\p{L}\p{N}]/u.test(x));
  return dur > 0 ? w.map((x, i) => [round((i * dur) / w.length, 2), x]) : [];
}
/** The lines the curve reacts to, each with its second and its words. Null without a script or a length. */
export function talkOf({ words = null, script = '', dur }) {
  const w = timedWords({ words, script, dur });
  if (w.length < 5 || !(dur > 5)) return null;
  const line = (i, n = 9) => w.slice(i, i + n).map((x) => x[1]).join(' ').slice(0, 90);
  const moments = [];
  let start = 0; // where the spoken line began: after a full stop, a question mark or a pause
  w.forEach(([s, x], i) => {
    if (i && (/[.!?।…]$/.test(w[i - 1][1]) || s - w[i - 1][0] > 1.1)) start = i;
    const kind = Object.keys(KINDS).find((k) => KINDS[k].test(x));
    if (!kind || (kind === 'follow' && s < dur * 0.6)) return;
    const had = moments.find((m) => m.kind === kind && (kind === 'follow' || s - m.last < 4));
    if (had) { had.last = s; return; }
    moments.push({ kind, s, last: s, line: line(kind === 'filler' ? i : Math.max(start, i - 4)) });
  });
  const follow = moments.find((m) => m.kind === 'follow');
  if (follow) for (let i = w.findIndex((x) => x[0] === follow.s); i > 0 && w[i][0] - w[i - 1][0] < 0.9 && follow.last - w[i - 1][0] < 1.5; i--) follow.s = w[i - 1][0];
  const two = w.findIndex((x) => x[0] >= 3);
  return { dur: round(dur), timed: words?.length >= 5, moments: moments.slice(0, 12).map((m) => ({ ...m, s: round(m.s), last: round(m.last) })), second: two > 0 ? line(two, 14) : '' };
}

/** How strongly each kind of line is felt in second t: 0 or 1. */
function felt(talk, t) {
  const n = Math.floor(talk.dur), on = { filler: 0, ask: 0, follow: 0 };
  for (const m of talk.moments) {
    if (m.kind === 'follow') { if (t >= m.s - 0.3) on.follow = 1; }
    else if (t >= m.s - FELT[m.kind][0] && t < m.last + FELT[m.kind][1]) on[m.kind] = 1;
  }
  if (!talk.moments.some((m) => m.kind === 'follow') && t >= n - END_S) on.follow = 1;
  return on;
}
/** Of the people watching in second t, the share gone a second later. */
export function leaving(c, talk, t) {
  const on = felt(talk, t);
  return clamp(Math.exp(c.base + c.slow * Math.log(Math.max(t - 1, 1)) + c.start * Math.exp(-(t - 3) / 8) + Object.keys(on).reduce((a, k) => a + on[k] * (c[k] || 0), 0)), 0, 0.6);
}

/** What to do about each fall, in plain words. */
const FIX = {
  second: () => 'Many decide here whether to stay. Give the first new fact now, with no intro line.',
  filler: () => 'Cut this line and go straight to the next fact.',
  ask: (late) => (late ? 'Good place for it. Keep it to one short line.' : 'Move it to the end or into the caption.'),
  follow: () => 'Keep it under 3 seconds, or say it over the last picture.',
};
/** The whole curve: people still watching at each second out of 100 who saw the reel, and where they leave. */
export function curveOf(c, talk, skip) {
  if (!c || !talk || !ok(skip)) return null;
  const n = Math.floor(talk.dur), y = [100];
  for (let t = 1; t <= 3; t++) y[t] = 100 - clamp(skip, 0, 95) * (t / 3) ** 0.9;
  for (let t = 3; t < n; t++) y[t + 1] = y[t] * (1 - leaving(c, talk, t));
  const lost = (a, b) => round(y[clamp(a, 0, n)] - y[clamp(b, 0, n)]);
  const spans = talk.moments.map((m) => {
    const from = Math.max(3, Math.floor(m.kind === 'follow' ? m.s : m.s - FELT[m.kind][0]));
    return { kind: m.kind, from, to: m.kind === 'follow' ? n : Math.min(n, Math.ceil(m.last + FELT[m.kind][1])), line: m.line };
  }).sort((a, b) => a.from - b.from);
  spans.forEach((x, i) => { if (spans[i + 1]) x.to = Math.min(x.to, spans[i + 1].from); }); // nobody leaves twice
  const early = spans.some((x) => x.from < 8) ? [] : [{ kind: 'second', from: 3, to: Math.min(8, n), line: talk.second }];
  const falls = [...early, ...spans].filter((x) => x.to > x.from).map((x) => ({ ...x, lost: lost(x.from, x.to), fix: FIX[x.kind](x.from > n * 0.75) }));
  return { points: y.map((v, t) => [t, round(v)]), falls, timed: talk.timed };
}

/** The second (from 8 on) in which the biggest share of those still watching leaves. */
const worst = (p) => { let at = null, most = 0; for (let i = 0; i + 1 < p.length; i++) if (p[i][0] >= 8 && p[i][1] > 0) { const d = 1 - p[i + 1][1] / p[i][1]; if (d > most) { most = d; at = p[i][0]; } } return at; };
/** Prediction next to the real curve. Facebook only counts people who stayed past 3 seconds, so both start at 100 there. */
export function matchCurve(said, real) {
  const from3 = (p) => { const b = p?.find(([x]) => x === 3)?.[1]; return b > 0 ? p.filter(([x]) => x >= 3).map(([x, v]) => [x, round((100 * v) / b)]) : null; };
  const a = from3(said), b = from3(real);
  if (!a || !b) return null;
  const m = new Map(b), both = a.filter(([x]) => m.has(x));
  if (both.length < 10) return null;
  const at = (p, s) => p.find(([x]) => x === s)?.[1] ?? null;
  return { said: a, real: b, off: round(both.reduce((t, [x, v]) => t + Math.abs(v - m.get(x)), 0) / both.length), at8: [at(a, 8), at(b, 8)], worst: [worst(a), worst(b)] };
}

/** The patterns as they may be saved: how fast people leave, how much each kind of line adds, and what was learned, in words. */
export function checkCurve(c) {
  const bad = (t) => { throw new Error(t); };
  if (!c || typeof c !== 'object') bad('The curve needs its patterns.');
  for (const k of ['base', 'slow', 'start', 'filler', 'ask', 'follow']) if (!ok(c[k]) || Math.abs(c[k]) > 12) bad(`The curve needs a number for ${k}.`);
  const { base, slow, start, filler, ask, follow } = c;
  return { base, slow, start, filler, ask, follow, tested: ok(c.tested?.off) ? { off: c.tested.off, reels: Number(c.tested.reels) || 0, found: Number(c.tested.found) || 0 } : null, notes: (Array.isArray(c.notes) ? c.notes : []).slice(0, 12).map((x) => String(x).slice(0, 300)) };
}
