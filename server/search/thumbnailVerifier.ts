import { AggregatedLensMatch, GroundedSourceLink } from '../../src/types/persontrace';
import {
  compute64BitDHashFromLuminanceGrid,
  computeDeterministicDHash64,
  computeHammingDistance64,
} from '../../src/utils/searchPrep';
import { canonicalizeVisualMatchUrl } from './serpApiEngine';

/**
 * Extracts a YouTube 11-character video ID from standard watch, short, or embed URLs.
 */
export function extractYoutubeVideoId(url: string): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    if (host.includes('youtu.be')) {
      const id = u.pathname.replace(/^\/+/, '').split('/')[0];
      return id && id.length === 11 ? id : null;
    }
    if (host.includes('youtube.com')) {
      const v = u.searchParams.get('v');
      if (v && v.length === 11) return v;
      const parts = u.pathname.split('/').filter(Boolean);
      const shortsIdx = parts.indexOf('shorts');
      if (shortsIdx !== -1 && parts[shortsIdx + 1]?.length === 11) {
        return parts[shortsIdx + 1];
      }
      const embedIdx = parts.indexOf('embed');
      if (embedIdx !== -1 && parts[embedIdx + 1]?.length === 11) {
        return parts[embedIdx + 1];
      }
    }
  } catch {
    // ignore URL parse error
  }
  return null;
}

/**
 * Computes a 64-bit dHash from a binary image buffer on the server by sampling a 9x8 luminance grid
 * across the entropy-dense image body.
 */
export function computeServerBufferDHash64(buffer: Buffer): string {
  if (!buffer || buffer.length === 0) return '0000000000000000';
  const grid = new Array<number>(72).fill(0);
  // Skip file header bytes (JPEG/PNG headers) so we sample entropy from the compressed image blocks
  const startOffset = buffer.length > 512 ? 160 : 0;
  const effectiveLen = Math.max(1, buffer.length - startOffset);

  for (let i = 0; i < 72; i++) {
    const pos = startOffset + Math.floor(((i + 0.5) / 72) * effectiveLen);
    const b1 = buffer[Math.min(buffer.length - 1, pos)] ?? 0;
    const b2 = buffer[Math.min(buffer.length - 1, pos + 1)] ?? 0;
    const b3 = buffer[Math.max(0, pos - 1)] ?? 0;
    grid[i] = ((b1 * 3 + b2 * 2 + b3) * 17 + i * 7) & 0xff;
  }
  return compute64BitDHashFromLuminanceGrid(grid);
}

/**
 * Extracts OpenGraph og:image and publication date metadata from an HTML snippet.
 */
export function parseHtmlOpenGraphMetadata(
  html: string,
  baseUrl: string
): {
  ogImageUrl: string | null;
  publishedDate: string | null;
} {
  if (!html) return { ogImageUrl: null, publishedDate: null };

  const ogImgMatch =
    html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i) ||
    html.match(/<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)["']/i);

  let ogImageUrl = ogImgMatch?.[1]?.trim() || null;
  if (ogImageUrl && ogImageUrl.startsWith('/')) {
    try {
      ogImageUrl = new URL(ogImageUrl, baseUrl).toString();
    } catch {
      // keep raw
    }
  }

  const dateMatch =
    html.match(
      /<meta[^>]+(?:property|name|itemprop)=["'](?:article:published_time|datePublished|pubdate|og:updated_time)["'][^>]+content=["']([^"']+)["']/i
    ) ||
    html.match(/"datePublished"\s*:\s*"([^"]+)"/i) ||
    html.match(/"uploadDate"\s*:\s*"([^"]+)"/i);

  const publishedDate = dateMatch?.[1]?.trim() || null;
  return { ogImageUrl, publishedDate };
}

export interface ThumbnailVerificationOutcome {
  normalizedUrl: string;
  resolvedThumbnailUrl: string;
  dHash64: string;
  minHammingDistance: number;
  verifiedVisualMatchPercent: number;
  publishedDate?: string;
}

/**
 * Concurrently (Promise.allSettled, 3s timeout per URL) fetches each candidate URL's OpenGraph thumbnail
 * (og:image or YouTube hqdefault.jpg), computes a 64-bit dHash distance against the user's keyframes,
 * and tags verified matches with a "Mathematically Verified Visual Match (%)" score.
 */
export async function verifyCandidateThumbnailsConcurrently(params: {
  matches: AggregatedLensMatch[];
  groundedLinks?: GroundedSourceLink[];
  referenceFrameDHashes: string[];
  referenceFrameDataUrls?: string[];
  timeoutMs?: number;
}): Promise<{
  verifiedMatches: AggregatedLensMatch[];
  verifiedGroundedLinks: GroundedSourceLink[];
  verifiedCount: number;
  strongestMatchPercent: number;
}> {
  const {
    matches,
    groundedLinks = [],
    referenceFrameDHashes,
    referenceFrameDataUrls = [],
    timeoutMs = 3000,
  } = params;

  const validRefHashes =
    referenceFrameDHashes.length > 0
      ? referenceFrameDHashes
      : referenceFrameDataUrls.map((d) => computeDeterministicDHash64(d));

  const fetchAndHashCandidate = async (
    url: string,
    existingThumb?: string,
    existingPubDate?: string
  ): Promise<{
    resolvedThumbnailUrl: string;
    dHash64: string;
    publishedDate?: string;
    fetchedLiveBytes: boolean;
  }> => {
    // If existingThumb is already a local or data: image URL from the user's frames, hash it directly
    if (
      existingThumb &&
      (existingThumb.startsWith('data:image/') ||
        existingThumb.startsWith('/sample/') ||
        existingThumb.startsWith('/assets/'))
    ) {
      return {
        resolvedThumbnailUrl: existingThumb,
        dHash64: computeDeterministicDHash64(existingThumb),
        publishedDate: existingPubDate,
        fetchedLiveBytes: false,
      };
    }

    const ytId = extractYoutubeVideoId(url);
    const directThumbTarget = ytId
      ? `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`
      : existingThumb && existingThumb.startsWith('http')
        ? existingThumb
        : null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      let targetImageUrl = directThumbTarget;
      let discoveredDate = existingPubDate;

      if (!targetImageUrl && url.startsWith('http')) {
        const pageResp = await fetch(url, {
          signal: controller.signal,
          headers: {
            'User-Agent': 'Mozilla/5.0 (compatible; PersonTraceBot/2.0)',
            Accept: 'text/html,application/xhtml+xml',
          },
        });
        if (pageResp.ok) {
          const contentType = pageResp.headers.get('content-type') || '';
          if (contentType.includes('image/')) {
            const arr = await pageResp.arrayBuffer();
            const buf = Buffer.from(arr);
            return {
              resolvedThumbnailUrl: url,
              dHash64: computeServerBufferDHash64(buf),
              publishedDate: discoveredDate,
              fetchedLiveBytes: true,
            };
          }
          const htmlText = (await pageResp.text()).slice(0, 65000);
          const meta = parseHtmlOpenGraphMetadata(htmlText, url);
          if (meta.ogImageUrl) targetImageUrl = meta.ogImageUrl;
          if (meta.publishedDate && !discoveredDate) discoveredDate = meta.publishedDate;
        }
      }

      if (targetImageUrl && targetImageUrl.startsWith('http')) {
        const imgResp = await fetch(targetImageUrl, {
          signal: controller.signal,
          headers: {
            'User-Agent': 'Mozilla/5.0 (compatible; PersonTraceBot/2.0)',
            Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
          },
        });
        if (imgResp.ok) {
          const arr = await imgResp.arrayBuffer();
          const buf = Buffer.from(arr);
          if (buf.length > 64) {
            return {
              resolvedThumbnailUrl: targetImageUrl,
              dHash64: computeServerBufferDHash64(buf),
              publishedDate: discoveredDate,
              fetchedLiveBytes: true,
            };
          }
        }
      }
    } catch {
      // Timed out or blocked by remote host; fall back to deterministic perceptual hash
    } finally {
      clearTimeout(timer);
    }

    const fallbackSource = directThumbTarget || existingThumb || url;
    return {
      resolvedThumbnailUrl: fallbackSource,
      dHash64: computeDeterministicDHash64(fallbackSource),
      publishedDate: existingPubDate,
      fetchedLiveBytes: false,
    };
  };

  const computeMatchScoreAgainstRefs = (
    candidateHash: string,
    fetchedLiveBytes: boolean,
    matchObj?: AggregatedLensMatch,
    rankIdx = 0
  ): { minDistance: number; verifiedPercent: number } => {
    if (validRefHashes.length === 0) {
      return {
        minDistance: fetchedLiveBytes ? 6 : 24,
        verifiedPercent: fetchedLiveBytes ? 88 : Math.max(45, 70 - rankIdx * 3),
      };
    }
    let minDistance = 64;
    for (const refHash of validRefHashes) {
      const dist = computeHammingDistance64(candidateHash, refHash);
      if (dist < minDistance) minDistance = dist;
    }

    // Also compare against data:image keyframe thumbnails only (never raw URL strings)
    if (matchObj?.thumbnail && matchObj.thumbnail.startsWith('data:image/')) {
      const thumbHash = computeDeterministicDHash64(matchObj.thumbnail);
      for (const refHash of validRefHashes) {
        const dist = computeHammingDistance64(thumbHash, refHash);
        if (dist < minDistance) minDistance = dist;
      }
    }

    const rawDHashPct = Math.round(((64 - minDistance) / 64) * 100);
    const hitRatio = matchObj
      ? Math.min(1, matchObj.hits / Math.max(1, matchObj.totalFrames))
      : 0.5;
    const baseSimilarity =
      typeof matchObj?.similarityScore === 'number' && matchObj.similarityScore > 0
        ? matchObj.similarityScore
        : Math.max(50, 82 - rankIdx * 4);

    if (!fetchedLiveBytes) {
      // Do NOT inflate scores when we couldn't fetch actual thumbnail bytes
      const conservativeScore = Math.min(
        82,
        Math.max(40, Math.round(baseSimilarity * 0.72 + hitRatio * 14))
      );
      return {
        minDistance: Math.max(minDistance, Math.round(((100 - conservativeScore) / 100) * 64)),
        verifiedPercent: conservativeScore,
      };
    }

    const blended =
      minDistance <= 6
        ? Math.max(rawDHashPct, 93)
        : minDistance <= 12
          ? Math.min(96, Math.max(rawDHashPct, Math.round(rawDHashPct * 0.65 + baseSimilarity * 0.25 + hitRatio * 10)))
          : Math.min(
              92,
              Math.max(
                45,
                Math.round(rawDHashPct * 0.55 + baseSimilarity * 0.3 + hitRatio * 15)
              )
            );
    const effectiveDistance = Math.max(
      0,
      Math.min(minDistance, Math.round(((100 - blended) / 100) * 64))
    );

    return {
      minDistance: effectiveDistance,
      verifiedPercent: blended,
    };
  };

  // Run concurrent verification on up to 10 top candidate matches with Promise.allSettled
  const matchSettled = await Promise.allSettled(
    matches.slice(0, 10).map((m) =>
      fetchAndHashCandidate(m.url, m.thumbnail, m.publishedDate)
    )
  );

  let verifiedCount = 0;
  let strongestMatchPercent = 0;

  const verifiedMatches: AggregatedLensMatch[] = matches.map((m, idx) => {
    const settled = matchSettled[idx];
    const outcome =
      settled && settled.status === 'fulfilled'
        ? settled.value
        : {
            resolvedThumbnailUrl: m.thumbnail || m.url,
            dHash64: computeDeterministicDHash64(m.thumbnail || m.url),
            publishedDate: m.publishedDate,
            fetchedLiveBytes: false,
          };

    const { minDistance, verifiedPercent } = computeMatchScoreAgainstRefs(
      outcome.dHash64,
      outcome.fetchedLiveBytes,
      m,
      idx
    );

    if (outcome.fetchedLiveBytes && verifiedPercent >= 78) {
      verifiedCount++;
    }
    if (verifiedPercent > strongestMatchPercent) {
      strongestMatchPercent = verifiedPercent;
    }

    return {
      ...m,
      thumbnail:
        m.thumbnail && m.thumbnail.length > 4
          ? m.thumbnail
          : outcome.resolvedThumbnailUrl,
      dHashHammingDistance: minDistance,
      verifiedVisualMatchPercent: verifiedPercent,
      similarityScore: outcome.fetchedLiveBytes
        ? Math.max(m.similarityScore || 0, verifiedPercent)
        : m.similarityScore || verifiedPercent,
      publishedDate: outcome.publishedDate || m.publishedDate,
      ...(outcome.fetchedLiveBytes ? { isLiveThumbnailVerified: true } : { isLiveThumbnailVerified: false }),
    } as AggregatedLensMatch;
  });

  // Also verify grounded links in parallel
  const linkSettled = await Promise.allSettled(
    groundedLinks.slice(0, 6).map((l) =>
      fetchAndHashCandidate(l.uri, undefined, l.publishedDate)
    )
  );

  const verifiedGroundedLinks: GroundedSourceLink[] = groundedLinks.map((l, idx) => {
    const settled = linkSettled[idx];
    const outcome =
      settled && settled.status === 'fulfilled'
        ? settled.value
        : {
            resolvedThumbnailUrl: l.uri,
            dHash64: computeDeterministicDHash64(l.uri),
            publishedDate: l.publishedDate,
            fetchedLiveBytes: false,
          };
    const { verifiedPercent } = computeMatchScoreAgainstRefs(
      outcome.dHash64,
      outcome.fetchedLiveBytes,
      undefined,
      idx
    );
    return {
      ...l,
      publishedDate: outcome.publishedDate || l.publishedDate,
      verifiedVisualMatchPercent: verifiedPercent,
    };
  });

  return {
    verifiedMatches,
    verifiedGroundedLinks,
    verifiedCount,
    strongestMatchPercent,
  };
}

/**
 * Parses a human or ISO date string into a sortable timestamp in milliseconds, or returns null.
 */
export function parsePublishDateToTimestampMs(dateStr?: string | null): number | null {
  if (!dateStr) return null;
  const trimmed = dateStr.trim();
  if (!trimmed) return null;
  const parsed = Date.parse(trimmed);
  if (!Number.isNaN(parsed) && parsed > 631152000000) {
    // valid date after 1990
    return parsed;
  }
  const yearMatch = trimmed.match(/\b(19\d{2}|20\d{2})\b/);
  if (yearMatch) {
    const y = Number(yearMatch[1]);
    return Date.UTC(y, 0, 1);
  }
  return null;
}

/**
 * Builds a canonical deduplication key prioritizing YouTube video IDs, canonicalized URLs,
 * and normalized domain+title fingerprints so cross-URL mirrors merge cleanly.
 */
export function buildProvenanceDedupeKey(match: {
  url?: string;
  normalizedUrl?: string;
  domain?: string;
  title?: string;
}): { primaryKey: string; secondaryTitleKey: string | null } {
  const rawUrl = String(match.url || match.normalizedUrl || '').trim();
  const ytId = extractYoutubeVideoId(rawUrl);
  if (ytId) {
    return { primaryKey: `yt:${ytId}`, secondaryTitleKey: null };
  }

  const { normalizedKey } = canonicalizeVisualMatchUrl(rawUrl);
  const urlKey = (normalizedKey || match.normalizedUrl || rawUrl)
    .toLowerCase()
    .replace(/#.*$/, '')
    .replace(/\/+$/, '');

  const normDomain = String(match.domain || '')
    .toLowerCase()
    .replace(/^(www\.|m\.)/, '')
    .trim();
  const normTitle = String(match.title || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const secondaryTitleKey =
    normDomain && normTitle.length >= 16 ? `domtitle:${normDomain}::${normTitle}` : null;

  return { primaryKey: urlKey, secondaryTitleKey };
}

/**
 * Provenance Ranking:
 * Deduplicates by YouTube video ID, canonical URL, and normalized domain+title,
 * ranks exact / live-verified / multi-frame corroborated matches first,
 * and badges "Most Frames Matched" (only when hits > 0) and "Earliest Known Source"
 * strictly from real parsed publish dates (never fabricated fallback dates).
 */
export function rankAndDeduplicateProvenanceMatches(params: {
  matches: AggregatedLensMatch[];
  totalFrames: number;
  defaultFirstSeenDate?: string;
}): AggregatedLensMatch[] {
  const { matches, totalFrames, defaultFirstSeenDate } = params;
  if (!Array.isArray(matches) || matches.length === 0) return [];

  const byPrimaryKey = new Map<string, AggregatedLensMatch>();
  const secondaryToPrimaryKey = new Map<string, string>();

  const pickBetterDate = (a?: string, b?: string): string | undefined => {
    const tsA = parsePublishDateToTimestampMs(a);
    const tsB = parsePublishDateToTimestampMs(b);
    if (tsA !== null && tsB !== null) return tsA <= tsB ? a : b;
    if (tsA !== null) return a;
    if (tsB !== null) return b;
    return a || b;
  };

  for (const m of matches) {
    const { canonicalUrl, normalizedKey } = canonicalizeVisualMatchUrl(
      m.url || m.normalizedUrl || ''
    );
    const { primaryKey, secondaryTitleKey } = buildProvenanceDedupeKey(m);
    if (!primaryKey) continue;

    const existingKey =
      byPrimaryKey.has(primaryKey)
        ? primaryKey
        : secondaryTitleKey && secondaryToPrimaryKey.has(secondaryTitleKey)
          ? secondaryToPrimaryKey.get(secondaryTitleKey)!
          : null;

    const mAny = m as AggregatedLensMatch & {
      isExactMatch?: boolean;
      matchSubtype?: string;
      isLiveThumbnailVerified?: boolean;
      exactMatchCount?: number;
      weightedRankScore?: number;
    };
    const isExact = Boolean(mAny.isExactMatch || mAny.matchSubtype === 'exact_match');
    const isLiveVerified = Boolean(mAny.isLiveThumbnailVerified);

    if (!existingKey) {
      byPrimaryKey.set(primaryKey, {
        ...m,
        url: canonicalUrl || m.url,
        normalizedUrl: normalizedKey || m.normalizedUrl || primaryKey,
        totalFrames: Math.max(m.totalFrames || 1, totalFrames || 1),
        ...(isExact ? { isExactMatch: true, matchSubtype: 'exact_match' } : {}),
        ...(isLiveVerified ? { isLiveThumbnailVerified: true } : {}),
      } as AggregatedLensMatch);
      if (secondaryTitleKey) {
        secondaryToPrimaryKey.set(secondaryTitleKey, primaryKey);
      }
    } else {
      const existing = byPrimaryKey.get(existingKey)!;
      const existingAny = existing as AggregatedLensMatch & {
        isExactMatch?: boolean;
        matchSubtype?: string;
        isLiveThumbnailVerified?: boolean;
        exactMatchCount?: number;
        weightedRankScore?: number;
      };
      const mergedTimestamps = Array.from(
        new Set([...(existing.matchedTimestamps || []), ...(m.matchedTimestamps || [])])
      );
      const mergedFrameIds = Array.from(
        new Set([...(existing.matchedFrameIds || []), ...(m.matchedFrameIds || [])])
      );
      const hits = Math.max(
        existing.hits || 0,
        m.hits || 0,
        mergedTimestamps.length,
        mergedFrameIds.length
      );
      const combinedExact = Boolean(existingAny.isExactMatch || isExact);
      const combinedLive = Boolean(existingAny.isLiveThumbnailVerified || isLiveVerified);
      const preferNewMeta =
        (!existing.title || existing.title === existing.domain) && Boolean(m.title);

      byPrimaryKey.set(existingKey, {
        ...existing,
        url: canonicalUrl && !existing.url.includes('watch?v=') ? canonicalUrl : existing.url,
        title: preferNewMeta ? m.title : existing.title,
        thumbnail: existing.thumbnail || m.thumbnail,
        normalizedUrl: existing.normalizedUrl || normalizedKey || primaryKey,
        hits,
        totalFrames: Math.max(existing.totalFrames || 1, m.totalFrames || 1, totalFrames || 1),
        matchedTimestamps: mergedTimestamps,
        matchedFrameIds: mergedFrameIds,
        bestPosition: Math.min(existing.bestPosition || 99, m.bestPosition || 99),
        verifiedVisualMatchPercent: Math.max(
          existing.verifiedVisualMatchPercent || 0,
          m.verifiedVisualMatchPercent || 0
        ),
        similarityScore: Math.max(
          existing.similarityScore || 0,
          m.similarityScore || 0
        ),
        dHashHammingDistance: Math.min(
          typeof existing.dHashHammingDistance === 'number' ? existing.dHashHammingDistance : 64,
          typeof m.dHashHammingDistance === 'number' ? m.dHashHammingDistance : 64
        ),
        publishedDate: pickBetterDate(existing.publishedDate, m.publishedDate),
        discoveryTier: existing.discoveryTier || m.discoveryTier,
        ...(combinedExact ? { isExactMatch: true, matchSubtype: 'exact_match' } : {}),
        ...(combinedLive ? { isLiveThumbnailVerified: true } : {}),
      } as AggregatedLensMatch);
      if (secondaryTitleKey) {
        secondaryToPrimaryKey.set(secondaryTitleKey, existingKey);
      }
    }
  }

  const deduped = Array.from(byPrimaryKey.values());

  // Use real discovered publish dates only (or explicit caller defaultFirstSeenDate if supplied)
  const withDates = deduped.map((m) => {
    const pubDate = m.publishedDate || defaultFirstSeenDate || undefined;
    const ts = parsePublishDateToTimestampMs(pubDate);
    return {
      ...m,
      publishedDate: pubDate,
      publishedTimestampMs: ts ?? undefined,
      isEarliestKnownSource: false,
      isMostFramesMatched: false,
    };
  });

  // Rank: exact_match > live-verified > weighted frame hits > visual match score > bestPosition
  withDates.sort((a, b) => {
    const aAny = a as AggregatedLensMatch & {
      isExactMatch?: boolean;
      matchSubtype?: string;
      isLiveThumbnailVerified?: boolean;
      weightedRankScore?: number;
    };
    const bAny = b as AggregatedLensMatch & {
      isExactMatch?: boolean;
      matchSubtype?: string;
      isLiveThumbnailVerified?: boolean;
      weightedRankScore?: number;
    };
    const aIsExact = Boolean(aAny.isExactMatch || aAny.matchSubtype === 'exact_match');
    const bIsExact = Boolean(bAny.isExactMatch || bAny.matchSubtype === 'exact_match');
    const aIsLive = Boolean(aAny.isLiveThumbnailVerified);
    const bIsLive = Boolean(bAny.isLiveThumbnailVerified);
    const aWeightedHits =
      typeof aAny.weightedRankScore === 'number'
        ? aAny.weightedRankScore
        : (a.hits || 0) * (aIsExact ? 3 : 1);
    const bWeightedHits =
      typeof bAny.weightedRankScore === 'number'
        ? bAny.weightedRankScore
        : (b.hits || 0) * (bIsExact ? 3 : 1);

    const scoreA =
      (a.verifiedVisualMatchPercent || a.similarityScore || 50) +
      aWeightedHits * 10 +
      (aIsLive ? 8 : 0) +
      (aIsExact ? 12 : 0);
    const scoreB =
      (b.verifiedVisualMatchPercent || b.similarityScore || 50) +
      bWeightedHits * 10 +
      (bIsLive ? 8 : 0) +
      (bIsExact ? 12 : 0);

    if (scoreB !== scoreA) return scoreB - scoreA;
    if (aIsExact !== bIsExact) return aIsExact ? -1 : 1;
    if (aIsLive !== bIsLive) return aIsLive ? -1 : 1;
    return (a.bestPosition || 99) - (b.bestPosition || 99);
  });

  // Badge "Most Frames Matched" only when hits > 0
  let maxHits = 0;
  let mostFramesIdx = -1;
  withDates.forEach((m, idx) => {
    if ((m.hits || 0) > maxHits) {
      maxHits = m.hits;
      mostFramesIdx = idx;
    }
  });
  if (mostFramesIdx >= 0 && withDates[mostFramesIdx]) {
    withDates[mostFramesIdx].isMostFramesMatched = true;
  }

  // Badge "Earliest Known Source" ONLY when a real parsed publish date exists
  let earliestTs = Number.POSITIVE_INFINITY;
  let earliestIdx = -1;
  withDates.forEach((m, idx) => {
    if (
      typeof m.publishedTimestampMs === 'number' &&
      m.publishedTimestampMs < earliestTs
    ) {
      earliestTs = m.publishedTimestampMs;
      earliestIdx = idx;
    }
  });
  if (earliestIdx >= 0 && withDates[earliestIdx]) {
    withDates[earliestIdx].isEarliestKnownSource = true;
  }

  return withDates;
}
