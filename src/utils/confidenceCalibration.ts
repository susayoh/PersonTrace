import type { EntityMatchSignal } from '../types/persontrace';

/**
 * Confidence calibration for candidate profiles.
 *
 * Confidence here is an *estimate that the candidate is the seed person*,
 * tuned against the labeled synthetic eval set in `eval/confidence/`
 * (`bun run eval:confidence`). It is not a verified probability: the eval
 * set is synthetic, so treat the number as a ranking/honesty signal and
 * always read the underlying signals.
 *
 * Design principles, driven by eval failures:
 * - A cluster with no seed-identifier link (email/domain/alias) can be a
 *   same-name homonym no matter how internally consistent it looks, so it
 *   is capped in the "moderate" band at best — and lower when the seed
 *   *had* identifiers that simply never matched.
 * - Exact email is the strongest single signal; a bare username is weaker
 *   (handles get reused, fan/parody accounts exist); employer/name-only
 *   evidence never reaches the high band on its own.
 * - Competing same-name sources that did not join the cluster reduce
 *   confidence: ambiguity is evidence too.
 */

export interface DeterministicEvidence {
  emailMatched: boolean;
  domainMatched: boolean;
  aliasMatched: boolean;
  /** Sources carrying a strong seed-identifier link (email/domain/alias). */
  strongSeedSources: number;
  matchedSources: number;
  /** Fraction of matched sources that mention the seed name (0-1). */
  nameMentionRatio: number;
  sharedOrgCount: number;
  sharedRoleCount: number;
  recurringHandleCount: number;
  /** Same-name sources left out of the cluster (competing homonyms). */
  competingNameSources: number;
  /** Seed supplied alias/email/domain (so absence of a match is informative). */
  seedHasIdentifiers: boolean;
  /** Seed supplied only an alias (handle-reuse risk). */
  aliasOnlySeed: boolean;
  verifiedLinkCount?: number;
  oneWayLinkCount?: number;
}

export const DETERMINISTIC_CONFIDENCE_CAP = 88;
export const NO_SEED_LINK_CAP = 58;
export const UNMATCHED_IDENTIFIERS_CAP = 32;
export const ALIAS_ONLY_CAP = 68;

export function calibrateDeterministicConfidence(ev: DeterministicEvidence): number {
  const identifierBonus = Math.min(
    34,
    (ev.emailMatched ? 22 : 0) + (ev.domainMatched ? 16 : 0) + (ev.aliasMatched ? 14 : 0)
  );
  let score =
    20 +
    identifierBonus +
    Math.min(12, ev.strongSeedSources * 4) +
    Math.min(16, ev.matchedSources * 4) +
    Math.min(20, ev.sharedOrgCount * 10) +
    Math.min(12, ev.sharedRoleCount * 6) +
    Math.min(12, ev.recurringHandleCount * 6) +
    Math.round(Math.max(0, Math.min(1, ev.nameMentionRatio)) * 12) +
    Math.min(12, (ev.verifiedLinkCount || 0) * 6) +
    Math.min(4, (ev.oneWayLinkCount || 0) * 2) -
    Math.min(12, ev.competingNameSources * 3);

  if (ev.strongSeedSources === 0 && !(ev.verifiedLinkCount && ev.verifiedLinkCount > 0)) {
    score = Math.min(score, ev.seedHasIdentifiers ? UNMATCHED_IDENTIFIERS_CAP : NO_SEED_LINK_CAP);
  }
  const contextFree =
    ev.strongSeedSources === 0 &&
    ev.sharedOrgCount === 0 &&
    ev.sharedRoleCount === 0 &&
    ev.recurringHandleCount === 0;
  if (contextFree) {
    // Bare name mentions with no corroborating context at all.
    score = Math.min(score, 35);
  }
  if (ev.aliasOnlySeed) {
    score = Math.min(score, ALIAS_ONLY_CAP);
  }
  return Math.max(5, Math.min(DETERMINISTIC_CONFIDENCE_CAP, Math.round(score)));
}

/**
 * Caps for model-self-reported (Gemini) confidence, by strongest signal the
 * model actually cited. A confident number backed only by "same employer"
 * or "same name" is exactly how a homonym ends up in a dossier, so those
 * caps sit below the high band no matter what the model claims.
 */
export const GEMINI_SIGNAL_CAPS: Record<string, number> = {
  exact_email: 90,
  dhash_avatar: 90,
  username_match: 72,
  domain_match: 78,
  verified_link: 88,
  identity_link: 58,
  // Photo appearance consistency is a weak signal: hair dye, contacts, and
  // old photos make it corroboration at best, never identification.
  appearance_match: 58,
  employer: 58,
  location: 52,
  name_only: 38,
};
export const GEMINI_NO_SIGNAL_CAP = 35;
/** Fan/parody/unofficial accounts are not the person, whatever the handle says. */
export const NEGATIVE_CUE_CAP = 35;

const NEGATIVE_CUE_PATTERN =
  /\b(?:fan account|parody|unofficial|not affiliated|not the real|impersonat\w*|tribute account)\b/i;

export function hasNegativeIdentityCue(text: string): boolean {
  return NEGATIVE_CUE_PATTERN.test(text || '');
}

export function calibrateGeminiConfidence(
  rawConfidence: number,
  signals: EntityMatchSignal[],
  sourceTexts: string[] = []
): number {
  const scaled =
    rawConfidence > 0 && rawConfidence <= 1 ? rawConfidence * 100 : rawConfidence;
  if (!Number.isFinite(scaled) || scaled <= 0) return 0;

  const types = new Set(signals.map((s) => s.type));
  const strongCount = ['exact_email', 'dhash_avatar', 'username_match', 'domain_match', 'verified_link'].filter(
    (t) => types.has(t as EntityMatchSignal['type'])
  ).length;
  // Self-reported scores run hot; shrink them, less when several independent
  // strong identifiers corroborate each other.
  const shrink = strongCount >= 2 ? 0.92 : 0.85;
  let score = scaled * shrink;

  const cap =
    signals.length === 0
      ? GEMINI_NO_SIGNAL_CAP
      : Math.max(...signals.map((s) => GEMINI_SIGNAL_CAPS[s.type] ?? GEMINI_NO_SIGNAL_CAP));
  score = Math.min(score, cap);

  if (sourceTexts.some((t) => hasNegativeIdentityCue(t))) {
    score = Math.min(score, NEGATIVE_CUE_CAP);
  }
  return Math.max(0, Math.min(90, Math.round(score)));
}

export interface ConfidenceBand {
  label: 'High' | 'Moderate' | 'Low';
  /** Plain-language meaning, shown as a tooltip next to the badge. */
  description: string;
}

export function confidenceBand(confidence: number): ConfidenceBand {
  if (confidence >= 60) {
    return {
      label: 'High',
      description:
        'High estimated confidence: corroborating seed identifiers matched. Still an estimate — check the signals before relying on it.',
    };
  }
  if (confidence >= 35) {
    return {
      label: 'Moderate',
      description:
        'Moderate estimated confidence: consistent evidence, but no decisive identifier match. Could be a same-name person — verify before relying on it.',
    };
  }
  return {
    label: 'Low',
    description:
      'Low estimated confidence: weak or name-only evidence. Treat as a lead, not a match.',
  };
}
