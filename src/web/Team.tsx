import { type FormEvent, useEffect, useState } from 'react';
import { type Tag, api } from './api';

interface Hit { id: string; label: string; description: string }
interface TitleRow { id: string; name: string; year: number | null; kind: string; scene_count: number }
interface SceneRow { id: string; name: string; status: string; title_name: string; title_year: number | null; primary_action: string | null; video: string | null }

const KIND_NAMES: Record<string, string> = { film: 'Film', short_film: 'Short film', show: 'Show' };
const STATUS_NAMES: Record<string, string> = { published: 'Published', in_review: 'In review', hidden: 'Hidden' };
const VIOLENCE = ['None', 'Mild', 'Moderate', 'Strong', 'Graphic'];
const EMPTY_TITLE = {
  wikidata_id: '', kind: 'film', name: '', year: '', genres: '', countries: '', directors: '', original_language: '',
  stunt_coordinator: '', fight_choreographer: '', second_unit_director: '',
  budget_amount: '', budget_currency: 'USD', budget_year: '', budget_source: '', budget_status: 'confirmed',
};
const split = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);
const videoLink = (v: string | null) => {
  if (!v) return null;
  const [platform, id] = v.split(':');
  return platform === 'youtube' ? `https://www.youtube.com/watch?v=${id}` : `https://vimeo.com/${id}`;
};

export function Team() {
  const [titles, setTitles] = useState<TitleRow[]>([]);
  const [scenes, setScenes] = useState<SceneRow[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const reload = () => {
    api<{ titles: TitleRow[] }>('/api/titles').then((r) => setTitles(r.titles));
    api<{ scenes: SceneRow[] }>('/api/team/scenes').then((r) => setScenes(r.scenes));
  };
  useEffect(reload, []);

  return (
    <>
      <AddTitle titles={titles} onSaved={reload} />
      <SceneForm key={editing ?? 'new'} titles={titles} sceneId={editing} onSaved={() => { setEditing(null); reload(); }} onCancel={() => setEditing(null)} />
      <section>
        <h2>Scenes in the catalogue</h2>
        {scenes.length === 0 ? <p className="dim">No scenes yet. Add a film, then add a scene from it.</p> : (
          <div className="scroll">
            <table>
              <thead><tr><th>Scene</th><th>Film or show</th><th>Action</th><th>Status</th><th>Video</th><th></th></tr></thead>
              <tbody>
                {scenes.map((s) => (
                  <tr key={s.id}>
                    <td>{s.name}</td>
                    <td>{s.title_name}{s.title_year ? ` (${s.title_year})` : ''}</td>
                    <td>{s.primary_action}</td>
                    <td>{STATUS_NAMES[s.status]}</td>
                    <td>{videoLink(s.video) && <a href={videoLink(s.video)!} target="_blank" rel="noreferrer">Open</a>}</td>
                    <td><button onClick={() => setEditing(s.id)}>Edit</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}

function AddTitle({ titles, onSaved }: { titles: TitleRow[]; onSaved: () => void }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [form, setForm] = useState<typeof EMPTY_TITLE | null>(null);
  const [message, setMessage] = useState<{ error?: boolean; text: string } | null>(null);
  const fail = (err: unknown) => setMessage({ error: true, text: (err as Error).message });

  const search = async (e: FormEvent) => {
    e.preventDefault();
    setMessage(null);
    try { setHits((await api<{ results: Hit[] }>(`/api/wikidata/search?q=${encodeURIComponent(query)}`)).results); } catch (err) { fail(err); }
  };
  const pick = async (id: string) => {
    setMessage(null);
    try {
      const { title: t } = await api<{ title: any }>(`/api/wikidata/${id}`);
      setForm({
        ...EMPTY_TITLE, wikidata_id: t.wikidata_id, kind: t.kind, name: t.name, year: t.year ?? '',
        genres: t.genres.join(', '), countries: t.countries.join(', '), directors: t.directors.join(', '),
        original_language: t.original_language ?? '', budget_amount: t.budget_amount ?? '', budget_currency: t.budget_currency ?? 'USD',
        budget_year: t.budget_year ?? t.year ?? '', budget_source: t.budget_amount != null ? 'Wikidata' : '',
      });
      setHits(null);
    } catch (err) { fail(err); }
  };
  const edit = async (id: string) => {
    setMessage(null);
    if (!id) return;
    try {
      const { title: t } = await api<{ title: any }>(`/api/titles/${id}`);
      const s = (v: unknown) => (v == null ? '' : String(v));
      setForm({
        wikidata_id: s(t.wikidata_id), kind: t.kind, name: t.name, year: s(t.year), genres: t.genres.join(', '), countries: t.countries.join(', '),
        directors: t.directors.join(', '), original_language: s(t.original_language), stunt_coordinator: s(t.stunt_coordinator),
        fight_choreographer: s(t.fight_choreographer), second_unit_director: s(t.second_unit_director), budget_amount: s(t.budget_amount),
        budget_currency: t.budget_currency ?? 'USD', budget_year: s(t.budget_year), budget_source: s(t.budget_source),
        budget_status: t.budget_status === 'unknown' ? 'confirmed' : t.budget_status,
      });
      setEditing(id); setHits(null);
    } catch (err) { fail(err); }
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!form) return;
    try {
      await api(editing ? `/api/titles/${editing}` : '/api/titles', { ...form, genres: split(form.genres), countries: split(form.countries), directors: split(form.directors) }, editing ? 'PUT' : 'POST');
      setMessage({ text: `Saved ${form.name}.` });
      setForm(null); setEditing(null); setQuery(''); onSaved();
    } catch (err) { fail(err); }
  };
  const field = (key: keyof typeof EMPTY_TITLE, label: string, type = 'text') => (
    <div className="field">
      <label htmlFor={`t-${key}`}>{label}</label>
      <input id={`t-${key}`} type={type} value={form![key]} onChange={(e) => setForm({ ...form!, [key]: e.target.value })} />
    </div>
  );

  return (
    <section>
      <h2>{editing ? 'Edit a film or show' : 'Add a film or show'}</h2>
      <div className="panel">
        {!form && (
          <>
            <form className="row" onSubmit={search}>
              <input aria-label="Film or show name" placeholder="Search Wikidata by name" value={query} onChange={(e) => setQuery(e.target.value)} required />
              <button className="primary" type="submit">Search</button>
              <button type="button" onClick={() => setForm({ ...EMPTY_TITLE, name: query })}>Enter by hand</button>
            </form>
            {titles.length > 0 && (
              <div className="field">
                <label htmlFor="t-edit">Or edit one already in the catalogue (credits, budget and the rest)</label>
                <select id="t-edit" value="" onChange={(e) => edit(e.target.value)}>
                  <option value="">Choose…</option>
                  {titles.map((t) => <option key={t.id} value={t.id}>{t.name}{t.year ? ` (${t.year})` : ''}</option>)}
                </select>
              </div>
            )}
            {hits && (hits.length === 0 ? <p className="dim">No matches. Try another spelling, or enter it by hand.</p> : (
              <ul className="hits">{hits.map((h) => <li key={h.id}><button onClick={() => pick(h.id)}><strong>{h.label}</strong> <span className="dim">{h.description}</span></button></li>)}</ul>
            ))}
          </>
        )}
        {form && (
          <form className="grid" onSubmit={save}>
            {field('name', 'Name')}
            <div className="field">
              <label htmlFor="t-kind">Kind</label>
              <select id="t-kind" value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
                {Object.entries(KIND_NAMES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </div>
            {field('year', 'Year', 'number')}
            {field('original_language', 'Original language')}
            {field('directors', 'Directors, separated by commas')}
            {field('genres', 'Genres, separated by commas')}
            {field('countries', 'Countries, separated by commas')}
            {field('stunt_coordinator', 'Stunt coordinator')}
            {field('fight_choreographer', 'Fight choreographer')}
            {field('second_unit_director', 'Second unit director')}
            {field('budget_amount', 'Budget (leave empty if unknown)', 'number')}
            {field('budget_currency', 'Budget currency')}
            {field('budget_year', 'Budget year', 'number')}
            {field('budget_source', 'Where the budget figure came from')}
            <div className="field">
              <label htmlFor="t-status">Budget figure is</label>
              <select id="t-status" value={form.budget_status} onChange={(e) => setForm({ ...form, budget_status: e.target.value })}>
                <option value="confirmed">Confirmed</option><option value="estimate">An estimate</option><option value="at_least">At least this much</option>
              </select>
            </div>
            <div className="row wide">
              <button className="primary" type="submit">Save film</button>
              <button type="button" onClick={() => { setForm(null); setEditing(null); }}>Cancel</button>
            </div>
          </form>
        )}
        {message && <p className={message.error ? 'error' : 'dim'} role="status">{message.text}</p>}
      </div>
    </section>
  );
}

function SceneForm({ titles, sceneId, onSaved, onCancel }: { titles: TitleRow[]; sceneId: string | null; onSaved: () => void; onCancel: () => void }) {
  const [tags, setTags] = useState<Tag[]>([]);
  const [form, setForm] = useState({ title_id: '', name: '', video_url: '', violence_estimate: '', season: '', episode: '', episode_director: '', status: 'published' });
  const [picked, setPicked] = useState<string[]>([]);
  const [primary, setPrimary] = useState('');
  const [error, setError] = useState('');

  useEffect(() => { api<{ tags: Tag[] }>('/api/tags').then((r) => setTags(r.tags.filter((t) => t.kind === 'action_type'))); }, []);
  useEffect(() => {
    if (!sceneId) return;
    api<{ scene: any }>(`/api/scenes/${sceneId}`).then(({ scene: s }) => {
      setForm({
        title_id: s.title_id, name: s.name, video_url: '', violence_estimate: s.violence_estimate ?? '', season: s.season ?? '',
        episode: s.episode ?? '', episode_director: s.episode_director ?? '', status: s.status,
      });
      setPicked(s.tags.filter((t: Tag) => t.kind === 'action_type').map((t: Tag) => t.id));
      setPrimary(s.primary_action_tag_id ?? '');
    });
  }, [sceneId]);

  const toggle = (id: string) => {
    const next = picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id];
    setPicked(next);
    if (!next.includes(primary)) setPrimary(next[0] ?? '');
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    const body = { ...form, action_tag_ids: picked, primary_action_tag_id: primary };
    try {
      await (sceneId ? api(`/api/scenes/${sceneId}`, body, 'PUT') : api('/api/scenes', body));
      onSaved();
      if (!sceneId) { setForm({ ...form, name: '', video_url: '' }); setPicked([]); setPrimary(''); }
    } catch (err) { setError((err as Error).message); }
  };
  const isShow = titles.find((t) => t.id === form.title_id)?.kind === 'show';
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value });

  return (
    <section>
      <h2>{sceneId ? 'Edit scene' : 'Add a scene'}</h2>
      {titles.length === 0 ? <p className="dim">Add a film or show first.</p> : (
        <form className="panel grid" onSubmit={save}>
          {!sceneId && (
            <div className="field">
              <label htmlFor="s-title">Film or show</label>
              <select id="s-title" required value={form.title_id} onChange={set('title_id')}>
                <option value="">Choose…</option>
                {titles.map((t) => <option key={t.id} value={t.id}>{t.name}{t.year ? ` (${t.year})` : ''}</option>)}
              </select>
            </div>
          )}
          <div className="field"><label htmlFor="s-name">Scene name</label><input id="s-name" required value={form.name} onChange={set('name')} /></div>
          {!sceneId && <div className="field wide"><label htmlFor="s-url">YouTube or Vimeo link</label><input id="s-url" type="url" required value={form.video_url} onChange={set('video_url')} /></div>}
          <fieldset className="wide">
            <legend>Action types. Tick all that apply, then choose the main one.</legend>
            <div className="chips">
              {tags.map((t) => (
                <label key={t.id} className={`chip pick ${picked.includes(t.id) ? 'on' : ''}`}>
                  <input type="checkbox" checked={picked.includes(t.id)} onChange={() => toggle(t.id)} /> {t.name}
                </label>
              ))}
            </div>
            {picked.length > 1 && (
              <div className="field">
                <label htmlFor="s-primary">Main action type</label>
                <select id="s-primary" value={primary} onChange={(e) => setPrimary(e.target.value)}>
                  {picked.map((id) => <option key={id} value={id}>{tags.find((t) => t.id === id)?.name}</option>)}
                </select>
              </div>
            )}
          </fieldset>
          <div className="field">
            <label htmlFor="s-violence">Violence estimate</label>
            <select id="s-violence" value={form.violence_estimate} onChange={set('violence_estimate')}>
              <option value="">Not set</option>
              {VIOLENCE.map((v, i) => <option key={v} value={i + 1}>{i + 1}. {v}</option>)}
            </select>
          </div>
          {sceneId && (
            <div className="field">
              <label htmlFor="s-status">Status</label>
              <select id="s-status" value={form.status} onChange={set('status')}>
                {Object.entries(STATUS_NAMES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </div>
          )}
          {(isShow || form.season || form.episode) && (
            <>
              <div className="field"><label htmlFor="s-season">Season</label><input id="s-season" type="number" value={form.season} onChange={set('season')} /></div>
              <div className="field"><label htmlFor="s-episode">Episode</label><input id="s-episode" type="number" value={form.episode} onChange={set('episode')} /></div>
              <div className="field"><label htmlFor="s-epdir">Episode director</label><input id="s-epdir" value={form.episode_director} onChange={set('episode_director')} /></div>
            </>
          )}
          <div className="row wide">
            <button className="primary" type="submit">{sceneId ? 'Save changes' : 'Add scene'}</button>
            {sceneId && <button type="button" onClick={onCancel}>Cancel</button>}
          </div>
          {error && <p className="error wide" role="alert">{error}</p>}
        </form>
      )}
    </section>
  );
}
