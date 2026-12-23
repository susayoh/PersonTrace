import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { Request } from 'express';

export type AdminPasscodeSource = 'env' | 'claimed' | 'none';
export type AdminSessionRole = 'admin' | 'dev';

export interface StoredPasscodeHash {
  version: 1;
  algorithm: 'scrypt';
  saltHex: string;
  hashHex: string;
  createdAt: string;
}

export interface AdminSessionRecord {
  tokenHashHex: string;
  role: AdminSessionRole;
  createdAtMs: number;
  expiresAtMs: number;
}

export interface AdminAuthStatus {
  configured: boolean;
  source: AdminPasscodeSource;
  devConfigured: boolean;
  authenticated: boolean;
  role: AdminSessionRole | null;
  expiresAt: string | null;
}

export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSeconds: number;
  remainingAttempts: number;
}

export const MIN_ADMIN_PASSCODE_LENGTH = 6;
export const ADMIN_SESSION_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
const MAX_ACTIVE_SESSIONS = 200;
const MAX_RATE_LIMIT_KEYS = 500;
const SCRYPT_KEY_LENGTH = 32;

function sha256Buffer(value: string): Buffer {
  return crypto.createHash('sha256').update(value, 'utf8').digest();
}

/**
 * Constant-time equality comparison for strings of arbitrary length.
 * Hashes both inputs to fixed-length 32-byte digests first so input length
 * is never leaked via early returns.
 */
export function constantTimeStringEqual(a: string, b: string): boolean {
  const bufA = sha256Buffer(a);
  const bufB = sha256Buffer(b);
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Derives a salted scrypt hash record suitable for persisting server-side.
 * Plaintext passcodes are never written to disk or returned to clients.
 */
export function hashPasscodeScrypt(passcode: string): StoredPasscodeHash {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(passcode, salt, SCRYPT_KEY_LENGTH);
  return {
    version: 1,
    algorithm: 'scrypt',
    saltHex: salt.toString('hex'),
    hashHex: derived.toString('hex'),
    createdAt: new Date().toISOString(),
  };
}

/**
 * Verifies a candidate passcode against a stored salted scrypt hash record
 * in constant time.
 */
export function verifyPasscodeScrypt(
  passcode: string,
  record: StoredPasscodeHash
): boolean {
  if (
    !record ||
    record.algorithm !== 'scrypt' ||
    typeof record.saltHex !== 'string' ||
    typeof record.hashHex !== 'string'
  ) {
    return false;
  }
  const salt = Buffer.from(record.saltHex, 'hex');
  const expected = Buffer.from(record.hashHex, 'hex');
  if (salt.length < 8 || expected.length !== SCRYPT_KEY_LENGTH) {
    return false;
  }
  const actual = crypto.scryptSync(passcode, salt, SCRYPT_KEY_LENGTH);
  return crypto.timingSafeEqual(actual, expected);
}

/**
 * Validates that a user-chosen passcode during first-run setup is a non-empty
 * string meeting minimum length rules.
 */
export function validateNewPasscode(raw: unknown): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'Passcode must be a string.' };
  }
  const trimmed = raw.trim();
  if (trimmed.length < MIN_ADMIN_PASSCODE_LENGTH) {
    return {
      ok: false,
      error: `Passcode must be at least ${MIN_ADMIN_PASSCODE_LENGTH} characters.`,
    };
  }
  if (trimmed.length > 256) {
    return { ok: false, error: 'Passcode must be 256 characters or fewer.' };
  }
  return { ok: true, value: trimmed };
}

/**
 * Sliding-window failed-attempt rate limiter keyed by client IP.
 */
export function createRateLimiter(options?: {
  maxAttempts?: number;
  windowMs?: number;
  now?: () => number;
}) {
  const maxAttempts = options?.maxAttempts ?? 8;
  const windowMs = options?.windowMs ?? 10 * 60 * 1000;
  const now = options?.now ?? (() => Date.now());
  const failures = new Map<string, number[]>();

  const prune = (key: string, currentMs: number): number[] => {
    const cutoff = currentMs - windowMs;
    const existing = failures.get(key);
    if (!existing) return [];
    const active = existing.filter((ts) => ts > cutoff);
    if (active.length === 0) {
      failures.delete(key);
    } else {
      failures.set(key, active);
    }
    return active;
  };

  return {
    check(key: string): RateLimitDecision {
      const currentMs = now();
      const active = prune(key, currentMs);
      if (active.length >= maxAttempts) {
        const oldest = active[0];
        const retryAfterSeconds = Math.max(1, Math.ceil((oldest + windowMs - currentMs) / 1000));
        return { allowed: false, retryAfterSeconds, remainingAttempts: 0 };
      }
      return {
        allowed: true,
        retryAfterSeconds: 0,
        remainingAttempts: Math.max(0, maxAttempts - active.length),
      };
    },
    recordFailure(key: string): RateLimitDecision {
      const currentMs = now();
      if (!failures.has(key) && failures.size >= MAX_RATE_LIMIT_KEYS) {
        const oldestKey = failures.keys().next().value;
        if (oldestKey !== undefined) failures.delete(oldestKey);
      }
      const active = prune(key, currentMs);
      active.push(currentMs);
      failures.set(key, active);
      const remainingAttempts = Math.max(0, maxAttempts - active.length);
      if (active.length >= maxAttempts) {
        const retryAfterSeconds = Math.max(1, Math.ceil((active[0] + windowMs - currentMs) / 1000));
        return { allowed: false, retryAfterSeconds, remainingAttempts: 0 };
      }
      return { allowed: true, retryAfterSeconds: 0, remainingAttempts };
    },
    reset(key: string): void {
      failures.delete(key);
    },
  };
}

/**
 * Bounded in-memory Bearer token session store. Stores only SHA-256 hashes of
 * opaque random tokens so raw session tokens never sit in memory maps.
 */
export function createAdminSessionStore(options?: {
  ttlMs?: number;
  now?: () => number;
}) {
  const ttlMs = options?.ttlMs ?? ADMIN_SESSION_TTL_MS;
  const now = options?.now ?? (() => Date.now());
  const sessions = new Map<string, AdminSessionRecord>();

  const pruneExpired = (currentMs: number) => {
    for (const [tokenHash, record] of sessions.entries()) {
      if (record.expiresAtMs <= currentMs) {
        sessions.delete(tokenHash);
      }
    }
  };

  return {
    issue(role: AdminSessionRole): { token: string; expiresAt: string; role: AdminSessionRole } {
      const currentMs = now();
      pruneExpired(currentMs);
      while (sessions.size >= MAX_ACTIVE_SESSIONS) {
        const oldestKey = sessions.keys().next().value;
        if (oldestKey === undefined) break;
        sessions.delete(oldestKey);
      }
      const token = crypto.randomBytes(32).toString('base64url');
      const tokenHashHex = sha256Buffer(token).toString('hex');
      const expiresAtMs = currentMs + ttlMs;
      sessions.set(tokenHashHex, {
        tokenHashHex,
        role,
        createdAtMs: currentMs,
        expiresAtMs,
      });
      return {
        token,
        role,
        expiresAt: new Date(expiresAtMs).toISOString(),
      };
    },
    verify(token: string | null | undefined): AdminSessionRecord | null {
      if (!token || typeof token !== 'string') return null;
      const trimmed = token.trim();
      if (trimmed.length < 16) return null;
      const currentMs = now();
      const tokenHashHex = sha256Buffer(trimmed).toString('hex');
      const record = sessions.get(tokenHashHex);
      if (!record) return null;
      if (record.expiresAtMs <= currentMs) {
        sessions.delete(tokenHashHex);
        return null;
      }
      return record;
    },
    revoke(token: string | null | undefined): boolean {
      if (!token || typeof token !== 'string') return false;
      const trimmed = token.trim();
      if (!trimmed) return false;
      const tokenHashHex = sha256Buffer(trimmed).toString('hex');
      return sessions.delete(tokenHashHex);
    },
  };
}

export function extractBearerToken(req: Request): string | null {
  const authHeader = req.header('authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match) return null;
  const token = match[1].trim();
  return token.length > 0 ? token : null;
}

export interface AdminPasscodeService {
  getSource(): AdminPasscodeSource;
  isConfigured(): boolean;
  isDevPasscodeConfigured(): boolean;
  claimInitialPasscode(passcode: string): { ok: true } | { ok: false; status: number; error: string };
  verifyPasscode(candidate: string): { ok: true; role: AdminSessionRole } | { ok: false };
  sessions: ReturnType<typeof createAdminSessionStore>;
  rateLimiter: ReturnType<typeof createRateLimiter>;
  verifyRequestAdmin(req: Request): AdminSessionRecord | null;
}

/**
 * Creates a server-side passcode service backed by `process.env.ADMIN_PASSCODE`
 * (and optional `process.env.DEV_PASSCODE`), falling back to an atomic one-time
 * claimed salted scrypt hash file only when `ADMIN_PASSCODE` is unset.
 */
export function createAdminPasscodeService(options: {
  hashFilePath: string;
  getEnvAdminPasscode?: () => string;
  getEnvDevPasscode?: () => string;
}): AdminPasscodeService {
  const { hashFilePath } = options;
  const getEnvAdminPasscode = options.getEnvAdminPasscode ?? (() => (process.env.ADMIN_PASSCODE || '').trim());
  const getEnvDevPasscode = options.getEnvDevPasscode ?? (() => (process.env.DEV_PASSCODE || '').trim());
  const sessions = createAdminSessionStore();
  const rateLimiter = createRateLimiter();

  const readClaimedHash = (): StoredPasscodeHash | null => {
    try {
      if (!fs.existsSync(hashFilePath)) return null;
      const parsed = JSON.parse(fs.readFileSync(hashFilePath, 'utf-8')) as Partial<StoredPasscodeHash>;
      if (
        parsed?.version === 1 &&
        parsed.algorithm === 'scrypt' &&
        typeof parsed.saltHex === 'string' &&
        typeof parsed.hashHex === 'string'
      ) {
        return parsed as StoredPasscodeHash;
      }
      return null;
    } catch {
      return null;
    }
  };

  const getSource = (): AdminPasscodeSource => {
    if (getEnvAdminPasscode().length > 0) return 'env';
    if (readClaimedHash() !== null) return 'claimed';
    return 'none';
  };

  const claimInitialPasscode = (
    passcode: string
  ): { ok: true } | { ok: false; status: number; error: string } => {
    if (getEnvAdminPasscode().length > 0) {
      return {
        ok: false,
        status: 409,
        error: 'Passcode is already configured via server environment variable.',
      };
    }
    const validation = validateNewPasscode(passcode);
    if (!validation.ok) {
      return { ok: false, status: 400, error: validation.error };
    }
    const record = hashPasscodeScrypt(validation.value);
    try {
      fs.mkdirSync(path.dirname(hashFilePath), { recursive: true });
      fs.writeFileSync(hashFilePath, JSON.stringify(record, null, 2), {
        encoding: 'utf-8',
        mode: 0o600,
        flag: 'wx',
      });
      return { ok: true };
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code;
      if (code === 'EEXIST') {
        return {
          ok: false,
          status: 409,
          error: 'Admin passcode has already been set up on this server.',
        };
      }
      return { ok: false, status: 500, error: 'Failed to save passcode hash.' };
    }
  };

  const verifyPasscode = (candidate: string): { ok: true; role: AdminSessionRole } | { ok: false } => {
    if (typeof candidate !== 'string') return { ok: false };
    const trimmed = candidate.trim();
    if (!trimmed) return { ok: false };

    const envAdmin = getEnvAdminPasscode();
    const envDev = getEnvDevPasscode();

    if (envAdmin.length > 0) {
      if (constantTimeStringEqual(trimmed, envAdmin)) {
        return { ok: true, role: 'admin' };
      }
    } else {
      const claimed = readClaimedHash();
      if (claimed && verifyPasscodeScrypt(trimmed, claimed)) {
        return { ok: true, role: 'admin' };
      }
    }

    if (envDev.length > 0 && constantTimeStringEqual(trimmed, envDev)) {
      return { ok: true, role: 'dev' };
    }

    return { ok: false };
  };

  const verifyRequestAdmin = (req: Request): AdminSessionRecord | null => {
    const token = extractBearerToken(req);
    const session = sessions.verify(token);
    if (!session || session.role !== 'admin') return null;
    return session;
  };

  return {
    getSource,
    isConfigured: () => getSource() !== 'none',
    isDevPasscodeConfigured: () => getEnvDevPasscode().length > 0,
    claimInitialPasscode,
    verifyPasscode,
    sessions,
    rateLimiter,
    verifyRequestAdmin,
  };
}
