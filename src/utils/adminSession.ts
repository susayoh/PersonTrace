export type AdminPasscodeSource = 'env' | 'claimed' | 'none';
export type AdminSessionRole = 'admin' | 'dev';

export interface AdminAuthStatus {
  configured: boolean;
  source: AdminPasscodeSource;
  devConfigured: boolean;
  authenticated: boolean;
  role: AdminSessionRole | null;
  expiresAt: string | null;
}

export type AdminAuthActionResult =
  | { ok: true; role: AdminSessionRole; expiresAt: string; source: AdminPasscodeSource }
  | { ok: false; error: string; setupRequired?: boolean; status?: number };

// Held strictly in JS memory — never persisted to localStorage or sessionStorage.
let activeToken: string | null = null;
let activeRole: AdminSessionRole | null = null;

export function getInMemoryAdminToken(): string | null {
  return activeToken;
}

export function getInMemoryAdminRole(): AdminSessionRole | null {
  return activeRole;
}

export function getAdminAuthHeaders(): Record<string, string> {
  return activeToken ? { Authorization: `Bearer ${activeToken}` } : {};
}

export function clearInMemoryAdminSession(): void {
  activeToken = null;
  activeRole = null;
}

export async function fetchAdminAuthStatus(): Promise<AdminAuthStatus | null> {
  try {
    const resp = await fetch('/api/auth/status', {
      cache: 'no-store',
      headers: getAdminAuthHeaders(),
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as AdminAuthStatus;
    if (!data.authenticated) {
      activeToken = null;
      activeRole = null;
    } else if (data.role) {
      activeRole = data.role;
    }
    return data;
  } catch {
    return null;
  }
}

export async function setupAdminPasscode(passcode: string): Promise<AdminAuthActionResult> {
  try {
    const resp = await fetch('/api/auth/setup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode }),
    });
    const data = (await resp.json().catch(() => ({}))) as {
      ok?: boolean;
      role?: AdminSessionRole;
      token?: string;
      expiresAt?: string;
      source?: AdminPasscodeSource;
      error?: string;
    };
    if (!resp.ok || !data.ok || !data.token || !data.role) {
      return {
        ok: false,
        status: resp.status,
        error: data.error || `Failed to set up passcode (HTTP ${resp.status}).`,
      };
    }
    activeToken = data.token;
    activeRole = data.role;
    return {
      ok: true,
      role: data.role,
      expiresAt: data.expiresAt || '',
      source: data.source || 'claimed',
    };
  } catch {
    return { ok: false, error: 'Network error while saving passcode.' };
  }
}

export async function verifyAdminPasscode(
  passcode: string,
  requiredRole: 'admin' | 'any' = 'any'
): Promise<AdminAuthActionResult> {
  try {
    const resp = await fetch('/api/auth/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode, requiredRole }),
    });
    const data = (await resp.json().catch(() => ({}))) as {
      ok?: boolean;
      role?: AdminSessionRole;
      token?: string;
      expiresAt?: string;
      source?: AdminPasscodeSource;
      setupRequired?: boolean;
      error?: string;
    };
    if (!resp.ok || !data.ok || !data.token || !data.role) {
      return {
        ok: false,
        status: resp.status,
        setupRequired: Boolean(data.setupRequired),
        error: data.error || 'Incorrect passcode.',
      };
    }
    // Only upgrade role in memory (don't downgrade an active admin session to dev).
    if (activeRole !== 'admin' || data.role === 'admin') {
      activeToken = data.token;
      activeRole = data.role;
    }
    return {
      ok: true,
      role: data.role,
      expiresAt: data.expiresAt || '',
      source: data.source || 'env',
    };
  } catch {
    return { ok: false, error: 'Network error while verifying passcode.' };
  }
}

export async function logoutAdminSession(): Promise<void> {
  const token = activeToken;
  activeToken = null;
  activeRole = null;
  if (!token) return;
  try {
    await fetch('/api/auth/logout', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    // ignore network failure on logout
  }
}
