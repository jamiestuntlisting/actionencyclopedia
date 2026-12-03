// Talks to YouTube's and Vimeo's official search interfaces. The keys live in the app's secrets;
// nothing here downloads video, it only reads titles, descriptions, channels and durations.
import type { Env } from './env';

export interface Found {
  platform: 'youtube' | 'vimeo'; video_id: string; title: string; description: string;
  channel_id: string | null; channel_name: string | null; duration_seconds: number | null; embeddable: boolean; published_at: string | null;
}
export class SiteError extends Error {
  constructor(message: string, public status: 502 | 503 = 502) { super(message); }
}

/** "PT1H2M3S" to seconds. */
export function isoDuration(s: unknown): number | null {
  const m = typeof s === 'string' ? /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(s) : null;
  return m ? (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0) : null;
}

async function yt(env: Env, path: string, params: Record<string, string>): Promise<any> {
  if (!env.YOUTUBE_API_KEY) throw new SiteError('The YouTube key has not been added to the app yet.', 503);
  const res = await fetch(`https://www.googleapis.com/youtube/v3/${path}?${new URLSearchParams({ ...params, key: env.YOUTUBE_API_KEY })}`);
  const data = (await res.json().catch(() => ({}))) as any;
  if (!res.ok) throw new SiteError(`YouTube refused the request: ${data?.error?.message ?? res.status}`);
  return data;
}

/** Full details for up to 50 YouTube videos. Ids missing from the answer have been removed or made private. */
export async function youtubeDetails(env: Env, ids: string[]): Promise<Found[]> {
  if (!ids.length) return [];
  const data = await yt(env, 'videos', { part: 'snippet,contentDetails,status', id: ids.slice(0, 50).join(','), maxResults: '50' });
  return (data.items ?? []).map((v: any): Found => ({
    platform: 'youtube', video_id: v.id, title: v.snippet?.title ?? '', description: String(v.snippet?.description ?? '').slice(0, 1500),
    channel_id: v.snippet?.channelId ?? null, channel_name: v.snippet?.channelTitle ?? null,
    duration_seconds: isoDuration(v.contentDetails?.duration), published_at: v.snippet?.publishedAt ?? null,
    embeddable: v.status?.embeddable !== false && v.status?.privacyStatus !== 'private',
  }));
}

export async function youtubeSearch(env: Env, q: string): Promise<Found[]> {
  const data = await yt(env, 'search', { part: 'id', type: 'video', videoEmbeddable: 'true', maxResults: '25', q });
  return youtubeDetails(env, (data.items ?? []).map((i: any) => i.id?.videoId).filter(Boolean));
}

/** A channel's uploads, newest first, 50 to a page. Costs far less of the allowance than a search. */
export async function youtubeChannel(env: Env, channelId: string, pageToken?: string): Promise<{ results: Found[]; next_page_token: string | null }> {
  if (!/^UC[\w-]{10,}$/.test(channelId)) throw new SiteError('That does not look like a YouTube channel ID (they start with UC).');
  const params: Record<string, string> = { part: 'contentDetails', playlistId: `UU${channelId.slice(2)}`, maxResults: '50' };
  if (pageToken && /^[\w-]{1,200}$/.test(pageToken)) params.pageToken = pageToken;
  const data = await yt(env, 'playlistItems', params);
  const results = await youtubeDetails(env, (data.items ?? []).map((i: any) => i.contentDetails?.videoId).filter(Boolean));
  return { results, next_page_token: typeof data.nextPageToken === 'string' ? data.nextPageToken : null };
}

async function vm(env: Env, path: string): Promise<{ status: number; data: any }> {
  if (!env.VIMEO_TOKEN) throw new SiteError('The Vimeo token has not been added to the app yet.', 503);
  const res = await fetch(`https://api.vimeo.com${path}`, { headers: { Authorization: `bearer ${env.VIMEO_TOKEN}`, Accept: 'application/vnd.vimeo.*+json;version=3.4' } });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}
const vimeoFound = (v: any): Found => ({
  platform: 'vimeo', video_id: String(v.uri ?? '').split('/').pop() ?? '', title: v.name ?? '', description: String(v.description ?? '').slice(0, 1500),
  channel_id: v.user?.uri ? String(v.user.uri).split('/').pop()! : null, channel_name: v.user?.name ?? null,
  duration_seconds: typeof v.duration === 'number' ? v.duration : null, published_at: v.created_time ?? null,
  embeddable: v.privacy?.embed !== 'private' && v.privacy?.view !== 'password' && v.privacy?.view !== 'nobody',
});
const VIMEO_FIELDS = 'uri,name,description,duration,created_time,user.uri,user.name,privacy.embed,privacy.view';

export async function vimeoSearch(env: Env, q: string): Promise<Found[]> {
  const { status, data } = await vm(env, `/videos?${new URLSearchParams({ query: q, per_page: '25', fields: VIMEO_FIELDS })}`);
  if (status !== 200) throw new SiteError(`Vimeo refused the search: ${data?.error ?? data?.developer_message ?? status}`);
  return (data.data ?? []).map(vimeoFound).filter((f: Found) => /^\d+$/.test(f.video_id));
}

/** One Vimeo video, or null when it has been removed. */
export async function vimeoDetails(env: Env, id: string): Promise<Found | null> {
  const { status, data } = await vm(env, `/videos/${encodeURIComponent(id)}?fields=${VIMEO_FIELDS}`);
  if (status === 404) return null;
  if (status !== 200) throw new SiteError(`Vimeo refused the request: ${data?.error ?? status}`);
  return vimeoFound(data);
}
