/**
 * Offline confidence / disambiguation evaluation.
 *
 * Runs the deterministic fallback clusterer (and, when a case carries a
 * `recordedGemini` payload, the Gemini-result normalizer) against a labeled,
 * fully synthetic dataset. No network, no API keys: safe for CI.
 *
 * Usage:
 *   bun run eval:confidence              # print report
 *   bun run eval:confidence -- --check   # exit 1 if regression thresholds fail
 *   bun run eval:confidence -- --write   # also write latest-report.json/.md
 *   bun run eval:confidence -- --dataset path/to/cases.json
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildDeterministicFallbackDisambiguation,
  normalizeDisambiguationResult,
} from '../../server/search/disambiguate';
import type {
  CandidateProfile,
  DisambiguatedSource,
  PersonSeedInput,
} from '../../src/types/persontrace';

export interface EvalSource extends DisambiguatedSource {
  /** Ground truth: does this source describe the seed person? */
  samePerson: boolean;
}

export interface EvalCase {
  id: string;
  category: string;
  description: string;
  seed: Partial<PersonSeedInput>;
  sources: EvalSource[];
  /** Optional recorded raw Gemini JSON payload for this case (replayed offline). */
  recordedGemini?: unknown;
}

export interface CandidateOutcome {
  caseId: string;
  category: string;
  confidence: number;
  /** Fraction of candidate sources that truly describe the seed person. */
  sourcePrecision: number;
  trueSources: number;
  falseSources: number;
  /** Identity-correct: at least 75% of its sources are the seed person. */
  correct: boolean;
  contaminated: boolean;
}

export interface CaseOutcome {
  caseId: string;
  category: string;
  /** Clusterable ground truth exists (>= 2 sources about the seed person). */
  expectCandidate: boolean;
  candidates: CandidateOutcome[];
  /** Source-level clustering quality for the top candidate (0 when none). */
  sourcePrecision: number;
  sourceRecall: number;
}

export interface ThresholdMetrics {
  threshold: number;
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  trueNegatives: number;
  accuracy: number;
  precision: number;
  recall: number;
  /** FP / all cases — how often a user sees a wrong person at/above threshold. */
  falsePositiveRatePerCase: number;
  /** FP / (TP + FP) — share of at/above-threshold candidates that are wrong. */
  falseDiscoveryRate: number;
}

export interface CalibrationBin {
  range: string;
  count: number;
  meanPredicted: number;
  observedAccuracy: number;
}

export interface EvalReport {
  mode: 'deterministic' | 'recorded-gemini';
  caseCount: number;
  candidateCount: number;
  cases: CaseOutcome[];
  thresholds: ThresholdMetrics[];
  calibration: CalibrationBin[];
  /** Mean squared error of confidence/100 vs candidate correctness. */
  brierScore: number;
  meanSourcePrecision: number;
  meanSourceRecall: number;
  contaminatedCandidates: number;
}

export const EVAL_THRESHOLDS = [35, 50, 60, 75] as const;

/**
 * Regression gates for CI. The critical error for PersonTrace is presenting
 * the wrong person confidently, so the high-confidence false-positive budget
 * is zero on this synthetic set; overall accuracy has a floor.
 */
export const REGRESSION_GATES = {
  /** No wrong-person candidate may score at/above this confidence. */
  maxFalsePositivesAtOrAbove60: 0,
  maxFalsePositivesAtOrAbove75: 0,
  minAccuracyAt60: 0.8,
  maxBrierScore: 0.2,
} as const;

const CALIBRATION_BINS: Array<{ range: string; min: number; max: number }> = [
  { range: '0-34', min: 0, max: 34 },
  { range: '35-49', min: 35, max: 49 },
  { range: '50-64', min: 50, max: 64 },
  { range: '65-79', min: 65, max: 79 },
  { range: '80-100', min: 80, max: 100 },
];

export function loadDataset(path?: string): EvalCase[] {
  const here = dirname(fileURLToPath(import.meta.url));
  const datasetPath = path ? resolve(path) : join(here, 'dataset.json');
  const parsed = JSON.parse(readFileSync(datasetPath, 'utf8')) as
    | EvalCase[]
    | { cases: EvalCase[] };
  const cases = Array.isArray(parsed) ? parsed : parsed.cases;
  validateDataset(cases);
  return cases;
}

export function validateDataset(cases: EvalCase[]): void {
  if (!Array.isArray(cases) || cases.length === 0) {
    throw new Error('Eval dataset must be a non-empty array of cases.');
  }
  const ids = new Set<string>();
  for (const c of cases) {
    if (!c.id || ids.has(c.id)) throw new Error(`Duplicate or missing case id: ${c.id}`);
    ids.add(c.id);
    if (!c.category || !c.description) throw new Error(`Case ${c.id} needs category + description.`);
    if (!Array.isArray(c.sources) || c.sources.length === 0) {
      throw new Error(`Case ${c.id} needs at least one source.`);
    }
    const urls = new Set<string>();
    for (const s of c.sources) {
      if (!s.url || urls.has(s.url)) throw new Error(`Case ${c.id} has duplicate/missing source URL.`);
      urls.add(s.url);
      if (typeof s.samePerson !== 'boolean') {
        throw new Error(`Case ${c.id} source ${s.url} needs a boolean samePerson label.`);
      }
    }
  }
}

function scoreCandidate(
  evalCase: EvalCase,
  candidate: CandidateProfile
): CandidateOutcome {
  const truthByUrl = new Map(evalCase.sources.map((s) => [s.url, s.samePerson]));
  let trueSources = 0;
  let falseSources = 0;
  for (const src of candidate.sources) {
    if (truthByUrl.get(src.url)) trueSources += 1;
    else falseSources += 1;
  }
  const total = trueSources + falseSources;
  const sourcePrecision = total === 0 ? 0 : trueSources / total;
  return {
    caseId: evalCase.id,
    category: evalCase.category,
    confidence: candidate.confidence,
    sourcePrecision,
    trueSources,
    falseSources,
    correct: sourcePrecision >= 0.75 && trueSources >= 1,
    contaminated: falseSources > 0,
  };
}

export function evaluateCases(
  cases: EvalCase[],
  mode: EvalReport['mode'] = 'deterministic'
): EvalReport {
  validateDataset(cases);
  const usable =
    mode === 'recorded-gemini' ? cases.filter((c) => c.recordedGemini !== undefined) : cases;

  const caseOutcomes: CaseOutcome[] = usable.map((evalCase) => {
    const plainSources: DisambiguatedSource[] = evalCase.sources.map(
      ({ samePerson: _samePerson, ...rest }) => rest
    );
    const result =
      mode === 'recorded-gemini'
        ? normalizeDisambiguationResult(evalCase.recordedGemini, evalCase.seed, plainSources)
        : buildDeterministicFallbackDisambiguation(evalCase.seed, plainSources);
    const candidates = result.candidates.map((cand) => scoreCandidate(evalCase, cand));
    const totalTrue = evalCase.sources.filter((s) => s.samePerson).length;
    const top = candidates[0];
    return {
      caseId: evalCase.id,
      category: evalCase.category,
      expectCandidate: totalTrue >= 2,
      candidates,
      sourcePrecision: top ? top.sourcePrecision : 0,
      sourceRecall: top && totalTrue > 0 ? top.trueSources / totalTrue : 0,
    };
  });

  const allCandidates = caseOutcomes.flatMap((c) => c.candidates);

  const thresholds: ThresholdMetrics[] = EVAL_THRESHOLDS.map((threshold) => {
    let tp = 0;
    let fp = 0;
    let fn = 0;
    let tn = 0;
    for (const outcome of caseOutcomes) {
      const top = outcome.candidates[0];
      const predicted = Boolean(top && top.confidence >= threshold);
      if (predicted && top.correct) tp += 1;
      else if (predicted && !top.correct) fp += 1;
      else if (!predicted && outcome.expectCandidate) fn += 1;
      else tn += 1;
    }
    const total = Math.max(1, caseOutcomes.length);
    return {
      threshold,
      truePositives: tp,
      falsePositives: fp,
      falseNegatives: fn,
      trueNegatives: tn,
      accuracy: (tp + tn) / total,
      precision: tp + fp === 0 ? 1 : tp / (tp + fp),
      recall: tp + fn === 0 ? 1 : tp / (tp + fn),
      falsePositiveRatePerCase: fp / total,
      falseDiscoveryRate: tp + fp === 0 ? 0 : fp / (tp + fp),
    };
  });

  const calibration: CalibrationBin[] = CALIBRATION_BINS.map((bin) => {
    const inBin = allCandidates.filter(
      (c) => c.confidence >= bin.min && c.confidence <= bin.max
    );
    return {
      range: bin.range,
      count: inBin.length,
      meanPredicted:
        inBin.length === 0
          ? 0
          : inBin.reduce((sum, c) => sum + c.confidence, 0) / inBin.length / 100,
      observedAccuracy:
        inBin.length === 0
          ? 0
          : inBin.filter((c) => c.correct).length / inBin.length,
    };
  });

  const brierScore =
    allCandidates.length === 0
      ? 0
      : allCandidates.reduce((sum, c) => {
          const p = c.confidence / 100;
          const y = c.correct ? 1 : 0;
          return sum + (p - y) ** 2;
        }, 0) / allCandidates.length;

  const positiveCases = caseOutcomes.filter((c) => c.expectCandidate);
  return {
    mode,
    caseCount: caseOutcomes.length,
    candidateCount: allCandidates.length,
    cases: caseOutcomes,
    thresholds,
    calibration,
    brierScore,
    meanSourcePrecision:
      positiveCases.length === 0
        ? 0
        : positiveCases.reduce((s, c) => s + c.sourcePrecision, 0) / positiveCases.length,
    meanSourceRecall:
      positiveCases.length === 0
        ? 0
        : positiveCases.reduce((s, c) => s + c.sourceRecall, 0) / positiveCases.length,
    contaminatedCandidates: allCandidates.filter((c) => c.contaminated).length,
  };
}

export function checkRegressionGates(report: EvalReport): string[] {
  const failures: string[] = [];
  const at = (t: number) => report.thresholds.find((m) => m.threshold === t);
  const at60 = at(60);
  const at75 = at(75);
  if (at60 && at60.falsePositives > REGRESSION_GATES.maxFalsePositivesAtOrAbove60) {
    failures.push(
      `${at60.falsePositives} wrong-person candidate(s) at >=60 confidence (budget ${REGRESSION_GATES.maxFalsePositivesAtOrAbove60})`
    );
  }
  if (at75 && at75.falsePositives > REGRESSION_GATES.maxFalsePositivesAtOrAbove75) {
    failures.push(
      `${at75.falsePositives} wrong-person candidate(s) at >=75 confidence (budget ${REGRESSION_GATES.maxFalsePositivesAtOrAbove75})`
    );
  }
  if (at60 && at60.accuracy < REGRESSION_GATES.minAccuracyAt60) {
    failures.push(
      `accuracy@60 ${(at60.accuracy * 100).toFixed(1)}% below floor ${REGRESSION_GATES.minAccuracyAt60 * 100}%`
    );
  }
  if (report.brierScore > REGRESSION_GATES.maxBrierScore) {
    failures.push(
      `Brier score ${report.brierScore.toFixed(3)} above ceiling ${REGRESSION_GATES.maxBrierScore}`
    );
  }
  return failures;
}

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;

export function formatReport(report: EvalReport): string {
  const lines: string[] = [];
  lines.push(
    `PersonTrace confidence eval (${report.mode}) — ${report.caseCount} cases, ${report.candidateCount} candidates`
  );
  lines.push(
    `Brier score ${report.brierScore.toFixed(3)} · mean source precision ${pct(report.meanSourcePrecision)} · mean source recall ${pct(report.meanSourceRecall)} · contaminated candidates ${report.contaminatedCandidates}`
  );
  lines.push('');
  lines.push('Threshold metrics (top candidate per case):');
  lines.push('  thr   TP  FP  FN  TN   accuracy  precision  recall  FP/case  false-discovery');
  for (const m of report.thresholds) {
    lines.push(
      `  ${String(m.threshold).padStart(3)}  ${String(m.truePositives).padStart(3)} ${String(m.falsePositives).padStart(3)} ${String(m.falseNegatives).padStart(3)} ${String(m.trueNegatives).padStart(3)}   ${pct(m.accuracy).padStart(8)}  ${pct(m.precision).padStart(9)}  ${pct(m.recall).padStart(6)}  ${pct(m.falsePositiveRatePerCase).padStart(7)}  ${pct(m.falseDiscoveryRate).padStart(15)}`
    );
  }
  lines.push('');
  lines.push('Calibration (predicted confidence vs observed candidate correctness):');
  for (const bin of report.calibration) {
    lines.push(
      `  ${bin.range.padStart(7)}  n=${String(bin.count).padStart(2)}  predicted ${pct(bin.meanPredicted).padStart(6)}  observed ${pct(bin.observedAccuracy).padStart(6)}`
    );
  }
  const wrong = report.cases.flatMap((c) =>
    c.candidates.filter((cand) => !cand.correct).map((cand) => ({ c, cand }))
  );
  const missed = report.cases.filter(
    (c) => c.expectCandidate && (c.candidates.length === 0 || c.candidates[0].confidence < 60)
  );
  if (wrong.length > 0) {
    lines.push('');
    lines.push('Wrong-person candidates:');
    for (const { c, cand } of wrong) {
      lines.push(
        `  ${c.caseId} [${c.category}] confidence ${cand.confidence}, source precision ${pct(cand.sourcePrecision)} (${cand.trueSources} true / ${cand.falseSources} false)`
      );
    }
  }
  if (missed.length > 0) {
    lines.push('');
    lines.push('Missed / low-confidence true clusters (<60):');
    for (const c of missed) {
      const top = c.candidates[0];
      lines.push(
        `  ${c.caseId} [${c.category}] ${top ? `confidence ${top.confidence}` : 'no candidate'}`
      );
    }
  }
  return lines.join('\n');
}

function main(argv: string[]): void {
  const datasetIdx = argv.indexOf('--dataset');
  const cases = loadDataset(datasetIdx >= 0 ? argv[datasetIdx + 1] : undefined);
  const deterministic = evaluateCases(cases, 'deterministic');
  console.log(formatReport(deterministic));

  const geminiCases = cases.filter((c) => c.recordedGemini !== undefined);
  let gemini: EvalReport | null = null;
  if (geminiCases.length > 0) {
    gemini = evaluateCases(cases, 'recorded-gemini');
    console.log('');
    console.log(formatReport(gemini));
  }

  if (argv.includes('--write')) {
    const here = dirname(fileURLToPath(import.meta.url));
    const payload = { generatedAt: new Date().toISOString(), deterministic, gemini };
    writeFileSync(join(here, 'latest-report.json'), `${JSON.stringify(payload, null, 2)}\n`);
    writeFileSync(
      join(here, 'latest-report.md'),
      `# Confidence eval report\n\n\`\`\`\n${formatReport(deterministic)}${gemini ? `\n\n${formatReport(gemini)}` : ''}\n\`\`\`\n`
    );
    console.log('\nWrote eval/confidence/latest-report.json and latest-report.md');
  }

  if (argv.includes('--check')) {
    // Recorded-Gemini fixtures are a small hand-written set, so they gate
    // only on the critical error (wrong person at high confidence), not on
    // accuracy/Brier floors meant for the full deterministic set.
    const failures = [
      ...checkRegressionGates(deterministic),
      ...(gemini
        ? checkRegressionGates(gemini)
            .filter((f) => f.includes('wrong-person'))
            .map((f) => `recorded-gemini: ${f}`)
        : []),
    ];
    if (failures.length > 0) {
      console.error('\nRegression gates FAILED:');
      for (const f of failures) console.error(`  - ${f}`);
      process.exit(1);
    }
    console.log('\nRegression gates passed.');
  }
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main(process.argv.slice(2));
}
