// The predictor (owner, 29 Dec 2026: "we upload it there first… it sees everything, it judges everything based on that, and gives
// a score, predicts a skip rate, a hold rate, watch time, almost every other stat").
// How a number is made: our own usual result, moved by what this reel does differently. Each signal (signals.js) counts as "how far
// from our usual reel", times how much that signal has mattered. Those weights start from overall patterns over reels of several
// pages; they live only in the private database, never in this file, and no single reel of another page is ever stored.
// Then every reel of our own that is a day old pulls the weights towards what works on our page: more reels, more our own model.
export const STATS = {
  skip: { label: 'Skip rate', unit: '%', good: -1, weight: 3, max: 95 },
  watched: { label: 'Watched', unit: '%', good: 1, weight: 2.5, max: 150 },
  likes: { label: 'Likes', unit: 'per 100', good: 1, weight: 1, max: 40 },
  comments: { label: 'Comments', unit: 'per 100', good: 1, weight: 1, max: 20 },
  shares: { label: 'Shares', unit: 'per 100', good: 1, weight: 2, max: 40 },
  saves: { label: 'Saves', unit: 'per 100', good: 1, weight: 1, max: 40 },
  reach: { label: 'Reach', unit: '', good: 1, weight: 1.5, max: 1e9 },
};
export const MIN_OWN = 8;
const mean = (a) => (a.length ? a.reduce((t, x) => t + x, 0) / a.length : 0);
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : null; };
const ok = (x) => typeof x === 'number' && Number.isFinite(x);
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/** Solve A·x = b for a small symmetric positive matrix (Cholesky). */
export function solve(A, b) {
  const n = b.length, L = A.map((r) => [...r]);
  for (let i = 0; i < n; i++) for (let j = 0; j <= i; j++) {
    let s = L[i][j]; for (let k = 0; k < j; k++) s -= L[i][k] * L[j][k];
    L[i][j] = i === j ? Math.sqrt(Math.max(s, 1e-9)) : s / L[j][j];
  }
  const y = []; for (let i = 0; i < n; i++) { let s = b[i]; for (let k = 0; k < i; k++) s -= L[i][k] * y[k]; y[i] = s / L[i][i]; }
  const x = Array(n).fill(0); for (let i = n - 1; i >= 0; i--) { let s = y[i]; for (let k = i + 1; k < n; k++) s -= L[k][i] * x[k]; x[i] = s / L[i][i]; }
  return x;
}

/** How far each signal is from our usual reel, in "usual spreads", at most 2.5 either way. A missing signal counts as usual. */
function distances(model, signals, usual) {
  return model.features.map(([k, centre, spread]) => (ok(signals?.[k]) ? clamp((signals[k] - (usual[k] ?? centre)) / (spread || 1), -2.5, 2.5) : 0));
}
/** Our own middle for each signal, once enough reels have been measured here; until then the one saved with the model. */
export function usualOf(model, own) {
  return Object.fromEntries(model.features.map(([k]) => { const v = own.map((r) => r.signals?.[k]).filter(ok); return [k, v.length >= MIN_OWN ? median(v) : null]; }).filter(([, v]) => v != null));
}

/** The starting weights, pulled towards our own finished reels. `trust` is how many reels of our own weigh as much as the start. */
function tune(w0, Z, r, trust) {
  if (!Z.length) return { w: w0, base: 0 };
  // a = (Z Zᵗ + 1 + trust·I)⁻¹ (r − Z w0): one row per reel, so this stays tiny however many signals there are
  const miss = r.map((y, i) => y - Z[i].reduce((t, z, j) => t + z * w0[j], 0));
  const scale = trust * Math.max(1, mean(Z.map((z) => z.reduce((t, x) => t + x * x, 0))));
  const K = Z.map((a, i) => Z.map((b, j) => a.reduce((t, x, k) => t + x * b[k], 0) + scale * 0.2 + (i === j ? scale : 0)));
  const a = solve(K, miss);
  return { w: w0.map((x, j) => x + Z.reduce((t, z, i) => t + z[j] * a[i], 0)), base: scale * 0.2 * a.reduce((t, x) => t + x, 0) };
}

/** A reel twice as long is watched to a smaller share: a power law, so it also holds for lengths this page never tried. */
const byLength = (model, stat, signals, usual) => {
  const slope = model.length?.[stat], mid = usual.dur ?? model.features.find((f) => f[0] === 'dur')?.[1];
  return slope && mid > 0 && signals?.dur > 0 ? slope * Math.log(signals.dur / mid) : 0;
};
/** Reels other people let us learn from (guests.js): each counts as how far it was from its own page's usual, at half the weight. */
function lent(model, stat, groups, spread) {
  return groups.flatMap(({ usual, mids, rows }) => rows.filter((r) => r.signals && ok(r.real?.[stat]) && r.real[stat] > 0 && mids[stat] > 0).map((r) => ({
    z: distances(model, r.signals, usual).map((x) => x * Math.SQRT1_2),
    r: clamp(Math.log(r.real[stat] / mids[stat]) - byLength(model, stat, r.signals, usual), -2.5 * spread, 2.5 * spread) * Math.SQRT1_2,
  })));
}
/** Learn one stat from our own finished reels. */
export function learnStat(model, stat, own, usual = usualOf(model, own), others = []) {
  const rows = own.filter((r) => ok(r.real?.[stat]) && r.real[stat] > 0);
  const mid = median(rows.map((r) => r.real[stat])) ?? model.usual?.[stat] ?? null;
  const w0 = model.features.map(([k]) => model.weights[stat]?.[k] || 0);
  const seen = rows.filter((r) => r.signals && r.fresh !== false); // reels the starting weights were made from don't count twice
  if (mid == null) return null;
  const spread = model.spread?.[stat] || 0.3;
  const r = seen.map((x) => clamp(Math.log(x.real[stat] / mid) - byLength(model, stat, x.signals, usual), -2.5 * spread, 2.5 * spread));
  const more = lent(model, stat, others, spread);
  return { mid, spread, ...tune(w0, [...seen.map((x) => distances(model, x.signals, usual)), ...more.map((x) => x.z)], [...r, ...more.map((x) => x.r)], model.trust ?? 10) };
}
const apply = (t, z) => t.base + z.reduce((s, x, j) => s + x * t.w[j], 0);

/** Every number for one reel. `own`: our finished reels as { signals, real }; `others`: reels lent by other pages. */
export function predict(model, signals, own, others = []) {
  const usual = usualOf(model, own), z = distances(model, signals, usual), out = {};
  for (const [stat, about] of Object.entries(STATS)) {
    const t = learnStat(model, stat, own, usual, others);
    if (!t) continue;
    const long = byLength(model, stat, signals, usual), move = clamp(apply(t, z), -2.5 * t.spread, 2.5 * t.spread) + long;
    const parts = [...model.features.map(([k], j) => ({ k, by: z[j] * t.w[j], z: z[j] })), ...(long ? [{ k: 'dur', by: long, z: long * model.length[stat] }] : [])].filter((x) => Math.abs(x.by) > 0.004).sort((a, b) => Math.abs(b.by) - Math.abs(a.by));
    out[stat] = {
      value: clamp(t.mid * Math.exp(move), 0, about.max), usual: t.mid, better: Math.sign(Math.abs(move) < 0.01 ? 0 : move * about.good),
      push: (move * about.good) / t.spread, why: parts.slice(0, 6).map((x) => ({ k: x.k, points: t.mid * (Math.exp(x.by) - 1), good: x.by * about.good > 0, say: say(x.k, x.z > 0) })),
    };
  }
  return out;
}
/** Seconds watched: the share watched times the length. */
export const watchSeconds = (p, dur) => (p.watched && dur > 0 ? Math.min(dur * 1.5, (p.watched.value / 100) * dur) : null);

const push = (p) => { let t = 0, n = 0; for (const [k, s] of Object.entries(STATS)) if (p[k]) { t += p[k].push * s.weight; n += s.weight; } return n ? t / n : 0; };
/** 0 to 100: 50 = like our usual reel; 70 = the numbers say it beats about 70 of 100 of our reels. */
export const scoreOf = (model, p) => Math.round(clamp(100 / (1 + Math.exp((-1.7 * (push(p) - (model.score?.mid || 0))) / (model.score?.sd || 0.3))), 3, 97));

/** How it did on reels it had predicted before their numbers were in. `rows`: [{ said, real, usual }] for one stat. */
export function record(rows) {
  let won = 0, n = 0;
  rows.forEach((a, i) => rows.slice(0, i).forEach((b) => { if (a.real !== b.real) { n++; const d = (a.said - b.said) * (a.real - b.real); won += d > 0 ? 1 : d === 0 ? 0.5 : 0; } }));
  return { reels: rows.length, right: rows.filter((x) => (x.said - x.usual) * (x.real - x.usual) > 0).length, pairs: n ? Math.round((100 * won) / n) : null };
}

/** A model as it may be saved: names of signals, middles, spreads and weights. Nothing about a single reel. */
export function checkModel(m) {
  const bad = (t) => { throw new Error(t); };
  if (!m || typeof m !== 'object' || !Array.isArray(m.features) || !m.features.length || m.features.length > 120) bad('A model needs its list of signals.');
  for (const f of m.features) if (!Array.isArray(f) || !/^[a-z][a-z0-9_]{1,30}$/.test(f[0]) || !ok(f[1]) || !(f[2] > 0)) bad('Each signal needs a name, a middle and a spread.');
  const names = new Set(m.features.map((f) => f[0])), weights = {};
  for (const [stat, w] of Object.entries(m.weights || {})) {
    if (!STATS[stat]) bad(`${stat} is not a number this predictor knows.`);
    weights[stat] = Object.fromEntries(Object.entries(w).filter(([k, x]) => { if (!names.has(k) || !ok(x)) bad(`${k} is not one of the signals.`); return x; }));
  }
  if (!Object.keys(weights).length) bad('A model needs weights.');
  const nums = (o) => Object.fromEntries(Object.entries(o || {}).filter(([k, x]) => STATS[k] && ok(x)));
  return { features: m.features.map((f) => f.slice(0, 3)), weights, length: Object.fromEntries(Object.entries(nums(m.length)).filter(([, x]) => Math.abs(x) <= 1)), spread: nums(m.spread), usual: nums(m.usual), trust: ok(m.trust) ? clamp(m.trust, 0.2, 100) : 10, score: ok(m.score?.sd) && m.score.sd > 0 ? { mid: Number(m.score.mid) || 0, sd: m.score.sd } : null, until: m.until && !Number.isNaN(Date.parse(m.until)) ? m.until : null, tested: Object.fromEntries(Object.entries(m.tested || {}).filter(([k]) => STATS[k])), reels: Number(m.reels) || null, made: new Date().toISOString() };
}

// ---------- in plain words ----------
/** What "more" and "less" of a signal means, for the page. */
export const WORDS = {
  dur: ['a longer reel', 'a shorter reel'], words: ['more words', 'fewer words'], wpm: ['faster talking', 'slower talking'], first_line: ['a long first line', 'a short first line'], line: ['long sentences', 'short sentences'], numbers: ['more numbers in the script', 'fewer numbers in the script'],
  number_open: ['a number in the first line', 'no number in the first line'], asks_open: ['a question in the first line', 'no question in the first line'], asks: ['more questions asked', 'fewer questions asked'],
  cuts10: ['more cuts', 'fewer cuts'], cuts3: ['a cut in the first 3 seconds', 'no cut in the first 3 seconds'], turns10: ['the picture changes often', 'the picture changes rarely'], move: ['more movement', 'less movement'], move3: ['more movement in the first 3 seconds', 'little movement in the first 3 seconds'],
  open_change: ['colours change a lot in the first 3 seconds', 'colours hardly change in the first 3 seconds'], open_jump: ['one big colour change in the first 3 seconds', 'no big colour change in the first 3 seconds'], open_flash: ['the light changes in the first 3 seconds', 'steady light in the first 3 seconds'],
  change: ['more colour change', 'less colour change'], flash: ['light that keeps changing', 'steady light'], still_max: ['a long still stretch', 'no long still stretch'], still_mean: ['a new picture comes slowly', 'a new picture comes quickly'], colour_range: ['colourful and plain scenes mixed', 'every scene equally colourful'],
  open_light: ['a bright opening', 'a dark opening'], open_contrast: ['strong contrast in the opening', 'soft contrast in the opening'], open_sat: ['strong colours in the opening', 'pale colours in the opening'], open_warm: ['a warm opening', 'a cool opening'], open_detail: ['a busy opening picture', 'a clean opening picture'], open_colour: ['a colourful opening', 'an opening with little colour'],
  light: ['a bright reel', 'a dark reel'], contrast: ['strong contrast', 'soft contrast'], sat: ['strong colours', 'pale colours'], warm: ['warm colours', 'cool colours'], detail: ['busy pictures', 'clean pictures'], colour: ['a colourful reel', 'little colour'],
  loud3: ['a loud start', 'a quiet start'], loud: ['loud sound', 'quiet sound'],
  cap_chars: ['a long caption', 'a short caption'], cap_first: ['a long first caption line', 'a short first caption line'], cap_asks: ['a question in the caption', 'no question in the caption'], cap_tags: ['more hashtags', 'fewer hashtags'], cap_emoji: ['emoji in the caption', 'no emoji in the caption'], cap_comment: ['the caption asks for comments', 'the caption does not ask for comments'], cap_share: ['the caption asks to share', 'the caption does not ask to share'],
  cover_light: ['a bright thumbnail', 'a dark thumbnail'], cover_contrast: ['a thumbnail with strong contrast', 'a soft thumbnail'], cover_sat: ['strong colours in the thumbnail', 'pale colours in the thumbnail'], cover_warm: ['a warm thumbnail', 'a cool thumbnail'], cover_detail: ['a busy thumbnail', 'a clean thumbnail'], cover_colour: ['a colourful thumbnail', 'little colour in the thumbnail'],
  r_known: ['an object everyone knows', 'an object few people know'], r_gap: ['the opening makes you need the answer', 'the opening does not make you need the answer'], r_surprise: ['a surprising claim', 'nothing surprising'], r_stakes: ['a lot at stake', 'little at stake'], r_clear: ['clear without sound', 'hard to follow without sound'], r_first_frame: ['a strong first frame', 'a weak first frame'], r_visual_quality: ['well-made pictures', 'plain pictures'], r_simple: ['simple words', 'difficult words'], r_payoff: ['a strong ending', 'a weak ending'], r_shareable: ['worth sending to a friend', 'not something to send on'], r_pride: ['national pride', 'little national pride'],
  r_names_object_s: ['the object comes late', 'the object is there at once'], r_first_answer_s: ['the first answer comes late', 'the first answer comes early'], r_beats: ['many ideas', 'few ideas'], r_beat_gap: ['long gaps between ideas', 'a new idea comes quickly'], r_asks: ['asks viewers a question', 'does not ask viewers anything'], r_cta: ['asks for an action', 'asks for no action'], r_loop: ['the end leads back to the start', 'no loop'],
  h_question: ['opens with a question', 'does not open with a question'], h_claim: ['opens with a surprising claim', 'does not open with a claim'], h_story: ['opens inside a story', 'does not open with a story'], h_news: ['opens like news', 'does not open like news'],
  m_secret: ['a known thing with a hidden secret', 'no hidden secret'], m_impossible: ['an impossible-sounding claim', 'no impossible claim'], m_danger: ['danger or loss in the hook', 'no danger in the hook'], m_record: ['a record or a first', 'no record'], m_rival: ['a rival in the hook', 'no rival in the hook'],
  t_daily: ['an everyday topic', 'not an everyday topic'], t_arms: ['a defence topic', 'not a defence topic'], t_rail: ['a railway topic', 'not a railway topic'], t_news: ['a news topic', 'not a news topic'],
  q_defence: ['a weapon or military machine first', 'no military machine first'], q_india: ["India's own thing at once", 'India not shown at once'], q_own: ['the real subject comes first', 'the real subject comes later'], q_surprise: ['a surprising first line', 'no surprise in the first line'], q_action: ['the picture proves the words', 'the picture does not prove the words'], q_big: ['one big object in the first frame', 'no big object in the first frame'], q_motion: ['clear movement at the start', 'a still start'], q_colour: ['strong colour at the start', 'weak colour at the start'], q_dark: ['a dark start', 'a start in daylight'], q_setup: ['a set-up before the point', 'straight to the point'], q_list: ['other things named first', 'one thing only at the start'], q_logo: ['a logo, portrait or text card first', 'no logo or text card first'], q_quiz: ['a quiz feeling', 'no quiz feeling'], q_politics: ['politics or news first', 'no politics'], q_rival: ['a rival in the first line', 'no rival in the first line'], q_familiar: ['an object people know by sight', 'an object people do not know by sight'], q_abstract: ['an idea instead of a thing', 'a real thing, not an idea'], q_clutter: ['a crowded first picture', 'an uncluttered first picture'],
};
export const say = (k, more) => { const w = WORDS[k]?.[more ? 0 : 1] || k; return w[0].toUpperCase() + w.slice(1); };
/** What the weights say in general: for each number, what lifts it and what hurts it on reels like ours. */
export function lessons(model, own = [], each = 4) {
  const usual = usualOf(model, own);
  return Object.fromEntries(Object.entries(STATS).map(([stat, about]) => {
    const t = learnStat(model, stat, own, usual); if (!t) return [stat, null];
    const w = model.features.map(([k], j) => ({ k, w: t.w[j] * about.good })).filter((x) => Math.abs(x.w) > 0.003).sort((a, b) => Math.abs(b.w) - Math.abs(a.w));
    return [stat, { helps: w.filter((x) => x.w > 0).slice(0, each).map((x) => say(x.k, true)), hurts: w.filter((x) => x.w < 0).slice(0, each).map((x) => say(x.k, true)) }];
  }).filter(([, v]) => v));
}
