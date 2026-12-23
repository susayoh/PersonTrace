import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  constantTimeStringEqual,
  createAdminPasscodeService,
  createAdminSessionStore,
  createRateLimiter,
  hashPasscodeScrypt,
  validateNewPasscode,
  verifyPasscodeScrypt,
} from './adminPasscode';

test('constantTimeStringEqual compares strings accurately across lengths', () => {
  assert.equal(constantTimeStringEqual('secret-pass', 'secret-pass'), true);
  assert.equal(constantTimeStringEqual('secret-pass', 'secret-pasx'), false);
  assert.equal(constantTimeStringEqual('short', 'much-longer-string'), false);
  assert.equal(constantTimeStringEqual('', ''), true);
});

test('hashPasscodeScrypt produces unique salted hashes that verify correctly', () => {
  const h1 = hashPasscodeScrypt('CorrectHorseBattery');
  const h2 = hashPasscodeScrypt('CorrectHorseBattery');
  assert.notEqual(h1.saltHex, h2.saltHex);
  assert.notEqual(h1.hashHex, h2.hashHex);
  assert.equal(verifyPasscodeScrypt('CorrectHorseBattery', h1), true);
  assert.equal(verifyPasscodeScrypt('WrongPasscode', h1), false);
  assert.equal(verifyPasscodeScrypt('CorrectHorseBattery', h2), true);
  assert.equal(
    verifyPasscodeScrypt('CorrectHorseBattery', { ...h1, hashHex: '00' }),
    false
  );
});

test('validateNewPasscode enforces type and length constraints', () => {
  assert.equal(validateNewPasscode(123456).ok, false);
  assert.equal(validateNewPasscode('  ab  ').ok, false);
  assert.equal(validateNewPasscode('a'.repeat(257)).ok, false);
  const ok = validateNewPasscode('  my-strong-code  ');
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.value, 'my-strong-code');
  }
});

test('createRateLimiter blocks after maxAttempts, resets, and expires window', () => {
  let clock = 1_000;
  const limiter = createRateLimiter({ maxAttempts: 3, windowMs: 10_000, now: () => clock });
  assert.equal(limiter.check('ip-1').allowed, true);
  assert.equal(limiter.recordFailure('ip-1').remainingAttempts, 2);
  assert.equal(limiter.recordFailure('ip-1').remainingAttempts, 1);
  const blocked = limiter.recordFailure('ip-1');
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.retryAfterSeconds, 10);
  assert.equal(limiter.check('ip-1').allowed, false);
  assert.equal(limiter.check('ip-2').allowed, true);

  clock += 11_000;
  assert.equal(limiter.check('ip-1').allowed, true);

  limiter.recordFailure('ip-1');
  limiter.reset('ip-1');
  assert.equal(limiter.check('ip-1').remainingAttempts, 3);
});

test('createAdminSessionStore issues, verifies, expires, and revokes Bearer tokens', () => {
  let clock = 5_000;
  const store = createAdminSessionStore({ ttlMs: 30_000, now: () => clock });
  const issued = store.issue('admin');
  assert.equal(issued.role, 'admin');
  assert.equal(store.verify(issued.token)?.role, 'admin');
  assert.equal(store.verify('invalid-token'), null);

  clock += 31_000;
  assert.equal(store.verify(issued.token), null);

  const issued2 = store.issue('dev');
  assert.equal(store.verify(issued2.token)?.role, 'dev');
  assert.equal(store.revoke(issued2.token), true);
  assert.equal(store.verify(issued2.token), null);
});

test('createAdminPasscodeService handles atomic first-run claim and env override', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-auth-'));
  const hashFile = path.join(tmpDir, 'admin-passcode.hash.json');
  try {
    let envAdmin = '';
    let envDev = '';
    const svc = createAdminPasscodeService({
      hashFilePath: hashFile,
      getEnvAdminPasscode: () => envAdmin,
      getEnvDevPasscode: () => envDev,
    });

    assert.equal(svc.getSource(), 'none');
    assert.equal(svc.verifyPasscode('anything').ok, false);

    // Reject too-short initial setup
    assert.equal(svc.claimInitialPasscode('123').ok, false);

    // First valid claim succeeds and locks future claims
    assert.equal(svc.claimInitialPasscode('StudioAdmin99').ok, true);
    assert.equal(svc.getSource(), 'claimed');
    const secondClaim = svc.claimInitialPasscode('AttackerPass99');
    assert.equal(secondClaim.ok, false);
    if (!secondClaim.ok) assert.equal(secondClaim.status, 409);

    // Stored file must contain scrypt hash, never plaintext
    const rawStored = fs.readFileSync(hashFile, 'utf-8');
    assert.equal(rawStored.includes('StudioAdmin99'), false);
    assert.equal(rawStored.includes('"scrypt"'), true);

    assert.deepEqual(svc.verifyPasscode('StudioAdmin99'), { ok: true, role: 'admin' });
    assert.equal(svc.verifyPasscode('WrongCode99').ok, false);

    // Env override takes precedence over claimed hash
    envAdmin = 'EnvOverrideSecret';
    envDev = 'SeparateDevSecret';
    assert.equal(svc.getSource(), 'env');
    assert.equal(svc.verifyPasscode('StudioAdmin99').ok, false);
    assert.deepEqual(svc.verifyPasscode('EnvOverrideSecret'), { ok: true, role: 'admin' });
    assert.deepEqual(svc.verifyPasscode('SeparateDevSecret'), { ok: true, role: 'dev' });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
