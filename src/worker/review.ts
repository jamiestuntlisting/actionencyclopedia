// The review queue: videos people submit, suggested corrections, super users' tags and key moments,
// and reported comments. Team members and admins confirm, correct or reject each one.
import { Hono } from 'hono';
import { requireRole } from './auth';
import { createScene, insertTitle } from './catalogue';
import { type AppEnv, hasRole, now } from './env';
import { parseVideoUrl } from './video';
import { WikidataBusy, getTitle } from './wikidata';

const clean = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const name = (email: unknown) => (typeof email === 'string' ? email.split('@')[0] : 'someone');
const videoUrl = (platform: string, id: string) => (platform === 'vimeo' ? `https://vimeo.com/${id}` : `https://www.youtube.com/watch?v=${id}`);

export const review = new Hono<AppEnv>();

/** Anyone signed in can put a video forward. It waits in the queue; nothing is published. */
review.post('/videos/submit', requireRole('user'), async (c) => {
  const user = c.get('user')!;
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const video = parseVideoUrl(String(body.video_url ?? ''));
  const film = clean(body.film_name, 200);
  if (!video) return c.json({ error: 'Paste a YouTube or Vimeo link to a single video.' }, 400);
  if (!film) return c.json({ error: 'Say which film or show the scene is from.' }, 400);
  const inCatalogue = await c.env.DB.prepare('SELECT scene_id FROM uploads WHERE platform = ? AND video_id = ?').bind(video.platform, video.videoId).first();
  if (inCatalogue) return c.json({ error: 'This video is already in the catalogue.' }, 409);
  const waiting = await c.env.DB.prepare(
    "SELECT id FROM review_items WHERE outcome IS NULL AND kind IN ('new_find', 'user_video') AND json_extract(payload, '$.platform') = ? AND json_extract(payload, '$.video_id') = ?",
  ).bind(video.platform, video.videoId).first();
  if (waiting) return c.json({ error: 'This video is already waiting for review.' }, 409);
  const mine = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM review_items WHERE proposed_by = ? AND outcome IS NULL AND kind = 'user_video'").bind(user.id).first<{ n: number }>();
  if ((mine?.n ?? 0) >= 20 && !hasRole(user, 'super_user')) return c.json({ error: 'You have 20 videos waiting for review. Wait for some to be looked at first.' }, 429);

  const tags = (Array.isArray(body.action_tag_ids) ? body.action_tag_ids : []).filter((t): t is string => typeof t === 'string').slice(0, 16);
  const payload = { platform: video.platform, video_id: video.videoId, film_name: film, scene_name: clean(body.scene_name, 200), action_tag_ids: tags, note: clean(body.note, 500) };
  await c.env.DB.prepare("INSERT INTO review_items (id, kind, payload, proposed_by, created_at) VALUES (?, 'user_video', ?, ?, ?)")
    .bind(crypto.randomUUID(), JSON.stringify(payload), user.id, now())
    .run();
  return c.json({ ok: true }, 201);
});

/** "Suggest a correction" on a scene. Filmmakers use it to send their film's budget. */
review.post('/scenes/:id/corrections', requireRole('user'), async (c) => {
  const user = c.get('user')!;
  const message = clean(((await c.req.json().catch(() => ({}))) as { message?: unknown }).message, 1000);
  if (!message) return c.json({ error: 'Say what should change.' }, 400);
  const scene = await c.env.DB.prepare("SELECT id FROM scenes WHERE id = ? AND status = 'published'").bind(c.req.param('id')).first();
  if (!scene) return c.json({ error: 'No such scene.' }, 404);
  await c.env.DB.prepare("INSERT INTO review_items (id, kind, payload, proposed_by, created_at) VALUES (?, 'correction', ?, ?, ?)")
    .bind(crypto.randomUUID(), JSON.stringify({ scene_id: c.req.param('id'), message }), user.id, now())
    .run();
  return c.json({ ok: true }, 201);
});

review.get('/review', requireRole('team'), async (c) => {
  const db = c.env.DB;
  const [items, tags, moments, comments] = await db.batch([
    db.prepare('SELECT r.id, r.kind, r.payload, r.created_at, u.email FROM review_items r LEFT JOIN users u ON u.id = r.proposed_by WHERE r.outcome IS NULL ORDER BY r.created_at LIMIT 200'),
    db.prepare(
      `SELECT st.scene_id, st.tag_id, st.applied_by, g.name AS tag_name, s.name AS scene_name, u.email
       FROM scene_tags st JOIN tags g ON g.id = st.tag_id JOIN scenes s ON s.id = st.scene_id LEFT JOIN users u ON u.id = st.applied_by
       WHERE st.state = 'queued' ORDER BY st.created_at LIMIT 200`,
    ),
    db.prepare(
      `SELECT k.id, k.scene_id, k.time_seconds, k.label, s.name AS scene_name, u.email
       FROM key_moments k JOIN scenes s ON s.id = k.scene_id LEFT JOIN users u ON u.id = k.added_by
       WHERE k.state = 'queued' ORDER BY k.created_at LIMIT 200`,
    ),
    db.prepare(
      `SELECT m.id, m.scene_id, m.body, m.report_count, s.name AS scene_name, u.email
       FROM comments m JOIN scenes s ON s.id = m.scene_id JOIN users u ON u.id = m.author_id
       WHERE m.report_count > 0 AND m.hidden = 0 AND m.kind = 'public' ORDER BY m.report_count DESC LIMIT 200`,
    ),
  ]);
  const who = ({ email, ...row }: Record<string, any>): Record<string, any> => ({ ...row, by: name(email) });
  const videos: unknown[] = [], corrections: unknown[] = [];
  const sceneNames = new Map<string, string>();
  const open: Record<string, any>[] = (items.results as Record<string, any>[]).map((r) => ({ ...who(r), payload: JSON.parse(r.payload) }));
  const ids = [...new Set(open.filter((r) => r.kind === 'correction').map((r) => r.payload.scene_id as string))];
  if (ids.length) {
    const rows = await db.prepare(`SELECT id, name FROM scenes WHERE id IN (${ids.map(() => '?').join(', ')})`).bind(...ids).all<{ id: string; name: string }>();
    for (const r of rows.results) sceneNames.set(r.id, r.name);
  }
  for (const r of open) {
    if (r.kind === 'correction') corrections.push({ id: r.id, by: r.by, created_at: r.created_at, scene_id: r.payload.scene_id, scene_name: sceneNames.get(r.payload.scene_id) ?? '(scene removed)', message: r.payload.message });
    else if (r.kind === 'new_find' || r.kind === 'user_video') videos.push({ id: r.id, kind: r.kind, by: r.kind === 'new_find' ? 'the collector' : r.by, created_at: r.created_at, ...r.payload, url: videoUrl(r.payload.platform, r.payload.video_id) });
  }
  return c.json({ videos, corrections, tags: tags.results.map((r) => who(r as Record<string, any>)), moments: moments.results.map((r) => who(r as Record<string, any>)), comments: comments.results.map((r) => who(r as Record<string, any>)) });
});

/** How many things wait, for the badge beside the Review link. */
review.get('/review/count', requireRole('team'), async (c) => {
  const row = await c.env.DB.prepare(
    `SELECT (SELECT COUNT(*) FROM review_items WHERE outcome IS NULL) + (SELECT COUNT(*) FROM scene_tags WHERE state = 'queued')
          + (SELECT COUNT(*) FROM key_moments WHERE state = 'queued') + (SELECT COUNT(*) FROM comments WHERE report_count > 0 AND hidden = 0 AND kind = 'public') AS n`,
  ).first<{ n: number }>();
  return c.json({ count: row?.n ?? 0 });
});

const decide = (c: { env: AppEnv['Bindings'] }, id: string, outcome: string, by: string) =>
  c.env.DB.prepare('UPDATE review_items SET outcome = ?, decided_by = ?, decided_at = ? WHERE id = ? AND outcome IS NULL').bind(outcome, by, now(), id);

/** Accept a submitted video as a scene, with whatever the reviewer corrected, or reject it. */
review.post('/review/videos/:id', requireRole('team'), async (c) => {
  const user = c.get('user')!;
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const item = await c.env.DB.prepare("SELECT payload, proposed_by FROM review_items WHERE id = ? AND outcome IS NULL AND kind IN ('new_find', 'user_video')")
    .bind(c.req.param('id'))
    .first<{ payload: string; proposed_by: string | null }>();
  if (!item) return c.json({ error: 'This item has already been dealt with.' }, 404);
  if (body.accept === false) {
    await decide(c, c.req.param('id'), 'rejected', user.id).run();
    return c.json({ ok: true });
  }
  const p = JSON.parse(item.payload) as { platform: string; video_id: string; scene_name: string | null; action_tag_ids: string[]; wikidata_id?: string | null; channel_id?: string; channel_name?: string; duration_seconds?: number };
  // When the reviewer leaves the film alone, use the film the collector already matched, adding it to the catalogue if it is new.
  if (!body.title_id && p.wikidata_id) {
    let titleId = (await c.env.DB.prepare('SELECT id FROM titles WHERE wikidata_id = ?').bind(p.wikidata_id).first<{ id: string }>())?.id;
    if (!titleId) {
      try {
        const t = await getTitle(p.wikidata_id);
        if (t) titleId = await insertTitle(c.env, { ...t, budget_source: t.budget_amount != null ? 'Wikidata' : null });
      } catch (err) {
        if (err instanceof WikidataBusy) return c.json({ error: 'Wikidata is busy. Wait a minute and try again.' }, 429);
        throw err;
      }
    }
    if (titleId) body.title_id = titleId;
  }
  const made = await createScene(c.env, { ...body, video_url: videoUrl(p.platform, p.video_id) }, item.proposed_by, p);
  if ('error' in made) return c.json({ error: made.error }, made.status);
  const same = body.name === p.scene_name && JSON.stringify([...((body.action_tag_ids as string[]) ?? [])].sort()) === JSON.stringify([...p.action_tag_ids].sort());
  await decide(c, c.req.param('id'), same ? 'confirmed' : 'corrected', user.id).run();
  return c.json({ ok: true, scene_id: made.id }, 201);
});

/** A correction is acted on by hand in the scene editor; this records that it was, or was turned down. */
review.post('/review/corrections/:id', requireRole('team'), async (c) => {
  const { done } = (await c.req.json().catch(() => ({}))) as { done?: unknown };
  const res = await decide(c, c.req.param('id'), done === false ? 'rejected' : 'confirmed', c.get('user')!.id).run();
  return res.meta.changes ? c.json({ ok: true }) : c.json({ error: 'This item has already been dealt with.' }, 404);
});

// A turned-down tag or key moment goes back to being private to the person who added it.
const record = (c: { env: AppEnv['Bindings'] }, kind: string, payload: object, proposer: string | null, approve: boolean, by: string) =>
  c.env.DB.prepare('INSERT INTO review_items (id, kind, payload, proposed_by, outcome, decided_by, decided_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(crypto.randomUUID(), kind, JSON.stringify(payload), proposer, approve ? 'confirmed' : 'rejected', by, now(), now());

review.post('/review/tags', requireRole('team'), async (c) => {
  const b = (await c.req.json().catch(() => ({}))) as { scene_id?: string; tag_id?: string; applied_by?: string; approve?: boolean };
  const approve = b.approve !== false;
  const res = await c.env.DB.prepare("UPDATE scene_tags SET state = ? WHERE scene_id = ? AND tag_id = ? AND applied_by = ? AND state = 'queued'")
    .bind(approve ? 'published' : 'private', b.scene_id ?? '', b.tag_id ?? '', b.applied_by ?? '')
    .run();
  if (!res.meta.changes) return c.json({ error: 'This item has already been dealt with.' }, 404);
  await record(c, 'super_user_tag', { scene_id: b.scene_id, tag_id: b.tag_id }, b.applied_by ?? null, approve, c.get('user')!.id).run();
  return c.json({ ok: true });
});

review.post('/review/moments/:id', requireRole('team'), async (c) => {
  const b = (await c.req.json().catch(() => ({}))) as { approve?: boolean };
  const approve = b.approve !== false;
  const moment = await c.env.DB.prepare("SELECT scene_id, added_by FROM key_moments WHERE id = ? AND state = 'queued'").bind(c.req.param('id')).first<{ scene_id: string; added_by: string | null }>();
  if (!moment) return c.json({ error: 'This item has already been dealt with.' }, 404);
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE key_moments SET state = ? WHERE id = ?').bind(approve ? 'published' : 'private', c.req.param('id')),
    record(c, 'super_user_moment', { scene_id: moment.scene_id, moment_id: c.req.param('id') }, moment.added_by, approve, c.get('user')!.id),
  ]);
  return c.json({ ok: true });
});

/** A reported comment is either hidden or the reports are set aside. */
review.post('/review/comments/:id', requireRole('team'), async (c) => {
  const { hide } = (await c.req.json().catch(() => ({}))) as { hide?: unknown };
  const res = await c.env.DB.prepare(hide === false ? 'UPDATE comments SET report_count = 0 WHERE id = ?' : 'UPDATE comments SET hidden = 1 WHERE id = ?').bind(c.req.param('id')).run();
  return res.meta.changes ? c.json({ ok: true }) : c.json({ error: 'No such comment.' }, 404);
});

// --- Approved channels: the collector publishes clips from these without review. Admin only. ---

review.get('/admin/channels', requireRole('admin'), async (c) => {
  const { results } = await c.env.DB.prepare('SELECT platform, channel_id, name FROM approved_channels ORDER BY name').all();
  return c.json({ channels: results });
});

review.post('/admin/channels', requireRole('admin'), async (c) => {
  const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const platform = b.platform === 'vimeo' ? 'vimeo' : 'youtube';
  const id = clean(b.channel_id, 100), label = clean(b.name, 100);
  if (!id || !label || /\s/.test(id)) return c.json({ error: 'Give the channel a name and its ID (no spaces).' }, 400);
  await c.env.DB.prepare('INSERT OR REPLACE INTO approved_channels (platform, channel_id, name) VALUES (?, ?, ?)').bind(platform, id, label).run();
  return c.json({ ok: true }, 201);
});

review.post('/admin/channels/remove', requireRole('admin'), async (c) => {
  const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  await c.env.DB.prepare('DELETE FROM approved_channels WHERE platform = ? AND channel_id = ?').bind(String(b.platform ?? ''), String(b.channel_id ?? '')).run();
  return c.json({ ok: true });
});
