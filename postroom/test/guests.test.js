// Private brain pages for other creators: what a link opens, consent, the daily limit, learning, and that nothing else leaks.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { Readable } from 'node:stream';

const URL_ = process.env.TEST_DATABASE_URL;
const skip = !URL_ && 'set TEST_DATABASE_URL to run integration tests';
Object.assign(process.env, { DATABASE_URL: URL_ || '', ENCRYPTION_KEY: 'k', SESSION_SECRET: 's', APP_URL: 'https://app.test', APP_PASSWORD: 'pw', STORAGE: 'local', LOCAL_MEDIA_DIR: '/var/tmp/pr-guest-test/media' });
const UPLOADS = '/var/tmp/pr-guest-test/guest-uploads';
const MODEL = { features: [['light', 100, 20], ['dur', 50, 20]], weights: { skip: { light: -0.1 }, watched: { light: 0.05 }, reach: { light: 0.1 } }, spread: { skip: 0.3, watched: 0.3, reach: 1 }, score: { mid: 0, sd: 0.3 }, usual: { skip: 33, watched: 41, reach: 777000 }, reels: 90 };
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(500, 1)]);
let core;
after(async () => { if (core && URL_) { await core.db()`delete from postroom.brain_guests where base = 'Guest Brand'`; await core.db()`delete from postroom.accounts where username = 'guestbrand'`; await core.db()`delete from postroom.kv where key like 'brain:%Guest Brand'`; await core.db().end(); } fs.rmSync('/var/tmp/pr-guest-test', { recursive: true, force: true }); });

test('a private brain page: one link, one page', { skip }, async () => {
  core = await import('../api/_lib/core.js');
  await (await import('../api/_lib/schema.js')).ensureSchema();
  const sql = core.db(), br = await import('../api/_lib/brain.js'), gs = await import('../api/_lib/guests.js');
  await sql`insert into postroom.accounts (platform, external_id, username, access_token_enc, status, brand) values ('instagram', 'GUESTB', 'guestbrand', ${core.encrypt('t')}, 'active', ${sql.json({ name: 'Guest Brand' })}) on conflict do nothing`;
  await assert.rejects(gs.createGuest({ name: 'Ana', brand: 'guest brand' }), /no predictor/);
  await br.saveWeights({ brand: 'guest brand', weights: { model: MODEL } });
  await core.kvSet('learnings:Guest Brand', { text: 'OUR SECRET LEARNING' });
  const ana = await gs.createGuest({ name: 'Ana', brand: 'guest brand', usual: { skip: 20, reach: 1000, likes: 0, nonsense: 5 }, middles: { light: 140, nope: 1 } });
  const ben = await gs.createGuest({ name: 'Ben', brand: 'guest brand' });
  await assert.rejects(gs.createGuest({ name: 'ana', brand: 'guest brand' }), /already has a link/);
  const tokenOf = (g) => g.link.split('/').at(-1), A = tokenOf(ana), B = tokenOf(ben);
  assert.match(ana.link, /^https:\/\/app\.test\/#\/reel-test\/[\w-]{32}$/);
  assert.deepEqual([ana.knows_usual, ben.knows_usual], [true, false]);

  assert.equal((await gs.setGuest({ name: 'ben', brand: 'guest brand', active: true })).id, ben.id);
  let asked = [], light = 140;
  const tools = {
    ask: async (content, kind) => { asked.push(JSON.stringify(content)); return { out: kind === 'advice' ? { risks: [], first_lines: ['a'], good: [] } : { beats: [] } }; },
    measure: async () => { if (light === 'bad') throw new Error('moov atom not found'); return { kind: 'video', signals: { dur: 50, light }, seconds: Array.from({ length: 50 }, () => ({ move: 0, colour: 0, light: 0, turn: 0, sound: 0, cut: false })), cuts: [], stills: [] }; },
    strip: async () => Buffer.from('jpg'), sheet: async () => null, write: async () => ({ text: 'Yeh ek bahut lambi script hai jo awaaz se likhi gayi hai.', words: [] }),
  };
  const call = (token, p, m = 'GET', body, q = {}) => { const req = Buffer.isBuffer(body) ? Readable.from([body]) : { body }; req.headers = { 'x-guest': token, ...(Buffer.isBuffer(body) && { 'content-length': String(body.length) }) }; return gs.guestApi(req, ['guest', ...p.split('/').filter(Boolean)], m, q, tools); };
  let n = 0;
  const upload = async (token, file = MP4) => { const id = `upload${String(++n).padStart(4, '0')}`; await call(token, 'upload', 'POST', file, { upload_id: id, offset: '0' }); return { upload_id: id, size: file.length }; };
  const run = async (token, o = {}) => { const r = await call(token, 'check', 'POST', { ...(await upload(token)), title: 'My reel', consent: true, ...o }); await gs.idle(); return (await call(token, '')).reels.find((x) => x.id === r.id); };

  // consent first, and only real video files
  await assert.rejects(call(A, 'check', 'POST', await upload(A)), /tick the first box/);
  await assert.rejects(call(A, 'check', 'POST', { ...(await upload(A, Buffer.from('#EXTM3U\nfile:///etc/passwd\n'.padEnd(300)))), consent: true }), /not a video/);
  await assert.rejects(call(B, 'check', 'POST', { upload_id: (await upload(A)).upload_id, consent: true }), /not complete/, "another guest's upload");
  await assert.rejects(call(A, 'upload', 'POST', MP4, { upload_id: 'fresh00001', offset: '900' }), (e) => e.status === 409 && e.extra.have === 0);

  const one = await run(A, { train: false });
  assert.equal(one.status, 'ready', one.error);
  assert.deepEqual([one.guess.stats.skip.usual, one.guess.stats.reach.usual, one.guess.rough, one.guess.had.script, one.train], [20, 1000, ['watched'], 'heard', false], 'against their own usual');
  assert.equal(one.guess.stats.skip.value, 20, 'as bright as their usual reel');
  assert.equal(one.guess.stats.watched.usual, null, 'our own usual is never shown to them');
  assert.deepEqual(fs.readdirSync(UPLOADS).filter((f) => f.endsWith('.video')), [], 'the video is gone');
  assert.ok(!asked.join().includes('SECRET'), 'our learnings stay ours');
  assert.equal((await call(B, '')).reels.length, 0);
  assert.ok(!JSON.stringify(await call(B, '')).includes('Ana'));

  // real numbers: per 100 reached, sanity checked, only their own reel
  await assert.rejects(call(B, `reels/${one.id}`, 'PATCH', { skip: 20 }), /gone/);
  await assert.rejects(call(A, `reels/${one.id}`, 'PATCH', { skip: 220 }), /cannot be right/);
  await assert.rejects(call(A, `reels/${one.id}`, 'PATCH', { likes: 5 }), /at least/);
  assert.deepEqual((await call(A, `reels/${one.id}`, 'PATCH', { skip: '25', watch: 30, reach: 2000, likes: 50 })).real, { skip: 25, watch: 30, watched: 60, reach: 2000, likes: 2.5 });

  // teaching others: nothing until they say yes, and a changed mind counts at once
  assert.deepEqual(await gs.lentTo('Guest Brand'), []);
  await call(A, `reels/${one.id}`, 'PATCH', { train: true });
  assert.deepEqual((await gs.lentTo('Guest Brand')).map((g) => [g.usual, g.mids.skip, g.rows.length]), [[{ light: 140 }, 20, 1]]);
  const [mine] = await sql`select id from postroom.brain_guests where name = 'Ana'`;
  assert.deepEqual(await gs.lentTo('Guest Brand', mine.id), [], 'their own reel is not counted twice');
  await call(A, `reels/${one.id}`, 'PATCH', { train: false });
  assert.deepEqual(await gs.lentTo('Guest Brand'), []);

  // a broken video says so and does not use up a test; then five a day, also after deleting
  light = 'bad';
  const broken = await run(B);
  assert.deepEqual([broken.status, /could not be read/.test(broken.error)], ['failed', true]);
  assert.equal((await call(B, '')).left, 5);
  light = 100;
  for (let i = 0; i < 5; i++) assert.equal((await run(B)).status, 'ready');
  const all = await call(B, '');
  assert.equal(all.left, 0);
  assert.equal((await call(B, `reels/${all.reels[0].id}`, 'DELETE')).removed, 1);
  await assert.rejects(upload(B), (e) => e.status === 429);

  // over HTTP: a link opens nothing else, and a wrong or switched-off one opens nothing
  const { default: handler } = await import('../api/router.js');
  const server = http.createServer((req, res) => { const u = new URL(req.url, 'http://x'); req.query = { ...Object.fromEntries(u.searchParams), __p: u.pathname.replace(/^\/api\//, '') }; handler(req, res); }).listen(0);
  try {
    const get = async (p, token) => { const r = await fetch(`http://localhost:${server.address().port}/api/${p}`, { headers: token ? { 'x-guest': token } : {} }); return [r.status, await r.json()]; };
    assert.deepEqual([(await get('guest', A))[0], (await get('guest', A))[1].name], [200, 'Ana']);
    assert.equal((await get('guest'))[0], 404);
    assert.equal((await get('guest', 'x'.repeat(32)))[0], 404);
    for (const p of ['lab/brain/guests', 'lab/brain', 'media', 'posts', 'accounts', 'config']) assert.equal((await get(p, A))[0], 401, p);
    const seen = JSON.stringify((await get('guest', B))[1]);
    assert.ok(!/Guest Brand|OUR SECRET|token|"usual":\d/.test(seen), 'no usual number of ours');
    await gs.updateGuest(ana.id, { active: false });
    assert.equal((await get('guest', A))[0], 404);
    const again = await gs.updateGuest(ana.id, { active: true, new_link: true });
    assert.equal((await get('guest', A))[0], 404, 'the old link stays dead');
    assert.equal((await get('guest', tokenOf(again)))[1].reels.length, 1);
  } finally { server.close(); }

  // a restart in the middle of a test: carried on when the file is there, said when it is not
  const [cut] = await sql`insert into postroom.guest_reels (guest_id, title, consent) values (${ben.id}, 'Cut off', '{"use":true}') returning id`;
  const [lost] = await sql`insert into postroom.guest_reels (guest_id, title, consent, created_at) values (${ben.id}, 'Lost', '{"use":true}', now() - interval '1 hour') returning id`;
  fs.writeFileSync(path.join(UPLOADS, `${cut.id}.video`), MP4);
  await gs.resumeGuests(tools); await gs.idle();
  const st = Object.fromEntries((await sql`select title, status from postroom.guest_reels where id in ${sql([cut.id, lost.id])}`).map((r) => [r.title, r.status]));
  assert.deepEqual(st, { 'Cut off': 'ready', Lost: 'failed' });
  assert.equal((await gs.removeGuest(ben.id)).removed, 1);
  assert.equal((await sql`select 1 from postroom.guest_reels where guest_id = ${ben.id}`).length, 0, 'everything of theirs is deleted');
});

test('reels lent by others move the weights, but never the usual', async () => {
  const P = await import('../api/_lib/predictor.js');
  const rows = Array.from({ length: 12 }, (_, i) => ({ signals: { light: i % 2 ? 160 : 120 }, real: { skip: i % 2 ? 10 : 40 } }));
  const alone = P.predict(MODEL, { light: 120 }, []), taught = P.predict(MODEL, { light: 120 }, [], [{ usual: { light: 140 }, mids: { skip: 20 }, rows }]);
  assert.equal(taught.skip.usual, alone.skip.usual);
  assert.ok(taught.skip.value < alone.skip.value, 'brighter than usual now helps more');
  assert.deepEqual(P.predict(MODEL, { light: 100 }, [], []).skip, P.predict(MODEL, { light: 100 }, []).skip);
});
