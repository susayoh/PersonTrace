import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createRequireAdmin,
  createSearchRateLimiter,
  isLoopbackAddress,
  isLoopbackBoundHost,
} from './requestGuards';

function fakeReq(remoteAddress: string, headers: Record<string, string> = {}): any {
  return { socket: { remoteAddress }, ip: remoteAddress, headers };
}

function fakeRes(): any {
  const res: any = {
    statusCode: 200,
    body: null,
    headers: {} as Record<string, string>,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    },
    setHeader(name: string, value: string) {
      this.headers[name] = value;
    },
  };
  return res;
}

const noAdmin = { verifyRequestAdmin: () => null };
const yesAdmin = { verifyRequestAdmin: () => ({ role: 'admin' }) };

test('isLoopbackAddress / isLoopbackBoundHost classify loopback only', () => {
  assert.equal(isLoopbackAddress('127.0.0.1'), true);
  assert.equal(isLoopbackAddress('::ffff:127.0.0.1'), true);
  assert.equal(isLoopbackAddress('::1'), true);
  assert.equal(isLoopbackAddress('192.168.1.20'), false);
  assert.equal(isLoopbackAddress('203.0.113.9'), false);
  assert.equal(isLoopbackBoundHost('127.0.0.1'), true);
  assert.equal(isLoopbackBoundHost('0.0.0.0'), false);
  assert.equal(isLoopbackBoundHost(undefined), false);
});

test('requireAdmin allows loopback clients only when bound to loopback (Electron)', () => {
  const gate = createRequireAdmin(noAdmin, { boundHost: '127.0.0.1' });
  let nexted = false;
  gate(fakeReq('127.0.0.1'), fakeRes(), () => {
    nexted = true;
  });
  assert.equal(nexted, true);

  const res = fakeRes();
  let nextedRemote = false;
  gate(fakeReq('192.168.1.20'), res, () => {
    nextedRemote = true;
  });
  assert.equal(nextedRemote, false);
  assert.equal(res.statusCode, 401);
});

test('requireAdmin does not trust loopback remote address when bound to 0.0.0.0', () => {
  const gate = createRequireAdmin(noAdmin, { boundHost: '0.0.0.0' });
  const res = fakeRes();
  let nexted = false;
  // e.g. a reverse proxy on the same host forwarding a stranger's request
  gate(fakeReq('127.0.0.1', { 'x-forwarded-for': '203.0.113.9' }), res, () => {
    nexted = true;
  });
  assert.equal(nexted, false);
  assert.equal(res.statusCode, 401);
});

test('requireAdmin allows a valid admin session from anywhere', () => {
  const gate = createRequireAdmin(yesAdmin, { boundHost: '0.0.0.0' });
  let nexted = false;
  gate(fakeReq('203.0.113.9'), fakeRes(), () => {
    nexted = true;
  });
  assert.equal(nexted, true);
});

test('search rate limiter blocks after maxRequests per IP and resets', () => {
  let clock = 1_000_000;
  const limiter = createSearchRateLimiter({
    maxRequests: 3,
    windowMs: 60_000,
    boundHost: '0.0.0.0',
    now: () => clock,
  });
  const run = (ip: string) => {
    const res = fakeRes();
    let nexted = false;
    limiter(fakeReq(ip), res, () => {
      nexted = true;
    });
    return { nexted, res };
  };
  assert.equal(run('203.0.113.1').nexted, true);
  assert.equal(run('203.0.113.1').nexted, true);
  assert.equal(run('203.0.113.1').nexted, true);
  const blocked = run('203.0.113.1');
  assert.equal(blocked.nexted, false);
  assert.equal(blocked.res.statusCode, 429);
  assert.ok(Number(blocked.res.headers['Retry-After']) > 0);
  // A different IP is unaffected; spoofed forwarding headers do not help.
  assert.equal(run('203.0.113.2').nexted, true);
  clock += 61_000;
  assert.equal(run('203.0.113.1').nexted, true);
});

test('search rate limiter skips loopback clients on a loopback-bound server', () => {
  const limiter = createSearchRateLimiter({
    maxRequests: 1,
    windowMs: 60_000,
    boundHost: '127.0.0.1',
  });
  for (let i = 0; i < 5; i++) {
    let nexted = false;
    limiter(fakeReq('127.0.0.1'), fakeRes(), () => {
      nexted = true;
    });
    assert.equal(nexted, true);
  }
});
