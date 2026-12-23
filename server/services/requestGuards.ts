/**
 * server/services/requestGuards.ts
 *
 * Request-level guards for sensitive / expensive routes:
 *  - createRequireAdmin: admin-session gate with a loopback exception that only
 *    applies when the server itself is bound to a loopback interface (the
 *    Electron desktop shell spawns it that way). When bound to 0.0.0.0 (dev on
 *    LAN, hosted deploy), even loopback-looking requests must authenticate —
 *    behind a reverse proxy every request looks like loopback, so trusting the
 *    remote address alone would silently disable the gate.
 *  - createSearchRateLimiter: per-IP fixed-window limiter for routes that fan
 *    out to paid providers. Keys on the socket address (Express `req.ip`
 *    without trust-proxy), never on spoofable forwarding headers.
 */

import type { NextFunction, Request, RequestHandler, Response } from 'express';

export interface AdminVerifier {
  verifyRequestAdmin(req: Request): unknown | null;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost', '[::1]']);

export function isLoopbackBoundHost(host?: string | null): boolean {
  return LOOPBACK_HOSTS.has(String(host || '').trim().toLowerCase());
}

export function isLoopbackAddress(address?: string | null): boolean {
  const clean = String(address || '')
    .trim()
    .toLowerCase()
    .replace(/^::ffff:/, '');
  return clean === '::1' || clean === 'localhost' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(clean);
}

function remoteAddressOf(req: Request): string {
  return req.socket?.remoteAddress || req.ip || '';
}

/**
 * True when this request may use local-only routes without an admin session:
 * the server is bound to loopback AND the request actually came from loopback.
 */
export function isTrustedLocalRequest(req: Request, boundHost?: string | null): boolean {
  return isLoopbackBoundHost(boundHost) && isLoopbackAddress(remoteAddressOf(req));
}

export function createRequireAdmin(
  authService: AdminVerifier,
  options: { boundHost?: string | null } = {}
): RequestHandler {
  const boundHost = options.boundHost ?? process.env.HOST ?? '0.0.0.0';
  return (req: Request, res: Response, next: NextFunction) => {
    if (isTrustedLocalRequest(req, boundHost)) {
      next();
      return;
    }
    if (authService.verifyRequestAdmin(req)) {
      next();
      return;
    }
    res.status(401).json({
      ok: false,
      error:
        'Admin authentication required. Log in via Admin Access, or run the server bound to 127.0.0.1 for local-only use.',
    });
  };
}

export interface SearchRateLimiterOptions {
  /** Max requests per IP per window. Default 60. */
  maxRequests?: number;
  /** Window length in ms. Default 10 minutes. */
  windowMs?: number;
  /** Bound host; loopback-bound servers skip limiting for loopback clients. */
  boundHost?: string | null;
  now?: () => number;
}

export function createSearchRateLimiter(options: SearchRateLimiterOptions = {}): RequestHandler {
  const maxRequests = options.maxRequests ?? 60;
  const windowMs = options.windowMs ?? 10 * 60 * 1000;
  const boundHost = options.boundHost ?? process.env.HOST ?? '0.0.0.0';
  const now = options.now ?? Date.now;
  const buckets = new Map<string, { count: number; resetAt: number }>();

  return (req: Request, res: Response, next: NextFunction) => {
    if (isTrustedLocalRequest(req, boundHost)) {
      next();
      return;
    }
    const key = remoteAddressOf(req) || 'unknown';
    const at = now();
    let bucket = buckets.get(key);
    if (!bucket || at >= bucket.resetAt) {
      bucket = { count: 0, resetAt: at + windowMs };
      buckets.set(key, bucket);
      // Opportunistic cleanup so the map cannot grow unboundedly.
      if (buckets.size > 4096) {
        for (const [k, v] of buckets) {
          if (at >= v.resetAt) buckets.delete(k);
        }
      }
    }
    bucket.count += 1;
    if (bucket.count > maxRequests) {
      const retryAfterSeconds = Math.max(1, Math.ceil((bucket.resetAt - at) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      res.status(429).json({
        ok: false,
        error: 'Too many search requests. Please wait before trying again.',
        retryAfterSeconds,
      });
      return;
    }
    next();
  };
}
