export interface UpdaterReleaseNoteEntry {
  version?: string;
  note?: string | null;
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

/**
 * Normalizes electron-updater releaseNotes (HTML string, plain text, or array
 * of { version, note } objects) into clean plain text safe for React rendering.
 */
export function formatUpdaterReleaseNotes(
  rawNotes: string | UpdaterReleaseNoteEntry[] | null | undefined,
  maxLength = 4000
): string | null {
  if (!rawNotes) return null;

  const chunks: string[] = [];
  if (typeof rawNotes === 'string') {
    chunks.push(rawNotes);
  } else if (Array.isArray(rawNotes)) {
    for (const entry of rawNotes) {
      if (!entry) continue;
      if (typeof entry === 'string') {
        chunks.push(entry);
      } else if (typeof entry === 'object' && entry.note) {
        const prefix = entry.version
          ? `v${String(entry.version).replace(/^v/i, '')}: `
          : '';
        chunks.push(`${prefix}${String(entry.note)}`);
      }
    }
  } else {
    return null;
  }

  const combined = chunks
    .map((chunk) =>
      decodeHtmlEntities(
        String(chunk)
          .replace(/<br\s*\/?>/gi, '\n')
          .replace(/<li[^>]*>/gi, '• ')
          .replace(/<\/(li|p|div|h[1-6]|ul|ol)>/gi, '\n')
          .replace(/<[^>]+>/g, '')
      )
        .replace(/\r\n/g, '\n')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{2,}/g, '\n')
        .trim()
    )
    .filter(Boolean)
    .join('\n\n')
    .trim();

  if (!combined) return null;
  if (combined.length > maxLength) {
    return `${combined.slice(0, maxLength).trimEnd()}…`;
  }
  return combined;
}

/**
 * Compares two semver-like release tags (e.g. "v1.0.2" vs "1.0.3").
 * Returns 1 if a > b, -1 if a < b, or 0 if equal/equivalent.
 */
export function compareReleaseVersions(a: string, b: string): number {
  const parse = (v: string): number[] =>
    String(v || '')
      .trim()
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map((part) => {
        const n = Number.parseInt(part, 10);
        return Number.isFinite(n) && n >= 0 ? n : 0;
      });

  const left = parse(a);
  const right = parse(b);
  const len = Math.max(left.length, right.length, 3);

  for (let i = 0; i < len; i += 1) {
    const l = left[i] ?? 0;
    const r = right[i] ?? 0;
    if (l > r) return 1;
    if (l < r) return -1;
  }
  return 0;
}

/**
 * Allows only HTTPS release links on github.com for the expected repository.
 */
export function isSafeGitHubReleaseUrl(rawUrl: unknown, expectedRepo = 'susayoh/person-trace'): boolean {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com') {
      return false;
    }
    const normalizedPath = parsed.pathname.toLowerCase();
    return normalizedPath.startsWith(`/${expectedRepo.toLowerCase()}/releases`);
  } catch {
    return false;
  }
}
