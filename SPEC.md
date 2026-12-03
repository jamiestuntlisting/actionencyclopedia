# Action Encyclopedia: version 1 spec

Assembled on 2 December 2026 from the decision tickets on the [wayfinder map](https://github.com/jamiestuntlisting/actionencyclopedia/issues/1). Each section links the ticket that holds the full reasoning. Where a later ticket changed an earlier one, this document states the final position and section 14 lists the change.

## 1. What it is

Action Encyclopedia is a public, freemium website that catalogues action scenes from films, short films and shows. Scenes are YouTube and Vimeo clips, embedded and never downloaded. A daily automated collector finds and labels new clips. People browse and filter the catalogue, watch in a distraction-free screening room, rate scenes, add key moments, tag, comment, build lists and take labelled screenshots. A small team runs it behind the scenes.

The first use case is independent action made for under $1 million.

## 2. People, roles and tiers

Source: [Roles, sign-up and what each role can do](https://github.com/jamiestuntlisting/actionencyclopedia/issues/6), [Credits, tiers and pricing](https://github.com/jamiestuntlisting/actionencyclopedia/issues/15).

### 2.1 Visitors

A visitor has no account. They can browse the grid and search. Each scene plays only its first 15 seconds, then a prompt asks them to sign up.

### 2.2 Sign-in

A free account, by emailed sign-in link or "Sign in with Google". No passwords.

### 2.3 Roles

| | Regular user | Super user | Team member | Admin |
| --- | --- | --- | --- | --- |
| Watch | By tier | Unlimited, free | Unlimited | Unlimited |
| Paid tools | With a paid tier | Free | Yes | Yes |
| Rate scenes | Yes | Yes | Yes | Yes |
| Apply existing tags | Yes, private to them | Yes, queued for approval | Yes, published | Yes, published |
| Add key moments | Yes, private to them | Yes, queued for approval | Yes, published | Yes, published |
| Create new tags in the menus | No | Yes | Yes | Yes |
| Add a video | Yes, to the review queue | Yes, to the review queue | Yes | Yes |
| Edit scene details | Suggest a correction | Yes | Yes | Yes |
| Public comments | Post and report | Post, report, hide | Post, report, hide | Post, report, hide |
| Team notes | No | No | Read and write | Read and write |
| Work the review queue; approve tags and key moments | No | No | Yes | Yes |
| Grant roles; manage approved channels, pricing, billing | No | No | No | Yes |

A super user is the "approved user" of earlier discussions. An admin grants the role by hand; the app lists candidates ranked by how much they have tagged.

### 2.4 Tiers

Intro pricing, billed monthly through Stripe. No annual plans in version 1.

| Tier | Price | Watching | Tools |
| --- | --- | --- | --- |
| Student Film | Free | 6 videos every month, then earned credits | Free tools |
| Indie | $4.99 a month | 50 credits a month; unused credits carry over, capped at 100 | All paid tools |
| Blockbuster | $9.99 a month | Unlimited | All paid tools |

- **Free tools:** watching, action type and genre filters, text search, reading approved key moments and public comments, rating.
- **Paid tools:** the remaining filters, creating lists, labelled key moments, screenshots, private notes on scenes.
- **On downgrade:** lists and screenshots are kept and can be viewed, played and downloaded, but not edited or added to.

### 2.5 Credits

- One credit is one video watched, and nothing else. Tools cannot be bought with credits.
- Applying a tag to a scene earns 1 credit.
- Adding a video that is accepted into the catalogue earns 3 credits, plus 1 per tag applied to it.
- Key moments and ratings earn nothing.
- A free user can earn at most 20 credits a day.
- A regular user's tags are visible only to that user, so tag credits are granted when the tag is applied, with the daily cap as the only limit.

## 3. Vocabulary

Source: [The action types, style tags and violence scale](https://github.com/jamiestuntlisting/actionencyclopedia/issues/5).

### 3.1 Action types

A scene carries one or more, with one marked primary. The groups only tidy the filter menu.

- **Fights:** hand-to-hand fight, weapon fight (blades, sticks, improvised), gunfight
- **Vehicles:** car chase, motorcycle chase, car crash, car hit (a vehicle strikes a person)
- **Falls and movement:** high fall, stair fall, foot chase or parkour, wire work
- **Hazards:** fire burn, explosion, water work
- **Other:** horse work, aerial (planes, helicopters, skydiving)

### 3.2 Style tags

Any number per scene.

- **Camera:** oner, handheld, steadicam or gimbal, wide and locked-off, close and tight, drone or aerial camera, point-of-view
- **Editing:** fast editing, long takes, slow motion, speed ramping
- **Execution:** practical (done for real), heavy visual effects, actor visibly doing their own action

### 3.3 Violence scale

Measures how graphic the scene is, not how dangerous the stunt looks.

1. **None:** action with no one hurt on screen.
2. **Mild:** stylised hits with no visible injury or blood.
3. **Moderate:** clear impacts and pain, with some blood.
4. **Strong:** bloody or brutal, with injuries shown in detail.
5. **Graphic:** gore, dismemberment or prolonged suffering.

The collector sets a starting estimate from the film's genre and rating. Once users vote, their average replaces it. Scenes where users disagree with the estimate are logged so the estimating can be recalibrated.

### 3.4 User rating scales

Four scales of 1 to 5: violence, realism (grounded through to fantastical), clarity (how easy the action is to follow) and overall (how good the scene is).

The three-tap rating asks for violence, one of the other three in rotation, and one yes-or-no check of a label the collector suggested (such as "Is this a car chase?").

## 4. Data model

Source: [The data model](https://github.com/jamiestuntlisting/actionencyclopedia/issues/12), amended by [The tech stack and hosting](https://github.com/jamiestuntlisting/actionencyclopedia/issues/13).

Ratings, tags, key moments, comments, screenshots and list entries attach to the **scene**, not the upload, so they survive when a backup upload takes over.

| Record | Fields |
| --- | --- |
| **Title** | kind (film, short film, show); name; year; genres; countries (one or more); original language; directors; stunt coordinator, fight choreographer, second unit director (where known); budget amount, budget currency, budget year, budget source, budget status (confirmed, estimate, unknown); Wikidata id (blank for unmatched short films) |
| **Scene** | title; scene name; primary action type; violence estimate from the collector; for shows: season, episode number, episode director; status (published, in review, hidden) |
| **Upload** | scene; platform (YouTube, Vimeo); video id; channel; length; rank among the scene's uploads; whether it still plays; when details were last refreshed |
| **Tag** | kind (action type, style tag); name; group; who created it |
| **Scene tag** | scene; tag; who applied it; state (private, queued, published, unconfirmed suggestion from the collector) |
| **Key moment** | scene; time code; optional label; who added it; state (private, queued, published) |
| **Comment** | scene; author; text; optional time code; kind (public, team note); hidden flag; report count |
| **Rating** | scene; user; scale; score 1 to 5 |
| **Label check** | scene; user; the tag asked about; yes or no |
| **Screenshot** | scene; upload; time code; owner; image file; optional note |
| **List** | owner; name; description; visibility (private, shared); featured flag |
| **List entry** | list; scene; position; optional note |
| **User** | email; sign-in method; role; tier; Stripe customer id; credit balance |
| **Credit entry** | user; amount; reason (monthly grant, tag, accepted video, video watched); date |
| **View** | user; scene; month; counted against the limit or not |
| **Review queue item** | kind (new find, user-added video, super user tag, super user key moment, suggested correction); the proposed data; who or what proposed it; outcome; who decided |
| **Approved channel** | platform; channel id; name |
| **Theme** | a genre or niche the collector has searched; when |
| **Inflation table** | year; US consumer price index |
| **Exchange rate table** | year; currency; rate to US dollars |

Budgets are stored as published (amount, currency, year) and converted for display and filtering. There are no fixed budget bands.

## 5. Browse page

Source: [Browsing, sorting and filtering the catalogue](https://github.com/jamiestuntlisting/actionencyclopedia/issues/10).

- **Grid:** scene cards showing the clip's thumbnail, scene name, film and year, primary action type and violence level. Clicking a card opens the screening room.
- **Featured lists:** lists the team has marked as featured appear on this page.
- **Filter panel:** on the left on a computer, behind a "Filters" button on a phone. Each filter shows how many scenes match. Active filters appear as removable chips above the grid.
- **Filters:** action type, genre, directors (multi-select), stunt coordinator, fight choreographer, second unit director, country of origin, language, budget, year and decade, style tags, violence level.
- **Combining:** choices within one filter widen the results (director A or director B). Separate filters narrow them (one of those directors and one of those action types).
- **Budget slider:** two handles, lowest and highest. The first half of the slider covers $0 to $1 million. Figures are in US dollars. An "Adjust for inflation" checkbox restates every budget in today's dollars before filtering.
- **Unknown budgets:** hidden while the slider is in use. An "Include films with unknown budget" checkbox, off by default, shows how many scenes it would add.
- **Sorting:** newest added (default), highest rated overall, most violent, least violent, lowest budget, film year, random.
- **Search:** one box above the grid, free for everyone, searching scene names, film titles, directors and stunt credits.
- **Free users:** action type and genre filters work. Every other filter is visible with a lock; clicking one explains it and offers the upgrade.
- **Play-through:** from a filtered page, "next scene" plays the next scene in the same filtered, sorted results. The screening room shows the set, such as "Car chases, under $1 million, 12 of 48".

## 6. Screening room

Source: [The screening room](https://github.com/jamiestuntlisting/actionencyclopedia/issues/8). Prototype: `prototypes/screening-room.html`, published at https://claude.ai/artifact/Ne2it2tQpkbyYyTanvtJ3X. The prototype is throwaway; rewrite it properly.

- **Layout (Split):** the picture on the left; a sidebar on the right listing key moments, comments and the viewer's own screenshots in time order. On a phone the sidebar stacks under the picture.
- **Over the picture:** scene name, title, year, director and budget at the top, with action type and style tag chips; a play button, clock and timeline at the bottom, with a tick for each key moment and comment.
- **Jumping:** clicking a sidebar row, a tick or the timeline jumps to that time. The current moment's row is highlighted.
- **Fading:** while a scene plays, the controls fade after about three seconds without mouse movement, and the sidebar dims. Moving the mouse or pausing brings them back. Pressing keys does not.

| Key | Action |
| --- | --- |
| Space | Play or pause |
| Left, Right | Back or forward 5 seconds |
| J, L | Previous or next key moment |
| M | Star a key moment at this time, then optionally label it |
| S | Take a screenshot |
| T | Style tags |
| A | Add the scene to the most recently used list, with an undo |
| Shift + A | Choose another list or create one |
| N | Next scene |
| ? | Show the key list |

- **Rating gate:** pressing N, or reaching the end of a scene, shows the three-tap rating before the next scene loads. It is answerable by keys and is skipped for scenes the viewer has already rated.
- **Key moments:** a bare star or a labelled moment. Labels are a paid tool. A regular user's moments are marked as visible only to them.
- **Suggest a correction:** a link on every scene sends a suggestion to the review queue. Filmmakers use it to submit their film's budget.

## 7. Lists

Source: [How lists of scenes work](https://github.com/jamiestuntlisting/actionencyclopedia/issues/7).

- A list is a named, ordered collection of scenes with a description. Each entry can carry a short note. The owner drags entries into order.
- Private by default. The owner can switch a list to "shared", which gives it a link anyone can open.
- A list plays straight through in the screening room, in list order.
- Viewing limits apply to whoever watches a shared list.
- Admins and team members can mark a list as featured.

## 8. Screenshots

Source: [Where screenshots live and how they are labelled](https://github.com/jamiestuntlisting/actionencyclopedia/issues/11), [How to capture a screenshot from an embedded player](https://github.com/jamiestuntlisting/actionencyclopedia/issues/2).

- **Capture:** the app grabs the frame itself. The user allows tab sharing once per session; after that every press of S captures the current frame, cropped to the player, with no further prompts. Desktop Chrome and Edge only.
- **Elsewhere:** no new screenshots in other browsers or on phones. Saved screenshots can be viewed and downloaded on any device, including phones.
- **Label:** film or show name, year, scene name, source video and time code, kept beside the image. On download, a caption strip is added under the picture with the film, year, scene name, time code and the site's name.
- **Visibility:** private to the owner. No public gallery.
- **Finding them:** a "My screenshots" page with a grid, filterable by film and action type; and the screening room sidebar. Clicking one jumps to that moment in the scene.
- **Notes and tags:** one short note each. A screenshot takes on its scene's tags.
- **Limit:** 1,000 per account.
- **Sharpness:** the still is only as sharp as the player on screen, so capture should encourage a large or full-screen player.

## 9. Review queue and team screens

- **Review queue:** new finds from unapproved channels, uncertain film matches, user-added videos, super users' tags and key moments, and suggested corrections. Each item shows the proposed data; a team member or admin confirms, corrects or rejects it.
- **Scene editor:** name, film match, credits, budget, action types, primary type, uploads and their ranking.
- **Moderation:** reported public comments; hide or restore.
- **Admin only:** grant roles (with the ranked list of super user candidates), manage the approved channel list, pricing and billing.
- **Team notes:** a private notes thread on each scene, seen only by team members and admins.

## 10. The daily collector

Source: [What the daily collector searches for and how finds get approved](https://github.com/jamiestuntlisting/actionencyclopedia/issues/9), [What a daily search of YouTube and Vimeo can retrieve](https://github.com/jamiestuntlisting/actionencyclopedia/issues/3).

The collector is a Claude Cowork skill run on a daily schedule. Building the skill is part of version 1.

### 10.1 How it reaches the app

Access keys for YouTube, Vimeo and film data live in the app, not in the skill. The app exposes a private, key-protected interface with three actions:

1. **Search the video sites** (official search interfaces only, never browsing).
2. **Look up a film.**
3. **Submit a find.**

The skill judges and labels; the app holds the keys and writes the records.

### 10.2 What it searches

- A list of clip channels, checked for new uploads.
- Film-by-film searches: a film title with each action type.
- Open searches.
- Each day takes a new genre or niche drawn from Wikidata's genres, and looks for specific clips from films in it. Themes already covered are logged.
- All budget levels and short films, with films under $1 million first.
- YouTube's free allowance is reported as 100 searches a day; plan the daily run within it.

### 10.3 What it accepts

Single clips only. It rejects compilations, top-10 lists, commentary and reaction videos, trailers, anything over 15 minutes, and anything that fails a playback test on the site.

### 10.4 Labelling

From text only: the video's title, description and channel. That gives the film match, the action types (as unconfirmed suggestions) and the starting violence estimate. It does not watch footage. Style tags and key moments come from people.

### 10.5 Approval

- Clips from an approved channel go straight into the catalogue.
- Clips from other channels, uncertain matches and user-added videos go to the review queue with the collector's best guess filled in.

### 10.6 Duplicates

A scene can have several uploads. Viewers see only the best, ranked: approved official channel first, then picture quality, then completeness. The rest are backups. If the best one fails, the next takes its place.

### 10.7 Upkeep

Each day the run also re-fetches the details of older videos so that every video is refreshed at least every 30 days, as YouTube requires for stored details. A removed or blocked video is hidden and replaced by a backup where one exists.

### 10.8 Scenes and clips

In version 1 each clip is one scene at its full length. Trimming and splitting are out of scope.

## 11. Film data sources

Source: [The tech stack and hosting](https://github.com/jamiestuntlisting/actionencyclopedia/issues/13), [Where to get budget figures for low-budget films](https://github.com/jamiestuntlisting/actionencyclopedia/issues/16).

- All film details come from Wikidata and Wikipedia: genre, directors, country, language, year, stunt credits and budget.
- Short films with no Wikidata entry are still accepted, with details filled by hand or from the video's description.
- Every field is editable by hand.
- **Budget, in order of preference:** Wikidata; the budget line of the film's Wikipedia info box; the filmmaker's own statement (festival listings, press kits, interviews, or the "Suggest a correction" link); funding awards and crowdfunding totals, stored as "at least" that amount. Otherwise "Budget unknown", with a marked estimate only where evidence supports it.
- **Known weaknesses:** matching a film from a video title is harder than with a commercial film database, so more finds will reach the review queue; stunt credits are thinly recorded and many will be blank; budgets for films under $1 million are mostly unpublished.

## 12. Tech stack

Source: [The tech stack and hosting](https://github.com/jamiestuntlisting/actionencyclopedia/issues/13).

- **Hosting:** Cloudflare Workers.
- **Database:** Cloudflare D1.
- **File storage:** Cloudflare R2, for screenshots.
- **Front end:** a React web app served from Workers.
- **Sign-in:** emailed link and Google, reusing StuntListing Bookkeeper's patterns where they fit.
- **Payments:** Stripe subscriptions, reusing Bookkeeper's membership patterns where they fit.
- **Enforcement:** viewing limits, credits, tier checks and the rating gate are enforced on the server, not in the browser.
- **Web address:** actionencyclopedia.com was available at about $12 a year on 2 December 2026. The owner buys it. Launch can start on a free Cloudflare address.
- **Action Vault:** the earlier project is not reused. Only the shape of its lists tables matches. Its front-end was not inspected and may hold a video list that could seed the catalogue.

## 13. Risks and open items

### 13.1 Accepted risk: YouTube's terms

Research on [whether the platforms' terms allow a freemium product](https://github.com/jamiestuntlisting/actionencyclopedia/issues/14) suggests YouTube forbids charging for playback of its embedded videos, and that credits which unlock playback likely count the same. The 15-second visitor preview and the monthly viewing limit both fall under this. The owner chose to keep them and accept the risk.

**Fallback if YouTube objects:** playback free for everyone, with paid tiers selling only the tools.

Build the limits so that this switch is a setting, not a rewrite.

### 13.2 Unverified research

All research was read from search-result excerpts, because the official documentation sites were blocked from the research sessions. Before building on any of these, re-read the source:

- YouTube's search allowance, the 30-day refresh rule and the embeddable flag.
- Both platforms' rules against covering the player, which constrain the screening room's fading overlays.
- The tab-sharing capture method and its browser support. Test it against the real players early.
- Vimeo's free search access: a search with a personal access token worked when the collector was built, but the allowance and terms are unread.
- **Inflation and exchange-rate tables.** The figures seeded in `migrations/0003_seed_money_tables.sql` were entered from memory, not downloaded. Exchange rates cover nine currencies from 1990; earlier years use the nearest year held. Check both tables against published sources before launch.

### 13.3 Not yet decided

- How the collector searches Vimeo if its free access cannot search public videos.
- Whether the AI should watch footage to suggest style tags and key moments.
- Seeding the catalogue before the daily search has run for long.
- How the violence estimates are recalibrated when users disagree.
- Phone and tablet layout of the screening room beyond stacking the sidebar.
- Running costs and usage limits.

### 13.4 Defaults chosen while assembling

No ticket settled these. Each is a proposal to confirm or change.

- A view counts against the limit when playback passes the 15-second mark. Re-watching a scene in the same month does not count again.
- A free user's 6 monthly views are used before their credits.
- Indie's 50 credits replace the 6 free views; Indie users can also earn credits by tagging.
- A tag credit is earned once per tag per scene per user.
- The user average replaces the collector's violence estimate from the first user vote.
- A scene from a show links to the show, with season, episode and episode director on the scene.

### 13.5 Out of scope for version 1

- Trimming or splitting a clip into several scenes.
- Downloading or re-hosting video files.
- A public gallery of screenshots.
- Annual plans.
- Recording stunt performers scene by scene.

## 14. Where later tickets changed earlier ones

- **Audience:** began as a private invited team; became public and freemium while resolving the tag lists.
- **Film data:** the research chose TMDB; the tech stack ticket replaced it with Wikidata and Wikipedia, removing the need for a TMDB commercial agreement.
- **Budget:** the data model proposed fixed bands; the tech stack ticket replaced them with a slider and an inflation checkbox.
- **Scenes as segments:** scenes were first defined as timestamped segments; the collector ticket deferred trimming, so a clip is one scene.
- **Approving key moments:** first an admin only; the roles ticket widened it to team members.
- **Screenshots:** the research proposed a "paste your own screenshot" fallback for other browsers; the screenshots ticket dropped it.

## 15. Build order

Each step leaves something that works.

1. **Foundations.** Workers app, D1 schema from section 4, sign-in, roles. Seed the tag vocabulary from section 3.
2. **Catalogue by hand.** Team screens to add a title, a scene and an upload; Wikidata lookup; the scene editor. Add a few dozen indie scenes by hand to build against.
3. **Screening room.** The Split layout, fading, keys, sidebar. Check the overlays against the real YouTube and Vimeo players here.
4. **Browse page.** Grid, search, filters, sorting, the budget slider with inflation and exchange tables, play-through.
5. **Ratings, tags, key moments, comments.** The three-tap gate, private and published states, team notes.
6. **Review queue.** Queue screens, suggested corrections, super user contributions, approved channels.
7. **The collector.** The private interface in the app, then the Cowork skill: search, match, label, submit, duplicates, upkeep.
8. **Lists.** Create, order, notes, share, feature, play through.
9. **Screenshots.** Tab-sharing capture, R2 storage, My screenshots, download with caption strip. Test capture early in this step; it is the least certain piece.
10. **Tiers and credits.** View counting, the 15-second preview, credit ledger, Stripe subscriptions, locked filters, downgrade rules. Built last so the limits can be switched to the fallback in 13.1 without touching the rest.
11. **Before launch.** A verified reading of YouTube's terms, the domain, and a decision on each item in 13.3 and 13.4.
