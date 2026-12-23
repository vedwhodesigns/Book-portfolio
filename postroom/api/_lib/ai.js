// "Write with Claude": per-platform captions, titles and hashtags.
// Optional — needs ANTHROPIC_API_KEY. Without it, Claude can still do this through the MCP endpoint.
import Anthropic from '@anthropic-ai/sdk';
import { jsonSchemaOutputFormat } from '@anthropic-ai/sdk/helpers/json-schema';
import { env, HttpError, db } from './core.js';
import { brandSummary } from './brand.js';
import { loadMedia } from './media.js';

const MODEL = () => env('CLAUDE_MODEL', 'claude-opus-5-5');
export const aiEnabled = () => !!env('ANTHROPIC_API_KEY');

const VARIANT = {
  type: 'object',
  additionalProperties: false,
  required: ['caption', 'hashtags'],
  properties: {
    title: { type: 'string', description: 'YouTube only: the video title, max 100 characters.' },
    caption: { type: 'string', description: 'The caption/description text, without the hashtags.' },
    hashtags: { type: 'array', items: { type: 'string' }, description: 'Hashtags without the # sign.' },
  },
};

const RULES = {
  instagram: 'Instagram: hook in the first line (it is cut off after ~125 chars), short paragraphs, a clear call to action, 3–5 focused hashtags.',
  youtube: 'YouTube: a searchable, curiosity-driven title of at most 70 characters (100 hard max) and a description whose first two lines summarise the video; 3–5 hashtags. For Shorts keep it brief.',
  tiktok: 'TikTok: one or two punchy lines in a conversational voice, a hook up front, 3–5 hashtags mixing niche and broad.',
};

export async function writeCaptions({ brief = '', platforms = [], media_id = null, tone = '', current = '', account_ids = [] }) {
  if (!aiEnabled()) throw new HttpError(400, 'Add ANTHROPIC_API_KEY in Vercel to use Write with Claude — or ask Claude through the MCP connector (Settings).');
  const list = [...new Set(platforms)].filter((p) => RULES[p]);
  if (!list.length) throw new HttpError(400, 'Pick at least one platform.');
  if (!brief.trim() && !current.trim() && !media_id) throw new HttpError(400, 'Describe the post, or pick the media first.');

  const schema = {
    type: 'object',
    additionalProperties: false,
    required: list,
    properties: Object.fromEntries(list.map((p) => [p, VARIANT])),
  };

  const brands = [];
  if (account_ids?.length) {
    const accts = await db()`select username, platform, brand from postroom.accounts where id = any(${account_ids}::uuid[])`;
    for (const a of accts) {
      const b = brandSummary(a);
      if (b) brands.push(`@${a.username} (${a.platform}):\n${b}`);
    }
  }
  const content = [];
  if (media_id) {
    const [m] = await loadMedia([media_id]);
    const img = m.kind === 'image' ? m.url : m.poster_url;
    if (img && /^https:/.test(img)) content.push({ type: 'image', source: { type: 'url', url: img } });
  }
  content.push({
    type: 'text',
    text: [
      `Write social posts for: ${list.join(', ')}.`,
      brief && `What the post is about:\n${brief}`,
      current && `Draft caption to improve (keep its meaning):\n${current}`,
      tone && `Tone: ${tone}`,
      brands.length && `Brand kits of the accounts this will be posted on (follow them: voice, sign-off, call to action; use their hashtag sets where they fit):\n\n${brands.join('\n\n')}`,
      content.length ? 'The attached image is the media (or a frame from the video).' : '',
      'Platform rules:',
      ...list.map((p) => `- ${RULES[p]}`),
      'Write in the same language as the brief. No emojis unless the brief uses them. Never invent facts that are not in the brief or visible in the media.',
    ].filter(Boolean).join('\n\n'),
  });

  const client = new Anthropic();
  const res = await client.beta.messages.parse({
    model: MODEL(),
    max_tokens: 4000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low', format: jsonSchemaOutputFormat(schema) },
    messages: [{ role: 'user', content }],
  });
  if (res.stop_reason === 'refusal') throw new HttpError(422, 'Claude declined to write this one. Try rephrasing the brief.');
  if (!res.parsed_output) throw new HttpError(502, 'Claude returned an unexpected answer. Try again.');
  const out = {};
  for (const p of list) {
    const v = res.parsed_output[p];
    const tags = (v.hashtags || []).map((t) => `#${String(t).replace(/^#/, '').replace(/\s+/g, '')}`).join(' ');
    out[p] = { title: p === 'youtube' ? (v.title || '').slice(0, 100) : undefined, caption: tags ? `${v.caption.trim()}\n\n${tags}` : v.caption.trim() };
  }
  return out;
}

/** Draft a reply to an Instagram DM thread. Saved as a draft; a person sends it. */
export async function draftDMReply({ thread, accountName, guidance = '' }) {
  if (!aiEnabled()) throw new HttpError(400, 'Add a Claude API key in Settings → Claude to draft replies here — or ask Claude through the connector.');
  const history = (thread.messages || []).slice(-20)
    .map((m) => `${m.direction === 'in' ? `@${thread.username || 'them'}` : `@${accountName} (us)`}: ${m.text || '[attachment]'}`).join('\n');
  if (!history) throw new HttpError(400, 'There are no messages to reply to yet.');
  const client = new Anthropic();
  const res = await client.beta.messages.create({
    model: MODEL(),
    max_tokens: 1500,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low' },
    system: `You draft Instagram DM replies for the account @${accountName}. Reply as that account: warm, brief (1–3 short sentences), in the same language as the other person. Never invent prices, dates, links or promises that aren't in the conversation or the guidance — if something is unknown, say you'll check. Output only the reply text.`,
    messages: [{ role: 'user', content: `Conversation so far:\n${history}\n\n${guidance ? `Guidance from the owner: ${guidance}\n\n` : ''}Write the next reply from @${accountName}.` }],
  });
  if (res.stop_reason === 'refusal') throw new HttpError(422, 'Claude declined to draft this one.');
  const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
  if (!text) throw new HttpError(502, 'Claude returned an empty draft. Try again.');
  return text.slice(0, 1000);
}

/**
 * A short X version of a post's caption: under 270 characters, the hook first, at most 2 hashtags, no links, same
 * language as the original. Without a Claude key the caption is just trimmed to fit.
 */
export async function xCaption({ caption = '', brand = {}, kind = 'reel' }) {
  if (!aiEnabled() || !caption.trim()) return null;
  const client = new Anthropic({ timeout: 45000, maxRetries: 1 }); // runs in the posting loop: never hold up the next post
  const res = await client.beta.messages.create({
    model: MODEL(),
    max_tokens: 1200,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low' },
    system: `You turn an Instagram caption into one X (Twitter) post for the brand "${brand.name || 'this account'}".
Rules (from X research, Dec 2026):
- Length: ${kind === 'reel' ? '80-200' : '60-160'} characters is the target; never over 270 (X counts emoji as 2).
- Line 1 is the hook, 70 characters or fewer and readable on its own: the most striking number, contrast or question from the caption. Never start with a hashtag, emoji or @.
- Then 1-2 short lines of fact taken only from the caption (never add facts, numbers or claims). Only sometimes (about one post in three) end with one specific question; otherwise end on the most surprising fact. Vary the shape from post to post. Never ask people to follow, like, repost or reply (no "RT if", "like karo agar", "follow karo"): X reads that as engagement bait.
- At most 3 line breaks. Same language as the caption; Hinglish in Roman script, proper nouns in English (BrahMos, DRDO, INS Vikrant).
- Hashtags: 0 or 1, at most 2, lowercase (the owner's rule for every channel), at the end; the subject's own tag beats a broad one (#brahmastra, #amul80, not #india #fyp). No links, no "link in bio", no @mentions.
- Keep every hedge the caption makes: a target, estimate or company claim stays one ("target", "company claim"); never call an illustration real footage.
- At most 2 emoji, only as markers (🇮🇳 🚀 📜). ${brand.donts ? `Brand don'ts: ${String(brand.donts).slice(0, 400)}` : ''}
- It is a ${kind === 'reel' ? 'video' : 'single image'} post. Output only the post text.`,
    messages: [{ role: 'user', content: `Instagram caption:\n${caption.slice(0, 4000)}` }],
  });
  if (res.stop_reason === 'refusal') return null;
  const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
  return text || null;
}
