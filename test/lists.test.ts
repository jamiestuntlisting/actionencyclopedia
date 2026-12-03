import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { client, makeEnv } from './helpers';

describe('lists', () => {
  let ctx: Awaited<ReturnType<typeof makeEnv>>;
  let team: ReturnType<typeof client>, fan: ReturnType<typeof client>, other: ReturnType<typeof client>;
  const s: Record<string, string> = {};
  const json = async (res: Response | Promise<Response>) => (await (await res).json()) as any;
  const send = (who: ReturnType<typeof client>, method: string, path: string, body?: unknown) =>
    who.call(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  const names = async (who: ReturnType<typeof client>, id: string) => (await json(who.call(`/api/lists/${id}`))).scenes.map((x: any) => x.name);

  beforeEach(async () => {
    ctx = await makeEnv({ ADMIN_EMAILS: 'boss@example.com' });
    team = client(ctx.env); fan = client(ctx.env); other = client(ctx.env);
    await team.signIn('boss@example.com'); await fan.signIn('fan@example.com'); await other.signIn('other@example.com');
    const titleId = (await json(team.post('/api/titles', { name: 'The Raid', year: 2011 }))).title.id;
    let n = 0;
    for (const name of ['One', 'Two', 'Three']) {
      s[name] = (await json(team.post('/api/scenes', { title_id: titleId, name, video_url: `https://youtu.be/listvid000${++n}`, action_tag_ids: ['action_type:gunfight'] }))).scene.id;
    }
  });
  afterEach(() => ctx.dispose());

  it('creates a private list, adds scenes, reorders, annotates and removes', async () => {
    expect((await client(ctx.env).post('/api/lists', { name: 'x' })).status).toBe(401);
    expect((await fan.post('/api/lists', { name: ' ' })).status).toBe(400);
    const id = (await json(fan.post('/api/lists', { name: 'Best corridors', description: 'Tight spaces' }))).list.id;
    for (const k of ['One', 'Two', 'Three']) expect((await fan.post(`/api/lists/${id}/entries`, { scene_id: s[k] })).status).toBe(201);
    await fan.post(`/api/lists/${id}/entries`, { scene_id: s.One }); // adding twice changes nothing
    expect((await fan.post(`/api/lists/${id}/entries`, { scene_id: 'nope' })).status).toBe(404);
    expect(await names(fan, id)).toEqual(['One', 'Two', 'Three']);

    await send(fan, 'PUT', `/api/lists/${id}/order`, { scene_ids: [s.Three, s.One, s.Two] });
    await send(fan, 'PUT', `/api/lists/${id}/entries/${s.One}`, { note: 'Watch the door' });
    const full = await json(fan.call(`/api/lists/${id}`));
    expect(full.list).toMatchObject({ name: 'Best corridors', description: 'Tight spaces', visibility: 'private', mine: true, can_feature: false });
    expect(full.scenes.map((x: any) => `${x.name}:${x.note}`)).toEqual(['Three:null', 'One:Watch the door', 'Two:null']);
    expect(full.scenes[0]).toMatchObject({ title_name: 'The Raid', primary_action: 'Gunfight', platform: 'youtube' });

    await send(fan, 'DELETE', `/api/lists/${id}/entries/${s.One}`);
    expect(await names(fan, id)).toEqual(['Three', 'Two']);
    const mine = await json(fan.call(`/api/lists?scene=${s.Two}`));
    expect(mine.lists).toMatchObject([{ name: 'Best corridors', scene_count: 2, has_scene: 1 }]);
    // A hidden scene drops out of the list without being deleted from it.
    await ctx.env.DB.prepare("UPDATE scenes SET status = 'hidden' WHERE id = ?").bind(s.Two).run();
    expect(await names(fan, id)).toEqual(['Three']);
  });

  it('keeps a private list private and gives a shared one a link anyone can open', async () => {
    const id = (await json(fan.post('/api/lists', { name: 'Mine' }))).list.id;
    await fan.post(`/api/lists/${id}/entries`, { scene_id: s.One });
    expect((await other.call(`/api/lists/${id}`)).status).toBe(404);
    expect((await client(ctx.env).call(`/api/lists/${id}`)).status).toBe(404);
    expect((await team.call(`/api/lists/${id}`)).status).toBe(200);
    // Nobody but the owner can change it.
    expect((await other.post(`/api/lists/${id}/entries`, { scene_id: s.Two })).status).toBe(404);
    expect((await send(other, 'PUT', `/api/lists/${id}`, { name: 'Stolen' })).status).toBe(404);
    expect((await send(other, 'DELETE', `/api/lists/${id}`)).status).toBe(404);
    expect((await team.post(`/api/lists/${id}/featured`, {})).status).toBe(409);

    await send(fan, 'PUT', `/api/lists/${id}`, { name: 'Mine', visibility: 'shared' });
    const seen = await json(client(ctx.env).call(`/api/lists/${id}`));
    expect(seen.list).toMatchObject({ visibility: 'shared', mine: false });
    expect(seen.scenes).toHaveLength(1);
    expect(JSON.stringify(seen)).not.toContain('owner_id');
  });

  it('lets the team feature a shared list, and unsharing ends that', async () => {
    const id = (await json(fan.post('/api/lists', { name: 'Great oners' }))).list.id;
    await fan.post(`/api/lists/${id}/entries`, { scene_id: s.One });
    await send(fan, 'PUT', `/api/lists/${id}`, { name: 'Great oners', visibility: 'shared' });
    expect((await fan.post(`/api/lists/${id}/featured`, {})).status).toBe(403);
    expect((await team.post(`/api/lists/${id}/featured`, {})).status).toBe(200);
    expect((await json(client(ctx.env).call('/api/lists/featured'))).lists).toMatchObject([{ name: 'Great oners', scene_count: 1, cover_video_id: 'listvid0001' }]);
    await send(fan, 'PUT', `/api/lists/${id}`, { name: 'Great oners', visibility: 'private' });
    expect((await json(client(ctx.env).call('/api/lists/featured'))).lists).toEqual([]);
  });

  it('quick-adds to the most recently used list and undoes on a second press', async () => {
    const first = await json(fan.post('/api/lists/quick-add', { scene_id: s.One }));
    expect(first).toMatchObject({ list: { name: 'My first list' }, added: true });
    const b = (await json(fan.post('/api/lists', { name: 'Newer' }))).list.id;
    await ctx.env.DB.prepare('UPDATE lists SET last_used_at = last_used_at - 10 WHERE id != ?').bind(b).run();
    expect(await json(fan.post('/api/lists/quick-add', { scene_id: s.Two }))).toMatchObject({ list: { id: b, name: 'Newer' }, added: true });
    expect(await json(fan.post('/api/lists/quick-add', { scene_id: s.Two }))).toMatchObject({ added: false });
    expect(await names(fan, b)).toEqual([]);
    expect((await fan.post('/api/lists/quick-add', { scene_id: 'nope' })).status).toBe(404);
  });

  it('plays a list straight through in list order', async () => {
    const id = (await json(fan.post('/api/lists', { name: 'Order test' }))).list.id;
    for (const k of ['Three', 'One']) await fan.post(`/api/lists/${id}/entries`, { scene_id: s[k] });
    const next = (who: ReturnType<typeof client>, from: string) => who.call(`/api/browse/next?list=${id}&from=${from}`);
    expect(await json(next(fan, s.Three))).toEqual({ id: s.One, position: 1, total: 2, label: 'Order test' });
    expect(await json(next(fan, s.One))).toMatchObject({ id: s.Three, position: 2 });
    expect((await next(other, s.One)).status).toBe(404);
  });

  it('deletes a list', async () => {
    const id = (await json(fan.post('/api/lists', { name: 'Gone soon' }))).list.id;
    expect((await send(fan, 'DELETE', `/api/lists/${id}`)).status).toBe(200);
    expect((await fan.call(`/api/lists/${id}`)).status).toBe(404);
  });
});
