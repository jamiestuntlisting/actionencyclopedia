// The browse page: search, filters with counts, sorting, and the order scenes play in.
// The whole published catalogue is read and filtered in memory. That keeps the counts beside each filter
// simple and exact, and is fine up to some thousands of scenes.
import { Hono } from 'hono';
import type { AppEnv, Env } from './env';
import { listPlayOrder } from './lists';

interface Item {
  id: string; name: string; created_at: number; violence: number | null;
  title_name: string; year: number | null; primary_action: string | null;
  platform: string | null; video_id: string | null;
  budget_status: string; usd: number | null; usd_today: number | null; rating: number | null;
  /** The values this scene has under each filter. */
  has: Record<string, string[]>;
  words: string;
}

/** Filters where several choices widen the results. */
export const FACETS = ['action', 'style', 'genre', 'director', 'stunt', 'fight', 'second', 'country', 'language', 'decade', 'violence'] as const;
const SORTS = ['newest', 'rated', 'most_violent', 'least_violent', 'budget_low', 'year', 'random'];

export interface Query {
  q: string; picks: Record<string, string[]>;
  yearFrom: number | null; yearTo: number | null;
  budgetMin: number | null; budgetMax: number | null; inflation: boolean; unknown: boolean;
  sort: string; seed: string;
}

export function parseQuery(p: URLSearchParams): Query {
  const n = (k: string) => (p.get(k) && Number.isFinite(Number(p.get(k))) ? Number(p.get(k)) : null);
  const budgetMin = n('budget_min');
  return {
    q: (p.get('q') ?? '').trim().slice(0, 100),
    picks: Object.fromEntries(FACETS.map((f) => [f, [...new Set(p.getAll(f).filter(Boolean))].slice(0, 50)])),
    yearFrom: n('year_from'), yearTo: n('year_to'),
    budgetMin: budgetMin && budgetMin > 0 ? budgetMin : null, budgetMax: n('budget_max'),
    inflation: p.get('inflation') === '1', unknown: p.get('unknown') === '1',
    sort: SORTS.includes(p.get('sort') ?? '') ? p.get('sort')! : 'newest',
    seed: (p.get('seed') ?? '').slice(0, 20),
  };
}

/** Turns a budget into US dollars of its own year and of the latest year in the inflation table. */
export function makeConverter(cpi: Map<number, number>, rates: Map<string, Map<number, number>>) {
  const years = [...cpi.keys()].sort((a, b) => a - b);
  const latest = years[years.length - 1];
  const nearest = (m: Map<number, number>, year: number) => {
    let best: number | null = null;
    for (const y of m.keys()) if (best === null || Math.abs(y - year) < Math.abs(best - year)) best = y;
    return best === null ? null : m.get(best)!;
  };
  return (amount: number | null, currency: string | null, year: number | null) => {
    if (amount == null || amount < 0) return { usd: null, usd_today: null };
    const cur = (currency ?? 'USD').toUpperCase();
    let rate: number | null = 1;
    if (cur !== 'USD') rate = rates.has(cur) && year ? nearest(rates.get(cur)!, year) : null;
    if (rate == null) return { usd: null, usd_today: null };
    const usd = amount * rate;
    const then = year && years.length ? nearest(cpi, Math.max(years[0], Math.min(latest, year))) : null;
    return { usd, usd_today: then ? (usd * cpi.get(latest)!) / then : usd };
  };
}

async function loadItems(env: Env): Promise<{ items: Item[]; tagNames: Map<string, string> }> {
  const db = env.DB;
  const [scenes, sceneTags, genres, countries, directors, ratings, votes, tags, cpiRows, rateRows] = await db.batch([
    db.prepare(
      `SELECT s.id, s.name, s.created_at, s.violence_estimate, s.episode_director, s.title_id, s.primary_action_tag_id,
              t.name AS title_name, t.year, t.original_language, t.stunt_coordinator, t.fight_choreographer, t.second_unit_director,
              t.budget_amount, t.budget_currency, t.budget_year, t.budget_status, u.platform, u.video_id
       FROM scenes s JOIN titles t ON t.id = s.title_id
       LEFT JOIN uploads u ON u.id = (SELECT id FROM uploads WHERE scene_id = s.id AND playable = 1 ORDER BY rank LIMIT 1)
       WHERE s.status = 'published' AND u.id IS NOT NULL`,
    ),
    // The collector's action types count for filtering even before people have confirmed them.
    db.prepare("SELECT scene_id AS k, tag_id AS v FROM scene_tags WHERE state IN ('published', 'suggested')"),
    db.prepare('SELECT title_id AS k, genre AS v FROM title_genres'),
    db.prepare('SELECT title_id AS k, country AS v FROM title_countries'),
    db.prepare('SELECT title_id AS k, director AS v FROM title_directors'),
    db.prepare("SELECT scene_id AS k, AVG(score) AS v FROM ratings WHERE scale = 'overall' GROUP BY scene_id"),
    db.prepare("SELECT scene_id AS k, AVG(score) AS v FROM ratings WHERE scale = 'violence' GROUP BY scene_id"),
    db.prepare('SELECT id, kind, name FROM tags'),
    db.prepare('SELECT year, us_cpi FROM inflation'),
    db.prepare('SELECT year, currency, usd_rate FROM exchange_rates'),
  ]);
  const group = (rows: unknown[]) => {
    const m = new Map<string, string[]>();
    for (const r of rows as { k: string; v: string }[]) m.set(r.k, [...(m.get(r.k) ?? []), r.v]);
    return m;
  };
  const byScene = group(sceneTags.results), g = group(genres.results), co = group(countries.results), d = group(directors.results);
  const rating = new Map((ratings.results as { k: string; v: number }[]).map((r) => [r.k, r.v]));
  // Once anyone has voted on violence, their average replaces the starting estimate.
  const voted = new Map((votes.results as { k: string; v: number }[]).map((r) => [r.k, Math.round(r.v)]));
  const tagRows = tags.results as { id: string; kind: string; name: string }[];
  const tagNames = new Map(tagRows.map((t) => [t.id, t.name]));
  const tagKind = new Map(tagRows.map((t) => [t.id, t.kind]));
  const rates = new Map<string, Map<number, number>>();
  for (const r of rateRows.results as { year: number; currency: string; usd_rate: number }[]) {
    if (!rates.has(r.currency)) rates.set(r.currency, new Map());
    rates.get(r.currency)!.set(r.year, r.usd_rate);
  }
  const convert = makeConverter(new Map((cpiRows.results as { year: number; us_cpi: number }[]).map((r) => [r.year, r.us_cpi])), rates);
  const one = (v: unknown) => (typeof v === 'string' && v ? [v] : []);

  const items = (scenes.results as Record<string, any>[]).map((s): Item => {
    s.violence_estimate = voted.get(s.id) ?? s.violence_estimate;
    const mine = byScene.get(s.id) ?? [];
    const dirs = [...new Set([...(d.get(s.title_id) ?? []), ...one(s.episode_director)])];
    const has = {
      action: mine.filter((t) => tagKind.get(t) === 'action_type'),
      style: mine.filter((t) => tagKind.get(t) === 'style'),
      genre: g.get(s.title_id) ?? [], director: dirs, country: co.get(s.title_id) ?? [],
      stunt: one(s.stunt_coordinator), fight: one(s.fight_choreographer), second: one(s.second_unit_director),
      language: one(s.original_language),
      decade: s.year ? [`${Math.floor(s.year / 10) * 10}`] : [],
      violence: s.violence_estimate ? [`${s.violence_estimate}`] : [],
    };
    const known = s.budget_status !== 'unknown' && s.budget_amount != null;
    return {
      id: s.id, name: s.name, created_at: s.created_at, violence: s.violence_estimate, title_name: s.title_name, year: s.year,
      primary_action: tagNames.get(s.primary_action_tag_id) ?? null, platform: s.platform, video_id: s.video_id,
      budget_status: s.budget_status, rating: rating.get(s.id) ?? null,
      ...(known ? convert(s.budget_amount, s.budget_currency, s.budget_year ?? s.year) : { usd: null, usd_today: null }),
      has,
      words: [s.name, s.title_name, ...dirs, ...has.stunt, ...has.fight, ...has.second].join(' ').toLowerCase(),
    };
  });
  return { items, tagNames };
}

type Test = { key: string; test: (i: Item) => boolean };

function tests(q: Query): Test[] {
  const out: Test[] = [];
  const words = q.q.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length) out.push({ key: 'q', test: (i) => words.every((w) => i.words.includes(w)) });
  for (const f of FACETS) {
    const want = q.picks[f];
    if (want.length) out.push({ key: f, test: (i) => i.has[f].some((v) => want.includes(v)) });
  }
  if (q.yearFrom != null || q.yearTo != null) {
    out.push({ key: 'year', test: (i) => i.year != null && i.year >= (q.yearFrom ?? -Infinity) && i.year <= (q.yearTo ?? Infinity) });
  }
  return out;
}

const budgetOf = (i: Item, q: Query) => (q.inflation ? i.usd_today : i.usd);
const budgetOn = (q: Query) => q.budgetMin != null || q.budgetMax != null;
const inBudget = (i: Item, q: Query) => {
  const b = budgetOf(i, q);
  return b != null && b >= (q.budgetMin ?? 0) && b <= (q.budgetMax ?? Infinity);
};

/** A small, stable hash so "random" keeps its order while someone plays through it. */
function hash(s: string) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

function sorted(items: Item[], q: Query): Item[] {
  const last = (v: number | null, dir: 1 | -1) => (v == null ? Infinity : v * dir);
  const key: Record<string, (i: Item) => number> = {
    newest: (i) => -i.created_at,
    rated: (i) => last(i.rating, -1),
    most_violent: (i) => last(i.violence, -1),
    least_violent: (i) => last(i.violence, 1),
    budget_low: (i) => last(budgetOf(i, q), 1),
    year: (i) => last(i.year, -1),
    random: (i) => hash(i.id + q.seed),
  };
  const k = key[q.sort];
  return [...items].sort((a, b) => k(a) - k(b) || b.created_at - a.created_at || (a.id < b.id ? -1 : 1));
}

function run(all: Item[], q: Query) {
  const ts = tests(q);
  const pass = (i: Item, skip?: string) => ts.every((t) => t.key === skip || t.test(i));
  const budget = (i: Item) => !budgetOn(q) || inBudget(i, q) || (q.unknown && budgetOf(i, q) == null);
  const matched = sorted(all.filter((i) => pass(i) && budget(i)), q);
  return { ts, pass, budget, matched };
}

const money = (n: number) =>
  n >= 1e6 ? `$${+(n / 1e6).toFixed(1)} million` : n >= 1000 ? `$${Math.round(n / 1000)},000` : `$${Math.round(n)}`;

/** A short name for a filtered set, such as "Car chase, under $1 million". */
export function describe(q: Query, tagNames: Map<string, string>): string {
  const parts: string[] = [];
  if (q.q) parts.push(`“${q.q}”`);
  for (const f of FACETS) {
    for (const v of q.picks[f]) {
      parts.push(f === 'action' || f === 'style' ? tagNames.get(v) ?? v : f === 'decade' ? `${v}s` : f === 'violence' ? `violence ${v}` : v);
    }
  }
  if (q.yearFrom != null || q.yearTo != null) parts.push(`${q.yearFrom ?? 'up'} to ${q.yearTo ?? 'now'}`);
  if (q.budgetMin != null && q.budgetMax != null) parts.push(`${money(q.budgetMin)} to ${money(q.budgetMax)}`);
  else if (q.budgetMax != null) parts.push(`under ${money(q.budgetMax)}`);
  else if (q.budgetMin != null) parts.push(`over ${money(q.budgetMin)}`);
  if (!parts.length) return 'All scenes';
  return parts.length > 3 ? `${parts.slice(0, 3).join(', ')} and ${parts.length - 3} more` : parts.join(', ');
}

export const browse = new Hono<AppEnv>();

browse.get('/browse', async (c) => {
  const params = new URL(c.req.url).searchParams;
  const q = parseQuery(params);
  const limit = Math.max(1, Math.min(480, Number(params.get('limit')) || 48));
  const { items, tagNames } = await loadItems(c.env);
  const { pass, budget, matched } = run(items, q);

  // Each filter's counts come from the scenes that pass every *other* filter, so the numbers show what a click would give.
  const facets: Record<string, { value: string; label: string; count: number }[]> = {};
  for (const f of FACETS) {
    const counts = new Map<string, number>();
    for (const i of items) if (pass(i, f) && budget(i)) for (const v of i.has[f]) counts.set(v, (counts.get(v) ?? 0) + 1);
    for (const v of q.picks[f]) if (!counts.has(v)) counts.set(v, 0);
    facets[f] = [...counts].map(([value, count]) => ({
      value, count,
      label: f === 'action' || f === 'style' ? tagNames.get(value) ?? value : f === 'decade' ? `${value}s` : value,
    })).sort((a, b) => (f === 'decade' || f === 'violence' ? a.value.localeCompare(b.value) : b.count - a.count || a.label.localeCompare(b.label)));
  }
  const others = items.filter((i) => pass(i));
  return c.json({
    total: matched.length,
    label: describe(q, tagNames),
    scenes: matched.slice(0, limit).map((i) => ({
      id: i.id, name: i.name, title_name: i.title_name, title_year: i.year, primary_action: i.primary_action,
      violence_estimate: i.violence, platform: i.platform, video_id: i.video_id,
      budget_usd: budgetOf(i, q) == null ? null : Math.round(budgetOf(i, q)!),
    })),
    facets,
    // What the "Include films with unknown budget" box would add while the slider is in use.
    unknown_budget: others.filter((i) => budgetOf(i, q) == null).length,
    known_budget: others.filter((i) => budgetOf(i, q) != null).length,
  });
});

/** Where a scene sits in a filtered, sorted set, and which scene plays after it. The set wraps round. */
browse.get('/browse/next', async (c) => {
  const params = new URL(c.req.url).searchParams;
  const q = parseQuery(params);
  let ids: string[], label: string;
  if (params.get('list')) {
    // Playing a list: its own order, not the browse page's.
    const list = await listPlayOrder(c.env, c.get('user'), params.get('list')!);
    if (!list) return c.json({ error: 'This list is private or does not exist.' }, 404);
    ({ ids, name: label } = list);
  } else {
    const { items, tagNames } = await loadItems(c.env);
    ids = run(items, q).matched.map((i) => i.id);
    label = describe(q, tagNames);
  }
  const at = ids.indexOf(params.get('from') ?? '');
  const next = ids.length > 1 || (at === -1 && ids.length) ? ids[(at + 1) % ids.length] : null;
  return c.json({ id: next, position: at === -1 ? null : at + 1, total: ids.length, label });
});
