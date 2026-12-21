// When Instagram can't process a video (13 Dec 2026: Bhargavastra failed three times with error 2207077 and went out
// late after a manual re-export), Postroom makes an Instagram-safe copy itself and posts that: H.264 High 4.1, 8-bit
// 4:2:0, at most 1080 wide and 30 fps, steady bitrate, AAC stereo, moov at the front. Runs in the background.
import fs from 'node:fs';
import path from 'node:path';
import { APP_URL, db, env, logEvent } from './core.js';
import { run, ffmpegBin } from './endcard.js';

const jobs = new Map();

export function igSafeArgs(input, out) {
  return ['-y', '-hide_banner', '-loglevel', 'error', '-i', input,
    '-map', '0:v:0', '-map', '0:a:0?',
    '-vf', "scale='min(1080,iw)':-2:flags=lanczos,format=yuv420p",
    '-c:v', 'libx264', '-profile:v', 'high', '-level', '4.1', '-preset', 'veryfast', '-crf', '21', '-maxrate', '10M', '-bufsize', '20M',
    '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2', '-movflags', '+faststart', out];
}

/** For a post marked options.ig_safe = 'pending': { wait } while ffmpeg works, { media } once the post uses the copy,
 *  or { skip } (the post then fails with Instagram's own error, as before). */
export function ensureIgSafe(post) {
  if (post.options?.ig_safe !== 'pending') return Promise.resolve({ skip: 'not needed' });
  if (jobs.has(post.id)) return Promise.resolve({ wait: true });
  const job = (async () => {
    const [m] = await db()`select * from postroom.media where id = ${post.media_ids?.[0]}`;
    if (!m || m.kind !== 'video') return finish(post, null, 'not a video');
    const dir = env('LOCAL_MEDIA_DIR', path.resolve('.data/media'));
    if (!(env('STORAGE') === 'local' && m.url.startsWith(`${APP_URL()}/dev-media/`))) return finish(post, null, 'the video is not stored on this server');
    const input = path.join(dir, path.basename(new URL(m.url).pathname));
    if (!fs.existsSync(input)) return (await import('./storage.js')).onOtherMachine(input) ? null : finish(post, null, 'the video file is gone');
    const name = `${Date.now().toString(36)}-ig-${path.basename(input, path.extname(input)).slice(0, 60)}.mp4`;
    const out = path.join(dir, name);
    const r = await run(await ffmpegBin(), igSafeArgs(input, out));
    if (r.code !== 0 || !fs.existsSync(out)) return finish(post, null, `ffmpeg could not make a copy: ${(r.err || '').trim().split('\n').pop() || r.code}`);
    const w = Math.min(1080, Number(m.width) || 1080);
    const h = m.width && m.height ? Math.round((Number(m.height) * w) / Number(m.width) / 2) * 2 : Number(m.height) || 1920;
    const [nm] = await db()`insert into postroom.media ${db()({
      url: `${APP_URL()}/dev-media/${name}`, pathname: name, kind: 'video', content_type: 'video/mp4', size_bytes: fs.statSync(out).size,
      width: w, height: h, duration_s: m.duration_s, filename: name, source: 'ig-safe', poster_url: m.poster_url || null,
    })} returning *`;
    return finish(post, nm, null);
  })().catch((e) => finish(post, null, e.message)).finally(() => jobs.delete(post.id));
  jobs.set(post.id, job);
  return Promise.resolve({ wait: true });
}

async function finish(post, media, why) {
  if (media) {
    await db()`update postroom.posts set media_ids = ${[media.id, ...(post.media_ids || []).slice(1)]}, options = options || ${db().json({ ig_safe: 'done' })}, updated_at = now() where id = ${post.id}`;
    await logEvent({ postId: post.id, accountId: post.account_id, message: 'Instagram could not process the video, so Postroom made an Instagram-safe copy and is posting that' });
    return { media };
  }
  await db()`update postroom.posts set options = options || ${db().json({ ig_safe: 'skipped' })}, updated_at = now() where id = ${post.id}`;
  await logEvent({ postId: post.id, accountId: post.account_id, level: 'warn', message: `No Instagram-safe copy: ${why}` });
  return { skip: why };
}
