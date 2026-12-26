# Review — film notes from the phone

Postroom → **Review** (bottom tab, film icon) is where the owner watches cuts and storyboards on his phone and leaves notes. Claude reads the notes and answers them. Then the owner taps ✓ or ✗.

- Phone: `https://vedwhodesings.tail8087b7.ts.net/#/review` (installed PWA, over Tailscale)
- PC: `http://localhost:3000/#/review`
- Screen, top to bottom: the **picture**, a **timeline**, the review's own **mode bar** (Visuals · Storyboard · Captions · Notes) with Voice note / Draw / Note beside it, then the **mode panel**. Each mode does one job:
  - **Visuals** (the default): one shot at a time: its storyboard panel beside the cut, To review / Changes / Approved, Lock, the shot's VO and its notes.
  - **Storyboard**: every panel. Tap one to open it, or add a new one by drawing with a finger or snapping a paper sketch.
  - **Captions**: the caption look editor (below), the script as tappable words, and notes on words. Captions show on the picture only in this mode.
  - **Notes**: every note, filtered Open / To check / Done / All.
- Timeline: the whole film fits from left to right and the needle travels along it to the last frame. Tap or drag anywhere to move the needle; ctrl/⌘ + wheel, pinch or − / Fit / + zoom. Zoomed in, the wheel (or two fingers) scrolls, and the film turns the page when the needle reaches the edge. Captions mode zooms in by itself so the words can be read. The tracks are shots (thumbnails, a lock, an open-note count, and a green or amber bar for approved or changes), note marks, and the words track (Captions) or panels track (Storyboard).
- Layout: one column on a phone or the folded Fold cover screen; there the mode bar sticks to the top while you scroll. At 600 px wide or more, unless the screen is tall and narrow (the unfolded Fold, a tablet, a desktop), it becomes one screen with nothing scrolling but the mode panel:
  - `[picture | mode panel]`, then a toolbar and the full-width timeline, then `[mode bar + actions]`.
  - Drag the bar between the picture and the panel to resize them (25–75 %), and the bar above the timeline to make it taller or shorter. Arrow keys work on a focused bar; double-tap one to reset it.
  - Swap puts the picture on the right; Reset restores sizes and sides. Each device remembers this layout (`localStorage rv_layout`).
  - Sheets (note composer, panel) open on the right half.
  - The rule is `SPLIT_MQ` in `Review.jsx` and the matching `@media` blocks at the end of `styles.css`.
- The page first shows the copy of the film this device saved last time ("Syncing…" under the title), then the live one.
- Side menu: the arrow button next to the Postroom logo switches between the full menu (icons and names) and a slim one (icons only; hover shows the name). Each device remembers its own choice; with none saved, screens under 1200 px start slim. The unfolded Fold and other 600–900 px screens that aren't tall and narrow get this side menu in place of the bottom tab bar, which leaves more height for the video.
- Deep link: `#/review?film=<slug>&tab=visuals|storyboard|captions|notes&filter=open|check|done|all` (the old `shots`, `board` and `words` still work).

## Caption look (Captions mode)

The owner sets how this film's captions look, and the pipeline uses it on the next render. It is saved on the film as `review_films.captions` (`db/022_review_captions.sql`):

```json
{ "preset": "house|bold|clean", "y": 0.72, "size": 52, "per_line": 3, "upper": true, "fixes": { "12": "Pakistan" }, "updated_at": "…" }
```

- `house` is the house caption (IBM Plex Mono, capitals, centred low). `bold` is heavy white with a black outline, and the spoken word turns yellow. `clean` is white on a soft dark box.
- `y` is the centre of the caption line as a share of the frame height (Top 0.2, Middle 0.5, Low 0.72, or anywhere 0.08–0.92 by dragging the caption on the picture).
- `size` is in px at 1080 wide (28–120). `per_line` is words per line (1–6). `upper` means all capitals.
- `fixes` maps a word's index in the word clock to how it should be spelled on screen. The voice keeps the original word.
- The preview on the picture is drawn at the same size and place as the render, with a dashed Instagram safe-zone guide (top 11.5 %, bottom 22 %, right 12 %). Nothing changes until **Save**.
- `review_film` returns it as `captions` (null until the owner saves one). Server side, `normCaptions()` in `api/_lib/review.js` clamps every value.


## The loop

1. The pipeline renders a cut and calls `add_version`. The phone gets a "vN ready" push.
2. The owner adds notes on a frame, a shot, a panel or a spoken word. A note can be typed, a voice clip, a drawing on the frame, a photo or a link.
3. Voice clips are transcribed on this PC by faster-whisper (`scripts/review_transcribe.py`, `medium` model, CPU, about 12 s per clip, one clip at a time). The note's `transcript_status` goes from `pending` to `done`.
4. Claude reads the notes with `review_notes`, does the work, and answers each one with `reply_note`, which can include before/after stills.
5. When notes are marked `fixed`, the owner gets one "N notes fixed" push a minute after the last fix. He then taps **✓ Approve** or **✗ Not yet**, with an optional reason. A ✗ sends the note back to the open queue.

Note status: `new → fixing → fixed → approved`, or `rejected`, which counts as open again. Claude can set `new`, `fixing` and `fixed`. Only the owner can approve or reject.

## Data model (`db/021_review.sql`, schema `postroom`)

| table | what |
|---|---|
| `review_films` | `slug` (unique), `title`, `brand`, `idea_id` → `plan_ideas`, `folder`, `words` jsonb (word clock), `status` active/approved/archived, `captions` jsonb (caption look, migration 022) |
| `review_versions` | `film_id`, `n` (v1, v2…; unique per film), `label`, `file` (mp4 path on the PC), `note`, `duration_s`, `shots` jsonb (a snapshot of the shot timings for that version), `words` jsonb |
| `review_shots` | `film_id`, `key` (e.g. T07; unique per film), `idx`, `name`, `start_s`, `end_s`, `vo`, `still`, `status` review/changes/approved, `locked`, `locked_at` |
| `review_panels` | storyboard panels: `idx`, `shot_key`, `image` (photo of a paper sketch), `sketch` (finger sketch png), `vo`, `start_s`, `end_s`, `note`, `created_by` |
| `review_notes` | `version_id`, `target` frame/shot/panel/word/film, `shot_key`, `panel_id`, `word`, `t`, `text`, `drawing` (png), `voice` (audio), `transcript`, `transcript_status` none/pending/done/failed, `attachments` jsonb `[{kind:photo\|link,file\|url}]`, `status`, `reply`, `reply_media` jsonb, `log` jsonb (who did what and when), `author`, `replied_at`, `decided_at` |

- The word clock is `[{w,s,e}]`. Input may also be `[w,s,e]` or `{word,start,end}`.
- A note made at a time with no shot given gets the shot that covers that time.
- Uploads (voice clips, drawings, photos, sketches) are saved in `.data/review/<film>/`.

## Media

Renders stay on the PC and are never uploaded to Blob. `scripts/serve.mjs` serves them at `/review-file/<base64url(abs path)>/<name>?m=<mtime>`, with byte ranges so the video can seek.

- These URLs need the normal Postroom session; without it they return 401.
- Only files under `C:\Users\This PC\Videos` and `postroom-server\.data\review` are served.
- Thumbnails come from `GET /api/review/thumb?v=<version id>&t=<seconds>`. ffmpeg grabs the frame, caches it, and the route redirects to the file.

## HTTP API (session cookie, `api/router.js`)

| | |
|---|---|
| `GET review/counts` | `{check}`: fixed notes waiting for ✓/✗ (the nav badge) |
| `GET/POST review/films` | list films / create or update a film `{slug,title,brand,idea_id,folder,words}` |
| `GET/PATCH review/films/:id` | full film: versions, shots, panels, notes, words, captions / update a film (`{captions}` saves the caption look) |
| `POST review/films/:id/versions` | `{file,label,note,shots?,words?,notify?}` |
| `POST review/films/:id/shots` | `{shots \| file, version?, force?}` |
| `POST review/films/:id/notes` | owner note `{version_id,target,t,shot_key,panel_id,word,text,drawing,voice,attachments}` |
| `POST review/films/:id/panels` | storyboard panel |
| `PATCH/DELETE review/notes/:id` | owner action (`approve`, `reject` with `why`, `reopen`, edit) / delete |
| `PATCH review/shots/:id` | `{locked}` or `{status}` |
| `PATCH/DELETE review/panels/:id` | edit (send `film` in the body) / delete |
| `POST review/upload?film=&kind=&ext=` | raw body; max 200 MB; returns `{file,url}` |

## MCP tools (`api/_lib/mcp.js`)

- **`review_film {film?}`**: one film's versions, shots (with locks), panels, words, counts and the owner's caption look (`captions`). With no film, it lists all films. Check locks here before you re-render.
- **`review_notes {film?, status?, shot?, since?, limit?}`**: `status` is `open` (the default: new, fixing and rejected), `check` (fixed), `all`, or a comma list. Each note gives its time, shot and lock, word, text, transcript, file paths on the PC, links, the earlier reply and the log.
- **`reply_note {id, reply, status?: fixing|fixed|new, media?: [{kind: before|after|still|clip, file, label, t}], notify?}`**
- **`add_version {film, file, label?, note?, title?, brand?, idea_id?, folder?, shots?|shots_file?, words?, notify?}`**: creates the film the first time it is called.
- **`set_shots {film, shots?|file?, version?, force?}`**: locked shots are kept as they are and listed in `held_locked`. Use `force` only after the owner unlocks the shot or says so.

## CLI (`scripts/review.mjs`; talks to the database directly)

```
node --env-file=.env.production scripts/review.mjs films
node --env-file=.env.production scripts/review.mjs film trident
node --env-file=.env.production scripts/review.mjs notes trident open
node --env-file=.env.production scripts/review.mjs add-version trident renders/Trident-v3.mp4 --label rough --note "new opening" --shots shots.json --words words.json
node --env-file=.env.production scripts/review.mjs set-shots trident shots.json --version v3
node --env-file=.env.production scripts/review.mjs reply <note id> "Heard: … Changed: …" --status fixed --before b.jpg --after a.jpg
```

- File arguments are relative to the folder you run the command from.
- `--quiet` skips the push.
- The first `add-version` for a new film needs `--title --brand [--idea <Planner idea id>] --folder <film folder>`.

## How the pipeline pushes a cut

After each render:

```
add_version { film: "trident", file: "C:\\Users\\This PC\\Videos\\trident-film\\renders\\Trident-v3.mp4",
              label: "rough", note: "what changed", shots_file: "…/timing.json", words: "…/words.json" }
```

- Shots may be `[{key,name,start,end,vo,still}]`, `{shots:[…]}`, or a map `{T01:[s,e], …}`.
- A shot's `still` (an image path) replaces the auto thumbnail on its card.
- Read `review_film` before changing a shot. **Locked shots must not change.**

## Pushes

- These use the existing `notify()`: "vN ready" (from add_version) and "N notes fixed" (sent 60 s after the last fix).
- Settings: `REVIEW_PUSH=off` turns both off. `REVIEW_PUSH_DELAY_MS` changes the 60 s wait.

## Testing without the live server

`node --env-file=.env.production scripts/review-dev.mjs` runs the same app on `:3011`.

- Pushes and posting routes are off.
- `/__dev-login` (localhost only) sets a session cookie, so no password is typed.
- It uses the real database, so label any test films clearly and delete them afterwards.
