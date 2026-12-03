import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { client, makeEnv } from './helpers';

describe('review queue', () => {
  let ctx: Awaited<ReturnType<typeof makeEnv>>;
  let team: ReturnType<typeof client>, fan: ReturnType<typeof client>, sup: ReturnType<typeof client>;
  let titleId: string, sceneId: string;
  const json = async (res: Response | Promise<Response>) => (await (await res).json()) as any;
  const queue = () => json(team.call('/api/review'));
  const count = async () => (await json(team.call('/api/review/count'))).count;

  beforeEach(async () => {
    ctx = await makeEnv({ ADMIN_EMAILS: 'boss@example.com' });
    team = client(ctx.env); fan = client(ctx.env); sup = client(ctx.env);
    await team.signIn('boss@example.com');
    await fan.signIn('fan@example.com');
    await sup.signIn('super@example.com');
    await team.post(`/api/admin/users/${(await sup.me())!.id}/role`, { role: 'super_user' });
    titleId = (await json(team.post('/api/titles', { name: 'The Raid', year: 2011 }))).title.id;
    sceneId = (await json(team.post('/api/scenes', { title_id: titleId, name: 'Hallway fight', video_url: 'https://youtu.be/aaaaaaaaaaa', action_tag_ids: ['action_type:hand-to-hand-fight'] }))).scene.id;
  });
  afterEach(() => ctx.dispose());

  it('is closed to everyone but the team', async () => {
    expect((await fan.call('/api/review')).status).toBe(403);
    expect((await sup.call('/api/review')).status).toBe(403);
    expect((await client(ctx.env).call('/api/review')).status).toBe(401);
  });

  it('takes a submitted video through to a published scene', async () => {
    const submit = (who: ReturnType<typeof client>, over: object = {}) => who.post('/api/videos/submit', { video_url: 'https://youtu.be/bbbbbbbbbbb', film_name: 'The Raid 2', scene_name: 'Kitchen fight', action_tag_ids: ['action_type:hand-to-hand-fight'], ...over });
    expect((await submit(client(ctx.env))).status).toBe(401);
    expect((await submit(fan, { video_url: 'nope' })).status).toBe(400);
    expect((await submit(fan, { film_name: '' })).status).toBe(400);
    expect((await submit(fan, { video_url: 'https://youtu.be/aaaaaaaaaaa' })).status).toBe(409);
    expect((await submit(fan)).status).toBe(201);
    expect((await submit(sup)).status).toBe(409); // already waiting
    // Nothing is published by submitting.
    expect((await json(fan.call('/api/browse'))).total).toBe(1);

    const q = await queue();
    expect(q.videos).toHaveLength(1);
    expect(q.videos[0]).toMatchObject({ kind: 'user_video', by: 'fan', film_name: 'The Raid 2', scene_name: 'Kitchen fight', url: 'https://www.youtube.com/watch?v=bbbbbbbbbbb' });
    expect(JSON.stringify(q)).not.toContain('@example.com');
    expect(await count()).toBe(1);

    const id = q.videos[0].id;
    expect((await team.post(`/api/review/videos/${id}`, { name: 'Kitchen fight' })).status).toBe(400); // needs a film and action types
    const res = await team.post(`/api/review/videos/${id}`, { title_id: titleId, name: 'Kitchen fight', action_tag_ids: ['action_type:hand-to-hand-fight', 'action_type:weapon-fight'] });
    expect(res.status).toBe(201);
    expect((await json(fan.call('/api/browse'))).scenes.map((s: any) => s.name)).toContain('Kitchen fight');
    expect((await ctx.env.DB.prepare('SELECT outcome FROM review_items WHERE id = ?').bind(id).first<{ outcome: string }>())?.outcome).toBe('corrected');
    expect((await team.post(`/api/review/videos/${id}`, { accept: false })).status).toBe(404);
    expect(await count()).toBe(0);
  });

  it('publishes a collector find under the film it already matched, with no film picked', async () => {
    const matched = (await json(team.post('/api/titles', { name: 'El Mariachi', year: 1992, wikidata_id: 'Q840297' }))).title.id;
    const payload = { platform: 'youtube', video_id: 'ccccccccccc', film_name: 'El Mariachi', wikidata_id: 'Q840297', scene_name: 'Bar shootout', action_tag_ids: ['action_type:gunfight'] };
    await ctx.env.DB.prepare("INSERT INTO review_items (id, kind, payload, created_at) VALUES ('find-1', 'new_find', ?, 1)").bind(JSON.stringify(payload)).run();
    expect((await queue()).videos[0]).toMatchObject({ kind: 'new_find', wikidata_id: 'Q840297' });
    const res = await team.post('/api/review/videos/find-1', { name: 'Bar shootout', action_tag_ids: ['action_type:gunfight'] });
    expect(res.status).toBe(201);
    const scene = await ctx.env.DB.prepare('SELECT title_id FROM scenes WHERE id = ?').bind((await json(res)).scene_id).first<{ title_id: string }>();
    expect(scene?.title_id).toBe(matched);
  });

  it('rejects a submitted video', async () => {
    await fan.post('/api/videos/submit', { video_url: 'https://vimeo.com/123456', film_name: 'Some compilation' });
    const id = (await queue()).videos[0].id;
    expect((await team.post(`/api/review/videos/${id}`, { accept: false })).status).toBe(200);
    expect((await queue()).videos).toEqual([]);
    expect((await json(fan.call('/api/browse'))).total).toBe(1);
  });

  it('queues a suggested correction and records what was done', async () => {
    expect((await fan.post(`/api/scenes/${sceneId}/corrections`, { message: ' ' })).status).toBe(400);
    expect((await fan.post('/api/scenes/nope/corrections', { message: 'x' })).status).toBe(404);
    expect((await fan.post(`/api/scenes/${sceneId}/corrections`, { message: 'The budget was $1.1 million. I produced it.' })).status).toBe(201);
    const q = await queue();
    expect(q.corrections[0]).toMatchObject({ scene_id: sceneId, scene_name: 'Hallway fight', by: 'fan', message: 'The budget was $1.1 million. I produced it.' });
    expect((await team.post(`/api/review/corrections/${q.corrections[0].id}`, { done: true })).status).toBe(200);
    expect((await queue()).corrections).toEqual([]);
  });

  it('approves or turns down a super user’s tags and key moments', async () => {
    await sup.post(`/api/scenes/${sceneId}/style-tags`, { tag_id: 'style:oner' });
    await sup.post(`/api/scenes/${sceneId}/style-tags`, { tag_id: 'style:handheld' });
    const m1 = (await json(sup.post(`/api/scenes/${sceneId}/moments`, { time_seconds: 10, label: 'Door kick' }))).moment.id;
    const m2 = (await json(sup.post(`/api/scenes/${sceneId}/moments`, { time_seconds: 20 }))).moment.id;
    await fan.post(`/api/scenes/${sceneId}/style-tags`, { tag_id: 'style:long-takes' }); // private: never queued
    const q = await queue();
    expect(q.tags.map((t: any) => `${t.tag_name}:${t.by}:${t.scene_name}`)).toEqual(['Oner:super:Hallway fight', 'Handheld:super:Hallway fight']);
    expect(q.moments).toHaveLength(2);
    expect(await count()).toBe(4);

    const supId = (await sup.me())!.id;
    await team.post('/api/review/tags', { scene_id: sceneId, tag_id: 'style:oner', applied_by: supId });
    await team.post('/api/review/tags', { scene_id: sceneId, tag_id: 'style:handheld', applied_by: supId, approve: false });
    await team.post(`/api/review/moments/${m1}`, {});
    await team.post(`/api/review/moments/${m2}`, { approve: false });
    expect((await team.post(`/api/review/moments/${m2}`, {})).status).toBe(404);

    const visitor = await json(client(ctx.env).call(`/api/scenes/${sceneId}/room`));
    expect(visitor.style_tags.map((t: any) => t.name)).toEqual(['Oner']);
    expect(visitor.moments.map((m: any) => m.label)).toEqual(['Door kick']);
    // What was turned down stays with the person who added it, privately.
    const own = await json(sup.call(`/api/scenes/${sceneId}/room`));
    expect(own.style_tags.map((t: any) => `${t.name}:${t.state}`)).toEqual(['Oner:published', 'Handheld:private']);
    expect(own.moments.map((m: any) => m.state)).toEqual(['published', 'private']);
    expect(await count()).toBe(0);
  });

  it('lists reported comments to hide or let stand', async () => {
    const a = (await json(fan.post(`/api/scenes/${sceneId}/comments`, { body: 'rude' }))).id;
    const b = (await json(fan.post(`/api/scenes/${sceneId}/comments`, { body: 'fine really' }))).id;
    await sup.post(`/api/comments/${a}/report`);
    await sup.post(`/api/comments/${b}/report`);
    expect((await queue()).comments.map((m: any) => m.body).sort()).toEqual(['fine really', 'rude']);
    await team.post(`/api/review/comments/${a}`, {});
    await team.post(`/api/review/comments/${b}`, { hide: false });
    expect((await queue()).comments).toEqual([]);
    expect((await json(client(ctx.env).call(`/api/scenes/${sceneId}/room`))).comments.map((m: any) => m.body)).toEqual(['fine really']);
  });

  it('lets only an admin manage approved channels and ranks people by what they have added', async () => {
    expect((await fan.call('/api/admin/channels')).status).toBe(403);
    expect((await team.post('/api/admin/channels', { platform: 'youtube', channel_id: 'has space', name: 'x' })).status).toBe(400);
    expect((await team.post('/api/admin/channels', { platform: 'youtube', channel_id: 'UC3gNmTGu-TTbFPpfSs5kNkg', name: 'Movieclips' })).status).toBe(201);
    expect((await json(team.call('/api/admin/channels'))).channels).toEqual([{ platform: 'youtube', channel_id: 'UC3gNmTGu-TTbFPpfSs5kNkg', name: 'Movieclips' }]);
    await team.post('/api/admin/channels/remove', { platform: 'youtube', channel_id: 'UC3gNmTGu-TTbFPpfSs5kNkg' });
    expect((await json(team.call('/api/admin/channels'))).channels).toEqual([]);

    await fan.post(`/api/scenes/${sceneId}/style-tags`, { tag_id: 'style:oner' });
    await fan.post(`/api/scenes/${sceneId}/moments`, { time_seconds: 3 });
    const { users } = await json(team.call('/api/admin/users'));
    expect(users[0]).toMatchObject({ email: 'fan@example.com', contributions: 2 });
  });
});
