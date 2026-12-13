// The edit of one scene, shot by shot: a still at every cut, how long each shot lasts, a timeline that zooms,
// and the stills playing in step with the scene. A test page: the breakdown is kept in this browser only.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api } from './api';
import { CANNOT, canCapture, stopSharing, watchElement } from './capture';
import { type Beat, type Breakdown, Clock, type Cut, CutFinder, FRAME_H, FRAME_W, FrameFinder, MOVE_H, MOVE_W, type Move, MoveFinder, type MoveSample, moveOf, DEFAULT_CHANGE, DEFAULT_THRESHOLD, WEAKEST_CHANGE, SIG_H, SIG_W, type Shot, WEAKEST, deleteBreakdown, grey, loadBreakdown, lengthBands, pagesOf, paceCurve, paceOf, saveBreakdown, shotsOf, trimStill } from './cuts';
import { type Player, createPlayer } from './player';
import { linkProps } from './router';

interface Scene { id: string; name: string; title_name: string; title_year: number | null; uploads: { platform: string; video_id: string; playable: number }[] }

/** What the tab sharing shows us is a moment behind what the player says. */
const LAG = 0.03;
const STRONGEST = 0.4;
const stamp = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
const secs = (s: number) => `${s.toFixed(1)} s`;

export function Cuts({ sceneId }: { sceneId: string }) {
  const [scene, setScene] = useState<Scene | null>(null);
  const [error, setError] = useState('');
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [saved, setSaved] = useState<Breakdown | null | undefined>(undefined);
  const [threshold, setThreshold] = useState(DEFAULT_THRESHOLD);
  const [running, setRunning] = useState<{ first: string; cuts: Cut[] } | null>(null);
  // Two separate choices: how the shots are laid out, and how big each picture is.
  const [comic, setComic] = useState(false);
  const [sized, setSized] = useState(true);
  const [arrows, setArrows] = useState(true);
  const [plain, setPlain] = useState(false);
  const [changeThreshold, setChangeThreshold] = useState(DEFAULT_CHANGE);

  const mount = useRef<HTMLDivElement>(null);
  const player = useRef<Player | null>(null);
  const videoId = useRef('');
  const clock = useRef(new Clock());
  const live = useRef({ playing: false, duration: 0, time: 0 });
  live.current.playing = playing; live.current.duration = duration;
  const onEnded = useRef<() => void>(() => {});
  const stop = useRef<(complete: boolean) => void>(() => {});

  // The breakdown saved for everyone wins. Failing that, one this browser made earlier.
  const [canSave, setCanSave] = useState(false);
  const [canWrite, setCanWrite] = useState(false);
  const [shared, setShared] = useState<'none' | 'waiting' | 'saved' | 'failed'>('none');
  useEffect(() => {
    let gone = false;
    setSaved(undefined); setShared('none');
    void (async () => {
      const server = await api<{ breakdown: Breakdown | null; can_save: boolean; can_write?: boolean }>(`/api/scenes/${sceneId}/cuts`).catch(() => null);
      const b = server?.breakdown ?? (await loadBreakdown(sceneId)) ?? null;
      if (gone) return;
      setCanSave(!!server?.can_save); setCanWrite(!!server?.can_write);
      setSaved(b);
      setShared(server?.breakdown ? 'saved' : b ? 'waiting' : 'none');
      if (b) { setThreshold(b.threshold); setChangeThreshold(b.changeThreshold ?? DEFAULT_CHANGE); }
    })();
    return () => { gone = true; };
  }, [sceneId]);
  // A moment after the last change, send it to the server for everyone.
  useEffect(() => {
    if (shared !== 'waiting' || !canSave || !saved) return;
    const timer = setTimeout(() => { api(`/api/scenes/${sceneId}/cuts`, saved, 'PUT').then(() => setShared('saved')).catch(() => setShared('failed')); }, 900);
    return () => clearTimeout(timer);
  }, [shared, canSave, saved, sceneId]);
  useEffect(() => () => { stop.current = () => {}; stopSharing(); }, []);

  // The plain words are written on the server from the saved stills. Words already there are kept unless asked.
  const [writing, setWriting] = useState<'idle' | 'busy' | { error: string } | { wrote: number }>('idle');
  const fresh = useRef(false);
  const write = useCallback(async (again = false) => {
    setWriting('busy');
    try {
      const r = await api<{ written: number; breakdown: Breakdown }>(`/api/scenes/${sceneId}/cuts/words`, { again }, 'POST');
      const text = new Map(r.breakdown.cuts.map((c) => [c.t, c.text]));
      // Laid over what is on the page now, so anything typed while it ran is not lost.
      setSaved((b) => {
        if (!b) return b;
        const next = { ...b, firstText: (!again && b.firstText) || r.breakdown.firstText, cuts: b.cuts.map((c) => ({ ...c, text: (!again && c.text) || text.get(c.t) || c.text })) };
        void saveBreakdown(next);
        return next;
      });
      setWriting({ wrote: r.written });
    } catch (e) { setWriting({ error: e instanceof Error ? e.message : 'The words could not be written.' }); }
  }, [sceneId]);
  // Straight after the cuts are found and saved, the words are written without being asked.
  useEffect(() => {
    if (shared === 'saved' && fresh.current && canWrite) { fresh.current = false; void write(); }
  }, [shared, canWrite, write]);

  useEffect(() => {
    let gone = false;
    setScene(null); setError(''); setDuration(0); setPlaying(false);
    api<{ scene: Scene }>(`/api/scenes/${sceneId}`)
      .then(async ({ scene: s }) => {
        if (gone) return;
        setScene(s);
        const upload = s.uploads.find((u) => u.playable) ?? s.uploads[0];
        if (!upload || !mount.current) return setError('This scene has no video that can be played.');
        videoId.current = upload.video_id;
        const p = await createPlayer(mount.current, upload.platform, upload.video_id, {
          onReady: (d) => { if (d) setDuration(d); },
          onPlaying: setPlaying,
          onTime: () => {},
          onEnded: () => onEnded.current(),
          onError: setError,
        });
        if (gone) p.destroy(); else player.current = p;
      })
      .catch((err) => { if (!gone) setError((err as Error).message); });
    return () => { gone = true; player.current?.destroy(); player.current = null; };
  }, [sceneId]);

  // Follow the player closely, so the playhead and the stills move with the picture.
  useEffect(() => {
    let frame = 0;
    const tick = () => {
      frame = requestAnimationFrame(tick);
      const p = player.current;
      if (!p) return;
      const now = performance.now();
      clock.current.hear(p.now(), now);
      const t = clock.current.read(now, live.current.playing);
      live.current.time = t;
      setTime((was) => (Math.abs(was - t) >= 0.03 ? t : was));
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);

  const seek = useCallback((s: number) => { player.current?.seek(Math.max(0, s)); }, []);
  const toggle = () => (live.current.playing ? player.current?.pause() : player.current?.play());

  const detect = async () => {
    const p = player.current;
    if (!p || !mount.current) return;
    setError('');
    let feed: Awaited<ReturnType<typeof watchElement>>;
    try { feed = await watchElement(mount.current, 'Finding the cuts', false); } catch (err) { return setError((err as Error).message); }
    const small = document.createElement('canvas');
    small.width = SIG_W; small.height = SIG_H;
    const g = small.getContext('2d', { willReadFrequently: true })!;
    const big = document.createElement('canvas');
    const still = () => {
      const a = feed.area();
      // Taken a little large: at the end each still is trimmed to the film's picture and saved smaller.
      big.width = 640; big.height = Math.round((640 * a.h) / a.w);
      big.getContext('2d')!.drawImage(feed.video, a.x, a.y, a.w, a.h, 0, 0, big.width, big.height);
      return big.toDataURL('image/jpeg', 0.88);
    };
    const finder = new CutFinder();
    const bars = new FrameFinder();
    const wide = document.createElement('canvas');
    wide.width = FRAME_W; wide.height = FRAME_H;
    const wg = wide.getContext('2d', { willReadFrequently: true })!;
    let barsAt = 0;
    const moves = new MoveFinder();
    const mid = document.createElement('canvas');
    mid.width = MOVE_W; mid.height = MOVE_H;
    const mg = mid.getContext('2d', { willReadFrequently: true })!;
    let movesAt = -1;
    const cuts: Cut[] = [];
    let first = '', done = false, seen = 0, since = 0;
    // The shared picture is not on the page, so we look at it once per screen refresh; repeats of the same picture are skipped.
    const again = () => requestAnimationFrame(look);
    const look = () => {
      if (done) return;
      const t = live.current.time - LAG;
      if (live.current.playing && t >= 0) {
        const a = feed.area();
        // Only the middle band is compared: the player draws its own title and controls over the top and bottom.
        g.drawImage(feed.video, a.x, a.y + a.h * 0.15, a.w, a.h * 0.7, 0, 0, SIG_W, SIG_H);
        const found = finder.push(grey(g.getImageData(0, 0, SIG_W, SIG_H).data), t);
        seen = finder.seen;
        // How the camera moves is read from the middle of the picture, clear of black bars and the player's own controls.
        if (t - movesAt >= 0.1 || t < movesAt) {
          movesAt = t;
          mg.drawImage(feed.video, a.x + a.w * 0.1, a.y + a.h * 0.2, a.w * 0.8, a.h * 0.6, 0, 0, MOVE_W, MOVE_H);
          moves.push(grey(mg.getImageData(0, 0, MOVE_W, MOVE_H).data), t);
        }
        // A few times a second, note which parts of the player are black. The first seconds are skipped: the player shows its title then.
        if (t > 4 && performance.now() - barsAt > 180) {
          barsAt = performance.now();
          wg.drawImage(feed.video, a.x, a.y, a.w, a.h, 0, 0, FRAME_W, FRAME_H);
          bars.add(wg.getImageData(0, 0, FRAME_W, FRAME_H).data);
        }
        since ||= performance.now();
        if (seen < 3 && performance.now() - since > 5000) {
          stopSharing(); done = true; setRunning(null); p.pause();
          return setError('The app could not see the picture moving. Keep this tab in front, choose “This tab” when the browser asks, and try again.');
        }
        let changed = false;
        if (!first && t > 0.3) { first = still(); changed = true; }
        if (found && found.t > 0.2) { cuts.push({ ...found, thumb: still() }); changed = true; }
        if (changed) setRunning({ first, cuts: [...cuts] });
      }
      again();
    };
    stop.current = (complete) => {
      if (done) return;
      done = true;
      const duration = complete && live.current.duration ? live.current.duration : live.current.time;
      stopSharing();
      p.pause(); p.seek(0);
      void (async () => {
        // Trim the black bars off every still, so only the film's own picture is kept.
        const frame = bars.frame();
        const trim = (x: string) => trimStill(x, frame).catch(() => x);
        const trimmed = await Promise.all(cuts.map(async (c) => ({ ...c, thumb: await trim(c.thumb) })));
        const b: Breakdown = { sceneId, videoId: videoId.current, duration, first: await trim(first || cuts[0]?.thumb || ''), cuts: trimmed, motion: moves.samples.flat(), threshold, changeThreshold, frame, complete, madeAt: Date.now() };
        setRunning(null); setSaved(b); setShared('waiting'); fresh.current = true;
        void saveBreakdown(b);
      })();
    };
    onEnded.current = () => stop.current(true);
    setRunning({ first: '', cuts: [] });
    // Start from the top, once the player has had a moment to get there.
    p.pause(); p.seek(0);
    await new Promise((r) => setTimeout(r, 900));
    p.play();
    again();
  };

  const data: Pick<Breakdown, 'duration' | 'first' | 'cuts' | 'firstText'> | null = running ? { duration: Math.max(time, 0.1), first: running.first, cuts: running.cuts } : saved ?? null;
  const shots = useMemo(() => (data ? shotsOf(data, threshold, changeThreshold) : []), [data?.cuts, data?.first, data?.firstText, data?.duration, threshold, changeThreshold]);
  const pace = paceOf(shots);
  const current = [...shots].reverse().find((s) => s.start <= time + 0.02) ?? shots[0];
  const beat = current && ([...current.beats].reverse().find((x) => x.start <= time + 0.02) ?? current.beats[0]);
  const changes = shots.reduce((n, x) => n + x.beats.length - 1, 0);

  const keep = (b: Breakdown) => { setSaved(b); setShared('waiting'); void saveBreakdown(b); };
  const setSensitivity = (v: number) => { setThreshold(v); if (saved) keep({ ...saved, threshold: v }); };
  const setChanges = (v: number) => { setChangeThreshold(v); if (saved) keep({ ...saved, changeThreshold: v }); };
  /** Corrections by hand: a cut that is really the same shot, a change that is really a cut, or a still that is not wanted. */
  const mark = (cut: Cut, as: 'cut' | 'change' | 'gone') => {
    if (!saved) return;
    keep({ ...saved, cuts: saved.cuts.flatMap((c) => (c !== cut ? [c] : as === 'gone' ? [] : [{ ...c, kind: as, pinned: true }])) });
  };
  const clear = () => {
    if (canSave && shared !== 'none' && !confirm('Remove this breakdown for everyone?')) return;
    if (canSave) void api(`/api/scenes/${sceneId}/cuts`, {}, 'DELETE').catch(() => {});
    void deleteBreakdown(sceneId); setShared('none'); setSaved(null); setThreshold(DEFAULT_THRESHOLD); setChangeThreshold(DEFAULT_CHANGE); };
  /** A few plain words for one still. */
  const describe = (x: Beat, text: string) => {
    if (!saved || text === x.text) return;
    keep(x.cut ? { ...saved, cuts: saved.cuts.map((c) => (c === x.cut ? { ...c, text } : c)) } : { ...saved, firstText: text });
  };
  const fixable = canSave || shared !== 'saved';
  // The film's own shape, for showing whole frames: the player is 16:9 and the stills were trimmed to the picture inside it.
  const shape = saved?.frame ? ((saved.frame.w / saved.frame.h) * 16) / 9 : 16 / 9;
  // The camera move of each shot, from the looks taken while the cuts were found.
  const samples = useMemo(() => { const m = (running ? null : saved?.motion) ?? [], out: MoveSample[] = []; for (let i = 0; i + 3 < m.length; i += 4) out.push([m[i], m[i + 1], m[i + 2], m[i + 3]]); return out; }, [running, saved?.motion]);
  const moveBy = useMemo(() => new Map(shots.map((s) => [s.n, samples.length ? moveOf(samples, s.start, s.end) : null])), [shots, samples]);
  const pages = useMemo(() => (comic ? pagesOf(shots) : []), [shots, comic]);
  const beats = shots.flatMap((s) => s.beats.map((x, i) => ({ x, s, i })));
  const story = beats.map((b) => b.x.text.trim().replace(/[.\s]+$/, '')).filter(Boolean).map((t) => t[0].toUpperCase() + t.slice(1)).join('. ');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = (e.target as HTMLElement).tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === ' ') { e.preventDefault(); toggle(); }
      else if (e.key === 'ArrowLeft' && current) { e.preventDefault(); seek((shots[current.n - (time - current.start > 0.6 ? 1 : 2)] ?? shots[0]).start); }
      else if (e.key === 'ArrowRight' && current && shots[current.n]) { e.preventDefault(); seek(shots[current.n].start); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  return (
    <>
      <section>
        <h2>Cuts · test</h2>
        <h1>{scene?.name ?? ' '}</h1>
        {scene && <p className="dim">{scene.title_name}{scene.title_year ? ` (${scene.title_year})` : ''} · <a {...linkProps(`/scene/${sceneId}`)}>Open in the screening room</a></p>}
      </section>

      <div className="cuts-stage">
        <div className="cuts-frame" ref={mount} />
        <div className="cuts-frame cuts-still">
          {beat?.thumb ? <img src={beat.thumb} alt={`Shot ${current.n}`} /> : <p className="dim">The still for each shot shows here, in step with the scene.</p>}
          {current && shots.length > 0 && (
            <>
              <span className="cuts-tag mono">Shot {current.n} of {shots.length} · {secs(current.length)}</span>
              <i className="cuts-progress" style={{ width: `${Math.max(0, Math.min(100, ((time - current.start) / (current.length || 1)) * 100))}%` }} />
            </>
          )}
        </div>
      </div>
      {error && <p className="error" role="alert">{error}</p>}

      <div className="row">
        <button type="button" onClick={toggle} disabled={!!running}>{playing ? 'Pause' : 'Play'}</button>
        <span className="mono">{stamp(time)} / {stamp(duration)}</span>
        {running ? (
          <>
            <span role="status">Watching the scene: {shots.length} shots so far. Keep this tab in front and the mouse off the picture.</span>
            <button type="button" onClick={() => stop.current(false)}>Stop here</button>
          </>
        ) : saved && fixable ? (
          <>
            <label className="cuts-knob">Cuts
              <input type="range" min={WEAKEST} max={STRONGEST} step={0.01} value={WEAKEST + STRONGEST - threshold} onChange={(e) => setSensitivity(WEAKEST + STRONGEST - Number(e.target.value))} />
            </label>
            <label className="cuts-knob" title="Stills for big changes inside one shot. All the way left turns them off.">Changes within a shot
              <input type="range" min={WEAKEST_CHANGE} max={STRONGEST + 0.01} step={0.01} value={WEAKEST_CHANGE + STRONGEST + 0.01 - changeThreshold} onChange={(e) => setChanges(WEAKEST_CHANGE + STRONGEST + 0.01 - Number(e.target.value))} />
            </label>
            <button type="button" onClick={() => void detect()}>Find the cuts again</button>
            <button type="button" onClick={clear}>Clear</button>
          </>
        ) : saved ? null : saved === null && (
          <button type="button" className="primary" onClick={() => void detect()} disabled={!duration && !player.current}>Find the cuts</button>
        )}
      </div>

      {saved === null && !running && (
        <p className="dim">
          {canCapture()
            ? 'Press “Find the cuts” and choose “This tab” when the browser asks. The scene then plays through once from the start while the app watches for every cut. Nothing is downloaded, and the result is kept in this browser.'
            : CANNOT.replace('Screenshots can be taken', 'Cuts can be found')}
        </p>
      )}
      {saved && !running && (
        <p className="dim" role="status">
          {shared === 'saved' ? (canSave ? 'Saved for everyone. Your changes here are saved as you make them.' : 'This breakdown is saved for everyone.')
            : shared === 'failed' ? 'This could not be saved for everyone. It is kept in this browser; change anything to try again.'
            : canSave ? 'Saving for everyone…'
            : 'This breakdown is kept in this browser only. A super user, team member or admin can save one for everyone.'}
        </p>
      )}
      {saved && !saved.complete && !running && <p className="dim">This run was stopped at {stamp(saved.duration)}, so the breakdown covers the scene up to there.</p>}

      {pace && data && shots.length > 0 && (
        <>
          <dl className="cuts-pace">
            <div><dt>Shots</dt><dd>{pace.shots}</dd></div>
            <div><dt>Average shot</dt><dd>{secs(pace.average)}</dd></div>
            <div><dt>Middle shot</dt><dd>{secs(pace.median)}</dd></div>
            <div><dt>Shortest</dt><dd>{secs(pace.shortest)}</dd></div>
            <div><dt>Longest</dt><dd>{secs(pace.longest)}</dd></div>
            <div><dt>Cuts a minute</dt><dd>{pace.perMinute.toFixed(1)}</dd></div>
            <div><dt>Changes within shots</dt><dd>{changes}</dd></div>
          </dl>
          <section>
            <div className="row cuts-zoom">
              <h2>Shot by shot</h2>
              <span className="cuts-switch" role="group" aria-label="How the shots are laid out">
                <button type="button" className={comic ? 'on' : ''} aria-pressed={comic} onClick={() => setComic(true)}>Comic view</button>
                <button type="button" className={comic ? '' : 'on'} aria-pressed={!comic} onClick={() => setComic(false)}>Linear view</button>
              </span>
{!comic && (
              <span className="cuts-switch" role="group" aria-label="How big each picture is">
                <button type="button" className={sized ? 'on' : ''} aria-pressed={sized} onClick={() => setSized(true)}>Sized by length</button>
                <button type="button" className={sized ? '' : 'on'} aria-pressed={!sized} onClick={() => setSized(false)}>Whole frames</button>
              </span>
              )}
              {comic && samples.length > 0 && <label className="cuts-check"><input type="checkbox" checked={arrows} onChange={(e) => setArrows(e.target.checked)} /> Camera arrows</label>}
              <span className="dim">{comic ? 'One panel a shot, and a second or third only where a long shot changes.' : 'Each box is one shot. Panels joined inside a box are the same shot after a big change in the picture.'}</span>
            </div>
            {comic && (
              <div className="cpages" style={{ '--shape': shape } as React.CSSProperties}>
                {pages.map((page) => (
                  <div key={page.n} className="cpage">
                    {page.rows.map((row, r) => (
                      <div key={r} className="cpage-row">
                        {row.map(({ shot: s, beat: x, opening }) => (
                          <button key={x.start} type="button" className={`panel ${x === beat ? 'on' : ''}`}
                            onClick={() => seek(x.start)} aria-label={`Go to ${stamp(x.start)} in shot ${s.n}`} title={[`Shot ${s.n}`, secs(s.length), stamp(x.start), moveBy.get(s.n)?.label].filter(Boolean).join(' · ')}>
                            {x.thumb && <img src={x.thumb} alt="" loading="lazy" />}
                            {opening && <span className="panel-len mono">{secs(s.length)}</span>}
                            {opening && arrows && moveBy.get(s.n)?.sign && <span className="panel-move" aria-label={moveBy.get(s.n)!.label}>{moveBy.get(s.n)!.sign}</span>}
                            {x.text && <span className="panel-words">{x.text}</span>}
                          </button>
                        ))}
                      </div>
                    ))}
                    <span className="cpage-n mono">{page.n}</span>
                  </div>
                ))}
              </div>
            )}
            <div hidden={comic} className={`comic ${sized ? 'sized' : 'full'}`} style={{ '--shape': shape } as React.CSSProperties}>
              {shots.map((s) => (
                <div key={s.start} className={`comic-shot ${s.n === current?.n ? 'on' : ''}`} style={sized ? { flexGrow: Math.max(0.4, Math.min(8, s.length)), flexBasis: Math.max(110 + Math.min(8, s.length) * 55, s.beats.length * 130) } : undefined}>
                  {s.beats.map((x: Beat, i) => (
                    <figure key={x.start} className={x === beat ? 'on' : ''} style={sized ? { flexGrow: Math.max(0.3, x.end - x.start) } : undefined}>
                      <button type="button" onClick={() => seek(x.start)} aria-label={i ? `Go to ${stamp(x.start)} in shot ${s.n}` : `Go to shot ${s.n}`}>{x.thumb && <img src={x.thumb} alt="" loading="lazy" />}</button>
                      {i === 0 ? <figcaption className="mono"><strong>{secs(s.length)}</strong></figcaption> : <figcaption className="mono same" title="Same shot, a big change in the picture">+{secs(x.start - s.start)}</figcaption>}
                      <span className="comic-n mono">{i === 0 ? `${s.n} · ` : ''}{stamp(x.start)}</span>
                      {x.cut && !running && fixable && (
                        <span className="comic-fix">
                          {i === 0
                            ? <button type="button" className="chip" title="Not a cut: this is the same shot as the one before" onClick={() => mark(x.cut!, 'change')}>Same shot</button>
                            : <button type="button" className="chip" title="This is a cut: start a new shot here" onClick={() => mark(x.cut!, 'cut')}>Cut</button>}
                          <button type="button" className="chip" title="Remove this still" onClick={() => mark(x.cut!, 'gone')}>Remove</button>
                        </span>
                      )}
                    </figure>
                  ))}
                </div>
              ))}
            </div>
          </section>
          <Timeline moves={moveBy} shots={shots} duration={data.duration} time={time} current={current?.n ?? 0} follow={playing} onSeek={seek} plain={plain} setPlain={setPlain} />
          <PaceGraph shots={shots} duration={data.duration} time={time} onSeek={seek} />
          <Lengths shots={shots} />
          {!running && (
            <section>
              <h2>In plain words</h2>
              {story ? <p className="cuts-story">{story}.</p> : writing === 'busy' && <p className="dim">Writing the words…</p>}
              {canWrite && shared === 'saved' && (
                <p className="cuts-write">
                  <button type="button" disabled={writing === 'busy'} onClick={() => void write()}>{writing === 'busy' ? 'Writing the words…' : 'Write the missing words'}</button>
                  {story && <button type="button" disabled={writing === 'busy'} onClick={() => { if (confirm('Write every line again? This replaces the words that are there now, for everyone.')) void write(true); }}>Write them all again</button>}
                  {typeof writing === 'object' && <span className={'error' in writing ? 'error' : 'dim'} role="status">{'error' in writing ? writing.error : writing.wrote ? `Wrote ${writing.wrote} ${writing.wrote === 1 ? 'line' : 'lines'}. ` : 'Every still already has words.'}</span>}
                </p>
              )}
              <ol className="cuts-words">
                {beats.map(({ x, s, i }) => (
                  <li key={x.start} className={x === beat ? 'on' : ''}>
                    <button type="button" className="thumb" onClick={() => seek(x.start)} aria-label={`Go to ${stamp(x.start)}`}>{x.thumb && <img src={x.thumb} alt="" loading="lazy" />}</button>
                    <span className="mono dim">{i === 0 ? `${s.n}` : '·'} {stamp(x.start)}</span>
                    {fixable
                      ? <input key={x.text} defaultValue={x.text} maxLength={80} aria-label={`What happens at ${stamp(x.start)}`} onBlur={(e) => describe(x, e.target.value.trim())} onKeyDown={(e) => { if (e.key === 'Enter') { const all = [...e.currentTarget.closest('ol')!.querySelectorAll('input')]; (all[all.indexOf(e.currentTarget) + 1] ?? e.currentTarget).focus(); if (!all[all.indexOf(e.currentTarget) + 1]) e.currentTarget.blur(); } }} />
                      : <span>{x.text || <span className="dim">—</span>}</span>}
                  </li>
                ))}
              </ol>
            </section>
          )}
        </>
      )}
    </>
  );
}

const STEPS = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];
const WIDEST = 240;

const Blocks = memo(function Blocks({ shots, scale, current, plain, onSeek }: { shots: Shot[]; scale: number; current: number; plain: boolean; onSeek(s: number): void }) {
  return (
    <>
      {shots.map((s) => {
        const w = s.length * scale;
        return (
          <button key={s.start} type="button" className={`cuts-block ${s.n % 2 ? '' : 'even'} ${s.n === current ? 'on' : ''}`} title={`Shot ${s.n} · ${secs(s.length)} · starts ${stamp(s.start)}`}
            style={{ left: s.start * scale, width: Math.max(1, w - 1), backgroundImage: !plain && w >= 28 && s.thumb ? `url(${s.thumb})` : undefined }} onClick={() => onSeek(s.start)}>
            {w >= (plain ? 26 : 44) && <span className="mono">{s.length.toFixed(1)}</span>}
          </button>
        );
      })}
    </>
  );
});

function Timeline({ moves, shots, duration, time, current, follow, onSeek, plain, setPlain }: { moves: Map<number, Move | null>; shots: Shot[]; duration: number; time: number; current: number; follow: boolean; onSeek(s: number): void; plain: boolean; setPlain(v: boolean): void }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  // 0 is "fit the whole scene"; 1 is as far in as it goes.
  const [zoom, setZoom] = useState(0);
  const anchor = useRef<{ t: number; x: number } | null>(null);
  useEffect(() => {
    const el = wrap.current!;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el); setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  const fit = width && duration ? width / duration : 1;
  const most = Math.max(WIDEST, fit * 4);
  const scale = fit * (most / fit) ** zoom;
  const scaleRef = useRef(scale);
  scaleRef.current = scale;

  // Zooming keeps the moment under the pointer (or the playhead) where it was.
  const zoomTo = (z: number, x?: number) => {
    const el = wrap.current!;
    const at = x ?? Math.max(0, Math.min(el.clientWidth, time * scale - el.scrollLeft));
    anchor.current = { t: (el.scrollLeft + at) / scale, x: at };
    setZoom(Math.max(0, Math.min(1, z)));
  };
  useLayoutEffect(() => {
    if (anchor.current && wrap.current) wrap.current.scrollLeft = anchor.current.t * scale - anchor.current.x;
    anchor.current = null;
  }, [scale]);
  const zoomRef = useRef(zoomTo);
  zoomRef.current = zoomTo;
  const zoomNow = useRef(zoom);
  zoomNow.current = zoom;
  useEffect(() => {
    const el = wrap.current!;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      zoomRef.current(zoomNow.current - e.deltaY * 0.004, e.clientX - el.getBoundingClientRect().left);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // While playing, keep the playhead in view.
  useEffect(() => {
    const el = wrap.current;
    if (!el || !follow) return;
    const x = time * scale;
    if (x < el.scrollLeft || x > el.scrollLeft + el.clientWidth - 24) el.scrollLeft = x - el.clientWidth * 0.15;
  }, [time, scale, follow]);

  const step = STEPS.find((s) => s * scale >= 64) ?? 600;
  const marks: number[] = [];
  for (let t = 0; t <= duration; t += step) marks.push(t);
  const onRuler = (e: React.MouseEvent<HTMLDivElement>) => onSeek((e.clientX - e.currentTarget.getBoundingClientRect().left) / scale);

  return (
    <section className="cuts-timeline">
      <div className="row cuts-zoom">
        <h2>Timeline</h2>
        <button type="button" onClick={() => zoomTo(zoom - 0.15)} aria-label="Zoom out">−</button>
        <input type="range" min={0} max={1} step={0.01} value={zoom} onChange={(e) => zoomTo(Number(e.target.value))} aria-label="Zoom" />
        <button type="button" onClick={() => zoomTo(zoom + 0.15)} aria-label="Zoom in">+</button>
        <button type="button" onClick={() => zoomTo(0)}>Whole scene</button>
        <span className="cuts-switch" role="group" aria-label="What the timeline shows">
          <button type="button" className={plain ? '' : 'on'} aria-pressed={!plain} onClick={() => setPlain(false)}>Pictures</button>
          <button type="button" className={plain ? 'on' : ''} aria-pressed={plain} onClick={() => setPlain(true)}>Lengths only</button>
        </span>
        <span className="dim">The same edit drawn to scale. Ctrl + scroll also zooms.</span>
      </div>
      <div className="cuts-scroll" ref={wrap}>
        <div className={`cuts-line ${plain ? 'plain' : ''}`} style={{ width: Math.max(width, duration * scale) }}>
          <div className="cuts-ruler" onClick={onRuler}>
            {marks.map((t) => <span key={t} className="mono" style={{ left: t * scale }}>{step < 1 ? stamp(t) : `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`}</span>)}
          </div>
          <div className="cuts-blocks">
            <Blocks shots={shots} scale={scale} current={current} plain={plain} onSeek={onSeek} />
            {/* Lengths only: just the blocks, on two rows like an editor's V1 and V2, each shot on the other row from the last. */}
            {plain
              ? <div className="cuts-rows" aria-hidden="true"><span>V2</span><span>V1</span></div>
              : shots.flatMap((s) => s.beats.slice(1).map((x) => <i key={x.start} className="cuts-beat" title={`Same shot, big change at ${stamp(x.start)}`} style={{ left: x.start * scale }} />))}
          </div>
          {/* The camera row: what the camera does through each shot, where it was measured. */}
          {[...moves.values()].some(Boolean) && (
            <div className="cuts-cam">
              {shots.map((s) => {
                const m = moves.get(s.n), w = s.length * scale;
                return m && !m.still && m.label ? <span key={s.start} className={`cuts-move ${m.pan || m.tilt || m.push ? 'going' : ''}`} title={`Shot ${s.n}: ${m.label}`} style={{ left: s.start * scale, width: Math.max(1, w - 1) }}>{w >= 16 && <b>{m.sign}</b>}{w >= 110 && ` ${m.label}`}</span> : null;
              })}
            </div>
          )}
          <i className="cuts-head" style={{ left: time * scale }} />
        </div>
      </div>
    </section>
  );
}

const clockOf = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

/** How fast the cutting is through the scene: up is faster. One line, one scale. */
function PaceGraph({ shots, duration, time, onSeek }: { shots: Shot[]; duration: number; time: number; onSeek(s: number): void }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    const el = wrap.current!;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el); setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  const curve = useMemo(() => paceCurve(shots, duration), [shots, duration]);
  const H = 150, LEFT = 34, BOTTOM = 20, TOP = 8;
  const w = Math.max(10, width - LEFT), h = H - BOTTOM - TOP;
  const peak = Math.max(10, ...curve.map((p) => p.perMinute));
  const stepY = [5, 10, 20, 30, 60, 120, 240].find((s) => peak / s <= 3) ?? 480;
  const top = Math.ceil(peak / stepY) * stepY;
  const X = (t: number) => LEFT + (duration ? (t / duration) * w : 0), Y = (v: number) => TOP + h - (v / top) * h;
  const line = curve.map((p, i) => `${i ? 'L' : 'M'}${X(p.t).toFixed(1)},${Y(p.perMinute).toFixed(1)}`).join('');
  const stepX = STEPS.find((s) => (s / duration) * w >= 64) ?? 600;
  const at = hover == null ? null : curve.reduce((a, b) => (Math.abs(b.t - hover) < Math.abs(a.t - hover) ? b : a));
  const timeAt = (e: React.MouseEvent) => Math.max(0, Math.min(duration, ((e.clientX - wrap.current!.getBoundingClientRect().left - LEFT) / w) * duration));
  if (!curve.length) return null;
  return (
    <section className="cuts-timeline">
      <h2>Pace</h2>
      <p className="dim">How fast the cutting is, in cuts a minute. Peaks are bursts of quick cuts; valleys are long shots. Click to play from there.</p>
      <div className="cuts-graph" ref={wrap} onMouseMove={(e) => setHover(timeAt(e))} onMouseLeave={() => setHover(null)} onClick={(e) => onSeek(timeAt(e))}>
        {width > 0 && (
          <svg width={width} height={H} role="img" aria-label={`Cutting pace through the scene, peaking at ${Math.round(peak)} cuts a minute`}>
            {Array.from({ length: Math.round(top / stepY) + 1 }, (_, i) => i * stepY).map((v) => (
              <g key={v}><line x1={LEFT} x2={width} y1={Y(v)} y2={Y(v)} className="grid" /><text x={LEFT - 6} y={Y(v) + 4} textAnchor="end">{v}</text></g>
            ))}
            {Array.from({ length: Math.floor(duration / stepX) + 1 }, (_, i) => i * stepX).map((t) => <text key={t} x={X(t)} y={H - 5}>{clockOf(t)}</text>)}
            <path d={`${line}L${X(duration)},${Y(0)}L${X(0)},${Y(0)}Z`} className="area" />
            <path d={line} className="line" />
            <line x1={X(time)} x2={X(time)} y1={TOP} y2={TOP + h} className="head" />
            {at && <><line x1={X(at.t)} x2={X(at.t)} y1={TOP} y2={TOP + h} className="cross" /><circle cx={X(at.t)} cy={Y(at.perMinute)} r={4} className="dot" /></>}
          </svg>
        )}
        {at && (
          <div className="cuts-tip" style={{ left: Math.min(Math.max(X(at.t) + 10, 0), Math.max(0, width - 190)) }}>
            <strong className="mono">{clockOf(at.t)}</strong>
            <span>{at.perMinute.toFixed(0)} cuts a minute</span>
            <span className="dim">{at.perMinute > 0.5 ? `about ${secs(60 / at.perMinute)} a shot` : 'no cuts nearby'}</span>
          </div>
        )}
      </div>
    </section>
  );
}

/** How many shots there are of each length. */
function Lengths({ shots }: { shots: Shot[] }) {
  const bands = lengthBands(shots);
  const most = Math.max(1, ...bands.map((b) => b.count));
  return (
    <section>
      <h2>Shot lengths</h2>
      <div className="cuts-bands" role="table" aria-label="Number of shots of each length">
        {bands.map((b) => (
          <div key={b.label} role="row" title={`${b.count} ${b.count === 1 ? 'shot' : 'shots'} of ${b.label.toLowerCase()}, ${secs(b.seconds)} in all`}>
            <span role="cell">{b.label}</span>
            <span role="cell" className="bar"><i style={{ width: `${(b.count / most) * 100}%` }} /></span>
            <span role="cell" className="mono">{b.count} <span className="dim">· {shots.length ? Math.round((b.count / shots.length) * 100) : 0}%</span></span>
          </div>
        ))}
      </div>
    </section>
  );
}
