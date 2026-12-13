// One interface over the YouTube and Vimeo embedded players, so the screening room does not care which it has.

export interface PlayerEvents {
  onReady(duration: number): void;
  onPlaying(playing: boolean): void;
  onTime(seconds: number): void;
  onEnded(): void;
  onError(message: string): void;
}
export interface Player {
  play(): void;
  pause(): void;
  seek(seconds: number): void;
  /** Where the video is right now, in seconds, without waiting for the next onTime. */
  now(): number;
  destroy(): void;
}

declare global {
  interface Window { YT?: any; onYouTubeIframeAPIReady?: () => void; Vimeo?: any }
}

const scripts = new Map<string, Promise<void>>();
function loadScript(src: string): Promise<void> {
  let p = scripts.get(src);
  if (!p) {
    p = new Promise((resolve, reject) => {
      const el = document.createElement('script');
      el.src = src;
      el.onload = () => resolve();
      el.onerror = () => { scripts.delete(src); reject(new Error('The video player could not be loaded. Check your connection and try again.')); };
      document.head.appendChild(el);
    });
    scripts.set(src, p);
  }
  return p;
}

let youtubeReady: Promise<void> | null = null;
function loadYouTube(): Promise<void> {
  youtubeReady ??= new Promise((resolve, reject) => {
    if (window.YT?.Player) return resolve();
    const previous = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => { previous?.(); resolve(); };
    loadScript('https://www.youtube.com/iframe_api').catch((err) => { youtubeReady = null; reject(err); });
  });
  return youtubeReady;
}

const YT_ERRORS: Record<number, string> = {
  2: 'This video link is not valid.',
  5: 'This video cannot be played in the browser.',
  100: 'This video has been removed or made private.',
  101: 'The owner of this video does not allow it to be played on other sites.',
  150: 'The owner of this video does not allow it to be played on other sites.',
};

async function youtube(mount: HTMLElement, videoId: string, ev: PlayerEvents): Promise<Player> {
  await loadYouTube();
  let timer: ReturnType<typeof setInterval> | undefined;
  const target = document.createElement('div');
  mount.appendChild(target);
  const yt = new window.YT.Player(target, {
    videoId,
    width: '100%',
    height: '100%',
    playerVars: { autoplay: 1, rel: 0, playsinline: 1 },
    events: {
      onReady: () => {
        ev.onReady(yt.getDuration?.() ?? 0);
        timer = setInterval(() => ev.onTime(yt.getCurrentTime?.() ?? 0), 250);
      },
      onStateChange: (e: { data: number }) => {
        if (e.data === 1) { ev.onPlaying(true); ev.onReady(yt.getDuration?.() ?? 0); }
        else if (e.data === 2) ev.onPlaying(false);
        else if (e.data === 0) { ev.onPlaying(false); ev.onEnded(); }
      },
      onError: (e: { data: number }) => ev.onError(YT_ERRORS[e.data] ?? 'This video could not be played.'),
    },
  });
  return {
    play: () => yt.playVideo?.(),
    pause: () => yt.pauseVideo?.(),
    seek: (s) => yt.seekTo?.(s, true),
    now: () => yt.getCurrentTime?.() ?? 0,
    destroy: () => { clearInterval(timer); yt.destroy?.(); mount.replaceChildren(); },
  };
}

async function vimeo(mount: HTMLElement, videoId: string, ev: PlayerEvents): Promise<Player> {
  await loadScript('https://player.vimeo.com/api/player.js');
  const vm = new window.Vimeo.Player(mount, { id: Number(videoId), autoplay: true, responsive: true });
  const quiet = (p: Promise<unknown> | undefined) => { p?.catch?.(() => {}); };
  vm.on('loaded', () => vm.getDuration().then((d: number) => ev.onReady(d)).catch(() => {}));
  vm.on('play', () => ev.onPlaying(true));
  vm.on('pause', () => ev.onPlaying(false));
  let at = 0;
  vm.on('timeupdate', (t: { seconds: number }) => { at = t.seconds; ev.onTime(t.seconds); });
  vm.on('ended', () => { ev.onPlaying(false); ev.onEnded(); });
  vm.on('error', () => ev.onError('This video could not be played.'));
  return {
    play: () => quiet(vm.play()),
    pause: () => quiet(vm.pause()),
    seek: (s) => quiet(vm.setCurrentTime(s)),
    now: () => at,
    destroy: () => { quiet(vm.destroy()); mount.replaceChildren(); },
  };
}

export function createPlayer(mount: HTMLElement, platform: string, videoId: string, ev: PlayerEvents): Promise<Player> {
  return platform === 'vimeo' ? vimeo(mount, videoId, ev) : youtube(mount, videoId, ev);
}
