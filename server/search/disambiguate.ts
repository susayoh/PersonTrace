import { GoogleGenAI, Type, type Schema } from '@google/genai';
import { extractDomain } from '../../src/utils/searchHelpers';
import {
  extractDiscoveredIdentifiers,
  extractHandlesFromSources,
  normalizeCleanDomain,
} from '../../src/utils/entityExtractors';
import { redactSecretQueryParams } from './serperProvider';
import {
  calibrateDeterministicConfidence,
  calibrateGeminiConfidence,
  hasNegativeIdentityCue,
} from '../../src/utils/confidenceCalibration';
import type {
  CandidateProfile,
  DisambiguatedSource,
  DisambiguationResult,
  EntityMatchSignal,
  EntityMatchSignalType,
  PersonSeedInput,
} from '../../src/types/persontrace';

export interface AvatarClusterInput {
  dHashHex: string | null;
  matchedUrls: string[];
  avatarUrls?: string[];
  similarityScore?: number;
}

export interface DisambiguateOptions {
  aiClient?: GoogleGenAI | null;
  timeoutMs?: number;
  model?: string;
  backupModels?: string[];
  retryDelayMs?: number;
}

const VALID_SIGNAL_TYPES = new Set<EntityMatchSignalType>([
  'exact_email',
  'username_match',
  'location',
  'employer',
  'dhash_avatar',
  'domain_match',
  'verified_link',
  'identity_link',
  'name_only',
]);

const DEFAULT_TIMEOUT_MS = 18_000;
const DEFAULT_MODEL = 'gemini-3.5-flash-lite';
const DEFAULT_BACKUP_MODELS = ['gemini-helium'];
const DEFAULT_RETRY_DELAY_MS = 650;

function isTransientGeminiError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '');
  return /\b(?:503|429|500|502|504)\b|UNAVAILABLE|RESOURCE_EXHAUSTED|DEADLINE_EXCEEDED|timeout|timed out|high demand|overloaded/i.test(
    msg
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export const DISAMBIGUATION_RESPONSE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    querySeed: { type: Type.STRING },
    candidates: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          id: { type: Type.STRING },
          label: { type: Type.STRING },
          confidence: { type: Type.NUMBER },
          summary: { type: Type.STRING },
          locations: { type: Type.ARRAY, items: { type: Type.STRING } },
          roles: { type: Type.ARRAY, items: { type: Type.STRING } },
          usernames: { type: Type.ARRAY, items: { type: Type.STRING } },
          avatarUrls: { type: Type.ARRAY, items: { type: Type.STRING } },
          signals: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                type: {
                  type: Type.STRING,
                  enum: [
                    'exact_email',
                    'username_match',
                    'location',
                    'employer',
                    'dhash_avatar',
                    'domain_match',
                    'verified_link',
                    'identity_link',
                    'name_only',
                  ],
                },
                value: { type: Type.STRING },
                weight: { type: Type.NUMBER },
              },
              required: ['type', 'value', 'weight'],
            },
          },
          sources: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                title: { type: Type.STRING },
                url: { type: Type.STRING },
                snippet: { type: Type.STRING },
                domain: { type: Type.STRING },
              },
              required: ['title', 'url', 'snippet', 'domain'],
            },
          },
        },
        required: [
          'id',
          'label',
          'confidence',
          'summary',
          'locations',
          'roles',
          'usernames',
          'avatarUrls',
          'signals',
          'sources',
        ],
      },
    },
    unassignedSources: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          title: { type: Type.STRING },
          url: { type: Type.STRING },
          snippet: { type: Type.STRING },
          domain: { type: Type.STRING },
        },
        required: ['title', 'url', 'snippet', 'domain'],
      },
    },
  },
  required: ['querySeed', 'candidates', 'unassignedSources'],
};

export function formatQuerySeed(seed: Partial<PersonSeedInput>): string {
  const parts = [
    seed.fullName?.trim(),
    seed.alias?.trim(),
    seed.email?.trim(),
    seed.domain?.trim(),
  ].filter((v): v is string => Boolean(v));
  if (parts.length > 0) return parts.join(' · ');
  if (seed.profilePhotoDHash) return `avatar:${seed.profilePhotoDHash}`;
  return seed.profilePhotoFilename?.trim() || 'unspecified-seed';
}

function normalizeSource(raw: Partial<DisambiguatedSource>): DisambiguatedSource | null {
  const url = typeof raw?.url === 'string' ? raw.url.trim() : '';
  if (!url) return null;
  const domain =
    typeof raw?.domain === 'string' && raw.domain.trim()
      ? raw.domain.trim().toLowerCase()
      : extractDomain(url);
  return {
    title: typeof raw?.title === 'string' && raw.title.trim() ? raw.title.trim() : domain,
    url,
    snippet: typeof raw?.snippet === 'string' ? raw.snippet.trim() : '',
    domain,
  };
}

function normalizeStringArray(value: unknown, max = 12): string[] {
  if (!Array.isArray(value)) return [];
  return Array.from(
    new Set(
      value
        .map((v) => (typeof v === 'string' ? v.trim() : ''))
        .filter(Boolean)
    )
  ).slice(0, max);
}

function normalizeSignal(raw: unknown): EntityMatchSignal | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const rawType = String(obj.type || '').trim() as EntityMatchSignalType;
  const type: EntityMatchSignalType = VALID_SIGNAL_TYPES.has(rawType)
    ? rawType
    : 'name_only';
  const value = typeof obj.value === 'string' ? obj.value.trim() : '';
  if (!value) return null;
  const numWeight = typeof obj.weight === 'number' && Number.isFinite(obj.weight) ? obj.weight : 0.3;
  const weight = Number(Math.max(0.1, Math.min(1, numWeight)).toFixed(2));
  return { type, value, weight };
}

export function buildFallbackDisambiguation(
  seed: Partial<PersonSeedInput>,
  rawSources: DisambiguatedSource[],
  errorReason?: string
): DisambiguationResult {
  const cleanedSources = rawSources
    .map((s) => normalizeSource(s))
    .filter((s): s is DisambiguatedSource => s !== null);
  return {
    querySeed: formatQuerySeed(seed),
    candidates: [],
    unassignedSources: cleanedSources,
    disambiguationMode: 'empty',
    ...(errorReason ? { disambiguationError: errorReason } : {}),
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Whole-token containment: alias "samortiz" must not match "samanthaortiz". */
function containsToken(textLower: string, token: string): boolean {
  if (!token) return false;
  return new RegExp(`(?<![a-z0-9_])${escapeRegExp(token)}(?![a-z0-9_])`).test(textLower);
}

const NICKNAMES: Record<string, string[]> = {
  james: ['jim', 'jimmy', 'jamie'], katherine: ['kat', 'kate', 'kathy', 'kitty'],
  robert: ['bob', 'rob', 'bobby'], william: ['bill', 'will', 'billy', 'liam'],
  elizabeth: ['liz', 'betty', 'beth', 'eliza'], michael: ['mike', 'mick'],
  david: ['dave'], stephen: ['steve'], steven: ['steve'], thomas: ['tom', 'tommy'],
  samuel: ['sam'], samantha: ['sam'], alexander: ['alex'], alexandra: ['alex'],
  christopher: ['chris'], christina: ['chris', 'tina'], joseph: ['joe', 'joey'],
  benjamin: ['ben'], daniel: ['dan', 'danny'], matthew: ['matt'],
  nicholas: ['nick'], patrick: ['pat'], patricia: ['pat', 'patty'],
  susan: ['sue'], deborah: ['deb'], kimberly: ['kim'], timothy: ['tim'],
  edward: ['ed', 'ted', 'eddie'], theodore: ['ted', 'theo'], john: ['jack', 'johnny'],
  margaret: ['peggy', 'maggie'], richard: ['rick', 'dick', 'rich'],
  lawrence: ['larry'], gerald: ['jerry'], andrew: ['andy', 'drew'],
  anthony: ['tony'], stephanie: ['steph'], victoria: ['vicky', 'tori'],
  rebecca: ['becky'], abigail: ['abby'], joshua: ['josh'], zachary: ['zach'],
  nathan: ['nate'], lucas: ['luke'], jennifer: ['jen', 'jenny'],
  jessica: ['jess'], amanda: ['mandy'], jonathan: ['jon'], frederick: ['fred'],
  albert: ['al', 'bert'], alfred: ['al', 'fred'], walter: ['walt'],
  harold: ['harry'], henry: ['harry', 'hank'], charles: ['chuck', 'charlie'],
  francis: ['frank'], eleanor: ['ellie', 'nora'], penelope: ['penny'],
  isabella: ['bella', 'izzy'], olivia: ['liv'], sophia: ['sophie'],
};

/** True when `variant` plausibly is the same first name as `seedFirst`. */
function isFirstNameVariant(seedFirst: string, variant: string): boolean {
  if (!seedFirst || !variant) return false;
  if (variant === seedFirst) return true;
  if ((NICKNAMES[seedFirst] || []).includes(variant)) return true;
  // Prefix / transliteration variants: Kat~Katherine, Yousef~Yusuf (shared
  // 3-letter onset), Ana~Anna.
  if (variant.length >= 3 && seedFirst.startsWith(variant)) return true;
  if (seedFirst.length >= 3 && variant.startsWith(seedFirst)) return true;
  if (variant.length < 4 || seedFirst.length < 4) return false;
  if (variant[0] !== seedFirst[0]) return false;
  // Small edit distance only: Yousef~Yusuf yes, Martin~Marcus no.
  const dp = Array.from({ length: variant.length + 1 }, (_, i) => i);
  for (let j = 1; j <= seedFirst.length; j++) {
    let prev = dp[0];
    dp[0] = j;
    for (let i = 1; i <= variant.length; i++) {
      const cur = dp[i];
      dp[i] = Math.min(
        dp[i] + 1,
        dp[i - 1] + 1,
        prev + (variant[i - 1] === seedFirst[j - 1] ? 0 : 1)
      );
      prev = cur;
    }
  }
  return dp[variant.length] <= 2;
}

interface SourceAnalysis {
  src: DisambiguatedSource;
  textLower: string;
  emailHit: boolean;
  domainHit: boolean;
  aliasHit: boolean;
  strongSeed: boolean;
  nameHit: boolean;
  nameConflict: boolean;
  negativeCue: boolean;
  orgs: string[];
  roles: string[];
  handles: string[];
}

/**
 * Deterministic TypeScript fallback clusterer used when Gemini is unavailable, errors,
 * times out, or returns zero candidates for non-empty search hits.
 *
 * Clustering is anchored on seed identifiers when they exist: a source with an
 * exact email / seed-domain host / exact alias token anchors the cluster, and
 * other sources join only if they share context (org/handle, or role with no
 * competing org) with the anchored set. Without anchors (name-only seed), the
 * largest internally-consistent org/handle group wins and the rest stay
 * unassigned instead of merging every homonym into one candidate. Confidence
 * comes from `calibrateDeterministicConfidence`, tuned on eval/confidence.
 */
export function buildDeterministicFallbackDisambiguation(
  seed: Partial<PersonSeedInput>,
  rawSources: DisambiguatedSource[],
  errorReason?: string
): DisambiguationResult {
  const seenSourceKeys = new Set<string>();
  const cleanedSources = rawSources
    .map((s) => normalizeSource(s))
    .filter((s): s is DisambiguatedSource => s !== null)
    .filter((s) => {
      // Duplicate records (e.g. three identical ORCID search hits) must not
      // manufacture a candidate cluster out of one repeated source.
      const urlKey = s.url.toLowerCase().replace(/\/$/, '');
      const titleKey = `${s.domain}|${s.title.toLowerCase().replace(/\s+/g, ' ').trim()}`;
      if (seenSourceKeys.has(urlKey) || seenSourceKeys.has(titleKey)) return false;
      seenSourceKeys.add(urlKey);
      seenSourceKeys.add(titleKey);
      return true;
    });

  if (cleanedSources.length === 0) {
    return buildFallbackDisambiguation(seed, [], errorReason);
  }

  const seedName = (seed.fullName || '').trim();
  const seedAlias = (seed.alias || '').trim().replace(/^@+/, '').toLowerCase();
  const seedEmail = (seed.email || '').trim().toLowerCase();
  const seedDomain = normalizeCleanDomain(seed.domain, seed.domain);
  const seedHasIdentifiers = Boolean(seedAlias || seedEmail || seedDomain);
  const aliasOnlySeed = Boolean(seedAlias && !seedName && !seedEmail && !seedDomain);

  const seedNameLower = seedName.toLowerCase();
  const seedNameTokens = seedNameLower.split(/\s+/).filter((t) => t.length >= 2);
  const discovered = extractDiscoveredIdentifiers(cleanedSources, seedName);
  const topOrgs = discovered.orgs
    .filter((org) => !['GitHub', 'Reddit'].includes(org))
    .slice(0, 6);
  const topRoles = discovered.roles.slice(0, 4);
  const handleCounts = new Map(discovered.handles.map((h) => [h.handle, h.sourceCount]));

  const analyses: SourceAnalysis[] = cleanedSources.map((src) => {
    const text = `${src.title} ${src.snippet}`;
    const textLower = text.toLowerCase();
    const srcDom = normalizeCleanDomain(src.url, src.domain);

    const emailHit = Boolean(seedEmail && containsToken(textLower, seedEmail));
    // Domain evidence means the source is *hosted* on the seed domain (or a
    // subdomain). Merely mentioning the domain in a snippet is not evidence —
    // unrelated articles and lookalike domains do that.
    const domainHit = Boolean(
      seedDomain && (srcDom === seedDomain || srcDom.endsWith(`.${seedDomain}`))
    );
    const srcHandles = extractHandlesFromSources([src], 4).map((h) => h.handle);
    const aliasHit = Boolean(
      seedAlias && (containsToken(textLower, seedAlias) || srcHandles.includes(seedAlias))
    );

    let nameHit =
      seedNameLower.length > 0 &&
      (textLower.includes(seedNameLower) ||
        (seedNameTokens.length >= 2 && seedNameTokens.every((tok) => containsToken(textLower, tok))));
    if (!nameHit && seedNameTokens.length >= 2) {
      // Nickname / spelling variant of the first name with the same surname.
      const surname = seedNameTokens[seedNameTokens.length - 1];
      const before = new RegExp(`([a-z][a-z'-]+)\\s+${escapeRegExp(surname)}\\b`).exec(textLower);
      if (before && isFirstNameVariant(seedNameTokens[0], before[1])) nameHit = true;
    }

    // "Martin Webb" is not seed "Marcus Webb" just because the handle matches:
    // same surname preceded by a different first name, seed first name absent.
    let nameConflict = false;
    if (seedNameTokens.length >= 2 && !containsToken(textLower, seedNameTokens[0])) {
      const surname = seedNameTokens[seedNameTokens.length - 1];
      const before = new RegExp(`([a-z][a-z'-]+)\\s+${escapeRegExp(surname)}\\b`).exec(textLower);
      if (before && !isFirstNameVariant(seedNameTokens[0], before[1]) && before[1].length > 1) {
        nameConflict = true;
      }
    }

    const orgs = topOrgs.filter((org) =>
      containsToken(textLower, org.toLowerCase().split(/\s+/)[0])
    );
    const roles = topRoles.filter((role) =>
      new RegExp(`\\b${escapeRegExp(role)}\\b`, 'i').test(text)
    );
    const isProfileLike = [
      'x.com',
      'twitter.com',
      'github.com',
      'gitlab.com',
      'linkedin.com',
      'keybase.io',
    ].includes(srcDom);
    const handles = srcHandles.filter(
      (h) =>
        (handleCounts.get(h) || 0) >= 2 ||
        h === seedAlias ||
        (isProfileLike &&
          seedNameTokens.some((tok) => h.includes(tok.slice(0, 3))))
    );

    return {
      src,
      textLower,
      emailHit,
      domainHit,
      aliasHit,
      // An alias hit on a source that names a different person is not an anchor.
      strongSeed: emailHit || domainHit || (aliasHit && !nameConflict),
      nameHit,
      nameConflict,
      negativeCue: hasNegativeIdentityCue(text),
      orgs,
      roles,
      handles,
    };
  });

  const eligible = analyses.filter((a) => !a.negativeCue);
  const anchors = eligible.filter((a) => a.strongSeed);

  let matched: SourceAnalysis[] = [];

  if (anchors.length > 0) {
    // Context vocabulary of the anchored set. An org mentioned as a *former*
    // employer ("previously at Northlab") is not current shared context.
    const anchoredOrgs = new Set<string>();
    const anchoredRoles = new Set<string>();
    const anchoredHandles = new Set<string>();
    for (const a of anchors) {
      for (const org of a.orgs) {
        const former = new RegExp(
          `\\b(?:previously|formerly|ex-)\\b[^.]{0,40}${escapeRegExp(org.toLowerCase().split(/\\s+/)[0])}`
        ).test(a.textLower);
        if (!former) anchoredOrgs.add(org);
      }
      a.roles.forEach((r) => anchoredRoles.add(r));
      a.handles.forEach((h) => anchoredHandles.add(h));
    }

    matched = eligible.filter((a) => {
      if (a.strongSeed) return true;
      if (a.nameConflict) return false;
      const sharesOrg = a.orgs.some((o) => anchoredOrgs.has(o));
      const sharesHandle = a.handles.some((h) => anchoredHandles.has(h) && h !== seedAlias);
      const sharesRole = a.roles.some((r) => anchoredRoles.has(r));
      const hasCompetingOrg = a.orgs.some((o) => !anchoredOrgs.has(o));
      if ((sharesOrg || sharesHandle) && (a.nameHit || aliasOnlySeed)) return true;
      // Role-only corroboration is weak and generic ("Engineer"): accept it
      // only with a name mention and no competing employer attached.
      if (sharesRole && a.nameHit && !hasCompetingOrg) return true;
      return false;
    });
  } else {
    // No seed-identifier anchor. Cluster by shared org/handle context plus a
    // name mention, and keep only the strongest group so distinct homonym
    // clusters are never merged into one candidate.
    const contextual = eligible.filter(
      (a) =>
        !a.nameConflict &&
        (aliasOnlySeed || a.nameHit || !seedName) &&
        (a.orgs.length > 0 || a.handles.length > 0 || a.roles.length > 0)
    );
    const groups = new Map<string, SourceAnalysis[]>();
    for (const a of contextual) {
      const key = a.orgs[0] || a.handles[0] || a.roles[0] || 'name-only';
      const group = groups.get(key) || [];
      group.push(a);
      groups.set(key, group);
    }
    const ranked = Array.from(groups.values()).sort((g1, g2) => {
      const score = (g: SourceAnalysis[]) =>
        g.length * 2 +
        g.reduce((s, a) => s + a.orgs.length + a.handles.length, 0);
      return score(g2) - score(g1);
    });
    matched = ranked[0] || [];

    // Alias-only seed: a reused handle with no shared context beyond the
    // handle itself is not one person. Require a shared role/org/name token.
    if (aliasOnlySeed && matched.length >= 2) {
      const roleCounts = new Map<string, number>();
      const orgCounts = new Map<string, number>();
      for (const a of matched) {
        a.roles.forEach((r) => roleCounts.set(r, (roleCounts.get(r) || 0) + 1));
        a.orgs.forEach((o) => orgCounts.set(o, (orgCounts.get(o) || 0) + 1));
      }
      const hasSharedContext =
        Array.from(roleCounts.values()).some((n) => n >= 2) ||
        Array.from(orgCounts.values()).some((n) => n >= 2);
      if (!hasSharedContext) matched = [];
    }

    // Pure name-only mentions: surface as a weak cluster rather than nothing,
    // but only when the full name actually appears in >= 2 sources.
    if (matched.length < 2 && seedName) {
      const nameOnly = eligible.filter((a) => a.nameHit && !a.nameConflict);
      // Same-domain repeats (e.g. three distinct ORCID iDs sharing a name)
      // are ambiguity, not corroboration: require independent domains.
      const distinctDomains = new Set(nameOnly.map((a) => a.src.domain));
      if (nameOnly.length >= 2 && distinctDomains.size >= 2) matched = nameOnly;
    }
  }

  if (aliasOnlySeed && matched.length >= 2) {
    // A reused handle with no shared role/org/name context beyond the handle
    // itself is several people, not one candidate.
    const roleCounts = new Map<string, number>();
    const orgCounts = new Map<string, number>();
    for (const a of matched) {
      a.roles.forEach((r) => roleCounts.set(r, (roleCounts.get(r) || 0) + 1));
      a.orgs.forEach((o) => orgCounts.set(o, (orgCounts.get(o) || 0) + 1));
    }
    const hasSharedContext =
      Array.from(roleCounts.values()).some((n) => n >= 2) ||
      Array.from(orgCounts.values()).some((n) => n >= 2);
    if (!hasSharedContext) matched = [];
  }

  if (matched.length < 2) {
    return {
      querySeed: formatQuerySeed(seed),
      candidates: [],
      unassignedSources: cleanedSources,
      disambiguationMode: 'deterministic_fallback',
      ...(errorReason ? { disambiguationError: errorReason } : {}),
    };
  }

  const matchedUrls = new Set(matched.map((a) => a.src.url));
  const unmatchedSources = cleanedSources.filter((s) => !matchedUrls.has(s.url));
  const competingNameSources = analyses.filter(
    (a) => a.nameHit && !matchedUrls.has(a.src.url)
  ).length;

  const emailMatched = matched.some((a) => a.emailHit);
  const domainMatched = matched.some((a) => a.domainHit);
  const aliasMatched = matched.some((a) => a.aliasHit && !a.nameConflict);
  const matchedOrgs = Array.from(new Set(matched.flatMap((a) => a.orgs)));
  const matchedRoles = Array.from(new Set(matched.flatMap((a) => a.roles)));
  const matchedHandles = Array.from(
    new Set([
      ...matched.flatMap((a) => a.handles),
      ...(aliasMatched && seedAlias ? [seedAlias] : []),
    ])
  );

  const signals: EntityMatchSignal[] = [];
  if (emailMatched && seedEmail) {
    signals.push({ type: 'exact_email', value: seedEmail, weight: 0.96 });
  }
  if (domainMatched && seedDomain) {
    signals.push({ type: 'domain_match', value: seedDomain, weight: 0.86 });
  }
  for (const h of matchedHandles.slice(0, 3)) {
    signals.push({ type: 'username_match', value: `@${h}`, weight: 0.84 });
  }
  for (const org of matchedOrgs.slice(0, 3)) {
    signals.push({ type: 'employer', value: org, weight: 0.72 });
  }
  if (signals.length === 0 && seedName) {
    signals.push({ type: 'name_only', value: seedName, weight: 0.3 });
  }

  const primaryRoles = matchedRoles.slice(0, 4);
  const primaryOrgs = matchedOrgs.slice(0, 4);
  const primaryHandles = matchedHandles.slice(0, 6);

  const labelSuffixParts: string[] = [];
  if (primaryRoles[0] && primaryOrgs[0]) {
    labelSuffixParts.push(`${primaryRoles[0]}, ${primaryOrgs[0]}`);
  } else if (primaryOrgs[0]) {
    labelSuffixParts.push(primaryOrgs[0]);
  } else if (primaryRoles[0]) {
    labelSuffixParts.push(primaryRoles[0]);
  } else if (primaryHandles[0]) {
    labelSuffixParts.push(`@${primaryHandles[0]}`);
  }

  const displayName =
    seedName ||
    (primaryHandles[0] ? `@${primaryHandles[0]}` : seedDomain || seedEmail || 'Primary Subject');
  const label =
    labelSuffixParts.length > 0
      ? `${displayName} — ${labelSuffixParts.join(' · ')}`
      : displayName;

  const confidence = calibrateDeterministicConfidence({
    emailMatched,
    domainMatched,
    aliasMatched,
    strongSeedSources: matched.filter((a) => a.strongSeed).length,
    matchedSources: matched.length,
    nameMentionRatio: seedName
      ? matched.filter((a) => a.nameHit).length / matched.length
      : 0.5,
    sharedOrgCount: matchedOrgs.length,
    sharedRoleCount: matchedRoles.length,
    recurringHandleCount: matchedHandles.length,
    competingNameSources,
    seedHasIdentifiers,
    aliasOnlySeed,
  });

  const summaryBits: string[] = [];
  summaryBits.push(`Clustered ${matched.length} corroborating public sources`);
  if (primaryOrgs.length > 0)
    summaryBits.push(`associated with ${primaryOrgs.slice(0, 3).join(', ')}`);
  if (primaryHandles.length > 0)
    summaryBits.push(
      `including handle${primaryHandles.length > 1 ? 's' : ''} ${primaryHandles
        .slice(0, 3)
        .map((h) => `@${h}`)
        .join(', ')}`
    );
  const summary = `${summaryBits.join(' ')}.`;

  const candidate: CandidateProfile = {
    id: 'cand_fallback_1',
    label,
    confidence,
    summary,
    locations: [],
    roles: [
      ...primaryRoles,
      ...primaryOrgs.filter((org) => !primaryRoles.includes(org)).slice(0, 2),
    ].slice(0, 6),
    usernames: primaryHandles,
    avatarUrls: [],
    signals: signals.slice(0, 8),
    sources: matched.map((a) => a.src),
  };

  return {
    querySeed: formatQuerySeed(seed),
    candidates: [candidate],
    unassignedSources: unmatchedSources,
    disambiguationMode: 'deterministic_fallback',
    ...(errorReason ? { disambiguationError: errorReason } : {}),
  };
}

/**
 * Normalizes and validates raw JSON parsed from Gemini into a safe DisambiguationResult.
 * Ensures candidates are sorted by confidence descending, weights/scores are bounded,
 * and any rawSources omitted by the model are preserved inside unassignedSources.
 */
export function normalizeDisambiguationResult(
  parsed: unknown,
  seed: Partial<PersonSeedInput>,
  rawSources: DisambiguatedSource[]
): DisambiguationResult {
  if (!parsed || typeof parsed !== 'object') {
    return buildFallbackDisambiguation(seed, rawSources);
  }

  const obj = parsed as Record<string, unknown>;
  const rawCandidates = Array.isArray(obj.candidates) ? obj.candidates : [];
  const rawUnassigned = Array.isArray(obj.unassignedSources) ? obj.unassignedSources : [];

  const assignedUrls = new Set<string>();
  const candidates: CandidateProfile[] = [];

  for (let i = 0; i < rawCandidates.length; i++) {
    const entry = rawCandidates[i];
    if (!entry || typeof entry !== 'object') continue;
    const c = entry as Record<string, unknown>;

    const sources = (Array.isArray(c.sources) ? c.sources : [])
      .map((s) => normalizeSource(s as Partial<DisambiguatedSource>))
      .filter((s): s is DisambiguatedSource => s !== null);

    if (sources.length === 0) continue;

    for (const s of sources) {
      assignedUrls.add(s.url);
    }

    const signals = (Array.isArray(c.signals) ? c.signals : [])
      .map((sig) => normalizeSignal(sig))
      .filter((sig): sig is EntityMatchSignal => sig !== null);

    const rawConfidence =
      typeof c.confidence === 'number' && Number.isFinite(c.confidence) ? c.confidence : 0;
    // Model-self-reported confidence is uncalibrated: shrink it and cap it by
    // the strongest signal actually cited (see confidenceCalibration.ts,
    // tuned on eval/confidence) so name/employer-only matches can never
    // present as high confidence.
    const confidence = calibrateGeminiConfidence(
      rawConfidence,
      signals,
      sources.map((s) => `${s.title} ${s.snippet}`)
    );

    const label =
      typeof c.label === 'string' && c.label.trim()
        ? c.label.trim()
        : `Candidate ${i + 1}`;
    const id =
      typeof c.id === 'string' && c.id.trim()
        ? c.id.trim()
        : `cand_${i + 1}`;

    candidates.push({
      id,
      label,
      confidence,
      summary: typeof c.summary === 'string' ? c.summary.trim() : '',
      locations: normalizeStringArray(c.locations),
      roles: normalizeStringArray(c.roles),
      usernames: normalizeStringArray(c.usernames),
      avatarUrls: normalizeStringArray(c.avatarUrls),
      signals,
      sources,
    });
  }

  candidates.sort((a, b) => b.confidence - a.confidence);

  const unassignedSources: DisambiguatedSource[] = [];
  const seenUnassigned = new Set<string>();

  for (const s of rawUnassigned) {
    const norm = normalizeSource(s as Partial<DisambiguatedSource>);
    if (!norm || assignedUrls.has(norm.url) || seenUnassigned.has(norm.url)) continue;
    seenUnassigned.add(norm.url);
    unassignedSources.push(norm);
  }

  // Ensure no input source was silently dropped by the model
  for (const src of rawSources) {
    const norm = normalizeSource(src);
    if (!norm || assignedUrls.has(norm.url) || seenUnassigned.has(norm.url)) continue;
    seenUnassigned.add(norm.url);
    unassignedSources.push(norm);
  }

  return {
    querySeed:
      typeof obj.querySeed === 'string' && obj.querySeed.trim()
        ? obj.querySeed.trim()
        : formatQuerySeed(seed),
    candidates,
    unassignedSources,
  };
}

function resolveDefaultGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || !apiKey.trim() || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'PersonTrace-Engine/1.0',
      },
    },
  });
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Disambiguation timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

/**
 * Clusters raw search hits and dHash avatar clusters into distinct, confidence-scored
 * Candidate Profiles using gemini-3.5-flash-lite structured JSON output.
 * Always falls back cleanly (candidates: [], all rawSources in unassignedSources)
 * when Gemini is unavailable, errors, times out, or returns unparseable JSON.
 */
export async function disambiguateResults(
  seed: Partial<PersonSeedInput>,
  rawSources: DisambiguatedSource[],
  avatarClusters: AvatarClusterInput[] = [],
  options: DisambiguateOptions = {}
): Promise<DisambiguationResult> {
  const normalizedInputs = rawSources
    .map((s) => normalizeSource(s))
    .filter((s): s is DisambiguatedSource => s !== null);

  if (normalizedInputs.length === 0) {
    return buildFallbackDisambiguation(seed, []);
  }

  const aiClient =
    options.aiClient !== undefined ? options.aiClient : resolveDefaultGeminiClient();
  if (!aiClient) {
    const reason = 'GEMINI_API_KEY is not configured; used deterministic fallback clustering.';
    console.warn(`[disambiguate] ${reason}`);
    return buildDeterministicFallbackDisambiguation(seed, normalizedInputs, reason);
  }

  const timeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_TIMEOUT_MS;
  const model = options.model || DEFAULT_MODEL;
  const querySeed = formatQuerySeed(seed);

  const boundedSources = normalizedInputs.slice(0, 40);
  const prompt = [
    'You are the Entity Disambiguation Layer for Person Trace, an open-source public-footprint research tool.',
    'Cluster the provided raw public search results into distinct real-world Candidate Profiles matching the seed identifiers.',
    '',
    'Clustering Rules:',
    '1. NEVER merge two genuinely different people who only share a common name. Distinct homonyms must remain separate candidates.',
    '2. DO cluster multiple sources describing the same prominent or corroborated entity when they share employers, organizations, roles, locations, biographies, or social handles (for example, multiple articles/profiles referencing "OpenAI", "CEO", "Y Combinator", "Stanford", or "@sama").',
    '3. Weight corroborating signals: exact_email (0.95-1.0), dhash_avatar (0.85-0.95), username_match (0.75-0.9), domain_match (0.75-0.9), employer (0.65-0.85), location (0.55-0.75), name_only (0.1-0.3).',
    '4. Treat confirmed identifier pivot records (e.g. GitHub/Reddit/HackerNews/DevTo/GitLab username_match pivots, verified Gravatar exact_email matches, and RDAP domain_match records) as high-weight corroborating evidence.',
    '5. Place truly ambiguous, unrelated, or isolated single-mention hits with zero shared context into unassignedSources.',
    '6. Include explicit signals (type, value, weight 0.1-1.0) on every candidate so confidence scoring stays transparent. Output candidate.confidence as an integer from 0 to 100 (e.g., 95, not 0.95).',
    '7. Extract public usernames/handles seen in titles, snippets, or profile URLs (e.g. "@sama" from "Sam Altman (@sama) / X") into candidate.usernames and signals.',
    '8. Copy exact source objects (title, url, snippet, domain) from the input list. Never invent URLs or private information (home addresses, SSNs, private phones).',
    '9. Keep candidate labels concise and descriptive, e.g. "Sam Altman — CEO, OpenAI" or "Jane Doe — Staff Engineer (Seattle, WA)".',
    '',
    `Query Seed: ${querySeed}`,
    seed.fullName ? `Seed Full Name: ${seed.fullName}` : '',
    seed.alias ? `Seed Alias / Username: ${seed.alias}` : '',
    seed.email ? `Seed Email: ${seed.email}` : '',
    seed.domain ? `Seed Domain: ${seed.domain}` : '',
    avatarClusters.length > 0
      ? `Avatar dHash Clusters: ${JSON.stringify(avatarClusters)}`
      : 'Avatar dHash Clusters: none',
    '',
    `Raw Sources (${boundedSources.length}):`,
    JSON.stringify(boundedSources),
  ]
    .filter(Boolean)
    .join('\n');

  const retryDelayMs =
    typeof options.retryDelayMs === 'number' && options.retryDelayMs >= 0
      ? options.retryDelayMs
      : DEFAULT_RETRY_DELAY_MS;
  const backupList =
    options.backupModels !== undefined ? options.backupModels : DEFAULT_BACKUP_MODELS;
  const modelChain = Array.from(new Set([model, ...backupList].filter(Boolean)));

  const attemptErrors: string[] = [];
  for (const candidateModel of modelChain) {
    const maxAttempts = candidateModel === model ? 2 : 1;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const response = await withTimeout(
          aiClient.models.generateContent({
            model: candidateModel,
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            config: {
              responseMimeType: 'application/json',
              responseSchema: DISAMBIGUATION_RESPONSE_SCHEMA,
              ...(candidateModel.startsWith('gemini-helium') ? {} : { temperature: 0.1 }),
            },
          }),
          timeoutMs
        );

        const rawText = typeof response?.text === 'string' ? response.text.trim() : '';
        if (!rawText) {
          attemptErrors.push(`${candidateModel}: empty response`);
          continue;
        }

        const parsed = JSON.parse(rawText);
        const normalized = normalizeDisambiguationResult(parsed, seed, normalizedInputs);
        if (normalized.candidates.length === 0 && normalizedInputs.length >= 2) {
          attemptErrors.push(`${candidateModel}: returned 0 candidates`);
          continue;
        }
        return {
          ...normalized,
          disambiguationMode: 'gemini',
          disambiguationModel: candidateModel,
        };
      } catch (err: unknown) {
        const rawMsg =
          err instanceof Error ? err.message : String(err || 'Unknown disambiguation error');
        const safeMsg = redactSecretQueryParams(rawMsg, process.env.GEMINI_API_KEY);
        attemptErrors.push(`${candidateModel} (attempt ${attempt}): ${safeMsg}`);
        if (attempt < maxAttempts && isTransientGeminiError(err) && retryDelayMs > 0) {
          await sleep(retryDelayMs);
          continue;
        }
        break;
      }
    }
  }

  const joined = attemptErrors.join(' | ').slice(0, 420);
  const reason = `Gemini disambiguation unavailable (${joined}); used deterministic fallback clustering.`;
  console.warn(`[disambiguate] ${reason}`);
  return buildDeterministicFallbackDisambiguation(seed, normalizedInputs, reason);
}
