import type { Express, Request, Response } from 'express';
import {
  extractBearerToken,
  type AdminAuthStatus,
  type AdminPasscodeService,
} from '../services/adminPasscode';

function resolveClientRateLimitKey(req: Request): string {
  const forwarded = req.header('x-forwarded-for');
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

/**
 * Registers server-side passcode authentication & session routes:
 * - GET /api/auth/status
 * - POST /api/auth/setup (one-time first-run claim when ADMIN_PASSCODE is unset)
 * - POST /api/auth/verify (rate-limited, constant-time, returns Bearer token)
 * - POST /api/auth/logout (revokes active Bearer token)
 */
export function registerAdminAuthRoutes(
  app: Express,
  authService: AdminPasscodeService
): void {
  app.get('/api/auth/status', (req: Request, res: Response) => {
    const token = extractBearerToken(req);
    const session = authService.sessions.verify(token);
    const source = authService.getSource();
    const payload: AdminAuthStatus = {
      configured: source !== 'none',
      source,
      devConfigured: authService.isDevPasscodeConfigured(),
      authenticated: session !== null,
      role: session ? session.role : null,
      expiresAt: session ? new Date(session.expiresAtMs).toISOString() : null,
    };
    res.setHeader('Cache-Control', 'no-store');
    res.json(payload);
  });

  app.post('/api/auth/setup', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const clientKey = resolveClientRateLimitKey(req);
    const limit = authService.rateLimiter.check(clientKey);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSeconds));
      res.status(429).json({
        ok: false,
        error: `Too many attempts. Try again in ${limit.retryAfterSeconds}s.`,
      });
      return;
    }

    const passcode = (req.body as { passcode?: unknown } | undefined)?.passcode;
    if (typeof passcode !== 'string') {
      authService.rateLimiter.recordFailure(clientKey);
      res.status(400).json({ ok: false, error: 'Passcode is required.' });
      return;
    }

    const result = authService.claimInitialPasscode(passcode);
    if (!result.ok) {
      res.status(result.status).json({ ok: false, error: result.error });
      return;
    }

    authService.rateLimiter.reset(clientKey);
    const issued = authService.sessions.issue('admin');
    res.status(201).json({
      ok: true,
      role: issued.role,
      token: issued.token,
      expiresAt: issued.expiresAt,
      source: 'claimed',
    });
  });

  app.post('/api/auth/verify', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const clientKey = resolveClientRateLimitKey(req);
    const limit = authService.rateLimiter.check(clientKey);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSeconds));
      res.status(429).json({
        ok: false,
        error: `Too many incorrect attempts. Try again in ${limit.retryAfterSeconds}s.`,
      });
      return;
    }

    const source = authService.getSource();
    if (source === 'none') {
      res.status(409).json({
        ok: false,
        setupRequired: true,
        error: 'No admin passcode is configured yet. Complete first-run setup first.',
      });
      return;
    }

    const body = (req.body as { passcode?: unknown; requiredRole?: unknown } | undefined) || {};
    if (typeof body.passcode !== 'string' || !body.passcode.trim()) {
      res.status(400).json({ ok: false, error: 'Passcode is required.' });
      return;
    }

    const requiredRole = body.requiredRole === 'admin' ? 'admin' : 'any';
    const verified = authService.verifyPasscode(body.passcode);
    if (!verified.ok) {
      const nextLimit = authService.rateLimiter.recordFailure(clientKey);
      if (!nextLimit.allowed) {
        res.setHeader('Retry-After', String(nextLimit.retryAfterSeconds));
        res.status(429).json({
          ok: false,
          error: `Too many incorrect attempts. Try again in ${nextLimit.retryAfterSeconds}s.`,
        });
        return;
      }
      res.status(401).json({
        ok: false,
        error: 'Incorrect passcode.',
        remainingAttempts: nextLimit.remainingAttempts,
      });
      return;
    }

    if (requiredRole === 'admin' && verified.role !== 'admin') {
      const nextLimit = authService.rateLimiter.recordFailure(clientKey);
      res.status(403).json({
        ok: false,
        error: 'Admin passcode required for this action.',
        remainingAttempts: nextLimit.remainingAttempts,
      });
      return;
    }

    authService.rateLimiter.reset(clientKey);
    const issued = authService.sessions.issue(verified.role);
    res.json({
      ok: true,
      role: issued.role,
      token: issued.token,
      expiresAt: issued.expiresAt,
      source,
    });
  });

  app.post('/api/auth/logout', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const token = extractBearerToken(req);
    authService.sessions.revoke(token);
    res.json({ ok: true });
  });
}
