/**
 * server/search/readerView.ts
 * Zero-dependency server-side article extractor for Person Trace In-App Web Reader.
 */

import dns from 'dns';
import { URL } from 'url';

export interface ReaderViewResult {
  url: string;
  domain: string;
  title: string;
  heroImage?: string;
  byline?: string;
  publishedDate?: string;
  paragraphs: string[];
  error?: boolean;
  message?: string;
  kind?: 'unsupported';
}

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';

export function isPrivateIp(ip: string): boolean {
  const normalized = ip.toLowerCase().replace(/^::ffff:/, '');
  if (/^127\.(\d{1,3}\.){2}\d{1,3}$/.test(normalized)) return true;
  if (/^10\.(\d{1,3}\.){2}\d{1,3}$/.test(normalized)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])(\.\d{1,3}){2}$/.test(normalized)) return true;
  if (/^192\.168\.(\d{1,3}\.){2}\d{1,3}$/.test(normalized)) return true;
  if (/^169\.254\.(\d{1,3}\.){2}\d{1,3}$/.test(normalized)) return true;
  if (/^0\.0\.0\.0$/.test(normalized)) return true;
  if (normalized === '::1' || normalized === '::') return true;
  if (normalized.startsWith('fe80:')) return true;
  if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true;
  return false;
}

async function assertSafePublicUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid URL');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http and https URLs are supported');
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    isPrivateIp(host)
  ) {
    throw new Error('Blocked private or local host');
  }

  try {
    const resolved = await dns.promises.lookup(host, { all: true });
    for (const addr of resolved) {
      if (isPrivateIp(addr.address)) {
        throw new Error('Blocked private IP resolution');
      }
    }
  } catch (err: unknown) {
    if (err instanceof Error && err.message === 'Blocked private IP resolution') {
      throw err;
    }
  }

  return parsed;
}

export function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });
}

function stripTagsAndNormalize(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function extractMeta(html: string, keys: string[]): string | undefined {
  const metaTags = html.match(/<meta\b[^>]*>/gi) || [];
  for (const tag of metaTags) {
    const attrMatch = tag.match(/(?:property|name|itemprop)\s*=\s*["']([^"']+)["']/i);
    if (!attrMatch) continue;
    const key = attrMatch[1].toLowerCase();
    if (!keys.includes(key)) continue;
    const contentMatch = tag.match(/content\s*=\s*["']([^"']*)["']/i);
    if (contentMatch?.[1]) {
      return decodeHtmlEntities(contentMatch[1]).trim();
    }
  }
  return undefined;
}

function extractTitle(html: string, domain: string): string {
  const ogTitle = extractMeta(html, ['og:title', 'twitter:title']);
  if (ogTitle) return ogTitle;
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (titleMatch?.[1]) {
    const cleaned = stripTagsAndNormalize(titleMatch[1]);
    if (cleaned) return cleaned;
  }
  return domain;
}

function extractHeroImage(html: string, baseUrl: string): string | undefined {
  const raw = extractMeta(html, ['og:image', 'og:image:url', 'twitter:image', 'twitter:image:src']);
  if (!raw) return undefined;
  try {
    const resolved = new URL(raw, baseUrl);
    if (resolved.protocol === 'http:' || resolved.protocol === 'https:') {
      return resolved.toString();
    }
  } catch {
    // ignore invalid image URL
  }
  return undefined;
}

function extractPublishedDate(html: string): string | undefined {
  const metaDate = extractMeta(html, [
    'article:published_time',
    'og:article:published_time',
    'pubdate',
    'publishdate',
    'date',
    'dc.date.issued',
  ]);
  if (metaDate) return metaDate;

  const timeMatch = html.match(/<time\b[^>]*datetime\s*=\s*["']([^"']+)["'][^>]*>/i);
  if (timeMatch?.[1]) return timeMatch[1].trim();
  return undefined;
}

function stripNoiseBlocks(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|nav|header|footer|aside|form)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
}

function extractParagraphsFromBlock(blockHtml: string): string[] {
  const paragraphs: string[] = [];
  const seen = new Set<string>();
  const pRegex = /<p\b[^>]*>([\s\S]*?)<\/p>/gi;
  let match: RegExpExecArray | null;
  while ((match = pRegex.exec(blockHtml)) !== null) {
    const text = stripTagsAndNormalize(match[1]);
    if (text.length < 30) continue;
    if (seen.has(text)) continue;
    seen.add(text);
    paragraphs.push(text);
  }
  return paragraphs;
}

function pickLargestBlock(html: string, tagName: 'article' | 'main'): string | null {
  const re = new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)<\\/${tagName}>`, 'gi');
  let best: string | null = null;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    if (!best || match[1].length > best.length) {
      best = match[1];
    }
  }
  return best;
}

export async function fetchReaderView(rawUrl: string): Promise<ReaderViewResult> {
  try {
    const parsed = await assertSafePublicUrl(rawUrl);
    const domain = parsed.hostname.toLowerCase().replace(/^www\./, '');

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 6000);

    let html: string;
    let finalUrl = parsed.toString();
    try {
      const resp = await fetch(finalUrl, {
        signal: controller.signal,
        redirect: 'follow',
        headers: {
          'User-Agent': BROWSER_UA,
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      if (resp.url) {
        await assertSafePublicUrl(resp.url);
        finalUrl = resp.url;
      }
      html = await resp.text();
    } finally {
      clearTimeout(timeoutId);
    }

    const finalDomain = (() => {
      try {
        return new URL(finalUrl).hostname.toLowerCase().replace(/^www\./, '');
      } catch {
        return domain;
      }
    })();

    const title = extractTitle(html, finalDomain);
    const heroImage = extractHeroImage(html, finalUrl);
    const byline = extractMeta(html, ['author', 'article:author', 'byl', 'twitter:creator']);
    const publishedDate = extractPublishedDate(html);

    const cleaned = stripNoiseBlocks(html);
    const articleBlock = pickLargestBlock(cleaned, 'article');
    const mainBlock = articleBlock ? null : pickLargestBlock(cleaned, 'main');
    const primaryContainer = articleBlock || mainBlock || cleaned;

    let paragraphs = extractParagraphsFromBlock(primaryContainer);
    if (paragraphs.length < 2 && primaryContainer !== cleaned) {
      paragraphs = extractParagraphsFromBlock(cleaned);
    }

    return {
      url: finalUrl,
      domain: finalDomain,
      title,
      heroImage,
      byline,
      publishedDate,
      paragraphs,
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to load reader view';
    const fallbackDomain = (() => {
      try {
        return new URL(String(rawUrl || '')).hostname.toLowerCase().replace(/^www\./, '');
      } catch {
        return '';
      }
    })();
    return {
      error: true,
      message,
      url: String(rawUrl || ''),
      domain: fallbackDomain,
      title: fallbackDomain || 'Reader View Unavailable',
      paragraphs: [],
      kind: 'unsupported',
    };
  }
}
