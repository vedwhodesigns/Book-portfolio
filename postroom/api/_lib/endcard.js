// X reel copies end on a short card: the X account's picture and "Follow @handle on X" (owner, 14 Dec 2026:
// "reel goes as it is but at the end we show follow bharatin8bit on X"). The card is drawn with sharp, ffmpeg adds it
// after the last frame (3 s, silent, a quick fade in), in the background so the server never freezes.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_URL, db, env, logEvent } from './core.js';

const FONTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../assets/fonts');
const CARD_S = 3;
const X_GLYPH = 'M17.8 3h3.1l-6.8 7.8L22 21h-6.2l-4.9-6.4L5.3 21H2.2l7.3-8.3L1.9 3h6.4l4.4 5.9zm-1.1 16.2h1.7L7.4 4.7H5.6z';
const jobs = new Map(); // post id -> promise (one render at a time per post)

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The card as a PNG buffer, w x h (the video's own size). */
export async function renderCard({ handle, avatarUrl = null, w = 1080, h = 1920, fetchImpl = fetch }) {
  const sharp = (await import('sharp')).default;
  const u = w / 1080; // everything is laid out for 1080 wide and scaled
  const px = (n) => Math.round(n * u);
  const text = async (markup, font, size, color) => sharp({
    text: { text: `<span foreground="${color}">${markup}</span>`, font: `${font} ${px(size)}`, fontfile: path.join(FONTS, font === 'Inter ExtraBold' ? 'Inter_800ExtraBold.ttf' : 'Inter_500Medium.ttf'), rgba: true, dpi: 72 },
  }).png().toBuffer({ resolveWithObject: true });
  const layers = [];
  let y = Math.round(h * 0.30);
  const av = px(320);
  if (avatarUrl) {
    try {
      const r = await fetchImpl(avatarUrl, { signal: AbortSignal.timeout(15000) });
      if (r.ok) {
        const mask = Buffer.from(`<svg width="${av}" height="${av}"><circle cx="${av / 2}" cy="${av / 2}" r="${av / 2}" fill="#fff"/></svg>`);
        const round = await sharp(Buffer.from(await r.arrayBuffer())).resize(av, av, { fit: 'cover' }).composite([{ input: mask, blend: 'dest-in' }]).png().toBuffer();
        const ring = Buffer.from(`<svg width="${av + px(16)}" height="${av + px(16)}"><circle cx="${(av + px(16)) / 2}" cy="${(av + px(16)) / 2}" r="${(av + px(16)) / 2 - px(3)}" fill="none" stroke="#2f3336" stroke-width="${px(6)}"/></svg>`);
        layers.push({ input: ring, left: Math.round((w - av - px(16)) / 2), top: y - px(8) });
        layers.push({ input: round, left: Math.round((w - av) / 2), top: y });
        y += av + px(90);
      }
    } catch { /* no picture: text only */ }
  }
  if (!layers.length) y = Math.round(h * 0.40);
  const follow = await text('Follow', 'Inter Medium', 60, '#8b98a5');
  layers.push({ input: follow.data, left: Math.round((w - follow.info.width) / 2), top: y });
  y += follow.info.height + px(28);
  const name = await text(`@${esc(handle)}`, 'Inter ExtraBold', 104, '#ffffff');
  const nw = Math.min(name.info.width, w - px(80));
  const nameImg = nw < name.info.width ? await sharp(name.data).resize({ width: nw }).png().toBuffer({ resolveWithObject: true }) : name;
  layers.push({ input: nameImg.data, left: Math.round((w - nameImg.info.width) / 2), top: y });
  y += nameImg.info.height + px(40);
  const on = await text('on', 'Inter Medium', 60, '#8b98a5');
  const g = px(84);
  const glyph = Buffer.from(`<svg width="${g}" height="${g}" viewBox="0 0 24 24"><path d="${X_GLYPH}" fill="#ffffff"/></svg>`);
  const gap = px(22);
  const rowW = on.info.width + gap + g;
  const rowLeft = Math.round((w - rowW) / 2);
  layers.push({ input: on.data, left: rowLeft, top: y + Math.round((g - on.info.height) / 2) });
  layers.push({ input: glyph, left: rowLeft + on.info.width + gap, top: y });
  return sharp({ create: { width: w, height: h, channels: 3, background: '#000000' } }).composite(layers).png().toBuffer();
}

export function run(bin, args) {
  return new Promise((resolve) => {
    import('node:child_process').then(({ spawn }) => {
      let err = '';
      const p = spawn(bin, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
      try { os.setPriority(p.pid, 10); } catch { /* not allowed: normal priority */ }
      p.stderr.on('data', (d) => { err = (err + d).slice(-4000); });
      const kill = setTimeout(() => { try { p.kill('SIGKILL'); } catch { /* gone */ } }, 20 * 60000);
      p.on('error', (e) => { clearTimeout(kill); resolve({ code: -1, err: e.message }); });
      p.on('close', (code) => { clearTimeout(kill); resolve({ code, err }); });
    });
  });
}

export async function ffmpegBin() {
  if (env('FFMPEG_PATH')) return env('FFMPEG_PATH');
  return 'ffmpeg';
}

/** Video + card -> new mp4 next to the other media files. Returns { file, bytes, duration }. */
export async function appendCard({ input, card, out, w, h, durationS }) {
  const ff = await ffmpegBin();
  const probe = await run(ff, ['-hide_banner', '-i', input]);
  const hasAudio = /Stream #\S+.*Audio:/.test(probe.err);
  const cardPng = `${out}.card.png`;
  fs.writeFileSync(cardPng, card);
  const v = `[0:v]scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30,format=yuv420p[v0];`
    + `[1:v]scale=${w}:${h},setsar=1,fps=30,format=yuv420p,fade=t=in:st=0:d=0.25[v1];`;
  const D = Number(durationS) || 60;
  const fmt = 'aformat=sample_fmts=fltp:channel_layouts=stereo';
  const a = hasAudio
    ? `[0:a]aresample=48000,${fmt}[a0];[2:a]atrim=0:${CARD_S},asetpts=PTS-STARTPTS,${fmt}[a1];`
    : `[2:a]asplit=2[s0][s1];[s0]atrim=0:${D},asetpts=PTS-STARTPTS,${fmt}[a0];[s1]atrim=0:${CARD_S},asetpts=PTS-STARTPTS,${fmt}[a1];`;
  const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', input, '-loop', '1', '-framerate', '30', '-t', String(CARD_S), '-i', cardPng,
    '-f', 'lavfi', '-t', String(D + CARD_S), '-i', 'anullsrc=r=48000:cl=stereo',
    '-filter_complex', `${v}${a}[v0][a0][v1][a1]concat=n=2:v=1:a=1[v][a]`,
    '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', out];
  const r = await run(ff, args);
  fs.rmSync(cardPng, { force: true });
  if (r.code !== 0 || !fs.existsSync(out)) throw new Error(`ffmpeg could not add the end card: ${r.err.trim().split('\n').pop() || r.code}`);
  return { file: out, bytes: fs.statSync(out).size, duration: (Number(durationS) || 0) + CARD_S };
}

/**
 * For an X video post marked options.x_end_card = 'pending': make (or keep making) the copy with the end card.
 * Returns { media } once it's ready (the post now points at it), { wait: true } while ffmpeg works, or { skip: reason }
 * when the post should go without a card.
 */
export function ensureEndCard(post, { fetchImpl = fetch } = {}) {
  if (post.options?.x_end_card !== 'pending') return Promise.resolve({ skip: 'not wanted' });
  // switched off (owner, 22 Dec 2026); X_END_CARD=on brings it back. Posts already waiting go without it.
  if (env('X_END_CARD') !== 'on') return Promise.resolve({ skip: 'end cards are off' });
  if (jobs.has(post.id)) return Promise.resolve({ wait: true });
  const job = (async () => {
    const [m] = await db()`select * from postroom.media where id = ${post.media_ids?.[0]}`;
    const [acc] = await db()`select username, profile_picture_url from postroom.accounts where id = ${post.account_id}`;
    if (!m || m.kind !== 'video') return finish(post, null, 'no video');
    const dir = env('LOCAL_MEDIA_DIR', path.resolve('.data/media'));
    const local = env('STORAGE') === 'local' && m.url.startsWith(`${APP_URL()}/dev-media/`);
    if (!local) return finish(post, null, 'the video is not stored on this server');
    const input = path.join(dir, path.basename(new URL(m.url).pathname));
    if (!fs.existsSync(input)) return (await import('./storage.js')).onOtherMachine(input) ? null : finish(post, null, 'the video file is gone');
    const w = Number(m.width) || 1080;
    const h = Number(m.height) || 1920;
    const card = await renderCard({ handle: acc?.username || 'x', avatarUrl: acc?.profile_picture_url, w: w - (w % 2), h: h - (h % 2), fetchImpl });
    const name = `${Date.now().toString(36)}-x-${path.basename(input, path.extname(input))}.mp4`;
    const out = path.join(dir, name);
    const res = await appendCard({ input, card, out, w: w - (w % 2), h: h - (h % 2), durationS: m.duration_s });
    const [nm] = await db()`insert into postroom.media ${db()({
      url: `${APP_URL()}/dev-media/${name}`, pathname: name, kind: 'video', content_type: 'video/mp4', size_bytes: res.bytes,
      width: w - (w % 2), height: h - (h % 2), duration_s: res.duration, filename: name, source: 'x-end-card', poster_url: m.poster_url || null,
    })} returning *`;
    return finish(post, nm, null);
  })().catch((e) => finish(post, null, e.message)).finally(() => jobs.delete(post.id));
  jobs.set(post.id, job);
  return Promise.resolve({ wait: true });
}

async function finish(post, media, why) {
  if (media) {
    await db()`update postroom.posts set media_ids = ${[media.id]}, options = options || ${db().json({ x_end_card: 'done' })}, updated_at = now() where id = ${post.id}`;
    await logEvent({ postId: post.id, accountId: post.account_id, message: 'End card added: "Follow on X" for the last 3 seconds' });
    return { media };
  }
  await db()`update postroom.posts set options = options || ${db().json({ x_end_card: 'skipped' })}, updated_at = now() where id = ${post.id}`;
  await logEvent({ postId: post.id, accountId: post.account_id, level: 'warn', message: `Posting without the end card: ${why}` });
  return { skip: why };
}
