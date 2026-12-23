import type {
  DomainPivotResult,
  EmailPivotResult,
  PersonTraceResultBundle,
  TimelineEvent,
  UsernamePivotHit,
} from '../types/persontrace';
import { normalizeSourceUrlKey } from './caseNotesStore';

function buildEventKey(date: string, url: string): string {
  return `${date.slice(0, 10)}|${normalizeSourceUrlKey(url)}`;
}

export function mergeUsernamePivotIntoBundle(
  bundle: PersonTraceResultBundle,
  incomingHits: UsernamePivotHit[]
): { bundle: PersonTraceResultBundle; addedFound: number } {
  const existingPivots = bundle.pivots || { usernames: [], timelineEvents: [] };
  const mergedMap = new Map<string, UsernamePivotHit>();
  const priorFoundKeys = new Set<string>();

  for (const u of existingPivots.usernames) {
    const key = `${u.platform.toLowerCase()}|${u.handle.toLowerCase()}`;
    mergedMap.set(key, u);
    if (u.status === 'found') priorFoundKeys.add(key);
  }

  let addedFound = 0;
  for (const u of incomingHits) {
    const key = `${u.platform.toLowerCase()}|${u.handle.toLowerCase()}`;
    mergedMap.set(key, u);
    if (u.status === 'found' && !priorFoundKeys.has(key)) {
      addedFound++;
    }
  }

  const mergedEvents: TimelineEvent[] = [...existingPivots.timelineEvents];
  const seenEventKeys = new Set(mergedEvents.map((e) => buildEventKey(e.date, e.sourceUrl)));

  for (const hit of incomingHits) {
    if (hit.status !== 'found' || !hit.createdAt) continue;
    const iso = hit.createdAt.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) continue;
    const key = buildEventKey(iso, hit.url);
    if (seenEventKeys.has(key)) continue;
    seenEventKeys.add(key);
    mergedEvents.push({
      id: `tl_pivot_${mergedEvents.length + 1}_${iso.replace(/-/g, '')}`,
      date: iso,
      precision: 'day',
      category: 'account_created',
      label: `${hit.platform} account created (@${hit.handle})`,
      sourceUrl: hit.url,
      confidence: 90,
    });
  }
  mergedEvents.sort((a, b) => a.date.localeCompare(b.date));

  return {
    addedFound,
    bundle: {
      ...bundle,
      pivots: {
        ...existingPivots,
        usernames: Array.from(mergedMap.values()),
        timelineEvents: mergedEvents,
      },
    },
  };
}

export function mergeDomainPivotIntoBundle(
  bundle: PersonTraceResultBundle,
  domainResult: DomainPivotResult
): { bundle: PersonTraceResultBundle; addedEvents: number } {
  const existingPivots = bundle.pivots || { usernames: [], timelineEvents: [] };
  const mergedEvents: TimelineEvent[] = [...existingPivots.timelineEvents];
  const seenEventKeys = new Set(mergedEvents.map((e) => buildEventKey(e.date, e.sourceUrl)));
  let addedEvents = 0;

  if (domainResult.rdapCreatedAt) {
    const iso = domainResult.rdapCreatedAt.slice(0, 10);
    const url = `https://${domainResult.domain}`;
    const key = buildEventKey(iso, url);
    if (/^\d{4}-\d{2}-\d{2}$/.test(iso) && !seenEventKeys.has(key)) {
      seenEventKeys.add(key);
      mergedEvents.push({
        id: `tl_dom_${mergedEvents.length + 1}_${iso.replace(/-/g, '')}`,
        date: iso,
        precision: 'day',
        category: 'domain_registered',
        label: `Domain registered: ${domainResult.domain}${domainResult.rdapRegistrar ? ` (${domainResult.rdapRegistrar})` : ''}`,
        sourceUrl: url,
        confidence: 92,
      });
      addedEvents++;
    }
  }

  if (domainResult.wayback?.earliestArchiveDate) {
    const iso = domainResult.wayback.earliestArchiveDate.slice(0, 10);
    const url = domainResult.wayback.snapshotUrl || `https://web.archive.org/web/*/${domainResult.domain}`;
    const key = buildEventKey(iso, url);
    if (/^\d{4}-\d{2}-\d{2}$/.test(iso) && !seenEventKeys.has(key)) {
      seenEventKeys.add(key);
      mergedEvents.push({
        id: `tl_wb_${mergedEvents.length + 1}_${iso.replace(/-/g, '')}`,
        date: iso,
        precision: 'day',
        category: 'web_mention',
        label: `Earliest Wayback snapshot: ${domainResult.domain}`,
        sourceUrl: url,
        confidence: 88,
      });
      addedEvents++;
    }
  }

  mergedEvents.sort((a, b) => a.date.localeCompare(b.date));

  return {
    addedEvents,
    bundle: {
      ...bundle,
      pivots: {
        ...existingPivots,
        domain: domainResult,
        timelineEvents: mergedEvents,
      },
    },
  };
}

export function mergeEmailPivotIntoBundle(
  bundle: PersonTraceResultBundle,
  emailResult: EmailPivotResult
): PersonTraceResultBundle {
  const existingPivots = bundle.pivots || { usernames: [], timelineEvents: [] };
  return {
    ...bundle,
    pivots: {
      ...existingPivots,
      email: emailResult,
    },
  };
}
