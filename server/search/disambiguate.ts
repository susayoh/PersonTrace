import { GoogleGenAI, Type, type Schema } from '@google/genai';
import { extractDomain } from '../../src/utils/searchHelpers';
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
const DEFAULT_MODEL = 'gemini-2.5-flash';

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
  rawSources: DisambiguatedSource[]
): DisambiguationResult {
  const cleanedSources = rawSources
    .map((s) => normalizeSource(s))
    .filter((s): s is DisambiguatedSource => s !== null);
  return {
    querySeed: formatQuerySeed(seed),
    candidates: [],
    unassignedSources: cleanedSources,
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
    const confidence = Math.max(0, Math.min(100, Math.round(rawConfidence)));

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
 * Candidate Profiles using gemini-2.5-flash structured JSON output.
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
    return buildFallbackDisambiguation(seed, normalizedInputs);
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
    'Strict Rules:',
    '1. NEVER merge two records solely because the full name matches. Homonyms must remain separate candidates.',
    '2. Weight corroborating signals highest: exact_email (0.95-1.0), dhash_avatar (0.85-0.95), username_match (0.75-0.9), domain_match (0.75-0.9), employer (0.6-0.8), location (0.5-0.75), name_only (0.1-0.3).',
    '3. Treat confirmed identifier pivot records (e.g. GitHub/Reddit/HackerNews/DevTo/GitLab username_match pivots, verified Gravatar exact_email matches, and RDAP domain_match records) as high-weight corroborating evidence.',
    '4. Place ambiguous or single-mention hits with no corroborating signals into unassignedSources rather than guessing or forcing them into a cluster.',
    '5. Include explicit signals (type, value, weight 0.1-1.0) on every candidate so confidence scoring stays transparent.',
    '6. Copy exact source objects (title, url, snippet, domain) from the input list. Never invent URLs or private information (home addresses, SSNs, private phones).',
    '7. Keep candidate labels concise and descriptive, e.g. "Jane Doe — Staff Engineer (Seattle, WA)".',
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

  try {
    const response = await withTimeout(
      aiClient.models.generateContent({
        model,
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        config: {
          responseMimeType: 'application/json',
          responseSchema: DISAMBIGUATION_RESPONSE_SCHEMA,
          temperature: 0.1,
        },
      }),
      timeoutMs
    );

    const rawText = typeof response?.text === 'string' ? response.text.trim() : '';
    if (!rawText) {
      return buildFallbackDisambiguation(seed, normalizedInputs);
    }

    const parsed = JSON.parse(rawText);
    return normalizeDisambiguationResult(parsed, seed, normalizedInputs);
  } catch {
    return buildFallbackDisambiguation(seed, normalizedInputs);
  }
}
