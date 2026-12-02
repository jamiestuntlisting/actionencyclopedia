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

catalogue.post('/titles', requireRole('team'), async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const f = titleFields(body);
  if (!f.name) return c.json({ error: 'A title needs a name.' }, 400);
  if (f.wikidata_id) {
    const dupe = await c.env.DB.prepare('SELECT id FROM titles WHERE wikidata_id = ?').bind(f.wikidata_id).first<{ id: string }>();
    if (dupe) return c.json({ error: 'This film is already in the catalogue.', id: dupe.id }, 409);
  }
  const id = crypto.randomUUID();
  const cols = Object.keys(f);
  await c.env.DB.prepare(`INSERT INTO titles (id, ${cols.join(', ')}, created_at) VALUES (?, ${cols.map(() => '?').join(', ')}, ?)`)
    .bind(id, ...Object.values(f), now())
    .run();
  await replaceMany(c.env, 'title_genres', 'genre', id, list(body.genres));
  await replaceMany(c.env, 'title_countries', 'country', id, list(body.countries));
  await replaceMany(c.env, 'title_directors', 'director', id, list(body.directors));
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
     WHERE st.scene_id = ? AND st.state = 'published' ORDER BY g.position`,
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

catalogue.post('/scenes', requireRole('team'), async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const name = text(body.name);
  const video = parseVideoUrl(String(body.video_url ?? ''));
  const tags = await actionTagIds(c.env, body.action_tag_ids);
  if (!name) return c.json({ error: 'A scene needs a name.' }, 400);
  if (!video) return c.json({ error: 'Paste a YouTube or Vimeo link to a single video.' }, 400);
  if (!tags?.length) return c.json({ error: 'Pick at least one action type from the menu.' }, 400);
  const primary = tags.includes(String(body.primary_action_tag_id)) ? String(body.primary_action_tag_id) : tags[0];

  const title = await c.env.DB.prepare('SELECT id FROM titles WHERE id = ?').bind(String(body.title_id ?? '')).first();
  if (!title) return c.json({ error: 'Choose the film or show this scene is from.' }, 400);
  const taken = await c.env.DB.prepare('SELECT scene_id FROM uploads WHERE platform = ? AND video_id = ?')
    .bind(video.platform, video.videoId)
    .first<{ scene_id: string }>();
  if (taken) return c.json({ error: 'This video is already in the catalogue.', id: taken.scene_id }, 409);

  const id = crypto.randomUUID();
  const user = c.get('user')!;
  const violence = int(body.violence_estimate);
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO scenes (id, title_id, name, primary_action_tag_id, violence_estimate, season, episode, episode_director, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'published', ?)`,
    ).bind(id, body.title_id, name, primary, violence && violence >= 1 && violence <= 5 ? violence : null, int(body.season), int(body.episode), text(body.episode_director), now()),
    c.env.DB.prepare(
      'INSERT INTO uploads (id, scene_id, platform, video_id, rank, refreshed_at, added_by) VALUES (?, ?, ?, ?, 0, ?, ?)',
    ).bind(crypto.randomUUID(), id, video.platform, video.videoId, now(), user.id),
    ...tags.map((tag) =>
      c.env.DB.prepare("INSERT INTO scene_tags (scene_id, tag_id, applied_by, state, created_at) VALUES (?, ?, ?, 'published', ?)").bind(id, tag, user.id, now()),
    ),
  ]);
  return c.json({ scene: await loadScene(c.env, id) }, 201);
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

/** The public catalogue: published scenes, newest first, each with its best playable upload. */
catalogue.get('/scenes', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT s.id, s.name, s.violence_estimate, t.name AS title_name, t.year AS title_year, g.name AS primary_action,
            u.platform, u.video_id
     FROM scenes s
     JOIN titles t ON t.id = s.title_id
     LEFT JOIN tags g ON g.id = s.primary_action_tag_id
     LEFT JOIN uploads u ON u.id = (SELECT id FROM uploads WHERE scene_id = s.id AND playable = 1 ORDER BY rank LIMIT 1)
     WHERE s.status = 'published'
     ORDER BY s.created_at DESC, s.id LIMIT 60`,
  ).all();
  return c.json({ scenes: results });
});

/** The scene that plays after this one: the next older published scene, wrapping round to the newest. */
catalogue.get('/scenes/:id/next', async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT id FROM scenes WHERE status = 'published' ORDER BY created_at DESC, id",
  ).all<{ id: string }>();
  const ids = results.map((r) => r.id);
  const at = ids.indexOf(c.req.param('id'));
  const next = ids.length > 1 || at === -1 ? ids[(at + 1) % ids.length] : null;
  return c.json({ id: next ?? null });
});

/** Anyone can read a published scene; unpublished ones are for super users and above. */
catalogue.get('/scenes/:id', async (c) => {
  const scene = await loadScene(c.env, c.req.param('id'));
  if (!scene || ((scene as { status?: string }).status !== 'published' && !hasRole(c.get('user'), 'super_user'))) {
    return c.json({ error: 'No such scene.' }, 404);
  }
  return c.json({ scene });
});
