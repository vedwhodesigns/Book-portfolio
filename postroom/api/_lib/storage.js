// Media storage: Vercel Blob in production, local disk for `npm run dev`.
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { env, APP_URL, fetchT, PlatformError, HttpError } from './core.js';

export const storageMode = () => (env('BLOB_READ_WRITE_TOKEN') ? 'blob' : env('STORAGE') === 'local' ? 'local' : 'none');
export const LOCAL_DIR = () => env('LOCAL_MEDIA_DIR', path.resolve('.data/media'));

export async function putFile(pathname, data, contentType) {
  const mode = storageMode();
  if (mode === 'blob') {
    const { put } = await import('@vercel/blob');
    const r = await put(pathname, data, { access: 'public', contentType, addRandomSuffix: true, multipart: true });
    return { url: r.url, pathname: r.pathname };
  }
  if (mode === 'local') {
    const safe = pathname.replace(/[^a-zA-Z0-9._/-]/g, '_').replace(/\.\.+/g, '.');
    const name = `${Date.now().toString(36)}-${safe.split('/').pop()}`;
    await fs.mkdir(LOCAL_DIR(), { recursive: true });
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(await new Response(data).arrayBuffer());
    await fs.writeFile(path.join(LOCAL_DIR(), name), buf);
    return { url: `${APP_URL()}/dev-media/${name}`, pathname: name };
  }
  throw new HttpError(500, 'Media storage is not configured. Connect a Vercel Blob store to this project.');
}

export async function deleteFile(url) {
  const mode = storageMode();
  try {
    if (mode === 'blob') {
      const { del } = await import('@vercel/blob');
      await del(url);
    } else if (mode === 'local') {
      await fs.rm(path.join(LOCAL_DIR(), path.basename(new URL(url).pathname)), { force: true });
    }
  } catch (e) {
    console.error('deleteFile failed', e.message);
  }
}

/**
 * The PC and the server share the database and the web address, but the media files are on the server's disk. On the PC a
 * missing …/dev-media/ file is not gone, it is on the server, so a job that needs the file leaves it to the server
 * (20 Dec 2026: the PC took the X end-card job and posted the Modi carpet reel without its card, "the video file is gone").
 */
export const onOtherMachine = (file) => process.platform === 'win32' && !fsSync.existsSync(file);

/** Read bytes [start, end] (inclusive) of a stored file. */
/** A file this PC stores itself (…/dev-media/<name>, whatever address it was saved under): read it from disk. */
export function localFileFor(url) {
  if (storageMode() !== 'local') return null;
  const m = /\/dev-media\/([^/?#]+)$/.exec(String(url || ''));
  if (!m) return null;
  const file = path.join(LOCAL_DIR(), path.basename(decodeURIComponent(m[1])));
  return fsSync.existsSync(file) ? file : null;
}

export async function fetchRange(url, start, end) {
  const local = localFileFor(url);
  if (local) {
    const fh = await fs.open(local, 'r');
    try {
      const size = (await fh.stat()).size;
      const last = Math.min(end, size - 1);
      const buf = Buffer.alloc(Math.max(0, last - start + 1));
      await fh.read(buf, 0, buf.length, start);
      return buf;
    } finally { await fh.close(); }
  }
  const res = await fetchT(url, { headers: { range: `bytes=${start}-${end}` } }, 120000);
  if (res.status === 206) return Buffer.from(await res.arrayBuffer());
  if (res.status === 200) {
    // Server ignored the Range header; slice locally (only sensible for small files).
    const all = Buffer.from(await res.arrayBuffer());
    return all.subarray(start, end + 1);
  }
  throw new PlatformError(`Couldn't read the media file (HTTP ${res.status}).`, { transient: res.status >= 500 });
}

export async function fetchWhole(url) {
  const local = localFileFor(url);
  if (local) return fs.readFile(local);
  const res = await fetchT(url, {}, 120000);
  if (!res.ok) throw new PlatformError(`Couldn't read the media file (HTTP ${res.status}).`, { transient: res.status >= 500 });
  return Buffer.from(await res.arrayBuffer());
}
