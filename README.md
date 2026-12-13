# Action Encyclopedia

A public catalogue of action scenes from films, short films and shows, embedded from YouTube and Vimeo. The full plan is in [SPEC.md](SPEC.md); the decisions behind it are on the [wayfinder map](https://github.com/jamiestuntlisting/actionencyclopedia/issues/1).

## What is built

Steps 1 and 2 of the build order in SPEC.md section 15:

- The full database schema (`migrations/0001_init.sql`) and the starting tag menus (`migrations/0002_seed_vocabulary.sql`).
- Sign-in by emailed link and by Google, with sessions.
- The four roles, with an admin screen to grant them.
- Team screens to add or edit a film or show (looked up on Wikidata or entered by hand), add a scene from a YouTube or Vimeo link, and edit a scene.
- The screening room (`/scene/<id>`): the YouTube or Vimeo player with nothing drawn over it, controls that fade after three still seconds, keyboard keys (Space, arrows, N, ?, Esc), automatic move to the next scene, and a sidebar that later steps fill. Real YouTube and Vimeo playback has only been checked by hand on the live site, because the build environment cannot reach those sites.
- The browse page (`/`): search, filters with counts beside each choice, removable filter chips, sorting, and the budget slider with its inflation and unknown-budget boxes. Scenes opened from a filtered page play through that same filtered set. Not yet here: locks on filters for free users (they come with tiers).
- In the screening room: the three-tap rating before the next scene, style tags (T), key moments (M to star, J and L to jump) with ticks on the timeline, public comments with report and hide, and team notes. A regular user's tags and key moments are visible only to them, a super user's wait for approval, and a team member's are published. Panels open over the sidebar, not over the player. Not yet here: approving what waits (review queue), credits for tagging and the paid lock on labels (tiers).
- The review queue (`/review`, team and admins): videos people submit (accept with corrections, or reject), suggested corrections, super users' style tags and key moments, and reported comments. Signed-in people get an "Add a video" page and a "Suggest a correction" link on every scene. Admins manage the approved channel list and see people ranked by how much they have tagged. Not yet here: finds from the collector (it uses the same queue), re-ranking a scene's uploads, and credits for accepted videos.
- The daily collector. In the app: a private interface at `/api/collector` (it needs the `COLLECTOR_KEY` secret) to search YouTube and Vimeo, look up a film, submit a find, record the day's theme and refresh older videos. It needs the `YOUTUBE_API_KEY` and `VIMEO_TOKEN` secrets. In `collector-skill/`: the Claude Cowork skill that runs the daily search. The interface has been tried against the real YouTube, Vimeo and Wikidata; the skill has not yet been run in Cowork.
- Lists (`/lists`, `/list/<id>`): named, ordered collections of scenes with a description and a note on each entry. Private unless the owner shares them with a link; the team can feature a shared list on the browse page. Reorder by dragging or with the arrows. A list plays straight through in the screening room. In the screening room, A adds the scene to the most recently used list (press again to undo) and Shift + A chooses or creates a list. Not yet here: the paid lock on creating lists (tiers).
- Screenshots. In the screening room, S grabs the current frame of the player through the browser's tab-sharing prompt (asked once per visit), cropped to the player. Chrome and Edge on a computer only; no video is downloaded. Stills are stored privately in the `action-encyclopedia-screenshots` R2 bucket, appear in the sidebar and on `/screenshots` (filterable by film and action type, one note each, 1,000 per account), and download with a caption strip. On a phone the download opens the share sheet. Capture has been tested with a stand-in player, not yet against the real YouTube or Vimeo players. Not yet here: the paid lock (tiers).
- Cuts, a test (`/cuts/<scene id>`, reached from the "Cuts" button under the player in the screening room). The scene plays through once while the app watches the player through the same tab sharing the screenshots use, and notes every hard cut. It then shows a still for each shot with its length, the pace of the scene (average shot, cuts a minute), a timeline drawn to scale that zooms, and the stills changing beside the player as the scene plays. The shots are laid out like a comic page, one box a shot, with wider boxes for longer shots. When the picture changes a lot inside one shot (people walk into an empty frame) a second still is taken and joined to the first in the same box, so real cuts and changes within a shot can be told apart. The shots can also be shown as whole frames in an even grid, and the timeline as lengths only, without pictures. Below the timeline are a pace graph (cuts a minute through the scene, so bursts of quick cutting show as peaks), a chart of how many shots there are of each length, and "In plain words": about three words for what happens at each still, typed by whoever can save the breakdown, which read together tell the scene. Black bars above, below or beside the film are found during the run and trimmed off every still, along with anything the player draws on them, so only the film's own picture is saved. Two sliders set how strong a cut and how big a change must be, and buttons on each panel switch a still between "cut" and "same shot" or remove it. Chrome and Edge on a computer only; no video is downloaded. A breakdown made by a super user, team member or admin is saved on the server (one per scene, in the screenshots R2 bucket under `cuts/`) and shown to everyone who opens the page, on any device; their corrections save as they make them. One made by anyone else stays in their own browser. On the browse page, a scene with a saved breakdown carries a yellow "Cuts" badge with its number of shots, which opens it. It finds hard cuts, not dissolves, and times are good to about a tenth of a second. Tested with a stand-in clip with known cuts, not yet against the real YouTube or Vimeo players. Once the Worker is given an `ANTHROPIC_API_KEY` secret (not set yet, so for now the words are typed by hand), the words are written automatically from the stills by Claude as soon as a new breakdown is saved; every line stays editable, and a trusted person can ask for the missing ones, or all of them again, from that section; anything typed by hand is kept unless everything is asked for again. While the cuts are found the page also measures how the camera moves (how far the middle of the picture slides, grows or wobbles from one look to the next), so each shot can be read as a pan or tilt with its direction, a push in or pull out, hand-held or still; this shows as a camera row under the timeline and as an arrow on each panel of the comic view (up to eight whole frames a page, one panel a shot and one or two more only where a long shot changes).
- Inflation and exchange-rate tables (`migrations/0003_seed_money_tables.sql`). **These figures were typed in from memory and must be checked against published tables before launch.**

Not built yet: the screening room, browsing, ratings, the review queue, the daily collector, lists, screenshots, tiers and credits.

## Run it locally

```bash
npm install
cp .dev.vars.example .dev.vars
npm run db:migrate:local
npm run dev
```

With `DEV_LOGIN_LINKS=true` in `.dev.vars`, the sign-in link is shown on the page instead of being emailed. An email listed in `ADMIN_EMAILS` becomes an admin the first time it signs in.

## Check it

```bash
npm test
npm run typecheck
```

## Deploying

The app runs on Cloudflare at https://action-encyclopedia.jamie-181.workers.dev, with the D1 database `action-encyclopedia`.

```bash
npm run deploy
```

The website's files are packed into the Worker script by `scripts/embed-static.mjs`, so one upload carries everything.

The first account ever created on a site becomes its admin. Emails listed in `ADMIN_EMAILS` also become admins on first sign-in.

### Preview sign-in

Until sign-in emails are set up, the live site runs with `DEV_LOGIN_LINKS` on (`wrangler deploy --var DEV_LOGIN_LINKS:true`) and a `PREVIEW_KEY` secret. Only a visitor who opens the site with `?preview=<key>` in the address is shown a sign-in link on the page. Everyone else is refused.

### Before opening to the public

- Add secrets with `wrangler secret put`: `RESEND_API_KEY` for sign-in emails, and `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` for Google sign-in.
- Set `EMAIL_FROM` in `wrangler.jsonc` to an address on a domain verified with the email service.
- Deploy without `DEV_LOGIN_LINKS` and delete the `PREVIEW_KEY` secret.

## Layout

- `src/worker`: the server (Cloudflare Worker, Hono).
- `src/web`: the website (React).
- `migrations`: database changes, applied in order.
- `test`: server tests, run against an in-memory database.
- `collector-skill`: the Claude Cowork skill for the daily collector. Copy `config.example.json` to `config.json` and add the collector key; `config.json` is never committed.
- `prototypes`: throwaway prototypes kept for reference.
