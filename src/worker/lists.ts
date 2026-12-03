// Lists: named, ordered collections of scenes. Private unless the owner shares them; the team can feature shared ones.
import { Hono } from 'hono';
import { requireRole } from './auth';
import { type AppEnv, type Env, type User, hasRole, now } from './env';

const clean = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
interface ListRow { id: string; owner_id: string; name: string; description: string; visibility: string; featured: number }

/** A list this person may open: their own, a shared one, or any list for the team. */
async function readable(env: Env, user: User | null, id: string): Promise<ListRow | null> {
  const list = await env.DB.prepare('SELECT id, owner_id, name, description, visibility, featured FROM lists WHERE id = ?').bind(id).first<ListRow>();
  if (!list) return null;
  return list.owner_id === user?.id || list.visibility === 'shared' || hasRole(user, 'team') ? list : null;
}
const owned = (env: Env, user: User, id: string) =>
  env.DB.prepare('SELECT id FROM lists WHERE id = ? AND owner_id = ?').bind(id, user.id).first<{ id: string }>();
const touch = (env: Env, id: string) => env.DB.prepare('UPDATE lists SET last_used_at = ? WHERE id = ?').bind(now(), id);

/** The published scenes of a list, in list order, for playing straight through. */
export async function listPlayOrder(env: Env, user: User | null, id: string): Promise<{ name: string; ids: string[] } | null> {
  const list = await readable(env, user, id);
  if (!list) return null;
  const { results } = await env.DB.prepare(
    `SELECT e.scene_id FROM list_entries e JOIN scenes s ON s.id = e.scene_id
     WHERE e.list_id = ? AND s.status = 'published' ORDER BY e.position`,
  ).bind(id).all<{ scene_id: string }>();
  return { name: list.name, ids: results.map((r) => r.scene_id) };
}

export const lists = new Hono<AppEnv>();

const SUMMARY = `SELECT l.id, l.name, l.description, l.visibility, l.featured,
  (SELECT COUNT(*) FROM list_entries e JOIN scenes s ON s.id = e.scene_id WHERE e.list_id = l.id AND s.status = 'published') AS scene_count,
  (SELECT u.video_id FROM list_entries e JOIN uploads u ON u.scene_id = e.scene_id AND u.platform = 'youtube' AND u.playable = 1
   WHERE e.list_id = l.id ORDER BY e.position, u.rank LIMIT 1) AS cover_video_id`;

/** Featured lists, for the browse page. */
lists.get('/lists/featured', async (c) => {
  const { results } = await c.env.DB.prepare(`${SUMMARY} FROM lists l WHERE l.featured = 1 AND l.visibility = 'shared' ORDER BY l.last_used_at DESC LIMIT 12`).all();
  return c.json({ lists: results });
});

/** My lists, most recently used first. With ?scene=, each says whether it holds that scene. */
lists.get('/lists', requireRole('user'), async (c) => {
  const { results } = await c.env.DB.prepare(
    `${SUMMARY}, EXISTS (SELECT 1 FROM list_entries e WHERE e.list_id = l.id AND e.scene_id = ?2) AS has_scene
     FROM lists l WHERE l.owner_id = ?1 ORDER BY l.last_used_at DESC, l.rowid DESC`,
  ).bind(c.get('user')!.id, c.req.query('scene') ?? '').all();
  return c.json({ lists: results });
});

lists.post('/lists', requireRole('user'), async (c) => {
  const user = c.get('user')!;
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const name = clean(body.name, 100);
  if (!name) return c.json({ error: 'A list needs a name.' }, 400);
  const count = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM lists WHERE owner_id = ?').bind(user.id).first<{ n: number }>();
  if ((count?.n ?? 0) >= 200) return c.json({ error: 'You have reached 200 lists. Delete one first.' }, 409);
  const id = crypto.randomUUID();
  await c.env.DB.prepare('INSERT INTO lists (id, owner_id, name, description, last_used_at, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, user.id, name, clean(body.description, 1000) ?? '', now(), now())
    .run();
  return c.json({ list: { id, name } }, 201);
});

/** The A key: add to the most recently used list, making a first list if there is none. Pressing again undoes it. */
lists.post('/lists/quick-add', requireRole('user'), async (c) => {
  const user = c.get('user')!;
  const sceneId = String(((await c.req.json().catch(() => ({}))) as { scene_id?: unknown }).scene_id ?? '');
  if (!(await c.env.DB.prepare("SELECT 1 FROM scenes WHERE id = ? AND status = 'published'").bind(sceneId).first())) return c.json({ error: 'No such scene.' }, 404);
  let list = await c.env.DB.prepare('SELECT id, name FROM lists WHERE owner_id = ? ORDER BY last_used_at DESC, rowid DESC LIMIT 1').bind(user.id).first<{ id: string; name: string }>();
  if (!list) {
    list = { id: crypto.randomUUID(), name: 'My first list' };
    await c.env.DB.prepare('INSERT INTO lists (id, owner_id, name, last_used_at, created_at) VALUES (?, ?, ?, ?, ?)').bind(list.id, user.id, list.name, now(), now()).run();
  }
  const there = await c.env.DB.prepare('SELECT 1 FROM list_entries WHERE list_id = ? AND scene_id = ?').bind(list.id, sceneId).first();
  if (there) {
    await c.env.DB.prepare('DELETE FROM list_entries WHERE list_id = ? AND scene_id = ?').bind(list.id, sceneId).run();
    return c.json({ list, added: false });
  }
  await c.env.DB.batch([addEntry(c.env, list.id, sceneId), touch(c.env, list.id)]);
  return c.json({ list, added: true });
});

const addEntry = (env: Env, listId: string, sceneId: string) =>
  env.DB.prepare('INSERT OR IGNORE INTO list_entries (list_id, scene_id, position) VALUES (?1, ?2, (SELECT COALESCE(MAX(position), 0) + 1 FROM list_entries WHERE list_id = ?1))').bind(listId, sceneId);

lists.get('/lists/:id', async (c) => {
  const user = c.get('user');
  const list = await readable(c.env, user, c.req.param('id'));
  if (!list) return c.json({ error: 'This list is private or does not exist.' }, 404);
  const { results } = await c.env.DB.prepare(
    `SELECT s.id, s.name, e.note, t.name AS title_name, t.year AS title_year, g.name AS primary_action, u.platform, u.video_id
     FROM list_entries e JOIN scenes s ON s.id = e.scene_id JOIN titles t ON t.id = s.title_id
     LEFT JOIN tags g ON g.id = s.primary_action_tag_id
     LEFT JOIN uploads u ON u.id = (SELECT id FROM uploads WHERE scene_id = s.id AND playable = 1 ORDER BY rank LIMIT 1)
     WHERE e.list_id = ? AND s.status = 'published' ORDER BY e.position`,
  ).bind(list.id).all();
  const { owner_id, ...shown } = list;
  return c.json({ list: { ...shown, mine: owner_id === user?.id, can_feature: hasRole(user, 'team') }, scenes: results });
});

lists.put('/lists/:id', requireRole('user'), async (c) => {
  const user = c.get('user')!;
  if (!(await owned(c.env, user, c.req.param('id')))) return c.json({ error: 'No such list.' }, 404);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const name = clean(body.name, 100);
  if (!name) return c.json({ error: 'A list needs a name.' }, 400);
  const visibility = body.visibility === 'shared' ? 'shared' : 'private';
  // A list that stops being shared stops being featured.
  await c.env.DB.prepare('UPDATE lists SET name = ?, description = ?, visibility = ?, featured = CASE WHEN ? = 1 THEN featured ELSE 0 END WHERE id = ?')
    .bind(name, clean(body.description, 1000) ?? '', visibility, visibility === 'shared' ? 1 : 0, c.req.param('id'))
    .run();
  return c.json({ ok: true });
});

lists.delete('/lists/:id', requireRole('user'), async (c) => {
  const res = await c.env.DB.prepare('DELETE FROM lists WHERE id = ? AND owner_id = ?').bind(c.req.param('id'), c.get('user')!.id).run();
  return res.meta.changes ? c.json({ ok: true }) : c.json({ error: 'No such list.' }, 404);
});

lists.post('/lists/:id/featured', requireRole('team'), async (c) => {
  const { featured } = (await c.req.json().catch(() => ({}))) as { featured?: unknown };
  const res = await c.env.DB.prepare("UPDATE lists SET featured = ? WHERE id = ? AND visibility = 'shared'").bind(featured === false ? 0 : 1, c.req.param('id')).run();
  return res.meta.changes ? c.json({ ok: true }) : c.json({ error: 'Only a shared list can be featured.' }, 409);
});

lists.post('/lists/:id/entries', requireRole('user'), async (c) => {
  const user = c.get('user')!;
  const id = c.req.param('id');
  if (!(await owned(c.env, user, id))) return c.json({ error: 'No such list.' }, 404);
  const sceneId = String(((await c.req.json().catch(() => ({}))) as { scene_id?: unknown }).scene_id ?? '');
  if (!(await c.env.DB.prepare("SELECT 1 FROM scenes WHERE id = ? AND status = 'published'").bind(sceneId).first())) return c.json({ error: 'No such scene.' }, 404);
  const size = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM list_entries WHERE list_id = ?').bind(id).first<{ n: number }>();
  if ((size?.n ?? 0) >= 500) return c.json({ error: 'A list holds at most 500 scenes.' }, 409);
  await c.env.DB.batch([addEntry(c.env, id, sceneId), touch(c.env, id)]);
  return c.json({ ok: true }, 201);
});

lists.put('/lists/:id/entries/:scene', requireRole('user'), async (c) => {
  if (!(await owned(c.env, c.get('user')!, c.req.param('id')))) return c.json({ error: 'No such list.' }, 404);
  const { note } = (await c.req.json().catch(() => ({}))) as { note?: unknown };
  await c.env.DB.prepare('UPDATE list_entries SET note = ? WHERE list_id = ? AND scene_id = ?').bind(clean(note, 300), c.req.param('id'), c.req.param('scene')).run();
  return c.json({ ok: true });
});

lists.delete('/lists/:id/entries/:scene', requireRole('user'), async (c) => {
  if (!(await owned(c.env, c.get('user')!, c.req.param('id')))) return c.json({ error: 'No such list.' }, 404);
  await c.env.DB.prepare('DELETE FROM list_entries WHERE list_id = ? AND scene_id = ?').bind(c.req.param('id'), c.req.param('scene')).run();
  return c.json({ ok: true });
});

/** Saves a new order: the scene ids, first to last. */
lists.put('/lists/:id/order', requireRole('user'), async (c) => {
  const id = c.req.param('id');
  if (!(await owned(c.env, c.get('user')!, id))) return c.json({ error: 'No such list.' }, 404);
  const { scene_ids } = (await c.req.json().catch(() => ({}))) as { scene_ids?: unknown };
  const ids = (Array.isArray(scene_ids) ? scene_ids : []).filter((s): s is string => typeof s === 'string').slice(0, 500);
  if (!ids.length) return c.json({ error: 'Send the scenes in their new order.' }, 400);
  await c.env.DB.batch(ids.map((sceneId, i) => c.env.DB.prepare('UPDATE list_entries SET position = ? WHERE list_id = ? AND scene_id = ?').bind(i + 1, id, sceneId)));
  return c.json({ ok: true });
});
