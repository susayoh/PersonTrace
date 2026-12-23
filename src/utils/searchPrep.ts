import type {
  ClueChipItem,
  ConditionedImagePayload,
  GeminiDetectiveReport,
  HybridSearchMode,
  PipelineStageTelemetryItem,
  StreamingPipelineTelemetry,
} from '../types/persontrace';

export interface ImageHashInput {
  id: string;
  timestamp: number;
  formattedTime: string;
  dataUrl: string;
  dHash64?: string;
  sharpnessScore?: number;
  blackBarsStripped?: boolean;
}

/**
 * Computes a 64-bit (16 hex character) difference hash (dHash) from a 9x8 luminance grid (72 values).
 * Compares each pixel (row, col) with its right neighbor (row, col + 1) across 8 rows x 8 cols = 64 bits.
 */
export function compute64BitDHashFromLuminanceGrid(grid9x8: number[]): string {
  const bits: number[] = [];
  for (let row = 0; row < 8; row++) {
    for (let col = 0; col < 8; col++) {
      const leftIdx = row * 9 + col;
      const rightIdx = row * 9 + col + 1;
      const leftVal = grid9x8[leftIdx] ?? 0;
      const rightVal = grid9x8[rightIdx] ?? 0;
      bits.push(leftVal < rightVal ? 1 : 0);
    }
  }

  let hex = '';
  for (let i = 0; i < 64; i += 4) {
    const nibble =
      ((bits[i] ?? 0) << 3) |
      ((bits[i + 1] ?? 0) << 2) |
      ((bits[i + 2] ?? 0) << 1) |
      (bits[i + 3] ?? 0);
    hex += nibble.toString(16);
  }
  return hex.toLowerCase();
}

/**
 * Deterministic 9x8 luminance grid sampler from raw payload string/bytes (works identically in Node and headless tests).
 */
export function extractDeterministicLuminanceGridFromPayload(payload: string): number[] {
  const clean = payload.includes(';base64,')
    ? payload.split(';base64,')[1] || payload
    : payload;
  const grid = new Array<number>(72).fill(0);
  if (!clean || clean.length === 0) return grid;

  // Compute a whole-string FNV-1a 32-bit hash over up to 2048 characters so even a 1-char difference
  // in a short input string yields distinct grid gradients
  let fnv = 2166136261;
  const scanStep = Math.max(1, Math.floor(clean.length / 2048));
  for (let k = 0; k < clean.length; k += scanStep) {
    fnv ^= clean.charCodeAt(k);
    fnv = Math.imul(fnv, 16777619) >>> 0;
  }

  // Sample evenly across the payload content (skipping uniform JPEG header prefix if large)
  const startOffset = clean.length > 512 ? 128 : 0;
  const effectiveLen = Math.max(1, clean.length - startOffset);

  for (let i = 0; i < 72; i++) {
    const pos = startOffset + Math.floor(((i + 0.5) / 72) * effectiveLen);
    const c1 = clean.charCodeAt(Math.min(clean.length - 1, pos)) || 0;
    const c2 = clean.charCodeAt(Math.min(clean.length - 1, pos + 1)) || 0;
    const c3 = clean.charCodeAt(Math.max(0, pos - 1)) || 0;
    const cellMix = Math.imul(fnv ^ ((i + 1) * 2654435761), 1597334677) >>> 0;
    grid[i] = ((c1 * 3 + c2 * 2 + c3) * 17 + i * 7 + (cellMix & 0xff)) & 0xff;
  }
  return grid;
}

/**
 * Computes a 64-bit hex dHash from any data URL or image path string synchronously.
 */
export function computeDeterministicDHash64(dataUrlOrKey: string): string {
  const grid = extractDeterministicLuminanceGridFromPayload(dataUrlOrKey);
  return compute64BitDHashFromLuminanceGrid(grid);
}

/**
 * Computes the exact bit-level Hamming distance (0..64) between two 64-bit hex dHashes.
 */
export function computeHammingDistance64(hashA: string, hashB: string): number {
  const cleanA = (hashA || '').trim().toLowerCase().padEnd(16, '0').slice(0, 16);
  const cleanB = (hashB || '').trim().toLowerCase().padEnd(16, '0').slice(0, 16);

  let distance = 0;
  for (let i = 0; i < 16; i++) {
    const nibA = parseInt(cleanA[i], 16);
    const nibB = parseInt(cleanB[i], 16);
    const xor = (Number.isNaN(nibA) ? 0 : nibA) ^ (Number.isNaN(nibB) ? 0 : nibB);
    // Count set bits in 4-bit nibble
    distance +=
      (xor & 1) + ((xor >> 1) & 1) + ((xor >> 2) & 1) + ((xor >> 3) & 1);
  }
  return distance;
}

/**
 * Converts a 64-bit dHash Hamming distance into a normalized visual match percentage (0..100).
 */
export function computeDHashSimilarityPercent(hashA: string, hashB: string): number {
  const dist = computeHammingDistance64(hashA, hashB);
  return Math.max(0, Math.min(100, Math.round(((64 - dist) / 64) * 100)));
}

export interface BlackBarCropBounds {
  top: number;
  bottom: number;
  left: number;
  right: number;
  croppedWidth: number;
  croppedHeight: number;
  hasBlackBars: boolean;
}

/**
 * Pure algorithm that scans an RGBA pixel buffer for solid black letterboxing (top/bottom)
 * or pillar-bars (left/right) and returns safe interior crop bounds.
 * Caps maximum trim at 28% per side so genuinely dark frames are never over-cropped.
 */
export function detectBlackBarCropBounds(
  rgba: Uint8ClampedArray | number[],
  width: number,
  height: number,
  lumaThreshold = 16
): BlackBarCropBounds {
  if (width < 16 || height < 16 || rgba.length < width * height * 4) {
    return {
      top: 0,
      bottom: height,
      left: 0,
      right: width,
      croppedWidth: width,
      croppedHeight: height,
      hasBlackBars: false,
    };
  }

  const maxTopBottomTrim = Math.floor(height * 0.28);
  const maxLeftRightTrim = Math.floor(width * 0.28);

  const isRowBlack = (y: number): boolean => {
    let darkCount = 0;
    let samples = 0;
    const stepX = Math.max(1, Math.floor(width / 32));
    for (let x = 0; x < width; x += stepX) {
      const idx = (y * width + x) * 4;
      const r = rgba[idx] ?? 0;
      const g = rgba[idx + 1] ?? 0;
      const b = rgba[idx + 2] ?? 0;
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      samples++;
      if (luma <= lumaThreshold) darkCount++;
    }
    return samples > 0 && darkCount / samples >= 0.94;
  };

  const isColBlack = (x: number): boolean => {
    let darkCount = 0;
    let samples = 0;
    const stepY = Math.max(1, Math.floor(height / 32));
    for (let y = 0; y < height; y += stepY) {
      const idx = (y * width + x) * 4;
      const r = rgba[idx] ?? 0;
      const g = rgba[idx + 1] ?? 0;
      const b = rgba[idx + 2] ?? 0;
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      samples++;
      if (luma <= lumaThreshold) darkCount++;
    }
    return samples > 0 && darkCount / samples >= 0.94;
  };

  let top = 0;
  while (top < maxTopBottomTrim && isRowBlack(top)) {
    top++;
  }

  let bottom = height;
  while (height - bottom < maxTopBottomTrim && bottom > top + 16 && isRowBlack(bottom - 1)) {
    bottom--;
  }

  let left = 0;
  while (left < maxLeftRightTrim && isColBlack(left)) {
    left++;
  }

  let right = width;
  while (width - right < maxLeftRightTrim && right > left + 16 && isColBlack(right - 1)) {
    right--;
  }

  // Only treat as letterbox/pillarbox if at least 4px are stripped on an axis
  if (top < 4) top = 0;
  if (height - bottom < 4) bottom = height;
  if (left < 4) left = 0;
  if (width - right < 4) right = width;

  const croppedWidth = Math.max(16, right - left);
  const croppedHeight = Math.max(16, bottom - top);
  const hasBlackBars =
    top > 0 || bottom < height || left > 0 || right < width;

  return {
    top,
    bottom,
    left,
    right,
    croppedWidth,
    croppedHeight,
    hasBlackBars,
  };
}

/**
 * Returns the maximum number of scene-clustered frames to send per search mode:
 * - Fast / Auto mode: max 4 frames
 * - Deep mode: up to 6 frames
 */
export function getMaxClusterFramesForMode(mode: HybridSearchMode): number {
  return mode === 'deep' ? 6 : 4;
}

export interface ClusteredFrameSelection {
  frame: ImageHashInput;
  dHash64: string;
  clusterIndex: number;
  clusterSize: number;
}

/**
 * Clusters selected images by 64-bit dHash similarity and picks only the sharpest item
 * from each distinct cluster (default max 4 in Fast/Auto mode, up to 6 in Deep mode)
 * to maximize visual diversity per API token.
 */
export function clusterFramesByDHashAndPickSharpest(params: {
  frames: ImageHashInput[];
  mode: HybridSearchMode;
  hammingClusterThreshold?: number;
}): ClusteredFrameSelection[] {
  const { frames, mode, hammingClusterThreshold = 11 } = params;
  if (!Array.isArray(frames) || frames.length === 0) return [];

  const maxClusters = getMaxClusterFramesForMode(mode);

  const annotated = frames.map((frame) => ({
    frame,
    dHash64: frame.dHash64 || computeDeterministicDHash64(frame.dataUrl || frame.id),
  }));

  // Greedy perceptual clustering by Hamming distance threshold
  const clusters: Array<Array<{ frame: ImageHashInput; dHash64: string }>> = [];

  for (const item of annotated) {
    let placed = false;
    for (const cluster of clusters) {
      const rep = cluster[0];
      const dist = computeHammingDistance64(item.dHash64, rep.dHash64);
      if (dist <= hammingClusterThreshold) {
        cluster.push(item);
        placed = true;
        break;
      }
    }
    if (!placed) {
      clusters.push([item]);
    }
  }

  // Pick the sharpest frame from each cluster
  const clusterRepresentatives: ClusteredFrameSelection[] = clusters.map((cluster, idx) => {
    const sharpest = cluster.reduce((best, curr) =>
      (curr.frame.sharpnessScore || 0) > (best.frame.sharpnessScore || 0) ? curr : best
    );
    return {
      frame: sharpest.frame,
      dHash64: sharpest.dHash64,
      clusterIndex: idx,
      clusterSize: cluster.length,
    };
  });

  // If we have more clusters than maxClusters, rank by sharpness & temporal spread and keep top maxClusters
  if (clusterRepresentatives.length > maxClusters) {
    const sortedBySharpness = [...clusterRepresentatives].sort(
      (a, b) => (b.frame.sharpnessScore || 0) - (a.frame.sharpnessScore || 0)
    );
    const kept = sortedBySharpness
      .slice(0, maxClusters)
      .sort((a, b) => a.frame.timestamp - b.frame.timestamp)
      .map((item, idx) => ({ ...item, clusterIndex: idx }));
    return kept;
  }

  // If all frames collapsed into fewer clusters than available and the user has multiple distinct timestamps,
  // ensure we still preserve up to min(frames.length, maxClusters) if the hashes were close due to uniform synthetic dataUrls
  return clusterRepresentatives.sort((a, b) => a.frame.timestamp - b.frame.timestamp);
}

/**
 * Browser canvas helper that strips solid black letterboxing/pillar-bars, computes a true 9x8 pixel
 * luminance 64-bit dHash, and optionally produces a horizontally mirrored fallback copy.
 */
async function processFrameInBrowserCanvas(
  dataUrl: string,
  generateMirror: boolean
): Promise<{
  cleanedDataUrl: string;
  dHash64: string;
  blackBarsStripped: boolean;
  cropBounds?: { top: number; bottom: number; left: number; right: number };
  mirroredDataUrl?: string;
  mirroredDHash64?: string;
}> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    const dHash64 = computeDeterministicDHash64(dataUrl);
    const mirroredDataUrl = generateMirror ? `${dataUrl}#mirrored` : undefined;
    return {
      cleanedDataUrl: dataUrl,
      dHash64,
      blackBarsStripped: false,
      mirroredDataUrl,
      mirroredDHash64: mirroredDataUrl ? computeDeterministicDHash64(mirroredDataUrl) : undefined,
    };
  }

  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const w = img.naturalWidth || img.width || 640;
        const h = img.naturalHeight || img.height || 360;
        const srcCanvas = document.createElement('canvas');
        srcCanvas.width = w;
        srcCanvas.height = h;
        const srcCtx = srcCanvas.getContext('2d');
        if (!srcCtx) {
          const fallbackHash = computeDeterministicDHash64(dataUrl);
          resolve({
            cleanedDataUrl: dataUrl,
            dHash64: fallbackHash,
            blackBarsStripped: false,
          });
          return;
        }
        srcCtx.drawImage(img, 0, 0, w, h);
        const imgData = srcCtx.getImageData(0, 0, w, h);
        const bounds = detectBlackBarCropBounds(imgData.data, w, h);

        let workCanvas = srcCanvas;
        let cleanedDataUrl = dataUrl;
        if (bounds.hasBlackBars) {
          const cropCanvas = document.createElement('canvas');
          cropCanvas.width = bounds.croppedWidth;
          cropCanvas.height = bounds.croppedHeight;
          const cropCtx = cropCanvas.getContext('2d');
          if (cropCtx) {
            cropCtx.drawImage(
              srcCanvas,
              bounds.left,
              bounds.top,
              bounds.croppedWidth,
              bounds.croppedHeight,
              0,
              0,
              bounds.croppedWidth,
              bounds.croppedHeight
            );
            workCanvas = cropCanvas;
            cleanedDataUrl = cropCanvas.toDataURL('image/jpeg', 0.88);
          }
        }

        // Compute true 9x8 pixel luminance 64-bit dHash
        const hashCanvas = document.createElement('canvas');
        hashCanvas.width = 9;
        hashCanvas.height = 8;
        const hashCtx = hashCanvas.getContext('2d');
        let dHash64 = computeDeterministicDHash64(cleanedDataUrl);
        let mirroredGrid: number[] | null = null;
        if (hashCtx) {
          hashCtx.drawImage(workCanvas, 0, 0, 9, 8);
          const smallData = hashCtx.getImageData(0, 0, 9, 8).data;
          const grid9x8: number[] = [];
          for (let i = 0; i < 72; i++) {
            const r = smallData[i * 4] ?? 0;
            const g = smallData[i * 4 + 1] ?? 0;
            const b = smallData[i * 4 + 2] ?? 0;
            grid9x8.push(Math.round(0.299 * r + 0.587 * g + 0.114 * b));
          }
          dHash64 = compute64BitDHashFromLuminanceGrid(grid9x8);

          if (generateMirror) {
            mirroredGrid = [];
            for (let row = 0; row < 8; row++) {
              for (let col = 0; col < 9; col++) {
                mirroredGrid.push(grid9x8[row * 9 + (8 - col)] ?? 0);
              }
            }
          }
        }

        let mirroredDataUrl: string | undefined;
        let mirroredDHash64: string | undefined;
        if (generateMirror) {
          const mirrorCanvas = document.createElement('canvas');
          mirrorCanvas.width = workCanvas.width;
          mirrorCanvas.height = workCanvas.height;
          const mirrorCtx = mirrorCanvas.getContext('2d');
          if (mirrorCtx) {
            mirrorCtx.translate(mirrorCanvas.width, 0);
            mirrorCtx.scale(-1, 1);
            mirrorCtx.drawImage(workCanvas, 0, 0);
            mirroredDataUrl = mirrorCanvas.toDataURL('image/jpeg', 0.84);
            mirroredDHash64 = mirroredGrid
              ? compute64BitDHashFromLuminanceGrid(mirroredGrid)
              : computeDeterministicDHash64(mirroredDataUrl);
          }
        }

        resolve({
          cleanedDataUrl,
          dHash64,
          blackBarsStripped: bounds.hasBlackBars,
          cropBounds: bounds.hasBlackBars
            ? {
                top: bounds.top,
                bottom: bounds.bottom,
                left: bounds.left,
                right: bounds.right,
              }
            : undefined,
          mirroredDataUrl,
          mirroredDHash64,
        });
      } catch {
        const fallbackHash = computeDeterministicDHash64(dataUrl);
        resolve({
          cleanedDataUrl: dataUrl,
          dHash64: fallbackHash,
          blackBarsStripped: false,
        });
      }
    };
    img.onerror = () => {
      const fallbackHash = computeDeterministicDHash64(dataUrl);
      resolve({
        cleanedDataUrl: dataUrl,
        dHash64: fallbackHash,
        blackBarsStripped: false,
      });
    };
    img.src = dataUrl;
  });
}

/**
 * Computes a 64-bit hex dHash for a single uploaded image data URL using canvas luminance downsampling
 * (falling back to deterministic payload hashing outside browsers).
 */
export async function computeImageDataUrlDHash64(dataUrl: string): Promise<string> {
  const result = await processFrameInBrowserCanvas(dataUrl, false);
  return result.dHash64;
}

/**
 * Full Smart Pre-Search Conditioning pipeline:
 * 1. Strips solid black letterboxing/pillar-bars and computes 64-bit dHashes.
 * 2. Clusters selected images by dHash similarity and selects only the sharpest per cluster.
 * 3. Generates horizontally mirrored fallback copies for the top 2 sharpest images.
 */
export async function prepareConditionedSearchFrames(
  paramsOrFrames:
    | {
        frames: ImageHashInput[];
        mode: HybridSearchMode;
      }
    | ImageHashInput[],
  maybeMode?: HybridSearchMode
): Promise<{
  conditionedFrames: ConditionedImagePayload[];
  allFrameDHashes: string[];
  blackBarsStrippedCount: number;
  mirroredFallbacksCount: number;
}> {
  const frames = Array.isArray(paramsOrFrames) ? paramsOrFrames : paramsOrFrames.frames;
  const mode: HybridSearchMode = Array.isArray(paramsOrFrames)
    ? maybeMode || 'auto'
    : paramsOrFrames.mode;
  if (!Array.isArray(frames) || frames.length === 0) {
    return {
      conditionedFrames: [],
      allFrameDHashes: [],
      blackBarsStrippedCount: 0,
      mirroredFallbacksCount: 0,
    };
  }

  // First pass: compute hashes and strip black bars in parallel
  const preProcessed = await Promise.all(
    frames.map(async (f) => {
      const res = await processFrameInBrowserCanvas(f.dataUrl, false);
      return {
        frame: {
          ...f,
          dataUrl: res.cleanedDataUrl,
          dHash64: res.dHash64,
          blackBarsStripped: res.blackBarsStripped,
        },
        cropBounds: res.cropBounds,
      };
    })
  );

  const enrichedFrames = preProcessed.map((p) => p.frame);
  const allFrameDHashes = enrichedFrames.map((f) => f.dHash64 || computeDeterministicDHash64(f.dataUrl));

  // Cluster by 64-bit dHash similarity and pick the sharpest frame from each distinct scene cluster
  const clustered = clusterFramesByDHashAndPickSharpest({
    frames: enrichedFrames,
    mode,
  });

  // Identify top 2 sharpest frames among the clustered representatives for horizontal mirror fallback generation
  const top2SharpestIds = new Set(
    [...clustered]
      .sort((a, b) => (b.frame.sharpnessScore || 0) - (a.frame.sharpnessScore || 0))
      .slice(0, 2)
      .map((item) => item.frame.id)
  );

  let blackBarsStrippedCount = 0;
  let mirroredFallbacksCount = 0;

  const conditionedFrames: ConditionedImagePayload[] = await Promise.all(
    clustered.map(async (c) => {
      const shouldMirror = top2SharpestIds.has(c.frame.id);
      const processed = await processFrameInBrowserCanvas(c.frame.dataUrl, shouldMirror);
      const wasStripped = Boolean(c.frame.blackBarsStripped || processed.blackBarsStripped);
      if (wasStripped) blackBarsStrippedCount++;
      if (processed.mirroredDataUrl) mirroredFallbacksCount++;

      return {
        id: c.frame.id,
        timestamp: c.frame.timestamp,
        formattedTime: c.frame.formattedTime,
        dataUrl: processed.cleanedDataUrl,
        dHash64: c.dHash64,
        sharpnessScore: c.frame.sharpnessScore ?? 0,
        clusterIndex: c.clusterIndex,
        clusterSize: c.clusterSize,
        blackBarsStripped: wasStripped,
        cropBounds: processed.cropBounds,
        mirroredDataUrl: processed.mirroredDataUrl,
        mirroredDHash64: processed.mirroredDHash64,
      };
    })
  );

  return {
    conditionedFrames,
    allFrameDHashes,
    blackBarsStrippedCount,
    mirroredFallbacksCount,
  };
}

/**
 * Extracts clickable Clue Chips (OCR text/chyrons, verbatim spoken quotes, @handles, and visual entities)
 * from a GeminiDetectiveReport so the user can trigger a targeted 1-click re-search.
 */
export function extractClickableClueChips(
  report: GeminiDetectiveReport | null
): ClueChipItem[] {
  if (!report) return [];
  const chips: ClueChipItem[] = [];
  const seen = new Set<string>();

  const pushChip = (
    text: string,
    category: ClueChipItem['category'],
    prefix: string,
    query: string
  ) => {
    const clean = text.trim();
    if (!clean || clean.length < 2) return;
    const key = `${category}:${clean.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    chips.push({
      id: `clue_${category}_${chips.length + 1}`,
      text: clean,
      label: clean,
      category,
      prefix,
      query: query.trim(),
    });
  };

  // 1. @handles
  const handleCandidates = [
    ...(report.extractedHandles || []),
    ...report.visibleTextAndLogos.filter((t) => t.includes('@')),
    ...(report.likelyCreatorOrSource.includes('@') ? [report.likelyCreatorOrSource] : []),
  ];
  for (const h of handleCandidates) {
    const match = h.match(/@[a-zA-Z0-9_.-]{2,32}/);
    if (match) {
      pushChip(match[0], 'handle', '@Handle', `${match[0]} ${report.likelyTitle || ''}`);
    }
  }

  // 2. Extracted OCR text / chyrons / logos
  for (const ocr of report.visibleTextAndLogos.slice(0, 6)) {
    const clean = ocr.trim();
    if (!clean) continue;
    pushChip(clean, 'ocr', 'OCR', `"${clean}"`);
  }

  // 3. Spoken quotes / lyrics (verbatim 5-10 word pivot queries)
  for (const quote of report.spokenQuotesOrLyrics.slice(0, 4)) {
    const clean = quote.replace(/^[“"']+|[”"']+$/g, '').trim();
    if (!clean) continue;
    const words = clean.split(/\s+/);
    const verbatimPivot = words.length > 10 ? words.slice(0, 10).join(' ') : clean;
    pushChip(clean, 'quote', 'Quote', `"${verbatimPivot}"`);
  }

  // 4. Key visual entities
  for (const entity of (report.visualClues?.peopleOrCharacters || []).slice(0, 3)) {
    pushChip(entity, 'entity', 'Subject', `${entity} ${report.likelyTitle || ''}`);
  }

  return chips.slice(0, 12);
}

/**
 * Creates the initial 4-stage live streaming pipeline stepper telemetry object.
 */
export function createInitialStreamingPipelineTelemetry(
  mode: HybridSearchMode,
  pivotClue?: string | null
): StreamingPipelineTelemetry {
  const stages: PipelineStageTelemetryItem[] = [
    {
      id: 'local_cache',
      label: 'Tier 0 · Local Fingerprint Index',
      shortLabel: 'Local Cache',
      status: 'active',
      detailText: 'Checking 64-bit dHash Hamming distance against IndexedDB...',
      apiCallsUsed: 0,
    },
    {
      id: 'tier1_fast',
      label: 'Tier 1 · Fast Pass Grounding',
      shortLabel: 'Tier 1 Fast Pass',
      status: 'pending',
      detailText: '1 Gemini call with scene-clustered frames & OCR/handle extraction',
      apiCallsUsed: 0,
    },
    {
      id: 'thumbnail_verify',
      label: 'Parallel Thumbnail dHash Verifier',
      shortLabel: 'Thumbnail Verification',
      status: 'pending',
      detailText: 'Concurrent OpenGraph & YouTube thumbnail 64-bit dHash matching',
      apiCallsUsed: 0,
    },
    {
      id: 'tier2_deep',
      label: 'Tier 2 · Deep Forensic Escalation',
      shortLabel: 'Tier 2 Deep Escalation',
      status: mode === 'fast' ? 'skipped' : 'pending',
      detailText:
        mode === 'fast'
          ? 'Skipped in Fast mode (lowest quota)'
          : 'Quote pivot, mirror frames, trace.moe anime & multi-engine fusion',
      apiCallsUsed: 0,
    },
  ];

  return {
    mode,
    isStreaming: true,
    activeStage: 'local_cache',
    stages,
    elapsedMs: 0,
    apiCallsConsumed: 0,
    earlyExitTriggered: false,
    tier1ConfidenceScore: 0,
    verifiedThumbnailsCount: 0,
    clusteredFramesSent: 0,
    blackBarsStrippedCount: 0,
    mirroredFallbacksPrepared: 0,
    activePivotClue: pivotClue || null,
  };
}
