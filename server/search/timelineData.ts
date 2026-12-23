/**
 * Timeline enrichment: structured dated facts + organization affiliations.
 *
 * Generic by design — everything is driven by whatever entity/profiles a
 * trace corroborates. No person-specific logic anywhere: a data-rich public
 * figure yields birth/education/career/award events and a ring of company
 * nodes; a sparse seed yields nothing extra and no junk.
 *
 * Sources (all fixed public hosts, keyless, no login):
 *  - Wikidata API: dated statements (birth/death, positions, employers,
 *    education, awards, memberships, ownership) + organization inception
 *    and founder checks for affiliated orgs.
 *  - Wikipedia API: article creation date for the matched entity's article.
 *  - Wayback CDX: first capture of corroborated profile URLs / seed domain.
 *
 * Every event carries a real source date and provenance. Dates are never
 * inferred from prose here.
 */
import type {
  OrganizationEntity,
  TimelineEvent,
  TimelineEventCategory,
  WikidataPhysicalFacts,
} from '../../src/types/persontrace';
import { COVERAGE_USER_AGENT } from './coverage';

export interface TimelineDataOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  now?: Date;
}

const WIKIDATA_API = 'https://www.wikidata.org/w/api.php';
const ENWIKI_API = 'https://en.wikipedia.org/w/api.php';
const WAYBACK_CDX = 'https://web.archive.org/cdx/search/cdx';

async function fetchJson(
  url: string,
  opts: TimelineDataOptions,
  timeoutMs: number
): Promise<unknown | null> {
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const resp = await fetchImpl(url, {
      headers: { 'User-Agent': COVERAGE_USER_AGENT, Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!resp.ok) return null;
    const text = await resp.text();
    if (text.length > 2_500_000) return null;
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------------------------------------------------------
// Wikidata time values
// ---------------------------------------------------------------------------

export interface ParsedWikidataTime {
  date: string; // YYYY-MM-DD
  precision: 'day' | 'month' | 'year';
}

/** Parse a Wikidata time datavalue. Precision < year (decade+) is rejected. */
export function parseWikidataTime(value: unknown): ParsedWikidataTime | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  const time = typeof v.time === 'string' ? v.time : '';
  const precision = typeof v.precision === 'number' ? v.precision : 11;
  const m = time.match(/^([+-])(\d{4,})-(\d{2})-(\d{2})T/);
  if (!m || m[1] === '-') return null;
  const year = Number(m[2]);
  if (!Number.isFinite(year) || year < 1000 || year > 2100) return null;
  const month = Math.min(12, Math.max(1, Number(m[3]) || 1));
  const day = Math.min(31, Math.max(1, Number(m[4]) || 1));
  const pad = (n: number) => String(n).padStart(2, '0');
  if (precision >= 11) return { date: `${year}-${pad(month)}-${pad(day)}`, precision: 'day' };
  if (precision === 10) return { date: `${year}-${pad(month)}-01`, precision: 'month' };
  if (precision === 9) return { date: `${year}-01-01`, precision: 'year' };
  return null;
}

type Claim = Record<string, unknown>;

function claimValueId(claim: Claim): string | null {
  const snak = claim.mainsnak as Record<string, unknown> | undefined;
  const dv = snak?.datavalue as Record<string, unknown> | undefined;
  const val = dv?.value as Record<string, unknown> | undefined;
  return typeof val?.id === 'string' ? val.id : null;
}

function claimTime(claim: Claim): ParsedWikidataTime | null {
  const snak = claim.mainsnak as Record<string, unknown> | undefined;
  const dv = snak?.datavalue as Record<string, unknown> | undefined;
  return parseWikidataTime(dv?.value);
}

function qualifierTimes(claim: Claim, prop: string): ParsedWikidataTime[] {
  const quals = claim.qualifiers as Record<string, unknown[]> | undefined;
  const list = quals?.[prop] || [];
  const out: ParsedWikidataTime[] = [];
  for (const q of list) {
    const dv = (q as Record<string, unknown>)?.datavalue as Record<string, unknown> | undefined;
    const parsed = parseWikidataTime(dv?.value);
    if (parsed) out.push(parsed);
  }
  return out;
}

function qualifierIds(claim: Claim, prop: string): string[] {
  const quals = claim.qualifiers as Record<string, unknown[]> | undefined;
  const out: string[] = [];
  for (const q of quals?.[prop] || []) {
    const dv = (q as Record<string, unknown>)?.datavalue as Record<string, unknown> | undefined;
    const val = dv?.value as Record<string, unknown> | undefined;
    if (typeof val?.id === 'string') out.push(val.id);
  }
  return out;
}

function isDeprecated(claim: Claim): boolean {
  return claim.rank === 'deprecated';
}

// ---------------------------------------------------------------------------
// Entity matching
// ---------------------------------------------------------------------------

export interface WikidataEntityRef {
  id: string;
  label: string;
  description?: string;
}

function normalizeName(name: string): string {
  return (name || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Pick the entity that is (a) a human (P31 = Q5) and (b) label/alias-matches
 * the seed name. Exact normalized label match wins; otherwise a human whose
 * label contains all seed tokens. Anything else is not a confident match and
 * yields no timeline/org data — better empty than wrong-person facts.
 */
export function pickHumanEntity(
  seedName: string,
  candidates: Array<{
    id: string;
    label: string;
    aliases?: string[];
    isHuman: boolean;
    sitelinkCount?: number;
  }>
): { id: string; label: string; confidence: number } | null {
  const seed = normalizeName(seedName);
  if (!seed) return null;
  const seedTokens = seed.split(' ').filter((t) => t.length >= 2);
  let best: { id: string; label: string; confidence: number; score: number } | null = null;
  for (const c of candidates) {
    if (!c.isHuman) continue;
    const names = [c.label, ...(c.aliases || [])].map(normalizeName).filter(Boolean);
    let score = 0;
    let confidence = 0;
    if (names.includes(seed)) {
      score = 100;
      confidence = 92;
    } else if (
      seedTokens.length >= 2 &&
      names.some((n) => seedTokens.every((t) => n.split(' ').includes(t)))
    ) {
      score = 70;
      confidence = 78;
    } else {
      continue;
    }
    score += Math.min(20, (c.sitelinkCount || 0) / 10);
    if (!best || score > best.score) best = { id: c.id, label: c.label, confidence, score };
  }
  return best ? { id: best.id, label: best.label, confidence: best.confidence } : null;
}

// ---------------------------------------------------------------------------
// Statement -> event / organization extraction (pure, fixture-testable)
// ---------------------------------------------------------------------------

export interface WikidataTimelineResult {
  entityId: string;
  entityLabel: string;
  confidence: number;
  events: Array<Omit<TimelineEvent, 'id'>>;
  organizations: OrganizationEntity[];
  /** Org QIDs worth a follow-up fetch (inception/founder/aliases). */
  orgIdsToEnrich: string[];
  enwikiTitle?: string;
  /** Height/birth/eye/hair facts for photo-appearance cross-checks. */
  physicalFacts?: WikidataPhysicalFacts;
}

/**
 * Structured physical facts for photo cross-checks: height (P2048), birth
 * date (P569), eye color (P1340), hair color (P1884). Only from the same
 * confidently matched human entity as the timeline — never a namesake.
 */
export function extractPhysicalFacts(
  entityId: string,
  entityLabel: string,
  claims: Record<string, Claim[]>,
  labels: Map<string, string>
): WikidataPhysicalFacts {
  const facts: WikidataPhysicalFacts = {
    entityId,
    entityLabel,
    sourceUrl: `https://www.wikidata.org/wiki/${entityId}`,
  };
  for (const claim of claims.P569 || []) {
    if (isDeprecated(claim)) continue;
    const t = claimTime(claim);
    if (t) {
      facts.birthDate = t.date;
      break;
    }
  }
  for (const claim of claims.P2048 || []) {
    if (isDeprecated(claim)) continue;
    const snak = claim.mainsnak as Record<string, unknown> | undefined;
    const dv = snak?.datavalue as Record<string, unknown> | undefined;
    const val = dv?.value as Record<string, unknown> | undefined;
    const amount = typeof val?.amount === 'string' ? Number(val.amount) : NaN;
    const unit = typeof val?.unit === 'string' ? val.unit.split('/').pop() : '';
    if (!Number.isFinite(amount) || amount <= 0) continue;
    // Q11573 metre, Q174728 centimetre, Q3710 foot, Q218593 inch.
    const cm =
      unit === 'Q11573' ? amount * 100
      : unit === 'Q174728' ? amount
      : unit === 'Q3710' ? amount * 30.48
      : unit === 'Q218593' ? amount * 2.54
      : amount <= 3 ? amount * 100 // unitless small value: metres
      : amount;
    if (cm >= 100 && cm <= 250) {
      facts.heightCm = Math.round(cm);
      break;
    }
  }
  const firstLabel = (prop: string): string | undefined => {
    for (const claim of claims[prop] || []) {
      if (isDeprecated(claim)) continue;
      const id = claimValueId(claim);
      const label = id ? labels.get(id) : undefined;
      if (label) return label;
    }
    return undefined;
  };
  facts.eyeColor = firstLabel('P1340');
  facts.hairColor = firstLabel('P1884');
  return facts;
}

interface PropertyRule {
  category: TimelineEventCategory;
  importance: number;
  /** Label template; {value} = referenced entity label. */
  label: string;
  /** Organization relation produced by this property, if any. */
  orgRelation?: string;
  orgRelationLabel?: string;
}

/**
 * Whitelisted dated properties. Deliberately excludes residence, family,
 * and other personal-life properties — public/professional footprint only.
 */
const DATED_PROPERTIES: Record<string, PropertyRule> = {
  P569: { category: 'life_event', importance: 100, label: 'Born' },
  P570: { category: 'life_event', importance: 100, label: 'Died' },
  P108: {
    category: 'career', importance: 88, label: 'Joined {value}',
    orgRelation: 'employer', orgRelationLabel: 'Employed by',
  },
  P1830: {
    category: 'career', importance: 90, label: 'Owner of {value}',
    orgRelation: 'owner', orgRelationLabel: 'Owner of',
  },
  P463: {
    category: 'career', importance: 66, label: 'Member of {value}',
    orgRelation: 'member', orgRelationLabel: 'Member of',
  },
  P102: {
    category: 'career', importance: 60, label: 'Member of {value}',
    orgRelation: 'member', orgRelationLabel: 'Member of',
  },
  P54: {
    category: 'career', importance: 78, label: 'Joined {value}',
    orgRelation: 'member', orgRelationLabel: 'Played for',
  },
  P69: {
    category: 'life_event', importance: 80, label: 'Studied at {value}',
    orgRelation: 'educated_at', orgRelationLabel: 'Studied at',
  },
  P166: { category: 'career', importance: 72, label: 'Award: {value}' },
  P800: { category: 'career', importance: 76, label: 'Notable work: {value}' },
  P1050: { category: 'career', importance: 64, label: 'Medical condition disclosed: {value}' },
};

const MAX_ORGS = 14;

/**
 * Extract events + organizations from one entity's claims. `labels` maps
 * referenced QIDs to English labels (resolved by the caller in one batch).
 */
export function extractWikidataTimeline(
  entityId: string,
  entityLabel: string,
  claims: Record<string, Claim[]>,
  labels: Map<string, string>,
  confidence = 92
): WikidataTimelineResult {
  const sourceUrl = `https://www.wikidata.org/wiki/${entityId}`;
  const events: Array<Omit<TimelineEvent, 'id'>> = [];
  const orgs = new Map<string, OrganizationEntity>();
  const nowYear = new Date().getFullYear();

  const pushEvent = (ev: Omit<TimelineEvent, 'id'>) => {
    const year = Number(ev.date.slice(0, 4));
    if (!Number.isFinite(year) || year > nowYear + 1) return;
    events.push(ev);
  };

  const upsertOrg = (org: OrganizationEntity) => {
    const existing = orgs.get(org.id);
    if (!existing) {
      orgs.set(org.id, org);
      return;
    }
    // Keep the strongest relation; fill in dates from either record.
    const rank = (r: string) =>
      r === 'founded' ? 5 : r === 'owner' ? 4 : r === 'position' ? 3 : r === 'employer' ? 2 : 1;
    const winner = rank(org.relation) > rank(existing.relation) ? org : existing;
    const loser = winner === org ? existing : org;
    orgs.set(org.id, {
      ...winner,
      startDate: winner.startDate || loser.startDate,
      endDate: winner.endDate || loser.endDate,
      confidence: Math.max(winner.confidence, loser.confidence),
    });
  };

  for (const [prop, rule] of Object.entries(DATED_PROPERTIES)) {
    if (prop === 'P1050') continue; // health data: never surface
    for (const claim of claims[prop] || []) {
      if (isDeprecated(claim)) continue;
      const valueId = claimValueId(claim);
      const valueLabel = valueId ? labels.get(valueId) : undefined;
      const starts = qualifierTimes(claim, 'P580');
      const ends = qualifierTimes(claim, 'P582');
      const points = qualifierTimes(claim, 'P585');
      const ownTime = claimTime(claim);
      const when = ownTime || starts[0] || points[0] || ends[0];
      const isEndOnly = !ownTime && !starts[0] && !points[0] && Boolean(ends[0]);

      if (rule.orgRelation && valueId && valueLabel) {
        upsertOrg({
          id: `org:${valueId}`,
          name: valueLabel,
          relation: rule.orgRelation,
          relationLabel: rule.orgRelationLabel || rule.orgRelation,
          startDate: starts[0]?.date,
          endDate: ends[0]?.date,
          sourceUrl: `https://www.wikidata.org/wiki/${valueId}`,
          source: 'Wikidata',
          confidence,
          wikidataId: valueId,
        });
      }
      if (!when) continue;
      if (rule.label.includes('{value}') && !valueLabel) continue;
      const baseLabel = rule.label.replace('{value}', valueLabel || '');
      pushEvent({
        date: when.date,
        precision: when.precision,
        category: rule.category,
        label: isEndOnly ? baseLabel.replace(/^Joined /, 'Left ').replace(/^Studied at /, 'Left ') : baseLabel,
        sourceUrl,
        confidence,
        importance: rule.importance,
        source: 'Wikidata',
        endDate: starts[0] && ends[0] ? ends[0].date : undefined,
      });
      // Separate end event for long ranges (role held for years).
      if (starts[0] && ends[0] && valueLabel && (prop === 'P108' || prop === 'P69' || prop === 'P54')) {
        pushEvent({
          date: ends[0].date,
          precision: ends[0].precision,
          category: rule.category,
          label: prop === 'P69' ? `Left ${valueLabel}` : `Left ${valueLabel}`,
          sourceUrl,
          confidence,
          importance: Math.max(40, rule.importance - 18),
          source: 'Wikidata',
        });
      }
    }
  }

  // Positions held (P39): value is the role, employer is a qualifier.
  for (const claim of claims.P39 || []) {
    if (isDeprecated(claim)) continue;
    const roleId = claimValueId(claim);
    const roleLabel = roleId ? labels.get(roleId) : undefined;
    if (!roleLabel) continue;
    const orgIds = qualifierIds(claim, 'P108');
    const orgId = orgIds[0];
    const orgLabel = orgId ? labels.get(orgId) : undefined;
    const starts = qualifierTimes(claim, 'P580');
    const ends = qualifierTimes(claim, 'P582');
    const when = starts[0] || ends[0];
    const label = orgLabel ? `${capitalize(roleLabel)} of ${orgLabel}` : capitalize(roleLabel);
    if (orgId && orgLabel) {
      upsertOrg({
        id: `org:${orgId}`,
        name: orgLabel,
        relation: 'position',
        relationLabel: label,
        startDate: starts[0]?.date,
        endDate: ends[0]?.date,
        sourceUrl: `https://www.wikidata.org/wiki/${orgId}`,
        source: 'Wikidata',
        confidence,
        wikidataId: orgId,
      });
    }
    if (when) {
      pushEvent({
        date: when.date,
        precision: when.precision,
        category: 'career',
        label: starts[0] ? `Became ${label}` : `Left role: ${label}`,
        sourceUrl,
        confidence,
        importance: 92,
        source: 'Wikidata',
        endDate: starts[0] && ends[0] ? ends[0].date : undefined,
      });
    }
  }

  const rank = (r: string) =>
    r === 'founded' ? 5 : r === 'owner' ? 4 : r === 'position' ? 3 : r === 'employer' ? 2 : 1;
  const organizations = Array.from(orgs.values())
    .sort((a, b) =>
      rank(b.relation) - rank(a.relation) ||
      (a.startDate || '9999').localeCompare(b.startDate || '9999'))
    .slice(0, MAX_ORGS);
  return {
    entityId,
    entityLabel,
    confidence,
    events,
    organizations,
    orgIdsToEnrich: organizations.map((o) => o.wikidataId!).filter(Boolean),
    physicalFacts: extractPhysicalFacts(entityId, entityLabel, claims, labels),
  };
}

function capitalize(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

/**
 * Enrich orgs with their own entity data: inception date (P571) becomes a
 * "Founded {org}" timeline event when the person is a recorded founder
 * (P112) — relation upgrades to founded — and aliases help dedupe against
 * candidate employer signals ("Space Exploration Technologies" = SpaceX).
 */
export function enrichOrganizations(
  result: WikidataTimelineResult,
  orgEntities: Map<string, { label?: string; aliases?: string[]; claims: Record<string, Claim[]> }>
): WikidataTimelineResult {
  const events = [...result.events];
  const organizations = result.organizations.map((org) => {
    const ent = org.wikidataId ? orgEntities.get(org.wikidataId) : undefined;
    if (!ent) return org;
    const founders = (ent.claims.P112 || []).map(claimValueId).filter(Boolean);
    const isFounder = founders.includes(result.entityId);
    const inception = (ent.claims.P571 || []).map(claimTime).find(Boolean);
    const next: OrganizationEntity = {
      ...org,
      aliases: ent.aliases?.slice(0, 6),
      relation: isFounder ? 'founded' : org.relation,
      relationLabel: isFounder ? 'Founded' : org.relationLabel,
      startDate: org.startDate || inception?.date,
    };
    if (inception && (isFounder || org.relation === 'owner')) {
      events.push({
        date: inception.date,
        precision: inception.precision,
        category: 'career',
        label: `${org.name} founded`,
        sourceUrl: org.sourceUrl,
        confidence: result.confidence,
        importance: 94,
        source: 'Wikidata',
      });
    }
    return next;
  });
  return { ...result, events, organizations };
}

// ---------------------------------------------------------------------------
// Live lookup
// ---------------------------------------------------------------------------

async function wbGetEntities(
  ids: string[],
  props: string,
  opts: TimelineDataOptions,
  timeoutMs: number
): Promise<Record<string, Record<string, unknown>>> {
  if (!ids.length) return {};
  const url =
    `${WIKIDATA_API}?action=wbgetentities&ids=${ids.slice(0, 50).join('|')}` +
    `&props=${props}&languages=en&format=json`;
  const data = (await fetchJson(url, opts, timeoutMs)) as {
    entities?: Record<string, Record<string, unknown>>;
  } | null;
  return data?.entities || {};
}

function entityLabel(ent: Record<string, unknown>): string {
  const labels = ent.labels as Record<string, { value?: string }> | undefined;
  return labels?.en?.value || '';
}
function entityAliases(ent: Record<string, unknown>): string[] {
  const aliases = ent.aliases as Record<string, Array<{ value?: string }>> | undefined;
  return (aliases?.en || []).map((a) => a.value || '').filter(Boolean);
}
function entityClaims(ent: Record<string, unknown>): Record<string, Claim[]> {
  return (ent.claims as Record<string, Claim[]>) || {};
}
function isHuman(ent: Record<string, unknown>): boolean {
  return (entityClaims(ent).P31 || []).some((c) => claimValueId(c) === 'Q5');
}

/** Referenced QIDs across the properties we read (for one label batch). */
function referencedIds(claims: Record<string, Claim[]>): string[] {
  const ids = new Set<string>();
  // Eye/hair color first so the 50-label cap can't starve cross-check facts.
  const props = ['P1340', 'P1884', ...Object.keys(DATED_PROPERTIES), 'P39'];
  for (const prop of props) {
    for (const claim of claims[prop] || []) {
      const id = claimValueId(claim);
      if (id) ids.add(id);
      for (const qid of qualifierIds(claim, 'P108')) ids.add(qid);
    }
  }
  return Array.from(ids).slice(0, 50);
}

/** Inception + founder for org QIDs via one SPARQL query (fixed host).
 * Full-claims fetches for big orgs are megabytes; this stays tiny. */
export async function fetchOrgInceptionAndFounders(
  orgIds: string[],
  options: TimelineDataOptions = {},
  timeoutMs = 5000
): Promise<Map<string, { inception?: ParsedWikidataTime; founders: string[] }>> {
  const out = new Map<string, { inception?: ParsedWikidataTime; founders: string[] }>();
  const ids = orgIds.filter((id) => /^Q\d+$/.test(id)).slice(0, 20);
  if (!ids.length) return out;
  const query =
    `SELECT ?org ?inception ?founder WHERE { VALUES ?org { ${ids.map((id) => `wd:${id}`).join(' ')} } ` +
    `OPTIONAL { ?org wdt:P571 ?inception } OPTIONAL { ?org wdt:P112 ?founder } }`;
  const data = (await fetchJson(
    `https://query.wikidata.org/sparql?query=${encodeURIComponent(query)}&format=json`,
    options,
    timeoutMs
  )) as { results?: { bindings?: Array<Record<string, { value?: string }>> } } | null;
  for (const row of data?.results?.bindings || []) {
    const orgUri = row.org?.value || '';
    const id = orgUri.split('/').pop() || '';
    if (!/^Q\d+$/.test(id)) continue;
    const entry = out.get(id) || { founders: [] };
    if (row.inception?.value && !entry.inception) {
      entry.inception =
        parseWikidataTime({ time: `+${row.inception.value}`, precision: 11 }) ||
        parseWikidataTime({ time: `+${row.inception.value.slice(0, 4)}-00-00T00:00:00Z`, precision: 9 }) ||
        undefined;
      // SPARQL dates are full ISO even for year-precision inception; keep day
      // only when the source time is not Jan 1 midnight of a bare year is
      // unknowable here, so year precision is the honest default for Jan 1.
      if (entry.inception && row.inception.value.endsWith('-01-01T00:00:00Z')) {
        entry.inception = { date: entry.inception.date, precision: 'year' };
      }
    }
    const founderId = (row.founder?.value || '').split('/').pop() || '';
    if (/^Q\d+$/.test(founderId) && !entry.founders.includes(founderId)) {
      entry.founders.push(founderId);
    }
    out.set(id, entry);
  }
  return out;
}

/**
 * Full Wikidata timeline + organizations for a seed name. Returns null when
 * no human entity confidently matches — sparse seeds stay sparse.
 */
export async function lookupWikidataTimeline(
  fullName: string,
  options: TimelineDataOptions = {}
): Promise<WikidataTimelineResult | null> {
  const name = (fullName || '').trim();
  if (name.length < 3) return null;
  const timeoutMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : 5000;
  const search = (await fetchJson(
    `${WIKIDATA_API}?action=wbsearchentities&search=${encodeURIComponent(name)}&language=en&format=json&limit=5`,
    options,
    timeoutMs
  )) as { search?: Array<Record<string, unknown>> } | null;
  const candidateIds = (search?.search || [])
    .map((e) => (typeof e.id === 'string' ? e.id : ''))
    .filter((id) => /^Q\d+$/.test(id));
  if (!candidateIds.length) return null;

  const entities = await wbGetEntities(
    candidateIds,
    'labels|aliases|claims|sitelinks',
    options,
    timeoutMs
  );
  const picked = pickHumanEntity(
    name,
    candidateIds
      .filter((id) => entities[id])
      .map((id) => ({
        id,
        label: entityLabel(entities[id]),
        aliases: entityAliases(entities[id]),
        isHuman: isHuman(entities[id]),
        sitelinkCount: Object.keys(
          (entities[id].sitelinks as Record<string, unknown>) || {}
        ).length,
      }))
  );
  if (!picked) return null;

  const ent = entities[picked.id];
  const claims = entityClaims(ent);
  const refIds = referencedIds(claims);
  const sitelinks = ent.sitelinks as Record<string, { title?: string }> | undefined;
  const enwikiTitle = sitelinks?.enwiki?.title;
  // Labels, org enrichment, and Wikipedia creation date in parallel —
  // sequential round-trips were blowing the trace deadline under load.
  const [labelEntities, aliasEntities, orgFacts, wikiEvent] = await Promise.all([
    wbGetEntities(refIds, 'labels', options, timeoutMs),
    wbGetEntities(refIds, 'labels|aliases', options, timeoutMs),
    fetchOrgInceptionAndFounders(refIds, options, timeoutMs),
    enwikiTitle
      ? lookupWikipediaArticleCreated(enwikiTitle, options, timeoutMs)
      : Promise.resolve(null),
  ]);
  const labels = new Map<string, string>();
  for (const id of refIds) {
    const label = labelEntities[id] ? entityLabel(labelEntities[id]) : '';
    if (label) labels.set(id, label);
  }

  let result = extractWikidataTimeline(picked.id, picked.label, claims, labels, picked.confidence);
  result.enwikiTitle = enwikiTitle;

  if (result.orgIdsToEnrich.length) {
    const orgEntities = new Map<string, { label?: string; aliases?: string[]; claims: Record<string, Claim[]> }>();
    for (const id of result.orgIdsToEnrich) {
      const e = aliasEntities[id];
      const facts = orgFacts.get(id);
      const claims: Record<string, Claim[]> = {};
      if (facts?.founders.length) {
        claims.P112 = facts.founders.map((fid) => ({
          mainsnak: { datavalue: { value: { id: fid } } },
        }));
      }
      if (facts?.inception) {
        claims.P571 = [{
          mainsnak: {
            datavalue: {
              value: {
                time: `+${facts.inception.date}T00:00:00Z`,
                precision: facts.inception.precision === 'day' ? 11 : facts.inception.precision === 'month' ? 10 : 9,
              },
            },
          },
        }];
      }
      orgEntities.set(id, {
        label: e ? entityLabel(e) : undefined,
        aliases: e ? entityAliases(e) : undefined,
        claims,
      });
    }
    result = enrichOrganizations(result, orgEntities);
  }
  if (wikiEvent) result.events.push(wikiEvent);
  return result;
}

export async function lookupWikipediaArticleCreated(
  title: string,
  options: TimelineDataOptions = {},
  timeoutMs = 4000
): Promise<Omit<TimelineEvent, 'id'> | null> {
  const url =
    `${ENWIKI_API}?action=query&prop=revisions&titles=${encodeURIComponent(title)}` +
    `&rvlimit=1&rvdir=newer&rvprop=timestamp&format=json`;
  const data = (await fetchJson(url, options, timeoutMs)) as {
    query?: { pages?: Record<string, { revisions?: Array<{ timestamp?: string }> }> };
  } | null;
  const pages = data?.query?.pages || {};
  for (const page of Object.values(pages)) {
    const ts = page.revisions?.[0]?.timestamp;
    if (ts && /^\d{4}-\d{2}-\d{2}/.test(ts)) {
      return {
        date: ts.slice(0, 10),
        precision: 'day',
        category: 'web_mention',
        label: `Wikipedia article created: ${title}`,
        sourceUrl: `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`,
        confidence: 90,
        importance: 55,
        source: 'Wikipedia API',
      };
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Wayback first captures
// ---------------------------------------------------------------------------

export interface WaybackFirstCapture {
  url: string;
  date: string;
  snapshotUrl: string;
}

/** Parse a CDX JSON response ([header, row...]) into the earliest capture. */
export function parseWaybackCdx(data: unknown, url: string): WaybackFirstCapture | null {
  if (!Array.isArray(data) || data.length < 2) return null;
  const header = data[0] as string[];
  const tsIdx = header.indexOf('timestamp');
  const origIdx = header.indexOf('original');
  let best: { ts: string; original: string } | null = null;
  for (const row of data.slice(1)) {
    if (!Array.isArray(row)) continue;
    const ts = String(row[tsIdx] ?? '');
    if (!/^\d{14}$/.test(ts)) continue;
    if (!best || ts < best.ts) {
      best = { ts, original: String(row[origIdx] ?? url) };
    }
  }
  if (!best) return null;
  const date = `${best.ts.slice(0, 4)}-${best.ts.slice(4, 6)}-${best.ts.slice(6, 8)}`;
  return {
    url,
    date,
    snapshotUrl: `https://web.archive.org/web/${best.ts}/${best.original}`,
  };
}

/**
 * First Wayback capture for each URL (corroborated profiles / seed domain).
 * Fixed host (web.archive.org); the target URL is a query parameter, never
 * fetched directly. Capped + concurrency-limited.
 */
export async function lookupWaybackFirstCaptures(
  urls: string[],
  options: TimelineDataOptions & { maxUrls?: number } = {}
): Promise<WaybackFirstCapture[]> {
  const timeoutMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : 6000;
  const unique = Array.from(new Set(urls.filter((u) => /^https?:\/\//i.test(u))))
    .slice(0, options.maxUrls ?? 16);
  const results: WaybackFirstCapture[] = [];
  let next = 0;
  const workers = Array.from({ length: Math.min(6, unique.length) }, async () => {
    for (;;) {
      const idx = next++;
      if (idx >= unique.length) return;
      const url = unique[idx];
      const cdx =
        `${WAYBACK_CDX}?url=${encodeURIComponent(url)}&output=json&limit=5` +
        `&from=1996&filter=statuscode:200&collapse=timestamp:8`;
      const data = await fetchJson(cdx, options, timeoutMs);
      const capture = parseWaybackCdx(data, url);
      if (capture) results.push(capture);
    }
  });
  await Promise.all(workers);
  return results;
}

// ---------------------------------------------------------------------------
// Merge / dedupe / importance / cap
// ---------------------------------------------------------------------------

function normalizeLabel(label: string): string {
  return label.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/**
 * Dedupe near-identical events (same date + normalized label, or same
 * date+URL), keep the highest-importance copy, sort ascending, and cap at
 * `maxEvents` by dropping lowest-importance minor events first (mentions
 * before life/career facts).
 */
export function finalizeTimelineEvents(
  events: TimelineEvent[],
  maxEvents = 200
): TimelineEvent[] {
  const kept: TimelineEvent[] = [];
  const keyOf = (ev: TimelineEvent) => [
    `${ev.date}|${normalizeLabel(ev.label)}`,
    `${ev.date}|${ev.sourceUrl.toLowerCase().replace(/\/+$/, '')}|${ev.category}`,
  ];
  for (const ev of events) {
    const keys = keyOf(ev);
    const idx = kept.findIndex((k) => keyOf(k).some((key) => keys.includes(key)));
    if (idx === -1) {
      kept.push(ev);
    } else {
      const existing = kept[idx];
      const better =
        (ev.importance ?? 0) > (existing.importance ?? 0) ||
        ((ev.importance ?? 0) === (existing.importance ?? 0) && ev.confidence > existing.confidence)
          ? ev
          : existing;
      kept[idx] = better;
    }
  }
  let unique = kept;
  if (unique.length > maxEvents) {
    unique = [...unique]
      .sort((a, b) => (b.importance ?? 0) - (a.importance ?? 0) || b.confidence - a.confidence)
      .slice(0, maxEvents);
  }
  return unique.sort((a, b) => a.date.localeCompare(b.date) || (b.importance ?? 0) - (a.importance ?? 0));
}
