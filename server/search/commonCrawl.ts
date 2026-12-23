/**
 * Common Crawl index lookups (fixed host: index.commoncrawl.org).
 * The CC index is URL-based, not full-text: useful for "has this domain /
 * profile URL been crawled, and when" — archived public pages search
 * engines may have dropped. No keys, polite single queries, cached collinfo.
 */
import type { PersonSeedInput } from '../../src/types/persontrace';

export interface CommonCrawlHit {
  title: string; url: string; domain: string; engine: string;
  snippet: string; publishedDate?: string;
}

const UA = 'PersonTrace-OSINT-Research/1.0 (+https://github.com/susayoh/PersonTrace)';
let cachedIndex: { api: string; at: number } | null = null;

export function parseCommonCrawlLines(text: string, limit = 10): CommonCrawlHit[] {
  const out: CommonCrawlHit[] = [];
  const seen = new Set<string>();
  for (const line of text.split('\n')) {
    if (!line.trim() || out.length >= limit) continue;
    try {
      const rec = JSON.parse(line) as Record<string, unknown>;
      const url = typeof rec.url === 'string' ? rec.url : '';
      if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
      seen.add(url);
      const domain = new URL(url).hostname.replace(/^www\./, '');
      const ts = typeof rec.timestamp === 'string' ? rec.timestamp : '';
      const publishedDate = /^\d{14}$/.test(ts)
        ? `${ts.slice(0,4)}-${ts.slice(4,6)}-${ts.slice(6,8)}T${ts.slice(8,10)}:${ts.slice(10,12)}:${ts.slice(12,14)}Z`
        : undefined;
      out.push({
        title: `Archived: ${url}`,
        url, domain, engine: 'Common Crawl',
        snippet: `Common Crawl capture${publishedDate ? ` from ${publishedDate.slice(0,10)}` : ''} (status ${String(rec.status ?? '?')}, ${String(rec.mime ?? 'page')}).`,
        publishedDate,
      });
    } catch { /* skip malformed line */ }
  }
  return out;
}

export function commonCrawlQueries(seed: PersonSeedInput): string[] {
  const queries: string[] = [];
  const domain = (seed.domain || '').trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0].replace(/^www\./, '');
  if (/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) queries.push(`${domain}/*`);
  const alias = (seed.alias || '').trim().replace(/^@/, '');
  if (/^[a-z0-9._-]{2,39}$/i.test(alias)) {
    queries.push(`github.com/${alias}`);
    queries.push(`keybase.io/${alias}`);
  }
  return queries.slice(0, 3);
}

async function latestIndexApi(fetchImpl: typeof fetch, timeoutMs: number): Promise<string | null> {
  if (cachedIndex && Date.now() - cachedIndex.at < 24 * 3600 * 1000) return cachedIndex.api;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs); timer.unref?.();
  try {
    const resp = await fetchImpl('https://index.commoncrawl.org/collinfo.json', {
      signal: controller.signal, headers: { 'User-Agent': UA, Accept: 'application/json' },
    });
    if (!resp.ok) return null;
    const list = (await resp.json()) as Array<{ 'cdx-api'?: string }>;
    const api = list?.[0]?.['cdx-api'];
    if (typeof api === 'string' && api.startsWith('https://index.commoncrawl.org/')) {
      cachedIndex = { api, at: Date.now() };
      return api;
    }
    return null;
  } catch { return null; } finally { clearTimeout(timer); }
}

export async function lookupCommonCrawl(
  seed: PersonSeedInput,
  options: { fetchImpl?: typeof fetch; timeoutMs?: number } = {}
): Promise<CommonCrawlHit[]> {
  const queries = commonCrawlQueries(seed);
  if (queries.length === 0) return [];
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 6000;
  const api = await latestIndexApi(fetchImpl, timeoutMs);
  if (!api) return [];
  const results = await Promise.all(queries.map(async (q) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs); timer.unref?.();
    try {
      const resp = await fetchImpl(`${api}?url=${encodeURIComponent(q)}&output=json&limit=10`, {
        signal: controller.signal, headers: { 'User-Agent': UA, Accept: 'application/json' },
      });
      if (!resp.ok) return [];
      return parseCommonCrawlLines(await resp.text(), 6);
    } catch { return []; } finally { clearTimeout(timer); }
  }));
  const seen = new Set<string>();
  return results.flat().filter((h) => !seen.has(h.url) && seen.add(h.url)).slice(0, 12);
}
