import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkRegressionGates,
  evaluateCases,
  loadDataset,
  validateDataset,
} from '../../eval/confidence/runEval';

test('eval dataset is valid, synthetic-sized, and covers required categories', () => {
  const cases = loadDataset();
  validateDataset(cases);
  assert.ok(cases.length >= 30 && cases.length <= 60, `got ${cases.length} cases`);
  const categories = new Set(cases.map((c) => c.category));
  for (const required of [
    'clear-match',
    'same-name',
    'alias-variant',
    'sparse',
    'conflicting',
    'username-only',
    'email-domain',
  ]) {
    assert.ok(categories.has(required), `missing category ${required}`);
  }
  // Every case must carry ground-truth labels on every source.
  for (const c of cases) {
    assert.ok(c.sources.every((s) => typeof s.samePerson === 'boolean'));
  }
});

test('deterministic pipeline passes confidence regression gates', () => {
  const report = evaluateCases(loadDataset(), 'deterministic');
  assert.deepEqual(checkRegressionGates(report), []);
  const at60 = report.thresholds.find((m) => m.threshold === 60);
  assert.ok(at60);
  assert.equal(at60.falsePositives, 0, 'no wrong person at high confidence');
  assert.ok(at60.accuracy >= 0.8);
});

test('recorded Gemini fixtures produce no high-confidence wrong person', () => {
  const report = evaluateCases(loadDataset(), 'recorded-gemini');
  assert.ok(report.caseCount >= 5);
  for (const threshold of [60, 75]) {
    const m = report.thresholds.find((t) => t.threshold === threshold);
    assert.equal(m?.falsePositives, 0, `FP at ${threshold}`);
  }
});

test('eval metrics are internally consistent', () => {
  const report = evaluateCases(loadDataset(), 'deterministic');
  for (const m of report.thresholds) {
    assert.equal(
      m.truePositives + m.falsePositives + m.falseNegatives + m.trueNegatives,
      report.caseCount
    );
    assert.ok(m.accuracy >= 0 && m.accuracy <= 1);
    assert.ok(m.falseDiscoveryRate >= 0 && m.falseDiscoveryRate <= 1);
  }
  const binned = report.calibration.reduce((sum, b) => sum + b.count, 0);
  assert.equal(binned, report.candidateCount);
  assert.ok(report.brierScore >= 0 && report.brierScore <= 1);
});
