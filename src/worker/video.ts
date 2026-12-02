export interface VideoRef { platform: 'youtube' | 'vimeo'; videoId: string }

/** Reads the platform and video id out of a YouTube or Vimeo link. Returns null for anything else. */
export function parseVideoUrl(raw: string): VideoRef | null {
  let url: URL;
  try { url = new URL(raw.trim()); } catch { return null; }
  const host = url.hostname.replace(/^(www|m|player)\./, '');
  const parts = url.pathname.split('/').filter(Boolean);
  const yt = (id: string | null | undefined): VideoRef | null =>
    id && /^[\w-]{11}$/.test(id) ? { platform: 'youtube', videoId: id } : null;

  if (host === 'youtu.be') return yt(parts[0]);
  if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    if (parts[0] === 'watch') return yt(url.searchParams.get('v'));
    if (['embed', 'shorts', 'live', 'v'].includes(parts[0])) return yt(parts[1]);
    return null;
  }
  if (host === 'vimeo.com') {
    // vimeo.com/123, vimeo.com/video/123, vimeo.com/channels/name/123
    const id = [...parts].reverse().find((p) => /^\d+$/.test(p));
    return id ? { platform: 'vimeo', videoId: id } : null;
  }
  return null;
}
