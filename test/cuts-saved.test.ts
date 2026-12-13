import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { client, makeEnv } from './helpers';

describe('saved breakdowns', () => {
  let ctx: Awaited<ReturnType<typeof makeEnv>>;
  let team: ReturnType<typeof client>, fan: ReturnType<typeof client>;
  let scene: string;
  const json = async (res: Response | Promise<Response>) => (await (await res).json()) as any;
  const pic = 'data:image/jpeg;base64,/9j/AAAA';
  const put = (who: ReturnType<typeof client>, id: string, body: unknown) =>
    who.call(`/api/scenes/${id}/cuts`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const good = { duration: 10, first: pic, threshold: 0.1, changeThreshold: 0.12, complete: true, firstText: '  Man   rides motorcycle ', cuts: [{ t: 2, score: 0.3, thumb: pic, text: 'x'.repeat(200) }, { t: 5, score: 0.2, thumb: pic, kind: 'change', pinned: true, extra: 'x' }], sneaky: '<script>' };

  beforeEach(async () => {
    ctx = await makeEnv({ ADMIN_EMAILS: 'boss@example.com' });
    team = client(ctx.env); fan = client(ctx.env);
    await team.signIn('boss@example.com'); await fan.signIn('fan@example.com');
    const title = (await json(team.post('/api/titles', { name: 'The Raid', year: 2011 }))).title.id;
    scene = (await json(team.post('/api/scenes', { title_id: title, name: 'Hallway fight', video_url: 'https://youtu.be/cutsvideo01', action_tag_ids: ['action_type:hand-to-hand-fight'] }))).scene.id;
  });
  afterEach(() => ctx.dispose());

  it('lets trusted people save a breakdown that everyone can then see', async () => {
    expect(await json(client(ctx.env).call(`/api/scenes/${scene}/cuts`))).toEqual({ breakdown: null, can_save: false, can_write: false });
    expect(await json(client(ctx.env).call('/api/cuts'))).toEqual({ scenes: {} });
    expect((await put(client(ctx.env), scene, good)).status).toBe(401);
    expect((await put(fan, scene, good)).status).toBe(403);
    expect((await put(team, 'nope', good)).status).toBe(404);
    expect((await put(team, scene, good)).status).toBe(200);

    const seen = await json(client(ctx.env).call(`/api/scenes/${scene}/cuts`));
    expect(seen.can_save).toBe(false);
    expect(seen.breakdown).toMatchObject({ sceneId: scene, duration: 10, first: pic, complete: true });
    // Only the known parts are kept.
    expect(seen.breakdown.firstText).toBe('Man rides motorcycle');
    expect(seen.breakdown.cuts).toEqual([{ t: 2, score: 0.3, thumb: pic, kind: 'cut', text: 'x'.repeat(80) }, { t: 5, score: 0.2, thumb: pic, kind: 'change', pinned: true }]);
    expect(seen.breakdown.sneaky).toBeUndefined();
    // How the camera moved rides along when it is plain numbers, four to a look, and is dropped otherwise.
    expect(seen.breakdown.motion).toBeUndefined();
    await put(team, scene, { ...good, motion: [0.5, 0.01, 0, 0, 0.6, 0.012, -0.001, 0] });
    expect((await json(fan.call(`/api/scenes/${scene}/cuts`))).breakdown.motion).toEqual([0.5, 0.01, 0, 0, 0.6, 0.012, -0.001, 0]);
    await put(team, scene, { ...good, motion: [0.5, 'x', 0, 0] });
    expect((await json(fan.call(`/api/scenes/${scene}/cuts`))).breakdown.motion).toBeUndefined();
    await put(team, scene, good);
    expect((await json(team.call(`/api/scenes/${scene}/cuts`))).can_save).toBe(true);
    // The browse page asks which scenes have one, and how many shots: one cut strong enough makes two shots.
    expect(await json(client(ctx.env).call('/api/cuts'))).toEqual({ scenes: { [scene]: 2 } });
  });

  it('refuses anything that is not a breakdown, and deletes on request', async () => {
    expect((await put(team, scene, { duration: 10 })).status).toBe(400);
    expect((await put(team, scene, { ...good, cuts: [{ t: 2, score: 0.3, thumb: 'https://example.com/x.jpg' }] })).status).toBe(400);
    expect((await put(team, scene, { ...good, cuts: [{ t: 99, score: 0.3, thumb: pic }] })).status).toBe(400);
    expect((await team.call(`/api/scenes/${scene}/cuts`, { method: 'PUT', body: 'not json' })).status).toBe(400);
    await put(team, scene, good);
    expect((await fan.call(`/api/scenes/${scene}/cuts`, { method: 'DELETE' })).status).toBe(403);
    expect((await team.call(`/api/scenes/${scene}/cuts`, { method: 'DELETE' })).status).toBe(200);
    expect((await json(fan.call(`/api/scenes/${scene}/cuts`))).breakdown).toBeNull();
  });
});
