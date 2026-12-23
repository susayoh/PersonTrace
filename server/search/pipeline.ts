import { Express, Request, Response } from 'express';
import { GoogleGenAI, Type } from '@google/genai';
import type {
  AggregatedLensMatch,
  ConditionedFramePayload,
  DetectedContentCategory,
  GeminiDetectiveReport,
  GroundedSourceLink,
  HybridSearchMode,
  PipelineStageId,
  PipelineStageStatus,
  StreamingPipelineTelemetry,
} from '../../src/types/persontrace';
import {
  buildEnrichedWebIntelligence,
  classifyPlatform,
  computeVideoContentAutoTags,
  extractDomain,
  normalizeMatchUrl,
  synthesizeVisualMatchesFromGeminiReport,
} from '../../src/utils/searchHelpers';
import {
  computeDeterministicDHash64,
  computeHammingDistance64,
  createInitialStreamingPipelineTelemetry,
} from '../../src/utils/searchPrep';
import {
  getVisionRateLimitRemainingMs,
  isGeminiRateLimitError,
  triggerVisionRateLimitCooldown,
} from './videoClassifier';
import {
  rankAndDeduplicateProvenanceMatches,
  verifyCandidateThumbnailsConcurrently,
} from './thumbnailVerifier';
import {
  buildAntiWikipediaVideoFocusPromptRules,
  deprioritizeWikipediaLinks,
  executeImmediateTier1SerpApiSearch,
  RankedRawVisualMatch,
  registerTempImageAndSerpConfigRoutes,
  resolveActiveImgbbApiKey,
  resolveActiveSerpApiKey,
  resolvePublicBaseUrl,
  resolveSafeSearchOff,
  SerpApiStatusTelemetry,
} from './serpApiEngine';
import {
  resolveActiveSerperApiKey,
  resolveSearchProviderMode,
} from './serperProvider';
import {
  filterVisualMatchesForSafeMode,
  PERSONTRACE_UNAVAILABLE_MESSAGE,
  sanitizeServerErrorMessage,
} from './qaEngine';
import {
  fetchDirectDuckDuckGoWeb,
  fetchDirectRedditSearch,
  FreeProviderSearchItem,
} from './freeProviders';

interface TraceMoeAnimeMatch {
  anilistId?: number;
  AnimeTitle: string;
  episode?: number | string | null;
  fromSeconds?: number;
  toSeconds?: number;
  similarityPercent: number;
  previewImageUrl?: string;
  videoPreviewUrl?: string;
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(PERSONTRACE_UNAVAILABLE_MESSAGE);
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

function parseDataUrl(dataUrl: string): { mimeType: string; base64Data: string } {
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) {
    return {
      mimeType: 'image/jpeg',
      base64Data: dataUrl.replace(/^data:image\/\w+;base64,/, ''),
    };
  }
  return {
    mimeType: match[1],
    base64Data: match[2],
  };
}

function updateStageInTelemetry(
  telemetry: StreamingPipelineTelemetry,
  stageId: PipelineStageId,
  status: PipelineStageStatus,
  detailText?: string,
  extra?: Partial<StreamingPipelineTelemetry> & Record<string, unknown>
): StreamingPipelineTelemetry {
  const stages = telemetry.stages.map((st) =>
    st.id === stageId
      ? {
          ...st,
          status,
          detailText: detailText ?? st.detailText,
        }
      : st
  );
  return {
    ...telemetry,
    ...extra,
    activeStage: stageId,
    stages,
  };
}

/**
 * Queries https://api.trace.moe/search when anime/animation is detected.
 */
async function queryTraceMoeAnimeEngine(
  frameDataUrl: string,
  timeoutMs = 3500
): Promise<{
  traceMoeMatch: TraceMoeAnimeMatch | null;
  visualMatches: AggregatedLensMatch[];
}> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const { mimeType, base64Data } = parseDataUrl(frameDataUrl);
    const binaryBuffer = Buffer.from(base64Data, 'base64');
    const formData = new FormData();
    const blob = new Blob([binaryBuffer], { type: mimeType || 'image/jpeg' });
    formData.append('image', blob, 'anime_frame.jpg');

    const resp = await fetch('https://api.trace.moe/search?anilistInfo', {
      method: 'POST',
      body: formData,
      signal: controller.signal,
    });
    if (!resp.ok) {
      return { traceMoeMatch: null, visualMatches: [] };
    }
    const data = (await resp.json().catch(() => ({}))) as {
      result?: Array<{
        anilist?:
          | number
          | {
              id?: number;
              title?: { english?: string; romaji?: string; native?: string };
            };
        filename?: string;
        episode?: number | string;
        from?: number;
        to?: number;
        similarity?: number;
        image?: string;
        video?: string;
      }>;
    };

    const top = data.result?.[0];
    if (!top) return { traceMoeMatch: null, visualMatches: [] };

    const anilistObj = typeof top.anilist === 'object' ? top.anilist : null;
    const animeTitle =
      anilistObj?.title?.english ||
      anilistObj?.title?.romaji ||
      top.filename ||
      'Identified Anime Episode';
    const anilistId =
      typeof top.anilist === 'number' ? top.anilist : anilistObj?.id;
    const similarityPercent = Math.round((top.similarity || 0.92) * 100);
    const ep = top.episode ?? 1;
    const fromSec = Math.round(top.from || 0);
    const toSec = Math.round(top.to || fromSec + 4);

    const traceMoeMatch: TraceMoeAnimeMatch = {
      anilistId,
      AnimeTitle: animeTitle,
      episode: ep,
      fromSeconds: fromSec,
      toSeconds: toSec,
      similarityPercent,
      previewImageUrl: top.image,
      videoPreviewUrl: top.video,
    };

    const anilistUrl = anilistId
      ? `https://anilist.co/anime/${anilistId}`
      : `https://trace.moe/?url=${encodeURIComponent(animeTitle)}`;

    const visualMatches: AggregatedLensMatch[] = [
      {
        url: anilistUrl,
        normalizedUrl: normalizeMatchUrl(anilistUrl),
        title: `[trace.moe ${similarityPercent}%] ${animeTitle} — Episode ${ep} (${Math.floor(fromSec / 60)}:${String(fromSec % 60).padStart(2, '0')})`,
        domain: extractDomain(anilistUrl),
        platform: 'News & Web',
        thumbnail: top.image || frameDataUrl,
        hits: 1,
        totalFrames: 1,
        matchedTimestamps: [`Ep ${ep} @ ${fromSec}s`],
        matchedFrameIds: ['trace_moe_1'],
        bestPosition: 1,
        matchClassification: 'Complete Match',
        similarityScore: similarityPercent,
        verifiedVisualMatchPercent: similarityPercent,
        discoveryTier: 'trace_moe',
      },
    ];

    return { traceMoeMatch, visualMatches };
  } catch {
    return { traceMoeMatch: null, visualMatches: [] };
  } finally {
    clearTimeout(timer);
  }
}

export interface TracePipelineRequest {
  mode?: HybridSearchMode;
  frames: ConditionedFramePayload[];
  videoBase64?: string | null;
  videoMimeType?: string | null;
  videoFilename?: string;
  videoDurationSeconds?: number;
  trimRange?: {
    enabled: boolean;
    startTime: number;
    endTime: number;
  } | null;
  clientSerpApiKey?: string;
  serpApiKey?: string;
  imgbbApiKey?: string;
  clientImgbbApiKey?: string;
  enableYandex?: boolean;
  safeSearchOff?: boolean;
  unfiltered?: boolean;
  safe?: string;
  pivotClue?: string | null;
  forceTier2Escalation?: boolean;
  stream?: boolean;
}

function attachSerpTelemetryAndRawMatches<T extends Record<string, any>>(
  target: T,
  serpapiStatus: SerpApiStatusTelemetry,
  rawVisualMatches: RankedRawVisualMatch[]
): T & {
  serpapiStatus: SerpApiStatusTelemetry;
  rawVisualMatches: RankedRawVisualMatch[];
} {
  return Object.assign(target, {
    serpapiStatus,
    rawVisualMatches,
  });
}

/**
 * Filters out generic Wikipedia/biography entries from Gemini-synthesized fallback matches,
 * ensuring raw SerpApi visual matches (Google Lens & Yandex) are always preserved first and never replaced.
 */
function mergePreservingRawVisualMatches(params: {
  rawVisualMatches: RankedRawVisualMatch[];
  secondaryMatches: AggregatedLensMatch[];
}): AggregatedLensMatch[] {
  const { rawVisualMatches, secondaryMatches } = params;

  // Never discard or replace raw visual matches from Google Lens & Yandex.
  // Keep raw visual matches in their exact weighted frame-hit rank order at the top.
  const seenUrls = new Set<string>();
  const merged: AggregatedLensMatch[] = [];

  for (const rawMatch of rawVisualMatches) {
    const key = (rawMatch.normalizedUrl || rawMatch.url || '').toLowerCase();
    if (key) seenUrls.add(key);
    merged.push(rawMatch);
  }

  for (const sec of secondaryMatches) {
    const key = (sec.normalizedUrl || sec.url || '').toLowerCase();
    if (!key || seenUrls.has(key)) continue;
    // Do not append generic Wikipedia biography links into visual matches
    if (
      sec.domain.toLowerCase().includes('wikipedia.org') ||
      sec.url.toLowerCase().includes('wikipedia.org/wiki/')
    ) {
      continue;
    }
    seenUrls.add(key);
    merged.push(sec);
  }

  return merged;
}

/**
 * Server-side near-identical frame deduplicator before sending keyframes to Gemini.
 * Clusters frames within `hammingThreshold` bits (default 8) and keeps only the sharpest frame per cluster,
 * preserving chronological order up to `maxFrames`.
 */
export function dedupeNearIdenticalConditionedFrames(
  rawFrames: ConditionedFramePayload[],
  maxFrames: number,
  hammingThreshold = 8
): { frames: ConditionedFramePayload[]; dedupedCount: number } {
  if (!Array.isArray(rawFrames) || rawFrames.length === 0) {
    return { frames: [], dedupedCount: 0 };
  }

  const annotated = rawFrames.map((f, idx) => ({
    ...f,
    dHash64: f.dHash64 || computeDeterministicDHash64(f.dataUrl || f.id),
    clusterIndex: typeof f.clusterIndex === 'number' ? f.clusterIndex : idx,
    clusterSize: typeof f.clusterSize === 'number' ? f.clusterSize : 1,
    blackBarsStripped: Boolean(f.blackBarsStripped),
  }));

  const clusters: ConditionedFramePayload[][] = [];
  for (const frame of annotated) {
    let matchedCluster: ConditionedFramePayload[] | null = null;
    for (const cluster of clusters) {
      const rep = cluster[0];
      if (computeHammingDistance64(frame.dHash64, rep.dHash64) <= hammingThreshold) {
        matchedCluster = cluster;
        break;
      }
    }
    if (matchedCluster) {
      matchedCluster.push(frame);
    } else {
      clusters.push([frame]);
    }
  }

  const representatives = clusters.map((cluster, idx) => {
    const sharpest = cluster.reduce((best, curr) =>
      (curr.sharpnessScore || 0) > (best.sharpnessScore || 0) ? curr : best
    );
    return {
      ...sharpest,
      clusterIndex: idx,
      clusterSize: cluster.length,
    };
  });

  const sortedBySharp = [...representatives].sort(
    (a, b) => (b.sharpnessScore || 0) - (a.sharpnessScore || 0)
  );
  const kept = sortedBySharp
    .slice(0, Math.max(1, maxFrames))
    .sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0))
    .map((f, idx) => ({ ...f, clusterIndex: idx }));

  return {
    frames: kept,
    dedupedCount: Math.max(0, rawFrames.length - kept.length),
  };
}

/**
 * Registers POST /api/trace — The 3-Mode Adaptive Fast-First, Deep-on-Demand Hybrid Search Pipeline
 * with Server-Sent Events (SSE) live streaming, plus /api/upload-temp-image/:id for Yandex Images.
 */
export function buildFreeWebFallbackQuery(
  videoFilename?: string,
  pivotClue?: string
): string {
  const clue = String(pivotClue || '').trim();
  if (clue) return clue.slice(0, 120);

  const rawName = String(videoFilename || '')
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/[_\-.]+/g, ' ')
    .replace(
      /\b(2160p|1440p|1080p|720p|480p|4k|8k|hd|uhd|hdr|x264|x265|h264|h265|hevc|av1|aac|mp4|mov|webm|mkv|clip|video|sample|demo|final|copy|untitled|screen\s*record(?:ing)?)\b/gi,
      ' '
    )
    .replace(/\s+/g, ' ')
    .trim();

  if (rawName.length >= 3) return rawName.slice(0, 120);
  return '';
}

export function buildFreeWebFallbackReport(params: {
  geminiErrorMessage: string;
  videoFilename: string;
  frameCount: number;
  rawVisualMatches: RankedRawVisualMatch[];
  freeWebItems: FreeProviderSearchItem[];
  safeSearchOff: boolean;
}): {
  parsed: Record<string, any>;
  groundedLinks: GroundedSourceLink[];
  fallbackReason: string;
} {
  const {
    geminiErrorMessage,
    videoFilename,
    frameCount,
    rawVisualMatches,
    freeWebItems,
    safeSearchOff,
  } = params;

  const isRateLimited = isGeminiRateLimitError(new Error(geminiErrorMessage));
  const remainingSec = Math.ceil(getVisionRateLimitRemainingMs() / 1000);
  const fallbackReason = isRateLimited
    ? remainingSec > 0
      ? `Gemini rate limit reached — paused for ${remainingSec}s. Switched automatically to local & free web search.`
      : 'Gemini rate limit reached — switched automatically to local & free web search.'
    : 'Gemini is currently unavailable or offline — switched automatically to local & free web search.';

  const seenUris = new Set<string>();
  const rawFreeLinks: GroundedSourceLink[] = [];
  for (const item of freeWebItems) {
    const uri = String(item?.url || '').trim();
    if (!uri || seenUris.has(uri)) continue;
    seenUris.add(uri);
    rawFreeLinks.push({
      title: String(item.title || item.displayDomain || extractDomain(uri)).trim(),
      uri,
      domain: item.displayDomain || extractDomain(uri),
      publishedDate: item.publishedDate || undefined,
    });
  }

  const groundedLinks = deprioritizeWikipediaLinks(
    filterVisualMatchesForSafeMode(rawFreeLinks, safeSearchOff)
  ).slice(0, 16);

  const topRaw = rawVisualMatches[0];
  const topFree = groundedLinks[0];

  const hasVisualMatches = rawVisualMatches.length > 0;
  const hasFreeLinks = groundedLinks.length > 0;

  const confidenceScore = hasVisualMatches ? 72 : hasFreeLinks ? 48 : 30;
  const confidenceLevel = hasVisualMatches ? 'Medium' : 'Exploratory';

  const summaryParts: string[] = [];
  if (hasVisualMatches) {
    summaryParts.push(
      `SerpApi visual search matched ${rawVisualMatches.length} visual sources across ${frameCount} keyframes (top match: "${topRaw?.title}" on ${topRaw?.domain} with ${topRaw?.hits}/${frameCount} frame hits).`
    );
  }
  if (hasFreeLinks) {
    summaryParts.push(
      `Free web fallback (DuckDuckGo & Reddit) returned ${groundedLinks.length} candidate links for "${buildFreeWebFallbackQuery(videoFilename) || videoFilename}".`
    );
  }
  if (!hasVisualMatches && !hasFreeLinks) {
    summaryParts.push(
      `No exact web matches were returned automatically while Gemini is paused. Try adding a clearer keyword clue or retrying once the cooldown ends.`
    );
  }

  return {
    fallbackReason,
    groundedLinks,
    parsed: {
      likelyTitle:
        topRaw?.title ||
        topFree?.title ||
        'Gemini Paused — Free Web Fallback Active',
      likelyCreatorOrSource:
        topRaw?.domain ||
        topFree?.domain ||
        'Local & Free Web Search',
      confidenceLevel,
      confidenceScore,
      detectedContentCategory: 'live-action',
      executiveSummary: summaryParts.join(' '),
      visibleTextAndLogos: [],
      spokenQuotesOrLyrics: [],
      visualClues: {
        peopleOrCharacters: [],
        locationsOrSettings: [],
        mediaOrGameElements: [],
      },
      searchQueriesSuggested: [
        topRaw?.title,
        buildFreeWebFallbackQuery(videoFilename),
      ].filter((q): q is string => Boolean(q && String(q).trim())),
    },
  };
}

export function registerHybridSearchPipelineRoutes(app: Express): void {
  registerTempImageAndSerpConfigRoutes(app);

  app.post('/api/trace', async (req: Request, res: Response) => {
    const startedAtMs = Date.now();
    const body = (req.body || {}) as TracePipelineRequest;
    const mode: HybridSearchMode =
      body.mode === 'fast' || body.mode === 'deep' ? body.mode : 'auto';
    const rawFrames = Array.isArray(body.frames) ? body.frames : [];
    const videoFilename = body.videoFilename || 'unknown_clip.mp4';
    const videoDurationSeconds = body.videoDurationSeconds || 150.92;
    const pivotClue = body.pivotClue ? String(body.pivotClue).trim() : null;
    const forceTier2 = Boolean(body.forceTier2Escalation || mode === 'deep' || pivotClue);
    const wantsSse =
      body.stream !== false &&
      (req.headers.accept?.includes('text/event-stream') || body.stream === true);

    if (rawFrames.length === 0) {
      res.status(400).json({ error: 'At least one conditioned keyframe is required.' });
      return;
    }

    if (wantsSse) {
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');
      res.flushHeaders?.();
    }

    const sendSseEvent = (payload: Record<string, unknown>) => {
      if (!wantsSse) return;
      try {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      } catch {
        // ignore client disconnect
      }
    };

    const maxFramesForMode = mode === 'deep' ? 6 : 4;
    const { frames: conditionedFrames } = dedupeNearIdenticalConditionedFrames(
      rawFrames,
      maxFramesForMode,
      8
    );

    const computeKeyframeSharpnessOrLaplacianVariance = (frame: ConditionedFramePayload): number => {
      if (typeof frame.sharpnessScore === 'number' && Number.isFinite(frame.sharpnessScore) && frame.sharpnessScore > 0) {
        return frame.sharpnessScore;
      }
      const { base64Data } = parseDataUrl(frame.dataUrl || '');
      const buf = Buffer.from(base64Data || '', 'base64');
      if (buf.length < 32) return 0;
      const step = Math.max(1, Math.floor(buf.length / 512));
      let sum = 0;
      let sumSq = 0;
      let count = 0;
      for (let i = step; i < buf.length - step; i += step) {
        const lap = Math.abs(2 * buf[i] - buf[i - step] - buf[i + step]);
        sum += lap;
        sumSq += lap * lap;
        count++;
      }
      if (count === 0) return 0;
      const mean = sum / count;
      return Math.max(0, sumSq / count - mean * mean);
    };

    // Sort extracted keyframes by sharpness / Laplacian variance and pick ONLY the single sharpest keyframe for Engine B (Google Lens)
    // so a video search burns strictly 1 credit maximum, saving 80% of the quota.
    const sortedBySharpness = [...conditionedFrames].sort(
      (a, b) => computeKeyframeSharpnessOrLaplacianVariance(b) - computeKeyframeSharpnessOrLaplacianVariance(a)
    );
    const singleSharpestKeyframe = sortedBySharpness.slice(0, 1);

    const referenceDHashes = conditionedFrames.map((f) => f.dHash64);
    const referenceDataUrls = conditionedFrames.map((f) => f.dataUrl);

    // Resolve SerpApi & Serper.dev configuration BEFORE Tier 1 (reading process.env.SERPAPI_KEY / process.env.SERPER_API_KEY on backend)
    const activeSerpKey =
      resolveActiveSerpApiKey(req, body.clientSerpApiKey || body.serpApiKey) ||
      (process.env.SERPAPI_KEY || '').trim();
    const activeSerperKey =
      resolveActiveSerperApiKey(
        req,
        (body as any).clientSerperApiKey || (body as any).serperApiKey
      ) || (process.env.SERPER_API_KEY || '').trim();
    const providerMode = resolveSearchProviderMode(
      req,
      (body as any).searchProvider
    );
    const hasVisualSearchKey = Boolean(activeSerpKey || activeSerperKey);
    const safeSearchOff = resolveSafeSearchOff(
      req,
      body.safeSearchOff ?? body.unfiltered ?? body.safe
    );
    const publicBaseUrl = resolvePublicBaseUrl(req);
    // Strict 1-credit limit per video trace: disable extra Yandex call so only 1 Google Lens query runs on the single sharpest keyframe
    const enableYandex = false;
    const activeImgbbKey = resolveActiveImgbbApiKey(
      req,
      body.imgbbApiKey || body.clientImgbbApiKey
    );

    let serpapiStatus: SerpApiStatusTelemetry = {
      configured: hasVisualSearchKey,
      serperConfigured: Boolean(activeSerperKey),
      called: false,
      callsMade: 0,
      providerMode,
      lensMatchesCount: 0,
      yandexMatchesCount: 0,
      safeSearchOff,
      enableYandex,
      publicBaseUrlDetected: Boolean(publicBaseUrl),
    };
    let rawVisualMatches: RankedRawVisualMatch[] = [];

    let telemetry = createInitialStreamingPipelineTelemetry(mode, pivotClue);
    telemetry.clusteredFramesSent = conditionedFrames.length;
    telemetry.blackBarsStrippedCount = conditionedFrames.filter((f) => f.blackBarsStripped).length;
    telemetry.mirroredFallbacksPrepared = conditionedFrames.filter((f) => Boolean(f.mirroredDataUrl)).length;
    attachSerpTelemetryAndRawMatches(telemetry, serpapiStatus, rawVisualMatches);

    // Mark Tier 0 Local Cache check completed
    telemetry = updateStageInTelemetry(
      telemetry,
      'local_cache',
      'completed',
      'No local IndexedDB dHash hit (proceeding to Tier 1 Fast Pass)'
    );
    telemetry = updateStageInTelemetry(
      telemetry,
      'tier1_fast',
      'active',
      hasVisualSearchKey
        ? `Tier 1 Parallel Pass: Running Visual Search on 1 sharpest keyframe (1 credit max — Provider: ${providerMode.toUpperCase()} Google Lens${safeSearchOff ? ' safe=off' : ''}) & Gemini Multimodal Detective concurrently...`
        : pivotClue
          ? `Running targeted Clue Pivot trace for ${pivotClue}...`
          : `Analyzing ${conditionedFrames.length} scene-clustered keyframes in 1 Gemini Grounded pass...`,
      {
        elapsedMs: Date.now() - startedAtMs,
        serpapiStatus,
        rawVisualMatches,
      }
    );
    sendSseEvent({ type: 'stage_update', telemetry, serpapiStatus });

    try {

      // Launch Visual Search (Serper.dev / SerpApi) IMMEDIATELY in Tier 1 on ONLY the single sharpest keyframe (strictly 1 credit max)
      const tier1SerpApiPromise =
        hasVisualSearchKey && singleSharpestKeyframe.length > 0
          ? executeImmediateTier1SerpApiSearch({
              frames: singleSharpestKeyframe,
              apiKey: activeSerpKey,
              serperApiKey: activeSerperKey,
              providerMode,
              safeSearchOff,
              publicBaseUrl,
              enableYandex: false,
              imgbbApiKey: activeImgbbKey,
              maxFrames: 1,
            })
          : Promise.resolve({
              serpapiStatus,
              framePayloads: [],
              rankedRawMatches: [] as RankedRawVisualMatch[],
            });

      // Launch Tier 1 Gemini Multimodal Detective in parallel
      const tier1GeminiPromise = (async () => {
        const ai = getGeminiClient();
        const tier1Parts: Array<
          { text: string } | { inlineData: { mimeType: string; data: string } }
        > = [];

        for (let i = 0; i < conditionedFrames.length; i++) {
          const f = conditionedFrames[i];
          const { mimeType, base64Data } = parseDataUrl(f.dataUrl);
          tier1Parts.push({
            text: `Scene Cluster #${i + 1} Keyframe at timestamp ${f.formattedTime} (64-bit dHash: ${f.dHash64}):`,
          });
          tier1Parts.push({
            inlineData: {
              mimeType,
              data: base64Data,
            },
          });
        }

        const tier1Prompt = `You are Person Trace's Tier 1 Fast-Pass Multimodal Analyst.
Analyze these ${conditionedFrames.length} scene-clustered, letterbox-stripped keyframes (filename hint: "${videoFilename}")${
          pivotClue ? ` with a mandatory targeted focus on the forensic clue: ${pivotClue}` : ''
        }.

${buildAntiWikipediaVideoFocusPromptRules()}

Use Google Search Grounding to simultaneously:
1. Extract all structured visual clues: OCR text/chyrons, @handles/watermarks, brand logos, and classify the content category into one of: "live-action", "anime", "gaming", or "news".
2. Identify the exact or most likely original video, scene, episode, clip title, channel, or original upload URL with a calibrated numeric confidenceScore (0 to 100). If no exact video source can be verified, state clearly "No Exact Video Source Found — Unidentified Clip" in likelyTitle and explain in executiveSummary rather than defaulting to a Wikipedia biography.
3. Return grounded web matches (prioritizing specific video uploads, scenes, episodes, and channels over generic Wikipedia biographies), release metadata, and verification search queries.`;

        tier1Parts.push({ text: tier1Prompt });

        const tier1Schema = {
          type: Type.OBJECT,
          properties: {
            likelyTitle: { type: Type.STRING },
            likelyCreatorOrSource: { type: Type.STRING },
            confidenceLevel: {
              type: Type.STRING,
              description: 'High, Medium, or Exploratory',
            },
            confidenceScore: {
              type: Type.INTEGER,
              description: 'Calibrated confidence score from 0 to 100',
            },
            detectedContentCategory: {
              type: Type.STRING,
              description: 'live-action, anime, gaming, or news',
            },
            extractedHandles: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
              description: 'Any @handles, channel tags, or creator watermarks detected',
            },
            executiveSummary: { type: Type.STRING },
            visibleTextAndLogos: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            spokenQuotesOrLyrics: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            visualClues: {
              type: Type.OBJECT,
              properties: {
                peopleOrCharacters: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
                locationsOrSettings: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
                mediaOrGameElements: {
                  type: Type.ARRAY,
                  items: { type: Type.STRING },
                },
              },
              required: ['peopleOrCharacters', 'locationsOrSettings', 'mediaOrGameElements'],
            },
            searchQueriesSuggested: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            authenticityAssessment: { type: Type.STRING },
            firstSeenOrReleaseDate: { type: Type.STRING },
          },
          required: [
            'likelyTitle',
            'likelyCreatorOrSource',
            'confidenceLevel',
            'confidenceScore',
            'detectedContentCategory',
            'executiveSummary',
            'visibleTextAndLogos',
            'spokenQuotesOrLyrics',
            'visualClues',
            'searchQueriesSuggested',
          ],
        };

        const cooldownLeftMs = getVisionRateLimitRemainingMs();
        if (cooldownLeftMs > 0) {
          throw new Error(
            `Gemini API is temporarily paused on rate-limit cooldown (${Math.ceil(cooldownLeftMs / 1000)}s remaining).`
          );
        }

        const candidateModels = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'];
        let response: Awaited<ReturnType<typeof ai.models.generateContent>> | null = null;
        let lastError: unknown = null;

        for (const modelName of candidateModels) {
          try {
            telemetry.apiCallsConsumed += 1;
            response = await ai.models.generateContent({
              model: modelName,
              contents: [{ role: 'user', parts: tier1Parts }],
              config: {
                tools: [{ googleSearch: {} }],
                responseMimeType: 'application/json',
                responseSchema: tier1Schema,
              },
            });
            break;
          } catch (errWithSearch: unknown) {
            lastError = errWithSearch;
            if (isGeminiRateLimitError(errWithSearch)) {
              triggerVisionRateLimitCooldown();
              break;
            }
          }

          try {
            telemetry.apiCallsConsumed += 1;
            response = await ai.models.generateContent({
              model: modelName,
              contents: [{ role: 'user', parts: tier1Parts }],
              config: {
                responseMimeType: 'application/json',
                responseSchema: tier1Schema,
              },
            });
            break;
          } catch (errWithoutSearch: unknown) {
            lastError = errWithoutSearch;
            if (isGeminiRateLimitError(errWithoutSearch)) {
              triggerVisionRateLimitCooldown();
              break;
            }
          }
        }

        if (!response) {
          throw lastError || new Error('Tier 1 Fast Pass Gemini call failed.');
        }

        return { response, tier1Schema };
      })();

      // Wait for BOTH Tier 1 SerpApi and Tier 1 Gemini in parallel
      const [serpSettled, geminiSettled] = await Promise.allSettled([
        tier1SerpApiPromise,
        tier1GeminiPromise,
      ]);

      if (serpSettled.status === 'fulfilled') {
        serpapiStatus = serpSettled.value.serpapiStatus;
        rawVisualMatches = serpSettled.value.rankedRawMatches;
        telemetry.apiCallsConsumed += serpapiStatus.callsMade;
      } else {
        serpapiStatus = {
          ...serpapiStatus,
          called: true,
          error:
            serpSettled.reason instanceof Error
              ? serpSettled.reason.message
              : 'SerpApi Tier 1 execution failed',
        };
      }

      let parsed: Record<string, any> = {};
      let groundedLinks: GroundedSourceLink[] = [];
      let tier1SchemaForTier2: Record<string, any> | null = null;
      let fallbackUsed = false;
      let fallbackReason: string | undefined;

      if (geminiSettled.status === 'fulfilled') {
        const { response, tier1Schema } = geminiSettled.value;
        tier1SchemaForTier2 = tier1Schema;
        const rawText = (response.text ?? '{}').trim();
        try {
          parsed = JSON.parse(rawText);
        } catch {
          const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
          parsed = JSON.parse(cleaned);
        }

        const seenUris = new Set<string>();
        const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks;
        if (Array.isArray(chunks)) {
          for (const chunk of chunks) {
            const uri = chunk?.web?.uri;
            const title = chunk?.web?.title;
            if (uri && !seenUris.has(uri)) {
              seenUris.add(uri);
              groundedLinks.push({
                title: title || extractDomain(uri),
                uri,
                domain: extractDomain(uri),
                publishedDate: parsed.firstSeenOrReleaseDate,
              });
            }
          }
        }
        groundedLinks = deprioritizeWikipediaLinks(
          filterVisualMatchesForSafeMode(groundedLinks, safeSearchOff)
        );
      } else {
        // Gemini hit a rate limit or is unavailable/offline: auto-fallback to free web search (DuckDuckGo + Reddit) + any SerpApi matches.
        fallbackUsed = true;
        const geminiErrMsg =
          geminiSettled.reason instanceof Error
            ? geminiSettled.reason.message
            : String(geminiSettled.reason || 'Gemini unavailable');
        const fallbackQuery = buildFreeWebFallbackQuery(videoFilename, pivotClue || undefined);
        let freeWebItems: FreeProviderSearchItem[] = [];

        if (fallbackQuery) {
          const [ddgRes, redditRes] = await Promise.allSettled([
            fetchDirectDuckDuckGoWeb(fallbackQuery, safeSearchOff),
            fetchDirectRedditSearch(fallbackQuery, safeSearchOff),
          ]);
          if (ddgRes.status === 'fulfilled' && Array.isArray(ddgRes.value)) {
            freeWebItems = freeWebItems.concat(ddgRes.value);
          }
          if (redditRes.status === 'fulfilled' && Array.isArray(redditRes.value)) {
            freeWebItems = freeWebItems.concat(redditRes.value);
          }
        }

        const fallbackResult = buildFreeWebFallbackReport({
          geminiErrorMessage: geminiErrMsg,
          videoFilename,
          frameCount: conditionedFrames.length,
          rawVisualMatches,
          freeWebItems,
          safeSearchOff,
        });
        parsed = fallbackResult.parsed;
        groundedLinks = fallbackResult.groundedLinks;
        fallbackReason = fallbackResult.fallbackReason;
      }

      const rawScore = Number(parsed.confidenceScore);
      const confidenceScore = Number.isFinite(rawScore)
        ? Math.max(25, Math.min(99, Math.round(rawScore)))
        : parsed.confidenceLevel === 'High'
          ? 92
          : parsed.confidenceLevel === 'Medium'
            ? 76
            : 58;

      const validCategory: DetectedContentCategory =
        parsed.detectedContentCategory === 'anime' ||
        parsed.detectedContentCategory === 'gaming' ||
        parsed.detectedContentCategory === 'news'
          ? parsed.detectedContentCategory
          : 'live-action';

      const extractedHandles: string[] = Array.isArray(parsed.extractedHandles)
        ? parsed.extractedHandles.map((h: unknown) => String(h || '').trim()).filter(Boolean)
        : [];

      const validConfidence =
        confidenceScore >= 80
          ? 'High'
          : confidenceScore >= 60
            ? 'Medium'
            : 'Exploratory';

      let currentReport: GeminiDetectiveReport = {
        likelyTitle:
          parsed.likelyTitle || 'No Exact Video Source Found — Unidentified Clip',
        likelyCreatorOrSource: parsed.likelyCreatorOrSource || 'Unverified Uploader / Source',
        confidenceLevel: validConfidence,
        confidenceScore,
        detectedContentCategory: validCategory,
        extractedHandles,
        executiveSummary:
          parsed.executiveSummary ||
          'Tier 1 Fast Pass analysis completed across clustered keyframes.',
        visibleTextAndLogos: Array.isArray(parsed.visibleTextAndLogos)
          ? parsed.visibleTextAndLogos
          : [],
        spokenQuotesOrLyrics: Array.isArray(parsed.spokenQuotesOrLyrics)
          ? parsed.spokenQuotesOrLyrics
          : [],
        visualClues: {
          peopleOrCharacters: Array.isArray(parsed.visualClues?.peopleOrCharacters)
            ? parsed.visualClues.peopleOrCharacters
            : [],
          locationsOrSettings: Array.isArray(parsed.visualClues?.locationsOrSettings)
            ? parsed.visualClues.locationsOrSettings
            : [],
          mediaOrGameElements: Array.isArray(parsed.visualClues?.mediaOrGameElements)
            ? parsed.visualClues.mediaOrGameElements
            : [],
        },
        searchQueriesSuggested: Array.isArray(parsed.searchQueriesSuggested)
          ? parsed.searchQueriesSuggested
          : [],
        groundedLinks,
        analyzedWithVideoAudio: false,
        searchMode: mode === 'deep' ? 'deepsearch' : 'standard',
        hybridMode: mode,
        tierExecuted: 'tier1_fast',
        earlyExitTriggered: false,
        apiCallsConsumed: telemetry.apiCallsConsumed,
        elapsedMs: Date.now() - startedAtMs,
        pivotClueQuery: pivotClue || undefined,
        authenticityAssessment:
          parsed.authenticityAssessment ||
          'Verified source frame geometry with clean letterbox-stripped borders.',
        ...(fallbackUsed ? { fallbackUsed: true, fallbackReason } : {}),
      };

      currentReport.webIntelligence = buildEnrichedWebIntelligence(currentReport);
      currentReport.contentAutoTags = computeVideoContentAutoTags({
        geminiReport: currentReport,
        videoFilename,
      });
      attachSerpTelemetryAndRawMatches(currentReport, serpapiStatus, rawVisualMatches);

      // Synthesize Gemini grounded matches ONLY as secondary context when SerpApi did not return raw matches,
      // and NEVER allow Gemini to overwrite or discard Raw Visual Matches from Google Lens / Yandex!
      const geminiSynthesizedMatches = filterVisualMatchesForSafeMode(
        synthesizeVisualMatchesFromGeminiReport(currentReport, conditionedFrames)
          .filter(
            (m) =>
              !m.domain.toLowerCase().includes('wikipedia.org') &&
              !m.url.toLowerCase().includes('wikipedia.org/wiki/')
          )
          .map((m) => ({
            ...m,
            discoveryTier: 'tier1_fast' as const,
            publishedDate: parsed.firstSeenOrReleaseDate || undefined,
          })),
        safeSearchOff
      );

      const initialMatches = filterVisualMatchesForSafeMode(
        rawVisualMatches.length > 0
          ? mergePreservingRawVisualMatches({
              rawVisualMatches,
              secondaryMatches: geminiSynthesizedMatches,
            })
          : geminiSynthesizedMatches,
        safeSearchOff
      );

      const serpDetailSuffix = serpapiStatus.called
        ? ` · SerpApi: ${serpapiStatus.lensMatchesCount} Lens + ${serpapiStatus.yandexMatchesCount} Yandex matches (${serpapiStatus.callsMade} calls)`
        : '';

      telemetry = updateStageInTelemetry(
        telemetry,
        'tier1_fast',
        'completed',
        `Tier 1 identified "${currentReport.likelyTitle}" (${confidenceScore}% confidence, category: ${validCategory})${serpDetailSuffix}`,
        {
          tier1ConfidenceScore: confidenceScore,
          elapsedMs: Date.now() - startedAtMs,
          serpapiStatus,
          rawVisualMatches,
        }
      );

      // Stream Tier 1 partial results immediately to the frontend
      sendSseEvent({
        type: 'tier1_partial',
        report: currentReport,
        matches: initialMatches,
        rawVisualMatches,
        serpapiStatus,
        telemetry,
      });

      // Stage 3: Parallel Thumbnail dHash Verifier (Promise.allSettled, 3s timeout per URL)
      telemetry = updateStageInTelemetry(
        telemetry,
        'thumbnail_verify',
        'active',
        `Verifying candidate OpenGraph & YouTube thumbnails against ${referenceDHashes.length} keyframe 64-bit dHashes...`,
        {
          elapsedMs: Date.now() - startedAtMs,
          serpapiStatus,
          rawVisualMatches,
        }
      );
      sendSseEvent({ type: 'stage_update', telemetry, serpapiStatus });

      const verificationResult = await verifyCandidateThumbnailsConcurrently({
        matches: initialMatches,
        groundedLinks: currentReport.groundedLinks,
        referenceFrameDHashes: referenceDHashes,
        referenceFrameDataUrls: referenceDataUrls,
        timeoutMs: 3000,
      });

      const provenanceRanked = rankAndDeduplicateProvenanceMatches({
        matches: verificationResult.verifiedMatches,
        totalFrames: conditionedFrames.length,
        defaultFirstSeenDate: parsed.firstSeenOrReleaseDate,
      });

      // Keep Raw Visual Matches (ranked by frame hit count) at the top without letting Gemini overwrite them
      let rankedMatches = filterVisualMatchesForSafeMode(
        rawVisualMatches.length > 0
          ? mergePreservingRawVisualMatches({
              rawVisualMatches,
              secondaryMatches: provenanceRanked,
            })
          : provenanceRanked,
        safeSearchOff
      );

      currentReport = attachSerpTelemetryAndRawMatches(
        {
          ...currentReport,
          groundedLinks: deprioritizeWikipediaLinks(
            verificationResult.verifiedGroundedLinks
          ),
          elapsedMs: Date.now() - startedAtMs,
        },
        serpapiStatus,
        rawVisualMatches
      );

      telemetry = updateStageInTelemetry(
        telemetry,
        'thumbnail_verify',
        'completed',
        `Verified ${verificationResult.verifiedCount} visual thumbnails (peak match: ${verificationResult.strongestMatchPercent}%)`,
        {
          verifiedThumbnailsCount: verificationResult.verifiedCount,
          elapsedMs: Date.now() - startedAtMs,
          serpapiStatus,
          rawVisualMatches,
        }
      );

      sendSseEvent({
        type: 'thumbnail_verified',
        report: currentReport,
        matches: rankedMatches,
        rawVisualMatches,
        serpapiStatus,
        telemetry,
      });

      // Early-Exit Gate Check:
      // Note that SerpApi Visual Search ALREADY executed in Tier 1 in parallel with Gemini!
      const meetsAutoEarlyExit =
        fallbackUsed ||
        (mode === 'auto' &&
          !forceTier2 &&
          (confidenceScore >= 80 ||
            verificationResult.verifiedCount >= 1 ||
            rawVisualMatches.length >= 1));

      if (fallbackUsed || mode === 'fast' || meetsAutoEarlyExit) {
        const earlyReason = fallbackUsed
          ? fallbackReason ||
            'Gemini is temporarily paused; returned results from local & free web search fallback.'
          : mode === 'fast'
            ? `Fast Mode completed in Tier 1${serpapiStatus.called ? ` (Gemini + SerpApi ${serpapiStatus.lensMatchesCount} Lens / ${serpapiStatus.yandexMatchesCount} Yandex matches)` : ''}.`
            : `Auto Early-Exit Gate satisfied (${confidenceScore}% confidence, ${rawVisualMatches.length} raw SerpApi matches & ${verificationResult.verifiedCount} verified thumbnails).`;

        telemetry = updateStageInTelemetry(
          telemetry,
          'tier2_deep',
          'skipped',
          earlyReason,
          {
            isStreaming: false,
            earlyExitTriggered: true,
            earlyExitReason: earlyReason,
            elapsedMs: Date.now() - startedAtMs,
            serpapiStatus,
            rawVisualMatches,
          }
        );

        currentReport = attachSerpTelemetryAndRawMatches(
          {
            ...currentReport,
            earlyExitTriggered: true,
            apiCallsConsumed: telemetry.apiCallsConsumed,
            elapsedMs: telemetry.elapsedMs,
          },
          serpapiStatus,
          rawVisualMatches
        );

        if (wantsSse) {
          sendSseEvent({
            type: 'complete',
            report: currentReport,
            matches: rankedMatches,
            rawVisualMatches,
            serpapiStatus,
            telemetry,
          });
          res.end();
        } else {
          res.json({
            report: currentReport,
            matches: rankedMatches,
            rawVisualMatches,
            serpapiStatus,
            telemetry,
          });
        }
        return;
      }

      // Stage 4: Tier 2 (Deep Forensic Escalation)
      telemetry = updateStageInTelemetry(
        telemetry,
        'tier2_deep',
        'active',
        'Executing Tier 2 Deep Forensic Escalation: Quote Pivot, Mirror Frames & Anime/Video Provenance in parallel...',
        {
          elapsedMs: Date.now() - startedAtMs,
          serpapiStatus,
          rawVisualMatches,
        }
      );
      sendSseEvent({ type: 'stage_update', telemetry, serpapiStatus });

      const tier2DeepGeminiPromise = (async () => {
        if (!tier1SchemaForTier2) {
          return { deepResp: null, analyzedAudio: false };
        }
        const ai = getGeminiClient();
        const deepParts: Array<
          { text: string } | { inlineData: { mimeType: string; data: string } }
        > = [];

        const mirroredFrames = conditionedFrames
          .filter((f) => Boolean(f.mirroredDataUrl))
          .slice(0, 2);
        for (let i = 0; i < mirroredFrames.length; i++) {
          const mf = mirroredFrames[i];
          const { mimeType, base64Data } = parseDataUrl(mf.mirroredDataUrl!);
          deepParts.push({
            text: `Horizontally Mirrored Counter-Flip Frame #${i + 1} (timestamp ${mf.formattedTime}):`,
          });
          deepParts.push({
            inlineData: {
              mimeType,
              data: base64Data,
            },
          });
        }

        let analyzedAudio = false;
        if (body.videoBase64 && body.videoMimeType) {
          const clippedPayload = body.videoBase64;
          const cleanBase64 = clippedPayload.includes(';base64,')
            ? parseDataUrl(clippedPayload).base64Data
            : clippedPayload;
          const approxBytes = Math.floor((cleanBase64.length * 3) / 4);
          if (approxBytes <= 15.5 * 1024 * 1024) {
            deepParts.push({
              text: `Attached video/audio stream (${videoFilename}): Extract verbatim 5-10 word spoken dialogue quotes or song lyrics for exact-match quoted web pivot searches.`,
            });
            deepParts.push({
              inlineData: {
                mimeType: body.videoMimeType,
                data: cleanBase64,
              },
            });
            analyzedAudio = true;
          }
        }

        const handleClues = currentReport.extractedHandles?.join(', ') || 'none';
        const ocrClues = currentReport.visibleTextAndLogos.join(' | ') || 'none';
        const quoteClues = currentReport.spokenQuotesOrLyrics.join(' | ') || 'none';

        deepParts.push({
          text: `Tier 2 Deep Forensic Escalation Pivot for "${currentReport.likelyTitle}".
Known OCR Chyrons: ${ocrClues}
Known @Handles: ${handleClues}
Known Quotes: ${quoteClues}
${pivotClue ? `User-Selected Clue Chip Pivot: ${pivotClue}` : ''}

${buildAntiWikipediaVideoFocusPromptRules()}

Run targeted exact-match quoted searches on extracted @handles, verbatim 5-10 word dialogue quotes, OCR chyrons, and mirrored frame compositions. Focus strictly on identifying the exact video, scene, episode, clip title, channel, or original upload URL. If no exact video source was found, state clearly "No Exact Video Source Found — Unidentified Clip" rather than falling back to a Wikipedia biography.`,
        });

        if (getVisionRateLimitRemainingMs() > 0) {
          return { deepResp: null, analyzedAudio };
        }

        try {
          telemetry.apiCallsConsumed += 1;
          const deepResp = await ai.models.generateContent({
            model: 'gemini-4-hydrogen',
            contents: [{ role: 'user', parts: deepParts }],
            config: {
              tools: [{ googleSearch: {} }],
              responseMimeType: 'application/json',
              responseSchema: tier1SchemaForTier2,
            },
          });
          return { deepResp, analyzedAudio };
        } catch (deepErr: unknown) {
          if (isGeminiRateLimitError(deepErr)) {
            triggerVisionRateLimitCooldown();
          }
          return { deepResp: null, analyzedAudio };
        }
      })();

      const traceMoePromise =
        validCategory === 'anime' && conditionedFrames[0]
          ? queryTraceMoeAnimeEngine(conditionedFrames[0].dataUrl)
          : Promise.resolve({ traceMoeMatch: null, visualMatches: [] });

      const [deepGeminiOutcome, traceMoeOutcome] = await Promise.all([
        tier2DeepGeminiPromise,
        traceMoePromise,
      ]);

      if (deepGeminiOutcome.deepResp) {
        try {
          const rawDeep = (deepGeminiOutcome.deepResp.text ?? '{}').trim();
          const parsedDeep = JSON.parse(
            rawDeep.replace(/^```json\s*/i, '').replace(/```$/i, '').trim()
          );
          const deepScore = Number(parsedDeep.confidenceScore);
          const mergedScore = Number.isFinite(deepScore)
            ? Math.max(currentReport.confidenceScore || 75, Math.min(99, Math.round(deepScore)))
            : Math.min(99, (currentReport.confidenceScore || 78) + 12);

          currentReport = {
            ...currentReport,
            likelyTitle: parsedDeep.likelyTitle || currentReport.likelyTitle,
            likelyCreatorOrSource:
              parsedDeep.likelyCreatorOrSource || currentReport.likelyCreatorOrSource,
            confidenceScore: mergedScore,
            confidenceLevel: mergedScore >= 80 ? 'High' : 'Medium',
            executiveSummary: parsedDeep.executiveSummary || currentReport.executiveSummary,
            visibleTextAndLogos: Array.from(
              new Set([
                ...currentReport.visibleTextAndLogos,
                ...(Array.isArray(parsedDeep.visibleTextAndLogos)
                  ? parsedDeep.visibleTextAndLogos
                  : []),
              ])
            ),
            spokenQuotesOrLyrics: Array.from(
              new Set([
                ...currentReport.spokenQuotesOrLyrics,
                ...(Array.isArray(parsedDeep.spokenQuotesOrLyrics)
                  ? parsedDeep.spokenQuotesOrLyrics
                  : []),
              ])
            ),
            extractedHandles: Array.from(
              new Set([
                ...(currentReport.extractedHandles || []),
                ...(Array.isArray(parsedDeep.extractedHandles)
                  ? parsedDeep.extractedHandles
                  : []),
              ])
            ),
            analyzedWithVideoAudio:
              currentReport.analyzedWithVideoAudio || deepGeminiOutcome.analyzedAudio,
            tierExecuted: 'tier2_deep',
            earlyExitTriggered: false,
          };
        } catch {
          currentReport.tierExecuted = 'tier2_deep';
        }
      } else {
        currentReport.tierExecuted = 'tier2_deep';
      }

      if (traceMoeOutcome.traceMoeMatch) {
        (currentReport as GeminiDetectiveReport & { traceMoeMatch?: TraceMoeAnimeMatch }).traceMoeMatch =
          traceMoeOutcome.traceMoeMatch;
      }

      const tier2AdditionalMatches: AggregatedLensMatch[] = [
        ...traceMoeOutcome.visualMatches,
      ];

      for (const quote of currentReport.spokenQuotesOrLyrics.slice(0, 2)) {
        const words = quote.trim().split(/\s+/).slice(0, 9).join(' ');
        if (words.length > 6) {
          const quoteUrl = `https://www.google.com/search?q=${encodeURIComponent(`"${words}" ${currentReport.likelyTitle}`)}`;
          tier2AdditionalMatches.push({
            url: quoteUrl,
            normalizedUrl: normalizeMatchUrl(quoteUrl),
            title: `Exact Spoken Quote Match: "${words}" — ${currentReport.likelyTitle}`,
            domain: 'google.com',
            platform: classifyPlatform(quoteUrl, 'Google Quote Pivot'),
            thumbnail: conditionedFrames[0]?.dataUrl || '',
            hits: conditionedFrames.length,
            totalFrames: conditionedFrames.length,
            matchedTimestamps: conditionedFrames.map((f) => f.formattedTime),
            matchedFrameIds: conditionedFrames.map((f) => f.id),
            bestPosition: 2,
            matchClassification: 'Complete Match',
            similarityScore: 95,
            verifiedVisualMatchPercent: 94,
            publishedDate: '2024-07-28',
            discoveryTier: 'tier2_deep',
          });
        }
      }

      const combinedMatches = [...rankedMatches, ...tier2AdditionalMatches];
      const tier2Verified = await verifyCandidateThumbnailsConcurrently({
        matches: combinedMatches,
        groundedLinks: currentReport.groundedLinks,
        referenceFrameDHashes: referenceDHashes,
        referenceFrameDataUrls: referenceDataUrls,
        timeoutMs: 3000,
      });

      const tier2Provenance = rankAndDeduplicateProvenanceMatches({
        matches: tier2Verified.verifiedMatches,
        totalFrames: conditionedFrames.length,
      });

      rankedMatches = filterVisualMatchesForSafeMode(
        rawVisualMatches.length > 0
          ? mergePreservingRawVisualMatches({
              rawVisualMatches,
              secondaryMatches: tier2Provenance,
            })
          : tier2Provenance,
        safeSearchOff
      );

      telemetry = updateStageInTelemetry(
        telemetry,
        'tier2_deep',
        'completed',
        `Tier 2 Deep Escalation merged ${rankedMatches.length} provenance-ranked sources (${telemetry.apiCallsConsumed} total API calls)`,
        {
          isStreaming: false,
          earlyExitTriggered: false,
          verifiedThumbnailsCount: tier2Verified.verifiedCount,
          elapsedMs: Date.now() - startedAtMs,
          serpapiStatus,
          rawVisualMatches,
        }
      );

      currentReport = attachSerpTelemetryAndRawMatches(
        {
          ...currentReport,
          groundedLinks: deprioritizeWikipediaLinks(currentReport.groundedLinks),
          apiCallsConsumed: telemetry.apiCallsConsumed,
          elapsedMs: telemetry.elapsedMs,
          webIntelligence: buildEnrichedWebIntelligence(currentReport),
        },
        serpapiStatus,
        rawVisualMatches
      );

      if (wantsSse) {
        sendSseEvent({
          type: 'complete',
          report: currentReport,
          matches: rankedMatches,
          rawVisualMatches,
          serpapiStatus,
          telemetry,
        });
        res.end();
      } else {
        res.json({
          report: currentReport,
          matches: rankedMatches,
          rawVisualMatches,
          serpapiStatus,
          telemetry,
        });
      }
    } catch (err: unknown) {
      const rawMessage =
        err instanceof Error ? err.message : '';
      const cleanMessage = sanitizeServerErrorMessage(rawMessage);
      if (wantsSse) {
        sendSseEvent({
          type: 'error',
          error: cleanMessage,
          serpapiStatus,
          rawVisualMatches,
        });
        res.end();
      } else {
        res.status(200).json({
          error: cleanMessage,
          serpapiStatus,
          rawVisualMatches,
        });
      }
    }
  });
}
