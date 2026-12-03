import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import { type Player, createPlayer } from './player';
import { linkProps, navigate } from './router';

interface Scene {
  id: string; name: string; title_name: string; title_year: number | null; directors: string[];
  budget_amount: number | null; budget_currency: string | null; budget_status: string;
  tags: { id: string; kind: string; name: string }[];
  uploads: { platform: string; video_id: string; playable: number }[];
}

const IDLE_MS = 3000;
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

function budgetText(s: Scene): string {
  if (s.budget_amount == null) return 'budget unknown';
  let money: string;
  try {
    money = new Intl.NumberFormat('en-US', { style: 'currency', currency: s.budget_currency ?? 'USD', maximumFractionDigits: 0 }).format(s.budget_amount);
  } catch {
    money = `${s.budget_amount.toLocaleString('en-US')} ${s.budget_currency ?? ''}`.trim();
  }
  const prefix = s.budget_status === 'estimate' ? 'estimated ' : s.budget_status === 'at_least' ? 'at least ' : '';
  return `budget ${prefix}${money}`;
}

export function ScreeningRoom({ sceneId }: { sceneId: string }) {
  const [scene, setScene] = useState<Scene | null>(null);
  const [error, setError] = useState('');
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [idle, setIdle] = useState(false);
  const [help, setHelp] = useState(false);

  const root = useRef<HTMLDivElement>(null);
  const mount = useRef<HTMLDivElement>(null);
  const player = useRef<Player | null>(null);
  const live = useRef({ time: 0, duration: 0, playing: false });
  live.current = { time, duration, playing };

  // The filters this scene was opened from travel in the address, so "next" stays inside the same set.
  const filters = location.search;
  const [place, setPlace] = useState<{ id: string | null; position: number | null; total: number; label: string } | null>(null);
  useEffect(() => {
    let gone = false;
    setPlace(null);
    const p = new URLSearchParams(filters);
    p.set('from', sceneId);
    api<NonNullable<typeof place>>(`/api/browse/next?${p}`).then((r) => { if (!gone) setPlace(r); }).catch(() => {});
    return () => { gone = true; };
  }, [sceneId, filters]);
  const nextId = useRef<string | null>(null);
  nextId.current = place?.id ?? null;
  const next = useCallback(() => { if (nextId.current) navigate(`/scene/${nextId.current}${filters}`); }, [filters]);
  const back = `/${filters}`;

  // Load the scene, then its player.
  useEffect(() => {
    let gone = false;
    setScene(null); setError(''); setTime(0); setDuration(0); setPlaying(false);
    api<{ scene: Scene }>(`/api/scenes/${sceneId}`)
      .then(async ({ scene: s }) => {
        if (gone) return;
        setScene(s);
        const upload = s.uploads.find((u) => u.playable) ?? s.uploads[0];
        if (!upload || !mount.current) return setError('This scene has no video that can be played.');
        const p = await createPlayer(mount.current, upload.platform, upload.video_id, {
          onReady: (d) => { if (d) setDuration(d); },
          onPlaying: setPlaying,
          onTime: setTime,
          onEnded: next,
          onError: setError,
        });
        if (gone) p.destroy(); else player.current = p;
      })
      .catch((err) => { if (!gone) setError((err as Error).message); });
    return () => { gone = true; player.current?.destroy(); player.current = null; };
  }, [sceneId, next]);

  // Controls fade when the mouse has been still for a while during playback. Keys never wake them.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const wake = () => {
      setIdle(false);
      clearTimeout(timer);
      if (live.current.playing) timer = setTimeout(() => setIdle(true), IDLE_MS);
    };
    wake();
    window.addEventListener('mousemove', wake);
    window.addEventListener('touchstart', wake, { passive: true });
    return () => { clearTimeout(timer); window.removeEventListener('mousemove', wake); window.removeEventListener('touchstart', wake); };
  }, [playing]);

  // Clicking the video hands keyboard focus to the embedded player; take it back so our keys keep working.
  useEffect(() => {
    const onBlur = () => setTimeout(() => { if (document.activeElement?.tagName === 'IFRAME') root.current?.focus(); }, 0);
    window.addEventListener('blur', onBlur);
    root.current?.focus();
    return () => window.removeEventListener('blur', onBlur);
  }, [sceneId]);

  const toggle = () => (live.current.playing ? player.current?.pause() : player.current?.play());
  const seek = (s: number) => {
    const to = Math.max(0, Math.min(live.current.duration || s, s));
    player.current?.seek(to);
    setTime(to);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = (e.target as HTMLElement).tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const k = e.key.toLowerCase();
      if (k === '?' ) return setHelp((h) => !h);
      if (k === 'escape') return help ? setHelp(false) : navigate(back);
      if (help) return;
      if (k === ' ') { e.preventDefault(); toggle(); }
      else if (k === 'arrowleft') { e.preventDefault(); seek(live.current.time - 5); }
      else if (k === 'arrowright') { e.preventDefault(); seek(live.current.time + 5); }
      else if (k === 'n') next();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [help, next, back]);

  const onTrack = (e: React.MouseEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    if (duration) seek(((e.clientX - box.left) / box.width) * duration);
  };

  return (
    <div className={`room ${idle ? 'idle' : ''}`} ref={root} tabIndex={-1}>
      <div className="room-main">
        <header className="room-top fade">
          <div>
            <h1>{scene?.name ?? ' '}</h1>
            {scene && (
              <p className="dim">
                {scene.title_name}{scene.title_year ? ` (${scene.title_year})` : ''}
                {scene.directors.length > 0 && ` · directed by ${scene.directors.join(', ')}`} · {budgetText(scene)}
              </p>
            )}
            {place && place.total > 0 && (
              <p className="dim">{place.label} · {place.position ? `${place.position} of ${place.total}` : `${place.total} in this set`}</p>
            )}
          </div>
          <div className="chips">
            {scene?.tags.map((t) => <span key={t.id} className={`chip ${t.kind === 'action_type' ? 'on' : ''}`}>{t.name}</span>)}
            <a className="chip" {...linkProps(back)}>Back to browse</a>
          </div>
        </header>
        <div className="room-picture">
          <div className="room-frame" ref={mount} />
          {error && <p className="room-error" role="alert">{error}</p>}
        </div>
        <footer className="room-bottom fade">
          <button type="button" onClick={toggle}>{playing ? 'Pause' : 'Play'}</button>
          <span className="mono">{clock(time)} / {clock(duration)}</span>
          <div className="track" onClick={onTrack} role="slider" aria-label="Position in scene" aria-valuemin={0} aria-valuemax={Math.round(duration)} aria-valuenow={Math.round(time)} tabIndex={-1}>
            <div className="track-fill" style={{ width: duration ? `${(time / duration) * 100}%` : 0 }} />
          </div>
          <button type="button" onClick={() => setHelp(true)}>Keys <kbd>?</kbd></button>
        </footer>
      </div>
      <aside className="room-side">
        <h2>Key moments and comments</h2>
        <p className="dim">None yet. Key moments and comments arrive in a later step of the build.</p>
      </aside>
      {help && (
        <div className="overlay" onClick={() => setHelp(false)}>
          <div className="panel" onClick={(e) => e.stopPropagation()}>
            <h1>Keyboard</h1>
            <dl className="keys">
              <dt><kbd>Space</kbd></dt><dd>Play or pause</dd>
              <dt><kbd>←</kbd> <kbd>→</kbd></dt><dd>Back or forward 5 seconds</dd>
              <dt><kbd>N</kbd></dt><dd>Next scene</dd>
              <dt><kbd>Esc</kbd></dt><dd>Back to browse</dd>
              <dt><kbd>?</kbd></dt><dd>Show or hide this list</dd>
            </dl>
            <p className="dim">Coming in later steps: key moments (J, L, M), screenshots (S), style tags (T) and lists (A).</p>
            <button type="button" onClick={() => setHelp(false)}>Close</button>
          </div>
        </div>
      )}
    </div>
  );
}
