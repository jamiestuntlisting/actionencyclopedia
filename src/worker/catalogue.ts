import { Hono } from 'hono';
import { requireRole } from './auth';
import { type AppEnv, type Env, hasRole, now } from './env';
import { parseVideoUrl } from './video';
import { WikidataBusy, getTitle, searchTitles } from './wikidata';

export const catalogue = new Hono<AppEnv>();

const KINDS = ['film', 'short_film', 'show'];
const BUDGET_STATUS = ['confirmed', 'estimate', 'at_least', 'unknown'];
const STATUSES = ['published', 'in_review', 'hidden'];

const text = (v: unknown, max = 200) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const int = (v: unknown) => (Number.isInteger(Number(v)) && v !== '' && v != null ? Number(v) : null);
const num = (v: unknown) => (v !== '' && v != null && Number.isFinite(Number(v)) ? Number(v) : null);
const list = (v: unknown) => [...new Set((Array.isArray(v) ? v : []).map((x) => text(x, 100)).filter((x): x is string => !!x))];

// --- Wikidata lookup (team and above) ---

catalogue.get('/wikidata/search', requireRole('team'), async (c) => {
  const q = text(c.req.query('q'));
  if (!q) return c.json({ results: [] });
  try {
    return c.json({ results: await searchTitles(q) });
  } catch (err) {
    return c.json({ error: (err as Error).message }, err instanceof WikidataBusy ? 429 : 502);
  }
});

catalogue.get('/wikidata/:id', requireRole('team'), async (c) => {
  try {
    const title = await getTitle(c.req.param('id'));
    return title ? c.json({ title }) : c.json({ error: 'No such Wikidata entry.' }, 404);
  } catch (err) {
    return c.json({ error: (err as Error).message }, err instanceof WikidataBusy ? 429 : 502);
  }
});

// --- Titles ---

async function replaceMany(env: Env, table: string, column: string, titleId: string, items: string[]) {
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM ${table} WHERE title_id = ?`).bind(titleId),
    ...items.map((item) => env.DB.prepare(`INSERT INTO ${table} (title_id, ${column}) VALUES (?, ?)`).bind(titleId, item)),
  ]);
}

async function loadTitle(env: Env, id: string) {
  const title = await env.DB.prepare('SELECT * FROM titles WHERE id = ?').bind(id).first<Record<string, unknown>>();
  if (!title) return null;
  const col = async (table: string, column: string) =>
    (await env.DB.prepare(`SELECT ${column} AS v FROM ${table} WHERE title_id = ? ORDER BY ${column}`).bind(id).all<{ v: string }>()).results.map((r) => r.v);
  return {
    ...title,
    genres: await col('title_genres', 'genre'),
    countries: await col('title_countries', 'country'),
    directors: await col('title_directors', 'director'),
  };
}

function titleFields(body: Record<string, unknown>) {
  const amount = num(body.budget_amount);
  const status = BUDGET_STATUS.includes(body.budget_status as string) ? (body.budget_status as string) : amount != null ? 'confirmed' : 'unknown';
  return {
    kind: KINDS.includes(body.kind as string) ? (body.kind as string) : 'film',
    name: text(body.name),
    year: int(body.year),
    original_language: text(body.original_language, 60),
    stunt_coordinator: text(body.stunt_coordinator),
    fight_choreographer: text(body.fight_choreographer),
    second_unit_director: text(body.second_unit_director),
    budget_amount: amount,
    budget_currency: amount != null ? (text(body.budget_currency, 40) ?? 'USD') : null,
    budget_year: amount != null ? int(body.budget_year) : null,
    budget_source: amount != null ? text(body.budget_source) : null,
    budget_status: amount != null ? (status === 'unknown' ? 'confirmed' : status) : 'unknown',
    wikidata_id: /^Q\d+$/.test(String(body.wikidata_id ?? '')) ? String(body.wikidata_id) : null,
  };
}

/** Stores a new film or show and returns its id. The caller has checked the name and that it is not a duplicate. */
export async function insertTitle(env: Env, body: Record<string, unknown>): Promise<string> {
  const f = titleFields(body);
  const id = crypto.randomUUID();
  const cols = Object.keys(f);
  await env.DB.prepare(`INSERT INTO titles (id, ${cols.join(', ')}, created_at) VALUES (?, ${cols.map(() => '?').join(', ')}, ?)`)
    .bind(id, ...Object.values(f), now())
    .run();
  await replaceMany(env, 'title_genres', 'genre', id, list(body.genres));
  await replaceMany(env, 'title_countries', 'country', id, list(body.countries));
  await replaceMany(env, 'title_directors', 'director', id, list(body.directors));
  return id;
}

catalogue.post('/titles', requireRole('team'), async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const f = titleFields(body);
  if (!f.name) return c.json({ error: 'A title needs a name.' }, 400);
  if (f.wikidata_id) {
    const dupe = await c.env.DB.prepare('SELECT id FROM titles WHERE wikidata_id = ?').bind(f.wikidata_id).first<{ id: string }>();
    if (dupe) return c.json({ error: 'This film is already in the catalogue.', id: dupe.id }, 409);
  }
  const id = await insertTitle(c.env, body);
  return c.json({ title: await loadTitle(c.env, id) }, 201);
});

catalogue.put('/titles/:id', requireRole('super_user'), async (c) => {
  const id = c.req.param('id');
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const { wikidata_id: _keep, ...f } = titleFields(body);
  if (!f.name) return c.json({ error: 'A title needs a name.' }, 400);
  const cols = Object.keys(f);
  const res = await c.env.DB.prepare(`UPDATE titles SET ${cols.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`)
    .bind(...Object.values(f), id)
    .run();
  if (!res.meta.changes) return c.json({ error: 'No such title.' }, 404);
  await replaceMany(c.env, 'title_genres', 'genre', id, list(body.genres));
  await replaceMany(c.env, 'title_countries', 'country', id, list(body.countries));
  await replaceMany(c.env, 'title_directors', 'director', id, list(body.directors));
  return c.json({ title: await loadTitle(c.env, id) });
});

catalogue.get('/titles', requireRole('team'), async (c) => {
  const q = text(c.req.query('q')) ?? '';
  const { results } = await c.env.DB.prepare(
    `SELECT t.id, t.name, t.year, t.kind, (SELECT count(*) FROM scenes s WHERE s.title_id = t.id) AS scene_count
     FROM titles t WHERE t.name LIKE ? ORDER BY t.created_at DESC LIMIT 100`,
  )
    .bind(`%${q}%`)
    .all();
  return c.json({ titles: results });
});

catalogue.get('/titles/:id', requireRole('team'), async (c) => {
  const title = await loadTitle(c.env, c.req.param('id'));
  return title ? c.json({ title }) : c.json({ error: 'No such title.' }, 404);
});

// --- Scenes ---

async function actionTagIds(env: Env, raw: unknown): Promise<string[] | null> {
  const wanted = list(raw);
  if (!wanted.length) return [];
  const { results } = await env.DB.prepare(
    `SELECT id FROM tags WHERE kind = 'action_type' AND id IN (${wanted.map(() => '?').join(', ')})`,
  )
    .bind(...wanted)
    .all<{ id: string }>();
  return results.length === wanted.length ? wanted : null;
}

async function loadScene(env: Env, id: string) {
  const scene = await env.DB.prepare(
    `SELECT s.*, t.name AS title_name, t.year AS title_year, t.kind AS title_kind,
            t.budget_amount, t.budget_currency, t.budget_year, t.budget_status
     FROM scenes s JOIN titles t ON t.id = s.title_id WHERE s.id = ?`,
  )
    .bind(id)
    .first<Record<string, unknown>>();
  if (!scene) return null;
  const tags = await env.DB.prepare(
    `SELECT g.id, g.kind, g.name FROM scene_tags st JOIN tags g ON g.id = st.tag_id
     WHERE st.scene_id = ? AND (st.state = 'published' OR (st.state = 'suggested' AND g.kind = 'action_type')) ORDER BY g.position`,
  )
    .bind(id)
    .all();
  const uploads = await env.DB.prepare(
    'SELECT id, platform, video_id, channel_name, duration_seconds, rank, playable FROM uploads WHERE scene_id = ? ORDER BY rank',
  )
    .bind(id)
    .all();
  const directors = await env.DB.prepare('SELECT director FROM title_directors WHERE title_id = ? ORDER BY director')
    .bind(scene.title_id)
    .all<{ director: string }>();
  return { ...scene, directors: directors.results.map((r) => r.director), tags: tags.results, uploads: uploads.results };
}

/**
 * Adds a published scene with its first upload. Used when a team member adds one by hand and when
 * the review queue accepts a submitted video. Returns the new scene's id, or an error to show.
 */
export interface UploadFacts { channel_id?: string | null; channel_name?: string | null; duration_seconds?: number | null; tagState?: 'published' | 'suggested' }
export async function createScene(env: Env, body: Record<string, unknown>, addedBy: string | null, facts: UploadFacts = {}): Promise<{ id: string } | { error: string; status: 400 | 409; id?: string }> {
  const name = text(body.name);
  const video = parseVideoUrl(String(body.video_url ?? ''));
  const tags = await actionTagIds(env, body.action_tag_ids);
  if (!name) return { error: 'A scene needs a name.', status: 400 };
  if (!video) return { error: 'Paste a YouTube or Vimeo link to a single video.', status: 400 };
  if (!tags?.length) return { error: 'Pick at least one action type from the menu.', status: 400 };
  const primary = tags.includes(String(body.primary_action_tag_id)) ? String(body.primary_action_tag_id) : tags[0];

  const title = await env.DB.prepare('SELECT id FROM titles WHERE id = ?').bind(String(body.title_id ?? '')).first();
  if (!title) return { error: 'Choose the film or show this scene is from.', status: 400 };
  const taken = await env.DB.prepare('SELECT scene_id FROM uploads WHERE platform = ? AND video_id = ?')
    .bind(video.platform, video.videoId)
    .first<{ scene_id: string }>();
  if (taken) return { error: 'This video is already in the catalogue.', status: 409, id: taken.scene_id };

  const id = crypto.randomUUID();
  const violence = int(body.violence_estimate);
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO scenes (id, title_id, name, primary_action_tag_id, violence_estimate, season, episode, episode_director, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'published', ?)`,
    ).bind(id, body.title_id, name, primary, violence && violence >= 1 && violence <= 5 ? violence : null, int(body.season), int(body.episode), text(body.episode_director), now()),
    env.DB.prepare(
      'INSERT INTO uploads (id, scene_id, platform, video_id, channel_id, channel_name, duration_seconds, rank, refreshed_at, added_by) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)',
    ).bind(crypto.randomUUID(), id, video.platform, video.videoId, facts.channel_id ?? null, facts.channel_name ?? null, facts.duration_seconds ?? null, now(), addedBy),
    ...tags.map((tag) =>
      env.DB.prepare('INSERT INTO scene_tags (scene_id, tag_id, applied_by, state, created_at) VALUES (?, ?, ?, ?, ?)').bind(id, tag, addedBy ?? '', facts.tagState ?? 'published', now()),
    ),
  ]);
  return { id };
}

catalogue.post('/scenes', requireRole('team'), async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const made = await createScene(c.env, body, c.get('user')!.id);
  if ('error' in made) return c.json({ error: made.error, id: made.id }, made.status);
  return c.json({ scene: await loadScene(c.env, made.id) }, 201);
});

catalogue.put('/scenes/:id', requireRole('super_user'), async (c) => {
  const id = c.req.param('id');
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const user = c.get('user')!;
  const name = text(body.name);
  if (!name) return c.json({ error: 'A scene needs a name.' }, 400);
  const tags = await actionTagIds(c.env, body.action_tag_ids);
  if (!tags?.length) return c.json({ error: 'Pick at least one action type from the menu.' }, 400);
  const primary = tags.includes(String(body.primary_action_tag_id)) ? String(body.primary_action_tag_id) : tags[0];
  const existing = await c.env.DB.prepare('SELECT status FROM scenes WHERE id = ?').bind(id).first<{ status: string }>();
  if (!existing) return c.json({ error: 'No such scene.' }, 404);
  // Only team members and admins decide whether a scene is published.
  const status = hasRole(user, 'team') && STATUSES.includes(body.status as string) ? (body.status as string) : existing.status;
  const violence = int(body.violence_estimate);

  await c.env.DB.batch([
    c.env.DB.prepare(
      'UPDATE scenes SET name = ?, primary_action_tag_id = ?, violence_estimate = ?, season = ?, episode = ?, episode_director = ?, status = ? WHERE id = ?',
    ).bind(name, primary, violence && violence >= 1 && violence <= 5 ? violence : null, int(body.season), int(body.episode), text(body.episode_director), status, id),
    c.env.DB.prepare(
      "DELETE FROM scene_tags WHERE scene_id = ? AND state = 'published' AND tag_id IN (SELECT id FROM tags WHERE kind = 'action_type')",
    ).bind(id),
    ...tags.map((tag) =>
      c.env.DB.prepare("INSERT OR REPLACE INTO scene_tags (scene_id, tag_id, applied_by, state, created_at) VALUES (?, ?, ?, 'published', ?)").bind(id, tag, user.id, now()),
    ),
  ]);
  return c.json({ scene: await loadScene(c.env, id) });
});

catalogue.get('/team/scenes', requireRole('super_user'), async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT s.id, s.name, s.status, t.name AS title_name, t.year AS title_year, g.name AS primary_action,
            (SELECT platform || ':' || video_id FROM uploads u WHERE u.scene_id = s.id ORDER BY rank LIMIT 1) AS video
     FROM scenes s JOIN titles t ON t.id = s.title_id LEFT JOIN tags g ON g.id = s.primary_action_tag_id
     ORDER BY s.created_at DESC LIMIT 200`,
  ).all();
  return c.json({ scenes: results });
});

/** Anyone can read a published scene; unpublished ones are for super users and above. */
catalogue.get('/scenes/:id', async (c) => {
  const scene = await loadScene(c.env, c.req.param('id'));
  if (!scene || ((scene as { status?: string }).status !== 'published' && !hasRole(c.get('user'), 'super_user'))) {
    return c.json({ error: 'No such scene.' }, 404);
  }
  return c.json({ scene });
});
