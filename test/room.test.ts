import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { client, makeEnv } from './helpers';

describe('screening room contributions', () => {
  let ctx: Awaited<ReturnType<typeof makeEnv>>;
  let team: ReturnType<typeof client>, fan: ReturnType<typeof client>, sup: ReturnType<typeof client>;
  let sceneId: string;
  const json = async (res: Response | Promise<Response>) => (await (await res).json()) as any;
  const view = (who: ReturnType<typeof client>) => json(who.call(`/api/scenes/${sceneId}/room`));
  const del = (who: ReturnType<typeof client>, path: string) => who.call(path, { method: 'DELETE' });

  beforeEach(async () => {
    ctx = await makeEnv({ ADMIN_EMAILS: 'boss@example.com' });
    team = client(ctx.env); fan = client(ctx.env); sup = client(ctx.env);
    await team.signIn('boss@example.com');
    await fan.signIn('fan@example.com');
    await sup.signIn('super@example.com');
    await team.post(`/api/admin/users/${(await sup.me())!.id}/role`, { role: 'super_user' });
    const { title } = await json(team.post('/api/titles', { name: 'The Raid', year: 2011 }));
    sceneId = (await json(team.post('/api/scenes', { title_id: title.id, name: 'Hallway fight', video_url: 'https://youtu.be/aaaaaaaaaaa', action_tag_ids: ['action_type:hand-to-hand-fight'], violence_estimate: 2 }))).scene.id;
  });
  afterEach(() => ctx.dispose());

  it('asks a signed-in viewer for three taps and stops asking once rated', async () => {
    expect((await view(client(ctx.env))).gate).toBeNull();
    const before = await view(fan);
    expect(before.gate).toEqual({ scale: 'realism', check: { id: 'action_type:hand-to-hand-fight', name: 'Hand-to-hand fight' } });
    expect(before.can.skip_gate).toBe(false);
    expect(before.violence).toBe(2);

    expect((await fan.post(`/api/scenes/${sceneId}/ratings`, { ratings: { violence: 9 } })).status).toBe(400);
    expect((await client(ctx.env).post(`/api/scenes/${sceneId}/ratings`, { ratings: { violence: 3 } })).status).toBe(401);
    const res = await fan.post(`/api/scenes/${sceneId}/ratings`, { ratings: { violence: 5, realism: 4 }, check: { tag_id: 'action_type:hand-to-hand-fight', answer: true } });
    expect(res.status).toBe(200);
    const after = await view(fan);
    expect(after.gate).toBeNull();
    expect(after.my_ratings).toEqual({ violence: 5, realism: 4 });
    // The users' average replaces the estimate, here and on the browse page.
    expect(after.violence).toBe(5);
    expect((await json(fan.call('/api/browse'))).scenes[0].violence_estimate).toBe(5);
    expect((await ctx.env.DB.prepare('SELECT answer FROM label_checks').first<{ answer: number }>())?.answer).toBe(1);
    // The second scale rotates for the next scene this person rates.
    expect((await view(team)).gate.scale).toBe('realism');
    expect((await view(team)).can.skip_gate).toBe(true);
  });

  it('keeps a regular user’s style tags private, queues a super user’s and publishes a team member’s', async () => {
    const tag = (who: ReturnType<typeof client>, tag_id: string) => who.post(`/api/scenes/${sceneId}/style-tags`, { tag_id });
    expect((await tag(fan, 'action_type:gunfight')).status).toBe(400);
    expect(await json(tag(fan, 'style:oner'))).toMatchObject({ state: 'private' });
    expect(await json(tag(sup, 'style:handheld'))).toMatchObject({ state: 'queued' });
    expect(await json(tag(team, 'style:slow-motion'))).toMatchObject({ state: 'published' });
    const names = async (who: ReturnType<typeof client>) => (await view(who)).style_tags.map((t: any) => `${t.name}:${t.state}`);
    expect(await names(fan)).toEqual(['Oner:private', 'Slow motion:published']);
    expect(await names(sup)).toEqual(['Handheld:queued', 'Slow motion:published']);
    expect(await names(client(ctx.env))).toEqual(['Slow motion:published']);
    // A regular user cannot remove a published tag; a team member can.
    await del(fan, `/api/scenes/${sceneId}/style-tags/style:slow-motion`);
    expect(await names(client(ctx.env))).toEqual(['Slow motion:published']);
    await del(fan, `/api/scenes/${sceneId}/style-tags/style:oner`);
    expect(await names(fan)).toEqual(['Slow motion:published']);
    await del(team, `/api/scenes/${sceneId}/style-tags/style:slow-motion`);
    expect(await names(client(ctx.env))).toEqual([]);
  });

  it('lets super users add to the tag menus, once', async () => {
    expect((await fan.post('/api/tags', { name: 'Whip pan', grp: 'Camera' })).status).toBe(403);
    expect(await json(sup.post('/api/tags', { name: 'Whip pan', grp: 'Camera' }))).toEqual({ tag: { id: 'style:whip-pan', kind: 'style', name: 'Whip pan', grp: 'Camera' } });
    expect((await sup.post('/api/tags', { name: 'whip pan' })).status).toBe(409);
    expect((await sup.post('/api/tags', { name: 'Oner' })).status).toBe(409);
  });

  it('shows key moments to the right people', async () => {
    const add = (who: ReturnType<typeof client>, time_seconds: number, label?: string) => json(who.post(`/api/scenes/${sceneId}/moments`, { time_seconds, label }));
    const mine = await add(fan, 12.7);
    expect(mine.moment).toMatchObject({ time_seconds: 12, label: null, state: 'private' });
    await add(sup, 30, 'Knife appears');
    const pub = await add(team, 45, 'Door kick');
    expect((await fan.post(`/api/scenes/${sceneId}/moments`, {})).status).toBe(400);
    const list = async (who: ReturnType<typeof client>) => (await view(who)).moments.map((m: any) => `${m.time_seconds}:${m.label}:${m.state}`);
    expect(await list(fan)).toEqual(['12:null:private', '45:Door kick:published']);
    expect(await list(sup)).toEqual(['30:Knife appears:queued', '45:Door kick:published']);
    expect(await list(client(ctx.env))).toEqual(['45:Door kick:published']);

    expect((await fan.call(`/api/moments/${mine.moment.id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ label: 'First hit' }) })).status).toBe(200);
    expect((await list(fan))[0]).toBe('12:First hit:private');
    expect((await del(fan, `/api/moments/${pub.moment.id}`)).status).toBe(404);
    expect((await del(team, `/api/moments/${mine.moment.id}`)).status).toBe(200);
  });

  it('handles public comments, reports, hiding and team notes', async () => {
    const say = (who: ReturnType<typeof client>, body: object) => who.post(`/api/scenes/${sceneId}/comments`, body);
    expect((await say(client(ctx.env), { body: 'hi' })).status).toBe(401);
    expect((await say(fan, { body: '  ' })).status).toBe(400);
    expect((await say(fan, { body: 'secret', kind: 'team_note' })).status).toBe(403);
    const { id } = await json(say(fan, { body: 'That door kick!', time_seconds: 45 }));
    await say(team, { body: 'Check the channel owner', kind: 'team_note' });

    const seen = async (who: ReturnType<typeof client>) => (await view(who)).comments.map((m: any) => `${m.author}:${m.body}:${m.kind}`);
    expect(await seen(client(ctx.env))).toEqual(['fan:That door kick!:public']);
    expect(await seen(team)).toEqual(['fan:That door kick!:public', 'boss:Check the channel owner:team_note']);
    expect(JSON.stringify(await view(team))).not.toContain('@example.com');

    expect((await fan.post(`/api/comments/${id}/report`)).status).toBe(404); // not your own
    expect((await sup.post(`/api/comments/${id}/report`)).status).toBe(200);
    expect((await fan.post(`/api/comments/${id}/hide`)).status).toBe(403);
    expect((await sup.post(`/api/comments/${id}/hide`)).status).toBe(200);
    expect(await seen(client(ctx.env))).toEqual([]);
    expect((await view(sup)).comments[0]).toMatchObject({ hidden: 1 });
    await sup.post(`/api/comments/${id}/hide`, { hidden: false });
    expect(await seen(fan)).toHaveLength(1);
    expect((await del(sup, `/api/comments/${id}`)).status).toBe(404);
    expect((await del(fan, `/api/comments/${id}`)).status).toBe(200);
  });

  it('hides everything on an unpublished scene from the public', async () => {
    await ctx.env.DB.prepare("UPDATE scenes SET status = 'hidden'").run();
    expect((await fan.call(`/api/scenes/${sceneId}/room`)).status).toBe(404);
    expect((await fan.post(`/api/scenes/${sceneId}/moments`, { time_seconds: 1 })).status).toBe(404);
    expect((await team.call(`/api/scenes/${sceneId}/room`)).status).toBe(200);
  });
});
