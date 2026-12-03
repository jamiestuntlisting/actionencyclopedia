// What people add to a scene in the screening room: ratings, style tags, key moments and comments.
// What a regular user tags or stars is private to them; a super user's waits for approval; a team member's is published.
import { Hono } from 'hono';
import { requireRole } from './auth';
import { type AppEnv, type Env, type User, hasRole, now } from './env';

const SCALES = ['violence', 'realism', 'clarity', 'overall'] as const;
const ROTATION = ['realism', 'clarity', 'overall'] as const;

const stateFor = (user: User) => (hasRole(user, 'team') ? 'published' : hasRole(user, 'super_user') ? 'queued' : 'private');
const score = (v: unknown) => (Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 5 ? (v as number) : null);
const seconds = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 86400 ? Math.floor(v) : null);
const clean = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

/** A scene the viewer is allowed to see, or null. */
async function visibleScene(env: Env, user: User | null, id: string) {
  const scene = await env.DB.prepare('SELECT id, status, violence_estimate, primary_action_tag_id FROM scenes WHERE id = ?')
    .bind(id)
    .first<{ id: string; status: string; violence_estimate: number | null; primary_action_tag_id: string | null }>();
  return scene && (scene.status === 'published' || hasRole(user, 'super_user')) ? scene : null;
}

export const room = new Hono<AppEnv>();

/** Everything the sidebar and the rating gate need for one scene, as this viewer may see it. */
room.get('/scenes/:id/room', async (c) => {
  const user = c.get('user');
  const scene = await visibleScene(c.env, user, c.req.param('id'));
  if (!scene) return c.json({ error: 'No such scene.' }, 404);
  const me = user?.id ?? '';
  const db = c.env.DB;
  const [tags, moments, comments, averages, mine, rotation, suggested, checked] = await db.batch([
    db.prepare(
      `SELECT g.id, g.name, g.grp, st.state, st.applied_by = ?2 AS mine FROM scene_tags st JOIN tags g ON g.id = st.tag_id
       WHERE st.scene_id = ?1 AND g.kind = 'style' AND (st.state = 'published' OR st.applied_by = ?2) ORDER BY g.position`,
    ).bind(scene.id, me),
    db.prepare(
      `SELECT id, time_seconds, label, state, added_by = ?2 AS mine FROM key_moments
       WHERE scene_id = ?1 AND (state = 'published' OR added_by = ?2) ORDER BY time_seconds, created_at`,
    ).bind(scene.id, me),
    db.prepare(
      `SELECT m.id, m.body, m.time_seconds, m.kind, m.hidden, m.created_at, m.author_id = ?2 AS mine, u.email
       FROM comments m JOIN users u ON u.id = m.author_id WHERE m.scene_id = ?1 ORDER BY m.created_at`,
    ).bind(scene.id, me),
    db.prepare('SELECT scale, AVG(score) AS average, COUNT(*) AS votes FROM ratings WHERE scene_id = ? GROUP BY scale').bind(scene.id),
    db.prepare('SELECT scale, score FROM ratings WHERE scene_id = ? AND user_id = ?').bind(scene.id, me),
    db.prepare("SELECT COUNT(*) AS n FROM ratings WHERE user_id = ? AND scale = 'violence'").bind(me),
    db.prepare(
      `SELECT g.id, g.name FROM scene_tags st JOIN tags g ON g.id = st.tag_id
       WHERE st.scene_id = ? AND st.state = 'suggested' ORDER BY st.created_at LIMIT 1`,
    ).bind(scene.id),
    db.prepare('SELECT tag_id FROM label_checks WHERE scene_id = ? AND user_id = ?').bind(scene.id, me),
  ]);

  const canHide = hasRole(user, 'super_user');
  const isTeam = hasRole(user, 'team');
  const shown = (comments.results as Record<string, any>[])
    .filter((m) => (m.kind === 'team_note' ? isTeam : !m.hidden || canHide))
    // People are shown by the part of their address before the @, never the whole address.
    .map(({ email, ...m }) => ({ ...m, author: String(email).split('@')[0] }));

  const my = Object.fromEntries((mine.results as { scale: string; score: number }[]).map((r) => [r.scale, r.score]));
  const avg = Object.fromEntries((averages.results as { scale: string; average: number; votes: number }[]).map((r) => [r.scale, { average: r.average, votes: r.votes }]));
  // The third tap checks a label the collector suggested, or failing that the scene's main action type.
  let check: { id: string; name: string } | null = (suggested.results as { id: string; name: string }[])[0] ?? null;
  if (!check && scene.primary_action_tag_id) {
    check = await db.prepare('SELECT id, name FROM tags WHERE id = ?').bind(scene.primary_action_tag_id).first<{ id: string; name: string }>();
  }
  if (check && (checked.results as { tag_id: string }[]).some((r) => r.tag_id === check!.id)) check = null;

  return c.json({
    style_tags: tags.results,
    moments: moments.results,
    comments: shown,
    ratings: avg,
    // Once anyone has voted, their average replaces the starting estimate.
    violence: avg.violence ? Math.round(avg.violence.average) : scene.violence_estimate,
    my_ratings: my,
    gate: user && my.violence == null
      ? { scale: ROTATION[((rotation.results as { n: number }[])[0]?.n ?? 0) % ROTATION.length], check }
      : null,
    can: { sign_in: !user, label: !!user, hide: canHide, team_notes: isTeam, new_tags: canHide, skip_gate: !user || user.tier !== 'student_film' || hasRole(user, 'super_user') },
    state: user ? stateFor(user) : null,
  });
});

room.post('/scenes/:id/ratings', requireRole('user'), async (c) => {
  const user = c.get('user')!;
  const scene = await visibleScene(c.env, user, c.req.param('id'));
  if (!scene) return c.json({ error: 'No such scene.' }, 404);
  const body = (await c.req.json().catch(() => ({}))) as { ratings?: Record<string, unknown>; check?: { tag_id?: unknown; answer?: unknown } };
  const given = SCALES.map((s) => [s, score(body.ratings?.[s])] as const).filter(([, v]) => v != null);
  if (!given.length) return c.json({ error: 'Give a rating from 1 to 5.' }, 400);
  const statements = given.map(([scale, value]) =>
    c.env.DB.prepare(
      `INSERT INTO ratings (scene_id, user_id, scale, score, created_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (scene_id, user_id, scale) DO UPDATE SET score = excluded.score`,
    ).bind(scene.id, user.id, scale, value, now()),
  );
  if (typeof body.check?.tag_id === 'string' && typeof body.check.answer === 'boolean') {
    const onScene = await c.env.DB.prepare(
      'SELECT 1 FROM scene_tags WHERE scene_id = ?1 AND tag_id = ?2 UNION SELECT 1 FROM scenes WHERE id = ?1 AND primary_action_tag_id = ?2',
    ).bind(scene.id, body.check.tag_id).first();
    if (onScene) {
      statements.push(
        c.env.DB.prepare('INSERT OR REPLACE INTO label_checks (scene_id, user_id, tag_id, answer, created_at) VALUES (?, ?, ?, ?, ?)').bind(scene.id, user.id, body.check.tag_id, body.check.answer ? 1 : 0, now()),
      );
    }
  }
  await c.env.DB.batch(statements);
  return c.json({ ok: true });
});

// --- Style tags ---

room.post('/scenes/:id/style-tags', requireRole('user'), async (c) => {
  const user = c.get('user')!;
  const scene = await visibleScene(c.env, user, c.req.param('id'));
  if (!scene) return c.json({ error: 'No such scene.' }, 404);
  const { tag_id } = (await c.req.json().catch(() => ({}))) as { tag_id?: unknown };
  const tag = await c.env.DB.prepare("SELECT id FROM tags WHERE id = ? AND kind = 'style'").bind(String(tag_id ?? '')).first();
  if (!tag) return c.json({ error: 'Pick a style tag from the menu.' }, 400);
  const state = stateFor(user);
  // A team member's tag replaces anyone's earlier private or waiting copy of the same tag for everyone's view.
  await c.env.DB.prepare('INSERT OR REPLACE INTO scene_tags (scene_id, tag_id, applied_by, state, created_at) VALUES (?, ?, ?, ?, ?)')
    .bind(scene.id, tag_id, user.id, state, now())
    .run();
  return c.json({ ok: true, state });
});

room.delete('/scenes/:id/style-tags/:tag', requireRole('user'), async (c) => {
  const user = c.get('user')!;
  // Team members can take a published style tag off; everyone else removes only their own.
  const sql = hasRole(user, 'team')
    ? "DELETE FROM scene_tags WHERE scene_id = ?1 AND tag_id = ?2 AND (applied_by = ?3 OR state = 'published') AND tag_id IN (SELECT id FROM tags WHERE kind = 'style')"
    : "DELETE FROM scene_tags WHERE scene_id = ?1 AND tag_id = ?2 AND applied_by = ?3 AND tag_id IN (SELECT id FROM tags WHERE kind = 'style')";
  await c.env.DB.prepare(sql).bind(c.req.param('id'), c.req.param('tag'), user.id).run();
  return c.json({ ok: true });
});

/** Super users and above can add a new choice to the tag menus. */
room.post('/tags', requireRole('super_user'), async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const kind = body.kind === 'action_type' ? 'action_type' : 'style';
  const name = clean(body.name, 40);
  const grp = clean(body.grp, 40) ?? 'Other';
  if (!name) return c.json({ error: 'A tag needs a name.' }, 400);
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const id = `${kind}:${slug}`;
  const clash = await c.env.DB.prepare('SELECT id FROM tags WHERE id = ? OR (kind = ? AND lower(name) = lower(?))').bind(id, kind, name).first();
  if (!slug || clash) return c.json({ error: 'That tag is already in the menu.' }, 409);
  await c.env.DB.prepare('INSERT INTO tags (id, kind, name, grp, position, created_by) VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM tags), ?)')
    .bind(id, kind, name, grp, c.get('user')!.id)
    .run();
  return c.json({ tag: { id, kind, name, grp } }, 201);
});

// --- Key moments ---

room.post('/scenes/:id/moments', requireRole('user'), async (c) => {
  const user = c.get('user')!;
  const scene = await visibleScene(c.env, user, c.req.param('id'));
  if (!scene) return c.json({ error: 'No such scene.' }, 404);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const at = seconds(body.time_seconds);
  if (at == null) return c.json({ error: 'A key moment needs a time.' }, 400);
  const id = crypto.randomUUID();
  const state = stateFor(user);
  await c.env.DB.prepare('INSERT INTO key_moments (id, scene_id, time_seconds, label, added_by, state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(id, scene.id, at, clean(body.label, 80), user.id, state, now())
    .run();
  return c.json({ moment: { id, time_seconds: at, label: clean(body.label, 80), state, mine: 1 } }, 201);
});

const ownMoment = (user: User) => (hasRole(user, 'team') ? '(added_by = ?2 OR 1)' : 'added_by = ?2');

room.put('/moments/:id', requireRole('user'), async (c) => {
  const user = c.get('user')!;
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const res = await c.env.DB.prepare(`UPDATE key_moments SET label = ?3 WHERE id = ?1 AND ${ownMoment(user)}`)
    .bind(c.req.param('id'), user.id, clean(body.label, 80))
    .run();
  return res.meta.changes ? c.json({ ok: true }) : c.json({ error: 'No such key moment.' }, 404);
});

room.delete('/moments/:id', requireRole('user'), async (c) => {
  const user = c.get('user')!;
  const res = await c.env.DB.prepare(`DELETE FROM key_moments WHERE id = ?1 AND ${ownMoment(user)}`).bind(c.req.param('id'), user.id).run();
  return res.meta.changes ? c.json({ ok: true }) : c.json({ error: 'No such key moment.' }, 404);
});

// --- Comments ---

room.post('/scenes/:id/comments', requireRole('user'), async (c) => {
  const user = c.get('user')!;
  const scene = await visibleScene(c.env, user, c.req.param('id'));
  if (!scene) return c.json({ error: 'No such scene.' }, 404);
  const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const text = clean(body.body, 1000);
  if (!text) return c.json({ error: 'Write something first.' }, 400);
  const kind = body.kind === 'team_note' ? 'team_note' : 'public';
  if (kind === 'team_note' && !hasRole(user, 'team')) return c.json({ error: 'Team notes are for team members.' }, 403);
  const id = crypto.randomUUID();
  await c.env.DB.prepare('INSERT INTO comments (id, scene_id, author_id, body, time_seconds, kind, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(id, scene.id, user.id, text, seconds(body.time_seconds), kind, now())
    .run();
  return c.json({ ok: true, id }, 201);
});

room.post('/comments/:id/report', requireRole('user'), async (c) => {
  const res = await c.env.DB.prepare("UPDATE comments SET report_count = report_count + 1 WHERE id = ? AND kind = 'public' AND author_id != ?")
    .bind(c.req.param('id'), c.get('user')!.id)
    .run();
  return res.meta.changes ? c.json({ ok: true }) : c.json({ error: 'No such comment.' }, 404);
});

room.post('/comments/:id/hide', requireRole('super_user'), async (c) => {
  const { hidden } = (await c.req.json().catch(() => ({}))) as { hidden?: unknown };
  const res = await c.env.DB.prepare('UPDATE comments SET hidden = ? WHERE id = ?').bind(hidden === false ? 0 : 1, c.req.param('id')).run();
  return res.meta.changes ? c.json({ ok: true }) : c.json({ error: 'No such comment.' }, 404);
});

room.delete('/comments/:id', requireRole('user'), async (c) => {
  const user = c.get('user')!;
  const res = await c.env.DB.prepare(`DELETE FROM comments WHERE id = ?1 AND ${hasRole(user, 'team') ? '(author_id = ?2 OR 1)' : 'author_id = ?2'}`)
    .bind(c.req.param('id'), user.id)
    .run();
  return res.meta.changes ? c.json({ ok: true }) : c.json({ error: 'No such comment.' }, 404);
});
