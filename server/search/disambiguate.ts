import { GoogleGenAI, Type, type Schema } from '@google/genai';
import { extractDomain } from '../../src/utils/searchHelpers';
import {
  extractDiscoveredIdentifiers,
  extractHandlesFromSources,
  normalizeCleanDomain,
} from '../../src/utils/entityExtractors';
import { redactSecretQueryParams } from './serperProvider';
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

/**
 * Deterministic TypeScript fallback clusterer used when Gemini is unavailable, errors,
 * times out, or returns zero candidates for non-empty search hits.
 * Groups sources that share corroborating identifiers (email, alias, domain, extracted
 * @handles, or recurring organizations/roles) into a confidence-scored Candidate Profile.
 */
export function buildDeterministicFallbackDisambiguation(
  seed: Partial<PersonSeedInput>,
  rawSources: DisambiguatedSource[],
  errorReason?: string
): DisambiguationResult {
  const cleanedSources = rawSources
    .map((s) => normalizeSource(s))
    .filter((s): s is DisambiguatedSource => s !== null);

  if (cleanedSources.length === 0) {
    return buildFallbackDisambiguation(seed, [], errorReason);
  }

  const seedName = (seed.fullName || '').trim();
  const seedAlias = (seed.alias || '').trim().replace(/^@+/, '').toLowerCase();
  const seedEmail = (seed.email || '').trim().toLowerCase();
  const seedDomain = normalizeCleanDomain(seed.domain, seed.domain);

  const discovered = extractDiscoveredIdentifiers(cleanedSources, seedName);
  const handleCounts = new Map<string, number>();
  for (const h of discovered.handles) {
    handleCounts.set(h.handle, h.sourceCount);
  }

  const topOrgs = discovered.orgs.slice(0, 6);
  const topRoles = discovered.roles.slice(0, 4);

  // Score each source on corroborating signals (never merging on bare name alone)
  const matchedSources: DisambiguatedSource[] = [];
  const unmatchedSources: DisambiguatedSource[] = [];
  const matchedOrgSet = new Set<string>();
  const matchedRoleSet = new Set<string>();
  const matchedHandleSet = new Set<string>();
  let emailMatched = false;
  let domainMatched = false;

  const isReferenceDomain = (dom: string) =>
    dom.includes('wikipedia.org') || dom.includes('britannica.com') || dom.includes('crunchbase.com');

  const seedNameLower = seedName.toLowerCase();
  const seedNameTokens = seedNameLower.split(/\s+/).filter((t) => t.length >= 2);

  for (const src of cleanedSources) {
    const text = `${src.title} ${src.snippet}`;
    const textLower = text.toLowerCase();
    const srcDom = normalizeCleanDomain(src.url, src.domain);
    let score = 0;

    if (seedEmail && textLower.includes(seedEmail)) {
      score += 3;
      emailMatched = true;
    }
    if (seedDomain && (srcDom === seedDomain || srcDom.endsWith(`.${seedDomain}`) || textLower.includes(seedDomain))) {
      score += 3;
      domainMatched = true;
    }
    if (seedAlias && textLower.includes(seedAlias)) {
      score += 2;
      matchedHandleSet.add(seedAlias);
    }

    const srcHandles = extractHandlesFromSources([src], 4);
    for (const h of srcHandles) {
      // Strongly match handles that appear in seed or belong directly to a profile URL / X title
      const isProfileLike =
        srcDom === 'x.com' ||
        srcDom === 'twitter.com' ||
        srcDom === 'github.com' ||
        srcDom === 'gitlab.com' ||
        srcDom === 'linkedin.com' ||
        srcDom === 'keybase.io';
      const matchesSeedName =
        seedNameTokens.length > 0 &&
        seedNameTokens.some((tok) => h.handle.includes(tok.slice(0, 3)));
      if ((handleCounts.get(h.handle) || 0) >= 2 || (isProfileLike && matchesSeedName)) {
        score += 2;
        matchedHandleSet.add(h.handle);
      }
    }

    let orgHit = false;
    for (const org of topOrgs) {
      if (textLower.includes(org.toLowerCase())) {
        score += 2;
        matchedOrgSet.add(org);
        orgHit = true;
      }
    }

    let roleHit = false;
    for (const role of topRoles) {
      if (new RegExp(`\\b${role.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text)) {
        score += 1;
        matchedRoleSet.add(role);
        roleHit = true;
      }
    }

    const mentionsFullName =
      seedNameLower.length > 0 &&
      (textLower.includes(seedNameLower) ||
        (seedNameTokens.length >= 2 && seedNameTokens.every((tok) => textLower.includes(tok))));

    // Include authoritative bio/reference pages for the seed subject when corroborated by org/role or handles
    if (isReferenceDomain(srcDom) && mentionsFullName && (orgHit || roleHit || cleanedSources.length >= 4)) {
      score += 2;
    }

    if (score >= 2) {
      matchedSources.push(src);
    } else {
      unmatchedSources.push(src);
    }
  }

  // Only emit a primary candidate cluster when >= 2 corroborating sources agree
  if (matchedSources.length < 2) {
    return {
      querySeed: formatQuerySeed(seed),
      candidates: [],
      unassignedSources: cleanedSources,
      disambiguationMode: 'deterministic_fallback',
      ...(errorReason ? { disambiguationError: errorReason } : {}),
    };
  }

  const signals: EntityMatchSignal[] = [];
  if (emailMatched && seedEmail) {
    signals.push({ type: 'exact_email', value: seedEmail, weight: 0.96 });
  }
  if (domainMatched && seedDomain) {
    signals.push({ type: 'domain_match', value: seedDomain, weight: 0.86 });
  }
  for (const h of Array.from(matchedHandleSet).slice(0, 3)) {
    signals.push({ type: 'username_match', value: `@${h}`, weight: 0.84 });
  }
  for (const org of Array.from(matchedOrgSet).slice(0, 3)) {
    signals.push({ type: 'employer', value: org, weight: 0.72 });
  }
  if (signals.length === 0 && seedName) {
    signals.push({ type: 'name_only', value: seedName, weight: 0.3 });
  }

  const primaryRoles = Array.from(matchedRoleSet).slice(0, 4);
  const primaryOrgs = Array.from(matchedOrgSet).slice(0, 4);
  const primaryHandles = Array.from(matchedHandleSet).slice(0, 6);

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

  const displayName = seedName || (primaryHandles[0] ? `@${primaryHandles[0]}` : seedDomain || seedEmail || 'Primary Subject');
  const label =
    labelSuffixParts.length > 0
      ? `${displayName} — ${labelSuffixParts.join(' · ')}`
      : displayName;

  const weightBonus =
    (emailMatched ? 18 : 0) +
    (domainMatched ? 14 : 0) +
    Math.min(16, matchedHandleSet.size * 10) +
    Math.min(18, matchedOrgSet.size * 7) +
    Math.min(12, matchedSources.length * 1.5);
  // Heuristic estimate, not a probability: no artificial floor (a name-only
  // cluster must look weak) and capped below "certain" even with every signal.
  const confidence = Math.max(0, Math.min(85, Math.round(15 + weightBonus)));

  const summaryBits: string[] = [];
  summaryBits.push(`Clustered ${matchedSources.length} corroborating public sources`);
  if (primaryOrgs.length > 0) summaryBits.push(`associated with ${primaryOrgs.slice(0, 3).join(', ')}`);
  if (primaryHandles.length > 0) summaryBits.push(`including handle${primaryHandles.length > 1 ? 's' : ''} ${primaryHandles.slice(0, 3).map((h) => `@${h}`).join(', ')}`);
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
    sources: matchedSources,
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
    const scaledConfidence =
      rawConfidence > 0 && rawConfidence <= 1 ? rawConfidence * 100 : rawConfidence;
    // Model-self-reported confidence is uncalibrated: shrink it and cap it
    // below certainty so it is never presented as a verified probability.
    const confidence = Math.max(0, Math.min(90, Math.round(scaledConfidence * 0.9)));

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
