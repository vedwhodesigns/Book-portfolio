import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.ENCRYPTION_KEY = 'test-key';
process.env.APP_TIMEZONE = 'Asia/Kolkata';
const { zonedToUtc, parseWhen, encrypt, decrypt } = await import('../api/_lib/core.js');
const { chunkPlan } = await import('../api/_lib/platforms/tiktok.js');
const { PLATFORMS } = await import('../api/_lib/platforms/index.js');
const { videoDescription, videoTitle } = await import('../api/_lib/platforms/youtube.js');

const vid = (o = {}) => ({ id: 'v', kind: 'video', content_type: 'video/mp4', width: 1080, height: 1920, duration_s: 30, size_bytes: 20e6, filename: 'a.mp4', ...o });
const img = (o = {}) => ({ id: 'i', kind: 'image', content_type: 'image/jpeg', width: 1080, height: 1350, size_bytes: 1e6, filename: 'a.jpg', ...o });

test('wall-clock times convert using the app timezone', () => {
  assert.equal(zonedToUtc('2026-11-20T18:30', 'Asia/Kolkata').toISOString(), '2026-11-20T13:00:00.000Z');
  assert.equal(zonedToUtc('2026-07-01T09:00', 'America/New_York').toISOString(), '2026-07-01T13:00:00.000Z');
  assert.equal(zonedToUtc('2026-01-01T09:00', 'America/New_York').toISOString(), '2026-01-01T14:00:00.000Z');
  assert.equal(parseWhen('2030-01-01T10:00:00Z').toISOString(), '2030-01-01T10:00:00.000Z');
  assert.throws(() => parseWhen('2020-01-01T10:00'), /past/);
  assert.throws(() => parseWhen('next tuesday'), /Couldn't read/);
});

test('tokens round-trip through encryption and v1 values are rejected', () => {
  const e = encrypt('secret-token');
  assert.notEqual(e, 'secret-token');
  assert.equal(decrypt(e), 'secret-token');
  assert.equal(decrypt('legacy:abc'), null);
  assert.equal(decrypt(`${e.slice(0, -3)}xyz`), null);
});

test('TikTok chunk plans follow the 5–64 MB rules', () => {
  assert.deepEqual(chunkPlan(3e6), { chunk_size: 3e6, total_chunk_count: 1 });
  const mb = 1024 * 1024;
  const p = chunkPlan(250 * mb + 123);
  assert.equal(p.chunk_size, 10 * mb);
  assert.equal(p.total_chunk_count, 25);
  const last = 250 * mb + 123 - 24 * p.chunk_size;
  assert.ok(last <= 128 * mb && last >= 5 * mb);
  const huge = chunkPlan(20000 * mb);
  assert.ok(huge.total_chunk_count <= 1000 && huge.chunk_size <= 64 * mb);
});

test('Instagram validation', () => {
  const ig = PLATFORMS.instagram;
  assert.equal(ig.defaultKind([vid()]), 'reel');
  assert.equal(ig.defaultKind([img(), img()]), 'carousel');
  assert.deepEqual(ig.validate({ kind: 'reel', caption: 'hi #a', media: [vid()] }).errors, []);
  assert.match(ig.validate({ kind: 'reel', caption: '', media: [vid({ duration_s: 2 })] }).errors[0], /3s–15m/);
  assert.match(ig.validate({ kind: 'image', caption: '', media: [img({ width: 1000, height: 2000 })] }).errors[0], /4:5/);
  assert.match(ig.validate({ kind: 'carousel', caption: '', media: [img()] }).errors[0], /2–20/);
  const tags = Array.from({ length: 31 }, (_, i) => `#t${i}`).join(' ');
  assert.ok(ig.validate({ kind: 'reel', caption: tags, media: [vid()] }).errors.some((e) => /30/.test(e)));
});

test('YouTube validation and metadata', () => {
  const yt = PLATFORMS.youtube;
  assert.equal(yt.defaultKind([vid()]), 'short');
  assert.equal(yt.defaultKind([vid({ width: 1920, height: 1080, duration_s: 600 })]), 'video');
  const ok = yt.validate({ kind: 'short', caption: 'My title\nmore', media: [vid()], options: { privacy: 'public', made_for_kids: false } });
  assert.deepEqual(ok.errors, []);
  assert.ok(ok.warnings.some((w) => /private/.test(w)), 'warns about unaudited private uploads');
  assert.ok(yt.validate({ kind: 'short', caption: 'x', media: [vid({ duration_s: 200 })], options: { made_for_kids: false } }).errors.some((e) => /3 minutes/.test(e)));
  assert.ok(yt.validate({ kind: 'video', caption: 'x', media: [vid()], options: {} }).errors.some((e) => /kids/.test(e)));
  assert.ok(yt.validate({ kind: 'video', caption: 'a <b>', media: [vid()], options: { made_for_kids: false } }).errors.some((e) => /< or >/.test(e)));
  assert.equal(videoTitle({ title: '', caption: '\n  First line here\nsecond' }), 'First line here');
  assert.match(videoDescription({ kind: 'short', caption: 'hello' }), /#Shorts$/);
  assert.equal(videoDescription({ kind: 'short', caption: 'hello #shorts' }), 'hello #shorts');
});

test('TikTok validation', () => {
  const tt = PLATFORMS.tiktok;
  assert.ok(tt.validate({ caption: '', media: [vid()], options: { mode: 'direct' } }).errors.some((e) => /who can see/.test(e)));
  assert.deepEqual(tt.validate({ caption: '', media: [vid()], options: { mode: 'direct', privacy_level: 'SELF_ONLY' } }).errors, []);
  assert.deepEqual(tt.validate({ caption: '', media: [vid()], options: { mode: 'inbox' } }).errors, []);
  assert.ok(tt.validate({ caption: '', media: [img()], options: { mode: 'inbox' } }).errors.length);
  assert.ok(tt.validate({ caption: '', media: [vid()], options: { mode: 'direct', privacy_level: 'SELF_ONLY', brand_content: true } }).errors.some((e) => /Branded/.test(e)));
});

test('Video Lab: link types, captions to text, frame times, measuring a real file', async () => {
  const { classify, vttToText, frameTimes, measure } = await import('../cli/grab.mjs');
  assert.deepEqual(classify('https://www.youtube.com/shorts/abc'), { kind: 'video', platform: 'youtube' });
  assert.deepEqual(classify('https://youtu.be/x'), { kind: 'video', platform: 'youtube' });
  assert.deepEqual(classify('https://www.youtube.com/@xqcow/shorts'), { kind: 'channel', platform: 'youtube', handle: '@xqcow' });
  assert.deepEqual(classify('https://www.instagram.com/reel/Cabc/'), { kind: 'video', platform: 'instagram' });
  assert.deepEqual(classify('https://www.instagram.com/watchthewhyside/'), { kind: 'channel', platform: 'instagram', handle: 'watchthewhyside' });
  assert.equal(classify('not a link').kind, 'bad');
  assert.equal(vttToText('WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nHello <c>world</c>\n\n00:00:01.500 --> 00:00:03.000\nHello world\nnext\n\n00:01:05.000 --> 00:01:06.000\nlater'), '[00:00] Hello world\n[00:01] next\n[01:05] later');
  const t = frameTimes({ duration_seconds: 9, cuts: [2, 3.5, 6.5] });
  assert.equal(t.hook.length, 12);
  assert.deepEqual(t.shots, [1, 2.8, 5, 7.8]);
  assert.equal(t.overview.length, 16);
  // a real 9 s file: cuts at 2, 3.5, 6.5 s and silence for the first second
  const { spawnSync } = await import('node:child_process');
  if (spawnSync('ffmpeg', ['-version']).status !== 0) return;
  const f = '/tmp/postroom-lab-test.mp4';
  spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=red:s=360x640:d=2', '-f', 'lavfi', '-i', 'color=blue:s=360x640:d=1.5', '-f', 'lavfi', '-i', 'testsrc2=s=360x640:d=3', '-f', 'lavfi', '-i', 'color=green:s=360x640:d=2.5', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono:d=1', '-f', 'lavfi', '-i', 'sine=f=440:d=8:r=44100',
    '-filter_complex', '[0][1][2][3]concat=n=4:v=1:a=0[v];[4][5]concat=n=2:v=0:a=1[a]', '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', f]);
  const m = measure(f);
  assert.deepEqual(m.cuts, [2, 3.5, 6.5]);
  assert.equal(m.shot_count, 4);
  assert.equal(m.first_sound_seconds, 1);
  assert.equal(m.vertical, true);
  // every second as a 4×3 sheet of 12 frames, and motion per second
  const { secondSheets, motionCurve } = await import('../cli/grab.mjs');
  const fs = await import('node:fs');
  const dir = fs.mkdtempSync('/tmp/postroom-lab-');
  const sheets = secondSheets(f, dir, m);
  assert.equal(sheets.length, Math.ceil(m.duration_seconds - 0.04));
  assert.deepEqual([sheets[0].start, sheets[0].end, sheets[0].fps], [0, 1, 12]);
  assert.ok(sheets.every((x) => fs.existsSync(x.file)));
  const mo = motionCurve(f);
  assert.ok(mo.length >= 8);
  assert.ok(mo[2] > mo[0], 'the cut at 2 s shows up as motion');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('Video Lab: 12 fps sheet plan, motion parsing, channel names', async () => {
  const { sheetPlan, parseMotion, matchBrand, findEarshot } = await import('../cli/grab.mjs');
  // earshot found on PATH, else via python -m earshot, else null
  assert.deepEqual(findEarshot({ env: {}, works: (b) => b === 'earshot' }), ['earshot', []]);
  assert.deepEqual(findEarshot({ env: {}, works: (b, a) => b === 'python' && a[1] === 'earshot' }), ['python', ['-m', 'earshot']]);
  assert.equal(findEarshot({ env: {}, works: () => false }), null);
  const { findPyTool } = await import('../cli/grab.mjs');
  assert.deepEqual(findPyTool('whisper', { env: {}, works: (b, a) => b === 'py' && a[1] === 'whisper' }), ['py', ['-m', 'whisper']]);
  assert.equal(sheetPlan(45.5).length, 46);
  assert.ok(sheetPlan(180).every((x) => x.fps === 12));
  const long = sheetPlan(200);
  assert.equal(long.filter((x) => x.fps === 12).length, 60, 'past 3 minutes: first minute at 12 fps');
  assert.deepEqual(long.filter((x) => x.fps === 1)[0], { start: 60, end: 72, fps: 1 });
  assert.deepEqual(parseMotion('pts_time:0\nlavfi.scene_score=0.2\npts_time:0.5\nlavfi.scene_score=0.4\npts_time:1.2\nlavfi.scene_score=0.1'), [0.3, 0.1]);
  const names = ['BONBEC', 'Bharat in 8bit', 'How It Clicks', 'The Crime Archives'];
  assert.equal(matchBrand('curious in 8bit', names), 'Bharat in 8bit');
  assert.equal(matchBrand('C8', names), 'Bharat in 8bit');
  assert.equal(matchBrand('tca', names), 'The Crime Archives');
  assert.equal(matchBrand('bonbec', names), 'BONBEC');
  assert.equal(matchBrand('', names), null);
  assert.equal(matchBrand('nope', names), null);
});

test('PC host: yt-dlp JSON is reduced to what Video Lab needs', async () => {
  process.env.DATABASE_URL ||= 'postgres://x';
  const { pickInfo } = await import('../api/_lib/labjobs.js');
  const info = pickInfo({ id: 'v1', extractor_key: 'Youtube', title: 'T', formats: [
    { format_id: '18', url: 'https://g/18', protocol: 'https', vcodec: 'avc1', acodec: 'mp4a', height: 360 },
    { format_id: 'hls', url: 'https://g/m3u8', protocol: 'm3u8_native', vcodec: 'avc1', acodec: 'mp4a', height: 720 },
  ], subtitles: { fr: [{ ext: 'vtt', url: 'https://g/fr' }] }, automatic_captions: { en: [{ ext: 'json3', url: 'x' }, { ext: 'vtt', url: 'https://g/en' }] } });
  assert.deepEqual(info.formats.map((f) => f.format_id), ['18']);
  assert.deepEqual(info.subtitles, { en: 'https://g/en' });
  assert.equal(info.title, 'T');
  assert.equal(pickInfo({ _type: 'playlist', entries: [null, { id: 'e1' }] }).id, 'e1');
});

test('comment replies: no hearts, no "bro"-style words, never long (owner, 22 Dec 2026)', async () => {
  const { cleanReply, lengthMix, replyPrompt } = await import('../api/_lib/commentreplies.js');
  assert.equal(cleanReply('Number 1 bilkul right bro ❤️ 2 aur 3 ka guess bhi batao?'), 'Number 1 bilkul right. 2 aur 3 ka guess bhi batao?');
  assert.equal(cleanReply('Bro, sahi hai'), 'Sahi hai');
  assert.equal(cleanReply('Sahi jawab bhai! 💯'), 'Sahi jawab! 💯');
  assert.equal(cleanReply('Thank you yaar ❤️!'), 'Thank you!');
  assert.equal(cleanReply('Perfect 😍'), 'Perfect');
  assert.equal(cleanReply('Brotherhood strong'), 'Brotherhood strong', 'real words stay');
  const long = cleanReply('Ekdum sahi jawab! Garib Rath, Tejas aur Duronto teeno sahi hain aur aapne bahut dhyan se dekha hai video ko, kamaal ka observation hai yeh sach mein');
  assert.equal(long, 'Ekdum sahi jawab!', 'a long reply keeps its first whole sentences');
  const mix = lengthMix(12);
  assert.ok(mix.filter((x) => x === 'tiny' || x === 'short').length >= 8, 'mostly short');
  assert.ok(mix.includes('longer'), 'some a little longer');
  const p = replyPrompt('Bharat in 8bit', '', [{ ref: 'C1', platform: 'instagram', username: 'a', text: 'Tejas, Duronto, Garib Rath', length: 'tiny' }]);
  assert.match(p, /right in any order/);
  assert.match(p, /never use bro/i);
  assert.match(p, /Never use a heart emoji/);
  assert.doesNotMatch(p, /Nahi bro/);
});

test('comment replies: a real question gets a proper answer, everything else stays short (owner, 26 Dec 2026)', async () => {
  const { cleanReply, replyPrompt } = await import('../api/_lib/commentreplies.js');
  const answer = 'Mark 2 medium-weight jet hai, iske liye ek hi 98 kN engine plan hua hai. Do engine matlab zyada vazan, fuel, kharcha aur maintenance. Twin engine wala Indian jet alag hai: AMCA.';
  assert.equal(cleanReply(answer, 300), answer, 'a full answer is kept whole');
  assert.ok(cleanReply(answer).length <= 110, 'the same text on a guess or praise is still cut short');
  assert.ok(cleanReply(`${answer} ${answer} ${answer}`, 300).length <= 320, 'an answer has a limit too');
  assert.equal(cleanReply('Kaveri 72 kN tak pahuncha bhai ❤️', 300), 'Kaveri 72 kN tak pahuncha', 'no hearts or "bhai" in answers either');
  assert.equal(cleanReply('-40 degree par bhi chalta hai', 300), '-40 degree par bhi chalta hai', 'a minus sign before a number stays');
  assert.equal(cleanReply('- Sahi jawab!'), 'Sahi jawab!', 'a stray dash still goes');
  const p = replyPrompt('Bharat in 8bit', '', [{ ref: 'C1', platform: 'instagram', username: 'a', text: 'Why not twin engine?', length: 'tiny' }]);
  assert.match(p, /REAL QUESTIONS/);
  assert.match(p, /under 300 characters/);
  assert.match(p, /a quiz answer is never given away/);
});

test('comment replies: a reply never lands on the wrong comment', async () => {
  const { commentFor } = await import('../api/_lib/commentreplies.js');
  const list = [{ id: 1, text: 'M = Mail?' }, { id: 2, text: 'nice video' }, { id: 3, text: '3E economy hai na, sahi bola kya maine' }, { id: 4, text: '🔥🔥' }, { id: 5, text: null }, { id: 6, text: 'Economy' }, { id: 7, text: 'Economy' }];
  const at = (ref, to) => commentFor(list, { ref, to })?.id;
  assert.equal(at('C2', 'nice video'), 2);
  assert.equal(at('C3', '3E economy hai na, sahi bola'), 3, 'only the first words are copied');
  assert.equal(at('C2', '3E economy hai na'), 3, 'a shifted reply goes to the comment it answers');
  assert.equal(at('C4', '🔥🔥'), 4);
  assert.equal(at('C5', ''), 5, 'a comment without text');
  assert.equal(at('C7', 'economy'), 7, 'the same words twice: the number decides');
  assert.equal(at('C1', 'something else'), undefined, 'no match: nothing is saved');
  assert.equal(at('C1', 'Economy'), undefined, 'could be two people: nothing is saved');
  assert.equal(at('C1', undefined), 1);
});

test('videos: the same reel is matched across apps by its first line, never two posts of one account', async () => {
  const { titleKey, videoTitle: shown, groupVideos } = await import('../api/_lib/videos.js');
  assert.equal(titleKey('Red signal par bhi train kyun? 🚦🇮🇳 | (3D Animation)\n\nmore'), titleKey('Red signal par bhi train kyun?  | 3D Explained #shorts'));
  assert.equal(shown('भारत का मिसाइल क्यों? 🚀 | (3D Explained) #india'), 'भारत का मिसाइल क्यों? 🚀');
  const P = (id, platform, caption, at, x = {}) => ({ id, platform, account_id: platform, external_id: `e${id}`, brand: 'B', caption, published_at: at, ...x });
  const line = 'Indian trains itne colours mein kyun?';
  const g = groupVideos([
    P('1', 'instagram', line, '2026-12-22T04:41Z'), P('2', 'facebook', `${line} 🚆`, '2026-12-22T04:46Z'), P('7', 'youtube', 'Other words', '2026-12-22T04:41Z', { title: `${line} #shorts` }),
    P('3', 'instagram', line, '2026-12-22T09:00Z'), // posted twice on one account: two posts
    P('4', 'youtube', line, '2027-01-20T04:41Z'), // a month later: a new post
    P('5', 'instagram', 'Brownies.', '2026-12-22T04:41Z'), P('6', 'youtube', 'Brownies.', '2026-12-22T04:41Z'), // says nothing
  ]);
  const of = (id) => g.find((v) => v.ids.includes(id)).ids.join('+');
  assert.equal(of('4'), '4'); assert.equal(of('5'), '5'); assert.equal(of('6'), '6');
  assert.deepEqual(of('2').split('+').sort(), ['1', '2', '7'], 'the Facebook copy joins the closest one');
  assert.equal(of('3'), '3');
});

test('watch curves: Facebook steps are shares of the length, points land on whole seconds, the read-out finds the half and the middle drop', async () => {
  const { facebookCurve, curvePoints, readCurve } = await import('../api/_lib/watch.js');
  assert.deepEqual(facebookCurve({ 0: 1, 1: 0.9, 2: 0.8, 3: 0.7, 20: 0.5 }).at(-1), [0.5, 0.5], 'a curve that stops early does not stretch to the end');
  assert.equal(facebookCurve({}), null); assert.equal(facebookCurve(null), null); assert.equal(facebookCurve({ 0: 1 }), null);
  const line = [[0, 1], [0.5, 1], [0.55, 0.6], [1, 0.4]];
  const p = curvePoints(line, 40);
  assert.deepEqual([p.length, p[0], p[20], p[22], p.at(-1)], [41, [0, 100], [20, 100], [22, 60], [40, 40]]);
  assert.deepEqual(readCurve(p), { half_at: 31, drop: { from: 20, to: 21, points: 20 } });
  assert.equal(curvePoints(line, null).length, 101, 'no length: 0 to 100%');
  assert.ok(curvePoints(line, 900).length <= 181, 'a long video stays small');
  assert.equal(curvePoints([], 40), null); assert.equal(curvePoints(null, 40), null);
  assert.deepEqual(readCurve([[0, 100], [10, 99], [20, 98]]), { half_at: null, drop: null });
});

test('the saved caption leaves out the "Previous video" line Postroom adds', async () => {
  const { savedCaption } = await import('../api/_lib/livepost.js');
  assert.equal(savedCaption('Hello\r\n\r\n▶ Previous video: One https://youtu.be/1\r\n\r\n#shorts'), 'Hello\n\n#shorts');
  assert.equal(savedCaption(null), '');
});

test('follower hours: Meta counts them in US Pacific time; India reads them 13.5 h later in winter, 12.5 h in summer', async () => {
  const { hoursHere } = await import('../api/_lib/insights.js');
  const real = [1264, 1217, 1173, 1200, 1233, 1261, 1239, 1301, 1263, 1206, 941, 640, 400, 260, 204, 213, 313, 552, 855, 1021, 1071, 1099, 1133, 1147];
  const h = hoursHere(real, new Date('2026-12-29T12:00:00Z'), 'Asia/Kolkata');
  assert.ok([20, 21].includes(h.indexOf(Math.max(...h))), 'busiest around 9 pm');
  assert.ok([3, 4].includes(h.indexOf(Math.min(...h))), 'quietest around 4 am');
  assert.equal(h[18], Math.round((1233 + 1261) / 2));
  const one = Array(24).fill(0); one[0] = 100;
  const at = (d) => hoursHere(one, new Date(d), 'Asia/Kolkata').map((v, i) => [i, v]).filter((x) => x[1]);
  assert.deepEqual(at('2026-12-29T12:00:00Z'), [[13, 50], [14, 50]]);
  assert.deepEqual(at('2026-07-01T12:00:00Z'), [[12, 50], [13, 50]]);
});

test('text read back from a live post: dropped @ put back, our own #Shorts left out, nothing else touched', async () => {
  const { keepText } = await import('../api/_lib/livepost.js');
  assert.equal(keepText('Footage by nasa. Trains explained', 'Footage by @nasa. Trians explained'), 'Footage by @nasa. Trains explained');
  assert.equal(keepText('Hi bharat.in and nasafan', 'Hi @bharat.in'), 'Hi @bharat.in and nasafan');
  assert.equal(keepText('Hi @nasa', 'Hi @nasa'), 'Hi @nasa');
  assert.equal(keepText('No names now', 'Footage by @nasa'), 'No names now');
  assert.equal(keepText('New words\n\n#Shorts', 'My caption'), 'New words');
  assert.equal(keepText('New words\n\n#shorts', 'My caption\n\n#shorts'), 'New words\n\n#shorts');
});

test('one video stays one video after its first line is corrected on one app', async () => {
  const { groupVideos } = await import('../api/_lib/videos.js');
  const at = '2026-12-22T05:00:00Z';
  const fb = { id: 'f', account_id: 'F', platform: 'facebook', external_id: '1', caption: 'Why Indian trians have colours', published_at: at, brand: 'B' };
  const ig = { ...fb, id: 'i', account_id: 'I', platform: 'instagram', external_id: '2', caption: 'Why Indian trains have colours' };
  assert.equal(groupVideos([ig, fb]).length, 2);
  assert.equal(groupVideos([{ ...ig, first_text: { caption: fb.caption, title: null } }, fb]).length, 1);
});

test('lengths never read 0:60', async () => {
  const { fmtDur } = await import('../src/api.js');
  assert.deepEqual([59.7, 119.8, 59.13, 0, 21.4].map(fmtDur), ['1:00', '2:00', '0:59', '0:00', '0:21']);
});

test('algorithm brain: only the spoken words are taken from a brief, and the score is honest', async () => {
  const { spokenScript, score } = await import('../api/_lib/brain.js');
  assert.equal(spokenScript('SCRIPT: Tank ki gun. Do line.\nQUIZ ANSWER (private): 3\nFACTS: x'), 'Tank ki gun. Do line.');
  assert.equal(spokenScript('In short: x\n\nQUIZ, with the right answer: y\n\nWhat it says: Red signal par bhi.\n\nFacts: z'), 'Red signal par bhi.');
  assert.equal(spokenScript('Bank reel. FULL SCRIPT: Ek bank se.\n\nFACTS (as of): q'), 'Ek bank se.');
  assert.equal(spokenScript('only facts'), null);
  const g = (reach, skip) => ({ reach, skip, usual_skip: 30, usual_reach: 10, reach_low: 1, reach_high: reach * 2 });
  assert.equal(score([1, 2, 3].map((n) => ({ guess: g(n, 20), skip: 20, reach: n }))).enough, false);
  const wrong = score([1, 2, 3, 4, 5, 6].map((n) => ({ guess: g(10 - n, 20), skip: 40, reach: n })));
  assert.deepEqual([wrong.reach_pairs, wrong.hook_right, wrong.skip_miss, wrong.skip_miss_usual], [0, 0, 20, 10]);
  assert.equal(score([1, 2, 3, 4, 5, 6].map((n) => ({ guess: g(5, 20), skip: 40 + n, reach: n }))).skip_pairs, 50, 'the same guess for every reel is a coin toss');
});

test('algorithm brain: watch time follows the length of the reel when every length is known', async () => {
  const { watchGuess } = await import('../api/_lib/brain.js');
  const like = [{ watch: 30, length_s: 60 }, { watch: 20, length_s: 40 }]; // both watched to half
  assert.equal(watchGuess(50, like, 120), 55);
  assert.equal(watchGuess(12, like, 20), 11);
  assert.equal(watchGuess(27, like, null), 26, 'no length: plain seconds');
  assert.equal(watchGuess(27, [{ watch: 30, length_s: null }], 120), 28.5);
  assert.equal(watchGuess(27, [], 120), 27);
  assert.equal(watchGuess(27, [{ watch: null, length_s: 50 }], 120), 27);
});

test('the predictor: colours, light, cuts and pauses are measured from the pictures and the sound', async () => {
  const s = await import('../api/_lib/signals.js');
  const plain = (r, g, b) => { const p = Buffer.alloc(54 * 96 * 3); for (let i = 0; i < p.length; i += 3) { p[i] = r; p[i + 1] = g; p[i + 2] = b; } return s.look(p); };
  const red = plain(220, 20, 20), blue = plain(20, 20, 220), dark = plain(5, 5, 5);
  assert.ok(red.colour > 30 && dark.colour < 1 && dark.light < 6 && red.warm > 0 && blue.warm < 0);
  assert.equal(Math.round(s.colourChange(red, blue) * 1e6), 1e6);
  assert.equal(s.colourChange(red, red), 0);
  // 20 seconds: red, then blue from second 8 on
  const frames = Array.from({ length: 160 }, (_, i) => (i < 64 ? red : blue)), diff = Array.from({ length: 159 }, (_, i) => (i === 63 ? 130 : 0.5));
  const m = s.summary(frames, diff, [-20, -20, -60, -60, -60, -20, -20, -20]);
  assert.deepEqual([m.cuts, m.signals.cuts10, m.signals.pause, m.seconds.length, m.seconds[8].cut], [[8], 0.5, 1.5, 20, true]);
  assert.deepEqual(m.stills, [{ from: 8, to: 20 }, { from: 0, to: 8 }]);
  const v = s.readVoice(Array(40).fill(-20));
  assert.deepEqual([v.kind, v.signals.dur, v.seconds.length], ['voice', 20, 20]);
  assert.throws(() => s.readVoice([]), /No sound/);
  const t = s.readScript('Kya 5 rupaye ka ticket 26 lakh ka hai? Haan. Chaliye samajhte hain kaise.', 6);
  assert.deepEqual([t.words, t.wpm, t.numbers, t.number_open, t.asks_open], [14, 140, 2, 1, 1]);
  assert.deepEqual(s.readScript('hi'), {});
  const c = s.readCaption('Kaise?\nComment karo 👇 #a #b');
  assert.deepEqual([c.cap_first, c.cap_asks, c.cap_tags, c.cap_emoji, c.cap_comment], [6, 1, 2, 1, 1]);
});

test('the predictor: usual result moved by what is different, and our own new reels change the weights', async () => {
  const P = await import('../api/_lib/predictor.js');
  assert.deepEqual(P.solve([[4, 2], [2, 3]], [8, 7]).map((x) => Math.round(x * 1000) / 1000), [1.25, 1.5]);
  const m = P.checkModel({ features: [['light', 100, 10], ['cuts10', 2, 1]], weights: { skip: { light: -0.1 }, likes: { light: 0.05, cuts10: 0 } }, usual: { skip: 30, likes: 4 }, spread: { skip: 0.3, likes: 0.4 }, score: { mid: 0, sd: 0.2 }, trust: 5 });
  const usual = P.predict(m, { light: 100 }, []), bright = P.predict(m, { light: 120 }, []), dark = P.predict(m, { light: 60 }, []);
  assert.deepEqual([usual.skip.value, usual.skip.better, P.scoreOf(m, usual)], [30, 0, 50]);
  assert.ok(Math.abs(bright.skip.value - 30 * Math.exp(-0.2)) < 1e-9 && bright.skip.better === 1 && P.scoreOf(m, bright) > 60);
  assert.ok(dark.skip.value > 30 && dark.skip.better === -1 && P.scoreOf(m, dark) < 40);
  assert.deepEqual([bright.skip.why[0].say, bright.skip.why[0].good, dark.skip.why[0].say], ['A bright reel', true, 'A dark reel']);
  assert.deepEqual(P.predict(m, {}, []).skip.value, 30, 'nothing measured = the usual');
  // on this page more cuts mean fewer skips: 12 reels teach it, although the start knew nothing about cuts
  const own = Array.from({ length: 12 }, (_, i) => ({ signals: { light: 100, cuts10: i % 2 ? 3 : 1 }, real: { skip: i % 2 ? 22 : 38 } }));
  const a = P.predict(m, { light: 100, cuts10: 3 }, own).skip.value, b = P.predict(m, { light: 100, cuts10: 1 }, own).skip.value;
  assert.ok(a < b - 2, `${a} should be clearly under ${b}`);
  const old = P.predict(m, { light: 100, cuts10: 3 }, own.map((r) => ({ ...r, fresh: false }))).skip;
  assert.equal(old.value, old.usual, 'reels the start was made from do not count twice');
  const L = P.checkModel({ features: [['dur', 60, 15]], weights: { watched: {} , skip: { dur: 0.01 } }, usual: { watched: 50, skip: 30 }, length: { watched: -0.33 } });
  assert.deepEqual([60, 120, 30].map((dur) => Math.round(P.predict(L, { dur }, []).watched.value)), [50, 40, 63], 'a long reel is watched to a smaller share');
  assert.deepEqual([P.predict(L, { dur: 120 }, []).watched.why[0].say, P.predict(L, { dur: 30 }, []).watched.why[0].say], ['A longer reel', 'A shorter reel']);
  assert.deepEqual(P.lessons(m).skip, { helps: ['A bright reel'], hurts: [] });
  assert.deepEqual(P.record([{ said: 20, real: 22, usual: 30 }, { said: 35, real: 25, usual: 30 }, { said: 40, real: 44, usual: 30 }]), { reels: 3, right: 2, pairs: 100 });
  for (const bad of [null, { features: [] }, { features: [['light', 1, 0]], weights: { skip: {} } }, { features: [['light', 1, 1]], weights: { fame: {} } }, { features: [['light', 1, 1]], weights: { skip: { other: 1 } } }]) assert.throws(() => P.checkModel(bad));
  const { WORDS } = P, { readSignals, brainSeconds, PLACES } = await import('../api/_lib/senses.js');
  const read = { beats: [{ s: 0, what: 'a' }, { s: 9, what: 'b' }], hook_type: 'question', hook_pull: 'danger or loss', topic: 'railway', first_answer_s: 5, asks_viewer: true, call: false, loops: true, feel: { known: 11, gap: 8, payoff: 9, first_frame: 4 }, first: { dark: 3, quiz: 1 } };
  const r = readSignals(read, 20);
  assert.deepEqual([r.r_known, r.q_dark, r.h_question, r.m_danger, r.t_rail, r.t_arms, r.r_beats, r.r_beat_gap, r.r_loop], [10, 3, 1, 1, 1, 0, 2, 10, 1]);
  assert.deepEqual([readSignals(read, 20, false).q_dark, readSignals(read, 20, false).r_first_frame, readSignals(read, 20, false).q_quiz], [undefined, undefined, 1], 'no picture questions without a picture');
  for (const k of Object.keys(r)) assert.ok(WORDS[k], `${k} has words for the page`);
  const quiet = { move: 0, colour: 0, light: 0, turn: 0, sound: 0, cut: false };
  const rows = brainSeconds({ seconds: Array.from({ length: 20 }, (_, i) => ({ ...quiet, sound: i < 10 ? 1 : 0, cut: i === 4 })), read, script: 'ek do teen char '.repeat(10), dur: 20 });
  assert.equal(rows.length, 20);
  const at = (i, k) => rows[i][PLACES.indexOf(k)];
  assert.ok(at(3, 'words') > 90 && at(15, 'words') === 0, 'words only where there is a voice');
  assert.ok(at(4, 'move') > at(3, 'move') && at(5, 'reward') > at(2, 'reward') && at(9, 'want') > at(8, 'want'));
});

test('the watch curve: skip first, then the lines that make people leave, next to the real one', async () => {
  const C = await import('../api/_lib/curve.js');
  const base = { base: -6, slow: 0, start: 3, filler: 1, ask: 1.5, follow: 2.5 };
  const say = (list) => list.flatMap(([s, t]) => t.split(' ').map((w, i) => [s + i * 0.3, w]));
  const words = say([[0, 'Is train ki ticket car se mehengi hai.'], [3.2, 'Sabse sasti local train paanch rupaye.'], [12, 'Chaliye, samajhte hain kaise.'], [20, 'Ek coach mein bahut seats hain.'], [30, 'Comment mein batao.'], [36, 'Follow kijiye.']]);
  const talk = C.talkOf({ words, dur: 40 });
  assert.deepEqual(talk.moments.map((m) => [m.kind, m.s]), [['filler', 12], ['ask', 30], ['follow', 36]]);
  assert.match(talk.second, /^Sabse sasti/);
  const c = C.curveOf(base, talk, 25);
  assert.deepEqual([c.points[0], c.points[3], c.points.length], [[0, 100], [3, 75], 41]);
  assert.ok(c.points.every((p, i) => !i || p[1] <= c.points[i - 1][1]), 'nobody comes back');
  assert.deepEqual(c.falls.map((f) => f.kind), ['second', 'filler', 'ask', 'follow']);
  assert.ok(c.falls.every((f, i) => !i || f.from >= c.falls[i - 1].to), 'nobody leaves twice');
  const plain = C.curveOf(base, C.talkOf({ words: words.filter(([s]) => s < 12 || s >= 14), dur: 40 }), 25);
  assert.ok(plain.points[15][1] > c.points[15][1], 'without the filler line more people stay');
  // a pasted script is spread over the length; without a script or a length there is no curve
  const pasted = C.talkOf({ script: words.map((w) => w[1]).join(' '), dur: 40 });
  assert.equal(pasted.timed, false); assert.equal(pasted.moments.at(-1).kind, 'follow');
  assert.equal(C.talkOf({ script: '', dur: 40 }), null); assert.equal(C.curveOf(base, null, 25), null); assert.equal(C.curveOf(null, talk, 25), null);
  // Facebook only counts people past 3 seconds: both start at 100 there
  const m = C.matchCurve(c.points, c.points.map(([x, y]) => [x, x < 3 ? 100 : (100 * y) / 75]));
  assert.ok(m.off < 0.2); assert.equal(m.worst[0], m.worst[1]); assert.equal(m.said[0][1], 100);
  assert.equal(C.matchCurve(c.points, [[0, 100], [3, 90]]), null);
  assert.throws(() => C.checkCurve({ base: 1 }), /slow/);
  assert.deepEqual(C.checkCurve({ ...base, notes: ['a'], secret: 1 }), { ...base, tested: null, notes: ['a'] });
});

test('forecast: one number from how past reels grew after the same age', async () => {
  const { forecast, viewsAt } = await import('../api/_lib/forecast.js');
  assert.equal(viewsAt([[0, 0], [10, 1000]], 5), 500); assert.equal(viewsAt([[2, 10], [4, 20]], 1), null); assert.equal(viewsAt([[2, 10], [4, 20]], 5), null);
  assert.equal(viewsAt([[1, 100], [2, 40], [3, 120]], 2), 100, 'a lower reading is a hiccup');
  const past = Array.from({ length: 9 }, (_, i) => [[1, 50], [10, 1000], [72, 1600 + i * 100]]);
  const f = forecast([[1, 100], [10, 5000]], past);
  assert.deepEqual([f.views, f.now, f.reels], [10000, 5000, 9]); assert.ok(f.off_times >= 1 && f.off_times < 1.3);
  assert.equal(forecast([[1, 100], [3, 400]], past).wait_h, 8, 'too early');
  assert.equal(forecast([[1, 100], [73, 400]], past), null, 'day 3 is over');
  assert.equal(forecast([[1, 100], [10, 5000]], past.slice(0, 7)), null, 'too few past reels'); assert.equal(forecast([], past), null);
  assert.equal(forecast([[1, 100], [10, 5000]], past.map((p) => [p[0], p[1], [72, 1000]])).views, 5000, 'never below what it already has');
});
