import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import { type Player, createPlayer } from './player';
import { linkProps, navigate } from './router';
import { captureElement, stopSharing } from './capture';
import { ListPanel } from './Lists';
import { download } from './Shots';
import { type RoomData, type Shot, Gate, Sidebar, StylePanel } from './RoomParts';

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
  const [room, setRoom] = useState<RoomData | null>(null);
  const [gate, setGate] = useState(false);
  const [styles, setStyles] = useState(false);
  const [listing, setListing] = useState(false);
  const [shots, setShots] = useState<Shot[]>([]);
  const loadShots = useCallback(() => api<{ screenshots: Shot[] }>(`/api/scenes/${sceneId}/screenshots`).then((r) => setShots(r.screenshots)).catch(() => setShots([])), [sceneId]);
  useEffect(() => { setShots([]); void loadShots(); }, [loadShots]);
  // Tab sharing lasts for the visit to the screening room, so one permission covers every scene watched in a row.
  useEffect(() => () => stopSharing(), []);
  const [labelling, setLabelling] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const reload = useCallback(() => api<RoomData>(`/api/scenes/${sceneId}/room`).then(setRoom).catch(() => {}), [sceneId]);
  useEffect(() => { setRoom(null); setGate(false); setStyles(false); setListing(false); setLabelling(null); setNotice(''); void reload(); }, [reload]);
  useEffect(() => { if (!notice) return; const t = setTimeout(() => setNotice(''), 4000); return () => clearTimeout(t); }, [notice]);

  const root = useRef<HTMLDivElement>(null);
  const mount = useRef<HTMLDivElement>(null);
  const player = useRef<Player | null>(null);
  const startAt = useRef<number | null>(Number(new URLSearchParams(location.search).get('at')) || null);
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
  const go = useCallback(() => { if (nextId.current) navigate(`/scene/${nextId.current}${filters}`); }, [filters]);
  // Moving on asks for the three-tap rating first, unless this viewer has already rated the scene.
  const roomRef = useRef<RoomData | null>(null);
  roomRef.current = room;
  const next = useCallback(() => {
    if (roomRef.current?.gate) { player.current?.pause(); setGate(true); } else go();
  }, [go]);
  const listId = new URLSearchParams(filters).get('list');
  const back = listId ? `/list/${listId}` : `/${filters}`;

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
        // Opened from a screenshot: start at that moment.
        let p0: Player | null = null;
        const p = await createPlayer(mount.current, upload.platform, upload.video_id, {
          onReady: (d) => { if (d) setDuration(d); if (startAt.current != null) { p0?.seek(startAt.current); startAt.current = null; } },
          onPlaying: setPlaying,
          onTime: setTime,
          onEnded: next,
          onError: setError,
        });
        p0 = p;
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

  const moments = room?.moments ?? [];
  const jump = (dir: 1 | -1) => {
    const t = live.current.time;
    const to = dir === 1 ? moments.find((m) => m.time_seconds > t + 0.5) : [...moments].reverse().find((m) => m.time_seconds < t - 1.5);
    if (to) seek(to.time_seconds);
  };
  const star = async () => {
    if (!room) return;
    if (room.can.sign_in) return setNotice('Sign in to star key moments.');
    try {
      const { moment } = await api<{ moment: { id: string } }>(`/api/scenes/${sceneId}/moments`, { time_seconds: live.current.time });
      await reload();
      setLabelling(moment.id);
    } catch (err) { setNotice((err as Error).message); }
  };
  const quickAdd = async () => {
    if (!room) return;
    if (room.can.sign_in) return setNotice('Sign in to make lists.');
    try {
      const r = await api<{ list: { name: string }; added: boolean }>('/api/lists/quick-add', { scene_id: sceneId });
      setNotice(r.added ? `Added to “${r.list.name}”. Press A again to undo.` : `Removed from “${r.list.name}”.`);
    } catch (err) { setNotice((err as Error).message); }
  };
  const snap = async () => {
    if (!room || !mount.current) return;
    if (room.can.sign_in) return setNotice('Sign in to take screenshots.');
    const at = live.current.time;
    try {
      const blob = await captureElement(mount.current);
      const res = await fetch(`/api/scenes/${sceneId}/screenshots?t=${at}`, { method: 'POST', headers: { 'content-type': 'image/jpeg' }, body: blob });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? 'The screenshot could not be saved.');
      setNotice(`Screenshot saved at ${clock(at)}.`);
      void loadShots();
    } catch (err) { setNotice((err as Error).message); }
    root.current?.focus();
  };
  const panelOpen = help || gate || styles || listing;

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
      if (gate) return; // the rating gate has its own keys
      if (k === '?' ) return setHelp((h) => !h);
      if (k === 'escape') return help ? setHelp(false) : styles ? setStyles(false) : listing ? setListing(false) : navigate(back);
      if (k === 't') return room?.can.sign_in ? setNotice('Sign in to add style tags.') : setStyles((s) => !s);
      if (help || styles || listing) return;
      if (k === 'a') return e.shiftKey ? (room?.can.sign_in ? setNotice('Sign in to make lists.') : setListing(true)) : void quickAdd();
      if (k === ' ') { e.preventDefault(); toggle(); }
      else if (k === 'arrowleft') { e.preventDefault(); seek(live.current.time - 5); }
      else if (k === 'arrowright') { e.preventDefault(); seek(live.current.time + 5); }
      else if (k === 'n') next();
      else if (k === 'j') jump(-1);
      else if (k === 'l') jump(1);
      else if (k === 'm') void star();
      else if (k === 's') void snap();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [help, gate, styles, listing, next, back, room]);

  const onTrack = (e: React.MouseEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    if (duration) seek(((e.clientX - box.left) / box.width) * duration);
  };

  return (
    <div className={`room ${idle && !panelOpen && !labelling ? 'idle' : ''}`} ref={root} tabIndex={-1}>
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
            {scene?.tags.filter((t) => t.kind === 'action_type').map((t) => <span key={t.id} className="chip on">{t.name}</span>)}
            {room?.style_tags.map((t) => (
              <span key={t.id} className="chip" title={t.state === 'private' ? 'Only you can see this tag' : t.state === 'queued' ? 'Waiting for approval' : undefined}>
                {t.name}{t.state === 'private' ? ' · only you' : t.state === 'queued' ? ' · waiting' : ''}
              </span>
            ))}
            {room?.violence != null && <span className="chip">Violence {room.violence}</span>}
            <a className="chip" {...linkProps(`/cuts/${sceneId}`)}>Cuts (test)</a>
            <a className="chip" {...linkProps(back)}>{listId ? 'Back to the list' : 'Back to browse'}</a>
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
            {duration > 0 && moments.map((m) => <i key={m.id} className="tick" style={{ left: `${Math.min(100, (m.time_seconds / duration) * 100)}%` }} />)}
            {duration > 0 && room?.comments.filter((m) => m.time_seconds != null).map((m) => <i key={m.id} className="tick note" style={{ left: `${Math.min(100, (m.time_seconds! / duration) * 100)}%` }} />)}
          </div>
          {notice && <span className="dim" role="status">{notice}</span>}
          <button type="button" onClick={() => void star()}>Star <kbd>M</kbd></button>
          <button type="button" onClick={() => (room?.can.sign_in ? setNotice('Sign in to add style tags.') : setStyles(true))}>Tags <kbd>T</kbd></button>
          <button type="button" onClick={() => void snap()}>Shot <kbd>S</kbd></button>
          <button type="button" onClick={() => void quickAdd()}>List <kbd>A</kbd></button>
          <button type="button" onClick={() => navigate(`/cuts/${sceneId}`)}>Cuts</button>
          <button type="button" onClick={next} disabled={!place?.id}>Next <kbd>N</kbd></button>
          <button type="button" onClick={() => setHelp(true)}>Keys <kbd>?</kbd></button>
        </footer>
      </div>
      <Sidebar sceneId={sceneId} room={room} time={time} shots={shots} reloadShots={loadShots}
        onDownload={(s) => scene ? download(s, { title: scene.title_name, year: scene.title_year, scene: scene.name }) : Promise.resolve()} labelling={labelling} setLabelling={setLabelling} onSeek={seek} reload={reload} />
      {gate && room?.gate && (
        <Gate sceneId={sceneId} gate={room.gate} canSkip={room.can.skip_gate} onDone={() => { setGate(false); go(); }} onCancel={() => setGate(false)} />
      )}
      {listing && <ListPanel sceneId={sceneId} onClose={() => setListing(false)} />}
      {styles && room && <StylePanel sceneId={sceneId} room={room} reload={reload} onClose={() => setStyles(false)} />}
      {help && (
        <div className="overlay in-side" onClick={() => setHelp(false)}>
          <div className="panel" onClick={(e) => e.stopPropagation()}>
            <h1>Keyboard</h1>
            <dl className="keys">
              <dt><kbd>Space</kbd></dt><dd>Play or pause</dd>
              <dt><kbd>←</kbd> <kbd>→</kbd></dt><dd>Back or forward 5 seconds</dd>
              <dt><kbd>J</kbd> <kbd>L</kbd></dt><dd>Previous or next key moment</dd>
              <dt><kbd>M</kbd></dt><dd>Star a key moment at this time, then label it if you like</dd>
              <dt><kbd>T</kbd></dt><dd>Style tags</dd>
              <dt><kbd>S</kbd></dt><dd>Take a screenshot (Chrome or Edge on a computer; the browser asks once to share this tab)</dd>
              <dt><kbd>A</kbd></dt><dd>Add to your most recent list; press again to undo</dd>
              <dt><kbd>Shift</kbd> <kbd>A</kbd></dt><dd>Choose another list or create one</dd>
              <dt><kbd>N</kbd></dt><dd>Next scene</dd>
              <dt><kbd>Esc</kbd></dt><dd>Back to browse, or to the list you are playing</dd>
              <dt><kbd>?</kbd></dt><dd>Show or hide this list</dd>
            </dl>
            <p className="dim">A screenshot is as sharp as the player on your screen, so make the window large before pressing S. Wait for the player's own controls to fade first.</p>
            <button type="button" onClick={() => setHelp(false)}>Close</button>
          </div>
        </div>
      )}
    </div>
  );
}
