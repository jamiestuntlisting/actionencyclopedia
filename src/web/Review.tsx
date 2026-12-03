// The review queue for team members, the "Add a video" form for everyone else, and the admin's approved channels.
import { type FormEvent, useEffect, useState } from 'react';
import { type Tag, api } from './api';
import { linkProps } from './router';

interface Video { id: string; kind: string; by: string; video_title?: string; channel_name?: string | null; film_name: string; wikidata_id?: string | null; scene_name: string | null; action_tag_ids: string[]; note: string | null; url: string; violence_estimate?: number }
interface Queue {
  videos: Video[];
  corrections: { id: string; by: string; scene_id: string; scene_name: string; message: string }[];
  tags: { scene_id: string; tag_id: string; applied_by: string; tag_name: string; scene_name: string; by: string }[];
  moments: { id: string; scene_id: string; time_seconds: number; label: string | null; scene_name: string; by: string }[];
  comments: { id: string; scene_id: string; body: string; report_count: number; scene_name: string; by: string }[];
}
interface TitleRow { id: string; name: string; year: number | null }
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

function useActionTags() {
  const [tags, setTags] = useState<Tag[]>([]);
  useEffect(() => { api<{ tags: Tag[] }>('/api/tags').then((r) => setTags(r.tags.filter((t) => t.kind === 'action_type'))); }, []);
  return tags;
}

/** Picked action types as chips, with a pull-down menu to add another. The first one picked is the main one. */
function TagPicker({ tags, picked, onChange }: { tags: Tag[]; picked: string[]; onChange(next: string[]): void }) {
  const left = tags.filter((t) => !picked.includes(t.id));
  return (
    <div className="chips">
      {picked.map((id) => (
        <button key={id} type="button" className="chip on" title="Remove" onClick={() => onChange(picked.filter((x) => x !== id))}>
          {tags.find((t) => t.id === id)?.name ?? id} ×
        </button>
      ))}
      {left.length > 0 && (
        <select aria-label="Add an action type" value="" onChange={(e) => { if (e.target.value) onChange([...picked, e.target.value]); }}>
          <option value="">{picked.length ? 'Add another…' : 'Choose…'}</option>
          {left.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      )}
    </div>
  );
}

export function Review() {
  const [q, setQ] = useState<Queue | null>(null);
  const [titles, setTitles] = useState<TitleRow[]>([]);
  const [error, setError] = useState('');
  const tags = useActionTags();
  const load = () => api<Queue>('/api/review').then(setQ).catch((e) => setError((e as Error).message));
  useEffect(() => { void load(); api<{ titles: TitleRow[] }>('/api/titles').then((r) => setTitles(r.titles)); }, []);
  const act = (path: string, body: object) => { setError(''); api(path, body).then(load).catch((e) => setError((e as Error).message)); };

  if (!q) return <p className="dim">{error || 'Loading…'}</p>;
  const empty = !q.videos.length && !q.corrections.length && !q.tags.length && !q.moments.length && !q.comments.length;
  return (
    <>
      {error && <p className="error" role="alert">{error}</p>}
      {empty && <p className="dim">Nothing is waiting for review.</p>}
      {q.videos.length > 0 && (
        <section>
          <h2>Videos to review ({q.videos.length})</h2>
          <div className="stack">{q.videos.map((v) => <VideoItem key={v.id} v={v} titles={titles} tags={tags} onDone={load} />)}</div>
        </section>
      )}
      {q.corrections.length > 0 && (
        <section>
          <h2>Suggested corrections ({q.corrections.length})</h2>
          <div className="stack">
            {q.corrections.map((c) => (
              <div key={c.id} className="panel">
                <p><strong>{c.scene_name}</strong> <span className="dim">· from {c.by}</span></p>
                <p>{c.message}</p>
                <div className="row">
                  <a className="button" href={`/scene/${c.scene_id}`} target="_blank" rel="noreferrer">Open scene</a>
                  <button type="button" className="primary" onClick={() => act(`/api/review/corrections/${c.id}`, { done: true })}>Done</button>
                  <button type="button" onClick={() => act(`/api/review/corrections/${c.id}`, { done: false })}>Turn down</button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
      {(q.tags.length > 0 || q.moments.length > 0) && (
        <section>
          <h2>From super users ({q.tags.length + q.moments.length})</h2>
          <div className="scroll">
            <table>
              <thead><tr><th>Scene</th><th>Proposed</th><th>By</th><th></th></tr></thead>
              <tbody>
                {q.tags.map((t) => (
                  <tr key={`${t.scene_id}${t.tag_id}${t.applied_by}`}>
                    <td><a href={`/scene/${t.scene_id}`} target="_blank" rel="noreferrer">{t.scene_name}</a></td>
                    <td>Style tag: {t.tag_name}</td><td>{t.by}</td>
                    <td className="row">
                      <button type="button" onClick={() => act('/api/review/tags', { scene_id: t.scene_id, tag_id: t.tag_id, applied_by: t.applied_by })}>Approve</button>
                      <button type="button" onClick={() => act('/api/review/tags', { scene_id: t.scene_id, tag_id: t.tag_id, applied_by: t.applied_by, approve: false })}>Turn down</button>
                    </td>
                  </tr>
                ))}
                {q.moments.map((m) => (
                  <tr key={m.id}>
                    <td><a href={`/scene/${m.scene_id}`} target="_blank" rel="noreferrer">{m.scene_name}</a></td>
                    <td>Key moment at {clock(m.time_seconds)}{m.label ? `: ${m.label}` : ' (no label)'}</td><td>{m.by}</td>
                    <td className="row">
                      <button type="button" onClick={() => act(`/api/review/moments/${m.id}`, {})}>Approve</button>
                      <button type="button" onClick={() => act(`/api/review/moments/${m.id}`, { approve: false })}>Turn down</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {q.comments.length > 0 && (
        <section>
          <h2>Reported comments ({q.comments.length})</h2>
          <div className="stack">
            {q.comments.map((m) => (
              <div key={m.id} className="panel">
                <p>{m.body}</p>
                <p className="dim small">By {m.by} on {m.scene_name} · reported {m.report_count} {m.report_count === 1 ? 'time' : 'times'}</p>
                <div className="row">
                  <button type="button" onClick={() => act(`/api/review/comments/${m.id}`, {})}>Hide comment</button>
                  <button type="button" onClick={() => act(`/api/review/comments/${m.id}`, { hide: false })}>Leave it up</button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </>
  );
}

function VideoItem({ v, titles, tags, onDone }: { v: Video; titles: TitleRow[]; tags: Tag[]; onDone(): void }) {
  // Pre-pick the film when its name matches one already in the catalogue.
  const guess = titles.find((t) => t.name.toLowerCase() === v.film_name.toLowerCase())?.id ?? '';
  const [titleId, setTitleId] = useState('');
  const [name, setName] = useState(v.scene_name ?? '');
  const [picked, setPicked] = useState(v.action_tag_ids);
  const [violence, setViolence] = useState(v.violence_estimate ? String(v.violence_estimate) : '');
  const [error, setError] = useState('');
  const chosen = titleId || guess;
  const send = (body: object) => { setError(''); api(`/api/review/videos/${v.id}`, body).then(onDone).catch((e) => setError((e as Error).message)); };
  return (
    <form className="panel grid" onSubmit={(e) => { e.preventDefault(); send({ title_id: chosen, name, action_tag_ids: picked, violence_estimate: violence }); }}>
      <p className="wide">
        <a href={v.url} target="_blank" rel="noreferrer">{v.video_title ?? 'Watch the video'}</a>
        <span className="dim">{v.channel_name ? ` · ${v.channel_name}` : ''}{v.kind === 'new_find' ? '' : ` · from ${v.by}`}</span>
        {v.note && <><br /><span className="dim">{v.note}</span></>}
      </p>
      <div className="field">
        <label htmlFor={`f-${v.id}`}>Film or show</label>
        <select id={`f-${v.id}`} value={chosen} onChange={(e) => setTitleId(e.target.value)} required={!v.wikidata_id}>
          <option value="">{v.wikidata_id ? v.film_name : 'Choose…'}</option>
          {titles.map((t) => <option key={t.id} value={t.id}>{t.name}{t.year ? ` (${t.year})` : ''}</option>)}
        </select>
        {!v.wikidata_id && !chosen && <span className="dim small">“{v.film_name}” · <a {...linkProps('/team')}>Add a film</a></span>}
      </div>
      <div className="field"><label htmlFor={`n-${v.id}`}>Scene name</label><input id={`n-${v.id}`} value={name} onChange={(e) => setName(e.target.value)} required /></div>
      <fieldset className="wide"><legend>Action types</legend><TagPicker tags={tags} picked={picked} onChange={setPicked} /></fieldset>
      <div className="field">
        <label htmlFor={`v-${v.id}`}>Violence</label>
        <select id={`v-${v.id}`} value={violence} onChange={(e) => setViolence(e.target.value)}>
          <option value="">Not set</option>{[1, 2, 3, 4, 5].map((n) => <option key={n}>{n}</option>)}
        </select>
      </div>
      <div className="row wide">
        <button type="submit" className="primary">Publish</button>
        <button type="button" onClick={() => send({ accept: false })}>Reject</button>
      </div>
      {error && <p className="error wide" role="alert">{error}</p>}
    </form>
  );
}

/** Any signed-in person can put a video forward. */
export function AddVideo() {
  const tags = useActionTags();
  const [form, setForm] = useState({ video_url: '', film_name: '', scene_name: '', note: '' });
  const [picked, setPicked] = useState<string[]>([]);
  const [message, setMessage] = useState<{ error?: boolean; text: string } | null>(null);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });
  const save = (e: FormEvent) => {
    e.preventDefault();
    api('/api/videos/submit', { ...form, action_tag_ids: picked })
      .then(() => { setForm({ video_url: '', film_name: '', scene_name: '', note: '' }); setPicked([]); setMessage({ text: 'Thank you. The team will look at it before it appears.' }); })
      .catch((err) => setMessage({ error: true, text: (err as Error).message }));
  };
  return (
    <section>
      <h2>Add a video</h2>
      <form className="panel grid" onSubmit={save}>
        <p className="wide dim">Single scenes only.</p>
        <div className="field wide"><label htmlFor="a-url">YouTube or Vimeo link</label><input id="a-url" type="url" required value={form.video_url} onChange={set('video_url')} /></div>
        <div className="field"><label htmlFor="a-film">Film or show</label><input id="a-film" required value={form.film_name} onChange={set('film_name')} /></div>
        <div className="field"><label htmlFor="a-scene">Scene name (optional)</label><input id="a-scene" value={form.scene_name} onChange={set('scene_name')} /></div>
        <fieldset className="wide"><legend>Action types (optional)</legend><TagPicker tags={tags} picked={picked} onChange={setPicked} /></fieldset>
        <div className="field wide"><label htmlFor="a-note">Note (optional)</label><input id="a-note" value={form.note} onChange={set('note')} maxLength={500} /></div>
        <div className="row wide"><button className="primary" type="submit">Send for review</button></div>
        {message && <p className={`wide ${message.error ? 'error' : ''}`} role="status">{message.text}</p>}
      </form>
    </section>
  );
}

export function Channels() {
  const [rows, setRows] = useState<{ platform: string; channel_id: string; name: string }[]>([]);
  const [form, setForm] = useState({ platform: 'youtube', channel_id: '', name: '' });
  const [error, setError] = useState('');
  const load = () => api<{ channels: typeof rows }>('/api/admin/channels').then((r) => setRows(r.channels));
  useEffect(() => { void load(); }, []);
  const add = (e: FormEvent) => {
    e.preventDefault();
    setError('');
    api('/api/admin/channels', form).then(() => { setForm({ ...form, channel_id: '', name: '' }); return load(); }).catch((err) => setError((err as Error).message));
  };
  return (
    <section>
      <h2>Approved channels</h2>
      <p className="dim">Published without review.</p>
      {rows.length > 0 && (
        <div className="scroll">
          <table>
            <thead><tr><th>Channel</th><th>Site</th><th>Channel ID</th><th></th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.platform + r.channel_id}>
                  <td>{r.name}</td><td>{r.platform === 'vimeo' ? 'Vimeo' : 'YouTube'}</td><td className="mono">{r.channel_id}</td>
                  <td><button type="button" onClick={() => api('/api/admin/channels/remove', r).then(load)}>Remove</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <form className="row" onSubmit={add}>
        <select aria-label="Site" value={form.platform} onChange={(e) => setForm({ ...form, platform: e.target.value })}><option value="youtube">YouTube</option><option value="vimeo">Vimeo</option></select>
        <input aria-label="Channel name" placeholder="Channel name" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
        <input aria-label="Channel ID" placeholder="Channel ID" required value={form.channel_id} onChange={(e) => setForm({ ...form, channel_id: e.target.value })} />
        <button type="submit">Add channel</button>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
    </section>
  );
}
