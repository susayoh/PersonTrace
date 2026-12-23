import 'dotenv/config';
import express, { Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';
import {
  buildDeterministicDescriptionSearchResult,
  classifyPlatform,
  extractDomain,
  normalizeMatchUrl,
} from './src/utils/searchHelpers';
import { computeDeterministicDHash64 } from './src/utils/searchPrep';
import type {
  AggregatedLensMatch,
  DisambiguatedSource,
  GroundedSourceLink,
  HybridSearchMode,
  PersonSeedInput,
  PersonTraceResultBundle,
  PersonTraceSearchHit,
} from './src/types/persontrace';
import {
  disambiguateResults,
  type AvatarClusterInput,
} from './server/search/disambiguate';
import {
  extractTimelineEvents,
  isValidEmailAddress,
  normalizeDomain,
  pivotBundleToDisambiguationSources,
  pivotDomain,
  pivotEmail,
  pivotUsername,
  sanitizeHandle,
} from './server/search/pivoters';
import type { PivotBundle } from './src/types/persontrace';
import { registerCodebaseRoutes } from './server/routes/codebaseRoutes';
import { registerAdminAuthRoutes } from './server/routes/adminAuthRoutes';
import { createAdminPasscodeService } from './server/services/adminPasscode';
import { runQuickSearch } from './server/search/quickSearch';
import { fetchReaderView } from './server/search/readerView';
import {
  getRuntimeSerpPreferences,
  querySerpApiVisualEnginesForSingleFrame,
  registerTempImageAndSerpConfigRoutes,
  resolveActiveImgbbApiKey,
  resolveActiveSerpApiKey,
  resolveEnableYandex,
  resolvePublicBaseUrl,
  resolveSafeSearchOff,
} from './server/search/serpApiEngine';
import {
  executeMultiEngineDescriptionSerpSearch,
} from './server/search/descriptionSearch';
import {
  resolveActiveSerperApiKey,
  resolveSearchProviderMode,
  type SearchProviderMode,
} from './server/search/serperProvider';
import {
  getRuntimeSearxngPreferences,
  normalizeSearxngBaseUrl,
  resolveActiveSearxngUrl,
  testSearxngConnection,
  updateRuntimeSearxngPreferences,
} from './server/search/searxngProvider';
import {
  PERSONTRACE_RATE_LIMIT_MESSAGE,
  PERSONTRACE_UNAVAILABLE_MESSAGE,
  sanitizeServerErrorMessage,
} from './server/search/qaEngine';
import { executeDeepImageOriginPipeline } from './server/search/imageOriginPipeline';
import { globalCacheManager } from './server/services/cacheManager';
import type { CacheImportMode } from './src/types/cache';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3001;
const APP_BUILD_VERSION = globalCacheManager.getCurrentBuildVersion();

app.use(express.json({ limit: '25mb' }));

function hasConfiguredGeminiKey(): boolean {
  const key = process.env.GEMINI_API_KEY;
  return Boolean(key && key.trim() !== '' && key !== 'MY_GEMINI_API_KEY');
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

function buildSeedQueries(seed: PersonSeedInput): string[] {
  const queries: string[] = [];
  const fullName = (seed.fullName || '').trim();
  const alias = (seed.alias || '').trim().replace(/^@+/, '');
  const email = (seed.email || '').trim();
  const domain = (seed.domain || '')
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '');

  if (fullName && alias) queries.push(`"${fullName}" "${alias}"`);
  else if (fullName) queries.push(`"${fullName}"`);

  if (alias) queries.push(`"${alias}"`);
  if (email) queries.push(`"${email}"`);
  if (domain && fullName) queries.push(`"${fullName}" site:${domain}`);
  else if (domain) queries.push(`site:${domain}`);

  if (fullName && !alias && !domain) {
    queries.push(`${fullName} github OR linkedin OR portfolio`);
  }

  return Array.from(new Set(queries.map((q) => q.trim()).filter(Boolean))).slice(0, 4);
}

/**
 * GET /api/health
 */
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    service: 'person-trace',
    version: APP_BUILD_VERSION,
    environment: globalCacheManager.getEnvironment(),
  });
});

/**
 * Two-tier cache inspection & portability routes
 */
app.get('/api/cache/status', (_req: Request, res: Response) => {
  res.json(globalCacheManager.getStatus());
});

app.get('/api/cache/export', (_req: Request, res: Response) => {
  const bundle = globalCacheManager.exportBundle();
  const datePart = bundle.exportedAt.slice(0, 10);
  const safeVersion = APP_BUILD_VERSION.replace(/[^a-zA-Z0-9._-]/g, '');
  const filename = `persontrace-cache-v${safeVersion}-${datePart}.json`;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(JSON.stringify(bundle, null, 2));
});

app.post('/api/cache/import', (req: Request, res: Response) => {
  try {
    const body = (req.body || {}) as Record<string, unknown>;
    const rawMode = String(body.mode || req.query.mode || 'merge')
      .trim()
      .toLowerCase();
    const mode: CacheImportMode = rawMode === 'replace' ? 'replace' : 'merge';
    const bundlePayload =
      body.bundle && typeof body.bundle === 'object' ? body.bundle : body;
    const outcome = globalCacheManager.importBundle(bundlePayload, mode);
    res.json(outcome);
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : 'Failed to import Person Trace cache bundle.';
    res.status(400).json({ ok: false, error: message });
  }
});

app.delete('/api/cache/legacy', (_req: Request, res: Response) => {
  res.json(globalCacheManager.purgeLegacyEntries());
});

/**
 * Runtime provider status & SearXNG config routes
 */
app.get('/api/config/status', (req: Request, res: Response) => {
  const hasServerSerpApiKey = Boolean(
    process.env.SERPAPI_KEY &&
      process.env.SERPAPI_KEY.trim() !== '' &&
      process.env.SERPAPI_KEY !== 'MY_SERPAPI_KEY'
  );
  const hasServerSerperKey = Boolean(
    process.env.SERPER_API_KEY && process.env.SERPER_API_KEY.trim() !== ''
  );
  const hasServerSearxngUrl = Boolean(normalizeSearxngBaseUrl(process.env.SEARXNG_URL));
  const hasGeminiKey = hasConfiguredGeminiKey();
  const prefs = getRuntimeSerpPreferences();
  const searxngPrefs = getRuntimeSearxngPreferences();
  res.json({
    hasServerSerpApiKey,
    hasServerSerperKey,
    hasServerSearxngUrl,
    searxngConfigured: Boolean(resolveActiveSearxngUrl(req)),
    searxngUrl: resolveActiveSearxngUrl(req),
    descriptionProvider: searxngPrefs.descriptionProvider,
    hasGeminiKey,
    safeSearchOff: prefs.safeSearchOff,
    enableYandex: prefs.enableYandex,
    publicBaseUrl: resolvePublicBaseUrl(req),
  });
});

app.get('/api/config/searxng', (req: Request, res: Response) => {
  const activeSearxngUrl = resolveActiveSearxngUrl(req);
  const hasServerSearxngUrl = Boolean(normalizeSearxngBaseUrl(process.env.SEARXNG_URL));
  const searxngPrefs = getRuntimeSearxngPreferences();
  res.json({
    searxngConfigured: Boolean(activeSearxngUrl),
    hasServerSearxngUrl,
    searxngUrl: activeSearxngUrl,
    descriptionProvider: searxngPrefs.descriptionProvider,
  });
});

app.post('/api/config/searxng', (req: Request, res: Response) => {
  const {
    clientSearxngUrl,
    searxngUrl,
    descriptionProvider,
    searchProvider,
  }: {
    clientSearxngUrl?: string;
    searxngUrl?: string;
    descriptionProvider?: string;
    searchProvider?: string;
  } = req.body || {};

  const updated = updateRuntimeSearxngPreferences({
    ...(typeof clientSearxngUrl === 'string'
      ? { clientSearxngUrl }
      : typeof searxngUrl === 'string'
        ? { clientSearxngUrl: searxngUrl }
        : {}),
    ...(typeof descriptionProvider === 'string'
      ? { descriptionProvider }
      : typeof searchProvider === 'string'
        ? { descriptionProvider: searchProvider }
        : {}),
  });

  const activeSearxngUrl = resolveActiveSearxngUrl(req, updated.clientSearxngUrl);
  res.json({
    ok: true,
    searxngConfigured: Boolean(activeSearxngUrl),
    hasServerSearxngUrl: Boolean(normalizeSearxngBaseUrl(process.env.SEARXNG_URL)),
    searxngUrl: activeSearxngUrl,
    descriptionProvider: updated.descriptionProvider,
  });
});

app.post('/api/searxng/test', async (req: Request, res: Response) => {
  const rawUrl =
    req.body?.searxngUrl || req.body?.clientSearxngUrl || resolveActiveSearxngUrl(req);
  const result = await testSearxngConnection({
    searxngUrl: typeof rawUrl === 'string' ? rawUrl : '',
  });
  res.json(result);
});

app.use('/api/config/serpapi', (req: Request, _res: Response, next) => {
  if (req.method === 'POST' && req.body && typeof req.body === 'object') {
    const {
      clientSearxngUrl,
      searxngUrl,
      descriptionProvider,
      searchProvider,
    } = req.body as Record<string, unknown>;
    updateRuntimeSearxngPreferences({
      ...(typeof clientSearxngUrl === 'string'
        ? { clientSearxngUrl }
        : typeof searxngUrl === 'string'
          ? { clientSearxngUrl: searxngUrl }
          : {}),
      ...(typeof descriptionProvider === 'string'
        ? { descriptionProvider }
        : typeof searchProvider === 'string'
          ? { descriptionProvider: searchProvider }
          : {}),
    });
  }
  next();
});

// Registers /api/config/serpapi, /api/upload-temp-image, /api/temp-image/:id, /api/image-proxy
registerTempImageAndSerpConfigRoutes(app);

// Server-side passcode authentication & session routes
const adminAuthService = createAdminPasscodeService({
  hashFilePath: path.join(__dirname, 'data', 'admin-passcode.hash.json'),
});
registerAdminAuthRoutes(app, adminAuthService);

// Live codebase telemetry & dossier routes
registerCodebaseRoutes(app, { rootDir: __dirname, authService: adminAuthService });

/**
 * POST /api/quick-search — Fast SearXNG / free-provider search
 */
app.post('/api/quick-search', async (req: Request, res: Response) => {
  const {
    query,
    tab,
    pageno,
    safeSearchOff,
    searxngUrl,
    nextCursor,
    category,
    customBlockedDomains,
  } = req.body || {};
  if (typeof query !== 'string' || !query.trim()) {
    res.status(400).json({ error: 'Missing query' });
    return;
  }
  try {
    const outcome = await runQuickSearch({
      query: query.trim(),
      tab: tab || 'all',
      pageno: typeof pageno === 'number' ? pageno : 1,
      safeSearchOff: Boolean(safeSearchOff),
      searxngUrl: typeof searxngUrl === 'string' ? searxngUrl : undefined,
      nextCursor: typeof nextCursor === 'string' ? nextCursor : undefined,
      category: typeof category === 'string' ? category : undefined,
      customBlockedDomains,
    });
    res.json(outcome);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Quick search failed';
    res.status(500).json({ error: message });
  }
});

/**
 * GET /api/reader-view?url=... — SSRF-guarded readable article extractor
 */
app.get('/api/reader-view', async (req: Request, res: Response) => {
  const rawUrl = req.query.url;
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    res.status(400).json({ error: 'Missing ?url query parameter' });
    return;
  }
  try {
    const article = await fetchReaderView(rawUrl.trim());
    res.json(article);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to load reader view';
    const status = /invalid url|only http|blocked/i.test(message) ? 400 : 502;
    res.status(status).json({ error: message });
  }
});

/**
 * POST /api/search/lens-frame — Single-image reverse visual lookup (Google Lens / Serper / SerpApi)
 */
app.post('/api/search/lens-frame', async (req: Request, res: Response) => {
  try {
    const {
      dataUrl,
      dHash64,
      clientSerpApiKey,
      clientSerperApiKey,
      searchProvider,
      safeSearchOff: bodySafeSearchOff,
      enableYandex: bodyEnableYandex,
      imgbbApiKey: bodyImgbbApiKey,
      forceRefresh = false,
    } = req.body || {};

    if (!dataUrl || typeof dataUrl !== 'string') {
      res.status(400).json({ error: 'Missing image dataUrl.' });
      return;
    }

    const result = await querySerpApiVisualEnginesForSingleFrame({
      frame: {
        id: 'profile_photo',
        timestamp: 0,
        formattedTime: 'Profile Photo',
        dataUrl,
        dHash64: typeof dHash64 === 'string' && dHash64.length === 16 ? dHash64 : undefined,
      },
      apiKey: resolveActiveSerpApiKey(req, clientSerpApiKey),
      serperApiKey: resolveActiveSerperApiKey(req, clientSerperApiKey),
      providerMode: resolveSearchProviderMode(req, searchProvider as SearchProviderMode | undefined),
      safeSearchOff: resolveSafeSearchOff(req, bodySafeSearchOff),
      publicBaseUrl: resolvePublicBaseUrl(req),
      enableYandex: resolveEnableYandex(req, bodyEnableYandex),
      imgbbApiKey: resolveActiveImgbbApiKey(req, bodyImgbbApiKey),
      forceRefresh: Boolean(forceRefresh),
    });

    res.json(result);
  } catch (err: unknown) {
    res.status(200).json({
      error: sanitizeServerErrorMessage(err instanceof Error ? err.message : ''),
      allMatches: [],
    });
  }
});

/**
 * POST /api/search/image-origin — Deep image origin & reverse-image pipeline
 */
app.post('/api/search/image-origin', async (req: Request, res: Response) => {
  try {
    const {
      dataUrl,
      filename,
      width,
      height,
      clientSerpApiKey,
      clientSerperApiKey,
      clientSearxngUrl,
      searxngUrl,
      searchProvider,
      safeSearchOff: bodySafeSearchOff,
      enableYandex: bodyEnableYandex,
      imgbbApiKey: bodyImgbbApiKey,
      enableGemini = true,
      enableLens = true,
      forceRefresh = false,
    } = req.body || {};

    if (!dataUrl || typeof dataUrl !== 'string') {
      res.status(400).json({ error: 'Missing image dataUrl for image origin scan.' });
      return;
    }

    const aiClient = hasConfiguredGeminiKey() ? getGeminiClient() : null;
    const outcome = await executeDeepImageOriginPipeline({
      dataUrl,
      filename:
        typeof filename === 'string' && filename.trim()
          ? filename.trim()
          : 'profile_photo.jpg',
      width: typeof width === 'number' ? width : undefined,
      height: typeof height === 'number' ? height : undefined,
      safeSearchOff: resolveSafeSearchOff(req, bodySafeSearchOff),
      serpApiKey: resolveActiveSerpApiKey(req, clientSerpApiKey),
      serperApiKey: resolveActiveSerperApiKey(req, clientSerperApiKey),
      providerMode: resolveSearchProviderMode(req, searchProvider as SearchProviderMode | undefined),
      searxngUrl: resolveActiveSearxngUrl(req, clientSearxngUrl || searxngUrl),
      enableYandex: resolveEnableYandex(req, bodyEnableYandex),
      imgbbApiKey: resolveActiveImgbbApiKey(req, bodyImgbbApiKey),
      publicBaseUrl: resolvePublicBaseUrl(req),
      enableGemini: enableGemini !== false,
      enableLens: enableLens !== false,
      forceRefresh: Boolean(forceRefresh),
      aiClient,
    });

    if (outcome.rateLimited && outcome.matches.length === 0) {
      res.status(200).json({
        code: 'GEMINI_QUOTA_EXCEEDED',
        error: PERSONTRACE_RATE_LIMIT_MESSAGE,
        ...outcome,
      });
      return;
    }

    res.json(outcome);
  } catch (err: unknown) {
    const rawMsg = err instanceof Error ? err.message : '';
    const isQuota = /429|RESOURCE_EXHAUSTED|quota/i.test(rawMsg);
    if (isQuota) {
      res.status(200).json({
        code: 'GEMINI_QUOTA_EXCEEDED',
        error: PERSONTRACE_RATE_LIMIT_MESSAGE,
      });
      return;
    }
    res.status(200).json({
      error: sanitizeServerErrorMessage(rawMsg),
    });
  }
});

/**
 * POST /api/search/describe — Multi-engine public search + optional Gemini grounding
 */
app.post('/api/search/describe', async (req: Request, res: Response) => {
  try {
    const body = (req.body || {}) as Record<string, unknown>;
    const description = typeof body.description === 'string' ? body.description.trim() : '';
    if (!description) {
      res.status(400).json({ error: 'Missing description query.' });
      return;
    }

    const aiClient = hasConfiguredGeminiKey() ? getGeminiClient() : null;
    const outcome = await executeMultiEngineDescriptionSerpSearch({
      description,
      subjectCategory:
        typeof body.subjectCategory === 'string' ? body.subjectCategory : 'any',
      eraOrYearHint:
        typeof body.eraOrYearHint === 'string' ? body.eraOrYearHint : undefined,
      quoteOrDialogueHint:
        typeof body.quoteOrDialogueHint === 'string' ? body.quoteOrDialogueHint : undefined,
      visualDetailsHint:
        typeof body.visualDetailsHint === 'string' ? body.visualDetailsHint : undefined,
      safeSearchOff: resolveSafeSearchOff(req, body.safeSearchOff as boolean | undefined),
      serpApiKey: resolveActiveSerpApiKey(req, body.clientSerpApiKey as string | undefined),
      serperApiKey: resolveActiveSerperApiKey(
        req,
        body.clientSerperApiKey as string | undefined
      ),
      searxngUrl: resolveActiveSearxngUrl(
        req,
        (body.clientSearxngUrl as string | undefined) || (body.searxngUrl as string | undefined)
      ),
      providerMode: resolveSearchProviderMode(
        req,
        body.searchProvider as SearchProviderMode | undefined
      ),
      aiClient,
    });

    res.json(outcome);
  } catch (err: unknown) {
    const description =
      typeof req.body?.description === 'string' ? req.body.description : 'Public Footprint';
    const fallback = buildDeterministicDescriptionSearchResult({ description });
    res.status(200).json({
      ...fallback,
      results: [],
      error: sanitizeServerErrorMessage(err instanceof Error ? err.message : ''),
    });
  }
});

/**
 * POST /api/search/person-trace — Unified OSINT & public-footprint trace endpoint.
 * Combines:
 * - Multi-engine web search (SearXNG / SerpApi / Serper / DuckDuckGo / Reddit)
 * - Optional profile photo 64-bit dHash check + persistent two-tier cache lookup + image origin pipeline
 * - Optional gemini-2.5-flash with Google Search grounding synthesis
 */
app.post('/api/search/person-trace', async (req: Request, res: Response) => {
  const startedAtMs = Date.now();
  try {
    const body = (req.body || {}) as {
      seed?: Partial<PersonSeedInput>;
      mode?: HybridSearchMode;
      localCacheHit?: boolean;
      localHammingDistance?: number | null;
      forceRefresh?: boolean;
      safeSearchOff?: boolean;
      clientSerpApiKey?: string;
      clientSerperApiKey?: string;
      clientSearxngUrl?: string;
      searchProvider?: SearchProviderMode;
    };

    const seed: PersonSeedInput = {
      fullName: String(body.seed?.fullName || '').trim(),
      alias: String(body.seed?.alias || '').trim(),
      email: String(body.seed?.email || '').trim(),
      domain: String(body.seed?.domain || '').trim(),
      profilePhotoDataUrl:
        typeof body.seed?.profilePhotoDataUrl === 'string' &&
        body.seed.profilePhotoDataUrl.startsWith('data:image/')
          ? body.seed.profilePhotoDataUrl
          : null,
      profilePhotoFilename:
        typeof body.seed?.profilePhotoFilename === 'string'
          ? body.seed.profilePhotoFilename
          : undefined,
      profilePhotoWidth:
        typeof body.seed?.profilePhotoWidth === 'number'
          ? body.seed.profilePhotoWidth
          : undefined,
      profilePhotoHeight:
        typeof body.seed?.profilePhotoHeight === 'number'
          ? body.seed.profilePhotoHeight
          : undefined,
      profilePhotoSizeBytes:
        typeof body.seed?.profilePhotoSizeBytes === 'number'
          ? body.seed.profilePhotoSizeBytes
          : undefined,
      profilePhotoDHash:
        typeof body.seed?.profilePhotoDHash === 'string' &&
        /^[0-9a-f]{16}$/i.test(body.seed.profilePhotoDHash.trim())
          ? body.seed.profilePhotoDHash.trim().toLowerCase()
          : undefined,
    };

    const hasPhoto = Boolean(seed.profilePhotoDataUrl);
    if (!seed.fullName && !seed.alias && !seed.email && !seed.domain && !hasPhoto) {
      res.status(400).json({
        error: 'Provide at least one seed identifier (Full Name, Alias, Email, Domain, or Profile Photo).',
      });
      return;
    }

    const mode: HybridSearchMode =
      body.mode === 'fast' || body.mode === 'deep' ? body.mode : 'auto';
    const queriesExecuted = buildSeedQueries(seed);
    const primaryQuery =
      queriesExecuted[0] ||
      [seed.fullName, seed.alias, seed.email, seed.domain].filter(Boolean).join(' ') ||
      'public profile lookup';

    const activeSerpKey = resolveActiveSerpApiKey(req, body.clientSerpApiKey);
    const activeSerperKey = resolveActiveSerperApiKey(req, body.clientSerperApiKey);
    const activeSearxngUrl = resolveActiveSearxngUrl(req, body.clientSearxngUrl);
    const providerMode = resolveSearchProviderMode(req, body.searchProvider);
    const safeSearchOff = resolveSafeSearchOff(req, body.safeSearchOff);
    const forceRefresh = Boolean(body.forceRefresh);
    const aiClient = hasConfiguredGeminiKey() ? getGeminiClient() : null;

    // 1. Server-side dHash & two-tier cache check when a profile photo is supplied
    const dHashHex = hasPhoto
      ? seed.profilePhotoDHash || computeDeterministicDHash64(seed.profilePhotoDataUrl!)
      : null;

    const cacheStatusBefore = globalCacheManager.getStatus();
    let serverCacheHit = false;
    let serverHammingDistance: number | null = null;
    if (dHashHex && !forceRefresh) {
      const lookup = globalCacheManager.lookup({
        engine: 'serpapi_lens',
        dHash: dHashHex,
      });
      if (lookup.hit) {
        serverCacheHit = true;
        serverHammingDistance = lookup.metadata.hammingDistance ?? 0;
      }
    }

    const hits: PersonTraceSearchHit[] = [];
    const seenUrls = new Set<string>();
    const enginesUsed = new Set<string>();
    const groundedLinks: GroundedSourceLink[] = [];
    let visualMatches: AggregatedLensMatch[] = [];

    const pushHit = (hit: Omit<PersonTraceSearchHit, 'id' | 'domain' | 'platform'> & { domain?: string; platform?: string }) => {
      if (!hit.url || !/^https?:\/\//i.test(hit.url)) return;
      const norm = normalizeMatchUrl(hit.url);
      if (seenUrls.has(norm)) return;
      seenUrls.add(norm);
      const domain = hit.domain || extractDomain(hit.url);
      hits.push({
        id: `hit_${hits.length + 1}`,
        title: hit.title || domain,
        url: hit.url,
        domain,
        platform: hit.platform || classifyPlatform(hit.url, hit.title),
        engine: hit.engine,
        snippet: hit.snippet || '',
        publishedDate: hit.publishedDate,
        thumbnail: hit.thumbnail,
        similarityScore: hit.similarityScore,
        isGrounded: hit.isGrounded,
      });
    };

    // 2. Run multi-engine web search + optional quick-search in parallel
    const textSearchTask =
      queriesExecuted.length > 0
        ? executeMultiEngineDescriptionSerpSearch({
            description: primaryQuery,
            subjectCategory: 'person_character',
            eraOrYearHint: seed.domain || undefined,
            visualDetailsHint: seed.alias ? `alias ${seed.alias}` : undefined,
            safeSearchOff,
            serpApiKey: activeSerpKey,
            serperApiKey: activeSerperKey,
            searxngUrl: activeSearxngUrl,
            providerMode,
            aiClient: mode === 'fast' ? null : aiClient,
          }).catch(() => null)
        : Promise.resolve(null);

    const quickSearchTask =
      queriesExecuted.length > 0
        ? runQuickSearch({
            query: primaryQuery,
            tab: 'all',
            pageno: 1,
            safeSearchOff,
            searxngUrl: activeSearxngUrl,
          }).catch(() => null)
        : Promise.resolve(null);

    const imageTask =
      hasPhoto && seed.profilePhotoDataUrl
        ? executeDeepImageOriginPipeline({
            dataUrl: seed.profilePhotoDataUrl,
            filename: seed.profilePhotoFilename || 'profile_photo.jpg',
            width: seed.profilePhotoWidth,
            height: seed.profilePhotoHeight,
            safeSearchOff,
            serpApiKey: activeSerpKey,
            serperApiKey: activeSerperKey,
            providerMode,
            searxngUrl: activeSearxngUrl,
            enableYandex: resolveEnableYandex(req),
            imgbbApiKey: resolveActiveImgbbApiKey(req),
            publicBaseUrl: resolvePublicBaseUrl(req),
            enableGemini: mode !== 'fast' && Boolean(aiClient),
            enableLens: true,
            forceRefresh,
            aiClient,
          }).catch(() => null)
        : Promise.resolve(null);

    const usernamePivotTask = seed.alias
      ? pivotUsername(seed.alias).catch(() => [])
      : Promise.resolve([]);
    const emailPivotTask = seed.email
      ? pivotEmail(seed.email).catch(() => undefined)
      : Promise.resolve(undefined);
    const domainPivotTarget =
      seed.domain || (seed.email ? isValidEmailAddress(seed.email)?.domain : undefined);
    const domainPivotTask =
      domainPivotTarget && normalizeDomain(domainPivotTarget)
        ? pivotDomain(domainPivotTarget).catch(() => undefined)
        : Promise.resolve(undefined);

    const [
      textOutcome,
      quickOutcome,
      imageOutcome,
      usernamePivotHits,
      emailPivotResult,
      domainPivotResult,
    ] = await Promise.all([
      textSearchTask,
      quickSearchTask,
      imageTask,
      usernamePivotTask,
      emailPivotTask,
      domainPivotTask,
    ]);

    if (quickOutcome && Array.isArray(quickOutcome.results)) {
      enginesUsed.add(activeSearxngUrl ? 'SearXNG' : 'Public Web');
      for (const r of quickOutcome.results.slice(0, 12)) {
        pushHit({
          title: r.title,
          url: r.url,
          engine: r.engines?.[0] || 'SearXNG',
          snippet: r.snippet || '',
          publishedDate: r.publishedDate,
          thumbnail: r.thumbnail || undefined,
        });
      }
    }

    if (textOutcome) {
      if (activeSerpKey) enginesUsed.add('SerpApi');
      if (activeSerperKey) enginesUsed.add('Serper');
      if (activeSearxngUrl) enginesUsed.add('SearXNG');
      if (textOutcome.serpapiStatus?.providerUsed) {
        enginesUsed.add(String(textOutcome.serpapiStatus.providerUsed));
      }
      for (const r of (textOutcome.results || []).slice(0, 16)) {
        pushHit({
          title: r.title,
          url: r.url,
          engine: r.provider || r.source || 'Multi-Engine SERP',
          snippet: r.snippet || '',
          publishedDate: r.publishedDate,
          thumbnail: r.thumbnail,
        });
      }
      for (const gl of textOutcome.report?.groundedLinks || []) {
        if (gl?.uri) {
          groundedLinks.push(gl);
          pushHit({
            title: gl.title || gl.domain,
            url: gl.uri,
            domain: gl.domain,
            engine: 'Gemini Grounding',
            snippet: 'Grounded web source returned during synthesis.',
            isGrounded: true,
          });
        }
      }
    }

    if (imageOutcome) {
      enginesUsed.add('Image dHash / Visual Lookup');
      visualMatches = Array.isArray(imageOutcome.matches) ? imageOutcome.matches : [];
      for (const m of visualMatches.slice(0, 12)) {
        pushHit({
          title: m.title,
          url: m.url,
          domain: m.domain,
          platform: m.platform,
          engine: m.sourceEngine || 'Visual Match',
          snippet: m.snippet || `Visual match (${m.similarityScore ?? 85}% similarity).`,
          publishedDate: m.publishedDate,
          thumbnail: m.thumbnail,
          similarityScore: m.similarityScore,
        });
      }
    }

    // 3. Dedicated gemini-2.5-flash Google Search grounding pass in auto/deep mode
    let likelyIdentity =
      seed.fullName || seed.alias || seed.email || seed.domain || 'Uploaded Profile Subject';
    let confidenceLevel: 'High' | 'Medium' | 'Exploratory' =
      hits.length >= 6 ? 'Medium' : 'Exploratory';
    let summary =
      hits.length > 0
        ? `Collected ${hits.length} public web and/or visual match records across ${Array.from(enginesUsed).join(', ') || 'configured providers'}.`
        : `No live matches returned for "${primaryQuery}". Ensure SEARXNG_URL, SERPAPI_KEY, SERPER_API_KEY, or GEMINI_API_KEY is configured, or try broadening your seed terms.`;
    const suggestedQueries = new Set<string>(
      queriesExecuted.length > 0 ? queriesExecuted : []
    );

    if (aiClient && mode !== 'fast' && queriesExecuted.length > 0) {
      const prompt = [
        'You are Person Trace, an open-source public-footprint research assistant.',
        'Summarize only publicly available professional, creative, or web-indexed information matching these seed identifiers.',
        'Do not speculate on private data (home addresses, SSNs, private phones). Be factual and concise (3-4 sentences).',
        seed.fullName ? `Full Name: ${seed.fullName}` : '',
        seed.alias ? `Alias / Username: ${seed.alias}` : '',
        seed.email ? `Email: ${seed.email}` : '',
        seed.domain ? `Domain: ${seed.domain}` : '',
        `Observed hits (${hits.length}): ${hits
          .slice(0, 6)
          .map((h) => `${h.title} (${h.domain})`)
          .join('; ')}`,
      ]
        .filter(Boolean)
        .join('\n');

      try {
        const resp = await aiClient.models.generateContent({
          model: 'gemini-2.5-flash',
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          config: {
            tools: [{ googleSearch: {} }],
          },
        });
        enginesUsed.add('gemini-2.5-flash (Google Search Grounding)');
        const txt = (resp.text || '').trim();
        if (txt) {
          summary = txt;
          confidenceLevel = hits.length >= 4 ? 'High' : 'Medium';
        }
        const candidates = (resp as { candidates?: Array<{ groundingMetadata?: { groundingChunks?: Array<{ web?: { uri?: string; title?: string } }> } }> }).candidates || [];
        for (const chunk of candidates[0]?.groundingMetadata?.groundingChunks || []) {
          const uri = chunk?.web?.uri;
          if (!uri || !/^https?:\/\//i.test(uri)) continue;
          const domain = extractDomain(uri);
          const title = chunk?.web?.title || domain;
          groundedLinks.push({ title, uri, domain });
          pushHit({
            title,
            url: uri,
            domain,
            engine: 'gemini-2.5-flash',
            snippet: 'Google Search grounding citation.',
            isGrounded: true,
          });
        }
      } catch {
        // Fallback silently if grounding quota or key is limited
        if (textOutcome?.report?.executiveSummary) {
          summary = textOutcome.report.executiveSummary;
        }
      }
    } else if (textOutcome?.report?.executiveSummary) {
      summary = textOutcome.report.executiveSummary;
      if (textOutcome.report.likelyTitle) {
        likelyIdentity = textOutcome.report.likelyTitle;
      }
    }

    if (seed.alias) suggestedQueries.add(`"${seed.alias}" github OR x OR reddit`);
    if (seed.domain) suggestedQueries.add(`site:${seed.domain.replace(/^https?:\/\//i, '')}`);
    if (seed.fullName && !seed.domain) suggestedQueries.add(`"${seed.fullName}" interview OR profile`);

    // 4. Merge confirmed identifier pivots into corroborating raw sources before disambiguation
    const pivotSources = pivotBundleToDisambiguationSources({
      usernames: usernamePivotHits,
      email: emailPivotResult,
      domain: domainPivotResult,
    });
    if (usernamePivotHits.length > 0 || emailPivotResult || domainPivotResult) {
      enginesUsed.add('Identifier Pivoters (OSINT)');
    }
    const existingRawUrls = new Set(
      hits.map((h) => normalizeMatchUrl(h.url))
    );
    const rawSourcesForDisambiguation: DisambiguatedSource[] = [
      ...pivotSources,
      ...hits
        .filter((h) => !pivotSources.some((ps) => normalizeMatchUrl(ps.url) === normalizeMatchUrl(h.url)))
        .map((h) => ({
          title: h.title,
          url: h.url,
          snippet: h.snippet || '',
          domain: h.domain,
        })),
    ];
    for (const ps of pivotSources) {
      if (!existingRawUrls.has(normalizeMatchUrl(ps.url))) {
        pushHit({
          title: ps.title,
          url: ps.url,
          domain: ps.domain,
          engine: 'Identifier Pivoter',
          snippet: ps.snippet,
        });
      }
    }

    const pivotAvatarUrls = usernamePivotHits
      .filter((u) => u.status === 'found' && u.avatarUrl && /^https?:\/\//i.test(u.avatarUrl))
      .map((u) => u.avatarUrl!);
    const avatarClusters: AvatarClusterInput[] =
      hasPhoto || visualMatches.length > 0 || pivotAvatarUrls.length > 0
        ? [
            {
              dHashHex,
              matchedUrls: visualMatches.map((m) => m.url).filter(Boolean),
              avatarUrls: Array.from(
                new Set([
                  ...visualMatches
                    .map((m) => m.thumbnail)
                    .filter((u): u is string => Boolean(u && /^https?:\/\//i.test(u))),
                  ...pivotAvatarUrls,
                ])
              ),
              similarityScore:
                visualMatches.length > 0
                  ? Math.max(...visualMatches.map((m) => m.similarityScore ?? 0))
                  : undefined,
            },
          ]
        : [];
    const disambiguation = await disambiguateResults(
      seed,
      rawSourcesForDisambiguation,
      avatarClusters,
      { aiClient }
    );
    if (aiClient && disambiguation.candidates.length > 0) {
      enginesUsed.add('Entity Disambiguation (gemini-2.5-flash)');
    }

    const timelineEvents = extractTimelineEvents(
      {
        usernames: usernamePivotHits,
        email: emailPivotResult,
        domain: domainPivotResult,
      },
      disambiguation
    );
    const pivots: PivotBundle = {
      usernames: usernamePivotHits,
      email: emailPivotResult,
      domain: domainPivotResult,
      timelineEvents,
    };

    // 5. Persist lightweight text query summary in two-tier server cache
    if (primaryQuery) {
      globalCacheManager.set({
        engine: 'gemini_grounding',
        query: primaryQuery,
        data: {
          likelyIdentity,
          summary,
          hitCount: hits.length,
          candidateCount: disambiguation.candidates.length,
          pivotFoundCount: usernamePivotHits.filter((u) => u.status === 'found').length,
        },
        label: likelyIdentity.slice(0, 64),
      });
    }

    const bundle: PersonTraceResultBundle = {
      id: `pt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      createdAt: new Date().toISOString(),
      mode,
      seed: {
        ...seed,
        profilePhotoDHash: dHashHex || undefined,
      },
      queriesExecuted,
      summary,
      likelyIdentity,
      confidenceLevel,
      suggestedQueries: Array.from(suggestedQueries).slice(0, 5),
      hits,
      visualMatches,
      groundedLinks: groundedLinks.slice(0, 20),
      disambiguation,
      pivots,
      dHashStatus: {
        hasPhoto,
        dHashHex,
        localCacheHit: Boolean(body.localCacheHit),
        localHammingDistance:
          typeof body.localHammingDistance === 'number' ? body.localHammingDistance : null,
        serverCacheHit,
        serverHammingDistance,
        serverCacheEntriesTotal: cacheStatusBefore.totalEntries,
      },
      enginesUsed: Array.from(enginesUsed),
      elapsedMs: Date.now() - startedAtMs,
    };

    res.json(bundle);
  } catch (err: unknown) {
    res.status(500).json({
      error: sanitizeServerErrorMessage(err instanceof Error ? err.message : ''),
    });
  }
});

// Standalone Identifier Pivot endpoints for targeted follow-up investigations
app.post('/api/pivot/username', async (req: Request, res: Response) => {
  try {
    const rawHandle = typeof req.body?.handle === 'string' ? req.body.handle : '';
    const sanitized = sanitizeHandle(rawHandle);
    if (!sanitized) {
      res.status(400).json({
        error: 'Provide a valid username handle (1-39 letters, numbers, dots, underscores, or hyphens).',
      });
      return;
    }
    const hits = await pivotUsername(sanitized);
    res.json({ handle: sanitized, hits });
  } catch (err: unknown) {
    res.status(500).json({
      error: sanitizeServerErrorMessage(err instanceof Error ? err.message : ''),
    });
  }
});

app.post('/api/pivot/email', async (req: Request, res: Response) => {
  try {
    const rawEmail = typeof req.body?.email === 'string' ? req.body.email : '';
    if (!isValidEmailAddress(rawEmail)) {
      res.status(400).json({ error: 'Provide a valid email address.' });
      return;
    }
    const result = await pivotEmail(rawEmail);
    res.json(result);
  } catch (err: unknown) {
    res.status(500).json({
      error: sanitizeServerErrorMessage(err instanceof Error ? err.message : ''),
    });
  }
});

app.post('/api/pivot/domain', async (req: Request, res: Response) => {
  try {
    const rawDomain = typeof req.body?.domain === 'string' ? req.body.domain : '';
    const normalized = normalizeDomain(rawDomain);
    if (!normalized) {
      res.status(400).json({ error: 'Provide a valid public domain name.' });
      return;
    }
    const result = await pivotDomain(normalized);
    res.json(result);
  } catch (err: unknown) {
    res.status(500).json({
      error: sanitizeServerErrorMessage(err instanceof Error ? err.message : ''),
    });
  }
});

function resolveProductionDistDir(): string {
  const candidates = [
    process.env.PERSONTRACE_DIST_DIR,
    path.resolve(__dirname, '../dist'),
    path.resolve(__dirname, 'dist'),
  ].filter((p): p is string => Boolean(p && p.trim()));

  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'index.html'))) {
      return candidate;
    }
  }
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return path.resolve(__dirname, 'dist');
}

async function startServer() {
  if (process.env.NODE_ENV === 'production') {
    const distPath = resolveProductionDistDir();
    app.use(express.static(distPath));
    app.get('*', (req: Request, res: Response, next) => {
      if (req.path.startsWith('/api')) {
        next();
        return;
      }
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        watch: null,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const host = process.env.HOST || '0.0.0.0';
  app.listen(PORT, host, () => {
    console.log(
      `Person Trace server running on http://${host === '0.0.0.0' ? 'localhost' : host}:${PORT}`
    );
  });
}

startServer();
