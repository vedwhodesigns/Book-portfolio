// Trend alert (owner, 14 Dec 2026): "whatever gets trendy, we should focus on it ... if it's newsworthy for our
// channel (defence, entertainment, politics, India, geopolitics) we post it as a static" the same day, on X and
// Instagram. Every hour from 7 am to 11 pm India time Postroom reads India's X trends (trends24.in), looks up each new
// trend's latest headlines (Google News), and asks Claude which ones fit Bharat in 8bit. Each pick is a phone
// notification with what happened, a static idea and the sources to name in the caption.
// Cost: no Claude call at all when nothing new is trending; otherwise one short call (no web search).
import Anthropic from '@anthropic-ai/sdk';
import { jsonSchemaOutputFormat } from '@anthropic-ai/sdk/helpers/json-schema';
import { env, kvGet, kvSet } from './core.js';
import { notify } from './notify.js';

const MODEL = () => env('CLAUDE_MODEL', 'claude-opus-5-5');
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const IST_MIN = 330;
const SEEN_HOURS = 24;

const decode = (s) => String(s)
  .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).trim();

/** The newest snapshot on trends24.in: [{ name, count }] in rank order. */
export function parseTrends24(html) {
  const list = /<ol class=["']?trend-card__list["']?>([\s\S]*?)<\/ol>/.exec(html || '');
  if (!list) return [];
  const out = [];
  const seen = new Set();
  const re = /class=["']?trend-link["']?>([^<]+)<\/a>(?:<span class=["']?tweet-count["']? data-count=["']?(\d*)["']?)?/g;
  for (let m; (m = re.exec(list[1]));) {
    const name = decode(m[1]);
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push({ name, count: m[2] ? Number(m[2]) : null });
  }
  return out;
}

/** Latest headlines for a trend from Google News (India edition): [{ title, source, at }], newest 3 from the last 2 days. */
export function parseNewsRss(xml) {
  const items = [];
  for (const m of String(xml || '').matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const get = (tag) => { const r = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`).exec(m[1]); return r ? decode(r[1].replace(/<!\[CDATA\[|\]\]>/g, '')) : ''; };
    const source = get('source');
    let title = get('title');
    if (source && title.endsWith(` - ${source}`)) title = title.slice(0, -(source.length + 3));
    const at = get('pubDate') ? new Date(get('pubDate')) : null;
    items.push({ title, source, at: at && !Number.isNaN(at.getTime()) ? at.toISOString() : null });
  }
  const fresh = items.filter((i) => i.title && (!i.at || Date.now() - new Date(i.at).getTime() < 48 * 3600e3));
  return fresh.sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 3);
}

async function getText(url, fetchImpl) {
  const r = await fetchImpl(url, { headers: { 'user-agent': UA, accept: 'text/html,application/xml;q=0.9,*/*;q=0.8' }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}`);
  return r.text();
}

const PICK = {
  type: 'object',
  additionalProperties: false,
  required: ['trend', 'category', 'what', 'angle', 'sources'],
  properties: {
    trend: { type: 'string', description: 'The trend exactly as listed.' },
    category: { type: 'string', enum: ['defence', 'india', 'politics', 'geopolitics', 'entertainment', 'sports', 'business', 'science-tech'] },
    what: { type: 'string', description: 'One sentence on what happened, only from the headlines given.' },
    angle: { type: 'string', description: 'One line: the single static to make (the headline it would carry).' },
    sources: { type: 'array', items: { type: 'string' }, description: 'News outlets from the headlines, to name in the caption.' },
  },
};
const SCHEMA = { type: 'object', additionalProperties: false, required: ['picks'], properties: { picks: { type: 'array', items: PICK } } };

async function classify(trends, { brand = 'Bharat in 8bit' } = {}) {
  const client = new Anthropic({ timeout: 90000, maxRetries: 1 }); // the default waits 10 minutes, times retries
  const list = trends.map((t, i) => [
    `${i + 1}. ${t.name}${t.count ? ` (${t.count} posts)` : ''}`,
    ...(t.news.length ? t.news.map((n) => `   - ${n.title}${n.source ? ` (${n.source})` : ''}`) : ['   - no news headline found']),
  ].join('\n')).join('\n');
  const res = await client.beta.messages.parse({
    model: MODEL(),
    max_tokens: 4000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'low', format: jsonSchemaOutputFormat(SCHEMA) },
    system: `You pick trending topics for "${brand}", an Indian page that explains news about India: defence, politics, geopolitics, India's economy and science, and big entertainment and sports moments. The owner posts one news static (X and Instagram) the same day a fitting story trends.
Pick only trends that are real news a ${brand} follower would want explained, with at least one headline below that says what happened. Skip: brand or promotional campaigns, greetings and devotional tags, fan wars and abuse, celebrity gossip without news, and anything you can't tie to a headline. Pick at most 3, most newsworthy first; an empty list is a good answer.
Use only the headlines for "what" and "sources": never add facts, numbers or names that are not in them.`,
    messages: [{ role: 'user', content: `New trends in India on X right now, with their latest headlines:\n\n${list}` }],
  });
  if (res.stop_reason === 'refusal' || !res.parsed_output) return [];
  const names = new Set(trends.map((t) => t.name));
  return (res.parsed_output.picks || []).filter((p) => names.has(p.trend)).slice(0, 3);
}

/** Hourly check. Returns what it did; sends a notification per pick. */
export async function checkTrends({ fetchImpl = fetch, now = new Date(), force = false, picker = classify } = {}) {
  if (env('TREND_ALERTS') === 'off') return { skipped: 'switched off (TREND_ALERTS=off)' };
  const m = (Math.floor(now.getTime() / 60000) + IST_MIN) % 1440;
  if (!force && (m < 7 * 60 || m >= 23 * 60)) return { skipped: 'night (alerts run 7 am to 11 pm)' };
  if (!env('ANTHROPIC_API_KEY') && picker === classify) return { skipped: 'no Claude API key' };

  const trends = parseTrends24(await getText('https://trends24.in/india/', fetchImpl)).slice(0, 30);
  if (!trends.length) return { error: 'could not read the trend list' };
  const seen = (await kvGet('trends:seen')) || {};
  const cutoff = now.getTime() - SEEN_HOURS * 3600e3;
  for (const k of Object.keys(seen)) if (new Date(seen[k]).getTime() < cutoff) delete seen[k];
  const fresh = trends.filter((t) => !seen[t.name.toLowerCase()]).slice(0, 20);
  for (const t of trends) seen[t.name.toLowerCase()] ||= now.toISOString();
  await kvSet('trends:seen', seen);

  let picks = [];
  if (fresh.length) {
    for (let i = 0; i < fresh.length; i += 5) { // headlines, 5 at a time
      await Promise.all(fresh.slice(i, i + 5).map(async (t) => {
        const q = encodeURIComponent(t.name.replace(/^#/, ''));
        try { t.news = parseNewsRss(await getText(`https://news.google.com/rss/search?q=${q}&hl=en-IN&gl=IN&ceid=IN:en`, fetchImpl)); } catch { t.news = []; }
      }));
    }
    const withNews = fresh.filter((t) => t.news.length);
    if (withNews.length) picks = await picker(withNews);
  }

  const stamp = now.toISOString();
  const byName = Object.fromEntries(trends.map((t) => [t.name, t]));
  for (const p of picks) {
    const t = byName[p.trend] || {};
    const src = [...new Set(p.sources || [])].slice(0, 3).join(', ');
    await notify({
      kind: 'trend',
      title: `Trending: ${p.trend}${t.count ? ` (${t.count >= 1000 ? `${Math.round(t.count / 1000)}K` : t.count} posts)` : ''}`,
      body: `${p.what}\nStatic idea: ${p.angle}${src ? `\nSources: ${src}` : ''}`,
      url: '/#/alerts',
    });
  }
  const today = ((await kvGet('trends:picks')) || []).filter((p) => new Date(p.at).getTime() > cutoff);
  today.unshift(...picks.map((p) => ({ ...p, count: byName[p.trend]?.count ?? null, headlines: byName[p.trend]?.news || [], at: stamp })));
  await kvSet('trends:picks', today.slice(0, 40));
  await kvSet('trends:latest', { at: stamp, trends: trends.map((t) => ({ name: t.name, count: t.count })) });
  return { trends: trends.length, new: fresh.length, picks: picks.map((p) => p.trend) };
}

/** For Claude chats (MCP): the current India trend list and today's picks with their headlines. */
export async function trendReport() {
  return {
    latest: (await kvGet('trends:latest')) || null,
    picks_last_24h: (await kvGet('trends:picks')) || [],
    note: 'Trends from trends24.in (India, X). Picks are trends that fit Bharat in 8bit, with the headlines and outlets to cite. Check the story yourself before posting.',
  };
}
