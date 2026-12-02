import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseVideoUrl } from '../src/worker/video';
import { parseTitle } from '../src/worker/wikidata';
import { client, makeEnv } from './helpers';

describe('parseVideoUrl', () => {
  it.each([
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10s', 'youtube', 'dQw4w9WgXcQ'],
    ['https://youtu.be/dQw4w9WgXcQ?si=abc', 'youtube', 'dQw4w9WgXcQ'],
    ['https://m.youtube.com/shorts/dQw4w9WgXcQ', 'youtube', 'dQw4w9WgXcQ'],
    ['https://www.youtube.com/embed/dQw4w9WgXcQ', 'youtube', 'dQw4w9WgXcQ'],
    ['https://vimeo.com/76979871', 'vimeo', '76979871'],
    ['https://player.vimeo.com/video/76979871?h=1', 'vimeo', '76979871'],
    ['https://vimeo.com/channels/staffpicks/76979871', 'vimeo', '76979871'],
  ])('reads %s', (url, platform, videoId) => {
    expect(parseVideoUrl(url)).toEqual({ platform, videoId });
  });

  it.each(['', 'not a link', 'https://www.youtube.com/playlist?list=PL123', 'https://www.youtube.com/@MOVIECLIPS', 'https://example.com/watch?v=dQw4w9WgXcQ', 'https://vimeo.com/staffpicks'])(
    'rejects %s',
    (url) => expect(parseVideoUrl(url)).toBeNull(),
  );
});

describe('parseTitle', () => {
  const item = (id: string) => ({ mainsnak: { datavalue: { value: { id } } } });
  it('reads a film with a budget', () => {
    const entity = {
      labels: { en: { value: 'Green Zone' } },
      claims: {
        P31: [item('Q11424')],
        P577: [{ mainsnak: { datavalue: { value: { time: '+2010-03-18T00:00:00Z' } } } }, { mainsnak: { datavalue: { value: { time: '+2010-01-01T00:00:00Z' } } } }],
        P136: [item('Q1'), item('Q2')],
        P495: [item('Q30')],
        P364: [item('Q1860')],
        P57: [item('Q9')],
        P2130: [{ mainsnak: { datavalue: { value: { amount: '+100000000', unit: 'http://www.wikidata.org/entity/Q4917' } } }, qualifiers: { P585: [{ datavalue: { value: { time: '+2010-00-00T00:00:00Z' } } }] } }],
      },
    };
    const labels = { Q1: 'action film', Q2: 'war film', Q30: 'United States', Q1860: 'English', Q9: 'Paul Greengrass' };
    expect(parseTitle('Q632328', entity, labels)).toEqual({
      wikidata_id: 'Q632328', kind: 'film', name: 'Green Zone', year: 2010,
      genres: ['action film', 'war film'], countries: ['United States'], directors: ['Paul Greengrass'], original_language: 'English',
      budget_amount: 100000000, budget_currency: 'USD', budget_year: 2010,
    });
  });

  it('leaves the budget empty when Wikidata has none, and spots a short film', () => {
    const t = parseTitle('Q1', { labels: { en: { value: 'Short' } }, claims: { P31: [item('Q24862')] } }, {});
    expect(t).toMatchObject({ kind: 'short_film', year: null, budget_amount: null, budget_currency: null, genres: [] });
  });
});

describe('titles and scenes', () => {
  let ctx: Awaited<ReturnType<typeof makeEnv>>;
  let team: ReturnType<typeof client>;
  let titleId: string;
  const put = (c: ReturnType<typeof client>, path: string, body: unknown) =>
    c.call(path, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const scene = (over: object = {}) => ({
    title_id: titleId, name: 'Bar shootout', video_url: 'https://youtu.be/dQw4w9WgXcQ',
    action_tag_ids: ['action_type:gunfight', 'action_type:hand-to-hand-fight'], primary_action_tag_id: 'action_type:gunfight', ...over,
  });

  beforeEach(async () => {
    ctx = await makeEnv({ ADMIN_EMAILS: 'boss@example.com' });
    team = client(ctx.env);
    await team.signIn('boss@example.com');
    const res = await team.post('/api/titles', {
      name: 'El Mariachi', year: 1992, kind: 'film', wikidata_id: 'Q840297', genres: ['action film', 'action film', ''],
      countries: ['Mexico', 'United States'], directors: ['Robert Rodriguez'], budget_amount: 7000, budget_currency: 'USD', budget_year: 1992, budget_source: 'Filmmaker interview',
    });
    expect(res.status).toBe(201);
    titleId = ((await res.json()) as { title: { id: string } }).title.id;
  });
  afterEach(() => { vi.unstubAllGlobals(); return ctx.dispose(); });

  it('stores a title with its genres, countries, directors and budget', async () => {
    const { title } = (await (await team.call(`/api/titles/${titleId}`)).json()) as { title: Record<string, unknown> };
    expect(title).toMatchObject({
      name: 'El Mariachi', year: 1992, genres: ['action film'], countries: ['Mexico', 'United States'], directors: ['Robert Rodriguez'],
      budget_amount: 7000, budget_currency: 'USD', budget_status: 'confirmed',
    });
  });

  it('marks the budget unknown when none is given, and refuses the same film twice', async () => {
    const res = await team.post('/api/titles', { name: 'Mystery Short', kind: 'short_film', budget_currency: 'USD' });
    const { title } = (await res.json()) as { title: Record<string, unknown> };
    expect(title).toMatchObject({ budget_amount: null, budget_currency: null, budget_status: 'unknown' });
    expect((await team.post('/api/titles', { name: 'El Mariachi again', wikidata_id: 'Q840297' })).status).toBe(409);
    expect((await team.post('/api/titles', { name: '  ' })).status).toBe(400);
  });

  it('adds a scene with its upload and action types, published', async () => {
    const res = await team.post('/api/scenes', scene());
    expect(res.status).toBe(201);
    const { scene: s } = (await res.json()) as { scene: any };
    expect(s).toMatchObject({ name: 'Bar shootout', status: 'published', primary_action_tag_id: 'action_type:gunfight', title_name: 'El Mariachi' });
    expect(s.tags.map((t: any) => t.name)).toEqual(['Hand-to-hand fight', 'Gunfight']);
    expect(s.uploads).toMatchObject([{ platform: 'youtube', video_id: 'dQw4w9WgXcQ', rank: 0 }]);
  });

  it('refuses a scene with a bad link, no action type, an unknown tag, a style tag, or a video already added', async () => {
    expect((await team.post('/api/scenes', scene({ video_url: 'https://example.com/x' }))).status).toBe(400);
    expect((await team.post('/api/scenes', scene({ action_tag_ids: [] }))).status).toBe(400);
    expect((await team.post('/api/scenes', scene({ action_tag_ids: ['action_type:made-up'] }))).status).toBe(400);
    expect((await team.post('/api/scenes', scene({ action_tag_ids: ['style:oner'] }))).status).toBe(400);
    expect((await team.post('/api/scenes', scene({ title_id: 'nope' }))).status).toBe(400);
    expect((await team.post('/api/scenes', scene())).status).toBe(201);
    expect((await team.post('/api/scenes', scene({ name: 'Same video' }))).status).toBe(409);
  });

  it('keeps adding titles and scenes to the team', async () => {
    const fan = client(ctx.env);
    await fan.signIn('fan@example.com');
    expect((await fan.post('/api/titles', { name: 'X' })).status).toBe(403);
    expect((await fan.post('/api/scenes', scene())).status).toBe(403);
    expect((await fan.call('/api/wikidata/search?q=x')).status).toBe(403);
    expect((await client(ctx.env).post('/api/scenes', scene())).status).toBe(401);
  });

  it('shows published scenes to everyone and hides unpublished ones', async () => {
    const { scene: s } = (await (await team.post('/api/scenes', scene())).json()) as { scene: { id: string } };
    const visitor = client(ctx.env);
    expect((await visitor.call(`/api/scenes/${s.id}`)).status).toBe(200);
    expect((await put(team, `/api/scenes/${s.id}`, scene({ status: 'hidden' }))).status).toBe(200);
    expect((await visitor.call(`/api/scenes/${s.id}`)).status).toBe(404);
    expect((await team.call(`/api/scenes/${s.id}`)).status).toBe(200);
  });

  it('lists published scenes for everyone and steps through them in order', async () => {
    const add = async (name: string, v: string) => ((await (await team.post('/api/scenes', scene({ name, video_url: `https://youtu.be/${v}` }))).json()) as { scene: { id: string } }).scene.id;
    const a = await add('First', 'aaaaaaaaaaa');
    await ctx.env.DB.prepare('UPDATE scenes SET created_at = created_at - 10 WHERE id = ?').bind(a).run();
    const b = await add('Second', 'bbbbbbbbbbb');
    const hidden = await add('Hidden', 'ccccccccccc');
    await put(team, `/api/scenes/${hidden}`, scene({ name: 'Hidden', status: 'hidden' }));

    const visitor = client(ctx.env);
    const { scenes } = (await (await visitor.call('/api/scenes')).json()) as { scenes: any[] };
    expect(scenes.map((s) => s.name)).toEqual(['Second', 'First']);
    expect(scenes[0]).toMatchObject({ title_name: 'El Mariachi', primary_action: 'Gunfight', platform: 'youtube', video_id: 'bbbbbbbbbbb' });
    const next = async (id: string) => ((await (await visitor.call(`/api/scenes/${id}/next`)).json()) as { id: string | null }).id;
    expect(await next(b)).toBe(a);
    expect(await next(a)).toBe(b);
    const { scene: full } = (await (await visitor.call(`/api/scenes/${a}`)).json()) as { scene: any };
    expect(full).toMatchObject({ directors: ['Robert Rodriguez'], budget_amount: 7000, budget_currency: 'USD' });
  });

  it('has no next scene when there is only one', async () => {
    const { scene: s } = (await (await team.post('/api/scenes', scene())).json()) as { scene: { id: string } };
    expect(await (await team.call(`/api/scenes/${s.id}/next`)).json()).toEqual({ id: null });
  });

  it('lets a super user edit scene details but not publish or hide', async () => {
    const { scene: s } = (await (await team.post('/api/scenes', scene())).json()) as { scene: { id: string } };
    const sup = client(ctx.env);
    await sup.signIn('super@example.com');
    const supId = (await sup.me())!.id;
    expect((await put(sup, `/api/scenes/${s.id}`, scene())).status).toBe(403);
    await team.post(`/api/admin/users/${supId}/role`, { role: 'super_user' });
    const res = await put(sup, `/api/scenes/${s.id}`, scene({ name: 'Cantina shootout', action_tag_ids: ['action_type:gunfight'], status: 'hidden' }));
    const { scene: edited } = (await res.json()) as { scene: any };
    expect(edited).toMatchObject({ name: 'Cantina shootout', status: 'published' });
    expect(edited.tags.map((t: any) => t.name)).toEqual(['Gunfight']);
  });

  it('passes a Wikidata rate limit on as a clear message', async () => {
    vi.stubGlobal('fetch', async () => new Response('slow down', { status: 429 }));
    const res = await team.call('/api/wikidata/search?q=mariachi');
    expect(res.status).toBe(429);
    expect(((await res.json()) as { error: string }).error).toMatch(/Wait a minute/);
  });

  it('searches Wikidata and returns matches', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ search: [{ id: 'Q840297', label: 'El Mariachi', description: '1992 film' }] }));
    const { results } = (await (await team.call('/api/wikidata/search?q=mariachi')).json()) as { results: unknown[] };
    expect(results).toEqual([{ id: 'Q840297', label: 'El Mariachi', description: '1992 film' }]);
  });
});
