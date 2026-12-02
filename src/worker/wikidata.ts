// Film details from Wikidata. Property ids below were checked against live responses on 2 December 2026.
const API = 'https://www.wikidata.org/w/api.php';
// Wikimedia refuses requests without a descriptive client name.
const HEADERS = { 'User-Agent': 'ActionEncyclopedia/1.0 (film catalogue)', Accept: 'application/json' };

const P = { instanceOf: 'P31', date: 'P577', genre: 'P136', country: 'P495', language: 'P364', director: 'P57', cost: 'P2130', pointInTime: 'P585' };
const KINDS: Record<string, 'film' | 'short_film' | 'show'> = { Q24862: 'short_film', Q5398426: 'show', Q11424: 'film' };
const CURRENCIES: Record<string, string> = {
  Q4917: 'USD', Q4916: 'EUR', Q25224: 'GBP', Q259502: 'AUD', Q1104069: 'CAD', Q8146: 'JPY', Q39099: 'CNY', Q80524: 'INR', Q31015: 'HKD',
};

export interface WikidataHit { id: string; label: string; description: string }
export interface TitleDetails {
  wikidata_id: string;
  kind: 'film' | 'short_film' | 'show';
  name: string;
  year: number | null;
  genres: string[];
  countries: string[];
  directors: string[];
  original_language: string | null;
  budget_amount: number | null;
  budget_currency: string | null;
  budget_year: number | null;
}

export class WikidataBusy extends Error {}

type Claim = { mainsnak: { datavalue?: { value: any } }; qualifiers?: Record<string, { datavalue?: { value: any } }[]> };
type Entity = { labels?: Record<string, { value: string }>; claims?: Record<string, Claim[]> };

async function call(params: Record<string, string>): Promise<any> {
  const res = await fetch(`${API}?${new URLSearchParams({ ...params, format: 'json' })}`, { headers: HEADERS });
  if (res.status === 429) throw new WikidataBusy('Wikidata is limiting requests. Wait a minute and try again.');
  if (!res.ok) throw new Error(`Wikidata answered ${res.status}.`);
  return res.json();
}

const values = (e: Entity, prop: string) => (e.claims?.[prop] ?? []).map((c) => c.mainsnak.datavalue?.value).filter((v) => v != null);
const ids = (e: Entity, prop: string): string[] => values(e, prop).map((v) => v.id).filter(Boolean);
const yearOf = (time: unknown) => (typeof time === 'string' ? Number(time.slice(1, 5)) || null : null);

export async function searchTitles(query: string): Promise<WikidataHit[]> {
  const data = await call({ action: 'wbsearchentities', search: query, language: 'en', type: 'item', limit: '8' });
  return (data.search ?? []).map((r: any) => ({ id: r.id, label: r.label ?? r.id, description: r.description ?? '' }));
}

/** Turns one Wikidata entity into title details. `labels` maps linked entity ids to their English names. */
export function parseTitle(id: string, e: Entity, labels: Record<string, string>): TitleDetails {
  const named = (prop: string) => ids(e, prop).map((q) => labels[q]).filter(Boolean);
  const years = values(e, P.date).map((v) => yearOf(v.time)).filter((y): y is number => !!y);
  const kindId = ids(e, P.instanceOf).find((q) => KINDS[q]);
  const cost = e.claims?.[P.cost]?.find((c) => c.mainsnak.datavalue?.value?.amount);
  const costValue = cost?.mainsnak.datavalue?.value;
  const unit = typeof costValue?.unit === 'string' ? costValue.unit.split('/').pop()! : '';
  return {
    wikidata_id: id,
    kind: kindId ? KINDS[kindId] : 'film',
    name: e.labels?.en?.value ?? id,
    year: years.length ? Math.min(...years) : null,
    genres: named(P.genre),
    countries: named(P.country),
    directors: named(P.director),
    original_language: named(P.language)[0] ?? null,
    budget_amount: costValue ? Number(costValue.amount) : null,
    budget_currency: costValue ? CURRENCIES[unit] ?? labels[unit] ?? null : null,
    budget_year: costValue ? yearOf(cost?.qualifiers?.[P.pointInTime]?.[0]?.datavalue?.value?.time) : null,
  };
}

export async function getTitle(id: string): Promise<TitleDetails | null> {
  if (!/^Q\d+$/.test(id)) return null;
  const data = await call({ action: 'wbgetentities', ids: id, props: 'claims|labels', languages: 'en' });
  const entity: Entity | undefined = data.entities?.[id];
  if (!entity?.claims) return null;

  const linked = new Set([P.genre, P.country, P.language, P.director].flatMap((p) => ids(entity, p)));
  const unit = entity.claims[P.cost]?.[0]?.mainsnak.datavalue?.value?.unit;
  if (typeof unit === 'string' && unit.includes('/entity/')) linked.add(unit.split('/').pop()!);

  const labels: Record<string, string> = {};
  const all = [...linked];
  for (let i = 0; i < all.length; i += 50) {
    const batch = await call({ action: 'wbgetentities', ids: all.slice(i, i + 50).join('|'), props: 'labels', languages: 'en' });
    for (const [q, ent] of Object.entries<Entity>(batch.entities ?? {})) {
      if (ent.labels?.en) labels[q] = ent.labels.en.value;
    }
  }
  return parseTitle(id, entity, labels);
}
