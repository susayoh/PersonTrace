import type { DisambiguatedSource, PersonTraceSearchHit } from '../types/persontrace';
import { classifySourceCategory } from './entityExtractors';
import { normalizeSourceUrlKey } from './caseNotesStore';

export type EvidenceDateRange = 'all' | '30d' | '1y' | 'older';

export interface EvidenceFocusFilter {
  kind: 'domain' | 'handle' | 'date' | 'url';
  value: string;
  label: string;
}

export interface EvidenceFilterOptions {
  query?: string;
  category?: string;
  dateRange?: EvidenceDateRange;
  showHidden?: boolean;
  hiddenUrlSet?: Set<string>;
  pinnedUrlSet?: Set<string>;
  focus?: EvidenceFocusFilter | null;
  hitMetaByUrl?: Map<string, PersonTraceSearchHit>;
  nowMs?: number;
}

export function extractSourceDomain(source: Pick<DisambiguatedSource, 'url' | 'domain'>): string {
  if (source.domain) return source.domain.replace(/^www\./i, '').toLowerCase();
  try {
    return new URL(source.url).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return '';
  }
}

export function parsePublishedTimestampMs(raw?: string): number | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const direct = Date.parse(trimmed);
  if (Number.isFinite(direct)) return direct;

  const relMatch = trimmed.match(/^(\d+)\s+(minute|hour|day|week|month|year)s?\s+ago$/i);
  if (relMatch) {
    const qty = Number(relMatch[1]);
    const unit = relMatch[2].toLowerCase();
    const unitMs =
      unit === 'minute'
        ? 60_000
        : unit === 'hour'
          ? 3_600_000
          : unit === 'day'
            ? 86_400_000
            : unit === 'week'
              ? 604_800_000
              : unit === 'month'
                ? 2_592_000_000
                : 31_536_000_000;
    return Date.now() - qty * unitMs;
  }

  return null;
}

export function getNormalizedSourceCategory(source: Pick<DisambiguatedSource, 'url' | 'domain'>): string {
  return classifySourceCategory(source.url, source.domain || extractSourceDomain(source));
}

export function matchesEvidenceFocus(
  source: DisambiguatedSource,
  focus: EvidenceFocusFilter | null | undefined,
  hitMeta?: PersonTraceSearchHit
): boolean {
  if (!focus) return true;
  const needle = focus.value.trim().toLowerCase();
  if (!needle) return true;

  if (focus.kind === 'url') {
    return normalizeSourceUrlKey(source.url) === normalizeSourceUrlKey(focus.value);
  }
  if (focus.kind === 'domain') {
    const dom = extractSourceDomain(source);
    return dom === needle || dom.endsWith(`.${needle}`);
  }
  if (focus.kind === 'handle') {
    const clean = needle.replace(/^@+/, '');
    const hay = `${source.title} ${source.url} ${source.snippet}`.toLowerCase();
    return hay.includes(`@${clean}`) || hay.includes(`/${clean}`) || hay.includes(clean);
  }
  if (focus.kind === 'date') {
    const pub = (hitMeta?.publishedDate || '').trim();
    const hay = `${pub} ${source.title} ${source.snippet}`.toLowerCase();
    if (needle.length >= 7 && hay.includes(needle.slice(0, 7))) return true;
    const year = needle.slice(0, 4);
    return Boolean(year) && hay.includes(year);
  }
  return true;
}

export function filterAndSortEvidence<T extends DisambiguatedSource>(
  sources: T[],
  options: EvidenceFilterOptions
): T[] {
  const q = (options.query || '').trim().toLowerCase();
  const category = options.category && options.category !== 'All' ? options.category : null;
  const dateRange: EvidenceDateRange = options.dateRange || 'all';
  const nowMs = options.nowMs ?? Date.now();
  const hiddenSet = options.hiddenUrlSet;
  const pinnedSet = options.pinnedUrlSet;
  const showHidden = Boolean(options.showHidden);

  const day30Ms = 30 * 86_400_000;
  const year1Ms = 365 * 86_400_000;

  return sources
    .filter((src) => {
      const urlKey = normalizeSourceUrlKey(src.url);
      if (!showHidden && hiddenSet?.has(urlKey)) return false;

      if (category && getNormalizedSourceCategory(src) !== category) {
        return false;
      }

      if (q) {
        const hay = `${src.title} ${src.url} ${src.domain} ${src.snippet}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }

      const hitMeta = options.hitMetaByUrl?.get(urlKey);
      if (dateRange !== 'all') {
        const ts = parsePublishedTimestampMs(hitMeta?.publishedDate);
        if (ts === null) return false;
        const age = Math.max(0, nowMs - ts);
        if (dateRange === '30d' && age > day30Ms) return false;
        if (dateRange === '1y' && age > year1Ms) return false;
        if (dateRange === 'older' && age <= year1Ms) return false;
      }

      if (!matchesEvidenceFocus(src, options.focus, hitMeta)) {
        return false;
      }

      return true;
    })
    .sort((a, b) => {
      if (!pinnedSet) return 0;
      const ap = pinnedSet.has(normalizeSourceUrlKey(a.url)) ? 1 : 0;
      const bp = pinnedSet.has(normalizeSourceUrlKey(b.url)) ? 1 : 0;
      return bp - ap;
    });
}
