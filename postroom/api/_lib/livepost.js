// Changing a post that is already live (owner, 29 Dec 2026: "postroom doesnt allow to re-edit the post after posted").
// YouTube lets apps change the title, description and tags. Instagram, Facebook and X don't let this app: there the new
// text is copied for you and the post opened, and Postroom's own copy follows what is really live.
// Only the owner, in the app, changes a live post: Claude can't (the same rule as Approve).
import { db, HttpError, logEvent } from './core.js';
import { accessToken } from './accounts.js';
import { igGet } from './platforms/instagram.js';
import { fbGet } from './platforms/facebook.js';
import { getText, setText, hasManageScope, textProblems, videoTitle } from './platforms/youtube.js';

const NAME = { instagram: 'Instagram', youtube: 'YouTube', facebook: 'Facebook', x: 'X', tiktok: 'TikTok' };
const HOW = {
  instagram: 'Instagram doesn\'t let other apps change a caption. Write it here, then paste it in Instagram: ⋯ → Edit.',
  facebook: 'Postroom can only read this Page. Write it here, then paste it on Facebook: ⋯ → Edit.',
  x: 'X only allows changes in its own app, for a short time after posting. Write it here, then paste it there.',
  tiktok: 'TikTok doesn\'t let other apps change a caption. Write it here, then paste it in TikTok.',
};
const PREVIOUS = /^▶ Previous video: .*$/gm; // added by Postroom when the video went out; not part of the caption

/** The description as Postroom keeps it, without the line it added itself. */
export const savedCaption = (text) => String(text || '').replace(/\r\n?/g, '\n').replace(PREVIOUS, '').replace(/\n{3,}/g, '\n\n').trim();
// Instagram leaves the @ out of captions it sends apps, and "#Shorts" is added on upload: neither is a change
const plain = (text) => savedCaption(text).replace(/\n*#shorts\s*$/i, '').replace(/@/g, '').replace(/[^\S\n]+/g, ' ').replace(/ ?\n ?/g, '\n').trim();

/** The live text as Postroom should keep it: the @ Instagram dropped is put back, and the "#Shorts" we added on upload stays out. */
export function keepText(text, before) {
  let out = savedCaption(text);
  if (!/#shorts\s*$/i.test(before || '')) out = out.replace(/\n+#shorts\s*$/i, '');
  for (const [, handle] of String(before || '').matchAll(/(?<![\w@.])@([\w.]*\w)/g)) {
    out = out.replace(new RegExp(`(?<![\\w@.#/])${handle.replace(/\./g, '\\.')}(?![\\w]|\\.\\w)`), `@${handle}`);
  }
  return out;
}
/** How the post first went out, kept once: the same video on another app is found by its first line. */
const firstText = (p) => ({ first_text: p.upload?.first_text || { caption: String(p.caption || '').slice(0, 400), title: p.title || null } });
const cleanTags = (tags) => [...new Set((Array.isArray(tags) ? tags : String(tags || '').split(',')).map((t) => String(t).trim().replace(/^#/, '')).filter(Boolean))];

/** Keep Postroom's copy the same as what is live (someone edited it in the platform's own app). */
export async function noteLive(p, { title = null, caption = null } = {}) {
  if (Date.now() - new Date(p.upload?.text_edited_at || 0) < 15 * 60e3) return null; // just edited here: the platform may still answer with the old text
  const set = {};
  if (caption && plain(caption) !== plain(p.caption)) set.caption = keepText(caption, p.caption);
  if (p.platform === 'youtube' && title && title.trim() !== videoTitle(p).trim()) set.title = title.trim();
  if (!Object.keys(set).length) return null;
  const [row] = await db()`update postroom.posts set ${db()(set)}, upload = coalesce(upload, '{}'::jsonb) || ${db().json(firstText(p))}, updated_at = now()
    where id = ${p.id} and status = 'published' and caption is not distinct from ${p.caption} and title is not distinct from ${p.title} returning id`;
  if (!row) return null;
  await logEvent({ postId: p.id, accountId: p.account_id, message: `The ${Object.keys(set).join(' and ')} was changed on ${NAME[p.platform]}; Postroom's copy now matches` });
  return set;
}

async function livePost(id) {
  const [p] = await db()`select * from postroom.posts where id = ${id}`;
  if (!p) throw new HttpError(404, 'Post not found.');
  if (p.status !== 'published' || !p.external_id) throw new HttpError(409, 'This post isn\'t live yet.');
  const [account] = await db()`select * from postroom.accounts where id = ${p.account_id}`;
  return { p, account };
}

/** The text that is live right now, and whether Postroom can change it. */
export async function liveText(id) {
  const { p, account } = await livePost(id);
  const out = { platform: p.platform, editable: false, title: p.title || '', caption: p.caption || '', tags: [], how: HOW[p.platform] || null };
  if (p.platform === 'youtube') {
    if (!hasManageScope(account)) return { ...out, how: 'Reconnect this channel (Accounts → Reconnect) to change its videos from here.' };
    const live = await getText({ token: await accessToken(account), videoId: p.external_id });
    await noteLive(p, { title: live.title, caption: live.description });
    return { ...out, editable: true, title: live.title, caption: live.description, tags: live.tags, how: null };
  }
  try {
    const caption = p.platform === 'instagram' ? (await igGet(p.external_id, await accessToken(account), { fields: 'caption' }, account)).caption
      : p.platform === 'facebook' ? (await fbGet(p.external_id, await accessToken(account), { fields: 'description' })).description : null;
    const changed = await noteLive(p, { caption });
    if (changed?.caption) out.caption = changed.caption;
  } catch { /* the saved copy will do */ }
  return out;
}

/** Change a live YouTube video's title, description or tags. `base` is the text the person started from. */
export async function editLive(id, { title, caption, tags, base = {} } = {}, { by = 'app' } = {}) {
  if (by !== 'app') throw new HttpError(403, 'Only the owner can change a live post: open it in Postroom → Edit.');
  const { p, account } = await livePost(id);
  if (p.platform !== 'youtube') throw new HttpError(400, HOW[p.platform] || 'This post can\'t be changed from here.');
  if (!hasManageScope(account)) throw new HttpError(400, 'Reconnect this channel (Accounts → Reconnect) to change its videos from here.');
  const next = {};
  if (title !== undefined) next.title = String(title || '').trim();
  if (caption !== undefined) next.description = String(caption || '').replace(/\r\n?/g, '\n');
  // tags nobody touched are left alone (they may be live with a # in front)
  if (tags !== undefined && !(base.tags && cleanTags(tags).join() === cleanTags(base.tags).join())) next.tags = cleanTags(tags);
  const problems = textProblems(next);
  if (problems.length) throw new HttpError(400, problems.join(' '));
  const r = await setText({ token: await accessToken(account), videoId: p.external_id, next, base: { title: base.title, description: base.caption, tags: base.tags } }).catch((e) => {
    // that wording is for posts waiting in the queue; nothing retries this one
    throw /retry automatically/i.test(e.message) ? new HttpError(503, 'YouTube\'s limit for today is used up, so nothing was changed. Copy your text and try again tomorrow.') : e;
  });
  if (r.conflict) throw new HttpError(409, `The ${r.conflict} was changed on YouTube after you opened this. Close Edit and open it again to see the new text.`);
  if (!r.changed.length) return { changed: [] };
  const caption2 = r.changed.includes('description') ? keepText(r.description, p.caption) : p.caption;
  await db()`update postroom.posts set title = ${r.title}, caption = ${caption2}, options = options || ${db().json({ tags: r.tags })},
      upload = coalesce(upload, '{}'::jsonb) || ${db().json({ text_edited_at: new Date().toISOString(), ...firstText(p) })}, updated_at = now()
    where id = ${id}`;
  await logEvent({ postId: id, accountId: p.account_id, message: `Changed on YouTube (${r.changed.join(', ')}) by ${by}` });
  return { changed: r.changed, title: r.title, caption: r.description, tags: r.tags };
}
