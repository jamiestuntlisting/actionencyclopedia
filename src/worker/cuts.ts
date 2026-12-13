// Cuts (test): the shot-by-shot breakdown of a scene, made in a trusted person's browser and saved here so
// everyone sees the same one. One per scene, kept as a single file beside the screenshots. The stills inside it
// are small pictures grabbed from the player on that person's screen; no video is fetched.
import { Hono } from 'hono';
import { requireRole } from './auth';
import { type AppEnv, hasRole, now } from './env';
import { type Still, WordsError, writeWords } from './words';

const MAX_BYTES = 12 * 1024 * 1024;
const MAX_STILLS = 1500;
const MAX_STILL_CHARS = 150_000;
const key = (sceneId: string) => `cuts/${sceneId}.json`;
const still = (v: unknown) => (typeof v === 'string' && v.length <= MAX_STILL_CHARS && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(v) ? v : '');
/** A few plain words about what happens in a shot. */
const words = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, 80) : '');
const num = (v: unknown, max: number) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= max ? v : null);

/** Where the film's picture sat within the player: four fractions, or nothing. */
function frameOf(v: unknown) {
  const f = v as Record<string, unknown> | null;
  const x = num(f?.x, 1), y = num(f?.y, 1), w = num(f?.w, 1), h = num(f?.h, 1);
  return x == null || y == null || !w || !h ? null : { x, y, w, h };
}

export const cuts = new Hono<AppEnv>();

const visible = async (c: { env: AppEnv['Bindings']; get(k: 'user'): AppEnv['Variables']['user'] }, id: string) => {
  const scene = await c.env.DB.prepare('SELECT status FROM scenes WHERE id = ?').bind(id).first<{ status: string }>();
  return !!scene && (scene.status === 'published' || hasRole(c.get('user'), 'super_user'));
};

/** Which scenes have a saved breakdown, and how many shots each has, for the browse page. */
cuts.get('/cuts', async (c) => {
  const scenes: Record<string, number | null> = {};
  let cursor: string | undefined;
  do {
    const page = await c.env.SHOTS.list({ prefix: 'cuts/', cursor, include: ['customMetadata'] });
    for (const o of page.objects) scenes[o.key.slice(5, -5)] = Number(o.customMetadata?.shots) || null;
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return c.json({ scenes }, 200, { 'cache-control': 'no-store' });
});

cuts.get('/scenes/:id/cuts', async (c) => {
  const id = c.req.param('id');
  if (!(await visible(c, id))) return c.json({ error: 'No such scene.' }, 404);
  const object = await c.env.SHOTS.get(key(id));
  const can_save = hasRole(c.get('user'), 'super_user');
  // Whether the words can be written automatically here: only once the site has its key.
  const can_write = can_save && !!c.env.ANTHROPIC_API_KEY;
  if (!object) return c.json({ breakdown: null, can_save, can_write });
  return c.json({ breakdown: await object.json(), can_save, can_write }, 200, { 'cache-control': 'no-store' });
});

cuts.put('/scenes/:id/cuts', requireRole('super_user'), async (c) => {
  const id = c.req.param('id');
  if (!(await visible(c, id))) return c.json({ error: 'No such scene.' }, 404);
  const text = await c.req.text();
  if (text.length > MAX_BYTES) return c.json({ error: 'That breakdown is too large to save.' }, 413);
  let body: Record<string, unknown>;
  try { body = JSON.parse(text); } catch { return c.json({ error: 'That is not a breakdown.' }, 400); }
  const duration = num(body?.duration, 24 * 3600);
  if (!duration || !Array.isArray(body.cuts) || body.cuts.length > MAX_STILLS) return c.json({ error: 'That is not a breakdown.' }, 400);
  // Only the parts we know are kept, each checked, so nothing else can ride along.
  const list = [];
  for (const raw of body.cuts as Record<string, unknown>[]) {
    const t = num(raw?.t, duration), score = num(raw?.score, 1), thumb = still(raw?.thumb);
    if (t == null || score == null || !thumb) return c.json({ error: 'That is not a breakdown.' }, 400);
    list.push({ t, score, thumb, kind: raw.kind === 'change' ? 'change' : 'cut', ...(raw.pinned === true ? { pinned: true } : {}), ...(words(raw.text) ? { text: words(raw.text) } : {}) });
  }
  const breakdown = {
    sceneId: id, videoId: typeof body.videoId === 'string' ? body.videoId.slice(0, 64) : '', duration,
    first: still(body.first), firstText: words(body.firstText), cuts: list,
    threshold: num(body.threshold, 1) ?? 0.1, changeThreshold: num(body.changeThreshold, 1) ?? 0.12,
    frame: frameOf(body.frame),
    // How the camera moved: plain numbers, four to a look.
    ...(Array.isArray(body.motion) && body.motion.length <= 200_000 && body.motion.length % 4 === 0 && body.motion.every((v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 24 * 3600) ? { motion: body.motion as number[] } : {}),
    complete: body.complete === true, madeAt: now() * 1000, savedBy: c.get('user')!.id,
  };
  // The number of shots rides along with the file, so the browse page can show it without opening each one.
  const shots = 1 + list.filter((x) => x.kind === 'cut' && (x.pinned || x.score >= breakdown.threshold)).length;
  await c.env.SHOTS.put(key(id), JSON.stringify(breakdown), { httpMetadata: { contentType: 'application/json' }, customMetadata: { shots: String(shots) } });
  return c.json({ ok: true });
});

/**
 * Writes the plain words under the stills of a saved breakdown. Only the stills that have none are written,
 * unless everything is asked for again, so words a person typed are kept.
 */
cuts.post('/scenes/:id/cuts/words', requireRole('super_user'), async (c) => {
  const id = c.req.param('id');
  if (!c.env.ANTHROPIC_API_KEY) return c.json({ error: 'Writing the words is not set up yet: the site has no ANTHROPIC_API_KEY.' }, 503);
  const scene = await c.env.DB.prepare('SELECT s.name, t.name AS title, t.year FROM scenes s LEFT JOIN titles t ON t.id = s.title_id WHERE s.id = ?').bind(id).first<{ name: string; title: string | null; year: number | null }>();
  const object = scene && (await c.env.SHOTS.get(key(id)));
  if (!scene || !object) return c.json({ error: 'There is no saved breakdown for that scene.' }, 404);
  const again = (await c.req.json<{ again?: boolean }>().catch(() => null))?.again === true;
  const breakdown = await object.json<{ first: string; firstText?: string; cuts: Still[] }>();
  // The opening picture is a still like the others; it just lives in its own place in the file.
  const opening: Still | null = breakdown.first ? { t: 0, thumb: breakdown.first, text: breakdown.firstText || undefined } : null;
  const stills = [...(opening ? [opening] : []), ...breakdown.cuts];
  let written: number;
  try {
    written = await writeWords(c.env.ANTHROPIC_API_KEY, `"${scene.name}"${scene.title ? ` from ${scene.title}${scene.year ? ` (${scene.year})` : ''}` : ''}`, stills, again);
  } catch (e) {
    if (e instanceof WordsError) return c.json({ error: e.message }, e.status);
    throw e;
  }
  if (opening) breakdown.firstText = words(opening.text);
  for (const cut of breakdown.cuts) if (cut.text) cut.text = words(cut.text);
  if (written) await c.env.SHOTS.put(key(id), JSON.stringify(breakdown), { httpMetadata: { contentType: 'application/json' }, customMetadata: object.customMetadata });
  return c.json({ ok: true, written, breakdown });
});

cuts.delete('/scenes/:id/cuts', requireRole('super_user'), async (c) => {
  await c.env.SHOTS.delete(key(c.req.param('id')));
  return c.json({ ok: true });
});
