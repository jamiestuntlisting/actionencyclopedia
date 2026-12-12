import { type FormEvent, useEffect, useState } from 'react';
import { Browse } from './Browse';
import { ListPage, MyLists } from './Lists';
import { MyShots } from './Shots';
import { AddVideo, Channels, Review } from './Review';
import { ScreeningRoom } from './ScreeningRoom';
import { Cuts } from './Cuts';
import { Team } from './Team';
import { linkProps, navigate, usePath } from './router';
import { type Me, ROLE_NAMES, type Role, TIER_NAMES, type Tag, type UserRow, api } from './api';

export function App() {
  const path = usePath();
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  useEffect(() => { api<{ user: Me | null }>('/api/me').then((r) => setMe(r.user)).catch(() => setMe(null)); }, []);

  const isTeam = me?.role === 'team' || me?.role === 'admin';
  const [waiting, setWaiting] = useState(0);
  useEffect(() => { if (isTeam) api<{ count: number }>('/api/review/count').then((r) => setWaiting(r.count)).catch(() => {}); }, [isTeam, path]);

  const scene = path.match(/^\/scene\/([\w-]+)$/);
  if (scene) return <ScreeningRoom sceneId={scene[1]} />;
  const cuts = path.match(/^\/cuts\/([\w-]+)$/);
  if (me === undefined) return <main className="page"><p className="dim">Loading…</p></main>;
  if (path === '/signin' && !me) return <SignIn />;

  const signOut = async () => { await api('/api/auth/logout', {}); setMe(null); navigate('/'); };
  return (
    <main className={`page ${path === '/' || cuts ? 'wide-page' : ''}`}>
      <header className="bar">
        <h1><a className="brand" {...linkProps('/')}>Action Encyclopedia</a></h1>
        <nav className="who">
          {me && <a {...linkProps('/lists')}>Lists</a>}
          {me && <a {...linkProps('/screenshots')}>Screenshots</a>}
          {me && !isTeam && <a {...linkProps('/add')}>Add a video</a>}
          {isTeam && <a {...linkProps('/review')}>Review{waiting > 0 && ` (${waiting})`}</a>}
          {isTeam && <a {...linkProps('/team')}>Team</a>}
          {me?.role === 'admin' && <a {...linkProps('/people')}>People</a>}
          {me ? (
            <>
              <span className="dim">{me.email}</span>
              <span className="chip">{ROLE_NAMES[me.role]}</span>
              <span className="chip">{TIER_NAMES[me.tier] ?? me.tier}</span>
              <button onClick={signOut}>Sign out</button>
            </>
          ) : <a className="button" {...linkProps('/signin')}>Sign in</a>}
        </nav>
      </header>
      {cuts ? <Cuts sceneId={cuts[1]} />
        : path === '/team' && isTeam ? <><Team /><Vocabulary /></>
        : path === '/review' && isTeam ? <Review />
        : path === '/add' && me ? <AddVideo />
        : path === '/lists' && me ? <MyLists />
        : path === '/screenshots' && me ? <MyShots />
        : path.startsWith('/list/') ? <ListPage id={path.slice(6)} />
        : path === '/people' && me?.role === 'admin' ? <><Users myId={me.id} /><Channels /></>
        : <Browse />}
    </main>
  );
}

/** A preview site hands out sign-in links on the page to visitors who arrive with its key in the address. */
function previewKey(): string | undefined {
  try {
    const fromUrl = new URLSearchParams(location.search).get('preview');
    if (fromUrl) sessionStorage.setItem('preview_key', fromUrl);
    return sessionStorage.getItem('preview_key') ?? undefined;
  } catch {
    return undefined;
  }
}

function SignIn() {
  useEffect(() => { previewKey(); }, []);
  const [email, setEmail] = useState('');
  const [status, setStatus] = useState<{ kind: 'idle' | 'sent' | 'error'; text?: string; devLink?: string }>(() => {
    const flag = new URLSearchParams(location.search).get('signin');
    if (flag === 'expired') return { kind: 'error', text: 'That sign-in link has expired or was already used. Request a new one.' };
    if (flag === 'failed') return { kind: 'error', text: 'Google sign-in did not complete. Try again.' };
    return { kind: 'idle' };
  });

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const r = await api<{ devLink?: string }>('/api/auth/email/start', { email, preview_key: previewKey() });
      setStatus({ kind: 'sent', devLink: r.devLink });
    } catch (err) {
      setStatus({ kind: 'error', text: (err as Error).message });
    }
  };

  return (
    <main className="page narrow">
      <h1>Action Encyclopedia</h1>
      <p className="dim">Sign in to watch full scenes. No password needed.</p>
      {status.kind === 'sent' ? (
        <div className="panel">
          <p>Check <strong>{email}</strong> for a sign-in link. It works once and expires in 15 minutes.</p>
          {status.devLink && <p><a href={status.devLink}>Preview sign-in link</a></p>}
        </div>
      ) : (
        <form className="panel" onSubmit={submit}>
          <label htmlFor="email">Email address</label>
          <input id="email" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          <button className="primary" type="submit">Email me a sign-in link</button>
          <a className="button" href="/api/auth/google/start">Sign in with Google</a>
          {status.kind === 'error' && <p className="error" role="alert">{status.text}</p>}
        </form>
      )}
    </main>
  );
}

function Vocabulary() {
  const [tags, setTags] = useState<Tag[]>([]);
  useEffect(() => { api<{ tags: Tag[] }>('/api/tags').then((r) => setTags(r.tags)); }, []);
  const section = (kind: Tag['kind'], title: string) => {
    const groups = [...new Set(tags.filter((t) => t.kind === kind).map((t) => t.grp))];
    return (
      <section>
        <h2>{title}</h2>
        {groups.map((g) => (
          <div className="group" key={g}>
            <h3>{g}</h3>
            <div className="chips">{tags.filter((t) => t.kind === kind && t.grp === g).map((t) => <span className="chip" key={t.id}>{t.name}</span>)}</div>
          </div>
        ))}
      </section>
    );
  };
  return <>{section('action_type', 'Action types')}{section('style', 'Style tags')}</>;
}

function Users({ myId }: { myId: string }) {
  const [users, setUsers] = useState<UserRow[]>([]);
  const [error, setError] = useState('');
  const load = () => api<{ users: UserRow[] }>('/api/admin/users').then((r) => setUsers(r.users));
  useEffect(() => { load(); }, []);

  const change = async (id: string, role: Role) => {
    setError('');
    try { await api(`/api/admin/users/${id}/role`, { role }); } catch (err) { setError((err as Error).message); }
    load();
  };

  return (
    <section>
      <h2>People and roles</h2>
      <p className="dim">People who have tagged the most are listed first: they are the candidates for super user.</p>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="scroll">
        <table>
          <thead><tr><th>Email</th><th>Tier</th><th>Tags and key moments added</th><th>Role</th></tr></thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id}>
                <td>{u.email}{u.id === myId && <span className="dim"> (you)</span>}</td>
                <td>{TIER_NAMES[u.tier] ?? u.tier}</td>
                <td>{u.contributions ?? 0}</td>
                <td>
                  <select aria-label={`Role for ${u.email}`} value={u.role} onChange={(e) => change(u.id, e.target.value as Role)}>
                    {(Object.keys(ROLE_NAMES) as Role[]).map((r) => <option key={r} value={r}>{ROLE_NAMES[r]}</option>)}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
