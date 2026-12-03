import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isoDuration } from '../src/worker/sites';
import { client, makeEnv } from './helpers';

describe('isoDuration', () => {
  it.each([['PT4M13S', 253], ['PT1H2M3S', 3723], ['PT45S', 45], ['P1DT1S', 86401], ['nope', null]])('%s', (s, n) => expect(isoDuration(s)).toBe(n));
});

describe('collector interface', () => {
  let ctx: Awaited<ReturnType<typeof makeEnv>>;
  let team: ReturnType<typeof client>;
  let searches = 0;
  const json = async (res: Response | Promise<Response>) => (await (await res).json()) as any;
  const bot = (path: string, body?: unknown, key = 'robot-key') =>
    client(ctx.env).call(`/api/collector${path}`, { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });

  // A pretend YouTube and Wikidata.
  const videos: Record<string, any> = {
    goodclip001: { title: 'El Mariachi (1992) - Bar Shootout Scene', channel: 'UCapprovedchannel1', seconds: 'PT3M10S' },
    otherclip01: { title: 'crazy bar fight scene', channel: 'UCrandomuploader12', seconds: 'PT2M' },
    longvideo01: { title: 'Top 10 shootouts', channel: 'UCrandomuploader12', seconds: 'PT22M' },
    blockedvid1: { title: 'No embed', channel: 'UCrandomuploader12', seconds: 'PT2M', embeddable: false },
  };
  const fakeFetch = async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    const item = (id: string) => ({ id, snippet: { title: videos[id].title, description: 'desc', channelId: videos[id].channel, channelTitle: 'Chan' }, contentDetails: { duration: videos[id].seconds }, status: { embeddable: videos[id].embeddable !== false, privacyStatus: 'public' } });
    if (url.pathname.endsWith('/youtube/v3/search')) { searches++; return Response.json({ items: Object.keys(videos).map((videoId) => ({ id: { videoId } })) }); }
    if (url.pathname.endsWith('/youtube/v3/playlistItems')) return Response.json({ items: [{ contentDetails: { videoId: 'goodclip001' } }], ...(url.searchParams.get('pageToken') ? {} : { nextPageToken: 'PAGE2' }) });
    if (url.pathname.endsWith('/youtube/v3/videos')) return Response.json({ items: url.searchParams.get('id')!.split(',').filter((id) => videos[id]).map(item) });
    if (url.hostname === 'www.wikidata.org') {
      if (url.searchParams.get('action') === 'wbsearchentities') return Response.json({ search: [{ id: 'Q840297', label: 'El Mariachi', description: '1992 film' }] });
      const ids = url.searchParams.get('ids')!.split('|');
      return Response.json({ entities: Object.fromEntries(ids.map((id) => [id, id === 'Q840297'
        ? { labels: { en: { value: 'El Mariachi' } }, claims: { P31: [{ mainsnak: { datavalue: { value: { id: 'Q11424' } } } }], P577: [{ mainsnak: { datavalue: { value: { time: '+1992-09-04T00:00:00Z' } } } }] } }
        : { labels: { en: { value: id } } }])) });
    }
    return new Response('not found', { status: 404 });
  };

  beforeEach(async () => {
    searches = 0;
    ctx = await makeEnv({ ADMIN_EMAILS: 'boss@example.com', COLLECTOR_KEY: 'robot-key', YOUTUBE_API_KEY: 'yt' });
    team = client(ctx.env);
    await team.signIn('boss@example.com');
    await team.post('/api/admin/channels', { platform: 'youtube', channel_id: 'UCapprovedchannel1', name: 'Good Clips' });
    vi.stubGlobal('fetch', fakeFetch);
  });
  afterEach(() => { vi.unstubAllGlobals(); return ctx.dispose(); });

  it('needs the collector key', async () => {
    expect((await bot('/context', undefined, 'wrong')).status).toBe(401);
    expect((await team.call('/api/collector/context')).status).toBe(401);
    const noKey = await makeEnv();
    expect((await client(noKey.env).call('/api/collector/context')).status).toBe(503);
    await noKey.dispose();
  });

  it('describes the day’s starting point', async () => {
    const r = await json(bot('/context'));
    expect(r.approved_channels).toEqual([{ platform: 'youtube', channel_id: 'UCapprovedchannel1', name: 'Good Clips' }]);
    expect(r.action_types).toHaveLength(16);
    expect(r).toMatchObject({ youtube_searches_left_today: 90, keys: { youtube: true, vimeo: false }, themes_covered: [] });
    await bot('/themes', { name: 'Hong Kong heroic bloodshed' });
    expect((await json(bot('/context'))).themes_covered).toEqual(['Hong Kong heroic bloodshed']);
  });

  it('searches, counts the search against the day, and flags what is too long', async () => {
    const r = await json(bot('/search?q=el+mariachi+shootout'));
    expect(r.youtube_searches_left_today).toBe(89);
    expect(r.results.find((v: any) => v.video_id === 'goodclip001')).toMatchObject({ title: 'El Mariachi (1992) - Bar Shootout Scene', duration_seconds: 190, already_known: false, too_long: false });
    expect(r.results.find((v: any) => v.video_id === 'longvideo01').too_long).toBe(true);
    await ctx.env.DB.prepare("UPDATE collector_usage SET n = 90").run();
    expect((await bot('/search?q=again')).status).toBe(429);
    expect(searches).toBe(1);
    expect((await bot('/search?platform=vimeo&q=x')).status).toBe(503); // no Vimeo token in this test
    expect((await json(bot('/channel?channel_id=UCapprovedchannel1'))).results).toHaveLength(1);
    expect((await json(bot('/channel?channel_id=UCapprovedchannel1'))).next_page_token).toBe('PAGE2');
    expect((await json(bot('/channel?channel_id=UCapprovedchannel1&page_token=PAGE2'))).next_page_token).toBeNull();
    expect((await bot('/channel?channel_id=bad')).status).toBe(502);
  });

  it('looks up a film', async () => {
    expect((await json(bot('/films?q=mariachi'))).results[0].id).toBe('Q840297');
    expect(await json(bot('/films/Q840297'))).toMatchObject({ title: { name: 'El Mariachi', year: 1992, kind: 'film' }, scenes_in_catalogue: [] });
  });

  it('publishes a sure find from an approved channel, with its action types as suggestions', async () => {
    const find = { platform: 'youtube', video_id: 'goodclip001', wikidata_id: 'Q840297', confident: true, scene_name: 'Bar shootout', action_tag_ids: ['action_type:gunfight'], violence_estimate: 3 };
    const r = await json(bot('/finds', find));
    expect(r.result).toBe('published');
    const browse = await json(client(ctx.env).call('/api/browse?action=action_type:gunfight'));
    expect(browse.scenes[0]).toMatchObject({ name: 'Bar shootout', title_name: 'El Mariachi', title_year: 1992, violence_estimate: 3 });
    // The suggestion is what the three-tap rating asks people to confirm.
    const fan = client(ctx.env);
    await fan.signIn('fan@example.com');
    expect((await json(fan.call(`/api/scenes/${r.scene_id}/room`))).gate.check).toEqual({ id: 'action_type:gunfight', name: 'Gunfight' });
    expect((await ctx.env.DB.prepare('SELECT channel_id, duration_seconds FROM uploads').first())).toEqual({ channel_id: 'UCapprovedchannel1', duration_seconds: 190 });
    expect((await bot('/finds', find)).status).toBe(409);
    expect((await json(bot('/films/Q840297'))).scenes_in_catalogue).toHaveLength(1);
  });

  it('sends everything else to the review queue, where a team member can accept it', async () => {
    const unsure = await json(bot('/finds', { platform: 'youtube', video_id: 'goodclip001', wikidata_id: 'Q840297', confident: false, scene_name: 'Bar shootout', action_tag_ids: ['action_type:gunfight'] }));
    const stranger = await json(bot('/finds', { platform: 'youtube', video_id: 'otherclip01', film_name: 'Unknown bar film', confident: true, scene_name: 'Bar fight', action_tag_ids: ['action_type:hand-to-hand-fight'] }));
    expect([unsure.result, stranger.result]).toEqual(['queued_for_review', 'queued_for_review']);
    expect((await json(client(ctx.env).call('/api/browse'))).total).toBe(0);
    expect((await bot('/finds', { platform: 'youtube', video_id: 'otherclip01', film_name: 'x' })).status).toBe(409);

    const q = await json(team.call('/api/review'));
    expect(q.videos.map((v: any) => `${v.kind}:${v.by}:${v.video_title}`)).toEqual(['new_find:the collector:El Mariachi (1992) - Bar Shootout Scene', 'new_find:the collector:crazy bar fight scene']);
    const titleId = (await json(team.post('/api/titles', { name: 'Unknown bar film' }))).title.id;
    expect((await team.post(`/api/review/videos/${q.videos[1].id}`, { title_id: titleId, name: 'Bar fight', action_tag_ids: ['action_type:hand-to-hand-fight'] })).status).toBe(201);
    expect((await ctx.env.DB.prepare("SELECT channel_id FROM uploads WHERE video_id = 'otherclip01'").first<{ channel_id: string }>())?.channel_id).toBe('UCrandomuploader12');
  });

  it('refuses videos that are too long, blocked or gone', async () => {
    const reason = async (video_id: string) => (await json(bot('/finds', { platform: 'youtube', video_id, film_name: 'x' }))).reason;
    expect(await reason('longvideo01')).toMatch(/15 minutes/);
    expect(await reason('blockedvid1')).toMatch(/cannot be played/);
    expect(await reason('missingvid1')).toMatch(/no longer exists/);
    expect((await bot('/finds', { platform: 'youtube', video_id: 'bad' })).status).toBe(400);
  });

  it('keeps a second upload as a backup and puts an approved channel’s copy first', async () => {
    const first = await json(bot('/finds', { platform: 'youtube', video_id: 'otherclip01', film_name: 'El Mariachi' }));
    expect(first.result).toBe('queued_for_review');
    const q = await json(team.call('/api/review'));
    const titleId = (await json(team.post('/api/titles', { name: 'El Mariachi' }))).title.id;
    const sceneId = (await json(team.post(`/api/review/videos/${q.videos[0].id}`, { title_id: titleId, name: 'Bar shootout', action_tag_ids: ['action_type:gunfight'] }))).scene_id;
    expect(await json(bot('/finds', { platform: 'youtube', video_id: 'goodclip001', duplicate_of_scene_id: sceneId }))).toEqual({ result: 'backup_added', scene_id: sceneId });
    expect((await json(client(ctx.env).call('/api/browse'))).scenes[0].video_id).toBe('goodclip001');
  });

  it('refreshes old videos and stands down ones that have gone', async () => {
    const a = await json(bot('/finds', { platform: 'youtube', video_id: 'goodclip001', wikidata_id: 'Q840297', confident: true, scene_name: 'Bar shootout', action_tag_ids: ['action_type:gunfight'] }));
    expect(await json(bot('/upkeep', {}))).toEqual({ refreshed: 0, no_longer_playable: 0, still_needing_refresh: 0 });
    await ctx.env.DB.prepare('UPDATE uploads SET refreshed_at = 1').run();
    expect((await json(bot('/context'))).uploads_needing_refresh).toBe(1);
    expect(await json(bot('/upkeep', {}))).toEqual({ refreshed: 1, no_longer_playable: 0, still_needing_refresh: 0 });
    // The video is taken down.
    delete videos.goodclip001;
    await ctx.env.DB.prepare('UPDATE uploads SET refreshed_at = 1').run();
    expect(await json(bot('/upkeep', {}))).toMatchObject({ refreshed: 1, no_longer_playable: 1 });
    expect((await json(client(ctx.env).call('/api/browse'))).total).toBe(0);
    expect(a.result).toBe('published');
  });
});
