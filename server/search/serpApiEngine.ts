import { Express, Request, RequestHandler, Response } from 'express';
import { randomBytes } from 'crypto';
import {
  AggregatedLensMatch,
  ConditionedFramePayload,
  FrameMatchPayload,
  GroundedSourceLink,
  MatchClassification,
  RawVisualMatch,
} from '../../src/types/persontrace';
import {
  classifyMatchVariant,
  classifyPlatform,
  extractDomain,
} from '../../src/utils/searchHelpers';
import {
  executeSerperLensForSingleFrame,
  extractBestSerperImageCandidates,
  isLowResSerpThumbnail,
  isProviderQuotaOrFailoverError,
  proxyAndUpgradeRemoteImage,
  redactSecretQueryParams,
  resolveActiveSerperApiKey,
  resolveHighResPreviewImageFromSourcePage,
  resolveSearchProviderMode,
  SearchProviderMode,
  SearchProviderUsed,
  upgradeResultImageToHighRes,
} from './serperProvider';
import { filterVisualMatchesForSafeMode } from './qaEngine';
import {
  CacheCropRegion,
  CacheHitMetadata,
  normalizeHexDHash64,
} from '../../src/types/cache';
import { computeServerBufferDHash64 } from './thumbnailVerifier';
import { globalCacheManager } from '../services/cacheManager';

export interface SerpApiStatusTelemetry {
  configured: boolean;
  serperConfigured?: boolean;
  called: boolean;
  callsMade: number;
  providerMode?: SearchProviderMode;
  providerUsed?: SearchProviderUsed;
  lensMatchesCount: number;
  yandexMatchesCount: number;
  safeSearchOff?: boolean;
  enableYandex?: boolean;
  publicBaseUrlDetected?: boolean;
  yandexHostProvider?: 'imgbb' | 'litterbox' | 'skipped';
  yandexError?: string;
  error?: string;
  cacheMeta?: CacheHitMetadata;
}

export interface ExtendedRawVisualMatch extends RawVisualMatch {
  sourceEngine?: 'google_lens' | 'yandex_images';
  matchSubtype?:
    | 'exact_match'
    | 'visual_match'
    | 'yandex_image'
    | 'yandex_similar'
    | 'yandex_site';
  isExactMatch?: boolean;
  isRawVisualMatch?: boolean;
}

export interface RankedRawVisualMatch extends AggregatedLensMatch {
  isRawVisualMatch: true;
  sourceEngine: 'google_lens' | 'yandex_images';
  enginesMatched: Array<'google_lens' | 'yandex_images'>;
  matchSubtype:
    | 'exact_match'
    | 'visual_match'
    | 'yandex_image'
    | 'yandex_similar'
    | 'yandex_site';
  isExactMatch: boolean;
  exactMatchCount: number;
  visualMatchCount: number;
  weightedRankScore: number;
}

interface TempUploadedImageEntry {
  id: string;
  buffer: Buffer;
  mimeType: string;
  createdAt: number;
}

const TEMP_IMAGE_TTL_MS = 15 * 60 * 1000;
const MAX_TEMP_IMAGES = 250;
const tempImageStore = new Map<string, TempUploadedImageEntry>();

export interface RuntimeSerpApiPreferences {
  clientSerpApiKey: string;
  clientSerperApiKey: string;
  searchProvider: SearchProviderMode;
  safeSearchOff: boolean;
  enableYandex: boolean;
  imgbbApiKey: string;
}

const runtimeSerpPreferences: RuntimeSerpApiPreferences = {
  clientSerpApiKey: '',
  clientSerperApiKey: '',
  searchProvider: 'auto',
  safeSearchOff: false,
  enableYandex: false, // Default false unless explicitly enabled to prevent 2x SerpApi credit burn
  imgbbApiKey: '',
};

export function getRuntimeSerpPreferences(): RuntimeSerpApiPreferences {
  return { ...runtimeSerpPreferences };
}

export function updateRuntimeSerpPreferences(
  partial: Partial<RuntimeSerpApiPreferences>
): RuntimeSerpApiPreferences {
  if (typeof partial.clientSerpApiKey === 'string') {
    runtimeSerpPreferences.clientSerpApiKey = partial.clientSerpApiKey.trim();
  }
  if (typeof partial.clientSerperApiKey === 'string') {
    runtimeSerpPreferences.clientSerperApiKey = partial.clientSerperApiKey.trim();
  }
  if (
    partial.searchProvider === 'auto' ||
    partial.searchProvider === 'serper' ||
    partial.searchProvider === 'serpapi'
  ) {
    runtimeSerpPreferences.searchProvider = partial.searchProvider;
  }
  if (typeof partial.safeSearchOff === 'boolean') {
    runtimeSerpPreferences.safeSearchOff = partial.safeSearchOff;
  }
  if (typeof partial.enableYandex === 'boolean') {
    runtimeSerpPreferences.enableYandex = partial.enableYandex;
  }
  if (typeof partial.imgbbApiKey === 'string') {
    runtimeSerpPreferences.imgbbApiKey = partial.imgbbApiKey.trim();
  }
  return { ...runtimeSerpPreferences };
}

/**
 * Canonicalizes matched URLs before deduplicating and counting multi-frame hits:
 * - Strips UTM & tracking query params (si, utm_*, fbclid, gclid, igshid, t, time_continue, feature, pp, ab_channel, ref, ref_src, s)
 * - Unifies youtu.be/ID, m.youtube.com/watch?v=ID, youtube.com/shorts/ID, youtube.com/embed/ID, youtube.com/live/ID into
 *   https://www.youtube.com/watch?v=ID (preserving Video ID case!)
 * - Normalizes x.com / twitter.com and mobile subdomains (m., www.)
 */
export function canonicalizeVisualMatchUrl(rawUrl: string): {
  canonicalUrl: string;
  normalizedKey: string;
} {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) {
    return { canonicalUrl: '', normalizedKey: '' };
  }

  try {
    const parsed = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
    parsed.hash = '';

    const rawHost = parsed.hostname
      .toLowerCase()
      .replace(/^(www|m|mobile)\./, '');

    // Check YouTube variants first: youtube.com, youtu.be, youtube-nocookie.com
    const isYouTubeHost =
      rawHost === 'youtube.com' ||
      rawHost === 'youtu.be' ||
      rawHost === 'youtube-nocookie.com' ||
      rawHost.endsWith('.youtube.com');

    if (isYouTubeHost) {
      let videoId: string | null = null;
      if (rawHost === 'youtu.be') {
        const seg = parsed.pathname.replace(/^\/+/, '').split('/')[0];
        if (seg) videoId = seg;
      } else {
        const vParam = parsed.searchParams.get('v');
        if (vParam) {
          videoId = vParam;
        } else {
          const parts = parsed.pathname.split('/').filter(Boolean);
          const prefixIdx = parts.findIndex((p) =>
            ['shorts', 'embed', 'live', 'v'].includes(p.toLowerCase())
          );
          if (prefixIdx !== -1 && parts[prefixIdx + 1]) {
            videoId = parts[prefixIdx + 1];
          }
        }
      }

      if (videoId) {
        const cleanId = videoId.trim();
        const canonicalUrl = `https://www.youtube.com/watch?v=${cleanId}`;
        const normalizedKey = `youtube.com/watch?v=${cleanId}`;
        return { canonicalUrl, normalizedKey };
      }
    }

    // Strip tracking and timestamp query parameters
    const TRACKING_PARAMS = new Set([
      'si',
      'fbclid',
      'gclid',
      'igshid',
      'mc_cid',
      'mc_eid',
      't',
      'time_continue',
      'start',
      'feature',
      'pp',
      'ab_channel',
      'ref',
      'ref_src',
      'ref_url',
      's',
      'twclid',
      'yclid',
      '_hsenc',
      '_hsmi',
    ]);

    const keptParams: Array<[string, string]> = [];
    for (const [k, v] of parsed.searchParams.entries()) {
      const lowerK = k.toLowerCase();
      if (lowerK.startsWith('utm_') || TRACKING_PARAMS.has(lowerK)) {
        continue;
      }
      keptParams.push([k, v]);
    }

    keptParams.sort((a, b) => a[0].localeCompare(b[0]));

    const normalizedHost = rawHost === 'twitter.com' ? 'x.com' : rawHost;
    const cleanPath = parsed.pathname.replace(/\/+$/, '') || '/';
    const queryString =
      keptParams.length > 0
        ? `?${keptParams
            .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
            .join('&')}`
        : '';

    const canonicalUrl = `https://${normalizedHost}${cleanPath === '/' ? '' : cleanPath}${queryString}`;
    const normalizedKey = `${normalizedHost}${cleanPath === '/' ? '' : cleanPath}${queryString}`;
    return { canonicalUrl, normalizedKey };
  } catch {
    const fallback = trimmed.replace(/#.*$/, '').replace(/\/+$/, '');
    return { canonicalUrl: fallback, normalizedKey: fallback.toLowerCase() };
  }
}

export function parseBase64DataUrl(dataUrl: string): {
  mimeType: string;
  base64Data: string;
} {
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

function pruneTempImageStore(now = Date.now()): void {
  for (const [key, entry] of tempImageStore.entries()) {
    if (now - entry.createdAt > TEMP_IMAGE_TTL_MS) {
      tempImageStore.delete(key);
    }
  }
  while (tempImageStore.size > MAX_TEMP_IMAGES) {
    const oldestKey = tempImageStore.keys().next().value;
    if (!oldestKey) break;
    tempImageStore.delete(oldestKey);
  }
}

export function storeTempFrameImage(params: {
  frameId: string;
  dataUrl: string;
}): TempUploadedImageEntry | null {
  const { frameId, dataUrl } = params;
  if (!dataUrl || !dataUrl.includes('base64,')) {
    return null;
  }
  pruneTempImageStore();
  const { mimeType, base64Data } = parseBase64DataUrl(dataUrl);
  const buffer = Buffer.from(base64Data, 'base64');
  if (buffer.length === 0) return null;

  const cleanFrameId = (frameId || 'frame').replace(/[^a-zA-Z0-9_-]/g, '');
  const ext = mimeType.includes('png') ? 'png' : 'jpg';
  const id = `${cleanFrameId}_${randomBytes(18).toString('base64url')}.${ext}`;
  const entry: TempUploadedImageEntry = {
    id,
    buffer,
    mimeType: mimeType || 'image/jpeg',
    createdAt: Date.now(),
  };
  tempImageStore.set(id, entry);
  return entry;
}

export function getTempFrameImage(id: string): TempUploadedImageEntry | null {
  pruneTempImageStore();
  const direct = tempImageStore.get(id);
  if (direct) return direct;
  const stripped = id.replace(/\.(jpe?g|png|webp)$/i, '');
  for (const [k, v] of tempImageStore.entries()) {
    if (k === stripped || k.replace(/\.(jpe?g|png|webp)$/i, '') === stripped) {
      return v;
    }
  }
  return null;
}

export function isLocalOrPrivateHost(hostOrUrl: string): boolean {
  const clean = hostOrUrl
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .split('/')[0]
    .split(':')[0];
  if (!clean) return true;
  if (
    clean === 'localhost' ||
    clean === '127.0.0.1' ||
    clean === '0.0.0.0' ||
    clean === '::1' ||
    clean === '[::1]' ||
    clean.endsWith('.local') ||
    clean.startsWith('192.168.') ||
    clean.startsWith('10.')
  ) {
    return true;
  }
  return false;
}

/**
 * Determines if the server has a publicly reachable base URL.
 */
export function resolvePublicBaseUrl(
  req?: {
    headers?: Record<string, string | string[] | undefined>;
    protocol?: string;
  } | null,
  explicitBaseUrl?: string | null
): string | null {
  const candidates: string[] = [];
  if (explicitBaseUrl) candidates.push(explicitBaseUrl);
  if (process.env.PUBLIC_BASE_URL) candidates.push(process.env.PUBLIC_BASE_URL);
  if (process.env.APP_URL) candidates.push(process.env.APP_URL);
  if (process.env.EXTERNAL_URL) candidates.push(process.env.EXTERNAL_URL);

  for (const cand of candidates) {
    const trimmed = cand.trim().replace(/\/+$/, '');
    if (trimmed.startsWith('http') && !isLocalOrPrivateHost(trimmed)) {
      return trimmed;
    }
  }

  const headers = req?.headers || {};
  const firstHeader = (val: string | string[] | undefined): string =>
    Array.isArray(val) ? val[0] || '' : val || '';

  const forwardedHost = firstHeader(headers['x-forwarded-host'])
    .split(',')[0]
    .trim();
  const originHeader = firstHeader(headers['origin']).trim();
  const refererHeader = firstHeader(headers['referer']).trim();
  const hostHeader = firstHeader(headers['host']).split(',')[0].trim();

  if (forwardedHost && !isLocalOrPrivateHost(forwardedHost)) {
    const proto =
      firstHeader(headers['x-forwarded-proto']).split(',')[0].trim() || 'https';
    return `${proto}://${forwardedHost}`;
  }

  if (originHeader && originHeader.startsWith('http') && !isLocalOrPrivateHost(originHeader)) {
    try {
      const u = new URL(originHeader);
      return `${u.protocol}//${u.host}`;
    } catch {
      // ignore invalid origin
    }
  }

  if (refererHeader && refererHeader.startsWith('http') && !isLocalOrPrivateHost(refererHeader)) {
    try {
      const u = new URL(refererHeader);
      return `${u.protocol}//${u.host}`;
    } catch {
      // ignore invalid referer
    }
  }

  if (hostHeader && !isLocalOrPrivateHost(hostHeader)) {
    const proto =
      firstHeader(headers['x-forwarded-proto']).split(',')[0].trim() ||
      (hostHeader.includes('.run.app') ? 'https' : req?.protocol || 'https');
    return `${proto}://${hostHeader}`;
  }

  return null;
}

/**
 * Resolves the active SERPAPI_KEY from explicit parameter, request headers/body (per-request client key), or process.env.SERPAPI_KEY. Client keys are never persisted into shared runtime state.
 */
export function resolveActiveSerpApiKey(
  req?: {
    headers?: Record<string, string | string[] | undefined>;
    body?: Record<string, unknown>;
  } | null,
  explicitClientKey?: string | null
): string {
  const fromExplicit = (explicitClientKey || '').trim();
  if (fromExplicit && fromExplicit !== 'MY_SERPAPI_KEY') return fromExplicit;

  const headers = req?.headers || {};
  const headerVal = headers['x-serpapi-key'] || headers['serpapi-key'];
  const fromHeader = (Array.isArray(headerVal) ? headerVal[0] : headerVal || '').trim();
  if (fromHeader && fromHeader !== 'MY_SERPAPI_KEY') return fromHeader;

  const body = (req?.body || {}) as Record<string, unknown>;
  const fromBody = String(
    body.clientSerpApiKey || body.serpApiKey || body.api_key || ''
  ).trim();
  if (fromBody && fromBody !== 'MY_SERPAPI_KEY') return fromBody;

  const envKey = (process.env.SERPAPI_KEY || '').trim();
  if (envKey && envKey !== 'MY_SERPAPI_KEY') return envKey;

  return '';
}

/**
 * Resolves the active IMGBB_API_KEY from explicit parameter, request headers/body (per-request client key), or process.env.IMGBB_API_KEY.
 */
export function resolveActiveImgbbApiKey(
  req?: {
    headers?: Record<string, string | string[] | undefined>;
    body?: Record<string, unknown>;
  } | null,
  explicitImgbbKey?: string | null
): string {
  const fromExplicit = (explicitImgbbKey || '').trim();
  if (fromExplicit && fromExplicit !== 'MY_IMGBB_API_KEY') return fromExplicit;

  const headers = req?.headers || {};
  const headerVal = headers['x-imgbb-key'] || headers['imgbb-api-key'];
  const fromHeader = (Array.isArray(headerVal) ? headerVal[0] : headerVal || '').trim();
  if (fromHeader && fromHeader !== 'MY_IMGBB_API_KEY') return fromHeader;

  const body = (req?.body || {}) as Record<string, unknown>;
  const fromBody = String(body.imgbbApiKey || body.clientImgbbApiKey || '').trim();
  if (fromBody && fromBody !== 'MY_IMGBB_API_KEY') return fromBody;

  const envKey = (process.env.IMGBB_API_KEY || '').trim();
  if (envKey && envKey !== 'MY_IMGBB_API_KEY') return envKey;

  return '';
}

/**
 * Resolves whether Yandex Visual Search is enabled (defaults to false unless explicitly enabled).
 */
export function resolveEnableYandex(
  req?: {
    headers?: Record<string, string | string[] | undefined>;
    body?: Record<string, unknown>;
  } | null,
  explicitEnableYandex?: boolean | string | null
): boolean {
  if (explicitEnableYandex === true || explicitEnableYandex === 'true' || explicitEnableYandex === '1') {
    return true;
  }
  if (explicitEnableYandex === false || explicitEnableYandex === 'false' || explicitEnableYandex === '0') {
    return false;
  }

  const headers = req?.headers || {};
  const headerVal = headers['x-enable-yandex'] || headers['x-serpapi-yandex'];
  const fromHeader = (Array.isArray(headerVal) ? headerVal[0] : headerVal || '')
    .trim()
    .toLowerCase();
  if (fromHeader === 'true' || fromHeader === '1' || fromHeader === 'on') {
    return true;
  }
  if (fromHeader === 'false' || fromHeader === '0' || fromHeader === 'off') {
    return false;
  }

  const body = (req?.body || {}) as Record<string, unknown>;
  if (body.enableYandex === true || body.enableYandex === 'true') {
    return true;
  }
  if (body.enableYandex === false || body.enableYandex === 'false') {
    return false;
  }

  return false; // per-request only; never shared runtime state
}

/**
 * Resolves whether the optional "Unfiltered / SafeSearch Off" (safe=off) setting is enabled.
 */
export function resolveSafeSearchOff(
  req?: {
    headers?: Record<string, string | string[] | undefined>;
    body?: Record<string, unknown>;
  } | null,
  explicitSafeOff?: boolean | string | null
): boolean {
  if (
    explicitSafeOff === false ||
    explicitSafeOff === 'false' ||
    explicitSafeOff === 'active'
  ) {
    return false;
  }
  if (
    explicitSafeOff === true ||
    explicitSafeOff === 'off' ||
    explicitSafeOff === 'true'
  ) {
    return true;
  }

  const body = (req?.body || {}) as Record<string, unknown>;
  if (body.safeSearchOff === false || body.safe === 'active') {
    return false;
  }
  if (
    body.safeSearchOff === true ||
    body.unfiltered === true ||
    body.safe === 'off' ||
    body.safeSearch === 'off'
  ) {
    return true;
  }

  const headers = req?.headers || {};
  const headerVal = headers['x-serpapi-safe'] || headers['x-safesearch-off'];
  const fromHeader = (Array.isArray(headerVal) ? headerVal[0] : headerVal || '')
    .trim()
    .toLowerCase();
  if (fromHeader === 'active' || fromHeader === 'false' || fromHeader === '0') {
    return false;
  }
  if (fromHeader === 'off' || fromHeader === 'true' || fromHeader === '1') {
    return true;
  }

  return (process.env.SERPAPI_SAFE || '').trim().toLowerCase() === 'off';
}

/**
 * Uploads a frame image to a publicly reachable, auto-expiring image host for Yandex Visual Search,
 * and performs a quick HEAD / Content-Type check confirming the uploaded URL is publicly reachable (`image/*`)
 * before calling SerpApi so 0 SerpApi credits are burned on unreachable URLs.
 *
 * - If `imgbbApiKey` is provided, uploads to `https://api.imgbb.com/1/upload?expiration=600` (auto-deletes in 10 minutes).
 * - Otherwise, uploads to `https://litterbox.catbox.moe/resources/internals/api.php` (`reqtype=fileupload`, `time=1h`, `fileToUpload`).
 */
export async function uploadFrameToEphemeralPublicHostForYandex(params: {
  frameId: string;
  dataUrl: string;
  imgbbApiKey?: string;
  fetchImpl?: typeof fetch;
}): Promise<{
  publicImageUrl: string | null;
  provider: 'imgbb' | 'litterbox';
  verifiedImageContentType: boolean;
  yandexError?: string;
}> {
  const { frameId, dataUrl, imgbbApiKey = '', fetchImpl = fetch } = params;
  const cleanImgbbKey = imgbbApiKey.trim();
  const provider: 'imgbb' | 'litterbox' = cleanImgbbKey ? 'imgbb' : 'litterbox';

  if (!dataUrl || !dataUrl.includes('base64,')) {
    return {
      publicImageUrl: null,
      provider,
      verifiedImageContentType: false,
      yandexError: 'Frame dataUrl is missing valid base64 image data.',
    };
  }

  const { mimeType, base64Data } = parseBase64DataUrl(dataUrl);
  const binaryBuffer = Buffer.from(base64Data, 'base64');
  if (binaryBuffer.length === 0) {
    return {
      publicImageUrl: null,
      provider,
      verifiedImageContentType: false,
      yandexError: 'Decoded frame buffer is empty.',
    };
  }

  const ext = mimeType.includes('png') ? 'png' : 'jpg';
  const filename = `frame_${(frameId || '0').replace(/[^a-zA-Z0-9_-]/g, '')}.${ext}`;

  let uploadedUrl: string | null = null;

  try {
    if (cleanImgbbKey) {
      // 1. ImgBB auto-expiring upload (10 minutes = 600s)
      const imgbbEndpoint = `https://api.imgbb.com/1/upload?expiration=600&key=${encodeURIComponent(cleanImgbbKey)}`;
      const formData = new FormData();
      formData.append('image', base64Data);
      formData.append('name', filename);

      const uploadResp = await fetchImpl(imgbbEndpoint, {
        method: 'POST',
        body: formData,
      });

      const uploadJson = (await uploadResp.json().catch(() => ({}))) as {
        data?: { url?: string; display_url?: string };
        error?: { message?: string } | string;
      };

      if (!uploadResp.ok || (!uploadJson.data?.url && !uploadJson.data?.display_url)) {
        const errText =
          typeof uploadJson.error === 'string'
            ? uploadJson.error
            : uploadJson.error?.message || `HTTP ${uploadResp.status}`;
        return {
          publicImageUrl: null,
          provider: 'imgbb',
          verifiedImageContentType: false,
          yandexError: `ImgBB temporary image upload failed (${errText}) — Yandex skipped (0 credits used).`,
        };
      }

      uploadedUrl = String(uploadJson.data.url || uploadJson.data.display_url || '').trim();
    } else {
      // 2. Litterbox (Catbox ephemeral 1h host)
      const litterboxEndpoint = 'https://litterbox.catbox.moe/resources/internals/api.php';
      const formData = new FormData();
      formData.append('reqtype', 'fileupload');
      formData.append('time', '1h');
      const blob = new Blob([binaryBuffer], { type: mimeType || 'image/jpeg' });
      formData.append('fileToUpload', blob, filename);

      const uploadResp = await fetchImpl(litterboxEndpoint, {
        method: 'POST',
        body: formData,
      });

      const respText = (await uploadResp.text().catch(() => '')).trim();
      if (!uploadResp.ok || !respText.startsWith('http')) {
        return {
          publicImageUrl: null,
          provider: 'litterbox',
          verifiedImageContentType: false,
          yandexError: `Litterbox temporary image upload failed (${respText.slice(0, 80) || `HTTP ${uploadResp.status}`}) — Yandex skipped (0 credits used).`,
        };
      }

      uploadedUrl = respText;
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Temporary image host network error';
    return {
      publicImageUrl: null,
      provider,
      verifiedImageContentType: false,
      yandexError: `${provider === 'imgbb' ? 'ImgBB' : 'Litterbox'} upload error (${msg}) — Yandex skipped (0 credits used).`,
    };
  }

  if (!uploadedUrl || !uploadedUrl.startsWith('http')) {
    return {
      publicImageUrl: null,
      provider,
      verifiedImageContentType: false,
      yandexError: 'Temporary image host did not return a valid public URL — Yandex skipped (0 credits used).',
    };
  }

  // 3. Mandatory HEAD / Content-Type verification check confirming the uploaded URL is publicly reachable (image/*)
  try {
    const headResp = await fetchImpl(uploadedUrl, {
      method: 'HEAD',
    });

    const contentType = (headResp.headers?.get('content-type') || '').toLowerCase();
    const isImageContentType = contentType.startsWith('image/');

    if (!headResp.ok || !isImageContentType) {
      const reason = !headResp.ok
        ? `HTTP ${headResp.status}`
        : `Content-Type "${contentType || 'missing'}" is not image/*`;
      return {
        publicImageUrl: null,
        provider,
        verifiedImageContentType: false,
        yandexError: `Public image URL verification failed (${reason}) for ${uploadedUrl} — Yandex skipped (0 credits used).`,
      };
    }

    return {
      publicImageUrl: uploadedUrl,
      provider,
      verifiedImageContentType: true,
    };
  } catch (headErr: unknown) {
    const msg = headErr instanceof Error ? headErr.message : 'HEAD check failed';
    return {
      publicImageUrl: null,
      provider,
      verifiedImageContentType: false,
      yandexError: `Public image URL HEAD check failed (${msg}) — Yandex skipped (0 credits used).`,
    };
  }
}

/**
 * Parses SerpApi Google Lens (engine=google_lens&type=all) JSON response, extracting both
 * exact_matches and visual_matches.
 */
export function parseGoogleLensSerpApiResponse(
  lensJson: Record<string, any>,
  fallbackThumbnail: string
): ExtendedRawVisualMatch[] {
  if (!lensJson || typeof lensJson !== 'object') return [];
  const results: ExtendedRawVisualMatch[] = [];
  const seenKeys = new Set<string>();

  const addMatch = (
    item: Record<string, any>,
    subtype: 'exact_match' | 'visual_match'
  ) => {
    const rawLink = String(item?.link || item?.url || '').trim();
    if (!rawLink || !rawLink.startsWith('http')) return;
    const { canonicalUrl, normalizedKey } = canonicalizeVisualMatchUrl(rawLink);
    if (!normalizedKey) return;

    // Allow upgrading an existing visual_match to exact_match if seen in both arrays
    if (seenKeys.has(normalizedKey)) {
      if (subtype === 'exact_match') {
        const existing = results.find(
          (r) => canonicalizeVisualMatchUrl(r.link).normalizedKey === normalizedKey
        );
        if (existing) {
          existing.matchSubtype = 'exact_match';
          existing.isExactMatch = true;
        }
      }
      return;
    }
    seenKeys.add(normalizedKey);

    const title = String(
      item.title || item.source || item.name || extractDomain(canonicalUrl) || 'Google Lens Match'
    ).trim();
    const source = String(
      item.source || item.source_name || extractDomain(canonicalUrl) || 'Google Lens'
    ).trim();
    const { primaryImage, secondaryThumbnail } = extractBestSerperImageCandidates(
      item,
      { link: canonicalUrl }
    );
    const thumbnail = upgradeResultImageToHighRes({
      link: canonicalUrl,
      primaryImage,
      secondaryThumbnail,
      fallback: fallbackThumbnail,
      targetWidth: 2048,
      quality: 'high',
    });

    results.push({
      title,
      link: canonicalUrl,
      source,
      thumbnail: thumbnail || fallbackThumbnail,
      position:
        typeof item.position === 'number' ? item.position : results.length + 1,
      publishedDate: item.date || item.published_date || undefined,
      sourceEngine: 'google_lens',
      matchSubtype: subtype,
      isExactMatch: subtype === 'exact_match',
      isRawVisualMatch: true,
    });
  };

  if (Array.isArray(lensJson.exact_matches)) {
    for (const item of lensJson.exact_matches) {
      addMatch(item, 'exact_match');
    }
  }

  if (Array.isArray(lensJson.visual_matches)) {
    for (const item of lensJson.visual_matches) {
      addMatch(item, 'visual_match');
    }
  }

  if (Array.isArray(lensJson.image_results)) {
    for (const item of lensJson.image_results) {
      addMatch(item, 'visual_match');
    }
  }

  if (Array.isArray(lensJson.knowledge_graph)) {
    for (const kg of lensJson.knowledge_graph) {
      if (kg && kg.link && !String(kg.link).includes('wikipedia.org')) {
        addMatch(
          {
            title: `${kg.title || 'Verified Source'}${kg.subtitle ? ` — ${kg.subtitle}` : ''}`,
            link: kg.link,
            source: 'Google Lens Knowledge Graph',
            thumbnail: kg.thumbnail || fallbackThumbnail,
          },
          'exact_match'
        );
      }
    }
  }

  return results;
}

/**
 * Parses SerpApi Yandex Images (engine=yandex_images) JSON response, extracting all
 * reverse-image fields: `image_results`, `similar_images`, and `sites` (plus `sites_with_image`).
 */
export function parseYandexImagesSerpApiResponse(
  yandexJson: Record<string, any>,
  fallbackThumbnail: string
): ExtendedRawVisualMatch[] {
  if (!yandexJson || typeof yandexJson !== 'object') return [];
  const results: ExtendedRawVisualMatch[] = [];
  const seenKeys = new Set<string>();

  const addYandexMatch = (
    item: Record<string, any>,
    subtype: 'yandex_image' | 'yandex_similar' | 'yandex_site'
  ) => {
    const rawLink = String(
      item?.link ||
        item?.url ||
        item?.original_image?.link ||
        item?.domain_link ||
        item?.image ||
        ''
    ).trim();
    if (!rawLink || !rawLink.startsWith('http')) return;
    const { canonicalUrl, normalizedKey } = canonicalizeVisualMatchUrl(rawLink);
    if (!normalizedKey || seenKeys.has(normalizedKey)) return;
    seenKeys.add(normalizedKey);

    const title = String(
      item.title ||
        item.snippet ||
        item.description ||
        item.source ||
        item.domain ||
        extractDomain(canonicalUrl) ||
        'Yandex Visual Match'
    ).trim();
    const source = String(
      item.source || item.domain || extractDomain(canonicalUrl) || 'Yandex Images'
    ).trim();
    const { primaryImage, secondaryThumbnail } = extractBestSerperImageCandidates(
      item,
      { link: canonicalUrl }
    );
    const thumbnail = upgradeResultImageToHighRes({
      link: canonicalUrl,
      primaryImage,
      secondaryThumbnail: secondaryThumbnail || item.thumb || '',
      fallback: fallbackThumbnail,
      targetWidth: 2048,
      quality: 'high',
    });

    results.push({
      title,
      link: canonicalUrl,
      source,
      thumbnail: thumbnail || fallbackThumbnail,
      position:
        typeof item.position === 'number' ? item.position : results.length + 1,
      sourceEngine: 'yandex_images',
      matchSubtype: subtype,
      isExactMatch: false,
      isRawVisualMatch: true,
    });
  };

  if (Array.isArray(yandexJson.image_results)) {
    for (const item of yandexJson.image_results) {
      addYandexMatch(item, 'yandex_image');
    }
  }

  if (Array.isArray(yandexJson.sites)) {
    for (const item of yandexJson.sites) {
      addYandexMatch(item, 'yandex_site');
    }
  }

  if (Array.isArray(yandexJson.sites_with_image)) {
    for (const item of yandexJson.sites_with_image) {
      addYandexMatch(item, 'yandex_site');
    }
  }

  if (Array.isArray(yandexJson.similar_images)) {
    for (const item of yandexJson.similar_images) {
      addYandexMatch(item, 'yandex_similar');
    }
  }

  if (Array.isArray(yandexJson.visual_matches)) {
    for (const item of yandexJson.visual_matches) {
      addYandexMatch(item, 'yandex_image');
    }
  }

  return results;
}

/**
 * Aggregates and ranks Raw Visual Matches (Google Lens & Yandex Images):
 * - Canonicalizes URLs before deduplicating/counting frame hits (stripping si, utm_*, fbclid, t, feature
 *   and unifying youtu.be/ID, m.youtube.com/watch?v=ID, and youtube.com/shorts/ID).
 * - Weights Google Lens `exact_matches` 3x higher than `visual_matches` when ranking top results.
 */
export function aggregateAndRankRawVisualMatches(
  framePayloads: Array<{
    frameId: string;
    timestamp: number;
    formattedTime: string;
    matches: ExtendedRawVisualMatch[];
  }>,
  totalFramesSearched: number
): RankedRawVisualMatch[] {
  const effectiveTotalFrames = Math.max(
    1,
    totalFramesSearched || framePayloads.length || 1
  );

  const byUrl = new Map<
    string,
    {
      url: string;
      normalizedUrl: string;
      title: string;
      domain: string;
      platform: Exclude<AggregatedLensMatch['platform'], 'All'>;
      thumbnail: string;
      matchedTimestamps: Set<string>;
      matchedFrameIds: Set<string>;
      exactMatchedFrameIds: Set<string>;
      visualMatchedFrameIds: Set<string>;
      bestPosition: number;
      sourceEngine: 'google_lens' | 'yandex_images';
      enginesSet: Set<'google_lens' | 'yandex_images'>;
      matchSubtype:
        | 'exact_match'
        | 'visual_match'
        | 'yandex_image'
        | 'yandex_similar'
        | 'yandex_site';
      isExactMatch: boolean;
      publishedDate?: string;
    }
  >();

  for (const payload of framePayloads) {
    const tsLabel = payload.formattedTime || '00:00.0';
    const fId = payload.frameId || 'frame_1';
    for (let i = 0; i < payload.matches.length; i++) {
      const raw = payload.matches[i];
      if (!raw || !raw.link) continue;
      const { canonicalUrl, normalizedKey } = canonicalizeVisualMatchUrl(raw.link);
      if (!normalizedKey) continue;

      const engine: 'google_lens' | 'yandex_images' =
        raw.sourceEngine === 'yandex_images' ? 'yandex_images' : 'google_lens';
      const subtype =
        raw.matchSubtype ||
        (engine === 'yandex_images' ? 'yandex_image' : 'visual_match');
      const isLensExact = Boolean(
        engine === 'google_lens' && (raw.isExactMatch || subtype === 'exact_match')
      );
      const pos = typeof raw.position === 'number' ? raw.position : i + 1;

      const existing = byUrl.get(normalizedKey);
      if (!existing) {
        const exactSet = new Set<string>();
        const visualSet = new Set<string>();
        if (isLensExact) {
          exactSet.add(fId);
        } else {
          visualSet.add(fId);
        }
        byUrl.set(normalizedKey, {
          url: canonicalUrl,
          normalizedUrl: normalizedKey,
          title: raw.title || raw.source || extractDomain(canonicalUrl),
          domain: extractDomain(canonicalUrl),
          platform: classifyPlatform(canonicalUrl, raw.source),
          thumbnail: raw.thumbnail || '',
          matchedTimestamps: new Set([tsLabel]),
          matchedFrameIds: new Set([fId]),
          exactMatchedFrameIds: exactSet,
          visualMatchedFrameIds: visualSet,
          bestPosition: pos,
          sourceEngine: engine,
          enginesSet: new Set([engine]),
          matchSubtype: isLensExact ? 'exact_match' : subtype,
          isExactMatch: isLensExact,
          publishedDate: raw.publishedDate,
        });
      } else {
        existing.matchedTimestamps.add(tsLabel);
        existing.matchedFrameIds.add(fId);
        existing.enginesSet.add(engine);
        if (isLensExact) {
          existing.exactMatchedFrameIds.add(fId);
          existing.visualMatchedFrameIds.delete(fId);
        } else if (!existing.exactMatchedFrameIds.has(fId)) {
          existing.visualMatchedFrameIds.add(fId);
        }
        if (pos < existing.bestPosition) {
          existing.bestPosition = pos;
        }
        if (isLensExact && !existing.isExactMatch) {
          existing.isExactMatch = true;
          existing.matchSubtype = 'exact_match';
          existing.sourceEngine = 'google_lens';
        }
        if (!existing.thumbnail && raw.thumbnail) {
          existing.thumbnail = raw.thumbnail;
        }
        if (!existing.publishedDate && raw.publishedDate) {
          existing.publishedDate = raw.publishedDate;
        }
      }
    }
  }

  const aggregated: RankedRawVisualMatch[] = Array.from(byUrl.values()).map(
    (entry) => {
      const timestamps = Array.from(entry.matchedTimestamps);
      const frameIds = Array.from(entry.matchedFrameIds);
      const hits = Math.max(1, frameIds.length, timestamps.length);
      const exactMatchCount = entry.exactMatchedFrameIds.size;
      const visualMatchCount = Math.max(0, hits - exactMatchCount);

      // Weight Google Lens exact_matches 3x higher than visual_matches
      const weightedRankScore = exactMatchCount * 3 + visualMatchCount * 1;

      const classification: MatchClassification = entry.isExactMatch
        ? 'Complete Match'
        : classifyMatchVariant(hits, effectiveTotalFrames, entry.title, entry.url);
      const similarityScore = Math.min(
        99,
        Math.max(
          74,
          (entry.isExactMatch ? 95 : 84) +
            Math.round((hits / effectiveTotalFrames) * 10) -
            Math.min(8, Math.floor((entry.bestPosition - 1) / 2))
        )
      );

      return {
        url: entry.url,
        normalizedUrl: entry.normalizedUrl,
        title: entry.title,
        domain: entry.domain,
        platform: entry.platform,
        thumbnail: entry.thumbnail,
        hits,
        totalFrames: effectiveTotalFrames,
        matchedTimestamps: timestamps,
        matchedFrameIds: frameIds,
        bestPosition: entry.bestPosition,
        matchClassification: classification,
        similarityScore,
        verifiedVisualMatchPercent: similarityScore,
        publishedDate: entry.publishedDate,
        discoveryTier:
          entry.sourceEngine === 'yandex_images' ? 'yandex' : 'tier1_fast',
        isRawVisualMatch: true,
        sourceEngine: entry.sourceEngine,
        enginesMatched: Array.from(entry.enginesSet),
        matchSubtype: entry.matchSubtype,
        isExactMatch: entry.isExactMatch,
        exactMatchCount,
        visualMatchCount,
        weightedRankScore,
      };
    }
  );

  // Sort by weightedRankScore descending (where exact_matches are weighted 3x higher than visual_matches),
  // then exact match priority, then raw frame hit count descending, then best position ascending
  aggregated.sort((a, b) => {
    if (b.weightedRankScore !== a.weightedRankScore) {
      return b.weightedRankScore - a.weightedRankScore;
    }
    if (a.isExactMatch !== b.isExactMatch) return a.isExactMatch ? -1 : 1;
    if (b.hits !== a.hits) return b.hits - a.hits;
    return (a.bestPosition || 99) - (b.bestPosition || 99);
  });

  if (aggregated.length > 0) {
    aggregated[0].isMostFramesMatched = true;
  }

  return aggregated;
}

/**
 * Executes visual matching (Google Lens + optional Yandex Images) for a single frame with provider routing
 * (`auto` | `serper` | `serpapi`) and automatic quota/429 failover between Serper.dev and SerpApi:
 * - `auto` (default): Uses Serper.dev or SerpApi for Google Lens (auto-falling over to the other if one key is
 *   missing or hits a 429/quota error), and uses SerpApi whenever Yandex is enabled.
 * - `serper`: Forces Serper.dev for Google Lens.
 * - `serpapi`: Forces SerpApi only.
 */
export async function querySerpApiVisualEnginesForSingleFrame(params: {
  frame: Pick<ConditionedFramePayload, 'id' | 'timestamp' | 'formattedTime' | 'dataUrl'> & {
    dHash64?: string;
    cropRegion?: Partial<CacheCropRegion>;
  };
  apiKey?: string;
  serperApiKey?: string;
  providerMode?: SearchProviderMode;
  safeSearchOff?: boolean;
  publicBaseUrl?: string | null;
  enableYandex?: boolean;
  imgbbApiKey?: string;
  forceRefresh?: boolean;
  cropRegion?: Partial<CacheCropRegion>;
  fetchImpl?: typeof fetch;
}): Promise<{
  imageId?: string;
  tempImageUrl?: string | null;
  yandexPublicImageUrl?: string | null;
  yandexHostProvider?: 'imgbb' | 'litterbox' | 'skipped';
  yandexError?: string;
  lensMatches: ExtendedRawVisualMatch[];
  yandexMatches: ExtendedRawVisualMatch[];
  allMatches: ExtendedRawVisualMatch[];
  callsMade: number;
  providersUsed: Array<'serper' | 'serpapi'>;
  errors: string[];
  cacheMeta: CacheHitMetadata;
}> {
  const {
    frame,
    apiKey = '',
    serperApiKey = '',
    providerMode = 'auto',
    safeSearchOff = false,
    publicBaseUrl = null,
    enableYandex = false, // Default false so users don't burn 2x credits unless enabled
    imgbbApiKey = '',
    forceRefresh = false,
    cropRegion,
    fetchImpl = fetch,
  } = params;

  const cleanSerpKey = (apiKey || '').trim();
  const cleanSerperKey = (serperApiKey || '').trim();

  // Compute 64-bit hex dHash for perceptual Hamming distance cache lookup
  const frameDHash = (() => {
    if (frame.dHash64 && /^[0-9a-fA-F]{16}$/.test(frame.dHash64.trim())) {
      return normalizeHexDHash64(frame.dHash64);
    }
    try {
      const { base64Data } = parseBase64DataUrl(frame.dataUrl || '');
      const buf = Buffer.from(base64Data, 'base64');
      return computeServerBufferDHash64(buf);
    } catch {
      return '0000000000000000';
    }
  })();

  const activeCropRegion = cropRegion || frame.cropRegion;

  // Smart perceptual-hash cache lookup (matches exact key or dHash Hamming distance <= 3 bits on same crop region)
  // Only use the global singleton cache when standard fetch is used (not custom mock fetchImpl in isolated unit tests)
  const isCustomTestFetch = fetchImpl !== fetch;
  if (!forceRefresh && !isCustomTestFetch && frameDHash !== '0000000000000000') {
    const cacheHit = globalCacheManager.lookup<Record<string, any>>({
      engine: 'serpapi_lens',
      dHash: frameDHash,
      cropRegion: activeCropRegion,
      forceRefresh: false,
    });
    if (cacheHit.hit && cacheHit.entry && cacheHit.entry.data) {
      const cachedPayload = cacheHit.entry.data;
      const parsedFromRaw = parseGoogleLensSerpApiResponse(
        cachedPayload,
        frame.dataUrl
      );
      const cachedLensRaw: ExtendedRawVisualMatch[] =
        parsedFromRaw.length > 0
          ? parsedFromRaw
          : Array.isArray(cachedPayload.lensMatches)
            ? cachedPayload.lensMatches
            : [];
      const cachedYandexRaw: ExtendedRawVisualMatch[] = Array.isArray(
        cachedPayload.yandexMatches
      )
        ? cachedPayload.yandexMatches
        : [];
      const filteredCachedLens = filterVisualMatchesForSafeMode(
        cachedLensRaw,
        safeSearchOff
      ).map((m) => ({ ...m, cacheMeta: cacheHit.metadata }));
      const filteredCachedYandex = filterVisualMatchesForSafeMode(
        cachedYandexRaw,
        safeSearchOff
      ).map((m) => ({ ...m, cacheMeta: cacheHit.metadata }));
      const allCachedMatches = [...filteredCachedLens, ...filteredCachedYandex];

      if (allCachedMatches.length > 0) {
        return {
          imageId: `cached_${cacheHit.entry.dHash}`,
          lensMatches: filteredCachedLens,
          yandexMatches: filteredCachedYandex,
          allMatches: allCachedMatches,
          callsMade: 0,
          providersUsed: ['serpapi'],
          errors: [],
          cacheMeta: cacheHit.metadata,
        };
      }
    }
  }

  const freshCacheMeta: CacheHitMetadata = {
    cached: false,
    currentBuildVersion: globalCacheManager.getCurrentBuildVersion(),
    isLegacyBuild: false,
  };

  if (!cleanSerpKey && !cleanSerperKey) {
    return {
      lensMatches: [],
      yandexMatches: [],
      allMatches: [],
      callsMade: 0,
      providersUsed: [],
      errors: [],
      cacheMeta: freshCacheMeta,
    };
  }

  let callsMade = 0;
  const errors: string[] = [];
  const providersUsedSet = new Set<'serper' | 'serpapi'>();

  const tempEntry = storeTempFrameImage({
    frameId: frame.id,
    dataUrl: frame.dataUrl,
  });
  const tempImageUrl =
    publicBaseUrl && tempEntry
      ? `${publicBaseUrl.replace(/\/+$/, '')}/api/upload-temp-image/${encodeURIComponent(tempEntry.id)}`
      : null;

  // Shared memoized ephemeral public host upload (ImgBB 10m or Litterbox 1h + HEAD image/* check)
  // so if both Serper Lens and Yandex Images need a public image URL for this frame, we only upload once!
  let sharedHostUploadPromise: ReturnType<
    typeof uploadFrameToEphemeralPublicHostForYandex
  > | null = null;
  const getOrUploadEphemeralPublicImage = () => {
    if (!sharedHostUploadPromise) {
      sharedHostUploadPromise = uploadFrameToEphemeralPublicHostForYandex({
        frameId: frame.id,
        dataUrl: frame.dataUrl,
        imgbbApiKey,
        fetchImpl,
      });
    }
    return sharedHostUploadPromise;
  };

  let capturedRawLensJson: Record<string, any> | null = null;

  // Helper: Run Google Lens via SerpApi (POST https://serpapi.com/image -> GET engine=google_lens&type=all)
  const runSerpApiGoogleLens = async (): Promise<{
    imageId?: string;
    matches: ExtendedRawVisualMatch[];
    failedWithQuotaOrError: boolean;
    errorMsg?: string;
  }> => {
    if (!cleanSerpKey) {
      return {
        matches: [],
        failedWithQuotaOrError: true,
        errorMsg: 'SERPAPI_KEY is not configured.',
      };
    }
    try {
      const { mimeType, base64Data } = parseBase64DataUrl(frame.dataUrl);
      const binaryBuffer = Buffer.from(base64Data, 'base64');
      const formData = new FormData();
      const blob = new Blob([binaryBuffer], { type: mimeType || 'image/jpeg' });
      formData.append('image', blob, `frame_${frame.id || '0'}.jpg`);
      formData.append('api_key', cleanSerpKey);

      callsMade += 1;
      providersUsedSet.add('serpapi');
      const uploadResp = await fetchImpl('https://serpapi.com/image', {
        method: 'POST',
        body: formData,
      });
      const uploadJson = (await uploadResp.json().catch(() => ({}))) as {
        image_id?: string;
        error?: string;
      };

      const imageId = uploadJson.image_id;
      if (!uploadResp.ok || !imageId) {
        const uploadErr =
          uploadJson.error ||
          `SerpApi image upload returned HTTP ${uploadResp.status}`;
        if (!tempImageUrl) {
          return {
            matches: [],
            failedWithQuotaOrError: isProviderQuotaOrFailoverError(
              uploadResp.status,
              uploadErr
            ),
            errorMsg: `Google Lens upload: ${redactSecretQueryParams(uploadErr, cleanSerpKey)}`,
          };
        }
      }

      const searchUrl = new URL('https://serpapi.com/search.json');
      searchUrl.searchParams.set('engine', 'google_lens');
      searchUrl.searchParams.set('type', 'all');
      if (imageId) {
        searchUrl.searchParams.set('image_id', imageId);
      } else if (tempImageUrl) {
        searchUrl.searchParams.set('url', tempImageUrl);
      }
      searchUrl.searchParams.set('safe', safeSearchOff ? 'off' : 'active');
      if (forceRefresh) {
        searchUrl.searchParams.set('no_cache', 'true');
      }
      searchUrl.searchParams.set('api_key', cleanSerpKey);

      callsMade += 1;
      providersUsedSet.add('serpapi');
      const lensResp = await fetchImpl(searchUrl.toString(), {
        method: 'GET',
      });
      const lensJson = (await lensResp.json().catch(() => ({}))) as Record<
        string,
        any
      >;

      if (!lensResp.ok || lensJson.error) {
        const errText = String(lensJson.error || `HTTP ${lensResp.status}`);
        return {
          imageId,
          matches: [],
          failedWithQuotaOrError: isProviderQuotaOrFailoverError(
            lensResp.status,
            errText
          ),
          errorMsg: `Google Lens search: ${redactSecretQueryParams(errText, cleanSerpKey)}`,
        };
      }

      capturedRawLensJson = lensJson;
      const matches = parseGoogleLensSerpApiResponse(lensJson, frame.dataUrl);
      return { imageId, matches, failedWithQuotaOrError: false };
    } catch (err: unknown) {
      const msg =
        err instanceof Error ? err.message : 'Google Lens network request failed';
      return {
        matches: [],
        failedWithQuotaOrError: true,
        errorMsg: `Google Lens: ${redactSecretQueryParams(msg, cleanSerpKey)}`,
      };
    }
  };

  // Helper: Run Google Lens via Serper.dev (ephemeral upload + HEAD image/* check -> POST https://google.serper.dev/lens)
  const runSerperGoogleLens = async (): Promise<{
    matches: ExtendedRawVisualMatch[];
    failedWithQuotaOrError: boolean;
    errorMsg?: string;
    publicImageUrl?: string | null;
    hostProvider?: 'imgbb' | 'litterbox';
  }> => {
    if (!cleanSerperKey) {
      return {
        matches: [],
        failedWithQuotaOrError: true,
        errorMsg: 'SERPER_API_KEY is not configured.',
      };
    }

    const hostUpload = await getOrUploadEphemeralPublicImage();
    if (!hostUpload.publicImageUrl || !hostUpload.verifiedImageContentType) {
      return {
        matches: [],
        failedWithQuotaOrError: true,
        publicImageUrl: null,
        hostProvider: hostUpload.provider,
        errorMsg:
          hostUpload.yandexError?.replace(/Yandex/g, 'Serper Lens') ||
          'Public image URL verification failed — Serper Lens skipped (0 credits used).',
      };
    }

    const outcome = await executeSerperLensForSingleFrame({
      frame,
      apiKey: cleanSerperKey,
      imgbbApiKey,
      preVerifiedPublicImageUrl: hostUpload.publicImageUrl,
      safeSearchOff,
      fetchImpl,
    });

    if (outcome.callsMade > 0) {
      callsMade += outcome.callsMade;
      providersUsedSet.add('serper');
    }

    return {
      matches: outcome.matches,
      failedWithQuotaOrError: Boolean(
        outcome.error && (outcome.isQuotaOrFailoverError || outcome.matches.length === 0)
      ),
      errorMsg: outcome.error,
      publicImageUrl: outcome.publicImageUrl,
      hostProvider: outcome.hostProvider,
    };
  };

  // Task 1: Google Lens with provider routing & automatic quota failover
  const googleLensTask = (async (): Promise<{
    imageId?: string;
    matches: ExtendedRawVisualMatch[];
    serperHostProvider?: 'imgbb' | 'litterbox';
    serperPublicImageUrl?: string | null;
  }> => {
    if (providerMode === 'serper') {
      const serperRes = await runSerperGoogleLens();
      if (serperRes.errorMsg) errors.push(serperRes.errorMsg);
      return {
        matches: serperRes.matches,
        serperHostProvider: serperRes.hostProvider,
        serperPublicImageUrl: serperRes.publicImageUrl,
      };
    }

    if (providerMode === 'serpapi') {
      const serpRes = await runSerpApiGoogleLens();
      if (serpRes.errorMsg) errors.push(serpRes.errorMsg);
      return {
        imageId: serpRes.imageId,
        matches: serpRes.matches,
      };
    }

    // providerMode === 'auto':
    // Use Serper.dev or SerpApi for Google Lens, auto-falling over to the other if one key is missing or hits a 429/quota error.
    // When SerpApi key is available, SerpApi's direct multipart upload avoids third-party image host dependency,
    // and if SerpApi is missing or hits a 429/quota error, it automatically fails over to Serper.dev (and vice versa if Serper is tried first when only Serper is configured or preferred).
    // Wait: let's support both directions seamlessly! If cleanSerperKey is present and cleanSerpKey is missing, run Serper.
    // If cleanSerperKey is present and cleanSerpKey is present:
    // Let's check: in auto mode, trying SerpApi or Serper first and failing over on 429/quota/error guarantees resilience.
    // Even better: if cleanSerperKey is set, let's try Serper Lens first when SERPER_API_KEY is explicitly configured to save SerpApi's 250/mo quota, and if Serper Lens fails (e.g. upload host unreachable or 429 quota error) and cleanSerpKey is present, immediately fail over to SerpApi Google Lens!
    if (cleanSerperKey) {
      const serperRes = await runSerperGoogleLens();
      if (!serperRes.failedWithQuotaOrError && serperRes.matches.length > 0) {
        return {
          matches: serperRes.matches,
          serperHostProvider: serperRes.hostProvider,
          serperPublicImageUrl: serperRes.publicImageUrl,
        };
      }
      // Auto-failover to SerpApi if cleanSerpKey is available!
      if (cleanSerpKey) {
        const serpRes = await runSerpApiGoogleLens();
        if (serpRes.errorMsg && serperRes.errorMsg) {
          errors.push(`${serperRes.errorMsg} | Failover: ${serpRes.errorMsg}`);
        } else if (serpRes.errorMsg && serperRes.matches.length === 0) {
          errors.push(serpRes.errorMsg);
        }
        return {
          imageId: serpRes.imageId,
          matches:
            serpRes.matches.length > 0 ? serpRes.matches : serperRes.matches,
          serperHostProvider: serperRes.hostProvider,
          serperPublicImageUrl: serperRes.publicImageUrl,
        };
      }
      if (serperRes.errorMsg) errors.push(serperRes.errorMsg);
      return {
        matches: serperRes.matches,
        serperHostProvider: serperRes.hostProvider,
        serperPublicImageUrl: serperRes.publicImageUrl,
      };
    }

    // Otherwise cleanSerpKey is present and cleanSerperKey is not:
    const serpRes = await runSerpApiGoogleLens();
    if (serpRes.errorMsg) errors.push(serpRes.errorMsg);
    return {
      imageId: serpRes.imageId,
      matches: serpRes.matches,
    };
  })();

  // Task 2: Yandex Visual Search (engine=yandex_images) via SerpApi ONLY when enableYandex is true
  const yandexTask = (async (): Promise<{
    matches: ExtendedRawVisualMatch[];
    yandexPublicImageUrl: string | null;
    yandexHostProvider: 'imgbb' | 'litterbox' | 'skipped';
    yandexError?: string;
  }> => {
    if (!enableYandex || providerMode === 'serper') {
      return {
        matches: [],
        yandexPublicImageUrl: null,
        yandexHostProvider: 'skipped',
      };
    }

    if (!cleanSerpKey) {
      return {
        matches: [],
        yandexPublicImageUrl: null,
        yandexHostProvider: 'skipped',
        yandexError:
          'SERPAPI_KEY is required for Yandex Visual Search — Yandex skipped (0 credits used).',
      };
    }

    const hostUpload = await getOrUploadEphemeralPublicImage();

    if (!hostUpload.publicImageUrl || !hostUpload.verifiedImageContentType) {
      return {
        matches: [],
        yandexPublicImageUrl: null,
        yandexHostProvider: hostUpload.provider,
        yandexError:
          hostUpload.yandexError ||
          'Public image URL verification failed — Yandex skipped (0 credits used).',
      };
    }

    try {
      const yandexUrl = new URL('https://serpapi.com/search.json');
      yandexUrl.searchParams.set('engine', 'yandex_images');
      yandexUrl.searchParams.set('url', hostUpload.publicImageUrl);
      if (forceRefresh) {
        yandexUrl.searchParams.set('no_cache', 'true');
      }
      yandexUrl.searchParams.set('api_key', cleanSerpKey);

      callsMade += 1;
      providersUsedSet.add('serpapi');
      const yandexResp = await fetchImpl(yandexUrl.toString(), {
        method: 'GET',
      });
      const yandexJson = (await yandexResp.json().catch(() => ({}))) as Record<
        string,
        any
      >;

      if (!yandexResp.ok || yandexJson.error) {
        const yErr = `Yandex Images: ${redactSecretQueryParams(
          String(yandexJson.error || `HTTP ${yandexResp.status}`),
          cleanSerpKey
        )}`;
        return {
          matches: [],
          yandexPublicImageUrl: hostUpload.publicImageUrl,
          yandexHostProvider: hostUpload.provider,
          yandexError: yErr,
        };
      }

      return {
        matches: parseYandexImagesSerpApiResponse(yandexJson, frame.dataUrl),
        yandexPublicImageUrl: hostUpload.publicImageUrl,
        yandexHostProvider: hostUpload.provider,
      };
    } catch (err: unknown) {
      const msg =
        err instanceof Error ? err.message : 'Yandex Images request failed';
      return {
        matches: [],
        yandexPublicImageUrl: hostUpload.publicImageUrl,
        yandexHostProvider: hostUpload.provider,
        yandexError: `Yandex Images: ${redactSecretQueryParams(msg, cleanSerpKey)}`,
      };
    }
  })();

  const [lensOutcome, yandexOutcome] = await Promise.all([
    googleLensTask,
    yandexTask,
  ]);

  const filteredLensMatches = filterVisualMatchesForSafeMode(
    lensOutcome.matches,
    safeSearchOff
  );
  const filteredYandexMatches = filterVisualMatchesForSafeMode(
    yandexOutcome.matches,
    safeSearchOff
  );
  const allMatches: ExtendedRawVisualMatch[] = [
    ...filteredLensMatches,
    ...filteredYandexMatches,
  ];

  // Write to build-versioned cache if confidence guard passes (>= 2 visual_matches or knowledge_graph)
  if (!isCustomTestFetch && frameDHash !== '0000000000000000') {
    const rawKg =
      capturedRawLensJson &&
      typeof capturedRawLensJson === 'object' &&
      (capturedRawLensJson as Record<string, any>).knowledge_graph
        ? (capturedRawLensJson as Record<string, any>).knowledge_graph
        : undefined;
    globalCacheManager.set({
      engine: 'serpapi_lens',
      dHash: frameDHash,
      cropRegion: activeCropRegion,
      data: {
        visual_matches: filteredLensMatches,
        ...(rawKg ? { knowledge_graph: rawKg } : {}),
        lensMatches: filteredLensMatches,
        yandexMatches: filteredYandexMatches,
      },
      label: frame.formattedTime ? `Keyframe @ ${frame.formattedTime}` : frame.id,
      forceOverwrite: Boolean(forceRefresh),
    });
  }

  return {
    imageId: lensOutcome.imageId,
    tempImageUrl,
    yandexPublicImageUrl:
      yandexOutcome.yandexPublicImageUrl ||
      lensOutcome.serperPublicImageUrl ||
      null,
    yandexHostProvider:
      yandexOutcome.yandexHostProvider !== 'skipped'
        ? yandexOutcome.yandexHostProvider
        : lensOutcome.serperHostProvider || 'skipped',
    yandexError: yandexOutcome.yandexError,
    lensMatches: filteredLensMatches,
    yandexMatches: filteredYandexMatches,
    allMatches,
    callsMade,
    providersUsed: Array.from(providersUsedSet),
    errors,
    cacheMeta: freshCacheMeta,
  };
}

/**
 * Runs visual search across multiple keyframes in parallel (Tier 1 immediate visual matching)
 * using the configured search provider (`auto` | `serper` | `serpapi`) and builds the complete
 * `serpapiStatus` telemetry object + ranked raw visual matches.
 */
export async function executeImmediateTier1SerpApiSearch(params: {
  frames: Array<
    Pick<ConditionedFramePayload, 'id' | 'timestamp' | 'formattedTime' | 'dataUrl'> & {
      dHash64?: string;
    }
  >;
  apiKey?: string;
  serperApiKey?: string;
  providerMode?: SearchProviderMode;
  safeSearchOff?: boolean;
  publicBaseUrl?: string | null;
  enableYandex?: boolean;
  imgbbApiKey?: string;
  maxFrames?: number;
  forceRefresh?: boolean;
  fetchImpl?: typeof fetch;
}): Promise<{
  serpapiStatus: SerpApiStatusTelemetry;
  framePayloads: FrameMatchPayload[];
  rankedRawMatches: RankedRawVisualMatch[];
  cacheMeta: CacheHitMetadata;
}> {
  const {
    frames,
    apiKey = '',
    serperApiKey = '',
    providerMode = 'auto',
    safeSearchOff = false,
    publicBaseUrl = null,
    enableYandex = false,
    imgbbApiKey = '',
    maxFrames = 4,
    forceRefresh = false,
    fetchImpl = fetch,
  } = params;

  const cleanSerpKey = (apiKey || '').trim();
  const cleanSerperKey = (serperApiKey || '').trim();
  const hasAnyKey = Boolean(cleanSerpKey || cleanSerperKey);
  const defaultCacheMeta: CacheHitMetadata = {
    cached: false,
    currentBuildVersion: globalCacheManager.getCurrentBuildVersion(),
    isLegacyBuild: false,
  };

  if (!hasAnyKey) {
    return {
      serpapiStatus: {
        configured: false,
        serperConfigured: false,
        called: false,
        callsMade: 0,
        providerMode,
        lensMatchesCount: 0,
        yandexMatchesCount: 0,
        safeSearchOff,
        enableYandex,
        publicBaseUrlDetected: Boolean(publicBaseUrl),
        cacheMeta: defaultCacheMeta,
      },
      framePayloads: [],
      rankedRawMatches: [],
      cacheMeta: defaultCacheMeta,
    };
  }

  const targetFrames = frames.slice(0, Math.max(1, maxFrames));
  if (targetFrames.length === 0) {
    return {
      serpapiStatus: {
        configured: true,
        serperConfigured: Boolean(cleanSerperKey),
        called: false,
        callsMade: 0,
        providerMode,
        lensMatchesCount: 0,
        yandexMatchesCount: 0,
        safeSearchOff,
        enableYandex,
        publicBaseUrlDetected: Boolean(publicBaseUrl),
        cacheMeta: defaultCacheMeta,
      },
      framePayloads: [],
      rankedRawMatches: [],
      cacheMeta: defaultCacheMeta,
    };
  }

  const perFrameResults = await Promise.all(
    targetFrames.map(async (frame) => {
      const outcome = await querySerpApiVisualEnginesForSingleFrame({
        frame,
        apiKey: cleanSerpKey,
        serperApiKey: cleanSerperKey,
        providerMode,
        safeSearchOff,
        publicBaseUrl,
        enableYandex,
        imgbbApiKey,
        forceRefresh,
        fetchImpl,
      });
      return {
        frame,
        outcome,
      };
    })
  );

  let totalCallsMade = 0;
  let totalLensMatchesCount = 0;
  let totalYandexMatchesCount = 0;
  const allErrors: string[] = [];
  const allYandexErrors: string[] = [];
  const allProvidersUsed = new Set<'serper' | 'serpapi'>();
  let yandexHostProvider: 'imgbb' | 'litterbox' | 'skipped' = enableYandex
    ? imgbbApiKey.trim()
      ? 'imgbb'
      : 'litterbox'
    : 'skipped';

  const rawPayloadsForAggregation: Array<{
    frameId: string;
    timestamp: number;
    formattedTime: string;
    matches: ExtendedRawVisualMatch[];
  }> = [];

  for (const { frame, outcome } of perFrameResults) {
    totalCallsMade += outcome.callsMade;
    totalLensMatchesCount += outcome.lensMatches.length;
    totalYandexMatchesCount += outcome.yandexMatches.length;
    for (const p of outcome.providersUsed) {
      allProvidersUsed.add(p);
    }
    if (outcome.yandexHostProvider && outcome.yandexHostProvider !== 'skipped') {
      yandexHostProvider = outcome.yandexHostProvider;
    }
    if (outcome.errors.length > 0) {
      allErrors.push(...outcome.errors);
    }
    if (outcome.yandexError) {
      allYandexErrors.push(outcome.yandexError);
    }
    rawPayloadsForAggregation.push({
      frameId: frame.id,
      timestamp: frame.timestamp,
      formattedTime: frame.formattedTime,
      matches: outcome.allMatches,
    });
  }

  const rankedRawMatches = filterVisualMatchesForSafeMode(
    aggregateAndRankRawVisualMatches(rawPayloadsForAggregation, frames.length),
    safeSearchOff
  );

  // Enrich top visual matches whose SERP thumbnail is a low-res encrypted-tbn / data: thumbnail
  if (!params.fetchImpl && rankedRawMatches.length > 0) {
    await Promise.all(
      rankedRawMatches.slice(0, 8).map(async (match) => {
        if (isLowResSerpThumbnail(match.thumbnail)) {
          const hdImg = await resolveHighResPreviewImageFromSourcePage(
            match.url,
            match.thumbnail
          );
          if (hdImg) {
            match.thumbnail = hdImg;
          }
        }
      })
    );
  }

  const uniqueErrors = Array.from(new Set(allErrors));
  const uniqueYandexErrors = Array.from(new Set(allYandexErrors));

  let providerUsed: SearchProviderUsed =
    providerMode === 'serper'
      ? 'serper'
      : providerMode === 'serpapi'
        ? 'serpapi'
        : cleanSerperKey && !cleanSerpKey
          ? 'serper'
          : 'serpapi';

  if (allProvidersUsed.has('serper') && allProvidersUsed.has('serpapi')) {
    providerUsed = 'hybrid';
  } else if (allProvidersUsed.has('serper')) {
    providerUsed = 'serper';
  } else if (allProvidersUsed.has('serpapi')) {
    providerUsed = 'serpapi';
  }

  const activeCacheMeta =
    perFrameResults.find((r) => r.outcome.cacheMeta?.cached)?.outcome.cacheMeta ||
    perFrameResults[0]?.outcome.cacheMeta ||
    defaultCacheMeta;

  for (const match of rankedRawMatches) {
    match.cacheMeta = activeCacheMeta;
  }

  const serpapiStatus: SerpApiStatusTelemetry = {
    configured: hasAnyKey,
    serperConfigured: Boolean(cleanSerperKey),
    called: totalCallsMade > 0 || Boolean(activeCacheMeta.cached),
    callsMade: totalCallsMade,
    providerMode,
    providerUsed,
    lensMatchesCount: totalLensMatchesCount,
    yandexMatchesCount: totalYandexMatchesCount,
    safeSearchOff,
    enableYandex,
    yandexHostProvider,
    publicBaseUrlDetected: Boolean(publicBaseUrl),
    cacheMeta: activeCacheMeta,
    ...(uniqueYandexErrors.length > 0 ? { yandexError: uniqueYandexErrors[0] } : {}),
    ...(uniqueErrors.length > 0 ? { error: uniqueErrors[0] } : {}),
  };

  return {
    serpapiStatus,
    framePayloads: rawPayloadsForAggregation,
    rankedRawMatches,
    cacheMeta: activeCacheMeta,
  };
}

/**
 * Deprioritizes generic Wikipedia / Wikimedia biography or encyclopedia links so specific video,
 * scene, episode, clip, and channel URLs always appear first.
 */
export function deprioritizeWikipediaLinks(
  links: GroundedSourceLink[]
): GroundedSourceLink[] {
  if (!Array.isArray(links) || links.length === 0) return [];
  const isWiki = (uri: string, domain: string): boolean => {
    const lowerUri = (uri || '').toLowerCase();
    const lowerDom = (domain || '').toLowerCase();
    return (
      lowerDom.includes('wikipedia.org') ||
      lowerDom.includes('wikimedia.org') ||
      lowerDom.includes('wikidata.org') ||
      lowerUri.includes('wikipedia.org/wiki/')
    );
  };

  const primaryVideoAndWebLinks = links.filter((l) => !isWiki(l.uri, l.domain));
  const demotedWikiLinks = links.filter((l) => isWiki(l.uri, l.domain));
  return [...primaryVideoAndWebLinks, ...demotedWikiLinks];
}

/**
 * Builds the anti-Wikipedia, video-source-focused instructions to append to Gemini Detective prompts.
 */
export function buildAntiWikipediaVideoFocusPromptRules(): string {
  return `CRITICAL VIDEO SOURCE IDENTIFICATION RULES (DO NOT DEFAULT TO WIKIPEDIA BIOS):
- Strictly deprioritize generic Wikipedia articles, actor/creator biography pages, and general encyclopedia summaries.
- Explicitly focus on finding the SPECIFIC video, scene, episode number, clip title, channel/uploader handle, broadcast segment, or original video upload URL (e.g. YouTube, TikTok, Vimeo, Twitch, Reddit, X/Twitter, or official studio/network release).
- If you recognize a person, actor, or public figure in the frames, NEVER return their generic Wikipedia biography as the video source. Instead, identify the exact video, interview, episode, film scene, or upload in which this specific footage appears.
- If no exact video source, episode, or original upload URL can be verified from the visual/audio evidence, state clearly in likelyTitle ("No Exact Video Source Found — Unidentified Clip") and in executiveSummary that no exact video source was found rather than falling back to a generic Wikipedia biography.`;
}

/**
 * Registers GET/POST /api/upload-temp-image/:id and GET/POST /api/config/serpapi routes on the Express app.
 */
export function registerTempImageAndSerpConfigRoutes(app: Express, requireAdmin?: RequestHandler): void {
  /**
   * GET /api/image-proxy?url=...&sourceUrl=...&width=2048&quality=high
   * High-Resolution Image Proxy & Upgrader Service (>=1080p / 2048px)
   */
  app.get('/api/image-proxy', async (req: Request, res: Response) => {
    const rawUrl = String(req.query.url || '').trim();
    const sourceUrl = String(req.query.sourceUrl || '').trim();
    const widthParam = Number(req.query.width || 2048);
    const qualityParam =
      String(req.query.quality || 'high').toLowerCase() === 'max'
        ? 'max'
        : 'high';

    const outcome = await proxyAndUpgradeRemoteImage({
      url: rawUrl,
      sourceUrl,
      width: Number.isFinite(widthParam) && widthParam >= 1080 ? widthParam : 2048,
      quality: qualityParam,
    });

    if (!outcome.ok || !outcome.buffer) {
      res.status(outcome.status || 502).json({
        error: outcome.error || 'Failed to proxy high-resolution image.',
        resolvedUrl: outcome.resolvedUrl,
      });
      return;
    }

    res.setHeader('Content-Type', outcome.contentType || 'image/jpeg');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('X-Resolved-Image-Url', outcome.resolvedUrl);
    res.setHeader('X-Image-Scaling', `width=${widthParam || 2048},quality=${qualityParam}`);
    res.send(outcome.buffer);
  });

  app.get('/api/upload-temp-image/:id', (req: Request, res: Response) => {
    const rawId = String(req.params.id || '').trim();
    const entry = getTempFrameImage(rawId);
    if (!entry) {
      res.status(404).json({ error: 'Temporary image expired or not found.' });
      return;
    }
    res.setHeader('Content-Type', entry.mimeType || 'image/jpeg');
    // Seed photos: never publicly cacheable or CORS-readable. The unguessable
    // ID is the capability reverse-image providers use to fetch it.
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(entry.buffer);
  });

  app.post('/api/upload-temp-image', (req: Request, res: Response) => {
    const { frameId = 'frame', dataUrl = '' } = (req.body || {}) as {
      frameId?: string;
      dataUrl?: string;
    };
    const entry = storeTempFrameImage({ frameId, dataUrl });
    if (!entry) {
      res.status(400).json({ error: 'Valid base64 image dataUrl is required.' });
      return;
    }
    const publicBaseUrl = resolvePublicBaseUrl(req);
    const relativeUrl = `/api/upload-temp-image/${encodeURIComponent(entry.id)}`;
    res.json({
      id: entry.id,
      url: relativeUrl,
      publicUrl: publicBaseUrl ? `${publicBaseUrl}${relativeUrl}` : null,
    });
  });

  app.get('/api/config/serpapi', (req: Request, res: Response) => {
    const activeKey = resolveActiveSerpApiKey(req);
    const activeSerperKey = resolveActiveSerperApiKey(req);
    const activeImgbbKey = resolveActiveImgbbApiKey(req);
    const searchProvider = resolveSearchProviderMode(req);
    const publicBaseUrl = resolvePublicBaseUrl(req);
    res.json({
      configured: Boolean(activeKey || activeSerperKey),
      serpApiConfigured: Boolean(activeKey),
      serperConfigured: Boolean(activeSerperKey),
      hasServerSerpApiKey: Boolean(
        process.env.SERPAPI_KEY &&
          process.env.SERPAPI_KEY.trim() !== '' &&
          process.env.SERPAPI_KEY !== 'MY_SERPAPI_KEY'
      ),
      hasServerSerperApiKey: Boolean(
        process.env.SERPER_API_KEY &&
          process.env.SERPER_API_KEY.trim() !== '' &&
          process.env.SERPER_API_KEY !== 'MY_SERPER_API_KEY'
      ),
      hasServerImgbbKey: Boolean(
        process.env.IMGBB_API_KEY &&
          process.env.IMGBB_API_KEY.trim() !== '' &&
          process.env.IMGBB_API_KEY !== 'MY_IMGBB_API_KEY'
      ),
      imgbbConfigured: Boolean(activeImgbbKey),
      searchProvider,
      safeSearchOff: runtimeSerpPreferences.safeSearchOff,
      enableYandex: runtimeSerpPreferences.enableYandex,
      publicBaseUrl,
    });
  });

  const configPostHandler = (req: Request, res: Response) => {
    // Validate-and-echo only: client keys/preferences are per-request and are
    // never persisted into shared server runtime state (one visitor must not
    // be able to plant keys or flip settings for everyone else).
    const body = (req.body || {}) as Partial<RuntimeSerpApiPreferences>;
    const activeKey = resolveActiveSerpApiKey(req, body.clientSerpApiKey);
    const activeSerperKey = resolveActiveSerperApiKey(req, body.clientSerperApiKey);
    const activeImgbbKey = resolveActiveImgbbApiKey(req, body.imgbbApiKey);
    const publicBaseUrl = resolvePublicBaseUrl(req);
    res.json({
      configured: Boolean(activeKey || activeSerperKey),
      serpApiConfigured: Boolean(activeKey),
      serperConfigured: Boolean(activeSerperKey),
      imgbbConfigured: Boolean(activeImgbbKey),
      searchProvider: resolveSearchProviderMode(req, body.searchProvider),
      safeSearchOff: resolveSafeSearchOff(req, body.safeSearchOff),
      enableYandex: resolveEnableYandex(req, body.enableYandex),
      publicBaseUrl,
      persisted: false,
    });
  };
  if (requireAdmin) {
    app.post('/api/config/serpapi', requireAdmin, configPostHandler);
  } else {
    app.post('/api/config/serpapi', configPostHandler);
  }
}
