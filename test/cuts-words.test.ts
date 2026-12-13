import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client, makeEnv } from './helpers';

describe('words for a breakdown', () => {
  let ctx: Awaited<ReturnType<typeof makeEnv>>;
  let team: ReturnType<typeof client>, fan: ReturnType<typeof client>;
  let scene: string;
  const json = async (res: Response | Promise<Response>) => (await (await res).json()) as any;
  const pic = 'data:image/jpeg;base64,/9j/AAAA';
  const good = { duration: 10, first: pic, threshold: 0.1, changeThreshold: 0.12, complete: true, cuts: [{ t: 2, score: 0.3, thumb: pic, text: 'Typed by hand' }, { t: 5, score: 0.2, thumb: pic }] };
  const put = (who: ReturnType<typeof client>, body: unknown) => who.call(`/api/scenes/${scene}/cuts`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const write = (who: ReturnType<typeof client>, body: unknown = {}) => who.call(`/api/scenes/${scene}/cuts/words`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  /** Stands in for the Claude API: answers with the given lines and keeps what it was sent. */
  const sent: any[] = [];
  const answer = (lines: unknown, extra: Record<string, unknown> = {}) => vi.stubGlobal('fetch', async (url: any, init: any) => {
    sent.push({ url: String(url?.url ?? url), headers: new Headers(init?.headers ?? url?.headers), body: JSON.parse(init?.body ?? (await url.text())) });
    return new Response(JSON.stringify({ id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'end_turn', stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text: JSON.stringify({ lines }) }], ...extra }), { headers: { 'content-type': 'application/json' } });
  });

  const setUp = async (vars: Record<string, string>) => {
    ctx = await makeEnv({ ADMIN_EMAILS: 'boss@example.com', ...vars });
    team = client(ctx.env); fan = client(ctx.env);
    await team.signIn('boss@example.com'); await fan.signIn('fan@example.com');
    const title = (await json(team.post('/api/titles', { name: 'The Raid', year: 2011 }))).title.id;
    scene = (await json(team.post('/api/scenes', { title_id: title, name: 'Hallway fight', video_url: 'https://youtu.be/cutsvideo01', action_tag_ids: ['action_type:hand-to-hand-fight'] }))).scene.id;
  };
  beforeEach(() => { sent.length = 0; });
  afterEach(async () => { vi.unstubAllGlobals(); await ctx.dispose(); });

  it('writes the missing words from the stills and keeps the ones a person typed', async () => {
    await setUp({ ANTHROPIC_API_KEY: 'test-key' });
    answer(['Man  enters hallway.', 'Someone else', 'Men fight']);
    expect((await write(team)).status).toBe(404); // nothing saved yet
    await put(team, good);
    expect((await write(client(ctx.env))).status).toBe(401);
    expect((await write(fan)).status).toBe(403);
    expect(sent).toHaveLength(0);

    const done = await json(write(team));
    expect(done.written).toBe(2);
    expect(done.breakdown.firstText).toBe('Man enters hallway');
    expect(done.breakdown.cuts.map((c: any) => c.text)).toEqual(['Typed by hand', 'Men fight']);
    // One request, with the scene named and every still as a picture.
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toContain('/v1/messages');
    expect(sent[0].headers.get('authorization')).toBe('Bearer test-key');
    expect(sent[0].body.model).toBe('claude-opus-5-5');
    const blocks = sent[0].body.messages[0].content;
    expect(blocks[0].text).toContain('"Hallway fight" from The Raid (2011)');
    expect(blocks.filter((b: any) => b.type === 'image')).toHaveLength(3);
    expect(blocks.find((b: any) => b.type === 'image').source).toEqual({ type: 'base64', media_type: 'image/jpeg', data: '/9j/AAAA' });

    // Everyone sees them, and the shot count on the browse page is still there.
    const seen = await json(fan.call(`/api/scenes/${scene}/cuts`));
    expect(seen.breakdown.cuts[1].text).toBe('Men fight');
    expect(await json(fan.call('/api/cuts'))).toEqual({ scenes: { [scene]: 3 } });

    // The written words can be changed like any others: saving the breakdown with a new line keeps it.
    const edited = { ...done.breakdown, cuts: done.breakdown.cuts.map((c: any) => (c.t === 5 ? { ...c, text: 'Men trade blows' } : c)) };
    expect((await put(team, edited)).status).toBe(200);
    expect((await json(fan.call(`/api/scenes/${scene}/cuts`))).breakdown.cuts[1].text).toBe('Men trade blows');
    expect((await put(team, done.breakdown)).status).toBe(200);
    // Nothing is missing now, so nothing is asked; asking for all of them again replaces the lot.
    expect((await json(write(team))).written).toBe(0);
    expect(sent).toHaveLength(1);
    answer(['One', 'Two', 'Three']);
    expect((await json(write(team, { again: true }))).breakdown.cuts.map((c: any) => c.text)).toEqual(['Two', 'Three']);
  });

  it('says so plainly when it cannot', async () => {
    await setUp({});
    await put(team, good);
    expect((await json(team.call(`/api/scenes/${scene}/cuts`))).can_write).toBe(false);
    expect((await write(team)).status).toBe(503);
    await ctx.dispose();

    await setUp({ ANTHROPIC_API_KEY: 'test-key' });
    await put(team, good);
    expect((await json(team.call(`/api/scenes/${scene}/cuts`))).can_write).toBe(true);
    expect((await json(fan.call(`/api/scenes/${scene}/cuts`))).can_write).toBe(false);
    answer(['Only one line']);
    expect((await write(team)).status).toBe(502);
    answer([], { stop_reason: 'refusal', content: [] });
    expect((await write(team)).status).toBe(502);
    expect((await json(fan.call(`/api/scenes/${scene}/cuts`))).breakdown.cuts[1].text).toBeUndefined();
  });
});
