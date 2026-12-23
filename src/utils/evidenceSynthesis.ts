import type {
  CandidateProfile,
  CoverageHealth,
  OrganizationEntity,
  PersonTraceResultBundle,
  SynthesisFinding,
  SynthesisReport,
  TimelineEvent,
  UsernamePivotHit,
} from '../types/persontrace';

/** Corroborated = name-matched derived profile, user-asserted alias profile,
 * or verified depth-2 identity node. Unverified depth-2 links are leads. */
export function isCorroboratedProfile(u: UsernamePivotHit): boolean {
  return u.status === 'found' && (u.corroborated === true || (!u.derivedFromName && u.expansionDepth !== 2));
}

export function computeCoverageHealth(usernames: UsernamePivotHit[] = []): CoverageHealth {
  const sitesChecked = usernames.length;
  const profilesFound = usernames.filter((u) => u.status === 'found').length;
  const corroboratedProfiles = usernames.filter(isCorroboratedProfile).length;
  const timedOut = usernames.filter((u) => u.status === 'timeout').length;
  const unknown = usernames.filter((u) => u.status === 'unknown' || u.status === 'error').length;
  const completed = sitesChecked - timedOut;
  const completionPercent = sitesChecked ? Math.round((completed / sitesChecked) * 100) : 100;
  const degraded = sitesChecked >= 20 && completionPercent < 70;
  return {
    sitesChecked,
    profilesFound,
    corroboratedProfiles,
    timedOut,
    unknown,
    completionPercent,
    degraded,
    note: degraded
      ? `Coverage degraded: ${timedOut}/${sitesChecked} profile checks timed out, so absence here is not evidence of absence. Re-run or use FAST/DEEP to retry.`
      : sitesChecked
        ? `${profilesFound} profile(s) found across ${sitesChecked} checks (${completionPercent}% completed).`
        : 'No username sweep was run for this seed.',
  };
}

const cite = (title: string, url: string) => ({ title, url });

export function buildEvidenceSynthesis(input: {
  seedLabel: string;
  subjectDescription?: string;
  candidates?: CandidateProfile[];
  usernames?: UsernamePivotHit[];
  organizations?: OrganizationEntity[];
  timelineEvents?: TimelineEvent[];
  hits?: PersonTraceResultBundle['hits'];
  identityLinks?: { verified: number; unverified: number };
  enginesUsed?: string[];
}): SynthesisReport {
  const candidates = [...(input.candidates || [])].sort((a, b) => b.confidence - a.confidence);
  const top = candidates[0];
  const usernames = input.usernames || [];
  const found = usernames.filter((u) => u.status === 'found');
  const corroborated = found.filter(isCorroboratedProfile);
  const leads = found.filter((u) => !isCorroboratedProfile(u));
  const relationRank: Record<string, number> = { founded: 0, employer: 1, position: 2, member: 3, educated_at: 4, affiliated: 5, owner: 6 };
  const orgs = [...(input.organizations || [])]
    .filter((o) => !/^owner of\b/i.test(o.name) && !(o.relation === 'owner' && /'s\s|roadster|vehicle/i.test(o.name)) && !/\bholdings?\s+(i{1,3}|iv|v|\d+)\b/i.test(o.name))
    .sort((a, b) => (relationRank[a.relation] ?? 7) - (relationRank[b.relation] ?? 7) || b.confidence - a.confidence)
    .slice(0, 10);
  const timeline = [...(input.timelineEvents || [])].sort(
    (a, b) => (b.importance || 0) - (a.importance || 0) || a.date.localeCompare(b.date)
  );
  const coverage = computeCoverageHealth(usernames);
  const findings: SynthesisFinding[] = [];

  if (top) {
    findings.push({
      text: `${top.label} is the leading candidate at ~${Math.round(top.confidence)}% estimated confidence, based on ${top.sources.length} linked source(s)${top.signals.length ? ` and signals: ${top.signals.slice(0, 4).map((s) => `${s.type.replaceAll('_', ' ')} (${s.value})`).join(', ')}` : ''}.`,
      citations: top.sources.slice(0, 3).map((s) => cite(s.title, s.url)),
      strength: top.confidence >= 65 ? 'strong' : top.confidence >= 45 ? 'moderate' : 'weak',
    });
  } else {
    findings.push({
      text: `No candidate cluster met the corroboration threshold for ${input.seedLabel}. Treat every result below as an unverified lead, not an identification.`,
      citations: [],
      strength: 'weak',
    });
  }
  // subjectDescription renders as the synthesis subtitle; repeating it as a finding is noise.
  if (corroborated.length) {
    findings.push({
      text: `${corroborated.length} profile(s) corroborate the seed identity (${corroborated.slice(0, 6).map((u) => u.platform).join(', ')}${corroborated.length > 6 ? ', …' : ''}).`,
      citations: corroborated.slice(0, 4).map((u) => cite(`${u.platform} @${u.handle}`, u.url)),
      strength: corroborated.length >= 3 ? 'strong' : 'moderate',
    });
  }
  if (leads.length) {
    findings.push({
      text: `${leads.length} additional handle match(es) exist but do not name this person (${leads.slice(0, 6).map((u) => u.platform).join(', ')}); they are leads only and were not counted as identity evidence.`,
      citations: leads.slice(0, 3).map((u) => cite(`${u.platform} @${u.handle}`, u.url)),
      strength: 'weak',
    });
  }
  if (orgs.length) {
    findings.push({
      text: `Affiliations found: ${orgs.slice(0, 8).map((o) => `${o.relationLabel} ${o.name}`).join('; ')}.`,
      citations: orgs.slice(0, 3).map((o) => cite(o.name, o.sourceUrl)),
      strength: 'strong',
    });
  }
  if (input.identityLinks && (input.identityLinks.verified || input.identityLinks.unverified)) {
    findings.push({
      text: `Identity graph contains ${input.identityLinks.verified} verified link(s) and ${input.identityLinks.unverified} unverified lead link(s).`,
      citations: [],
      strength: input.identityLinks.verified ? 'strong' : 'weak',
    });
  }
  const dated = timeline.filter((e) => e.category !== 'web_mention');
  if (dated.length) {
    findings.push({
      text: `Timeline spans ${[...dated].sort((a, b) => a.date.localeCompare(b.date))[0]?.date.slice(0, 4) || ''}–${[...dated].sort((a, b) => a.date.localeCompare(b.date))[dated.length - 1]?.date.slice(0, 4) || ''} with ${timeline.length} dated event(s); strongest: ${timeline.slice(0, 3).map((e) => `${e.date.slice(0, 10)} ${e.label}`).join('; ')}.`,
      citations: [...new Map(timeline.slice(0, 6).map((e) => [e.sourceUrl, cite(e.label, e.sourceUrl)])).values()].slice(0, 3),
      strength: 'moderate',
    });
  }

  const contradictions: string[] = [];
  if (candidates.length > 1 && candidates[1].confidence >= 40) {
    contradictions.push(
      `A second candidate (${candidates[1].label}, ~${Math.round(candidates[1].confidence)}%) also has meaningful support; do not merge their sources.`
    );
  }
  const unassigned = 0; // caller surfaces unassigned separately; kept explicit in unknowns below
  void unassigned;

  const unknowns: string[] = [];
  if (!top || top.confidence < 65) unknowns.push('Identity is not established to high confidence; add an alias, domain, email, or photo seed to corroborate.');
  if (!orgs.length) unknowns.push('No organization affiliation was corroborated from structured sources.');
  if (!dated.length) unknowns.push('No structured life/career timeline was available (often means no matched Wikidata entity or source timeouts).');
  if (coverage.degraded) unknowns.push(coverage.note);
  if (!(input.enginesUsed || []).some((e) => /gemini/i.test(e))) {
    unknowns.push('Gemini synthesis/disambiguation was not active for this trace; deterministic evidence rules were used.');
  }

  const headline = top
    ? `${top.label} — ~${Math.round(top.confidence)}% estimated confidence · ${corroborated.length} corroborated profile(s) · ${orgs.length} organization(s) · ${timeline.length} timeline event(s)`
    : `${input.seedLabel} — no corroborated candidate yet · ${leads.length} profile lead(s) · ${corroborated.length} corroborated profile(s) · ${coverage.completionPercent}% sweep completion`;

  return {
    headline,
    findings,
    organizations: orgs.map((o) => `${o.relationLabel} ${o.name}${o.startDate ? ` (since ${o.startDate.slice(0, 4)})` : ''}`),
    timelineHighlights: timeline.slice(0, 6).map((e) => `${e.date.slice(0, 10)} — ${e.label}`),
    contradictions,
    unknowns,
    coverage,
    generatedBy: 'deterministic',
  };
}

export function synthesisReportToText(report: SynthesisReport): string {
  const lines = [report.headline, ''];
  for (const f of report.findings) lines.push(`• ${f.text}`);
  if (report.contradictions.length) lines.push('', 'Contradictions / ambiguity:', ...report.contradictions.map((c) => `• ${c}`));
  if (report.unknowns.length) lines.push('', 'Unknowns:', ...report.unknowns.map((u) => `• ${u}`));
  lines.push('', `Coverage: ${report.coverage.note}`);
  return lines.join('\n');
}
