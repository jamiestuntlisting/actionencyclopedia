// The private interface for the daily collector (a Claude Cowork skill). The skill judges and labels;
// the app holds the keys, talks to the video sites, and writes the records. Every call needs the collector key.
import { Hono } from 'hono';
import { createScene, insertTitle } from './catalogue';
import { type AppEnv, type Env, now } from './env';
import { type Found, SiteError, vimeoDetails, vimeoSearch, youtubeChannel, youtubeDetails, youtubeSearch } from './sites';
import { WikidataBusy, getTitle, searchTitles } from './wikidata';

/** YouTube's free allowance is reported as 100 searches a day; stop a little short of it. */
const YOUTUBE_SEARCHES_PER_DAY = 90;
const MAX_SECONDS = 15 * 60;
const STALE_AFTER = 25 * 86400;

const today = () => new Date().toISOString().slice(0, 10);
const clean = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

function sameKey(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function used(env: Env, kind: string) {
  return (await env.DB.prepare('SELECT n FROM collector_usage WHERE day = ? AND kind = ?').bind(today(), kind).first<{ n: number }>())?.n ?? 0;
}
const spend = (env: Env, kind: string) =>
  env.DB.prepare('INSERT INTO collector_usage (day, kind, n) VALUES (?, ?, 1) ON CONFLICT (day, kind) DO UPDATE SET n = n + 1').bind(today(), kind).run();

/** Marks which results the catalogue or the queue already holds, so the skill does not judge them twice. */
async function withKnown(env: Env, found: Found[]) {
  if (!found.length) return [];
  const marks = found.map(() => '?').join(', ');
  const ids = found.map((f) => f.video_id);
  const have = await env.DB.prepare(`SELECT platform || ':' || video_id AS k FROM uploads WHERE video_id IN (${marks})`).bind(...ids).all<{ k: string }>();
  const waiting = await env.DB.prepare(
    `SELECT json_extract(payload, '$.platform') || ':' || json_extract(payload, '$.video_id') AS k FROM review_items
     WHERE kind IN ('new_find', 'user_video') AND json_extract(payload, '$.video_id') IN (${marks})`,
  ).bind(...ids).all<{ k: string }>();
  const known = new Set([...have.results, ...waiting.results].map((r) => r.k));
  return found.map((f) => ({ ...f, already_known: known.has(`${f.platform}:${f.video_id}`), too_long: (f.duration_seconds ?? 0) > MAX_SECONDS }));
}

export const collector = new Hono<AppEnv>();

collector.use('*', async (c, next) => {
  if (!c.env.COLLECTOR_KEY) return c.json({ error: 'The collector key has not been set.' }, 503);
  const given = (c.req.header('authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!sameKey(given, c.env.COLLECTOR_KEY)) return c.json({ error: 'Wrong collector key.' }, 401);
  await next();
});
collector.onError((err, c) => {
  if (err instanceof SiteError) return c.json({ error: err.message }, err.status);
  if (err instanceof WikidataBusy) return c.json({ error: 'Wikidata is busy. Wait a minute and try again.' }, 429);
  throw err;
});

/** What the skill needs to plan a day's run. */
collector.get('/context', async (c) => {
  const db = c.env.DB;
  const [channels, tags, themes, films, stale] = await db.batch([
    db.prepare('SELECT platform, channel_id, name FROM approved_channels ORDER BY name'),
    db.prepare("SELECT id, name FROM tags WHERE kind = 'action_type' ORDER BY position"),
    db.prepare('SELECT name, searched_at FROM themes ORDER BY searched_at DESC LIMIT 500'),
    db.prepare('SELECT COUNT(*) AS n FROM titles'),
    db.prepare('SELECT COUNT(*) AS n FROM uploads WHERE refreshed_at < ?').bind(now() - STALE_AFTER),
  ]);
  return c.json({
    approved_channels: channels.results,
    action_types: tags.results,
    themes_covered: themes.results.map((t) => (t as { name: string }).name),
    films_in_catalogue: (films.results[0] as { n: number }).n,
    uploads_needing_refresh: (stale.results[0] as { n: number }).n,
    youtube_searches_left_today: Math.max(0, YOUTUBE_SEARCHES_PER_DAY - (await used(c.env, 'youtube_search'))),
    keys: { youtube: !!c.env.YOUTUBE_API_KEY, vimeo: !!c.env.VIMEO_TOKEN },
    rules: { max_seconds: MAX_SECONDS, reject: ['compilations', 'top-10 lists', 'commentary and reaction videos', 'trailers'] },
  });
});

// --- 1. Search the video sites ---

collector.get('/search', async (c) => {
  const q = clean(c.req.query('q'), 200);
  if (!q) return c.json({ error: 'Give a search with ?q=' }, 400);
  if (c.req.query('platform') === 'vimeo') return c.json({ results: await withKnown(c.env, await vimeoSearch(c.env, q)) });
  if ((await used(c.env, 'youtube_search')) >= YOUTUBE_SEARCHES_PER_DAY) return c.json({ error: "Today's YouTube searches are used up. Try again tomorrow." }, 429);
  const found = await youtubeSearch(c.env, q);
  await spend(c.env, 'youtube_search');
  return c.json({ results: await withKnown(c.env, found), youtube_searches_left_today: YOUTUBE_SEARCHES_PER_DAY - (await used(c.env, 'youtube_search')) });
});

/** New uploads on one YouTube channel. Does not count against the day's searches. */
// Older uploads come a page at a time: pass the previous answer's next_page_token as ?page_token=.
collector.get('/channel', async (c) => {
  const page = await youtubeChannel(c.env, c.req.query('channel_id') ?? '', c.req.query('page_token'));
  return c.json({ results: await withKnown(c.env, page.results), next_page_token: page.next_page_token });
});

// --- 2. Look up a film ---

collector.get('/films', async (c) => {
  const q = clean(c.req.query('q'), 200);
  if (!q) return c.json({ error: 'Give a film name with ?q=' }, 400);
  return c.json({ results: await searchTitles(q) });
});

collector.get('/films/:id', async (c) => {
  const id = c.req.param('id');
  if (!/^Q\d+$/.test(id)) return c.json({ error: 'Not a Wikidata ID.' }, 400);
  const title = await getTitle(id);
  if (!title) return c.json({ error: 'No such film.' }, 404);
  // Scenes already held for this film, so the skill can spot a second upload of the same scene.
  const { results } = await c.env.DB.prepare('SELECT s.id, s.name FROM scenes s JOIN titles t ON t.id = s.title_id WHERE t.wikidata_id = ?').bind(id).all();
  return c.json({ title, scenes_in_catalogue: results });
});

// --- 3. Submit a find ---

collector.post('/finds', async (c) => {
  const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const platform = b.platform === 'vimeo' ? 'vimeo' : 'youtube';
  const videoId = String(b.video_id ?? '');
  if (!(platform === 'youtube' ? /^[\w-]{11}$/ : /^\d{6,12}$/).test(videoId)) return c.json({ error: 'Give platform and video_id.' }, 400);

  // The app checks the video itself rather than trusting what it is told.
  const facts = platform === 'youtube' ? (await youtubeDetails(c.env, [videoId]))[0] : await vimeoDetails(c.env, videoId);
  if (!facts) return c.json({ result: 'rejected', reason: 'The video no longer exists.' }, 422);
  if (!facts.embeddable) return c.json({ result: 'rejected', reason: 'The video cannot be played on other sites.' }, 422);
  if ((facts.duration_seconds ?? 0) > MAX_SECONDS) return c.json({ result: 'rejected', reason: 'Longer than 15 minutes.' }, 422);
  const db = c.env.DB;
  if (await db.prepare('SELECT 1 FROM uploads WHERE platform = ? AND video_id = ?').bind(platform, videoId).first()) return c.json({ result: 'duplicate', reason: 'Already in the catalogue.' }, 409);
  const waiting = await db.prepare(
    "SELECT 1 FROM review_items WHERE kind IN ('new_find', 'user_video') AND json_extract(payload, '$.platform') = ? AND json_extract(payload, '$.video_id') = ?",
  ).bind(platform, videoId).first();
  if (waiting) return c.json({ result: 'duplicate', reason: 'Already seen by the review queue.' }, 409);

  const approved = facts.channel_id
    ? !!(await db.prepare('SELECT 1 FROM approved_channels WHERE platform = ? AND channel_id = ?').bind(platform, facts.channel_id).first())
    : false;
  const upload = { channel_id: facts.channel_id, channel_name: facts.channel_name, duration_seconds: facts.duration_seconds };

  // A second upload of a scene the catalogue already has becomes a backup. An approved channel's copy goes first.
  const sceneId = clean(b.duplicate_of_scene_id, 40);
  if (sceneId) {
    if (!(await db.prepare('SELECT 1 FROM scenes WHERE id = ?').bind(sceneId).first())) return c.json({ error: 'No such scene.' }, 404);
    const max = (await db.prepare('SELECT MAX(rank) AS r FROM uploads WHERE scene_id = ?').bind(sceneId).first<{ r: number | null }>())?.r ?? -1;
    const statements = approved ? [db.prepare('UPDATE uploads SET rank = rank + 1 WHERE scene_id = ?').bind(sceneId)] : [];
    statements.push(
      db.prepare('INSERT INTO uploads (id, scene_id, platform, video_id, channel_id, channel_name, duration_seconds, rank, refreshed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(crypto.randomUUID(), sceneId, platform, videoId, upload.channel_id, upload.channel_name, upload.duration_seconds, approved ? 0 : max + 1, now()),
    );
    await db.batch(statements);
    return c.json({ result: 'backup_added', scene_id: sceneId }, 201);
  }

  const wikidataId = /^Q\d+$/.test(String(b.wikidata_id ?? '')) ? String(b.wikidata_id) : null;
  const sceneName = clean(b.scene_name, 200);
  const tags = (Array.isArray(b.action_tag_ids) ? b.action_tag_ids : []).filter((t): t is string => typeof t === 'string').slice(0, 16);
  const violence = Number.isInteger(b.violence_estimate) && (b.violence_estimate as number) >= 1 && (b.violence_estimate as number) <= 5 ? (b.violence_estimate as number) : null;

  // Straight into the catalogue only when the channel is approved and the skill is sure of the film.
  if (approved && wikidataId && b.confident === true && sceneName && tags.length) {
    let titleId = (await db.prepare('SELECT id FROM titles WHERE wikidata_id = ?').bind(wikidataId).first<{ id: string }>())?.id;
    if (!titleId) {
      const t = await getTitle(wikidataId);
      if (t) titleId = await insertTitle(c.env, { ...t, budget_source: t.budget_amount != null ? 'Wikidata' : null });
    }
    if (titleId) {
      const made = await createScene(
        c.env,
        { title_id: titleId, name: sceneName, action_tag_ids: tags, violence_estimate: violence, video_url: platform === 'vimeo' ? `https://vimeo.com/${videoId}` : `https://youtu.be/${videoId}` },
        null,
        { ...upload, tagState: 'suggested' },
      );
      if (!('error' in made)) return c.json({ result: 'published', scene_id: made.id }, 201);
    }
  }
  const payload = {
    platform, video_id: videoId, ...upload, video_title: facts.title,
    film_name: clean(b.film_name, 200) ?? '(film not identified)', wikidata_id: wikidataId,
    scene_name: sceneName, action_tag_ids: tags, violence_estimate: violence,
    note: clean(b.note, 500) ?? (approved ? 'From an approved channel, but the film match was uncertain.' : null),
  };
  await db.prepare("INSERT INTO review_items (id, kind, payload, created_at) VALUES (?, 'new_find', ?, ?)").bind(crypto.randomUUID(), JSON.stringify(payload), now()).run();
  return c.json({ result: 'queued_for_review' }, 201);
});

// --- Themes: the genre or niche each day's run took, so none is repeated ---

collector.post('/themes', async (c) => {
  const name = clean(((await c.req.json().catch(() => ({}))) as { name?: unknown }).name, 100);
  if (!name) return c.json({ error: 'Give the theme a name.' }, 400);
  await c.env.DB.prepare('INSERT INTO themes (id, name, searched_at) VALUES (?, ?, ?)').bind(crypto.randomUUID(), name, now()).run();
  return c.json({ ok: true }, 201);
});

// --- Upkeep: re-read older videos' details, and stand a video down when it has gone ---

collector.post('/upkeep', async (c) => {
  const db = c.env.DB;
  const cutoff = now() - STALE_AFTER;
  const stale = await db.prepare('SELECT id, platform, video_id FROM uploads WHERE refreshed_at < ? ORDER BY refreshed_at LIMIT 60').bind(cutoff).all<{ id: string; platform: string; video_id: string }>();
  const yt = stale.results.filter((u) => u.platform === 'youtube').slice(0, 50);
  const vm = c.env.VIMEO_TOKEN ? stale.results.filter((u) => u.platform === 'vimeo').slice(0, 10) : [];
  const facts = new Map<string, Found | null>();
  if (yt.length) {
    const got = await youtubeDetails(c.env, yt.map((u) => u.video_id));
    for (const u of yt) facts.set(u.id, got.find((g) => g.video_id === u.video_id) ?? null);
  }
  for (const u of vm) facts.set(u.id, await vimeoDetails(c.env, u.video_id));

  let gone = 0;
  const statements = [...facts].map(([id, f]) => {
    const playable = f?.embeddable ? 1 : 0;
    if (!playable) gone++;
    return db.prepare('UPDATE uploads SET playable = ?, refreshed_at = ?, channel_id = COALESCE(?, channel_id), channel_name = COALESCE(?, channel_name), duration_seconds = COALESCE(?, duration_seconds) WHERE id = ?')
      .bind(playable, now(), f?.channel_id ?? null, f?.channel_name ?? null, f?.duration_seconds ?? null, id);
  });
  if (statements.length) await db.batch(statements);
  const left = await db.prepare('SELECT COUNT(*) AS n FROM uploads WHERE refreshed_at < ?').bind(cutoff).first<{ n: number }>();
  // A scene whose every upload has gone drops out of the browse page on its own; a backup takes over where one exists.
  return c.json({ refreshed: statements.length, no_longer_playable: gone, still_needing_refresh: left?.n ?? 0 });
});
