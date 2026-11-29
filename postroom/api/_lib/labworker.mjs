// Runs one of cli/grab.mjs's heavy, blocking helpers (ffmpeg, earshot, Whisper) on a worker thread, so the server keeps
// answering requests and posting on time while a video is being measured.
import { parentPort, workerData } from 'node:worker_threads';

const g = await import('../../cli/grab.mjs');
try {
  const fn = g[workerData.fn];
  if (typeof fn !== 'function') throw new Error(`No helper ${workerData.fn}`);
  parentPort.postMessage({ ok: true, value: await fn(...workerData.args, ...(workerData.withLog ? [() => {}] : [])) });
} catch (e) {
  parentPort.postMessage({ ok: false, error: e.message });
}
