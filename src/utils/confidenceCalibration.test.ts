import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calibrateDeterministicConfidence,
  calibrateGeminiConfidence,
  confidenceBand,
  hasNegativeIdentityCue,
  type DeterministicEvidence,
} from './confidenceCalibration';
import type { EntityMatchSignal } from '../types/persontrace';

const base: DeterministicEvidence = {
  emailMatched: false,
  domainMatched: false,
  aliasMatched: false,
  strongSeedSources: 0,
  matchedSources: 3,
  nameMentionRatio: 1,
  sharedOrgCount: 1,
  sharedRoleCount: 1,
  recurringHandleCount: 0,
  competingNameSources: 0,
  seedHasIdentifiers: false,
  aliasOnlySeed: false,
};

test('deterministic: name+org+role cluster without seed link stays moderate', () => {
  const conf = calibrateDeterministicConfidence(base);
  assert.ok(conf >= 50 && conf < 60, `expected moderate, got ${conf}`);
});

test('deterministic: unmatched seed identifiers cap confidence low', () => {
  const conf = calibrateDeterministicConfidence({ ...base, seedHasIdentifiers: true });
  assert.ok(conf <= 32, `expected <=32, got ${conf}`);
});

test('deterministic: bare name mentions are low confidence', () => {
  const conf = calibrateDeterministicConfidence({
    ...base,
    sharedOrgCount: 0,
    sharedRoleCount: 0,
  });
  assert.ok(conf <= 35, `expected <=35, got ${conf}`);
});

test('deterministic: email+domain+alias corroboration reaches high band, capped', () => {
  const conf = calibrateDeterministicConfidence({
    ...base,
    emailMatched: true,
    domainMatched: true,
    aliasMatched: true,
    strongSeedSources: 3,
    seedHasIdentifiers: true,
  });
  assert.ok(conf >= 80 && conf <= 88, `expected 80-88, got ${conf}`);
});

test('deterministic: alias-only seed is capped for handle-reuse risk', () => {
  const conf = calibrateDeterministicConfidence({
    ...base,
    aliasMatched: true,
    strongSeedSources: 3,
    seedHasIdentifiers: true,
    aliasOnlySeed: true,
    nameMentionRatio: 0.5,
  });
  assert.ok(conf <= 68, `expected <=68, got ${conf}`);
});

test('deterministic: competing homonym sources reduce confidence', () => {
  const clean = calibrateDeterministicConfidence(base);
  const contested = calibrateDeterministicConfidence({ ...base, competingNameSources: 3 });
  assert.ok(contested < clean);
});

const sig = (type: EntityMatchSignal['type']): EntityMatchSignal => ({
  type,
  value: 'x',
  weight: 0.8,
});

test('gemini: employer-only and name-only claims are capped below high band', () => {
  assert.equal(calibrateGeminiConfidence(98, [sig('employer')]), 58);
  assert.equal(calibrateGeminiConfidence(95, [sig('name_only')]), 38);
  assert.equal(calibrateGeminiConfidence(95, []), 35);
});

test('gemini: username-only claim is shrunk and capped', () => {
  assert.equal(calibrateGeminiConfidence(91, [sig('username_match')]), 72);
});

test('gemini: multiple strong identifiers shrink less', () => {
  assert.equal(
    calibrateGeminiConfidence(92, [sig('exact_email'), sig('username_match')]),
    85
  );
  assert.equal(calibrateGeminiConfidence(145, [sig('exact_email'), sig('domain_match')]), 90);
});

test('gemini: fan/parody source cues cap confidence regardless of handle', () => {
  assert.equal(
    calibrateGeminiConfidence(91, [sig('username_match')], [
      'Nina Petrova (@ninapetrova) Fan account. Not affiliated.',
    ]),
    35
  );
  assert.ok(hasNegativeIdentityCue('unofficial parody account'));
  assert.ok(!hasNegativeIdentityCue('Official profile of the researcher'));
});

test('gemini: fractional and invalid confidences normalize safely', () => {
  assert.equal(calibrateGeminiConfidence(0.5, [sig('employer')]), 43);
  assert.equal(calibrateGeminiConfidence(0, [sig('exact_email')]), 0);
  assert.equal(calibrateGeminiConfidence(-12, [sig('exact_email')]), 0);
});

test('confidence bands align with eval thresholds', () => {
  assert.equal(confidenceBand(85).label, 'High');
  assert.equal(confidenceBand(60).label, 'High');
  assert.equal(confidenceBand(59).label, 'Moderate');
  assert.equal(confidenceBand(35).label, 'Moderate');
  assert.equal(confidenceBand(34).label, 'Low');
});
