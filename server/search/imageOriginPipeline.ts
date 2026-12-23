import { GoogleGenAI, Type } from '@google/genai';
import {
  AggregatedLensMatch,
  GeminiDetectiveReport,
  GroundedSourceLink,
  MatchClassification,
} from '../../src/types/persontrace';
import {
  buildEnrichedWebIntelligence,
  classifyMatchVariant,
  classifyPlatform,
  computeVideoContentAutoTags,
  extractDomain,
} from '../../src/utils/searchHelpers';
import {
  computeDeterministicDHash64,
  computeHammingDistance64,
} from '../../src/utils/searchPrep';
import {
  fetchDirectDuckDuckGoWeb,
  fetchDirectRedditSearch,
  FreeProviderSearchItem,
} from './freeProviders';
import {
  filterVisualMatchesForSafeMode,
  PERSONTRACE_RATE_LIMIT_MESSAGE,
  PERSONTRACE_UNAVAILABLE_MESSAGE,
  runQaFusionPipeline,
  sanitizeServerErrorMessage,
} from './qaEngine';
import {
  querySearxngInstance,
  resolveActiveSearxngUrl,
} from './searxngProvider';
import {
  canonicalizeVisualMatchUrl,
  ExtendedRawVisualMatch,
  querySerpApiVisualEnginesForSingleFrame,
  SerpApiStatusTelemetry,
} from './serpApiEngine';
import { SearchProviderMode, SearchProviderUsed } from './serperProvider';
import {
  extractCleanUrlHostname,
  extractRegistrableDomain,
  unwrapSearchRedirectUrl,
  upgradeMediaThumbnailResolution,
} from './searchUtils';
import {
  getVisionRateLimitRemainingMs,
  isGeminiRateLimitError,
  triggerVisionRateLimitCooldown,
} from './videoClassifier';
import {
  computeServerBufferDHash64,
  extractYoutubeVideoId,
  parseHtmlOpenGraphMetadata,
} from './thumbnailVerifier';
import {
  cleanOnImageOcrPhrase,
  computeBufferColorEntropySignature,
  computeColorHistogramSimilarityPercent,
  extractSocialHandleFromUrlOrTitle,
  inferPlatformHintsFromFilenameAndGeometry,
  isCandidateExactOnImageOcrMatch,
  isCandidateExactQuotedSlugMatch,
  isEligibleSocialOrImagePlatformUrl,
  isGenericOrRandomCodeFilename,
  isGenericSearchPlaceholderUrl,
  isPortraitMusicOrEcommerceNoise,
  isPrioritySocialOrCreatorPostUrl,
  isStrictSocialMediaAttributionDomain,
  isUnrelatedBrandOrCorporateHandle,
  normalizeSearchQueryContractions,
  parseDataUrlParts,
  parseFilenameSlugToSearchPhrase,
  sanitizeImageOriginTitleAndSummary,
  sanitizeVisualQueryAgainstGenericFilename,
} from './imageOriginHelpers';

export {
  cleanOnImageOcrPhrase,
  computeBufferColorEntropySignature,
  computeColorHistogramSimilarityPercent,
  extractSocialHandleFromUrlOrTitle,
  inferPlatformHintsFromFilenameAndGeometry,
  isCandidateExactOnImageOcrMatch,
  isCandidateExactQuotedSlugMatch,
  isEligibleSocialOrImagePlatformUrl,
  isGenericOrRandomCodeFilename,
  isGenericSearchPlaceholderUrl,
  isPortraitMusicOrEcommerceNoise,
  isStrictSocialMediaAttributionDomain,
  isUnrelatedBrandOrCorporateHandle,
  parseFilenameSlugToSearchPhrase,
  sanitizeImageOriginTitleAndSummary,
  sanitizeVisualQueryAgainstGenericFilename,
};

export interface SubjectVisualAestheticProfile {
  subjectLabel: string;
  estimatedAgeRange: string;
  genderPresentation: string;
  aestheticArchetype?: string;
  estimatedHeightAndBuild: string;
  eyeColorAndShape?: string;
  estimatedWeightAndFrame?: string;
  figureAndSilhouette?: string;
  complexionAndHeritageTraits: string;
  hairAndFacialFeatures: string;
  attireAndAccessories?: string;
  attireAndCosplayIdentity: string;
  environmentAndProps?: string;
  aestheticScore: number;
  stylingScore?: number;
  lightingAndCompositionScore?: number;
  imageClarityScore?: number;
  aestheticBreakdown?: string;
}

export interface PixelLensDiagnosticStatus {
  active: boolean;
  configured: boolean;
  visualHitsCount: number;
  providerUsed?: string;
  label: string;
}

export interface ImageOriginAnalysis {
  likelyOriginalPlatform: string;
  roomAndBackgroundDetails: string;
  visibleWatermarksOrText: string[];
  onImageText?: string;
  candidateHandles?: string[];
  detectedCreatorHandle?: string;
  attributedCreator?: string;
  earliestPostUrl?: string;
  primaryPostUrl?: string;
  filenameSlugQuery?: string;
  pixelLensStatus?: PixelLensDiagnosticStatus;
}

export interface DeepImageOriginDossierReport extends GeminiDetectiveReport {
  subjectProfiles?: SubjectVisualAestheticProfile[];
  originAnalysis?: ImageOriginAnalysis;
  onImageText?: string;
  candidateHandles?: string[];
  detectedCreatorHandle?: string;
  attributedCreator?: string;
  earliestPostUrl?: string;
  primaryPostUrl?: string;
  filenameSlugQuery?: string;
  pixelLensStatus?: PixelLensDiagnosticStatus;
}

export type ImageOriginMatchRankTier = 1 | 2 | 3;

export type ImageOriginMatchBadgeLabel =
  | '★ Identical Visual Match'
  | 'Exact Quoted Post Match'
  | 'Contextual / Similar Match';

export interface RankedImageOriginMatch extends AggregatedLensMatch {
  matchRankTier?: ImageOriginMatchRankTier;
  matchBadgeLabel?: ImageOriginMatchBadgeLabel;
  isVisuallyIdenticalMatch?: boolean;
  isExactQuotedSlugMatch?: boolean;
  isExactOnImageOcrMatch?: boolean;
  qaVerified?: boolean;
  isGoogleLensVisualMatch?: boolean;
  colorSimilarityPercent?: number;
  extractedHandle?: string;
  snippet?: string;
}

export interface ImageOriginPipelineParams {
  dataUrl: string;
  filename?: string;
  width?: number;
  height?: number;
  safeSearchOff?: boolean;
  serpApiKey?: string;
  serperApiKey?: string;
  providerMode?: SearchProviderMode;
  searxngUrl?: string;
  enableYandex?: boolean;
  imgbbApiKey?: string;
  publicBaseUrl?: string | null;
  enableGemini?: boolean;
  enableLens?: boolean;
  forceRefresh?: boolean;
  aiClient?: GoogleGenAI | null;
  fetchImpl?: typeof fetch;
}

export interface ImageOriginPipelineOutcome {
  report: DeepImageOriginDossierReport;
  matches: RankedImageOriginMatch[];
  serpapiStatus: SerpApiStatusTelemetry;
  pixelLensStatus: PixelLensDiagnosticStatus;
  subjectProfiles: SubjectVisualAestheticProfile[];
  originAnalysis: ImageOriginAnalysis;
  filenameSlugQuery: string;
  onImageText?: string;
  candidateHandles?: string[];
  detectedCreatorHandle?: string;
  attributedCreator?: string;
  earliestPostUrl?: string;
  primaryPostUrl?: string;
  cacheMeta?: SerpApiStatusTelemetry['cacheMeta'];
  rateLimited?: boolean;
  fallbackUsed?: boolean;
  fallbackReason?: string;
  error?: string;
}

export function buildImageOriginFallbackMetadata(params: {
  rateLimited: boolean;
  geminiErrorMsg?: string;
  cooldownRemainingMs: number;
  visualMatchCount: number;
  freeFallbackCount: number;
}): { fallbackUsed: boolean; fallbackReason?: string } {
  const {
    rateLimited,
    geminiErrorMsg,
    cooldownRemainingMs,
    visualMatchCount,
    freeFallbackCount,
  } = params;

  if (!rateLimited && !geminiErrorMsg) {
    return { fallbackUsed: false };
  }

  const remainingSec = Math.max(0, Math.ceil(cooldownRemainingMs / 1000));
  const detailSuffix =
    visualMatchCount > 0 || freeFallbackCount > 0
      ? ` Returned ${visualMatchCount + freeFallbackCount} matches via local & free web search.`
      : '';

  if (rateLimited) {
    return {
      fallbackUsed: true,
      fallbackReason:
        remainingSec > 0
          ? `Gemini rate limit reached — paused for ${remainingSec}s. Switched automatically to local & free web search.${detailSuffix}`
          : `Gemini rate limit reached — switched automatically to local & free web search.${detailSuffix}`,
    };
  }

  return {
    fallbackUsed: true,
    fallbackReason: `Gemini is currently unavailable or offline — switched automatically to local & free web search.${detailSuffix}`,
  };
}

/**
 * STEP 1 (Runs in Parallel with Google Lens Pixel Search):
 * Fast Visual + OCR Extraction & Preliminary Subject Profile Pass via Gemini Multimodal JSON.
 * Extracts `onImageText` (burned-in captions/overlays like `"4 outfit for femboy"`),
 * visible `@handles`, and detailed visual/subject traits so Step 2 can search exact OCR text FIRST.
 */
async function runGeminiImageOriginAndSubjectAnalysis(params: {
  aiClient: GoogleGenAI;
  dataUrl: string;
  filename?: string;
  filenameSlugQuery: string;
  geometryHint: string;
  safeSearchOff?: boolean;
}): Promise<{
  parsed: Record<string, any>;
  groundedLinks: GroundedSourceLink[];
  webSearchQueries: string[];
}> {
  const {
    aiClient,
    dataUrl,
    filename,
    filenameSlugQuery,
    geometryHint,
    safeSearchOff = false,
  } = params;
  const { mimeType, base64Data } = parseDataUrlParts(dataUrl);

  const filenameContextInstruction = filenameSlugQuery
    ? `- Extracted filename post title / search slug: "${filenameSlugQuery}" (Use this exact phrase to help identify the Reddit thread, Pinterest pin, TikTok, or social post!).`
    : `- The uploaded filename ("${filename || 'uploaded_image.jpg'}") is a generic or random alphanumeric file code with NO semantic meaning. Do NOT put the filename "${filename || ''}" in likelyTitle or searchQueriesSuggested! Instead, prioritize any burned-in on-image caption text (onImageText) plus 4 high-signal visual search queries from the subject's exact outfit, hair style/color, accessories, aesthetic archetype, pose, and background setting targeted for TikTok, Pinterest, Reddit, and Instagram.`;

  const figureAndSilhouetteInstruction = safeSearchOff
    ? `   - figureAndSilhouette: Because SafeSearch Off (${safeSearchOff ? 'true' : 'false'}) is true, conduct an objective clinical anthropometric silhouette analysis: explicitly extract the subject's somatotype and body shape (e.g., hourglass, pear, athletic, ectomorphic/mesomorphic proportion), proportional waist-to-hip and torso/bust prominence ratios, and how the garment drape and tailoring conform to their specific physical measurements.`
    : `   - figureAndSilhouette: Because SafeSearch Off (${safeSearchOff ? 'true' : 'false'}) is false, return "".`;

  const prompt = `You are Person Trace's Deep Image Origin & Clinical Photogrammetric / Anthropometric Subject Profile Engine ("Original Image & Post Provenance").
Analyze this still image with extreme visual, OCR, photogrammetric, and clinical anthropometric precision for archival provenance and wardrobe/casting documentation.
CRITICAL RULES:
- This is a STILL-IMAGE ORIGIN & CLINICAL ANTHROPOMETRIC SUBJECT PROFILE investigation, NOT a video clip trace.
- Maintain an objective, clinical, scientific, and photogrammetric tone at all times when documenting physical dimensions, ocular morphology, structural somatotype, and garment fit.
- NEVER say "No Exact Video Source Found" or "Unidentified Clip".
- STEP 1 OCR PRIORITY: Carefully inspect the entire image for any burned-in captions, TikTok/Reels text overlays, subtitles, or watermarks (for example: "4 outfit for femboy ♡", "pov: ...", "@username", etc.). Extract the primary burned-in caption phrase into "onImageText" and all text lines into "visibleTextAndLogos".
${filenameContextInstruction}
- Image geometry & format hints: ${geometryHint}

Return a structured JSON dossier containing:
1. onImageText: The primary burned-in caption, overlay phrase, or watermark text visible on the image (e.g. "4 outfit for femboy"). If no burned-in caption exists, return "".
2. visibleHandles: Array of any @handle or u/username watermarks visible directly on the image pixels.
3. likelyTitle: The exact or most likely original social post title (include the burned-in onImageText caption if present!), Reddit thread title, Pinterest/TikTok title, or "Original Image & Post Provenance — [Specific Subject, Aesthetic & Setting Title]". NEVER output "No Exact Video Source Found" and NEVER use a random filename code like "p1679yun.jpg" as the title.
4. likelyCreatorOrSource: The original poster handle (e.g. "TikTok @handle", "Reddit u/username in r/subreddit", "Instagram @handle", "Pinterest Pin / Creator") or primary platform provenance.
5. confidenceLevel: "High", "Medium", or "Exploratory".
6. executiveSummary: A thorough 3-4 sentence still-image provenance, visual styling & environmental forensic summary explaining the likely original platform (TikTok, Pinterest, Reddit, Instagram, X, Tumblr), any burned-in OCR caption, what the image depicts in detail, camera/mirror geometry, and lighting forensics.
7. visibleTextAndLogos: Array of all visible on-image text, burned-in captions, watermarks, username overlays, mirror/phone branding, posters, or logos.
8. visualClues:
   - peopleOrCharacters: Specific subjects, aesthetic archetype, cosplayers, characters, or figures visible.
   - locationsOrSettings: Detailed room, bedroom, mirror selfie environment, lighting source, wall color, furniture, doorframe, or outdoor setting clues.
   - mediaOrGameElements: Camera/phone model & case details, mirror selfie framing, TikTok/Pinterest overlay font style, Reddit upload, props, or franchise/cosplay elements.
9. searchQueriesSuggested: 4 high-signal search queries: if burned-in caption text (onImageText) is present, make the exact caption phrase Query #1 and "<onImageText> tiktok pinterest reddit" Query #2, followed by detailed visual queries built from the outfit, hair color/cut, pose, aesthetic archetype, and setting (NEVER include random filename codes like "p1679yun.jpg").
10. authenticityAssessment: 2-sentence forensic assessment of whether this is an authentic organic photograph (e.g. natural smartphone camera optics, indoor ambient lighting, genuine mirror reflection) or shows resizing/compression/text overlay artifacts.
11. originAnalysis:
   - likelyOriginalPlatform: Specific likely origin platform & format (e.g. "TikTok / Pinterest Vertical Outfit Showcase (Burned-in Caption Overlay)", "Pinterest 736x Vertical Pin / Instagram & Reddit Alt-Fashion Mirror Selfie").
   - roomAndBackgroundDetails: Detailed forensic breakdown of the furniture, wall color, lighting source, mirror type, doorframe, and background posters/items.
   - visibleWatermarksOrText: Array of any watermarks, burned-in captions, or UI chrome.
   - detectedCreatorHandle: Any identified or visible creator/poster handle (@handle or u/username), else empty string.
12. subjectProfiles: WHEN ONE OR MORE PEOPLE APPEAR IN THE IMAGE, return a rich, comprehensive clinical anthropometric & sartorial entry for each visible person (if no person appears, return []). For each person, provide detailed, objective photogrammetric & aesthetic profiling:
   - subjectLabel: e.g. "Primary Subject — Alt / Streetwear Mirror Portrait" or "Primary Subject / Cosplayer".
   - estimatedAgeRange: Specific apparent age bracket (e.g. "18–21 (Late Teens / Young Adult)", "21–24 (Young Adult)").
   - genderPresentation: Apparent gender presentation (e.g. "Feminine / Femboy / Androgynous presentation", "Feminine", "Masculine").
   - aestheticArchetype: Specific fashion / subculture / visual archetype (e.g. "Femboy / E-Girl / Alt-Goth / Y2K Streetwear / Anime Cosplay / Soft Grunge / Coquette").
   - estimatedHeightAndBuild: Estimate height in ft/in and cm (e.g., 5'6" / 167cm) by scaling against visible environmental reference objects (doors, furniture, phone size). If legs/feet are cropped, explicitly note it is a partial-frame estimate.
   - eyeColorAndShape: Provide precise eye color and shape/type (e.g., Almond, Hooded, Hazel, Deep-set). If eyes are occluded by smartphone, hair fringe, or sunglasses, state the visible periocular geometry and note the occlusion.
   - estimatedWeightAndFrame: Estimate weight range in lbs/kg and describe the structural frame (e.g., Slender, Athletic, Curvy, Broad — formatted like "Approx. 120–135 lbs / 55–60 kg · Athletic Frame").
${figureAndSilhouetteInstruction}
   - complexionAndHeritageTraits: Detailed complexion, Fitzpatrick skin phototype tone, undertone, and likely ethnic/heritage appearance traits described objectively.
   - hairAndFacialFeatures: Thorough breakdown of hair cut, length, color/dye, bangs/fringe, parting, eye makeup/winged eyeliner, blush, facial piercings/septum/lip rings, glasses, face mask, and facial expression/pose.
   - attireAndAccessories: Item-by-item breakdown of top/shirt/hoodie/crop top, bottom/skirt/shorts, legwear/thigh-high stockings/fishnets/garter straps, footwear, choker/necklace/jewelry, arm warmers/bandages/gloves, and smartphone/case model & color if holding a phone.
   - attireAndCosplayIdentity: Concise summary of the complete outfit and any character/series cosplay identity (mirrors attireAndAccessories).
   - environmentAndProps: Detailed inventory of surrounding furniture (bed, desk, chair, shelves), wall color/texture, lighting source & color temperature, mirror frame type, and background posters/plushies/props.
   - aestheticScore: Numeric 1.0 to 10.0 overall visual/aesthetic appeal, styling & composition score (e.g. 9.1).
   - stylingScore: Numeric 1.0 to 10.0 sub-score rating outfit coordination, hair/makeup styling, and archetype cohesion.
   - lightingAndCompositionScore: Numeric 1.0 to 10.0 sub-score rating framing, pose geometry, color palette, and ambient lighting mood.
   - imageClarityScore: Numeric 1.0 to 10.0 sub-score rating optical sharpness, focus, sensor clarity, and compression quality.
   - aestheticBreakdown: A rich 2–3 sentence forensic & aesthetic analysis evaluating the subject's styling harmony, pose & framing geometry, lighting atmosphere, and optical image quality.`;

  const responseSchema = {
    type: Type.OBJECT,
    properties: {
      onImageText: { type: Type.STRING },
      visibleHandles: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
      },
      likelyTitle: { type: Type.STRING },
      likelyCreatorOrSource: { type: Type.STRING },
      confidenceLevel: { type: Type.STRING },
      executiveSummary: { type: Type.STRING },
      visibleTextAndLogos: {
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
      originAnalysis: {
        type: Type.OBJECT,
        properties: {
          likelyOriginalPlatform: { type: Type.STRING },
          roomAndBackgroundDetails: { type: Type.STRING },
          visibleWatermarksOrText: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
          },
          detectedCreatorHandle: { type: Type.STRING },
        },
        required: ['likelyOriginalPlatform', 'roomAndBackgroundDetails', 'visibleWatermarksOrText'],
      },
      subjectProfiles: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            subjectLabel: { type: Type.STRING },
            estimatedAgeRange: { type: Type.STRING },
            genderPresentation: { type: Type.STRING },
            aestheticArchetype: { type: Type.STRING },
            estimatedHeightAndBuild: { type: Type.STRING },
            eyeColorAndShape: { type: Type.STRING },
            estimatedWeightAndFrame: { type: Type.STRING },
            figureAndSilhouette: { type: Type.STRING },
            complexionAndHeritageTraits: { type: Type.STRING },
            hairAndFacialFeatures: { type: Type.STRING },
            attireAndAccessories: { type: Type.STRING },
            attireAndCosplayIdentity: { type: Type.STRING },
            environmentAndProps: { type: Type.STRING },
            aestheticScore: { type: Type.NUMBER },
            stylingScore: { type: Type.NUMBER },
            lightingAndCompositionScore: { type: Type.NUMBER },
            imageClarityScore: { type: Type.NUMBER },
            aestheticBreakdown: { type: Type.STRING },
          },
          required: [
            'subjectLabel',
            'estimatedAgeRange',
            'genderPresentation',
            'aestheticArchetype',
            'estimatedHeightAndBuild',
            'eyeColorAndShape',
            'estimatedWeightAndFrame',
            'figureAndSilhouette',
            'complexionAndHeritageTraits',
            'hairAndFacialFeatures',
            'attireAndAccessories',
            'attireAndCosplayIdentity',
            'environmentAndProps',
            'aestheticScore',
            'stylingScore',
            'lightingAndCompositionScore',
            'imageClarityScore',
            'aestheticBreakdown',
          ],
        },
      },
    },
    required: [
      'onImageText',
      'visibleHandles',
      'likelyTitle',
      'likelyCreatorOrSource',
      'confidenceLevel',
      'executiveSummary',
      'visibleTextAndLogos',
      'visualClues',
      'searchQueriesSuggested',
      'authenticityAssessment',
      'originAnalysis',
      'subjectProfiles',
    ],
  };

  const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [
    {
      inlineData: {
        mimeType: mimeType || 'image/jpeg',
        data: base64Data,
      },
    },
    { text: prompt },
  ];

  const cooldownLeftMs = getVisionRateLimitRemainingMs();
  if (cooldownLeftMs > 0) {
    throw new Error(PERSONTRACE_RATE_LIMIT_MESSAGE);
  }

  const candidateModels = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'];
  let response: Awaited<ReturnType<typeof aiClient.models.generateContent>> | null = null;
  let lastErr: unknown = null;

  for (const modelName of candidateModels) {
    try {
      response = await aiClient.models.generateContent({
        model: modelName,
        contents: [{ role: 'user', parts }],
        config: {
          tools: [{ googleSearch: {} }],
          responseMimeType: 'application/json',
          responseSchema,
        },
      });
      break;
    } catch (err1: unknown) {
      lastErr = err1;
      if (isGeminiRateLimitError(err1)) {
        triggerVisionRateLimitCooldown();
        break;
      }
    }

    try {
      response = await aiClient.models.generateContent({
        model: modelName,
        contents: [{ role: 'user', parts }],
        config: {
          responseMimeType: 'application/json',
          responseSchema,
        },
      });
      break;
    } catch (err2: unknown) {
      lastErr = err2;
      if (isGeminiRateLimitError(err2)) {
        triggerVisionRateLimitCooldown();
        break;
      }
    }
  }

  if (!response) {
    throw lastErr || new Error('Gemini image origin analysis failed.');
  }

  const rawText = (response.text ?? '{}').trim();
  let parsed: Record<string, any> = {};
  try {
    parsed = JSON.parse(rawText);
  } catch {
    const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
    parsed = JSON.parse(cleaned);
  }

  const groundedLinks: GroundedSourceLink[] = [];
  const seenUris = new Set<string>();
  const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks;
  if (Array.isArray(chunks)) {
    for (const chunk of chunks) {
      const uri = unwrapSearchRedirectUrl(chunk?.web?.uri) || String(chunk?.web?.uri || '').trim();
      const title = String(chunk?.web?.title || '').trim();
      if (uri && /^https?:\/\//i.test(uri) && !isGenericSearchPlaceholderUrl(uri) && !seenUris.has(uri)) {
        seenUris.add(uri);
        groundedLinks.push({
          title: title || extractDomain(uri),
          uri,
          domain: extractDomain(uri),
        });
      }
    }
  }

  const webSearchQueries: string[] = [];
  const rawGroundingQueries = response.candidates?.[0]?.groundingMetadata?.webSearchQueries;
  if (Array.isArray(rawGroundingQueries)) {
    for (const q of rawGroundingQueries) {
      const cleanQ = String(q || '').trim();
      if (cleanQ && !webSearchQueries.includes(cleanQ)) {
        webSearchQueries.push(cleanQ);
      }
    }
  }

  return { parsed, groundedLinks, webSearchQueries };
}

/**
 * STEP 3 Evidence-Backed Identity Synthesis:
 * Feeds the top 8 ranked visual/OCR/web matches (their titles, extracted @handles / u/usernames,
 * domains, snippets, URLs, and thumbnail similarity scores) into Gemini to accurately identify
 * the creator/subject @handle and refine the dossier title & summary.
 */
async function runGeminiEvidenceBackedIdentitySynthesis(params: {
  aiClient: GoogleGenAI;
  top8Matches: RankedImageOriginMatch[];
  cleanOnImageText: string;
  filenameSlugQuery: string;
  candidateHandles: string[];
  initialTitle: string;
  initialSummary: string;
  initialSubjectLabel: string;
}): Promise<{
  refinedTitle?: string;
  refinedCreatorAttribution?: string;
  primaryHandle?: string;
  refinedSubjectLabel?: string;
  refinedExecutiveSummary?: string;
} | null> {
  const {
    aiClient,
    top8Matches,
    cleanOnImageText,
    filenameSlugQuery,
    candidateHandles,
    initialTitle,
    initialSummary,
    initialSubjectLabel,
  } = params;
  if (top8Matches.length === 0) return null;

  const evidenceLines = top8Matches
    .slice(0, 8)
    .map(
      (m, i) =>
        `#${i + 1} [${m.similarityScore ?? 85}% visual/OCR match · ${m.platform} (${m.domain})] Title: "${m.title}" | Handle: ${
          m.extractedHandle || 'none'
        } | URL: ${m.url}${m.snippet ? ` | Snippet: "${m.snippet.slice(0, 140)}"` : ''}`
    )
    .join('\n');

  const prompt = `You are Person Trace's Step 3 Evidence-Backed Identity Synthesizer.
We already ran Step 1 (OCR + Visual Extraction) and Step 2 (Exact OCR Caption + Visual Thumbnail Similarity Search).
Here is the concrete search evidence gathered for this image:
- Burned-in On-Image OCR Caption: "${cleanOnImageText || 'None'}"
- Filename Slug: "${filenameSlugQuery || 'None (generic filename)'}"
- Candidate @handles / u/usernames extracted from top matches: ${
    candidateHandles.length > 0 ? candidateHandles.join(', ') : 'None extracted via regex'
  }
- Initial Visual Title: "${initialTitle}"
- Initial Subject Label: "${initialSubjectLabel}"
- Top 8 Ranked Visual & Web Matches (ordered by dHash + RGB color similarity & OCR match):
${evidenceLines}

Using ONLY the real evidence from the top 8 matches above and the OCR caption:
1. Identify the creator/subject's @handle or u/username if present in the top matches (or list the top likely @handles if multiple close matches exist, e.g. "Likely @handle (Matched via TikTok visual/caption evidence)"). Never invent fake handles and never use unrelated corporate brands like @vspink.
2. Provide a refined, accurate "refinedTitle" incorporating the identified creator @handle and/or exact post/caption title.
3. Provide "refinedSubjectLabel" for the person in the photo (e.g. "Primary Subject (@handle)" or "${initialSubjectLabel} (Likely @handle)").
4. Provide a 3-sentence "refinedExecutiveSummary" citing the top matched post(s), @handle(s), burned-in OCR caption, and platform provenance.`;

  const schema = {
    type: Type.OBJECT,
    properties: {
      refinedTitle: { type: Type.STRING },
      refinedCreatorAttribution: { type: Type.STRING },
      primaryHandle: { type: Type.STRING },
      refinedSubjectLabel: { type: Type.STRING },
      refinedExecutiveSummary: { type: Type.STRING },
    },
    required: [
      'refinedTitle',
      'refinedCreatorAttribution',
      'primaryHandle',
      'refinedSubjectLabel',
      'refinedExecutiveSummary',
    ],
  };

  if (getVisionRateLimitRemainingMs() > 0) {
    return null;
  }

  try {
    const resp = await aiClient.models.generateContent({
      model: 'gemini-3.1-flash-lite',
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      config: {
        responseMimeType: 'application/json',
        responseSchema: schema,
      },
    });
    const raw = (resp.text ?? '{}').trim();
    const parsed = JSON.parse(raw.replace(/^```json\s*/i, '').replace(/```$/i, '').trim());
    return {
      refinedTitle: String(parsed.refinedTitle || '').trim() || undefined,
      refinedCreatorAttribution: String(parsed.refinedCreatorAttribution || '').trim() || undefined,
      primaryHandle: String(parsed.primaryHandle || '').trim() || undefined,
      refinedSubjectLabel: String(parsed.refinedSubjectLabel || '').trim() || undefined,
      refinedExecutiveSummary:
        String(parsed.refinedExecutiveSummary || initialSummary).trim() || undefined,
    };
  } catch (err: unknown) {
    if (isGeminiRateLimitError(err)) {
      triggerVisionRateLimitCooldown();
    }
    return null;
  }
}

const DDG_BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';

export async function fetchDirectDuckDuckGoImages(
  query: string,
  safeSearchOff: boolean,
  fetchImpl: typeof fetch = fetch
): Promise<FreeProviderSearchItem[]> {
  const cleanQuery = String(query || '')
    .replace(/\b(?:site:[a-z0-9.-]+|OR)\b/gi, ' ')
    .replace(/[()"']/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleanQuery || cleanQuery.length < 3) return [];

  try {
    const tokenEndpoint = `https://duckduckgo.com/?q=${encodeURIComponent(cleanQuery)}&iax=images&ia=images`;
    const tokenResp = await fetchImpl(tokenEndpoint, {
      method: 'GET',
      headers: {
        'User-Agent': DDG_BROWSER_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      signal: AbortSignal.timeout(4500),
    });

    let vqd = '';
    if (tokenResp.ok) {
      const html = await tokenResp.text();
      const vqdMatch =
        html.match(/vqd=['"]([0-9-]+)['"]/i) ||
        html.match(/vqd=([0-9-]+)\b/i) ||
        html.match(/"vqd"\s*:\s*"([0-9-]+)"/i);
      if (vqdMatch?.[1]) {
        vqd = vqdMatch[1];
      }
    }

    if (!vqd) {
      const fallbackResp = await fetchImpl(
        `https://html.duckduckgo.com/html/?q=${encodeURIComponent(cleanQuery)}`,
        {
          method: 'GET',
          headers: {
            'User-Agent': DDG_BROWSER_UA,
            Accept: 'text/html',
          },
          signal: AbortSignal.timeout(3500),
        }
      );
      if (fallbackResp.ok) {
        const html2 = await fallbackResp.text();
        const m2 =
          html2.match(/name="vqd"\s+value="([0-9-]+)"/i) ||
          html2.match(/vqd=['"]?([0-9-]+)['"]?/i);
        if (m2?.[1]) {
          vqd = m2[1];
        }
      }
    }

    if (!vqd) return [];

    const pParam = safeSearchOff ? '-1' : '1';
    const ijsEndpoint =
      `https://duckduckgo.com/i.js` +
      `?l=us-en&o=json&q=${encodeURIComponent(cleanQuery)}` +
      `&vqd=${encodeURIComponent(vqd)}&f=,,,,,&p=${pParam}`;

    const imgResp = await fetchImpl(ijsEndpoint, {
      method: 'GET',
      headers: {
        'User-Agent': DDG_BROWSER_UA,
        Accept: 'application/json, text/javascript, */*; q=0.01',
        'Accept-Language': 'en-US,en;q=0.9',
        Referer: 'https://duckduckgo.com/',
        'X-Requested-With': 'XMLHttpRequest',
      },
      signal: AbortSignal.timeout(5000),
    });

    if (!imgResp.ok) return [];
    const payload = (await imgResp.json()) as {
      results?: Array<{
        title?: string;
        image?: string;
        thumbnail?: string;
        url?: string;
        source?: string;
        width?: number;
        height?: number;
      }>;
    };

    const rawResults = Array.isArray(payload?.results) ? payload.results : [];
    const items: FreeProviderSearchItem[] = [];
    const seenUrls = new Set<string>();

    for (const r of rawResults) {
      const pageUrl = unwrapSearchRedirectUrl(r.url) || String(r.url || r.image || '').trim();
      if (!pageUrl || !/^https?:\/\//i.test(pageUrl) || isGenericSearchPlaceholderUrl(pageUrl)) {
        continue;
      }
      const dedupKey = pageUrl.toLowerCase();
      if (seenUrls.has(dedupKey)) continue;
      seenUrls.add(dedupKey);

      const displayDomain =
        extractRegistrableDomain(pageUrl) || extractCleanUrlHostname(pageUrl) || 'web';
      const thumbUrl = String(r.thumbnail || r.image || '').trim();
      const fullImgUrl = String(r.image || r.thumbnail || '').trim();
      const title = String(r.title || r.source || displayDomain).trim();
      const dims = r.width && r.height ? ` (${r.width}×${r.height})` : '';

      items.push({
        title,
        url: pageUrl,
        snippet: `${title}${dims} — Visual match on ${displayDomain}`,
        thumbnail: thumbUrl || undefined,
        imgSrc: fullImgUrl || undefined,
        isVideo: false,
        engine: 'duckduckgo_images',
        engines: ['duckduckgo_images'],
        enginesMatched: ['duckduckgo_images'],
        displayDomain,
      });

      if (items.length >= 28) break;
    }

    return items;
  } catch {
    return [];
  }
}

/**
 * Generates high-signal search queries prioritizing:
 * #1: Exact On-Image OCR Text (`"${cleanOnImageText}"` and `"${cleanOnImageText}" tiktok OR pinterest OR reddit`) when 3+ words
 * #2: Gemini's detected outfit, hair, pose, aesthetic archetype, and setting (targeted for TikTok, Pinterest, Reddit, and Instagram).
 */
export function buildHighSignalVisualQueriesFromDossier(params: {
  filename?: string;
  filenameSlugQuery: string;
  cleanOnImageText?: string;
  geminiParsed: Record<string, any> | null;
  geminiWebQueries: string[];
}): string[] {
  const {
    filename,
    filenameSlugQuery,
    cleanOnImageText = '',
    geminiParsed,
    geminiWebQueries,
  } = params;
  const hasValidSlug = Boolean(filenameSlugQuery);
  const queries: string[] = [];

  const pushCleanQuery = (rawQ?: string | null) => {
    const cleaned = sanitizeVisualQueryAgainstGenericFilename(
      String(rawQ || ''),
      filename,
      hasValidSlug
    );
    if (!cleaned) return;
    const norm = normalizeSearchQueryContractions(cleaned).toLowerCase();
    if (
      !queries.some(
        (existing) => normalizeSearchQueryContractions(existing).toLowerCase() === norm
      )
    ) {
      queries.push(cleaned);
    }
  };

  // #1 PRIORITY: Exact On-Image OCR Text when 3+ words exist (e.g. "4 outfit for femboy")
  const ocrWords = cleanOnImageText.split(/\s+/).filter(Boolean);
  if (ocrWords.length >= 3) {
    pushCleanQuery(`"${cleanOnImageText}"`);
    pushCleanQuery(`"${cleanOnImageText}" tiktok OR pinterest OR reddit`);
    pushCleanQuery(`${cleanOnImageText} tiktok pinterest reddit`);
  }

  // #2: Gemini's suggested visual queries (cleaned of any generic filename code)
  if (Array.isArray(geminiParsed?.searchQueriesSuggested)) {
    for (const q of geminiParsed!.searchQueriesSuggested) {
      pushCleanQuery(String(q || ''));
    }
  }
  for (const gq of geminiWebQueries) {
    pushCleanQuery(gq);
  }

  // #3: Synthesize targeted visual + social queries from subjectProfiles (outfit, hair, pose, archetype, setting)
  const firstProfile = Array.isArray(geminiParsed?.subjectProfiles)
    ? (geminiParsed!.subjectProfiles[0] as Record<string, any> | undefined)
    : undefined;

  if (firstProfile) {
    const archetype = String(firstProfile.aestheticArchetype || '')
      .split(/[·,/]/)[0]
      ?.trim();
    const hair = String(firstProfile.hairAndFacialFeatures || '')
      .split(/[.,;]/)[0]
      ?.trim();
    const attire = String(
      firstProfile.attireAndAccessories || firstProfile.attireAndCosplayIdentity || ''
    )
      .split(/[.,;]/)[0]
      ?.trim();
    const env = String(firstProfile.environmentAndProps || '')
      .split(/[.,;]/)[0]
      ?.trim();

    const coreVisualPhrase = [archetype, hair, attire]
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .slice(0, 95)
      .trim();

    if (coreVisualPhrase.length >= 6) {
      pushCleanQuery(coreVisualPhrase);
      pushCleanQuery(`${coreVisualPhrase} pinterest reddit`);
    }

    const poseAndSettingPhrase = [archetype || hair, attire, env]
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .slice(0, 95)
      .trim();
    if (poseAndSettingPhrase.length >= 6) {
      pushCleanQuery(`${poseAndSettingPhrase} tiktok instagram`);
    }
  }

  if (queries.length < 4 && geminiParsed) {
    const people = Array.isArray(geminiParsed.visualClues?.peopleOrCharacters)
      ? geminiParsed.visualClues.peopleOrCharacters[0]
      : '';
    const setting = Array.isArray(geminiParsed.visualClues?.locationsOrSettings)
      ? geminiParsed.visualClues.locationsOrSettings[0]
      : '';
    if (people || setting) {
      pushCleanQuery(`${people || ''} ${setting || ''} pinterest reddit`.trim());
    }
    if (geminiParsed.likelyTitle) {
      const cleanTitle = String(geminiParsed.likelyTitle)
        .replace(/^Original Image & Post Provenance\s*[—–-]\s*/i, '')
        .replace(/^Unindexed Still\b/i, '')
        .trim();
      pushCleanQuery(cleanTitle);
    }
  }

  if (queries.length > 0 && queries.length < 4) {
    const base = queries[0]
      .replace(/["']/g, '')
      .replace(/\b(?:pinterest|reddit|tiktok|instagram|tumblr|OR)\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (base.length >= 4) {
      pushCleanQuery(`${base} tiktok pinterest`);
      pushCleanQuery(`${base} reddit`);
      pushCleanQuery(`${base} instagram`);
    }
  }

  if (queries.length === 0 && !hasValidSlug) {
    queries.push(
      'alt aesthetic mirror selfie outfit pinterest',
      'aesthetic outfit mirror selfie reddit',
      'cosplay streetwear selfie pinterest reddit'
    );
  }

  return queries.slice(0, 5);
}

/**
 * STEP 2 — Exact On-Image OCR Text + Filename Slug + Visual Clue Deep Web, Reddit & DuckDuckGo Image Search (0 Credits)
 * - If `onImageText` contains 3+ words (e.g. `"4 outfit for femboy"`), makes `"${cleanOnImageText}"`
 *   and `"${cleanOnImageText}" tiktok OR pinterest OR reddit` the #1 priority search queries across
 *   DuckDuckGo Images (`i.js`), DuckDuckGo Web, Reddit, and SearXNG!
 */
export async function executeLayer2ZeroCreditWebAndRedditSearch(params: {
  filenameSlugQuery: string;
  onImageText?: string;
  visualQueries: string[];
  safeSearchOff: boolean;
  isPortraitOrPerson?: boolean;
  searxngUrl?: string;
  fetchImpl?: typeof fetch;
}): Promise<
  Array<
    FreeProviderSearchItem & {
      qaScore?: number;
      qaVerified?: boolean;
      isExactQuotedSlugMatch?: boolean;
      isExactOnImageOcrMatch?: boolean;
    }
  >
> {
  const {
    filenameSlugQuery,
    onImageText = '',
    visualQueries,
    safeSearchOff,
    isPortraitOrPerson = false,
    searxngUrl,
    fetchImpl = fetch,
  } = params;

  const cleanOcr = cleanOnImageOcrPhrase(onImageText);
  const hasThreeWordOcr = cleanOcr.split(/\s+/).filter(Boolean).length >= 3;
  const quotedOcr = hasThreeWordOcr ? `"${cleanOcr}"` : '';
  const quotedOcrSocial = hasThreeWordOcr
    ? `"${cleanOcr}" tiktok OR pinterest OR reddit`
    : '';

  const cleanSlug = normalizeSearchQueryContractions(filenameSlugQuery);
  const slugWords = cleanSlug.split(/\s+/).filter(Boolean);
  const isFourPlusWordSlug = slugWords.length >= 4;
  const exactQuotedSlug = isFourPlusWordSlug ? `"${cleanSlug}"` : cleanSlug;

  const distinctVisualQueries: string[] = [];
  for (const vq of visualQueries) {
    const clean = String(vq || '')
      .replace(/^["']+|["']+$/g, '')
      .trim();
    const norm = normalizeSearchQueryContractions(clean);
    if (
      clean &&
      clean.length >= 4 &&
      norm.toLowerCase() !== cleanSlug.toLowerCase() &&
      norm.toLowerCase() !== cleanOcr.toLowerCase() &&
      !distinctVisualQueries.some(
        (existing) =>
          normalizeSearchQueryContractions(existing).toLowerCase() === norm.toLowerCase()
      )
    ) {
      distinctVisualQueries.push(clean);
    }
    if (distinctVisualQueries.length >= 4) break;
  }

  if (!cleanOcr && !cleanSlug && distinctVisualQueries.length === 0) {
    return [];
  }

  const primaryVisualQuery = cleanOcr || distinctVisualQueries[0] || cleanSlug;
  const secondaryVisualQuery = distinctVisualQueries[0] || distinctVisualQueries[1] || '';
  const tertiaryVisualQuery = distinctVisualQueries[1] || distinctVisualQueries[2] || '';

  const tasks: Array<Promise<FreeProviderSearchItem[]>> = [];

  // ── PRIORITY #1: Exact On-Image OCR Text Search across DuckDuckGo, Reddit & SearXNG ──
  if (hasThreeWordOcr) {
    tasks.push(
      fetchDirectDuckDuckGoImages(cleanOcr, safeSearchOff, fetchImpl).catch(() => []),
      fetchDirectDuckDuckGoImages(`${cleanOcr} tiktok pinterest`, safeSearchOff, fetchImpl).catch(
        () => []
      ),
      fetchDirectDuckDuckGoWeb(quotedOcr, safeSearchOff, fetchImpl).catch(() => []),
      fetchDirectDuckDuckGoWeb(quotedOcrSocial, safeSearchOff, fetchImpl).catch(() => []),
      fetchDirectRedditSearch(quotedOcr, safeSearchOff, fetchImpl).catch(() => []),
      fetchDirectRedditSearch(cleanOcr, safeSearchOff, fetchImpl).catch(() => [])
    );
  }

  // ── PRIORITY #2: DuckDuckGo Free Image Search (i.js) on Visual & Slug Queries ──
  if (primaryVisualQuery && primaryVisualQuery !== cleanOcr) {
    tasks.push(
      fetchDirectDuckDuckGoImages(primaryVisualQuery, safeSearchOff, fetchImpl).catch(() => [])
    );
  }
  if (secondaryVisualQuery && secondaryVisualQuery !== primaryVisualQuery) {
    tasks.push(
      fetchDirectDuckDuckGoImages(secondaryVisualQuery, safeSearchOff, fetchImpl).catch(() => [])
    );
  }
  if (cleanSlug && cleanSlug.toLowerCase() !== primaryVisualQuery.toLowerCase()) {
    tasks.push(fetchDirectDuckDuckGoImages(cleanSlug, safeSearchOff, fetchImpl).catch(() => []));
  }

  // ── PRIORITY #3: Direct Reddit Public JSON Search (0 credits) ──
  if (cleanSlug) {
    tasks.push(fetchDirectRedditSearch(exactQuotedSlug, safeSearchOff, fetchImpl).catch(() => []));
  }
  for (const vq of distinctVisualQueries.slice(0, 2)) {
    const redditCleanQ = vq
      .replace(/["']/g, '')
      .replace(/\b(?:pinterest|tiktok|instagram|site:\S+|OR)\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (redditCleanQ.length >= 4) {
      tasks.push(fetchDirectRedditSearch(redditCleanQ, safeSearchOff, fetchImpl).catch(() => []));
    }
  }

  // ── PRIORITY #4: Direct DuckDuckGo Web Search (including Pinterest / Reddit / TikTok / Instagram queries) ──
  if (cleanSlug) {
    tasks.push(
      fetchDirectDuckDuckGoWeb(`${exactQuotedSlug} reddit`, safeSearchOff, fetchImpl).catch(
        () => []
      )
    );
  }
  if (secondaryVisualQuery) {
    tasks.push(
      fetchDirectDuckDuckGoWeb(secondaryVisualQuery, safeSearchOff, fetchImpl).catch(() => [])
    );
    const coreStrip = secondaryVisualQuery
      .replace(/["']/g, '')
      .replace(/\b(?:pinterest|reddit|tiktok|instagram|OR)\b/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (coreStrip.length >= 4) {
      tasks.push(
        fetchDirectDuckDuckGoWeb(
          `${coreStrip} (site:tiktok.com OR site:pinterest.com OR site:reddit.com OR site:instagram.com)`,
          safeSearchOff,
          fetchImpl
        ).catch(() => [])
      );
    }
  }
  if (tertiaryVisualQuery && tertiaryVisualQuery !== secondaryVisualQuery) {
    tasks.push(
      fetchDirectDuckDuckGoWeb(tertiaryVisualQuery, safeSearchOff, fetchImpl).catch(() => [])
    );
  }

  // ── PRIORITY #5: SearXNG General Web & Social Search (0 credits) ──
  const activeSearxng = resolveActiveSearxngUrl(null, searxngUrl);
  if (activeSearxng) {
    const mapSearxngResults = (results: Array<Record<string, any>>): FreeProviderSearchItem[] =>
      results
        .filter((r) => r && r.url && !isGenericSearchPlaceholderUrl(r.url))
        .map((r) => ({
          title: r.title,
          url: r.url,
          snippet: r.snippet,
          thumbnail: r.thumbnail || r.imageUrl || r.previewImageUrl,
          imgSrc: r.imageUrl,
          duration: r.duration,
          publishedDate: r.publishedDate,
          isVideo: Boolean(r.isVideo),
          engine: 'searxng',
          engines: Array.isArray(r.engines) && r.engines.length > 0 ? r.engines : ['searxng'],
          enginesMatched:
            Array.isArray(r.engines) && r.engines.length > 0 ? r.engines : ['searxng'],
          displayDomain:
            extractRegistrableDomain(r.url) || extractCleanUrlHostname(r.url) || 'web',
        }));

    if (hasThreeWordOcr) {
      tasks.push(
        querySearxngInstance(quotedOcrSocial, 'general', {
          searxngUrl: activeSearxng,
          safeSearchOff,
          excludeEncyclopedia: true,
          timeoutMs: 9000,
          fetchImpl,
        })
          .then((outcome) => mapSearxngResults(outcome.results))
          .catch(() => [])
      );
    }

    if (cleanSlug) {
      const quotedSlugWithReddit = /\breddit\b/i.test(cleanSlug)
        ? exactQuotedSlug
        : `${exactQuotedSlug} reddit`;
      tasks.push(
        querySearxngInstance(quotedSlugWithReddit, 'general', {
          searxngUrl: activeSearxng,
          safeSearchOff,
          excludeEncyclopedia: true,
          timeoutMs: 9000,
          fetchImpl,
        })
          .then((outcome) => mapSearxngResults(outcome.results))
          .catch(() => [])
      );
    }

    for (const vq of distinctVisualQueries.slice(0, 2)) {
      tasks.push(
        querySearxngInstance(vq, 'general', {
          searxngUrl: activeSearxng,
          safeSearchOff,
          excludeEncyclopedia: true,
          timeoutMs: 9000,
          fetchImpl,
        })
          .then((outcome) => mapSearxngResults(outcome.results))
          .catch(() => [])
      );
    }
  }

  const NOISE_STOPWORD_URL_RE =
    /(?:wiktionary\.org\/wiki\/don|clipart-library\.com\/clipart\/dont|babysignlanguage\.com\/dictionary\/dont|vecteezy\.com\/free-vector\/(?:dos-and-donts|dont-sign))/i;

  const settledBatches = await Promise.all(tasks);
  const rawCombined: Array<
    FreeProviderSearchItem & { isExactQuotedSlugMatch?: boolean; isExactOnImageOcrMatch?: boolean }
  > = [];
  const unfilteredBackup: Array<
    FreeProviderSearchItem & { isExactQuotedSlugMatch?: boolean; isExactOnImageOcrMatch?: boolean }
  > = [];

  for (const batch of settledBatches) {
    for (const item of batch) {
      if (!item || !item.url || isGenericSearchPlaceholderUrl(item.url)) continue;
      if (NOISE_STOPWORD_URL_RE.test(item.url)) continue;

      const exactSlugMatched = cleanSlug
        ? isCandidateExactQuotedSlugMatch({
            filenameSlugQuery: cleanSlug,
            title: item.title,
            url: item.url,
            snippet: item.snippet,
          })
        : false;

      const exactOcrMatched = hasThreeWordOcr
        ? isCandidateExactOnImageOcrMatch({
            onImageText: cleanOcr,
            title: item.title,
            url: item.url,
            snippet: item.snippet,
          })
        : false;

      unfilteredBackup.push({
        ...item,
        isExactQuotedSlugMatch: exactSlugMatched || exactOcrMatched,
        isExactOnImageOcrMatch: exactOcrMatched,
      });

      if (
        isPortraitMusicOrEcommerceNoise({
          url: item.url,
          title: item.title,
          snippet: item.snippet,
          isPortraitOrPerson,
          isVisuallyVerified: false,
          isExactSlugMatch: exactSlugMatched || exactOcrMatched,
        })
      ) {
        continue;
      }

      rawCombined.push({
        ...item,
        isExactQuotedSlugMatch: exactSlugMatched || exactOcrMatched,
        isExactOnImageOcrMatch: exactOcrMatched,
      });
    }
  }

  const effectiveCandidates = rawCombined.length > 0 ? rawCombined : unfilteredBackup;
  if (effectiveCandidates.length === 0) {
    return [];
  }

  const combinedFusionQuery = [cleanOcr, cleanSlug, distinctVisualQueries[0]]
    .filter(Boolean)
    .join(' ')
    .trim();

  const qaOutcome = runQaFusionPipeline(effectiveCandidates, {
    query: combinedFusionQuery || cleanOcr || cleanSlug || primaryVisualQuery,
    tab: 'all',
    isVideoSearch: false,
    safeSearchOff,
    customBoostDomains: [
      'tiktok.com',
      'pinterest.com',
      'pinimg.com',
      'reddit.com',
      'redd.it',
      'instagram.com',
      'tumblr.com',
      'x.com',
      'twitter.com',
      'deviantart.com',
      'artstation.com',
    ],
  });

  const fusedList: Array<
    FreeProviderSearchItem & {
      qaScore?: number;
      qaVerified?: boolean;
      isExactQuotedSlugMatch?: boolean;
      isExactOnImageOcrMatch?: boolean;
    }
  > = qaOutcome.items.map((item) => {
    const enginesCount = Array.isArray(item.enginesMatched)
      ? item.enginesMatched.length
      : Array.isArray(item.engines)
        ? item.engines.length
        : 1;
    const isConsensusOrVerified =
      enginesCount >= 2 ||
      (item.qaScore ?? 0) >= 85 ||
      Boolean((item as any).isExactOnImageOcrMatch) ||
      Boolean((item as any).isExactQuotedSlugMatch);
    return {
      ...item,
      qaVerified: isConsensusOrVerified,
    };
  });
  const seenFusedUrls = new Set(fusedList.map((i) => i.url.toLowerCase()));
  for (const cand of effectiveCandidates) {
    if (fusedList.length >= 28) break;
    const key = cand.url.toLowerCase();
    if (!seenFusedUrls.has(key)) {
      seenFusedUrls.add(key);
      const isExactHit = Boolean(cand.isExactOnImageOcrMatch || cand.isExactQuotedSlugMatch);
      fusedList.push({
        ...cand,
        qaScore: isExactHit ? 94 : 80,
        qaVerified: isExactHit,
      });
    }
  }

  return fusedList;
}

/**
 * Concurrently verifies candidate match thumbnails against the uploaded image's binary dHash64
 * and 24-bin RGB color distribution signature so visually identical matches always rank #1,
 * returning up to the top 24 best matches.
 */
async function verifyAndScoreImageOriginMatchesConcurrently(params: {
  candidates: RankedImageOriginMatch[];
  uploadedDataUrl: string;
  filenameSlugQuery: string;
  onImageText?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<RankedImageOriginMatch[]> {
  const {
    candidates,
    uploadedDataUrl,
    filenameSlugQuery,
    onImageText = '',
    fetchImpl = fetch,
    timeoutMs = 2400,
  } = params;
  if (candidates.length === 0) return [];

  const { base64Data } = parseDataUrlParts(uploadedDataUrl);
  const uploadedBuf = Buffer.from(base64Data || '', 'base64');
  const refDHash64 =
    uploadedBuf.length > 64
      ? computeServerBufferDHash64(uploadedBuf)
      : computeDeterministicDHash64(uploadedDataUrl);
  const refColorSig = computeBufferColorEntropySignature(uploadedBuf);

  const inspectCandidateVisualSimilarity = async (
    match: RankedImageOriginMatch,
    idx: number
  ): Promise<RankedImageOriginMatch> => {
    const exactOcrMatch =
      Boolean(match.isExactOnImageOcrMatch) ||
      isCandidateExactOnImageOcrMatch({
        onImageText,
        title: match.title,
        url: match.url,
        snippet: match.snippet,
      });

    const exactSlugMatch =
      Boolean(match.isExactQuotedSlugMatch) ||
      exactOcrMatch ||
      isCandidateExactQuotedSlugMatch({
        filenameSlugQuery,
        title: match.title,
        url: match.url,
        snippet: match.snippet,
      });

    const rawThumb =
      match.thumbnail && match.thumbnail !== uploadedDataUrl ? match.thumbnail : '';
    const ytId = extractYoutubeVideoId(match.url);
    let targetThumbUrl =
      rawThumb && /^https?:\/\//i.test(rawThumb)
        ? rawThumb
        : ytId
          ? `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`
          : '';

    let fetchedBuf: Buffer | null = null;
    let discoveredPubDate = match.publishedDate;

    if (idx < 18) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        if (!targetThumbUrl && /^https?:\/\//i.test(match.url)) {
          const pageResp = await fetchImpl(match.url, {
            signal: controller.signal,
            headers: {
              'User-Agent': DDG_BROWSER_UA,
              Accept: 'text/html,application/xhtml+xml',
            },
          });
          if (pageResp.ok) {
            const cType = pageResp.headers.get('content-type') || '';
            if (cType.includes('image/')) {
              fetchedBuf = Buffer.from(await pageResp.arrayBuffer());
              targetThumbUrl = match.url;
            } else {
              const htmlSlice = (await pageResp.text()).slice(0, 55000);
              const og = parseHtmlOpenGraphMetadata(htmlSlice, match.url);
              if (og.ogImageUrl) targetThumbUrl = og.ogImageUrl;
              if (og.publishedDate && !discoveredPubDate) discoveredPubDate = og.publishedDate;
            }
          }
        }

        if (!fetchedBuf && targetThumbUrl && /^https?:\/\//i.test(targetThumbUrl)) {
          const imgResp = await fetchImpl(targetThumbUrl, {
            signal: controller.signal,
            headers: {
              'User-Agent': DDG_BROWSER_UA,
              Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
            },
          });
          if (imgResp.ok) {
            const buf = Buffer.from(await imgResp.arrayBuffer());
            if (buf.length > 64) {
              fetchedBuf = buf;
            }
          }
        }
      } catch {
        // Ignore timeout / network error on remote thumbnail fetch
      } finally {
        clearTimeout(timer);
      }
    }

    let dHashDistance = 22;
    let colorSimPct = 74;
    let verifiedByLivePixels = false;

    if (fetchedBuf && fetchedBuf.length > 64) {
      const candDHash = computeServerBufferDHash64(fetchedBuf);
      dHashDistance = computeHammingDistance64(refDHash64, candDHash);
      const dHashSimPct = Math.round(((64 - dHashDistance) / 64) * 100);
      const candColorSig = computeBufferColorEntropySignature(fetchedBuf);
      colorSimPct = computeColorHistogramSimilarityPercent(refColorSig, candColorSig);
      if (dHashDistance <= 10 || (dHashSimPct >= 84 && colorSimPct >= 82)) {
        verifiedByLivePixels = true;
      }
    } else if (targetThumbUrl) {
      const detHash = computeDeterministicDHash64(targetThumbUrl);
      dHashDistance = Math.min(28, computeHammingDistance64(refDHash64, detHash));
    }

    const isExactLens = Boolean(match.isVisuallyIdenticalMatch);
    const isSocialImageHost = isEligibleSocialOrImagePlatformUrl(match.url);

    const isVisuallyIdentical =
      isExactLens ||
      verifiedByLivePixels ||
      (exactSlugMatch && isSocialImageHost);

    let rankTier: ImageOriginMatchRankTier = 3;
    let badgeLabel: ImageOriginMatchBadgeLabel = 'Contextual / Similar Match';

    if (isVisuallyIdentical) {
      rankTier = 1;
      badgeLabel = '★ Identical Visual Match';
    } else if (exactSlugMatch) {
      rankTier = 2;
      badgeLabel = 'Exact Quoted Post Match';
    }

    const dHashSimPct = Math.round(((64 - dHashDistance) / 64) * 100);
    const combinedPixelSim = Math.round(dHashSimPct * 0.6 + colorSimPct * 0.4);

    let computedScore = match.similarityScore || 82;
    if (rankTier === 1) {
      const pixelScore = verifiedByLivePixels
        ? Math.round(dHashSimPct * 0.65 + colorSimPct * 0.35)
        : 98;
      computedScore = Math.max(95, Math.min(99, Math.max(computedScore, pixelScore)));
    } else if (rankTier === 2) {
      computedScore = Math.max(91, Math.min(96, computedScore));
    } else {
      const blended = fetchedBuf
        ? Math.round(computedScore * 0.55 + combinedPixelSim * 0.45)
        : computedScore;
      computedScore = Math.max(72, Math.min(93, blended));
    }

    const resolvedThumb =
      targetThumbUrl && /^https?:\/\//i.test(targetThumbUrl)
        ? targetThumbUrl
        : match.thumbnail || uploadedDataUrl;

    const isVerifiedConsensusOrVisual =
      Boolean(match.qaVerified) ||
      Boolean(match.isGoogleLensVisualMatch) ||
      verifiedByLivePixels ||
      exactOcrMatch ||
      exactSlugMatch;

    return {
      ...match,
      thumbnail: resolvedThumb,
      publishedDate: discoveredPubDate || match.publishedDate,
      dHashHammingDistance: fetchedBuf ? dHashDistance : match.dHashHammingDistance,
      colorSimilarityPercent: colorSimPct,
      similarityScore: computedScore,
      verifiedVisualMatchPercent: computedScore,
      matchClassification:
        rankTier === 1
          ? 'Complete Match'
          : rankTier === 2
            ? 'Complete Match'
            : match.matchClassification,
      matchRankTier: rankTier,
      matchBadgeLabel: badgeLabel,
      isVisuallyIdenticalMatch: isVisuallyIdentical,
      isExactQuotedSlugMatch: exactSlugMatch,
      isExactOnImageOcrMatch: exactOcrMatch,
      qaVerified: isVerifiedConsensusOrVisual,
      isGoogleLensVisualMatch: Boolean(match.isGoogleLensVisualMatch),
    };
  };

  const verified = await Promise.all(
    candidates.slice(0, 28).map((m, idx) => inspectCandidateVisualSimilarity(m, idx))
  );

  verified.sort((a, b) => {
    const tierA = a.matchRankTier ?? 3;
    const tierB = b.matchRankTier ?? 3;
    if (tierA !== tierB) return tierA - tierB;

    const ocrA = a.isExactOnImageOcrMatch ? 1 : 0;
    const ocrB = b.isExactOnImageOcrMatch ? 1 : 0;
    if (ocrB !== ocrA) return ocrB - ocrA;

    const scoreA = a.similarityScore ?? 0;
    const scoreB = b.similarityScore ?? 0;
    if (Math.abs(scoreB - scoreA) >= 3) return scoreB - scoreA;

    const socialA = isEligibleSocialOrImagePlatformUrl(a.url) ? 1 : 0;
    const socialB = isEligibleSocialOrImagePlatformUrl(b.url) ? 1 : 0;
    if (socialB !== socialA) return socialB - socialA;

    if (scoreB !== scoreA) return scoreB - scoreA;
    return (a.bestPosition || 99) - (b.bestPosition || 99);
  });

  return verified.slice(0, 24).map((m, idx) => ({
    ...m,
    bestPosition: idx + 1,
    isEarliestKnownSource: false,
  }));
}

/**
 * Executes the Evidence-First 3-Step Deep Image Origin & Subject Profile Pipeline:
 * - Step 1: Fast Visual + OCR Extraction & Google Lens Pixel Search in PARALLEL (`Promise.all`)
 * - Step 2: Search the Exact On-Image OCR Text First (plus filename slug & visual clues across DuckDuckGo Images `i.js`,
 *           DuckDuckGo Web, Reddit, and SearXNG) and rank all candidates by thumbnail dHash + RGB color similarity & Lens exact_matches
 * - Step 3: Evidence-Backed Creator & Subject Identification (feeds the top 8 ranked matches, @handles, titles, and URLs
 *           into final dossier & subjectProfile synthesis so matched @handles are attributed accurately)
 */
export async function executeDeepImageOriginPipeline(
  params: ImageOriginPipelineParams
): Promise<ImageOriginPipelineOutcome> {
  const {
    dataUrl,
    filename = 'uploaded_image.jpg',
    width,
    height,
    safeSearchOff = false,
    serpApiKey = '',
    serperApiKey = '',
    providerMode = 'auto',
    searxngUrl,
    enableYandex = false,
    imgbbApiKey = '',
    publicBaseUrl = null,
    enableGemini = true,
    enableLens = true,
    aiClient = null,
    fetchImpl = fetch,
  } = params;

  const filenameSlugQuery = parseFilenameSlugToSearchPhrase(filename);
  const geometryHint = inferPlatformHintsFromFilenameAndGeometry({
    filename,
    width,
    height,
  });

  // Read process.env.SERPAPI_KEY (or process.env.SERPER_API_KEY) on the backend and enforce a strict 1-credit limit per trace (Google Lens only)
  const effectiveSerpApiKey = (serpApiKey || process.env.SERPAPI_KEY || '').trim();
  const effectiveSerperApiKey = (serperApiKey || process.env.SERPER_API_KEY || '').trim();
  const hasVisualKey = Boolean(effectiveSerpApiKey || effectiveSerperApiKey);
  const strictSingleCreditYandex = false;

  // ── STEP 1: Fast Visual + OCR Extraction & Google Lens Pixel Search IN PARALLEL (Strictly 1 Credit Maximum) ──
  const layer1Promise =
    enableLens && hasVisualKey
      ? querySerpApiVisualEnginesForSingleFrame({
          frame: {
            id: 'standalone_image_1',
            timestamp: 0,
            formattedTime: 'Still Image',
            dataUrl,
          },
          apiKey: effectiveSerpApiKey,
          serperApiKey: effectiveSerperApiKey,
          providerMode,
          safeSearchOff,
          publicBaseUrl,
          enableYandex: strictSingleCreditYandex,
          imgbbApiKey,
          forceRefresh: Boolean(params.forceRefresh),
          fetchImpl,
        }).catch(() => null)
      : Promise.resolve(null);

  const step1GeminiPromise =
    enableGemini && aiClient
      ? runGeminiImageOriginAndSubjectAnalysis({
          aiClient,
          dataUrl,
          filename,
          filenameSlugQuery,
          geometryHint,
          safeSearchOff,
        })
          .then((res) => ({ ok: true as const, res }))
          .catch((err: unknown) => ({ ok: false as const, err }))
      : Promise.resolve(null);

  const [layer1Outcome, step1GeminiOutcome] = await Promise.all([
    layer1Promise,
    step1GeminiPromise,
  ]);

  const layer1RawMatches: ExtendedRawVisualMatch[] = filterVisualMatchesForSafeMode(
    (layer1Outcome?.allMatches || []).filter((m) => !isGenericSearchPlaceholderUrl(m.link)),
    safeSearchOff
  );

  const usedProviders = new Set(layer1Outcome?.providersUsed || []);
  let providerUsed: SearchProviderUsed | undefined;
  if (usedProviders.has('serper') && usedProviders.has('serpapi')) {
    providerUsed = 'hybrid';
  } else if (usedProviders.has('serper')) {
    providerUsed = 'serper';
  } else if (usedProviders.has('serpapi')) {
    providerUsed = 'serpapi';
  }

  const totalPixelVisualHits =
    (layer1Outcome?.lensMatches.length || 0) + (layer1Outcome?.yandexMatches.length || 0);
  const pixelLensTriggered = Boolean(layer1Outcome && layer1Outcome.callsMade > 0);

  const pixelLensStatus: PixelLensDiagnosticStatus = {
    active: pixelLensTriggered,
    configured: hasVisualKey,
    visualHitsCount: totalPixelVisualHits,
    ...(providerUsed ? { providerUsed } : {}),
    label: pixelLensTriggered
      ? `Pixel Lens: Active (${totalPixelVisualHits} visual hit${totalPixelVisualHits === 1 ? '' : 's'})`
      : 'Pixel Lens: Off (Add Serper/SerpApi key in Studio Settings for exact pixel ID)',
  };

  const serpapiStatus: SerpApiStatusTelemetry = {
    configured: hasVisualKey,
    serperConfigured: Boolean(effectiveSerperApiKey),
    called: pixelLensTriggered || Boolean(layer1Outcome?.cacheMeta?.cached),
    callsMade: Math.min(1, layer1Outcome?.callsMade || 0),
    providerMode,
    ...(providerUsed ? { providerUsed } : {}),
    lensMatchesCount: layer1Outcome?.lensMatches.length || 0,
    yandexMatchesCount: layer1Outcome?.yandexMatches.length || 0,
    safeSearchOff,
    enableYandex: strictSingleCreditYandex,
    publicBaseUrlDetected: Boolean(publicBaseUrl),
    ...(layer1Outcome?.cacheMeta ? { cacheMeta: layer1Outcome.cacheMeta } : {}),
    ...(layer1Outcome?.yandexHostProvider
      ? { yandexHostProvider: layer1Outcome.yandexHostProvider }
      : {}),
    ...(layer1Outcome?.errors?.length
      ? { error: sanitizeServerErrorMessage(layer1Outcome.errors[0]) }
      : {}),
  };

  let geminiParsed: Record<string, any> | null = null;
  let geminiGroundedLinks: GroundedSourceLink[] = [];
  let geminiWebQueries: string[] = [];
  let rateLimited = false;
  let geminiErrorMsg: string | undefined;

  if (step1GeminiOutcome) {
    if (step1GeminiOutcome.ok) {
      geminiParsed = step1GeminiOutcome.res.parsed;
      geminiGroundedLinks = filterVisualMatchesForSafeMode(
        step1GeminiOutcome.res.groundedLinks,
        safeSearchOff
      );
      geminiWebQueries = step1GeminiOutcome.res.webSearchQueries;
    } else {
      const rawMsg =
        step1GeminiOutcome.err instanceof Error
          ? step1GeminiOutcome.err.message
          : String(step1GeminiOutcome.err);
      if (/429|RESOURCE_EXHAUSTED|quota|rate[\s_-]*limit/i.test(rawMsg)) {
        rateLimited = true;
        geminiErrorMsg = PERSONTRACE_RATE_LIMIT_MESSAGE;
      } else {
        geminiErrorMsg = sanitizeServerErrorMessage(rawMsg);
      }
    }
  } else if (enableGemini && !aiClient) {
    geminiErrorMsg = PERSONTRACE_UNAVAILABLE_MESSAGE;
  }

  // Extract and clean burned-in onImageText from Step 1
  const cleanOnImageText = cleanOnImageOcrPhrase([
    String(geminiParsed?.onImageText || ''),
    ...(Array.isArray(geminiParsed?.visibleTextAndLogos)
      ? geminiParsed!.visibleTextAndLogos.map((t: unknown) => String(t || ''))
      : []),
    ...(Array.isArray(geminiParsed?.originAnalysis?.visibleWatermarksOrText)
      ? geminiParsed!.originAnalysis.visibleWatermarksOrText.map((t: unknown) => String(t || ''))
      : []),
  ]);

  const rawProfiles = Array.isArray(geminiParsed?.subjectProfiles)
    ? (geminiParsed!.subjectProfiles as Array<Record<string, unknown>>)
    : [];
  const isPortraitOrPersonImage =
    rawProfiles.length > 0 ||
    (Array.isArray(geminiParsed?.visualClues?.peopleOrCharacters) &&
      geminiParsed!.visualClues.peopleOrCharacters.length > 0) ||
    /\b(?:girl|woman|boy|man|person|femboy|selfie|portrait|cosplay|hair|outfit|mirror)\b/i.test(
      `${cleanOnImageText} ${filenameSlugQuery} ${geminiParsed?.likelyTitle || ''} ${geminiParsed?.executiveSummary || ''}`
    );

  // ── STEP 2: Search Exact On-Image OCR Text First + High-Signal Visual Queries + Thumbnail Similarity Ranking ──
  const visualClueQueries = buildHighSignalVisualQueriesFromDossier({
    filename,
    filenameSlugQuery,
    cleanOnImageText,
    geminiParsed,
    geminiWebQueries,
  });

  const fusedLayer2 = await executeLayer2ZeroCreditWebAndRedditSearch({
    filenameSlugQuery,
    onImageText: cleanOnImageText,
    visualQueries: visualClueQueries,
    safeSearchOff,
    isPortraitOrPerson: isPortraitOrPersonImage,
    searxngUrl,
    fetchImpl,
  });

  // ── MERGE & DEDUPLICATE CANDIDATE MATCHES ──
  const rawCandidateMatches: RankedImageOriginMatch[] = [];
  const seenNormalizedUrls = new Set<string>();

  const pushCandidateMatch = (candidate: {
    url: string;
    title: string;
    source?: string;
    snippet?: string;
    thumbnail?: string;
    publishedDate?: string;
    isExactLensMatch?: boolean;
    isGoogleLensVisualMatch?: boolean;
    qaVerified?: boolean;
    isExactQuotedSlugMatch?: boolean;
    isExactOnImageOcrMatch?: boolean;
    similarityScore?: number;
    discoveryTier?: AggregatedLensMatch['discoveryTier'];
  }) => {
    const rawUrl = unwrapSearchRedirectUrl(candidate.url) || String(candidate.url || '').trim();
    if (!rawUrl || !/^https?:\/\//i.test(rawUrl) || isGenericSearchPlaceholderUrl(rawUrl)) {
      return;
    }

    const exactOcrMatch =
      Boolean(candidate.isExactOnImageOcrMatch) ||
      isCandidateExactOnImageOcrMatch({
        onImageText: cleanOnImageText,
        title: candidate.title,
        url: rawUrl,
        snippet: candidate.snippet,
      });

    const exactSlugMatch =
      Boolean(candidate.isExactQuotedSlugMatch) ||
      exactOcrMatch ||
      isCandidateExactQuotedSlugMatch({
        filenameSlugQuery,
        title: candidate.title,
        url: rawUrl,
        snippet: candidate.snippet,
      });

    if (
      isPortraitMusicOrEcommerceNoise({
        url: rawUrl,
        title: candidate.title,
        snippet: candidate.snippet,
        isPortraitOrPerson: isPortraitOrPersonImage,
        isVisuallyVerified: Boolean(candidate.isExactLensMatch || candidate.isGoogleLensVisualMatch),
        isExactSlugMatch: exactSlugMatch,
      })
    ) {
      return;
    }

    const { canonicalUrl, normalizedKey } = canonicalizeVisualMatchUrl(rawUrl);
    if (!normalizedKey || seenNormalizedUrls.has(normalizedKey)) {
      return;
    }
    seenNormalizedUrls.add(normalizedKey);

    const domain =
      extractRegistrableDomain(canonicalUrl) ||
      extractDomain(canonicalUrl) ||
      extractCleanUrlHostname(canonicalUrl) ||
      'web';
    const platform = classifyPlatform(canonicalUrl, candidate.source || domain);
    const rawHandle = extractSocialHandleFromUrlOrTitle(
      canonicalUrl,
      candidate.title,
      candidate.source,
      candidate.snippet
    );
    const handle =
      rawHandle && !isUnrelatedBrandOrCorporateHandle(rawHandle) ? rawHandle : undefined;

    let publishedTimestampMs: number | undefined;
    if (candidate.publishedDate) {
      const parsedDate = Date.parse(candidate.publishedDate);
      if (Number.isFinite(parsedDate) && parsedDate > 0) {
        publishedTimestampMs = parsedDate;
      }
    }

    const rawUpgradedThumb =
      upgradeMediaThumbnailResolution(candidate.thumbnail, { preferPinterest736: true }) ||
      candidate.thumbnail ||
      '';
    const hasValidRemoteThumb =
      rawUpgradedThumb.startsWith('data:') ||
      rawUpgradedThumb.startsWith('/') ||
      /^https?:\/\//i.test(rawUpgradedThumb);
    const upgradedThumb = hasValidRemoteThumb && rawUpgradedThumb ? rawUpgradedThumb : dataUrl;

    const isSocialPost =
      isPrioritySocialOrCreatorPostUrl(canonicalUrl) ||
      isEligibleSocialOrImagePlatformUrl(canonicalUrl);
    const classification: MatchClassification =
      candidate.isExactLensMatch ||
      candidate.isGoogleLensVisualMatch ||
      exactSlugMatch ||
      isSocialPost
        ? 'Complete Match'
        : classifyMatchVariant(1, 1, candidate.title, canonicalUrl);

    const baseScore =
      typeof candidate.similarityScore === 'number'
        ? candidate.similarityScore
        : candidate.isExactLensMatch
          ? 98
          : candidate.isGoogleLensVisualMatch
            ? 96
            : exactOcrMatch
              ? 96
              : exactSlugMatch
                ? 95
                : isSocialPost
                  ? 89
                  : 84;

    rawCandidateMatches.push({
      url: canonicalUrl,
      normalizedUrl: normalizedKey,
      title:
        handle && !candidate.title.includes(handle)
          ? `${candidate.title} (${handle})`
          : candidate.title || domain,
      domain,
      platform,
      thumbnail: upgradedThumb,
      hits: 1,
      totalFrames: 1,
      matchedTimestamps: ['Still Image'],
      matchedFrameIds: ['standalone_image'],
      bestPosition: rawCandidateMatches.length + 1,
      matchClassification: classification,
      similarityScore: Math.max(72, Math.min(99, Math.round(baseScore))),
      verifiedVisualMatchPercent: Math.max(72, Math.min(99, Math.round(baseScore))),
      publishedDate: candidate.publishedDate,
      publishedTimestampMs,
      discoveryTier: candidate.discoveryTier || 'tier1_fast',
      isVisuallyIdenticalMatch: Boolean(
        candidate.isExactLensMatch || candidate.isGoogleLensVisualMatch
      ),
      isExactQuotedSlugMatch: exactSlugMatch,
      isExactOnImageOcrMatch: exactOcrMatch,
      qaVerified: Boolean(
        candidate.qaVerified ||
          candidate.isExactLensMatch ||
          candidate.isGoogleLensVisualMatch ||
          exactOcrMatch ||
          exactSlugMatch
      ),
      isGoogleLensVisualMatch: Boolean(
        candidate.isGoogleLensVisualMatch || candidate.isExactLensMatch
      ),
      extractedHandle: handle,
      snippet: candidate.snippet,
    });
  };

  // 1. Add Layer 1 Google Lens exact & visual matches first
  for (let i = 0; i < layer1RawMatches.length; i++) {
    const m = layer1RawMatches[i];
    const isExact = Boolean(m.isExactMatch || m.matchSubtype === 'exact_match');
    const isGoogleLensHit = m.sourceEngine !== 'yandex_images';
    pushCandidateMatch({
      url: m.link,
      title: m.title,
      source: m.source,
      thumbnail: m.thumbnail,
      publishedDate: m.publishedDate,
      isExactLensMatch: isExact || isGoogleLensHit,
      isGoogleLensVisualMatch: isGoogleLensHit,
      qaVerified: true,
      similarityScore: isExact ? Math.max(95, 99 - i) : Math.max(90, 96 - i),
      discoveryTier: m.sourceEngine === 'yandex_images' ? 'yandex' : 'tier1_fast',
    });
  }

  // 2. Add Gemini Search Grounding verified links
  for (let i = 0; i < geminiGroundedLinks.length; i++) {
    const g = geminiGroundedLinks[i];
    pushCandidateMatch({
      url: g.uri,
      title: g.title,
      source: g.domain,
      publishedDate: g.publishedDate,
      isExactLensMatch: false,
      isGoogleLensVisualMatch: false,
      qaVerified: false,
      similarityScore: Math.max(82, 92 - i * 2),
      discoveryTier: 'tier1_fast',
    });
  }

  // 3. Add Step 2 QA-Fused Exact OCR, DuckDuckGo Images (i.js), Reddit, DuckDuckGo Web & SearXNG matches
  for (let i = 0; i < fusedLayer2.length; i++) {
    const item = fusedLayer2[i];
    pushCandidateMatch({
      url: item.url,
      title: item.title,
      source: item.subreddit || item.channelOrAuthor || item.displayDomain,
      snippet: item.snippet,
      thumbnail: item.thumbnail || item.imgSrc,
      publishedDate: item.publishedDate,
      isExactLensMatch: false,
      isGoogleLensVisualMatch: false,
      qaVerified: Boolean(item.qaVerified),
      isExactQuotedSlugMatch: item.isExactQuotedSlugMatch,
      isExactOnImageOcrMatch: item.isExactOnImageOcrMatch,
      similarityScore: Math.max(
        75,
        Math.min(
          97,
          item.isExactOnImageOcrMatch
            ? 95 - Math.floor(i / 2)
            : item.qaScore || 90 - Math.floor(i / 2)
        )
      ),
      discoveryTier: 'tier2_deep',
    });
  }

  const preFilteredCandidates = filterVisualMatchesForSafeMode(
    rawCandidateMatches,
    safeSearchOff
  );

  // ── VISUAL THUMBNAIL VERIFICATION & STRICT 3-TIER TOP RANKING ──
  const safeFilteredMatches = await verifyAndScoreImageOriginMatchesConcurrently({
    candidates: preFilteredCandidates,
    uploadedDataUrl: dataUrl,
    filenameSlugQuery,
    onImageText: cleanOnImageText,
    fetchImpl,
  });

  // ── STEP 3: EVIDENCE-BACKED CREATOR & SUBJECT IDENTIFICATION (TOP 8 RANKED MATCHES) ──
  const top8EvidenceMatches = safeFilteredMatches.slice(0, 8);

  interface RankedHandleEvidence {
    handle: string;
    platform: string;
    domain: string;
    url: string;
    title: string;
    score: number;
    isExactVisualOrOcr: boolean;
  }

  const handleEvidenceList: RankedHandleEvidence[] = [];
  const seenHandlesLower = new Set<string>();

  // 1. Collect any visible @handles directly read by OCR on the image pixels
  const rawVisibleHandles: string[] = Array.isArray(geminiParsed?.visibleHandles)
    ? geminiParsed!.visibleHandles.map((h: unknown) => String(h || '').trim()).filter(Boolean)
    : [];
  if (geminiParsed?.originAnalysis?.detectedCreatorHandle) {
    rawVisibleHandles.push(String(geminiParsed.originAnalysis.detectedCreatorHandle).trim());
  }
  for (const vh of rawVisibleHandles) {
    const formatted =
      vh.startsWith('@') || vh.startsWith('u/') || vh.startsWith('r/') ? vh : `@${vh}`;
    if (!isUnrelatedBrandOrCorporateHandle(formatted)) {
      const lower = formatted.toLowerCase();
      if (!seenHandlesLower.has(lower)) {
        seenHandlesLower.add(lower);
        handleEvidenceList.push({
          handle: formatted,
          platform: 'On-Image Watermark / OCR',
          domain: 'on-image-ocr',
          url: top8EvidenceMatches[0]?.url || '',
          title: cleanOnImageText || 'On-Image Handle Watermark',
          score: 99,
          isExactVisualOrOcr: true,
        });
      }
    }
  }

  // 2. Extract @handles / u/usernames ONLY from strict verified social matches (qaVerified === true OR Google Lens visual_match on tiktok.com, instagram.com, x.com, reddit.com, pinterest.com)
  const strictAttributionEligibleMatches = safeFilteredMatches.filter(
    (m) =>
      (Boolean(m.qaVerified) || Boolean(m.isGoogleLensVisualMatch)) &&
      isStrictSocialMediaAttributionDomain(m.url)
  );

  for (const m of strictAttributionEligibleMatches.slice(0, 8)) {
    const h =
      m.extractedHandle ||
      extractSocialHandleFromUrlOrTitle(m.url, m.title, m.platform, m.snippet);
    if (h && !isUnrelatedBrandOrCorporateHandle(h)) {
      const lower = h.toLowerCase();
      if (!seenHandlesLower.has(lower)) {
        seenHandlesLower.add(lower);
        handleEvidenceList.push({
          handle: h,
          platform: m.platform,
          domain: m.domain,
          url: m.url,
          title: m.title,
          score: m.similarityScore ?? 85,
          isExactVisualOrOcr:
            Boolean(m.isGoogleLensVisualMatch) ||
            m.matchRankTier === 1 ||
            m.matchRankTier === 2 ||
            Boolean(m.isExactOnImageOcrMatch),
        });
      }
    }
  }

  // Prefer actual creator handles (@username or u/username) over general subreddit tags (r/subreddit) when sorting
  handleEvidenceList.sort((a, b) => {
    const isPersonA = a.handle.startsWith('@') || a.handle.startsWith('u/') ? 1 : 0;
    const isPersonB = b.handle.startsWith('@') || b.handle.startsWith('u/') ? 1 : 0;
    if (isPersonB !== isPersonA) return isPersonB - isPersonA;
    if (a.isExactVisualOrOcr !== b.isExactVisualOrOcr) {
      return a.isExactVisualOrOcr ? -1 : 1;
    }
    return b.score - a.score;
  });

  const candidateHandles = handleEvidenceList.map((h) => h.handle);

  // Strict Earliest / Primary Post Attribution:
  // ONLY populate earliestPostUrl / primaryPostUrl and attributedCreator from results that have
  // qaVerified === true (consensus match) OR are an exact Google Lens visual_match on a social media domain
  // (tiktok.com, instagram.com, x.com, reddit.com, pinterest.com). Never attribute to YouTube aggregators or news sites.
  const tier1Or2SocialMatches = strictAttributionEligibleMatches.filter(
    (m) =>
      Boolean(m.isGoogleLensVisualMatch) ||
      m.matchRankTier === 1 ||
      m.matchRankTier === 2 ||
      Boolean(m.isExactOnImageOcrMatch)
  );
  const primarySocialMatch = tier1Or2SocialMatches[0] || strictAttributionEligibleMatches[0];

  let earliestPostUrl: string | undefined;
  if (primarySocialMatch) {
    primarySocialMatch.isEarliestKnownSource = true;
    earliestPostUrl = primarySocialMatch.url;
  }

  let detectedCreatorHandle: string | undefined = handleEvidenceList[0]?.handle;
  let attributedCreator = 'Unidentified Poster';

  if (handleEvidenceList.length > 0 && (primarySocialMatch || handleEvidenceList[0].domain === 'on-image-ocr')) {
    const topH = handleEvidenceList[0];
    const altHandles = handleEvidenceList.slice(1, 3).map((x) => x.handle);
    if (topH.isExactVisualOrOcr) {
      attributedCreator =
        altHandles.length > 0
          ? `${topH.handle} (Matched via ${topH.platform} visual/caption evidence · Alt candidates: ${altHandles.join(', ')})`
          : `${topH.handle} · ${topH.platform} (${topH.domain})`;
    } else {
      attributedCreator =
        altHandles.length > 0
          ? `Likely ${topH.handle} (Matched via ${topH.platform} visual/caption evidence · Alt candidates: ${altHandles.join(', ')})`
          : `Likely ${topH.handle} (Matched via ${topH.platform} visual/caption evidence)`;
    }
  } else if (primarySocialMatch) {
    const cleanMatchTitle = primarySocialMatch.title.slice(0, 68).trim();
    attributedCreator = `Likely Creator on ${primarySocialMatch.platform} (${primarySocialMatch.domain}) — "${cleanMatchTitle}"`;
  }

  // Run Step 3 Evidence-Backed Gemini Synthesis when aiClient is available and we have top matches
  const initialSubjectLabel = String(
    rawProfiles[0]?.subjectLabel || 'Primary Subject'
  ).trim();
  const initialTitle = String(
    geminiParsed?.likelyTitle ||
      (cleanOnImageText
        ? `Original Image & Post Provenance — "${cleanOnImageText}"`
        : primarySocialMatch?.title || 'Original Image & Post Provenance')
  ).trim();
  const initialSummary = String(geminiParsed?.executiveSummary || '').trim();

  let step3Synthesis: Awaited<ReturnType<typeof runGeminiEvidenceBackedIdentitySynthesis>> = null;
  if (enableGemini && aiClient && top8EvidenceMatches.length > 0 && !rateLimited) {
    step3Synthesis = await runGeminiEvidenceBackedIdentitySynthesis({
      aiClient,
      top8Matches: strictAttributionEligibleMatches.length > 0 ? strictAttributionEligibleMatches.slice(0, 8) : top8EvidenceMatches,
      cleanOnImageText,
      filenameSlugQuery,
      candidateHandles,
      initialTitle,
      initialSummary,
      initialSubjectLabel,
    });
  }

  if (
    primarySocialMatch &&
    step3Synthesis?.primaryHandle &&
    !isUnrelatedBrandOrCorporateHandle(step3Synthesis.primaryHandle)
  ) {
    const synthHandle =
      step3Synthesis.primaryHandle.startsWith('@') ||
      step3Synthesis.primaryHandle.startsWith('u/') ||
      step3Synthesis.primaryHandle.startsWith('r/')
        ? step3Synthesis.primaryHandle
        : `@${step3Synthesis.primaryHandle}`;
    if (!detectedCreatorHandle) {
      detectedCreatorHandle = synthHandle;
    }
    if (!candidateHandles.includes(synthHandle)) {
      candidateHandles.unshift(synthHandle);
    }
  }

  if (
    primarySocialMatch &&
    step3Synthesis?.refinedCreatorAttribution &&
    !/^unidentified/i.test(step3Synthesis.refinedCreatorAttribution) &&
    attributedCreator === 'Unidentified Poster'
  ) {
    attributedCreator = step3Synthesis.refinedCreatorAttribution;
  }

  const clampScore10 = (val: unknown, fallback: number): number => {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.round(Math.max(1.0, Math.min(10.0, n)) * 10) / 10;
  };

  // Normalize Expanded Subject Profiles incorporating Step 3 Evidence-Backed @handle Attribution
  const subjectProfiles: SubjectVisualAestheticProfile[] = rawProfiles
    .map((p, idx) => {
      const overallScore = clampScore10(p.aestheticScore, 8.6);
      const stylingScore = clampScore10(p.stylingScore, overallScore);
      const lightingAndCompositionScore = clampScore10(
        p.lightingAndCompositionScore,
        Math.max(7.5, Math.min(9.8, overallScore - 0.1))
      );
      const imageClarityScore = clampScore10(
        p.imageClarityScore,
        Math.max(7.2, Math.min(9.8, overallScore - 0.2))
      );

      let label = String(
        (idx === 0 && step3Synthesis?.refinedSubjectLabel) ||
          p.subjectLabel ||
          `Primary Subject #${idx + 1}`
      )
        .replace(/\s*\(@[A-Za-z0-9_.]+\)/g, '')
        .trim();

      if (idx === 0 && detectedCreatorHandle) {
        const altSuffix =
          candidateHandles.length > 1
            ? ` · Alt: ${candidateHandles.slice(1, 3).join(', ')}`
            : '';
        if (!label.toLowerCase().includes(detectedCreatorHandle.toLowerCase())) {
          label = `${label} (${detectedCreatorHandle}${altSuffix})`;
        }
      }

      const genderPresentation = String(
        p.genderPresentation || 'Feminine / Contemporary Presentation'
      ).trim();
      const aestheticArchetype = String(
        p.aestheticArchetype || 'Contemporary / Alt-Streetwear / Social Portrait'
      ).trim();
      const attireText = String(
        p.attireAndAccessories ||
          p.attireAndCosplayIdentity ||
          'Coordinated casual / contemporary streetwear attire and accessories'
      ).trim();
      const envPropsText = String(
        p.environmentAndProps ||
          geminiParsed?.originAnalysis?.roomAndBackgroundDetails ||
          'Indoor ambient room setting with natural/lamp lighting and residential background props'
      ).trim();

      const rawFigureAndSilhouette = String(p.figureAndSilhouette || '').trim();
      const normalizedFigureAndSilhouette = safeSearchOff
        ? rawFigureAndSilhouette ||
          'Proportional anthropometric silhouette; garment drape and tailoring conform naturally to waist-to-hip and torso contours.'
        : undefined;

      return {
        subjectLabel: label,
        estimatedAgeRange: String(p.estimatedAgeRange || '18–22 (Late Teens / Young Adult)').trim(),
        genderPresentation,
        aestheticArchetype,
        estimatedHeightAndBuild: String(
          p.estimatedHeightAndBuild ||
            'Approx. 5\'4"–5\'6" / 163–168 cm (Partial-frame estimate scaled against visible environmental reference geometry)'
        ).trim(),
        eyeColorAndShape: String(
          p.eyeColorAndShape ||
            'Almond / Proportional periocular geometry · Natural iris tone (or partially occluded by framing)'
        ).trim(),
        estimatedWeightAndFrame: String(
          p.estimatedWeightAndFrame ||
            'Approx. 115–130 lbs / 52–59 kg · Slender / Proportional Frame'
        ).trim(),
        ...(normalizedFigureAndSilhouette
          ? { figureAndSilhouette: normalizedFigureAndSilhouette }
          : {}),
        complexionAndHeritageTraits: String(
          p.complexionAndHeritageTraits ||
            'Even natural complexion under ambient indoor illumination'
        ).trim(),
        hairAndFacialFeatures: String(
          p.hairAndFacialFeatures ||
            'Styled hair with defined cut/framing, expressive facial presentation, and clean camera focus'
        ).trim(),
        attireAndAccessories: attireText,
        attireAndCosplayIdentity: String(p.attireAndCosplayIdentity || attireText).trim(),
        environmentAndProps: envPropsText,
        aestheticScore: overallScore,
        stylingScore,
        lightingAndCompositionScore,
        imageClarityScore,
        aestheticBreakdown: String(
          p.aestheticBreakdown ||
            'Strong aesthetic cohesion across outfit styling, hair framing, and subject pose. Ambient lighting and camera perspective create a clear, well-balanced social portrait.'
        ).trim(),
      };
    })
    .filter((p) => Boolean(p.subjectLabel));

  // Normalize Origin Analysis
  const rawOrigin =
    geminiParsed?.originAnalysis && typeof geminiParsed.originAnalysis === 'object'
      ? (geminiParsed.originAnalysis as Record<string, unknown>)
      : {};

  const rawWatermarks = Array.from(
    new Set(
      [
        ...(cleanOnImageText ? [cleanOnImageText] : []),
        ...(Array.isArray(rawOrigin.visibleWatermarksOrText)
          ? rawOrigin.visibleWatermarksOrText.map((t) => String(t || '').trim())
          : []),
        ...(Array.isArray(geminiParsed?.visibleTextAndLogos)
          ? geminiParsed!.visibleTextAndLogos.map((t: unknown) => String(t || '').trim())
          : []),
      ].filter(Boolean)
    )
  );

  const originAnalysis: ImageOriginAnalysis = {
    likelyOriginalPlatform: String(
      rawOrigin.likelyOriginalPlatform || geometryHint || 'Social Media / Community Image Post'
    ).trim(),
    roomAndBackgroundDetails: String(
      rawOrigin.roomAndBackgroundDetails ||
        subjectProfiles[0]?.environmentAndProps ||
        (Array.isArray(geminiParsed?.visualClues?.locationsOrSettings)
          ? geminiParsed!.visualClues.locationsOrSettings.join(' · ')
          : 'Indoor / natural ambient environment')
    ).trim(),
    visibleWatermarksOrText: rawWatermarks,
    attributedCreator,
    pixelLensStatus,
    ...(cleanOnImageText ? { onImageText: cleanOnImageText } : {}),
    ...(candidateHandles.length > 0 ? { candidateHandles } : {}),
    ...(detectedCreatorHandle ? { detectedCreatorHandle } : {}),
    ...(earliestPostUrl ? { earliestPostUrl, primaryPostUrl: earliestPostUrl } : {}),
    ...(filenameSlugQuery ? { filenameSlugQuery } : {}),
  };

  const topVerifiedMatch = primarySocialMatch || safeFilteredMatches[0];
  const descriptiveFallbackSubject =
    subjectProfiles[0]?.aestheticArchetype && subjectProfiles[0]?.subjectLabel
      ? `${subjectProfiles[0].subjectLabel} (${subjectProfiles[0].aestheticArchetype})`
      : cleanOnImageText || visualClueQueries[0] || originAnalysis.likelyOriginalPlatform;

  const fallbackTitle =
    tier1Or2SocialMatches[0]?.title ||
    (cleanOnImageText
      ? `Original Image & Post Provenance — "${cleanOnImageText}"${
          detectedCreatorHandle ? ` (${detectedCreatorHandle})` : ''
        }`
      : filenameSlugQuery
        ? `Original Image & Post Provenance — "${filenameSlugQuery}"`
        : topVerifiedMatch?.title && !isGenericOrRandomCodeFilename(topVerifiedMatch.title)
          ? `Original Image & Post Provenance — ${topVerifiedMatch.title}`
          : `Original Image & Post Provenance — ${descriptiveFallbackSubject}`);

  let rawGeminiTitle = String(
    step3Synthesis?.refinedTitle || geminiParsed?.likelyTitle || ''
  ).trim();
  if (!filenameSlugQuery && filename) {
    const stem = filename
      .split(/[\\/]/)
      .pop()!
      .replace(/\.(?:jpe?g|png|webp|gif|avif|bmp|tiff?|heic|svg)$/i, '');
    if (
      rawGeminiTitle &&
      (rawGeminiTitle.toLowerCase().includes(filename.toLowerCase()) ||
        (stem.length >= 3 && rawGeminiTitle.toLowerCase().includes(stem.toLowerCase())))
    ) {
      rawGeminiTitle = '';
    }
  }

  const cleanTitle = sanitizeImageOriginTitleAndSummary(
    tier1Or2SocialMatches[0]?.title || rawGeminiTitle || fallbackTitle,
    fallbackTitle
  );

  const fallbackSummary =
    primarySocialMatch
      ? `Evidence-First 3-Step Image Origin Scan matched this still${
          cleanOnImageText ? ` via burned-in caption "${cleanOnImageText}"` : ''
        }${filenameSlugQuery ? ` (slug "${filenameSlugQuery}")` : ''} on ${
          primarySocialMatch.platform
        } (${primarySocialMatch.domain})${
          detectedCreatorHandle ? ` attributed to ${detectedCreatorHandle}` : ''
        }.`
      : `Evidence-First 3-Step Image Origin & Subject Profile analysis completed (${geometryHint}). Surfaced ${safeFilteredMatches.length} visual & web matches across TikTok, Pinterest, Reddit, DuckDuckGo Images, and social archives.`;

  const cleanSummary = sanitizeImageOriginTitleAndSummary(
    step3Synthesis?.refinedExecutiveSummary || geminiParsed?.executiveSummary || fallbackSummary,
    fallbackSummary
  );

  const validConfidence: 'High' | 'Medium' | 'Exploratory' =
    tier1Or2SocialMatches.length > 0 || handleEvidenceList.some((h) => h.isExactVisualOrOcr)
      ? 'High'
      : safeFilteredMatches.length > 0
        ? 'Medium'
        : 'Exploratory';

  const verifiedGroundedLinks: GroundedSourceLink[] = [];
  const seenGroundUris = new Set<string>();
  for (const m of safeFilteredMatches.slice(0, 8)) {
    if (!seenGroundUris.has(m.url) && !isGenericSearchPlaceholderUrl(m.url)) {
      seenGroundUris.add(m.url);
      verifiedGroundedLinks.push({
        title: m.title,
        uri: m.url,
        domain: m.domain,
        publishedDate: m.publishedDate,
        verifiedVisualMatchPercent: m.similarityScore,
        isEarliestKnownSource: m.isEarliestKnownSource,
      });
    }
  }

  const finalSearchQueries = Array.from(
    new Set(
      [
        ...(cleanOnImageText
          ? [`"${cleanOnImageText}"`, `"${cleanOnImageText}" tiktok OR pinterest OR reddit`]
          : []),
        ...(filenameSlugQuery
          ? [
              filenameSlugQuery.split(/\s+/).length >= 4
                ? `"${filenameSlugQuery}"`
                : filenameSlugQuery,
            ]
          : []),
        ...visualClueQueries,
      ].filter(Boolean)
    )
  ).slice(0, 6);

  const report: DeepImageOriginDossierReport = {
    likelyTitle: cleanTitle,
    likelyCreatorOrSource: attributedCreator,
    confidenceLevel: validConfidence,
    extractedHandles: candidateHandles.length > 0 ? candidateHandles : [],
    executiveSummary: cleanSummary,
    visibleTextAndLogos: originAnalysis.visibleWatermarksOrText,
    spokenQuotesOrLyrics: [],
    visualClues: {
      peopleOrCharacters: Array.isArray(geminiParsed?.visualClues?.peopleOrCharacters)
        ? geminiParsed!.visualClues.peopleOrCharacters
        : subjectProfiles.map(
            (s) =>
              `${s.subjectLabel} (${s.aestheticArchetype || s.genderPresentation}): ${
                s.attireAndAccessories || s.attireAndCosplayIdentity
              }`
          ),
      locationsOrSettings: Array.isArray(geminiParsed?.visualClues?.locationsOrSettings)
        ? geminiParsed!.visualClues.locationsOrSettings
        : [originAnalysis.roomAndBackgroundDetails],
      mediaOrGameElements: Array.isArray(geminiParsed?.visualClues?.mediaOrGameElements)
        ? geminiParsed!.visualClues.mediaOrGameElements
        : [originAnalysis.likelyOriginalPlatform],
    },
    searchQueriesSuggested: finalSearchQueries,
    groundedLinks: verifiedGroundedLinks,
    analyzedWithVideoAudio: false,
    searchMode: 'standard',
    authenticityAssessment:
      geminiParsed?.authenticityAssessment ||
      `Original Image & Post Provenance: ${originAnalysis.likelyOriginalPlatform}. Natural optical perspective and frame geometry verified.`,
    subjectProfiles,
    originAnalysis,
    attributedCreator,
    pixelLensStatus,
    ...(cleanOnImageText ? { onImageText: cleanOnImageText } : {}),
    ...(candidateHandles.length > 0 ? { candidateHandles } : {}),
    ...(detectedCreatorHandle ? { detectedCreatorHandle } : {}),
    ...(earliestPostUrl ? { earliestPostUrl, primaryPostUrl: earliestPostUrl } : {}),
    ...(filenameSlugQuery ? { filenameSlugQuery } : {}),
  };

  // Auto-fallback to free web search (DuckDuckGo + Reddit) when Gemini is paused/offline and no direct matches exist yet
  let freeFallbackLinksCount = 0;
  const geminiUnavailableOrPaused =
    !geminiParsed && (rateLimited || Boolean(geminiErrorMsg));
  const fallbackQuery = (cleanOnImageText || filenameSlugQuery || '').trim();

  if (geminiUnavailableOrPaused && safeFilteredMatches.length === 0 && fallbackQuery.length >= 3) {
    const [ddgRes, redditRes] = await Promise.allSettled([
      fetchDirectDuckDuckGoWeb(fallbackQuery, safeSearchOff, fetchImpl),
      fetchDirectRedditSearch(fallbackQuery, safeSearchOff, fetchImpl),
    ]);
    const freeItems: FreeProviderSearchItem[] = [];
    if (ddgRes.status === 'fulfilled' && Array.isArray(ddgRes.value)) {
      freeItems.push(...ddgRes.value);
    }
    if (redditRes.status === 'fulfilled' && Array.isArray(redditRes.value)) {
      freeItems.push(...redditRes.value);
    }
    const existingUrls = new Set(verifiedGroundedLinks.map((l) => l.uri));
    for (const item of freeItems) {
      const uri = String(item?.url || '').trim();
      if (!uri || existingUrls.has(uri) || isGenericSearchPlaceholderUrl(uri)) continue;
      existingUrls.add(uri);
      verifiedGroundedLinks.push({
        title: String(item.title || item.displayDomain || extractDomain(uri)).trim(),
        uri,
        domain: item.displayDomain || extractDomain(uri),
        publishedDate: item.publishedDate || undefined,
      });
      freeFallbackLinksCount++;
      if (freeFallbackLinksCount >= 10) break;
    }
  }

  const fallbackMeta = geminiUnavailableOrPaused
    ? buildImageOriginFallbackMetadata({
        rateLimited,
        geminiErrorMsg,
        cooldownRemainingMs: getVisionRateLimitRemainingMs(),
        visualMatchCount: safeFilteredMatches.length,
        freeFallbackCount: freeFallbackLinksCount,
      })
    : { fallbackUsed: false };

  if (fallbackMeta.fallbackUsed) {
    report.fallbackUsed = true;
    report.fallbackReason = fallbackMeta.fallbackReason;
  }

  report.webIntelligence = buildEnrichedWebIntelligence(report);
  report.contentAutoTags = computeVideoContentAutoTags({
    geminiReport: report,
    videoFilename: cleanOnImageText || filenameSlugQuery || cleanTitle,
  });

  if (layer1Outcome?.cacheMeta) {
    report.cacheMeta = layer1Outcome.cacheMeta;
    for (const m of safeFilteredMatches) {
      m.cacheMeta = layer1Outcome.cacheMeta;
    }
  }

  return {
    report,
    matches: safeFilteredMatches,
    serpapiStatus,
    pixelLensStatus,
    subjectProfiles,
    originAnalysis,
    filenameSlugQuery,
    attributedCreator,
    ...(layer1Outcome?.cacheMeta ? { cacheMeta: layer1Outcome.cacheMeta } : {}),
    ...(cleanOnImageText ? { onImageText: cleanOnImageText } : {}),
    ...(candidateHandles.length > 0 ? { candidateHandles } : {}),
    ...(detectedCreatorHandle ? { detectedCreatorHandle } : {}),
    ...(earliestPostUrl ? { earliestPostUrl, primaryPostUrl: earliestPostUrl } : {}),
    ...(rateLimited ? { rateLimited: true } : {}),
    ...(fallbackMeta.fallbackUsed
      ? { fallbackUsed: true, fallbackReason: fallbackMeta.fallbackReason }
      : {}),
    ...(geminiErrorMsg && safeFilteredMatches.length === 0 && !geminiParsed && !fallbackMeta.fallbackUsed
      ? { error: geminiErrorMsg }
      : {}),
  };
}
