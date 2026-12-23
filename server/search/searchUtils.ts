/**
 * server/search/searchUtils.ts
 * Consolidated shared search URL unwrapping, domain extraction, thumbnail resolution
 * upgrading, Wikimedia spam filtering, and untrusted media blocklist utilities.
 */

export const UNTRUSTED_MEDIA_DOMAINS = new Set<string>([
  'perfektdamen.co',
  'static.perfektdamen.co',
  'lustimg.com',
  'avclabs.com',
  'theinsaneapp.com',
  'cyberdefinitions.com',
  'herahaven.com',
]);

export const SUSPICIOUS_AD_NETWORK_RE =
  /\b(?:perfektdamen\.co|lustimg\.com|avclabs\.com|theinsaneapp\.com|cyberdefinitions\.com|herahaven\.com|popads\.net|popcash\.net|propellerads|exoclick|juicyads|trafficjunky|clickadu|hilltopads|adsterra|adnxs\.com|taboola\.com|outbrain\.com|mgid\.com|revcontent\.com|doubleclick\.net|googlesyndication\.com|adservice\.google)\b/i;

export function isUntrustedUrl(rawUrl?: string): boolean {
  if (!rawUrl) return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  if (SUSPICIOUS_AD_NETWORK_RE.test(trimmed)) return true;
  try {
    const host = new URL(trimmed).hostname.toLowerCase().replace(/^www\./, '');
    for (const bad of UNTRUSTED_MEDIA_DOMAINS) {
      if (host === bad || host.endsWith(`.${bad}`)) return true;
    }
  } catch {
    // ignore unparseable URL
  }
  return false;
}

export function isUntrustedMediaOrMalwareResult(
  url?: string,
  imgSrc?: string,
  thumbnail?: string
): boolean {
  return isUntrustedUrl(url) || isUntrustedUrl(imgSrc) || isUntrustedUrl(thumbnail);
}

const SECOND_LEVEL_CCTLD_SUFFIXES = new Set([
  'co.uk',
  'org.uk',
  'ac.uk',
  'gov.uk',
  'co.jp',
  'or.jp',
  'ne.jp',
  'ac.jp',
  'com.au',
  'net.au',
  'org.au',
  'edu.au',
  'com.br',
  'co.kr',
  'co.nz',
  'co.za',
  'co.in',
  'com.mx',
  'com.tw',
  'com.hk',
  'com.sg',
  'com.tr',
  'com.ar',
  'co.il',
  'com.pl',
  'com.ua',
  'com.my',
  'com.ph',
  'co.id',
  'co.th',
]);

function unwrapSingleSearchRedirectHop(trimmed: string): string {
  if (!trimmed) return '';

  try {
    const parsed = new URL(trimmed.startsWith('http') ? trimmed : `https://${trimmed}`);
    const host = parsed.hostname.toLowerCase().replace(/^(www\d*|m|mobile)\./, '');
    const pathLower = parsed.pathname.toLowerCase().replace(/\/+$/, '') || '/';

    // 1. Bing click-tracking redirect: bing.com/ck/a?...&u=a1aHR0cHM6Ly9... or bing.com/aclick?...&u=...
    if (
      (host === 'bing.com' || host.endsWith('.bing.com')) &&
      (pathLower.startsWith('/ck/a') ||
        pathLower.startsWith('/aclick') ||
        parsed.searchParams.has('u'))
    ) {
      const rawU = (parsed.searchParams.get('u') || '').trim();
      if (rawU) {
        const maybeDecodedU = /^https?%3A%2F%2F/i.test(rawU)
          ? decodeURIComponent(rawU).trim()
          : rawU;
        if (/^https?:\/\//i.test(maybeDecodedU)) {
          return maybeDecodedU;
        }
        const strippedPrefix = maybeDecodedU.startsWith('a1')
          ? maybeDecodedU.slice(2)
          : /^a[0-9a-z](?=aHR0c)/i.test(maybeDecodedU)
            ? maybeDecodedU.slice(2)
            : maybeDecodedU;
        const stdBase64 = strippedPrefix.replace(/-/g, '+').replace(/_/g, '/');
        const padded = stdBase64.padEnd(
          stdBase64.length + ((4 - (stdBase64.length % 4)) % 4),
          '='
        );
        const decoded = Buffer.from(padded, 'base64').toString('utf8').trim();
        const finalDecoded = /^https?%3A%2F%2F/i.test(decoded)
          ? decodeURIComponent(decoded).trim()
          : decoded;
        if (/^https?:\/\//i.test(finalDecoded)) {
          return finalDecoded;
        }
      }
    }

    // 2. Google search redirect: google.com/url?q=... or &url=... (including country-code Google domains)
    const isGoogleHost =
      host === 'google.com' ||
      host.endsWith('.google.com') ||
      /^(?:[a-z0-9-]+\.)?google\.[a-z]{2,3}(?:\.[a-z]{2})?$/i.test(host);
    if (
      isGoogleHost &&
      (pathLower === '/url' || pathLower === '/imgres' || pathLower === '/goto')
    ) {
      const rawTarget = (
        parsed.searchParams.get('q') ||
        parsed.searchParams.get('url') ||
        parsed.searchParams.get('imgrefurl') ||
        ''
      ).trim();
      const decodedTarget = /^https?%3A%2F%2F/i.test(rawTarget)
        ? decodeURIComponent(rawTarget).trim()
        : rawTarget;
      if (/^https?:\/\//i.test(decodedTarget)) {
        return decodedTarget;
      }
    }

    // 3. DuckDuckGo redirect: duckduckgo.com/l/?uddg=...
    if (
      (host === 'duckduckgo.com' || host.endsWith('.duckduckgo.com')) &&
      parsed.searchParams.has('uddg')
    ) {
      const rawUddg = (parsed.searchParams.get('uddg') || '').trim();
      const target = /^https?%3A%2F%2F/i.test(rawUddg)
        ? decodeURIComponent(rawUddg).trim()
        : rawUddg;
      if (/^https?:\/\//i.test(target)) {
        return target;
      }
    }

    // 4. Yahoo redirect: r.search.yahoo.com/.../RU=https%3A%2F%2F.../RK=...
    if (host.endsWith('.yahoo.com') && /\/RU=([^/]+)\//i.test(parsed.pathname)) {
      const ruMatch = parsed.pathname.match(/\/RU=([^/]+)\//i);
      if (ruMatch?.[1]) {
        const decodedRu = decodeURIComponent(ruMatch[1]).trim();
        if (/^https?:\/\//i.test(decodedRu)) {
          return decodedRu;
        }
      }
    }
  } catch {
    if (/bing\.com\/(?:ck\/a|aclick)/i.test(trimmed)) {
      const uMatch = trimmed.match(/[?&]u=([^&#\s]+)/i);
      if (uMatch?.[1]) {
        try {
          const rawParam = decodeURIComponent(uMatch[1]).trim();
          if (/^https?:\/\//i.test(rawParam)) return rawParam;
          const stripped = rawParam.startsWith('a1')
            ? rawParam.slice(2)
            : /^a[0-9a-z](?=aHR0c)/i.test(rawParam)
              ? rawParam.slice(2)
              : rawParam;
          const stdBase64 = stripped.replace(/-/g, '+').replace(/_/g, '/');
          const padded = stdBase64.padEnd(
            stdBase64.length + ((4 - (stdBase64.length % 4)) % 4),
            '='
          );
          const decoded = Buffer.from(padded, 'base64').toString('utf8').trim();
          if (/^https?:\/\//i.test(decoded)) return decoded;
        } catch {
          // ignore
        }
      }
    }
    if (/google\.[a-z.]+\/url\?/i.test(trimmed)) {
      const qMatch = trimmed.match(/[?&](?:q|url)=([^&#\s]+)/i);
      if (qMatch?.[1]) {
        try {
          const decoded = decodeURIComponent(qMatch[1]).trim();
          if (/^https?:\/\//i.test(decoded)) return decoded;
        } catch {
          // ignore
        }
      }
    }
  }

  return trimmed;
}

/**
 * Recursive multi-hop unwrapper for Bing (bing.com/ck/a, bing.com/aclick),
 * Google (google.com/url), DuckDuckGo (duckduckgo.com/l/?uddg=), and Yahoo redirects.
 */
export function unwrapSearchRedirectUrl(rawUrl?: string | null): string {
  let current = String(rawUrl || '').trim();
  if (!current) return '';

  for (let hop = 0; hop < 3; hop++) {
    const next = unwrapSingleSearchRedirectHop(current);
    if (!next || next === current) break;
    current = next;
  }

  return current;
}

/**
 * Extracts a clean hostname from a URL string using `new URL(url).hostname.replace(/^www\./, '')`.
 */
export function extractCleanUrlHostname(urlOrDomain?: string | null): string {
  const unwrapped = unwrapSearchRedirectUrl(urlOrDomain);
  if (!unwrapped) return '';
  try {
    const withProto = /^[a-z][a-z0-9+.-]*:\/\//i.test(unwrapped)
      ? unwrapped
      : `https://${unwrapped}`;
    return new URL(withProto).hostname
      .toLowerCase()
      .replace(/^\.+|\.+$/g, '')
      .replace(/^www\./, '');
  } catch {
    return unwrapped
      .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
      .split(/[/?#:]/)[0]
      .toLowerCase()
      .replace(/^\.+|\.+$/g, '')
      .replace(/^www\./, '');
  }
}

const INVALID_BARE_DOMAIN_OR_REDIRECT_ROOTS = new Set([
  'go',
  'www',
  'www1',
  'www2',
  'www3',
  'm',
  'mobile',
  'amp',
  'http',
  'https',
  'com',
  'org',
  'net',
  'web',
]);

/**
 * Extracts clean root domain (`displayDomain`) from a URL or hostname
 * (stripping `www.`, `m.`, `mobile.`, `go.`, `amp.`, and subdomains).
 */
export function extractRegistrableDomain(
  urlOrDomain?: string | null,
  fallbackUrlOrDomain?: string | null
): string {
  const tryExtractFromSingle = (candidate?: string | null): string => {
    const raw = unwrapSearchRedirectUrl(candidate);
    if (!raw || /\s/.test(raw)) return '';

    let host = extractCleanUrlHostname(raw);
    if (!host) return '';
    if (host === 'localhost' || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
      return host;
    }

    // Strip leading tracking/redirect subdomain prefixes like `go.`, `www2.`, `m.`, `mobile.`, `amp.`
    host = host.replace(/^(?:(?:www\d*|m|mobile|amp|go)\.)+/i, '');

    const parts = host.split('.').filter(Boolean);
    if (parts.length < 2) {
      return '';
    }

    if (parts.length === 2) {
      if (INVALID_BARE_DOMAIN_OR_REDIRECT_ROOTS.has(parts[0])) {
        return '';
      }
      return `${parts[0]}.${parts[1]}`;
    }

    const lastTwo = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
    if (SECOND_LEVEL_CCTLD_SUFFIXES.has(lastTwo) && parts.length >= 3) {
      const rootLabel = parts[parts.length - 3];
      if (INVALID_BARE_DOMAIN_OR_REDIRECT_ROOTS.has(rootLabel)) {
        return '';
      }
      return `${rootLabel}.${lastTwo}`;
    }

    if (INVALID_BARE_DOMAIN_OR_REDIRECT_ROOTS.has(parts[parts.length - 2])) {
      return '';
    }

    return lastTwo;
  };

  const primary = tryExtractFromSingle(urlOrDomain);
  const fallback = tryExtractFromSingle(fallbackUrlOrDomain);

  const isRedirectWrapperDomain = (d: string) =>
    d === 'bing.com' || d === 'google.com' || d === 'duckduckgo.com';

  if (isRedirectWrapperDomain(primary) && fallback && !isRedirectWrapperDomain(fallback)) {
    return fallback;
  }

  return primary || fallback || '';
}

/**
 * Unconstrained 720p/1080p media thumbnail resolution rewriter for Pinterest (736x/originals),
 * Bing, Google, and Twitter.
 */
export function upgradeMediaThumbnailResolution(
  url?: string,
  options: { preferPinterest736?: boolean } = {}
): string | undefined {
  if (!url) return undefined;
  let u = url;
  // 1. Pinterest direct CDN: upgrade to /originals/ master (or /736x/ fallback)
  if (u.includes('pinimg.com')) {
    const targetSegment = options.preferPinterest736 ? '/736x/' : '/originals/';
    u = u.replace(/\/(?:236x|736x|150x150|150x|170x|60x60|75x75_RS)\//g, targetSegment);
  }
  // 2. Bing Video & Image Thumbnail CDN: strip downscaling w= and h= query clamps
  if (u.includes('bing.net') || u.includes('bing.com')) {
    try {
      const parsed = new URL(u);
      parsed.searchParams.delete('w');
      parsed.searchParams.delete('h');
      u = parsed.toString();
    } catch {
      u = u.replace(/([?&])(?:w|h)=\d+&?/g, '$1').replace(/[?&]$/, '');
    }
  }
  // 3. Google Encrypted / User Content thumbnails: upgrade to unconstrained master (=s0)
  if (u.includes('googleusercontent.com') || u.includes('gstatic.com') || u.includes('ggpht.com')) {
    u = u
      .replace(/=w\d+-h\d+(?:-[a-z0-9-]+)*/gi, '=s0')
      .replace(/=s\d+(?:-[a-z0-9-]+)*/gi, '=s0');
    try {
      const parsed = new URL(u);
      parsed.searchParams.delete('w');
      parsed.searchParams.delete('h');
      parsed.searchParams.delete('s');
      u = parsed.toString();
    } catch {
      // keep string replacement result
    }
  }
  // 4. Twitter / X: upgrade to uncompressed master (name=orig)
  if (u.includes('twimg.com') && u.includes('name=')) {
    u = u.replace(/name=[a-z0-9_]+/i, 'name=orig');
  }
  return u;
}

const PLAYABLE_VIDEO_EXT_RE = /\.(?:mp4|webm|mov|m4v|ogv)(?:$|\?|#)/i;
const WIKIMEDIA_HOST_RE = /(?:^|\.)(?:wikimedia|wikipedia)\.org$/i;

export function isWikimediaAudioOrTextNoise(item: {
  displayDomain?: string;
  url: string;
}): boolean {
  let host = item.displayDomain || '';
  try {
    host = new URL(item.url).hostname;
  } catch {
    // fallback to displayDomain
  }
  if (!WIKIMEDIA_HOST_RE.test(host) && !WIKIMEDIA_HOST_RE.test(item.displayDomain || '')) {
    return false;
  }
  return !PLAYABLE_VIDEO_EXT_RE.test(item.url);
}

/**
 * Filters out irrelevant encyclopedia Commons photos unless "wiki" is in the query.
 */
export function isWikimediaImageSpam(
  item: {
    displayDomain?: string;
    url?: string;
    imgSrc?: string;
    thumbnail?: string;
  },
  query: string
): boolean {
  if (/\bwiki/i.test(query)) return false;
  const candidates = [item.displayDomain, item.url, item.imgSrc, item.thumbnail];
  for (const candidate of candidates) {
    if (!candidate) continue;
    let host = candidate;
    if (/^https?:\/\//i.test(candidate)) {
      try {
        host = new URL(candidate).hostname;
      } catch {
        host = candidate;
      }
    }
    if (WIKIMEDIA_HOST_RE.test(host)) return true;
  }
  return false;
}
