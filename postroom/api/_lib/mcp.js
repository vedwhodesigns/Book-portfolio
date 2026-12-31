// MCP server (Streamable HTTP, stateless JSON-RPC) so Claude can plan and manage posts.
// URL: {APP_URL}/api/mcp/{MCP_KEY}. Anything Claude schedules lands as a *plan* that you
// approve in the app, unless you set MCP_AUTO_APPROVE=true.
import { updateBrand } from './brand.js';
import * as planner from './planner.js';
import { send, body, env, localLabel, TZ, db, HttpError, kvGet } from './core.js';
import { listAccounts } from './accounts.js';
import { listMedia, importFromUrl } from './media.js';
import { checkTargets, summariseCheck, createPosts, listPosts, getPost, updatePost, schedulePost, cancelPost, listPlans, findAccount } from './posts.js';
import { overview } from './analytics.js';
import { KIND_LABEL } from './platforms/index.js';
import { listProjects, projectOverview, searchPosts, getResearchPost, lookupYoutube, lookupInstagram, inspirationBrief } from './research.js';
import * as inbox from './inbox.js';

const PROTOCOL = '2025-06-18';

const target = {
  type: 'object',
  properties: {
    account: { type: 'string', description: 'Account id, @username, or platform:username (e.g. youtube:mychannel).' },
    kind: { type: 'string', enum: ['image', 'carousel', 'reel', 'story', 'short', 'video'], description: 'Optional. Defaults: Instagram reel/image/carousel, YouTube short (≤3 min vertical) or video, X image or video.' },
    caption: { type: 'string', description: 'Overrides the shared caption for this account.' },
    title: { type: 'string', description: 'YouTube title (≤100 chars). Defaults to the caption\'s first line.' },
    scheduled_at: { type: 'string', description: 'Overrides the shared time for this account (or "next_slot").' },
    options: {
      type: 'object',
      description: 'Platform options. YouTube: {privacy: public|unlisted|private, made_for_kids: boolean (required), tags: string[], category_id (e.g. "22" People & Blogs, "24" Entertainment, "25" News & Politics, "27" Education, "28" Science & Technology), playlist_id, first_comment, synthetic: boolean (AI-altered content label), link_previous: boolean (adds the channel\'s previous video to the description and first comment), notify_subscribers: boolean, language: e.g. "en"}. TikTok: {mode: direct|inbox, privacy_level: PUBLIC_TO_EVERYONE|MUTUAL_FOLLOW_FRIENDS|FOLLOWER_OF_CREATOR|SELF_ONLY (required for direct), disable_comment, disable_duet, disable_stitch, brand_content, brand_organic, is_aigc}. Instagram: {share_to_feed: boolean (reels), collaborators: up to 3 usernames, user_tags: usernames to tag, alt_text (image) or alt_texts: {media_id: text} (carousel), audio_name (reels), thumb_offset_ms (reel cover frame), trial: "manual"|"auto" (trial reel), ai_generated: boolean, first_comment}.',
    },
    cover_media_id: { type: 'string', description: 'Optional image (library id) for this account only: Instagram reel cover (9:16, 1080×1920) or YouTube thumbnail (16:9, 1280×720; cropped/compressed automatically). Overrides the shared cover. For a reel cover frame instead, use options.thumb_offset_ms.' },
    media_ids: { type: 'array', items: { type: 'string' }, description: 'Optional: different media for this account only (e.g. a video for YouTube while Instagram gets images). YouTube only accepts videos.' },
  },
  required: ['account'],
};
const postInput = {
  media_ids: { type: 'array', items: { type: 'string' }, description: 'Media library ids, in order (carousel order).' },
  cover_media_id: { type: 'string', description: 'Optional image used as reel cover / YouTube thumbnail.' },
  idea_id: { type: 'string', description: 'Optional planner idea this post comes from; the idea moves to Scheduled, then Posted.' },
  about: { type: 'string', description: 'What the video says and shows, for the Claude that answers its comments and has not seen it. Always give this for a video: the full spoken script, the key facts with numbers, the quiz question with the right answer(s) and accepted spellings, and what a reply must not claim. Never shown in public.' },
  caption: { type: 'string', description: 'Shared caption used for every account unless overridden.' },
  title: { type: 'string', description: 'Shared YouTube title.' },
  scheduled_at: { type: 'string', description: `When to post: ISO time with offset, wall-clock "YYYY-MM-DDTHH:mm" in ${TZ()}, or "next_slot" for each account's next free posting slot.` },
  targets: { type: 'array', items: target, description: 'One entry per account to post to (cross-posting).' },
};

export const TOOLS = [
  { name: 'list_accounts', description: 'List connected Instagram, YouTube, Facebook Page and X accounts with status, counts, brand kit (tone, audience, sign-off, hashtag sets, dos/don\'ts, defaults) and posting slots. Always follow an account\'s brand kit when writing its captions.', inputSchema: { type: 'object', properties: { platform: { type: 'string', enum: ['instagram', 'youtube', 'tiktok'] } } } },
  {
    name: 'update_brand_kit',
    description: 'Save an account\'s brand kit and/or posting slots, as the user describes them. brand fields are merged into the existing kit. slots replace the existing slots.',
    inputSchema: {
      type: 'object',
      properties: {
        account: { type: 'string', description: 'Account id, @username or platform:username.' },
        brand: { type: 'object', description: '{ tone, audience, language, cta, signoff, dos, donts, notes, hashtag_sets: [{ name, tags: ["#a", "#b"] }], defaults: { category_id, playlist_id, privacy, ... } }' },
        slots: { type: 'array', items: { type: 'object', properties: { days: { type: 'array', items: { type: 'number' }, description: '1 = Monday … 7 = Sunday; omit for every day' }, time: { type: 'string', description: '"19:00" in the app time zone' } }, required: ['time'] } },
      },
      required: ['account'],
    },
  },
  { name: 'list_media', description: 'List the media library (newest first) with ids, type, size, dimensions and duration.', inputSchema: { type: 'object', properties: { limit: { type: 'number' } } } },
  { name: 'import_media', description: 'Download an image or video from a direct public URL into the media library.', inputSchema: { type: 'object', properties: { url: { type: 'string' }, filename: { type: 'string' } }, required: ['url'] } },
  { name: 'check_posts', description: 'Dry-run: check a cross-post against each platform\'s rules (lengths, formats, durations) without saving.', inputSchema: { type: 'object', properties: postInput, required: ['media_ids', 'targets'] } },
  {
    name: 'create_plan',
    description: 'Propose posts. They are saved as a plan the user approves in Postroom before anything is published. Use one entry in `posts` per piece of content; each can target several accounts.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Plan name, e.g. "Week of 24 Nov".' },
        note: { type: 'string', description: 'Why this plan — shown to the user.' },
        posts: { type: 'array', items: { type: 'object', properties: postInput, required: ['media_ids', 'targets', 'scheduled_at'] } },
      },
      required: ['title', 'posts'],
    },
  },
  { name: 'list_plans', description: 'List plans waiting for approval.', inputSchema: { type: 'object', properties: {} } },
  {
    name: 'list_posts',
    description: 'List posts in a time range (calendar), optionally filtered.',
    inputSchema: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' }, status: { type: 'string', description: 'Comma list: draft,scheduled,processing,published,failed,cancelled' }, platform: { type: 'string' } } },
  },
  { name: 'get_post', description: 'Get one post with its log, media and analytics history.', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
  {
    name: 'update_post',
    description: 'Edit a draft, scheduled or failed post (caption, title, time, options). A post that is already live can only be changed by the owner: in Postroom, open it → Edit (YouTube directly; for Instagram, Facebook and X it copies the text to paste in the app).',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, caption: { type: 'string' }, title: { type: 'string' }, scheduled_at: { type: 'string' }, options: { type: 'object' } }, required: ['id'] },
  },
  {
    name: 'schedule_post',
    description: 'Schedule a DRAFT post. It still only publishes once the user taps Approve in Postroom (their final yes; Claude cannot approve). Tell the user to approve it. By default every draft in the same cross-post (e.g. its Instagram and YouTube versions) is scheduled together. Use this instead of re-creating a post. To only change the time of an already-scheduled post, use update_post.',
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'Any one post id of the draft' }, scheduled_at: { type: 'string', description: 'Optional new time (ISO with offset, wall-clock "YYYY-MM-DDTHH:mm" in the app time zone, or "next_slot"); omit to keep the draft\'s time.' }, group: { type: 'boolean', description: 'Also schedule the other drafts of the same cross-post (default true).' } }, required: ['id'] },
  },
  { name: 'video_brief', description: 'What the comment-reply writer knows about one video (its script, facts, quiz answer). Pass about to set or replace it, also for a post that is already live; leave it out to read it. Use it whenever you planned a video without `about`, or a quiz answer or fact changes.', inputSchema: { type: 'object', properties: { post_id: { type: 'string' }, about: { type: 'string' } }, required: ['post_id'] } },
  { name: 'archive_post', description: 'Archive a published YouTube video (it becomes Private). Making it public again is only possible for the user, in the app. Instagram does not let apps archive posts: tell the user to archive those in the Instagram app (post → ⋯ → Archive). Only do this when the user asks.', inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'Postroom post id' }, undo: { type: 'boolean' } }, required: ['id'] } },
  { name: 'cancel_post', description: 'Cancel a draft, scheduled or failed post.', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
  {
    name: 'get_analytics',
    description: 'Views, likes, comments, shares per platform and account, top posts and best posting hours.',
    inputSchema: { type: 'object', properties: { days: { type: 'number' }, platform: { type: 'string' } } },
  },
  // ---- Research extension ----
  { name: 'research_projects', description: 'List research projects: Instagram niche/competitor research pushed from the ig-research toolkit, and YouTube channels looked up via the API.', inputSchema: { type: 'object', properties: {} } },
  { name: 'research_overview', description: 'One research project: stats, creator leaderboard (median views, top hook), which hook types perform best, common formats.', inputSchema: { type: 'object', properties: { project_id: { type: 'string' } }, required: ['project_id'] } },
  {
    name: 'research_search',
    description: 'Search researched posts (captions, transcripts, teardowns). Filter by creator, hook type or format; sort by views, likes, comments, recent, or pace (cuts per 10s).',
    inputSchema: { type: 'object', properties: { project_id: { type: 'string' }, q: { type: 'string' }, author: { type: 'string' }, hook_type: { type: 'string' }, format: { type: 'string' }, type: { type: 'string', enum: ['reel', 'image', 'short', 'video'] }, teardown_only: { type: 'boolean' }, sort: { type: 'string', enum: ['views', 'likes', 'comments', 'recent', 'pace'] }, limit: { type: 'number' } } },
  },
  { name: 'research_post', description: 'Full detail of one researched post: transcript, the full teardown (idea, hook, script beats, edit, sound, recipe) and measured pacing/loudness, plus an inspiration brief.', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
  { name: 'analyze_video', description: 'Video Lab: have Claude break down a video that was grabbed with "postroom.mjs grab <link>" for ONE of our channels. Reads the 12 fps frame sheets second by second, the earshot soundtrack analysis, the transcript and measured cuts/pacing, then writes learnings for scripting, visuals, music & sound, editing & pacing, hook and packaging, plus a next-video plan for that channel. Ask the user which channel first if they did not say. Returns `handoff` (Markdown to paste into that channel\'s chat). Takes 1–3 minutes.', inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'Research post id' }, brand: { type: 'string', description: 'Required: our channel, e.g. "Bharat in 8bit", "How It Clicks", "The Crime Archives", "BONBEC"' } }, required: ['id', 'brand'] } },
  { name: 'analyze_link', description: 'Video Lab in the cloud: download a reel, Short or video from its link (Instagram works; YouTube only when a proxy is set up) and have Claude analyse it for ONE of our channels: every second read at 12 fps, measured cuts/pacing/loudness, then learnings for scripting, visuals, music & sound, editing & pacing, hook and packaging plus a next-video plan. Nothing runs on the user\'s computer. Ask which channel first if the user did not say. Returns a job; it takes 2–5 minutes: call lab_job with its id to get the status and, when done, `handoff` (the report as Markdown).', inputSchema: { type: 'object', properties: { url: { type: 'string', description: 'The link (Instagram share text is fine)' }, brand: { type: 'string', description: 'Our channel: "Bharat in 8bit", "How It Clicks", "The Crime Archives" or "BONBEC"' } }, required: ['url', 'brand'] } },
  { name: 'lab_job', description: 'Status of a Video Lab link analysis (from analyze_link). When status is done, `handoff` holds the full report as Markdown; failed jobs say why in `error`. Without id: the latest 15 jobs.', inputSchema: { type: 'object', properties: { id: { type: 'string' } } } },
  { name: 'brand_learnings', description: 'START HERE before writing or reviewing a script, hook, caption or posting time. First `proven`: the tested rules from this channel\'s own numbers (watch curves, skip rate, follows), shared by every chat. Then everything Video Lab has learned for the channel (newest first), as Markdown: per analysed video, the learnings for scripting, visuals, music & sound, editing & pacing, hook and packaging, and the next-video plan. Use this in a channel\'s own chat to pull the latest learnings before planning or scripting.', inputSchema: { type: 'object', properties: { brand: { type: 'string' }, limit: { type: 'number', description: 'Max videos (default 10)' }, days: { type: 'number', description: 'Look back this many days (default 60)' }, save: { type: 'string', description: 'Replace the proven list with this text (Markdown, under 8,000 characters). Read the current one first and keep what still holds; add only what our own numbers show, with the numbers and how many reels they come from.' } }, required: ['brand'] } },
  { name: 'check_script', description: 'Algorithm brain: before a reel is posted, guess its skip rate in the first 3 seconds (and its reach) from the script and, with media_id, from the first seconds of the finished video (clearly more accurate with the video), learned from this channel\'s own past reels and their real numbers, plus where viewers may leave and 3 stronger first lines. The answer carries `score`: how often the brain has been right on past reels. Always tell the user that score with the guess; it is a warning light, not a promise. With media_id it also measures the whole video (colours, light, cuts, movement, sound) and gives `stats`: skip, watched %, reach, likes, comments, shares and saves with what moves each one, and `score` 0-100 (50 = the usual reel). Without script and media_id: the score and the guesses next to the real results. Takes up to a minute.', inputSchema: { type: 'object', properties: { brand: { type: 'string' }, script: { type: 'string', description: 'The full spoken script. With media_id it may be left out: the server writes it down from the voice.' }, caption: { type: 'string', description: 'The caption with hashtags, as it will be posted' }, title: { type: 'string', description: 'Title or first caption line' }, length_s: { type: 'number', description: 'Planned length in seconds' }, media_id: { type: 'string', description: 'The finished video in the media library (import_media / list_media)' }, media_ids: { type: 'array', items: { type: 'string' }, description: 'Instead of media_id: 2 or 3 versions with different openings; each is guessed and the lowest skip comes first' } }, required: ['brand'] } },
  { name: 'analyze_channel', description: 'Video Lab: have Claude analyse a whole researched channel/account (every post\'s numbers plus any video breakdowns): positioning, content pillars, what performs and flops, titles, hooks, formats, cadence and opportunities for our brands. Saved on the project (research_overview shows it).', inputSchema: { type: 'object', properties: { project_id: { type: 'string' }, brand: { type: 'string' } }, required: ['project_id'] } },
  { name: 'research_youtube_channel', description: 'Analyse any public YouTube channel (by @handle, URL or channel id) through the official API: subscribers and its latest videos with views/likes/comments. Saved as a research project.', inputSchema: { type: 'object', properties: { channel: { type: 'string' }, limit: { type: 'number' } }, required: ['channel'] } },
  { name: 'sync_posts', description: 'Bring in posts the user made directly in Instagram or YouTube (not through Postroom), with their stats, so analytics cover everything. Runs by itself every hour; use this to do it now.', inputSchema: { type: 'object', properties: { days: { type: 'number', description: 'How far back (default 60)' } } } },
  { name: 'research_instagram_account', description: 'Analyse any public Instagram Business/Creator account (by @username) through the official Business Discovery API: followers, its posts with likes/comments (newest first; set limit up to 1000 to reach its oldest posts), and its most-used hashtags with average engagement. Saved as a research project.', inputSchema: { type: 'object', properties: { username: { type: 'string' }, limit: { type: 'number' } }, required: ['username'] } },
  // ---- Planner: references, mood boards, ideas, series ----
  { name: 'plan_overview', description: 'Planning snapshot: brands (with their accounts), series (episodes, what comes next), ideas grouped by stage (idea → scripting → producing → ready → scheduled → posted), mood boards and reference counts. Start here when planning content.', inputSchema: { type: 'object', properties: { brand: { type: 'string', description: 'e.g. "The Crime Archives"' } } } },
  {
    name: 'save_reference',
    description: 'Save a reference to the planner library: a link (Instagram/YouTube/TikTok/web — title and thumbnail are fetched), a post found with the research tools (research_post_id), a colour, or a note. Set suggest=true when YOU are proposing it (it lands in "Suggested by Claude" for the owner to keep or discard); leave it false when the owner asked you to save it. Tags describe why it is useful: hook, pacing, edit, lighting, thumbnail, cover, caption, colour, font, sound, format, transition…',
    inputSchema: { type: 'object', properties: {
      url: { type: 'string' }, research_post_id: { type: 'string' }, note: { type: 'string', description: 'Why it is a good reference / what to take from it' },
      color: { type: 'string', description: 'Hex colour for a palette swatch' }, title: { type: 'string' }, brand: { type: 'string' },
      tags: { type: 'array', items: { type: 'string' } }, suggest: { type: 'boolean' }, board_id: { type: 'string', description: 'Also pin it on this mood board' }, idea_id: { type: 'string', description: 'Attach it to this idea' },
    } },
  },
  { name: 'list_references', description: 'Search the reference library (kept by default; status "suggested" for pending suggestions).', inputSchema: { type: 'object', properties: { brand: { type: 'string' }, tag: { type: 'string' }, q: { type: 'string' }, status: { type: 'string', enum: ['kept', 'suggested', 'all'] }, limit: { type: 'number' } } } },
  { name: 'create_board', description: 'Create a mood board (for a brand, a series or one idea).', inputSchema: { type: 'object', properties: { name: { type: 'string' }, brand: { type: 'string' }, description: { type: 'string' }, series_id: { type: 'string' }, idea_id: { type: 'string', description: 'Make this the idea\'s board' } }, required: ['name'] } },
  { name: 'get_board', description: 'Read a mood board and everything pinned on it.', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
  {
    name: 'add_to_board',
    description: 'Pin things on a mood board: saved references (ref_ids), a sticky note, a colour swatch, or a link.',
    inputSchema: { type: 'object', properties: { board_id: { type: 'string' }, ref_ids: { type: 'array', items: { type: 'string' } }, note: { type: 'string' }, color: { type: 'string' }, link: { type: 'string' } }, required: ['board_id'] },
  },
  { name: 'list_ideas', description: 'List ideas, optionally by brand, stage (comma-separated) or series.', inputSchema: { type: 'object', properties: { brand: { type: 'string' }, stage: { type: 'string' }, series_id: { type: 'string' }, q: { type: 'string' } } } },
  { name: 'get_idea', description: 'One idea with its hook, script notes, references, board and linked posts.', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
  {
    name: 'create_idea',
    description: 'File a new post idea in the pipeline. For a What Would You Do episode give choice_a/choice_b. Episode numbers fill in automatically within a series.',
    inputSchema: { type: 'object', properties: {
      title: { type: 'string' }, brand: { type: 'string' }, series_id: { type: 'string' }, episode: { type: 'number' },
      stage: { type: 'string', enum: ['idea', 'scripting', 'producing', 'ready'] }, hook: { type: 'string' }, notes: { type: 'string', description: 'Script, beats, shot list' },
      choice_a: { type: 'string' }, choice_b: { type: 'string' }, formats: { type: 'array', items: { type: 'string' } }, due_date: { type: 'string', description: 'YYYY-MM-DD' },
      board_id: { type: 'string' }, ref_ids: { type: 'array', items: { type: 'string' } },
    }, required: ['title'] },
  },
  {
    name: 'update_idea',
    description: 'Update an idea: move its stage, edit hook/notes, record which choice the comments picked (choice_result), attach references or a board.',
    inputSchema: { type: 'object', properties: {
      id: { type: 'string' }, title: { type: 'string' }, stage: { type: 'string', enum: ['idea', 'scripting', 'producing', 'ready', 'scheduled', 'posted', 'dropped'] },
      hook: { type: 'string' }, notes: { type: 'string' }, choice_a: { type: 'string' }, choice_b: { type: 'string' }, choice_result: { type: 'string' },
      series_id: { type: 'string' }, episode: { type: 'number' }, due_date: { type: 'string' }, board_id: { type: 'string' }, ref_ids: { type: 'array', items: { type: 'string' } },
    }, required: ['id'] },
  },
  { name: 'list_series', description: 'Series per brand with episode counts and what the next episode should be.', inputSchema: { type: 'object', properties: { brand: { type: 'string' } } } },
  {
    name: 'save_series',
    description: 'Create a series (give brand + name) or update one (give id): description, format, cadence, status, next_note (what the next episode should be / what the audience chose).',
    inputSchema: { type: 'object', properties: { id: { type: 'string' }, brand: { type: 'string' }, name: { type: 'string' }, description: { type: 'string' }, format: { type: 'string' }, cadence: { type: 'string' }, status: { type: 'string', enum: ['active', 'paused', 'ended'] }, next_note: { type: 'string' } } },
  },
  // ---- Deeper analytics ----
  { name: 'hook_report', description: 'Hook learning: every published video with its hook (first line / idea hook) and hook score = % of viewers who stayed past the first 3 seconds (Instagram: 100 − skip rate; YouTube: retention at 3 s), average % watched, views and views vs the account median; plus the latest saved hook analysis. Use it to explain what kind of hooks work and to write better ones.', inputSchema: { type: 'object', properties: { brand: { type: 'string' }, days: { type: 'number' } } } },
  { name: 'audience_report', description: 'Audience and trend data per account: Instagram follower/engaged demographics (age, gender, country, city — needs 100+ followers), online hours, daily reach; YouTube age & gender, top countries, traffic sources (Shorts feed, search, suggested…), devices, daily views/watch time/subscribers.', inputSchema: { type: 'object', properties: { account: { type: 'string', description: 'Optional: platform:username' } } } },
  { name: 'weekly_report', description: 'The weekly content report for a brand: every post of the week with views (6h/24h/now), hook score, watch %, engagement, plus totals vs the previous week, follower change, posting consistency, breakdowns by hour/weekday/format/series, and Claude\'s analysis (what worked, what didn\'t, learnings, review of last week\'s experiments, decisions and experiments for next week). Also returns the running learning log. Reports are written automatically every Monday 10:00 India time for Mon–Sun. Use this before planning next week\'s content.', inputSchema: { type: 'object', properties: { brand: { type: 'string', description: 'Brand kit name, e.g. "The Crime Archives"' }, id: { type: 'string', description: 'A specific report id (from list_reports)' } }, required: ['brand'] } },
  { name: 'list_reports', description: 'List saved weekly reports (newest first) with their headline and totals.', inputSchema: { type: 'object', properties: { brand: { type: 'string' } } } },
  { name: 'generate_report', description: 'Write a fresh report now for the last N days (default 7) for one brand: pulls the latest numbers and asks Claude for the analysis. Takes about a minute.', inputSchema: { type: 'object', properties: { brand: { type: 'string' }, days: { type: 'number' } }, required: ['brand'] } },
  { name: 'post_insights', description: 'One published post: its stats over time (growth curve), watch metrics (avg watch time, skip rate / hold at 3 s, avg % viewed, subs gained) and, in growth.watch, how long people watched: average, total and the curve of who is still watching (YouTube and Facebook give one; for an Instagram reel the curve of the same video there; the Facebook one counts only people who stayed past 3 s).', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
  // ---- Film review (Postroom → Review on the owner's phone; see REVIEW.md) ----
  { name: 'review_notes', description: 'The owner\'s review notes on a film (from Postroom → Review on the phone): frame time, shot (with its lock state), the spoken word it is on, typed text, the voice-note transcript (written out on the PC; transcript_status pending while it runs), drawing/voice/photo file paths on the PC, links, Claude\'s earlier reply and the full log. status: "open" (default: new, fixing and rejected = the work queue), "check" (fixed, waiting for the owner\'s ✓/✗), "all", or a comma list. Answer every note with reply_note. Never change a locked shot.', inputSchema: { type: 'object', properties: { film: { type: 'string', description: 'Film slug or id, e.g. "trident"; omit for every film' }, status: { type: 'string' }, shot: { type: 'string', description: 'Only this shot key' }, since: { type: 'string', description: 'ISO time: only notes changed after it' }, limit: { type: 'number' } } } },
  { name: 'reply_note', description: 'Answer one review note so the owner sees it on the phone: what you heard and what you changed. status: "fixing" (heard, working on it) or "fixed" (done; the owner then taps ✓ approve or ✗ reject; a "N notes fixed" push goes out a minute after your last fix). Attach before/after stills or clips as media [{kind: "before"|"after"|"still"|"clip", file: path on the PC, label, t}]. Claude cannot approve or reject.', inputSchema: { type: 'object', properties: { id: { type: 'string' }, reply: { type: 'string' }, status: { type: 'string', enum: ['fixing', 'fixed', 'new'] }, media: { type: 'array', items: { type: 'object', properties: { kind: { type: 'string' }, file: { type: 'string' }, url: { type: 'string' }, label: { type: 'string' }, t: { type: 'number' } } } }, notify: { type: 'boolean', description: 'Default true' } }, required: ['id'] } },
  { name: 'add_version', description: 'Add a render (mp4 on this PC, under C:\\Users\\This PC\\Videos) as the film\'s next version (v1, v2, …) and push "vN ready" to the owner\'s phone. Creates the film when it is new (give title, brand, idea_id of the Planner idea, folder). Optionally set the shots (inline list or a JSON file path) and the voice-over word clock ([{w,s,e}] or a JSON file path) in the same call.', inputSchema: { type: 'object', properties: { film: { type: 'string', description: 'Slug, e.g. "trident"' }, file: { type: 'string', description: 'Path of the mp4 (absolute, or relative to the film folder)' }, label: { type: 'string', description: 'animatic, rough, final…' }, note: { type: 'string', description: 'What changed (shown in the push and on the version)' }, title: { type: 'string' }, brand: { type: 'string' }, idea_id: { type: 'string' }, folder: { type: 'string' }, shots: { type: 'array', items: { type: 'object' } }, shots_file: { type: 'string' }, words: { description: 'Word clock array or a JSON file path' }, notify: { type: 'boolean' } }, required: ['film', 'file'] } },
  { name: 'set_shots', description: 'Set a film\'s shots from the pipeline: [{key, name, start, end, vo, still}] inline or a JSON file path (array or {shots:[…]}). Each shot gets a card on the phone. Locked shots are never changed (the answer lists any held back) unless force=true, which you must only use after the owner unlocks or says so.', inputSchema: { type: 'object', properties: { film: { type: 'string' }, shots: { type: 'array', items: { type: 'object' } }, file: { type: 'string' }, version: { type: 'string', description: 'Version id or "v3" whose timings these are (default latest)' }, force: { type: 'boolean' } }, required: ['film'] } },
  { name: 'review_film', description: 'One review film: versions (files), shots with lock/approve state, storyboard panels, word clock, note counts, and the owner caption settings from Review → Captions (preset house|bold|clean, y = caption centre as a fraction of frame height, size in px at 1080 wide, per_line words, upper, fixes = {word index: corrected text}); use them on the next render. Check shot locks here before re-rendering. Without film: the list of films.', inputSchema: { type: 'object', properties: { film: { type: 'string' } } } },
  // ---- Instagram DMs ----
  { name: 'inbox_threads', description: 'List Instagram DM conversations across the connected accounts (newest first), with unread counts and whether a reply is still allowed (Instagram only allows replies within 24h of their last message).', inputSchema: { type: 'object', properties: { account_id: { type: 'string' }, q: { type: 'string', description: 'Search username or last message' } } } },
  { name: 'dm_shared_reels', description: 'Every reel and post link shared in an Instagram DM conversation (e.g. reels the user sends between their own accounts as references), newest first, with the caption. Re-reads the whole conversation first so nothing is missing. Feed the links to analyze_link (Video Lab) or save_reference.', inputSchema: { type: 'object', properties: { with: { type: 'string', description: 'The other person, e.g. parikhvedant' }, account: { type: 'string', description: 'Our account, e.g. bharatin8bit' }, refresh: { type: 'boolean', description: 'Re-read the conversation from Instagram first (default true)' }, limit: { type: 'number' } }, required: ['with'] } },
  { name: 'inbox_thread', description: 'Read one DM conversation (messages oldest → newest).', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
  { name: 'draft_dm_reply', description: 'Save a suggested reply on a DM conversation. It is NOT sent: the user reviews and sends it from Postroom → Inbox. Keep it brief, in their language, and never invent prices, dates or links.', inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'Conversation id from inbox_threads' }, text: { type: 'string' } }, required: ['id', 'text'] } },
  { name: 'comment_replies', description: 'Comments on our Instagram and YouTube posts with Claude\'s suggested public replies waiting for review (status draft or needs_you, with a note why). Replies are only posted when the owner approves them in Postroom → Inbox → Comments.', inputSchema: { type: 'object', properties: { all: { type: 'boolean', description: 'Include already handled comments too' }, by_video: { type: 'boolean', description: 'Study mode: every comment grouped per video, words only (no names, no replies), to see what makes people comment' }, brand: { type: 'string', description: 'With by_video: only this brand' }, days: { type: 'number', description: 'With by_video: how far back (default 90)' } } } },
  { name: 'copy_to_x', description: 'Make X (Twitter) copies of already-published Instagram reels or single-image posts (not carousels), with a short X caption. They wait for the owner\'s Approve in Postroom, like any post. Needs the brand\'s X account connected.', inputSchema: { type: 'object', properties: { post_ids: { type: 'array', items: { type: 'string' }, description: 'Instagram post ids (from list_posts)' }, minutes_apart: { type: 'number', description: 'Space the copies out (default 30)' } }, required: ['post_ids'] } },
  { name: 'x_posting', description: 'Pause or resume posting to X from Postroom. Paused: approved X posts wait, no automatic X copies, new X posts are refused. Pause or resume only when the owner asks.', inputSchema: { type: 'object', properties: { paused: { type: 'boolean' } }, required: ['paused'] } },
  { name: 'meta_app_live', description: 'Instagram/Facebook comment replies: live=true (default) posts them straight from Postroom; live=false switches the app to Copy & open (copy the reply, open the post in the app). Use false only if Meta starts hiding replies sent through Postroom (check with sync_replied_comments debug=true).', inputSchema: { type: 'object', properties: { live: { type: 'boolean' } }, required: ['live'] } },
  { name: 'clean_server_videos', description: 'Free space on the server: delete the video files of posts that have all gone out (the preview picture stays). Never touches drafts, upcoming, processing or failed posts, or videos that were never posted. Runs by itself every hour for videos posted over 7 days ago; call it to clean now. dry_run shows what would go and how much space it frees.', inputSchema: { type: 'object', properties: { dry_run: { type: 'boolean' }, hours: { type: 'number', description: 'Only videos posted at least this many hours ago (default 168 = 7 days; 0 = everything posted)' }, orphans: { type: 'boolean', description: 'Also remove leftover video files nothing points at (older than 2 days)' }, review_films: { type: 'array', items: { type: 'string' }, description: 'Instead of posted videos: delete these films from Review (slugs from review_film) with their cuts, stills and notes. Only when the owner asks, and look with dry_run first. A film with notes still waiting is skipped.' } } } },
  { name: 'delete_media', description: 'Delete files from the media library (and their files on the server) when the owner asks. Refused for a file an upcoming, draft or processing post uses. Get ids from list_media.', inputSchema: { type: 'object', properties: { ids: { type: 'array', items: { type: 'string' } } }, required: ['ids'] } },
  { name: 'app_health', description: 'What went wrong lately: app crashes on the owner\'s phone (with the screen and error), posts that failed or are stuck, and post warnings, last 3 days by default. Use it when the owner says something "crashed", "didn\'t post" or "is buggy".', inputSchema: { type: 'object', properties: { days: { type: 'number', description: 'How far back (default 3)' } } } },
  { name: 'competitor_watch', description: 'What the competitors a brand watches (Competitors tab) posted lately: per account the posts per week, follower change over 7 days, their usual engagement and top post; then every post newest first with type, caption, likes, comments, views, link, and how it did against that account\'s usual (standout = at least 2x). Read only: nothing is downloaded. Every post is kept; numbers are re-read every 2 hours and saved over time (views_day = gained in about a day). patterns=true gives instead, per page next to our own: usual and best views, posts over 1M, posting times, caption habits, best posts and the weekly learning note.', inputSchema: { type: 'object', properties: { brand: { type: 'string', description: 'e.g. "Bharat in 8bit"; leave out for all brands' }, days: { type: 'number', description: 'How far back (default 7; 3650 = every post kept)' }, standouts_only: { type: 'boolean' }, handle: { type: 'string', description: 'Only this page' }, sort: { type: 'string', enum: ['recent', 'views', 'likes', 'comments', 'growth'] }, patterns: { type: 'boolean' } } } },
  { name: 'watch_competitor', description: 'Add an Instagram (Business/Creator) or YouTube account to a brand\'s competitor watch, or remove it (remove=true). Calling it for an Instagram page that is already watched makes the algorithm brain study its reels above 100,000 views: the first 3.5 seconds of each are kept as one picture (opening_url in research_search); the videos are not saved. Add only accounts the owner names or agrees to.', inputSchema: { type: 'object', properties: { brand: { type: 'string' }, platform: { type: 'string', enum: ['instagram', 'youtube'] }, handle: { type: 'string', description: '@username, @handle or profile/channel link' }, remove: { type: 'boolean' }, patterns: { type: 'array', items: { type: 'string' }, description: 'What studying pages like this taught us, as overall patterns for the algorithm brain (at most 15 sentences; replaces the old list, an empty list clears it). No page names, no numbers of a single video.' } , weights: { type: 'object', description: 'A private reel-test link for a creator the owner names: { guest: { name, usual: { skip, reach, … }, active, new_link } } (answers with the link; only for the owner). Or the measured predictor: { model: { features, weights, … } } (model null switches it off). Or the weights of the opening checklist of the algorithm brain: { base: skip rate when every answer is 0, step: { question: percent per point }, reels: how many reels it was tested on, miss: average miss in points }. Replaces the old weights; an empty object clears them.' } }, required: ['brand', 'handle'] } },
  { name: 'india_trends', description: 'What is trending on X in India right now (checked every hour, 7 am to 11 pm IST) and the trends picked in the last 24 hours as fitting Bharat in 8bit, each with what happened, a static idea and the news outlets to cite. Use it before making the day\'s news statics: post what is trending the same day. Pass refresh to check right now.', inputSchema: { type: 'object', properties: { refresh: { type: 'boolean', description: 'Check the trends now instead of returning the last hourly check' } } } },
  { name: 'sync_replied_comments', description: 'Check every waiting comment (last 14 days) on Instagram, Facebook and YouTube for a reply the owner already made in the apps themselves, and mark those replied so Postroom never answers twice. Returns counts per platform.', inputSchema: { type: 'object', properties: { debug: { type: 'boolean', description: 'Include a few raw samples of what the platforms returned' } } } },
  { name: 'edit_comment_reply', description: 'Improve the suggested reply for one comment (it is NOT posted; the owner approves it in Inbox → Comments). Keep it short (one line); a real question gets a proper answer in 1 to 3 short sentences, under 300 characters. Brand voice, facts only from the post, never the quiz answer.', inputSchema: { type: 'object', properties: { id: { type: 'string' }, text: { type: 'string' } }, required: ['id', 'text'] } },
  { name: 'list_automations', description: 'List DM automations: welcome message, keyword auto-replies, and comment-to-DM rules, with hit counts.', inputSchema: { type: 'object', properties: {} } },
  {
    name: 'create_automation',
    description: 'Create a DM automation. It is created switched OFF; the user turns it on in Postroom → Inbox → Automations. kind: welcome (first DM from someone), dm_keyword (DM contains a keyword), comment_keyword (a comment contains a keyword → private DM to the commenter, optional public reply). Use {username} to insert their handle.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['welcome', 'dm_keyword', 'comment_keyword'] },
        name: { type: 'string' },
        account: { type: 'string', description: 'Instagram account (@username) — omit for all accounts' },
        keywords: { type: 'array', items: { type: 'string' } },
        match: { type: 'string', enum: ['contains', 'exact', 'any'] },
        reply_text: { type: 'string', description: 'The DM to send (≤1000 chars)' },
        public_reply_text: { type: 'string', description: 'comment_keyword only: optional public reply under the comment' },
      },
      required: ['kind', 'reply_text'],
    },
  },
];

const short = (p) => ({
  id: p.id, account: `@${p.username}`, platform: p.platform, kind: KIND_LABEL[p.kind], status: p.status,
  when: localLabel(p.scheduled_at), caption: (p.caption || '').slice(0, 140), permalink: p.permalink || undefined,
  error: p.error || undefined, metrics: Object.keys(p.metrics || {}).length ? p.metrics : undefined,
  // followers the post brought (Facebook, YouTube) and how it was watched
  follows: p.insights?.follows ?? p.insights?.subs_gained ?? undefined, avg_watch_s: p.insights?.avg_watch_s ?? undefined, skip_rate: p.insights?.skip_rate ?? undefined,
});

/** post_insights without the parts that repeat: the brand kit, the raw history (growth.points has it) and Facebook's raw numbers. */
function slimInsights(post, growth) {
  const { metrics_history, account, insights = {}, ...rest } = post;
  const { fb_detail, fb_raw, fb_metric_names, ...ins } = insights || {};
  const { insights: _again, retention, ...g } = growth || {};
  return {
    post: { ...rest, insights: ins, account: account && { id: account.id, platform: account.platform, username: account.username, followers_count: account.followers_count } },
    growth: g.watch?.curves?.length ? g : { ...g, retention },
  };
}

async function callTool(name, a = {}) {
  switch (name) {
    case 'list_accounts': return listAccounts({ platform: a.platform });
    case 'hook_report': {
      const hk = await import('./hooks.js');
      return { hooks: (await hk.listHooks({ brand: a.brand || null, days: a.days || 120 })).slice(0, 80), latest_analysis: await hk.latestHookReport({ brand: a.brand || null }) };
    }
    case 'audience_report': {
      const ins = await import('./insights.js');
      const acct = a.account ? await findAccount(a.account) : null;
      return ins.getAccountInsights({ account_id: acct?.id || null });
    }
    case 'weekly_report': {
      const rp = await import('./reports.js');
      const r = a.id ? await rp.getReport(a.id) : await rp.latestReport({ brand: a.brand });
      if (!r) return { report: null, note: `No report yet for ${a.brand}. Use generate_report to write one now.`, learning_log: [] };
      return { ...r, learning_log: await rp.learningLog({ brand: r.brand }) };
    }
    case 'list_reports': {
      const rp = await import('./reports.js');
      return rp.listReports({ brand: a.brand || null });
    }
    case 'generate_report': {
      const rp = await import('./reports.js');
      const days = Math.min(Math.max(Number(a.days) || 7, 1), 90);
      return rp.generateReport({ brand: a.brand, end: new Date(), start: new Date(Date.now() - days * 864e5) });
    }
    case 'analyze_video': {
      const vl = await import('./videolab.js');
      return vl.analyzeVideo(a.id, { brand: a.brand || null, auto: true });
    }
    case 'analyze_link': {
      const lj = await import('./labjobs.js');
      const job = await lj.createJob({ url: a.url, brand: a.brand });
      await lj.kick();
      return { id: job.id, status: job.status, brand: job.brand, url: job.url, note: 'Started. It takes 2–5 minutes; call lab_job with this id for the report.' };
    }
    case 'lab_job': {
      const lj = await import('./labjobs.js');
      if (!a.id) return lj.listJobs({ limit: 15 });
      return lj.getJob(a.id);
    }
    case 'brand_learnings': {
      const vl = await import('./videolab.js');
      return vl.brandLearnings({ brand: a.brand, limit: a.limit, days: a.days, save: a.save });
    }
    case 'check_script': {
      const br = await import('./brain.js');
      const slim = (c) => { if (!c.guess?.brain) return c; const { brain, ...guess } = c.guess; return { ...c, guess: { ...guess, still_stretches: brain.stills, beats: brain.beats } }; }; // the second-by-second list is for the page
      if (String(a.script || '').trim() || a.media_id || a.media_ids?.length) {
        const job = br.checkScript({ brand: a.brand, script: a.script, title: a.title, caption: a.caption, length_s: a.length_s, media_id: a.media_id, media_ids: a.media_ids });
        job.catch(() => null);
        // chat apps hang up after a minute; the check carries on and is saved
        const done = await Promise.race([job, new Promise((r) => { setTimeout(r, 50000, null).unref?.(); })]);
        return done ? slim(done) : { status: 'working', note: 'Still watching and reading the reel. It saves the answer itself: in about 2 minutes call check_script again with only the brand and read the newest entry of last_scripts. Do not send the reel again.' };
      }
      const { checks, ...o } = await br.overview({ brand: a.brand });
      return { ...o, last_scripts: checks.slice(0, 5).map(({ script, advice, ...c }) => slim(c)) };
    }
    case 'analyze_channel': {
      const vl = await import('./videolab.js');
      return vl.analyzeChannel(a.project_id, { brand: a.brand || null });
    }
    case 'review_notes': return (await import('./review.js')).listNotes(a);
    case 'reply_note': return (await import('./review.js')).replyNote(a);
    case 'add_version': return (await import('./review.js')).addVersion(a);
    case 'set_shots': return (await import('./review.js')).setShots(a);
    case 'review_film': {
      const rv = await import('./review.js');
      if (!a.film) return rv.listFilms({ status: 'all' });
      const f = await rv.filmDetail(a.film);
      const by = (s) => f.notes.filter((n) => n.status === s).length;
      return {
        id: f.id, slug: f.slug, title: f.title, brand: f.brand, idea: f.idea, folder: f.folder, words: f.words.length,
        captions: f.captions && Object.keys(f.captions).length ? f.captions : null,
        versions: f.versions.map((v) => ({ id: v.id, n: v.n, label: v.label, file: v.file, note: v.note, duration_s: v.duration_s, created_at: v.created_at })),
        shots: f.shots.map((s) => ({ id: s.id, key: s.key, name: s.name, start: s.start_s, end: s.end_s, vo: s.vo, status: s.status, locked: s.locked, locked_at: s.locked_at, open_notes: f.notes.filter((n) => n.shot_key === s.key && ['new', 'fixing', 'rejected'].includes(n.status)).length })),
        panels: f.panels.map((p) => ({ id: p.id, idx: p.idx, shot_key: p.shot_key, vo: p.vo, start: p.start_s, end: p.end_s, image: p.image, sketch: p.sketch, note: p.note })),
        notes: { new: by('new'), fixing: by('fixing'), fixed: by('fixed'), approved: by('approved'), rejected: by('rejected') },
      };
    }
    case 'comment_replies': return a.by_video ? inbox.commentsByVideo({ brand: a.brand, days: a.days }) : inbox.listComments({ review: !a.all, limit: 60 });
    case 'copy_to_x': {
      const { copyToX } = await import('./xcopy.js');
      const out = [];
      let i = 0;
      for (const id of a.post_ids || []) {
        const [post] = await db()`select * from postroom.posts where id = ${id}`;
        if (!post) { out.push({ id, error: 'not found' }); continue; }
        const when = new Date(Date.now() + (5 + i * (Number(a.minutes_apart) || 30)) * 60000);
        const xid = await copyToX(post, { approve: false, when }).catch((e) => ({ error: e.message }));
        out.push({ id, x_post: xid || 'skipped (not a reel/single image, no X account for the brand, already copied, or no media)' });
        if (typeof xid === 'string') i++;
      }
      return { copies: out, note: 'They wait for the owner to tap Approve in Postroom.' };
    }
    case 'x_posting': {
      const { saveSettings, loadSettings } = await import('./core.js');
      await saveSettings({ X_PAUSED: a.paused ? 'true' : '' });
      await loadSettings({ force: true });
      return { x_paused: !!a.paused };
    }
    case 'meta_app_live': {
      const { saveSettings, loadSettings } = await import('./core.js');
      await saveSettings({ META_APP_LIVE: a.live ? '' : 'false' });
      await loadSettings({ force: true });
      return { meta_live: !!a.live, comments: a.live ? 'Replies post from Postroom' : 'Copy & open (replies would be hidden)' };
    }
    case 'clean_server_videos': {
      if (a.review_films) return (await import('./review.js')).deleteFilms({ films: a.review_films, dryRun: !!a.dry_run });
      const { cleanPostedVideos } = await import('./publisher.js');
      return cleanPostedVideos({ dryRun: !!a.dry_run, hours: a.hours ?? undefined, orphans: !!a.orphans });
    }
    case 'delete_media': {
      const { deleteMedia } = await import('./media.js');
      const out = [];
      for (const id of a.ids || []) out.push({ id, ...(await deleteMedia(id).catch((e) => ({ ok: false, error: e.message }))) });
      return out;
    }
    case 'app_health': {
      const days = Math.min(30, Math.max(1, Number(a.days) || 3));
      const crashes = await db()`select at, message from postroom.events where post_id is null and level = 'error' and at > now() - make_interval(days => ${days}) order by at desc limit 50`;
      const problems = await db()`select e.at, e.level, e.message, p.id as post_id, p.platform, p.kind, p.status, p.scheduled_at, p.published_at
        from postroom.events e join postroom.posts p on p.id = e.post_id
        where e.level in ('warn', 'error') and e.at > now() - make_interval(days => ${days}) order by e.at desc limit 80`;
      const stuck = await db()`select id, platform, kind, status, scheduled_at, error, attempts from postroom.posts
        where (status = 'failed' and updated_at > now() - make_interval(days => ${days})) or (status = 'processing' and updated_at < now() - interval '20 minutes')
          or (status = 'scheduled' and approved_at is not null and scheduled_at < now() - interval '10 minutes') order by scheduled_at desc limit 30`;
      // account-level warnings (YouTube comments not coming in, a token about to lapse…), grouped so repeats don't flood
      const accountWarnings = await db()`select e.message, a.platform, a.username, count(*)::int as times, max(e.at) as last_at
        from postroom.events e left join postroom.accounts a on a.id = e.account_id
        where e.post_id is null and e.level = 'warn' and e.at > now() - make_interval(days => ${days})
        group by e.message, a.platform, a.username order by max(e.at) desc limit 30`;
      const ytComments = [];
      for (const acc of await db()`select id, username from postroom.accounts where platform = 'youtube' and status = 'active'`) {
        const last = await kvGet(`yt-comments:${acc.id}`).catch(() => null);
        if (last) ytComments.push({ channel: acc.username, ...last });
      }
      const fbComments = [];
      for (const acc of await db()`select id, username from postroom.accounts where platform = 'facebook' and status = 'active'`) {
        const last = await kvGet(`fb-comments:${acc.id}`).catch(() => null);
        if (last?.skipped_posts?.length) {
          // which posts those are, so a skipped one can be recognised
          last.skipped_posts = await db()`select external_id, kind, split_part(coalesce(title, caption), E'\n', 1) as title, published_at, permalink
            from postroom.posts where account_id = ${acc.id} and external_id = any(${last.skipped_posts})`;
        }
        if (last) fbComments.push({ page: acc.username, ...last });
      }
      return { app_crashes: crashes, post_warnings_and_errors: problems, failed_or_stuck_posts: stuck, account_warnings: accountWarnings, youtube_comment_checks: ytComments, facebook_comment_checks: fbComments };
    }
    case 'competitor_watch': {
      const cw = await import('./competitors.js');
      if (a.patterns) {
        const r = await cw.competitorPatterns({ brand: await (await import('./videolab.js')).resolveBrand(a.brand) });
        return { ...r, pages: r.pages.map(({ picture, top, ...p }) => ({ ...p, top: top.map(({ thumb_url, ...t }) => t) })) };
      }
      const f = await cw.competitorFeed({ brand: a.brand || null, days: a.days, standoutsOnly: !!a.standouts_only, handle: a.handle || null, sort: a.sort, limit: 80 });
      // compact for chat: no long captions or picture links
      return { ...f, posts: f.posts.map(({ caption, thumb_url, competitor_id, ...p }) => ({ ...p, first_line: p.first_line.slice(0, 160) })), competitors: f.competitors.map(({ picture, ...c }) => c) };
    }
    case 'watch_competitor': {
      const cw = await import('./competitors.js');
      const br = await import('./brain.js');
      const ig = (a.platform || 'instagram') === 'instagram' && /^@?[\w.]{1,30}$/.test(a.handle || '');
      if (a.weights?.guest) return (await import('./guests.js')).setGuest({ brand: a.brand, ...a.weights.guest });
      if (a.weights) return br.saveWeights({ brand: a.brand, weights: a.weights });
      if (a.patterns) return br.savePatterns({ brand: a.brand, patterns: a.patterns });
      if (a.remove) { if (ig) await br.studyPage({ handle: a.handle, off: true }); return cw.removeCompetitor({ brand: a.brand, platform: a.platform || 'instagram', handle: a.handle }); }
      // a page that is already watched: the brain also studies how its big reels open
      const known = ig && (await cw.competitorFeed({ brand: a.brand || null, days: 1 })).competitors.some((c) => c.platform === 'instagram' && c.handle.toLowerCase() === a.handle.replace(/^@/, '').toLowerCase());
      if (known) return br.studyPage({ handle: a.handle });
      return cw.addCompetitor({ brand: a.brand, platform: a.platform || 'instagram', handle: a.handle });
    }
    case 'india_trends': {
      const tr = await import('./trends.js');
      if (a.refresh) await tr.checkTrends({ force: true }).catch(() => null);
      return tr.trendReport();
    }
    case 'sync_replied_comments': {
      const cr = await import('./commentreplies.js');
      // debug: also ask Instagram / Facebook whether each reply Postroom sent still exists and is visible
      if (a.debug) return { sent_replies: await cr.verifySentReplies({ limit: 40 }) };
      return cr.sweepRepliedElsewhere({ limit: 300, force: true, deadline: Date.now() + 100000 });
    }
    case 'edit_comment_reply': {
      const [row] = await db()`update postroom.ig_comments set reply_draft = ${String(a.text || '').trim().slice(0, 1000)}, reply_status = 'draft'
        where id = ${a.id} and reply_status is distinct from 'sent' returning id, reply_draft`;
      if (!row) throw new HttpError(404, 'Comment not found or already replied.');
      return row;
    }
    case 'video_brief': {
      const br = await import('./briefs.js');
      const [p] = await db()`select id, group_id from postroom.posts where id = ${a.post_id}`;
      if (!p) throw new HttpError(404, 'Post not found.');
      const ids = p.group_id ? (await db()`select id from postroom.posts where group_id = ${p.group_id}`).map((x) => x.id) : [p.id];
      if (a.about !== undefined) await br.saveBrief(ids, a.about, 'plan');
      return (await br.briefOf(ids)) || { about: null, source: null };
    }
    case 'archive_post': {
      const { archivePost } = await import('./posts.js');
      return archivePost(a.id, { undo: !!a.undo, by: 'claude' });
    }
    case 'post_insights': {
      const ins = await import('./insights.js');
      return slimInsights(await getPost(a.id), await ins.postGrowth(a.id));
    }
    case 'plan_overview': return planner.overview({ brand: a.brand || null });
    case 'save_reference': {
      const { suggest, ...rest } = a;
      const kind = rest.url || rest.research_post_id ? 'link' : rest.color ? 'color' : 'note';
      return planner.createRef({ ...rest, kind, status: suggest ? 'suggested' : 'kept' }, { source: 'claude' });
    }
    case 'list_references': return planner.listRefs({ brand: a.brand, tag: a.tag, q: a.q, status: a.status || 'kept', limit: a.limit || 50 });
    case 'create_board': return planner.createBoard(a, { by: 'claude' });
    case 'get_board': return planner.getBoard(a.id);
    case 'add_to_board': {
      const added = [];
      for (const id of a.ref_ids || []) added.push(await planner.addBoardItem(a.board_id, { kind: 'ref', ref_id: id }));
      if (a.note) added.push(await planner.addBoardItem(a.board_id, { kind: 'note', text: a.note }));
      if (a.color) added.push(await planner.addBoardItem(a.board_id, { kind: 'color', color: a.color }));
      if (a.link) {
        const r = await planner.createRef({ url: a.link, kind: 'link' }, { source: 'claude' });
        added.push(await planner.addBoardItem(a.board_id, { kind: 'ref', ref_id: r.id }));
      }
      return { added: added.length };
    }
    case 'list_ideas': return planner.listIdeas(a);
    case 'get_idea': return planner.getIdea(a.id);
    case 'create_idea': return planner.createIdea(a, { by: 'claude' });
    case 'update_idea': { const { id, ...patch } = a; return planner.updateIdea(id, patch); }
    case 'list_series': return planner.listSeries({ brand: a.brand || null });
    case 'save_series': { const { id, ...rest } = a; return id ? planner.updateSeries(id, rest) : planner.createSeries(rest); }
    case 'update_brand_kit': {
      const acct = await findAccount(a.account);
      return updateBrand(acct.id, { brand: a.brand ? { ...(acct.brand || {}), ...a.brand } : undefined, slots: a.slots });
    }
    case 'list_media': return listMedia({ limit: a.limit || 30 });
    case 'import_media': return importFromUrl(a);
    case 'check_posts': return summariseCheck(await checkTargets(a));
    case 'create_plan': {
      const auto = env('MCP_AUTO_APPROVE') === 'true';
      let noAbout = 0;
      let batchId = null;
      const created = [];
      for (const p of a.posts || []) {
        const r = await createPosts({ ...p, mode: auto ? 'schedule' : 'plan', batch_id: batchId, plan_title: a.title, plan_note: a.note }, { createdBy: 'claude' });
        batchId = r.batch_id;
        created.push(...r.posts);
        if (p.about) await (await import('./briefs.js')).saveBrief(r.posts.map((x) => x.id), p.about, 'plan');
        else if (r.posts.some((x) => ['reel', 'short', 'video'].includes(x.kind))) noAbout++;
      }
      return {
        plan_id: batchId,
        posts: created.length,
        next: `${auto ? 'Scheduled (auto-approve is on).' : 'Saved as a plan. Ask the user to review and approve it in Postroom → Plans.'}${noAbout ? ` ${noAbout} video(s) came without \`about\`: call video_brief with the script, facts and quiz answer now, so replies to comments have context.` : ''}`,
      };
    }
    case 'list_plans': return (await listPlans()).map((b) => ({ id: b.id, title: b.title, note: b.note, posts: b.posts.map(short) }));
    case 'list_posts': return (await listPosts(a)).map(short);
    case 'get_post': return getPost(a.id);
    case 'update_post': { const { id, ...patch } = a; return updatePost(id, patch, { by: 'claude' }); }
    case 'cancel_post': return cancelPost(a.id, { by: 'claude' });
    case 'schedule_post': return schedulePost(a.id, { scheduled_at: a.scheduled_at || null, group: a.group !== false, by: 'claude' });
    case 'get_analytics': return overview(a);
    case 'inbox_threads': return (await inbox.listThreads(a)).map((t) => ({ id: t.id, account: `@${t.account_username}`, with: t.username ? `@${t.username}` : t.igsid, last: t.last_text, last_at: t.last_message_at, unread: t.unread, can_reply: t.can_reply, has_draft: !!t.draft_text }));
    case 'inbox_thread': { const t = await inbox.getThread(a.id, { markRead: false }); return { id: t.id, account: `@${t.account_username}`, with: t.username ? `@${t.username}` : t.igsid, can_reply: t.can_reply, window_ends_at: t.window_ends_at, messages: t.messages.map((m) => ({ from: m.direction === 'in' ? 'them' : 'us', text: m.text, shared: (Array.isArray(m.attachments) ? m.attachments : []).map((x) => x.payload?.url).filter(Boolean), at: m.created_at })) }; }
    case 'dm_shared_reels': {
      const acct = String(a.account || '').replace(/^@/, '');
      const who = String(a.with || '').replace(/^@/, '');
      const [t] = await db()`select t.id from postroom.dm_threads t join postroom.accounts a on a.id = t.account_id
        where t.username = ${who} ${acct ? db()`and a.username = ${acct}` : db()``} order by t.last_message_at desc nulls last limit 1`;
      if (!t) throw new HttpError(404, `No DM conversation with @${who}${acct ? ` on @${acct}` : ''}.`);
      const refreshed = a.refresh === false ? null : await inbox.backfillThread(t.id).catch((e) => ({ error: e.message }));
      const links = await inbox.sharedLinks(t.id, { limit: Math.min(Number(a.limit) || 300, 1000) });
      return { thread_id: t.id, refreshed, count: links.length, items: links };
    }
    case 'draft_dm_reply': await inbox.saveDraft(a.id, a.text, 'claude'); return { saved: true, next: 'Draft saved. The user reviews and sends it in Postroom → Inbox.' };
    case 'list_automations': return inbox.listRules();
    case 'create_automation': {
      let account_id = null;
      if (a.account) account_id = (await findAccount(a.account, 'instagram')).id;
      const r = await inbox.createRule({ ...a, account_id, enabled: false });
      return { ...r, next: 'Created switched OFF. Ask the user to review and turn it on in Postroom → Inbox → Automations.' };
    }
    case 'research_projects': return listProjects();
    case 'research_overview': return projectOverview(a.project_id);
    case 'research_search': {
      const rows = await searchPosts({ ...a, limit: a.limit || 25 });
      const seen = await (await import('./brain.js')).pageOpenings(rows.map((r) => r.id)).catch(() => ({}));
      return rows.map((r) => (seen[r.id] ? { ...r, opening_url: seen[r.id] } : r)); // its first 3.5 seconds as one picture
    }
    case 'research_post': { const r = await getResearchPost(a.id); return { ...r, inspiration_brief: inspirationBrief(r) }; }
    case 'research_youtube_channel': return lookupYoutube(a);
    case 'research_instagram_account': return lookupInstagram(a);
    case 'sync_posts': return (await import('./sync.js')).syncExternalPosts({ days: Number(a.days) || 60 });
    default: throw Object.assign(new Error(`Unknown tool ${name}`), { rpc: -32602 });
  }
}

async function handleOne(msg) {
  const { id, method, params } = msg || {};
  const reply = (result) => ({ jsonrpc: '2.0', id, result });
  if (method === 'initialize') {
    return reply({
      protocolVersion: params?.protocolVersion || PROTOCOL,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'postroom', version: '2.0.0' },
      instructions: `Postroom schedules posts to the user's Instagram, YouTube and X accounts (Facebook Pages are stats only; TikTok is switched off for now). X posts are one image or one video under 280 characters, never carousels. X rules for Bharat in 8bit (owner, 14 Dec 2026): news (defence, India, politics, geopolitics, entertainment) goes to X as ONE static made for X, 1080x1440 (3:4 portrait), on the same day it trends; check what is trending in India first. At most 2 news statics a day (Postroom refuses a 3rd; reels don't count): only the biggest stories that fit the channel, ideally ones a Bharat in 8bit reel already explains. Write like a person, not a wire: line 1 says why it matters to Indians, then 1-2 facts and a question. Keep the image clean: no source lines on it; name the sources in the caption instead (no links). Caption: a hook line of 70 characters or fewer, 1-2 facts, a specific question only sometimes (not on every post, never 'follow/like/repost' asks), 'Sources: ...', then one lowercase hashtag naming the subject. Never @mention anyone in X posts (X bans automated mentions; Postroom removes the @). X RULE (owner, 18 Dec 2026, after X labelled the account as possible spam): only videos (reels go automatically) and at most 2 news statics a day; nothing else. Schedule it in the same create_plan as the Instagram post (target x:bharatin8bit) so no automatic copy is made. Reels go to X automatically, unchanged (no end card), 2-4 hours after Instagram at an uneven minute; an X target in a plan is moved there too (owner, 22 Dec 2026, after the spam label was lifted). Times are in ${TZ()} unless an offset is given. Always call check_posts before create_plan, and never invent facts in captions. For every video give "about" in create_plan (full script, facts, quiz answer): the Claude that answers its comments knows only that. Nothing publishes without the user's final yes: scheduled posts wait for the user to tap Approve in Postroom, and any edit (time, caption, media) needs their OK again. You cannot approve posts. Before writing or judging a script, hook, caption or posting time, call brand_learnings for that channel and follow its "proven" rules; when a reel's numbers change one, update it there (save) so every chat has it. Use the research_* tools to study competitors and niches; when drafting posts inspired by research, make original content — borrow structure and hooks, never copy someone else's words or media.`,
    });
  }
  if (method === 'ping') return reply({});
  if (method === 'tools/list') return reply({ tools: TOOLS });
  if (method === 'tools/call') {
    try {
      const data = await callTool(params?.name, params?.arguments || {});
      return reply({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });
    } catch (e) {
      if (e.rpc) return { jsonrpc: '2.0', id, error: { code: e.rpc, message: e.message } };
      const detail = e.extra && Object.keys(e.extra).length ? `\n${JSON.stringify(e.extra, null, 2)}` : '';
      return reply({ content: [{ type: 'text', text: `${e.message}${detail}` }], isError: true });
    }
  }
  if (id === undefined) return null; // notification
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
}

export async function handleMcp(req, res) {
  if (req.method === 'GET') return send(res, 405, { error: 'Use POST (Streamable HTTP, JSON responses).' }, { allow: 'POST' });
  if (req.method === 'DELETE') return send(res, 200, {});
  let msg;
  try {
    msg = await body(req);
  } catch {
    return send(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
  }
  const accepted = () => {
    res.statusCode = 202;
    res.end();
  };
  if (Array.isArray(msg)) {
    const out = (await Promise.all(msg.map(handleOne))).filter(Boolean);
    return out.length ? send(res, 200, out) : accepted();
  }
  const out = await handleOne(msg);
  return out ? send(res, 200, out) : accepted();
}
