import type { PersonTraceHistoryRecord } from '../types/persontrace';
import { extractDiscoveredIdentifiers } from './entityExtractors';
import { normalizeSourceUrlKey } from './caseNotesStore';

export interface SubjectComparisonReport {
  leftLabel: string;
  rightLabel: string;
  sharedDomains: string[];
  sharedHandles: string[];
  sharedOrganizations: string[];
  sharedUrls: Array<{ url: string; title: string; domain: string }>;
  sharedEmails: string[];
  overlapScore: number;
}

function collectSubjectTokens(record: PersonTraceHistoryRecord) {
  const bundle = record.result;
  const domains = new Set<string>();
  const handles = new Set<string>();
  const orgs = new Set<string>();
  const emails = new Set<string>();
  const urls = new Map<string, { url: string; title: string; domain: string }>();

  if (bundle.seed.domain) {
    domains.add(bundle.seed.domain.replace(/^https?:\/\//i, '').replace(/^www\./i, '').split(/[/?#]/)[0].toLowerCase());
  }
  if (bundle.seed.alias) {
    handles.add(bundle.seed.alias.replace(/^@+/, '').trim().toLowerCase());
  }
  if (bundle.seed.email) {
    emails.add(bundle.seed.email.trim().toLowerCase());
  }

  const allSources = [
    ...(bundle.hits || []).map((h) => ({ title: h.title, url: h.url, domain: h.domain, snippet: h.snippet || '' })),
    ...((bundle.disambiguation?.candidates || []).flatMap((c) => c.sources)),
    ...(bundle.disambiguation?.unassignedSources || []),
  ];

  for (const s of allSources) {
    const key = normalizeSourceUrlKey(s.url);
    if (key && !urls.has(key)) {
      urls.set(key, { url: s.url, title: s.title || s.domain, domain: (s.domain || '').replace(/^www\./i, '').toLowerCase() });
    }
    if (s.domain) {
      domains.add(s.domain.replace(/^www\./i, '').toLowerCase());
    }
  }

  for (const u of bundle.pivots?.usernames || []) {
    if (u.status === 'found' && u.handle) {
      handles.add(u.handle.replace(/^@+/, '').trim().toLowerCase());
    }
  }
  if (bundle.pivots?.email?.email) {
    emails.add(bundle.pivots.email.email.trim().toLowerCase());
  }
  if (bundle.pivots?.domain?.domain) {
    domains.add(bundle.pivots.domain.domain.replace(/^www\./i, '').toLowerCase());
  }

  for (const c of bundle.disambiguation?.candidates || []) {
    for (const u of c.usernames || []) {
      handles.add(u.replace(/^@+/, '').trim().toLowerCase());
    }
    for (const sig of c.signals || []) {
      if (sig.type === 'employer' && sig.value.trim()) {
        orgs.add(sig.value.trim().toLowerCase());
      } else if (sig.type === 'exact_email' && sig.value.trim()) {
        emails.add(sig.value.trim().toLowerCase());
      } else if (sig.type === 'domain_match' && sig.value.trim()) {
        domains.add(sig.value.replace(/^www\./i, '').trim().toLowerCase());
      }
    }
  }

  const discovered = extractDiscoveredIdentifiers(allSources, bundle.seed.fullName);
  for (const h of discovered.handles) handles.add(h.handle.toLowerCase());
  for (const d of discovered.domains) domains.add(d.domain.toLowerCase());
  for (const o of discovered.orgs) orgs.add(o.toLowerCase());

  return { domains, handles, orgs, emails, urls };
}

function intersectSorted(a: Set<string>, b: Set<string>): string[] {
  const out: string[] = [];
  for (const val of a) {
    if (val && b.has(val)) out.push(val);
  }
  return out.sort();
}

export function compareSavedSubjects(
  left: PersonTraceHistoryRecord,
  right: PersonTraceHistoryRecord
): SubjectComparisonReport {
  const lt = collectSubjectTokens(left);
  const rt = collectSubjectTokens(right);

  const sharedDomains = intersectSorted(lt.domains, rt.domains);
  const sharedHandles = intersectSorted(lt.handles, rt.handles);
  const sharedOrganizations = intersectSorted(lt.orgs, rt.orgs);
  const sharedEmails = intersectSorted(lt.emails, rt.emails);

  const sharedUrls: Array<{ url: string; title: string; domain: string }> = [];
  for (const [k, meta] of lt.urls.entries()) {
    if (rt.urls.has(k)) sharedUrls.push(meta);
  }

  const rawPoints =
    sharedEmails.length * 35 +
    sharedHandles.length * 22 +
    sharedUrls.length * 14 +
    sharedOrganizations.length * 12 +
    sharedDomains.length * 6;
  const overlapScore = Math.min(100, rawPoints);

  return {
    leftLabel: left.label,
    rightLabel: right.label,
    sharedDomains,
    sharedHandles,
    sharedOrganizations,
    sharedUrls: sharedUrls.slice(0, 20),
    sharedEmails,
    overlapScore,
  };
}
