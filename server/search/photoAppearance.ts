/**
 * Photo appearance analysis — the PersonTrace adaptation of FrameTrace-Pro's
 * Gemini "detective" visual profile (somatotype / ocular / complexion),
 * rebuilt responsibly for a person-research tool:
 *
 *  - Visible-trait descriptors only, each with a capped confidence and
 *    "estimated from photo" labeling. Estimates are never facts.
 *  - NO ethnicity/heritage/race inference, NO gender-identity claims
 *    (a carefully worded presentation descriptor at most).
 *  - NO precise height/weight from a photo. Height/weight are broad ranges
 *    only when the full body AND reference objects are visible, with low
 *    confidence; otherwise explicitly "not estimable from this photo".
 *    (FrameTrace's prompt asked for ft/in + lbs and heritage traits; both
 *    are deliberately dropped here.)
 *  - Cross-checked against structured Wikidata facts (height P2048, birth
 *    date, eye/hair color) as weak signals within existing confidence caps.
 *    A mismatch never tanks a candidate: people dye hair, wear contacts,
 *    age, and photos lie about scale.
 *
 * Privacy: uses the existing Gemini key handling (server env key, per
 * request, never persisted). The seed photo itself is never stored by this
 * module; it is sent inline to Gemini exactly as the reverse-image pipeline
 * already does, under the disclosure already shown in the UI.
 */
import { GoogleGenAI, Type } from '@google/genai';
import type {
  AppearanceCrossCheck,
  CandidateProfile,
  PhotoAppearanceAnalysis,
  PhotoAppearanceTrait,
  PhotoAppearanceTraitKey,
  PhotoSizeEstimate,
  WikidataPhysicalFacts,
} from '../../src/types/persontrace';

export const APPEARANCE_DISCLAIMER =
  'AI-estimated from the seed photo — may be wrong. Traits are visible descriptors only, not identity evidence on their own.';

const DEFAULT_MODEL = 'gemini-3.5-flash-lite';
const DEFAULT_TIMEOUT_MS = 15000;
/** ~6MB of image bytes; larger uploads are rejected before any API call. */
const MAX_IMAGE_BYTES = 6 * 1024 * 1024;

export const TRAIT_LABELS: Record<PhotoAppearanceTraitKey, string> = {
  eye_color: 'Eye color',
  hair: 'Hair',
  facial_hair: 'Facial hair',
  glasses: 'Glasses',
  distinguishing_features: 'Distinguishing features',
  age_range: 'Approximate age range',
  build: 'Build',
  skin_tone: 'Skin tone',
  presentation: 'Presentation',
};

/**
 * Per-trait confidence caps. A vision model reporting "98% sure" about eye
 * color from a compressed photo is overconfident by construction; caps keep
 * the UI honest regardless of what the model claims.
 */
export const TRAIT_CONFIDENCE_CAPS: Record<PhotoAppearanceTraitKey, number> = {
  eye_color: 85,
  hair: 90,
  facial_hair: 95,
  glasses: 95,
  distinguishing_features: 85,
  age_range: 70,
  build: 65,
  skin_tone: 80,
  presentation: 70,
};

export const HEIGHT_CONFIDENCE_CAP = 40;
export const WEIGHT_CONFIDENCE_CAP = 30;

/**
 * Values containing these terms are dropped entirely. The prompt forbids
 * them; this is the belt-and-suspenders check on model output, because a
 * trait value is free text and models drift.
 */
const BANNED_VALUE_PATTERN =
  /\b(ethnic\w*|heritage|racial|race|caucasian|african|asian|hispanic|latino|latina|arab|middle[- ]eastern|european descent|ancestry|biracial|mixed[- ]race|transgender|transsexual|biological(?:ly)? (?:male|female)|born (?:male|female)|gender identity)\b/i;

const AGE_BAND_PATTERN = /^\s*(\d{1,3})\s*[–—-]\s*(\d{1,3})\s*(?:years?|yrs?|yo)?\s*$/i;

export interface ParsedPhotoDataUrl {
  mimeType: string;
  base64: string;
  byteLength: number;
}

export function parsePhotoDataUrl(dataUrl: unknown): ParsedPhotoDataUrl | null {
  if (typeof dataUrl !== 'string') return null;
  const m = dataUrl.match(/^data:(image\/(?:png|jpe?g|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!m) return null;
  const byteLength = Math.floor((m[2].length * 3) / 4);
  if (byteLength <= 0 || byteLength > MAX_IMAGE_BYTES) return null;
  return { mimeType: m[1] === 'image/jpg' ? 'image/jpeg' : m[1], base64: m[2], byteLength };
}

function clampConfidence(value: unknown, cap: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  const scaled = n <= 1 ? n * 100 : n;
  return Math.max(0, Math.min(cap, Math.round(scaled)));
}

function cleanValue(value: unknown, maxLen = 120): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

const NOT_VISIBLE_PATTERN = /^(not visible|not estimable|unknown|n\/?a|none visible|occluded)\b/i;

/**
 * Normalize raw model JSON into a safe analysis. Pure and fixture-testable:
 * whitelists trait keys, caps confidences, drops banned/empty/not-visible
 * values, enforces decade age bands, and gates height/weight ranges on
 * full-body + reference-object visibility.
 */
export function normalizeAppearanceResponse(
  raw: unknown,
  model = DEFAULT_MODEL,
  now: Date = new Date()
): PhotoAppearanceAnalysis {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const personVisible = obj.personVisible !== false;
  const traits: PhotoAppearanceTrait[] = [];

  const rawTraits = Array.isArray(obj.traits) ? obj.traits : [];
  const seen = new Set<string>();
  for (const entry of rawTraits) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as Record<string, unknown>;
    const key = e.key as PhotoAppearanceTraitKey;
    if (!(key in TRAIT_LABELS) || seen.has(key)) continue;
    const value = cleanValue(e.value);
    if (!value || NOT_VISIBLE_PATTERN.test(value)) continue;
    if (BANNED_VALUE_PATTERN.test(value)) continue;
    const visibility =
      e.visibility === 'partially_visible'
        ? 'partially_visible'
        : e.visibility === 'not_visible'
          ? 'not_visible'
          : 'clearly_visible';
    if (visibility === 'not_visible') continue;
    if (key === 'age_range') {
      const band = value.match(AGE_BAND_PATTERN);
      if (!band) continue; // precise ages are not estimable; bands only
      const lo = Number(band[1]);
      const hi = Number(band[2]);
      if (!(lo >= 0 && hi > lo && hi - lo >= 5 && hi <= 110)) continue;
    }
    if (key === 'eye_color' && visibility !== 'clearly_visible') continue;
    seen.add(key);
    traits.push({
      key,
      label: TRAIT_LABELS[key],
      value: key === 'age_range' ? `${value.replace(/\s*(years?|yrs?|yo)\s*$/i, '')} years (approx.)` : value,
      confidence: clampConfidence(e.confidence, TRAIT_CONFIDENCE_CAPS[key]),
      visibility,
    });
  }

  const fullBodyVisible = obj.fullBodyVisible === true;
  const referenceObjectsVisible = obj.referenceObjectsVisible === true;
  const heightEstimate = normalizeSizeEstimate(obj.heightEstimate, {
    unit: 'cm',
    cap: HEIGHT_CONFIDENCE_CAP,
    minRangeWidth: 10,
    plausibleMin: 120,
    plausibleMax: 220,
    gated: fullBodyVisible && referenceObjectsVisible,
    gateBasis: 'Not estimable from this photo — height needs a full-body view with reference objects for scale.',
  });
  const weightEstimate = normalizeSizeEstimate(obj.weightEstimate, {
    unit: 'kg',
    cap: WEIGHT_CONFIDENCE_CAP,
    minRangeWidth: 15,
    plausibleMin: 35,
    plausibleMax: 200,
    gated: fullBodyVisible && referenceObjectsVisible,
    gateBasis: 'Not estimable from this photo — weight cannot be measured from an image.',
  });

  return {
    status: personVisible ? 'ok' : 'no_person_visible',
    model,
    analyzedAt: now.toISOString(),
    traits: personVisible ? traits : [],
    heightEstimate,
    weightEstimate,
    crossChecks: [],
    disclaimer: APPEARANCE_DISCLAIMER,
  };
}

function normalizeSizeEstimate(
  raw: unknown,
  opts: {
    unit: 'cm' | 'kg';
    cap: number;
    minRangeWidth: number;
    plausibleMin: number;
    plausibleMax: number;
    gated: boolean;
    gateBasis: string;
  }
): PhotoSizeEstimate {
  const notEstimable: PhotoSizeEstimate = {
    status: 'not_estimable',
    confidence: 0,
    basis: opts.gateBasis,
  };
  if (!opts.gated || !raw || typeof raw !== 'object') return notEstimable;
  const e = raw as Record<string, unknown>;
  let min = typeof e.min === 'number' ? e.min : Number(e.min);
  let max = typeof e.max === 'number' ? e.max : Number(e.max);
  if (!Number.isFinite(min) || !Number.isFinite(max)) return notEstimable;
  if (min > max) [min, max] = [max, min];
  // Widen suspiciously precise ranges instead of trusting them.
  if (max - min < opts.minRangeWidth) {
    const mid = (min + max) / 2;
    min = mid - opts.minRangeWidth / 2;
    max = mid + opts.minRangeWidth / 2;
  }
  min = Math.round(Math.max(opts.plausibleMin, min));
  max = Math.round(Math.min(opts.plausibleMax, max));
  if (max - min < opts.minRangeWidth / 2) return notEstimable;
  return {
    status: 'range',
    min,
    max,
    unit: opts.unit,
    confidence: clampConfidence(e.confidence, opts.cap),
    basis: 'Broad range estimated against visible reference objects — low confidence, not a measurement.',
  };
}

const APPEARANCE_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    personVisible: { type: Type.BOOLEAN },
    fullBodyVisible: { type: Type.BOOLEAN },
    referenceObjectsVisible: { type: Type.BOOLEAN },
    traits: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          key: {
            type: Type.STRING,
            enum: Object.keys(TRAIT_LABELS),
          },
          value: { type: Type.STRING },
          confidence: { type: Type.NUMBER },
          visibility: {
            type: Type.STRING,
            enum: ['clearly_visible', 'partially_visible', 'not_visible'],
          },
        },
        required: ['key', 'value', 'confidence', 'visibility'],
      },
    },
    heightEstimate: {
      type: Type.OBJECT,
      properties: {
        min: { type: Type.NUMBER },
        max: { type: Type.NUMBER },
        confidence: { type: Type.NUMBER },
      },
    },
    weightEstimate: {
      type: Type.OBJECT,
      properties: {
        min: { type: Type.NUMBER },
        max: { type: Type.NUMBER },
        confidence: { type: Type.NUMBER },
      },
    },
  },
  required: ['personVisible', 'fullBodyVisible', 'referenceObjectsVisible', 'traits'],
};

export const APPEARANCE_PROMPT = [
  'You are the photo appearance layer for Person Trace, an open-source public-footprint research tool.',
  'Describe ONLY visible physical traits of the person in this photo, as estimates with honest confidence (0-100).',
  '',
  'Rules:',
  '1. Traits to report when visible: eye_color (ONLY if eyes are clearly visible), hair (color, style, length), facial_hair, glasses, distinguishing_features (tattoos/piercings/scars ONLY if clearly visible), age_range (broad band like "40-49", never a precise age), build (neutral somatotype descriptor, e.g. "athletic build"), skin_tone (neutral descriptor, e.g. "light", "medium", "deep"), presentation (carefully worded, e.g. "masculine presentation" — presentation only, never identity).',
  '2. NEVER infer ethnicity, heritage, race, ancestry, nationality, religion, health, or gender identity. Do not mention them.',
  '3. If a trait is not visible, omit it or mark visibility not_visible. Never guess occluded traits.',
  '4. Height/weight: only provide heightEstimate/weightEstimate ranges (cm/kg) if the FULL body is visible AND reference objects of known size (door, furniture) are in frame. Ranges must be broad (height at least 10cm wide, weight at least 15kg wide) with low confidence. Otherwise omit both estimates entirely.',
  '5. Set fullBodyVisible and referenceObjectsVisible truthfully; they gate the size estimates.',
  '6. If no person is visible, set personVisible=false and traits=[].',
  '7. Confidence must reflect photo quality, angle, lighting, and occlusion. When unsure, lower it.',
].join('\n');

export interface PhotoAppearanceOptions {
  aiClient?: GoogleGenAI | null;
  model?: string;
  timeoutMs?: number;
  now?: Date;
}

function resolveDefaultClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || !apiKey.trim() || apiKey === 'MY_GEMINI_API_KEY') return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'PersonTrace-Engine/1.0' } },
  });
}

function emptyAnalysis(
  status: PhotoAppearanceAnalysis['status'],
  now: Date,
  error?: string
): PhotoAppearanceAnalysis {
  return {
    status,
    analyzedAt: now.toISOString(),
    traits: [],
    heightEstimate: {
      status: 'not_estimable',
      confidence: 0,
      basis: 'Not estimable from this photo.',
    },
    weightEstimate: {
      status: 'not_estimable',
      confidence: 0,
      basis: 'Not estimable from this photo.',
    },
    crossChecks: [],
    disclaimer: APPEARANCE_DISCLAIMER,
    ...(error ? { error } : {}),
  };
}

/**
 * Analyze the seed photo. Graceful degradation: no key -> status no_key
 * (panel explains), bad image -> error, model failure -> error. Never throws.
 */
export async function analyzePhotoAppearance(
  dataUrl: string,
  options: PhotoAppearanceOptions = {}
): Promise<PhotoAppearanceAnalysis> {
  const now = options.now || new Date();
  const parsed = parsePhotoDataUrl(dataUrl);
  if (!parsed) return emptyAnalysis('error', now, 'Unsupported or oversized photo.');
  const aiClient = options.aiClient !== undefined ? options.aiClient : resolveDefaultClient();
  if (!aiClient) return emptyAnalysis('no_key', now);

  const model = options.model || DEFAULT_MODEL;
  const timeoutMs = options.timeoutMs && options.timeoutMs > 0 ? options.timeoutMs : DEFAULT_TIMEOUT_MS;
  try {
    const response = await Promise.race([
      aiClient.models.generateContent({
        model,
        contents: [
          {
            role: 'user',
            parts: [
              { text: APPEARANCE_PROMPT },
              { inlineData: { mimeType: parsed.mimeType, data: parsed.base64 } },
            ],
          },
        ],
        config: {
          responseMimeType: 'application/json',
          responseSchema: APPEARANCE_RESPONSE_SCHEMA,
          ...(model.startsWith('gemini-helium') ? {} : { temperature: 0.1 }),
        },
      }),
      new Promise<never>((_, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`Appearance analysis timed out after ${timeoutMs}ms`)),
          timeoutMs
        );
        timer.unref?.();
      }),
    ]);
    const rawText = typeof response?.text === 'string' ? response.text.trim() : '';
    if (!rawText) return emptyAnalysis('error', now, 'Empty model response.');
    return normalizeAppearanceResponse(JSON.parse(rawText), model, now);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Appearance analysis failed.';
    return emptyAnalysis('error', now, message.slice(0, 200));
  }
}

// ---------------------------------------------------------------------------
// Cross-checks against structured facts (weak signals only)
// ---------------------------------------------------------------------------

function normalizeColor(value: string): string {
  return value
    .toLowerCase()
    .replace(/\b(dark|light|deep|pale|bright)\b/g, '')
    .replace(/[^a-z ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function colorAgrees(photoValue: string, referenceValue: string): boolean | null {
  const photo = normalizeColor(photoValue);
  const ref = normalizeColor(referenceValue);
  if (!photo || !ref) return null;
  const refTokens = ref.split(' ').filter((t) => t.length >= 3);
  if (refTokens.some((t) => photo.split(' ').includes(t))) return true;
  // Known changeable/ambiguous pairs stay inconclusive, never conflicts:
  // contacts, dye, lighting, and grey/white aging make color conflicts weak.
  return null;
}

/**
 * Compare photo estimates with Wikidata facts for the matched entity.
 * Verdicts are deliberately conservative: color/age disagreements are
 * inconclusive (hair dye, contacts, old photos), height outside the broad
 * range is a mild conflict. Signal weights are small by design.
 */
export function crossCheckAppearance(
  analysis: PhotoAppearanceAnalysis,
  facts: WikidataPhysicalFacts | null | undefined,
  now: Date = new Date()
): AppearanceCrossCheck[] {
  if (!facts || analysis.status !== 'ok') return [];
  const checks: AppearanceCrossCheck[] = [];
  const trait = (key: PhotoAppearanceTraitKey) =>
    analysis.traits.find((t) => t.key === key);

  if (facts.heightCm && analysis.heightEstimate.status === 'range') {
    const { min, max } = analysis.heightEstimate;
    const inside = facts.heightCm >= (min ?? 0) && facts.heightCm <= (max ?? 0);
    checks.push({
      trait: 'Height',
      photoValue: `${min}–${max} cm (estimated range)`,
      referenceValue: `${Math.round(facts.heightCm)} cm`,
      source: 'Wikidata',
      sourceUrl: facts.sourceUrl,
      verdict: inside ? 'agrees' : 'conflicts',
      note: inside
        ? 'Recorded height falls inside the broad photo range.'
        : 'Recorded height falls outside the broad photo range — weak signal only; photo scale estimates are unreliable.',
      signalWeight: inside ? 0.3 : -0.2,
    });
  }

  const ageTrait = trait('age_range');
  if (facts.birthDate && ageTrait) {
    const band = ageTrait.value.match(/^\s*(\d{1,3})\s*[–—-]\s*(\d{1,3})\b/);
    const birthYear = Number(facts.birthDate.slice(0, 4));
    if (band && Number.isFinite(birthYear)) {
      const ageNow = now.getFullYear() - birthYear;
      const lo = Number(band[1]);
      const hi = Number(band[2]);
      const overlaps = ageNow >= lo - 5 && ageNow <= hi + 5;
      checks.push({
        trait: 'Approximate age',
        photoValue: ageTrait.value,
        referenceValue: `Born ${facts.birthDate.slice(0, 4)} (age ~${ageNow} now)`,
        source: 'Wikidata',
        sourceUrl: facts.sourceUrl,
        verdict: overlaps ? 'agrees' : 'inconclusive',
        note: overlaps
          ? 'Estimated age band is consistent with the recorded birth year.'
          : 'Age band differs from recorded birth year — photo may be old, or the estimate is off. Inconclusive.',
        signalWeight: overlaps ? 0.2 : 0,
      });
    }
  }

  const eyeTrait = trait('eye_color');
  if (facts.eyeColor && eyeTrait) {
    const agrees = colorAgrees(eyeTrait.value, facts.eyeColor);
    checks.push({
      trait: 'Eye color',
      photoValue: eyeTrait.value,
      referenceValue: facts.eyeColor,
      source: 'Wikidata',
      sourceUrl: facts.sourceUrl,
      verdict: agrees ? 'agrees' : 'inconclusive',
      note: agrees
        ? 'Eye color matches the recorded value.'
        : 'Eye color differs — contacts and lighting make this inconclusive.',
      signalWeight: agrees ? 0.25 : 0,
    });
  }

  const hairTrait = trait('hair');
  if (facts.hairColor && hairTrait) {
    const agrees = colorAgrees(hairTrait.value, facts.hairColor);
    checks.push({
      trait: 'Hair color',
      photoValue: hairTrait.value,
      referenceValue: facts.hairColor,
      source: 'Wikidata',
      sourceUrl: facts.sourceUrl,
      verdict: agrees ? 'agrees' : 'inconclusive',
      note: agrees
        ? 'Hair color matches the recorded value.'
        : 'Hair color differs — dye and aging make this inconclusive.',
      signalWeight: agrees ? 0.2 : 0,
    });
  }

  return checks;
}

/**
 * Fold cross-checks into the matching candidate as a weak signal.
 * Bounded by construction: at most +2 / -3 confidence points, only for a
 * candidate whose label matches the Wikidata entity, and never above the
 * existing 90 ceiling. Appearance alone cannot make or break a candidate.
 */
export function applyAppearanceCrossChecks(
  candidates: CandidateProfile[],
  checks: AppearanceCrossCheck[],
  entityLabel: string | undefined
): CandidateProfile[] {
  if (!checks.length || !entityLabel) return candidates;
  const totalWeight = checks.reduce((sum, c) => sum + c.signalWeight, 0);
  if (totalWeight === 0) return candidates;
  const entityTokens = entityLabel.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length >= 3);
  if (!entityTokens.length) return candidates;
  const delta = Math.max(-3, Math.min(2, Math.round(totalWeight * 4)));
  if (delta === 0) return candidates;

  return candidates.map((candidate) => {
    const label = candidate.label.toLowerCase();
    if (!entityTokens.every((t) => label.includes(t))) return candidate;
    const agrees = checks.filter((c) => c.verdict === 'agrees').length;
    return {
      ...candidate,
      confidence: Math.max(0, Math.min(90, candidate.confidence + delta)),
      signals: [
        ...candidate.signals,
        {
          type: 'appearance_match' as const,
          value: `Photo appearance ${delta > 0 ? 'consistent with' : 'partly inconsistent with'} Wikidata facts (${agrees}/${checks.length} checks agree; weak signal)`,
          weight: Math.min(0.35, Math.abs(totalWeight)),
        },
      ],
    };
  });
}
