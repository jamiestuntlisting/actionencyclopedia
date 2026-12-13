import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { FeaturedLists } from './Lists';
import { linkProps, replaceSearch, useSearch } from './router';

interface Card { id: string; name: string; title_name: string; title_year: number | null; primary_action: string | null; violence_estimate: number | null; platform: string | null; video_id: string | null; budget_usd: number | null }
interface Option { value: string; label: string; count: number }
interface Result { total: number; label: string; scenes: Card[]; facets: Record<string, Option[]>; unknown_budget: number; known_budget: number }

const FACETS: { key: string; title: string; open?: boolean }[] = [
  { key: 'action', title: 'Action type', open: true },
  { key: 'genre', title: 'Genre', open: true },
  { key: 'director', title: 'Director' },
  { key: 'stunt', title: 'Stunt coordinator' },
  { key: 'fight', title: 'Fight choreographer' },
  { key: 'second', title: 'Second unit director' },
  { key: 'country', title: 'Country of origin' },
  { key: 'language', title: 'Language' },
  { key: 'decade', title: 'Decade' },
  { key: 'style', title: 'Style' },
  { key: 'violence', title: 'Violence level' },
];
const SORTS: [string, string][] = [
  ['newest', 'Newest added'], ['rated', 'Highest rated'], ['most_violent', 'Most violent'], ['least_violent', 'Least violent'],
  ['budget_low', 'Lowest budget'], ['year', 'Film year, newest first'], ['random', 'Random'],
];
const PAGE = 48;

// The budget slider. Its first half covers $0 to $1 million; the second half climbs to $300 million.
const STEPS = 1000, TOP = 300e6;
const round = (n: number) => { const p = 10 ** (Math.floor(Math.log10(Math.max(n, 1))) - 1); return Math.round(n / p) * p; };
export const toMoney = (pos: number) => (pos <= STEPS / 2 ? round((pos / (STEPS / 2)) * 1e6) : round(1e6 * (TOP / 1e6) ** ((pos - STEPS / 2) / (STEPS / 2))));
export const toPos = (money: number) =>
  money <= 1e6 ? Math.round((money / 1e6) * (STEPS / 2)) : Math.min(STEPS, Math.round(STEPS / 2 + (Math.log(money / 1e6) / Math.log(TOP / 1e6)) * (STEPS / 2)));
export const dollars = (n: number) =>
  n >= 1e6 ? `$${+(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} million` : `$${Math.round(n).toLocaleString('en-US')}`;

function BudgetSlider({ min, max, onChange }: { min: number; max: number | null; onChange(min: number, max: number | null): void }) {
  const [lo, setLo] = useState(toPos(min));
  const [hi, setHi] = useState(max == null ? STEPS : toPos(max));
  useEffect(() => { setLo(toPos(min)); setHi(max == null ? STEPS : toPos(max)); }, [min, max]);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const move = (l: number, h: number) => {
    setLo(l); setHi(h);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => onChange(toMoney(l), h >= STEPS ? null : toMoney(h)), 300);
  };
  const text = (pos: number) => (pos >= STEPS ? `${dollars(TOP)} or more` : dollars(toMoney(pos)));
  return (
    <div className="budget">
      <p className="mono">{text(lo)} to {text(hi)}</p>
      <div className="dual">
        <div className="dual-fill" style={{ left: `${(lo / STEPS) * 100}%`, right: `${100 - (hi / STEPS) * 100}%` }} />
        <input type="range" min={0} max={STEPS} value={lo} aria-label="Lowest budget" aria-valuetext={text(lo)}
          onChange={(e) => move(Math.min(Number(e.target.value), hi), hi)} />
        <input type="range" min={0} max={STEPS} value={hi} aria-label="Highest budget" aria-valuetext={text(hi)}
          onChange={(e) => move(lo, Math.max(Number(e.target.value), lo))} />
      </div>
      <div className="dual-scale dim"><span>$0</span><span>$1 million</span><span>$300 million+</span></div>
    </div>
  );
}

function Facet({ title, options, picked, open, onToggle }: { title: string; options: Option[]; picked: string[]; open: boolean; onToggle(value: string): void }) {
  const [find, setFind] = useState('');
  if (!options.length) return null;
  const long = options.length > 8;
  const shown = long
    ? options.filter((o) => picked.includes(o.value) || (find ? o.label.toLowerCase().includes(find.toLowerCase()) : false)).concat(
        find ? [] : options.filter((o) => !picked.includes(o.value)).slice(0, 8))
    : options;
  return (
    <details className="facet" open={open || picked.length > 0}>
      <summary>{title}{picked.length > 0 && <span className="chip on">{picked.length}</span>}</summary>
      {long && <input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder={`Find in ${options.length}`} aria-label={`Find a ${title.toLowerCase()}`} />}
      {shown.map((o) => (
        <label key={o.value} className="check">
          <input type="checkbox" checked={picked.includes(o.value)} onChange={() => onToggle(o.value)} />
          <span>{o.label}</span><span className="count">{o.count}</span>
        </label>
      ))}
      {long && find && shown.length === 0 && <p className="dim">No match.</p>}
    </details>
  );
}

export function Browse() {
  const search = useSearch();
  const params = new URLSearchParams(search);
  const [data, setData] = useState<Result | null>(null);
  // Scenes that have a shot-by-shot breakdown saved, with the number of shots where known.
  const [withCuts, setWithCuts] = useState<Record<string, number | null>>({});
  useEffect(() => { api<{ scenes: Record<string, number | null> }>('/api/cuts').then((r) => setWithCuts(r.scenes)).catch(() => {}); }, []);
  const [error, setError] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [panel, setPanel] = useState(false);
  const [typed, setTyped] = useState(params.get('q') ?? '');

  const change = (edit: (p: URLSearchParams) => void) => {
    const p = new URLSearchParams(location.search);
    edit(p);
    setLimit(PAGE);
    replaceSearch(p);
  };
  const toggle = (key: string, value: string) => change((p) => {
    const now = p.getAll(key);
    p.delete(key);
    for (const v of now.includes(value) ? now.filter((x) => x !== value) : [...now, value]) p.append(key, v);
  });
  const set = (key: string, value: string | null) => change((p) => (value ? p.set(key, value) : p.delete(key)));

  useEffect(() => {
    let gone = false;
    const p = new URLSearchParams(search);
    p.set('limit', String(limit));
    api<Result>(`/api/browse?${p}`).then((r) => { if (!gone) { setData(r); setError(''); } }).catch((e) => { if (!gone) setError((e as Error).message); });
    return () => { gone = true; };
  }, [search, limit]);

  // The search box waits for a pause in typing.
  useEffect(() => {
    if (typed === (new URLSearchParams(location.search).get('q') ?? '')) return;
    const t = setTimeout(() => set('q', typed.trim() || null), 300);
    return () => clearTimeout(t);
  }, [typed]);

  const budgetMin = Number(params.get('budget_min')) || 0;
  const budgetMax = params.get('budget_max') ? Number(params.get('budget_max')) : null;
  const budgetOn = budgetMin > 0 || budgetMax != null;
  const chips: { text: string; remove(): void }[] = [];
  for (const f of FACETS) {
    for (const v of params.getAll(f.key)) {
      const label = data?.facets[f.key]?.find((o) => o.value === v)?.label ?? v;
      chips.push({ text: f.key === 'violence' ? `Violence ${label}` : label, remove: () => toggle(f.key, v) });
    }
  }
  if (budgetOn) {
    chips.push({
      text: `Budget ${budgetMax == null ? `over ${dollars(budgetMin)}` : budgetMin > 0 ? `${dollars(budgetMin)} to ${dollars(budgetMax)}` : `under ${dollars(budgetMax)}`}${params.get('inflation') ? ', in today’s dollars' : ''}`,
      remove: () => change((p) => { p.delete('budget_min'); p.delete('budget_max'); }),
    });
  }
  if (params.get('year_from') || params.get('year_to')) {
    chips.push({ text: `Years ${params.get('year_from') ?? 'any'} to ${params.get('year_to') ?? 'any'}`, remove: () => change((p) => { p.delete('year_from'); p.delete('year_to'); }) });
  }
  const sort = params.get('sort') ?? 'newest';
  // Scene links carry the filters, so the screening room can play through the same set.
  const carry = (() => { const p = new URLSearchParams(search); p.delete('limit'); const s = p.toString(); return s ? `?${s}` : ''; })();

  return (
    <div className="browse">
      <aside className={`filters ${panel ? 'open' : ''}`} aria-label="Filters">
        <div className="filters-head">
          <h2>Filters</h2>
          <button type="button" className="only-phone" onClick={() => setPanel(false)}>Done</button>
        </div>
        {data && FACETS.slice(0, 2).map((f) => (
          <Facet key={f.key} title={f.title} options={data.facets[f.key]} picked={params.getAll(f.key)} open={!!f.open} onToggle={(v) => toggle(f.key, v)} />
        ))}
        <details className="facet" open>
          <summary>Budget{budgetOn && <span className="chip on">1</span>}</summary>
          <BudgetSlider min={budgetMin} max={budgetMax} onChange={(lo, hi) => change((p) => {
            if (lo > 0) p.set('budget_min', String(lo)); else p.delete('budget_min');
            if (hi != null) p.set('budget_max', String(hi)); else p.delete('budget_max');
          })} />
          <p className="dim small">Figures are in US dollars.</p>
          <label className="check">
            <input type="checkbox" checked={!!params.get('inflation')} onChange={(e) => set('inflation', e.target.checked ? '1' : null)} />
            <span>Adjust for inflation</span>
          </label>
          <label className="check">
            <input type="checkbox" checked={!!params.get('unknown')} disabled={!budgetOn} onChange={(e) => set('unknown', e.target.checked ? '1' : null)} />
            <span>Include films with unknown budget</span>{data && <span className="count">{budgetOn ? `+${data.unknown_budget}` : ''}</span>}
          </label>
        </details>
        {data && FACETS.slice(2).map((f) => (
          <Facet key={f.key} title={f.title} options={data.facets[f.key]} picked={params.getAll(f.key)} open={!!f.open} onToggle={(v) => toggle(f.key, v)} />
        ))}
        <details className="facet" open={!!(params.get('year_from') || params.get('year_to'))}>
          <summary>Year</summary>
          <div className="years">
            <input type="number" inputMode="numeric" placeholder="From" aria-label="From year" defaultValue={params.get('year_from') ?? ''} key={`f${params.get('year_from')}`}
              onBlur={(e) => set('year_from', e.target.value || null)} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
            <input type="number" inputMode="numeric" placeholder="To" aria-label="To year" defaultValue={params.get('year_to') ?? ''} key={`t${params.get('year_to')}`}
              onBlur={(e) => set('year_to', e.target.value || null)} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
          </div>
        </details>
      </aside>

      <section className="results">
        <div className="row">
          <input type="search" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Search scenes, films, directors and stunt credits" aria-label="Search" />
          <select value={sort} aria-label="Sort by" onChange={(e) => change((p) => {
            if (e.target.value === 'newest') p.delete('sort'); else p.set('sort', e.target.value);
            if (e.target.value === 'random') p.set('seed', Math.random().toString(36).slice(2, 8)); else p.delete('seed');
          })}>
            {SORTS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
          </select>
          <button type="button" className="only-phone" onClick={() => setPanel(true)}>Filters{chips.length > 0 && ` (${chips.length})`}</button>
        </div>
        {chips.length > 0 && (
          <div className="chips">
            {chips.map((c) => <button key={c.text} type="button" className="chip" onClick={c.remove} aria-label={`Remove filter: ${c.text}`}>{c.text} ×</button>)}
            <button type="button" className="chip" onClick={() => { setTyped(''); setLimit(PAGE); replaceSearch(new URLSearchParams()); }}>Clear all</button>
          </div>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        {chips.length === 0 && !typed && <FeaturedLists />}
        {!data ? <p className="dim">Loading…</p> : (
          <>
            <p className="dim" aria-live="polite">{data.total === 1 ? '1 scene' : `${data.total.toLocaleString('en-US')} scenes`}</p>
            {data.total === 0 && (
              <p className="dim">
                {chips.length || typed ? 'Nothing matches. Remove a filter to see more.' : 'No scenes yet. Team members add the first ones from the Team page.'}
              </p>
            )}
            <div className="cards">
              {data.scenes.map((s) => (
                <div key={s.id} className="card-wrap">
                  <a className="card" {...linkProps(`/scene/${s.id}${carry}`)}>
                    <div className="thumb">
                      {s.platform === 'youtube' && s.video_id && <img alt="" loading="lazy" onError={(e) => { e.currentTarget.style.display = 'none'; }} src={`https://i.ytimg.com/vi/${s.video_id}/hqdefault.jpg`} />}
                    </div>
                    <strong>{s.name}</strong>
                    <span className="dim">{s.title_name}{s.title_year ? ` (${s.title_year})` : ''}</span>
                    <span className="chips">
                      {s.primary_action && <span className="chip">{s.primary_action}</span>}
                      {s.violence_estimate && <span className="chip">Violence {s.violence_estimate}</span>}
                      {budgetOn && <span className="chip">{s.budget_usd == null ? 'Budget unknown' : dollars(s.budget_usd)}</span>}
                    </span>
                  </a>
                  {s.id in withCuts && <a className="chip cuts-badge" title="See this scene shot by shot" {...linkProps(`/cuts/${s.id}`)}>Cuts{withCuts[s.id] ? ` · ${withCuts[s.id]} shots` : ''}</a>}
                </div>
              ))}
            </div>
            {data.scenes.length < data.total && <button type="button" onClick={() => setLimit(limit + PAGE)}>Show more</button>}
          </>
        )}
      </section>
    </div>
  );
}
