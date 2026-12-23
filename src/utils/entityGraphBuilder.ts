import type {
  CandidateProfile,
  DisambiguatedSource,
  EntityGraphEdge,
  EntityGraphNode,
  OrganizationEntity,
  PivotBundle,
} from '../types/persontrace';
import { extractHandlesFromSources } from './entityExtractors';

function sanitizeExternalUrl(urlStr?: string | null): string | undefined {
  if (!urlStr || typeof urlStr !== 'string') return undefined;
  const trimmed = urlStr.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function normalizeHandle(raw: string): string {
  return raw.trim().replace(/^@+/, '').toLowerCase();
}

function normalizeDomainValue(raw: string): string {
  let clean = raw.trim().toLowerCase();
  clean = clean.replace(/^https?:\/\//i, '');
  clean = clean.split(/[/?#]/)[0] || '';
  clean = clean.replace(/^www\./, '');
  clean = clean.replace(/\.+$/, '');
  return clean;
}

function clampWeight(raw: number | undefined, fallback = 0.5): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Number(Math.max(0.1, Math.min(1, raw)).toFixed(2));
}

function inferSourceDomain(urlStr: string, fallbackDomain?: string): string {
  if (fallbackDomain && fallbackDomain.trim()) {
    return normalizeDomainValue(fallbackDomain);
  }
  try {
    return new URL(urlStr).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return '';
  }
}


/** Normalize an organization name for dedupe (generic, no person-specific aliases). */
export function normalizeOrgName(name: string): string {
  return (name || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\b(inc|corp|corporation|company|co|ltd|llc|plc|gmbh|sa|ag|the)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function orgDateRange(org: OrganizationEntity): string {
  const start = org.startDate?.slice(0, 4);
  const end = org.endDate?.slice(0, 4);
  if (start && end) return `${start}–${end}`;
  if (start) return `since ${start}`;
  if (end) return `until ${end}`;
  return '';
}

export interface EntityGraphData {
  nodes: EntityGraphNode[];
  edges: EntityGraphEdge[];
}

/**
 * Builds a deterministic, deduplicated entity relationship graph connecting the central
 * seed node, disambiguated candidate profiles, confirmed pivot handles/emails/domains,
 * auto-extracted @handles, and top source domains using signal weights.
 */
export function buildEntityGraph(
  seedLabel: string,
  candidates: CandidateProfile[] = [],
  pivots?: PivotBundle | null,
  rawSources: DisambiguatedSource[] = []
): EntityGraphData {
  const cleanSeed = (seedLabel || '').trim();
  const hasCandidates = Array.isArray(candidates) && candidates.length > 0;
  const foundUsers = (pivots?.usernames || [])
    .filter((u) => u.status === 'found' && (u.corroborated === true || (!u.derivedFromName && u.expansionDepth !== 2)))
    .slice(0, 24);
  const hasEmailPivot = Boolean(pivots?.email);
  const hasDomainPivot = Boolean(pivots?.domain);
  const hasRawSources = Array.isArray(rawSources) && rawSources.length > 0;

  if (
    !cleanSeed &&
    !hasCandidates &&
    foundUsers.length === 0 &&
    !hasEmailPivot &&
    !hasDomainPivot &&
    !hasRawSources
  ) {
    return { nodes: [], edges: [] };
  }

  const nodeMap = new Map<string, EntityGraphNode>();
  const edgeMap = new Map<string, EntityGraphEdge>();

  const upsertNode = (node: EntityGraphNode): string => {
    const safeUrl = sanitizeExternalUrl(node.url);
    const existing = nodeMap.get(node.id);
    if (existing) {
      nodeMap.set(node.id, {
        ...existing,
        confidence:
          existing.confidence === undefined
            ? node.confidence
            : node.confidence === undefined
              ? existing.confidence
              : Math.max(existing.confidence, node.confidence),
        url: existing.url || safeUrl,
        meta: existing.meta || node.meta,
        avatarUrl: existing.avatarUrl || sanitizeExternalUrl(node.avatarUrl),
        importance: Math.max(existing.importance || 0, node.importance || 0) || undefined,
        verified: existing.verified || node.verified,
        depth: existing.depth ?? node.depth,
        provenance: existing.provenance || node.provenance,
      });
      return node.id;
    }
    nodeMap.set(node.id, {
      ...node,
      url: safeUrl,
      avatarUrl: sanitizeExternalUrl(node.avatarUrl),
    });
    return node.id;
  };

  const upsertEdge = (source: string, target: string, relation: string, weight: number, verified?: boolean, detail?: string) => {
    if (!source || !target || source === target) return;
    if (!nodeMap.has(source) || !nodeMap.has(target)) return;
    const key = `${source}|${target}|${relation}`;
    const normWeight = clampWeight(weight);
    const existing = edgeMap.get(key);
    if (existing) {
      existing.weight = Math.max(existing.weight, normWeight);
      existing.verified = existing.verified || verified;
      existing.detail = existing.detail || detail;
      return;
    }
    edgeMap.set(key, {
      source,
      target,
      relation,
      weight: normWeight,
      verified,
      detail,
    });
  };

  const seedId = `seed:${(cleanSeed || 'subject').toLowerCase().replace(/\s+/g, '_')}`;
  upsertNode({
    id: seedId,
    label: cleanSeed || 'Seed Subject',
    type: 'seed',
    confidence: 100,
    meta: 'Query seed',
    importance: 100,
  });

  // Track confirmed pivot username IDs so candidates can link directly to them
  const pivotHandleNodes = new Map<string, string[]>();
  for (const hit of foundUsers) {
    const normHandle = normalizeHandle(hit.handle);
    if (!normHandle) continue;
    const platformKey = hit.platform.trim().toLowerCase();
    const id = `user:${platformKey}:${normHandle}`;
    upsertNode({
      id,
      label: `@${normHandle}`,
      type: 'username',
      confidence: 92,
      url: hit.url,
      meta: hit.platform,
      avatarUrl: hit.avatarUrl,
      importance: hit.corroborated ? 72 : 60,
      depth: hit.expansionDepth,
      provenance: hit.discoveredFrom ? `Linked from ${hit.discoveredFrom}` : undefined,
    });
    upsertEdge(seedId, id, 'username_match', 0.88);
    const list = pivotHandleNodes.get(normHandle) || [];
    list.push(id);
    pivotHandleNodes.set(normHandle, list);
  }

  let emailPivotId: string | null = null;
  if (pivots?.email?.email) {
    const normEmail = pivots.email.email.trim().toLowerCase();
    emailPivotId = `email:${normEmail}`;
    upsertNode({
      id: emailPivotId,
      label: normEmail,
      type: 'email',
      confidence: pivots.email.gravatarFound ? 98 : 80,
      url: pivots.email.gravatarFound ? pivots.email.gravatarUrl : undefined,
      meta: pivots.email.providerHint || (pivots.email.disposableLikely ? 'Disposable likely' : 'Email'),
    });
    upsertEdge(
      seedId,
      emailPivotId,
      'exact_email',
      pivots.email.gravatarFound ? 0.98 : 0.78
    );
  }

  let domainPivotId: string | null = null;
  if (pivots?.domain?.domain) {
    const normDomain = normalizeDomainValue(pivots.domain.domain);
    if (normDomain) {
      domainPivotId = `domain:${normDomain}`;
      upsertNode({
        id: domainPivotId,
        label: normDomain,
        type: 'domain',
        confidence: pivots.domain.rdapCreatedAt ? 92 : 76,
        url: `https://${normDomain}`,
        meta:
          pivots.domain.rdapRegistrar ||
          (pivots.domain.rdapCreatedAt
            ? `Reg ${pivots.domain.rdapCreatedAt.slice(0, 10)}`
            : 'Domain'),
      });
      upsertEdge(seedId, domainPivotId, 'domain_match', 0.88);
      if (emailPivotId && pivots.email?.domain && normalizeDomainValue(pivots.email.domain) === normDomain) {
        upsertEdge(emailPivotId, domainPivotId, 'domain_match', 0.85);
      }
    }
  }


  // Organization entities (employers, founded/owned companies, affiliations)
  // from the corroborated/Wikidata-matched entity. Employer signals from
  // candidates merge into these by normalized name/alias instead of
  // creating duplicate nodes.
  const orgNodeByKey = new Map<string, string>();
  const orgRelationRank = (r: string) =>
    r === 'founded' ? 5 : r === 'owner' ? 4 : r === 'position' ? 3 : r === 'employer' ? 2 : 1;
  const sortedOrgs = [...(pivots?.organizations || [])]
    .filter((o) => !/^owner of\b/i.test(o.name) && !(o.relation === 'owner' && /'s\s|roadster|vehicle/i.test(o.name)) && !/\bholdings?\s+(i{1,3}|iv|v|\d+)\b/i.test(o.name))
    .sort((a, b) =>
      (orgRelationRank(b.relation) + (b.startDate ? 2 : 0)) -
        (orgRelationRank(a.relation) + (a.startDate ? 2 : 0)) ||
      b.confidence - a.confidence)
    .slice(0, 12);
  for (const org of sortedOrgs) {
    const id = org.wikidataId ? `org:${org.wikidataId}` : `org:${normalizeOrgName(org.name).replace(/\s+/g, '_')}`;
    const range = orgDateRange(org);
    upsertNode({
      id,
      label: org.name,
      type: 'organization',
      confidence: org.confidence,
      url: org.sourceUrl,
      meta: range ? `${org.relationLabel} · ${range}` : org.relationLabel,
      importance: Math.min(92, 58 + orgRelationRank(org.relation) * 7),
      provenance: `${org.relationLabel}${range ? ` (${range})` : ''} — via ${org.source}`,
    });
    upsertEdge(seedId, id, org.relation, Math.max(0.45, Math.min(0.95, org.confidence / 100)), false,
      `${org.relationLabel}${range ? ` · ${range}` : ''}`);
    for (const key of [org.name, ...(org.aliases || [])]) {
      const norm = normalizeOrgName(key);
      if (norm && !orgNodeByKey.has(norm)) orgNodeByKey.set(norm, id);
    }
  }

  // Add disambiguated candidates and link signals, handles, emails, domains, and top source domains
  for (const cand of candidates) {
    const candId = `candidate:${cand.id.trim() || cand.label.toLowerCase().replace(/\s+/g, '_')}`;
    const conf = Math.max(0, Math.min(100, Math.round(cand.confidence)));
    upsertNode({
      id: candId,
      label: cand.label,
      type: 'candidate',
      confidence: conf,
      meta: cand.roles[0] || cand.locations[0] || `${conf}% confidence`,
      avatarUrl: cand.avatarUrl || cand.avatarUrls?.[0],
      importance: Math.min(96, 62 + conf * 0.34),
    });
    upsertEdge(seedId, candId, 'candidate_match', Math.max(0.2, conf / 100));

    // Link explicit candidate usernames
    for (const rawHandle of cand.usernames || []) {
      const normHandle = normalizeHandle(rawHandle);
      if (!normHandle) continue;
      const linkedPivotIds = pivotHandleNodes.get(normHandle);
      if (linkedPivotIds && linkedPivotIds.length > 0) {
        for (const pid of linkedPivotIds) {
          upsertEdge(candId, pid, 'username_match', 0.88);
        }
      } else {
        const uid = `user:handle:${normHandle}`;
        upsertNode({
          id: uid,
          label: `@${normHandle}`,
          type: 'username',
          confidence: Math.min(90, conf),
          meta: 'Handle',
        });
        upsertEdge(candId, uid, 'username_match', 0.72);
      }
    }

    // Link signals (exact_email, username_match, domain_match, dhash_avatar)
    for (const sig of cand.signals || []) {
      const weight = clampWeight(sig.weight, 0.5);
      const val = (sig.value || '').trim();
      if (!val) continue;

      if (sig.type === 'exact_email') {
        const eid = `email:${val.toLowerCase()}`;
        upsertNode({
          id: eid,
          label: val.toLowerCase(),
          type: 'email',
          confidence: Math.round(weight * 100),
          meta: 'Exact email',
        });
        upsertEdge(candId, eid, 'exact_email', weight);
      } else if (sig.type === 'domain_match') {
        const nd = normalizeDomainValue(val);
        if (!nd) continue;
        const did = `domain:${nd}`;
        upsertNode({
          id: did,
          label: nd,
          type: 'domain',
          confidence: Math.round(weight * 100),
          url: `https://${nd}`,
          meta: 'Matched domain',
        });
        upsertEdge(candId, did, 'domain_match', weight);
      } else if (sig.type === 'username_match') {
        const nh = normalizeHandle(val);
        if (!nh) continue;
        const linkedPivotIds = pivotHandleNodes.get(nh);
        if (linkedPivotIds && linkedPivotIds.length > 0) {
          for (const pid of linkedPivotIds) {
            upsertEdge(candId, pid, 'username_match', weight);
          }
        } else {
          const uid = `user:handle:${nh}`;
          upsertNode({
            id: uid,
            label: `@${nh}`,
            type: 'username',
            confidence: Math.round(weight * 100),
            meta: 'Matched handle',
          });
          upsertEdge(candId, uid, 'username_match', weight);
        }
      } else if (sig.type === 'employer') {
        // Only corroborated candidates contribute org nodes from signals;
        // merge into Wikidata orgs by name/alias when present.
        if (conf < 65) continue;
        const norm = normalizeOrgName(val);
        if (!norm) continue;
        let oid = orgNodeByKey.get(norm);
        if (!oid) {
          if (orgNodeByKey.size >= 14) continue;
          oid = `org:${norm.replace(/\s+/g, '_')}`;
          upsertNode({
            id: oid,
            label: val,
            type: 'organization',
            confidence: Math.round(weight * 100),
            meta: 'Employer',
            importance: 66,
            provenance: 'Employer signal from candidate profile',
          });
          orgNodeByKey.set(norm, oid);
        }
        upsertEdge(candId, oid, 'employer', weight, false, 'Employed by');
        upsertEdge(seedId, oid, 'employer', Math.min(weight, 0.85), false, 'Employed by');
      } else if (sig.type === 'dhash_avatar') {
        upsertEdge(seedId, candId, 'dhash_avatar', weight, false, val);
      } else if (sig.type === 'verified_link') {
        upsertEdge(seedId, candId, 'verified_link', weight, true, val);
      } else if (sig.type === 'identity_link') {
        upsertEdge(seedId, candId, 'identity_link', weight, false, val);
      }
    }

    // Link top 4 unique source domains per candidate
    const domainCounts = new Map<string, { count: number; sampleUrl?: string }>();
    for (const src of cand.sources || []) {
      const d = inferSourceDomain(src.url, src.domain);
      if (!d) continue;
      const cur = domainCounts.get(d) || { count: 0, sampleUrl: sanitizeExternalUrl(src.url) };
      cur.count += 1;
      if (!cur.sampleUrl) cur.sampleUrl = sanitizeExternalUrl(src.url);
      domainCounts.set(d, cur);
    }

    const topDomains = Array.from(domainCounts.entries())
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, 4);

    for (const [dom, info] of topDomains) {
      const alreadyDomainId = `domain:${dom}`;
      if (nodeMap.has(alreadyDomainId)) {
        upsertEdge(candId, alreadyDomainId, 'mentioned_on', Math.min(0.8, 0.35 + info.count * 0.1));
      } else {
        const sdomId = `source_domain:${dom}`;
        upsertNode({
          id: sdomId,
          label: dom,
          type: 'source_domain',
          url: info.sampleUrl,
          meta: `${info.count} ${info.count === 1 ? 'source' : 'sources'}`,
        });
        upsertEdge(candId, sdomId, 'mentioned_on', Math.min(0.75, 0.3 + info.count * 0.1));
      }
    }
  }

  // Always connect auto-extracted @handles and top source_domain nodes from rawSources
  // so the graph stays informative even when disambiguation returned 0 candidates.
  if (hasRawSources) {
    const discoveredHandles = extractHandlesFromSources(rawSources, 6);
    for (const h of discoveredHandles) {
      const existingPivotIds = pivotHandleNodes.get(h.handle);
      if (existingPivotIds && existingPivotIds.length > 0) {
        continue;
      }
      const handleId = `user:handle:${h.handle}`;
      const alreadyExists = nodeMap.has(handleId);
      if (!alreadyExists) {
        upsertNode({
          id: handleId,
          label: `@${h.handle}`,
          type: 'username',
          confidence: Math.min(82, 55 + h.sourceCount * 10),
          url: h.sampleUrl,
          meta: `${h.platformHint} (${h.sourceCount} ${h.sourceCount === 1 ? 'hit' : 'hits'})`,
        });
      }
      if (!hasCandidates || !alreadyExists) {
        upsertEdge(seedId, handleId, 'extracted_handle', Math.min(0.8, 0.45 + h.sourceCount * 0.12));
      }
    }

    const fallbackDomainCounts = new Map<string, { count: number; sampleUrl?: string }>();
    for (const src of rawSources) {
      const d = inferSourceDomain(src.url, src.domain);
      if (!d) continue;
      const cur = fallbackDomainCounts.get(d) || { count: 0, sampleUrl: sanitizeExternalUrl(src.url) };
      cur.count += 1;
      if (!cur.sampleUrl) cur.sampleUrl = sanitizeExternalUrl(src.url);
      fallbackDomainCounts.set(d, cur);
    }

    const topFallbackDomains = Array.from(fallbackDomainCounts.entries())
      .sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0]))
      .slice(0, hasCandidates ? 6 : 10);

    for (const [dom, info] of topFallbackDomains) {
      const alreadyDomainId = `domain:${dom}`;
      const sdomId = `source_domain:${dom}`;
      if (nodeMap.has(alreadyDomainId)) {
        if (!hasCandidates) {
          upsertEdge(seedId, alreadyDomainId, 'mentioned_on', Math.min(0.75, 0.3 + info.count * 0.1));
        }
        continue;
      }
      const alreadySourceExists = nodeMap.has(sdomId);
      if (!alreadySourceExists) {
        upsertNode({
          id: sdomId,
          label: dom,
          type: 'source_domain',
          url: info.sampleUrl,
          meta: `${info.count} ${info.count === 1 ? 'source' : 'sources'}`,
        });
      }
      if (!hasCandidates || !alreadySourceExists) {
        upsertEdge(seedId, sdomId, 'mentioned_on', Math.min(0.72, 0.28 + info.count * 0.1));
      }
    }
  }

  // Identity-expansion graph: verified/unverified links with provenance.
  // This is the richest relationship data we have; it used to be dropped.
  const identity = pivots?.identityGraph;
  if (identity) {
    const verifiedUrls = new Set<string>();
    for (const link of identity.links) {
      if (link.verified) { verifiedUrls.add(link.fromUrl); verifiedUrls.add(link.toUrl); }
    }
    const idByUrl = new Map<string, string>();
    for (const node of nodeMap.values()) if (node.url) idByUrl.set(node.url, node.id);
    for (const inode of identity.nodes) {
      const safe = sanitizeExternalUrl(inode.url);
      if (!safe) continue;
      let id = idByUrl.get(safe);
      if (!id) {
        const host = inferSourceDomain(safe);
        const isProfile = Boolean(inode.handle);
        id = isProfile
          ? `user:${inode.platform.trim().toLowerCase()}:${normalizeHandle(inode.handle!)}`
          : `domain:${host}`;
        if (!nodeMap.has(id)) {
          upsertNode({
            id,
            label: isProfile ? `@${normalizeHandle(inode.handle!)}` : host,
            type: isProfile ? 'username' : 'domain',
            url: safe,
            meta: inode.platform,
            avatarUrl: inode.avatarUrl,
            importance: verifiedUrls.has(inode.url) ? 78 : inode.depth === 2 ? 52 : 62,
            verified: verifiedUrls.has(inode.url),
            depth: inode.depth,
            provenance: inode.discoveredFrom ? `Linked from ${inode.discoveredFrom}` : undefined,
          });
        }
        idByUrl.set(safe, id);
      } else {
        const existing = nodeMap.get(id)!;
        existing.verified = existing.verified || verifiedUrls.has(inode.url);
        existing.avatarUrl = existing.avatarUrl || sanitizeExternalUrl(inode.avatarUrl);
        existing.depth = existing.depth ?? inode.depth;
        existing.provenance = existing.provenance ||
          (inode.discoveredFrom ? `Linked from ${inode.discoveredFrom}` : undefined);
        if (verifiedUrls.has(inode.url)) existing.importance = Math.max(existing.importance || 0, 78);
      }
    }
    for (const link of identity.links) {
      const from = idByUrl.get(sanitizeExternalUrl(link.fromUrl) || '');
      const to = idByUrl.get(sanitizeExternalUrl(link.toUrl) || '');
      if (from && to && from !== to) {
        upsertEdge(from, to, link.kind, link.verified ? 0.95 : 0.55, link.verified, link.detail);
      }
    }
  }

  // Cap at 60 nodes: keep seed/candidates/verified/identities, prune sources.
  let nodes = Array.from(nodeMap.values());
  if (nodes.length > 60) {
    const rank = (n: EntityGraphNode) =>
      (n.type === 'seed' ? 1000 : n.type === 'candidate' ? 900 : n.type === 'organization' ? 500 : 0) +
      (n.verified ? 200 : 0) + (n.importance || 0) +
      (n.type === 'source_domain' ? -100 : 0);
    nodes = nodes.sort((a, b) => rank(b) - rank(a)).slice(0, 60);
    const keep = new Set(nodes.map((n) => n.id));
    return { nodes, edges: Array.from(edgeMap.values()).filter((e) => keep.has(e.source) && keep.has(e.target)) };
  }
  return { nodes, edges: Array.from(edgeMap.values()) };
}
