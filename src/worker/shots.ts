// Screenshots: a still the app grabs from the player on the person's own screen. Nothing is fetched from the
// video sites. Each one is private to its owner and labelled with its film, scene and time code.
import { Hono } from 'hono';
import { requireRole } from './auth';
import { type AppEnv, now } from './env';

const MAX_BYTES = 4 * 1024 * 1024;
const MAX_PER_ACCOUNT = 1000;
const clean = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

const LIST = `SELECT x.id, x.scene_id, x.time_seconds, x.note, x.created_at, s.name AS scene_name, t.id AS title_id, t.name AS title_name, t.year AS title_year,
  u.platform, u.video_id
  FROM screenshots x JOIN scenes s ON s.id = x.scene_id JOIN titles t ON t.id = s.title_id LEFT JOIN uploads u ON u.id = x.upload_id`;

export const shots = new Hono<AppEnv>();

shots.post('/scenes/:id/screenshots', requireRole('user'), async (c) => {
  const user = c.get('user')!;
  const at = Number(c.req.query('t'));
  if (!Number.isFinite(at) || at < 0) return c.json({ error: 'A screenshot needs its time in the scene.' }, 400);
  const scene = await c.env.DB.prepare("SELECT id FROM scenes WHERE id = ? AND status = 'published'").bind(c.req.param('id')).first<{ id: string }>();
  if (!scene) return c.json({ error: 'No such scene.' }, 404);
  const bytes = new Uint8Array(await c.req.arrayBuffer());
  // Only real JPEG pictures of a sensible size are stored.
  if (bytes.length < 100 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) return c.json({ error: 'That is not a picture.' }, 400);
  if (bytes.length > MAX_BYTES) return c.json({ error: 'That picture is too large.' }, 413);
  const have = await c.env.DB.prepare('SELECT COUNT(*) AS n FROM screenshots WHERE owner_id = ?').bind(user.id).first<{ n: number }>();
  if ((have?.n ?? 0) >= MAX_PER_ACCOUNT) return c.json({ error: `You have reached ${MAX_PER_ACCOUNT} screenshots. Delete some to take more.` }, 409);

  const id = crypto.randomUUID();
  const key = `${user.id}/${id}.jpg`;
  const upload = await c.env.DB.prepare('SELECT id FROM uploads WHERE scene_id = ? AND playable = 1 ORDER BY rank LIMIT 1').bind(scene.id).first<{ id: string }>();
  await c.env.SHOTS.put(key, bytes, { httpMetadata: { contentType: 'image/jpeg' } });
  await c.env.DB.prepare('INSERT INTO screenshots (id, scene_id, upload_id, owner_id, time_seconds, r2_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(id, scene.id, upload?.id ?? null, user.id, Math.floor(at), key, now())
    .run();
  return c.json({ screenshot: { id, time_seconds: Math.floor(at), note: null } }, 201);
});

/** My screenshots, newest first, with the films and action types they can be narrowed by. */
shots.get('/screenshots', requireRole('user'), async (c) => {
  const user = c.get('user')!;
  const db = c.env.DB;
  const [rows, tags] = await db.batch([
    db.prepare(`${LIST} WHERE x.owner_id = ? ORDER BY x.created_at DESC, x.rowid DESC`).bind(user.id),
    // A screenshot takes on its scene's action types.
    db.prepare(
      `SELECT DISTINCT x.scene_id, g.id, g.name FROM screenshots x JOIN scene_tags st ON st.scene_id = x.scene_id AND st.state IN ('published', 'suggested')
       JOIN tags g ON g.id = st.tag_id AND g.kind = 'action_type' WHERE x.owner_id = ?`,
    ).bind(user.id),
  ]);
  const byScene = new Map<string, { id: string; name: string }[]>();
  for (const t of tags.results as { scene_id: string; id: string; name: string }[]) byScene.set(t.scene_id, [...(byScene.get(t.scene_id) ?? []), { id: t.id, name: t.name }]);
  const all: Record<string, any>[] = (rows.results as Record<string, any>[]).map((r) => ({ ...r, actions: byScene.get(r.scene_id) ?? [] }));
  const film = c.req.query('film'), action = c.req.query('action');
  const uniq = <T extends { id: string }>(xs: T[]) => [...new Map(xs.map((x) => [x.id, x])).values()];
  return c.json({
    screenshots: all.filter((r) => (!film || r.title_id === film) && (!action || r.actions.some((a: { id: string }) => a.id === action))),
    films: uniq(all.map((r) => ({ id: r.title_id as string, name: r.title_name as string }))),
    actions: uniq(all.flatMap((r) => r.actions as { id: string; name: string }[])),
    total: all.length, limit: MAX_PER_ACCOUNT,
  });
});

/** My screenshots of one scene, for the screening room sidebar. */
shots.get('/scenes/:id/screenshots', requireRole('user'), async (c) => {
  const { results } = await c.env.DB.prepare('SELECT id, time_seconds, note FROM screenshots WHERE scene_id = ? AND owner_id = ? ORDER BY time_seconds').bind(c.req.param('id'), c.get('user')!.id).all();
  return c.json({ screenshots: results });
});

shots.get('/screenshots/:id/image', requireRole('user'), async (c) => {
  const row = await c.env.DB.prepare('SELECT r2_key FROM screenshots WHERE id = ? AND owner_id = ?').bind(c.req.param('id'), c.get('user')!.id).first<{ r2_key: string }>();
  const object = row && (await c.env.SHOTS.get(row.r2_key));
  if (!object) return c.json({ error: 'No such screenshot.' }, 404);
  return new Response(object.body, { headers: { 'content-type': 'image/jpeg', 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' } });
});

shots.put('/screenshots/:id', requireRole('user'), async (c) => {
  const { note } = (await c.req.json().catch(() => ({}))) as { note?: unknown };
  const res = await c.env.DB.prepare('UPDATE screenshots SET note = ? WHERE id = ? AND owner_id = ?').bind(clean(note, 300), c.req.param('id'), c.get('user')!.id).run();
  return res.meta.changes ? c.json({ ok: true }) : c.json({ error: 'No such screenshot.' }, 404);
});

shots.delete('/screenshots/:id', requireRole('user'), async (c) => {
  const row = await c.env.DB.prepare('SELECT r2_key FROM screenshots WHERE id = ? AND owner_id = ?').bind(c.req.param('id'), c.get('user')!.id).first<{ r2_key: string }>();
  if (!row) return c.json({ error: 'No such screenshot.' }, 404);
  await c.env.SHOTS.delete(row.r2_key);
  await c.env.DB.prepare('DELETE FROM screenshots WHERE id = ?').bind(c.req.param('id')).run();
  return c.json({ ok: true });
});
