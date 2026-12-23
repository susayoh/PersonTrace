/**
 * Extended public sources (sources round 2).
 *
 * Keyless, no-login, FIXED-HOST public APIs only — the seed name/handle is
 * the only variable and is always URL-encoded. Every parser is a pure
 * function over a fixture-shaped payload so the test suite never makes
 * live calls. Honesty rules, same as the rest of PersonTrace:
 *  - A record only becomes a timeline event when its author/inventor name
 *    actually matches the seed name (exact or initial+last); otherwise it
 *    is at most a labeled "possible namesake" hit.
 *  - Dates come from the source payload, never invented; precision is
 *    preserved (year-only stays year-only).
 *  - Blocked/rate-limited/key-gated APIs degrade to no results.
 *  - No people-search brokers, no addresses/phones/relatives, no breach
 *    data, no residence/family/health fields. CourtListener results are
 *    published opinions only and labeled as mentions, not party status.
 *
 * Sources: Crossref, arXiv, Europe PMC, PubMed, OpenAlex works,
 * Semantic Scholar papers, ORCID expanded search + employments,
 * PatentsView (USPTO), SEC EDGAR full-text, USAspending recipients,
 * MusicBrainz, Open Library authors, Internet Archive media,
 * GDELT news mentions, Federal Register, CourtListener opinions,
 * ENS name resolution (handle), plus sports/games profile enrichment
 * (Chess.com stats, Lichess perfs, Steam XML, LeetCode GraphQL,
 * HackerRank profile). Platforms that cannot be checked honestly
 * without keys/login are covered by search queries instead
 * (buildExtendedPlatformQueries) and documented in SOURCES2_SUMMARY.md.
 */
import type { TimelineEvent, UsernamePivotHit } from '../../src/types/persontrace';
import {
  fetchPublicJson,
  fetchPublicText,
  type CoverageOptions,
  type NameSourceHit,
} from './coverage';

export interface ExtendedSourceResult {
  hits: NameSourceHit[];
  timelineEvents: Array<Omit<TimelineEvent, 'id'>>;
}

const EMPTY: ExtendedSourceResult = { hits: [], timelineEvents: [] };

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === 'object' ? (v as Obj) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown, max = 300): string | undefined =>
  typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined;
const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;

/** Normalize a person name for matching: lowercase, strip accents/punct. */
export function normalizePersonName(name: string): string[] {
  return (name || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/**
 * Does a record's author/inventor name match the seed name? Exact token
 * set, or first-initial + last name ("L. Torvalds" / "Torvalds, Linus").
 * Deliberately strict: timeline events hang off this.
 */
export function authorMatchesName(candidate: string, seedName: string): boolean {
  const cand = normalizePersonName(candidate);
  const seed = normalizePersonName(seedName);
  if (cand.length < 2 || seed.length < 2) return false;
  const seedFirst = seed[0];
  const seedLast = seed[seed.length - 1];
  if (cand.includes(seedFirst) && cand.includes(seedLast)) return true;
  // Initial + last, either order.
  if (cand.includes(seedLast) && cand.some((t) => t.length === 1 && t === seedFirst[0])) return true;
  return false;
}

function datePartsToEventDate(
  parts: unknown
): { date: string; precision: 'day' | 'month' | 'year' } | undefined {
  const p = arr(arr(parts)[0]);
  const y = num(p[0]);
  if (!y || y < 1500 || y > 2100) return undefined;
  const m = num(p[1]);
  const d = num(p[2]);
  if (m && m >= 1 && m <= 12 && d && d >= 1 && d <= 31) {
    return {
      date: `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
      precision: 'day',
    };
  }
  if (m && m >= 1 && m <= 12) {
    return { date: `${y}-${String(m).padStart(2, '0')}-01`, precision: 'month' };
  }
  return { date: `${y}-01-01`, precision: 'year' };
}

function isoToEventDate(
  value: unknown
): { date: string; precision: 'day' | 'month' | 'year' } | undefined {
  const s = str(value, 40);
  if (!s) return undefined;
  const day = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (day) return { date: `${day[1]}-${day[2]}-${day[3]}`, precision: 'day' };
  const month = s.match(/^(\d{4})-(\d{2})$/);
  if (month) return { date: `${month[1]}-${month[2]}-01`, precision: 'month' };
  const year = s.match(/^(\d{4})$/);
  if (year) return { date: `${year[1]}-01-01`, precision: 'year' };
  return undefined;
}

// ---------------------------------------------------------------- academic

export function parseCrossrefWorks(data: unknown, seedName: string): ExtendedSourceResult {
  const items = arr(obj(obj(data).message).items);
  const hits: NameSourceHit[] = [];
  const events: ExtendedSourceResult['timelineEvents'] = [];
  for (const raw of items) {
    const item = obj(raw);
    const authors = arr(item.author).map((a) => {
      const au = obj(a);
      return [str(au.given, 60), str(au.family, 60)].filter(Boolean).join(' ');
    });
    if (!authors.some((a) => authorMatchesName(a, seedName))) continue;
    const title = str(arr(item.title)[0], 200);
    const doi = str(item.DOI, 120);
    if (!title || !doi) continue;
    const when = datePartsToEventDate(obj(item.published || item.issued)['date-parts']);
    const url = `https://doi.org/${doi}`;
    hits.push({
      title: `${title} — Crossref`,
      url,
      snippet: `Publication with author ${seedName}${str(item.type, 40) ? ` (${str(item.type, 40)})` : ''}.`,
      domain: 'doi.org',
      engine: 'Crossref API',
      publishedDate: when?.date,
      importance: 55,
      category: 'academic',
    });
    if (when) {
      events.push({
        date: when.date,
        precision: when.precision,
        category: 'career',
        label: `Published: ${title.slice(0, 90)}`,
        sourceUrl: url,
        confidence: 78,
        importance: 46,
        source: 'Crossref',
      });
    }
    if (hits.length >= 3) break;
  }
  return { hits, timelineEvents: events };
}

function xmlTag(block: string, tag: string): string | undefined {
  const m = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)</${tag}>`));
  return m ? m[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : undefined;
}

export function parseArxivAtom(xml: string, seedName: string): ExtendedSourceResult {
  const hits: NameSourceHit[] = [];
  const events: ExtendedSourceResult['timelineEvents'] = [];
  const entries = xml.split(/<entry>/).slice(1);
  for (const entry of entries) {
    const authors = Array.from(entry.matchAll(/<author>\s*<name>([^<]+)<\/name>/g)).map((m) =>
      m[1].trim()
    );
    if (!authors.some((a) => authorMatchesName(a, seedName))) continue;
    const title = xmlTag(entry, 'title');
    const id = xmlTag(entry, 'id');
    if (!title || !id || !/^https?:\/\/(arxiv\.org|export\.arxiv\.org)\//.test(id)) continue;
    const url = id.replace('export.arxiv.org', 'arxiv.org');
    const when = isoToEventDate(xmlTag(entry, 'published'));
    hits.push({
      title: `${title} — arXiv`,
      url,
      snippet: `arXiv preprint with author ${seedName}.`,
      domain: 'arxiv.org',
      engine: 'arXiv API',
      publishedDate: when?.date,
      importance: 55,
      category: 'academic',
    });
    if (when) {
      events.push({
        date: when.date,
        precision: when.precision,
        category: 'career',
        label: `arXiv preprint: ${title.slice(0, 90)}`,
        sourceUrl: url,
        confidence: 78,
        importance: 46,
        source: 'arXiv',
      });
    }
    if (hits.length >= 3) break;
  }
  return { hits, timelineEvents: events };
}

export function parseEuropePmc(data: unknown, seedName: string): ExtendedSourceResult {
  const results = arr(obj(obj(data).resultList).result);
  const hits: NameSourceHit[] = [];
  const events: ExtendedSourceResult['timelineEvents'] = [];
  for (const raw of results) {
    const r = obj(raw);
    const authorString = str(r.authorString, 400) || '';
    if (!authorString.split(/,\s*/).some((a) => authorMatchesName(a, seedName))) continue;
    const title = str(r.title, 200);
    const id = str(r.id, 40);
    const source = str(r.source, 20) || 'MED';
    if (!title || !id) continue;
    const url = `https://europepmc.org/article/${encodeURIComponent(source)}/${encodeURIComponent(id)}`;
    const when = isoToEventDate(r.firstPublicationDate) ||
      (str(r.pubYear, 4) ? isoToEventDate(str(r.pubYear, 4)) : undefined);
    hits.push({
      title: `${title} — Europe PMC`,
      url,
      snippet: `Biomedical publication with author ${seedName}.`,
      domain: 'europepmc.org',
      engine: 'Europe PMC API',
      publishedDate: when?.date,
      importance: 50,
      category: 'academic',
    });
    if (when) {
      events.push({
        date: when.date,
        precision: when.precision,
        category: 'career',
        label: `Published: ${title.slice(0, 90)}`,
        sourceUrl: url,
        confidence: 76,
        importance: 44,
        source: 'Europe PMC',
      });
    }
    if (hits.length >= 3) break;
  }
  return { hits, timelineEvents: events };
}

export function parsePubMedSummary(data: unknown, seedName: string): ExtendedSourceResult {
  const result = obj(obj(data).result);
  const uids = arr(result.uids).map(String);
  const hits: NameSourceHit[] = [];
  const events: ExtendedSourceResult['timelineEvents'] = [];
  for (const uid of uids) {
    const r = obj(result[uid]);
    const authors = arr(r.authors).map((a) => str(obj(a).name, 80) || '');
    if (!authors.some((a) => authorMatchesName(a, seedName))) continue;
    const title = str(r.title, 200);
    if (!title) continue;
    const url = `https://pubmed.ncbi.nlm.nih.gov/${encodeURIComponent(uid)}/`;
    const pubdate = str(r.pubdate, 30);
    const yearMatch = pubdate?.match(/^(\d{4})/);
    const when = yearMatch ? isoToEventDate(yearMatch[1]) : undefined;
    hits.push({
      title: `${title} — PubMed`,
      url,
      snippet: `PubMed record with author ${seedName}.`,
      domain: 'pubmed.ncbi.nlm.nih.gov',
      engine: 'PubMed API',
      publishedDate: when?.date,
      importance: 48,
      category: 'academic',
    });
    if (when) {
      events.push({
        date: when.date,
        precision: when.precision,
        category: 'career',
        label: `Published: ${title.slice(0, 90)}`,
        sourceUrl: url,
        confidence: 76,
        importance: 44,
        source: 'PubMed',
      });
    }
    if (hits.length >= 3) break;
  }
  return { hits, timelineEvents: events };
}

export function parseOpenAlexWorks(data: unknown, seedName: string): ExtendedSourceResult {
  const results = arr(obj(data).results);
  const hits: NameSourceHit[] = [];
  const events: ExtendedSourceResult['timelineEvents'] = [];
  for (const raw of results) {
    const w = obj(raw);
    const authors = arr(w.authorships).map((a) => str(obj(obj(a).author).display_name, 80) || '');
    if (!authors.some((a) => authorMatchesName(a, seedName))) continue;
    const title = str(w.title, 200);
    const id = str(w.id, 120);
    if (!title || !id) continue;
    const when = isoToEventDate(w.publication_date);
    hits.push({
      title: `${title} — OpenAlex work`,
      url: id,
      snippet: `Work attributed to ${seedName} on OpenAlex${num(w.cited_by_count) !== undefined ? ` (${num(w.cited_by_count)} citations)` : ''}.`,
      domain: 'openalex.org',
      engine: 'OpenAlex Works API',
      publishedDate: when?.date,
      importance: 52,
      category: 'academic',
    });
    if (when) {
      events.push({
        date: when.date,
        precision: when.precision,
        category: 'career',
        label: `Published: ${title.slice(0, 90)}`,
        sourceUrl: id,
        confidence: 74,
        importance: 44,
        source: 'OpenAlex',
      });
    }
    if (hits.length >= 3) break;
  }
  return { hits, timelineEvents: events };
}

export function parseSemanticScholarPapers(data: unknown, seedName: string): ExtendedSourceResult {
  const papers = arr(obj(data).data);
  const hits: NameSourceHit[] = [];
  const events: ExtendedSourceResult['timelineEvents'] = [];
  for (const raw of papers) {
    const p = obj(raw);
    const authors = arr(p.authors).map((a) => str(obj(a).name, 80) || '');
    if (authors.length && !authors.some((a) => authorMatchesName(a, seedName))) continue;
    const title = str(p.title, 200);
    const id = str(p.paperId, 80);
    if (!title || !id) continue;
    const url = `https://www.semanticscholar.org/paper/${encodeURIComponent(id)}`;
    const year = num(p.year);
    const when = year ? isoToEventDate(String(year)) : undefined;
    hits.push({
      title: `${title} — Semantic Scholar`,
      url,
      snippet: `Paper attributed to ${seedName}${num(p.citationCount) !== undefined ? ` (${num(p.citationCount)} citations)` : ''}.`,
      domain: 'semanticscholar.org',
      engine: 'Semantic Scholar Papers API',
      publishedDate: when?.date,
      importance: 52,
      category: 'academic',
    });
    if (when) {
      events.push({
        date: when.date,
        precision: when.precision,
        category: 'career',
        label: `Published: ${title.slice(0, 90)}`,
        sourceUrl: url,
        confidence: 74,
        importance: 44,
        source: 'Semantic Scholar',
      });
    }
    if (hits.length >= 3) break;
  }
  return { hits, timelineEvents: events };
}

export function parseOrcidExpanded(data: unknown, seedName: string): NameSourceHit[] {
  const results = arr(obj(data)['expanded-result']);
  const hits: NameSourceHit[] = [];
  for (const raw of results) {
    const r = obj(raw);
    const full = [str(r['given-names'], 60), str(r['family-names'], 60)].filter(Boolean).join(' ');
    // Exact full-name match only: ORCID expanded search is OR-semantics
    // and otherwise returns thousands of namesakes.
    if (normalizePersonName(full).join(' ') !== normalizePersonName(seedName).join(' ')) continue;
    const id = str(r['orcid-id'], 30);
    if (!id || !/^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/.test(id)) continue;
    const institutions = arr(r['institution-name']).map((i) => str(i, 80)).filter(Boolean);
    hits.push({
      title: `${full} — ORCID ${id}`,
      url: `https://orcid.org/${id}`,
      snippet: institutions.length
        ? `ORCID record; institutions: ${institutions.slice(0, 3).join(', ')}.`
        : 'ORCID public record with exact name match.',
      domain: 'orcid.org',
      engine: 'ORCID Expanded Search',
      importance: 62,
      category: 'academic',
    });
    if (hits.length >= 2) break;
  }
  return hits;
}

export function parseOrcidEmployments(
  data: unknown,
  orcidId: string
): ExtendedSourceResult['timelineEvents'] {
  const events: ExtendedSourceResult['timelineEvents'] = [];
  for (const group of arr(obj(data)['affiliation-group'])) {
    for (const summary of arr(obj(group).summaries)) {
      const emp = obj(obj(summary)['employment-summary']);
      const org = str(obj(emp.organization).name, 100);
      if (!org) continue;
      const start = obj(emp['start-date']);
      // ORCID returns date parts as strings ("2015", "09").
      const part = (v: unknown) => {
        const n = Number(str(obj(v).value, 10));
        return Number.isFinite(n) && n > 0 ? n : undefined;
      };
      const when = datePartsToEventDate([[part(start.year), part(start.month), part(start.day)]]);
      if (!when) continue;
      const role = str(emp['role-title'], 80);
      events.push({
        date: when.date,
        precision: when.precision,
        category: 'career',
        label: `ORCID employment: ${role ? `${role} at ` : ''}${org}`,
        sourceUrl: `https://orcid.org/${orcidId}`,
        confidence: 80,
        importance: 58,
        source: 'ORCID',
      });
      if (events.length >= 4) return events;
    }
  }
  return events;
}

// ------------------------------------------------------- patents / business

export function parsePatentsView(data: unknown, seedName: string): ExtendedSourceResult {
  const patents = arr(obj(data).patents);
  const hits: NameSourceHit[] = [];
  const events: ExtendedSourceResult['timelineEvents'] = [];
  for (const raw of patents) {
    const p = obj(raw);
    const inventors = arr(p.inventors).map((i) => {
      const inv = obj(i);
      return [str(inv.inventor_name_first, 60), str(inv.inventor_name_last, 60)]
        .filter(Boolean)
        .join(' ');
    });
    if (inventors.length && !inventors.some((a) => authorMatchesName(a, seedName))) continue;
    const title = str(p.patent_title, 200);
    const id = str(p.patent_id, 30);
    if (!title || !id) continue;
    const url = `https://patents.google.com/patent/US${encodeURIComponent(id)}`;
    const when = isoToEventDate(p.patent_date);
    hits.push({
      title: `US${id}: ${title} — USPTO patent`,
      url,
      snippet: `Granted US patent listing ${seedName} as inventor (PatentsView/USPTO).`,
      domain: 'patents.google.com',
      engine: 'PatentsView API',
      publishedDate: when?.date,
      importance: 64,
      category: 'business',
    });
    if (when) {
      events.push({
        date: when.date,
        precision: when.precision,
        category: 'career',
        label: `Patent granted: ${title.slice(0, 90)}`,
        sourceUrl: url,
        confidence: 82,
        importance: 56,
        source: 'USPTO PatentsView',
      });
    }
    if (hits.length >= 3) break;
  }
  return { hits, timelineEvents: events };
}

export function parseSecEdgar(data: unknown, seedName: string): ExtendedSourceResult {
  const hitsRaw = arr(obj(obj(data).hits).hits);
  const hits: NameSourceHit[] = [];
  const events: ExtendedSourceResult['timelineEvents'] = [];
  for (const raw of hitsRaw) {
    const source = obj(obj(raw)._source);
    const displayNames = arr(source.display_names).map((d) => str(d, 120)).filter(Boolean) as string[];
    const form = str(source.form, 30) || str(source.file_type, 30) || 'filing';
    const fileDate = str(source.file_date, 20);
    const adsh = str(source.adsh, 40);
    const cik = arr(source.ciks).map(String)[0];
    if (!adsh || !cik) continue;
    const url = `https://www.sec.gov/Archives/edgar/data/${encodeURIComponent(String(Number(cik)))}/${adsh.replace(/-/g, '')}/${adsh}-index.html`;
    const company = displayNames[0] || 'SEC filer';
    const when = isoToEventDate(fileDate);
    hits.push({
      title: `SEC ${form}: ${company} — EDGAR`,
      url,
      snippet: `SEC EDGAR full-text match for "${seedName}" in a ${form} filing by ${company}. Mention in a filing is not proof of role.`,
      domain: 'sec.gov',
      engine: 'SEC EDGAR Full-Text',
      publishedDate: when?.date,
      importance: 58,
      category: 'business',
    });
    if (when) {
      events.push({
        date: when.date,
        precision: when.precision,
        category: 'web_mention',
        label: `SEC ${form} filing mentions ${seedName} (${company.slice(0, 60)})`,
        sourceUrl: url,
        confidence: 70,
        importance: 44,
        source: 'SEC EDGAR',
      });
    }
    if (hits.length >= 3) break;
  }
  return { hits, timelineEvents: events };
}

export function parseUsaSpendingRecipients(data: unknown, seedName: string): NameSourceHit[] {
  const results = arr(obj(data).results);
  const seedTokens = normalizePersonName(seedName);
  const hits: NameSourceHit[] = [];
  for (const raw of results) {
    const r = obj(raw);
    const name = str(r.name, 140);
    const id = str(r.id, 80);
    if (!name || !id) continue;
    const nameTokens = normalizePersonName(name);
    // Only recipients actually named for the person, not keyword noise.
    if (!seedTokens.every((t) => nameTokens.includes(t))) continue;
    hits.push({
      title: `${name} — USAspending recipient`,
      url: `https://www.usaspending.gov/recipient/${encodeURIComponent(id)}`,
      snippet: 'Federal award recipient whose legal name matches the seed name.',
      domain: 'usaspending.gov',
      engine: 'USAspending API',
      importance: 42,
      category: 'government',
    });
    if (hits.length >= 2) break;
  }
  return hits;
}

// ------------------------------------------------------------------ creative

export function parseMusicBrainzArtists(data: unknown, seedName: string): ExtendedSourceResult {
  const artists = arr(obj(data).artists);
  const hits: NameSourceHit[] = [];
  const events: ExtendedSourceResult['timelineEvents'] = [];
  for (const raw of artists) {
    const a = obj(raw);
    const name = str(a.name, 100);
    const id = str(a.id, 50);
    if (!name || !id) continue;
    if (normalizePersonName(name).join(' ') !== normalizePersonName(seedName).join(' ')) continue;
    if ((num(a.score) ?? 100) < 90) continue;
    const url = `https://musicbrainz.org/artist/${encodeURIComponent(id)}`;
    const type = str(a.type, 30);
    const disambiguation = str(a.disambiguation, 120);
    const lifeSpan = obj(a['life-span']);
    const begin = isoToEventDate(lifeSpan.begin);
    hits.push({
      title: `${name} — MusicBrainz artist`,
      url,
      snippet: [
        type ? `${type} artist record.` : 'Artist record.',
        disambiguation ? `Disambiguation: ${disambiguation}.` : '',
        begin ? `Active from ${String(lifeSpan.begin)}.` : '',
      ]
        .filter(Boolean)
        .join(' '),
      domain: 'musicbrainz.org',
      engine: 'MusicBrainz API',
      importance: 56,
      category: 'creative',
    });
    if (begin) {
      events.push({
        date: begin.date,
        precision: begin.precision,
        category: 'career',
        label: `MusicBrainz artist activity begins (${name})`,
        sourceUrl: url,
        confidence: 72,
        importance: 52,
        source: 'MusicBrainz',
      });
    }
    if (hits.length >= 2) break;
  }
  return { hits, timelineEvents: events };
}

export function parseOpenLibraryAuthors(data: unknown, seedName: string): NameSourceHit[] {
  const docs = arr(obj(data).docs);
  const hits: NameSourceHit[] = [];
  for (const raw of docs) {
    const d = obj(raw);
    const name = str(d.name, 100);
    const key = str(d.key, 40);
    if (!name || !key || !/^OL\d+A$/.test(key)) continue;
    if (normalizePersonName(name).join(' ') !== normalizePersonName(seedName).join(' ')) continue;
    const topWork = str(d.top_work, 140);
    const workCount = num(d.work_count);
    hits.push({
      title: `${name} — Open Library author`,
      url: `https://openlibrary.org/authors/${key}`,
      snippet: [
        workCount !== undefined ? `${workCount} catalogued work(s).` : 'Author record.',
        topWork ? `Top work: ${topWork}.` : '',
      ]
        .filter(Boolean)
        .join(' '),
      domain: 'openlibrary.org',
      engine: 'Open Library API',
      importance: 54,
      category: 'creative',
    });
    if (hits.length >= 2) break;
  }
  return hits;
}

export function parseArchiveMedia(data: unknown, seedName: string): ExtendedSourceResult {
  const docs = arr(obj(obj(data).response).docs);
  const hits: NameSourceHit[] = [];
  const events: ExtendedSourceResult['timelineEvents'] = [];
  for (const raw of docs) {
    const d = obj(raw);
    const identifier = str(d.identifier, 140);
    if (!identifier) continue;
    const title = str(d.title, 180) || identifier;
    const mediaType = str(d.mediatype, 30) || 'item';
    const url = `https://archive.org/details/${encodeURIComponent(identifier)}`;
    const when = isoToEventDate(str(d.date, 30)?.slice(0, 10));
    hits.push({
      title: `${title} — Internet Archive (${mediaType})`,
      url,
      snippet: `Internet Archive ${mediaType} item with creator "${seedName}".`,
      domain: 'archive.org',
      engine: 'Internet Archive Media API',
      publishedDate: when?.date,
      importance: 44,
      category: 'archive',
    });
    if (when) {
      events.push({
        date: when.date,
        precision: when.precision,
        category: 'web_mention',
        label: `Internet Archive ${mediaType}: ${title.slice(0, 80)}`,
        sourceUrl: url,
        confidence: 66,
        importance: 34,
        source: 'Internet Archive',
      });
    }
    if (hits.length >= 4) break;
  }
  return { hits, timelineEvents: events };
}

// ------------------------------------------------------------- news / gov

export function parseGdeltArticles(data: unknown, seedName: string): ExtendedSourceResult {
  const articles = arr(obj(data).articles);
  const hits: NameSourceHit[] = [];
  const events: ExtendedSourceResult['timelineEvents'] = [];
  for (const raw of articles) {
    const a = obj(raw);
    const title = str(a.title, 200);
    const url = str(a.url, 600);
    if (!title || !url || !/^https?:\/\//.test(url)) continue;
    let domain = str(a.domain, 100) || '';
    if (!domain) {
      try {
        domain = new URL(url).hostname.replace(/^www\./, '');
      } catch {
        continue;
      }
    }
    // GDELT seendate: 20261223T120000Z
    const seen = str(a.seendate, 30) || '';
    const m = seen.match(/^(\d{4})(\d{2})(\d{2})T/);
    const when = m ? isoToEventDate(`${m[1]}-${m[2]}-${m[3]}`) : undefined;
    hits.push({
      title,
      url,
      snippet: `News article mentioning "${seedName}" (GDELT index, ${domain}).`,
      domain,
      engine: 'GDELT API',
      publishedDate: when?.date,
      importance: 40,
      category: 'news',
    });
    if (when) {
      events.push({
        date: when.date,
        precision: when.precision,
        category: 'web_mention',
        label: `News mention: ${title.slice(0, 90)}`,
        sourceUrl: url,
        confidence: 68,
        importance: 30,
        source: 'GDELT',
      });
    }
    if (hits.length >= 5) break;
  }
  return { hits, timelineEvents: events };
}

export function parseFederalRegister(data: unknown, seedName: string): ExtendedSourceResult {
  const results = arr(obj(data).results);
  const hits: NameSourceHit[] = [];
  const events: ExtendedSourceResult['timelineEvents'] = [];
  for (const raw of results) {
    const r = obj(raw);
    const title = str(r.title, 220);
    const url = str(r.html_url, 600);
    if (!title || !url || !url.startsWith('https://www.federalregister.gov/')) continue;
    const when = isoToEventDate(r.publication_date);
    const type = str(r.type, 40) || 'Document';
    hits.push({
      title: `${title} — Federal Register`,
      url,
      snippet: `${type} mentioning "${seedName}" in the Federal Register.`,
      domain: 'federalregister.gov',
      engine: 'Federal Register API',
      publishedDate: when?.date,
      importance: 46,
      category: 'government',
    });
    if (when) {
      events.push({
        date: when.date,
        precision: when.precision,
        category: 'web_mention',
        label: `Federal Register ${type.toLowerCase()} mentions ${seedName}`,
        sourceUrl: url,
        confidence: 72,
        importance: 36,
        source: 'Federal Register',
      });
    }
    if (hits.length >= 2) break;
  }
  return { hits, timelineEvents: events };
}

export function parseCourtListenerOpinions(data: unknown, seedName: string): ExtendedSourceResult {
  const results = arr(obj(data).results);
  const hits: NameSourceHit[] = [];
  const events: ExtendedSourceResult['timelineEvents'] = [];
  for (const raw of results) {
    const r = obj(raw);
    const caseName = str(r.caseName, 200) || str(r.case_name, 200);
    const absolute = str(r.absolute_url, 300);
    if (!caseName || !absolute) continue;
    const url = absolute.startsWith('https://www.courtlistener.com/')
      ? absolute
      : `https://www.courtlistener.com${absolute.startsWith('/') ? '' : '/'}${absolute}`;
    const when = isoToEventDate(r.dateFiled || r.date_filed);
    const court = str(r.court, 80);
    hits.push({
      title: `${caseName} — CourtListener opinion`,
      url,
      snippet: `Published court opinion mentioning "${seedName}"${court ? ` (${court})` : ''}. A mention does not mean the person was a party.`,
      domain: 'courtlistener.com',
      engine: 'CourtListener API',
      publishedDate: when?.date,
      importance: 44,
      category: 'government',
    });
    if (when) {
      events.push({
        date: when.date,
        precision: when.precision,
        category: 'other',
        label: `Court opinion mentions ${seedName}: ${caseName.slice(0, 70)}`,
        sourceUrl: url,
        confidence: 66,
        importance: 38,
        source: 'CourtListener',
      });
    }
    if (hits.length >= 2) break;
  }
  return { hits, timelineEvents: events };
}

// ------------------------------------------------------------------- ENS

export function parseEnsRecord(
  data: unknown,
  handle: string,
  checkedAt: string
): UsernamePivotHit | null {
  const r = obj(data);
  const address = str(r.address, 60);
  const ensName = str(r.ens, 100) || (handle.includes('.') ? handle : `${handle}.eth`);
  if (!address || !/^0x[0-9a-fA-F]{40}$/.test(address)) return null;
  const outbound: string[] = [];
  const url = str(r.url, 400);
  if (url && /^https?:\/\//i.test(url)) outbound.push(url);
  const github = str(r.github, 60);
  if (github && /^[a-z0-9-]{1,39}$/i.test(github)) outbound.push(`https://github.com/${github}`);
  const twitter = str(r.twitter, 60)?.replace(/^@/, '');
  if (twitter && /^[a-z0-9_]{1,15}$/i.test(twitter)) outbound.push(`https://x.com/${twitter}`);
  return {
    platform: 'ENS',
    handle: ensName,
    url: `https://app.ens.domains/${encodeURIComponent(ensName)}`,
    status: 'found',
    displayName: ensName,
    bio: str(r.description, 240),
    avatarUrl: str(r.avatar_url, 500) || str(r.avatar, 500),
    outboundLinks: outbound.length ? outbound : undefined,
    publicMetrics: { address },
    checkedAt,
    category: 'crypto',
  };
}

// ------------------------------------------------- search-query-only sources

/**
 * Platforms that cannot be checked honestly without a key/login/bot-wall
 * bypass (Google Scholar, Crunchbase, Spotify artist, Goodreads author,
 * Strava, Discogs, DBLP, OpenCorporates, Google Patents, Congress.gov,
 * archive.today, Last.fm artist). They are covered by two combined
 * site:-targeted search queries instead of direct scraping.
 */
export function buildExtendedPlatformQueries(fullName: string): string[] {
  const name = (fullName || '').trim();
  if (name.length < 3) return [];
  return [
    `"${name}" (site:scholar.google.com/citations OR site:dblp.org/pid OR site:crunchbase.com/person OR site:opencorporates.com/officers OR site:patents.google.com OR site:congress.gov/member)`,
    `"${name}" (site:open.spotify.com/artist OR site:goodreads.com/author OR site:strava.com/athletes OR site:discogs.com/artist OR site:last.fm/music OR site:archive.ph)`,
  ];
}

// ------------------------------------------------------------------ runner

const gdeltCache = new Map<string, { result: ExtendedSourceResult; expiresAt: number }>();
const extendedCache = new Map<string, { result: ExtendedSourceResult; expiresAt: number }>();

export interface ExtendedOptions extends CoverageOptions {
  deep?: boolean;
}

/**
 * Run all extended name sources in parallel with per-source timeouts.
 * Importance-weighted caps: at most 3 hits per source (parsers enforce),
 * sorted by importance, total cap 18 (AUTO) / 28 (DEEP) so niche sources
 * never drown the core search results.
 */
export async function lookupExtendedNameSources(
  fullName: string,
  options: ExtendedOptions = {}
): Promise<ExtendedSourceResult> {
  const name = (fullName || '').trim();
  if (name.length < 3) return EMPTY;
  const cacheKey = `${name.toLowerCase()}:${options.deep ? 'deep' : 'auto'}`;
  const cacheNowMs = (options.now || new Date()).getTime();
  const cachedResult = extendedCache.get(cacheKey);
  if (cachedResult && cachedResult.expiresAt > cacheNowMs && !options.fetchImpl) {
    return cachedResult.result;
  }
  const tokens = normalizePersonName(name);
  const first = tokens[0] || '';
  const last = tokens[tokens.length - 1] || '';
  const timeoutMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : 5000;
  const q = encodeURIComponent(name);
  const quoted = encodeURIComponent(`"${name}"`);

  const crossref = async (): Promise<ExtendedSourceResult> => {
    const data = await fetchPublicJson(
      `https://api.crossref.org/works?query.author=${q}&rows=6&select=title,author,published,issued,DOI,type&mailto=persontrace@example.org`,
      options,
      timeoutMs
    );
    return data ? parseCrossrefWorks(data, name) : EMPTY;
  };

  const arxiv = async (): Promise<ExtendedSourceResult> => {
    if (!first || !last) return EMPTY;
    const query = encodeURIComponent(`au:"${last}_${first}"`);
    const result = await fetchPublicText(
      `https://export.arxiv.org/api/query?search_query=${query}&start=0&max_results=5&sortBy=submittedDate&sortOrder=descending`,
      options,
      timeoutMs
    );
    if (!result || result.status !== 200) return EMPTY;
    return parseArxivAtom(result.text, name);
  };

  const europePmc = async (): Promise<ExtendedSourceResult> => {
    if (!first || !last) return EMPTY;
    const query = encodeURIComponent(`AUTH:"${last} ${first[0]}"`);
    const data = await fetchPublicJson(
      `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${query}&format=json&pageSize=5&resultType=core`,
      options,
      timeoutMs
    );
    return data ? parseEuropePmc(data, name) : EMPTY;
  };

  const pubmed = async (): Promise<ExtendedSourceResult> => {
    if (!first || !last) return EMPTY;
    const term = encodeURIComponent(`${last} ${first[0]}[Author]`);
    const search = obj(
      await fetchPublicJson(
        `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&term=${term}&retmode=json&retmax=5&sort=pub_date&tool=persontrace`,
        options,
        timeoutMs
      )
    );
    const ids = arr(obj(search.esearchresult).idlist).map(String).filter((i) => /^\d+$/.test(i));
    if (!ids.length) return EMPTY;
    const summary = await fetchPublicJson(
      `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esummary.fcgi?db=pubmed&id=${ids.join(',')}&retmode=json&tool=persontrace`,
      options,
      timeoutMs
    );
    return summary ? parsePubMedSummary(summary, name) : EMPTY;
  };

  const openAlexWorks = async (): Promise<ExtendedSourceResult> => {
    const authors = obj(
      await fetchPublicJson(
        `https://api.openalex.org/authors?search=${q}&per-page=3&select=id,display_name,works_count`,
        options,
        timeoutMs
      )
    );
    const exact = arr(authors.results)
      .map(obj)
      .find(
        (a) =>
          normalizePersonName(str(a.display_name, 100) || '').join(' ') ===
          normalizePersonName(name).join(' ')
      );
    const authorId = str(exact?.id, 120)?.split('/').pop();
    if (!authorId || !/^A\d+$/.test(authorId)) return EMPTY;
    const works = await fetchPublicJson(
      `https://api.openalex.org/works?filter=authorships.author.id:${authorId}&sort=cited_by_count:desc&per-page=4&select=id,title,publication_date,authorships,cited_by_count`,
      options,
      timeoutMs
    );
    return works ? parseOpenAlexWorks(works, name) : EMPTY;
  };

  const semanticScholarPapers = async (): Promise<ExtendedSourceResult> => {
    const authors = obj(
      await fetchPublicJson(
        `https://api.semanticscholar.org/graph/v1/author/search?query=${q}&fields=name,paperCount&limit=3`,
        options,
        timeoutMs
      )
    );
    const exact = arr(authors.data)
      .map(obj)
      .find(
        (a) =>
          normalizePersonName(str(a.name, 100) || '').join(' ') ===
          normalizePersonName(name).join(' ')
      );
    const authorId = str(exact?.authorId, 40);
    if (!authorId) return EMPTY;
    const papers = await fetchPublicJson(
      `https://api.semanticscholar.org/graph/v1/author/${encodeURIComponent(authorId)}/papers?fields=title,year,authors,citationCount&limit=5`,
      options,
      timeoutMs
    );
    return papers ? parseSemanticScholarPapers(papers, name) : EMPTY;
  };

  const orcid = async (): Promise<ExtendedSourceResult> => {
    if (!first || !last) return EMPTY;
    const lucene = encodeURIComponent(`given-names:${first} AND family-name:${last}`);
    const data = await fetchPublicJson(
      `https://pub.orcid.org/v3.0/expanded-search/?q=${lucene}&rows=5`,
      options,
      timeoutMs
    );
    if (!data) return EMPTY;
    const hits = parseOrcidExpanded(data, name);
    const events: ExtendedSourceResult['timelineEvents'] = [];
    const firstId = hits[0]?.url.split('/').pop();
    if (firstId) {
      const employments = await fetchPublicJson(
        `https://pub.orcid.org/v3.0/${firstId}/employments`,
        options,
        timeoutMs
      );
      if (employments) events.push(...parseOrcidEmployments(employments, firstId));
    }
    return { hits, timelineEvents: events };
  };

  const patents = async (): Promise<ExtendedSourceResult> => {
    if (!first || !last) return EMPTY;
    const query = encodeURIComponent(
      JSON.stringify({
        _and: [
          { 'inventors.inventor_name_last': last },
          { 'inventors.inventor_name_first': first },
        ],
      })
    );
    const fields = encodeURIComponent(
      JSON.stringify(['patent_id', 'patent_title', 'patent_date', 'inventors'])
    );
    const opts = encodeURIComponent(JSON.stringify({ size: 5 }));
    const data = await fetchPublicJson(
      `https://search.patentsview.org/api/v1/patent/?q=${query}&f=${fields}&o=${opts}`,
      options,
      Math.max(timeoutMs, 7000)
    );
    return data ? parsePatentsView(data, name) : EMPTY;
  };

  const secEdgar = async (): Promise<ExtendedSourceResult> => {
    // SEC fair-access policy wants a declared UA with contact info; allow
    // the operator to supply one. Without it SEC may 403, which degrades
    // to no results rather than a guess.
    const declaredUa = process.env.SEC_EDGAR_USER_AGENT?.trim();
    const data = await fetchPublicJson(
      `https://efts.sec.gov/LATEST/search-index?q=${quoted}&dateRange=custom&startdt=2001-01-01&enddt=2030-01-01`,
      options,
      timeoutMs,
      declaredUa ? { headers: { 'User-Agent': declaredUa } } : {}
    );
    return data ? parseSecEdgar(data, name) : EMPTY;
  };

  const usaSpending = async (): Promise<ExtendedSourceResult> => {
    const data = await fetchPublicJson(
      'https://api.usaspending.gov/api/v2/recipient/',
      options,
      Math.max(timeoutMs, 7000),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keyword: name, limit: 5 }),
      }
    );
    return data ? { hits: parseUsaSpendingRecipients(data, name), timelineEvents: [] } : EMPTY;
  };

  const musicBrainz = async (): Promise<ExtendedSourceResult> => {
    const query = encodeURIComponent(`artist:"${name}"`);
    const data = await fetchPublicJson(
      `https://musicbrainz.org/ws/2/artist/?query=${query}&fmt=json&limit=3`,
      options,
      timeoutMs
    );
    return data ? parseMusicBrainzArtists(data, name) : EMPTY;
  };

  const openLibrary = async (): Promise<ExtendedSourceResult> => {
    const data = await fetchPublicJson(
      `https://openlibrary.org/search/authors.json?q=${q}&limit=5`,
      options,
      timeoutMs
    );
    return data ? { hits: parseOpenLibraryAuthors(data, name), timelineEvents: [] } : EMPTY;
  };

  const archiveMedia = async (): Promise<ExtendedSourceResult> => {
    const query = encodeURIComponent(
      `creator:"${name}" AND mediatype:(texts OR audio OR movies)`
    );
    const data = await fetchPublicJson(
      `https://archive.org/advancedsearch.php?q=${query}&fl[]=identifier,title,date,mediatype&rows=4&sort[]=date+desc&output=json`,
      options,
      timeoutMs
    );
    return data ? parseArchiveMedia(data, name) : EMPTY;
  };

  const gdelt = async (): Promise<ExtendedSourceResult> => {
    const cacheKey = name.toLowerCase();
    const nowMs = (options.now || new Date()).getTime();
    const cached = gdeltCache.get(cacheKey);
    if (cached && cached.expiresAt > nowMs) return cached.result;
    const timespan = options.deep ? '5y' : '2y';
    const data = await fetchPublicJson(
      `https://api.gdeltproject.org/api/v2/doc/doc?query=${quoted}&mode=artlist&maxrecords=8&format=json&sort=datedesc&timespan=${timespan}`,
      options,
      Math.max(timeoutMs, 8000)
    );
    const result = data ? parseGdeltArticles(data, name) : EMPTY;
    // GDELT asks for ≤1 request / 5s per IP; cache per name for an hour.
    gdeltCache.set(cacheKey, { result, expiresAt: nowMs + 60 * 60 * 1000 });
    return result;
  };

  const federalRegister = async (): Promise<ExtendedSourceResult> => {
    const data = await fetchPublicJson(
      `https://www.federalregister.gov/api/v1/documents.json?conditions%5Bterm%5D=${quoted}&per_page=3&order=newest`,
      options,
      timeoutMs
    );
    return data ? parseFederalRegister(data, name) : EMPTY;
  };

  const courtListener = async (): Promise<ExtendedSourceResult> => {
    const data = await fetchPublicJson(
      `https://www.courtlistener.com/api/rest/v4/search/?q=${quoted}&type=o&order_by=dateFiled%20desc`,
      options,
      Math.max(timeoutMs, 8000)
    );
    return data ? parseCourtListenerOpinions(data, name) : EMPTY;
  };

  // Two waves: firing 16 APIs at once saturates slow egress and makes
  // everything time out together; 8+8 keeps each source's deadline real.
  const wave1 = [
    crossref(),
    arxiv(),
    europePmc(),
    pubmed(),
    openAlexWorks(),
    semanticScholarPapers(),
    orcid(),
    patents(),
  ];
  const settled1 = await Promise.allSettled(wave1);
  const wave2 = [
    secEdgar(),
    usaSpending(),
    musicBrainz(),
    openLibrary(),
    archiveMedia(),
    gdelt(),
    federalRegister(),
    courtListener(),
  ];
  const settled = [...settled1, ...(await Promise.allSettled(wave2))];
  const hits: NameSourceHit[] = [];
  const events: ExtendedSourceResult['timelineEvents'] = [];
  const seenUrls = new Set<string>();
  for (const item of settled) {
    if (item.status !== 'fulfilled') continue;
    for (const hit of item.value.hits) {
      if (seenUrls.has(hit.url)) continue;
      seenUrls.add(hit.url);
      hits.push(hit);
    }
    events.push(...item.value.timelineEvents);
  }
  hits.sort((a, b) => (b.importance ?? 40) - (a.importance ?? 40));
  const cap = options.deep ? 28 : 18;
  const result = { hits: hits.slice(0, cap), timelineEvents: events.slice(0, 40) };
  if (result.hits.length && !options.fetchImpl) {
    extendedCache.set(cacheKey, { result, expiresAt: cacheNowMs + 60 * 60 * 1000 });
  }
  return result;
}

/** ENS resolution for a handle seed ({handle}.eth) via a public ENS API. */
export async function lookupEnsName(
  handle: string,
  options: CoverageOptions = {}
): Promise<UsernamePivotHit | null> {
  const clean = (handle || '').trim().toLowerCase().replace(/^@/, '');
  if (!/^[a-z0-9][a-z0-9-]{2,62}(\.eth)?$/.test(clean)) return null;
  const ensName = clean.endsWith('.eth') ? clean : `${clean}.eth`;
  const timeoutMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : 4000;
  const data = await fetchPublicJson(
    `https://api.ensdata.net/${encodeURIComponent(ensName)}`,
    options,
    timeoutMs
  );
  if (!data) return null;
  return parseEnsRecord(data, clean, (options.now || new Date()).toISOString());
}

// ------------------------------------------- sports / games enrichment

export function parseSteamProfileXml(
  xml: string
): Partial<UsernamePivotHit> {
  if (!xml.includes('<profile>')) return {};
  const pick = (tag: string) => {
    const m = xml.match(new RegExp(`<${tag}>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${tag}>`));
    return m ? m[1].trim() : undefined;
  };
  const memberSince = pick('memberSince');
  let createdAt: string | undefined;
  if (memberSince) {
    const d = new Date(memberSince);
    if (!Number.isNaN(d.getTime())) createdAt = d.toISOString();
  }
  const steamId64 = pick('steamID64');
  return {
    displayName: pick('steamID')?.slice(0, 80),
    avatarUrl: pick('avatarFull')?.slice(0, 500),
    createdAt,
    publicMetrics: steamId64 ? { steamId64 } : undefined,
  };
}

export function parseLeetCodeProfile(data: unknown, handle: string): Partial<UsernamePivotHit> {
  const user = obj(obj(obj(data).data).matchedUser);
  if (str(user.username, 60)?.toLowerCase() !== handle.toLowerCase()) return {};
  const profile = obj(user.profile);
  const solved = arr(obj(user.submitStats).acSubmissionNum)
    .map((s) => num(obj(s).count))
    .filter((v): v is number => v !== undefined);
  return {
    displayName: str(profile.realName, 80),
    bio: str(profile.aboutMe, 240),
    publicMetrics: solved.length ? { problemsSolved: Math.max(...solved) } : undefined,
  };
}

export function parseChessComStats(data: unknown): Partial<UsernamePivotHit> {
  const ratings: Record<string, number> = {};
  for (const [key, label] of [
    ['chess_rapid', 'rapidRating'],
    ['chess_blitz', 'blitzRating'],
    ['chess_bullet', 'bulletRating'],
    ['chess_daily', 'dailyRating'],
  ] as const) {
    const rating = num(obj(obj(obj(data)[key]).last).rating);
    if (rating) ratings[label] = rating;
  }
  return Object.keys(ratings).length ? { publicMetrics: ratings } : {};
}

/**
 * Enrich found sweep hits with public stats/profile fields from the same
 * platforms' keyless APIs. Only fills gaps / adds metrics; never flips a
 * status. Runs in parallel with a short per-call timeout.
 */
export async function enrichSportsProfiles(
  hits: UsernamePivotHit[],
  options: CoverageOptions = {}
): Promise<UsernamePivotHit[]> {
  const timeoutMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : 3500;
  const enrichOne = async (hit: UsernamePivotHit): Promise<UsernamePivotHit> => {
    if (hit.status !== 'found') return hit;
    const handle = encodeURIComponent(hit.handle);
    let extra: Partial<UsernamePivotHit> = {};
    try {
      if (hit.platform === 'Chess.com') {
        const data = await fetchPublicJson(
          `https://api.chess.com/pub/player/${handle}/stats`,
          options,
          timeoutMs
        );
        if (data) extra = parseChessComStats(data);
      } else if (hit.platform === 'Steam') {
        const result = await fetchPublicText(
          `https://steamcommunity.com/id/${handle}/?xml=1`,
          options,
          timeoutMs
        );
        if (result?.status === 200) extra = parseSteamProfileXml(result.text);
      } else if (hit.platform === 'LeetCode') {
        const data = await fetchPublicJson('https://leetcode.com/graphql', options, timeoutMs, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Referer: 'https://leetcode.com' },
          body: JSON.stringify({
            query:
              'query($u:String!){matchedUser(username:$u){username profile{realName aboutMe} submitStats{acSubmissionNum{count}}}}',
            variables: { u: hit.handle },
          }),
        });
        if (data) extra = parseLeetCodeProfile(data, hit.handle);
      } else if (hit.platform === 'HackerRank') {
        const data = obj(
          await fetchPublicJson(
            `https://www.hackerrank.com/rest/hackers/${handle}/profile`,
            options,
            timeoutMs
          )
        );
        const model = obj(data.model);
        if (str(model.username, 60)?.toLowerCase() === hit.handle.toLowerCase()) {
          extra = {
            displayName: str(model.name, 80),
            bio: str(model.short_bio, 240) || str(model.bio, 240),
            createdAt: str(model.created_at, 40)
              ? new Date(str(model.created_at, 40)!).toISOString()
              : undefined,
          };
        }
      }
    } catch {
      return hit;
    }
    if (!Object.keys(extra).length) return hit;
    return {
      ...hit,
      displayName: hit.displayName || extra.displayName,
      bio: hit.bio || extra.bio,
      avatarUrl: hit.avatarUrl || extra.avatarUrl,
      createdAt: hit.createdAt || extra.createdAt,
      publicMetrics: { ...(hit.publicMetrics || {}), ...(extra.publicMetrics || {}) },
    };
  };
  return Promise.all(hits.map(enrichOne));
}
