// Film review from the command line on this PC (the pipeline's way in; REVIEW.md). Talks to the database directly.
//   node --env-file=.env.production scripts/review.mjs <command> …
//   films                                         list films
//   film <film>                                   versions, shots (locks), panels, note counts
//   notes <film> [open|check|all|new,fixing…]     notes as JSON
//   add-version <film> <file.mp4> [--label rough] [--note "what changed"] [--title T --brand B --idea <id> --folder DIR]
//               [--shots shots.json] [--words words.json] [--quiet]
//   set-shots <film> <shots.json> [--version v3] [--force]
//   reply <note id> "what I heard / changed" [--status fixing|fixed] [--after file] [--before file] [--still file] [--quiet]
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const cwd0 = process.cwd();
process.chdir(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
const core = await import('../api/_lib/core.js');
await core.loadSettings({ force: true });
const rv = await import('../api/_lib/review.js');

const [cmd, ...rest] = process.argv.slice(2);
const pos = [], opt = {};
for (let i = 0; i < rest.length; i++) {
  const a = rest[i];
  if (a.startsWith('--')) { const k = a.slice(2); const v = rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true; opt[k] = opt[k] ? [].concat(opt[k], v) : v; } else pos.push(a);
}
// file arguments are relative to where the command runs
const abs = (f) => (f && f !== true ? path.resolve(process.env.INIT_CWD || cwd0, String(f)) : undefined);
const out = (x) => console.log(JSON.stringify(x, null, 2));
try {
  if (cmd === 'films') out(await rv.listFilms({ status: 'all' }));
  else if (cmd === 'film') { const f = await rv.filmDetail(pos[0]); out({ ...f, notes: undefined, words: f.words.length, note_count: f.notes.length }); }
  else if (cmd === 'notes') out(await rv.listNotes({ film: pos[0], status: pos[1] || 'open' }));
  else if (cmd === 'add-version') out(await rv.addVersion({ film: pos[0], file: abs(pos[1]), label: opt.label, note: opt.note, title: opt.title, brand: opt.brand, idea_id: opt.idea, folder: abs(opt.folder), shots_file: abs(opt.shots), words: abs(opt.words), notify: !opt.quiet }));
  else if (cmd === 'set-shots') out(await rv.setShots({ film: pos[0], file: abs(pos[1]), version: opt.version, force: !!opt.force }));
  else if (cmd === 'reply') {
    const media = [];
    for (const k of ['before', 'after', 'still', 'clip']) for (const f of [].concat(opt[k] || [])) media.push({ kind: k, file: abs(f) });
    out(await rv.replyNote({ id: pos[0], reply: pos[1], status: opt.status, media, notify: !opt.quiet }));
    await rv.flushFixedPushes();
  } else { console.log('Commands: films | film | notes | add-version | set-shots | reply   (see the top of scripts/review.mjs)'); process.exitCode = 2; }
} catch (e) { console.error(e.message); process.exitCode = 1; }
await core.db().end({ timeout: 5 }).catch(() => {});
