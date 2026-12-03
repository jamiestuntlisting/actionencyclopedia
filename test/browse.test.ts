import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeConverter } from '../src/worker/browse';
import { client, makeEnv } from './helpers';

describe('makeConverter', () => {
  const convert = makeConverter(new Map([[1990, 100], [2000, 150], [2020, 300]]), new Map([['GBP', new Map([[2000, 1.5], [2010, 2]])]]));
  it('restates old dollars in the latest year', () => expect(convert(1000, 'USD', 1990)).toEqual({ usd: 1000, usd_today: 3000 }));
  it('converts another currency at that year', () => expect(convert(1000, 'GBP', 2000)).toEqual({ usd: 1500, usd_today: 3000 }));
  it('uses the nearest year it has', () => expect(convert(1000, 'GBP', 2013).usd).toBe(2000));
  it('gives nothing for a currency it has no table for', () => expect(convert(1000, 'XYZ', 2000).usd).toBeNull());
  it('leaves dollars with no year as they are', () => expect(convert(500, null, null)).toEqual({ usd: 500, usd_today: 500 }));
});

describe('browse', () => {
  let ctx: Awaited<ReturnType<typeof makeEnv>>;
  let team: ReturnType<typeof client>;
  const ids: Record<string, string> = {};
  let n = 0;

  const addTitle = async (t: object) => ((await (await team.post('/api/titles', { kind: 'film', ...t })).json()) as { title: { id: string } }).title.id;
  const addScene = async (title_id: string, name: string, tags: string[], violence: number | null) => {
    const res = await team.post('/api/scenes', { title_id, name, video_url: `https://youtu.be/vid${String(++n).padStart(8, '0')}`, action_tag_ids: tags, violence_estimate: violence });
    const id = ((await res.json()) as { scene: { id: string } }).scene.id;
    // Scenes are added within the same second; space them out so "newest" has an order.
    await ctx.env.DB.prepare('UPDATE scenes SET created_at = ? WHERE id = ?').bind(1000 + n, id).run();
    return (ids[name] = id);
  };
  const get = async (qs = '') => (await (await client(ctx.env).call(`/api/browse${qs}`)).json()) as any;
  const names = async (qs = '') => (await get(qs)).scenes.map((s: any) => s.name);

  beforeEach(async () => {
    n = 0;
    ctx = await makeEnv({ ADMIN_EMAILS: 'boss@example.com' });
    team = client(ctx.env);
    await team.signIn('boss@example.com');
    const mariachi = await addTitle({ name: 'El Mariachi', year: 1992, genres: ['action film'], countries: ['Mexico'], directors: ['Robert Rodriguez'], original_language: 'Spanish', budget_amount: 7000, budget_year: 1992 });
    const raid = await addTitle({ name: 'The Raid', year: 2011, genres: ['action film', 'martial arts film'], countries: ['Indonesia'], directors: ['Gareth Evans'], original_language: 'Indonesian', fight_choreographer: 'Iko Uwais', budget_amount: 1100000, budget_year: 2011 });
    const big = await addTitle({ name: 'Skyfall', year: 2012, genres: ['spy film'], countries: ['United Kingdom'], directors: ['Sam Mendes'], budget_amount: 100000000, budget_currency: 'GBP', budget_year: 2012 });
    const short = await addTitle({ name: 'Garage Short', kind: 'short_film', year: 2023, genres: ['action film'] });
    await addScene(mariachi, 'Bar shootout', ['action_type:gunfight'], 3);
    await addScene(raid, 'Hallway fight', ['action_type:hand-to-hand-fight'], 5);
    await addScene(big, 'Train chase', ['action_type:car-chase', 'action_type:gunfight'], 2);
    await addScene(short, 'Driveway brawl', ['action_type:hand-to-hand-fight'], null);
    const hidden = await addScene(short, 'Hidden one', ['action_type:gunfight'], 1);
    await ctx.env.DB.prepare("UPDATE scenes SET status = 'hidden' WHERE id = ?").bind(hidden).run();
  });
  afterEach(() => ctx.dispose());

  it('lists published scenes newest first for anyone', async () => {
    const r = await get();
    expect(r.total).toBe(4);
    expect(r.label).toBe('All scenes');
    expect(r.scenes.map((s: any) => s.name)).toEqual(['Driveway brawl', 'Train chase', 'Hallway fight', 'Bar shootout']);
    expect(r.scenes[3]).toMatchObject({ title_name: 'El Mariachi', title_year: 1992, primary_action: 'Gunfight', platform: 'youtube', budget_usd: 7000 });
  });

  it('widens within one filter and narrows across filters', async () => {
    expect(await names('?action=action_type:gunfight')).toEqual(['Train chase', 'Bar shootout']);
    expect(await names('?director=Robert+Rodriguez&director=Gareth+Evans')).toEqual(['Hallway fight', 'Bar shootout']);
    expect(await names('?director=Robert+Rodriguez&director=Gareth+Evans&action=action_type:gunfight')).toEqual(['Bar shootout']);
    expect(await names('?genre=martial+arts+film&country=Indonesia&language=Indonesian&fight=Iko+Uwais&decade=2010&violence=5')).toEqual(['Hallway fight']);
    expect(await names('?year_from=2012')).toEqual(['Driveway brawl', 'Train chase']);
  });

  it('counts what each choice would give', async () => {
    const r = await get('?action=action_type:gunfight');
    const count = (f: string, v: string) => r.facets[f].find((o: any) => o.value === v)?.count;
    // Other action types are counted as if they were added to the choice, not narrowed by it.
    expect(count('action', 'action_type:hand-to-hand-fight')).toBe(2);
    expect(count('action', 'action_type:gunfight')).toBe(2);
    // Other filters are narrowed by the choice.
    expect(count('genre', 'action film')).toBe(1);
    expect(count('genre', 'martial arts film')).toBeUndefined();
    expect(r.facets.action.find((o: any) => o.value === 'action_type:gunfight').label).toBe('Gunfight');
  });

  it('searches scene names, film titles, directors and stunt credits', async () => {
    expect(await names('?q=hallway')).toEqual(['Hallway fight']);
    expect(await names('?q=mariachi')).toEqual(['Bar shootout']);
    expect(await names('?q=sam+mendes')).toEqual(['Train chase']);
    expect(await names('?q=uwais')).toEqual(['Hallway fight']);
    expect(await names('?q=nothing+here')).toEqual([]);
  });

  it('filters by budget, hiding unknown budgets unless asked', async () => {
    expect(await names('?budget_max=1000000')).toEqual(['Bar shootout']);
    const r = await get('?budget_max=1000000');
    expect(r.unknown_budget).toBe(1);
    expect(await names('?budget_max=1000000&unknown=1')).toEqual(['Driveway brawl', 'Bar shootout']);
    // The Raid cost $1.1 million in 2011: over the line in its own dollars either way.
    expect(await names('?budget_min=1000000&budget_max=2000000')).toEqual(['Hallway fight']);
    // Skyfall's pounds are turned into dollars.
    expect((await get('?budget_min=50000000')).scenes[0]).toMatchObject({ name: 'Train chase', budget_usd: 158000000 });
  });

  it('restates budgets in today’s dollars when asked', async () => {
    // $7,000 in 1992 is more than $15,000 today, so it leaves an "under $10,000" search.
    expect(await names('?budget_max=10000')).toEqual(['Bar shootout']);
    expect(await names('?budget_max=10000&inflation=1')).toEqual([]);
    expect((await get('?inflation=1&q=mariachi')).scenes[0].budget_usd).toBeGreaterThan(15000);
  });

  it('sorts', async () => {
    expect(await names('?sort=most_violent')).toEqual(['Hallway fight', 'Bar shootout', 'Train chase', 'Driveway brawl']);
    expect(await names('?sort=least_violent')).toEqual(['Train chase', 'Bar shootout', 'Hallway fight', 'Driveway brawl']);
    expect(await names('?sort=budget_low')).toEqual(['Bar shootout', 'Hallway fight', 'Train chase', 'Driveway brawl']);
    expect(await names('?sort=year')).toEqual(['Driveway brawl', 'Train chase', 'Hallway fight', 'Bar shootout']);
    const a = await names('?sort=random&seed=a');
    expect(await names('?sort=random&seed=a')).toEqual(a);
    expect([...a].sort()).toEqual(['Bar shootout', 'Driveway brawl', 'Hallway fight', 'Train chase']);
    const viewer = client(ctx.env);
    await viewer.signIn('fan@example.com');
    await ctx.env.DB.prepare("INSERT INTO ratings (scene_id, user_id, scale, score, created_at) VALUES (?, ?, 'overall', 5, 1)").bind(ids['Train chase'], (await viewer.me())!.id).run();
    expect((await names('?sort=rated'))[0]).toBe('Train chase');
  });

  it('plays through a filtered set in order and wraps round', async () => {
    const next = async (from: string, qs = '') => (await (await client(ctx.env).call(`/api/browse/next?from=${from}${qs}`)).json()) as any;
    const f = '&action=action_type:gunfight';
    expect(await next(ids['Train chase'], f)).toEqual({ id: ids['Bar shootout'], position: 1, total: 2, label: 'Gunfight' });
    expect(await next(ids['Bar shootout'], f)).toMatchObject({ id: ids['Train chase'], position: 2, total: 2 });
    expect(await next(ids['Hallway fight'], '&q=hallway')).toMatchObject({ id: null, position: 1, total: 1 });
    // A scene opened from outside the set starts the set from the top.
    expect(await next(ids['Hallway fight'], f)).toMatchObject({ id: ids['Train chase'], position: null });
    expect((await next(ids['Bar shootout'], '&budget_max=1000000&action=action_type:gunfight')).label).toBe('Gunfight, under $1 million');
  });

  it('limits how many scenes come back while still counting them all', async () => {
    const r = await get('?limit=2');
    expect(r.scenes).toHaveLength(2);
    expect(r.total).toBe(4);
  });
});
