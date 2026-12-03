// The parts of the screening room that people add to: the sidebar, the three-tap rating and the style tag panel.
import { useEffect, useRef, useState } from 'react';
import { type Tag, api } from './api';
import { linkProps } from './router';

export interface Moment { id: string; time_seconds: number; label: string | null; state: string; mine: number }
export interface Shot { id: string; time_seconds: number; note: string | null }
export interface Comment { id: string; body: string; time_seconds: number | null; kind: string; hidden: number; mine: number; author: string }
export interface GateInfo { scale: 'realism' | 'clarity' | 'overall'; check: { id: string; name: string } | null }
export interface RoomData {
  style_tags: { id: string; name: string; grp: string; state: string; mine: number }[];
  moments: Moment[]; comments: Comment[];
  violence: number | null; my_ratings: Record<string, number>; gate: GateInfo | null;
  can: { sign_in: boolean; hide: boolean; team_notes: boolean; new_tags: boolean; skip_gate: boolean };
  state: string | null;
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const send = (path: string, method: string, body?: unknown) => api(path, body ?? {}, method);
const WHO: Record<string, string> = { private: 'Only you', queued: 'Waiting for approval' };

export function Sidebar({ sceneId, room, time, shots, reloadShots, onDownload, labelling, setLabelling, onSeek, reload }: {
  sceneId: string; room: RoomData | null; time: number; labelling: string | null;
  shots: Shot[]; reloadShots(): Promise<unknown>; onDownload(s: Shot): Promise<unknown>;
  setLabelling(id: string | null): void; onSeek(s: number): void; reload(): Promise<unknown>;
}) {
  const [draft, setDraft] = useState('');
  const [timed, setTimed] = useState(true);
  const [note, setNote] = useState(false);
  const [error, setError] = useState('');
  const act = (p: Promise<unknown>) => p.then(reload).catch((e) => setError((e as Error).message));

  if (!room) return <aside className="room-side"><h2>Key moments and comments</h2></aside>;
  type Row = { at: number | null; moment?: Moment; comment?: Comment; shot?: Shot };
  const rows: Row[] = [
    ...room.moments.map((m) => ({ at: m.time_seconds, moment: m })),
    ...room.comments.map((c) => ({ at: c.time_seconds, comment: c })),
    ...shots.map((s) => ({ at: s.time_seconds, shot: s })),
  ].sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity));
  // The row for "now" is the latest one at or before the current time.
  const current = [...rows].reverse().find((r) => r.at != null && r.at <= time);

  const post = (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    void act(api(`/api/scenes/${sceneId}/comments`, { body: draft, time_seconds: timed ? time : null, kind: note ? 'team_note' : 'public' }).then(() => setDraft('')));
  };

  return (
    <aside className="room-side">
      <h2>Key moments, comments and screenshots</h2>
      {rows.length === 0 && <p className="dim">None yet. Press <kbd>M</kbd> to star a moment as it plays.</p>}
      <ol className="rows">
        {rows.map((r) => r.moment ? (
          <li key={r.moment.id} className={`rowitem ${r === current ? 'now' : ''}`}>
            <button type="button" className="time" onClick={() => onSeek(r.moment!.time_seconds)}>★ {clock(r.moment.time_seconds)}</button>
            <div className="rowbody">
              {labelling === r.moment.id ? (
                <LabelBox initial={r.moment.label ?? ''} onDone={(label) => { setLabelling(null); if (label !== null) void act(send(`/api/moments/${r.moment!.id}`, 'PUT', { label })); }} />
              ) : (
                <span>{r.moment.label ?? <span className="dim">Starred moment</span>}</span>
              )}
              <span className="meta">
                {WHO[r.moment.state] && <span>{WHO[r.moment.state]}</span>}
                {(r.moment.mine || room.can.team_notes) && labelling !== r.moment.id && (
                  <>
                    <button type="button" className="link" onClick={() => setLabelling(r.moment!.id)}>{r.moment.label ? 'Edit' : 'Label'}</button>
                    <button type="button" className="link" onClick={() => void act(send(`/api/moments/${r.moment!.id}`, 'DELETE'))}>Remove</button>
                  </>
                )}
              </span>
            </div>
          </li>
        ) : r.shot ? (
          <li key={r.shot.id} className={`rowitem ${r === current ? 'now' : ''}`}>
            <button type="button" className="time" onClick={() => onSeek(r.shot!.time_seconds)}>{clock(r.shot.time_seconds)}</button>
            <div className="rowbody">
              <button type="button" className="shot" onClick={() => onSeek(r.shot!.time_seconds)} aria-label={`Jump to your screenshot at ${clock(r.shot.time_seconds)}`}>
                <img alt="" loading="lazy" src={`/api/screenshots/${r.shot.id}/image`} />
              </button>
              {r.shot.note && <span>{r.shot.note}</span>}
              <span className="meta">
                <span>Your screenshot</span>
                <button type="button" className="link" onClick={() => void onDownload(r.shot!).catch((e) => setError((e as Error).message))}>Download</button>
                <button type="button" className="link" onClick={() => void send(`/api/screenshots/${r.shot!.id}`, 'DELETE').then(reloadShots).catch((e) => setError((e as Error).message))}>Delete</button>
              </span>
            </div>
          </li>
        ) : (
          <li key={r.comment!.id} className={`rowitem ${r === current ? 'now' : ''} ${r.comment!.hidden ? 'hidden-row' : ''}`}>
            {r.comment!.time_seconds != null
              ? <button type="button" className="time" onClick={() => onSeek(r.comment!.time_seconds!)}>{clock(r.comment!.time_seconds)}</button>
              : <span className="time dim">—</span>}
            <div className="rowbody">
              <span>{r.comment!.body}</span>
              <span className="meta">
                <span>{r.comment!.author}</span>
                {r.comment!.kind === 'team_note' && <span className="note-mark">Team note</span>}
                {!!r.comment!.hidden && <span>Hidden</span>}
                {!room.can.sign_in && !r.comment!.mine && r.comment!.kind === 'public' && (
                  <button type="button" className="link" onClick={() => void act(send(`/api/comments/${r.comment!.id}/report`, 'POST')).then(() => setError('Reported. Thank you.'))}>Report</button>
                )}
                {room.can.hide && r.comment!.kind === 'public' && (
                  <button type="button" className="link" onClick={() => void act(send(`/api/comments/${r.comment!.id}/hide`, 'POST', { hidden: !r.comment!.hidden }))}>{r.comment!.hidden ? 'Show' : 'Hide'}</button>
                )}
                {(r.comment!.mine || room.can.team_notes) && (
                  <button type="button" className="link" onClick={() => void act(send(`/api/comments/${r.comment!.id}`, 'DELETE'))}>Delete</button>
                )}
              </span>
            </div>
          </li>
        ))}
      </ol>
      {room.can.sign_in ? (
        <p className="dim"><a {...linkProps('/signin')}>Sign in</a> to star moments, tag and comment.</p>
      ) : (
        <form className="comment-form" onSubmit={post}>
          <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={2} maxLength={1000} placeholder={note ? 'Note for the team' : 'Comment on the style'} aria-label="Comment" />
          <label className="check"><input type="checkbox" checked={timed} onChange={(e) => setTimed(e.target.checked)} /><span>At {clock(time)}</span></label>
          {room.can.team_notes && <label className="check"><input type="checkbox" checked={note} onChange={(e) => setNote(e.target.checked)} /><span>Team note (team only)</span></label>}
          <button type="submit" disabled={!draft.trim()}>Post</button>
        </form>
      )}
      {error && <p className="dim" role="status">{error}</p>}
      {!room.can.sign_in && <Correction sceneId={sceneId} />}
    </aside>
  );
}

/** "Suggest a correction": sends a note to the review queue. Filmmakers use it to send their film's budget. */
function Correction({ sceneId }: { sceneId: string }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [status, setStatus] = useState('');
  if (!open) return <p className="small">{status ? <span className="dim">{status}</span> : <button type="button" className="link" onClick={() => setOpen(true)}>Suggest a correction</button>}</p>;
  return (
    <form className="comment-form" onSubmit={(e) => {
      e.preventDefault();
      api(`/api/scenes/${sceneId}/corrections`, { message: text }).then(() => { setOpen(false); setText(''); setStatus('Sent to the team. Thank you.'); }).catch((err) => setStatus((err as Error).message));
    }}>
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} maxLength={1000} placeholder="What should change? For a budget, say where the figure comes from." aria-label="Suggested correction" />
      <div className="row"><button type="submit" disabled={!text.trim()}>Send to the team</button><button type="button" onClick={() => setOpen(false)}>Cancel</button></div>
      {status && <p className="dim" role="status">{status}</p>}
    </form>
  );
}

function LabelBox({ initial, onDone }: { initial: string; onDone(label: string | null): void }) {
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <input ref={ref} value={value} maxLength={80} placeholder="Label, then Enter (Esc to skip)" aria-label="Label for this key moment"
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') onDone(value.trim()); else if (e.key === 'Escape') onDone(null); }}
      onBlur={() => onDone(value.trim() === initial ? null : value.trim())} />
  );
}

const VIOLENCE = ['None: no one hurt on screen', 'Mild: stylised hits, no blood', 'Moderate: clear impacts, some blood', 'Strong: bloody or brutal', 'Graphic: gore or prolonged suffering'];
const QUESTIONS: Record<string, { ask: string; low: string; high: string }> = {
  realism: { ask: 'How realistic is it?', low: 'Fantastical', high: 'Grounded' },
  clarity: { ask: 'How easy is the action to follow?', low: 'Hard to follow', high: 'Crystal clear' },
  overall: { ask: 'How good is the scene overall?', low: 'Weak', high: 'Outstanding' },
};

/** The three-tap rating: violence, one more scale, and one yes-or-no label check. All answerable by keys. */
export function Gate({ sceneId, gate, canSkip, onDone, onCancel }: { sceneId: string; gate: GateInfo; canSkip: boolean; onDone(): void; onCancel(): void }) {
  const [violence, setViolence] = useState<number | null>(null);
  const [second, setSecond] = useState<number | null>(null);
  const [error, setError] = useState('');
  const step = violence == null ? 0 : second == null ? 1 : 2;
  const state = useRef({ step, violence, second });
  state.current = { step, violence, second };

  const finish = (v: number, s: number, answer: boolean | null) => {
    api(`/api/scenes/${sceneId}/ratings`, { ratings: { violence: v, [gate.scale]: s }, check: gate.check && answer != null ? { tag_id: gate.check.id, answer } : undefined })
      .then(onDone)
      .catch((e) => setError((e as Error).message));
  };
  const pickSecond = (n: number) => { setSecond(n); if (!gate.check) finish(state.current.violence!, n, null); };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = state.current;
      const n = Number(e.key);
      if (e.key === 'Escape') onCancel();
      else if (s.step === 0 && n >= 1 && n <= 5) setViolence(n);
      else if (s.step === 1 && n >= 1 && n <= 5) pickSecond(n);
      else if (s.step === 2 && /^[yn]$/i.test(e.key)) finish(s.violence!, s.second!, e.key.toLowerCase() === 'y');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const q = QUESTIONS[gate.scale];
  const five = (pick: (n: number) => void, titles?: string[]) => (
    <div className="five">
      {[1, 2, 3, 4, 5].map((n) => <button key={n} type="button" title={titles?.[n - 1]} onClick={() => pick(n)}><kbd>{n}</kbd></button>)}
    </div>
  );
  return (
    <div className="overlay in-side">
      <div className="panel" role="dialog" aria-label="Rate this scene">
        <p className="dim">Rate this scene to keep watching · {step + 1} of {gate.check ? 3 : 2}</p>
        {step === 0 && (<>
          <h1>How violent is it?</h1>
          {five(setViolence, VIOLENCE)}
          <ol className="scale dim">{VIOLENCE.map((v) => <li key={v}>{v}</li>)}</ol>
        </>)}
        {step === 1 && (<>
          <h1>{q.ask}</h1>
          {five(pickSecond)}
          <p className="dim between"><span>1 · {q.low}</span><span>5 · {q.high}</span></p>
        </>)}
        {step === 2 && gate.check && (<>
          <h1>Is this a {gate.check.name.toLowerCase()}?</h1>
          <div className="five">
            <button type="button" onClick={() => finish(violence!, second!, true)}>Yes <kbd>Y</kbd></button>
            <button type="button" onClick={() => finish(violence!, second!, false)}>No <kbd>N</kbd></button>
          </div>
        </>)}
        {error && <p className="error" role="alert">{error}</p>}
        <div className="row">
          <button type="button" onClick={onCancel}>Back to the scene <kbd>Esc</kbd></button>
          {canSkip && <button type="button" onClick={onDone}>Skip</button>}
        </div>
      </div>
    </div>
  );
}

export function StylePanel({ sceneId, room, reload, onClose }: { sceneId: string; room: RoomData; reload(): Promise<unknown>; onClose(): void }) {
  const [menu, setMenu] = useState<Tag[]>([]);
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [grp, setGrp] = useState('Camera');
  const load = () => api<{ tags: Tag[] }>('/api/tags').then((r) => setMenu(r.tags.filter((t) => t.kind === 'style')));
  useEffect(() => { void load(); }, []);
  const groups = [...new Set(menu.map((t) => t.grp))];
  const on = (id: string) => room.style_tags.find((t) => t.id === id);
  const flip = (id: string) => {
    const has = on(id);
    // A published tag someone else applied can only be taken off by the team.
    (has ? api(`/api/scenes/${sceneId}/style-tags/${encodeURIComponent(id)}`, {}, 'DELETE') : api(`/api/scenes/${sceneId}/style-tags`, { tag_id: id }))
      .then(reload).catch((e) => setError((e as Error).message));
  };
  const add = (e: React.FormEvent) => {
    e.preventDefault();
    api<{ tag: Tag }>('/api/tags', { kind: 'style', name, grp }).then(({ tag }) => { setName(''); setError(''); return load().then(() => flip(tag.id)); }).catch((er) => setError((er as Error).message));
  };
  return (
    <div className="overlay in-side" onClick={onClose}>
      <div className="panel" role="dialog" aria-label="Style tags" onClick={(e) => e.stopPropagation()}>
        <h1>Style tags</h1>
        <p className="dim">
          {room.state === 'private' ? 'Your tags are visible only to you.' : room.state === 'queued' ? 'Your tags wait for a team member to approve them.' : 'Your tags are published straight away.'}
        </p>
        {groups.map((g) => (
          <div key={g}>
            <h3>{g}</h3>
            <div className="chips">
              {menu.filter((t) => t.grp === g).map((t) => (
                <button key={t.id} type="button" className={`chip ${on(t.id) ? 'on' : ''}`} aria-pressed={!!on(t.id)} onClick={() => flip(t.id)}>{t.name}</button>
              ))}
            </div>
          </div>
        ))}
        {room.can.new_tags && (
          <form className="row" onSubmit={add}>
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder="New style tag" aria-label="New style tag" />
            <select value={grp} onChange={(e) => setGrp(e.target.value)} aria-label="Group">{[...new Set([...groups, 'Other'])].map((g) => <option key={g}>{g}</option>)}</select>
            <button type="submit" disabled={!name.trim()}>Add to menu</button>
          </form>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        <button type="button" onClick={onClose}>Done <kbd>Esc</kbd></button>
      </div>
    </div>
  );
}
