import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { client, makeEnv } from './helpers';

describe('screenshots', () => {
  let ctx: Awaited<ReturnType<typeof makeEnv>>;
  let team: ReturnType<typeof client>, fan: ReturnType<typeof client>, other: ReturnType<typeof client>;
  let a: string, b: string;
  const json = async (res: Response | Promise<Response>) => (await (await res).json()) as any;
  const jpeg = (size = 500) => { const x = new Uint8Array(size); x.set([0xff, 0xd8, 0xff, 0xe0]); return x; };
  const snap = (who: ReturnType<typeof client>, scene: string, t: number | string, body: Uint8Array = jpeg()) =>
    who.call(`/api/scenes/${scene}/screenshots?t=${t}`, { method: 'POST', headers: { 'content-type': 'image/jpeg' }, body: body as unknown as BodyInit });

  beforeEach(async () => {
    ctx = await makeEnv({ ADMIN_EMAILS: 'boss@example.com' });
    team = client(ctx.env); fan = client(ctx.env); other = client(ctx.env);
    await team.signIn('boss@example.com'); await fan.signIn('fan@example.com'); await other.signIn('other@example.com');
    const t1 = (await json(team.post('/api/titles', { name: 'The Raid', year: 2011 }))).title.id;
    const t2 = (await json(team.post('/api/titles', { name: 'Skyfall', year: 2012 }))).title.id;
    a = (await json(team.post('/api/scenes', { title_id: t1, name: 'Hallway fight', video_url: 'https://youtu.be/shotvideo01', action_tag_ids: ['action_type:hand-to-hand-fight'] }))).scene.id;
    b = (await json(team.post('/api/scenes', { title_id: t2, name: 'Train chase', video_url: 'https://youtu.be/shotvideo02', action_tag_ids: ['action_type:car-chase'] }))).scene.id;
  });
  afterEach(() => ctx.dispose());

  it('stores a labelled still that only its owner can see', async () => {
    expect((await snap(client(ctx.env), a, 12)).status).toBe(401);
    expect((await snap(fan, a, 'x')).status).toBe(400);
    expect((await snap(fan, 'nope', 1)).status).toBe(404);
    expect((await snap(fan, a, 1, new TextEncoder().encode('<html>'.repeat(50)))).status).toBe(400);
    expect((await snap(fan, a, 1, jpeg(4 * 1024 * 1024 + 1))).status).toBe(413);
    const { screenshot } = await json(snap(fan, a, 12.8));
    expect(screenshot.time_seconds).toBe(12);

    const mine = await json(fan.call('/api/screenshots'));
    expect(mine.total).toBe(1);
    expect(mine.screenshots[0]).toMatchObject({ scene_name: 'Hallway fight', title_name: 'The Raid', title_year: 2011, time_seconds: 12, platform: 'youtube', video_id: 'shotvideo01', actions: [{ id: 'action_type:hand-to-hand-fight', name: 'Hand-to-hand fight' }] });

    const image = await fan.call(`/api/screenshots/${screenshot.id}/image`);
    expect(image.headers.get('content-type')).toBe('image/jpeg');
    expect(image.headers.get('cache-control')).toContain('private');
    expect(new Uint8Array(await image.arrayBuffer()).length).toBe(500);
    // Nobody else, not even the team.
    expect((await other.call(`/api/screenshots/${screenshot.id}/image`)).status).toBe(404);
    expect((await team.call(`/api/screenshots/${screenshot.id}/image`)).status).toBe(404);
    expect((await json(other.call('/api/screenshots'))).total).toBe(0);
  });

  it('filters by film and action type, and lists a scene’s stills for the sidebar', async () => {
    await snap(fan, a, 30); await snap(fan, a, 5); await snap(fan, b, 9);
    const all = await json(fan.call('/api/screenshots'));
    expect(all.films.map((f: any) => f.name).sort()).toEqual(['Skyfall', 'The Raid']);
    expect(all.actions.map((x: any) => x.name).sort()).toEqual(['Car chase', 'Hand-to-hand fight']);
    const raid = all.films.find((f: any) => f.name === 'The Raid').id;
    expect((await json(fan.call(`/api/screenshots?film=${raid}`))).screenshots).toHaveLength(2);
    expect((await json(fan.call('/api/screenshots?action=action_type:car-chase'))).screenshots.map((s: any) => s.scene_name)).toEqual(['Train chase']);
    expect((await json(fan.call(`/api/scenes/${a}/screenshots`))).screenshots.map((s: any) => s.time_seconds)).toEqual([5, 30]);
    expect((await json(other.call(`/api/scenes/${a}/screenshots`))).screenshots).toEqual([]);
  });

  it('takes a note and deletes the picture with the record', async () => {
    const id = (await json(snap(fan, a, 3))).screenshot.id;
    const put = (who: ReturnType<typeof client>) => who.call(`/api/screenshots/${id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ note: 'Great framing' }) });
    expect((await put(other)).status).toBe(404);
    expect((await put(fan)).status).toBe(200);
    expect((await json(fan.call('/api/screenshots'))).screenshots[0].note).toBe('Great framing');
    expect((await other.call(`/api/screenshots/${id}`, { method: 'DELETE' })).status).toBe(404);
    expect((await fan.call(`/api/screenshots/${id}`, { method: 'DELETE' })).status).toBe(200);
    expect((await fan.call(`/api/screenshots/${id}/image`)).status).toBe(404);
    expect((await ctx.env.SHOTS.list()).objects).toHaveLength(0);
  });

  it('stops at the account limit', async () => {
    const me = (await fan.me())!.id;
    const stmt = ctx.env.DB.prepare("INSERT INTO screenshots (id, scene_id, owner_id, time_seconds, r2_key, created_at) VALUES (?, ?, ?, 1, 'k', 1)");
    for (let i = 0; i < 10; i++) await ctx.env.DB.batch(Array.from({ length: 100 }, (_, j) => stmt.bind(`s${i}-${j}`, a, me)));
    expect((await snap(fan, a, 1)).status).toBe(409);
  });
});
