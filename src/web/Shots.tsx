// "My screenshots": every still the person has saved, filterable by film and action type.
import { useEffect, useState } from 'react';
import { api } from './api';
import { CANNOT, canCapture, saveToDevice, withCaption } from './capture';
import { linkProps } from './router';

interface Shot { id: string; scene_id: string; time_seconds: number; note: string | null; scene_name: string; title_name: string; title_year: number | null }
interface Data { screenshots: Shot[]; films: { id: string; name: string }[]; actions: { id: string; name: string }[]; total: number; limit: number }
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export async function download(s: { id: string; time_seconds: number }, label: { title: string; year: number | null; scene: string }) {
  const blob = await withCaption(`/api/screenshots/${s.id}/image`, { ...label, seconds: s.time_seconds });
  const safe = `${label.title} ${label.scene} ${clock(s.time_seconds).replace(':', 'm')}s`.replace(/[^\w\- ]+/g, '').replace(/\s+/g, '-');
  await saveToDevice(blob, `${safe}.jpg`);
}

export function MyShots() {
  const [data, setData] = useState<Data | null>(null);
  const [film, setFilm] = useState('');
  const [action, setAction] = useState('');
  const [error, setError] = useState('');
  const load = () => api<Data>(`/api/screenshots?${new URLSearchParams({ film, action })}`).then(setData).catch((e) => setError((e as Error).message));
  useEffect(() => { void load(); }, [film, action]);
  const act = (p: Promise<unknown>) => p.then(load).catch((e) => setError((e as Error).message));

  return (
    <section className="stack">
      <h2>My screenshots{data ? ` (${data.total} of ${data.limit})` : ''}</h2>
      <p className="dim">Only you can see these. To take one, press <kbd>S</kbd> while watching a scene. {!canCapture() && CANNOT}</p>
      {data && data.total > 0 && (
        <div className="row">
          <select aria-label="Film or show" value={film} onChange={(e) => setFilm(e.target.value)}>
            <option value="">All films and shows</option>{data.films.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
          </select>
          <select aria-label="Action type" value={action} onChange={(e) => setAction(e.target.value)}>
            <option value="">All action types</option>{data.actions.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      {data && data.total === 0 && <p className="dim">No screenshots yet.</p>}
      <div className="cards shots">
        {data?.screenshots.map((s) => (
          <div key={s.id} className="card">
            <a className="thumb" {...linkProps(`/scene/${s.scene_id}?at=${s.time_seconds}`)} aria-label={`Open ${s.scene_name} at ${clock(s.time_seconds)}`}>
              <img alt={`${s.scene_name} at ${clock(s.time_seconds)}`} loading="lazy" src={`/api/screenshots/${s.id}/image`} />
            </a>
            <strong>{s.title_name}{s.title_year ? ` (${s.title_year})` : ''}</strong>
            <span className="dim">{s.scene_name} · {clock(s.time_seconds)}</span>
            <input defaultValue={s.note ?? ''} key={s.note ?? ''} placeholder="Add a note" aria-label="Note" maxLength={300}
              onBlur={(e) => { if (e.target.value !== (s.note ?? '')) void act(api(`/api/screenshots/${s.id}`, { note: e.target.value }, 'PUT')); }}
              onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
            <div className="row">
              <button type="button" onClick={() => download(s, { title: s.title_name, year: s.title_year, scene: s.scene_name }).catch((e) => setError((e as Error).message))}>Download</button>
              <button type="button" onClick={() => { if (confirm('Delete this screenshot? This cannot be undone.')) void act(api(`/api/screenshots/${s.id}`, {}, 'DELETE')); }}>Delete</button>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
