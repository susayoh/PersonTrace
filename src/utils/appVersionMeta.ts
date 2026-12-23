export const APP_VERSION_META = { version: '1.0.2' } as const;
export const GITHUB_REPO = 'susayoh/person-trace';
export const GITHUB_RELEASES_API_URL = `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`;
export const GITHUB_RELEASES_PAGE_URL = `https://github.com/${GITHUB_REPO}/releases`;
export const RELEASE_CHECK_CACHE_KEY = 'persontrace_release_check_cache_v1';
export const RELEASE_CHECK_TTL_MS = 24 * 60 * 60 * 1000;

export interface CachedReleaseCheckRecord {
  checkedAt: number;
  latestVersion: string | null;
  releaseUrl: string | null;
  releaseNotes: string | null;
  hasRelease: boolean;
}

export function shouldRunSilentStartupCheck(
  cached: CachedReleaseCheckRecord | null | undefined,
  nowMs = Date.now()
): boolean {
  if (!cached || typeof cached.checkedAt !== 'number' || !Number.isFinite(cached.checkedAt) || cached.checkedAt <= 0) {
    return true;
  }
  // Guard against future clock skew
  if (cached.checkedAt > nowMs + 60_000) {
    return true;
  }
  return nowMs - cached.checkedAt >= RELEASE_CHECK_TTL_MS;
}

export function readCachedReleaseCheck(
  storage: Pick<Storage, 'getItem'> | null | undefined
): CachedReleaseCheckRecord | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(RELEASE_CHECK_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedReleaseCheckRecord> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    if (typeof parsed.checkedAt !== 'number' || !Number.isFinite(parsed.checkedAt) || parsed.checkedAt <= 0) {
      return null;
    }
    return {
      checkedAt: parsed.checkedAt,
      latestVersion: typeof parsed.latestVersion === 'string' && parsed.latestVersion.trim()
        ? parsed.latestVersion.trim()
        : null,
      releaseUrl: typeof parsed.releaseUrl === 'string' && parsed.releaseUrl.trim()
        ? parsed.releaseUrl.trim()
        : null,
      releaseNotes: typeof parsed.releaseNotes === 'string' && parsed.releaseNotes.trim()
        ? parsed.releaseNotes
        : null,
      hasRelease: Boolean(parsed.hasRelease),
    };
  } catch {
    return null;
  }
}

export function writeCachedReleaseCheck(
  storage: Pick<Storage, 'setItem'> | null | undefined,
  record: CachedReleaseCheckRecord
): void {
  if (!storage) return;
  try {
    storage.setItem(RELEASE_CHECK_CACHE_KEY, JSON.stringify(record));
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

export type VersionStatusTone = 'blue' | 'red' | 'amber' | 'neutral';

export interface VersionStatusSummary {
  tone: VersionStatusTone;
  headline: string;
  isChecking: boolean;
  isUpdateAvailable: boolean;
}

export interface AppBuildMetadata {
  version: string;
  distribution: 'Desktop app (Electron)' | 'Web build (Render)';
  runtime: string;
  commit: string;
  installPath: string;
  installPathTitle: string;
  isDesktop: boolean;
}

export function normalizeVersionString(rawVersion: string | null | undefined, fallback = '1.0.2'): string {
  const cleaned = String(rawVersion ?? '')
    .trim()
    .replace(/^v/i, '');
  return cleaned || fallback.replace(/^v/i, '');
}

/**
 * Formats the last update check timestamp into a compact, readable label.
 */
export function formatLastCheckedLabel(timestamp: number | null | undefined, nowMs = Date.now()): string {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp <= 0) {
    return 'Not checked yet';
  }
  const diffMs = Math.max(0, nowMs - timestamp);
  if (diffMs < 60_000) {
    return 'Just now';
  }
  const diffMins = Math.floor(diffMs / 60_000);
  if (diffMins < 60) {
    return `${diffMins} min ago`;
  }
  const date = new Date(timestamp);
  return date.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Truncates long filesystem paths (including Windows backslash paths) while
 * preserving the leading drive/root prefix and trailing folder or executable.
 */
export function truncateInstallPath(rawPath: string | null | undefined, maxLength = 34): string {
  const value = String(rawPath ?? '').trim();
  if (!value) return '';
  if (value.length <= maxLength) return value;

  const isWindows = value.includes('\\');
  const sep = isWindows ? '\\' : '/';
  const parts = value.split(/[\\/]+/).filter(Boolean);

  if (parts.length <= 2) {
    const headLen = Math.max(8, Math.floor((maxLength - 3) / 2));
    const tailLen = Math.max(8, maxLength - 3 - headLen);
    return `${value.slice(0, headLen)}…${value.slice(-tailLen)}`;
  }

  const tail = parts[parts.length - 1];
  const leading = isWindows
    ? `${parts[0]}\\${parts[1]}`
    : `${value.startsWith('/') ? '/' : ''}${parts[0]}`;

  const candidate = `${leading}${sep}…${sep}${tail}`;
  if (candidate.length <= maxLength) {
    return candidate;
  }

  const rootOnly = isWindows ? `${parts[0]}\\…\\${tail}` : `${value.startsWith('/') ? '/' : ''}…/${tail}`;
  if (rootOnly.length <= maxLength) {
    return rootOnly;
  }

  const availableTail = Math.max(10, maxLength - 4);
  return `…${sep}${tail.slice(-availableTail)}`;
}

/**
 * Extracts a concise runtime label from navigator.userAgent without touching Node globals.
 */
export function detectRuntimeLabel(userAgent: string | null | undefined, isDesktop: boolean): string {
  const ua = String(userAgent ?? '');
  const electronMatch = ua.match(/Electron\/([\d.]+)/i);
  const chromeMatch = ua.match(/(?:Chrome|CriOS)\/([\d.]+)/i);
  const firefoxMatch = ua.match(/Firefox\/([\d.]+)/i);
  const edgeMatch = ua.match(/Edg\/([\d.]+)/i);
  const safariMatch = ua.match(/Version\/([\d.]+).*Safari\//i);

  const major = (v?: string) => (v ? v.split('.').slice(0, 2).join('.') : '');

  if (isDesktop) {
    if (electronMatch && chromeMatch) {
      return `Electron ${major(electronMatch[1])} · Chromium ${chromeMatch[1].split('.')[0]}`;
    }
    if (electronMatch) {
      return `Electron ${major(electronMatch[1])}`;
    }
    return 'Electron Desktop';
  }

  if (edgeMatch) return `Edge ${edgeMatch[1].split('.')[0]} (Web)`;
  if (chromeMatch) return `Chromium ${chromeMatch[1].split('.')[0]} (Web)`;
  if (firefoxMatch) return `Firefox ${firefoxMatch[1].split('.')[0]} (Web)`;
  if (safariMatch) return `Safari ${major(safariMatch[1])} (Web)`;
  return 'Browser Runtime';
}

export function resolveAppBuildMetadata(input: {
  version?: string | null;
  isDesktop: boolean;
  userAgent?: string | null;
  rawCommit?: string | null;
  rawInstallPath?: string | null;
}): AppBuildMetadata {
  const version = normalizeVersionString(input.version, '1.0.2');
  const trimmedCommit = String(input.rawCommit ?? '').trim();
  const commit = trimmedCommit ? trimmedCommit.slice(0, 7) : 'Local build';
  const rawPath = String(input.rawInstallPath ?? '').trim();

  if (rawPath) {
    return {
      version,
      distribution: input.isDesktop ? 'Desktop app (Electron)' : 'Web build (Render)',
      runtime: detectRuntimeLabel(input.userAgent, input.isDesktop),
      commit,
      installPath: truncateInstallPath(rawPath, 34),
      installPathTitle: rawPath,
      isDesktop: input.isDesktop,
    };
  }

  const fallbackPath = input.isDesktop ? 'Desktop app bundle' : 'Browser sandbox';
  return {
    version,
    distribution: input.isDesktop ? 'Desktop app (Electron)' : 'Web build (Render)',
    runtime: detectRuntimeLabel(input.userAgent, input.isDesktop),
    commit,
    installPath: fallbackPath,
    installPathTitle: fallbackPath,
    isDesktop: input.isDesktop,
  };
}

export function deriveVersionStatusSummary(input: {
  isDesktop: boolean;
  desktopStatus: 'idle' | 'checking' | 'available' | 'downloading' | 'downloaded' | 'not-available' | 'error' | 'dev';
  webStatus: 'idle' | 'checking' | 'available' | 'not-available' | 'error';
  availableVersion?: string | null;
  latestWebVersion?: string | null;
  downloadPercent?: number | null;
  customMessage?: string | null;
}): VersionStatusSummary {
  if (input.isDesktop) {
    const cleanAvail = input.availableVersion
      ? normalizeVersionString(input.availableVersion)
      : null;

    switch (input.desktopStatus) {
      case 'checking':
        return {
          tone: 'blue',
          headline: 'Checking GitHub Releases...',
          isChecking: true,
          isUpdateAvailable: false,
        };
      case 'available':
        return {
          tone: 'red',
          headline: cleanAvail
            ? `Update available: v${cleanAvail}`
            : 'Update available',
          isChecking: false,
          isUpdateAvailable: true,
        };
      case 'downloading': {
        const pct =
          typeof input.downloadPercent === 'number'
            ? Math.max(0, Math.min(100, Math.round(input.downloadPercent)))
            : 0;
        return {
          tone: 'red',
          headline: cleanAvail
            ? `Downloading v${cleanAvail} (${pct}%)...`
            : `Downloading update (${pct}%)...`,
          isChecking: false,
          isUpdateAvailable: true,
        };
      }
      case 'downloaded':
        return {
          tone: 'red',
          headline: cleanAvail
            ? `Update ready to install: v${cleanAvail}`
            : 'Update ready to install',
          isChecking: false,
          isUpdateAvailable: true,
        };
      case 'error':
        return {
          tone: 'amber',
          headline: input.customMessage?.trim() || 'Could not reach GitHub Releases right now.',
          isChecking: false,
          isUpdateAvailable: false,
        };
      case 'dev':
      case 'not-available':
      case 'idle':
      default:
        return {
          tone: 'blue',
          headline: "You're running the latest version.",
          isChecking: false,
          isUpdateAvailable: false,
        };
    }
  }

  const cleanWebLatest = input.latestWebVersion
    ? normalizeVersionString(input.latestWebVersion)
    : null;

  switch (input.webStatus) {
    case 'checking':
      return {
        tone: 'blue',
        headline: 'Checking GitHub Releases...',
        isChecking: true,
        isUpdateAvailable: false,
      };
    case 'available':
      return {
        tone: 'red',
        headline: cleanWebLatest
          ? `Update available: v${cleanWebLatest}`
          : 'Update available',
        isChecking: false,
        isUpdateAvailable: true,
      };
    case 'error':
      return {
        tone: 'amber',
        headline: input.customMessage?.trim() || 'Could not reach GitHub Releases right now.',
        isChecking: false,
        isUpdateAvailable: false,
      };
    case 'not-available':
    case 'idle':
    default:
      return {
        tone: 'blue',
        headline: "You're running the latest version.",
        isChecking: false,
        isUpdateAvailable: false,
      };
  }
}
