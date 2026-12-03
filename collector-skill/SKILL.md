---
name: action-encyclopedia-collector
description: Daily run that finds single action scenes on YouTube and Vimeo, matches each to its film, labels it, and submits it to the Action Encyclopedia app. Use for the scheduled "Action Encyclopedia daily collector" task, or when asked to "run the collector" or "find new action scenes".
---

# Action Encyclopedia daily collector

You find clips and label them. The app holds the YouTube and Vimeo keys and writes every record. You never open
YouTube or Vimeo in a browser, never download a video, and never watch footage: you judge from each video's
title, description, channel and length only.

## Setup (once)

Read `config.json` in this skill's folder. It holds two values:

- `app_url`: the site's address, for example `https://action-encyclopedia.jamie-181.workers.dev`
- `collector_key`: the password for the private interface

If the file is missing or the key is empty, stop and tell the person to copy `config.example.json` to
`config.json` and fill it in. Never print the key, and never put it anywhere but the `Authorization` header.

Every call below goes to `{app_url}/api/collector/...` with the header `Authorization: Bearer {collector_key}`.
Answers are JSON. An answer with `error` means the call failed: read the message. On status 429 stop that kind
of call for the day. On 503 a key is missing in the app: stop and report it.

## The daily run

### 1. Read the starting point

`GET /context` returns:

- `approved_channels`: channels whose clips can be published without review
- `action_types`: the only action type ids you may use (for example `action_type:car-chase`)
- `themes_covered`: genres and niches already done; never repeat one
- `youtube_searches_left_today`: your search budget. Plan the whole run inside it.
- `uploads_needing_refresh`: used in step 6
- `rules.max_seconds`: the longest clip allowed (15 minutes)

### 2. Check the approved channels (costs no searches)

For each YouTube channel in `approved_channels`: `GET /channel?channel_id={id}`. Judge each result as in step 4.

The answer holds the channel's 50 newest uploads and a `next_page_token`. To go further back (for example when asked to
add a whole channel), call again with `&page_token={next_page_token}` until it comes back `null`.

### 3. Pick today's theme and search

Pick one genre or niche that is not in `themes_covered`: for example "Indonesian martial arts films",
"1970s car-chase films", "micro-budget action shorts". Favour films made for under $1 million and short films;
cover every budget level over time. Record the theme with `POST /themes` and body `{"name": "..."}`.

Then search, spending the budget roughly like this:

- **Film by film (most of the budget):** list 10 to 15 films in the theme. For each, search
  `GET /search?q={film title} {year} {action type} scene`, using the action types that film is known for.
- **Open searches (a few):** such as `{theme} fight scene` or `{theme} stunt`.
- **Vimeo (not counted against the YouTube budget):** `GET /search?platform=vimeo&q=...`, mainly for short
  films: `action short film`, `fight scene short film`, and theme words.

Each result has `video_id`, `title`, `description`, `channel_name`, `channel_id`, `duration_seconds`,
`embeddable`, `already_known` and `too_long`.

### 4. Judge each result

Skip a result when any of these is true:

- `already_known`, `too_long`, or not `embeddable`
- It is not one continuous scene from one film or show: compilations, "top 10" and "best of" lists, supercuts,
  trailers and teasers, reviews, commentary, reactions, breakdowns, behind-the-scenes, fan edits, music videos,
  video-game footage, full films
- You cannot tell which film it is from

For a result you keep, work out:

- **The film.** `GET /films?q={title}` lists candidates with a one-line description; choose the one whose year
  and description fit. `GET /films/{id}` returns its details and `scenes_in_catalogue`.
  You are **confident** only when the video's title names the film and the year or director agrees.
- **Whether the scene is already there.** If `scenes_in_catalogue` has what is plainly the same scene, submit
  this video as a backup of it (see step 5) rather than as a new scene.
- **A scene name:** short and specific, such as "Bar shootout" or "Hallway fight". Not the video's title.
- **Action types:** one to three ids from `action_types`, most important first. Only what the title or
  description supports. These are shown to people as unconfirmed suggestions.
- **A violence estimate, 1 to 5**, from the film's genre and age rating: 1 none, 2 mild (stylised, no blood),
  3 moderate (clear impacts, some blood), 4 strong (bloody or brutal), 5 graphic (gore).

### 5. Submit

`POST /finds` with a JSON body:

```json
{
  "platform": "youtube",
  "video_id": "LVGZy2YKAh8",
  "wikidata_id": "Q840297",
  "film_name": "El Mariachi",
  "confident": true,
  "scene_name": "Pronto, Azul",
  "action_tag_ids": ["action_type:gunfight"],
  "violence_estimate": 3,
  "note": "Optional: anything a reviewer should know."
}
```

- Leave out `wikidata_id` and set `confident` to `false` when unsure of the film; still give your best
  `film_name`.
- For a second upload of a scene already in the catalogue, send only `platform`, `video_id` and
  `duplicate_of_scene_id`.

The answer's `result` is one of:

- `published`: approved channel and a confident match; it is live
- `queued_for_review`: a team member will check it
- `backup_added`: stored as a backup upload
- `duplicate` or `rejected` (with a `reason`): move on

### 6. Upkeep

While `uploads_needing_refresh` was above zero, call `POST /upkeep` with body `{}` and repeat until
`still_needing_refresh` is 0 or you have called it 10 times. It re-reads older videos' details, as YouTube
requires every 30 days, and stands down videos that have been removed.

### 7. Report

Finish with a short summary: the theme, how many searches were used, and how many finds were published, queued,
added as backups, skipped and rejected. List anything that failed, with the error message.

## Rules that do not bend

- Use only this interface. No browsing the video sites, no other search engines for video, no downloading.
- Never invent a `video_id`, a `wikidata_id` or an action type id: use only what the interface returned.
- When in doubt about a clip, skip it. When in doubt about the film, submit with `confident: false`.
