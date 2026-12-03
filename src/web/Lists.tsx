// My lists, one list's page, and the featured lists row on the browse page.
import { type FormEvent, useEffect, useState } from 'react';
import { api } from './api';
import { linkProps, navigate } from './router';

export interface ListSummary { id: string; name: string; description: string; visibility: string; featured: number; scene_count: number; cover_video_id: string | null; has_scene?: number }
interface Entry { id: string; name: string; note: string | null; title_name: string; title_year: number | null; primary_action: string | null; platform: string | null; video_id: string | null }
interface Full { list: ListSummary & { mine: boolean; can_feature: boolean }; scenes: Entry[] }

const thumb = (id: string | null) => (id ? <img alt="" loading="lazy" onError={(e) => { e.currentTarget.style.display = 'none'; }} src={`https://i.ytimg.com/vi/${id}/hqdefault.jpg`} /> : null);
const count = (n: number) => (n === 1 ? '1 scene' : `${n} scenes`);

function ListCards({ lists }: { lists: ListSummary[] }) {
  return (
    <div className="cards">
      {lists.map((l) => (
        <a key={l.id} className="card" {...linkProps(`/list/${l.id}`)}>
          <div className="thumb">{thumb(l.cover_video_id)}</div>
          <strong>{l.name}</strong>
          <span className="dim">{count(l.scene_count)}{l.visibility === 'shared' ? ' · shared' : ''}{l.featured ? ' · featured' : ''}</span>
        </a>
      ))}
    </div>
  );
}

export function FeaturedLists() {
  const [lists, setLists] = useState<ListSummary[]>([]);
  useEffect(() => { api<{ lists: ListSummary[] }>('/api/lists/featured').then((r) => setLists(r.lists)).catch(() => {}); }, []);
  if (!lists.length) return null;
  return <section><h2>Featured lists</h2><ListCards lists={lists} /></section>;
}

export function MyLists() {
  const [lists, setLists] = useState<ListSummary[] | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const load = () => api<{ lists: ListSummary[] }>('/api/lists').then((r) => setLists(r.lists));
  useEffect(() => { void load(); }, []);
  const create = (e: FormEvent) => {
    e.preventDefault();
    api<{ list: { id: string } }>('/api/lists', { name }).then((r) => navigate(`/list/${r.list.id}`)).catch((err) => setError((err as Error).message));
  };
  return (
    <section>
      <h2>My lists</h2>
      <form className="row" onSubmit={create}>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name for a new list" aria-label="Name for a new list" maxLength={100} required />
        <button type="submit" className="primary">Create list</button>
      </form>
      {error && <p className="error" role="alert">{error}</p>}
      {lists && lists.length === 0 && <p className="dim">No lists yet. In the screening room, press <kbd>A</kbd> to add the scene you are watching to a list.</p>}
      {lists && lists.length > 0 && <ListCards lists={lists} />}
    </section>
  );
}

export function ListPage({ id }: { id: string }) {
  const [data, setData] = useState<Full | null>(null);
  const [error, setError] = useState('');
  const [edit, setEdit] = useState<{ name: string; description: string } | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const load = () => api<Full>(`/api/lists/${id}`).then(setData).catch((e) => setError((e as Error).message));
  useEffect(() => { setData(null); setError(''); void load(); }, [id]);
  const act = (p: Promise<unknown>) => p.then(load).catch((e) => setError((e as Error).message));

  if (!data) return <p className={error ? 'error' : 'dim'}>{error || 'Loading…'}</p>;
  const { list, scenes } = data;
  const save = (over: Partial<ListSummary>) => act(api(`/api/lists/${id}`, { name: list.name, description: list.description, visibility: list.visibility, ...over }, 'PUT'));
  const reorder = (ids: string[]) => {
    // Show the new order at once, then save it.
    setData({ list, scenes: ids.map((x) => scenes.find((s) => s.id === x)!) });
    void act(api(`/api/lists/${id}/order`, { scene_ids: ids }, 'PUT'));
  };
  const move = (sceneId: string, to: number) => {
    const ids = scenes.map((s) => s.id).filter((x) => x !== sceneId);
    ids.splice(Math.max(0, Math.min(ids.length, to)), 0, sceneId);
    reorder(ids);
  };
  const link = `${location.origin}/list/${id}`;

  return (
    <section className="stack">
      {edit ? (
        <form className="panel" onSubmit={(e) => { e.preventDefault(); void save(edit).then(() => setEdit(null)); }}>
          <div className="field"><label htmlFor="l-name">Name</label><input id="l-name" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} maxLength={100} required /></div>
          <div className="field"><label htmlFor="l-desc">Description</label><textarea id="l-desc" rows={3} value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} maxLength={1000} /></div>
          <div className="row"><button type="submit" className="primary">Save</button><button type="button" onClick={() => setEdit(null)}>Cancel</button></div>
        </form>
      ) : (
        <div>
          <h1>{list.name}</h1>
          {list.description && <p>{list.description}</p>}
          <p className="dim">{count(scenes.length)} · {list.visibility === 'shared' ? 'Shared: anyone with the link can open it' : 'Private: only you can see it'}{list.featured ? ' · Featured' : ''}</p>
        </div>
      )}
      <div className="row">
        {scenes.length > 0 && <a className="button primary-link" {...linkProps(`/scene/${scenes[0].id}?list=${id}`)}>Play all</a>}
        {list.mine && !edit && <button type="button" onClick={() => setEdit({ name: list.name, description: list.description })}>Edit name and description</button>}
        {list.mine && <button type="button" onClick={() => void save({ visibility: list.visibility === 'shared' ? 'private' : 'shared' })}>{list.visibility === 'shared' ? 'Make private' : 'Share with a link'}</button>}
        {list.visibility === 'shared' && <button type="button" onClick={() => navigator.clipboard.writeText(link).then(() => setCopied(true)).catch(() => setError(`Copy this link: ${link}`))}>{copied ? 'Link copied' : 'Copy link'}</button>}
        {list.can_feature && list.visibility === 'shared' && <button type="button" onClick={() => void act(api(`/api/lists/${id}/featured`, { featured: !list.featured }))}>{list.featured ? 'Stop featuring' : 'Feature on the browse page'}</button>}
        {list.mine && <button type="button" onClick={() => { if (confirm(`Delete the list “${list.name}”? This cannot be undone.`)) void api(`/api/lists/${id}`, {}, 'DELETE').then(() => navigate('/lists')); }}>Delete list</button>}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {scenes.length === 0 && <p className="dim">This list is empty. In the screening room, press <kbd>A</kbd> to add the scene you are watching.</p>}
      <ol className="entries">
        {scenes.map((s, i) => (
          <li key={s.id} className={`entry ${dragging === s.id ? 'dragging' : ''}`} draggable={list.mine}
            onDragStart={() => setDragging(s.id)} onDragEnd={() => setDragging(null)}
            onDragOver={(e) => { if (dragging && dragging !== s.id) e.preventDefault(); }}
            onDrop={(e) => { e.preventDefault(); if (dragging) move(dragging, i); setDragging(null); }}>
            <span className="mono dim">{i + 1}</span>
            <a className="thumb small-thumb" {...linkProps(`/scene/${s.id}?list=${id}`)} aria-label={`Play ${s.name}`}>{s.platform === 'youtube' ? thumb(s.video_id) : null}</a>
            <div className="rowbody">
              <a {...linkProps(`/scene/${s.id}?list=${id}`)}><strong>{s.name}</strong></a>
              <span className="dim">{s.title_name}{s.title_year ? ` (${s.title_year})` : ''}{s.primary_action ? ` · ${s.primary_action}` : ''}</span>
              {list.mine
                ? <input defaultValue={s.note ?? ''} key={s.note ?? ''} placeholder="Add a note" aria-label={`Note for ${s.name}`} maxLength={300}
                    onBlur={(e) => { if (e.target.value !== (s.note ?? '')) void act(api(`/api/lists/${id}/entries/${s.id}`, { note: e.target.value }, 'PUT')); }}
                    onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
                : s.note && <span>{s.note}</span>}
            </div>
            {list.mine && (
              <div className="row">
                <button type="button" aria-label={`Move ${s.name} up`} disabled={i === 0} onClick={() => move(s.id, i - 1)}>↑</button>
                <button type="button" aria-label={`Move ${s.name} down`} disabled={i === scenes.length - 1} onClick={() => move(s.id, i + 1)}>↓</button>
                <button type="button" aria-label={`Remove ${s.name} from the list`} onClick={() => void act(api(`/api/lists/${id}/entries/${s.id}`, {}, 'DELETE'))}>Remove</button>
              </div>
            )}
          </li>
        ))}
      </ol>
      {list.mine && scenes.length > 1 && <p className="dim small">Drag a row, or use the arrows, to change the order.</p>}
    </section>
  );
}

/** Shift + A in the screening room: choose which lists hold this scene, or start a new one. */
export function ListPanel({ sceneId, onClose }: { sceneId: string; onClose(): void }) {
  const [lists, setLists] = useState<ListSummary[]>([]);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const load = () => api<{ lists: ListSummary[] }>(`/api/lists?scene=${sceneId}`).then((r) => setLists(r.lists)).catch((e) => setError((e as Error).message));
  useEffect(() => { void load(); }, [sceneId]);
  const flip = (l: ListSummary) =>
    (l.has_scene ? api(`/api/lists/${l.id}/entries/${sceneId}`, {}, 'DELETE') : api(`/api/lists/${l.id}/entries`, { scene_id: sceneId })).then(load).catch((e) => setError((e as Error).message));
  const create = (e: FormEvent) => {
    e.preventDefault();
    api<{ list: { id: string } }>('/api/lists', { name }).then((r) => api(`/api/lists/${r.list.id}/entries`, { scene_id: sceneId })).then(() => { setName(''); return load(); }).catch((err) => setError((err as Error).message));
  };
  return (
    <div className="overlay in-side" onClick={onClose}>
      <div className="panel" role="dialog" aria-label="Lists" onClick={(e) => e.stopPropagation()}>
        <h1>Add to a list</h1>
        {lists.map((l) => (
          <label key={l.id} className="check"><input type="checkbox" checked={!!l.has_scene} onChange={() => void flip(l)} /><span>{l.name}</span><span className="count">{l.scene_count}</span></label>
        ))}
        <form className="row" onSubmit={create}>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="New list" aria-label="New list name" maxLength={100} required />
          <button type="submit">Create and add</button>
        </form>
        {error && <p className="error" role="alert">{error}</p>}
        <button type="button" onClick={onClose}>Done <kbd>Esc</kbd></button>
      </div>
    </div>
  );
}
