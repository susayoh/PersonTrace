import type { GoogleGenAI } from '@google/genai';
import {
  CustomBoostDomainsMap,
  ResolvedSearchCategory,
  resolveCustomBoostDomainsForCategory,
  SearchDepthMode,
} from './intentRouter';
import {
  isNoisySepiaOrPeerTubeResult,
  normalizeTitleForDedup,
  normalizeUrlForEnricher,
} from './resultEnricher';
import {
  DEFAULT_SEARXNG_INSTANCE_URL,
  NormalizedSearxngResult,
  normalizeSearxngBaseUrl,
  querySearxngInstance,
  SearxngCategory,
  SearxngTimeRange,
} from './searxngProvider';

export interface DeepFanoutParams {
  rawQuery: string;
  category: ResolvedSearchCategory;
  subjectCategory?: string;
  visualTrait?: string;
  rememberedQuote?: string;
  eraOrYear?: string;
  searchDepth?: SearchDepthMode;
  searchRound?: number;
  excludeUrls?: string[];
  customBoostDomains?: CustomBoostDomainsMap | string[] | string;
  engineMode?: 'google_videos' | 'google' | 'yandex' | 'all';
  searxngUrl?: string;
  safeSearchOff?: boolean;
  excludeEncyclopedia?: boolean;
  aiClient?: GoogleGenAI | null;
  fetchImpl?: typeof fetch;
  staggerDelayMs?: number;
}

export interface DeepFanoutSubQueryTask {
  query: string;
  searxngCategory: SearxngCategory;
  pageno: number;
  timeRange: SearxngTimeRange;
  angleLabel: string;
}

export interface DeepFanoutOutcome {
  results: NormalizedSearxngResult[];
  subQueriesExecuted: DeepFanoutSubQueryTask[];
  anglesSearched: number;
  pagesSearched: number[];
  timeRangeUsed: SearxngTimeRange;
  searchDepth: SearchDepthMode;
  searchRound: number;
  freshResultsCount: number;
  previouslySeenHiddenCount: number;
  totalDedupedBeforeSeenFilter: number;
  videosResultsCount: number;
  generalWebResultsCount: number;
  exhaustedFreshResults: boolean;
  exhaustedFreshMessage?: string;
  callsMade: number;
  matchedEngines: string[];
  errors: string[];
}

export const EXHAUSTED_FRESH_RESULTS_MESSAGE =
  'Reached end of fresh results — click Reset Seen to view all';

/**
 * Maps `searchRound` (2+) to a rotated SearXNG `time_range`:
 * - Round 1 -> '' (all time)
 * - Round 2 -> 'year'
 * - Round 3 -> 'month'
 * - Round 4 -> 'week'
 * - Round 5+ -> cycles through 'year' | 'month' | 'week' | ''
 */
export function resolveTimeRangeForRound(searchRound: number): SearxngTimeRange {
  const round = Math.max(1, Math.floor(searchRound || 1));
  if (round === 1) return '';
  if (round === 2) return 'year';
  if (round === 3) return 'month';
  if (round === 4) return 'week';
  const cycle: SearxngTimeRange[] = ['', 'year', 'month', 'week'];
  return cycle[(round - 1) % cycle.length];
}

/**
 * Extracts a clean domain keyword (e.g., "crunchyroll.com" -> "crunchyroll") for targeted boost sub-queries.
 */
function extractDomainKeyword(domain: string): string {
  const cleaned = String(domain || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .split('/')[0];
  const parts = cleaned.split('.').filter(Boolean);
  if (parts.length === 0) return '';
  if (parts.length >= 2 && parts[0].length <= 2 && parts[1].length > 2) {
    return parts[1];
  }
  return parts[0];
}

/**
 * Combines `rawQuery` with optional `visualTrait`, `rememberedQuote`, and `eraOrYear` into
 * a crisp core query and an enriched context query.
 */
export function buildCombinedQueryInputs(params: {
  rawQuery: string;
  visualTrait?: string;
  rememberedQuote?: string;
  eraOrYear?: string;
}): {
  coreQuery: string;
  contextQuery: string;
  quoteAngleQuery: string;
  traitEraAngleQuery: string;
} {
  const core = String(params.rawQuery || '')
    .replace(/\s+/g, ' ')
    .trim();
  const trait = String(params.visualTrait || '')
    .replace(/\s+/g, ' ')
    .trim();
  const quote = String(params.rememberedQuote || '')
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const era = String(params.eraOrYear || '')
    .replace(/\s+/g, ' ')
    .trim();

  const contextParts = [core, trait, quote, era].filter(Boolean);
  const contextQuery = contextParts.join(' ').replace(/\s+/g, ' ').trim() || core;

  const quoteAngleQuery = quote ? `${core} "${quote}"`.trim() : '';
  const traitEraParts = [core, trait, era].filter(Boolean);
  const traitEraAngleQuery =
    trait || era ? traitEraParts.join(' ').replace(/\s+/g, ' ').trim() : '';

  return {
    coreQuery: core || contextQuery,
    contextQuery,
    quoteAngleQuery,
    traitEraAngleQuery,
  };
}

/**
 * Fast Gemini synonym/angle generator for Round 2+ when category !== 'unfiltered'.
 * Falls back immediately to deterministic angles if `aiClient` is not provided or fails.
 */
async function generateRound2GeminiQueryAngles(params: {
  coreQuery: string;
  contextQuery: string;
  category: ResolvedSearchCategory;
  searchRound: number;
  aiClient?: GoogleGenAI | null;
}): Promise<string[]> {
  if (!params.aiClient || params.category === 'unfiltered') {
    return [];
  }

  try {
    const prompt = [
      'Generate 3 concise video search query variations (3 to 7 words each) to find unseen clips for this search.',
      `Query: "${params.contextQuery || params.coreQuery}"`,
      `Category: ${params.category}`,
      `Search Round: ${params.searchRound}`,
      'Return ONLY a JSON array of 3 plain strings without markdown or site: operators.',
    ].join('\n');

    const responsePromise = params.aiClient.models.generateContent({
      model: 'gemini-3.5-flash-lite',
      contents: prompt,
      config: {
        temperature: 0.4,
      },
    });

    const timeoutPromise = new Promise<null>((resolve) =>
      setTimeout(() => resolve(null), 2200)
    );

    const response = await Promise.race([responsePromise, timeoutPromise]);
    if (!response || typeof response.text !== 'string') {
      return [];
    }

    const rawText = response.text.trim();
    const jsonMatch = rawText.match(/\[[\s\S]*\]/);
    if (!jsonMatch) return [];
    const parsed = JSON.parse(jsonMatch[0]);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => String(item || '').replace(/\s+/g, ' ').trim())
      .filter((q) => q.length >= 3 && q.length <= 90)
      .slice(0, 3);
  } catch {
    return [];
  }
}

/**
 * Builds deterministic Round 1 or Round 2+ sub-query tasks tailored to `category`, `searchDepth`, and `searchRound`.
 */
export async function buildDeepFanoutQueryPlan(
  params: DeepFanoutParams
): Promise<DeepFanoutSubQueryTask[]> {
  const searchDepth: SearchDepthMode =
    params.searchDepth === 'deep' ? 'deep' : 'standard';
  const searchRound = Math.max(1, Math.floor(params.searchRound || 1));
  const category: ResolvedSearchCategory = params.category || 'general';
  const maxSubQueries =
    searchDepth === 'deep'
      ? 5
      : category === 'unfiltered'
        ? 3
        : 3;
  const minSubQueries = searchDepth === 'deep' ? 4 : 2;

  const { coreQuery, contextQuery, quoteAngleQuery, traitEraAngleQuery } =
    buildCombinedQueryInputs({
      rawQuery: params.rawQuery,
      visualTrait: params.visualTrait,
      rememberedQuote: params.rememberedQuote,
      eraOrYear: params.eraOrYear,
    });

  const q = coreQuery || contextQuery;
  if (!q) return [];

  const userBoostDomains = resolveCustomBoostDomainsForCategory(
    category,
    params.customBoostDomains
  );
  const topBoostKeyword =
    userBoostDomains.length > 0 ? extractDomainKeyword(userBoostDomains[0]) : '';

  const tasks: DeepFanoutSubQueryTask[] = [];
  const seenTaskKeys = new Set<string>();

  const engineMode = params.engineMode || 'all';
  const forceCategory: SearxngCategory | null =
    engineMode === 'google_videos'
      ? 'videos'
      : engineMode === 'google' || engineMode === 'yandex'
        ? 'general'
        : null;

  const pushTask = (
    queryStr: string,
    searxngCategory: SearxngCategory,
    pageno: number,
    timeRange: SearxngTimeRange,
    angleLabel: string
  ) => {
    const cleanQ = String(queryStr || '').replace(/\s+/g, ' ').trim();
    if (!cleanQ) return;
    const effectiveCat: SearxngCategory = forceCategory || searxngCategory;
    const key = `${cleanQ.toLowerCase()}::${effectiveCat}::${pageno}::${timeRange}`;
    if (seenTaskKeys.has(key)) return;
    seenTaskKeys.add(key);
    tasks.push({
      query: cleanQ,
      searxngCategory: effectiveCat,
      pageno,
      timeRange,
      angleLabel,
    });
  };

  // Ensure that when All Engines (engineMode === 'all') is selected on SearXNG,
  // we always include at least 1-2 categories=general SearXNG calls alongside the categories=videos calls
  const finalizeTasksWithGeneralMix = (
    rawTasks: DeepFanoutSubQueryTask[],
    fallbackGeneralQueries: Array<{ query: string; pageno: number; timeRange: SearxngTimeRange; label: string }>
  ): DeepFanoutSubQueryTask[] => {
    const sliced = rawTasks.slice(0, Math.max(minSubQueries, maxSubQueries));
    if (forceCategory !== null) {
      return sliced;
    }

    const desiredGeneralCount = searchDepth === 'deep' ? 2 : 1;
    let currentGeneralCount = sliced.filter((t) => t.searxngCategory === 'general').length;

    if (currentGeneralCount >= desiredGeneralCount) {
      return sliced;
    }

    const result = [...sliced];
    for (const fb of fallbackGeneralQueries) {
      if (currentGeneralCount >= desiredGeneralCount) break;
      const cleanQ = String(fb.query || '').replace(/\s+/g, ' ').trim();
      if (!cleanQ) continue;
      const alreadyExists = result.some(
        (t) =>
          t.searxngCategory === 'general' &&
          t.query.toLowerCase() === cleanQ.toLowerCase() &&
          t.pageno === fb.pageno
      );
      if (alreadyExists) continue;

      const newGeneralTask: DeepFanoutSubQueryTask = {
        query: cleanQ,
        searxngCategory: 'general',
        pageno: fb.pageno,
        timeRange: fb.timeRange,
        angleLabel: fb.label,
      };

      if (result.length < maxSubQueries) {
        result.push(newGeneralTask);
      } else {
        // Replace the last 'videos' task (keeping at least 2 'videos' tasks)
        let replaceIdx = -1;
        for (let idx = result.length - 1; idx >= 2; idx--) {
          if (result[idx].searxngCategory === 'videos') {
            replaceIdx = idx;
            break;
          }
        }
        if (replaceIdx !== -1) {
          result[replaceIdx] = newGeneralTask;
        }
      }
      currentGeneralCount = result.filter((t) => t.searxngCategory === 'general').length;
    }

    return result;
  };

  if (searchRound === 1) {
    // Round 1 (standard = 2-3 sub-queries, deep = 4-5 sub-queries)
    // When All Engines is selected, always include 1-2 categories=general calls alongside categories=videos calls
    switch (category) {
      case 'anime': {
        pushTask(contextQuery, 'videos', 1, '', 'Core Anime Query (Page 1)');
        pushTask(`${q} anime scene`, 'videos', 1, '', 'Anime Scene Phrasing');
        if (searchDepth === 'deep') {
          pushTask(`${q} episode clip`, 'videos', 1, '', 'Anime Episode Clip');
          pushTask(contextQuery, 'general', 1, '', 'Anime Web Index (Page 1)');
          if (quoteAngleQuery || traitEraAngleQuery) {
            pushTask(
              quoteAngleQuery || traitEraAngleQuery,
              'general',
              1,
              '',
              'Visual Trait / Quote Web Angle'
            );
          } else {
            pushTask(`${q} anime scene`, 'general', 1, '', 'Anime Scene Web Index');
          }
        } else {
          pushTask(contextQuery, 'general', 1, '', 'Anime Web Index (Page 1)');
        }
        break;
      }

      case 'movies_tv': {
        pushTask(contextQuery, 'videos', 1, '', 'Core Movie/TV Query (Page 1)');
        pushTask(`${q} movie scene clip`, 'videos', 1, '', 'Movie Scene Clip');
        if (searchDepth === 'deep') {
          pushTask(`${q} full scene`, 'videos', 1, '', 'Full Scene Phrasing');
          pushTask(contextQuery, 'general', 1, '', 'Movie/TV Web Index (Page 1)');
          if (quoteAngleQuery || traitEraAngleQuery) {
            pushTask(
              quoteAngleQuery || traitEraAngleQuery,
              'general',
              1,
              '',
              'Visual Trait / Quote Web Angle'
            );
          } else {
            pushTask(`${q} movie scene`, 'general', 1, '', 'Movie Scene Web Index');
          }
        } else {
          pushTask(contextQuery, 'general', 1, '', 'Movie/TV Web Index (Page 1)');
        }
        break;
      }

      case 'gaming': {
        pushTask(contextQuery, 'videos', 1, '', 'Core Gaming Query (Page 1)');
        pushTask(`${q} gameplay clip`, 'videos', 1, '', 'Gameplay Clip Phrasing');
        if (searchDepth === 'deep') {
          pushTask(`${q} highlights`, 'videos', 1, '', 'Gaming Highlights');
          pushTask(contextQuery, 'general', 1, '', 'Gaming Web Index (Page 1)');
          if (quoteAngleQuery || traitEraAngleQuery) {
            pushTask(
              quoteAngleQuery || traitEraAngleQuery,
              'general',
              1,
              '',
              'Visual Trait / Era Web Angle'
            );
          } else {
            pushTask(`${q} stream clip`, 'general', 1, '', 'Gaming Stream Web Index');
          }
        } else {
          pushTask(contextQuery, 'general', 1, '', 'Gaming Web Index (Page 1)');
        }
        break;
      }

      case 'music': {
        pushTask(contextQuery, 'videos', 1, '', 'Core Music Query (Page 1)');
        pushTask(`${q} official video`, 'videos', 1, '', 'Official Music Video');
        if (searchDepth === 'deep') {
          pushTask(`${q} live`, 'videos', 1, '', 'Live Performance');
          pushTask(contextQuery, 'general', 1, '', 'Music Web Index (Page 1)');
          if (quoteAngleQuery || traitEraAngleQuery) {
            pushTask(
              quoteAngleQuery || traitEraAngleQuery,
              'general',
              1,
              '',
              'Lyric / Visual Era Web Angle'
            );
          } else {
            pushTask(`${q} music video`, 'general', 1, '', 'Music Video Web Index');
          }
        } else {
          pushTask(contextQuery, 'general', 1, '', 'Music Web Index (Page 1)');
        }
        break;
      }

      case 'social': {
        pushTask(contextQuery, 'videos', 1, '', 'Core Social Query (Page 1)');
        pushTask(`${q} viral clip`, 'videos', 1, '', 'Viral Clip Phrasing');
        if (searchDepth === 'deep') {
          pushTask(`${q} shorts`, 'videos', 1, '', 'Shorts / Reels Phrasing');
          pushTask(contextQuery, 'general', 1, '', 'Social Web Index (Page 1)');
          if (quoteAngleQuery || traitEraAngleQuery) {
            pushTask(
              quoteAngleQuery || traitEraAngleQuery,
              'general',
              1,
              '',
              'Quote / Trait Social Web Angle'
            );
          } else {
            pushTask(`${q} tiktok reel clip`, 'general', 1, '', 'Social Clip Web Index');
          }
        } else {
          pushTask(contextQuery, 'general', 1, '', 'Social Web Index (Page 1)');
        }
        break;
      }

      case 'unfiltered': {
        // For unfiltered: core query videos pageno=1 + videos pageno=2 + "${q} full video" + general pageno=1,
        // plus a targeted query if customBoostDomains are configured
        pushTask(contextQuery, 'videos', 1, '', 'Core Unfiltered Videos (Page 1)');
        if (searchDepth === 'deep') {
          pushTask(contextQuery, 'videos', 2, '', 'Core Unfiltered Videos (Page 2)');
          pushTask(`${q} full video`, 'videos', 1, '', 'Full Video Angle');
          pushTask(contextQuery, 'general', 1, '', 'Core Unfiltered Web (Page 1)');
          if (topBoostKeyword) {
            pushTask(
              `${q} ${topBoostKeyword}`,
              'general',
              1,
              '',
              `Targeted Boost (${topBoostKeyword})`
            );
          } else {
            pushTask(`${q} full scene`, 'general', 1, '', 'Unfiltered Web Scene Index');
          }
        } else {
          // standard mode (2-3 sub-queries)
          pushTask(contextQuery, 'general', 1, '', 'Core Unfiltered Web (Page 1)');
          if (topBoostKeyword) {
            pushTask(
              `${q} ${topBoostKeyword}`,
              'videos',
              1,
              '',
              `Targeted Boost (${topBoostKeyword})`
            );
          } else {
            pushTask(`${q} full video`, 'videos', 1, '', 'Full Video Angle');
          }
        }
        break;
      }

      case 'general':
      default: {
        pushTask(contextQuery, 'videos', 1, '', 'Core Video Query (Page 1)');
        pushTask(`${q} video clip`, 'videos', 1, '', 'Video Clip Phrasing');
        pushTask(contextQuery, 'general', 1, '', 'Core Web Index (Page 1)');
        if (searchDepth === 'deep') {
          pushTask(contextQuery, 'videos', 2, '', 'Core Video Query (Page 2)');
          if (quoteAngleQuery || traitEraAngleQuery) {
            pushTask(
              quoteAngleQuery || traitEraAngleQuery,
              'general',
              1,
              '',
              'Trait / Quote Web Angle'
            );
          } else {
            pushTask(`${q} full scene`, 'general', 1, '', 'Full Scene Web Angle');
          }
        }
        break;
      }
    }

    if (topBoostKeyword && category !== 'unfiltered' && tasks.length < maxSubQueries) {
      pushTask(
        `${q} ${topBoostKeyword}`,
        'videos',
        1,
        '',
        `Targeted Boost (${topBoostKeyword})`
      );
    }

    return finalizeTasksWithGeneralMix(tasks, [
      { query: contextQuery, pageno: 1, timeRange: '', label: 'Core Web Index (Page 1)' },
      { query: `${q} video clip`, pageno: 1, timeRange: '', label: 'Web Clip Index (Page 1)' },
    ]);
  }

  // Round 2+ (Fresh Wave on Repeat Search)
  // Automatically advance pageno (pageno = searchRound and searchRound + 1)
  // and rotate timeRange (Round 2 -> 'year', Round 3 -> 'month', Round 4 -> 'week')
  const pageA = searchRound;
  const pageB = searchRound + 1;
  const rotatedTimeRange = resolveTimeRangeForRound(searchRound);

  if (category === 'unfiltered') {
    // Deterministic clean angle variations for 'unfiltered' so safety filters never block Round 2+
    const unfilteredAngles = [
      `${q} hd clip`,
      `${q} scene`,
      `${q} compilation`,
      `${q} full video`,
      `${q} full scene`,
    ];
    const angle1 = unfilteredAngles[(searchRound - 2) % unfilteredAngles.length];
    const angle2 = unfilteredAngles[(searchRound - 1) % unfilteredAngles.length];
    const angle3 = unfilteredAngles[searchRound % unfilteredAngles.length];

    pushTask(
      contextQuery,
      'videos',
      pageA,
      rotatedTimeRange,
      `Videos Page ${pageA} (${rotatedTimeRange || 'all'})`
    );
    pushTask(
      angle1,
      'videos',
      1,
      rotatedTimeRange,
      `Fresh Angle: ${angle1}`
    );
    pushTask(
      contextQuery,
      'general',
      pageA,
      '',
      `Web Page ${pageA}`
    );

    if (searchDepth === 'deep') {
      pushTask(
        contextQuery,
        'videos',
        pageB,
        '',
        `Videos Page ${pageB}`
      );
      if (topBoostKeyword) {
        pushTask(
          `${q} ${topBoostKeyword}`,
          'general',
          pageA,
          '',
          `Targeted Boost Page ${pageA}`
        );
      } else {
        pushTask(angle2, 'general', 1, '', `Fresh Web Angle: ${angle2}`);
        pushTask(angle3, 'videos', 1, '', `Fresh Angle: ${angle3}`);
      }
    }

    return finalizeTasksWithGeneralMix(tasks, [
      { query: contextQuery, pageno: pageA, timeRange: '', label: `Web Page ${pageA}` },
      { query: angle2, pageno: 1, timeRange: '', label: `Fresh Web Angle: ${angle2}` },
    ]);
  }

  // Standard / Category profiles in Round 2+:
  // Try fast Gemini synonym/angle generator first, then supplement with deterministic category angles
  const geminiAngles = await generateRound2GeminiQueryAngles({
    coreQuery: q,
    contextQuery,
    category,
    searchRound,
    aiClient: params.aiClient,
  });

  const deterministicAnglesByCategory: Record<ResolvedSearchCategory, string[]> = {
    anime: [`${q} anime clip`, `${q} ost scene`, `${q} fight scene`, `${q} subbed episode`],
    movies_tv: [`${q} hd scene`, `${q} ending scene`, `${q} clip scene`, `${q} theatrical clip`],
    gaming: [`${q} boss fight`, `${q} stream highlight`, `${q} walkthrough clip`, `${q} funny moments`],
    music: [`${q} live performance`, `${q} concert clip`, `${q} remix video`, `${q} acoustic live`],
    social: [`${q} viral video`, `${q} original clip`, `${q} meme clip`, `${q} full clip`],
    unfiltered: [`${q} hd clip`, `${q} scene`, `${q} compilation`],
    general: [`${q} hd clip`, `${q} scene`, `${q} full clip`, `${q} compilation`],
  };

  const fallbackAngles =
    deterministicAnglesByCategory[category] || deterministicAnglesByCategory.general;
  const rotatedFallback1 =
    fallbackAngles[(searchRound - 2) % fallbackAngles.length];
  const rotatedFallback2 =
    fallbackAngles[(searchRound - 1) % fallbackAngles.length];

  const candidateAngles = [...geminiAngles, rotatedFallback1, rotatedFallback2];

  // 1. Deeper page on primary query with rotated timeRange (videos)
  pushTask(
    contextQuery,
    'videos',
    pageA,
    rotatedTimeRange,
    `Videos Page ${pageA} (${rotatedTimeRange || 'all'})`
  );

  // 2. First fresh angle on page 1 with rotated timeRange (videos)
  if (candidateAngles[0]) {
    pushTask(
      candidateAngles[0],
      'videos',
      1,
      rotatedTimeRange,
      `Fresh Angle: ${candidateAngles[0]}`
    );
  }

  // 3. Deeper Web page A (general) so Web > 0 in both standard & deep mode
  pushTask(
    contextQuery,
    'general',
    pageA,
    rotatedTimeRange,
    `Web Page ${pageA}`
  );

  if (searchDepth === 'deep') {
    pushTask(
      contextQuery,
      'videos',
      pageB,
      '',
      `Videos Page ${pageB}`
    );
    pushTask(
      candidateAngles[1] || rotatedFallback2,
      'general',
      1,
      '',
      `Fresh Web Angle: ${candidateAngles[1] || rotatedFallback2}`
    );
  }

  return finalizeTasksWithGeneralMix(tasks, [
    { query: contextQuery, pageno: pageA, timeRange: rotatedTimeRange, label: `Web Page ${pageA}` },
    {
      query: candidateAngles[1] || rotatedFallback2,
      pageno: 1,
      timeRange: '',
      label: `Fresh Web Angle: ${candidateAngles[1] || rotatedFallback2}`,
    },
  ]);
}

/**
 * Runs tasks through a controlled concurrency pool (max 3 concurrent requests to SearXNG,
 * with a 200ms stagger between batches) to protect the Render free-tier instance.
 */
async function runWithConcurrencyPool<T, R>(
  items: T[],
  maxConcurrency: number,
  staggerMs: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = [];
  const batchSize = Math.max(1, maxConcurrency);

  for (let i = 0; i < items.length; i += batchSize) {
    if (i > 0 && staggerMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, staggerMs));
    }
    const batch = items.slice(i, i + batchSize);
    const batchResults = await Promise.all(
      batch.map((item, batchIdx) => worker(item, i + batchIdx))
    );
    results.push(...batchResults);
  }

  return results;
}

/**
 * Executes Deep Multi-Angle Fan-Out against SearXNG with pagination (`pageno`),
 * freshness time-range rotation (`time_range`), normalized URL + normalized title deduplication,
 * and `excludeUrls` filtering for fresh-result waves.
 */
export async function executeDeepFanoutSearxngSearch(
  params: DeepFanoutParams
): Promise<DeepFanoutOutcome> {
  const searchDepth: SearchDepthMode =
    params.searchDepth === 'deep' ? 'deep' : 'standard';
  const searchRound = Math.max(1, Math.floor(params.searchRound || 1));
  const timeRangeUsed = resolveTimeRangeForRound(searchRound);
  const cleanSearxngUrl = normalizeSearxngBaseUrl(
    params.searxngUrl ||
      process.env.SEARXNG_URL ||
      (!params.fetchImpl ? DEFAULT_SEARXNG_INSTANCE_URL : '')
  );

  const subQueries = await buildDeepFanoutQueryPlan({
    ...params,
    searchDepth,
    searchRound,
  });

  if (!cleanSearxngUrl || subQueries.length === 0) {
    return {
      results: [],
      subQueriesExecuted: subQueries,
      anglesSearched: subQueries.length,
      pagesSearched: Array.from(new Set(subQueries.map((s) => s.pageno))),
      timeRangeUsed,
      searchDepth,
      searchRound,
      freshResultsCount: 0,
      previouslySeenHiddenCount: 0,
      totalDedupedBeforeSeenFilter: 0,
      videosResultsCount: 0,
      generalWebResultsCount: 0,
      exhaustedFreshResults: false,
      callsMade: 0,
      matchedEngines: [],
      errors: cleanSearxngUrl ? [] : ['SEARXNG_URL is not configured.'],
    };
  }

  // Default 200ms stagger between batches of 3 on live network; fast 5ms when custom fetchImpl is injected in unit tests
  const staggerMs =
    params.staggerDelayMs !== undefined
      ? params.staggerDelayMs
      : params.fetchImpl
        ? 5
        : 200;

  const outcomes = await runWithConcurrencyPool(
    subQueries,
    3,
    staggerMs,
    async (task) => {
      const outcome = await querySearxngInstance(
        task.query,
        task.searxngCategory,
        {
          searxngUrl: cleanSearxngUrl,
          safeSearchOff: Boolean(params.safeSearchOff),
          excludeEncyclopedia: Boolean(params.excludeEncyclopedia),
          pageno: task.pageno,
          timeRange: task.timeRange,
          timeoutMs: 35000,
          fetchImpl: params.fetchImpl,
        }
      );
      return {
        task,
        outcome,
      };
    }
  );

  let callsMade = 0;
  let videosResultsCount = 0;
  let generalWebResultsCount = 0;
  const matchedEnginesSet = new Set<string>();
  const errors: string[] = [];

  // Merge and deduplicate across all angles & pages by normalized URL and normalized title
  const dedupByUrlMap = new Map<string, NormalizedSearxngResult>();
  const titleToUrlKeyMap = new Map<string, string>();

  const userBoostDomains = resolveCustomBoostDomainsForCategory(
    params.category || 'general',
    params.customBoostDomains
  );

  for (const { task, outcome } of outcomes) {
    callsMade += outcome.callsMade;
    if (task.searxngCategory === 'videos') {
      videosResultsCount += outcome.results.length;
    } else {
      generalWebResultsCount += outcome.results.length;
    }
    for (const eng of outcome.matchedEngines) {
      if (eng) matchedEnginesSet.add(eng);
    }
    if (outcome.error && !errors.includes(outcome.error)) {
      errors.push(outcome.error);
    }

    for (const rawRes of outcome.results) {
      if (!rawRes || !rawRes.url) continue;

      // Drop noisy sepiasearch / PeerTube mirrors unless user explicitly boosted
      if (
        isNoisySepiaOrPeerTubeResult(rawRes, rawRes.url) &&
        !userBoostDomains.some((d) => rawRes.url.toLowerCase().includes(d))
      ) {
        continue;
      }

      const normUrl = normalizeUrlForEnricher(rawRes.url);
      const normTitle = normalizeTitleForDedup(rawRes.title);
      const existingUrlKeyByTitle =
        normTitle.length >= 4 ? titleToUrlKeyMap.get(normTitle) : undefined;
      const targetKey = dedupByUrlMap.has(normUrl)
        ? normUrl
        : existingUrlKeyByTitle && dedupByUrlMap.has(existingUrlKeyByTitle)
          ? existingUrlKeyByTitle
          : normUrl;

      const existing = dedupByUrlMap.get(targetKey);
      if (!existing) {
        const enrichedRes: NormalizedSearxngResult = {
          ...rawRes,
          category: task.searxngCategory,
          normalizedUrl: normUrl,
          queryExecuted: outcome.queryExecuted || task.query,
          queryAngle: task.angleLabel,
          searchRound,
          isFresh: searchRound > 1,
        };
        dedupByUrlMap.set(targetKey, enrichedRes);
        if (normTitle.length >= 4) {
          titleToUrlKeyMap.set(normTitle, targetKey);
        }
      } else {
        // Merge engines and missing metadata
        const mergedEngines = Array.from(
          new Set([...(existing.engines || []), ...(rawRes.engines || [])])
        );
        existing.engines = mergedEngines;
        if (!existing.thumbnail && rawRes.thumbnail) {
          existing.thumbnail = rawRes.thumbnail;
          existing.imageUrl = rawRes.imageUrl || rawRes.thumbnail;
          existing.previewImageUrl = rawRes.previewImageUrl || rawRes.thumbnail;
          existing.proxyImageUrl = rawRes.proxyImageUrl;
        }
        if (!existing.duration && rawRes.duration) {
          existing.duration = rawRes.duration;
        }
        if (!existing.publishedDate && rawRes.publishedDate) {
          existing.publishedDate = rawRes.publishedDate;
        }
        if (
          rawRes.snippet &&
          (!existing.snippet || rawRes.snippet.length > existing.snippet.length)
        ) {
          existing.snippet = rawRes.snippet;
        }
        if (rawRes.isVideo) {
          existing.isVideo = true;
        }
      }
    }
  }

  const allDedupedResults = Array.from(dedupByUrlMap.values());
  const excludeUrlSet = new Set<string>(
    (params.excludeUrls || [])
      .map((u) => normalizeUrlForEnricher(String(u || '').trim()))
      .filter(Boolean)
  );

  let previouslySeenHiddenCount = 0;
  const freshResults: NormalizedSearxngResult[] = [];

  for (const item of allDedupedResults) {
    const normUrl = item.normalizedUrl || normalizeUrlForEnricher(item.url);
    if (excludeUrlSet.size > 0 && excludeUrlSet.has(normUrl)) {
      previouslySeenHiddenCount += 1;
      continue;
    }
    freshResults.push({
      ...item,
      isFresh: searchRound > 1 || excludeUrlSet.size > 0,
      searchRound,
    });
  }

  // Graceful fallback if all candidates were already seen
  if (freshResults.length === 0 && allDedupedResults.length > 0 && excludeUrlSet.size > 0) {
    const fallbackResults = allDedupedResults.map((item, idx) => ({
      ...item,
      position: idx + 1,
      isFresh: false,
      searchRound,
    }));

    return {
      results: fallbackResults,
      subQueriesExecuted: subQueries,
      anglesSearched: subQueries.length,
      pagesSearched: Array.from(new Set(subQueries.map((s) => s.pageno))),
      timeRangeUsed,
      searchDepth,
      searchRound,
      freshResultsCount: 0,
      previouslySeenHiddenCount,
      totalDedupedBeforeSeenFilter: allDedupedResults.length,
      videosResultsCount,
      generalWebResultsCount,
      exhaustedFreshResults: true,
      exhaustedFreshMessage: EXHAUSTED_FRESH_RESULTS_MESSAGE,
      callsMade,
      matchedEngines: Array.from(matchedEnginesSet),
      errors,
    };
  }

  const finalResults = freshResults.map((item, idx) => ({
    ...item,
    position: idx + 1,
  }));

  return {
    results: finalResults,
    subQueriesExecuted: subQueries,
    anglesSearched: subQueries.length,
    pagesSearched: Array.from(new Set(subQueries.map((s) => s.pageno))),
    timeRangeUsed,
    searchDepth,
    searchRound,
    freshResultsCount: finalResults.length,
    previouslySeenHiddenCount,
    totalDedupedBeforeSeenFilter: allDedupedResults.length,
    videosResultsCount,
    generalWebResultsCount,
    exhaustedFreshResults: false,
    callsMade,
    matchedEngines: Array.from(matchedEnginesSet),
    errors,
  };
}
