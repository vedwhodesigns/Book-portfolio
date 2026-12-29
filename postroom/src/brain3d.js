// A 3D brain drawn from nothing (no model file, no 3D library): a ball is pushed into two folded halves, a small brain at the
// back and a stem. Seven places light up with what the video does to the viewer at that second. Loaded only by the brain page.
// It is a drawing lit by measurements of the video, not a scan of anybody.
export const PLACES = [
  { key: 'see', label: 'Seeing', what: 'light and new pictures', at: [0.26, 0.05, -0.98], size: 0.42, color: [1.0, 0.62, 0.18] },
  { key: 'colour', label: 'Colour', what: 'how colourful, and colours changing', at: [0.56, -0.26, -0.52], size: 0.3, color: [1.0, 0.3, 0.5] },
  { key: 'move', label: 'Movement', what: 'motion and cuts', at: [0.74, 0.2, -0.55], size: 0.34, color: [0.3, 0.85, 1.0] },
  { key: 'hear', label: 'Hearing', what: 'voice and sound', at: [0.8, -0.18, 0.1], size: 0.34, color: [0.45, 1.0, 0.55] },
  { key: 'words', label: 'Words', what: 'how much is said', at: [0.66, 0.02, 0.62], size: 0.34, color: [0.72, 0.55, 1.0], left: true },
  { key: 'want', label: 'Curiosity', what: 'a question still open', at: [0.3, 0.42, 0.86], size: 0.46, color: [1.0, 0.85, 0.3] },
  { key: 'reward', label: 'Payoff', what: 'an answer lands', at: [0.14, -0.16, 0.95], size: 0.32, color: [1.0, 0.45, 0.25] },
];

const hash = (x, y, z) => { const s = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453; return s - Math.floor(s); };
function noise(x, y, z) {
  const X = Math.floor(x), Y = Math.floor(y), Z = Math.floor(z), f = (t) => t * t * (3 - 2 * t), a = f(x - X), b = f(y - Y), c = f(z - Z);
  const mix = (p, q, t) => p + (q - p) * t;
  const row = (j, k) => mix(hash(X, Y + j, Z + k), hash(X + 1, Y + j, Z + k), a);
  return mix(mix(row(0, 0), row(1, 0), b), mix(row(0, 1), row(1, 1), b), c) * 2 - 1;
}
/** 1 on top of a fold, 0 deep in a groove. The path is bent by noise first, which is what makes folds wander like the real ones. */
function folds(x, y, z) {
  const wx = x + 0.34 * noise(x * 2.1 + 7, y * 2.1, z * 2.1), wy = y + 0.34 * noise(x * 2.1, y * 2.1 + 19, z * 2.1), wz = z + 0.34 * noise(x * 2.1, y * 2.1, z * 2.1 + 31);
  const r = Math.abs(noise(wx * 4.5, wy * 4.5, wz * 4.5)), q = Math.abs(noise(wx * 8.6 + 3, wy * 8.6, wz * 8.6));
  const s = (t, w) => { const v = Math.min(1, t / w); return v * v * (3 - 2 * v); };
  return 0.8 * s(r, 0.26) + 0.2 * s(q, 0.3);
}
/** A ball of evenly spread triangles. */
function ball(level) {
  const t = (1 + Math.sqrt(5)) / 2; const pts = [], seen = new Map();
  const add = (x, y, z) => { const l = Math.hypot(x, y, z); return pts.push([x / l, y / l, z / l]) - 1; };
  [[-1, t, 0], [1, t, 0], [-1, -t, 0], [1, -t, 0], [0, -1, t], [0, 1, t], [0, -1, -t], [0, 1, -t], [t, 0, -1], [t, 0, 1], [-t, 0, -1], [-t, 0, 1]].forEach((p) => add(...p));
  let tri = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  const half = (a, b) => { const k = a < b ? a * 1e6 + b : b * 1e6 + a; if (!seen.has(k)) seen.set(k, add(pts[a][0] + pts[b][0], pts[a][1] + pts[b][1], pts[a][2] + pts[b][2])); return seen.get(k); };
  for (let i = 0; i < level; i++) tri = tri.flatMap(([a, b, c]) => { const x = half(a, b), y = half(b, c), z = half(c, a); return [[a, x, z], [b, y, x], [c, z, y], [x, y, z]]; });
  return { pts, tri };
}
function shape(level) {
  const pos = [], fold = [], idx = [];
  const part = (lv, place) => { const b = ball(lv), from = fold.length; for (const p of b.pts) { const [x, y, z, f] = place(...p); pos.push(x, y, z); fold.push(f); } for (const t of b.tri) idx.push(...t.map((i) => i + from)); };
  for (const side of [-1, 1]) part(level, (x, y, z) => {
    // one half: long front to back, flat on the inside and underneath, with the side lobe hanging down and forward
    let X = x * 0.66, Y = y * 0.78, Z = z * 1.16;
    const inner = Math.max(0, -x * side); X = side * (Math.abs(X) * (x * side > 0 ? 1.16 : 0.04)) + side * 0.004;
    if (Y < 0) Y *= 0.74;
    const lobe = Math.exp(-((Z - 0.12) ** 2) / 0.24 - ((Y + 0.36) ** 2) / 0.09) * Math.max(0, x * side); Y -= lobe * 0.2; X += side * lobe * 0.1; Z += lobe * 0.12;
    Y += 0.08 * (1 - Z * Z) * (y > 0 ? 1 : 0); // the crown
    const f = folds(X * 1.25 + side * 5, Y * 1.25, Z * 1.25), cut = Math.exp(-((Y + 0.2 - 0.32 * Z - 0.04 * Math.sin(Z * 7)) ** 2) / 0.005) * Math.max(0, x * side) / (1 + Math.exp(-(Z + 0.3) * 14)); // the long groove along the side
    const d = 1 - 0.085 * (1 - f) * (1 - inner * 0.6) - 0.07 * cut;
    return [X * d, Y * d + 0.08, Z * d, f * (1 - 0.8 * cut)];
  });
  part(level - 1, (x, y, z) => { const r = 0.5 + 0.5 * Math.sin((y * 0.9 + z * 0.35) * 34 + Math.abs(x) * 3), d = 1 - 0.05 * (1 - r); return [x * 0.56 * d, y * 0.27 * d - 0.5, z * 0.35 * d - 0.72, 0.35 + 0.5 * r]; });
  part(level - 2, (x, y, z) => [x * 0.15, y * 0.44 - 0.72, z * 0.15 - 0.36 - (y < 0 ? y * 0.16 : 0), 0.75]);
  const nor = new Float32Array(pos.length);
  for (let i = 0; i < idx.length; i += 3) {
    const [a, b, c] = [idx[i] * 3, idx[i + 1] * 3, idx[i + 2] * 3];
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2], vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const k of [a, b, c]) { nor[k] += nx; nor[k + 1] += ny; nor[k + 2] += nz; }
  }
  for (let i = 0; i < nor.length; i += 3) { const l = Math.hypot(nor[i], nor[i + 1], nor[i + 2]) || 1; nor[i] /= l; nor[i + 1] /= l; nor[i + 2] /= l; }
  return { pos: new Float32Array(pos), nor, fold: new Float32Array(fold), idx: new Uint32Array(idx) };
}

const N = PLACES.length;
const VERT = `attribute vec3 p,n;attribute float f;uniform mat4 m;uniform mat3 r;varying vec3 P,V;varying float F;void main(){P=p;V=r*n;F=f;gl_Position=m*vec4(p,1.);}`;
const FRAG = `precision highp float;varying vec3 P,V;varying float F;uniform vec4 c[${N}];uniform vec3 h[${N}];uniform float a[${N}],o[${N}],dark;
void main(){vec3 n=normalize(gl_FrontFacing?V:-V);float d=.5+.5*dot(n,normalize(vec3(-.35,.75,.6))),rim=pow(1.-max(n.z,0.),2.6);
vec3 base=mix(vec3(.40,.17,.19),vec3(.96,.76,.72),smoothstep(.05,.95,F));base=mix(base,base*vec3(.62,.66,.82),dark*.55);
vec3 col=base*(.24+.86*d*d)*mix(1.,.72,dark)+vec3(.9,.8,.85)*rim*.16;float s=pow(max(dot(n,normalize(vec3(-.25,.6,.9))),0.),38.);col+=s*.2*F;vec3 g=vec3(0.);
for(int i=0;i<${N};i++){vec3 q=P;if(o[i]<.5)q.x=abs(q.x);float w=exp(-pow(distance(q,c[i].xyz)/c[i].w,2.)*1.5);g+=h[i]*w*a[i];}
float k=clamp(max(g.r,max(g.g,g.b)),0.,1.4);col=mix(col,col*(.45+g*1.5),min(k,1.)*.85)+g*(.2+.8*F*F)*1.15;gl_FragColor=vec4(col,1.);}`;

/** Puts the brain on a canvas. set({see: 0..1, …}) lights it; returns null when the phone has no WebGL. */
export function brainOn(canvas, { still = false, level = 6 } = {}) {
  const gl = canvas.getContext('webgl', { antialias: true, alpha: true, premultipliedAlpha: false });
  if (!gl || !gl.getExtension('OES_element_index_uint')) return null;
  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
  const pr = gl.createProgram(); gl.attachShader(pr, sh(gl.VERTEX_SHADER, VERT)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FRAG)); gl.linkProgram(pr);
  if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) return null;
  gl.useProgram(pr);
  const g = shape(level);
  for (const [name, data, n] of [['p', g.pos, 3], ['n', g.nor, 3], ['f', g.fold, 1]]) { gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW); const l = gl.getAttribLocation(pr, name); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, n, gl.FLOAT, false, 0, 0); }
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, g.idx, gl.STATIC_DRAW);
  const u = (n) => gl.getUniformLocation(pr, n);
  gl.uniform4fv(u('c'), PLACES.flatMap((p) => [...p.at, p.size])); gl.uniform3fv(u('h'), PLACES.flatMap((p) => p.color)); gl.uniform1fv(u('o'), PLACES.map((p) => (p.left ? 1 : 0)));
  const at = { m: u('m'), r: u('r'), a: u('a'), dark: u('dark') };
  gl.enable(gl.DEPTH_TEST);
  let want = Array(N).fill(0), now = Array(N).fill(0), yaw = -0.75, pitch = 0.22, frame = 0, last = 0, held = false, seen = true, busy = false, quiet = 0, dead = false;
  const draw = (t) => {
    frame = 0; if (dead) return;
    const dt = Math.max(0, Math.min(0.05, (t - last) / 1000)); last = t; // never backwards: a frame can be older than the last wake
    let moving = false;
    now = now.map((x, i) => { const y = x + (want[i] - x) * Math.min(1, dt * (want[i] > x ? 14 : 5)); if (Math.abs(y - want[i]) > 0.004) moving = true; return y; });
    if (!held && !still) yaw += dt * (busy ? 0.28 : 0.12);
    const dpr = Math.min(2, window.devicePixelRatio || 1), w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
    if (w && h && (canvas.width !== w || canvas.height !== h)) { canvas.width = w; canvas.height = h; }
    gl.viewport(0, 0, canvas.width, canvas.height); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const cy = Math.cos(yaw), sy = Math.sin(yaw), cx = Math.cos(pitch), sx = Math.sin(pitch), R = [cy, sx * sy, -cx * sy, 0, cx, sx, sy, -sx * cy, cx * cy];
    const ar = canvas.width / Math.max(1, canvas.height), F = 2.5 / Math.max(1, 1 / ar), D = 3.5, k = -(20 + 0.5) / (20 - 0.5), q = (-2 * 20 * 0.5) / (20 - 0.5);
    const m = []; for (let c = 0; c < 3; c++) m.push((R[c * 3] * F) / ar, R[c * 3 + 1] * F, R[c * 3 + 2] * k, -R[c * 3 + 2]);
    m.push(0, 0.1 * F, -D * k + q, D);
    gl.uniformMatrix4fv(at.m, false, m); gl.uniformMatrix3fv(at.r, false, R); gl.uniform1fv(at.a, now);
    gl.uniform1f(at.dark, getComputedStyle(canvas).colorScheme.includes('dark') || document.documentElement.dataset.theme === 'dark' || (!document.documentElement.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches) ? 1 : 0);
    gl.drawElements(gl.TRIANGLES, g.idx.length, gl.UNSIGNED_INT, 0);
    quiet = moving || held || busy ? 0 : quiet + dt;
    if (seen && (moving || held || (!still && quiet < 20))) go(); // after 20 quiet seconds it rests, so the page costs nothing
  };
  const go = () => { if (!frame && !dead) frame = requestAnimationFrame(draw); };
  const wake = () => { quiet = 0; if (!frame) last = performance.now(); go(); };
  let from = null;
  const down = (e) => { held = true; from = [e.clientX, e.clientY, yaw, pitch]; canvas.setPointerCapture?.(e.pointerId); wake(); };
  const move = (e) => { if (!held) return; yaw = from[2] + (e.clientX - from[0]) * 0.008; pitch = Math.max(-1.1, Math.min(1.1, from[3] + (e.clientY - from[1]) * 0.006)); go(); };
  const up = () => { held = false; };
  canvas.addEventListener('pointerdown', down); canvas.addEventListener('pointermove', move); canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
  const io = new IntersectionObserver(([e]) => { seen = e.isIntersecting; if (seen) wake(); }); io.observe(canvas);
  const ro = new ResizeObserver(wake); ro.observe(canvas);
  wake();
  return {
    set(v, playing = false) { want = PLACES.map((p) => Math.max(0, Math.min(1, v?.[p.key] || 0))); busy = playing; wake(); },
    turn(y, p = pitch) { yaw = y; pitch = p; wake(); },
    stop() { dead = true; cancelAnimationFrame(frame); io.disconnect(); ro.disconnect(); gl.getExtension('WEBGL_lose_context')?.loseContext(); },
  };
}
