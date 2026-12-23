import type { DisambiguatedSource } from '../types/persontrace';

export type SourceCategoryBucket =
  | 'Reference / Wiki'
  | 'Social / Profiles'
  | 'News & Media'
  | 'Developer / Code'
  | 'Academic / Research'
  | 'Business / Legal / Gov'
  | 'Creative / Media'
  | 'Other Web';

export interface DiscoveredHandle {
  handle: string;
  sourceCount: number;
  platformHint: string;
  sampleUrl?: string;
}

export interface DiscoveredDomain {
  domain: string;
  sourceCount: number;
  sampleUrl?: string;
}

export interface DiscoveredIdentifiers {
  handles: DiscoveredHandle[];
  domains: DiscoveredDomain[];
  orgs: string[];
  roles: string[];
}

function sanitizeHttpUrl(raw?: string | null): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function normalizeCleanDomain(urlStr?: string | null, domainHint?: string | null): string {
  const fromHint = (domainHint || '').trim().toLowerCase();
  if (fromHint && !fromHint.includes(' ') && fromHint.includes('.')) {
    return fromHint.replace(/^https?:\/\//i, '').split(/[/?#]/)[0].replace(/^www\./, '').replace(/\.+$/, '');
  }
  if (urlStr) {
    try {
      return new URL(urlStr.trim()).hostname.replace(/^www\./i, '').toLowerCase();
    } catch {
      return '';
    }
  }
  return '';
}

const REFERENCE_DOMAINS = [
  'wikipedia.org',
  'wikimedia.org',
  'wikidata.org',
  'britannica.com',
  'imdb.com',
  'crunchbase.com',
  'bloomberg.com/profile',
  'biography.com',
  'investopedia.com',
  'fandom.com',
  'everipedia.org',
  'grokipedia.com',
  'stanford.edu',
  'mit.edu',
  'harvard.edu',
];

const ACADEMIC_DOMAINS = [
  'scholar.google',
  'semanticscholar.org',
  'arxiv.org',
  'researchgate.net',
  'orcid.org',
  'openalex.org',
  'doi.org',
  'crossref.org',
  'europepmc.org',
  'pubmed.ncbi.nlm.nih.gov',
  'dblp.org',
  'academia.edu',
  'zotero.org',
  'hypothes.is',
];

const BUSINESS_LEGAL_GOV_DOMAINS = [
  'sec.gov',
  'patents.google.com',
  'uspto.gov',
  'opencorporates.com',
  'crunchbase.com',
  'federalregister.gov',
  'courtlistener.com',
  'usaspending.gov',
  'congress.gov',
  'govinfo.gov',
  'tradingview.com',
  'stocktwits.com',
  'seekingalpha.com',
];

const CREATIVE_MEDIA_DOMAINS = [
  'musicbrainz.org',
  'openlibrary.org',
  'archive.org',
  'discogs.com',
  'last.fm',
  'open.spotify.com',
  'goodreads.com',
  'bandcamp.com',
  'mixcloud.com',
  'audiomack.com',
  'audius.co',
  'reverbnation.com',
  'letterboxd.com',
  'behance.net',
  'dribbble.com',
  'artstation.com',
  'deviantart.com',
  'sketchfab.com',
  'itch.io',
];

const SOCIAL_PROFILE_DOMAINS = [
  'x.com',
  'twitter.com',
  'linkedin.com',
  'instagram.com',
  'facebook.com',
  'tiktok.com',
  'reddit.com',
  'redd.it',
  'threads.net',
  'bsky.app',
  'mastodon.social',
  'youtube.com',
  'youtu.be',
  'twitch.tv',
  'pinterest.com',
  'snapchat.com',
  'substack.com',
  'medium.com',
  'quora.com',
  'tumblr.com',
  'flickr.com',
  'vimeo.com',
  'soundcloud.com',
  'patreon.com',
  'linktr.ee',
  'about.me',
  'gravatar.com',
  'keybase.io',
  'mastodon.online',
  'fosstodon.org',
  'hachyderm.io',
  'infosec.exchange',
  'mstdn.social',
  'pixelfed.social',
  'lemmy.world',
  'farcaster.xyz',
  'warpcast.com',
  'app.ens.domains',
  'news.ycombinator.com',
];

const DEVELOPER_CODE_DOMAINS = [
  'github.com',
  'gist.github.com',
  'gitlab.com',
  'bitbucket.org',
  'dev.to',
  'stackoverflow.com',
  'stackexchange.com',
  'npmjs.com',
  'pypi.org',
  'crates.io',
  'huggingface.co',
  'kaggle.com',
  'codepen.io',
  'replit.com',
  'hashnode.dev',
  'hackernews',
  'codeberg.org',
  'sourceforge.net',
  'docker.com',
];

const NEWS_MEDIA_DOMAINS = [
  'forbes.com',
  'businessinsider.com',
  'theguardian.com',
  'aljazeera.com',
  'nytimes.com',
  'washingtonpost.com',
  'wsj.com',
  'ft.com',
  'reuters.com',
  'apnews.com',
  'bbc.com',
  'bbc.co.uk',
  'cnn.com',
  'cnbc.com',
  'bloomberg.com',
  'techcrunch.com',
  'theverge.com',
  'wired.com',
  'arstechnica.com',
  'engadget.com',
  'zdnet.com',
  'vox.com',
  'axios.com',
  'politico.com',
  'theatlantic.com',
  'newyorker.com',
  'time.com',
  'fortune.com',
  'economist.com',
  'independent.co.uk',
  'telegraph.co.uk',
  'usatoday.com',
  'latimes.com',
  'npr.org',
  'pbs.org',
  'nbcnews.com',
  'cbsnews.com',
  'abcnews.go.com',
  'foxnews.com',
  'newsweek.com',
  'yahoo.com',
  'msn.com',
  'cnet.com',
  'gizmodo.com',
  'mashable.com',
  'venturebeat.com',
  'theinformation.com',
  'semafor.com',
  'platformer.news',
  'stratechery.com',
  'marketwatch.com',
  'inc.com',
  'fastcompany.com',
  'slate.com',
  'salon.com',
  'huffpost.com',
  'variety.com',
  'hollywoodreporter.com',
  'deadline.com',
  'rollingstone.com',
  'dw.com',
  'france24.com',
  'scmp.com',
  'nikkei.com',
  'japantimes.co.jp',
  'straitstimes.com',
  'thehindu.com',
  'indianexpress.com',
  'smh.com.au',
  'cbc.ca',
  'globalnews.ca',
];

function domainMatches(domain: string, urlLower: string, list: string[]): boolean {
  return list.some((entry) => {
    if (entry.includes('/')) {
      return urlLower.includes(entry);
    }
    return domain === entry || domain.endsWith(`.${entry}`) || domain.includes(entry);
  });
}

/**
 * Classifies a search result URL/domain into accurate OSINT research buckets
 * directly from the real returned URL and domain.
 */
export function classifySourceCategory(
  urlStr?: string | null,
  domainHint?: string | null
): SourceCategoryBucket {
  const domain = normalizeCleanDomain(urlStr, domainHint);
  const urlLower = (urlStr || '').toLowerCase();

  if (!domain && !urlLower) return 'Other Web';

  if (domainMatches(domain, urlLower, ACADEMIC_DOMAINS)) {
    return 'Academic / Research';
  }
  if (domainMatches(domain, urlLower, BUSINESS_LEGAL_GOV_DOMAINS)) {
    return 'Business / Legal / Gov';
  }
  if (domainMatches(domain, urlLower, CREATIVE_MEDIA_DOMAINS)) {
    return 'Creative / Media';
  }
  // Specific path check before generic domain check (e.g. bloomberg.com/profile vs news)
  if (domainMatches(domain, urlLower, REFERENCE_DOMAINS)) {
    return 'Reference / Wiki';
  }
  if (domainMatches(domain, urlLower, DEVELOPER_CODE_DOMAINS)) {
    return 'Developer / Code';
  }
  if (domainMatches(domain, urlLower, SOCIAL_PROFILE_DOMAINS)) {
    return 'Social / Profiles';
  }
  if (
    domainMatches(domain, urlLower, NEWS_MEDIA_DOMAINS) ||
    domain.includes('news') ||
    domain.includes('times.') ||
    domain.includes('post.') ||
    domain.includes('journal') ||
    domain.includes('herald') ||
    domain.includes('tribune') ||
    domain.includes('gazette')
  ) {
    return 'News & Media';
  }
  if (domain.endsWith('.gov')) {
    return 'Business / Legal / Gov';
  }
  if (domain.endsWith('.edu')) {
    return 'Reference / Wiki';
  }
  return 'Other Web';
}

const RESERVED_HANDLE_SLUGS = new Set([
  'home',
  'explore',
  'search',
  'notifications',
  'messages',
  'settings',
  'privacy',
  'tos',
  'terms',
  'about',
  'help',
  'support',
  'login',
  'signup',
  'signin',
  'register',
  'logout',
  'share',
  'intent',
  'hashtag',
  'topics',
  'lists',
  'bookmarks',
  'communities',
  'verified',
  'premium',
  'jobs',
  'careers',
  'company',
  'school',
  'learning',
  'feed',
  'pub',
  'dir',
  'posts',
  'articles',
  'pulse',
  'features',
  'pricing',
  'enterprise',
  'marketplace',
  'orgs',
  'sponsors',
  'collections',
  'trending',
  'issues',
  'pulls',
  'wiki',
  'blog',
  'news',
  'video',
  'videos',
  'watch',
  'channel',
  'shorts',
  'status',
  'compose',
  'download',
  'apps',
  'developers',
  'api',
  'docs',
  'events',
  'tag',
  'tags',
  'category',
  'categories',
  'author',
  'authors',
  'media',
  'email',
  'gmail',
  'yahoo',
  'outlook',
  'hotmail',
  'proton',
  'icloud',
  'example',
  'here',
  'the',
  'and',
  'for',
  'with',
  'from',
]);

const GENERIC_SKIP_DOMAINS = new Set([
  'google.com',
  'bing.com',
  'duckduckgo.com',
  'yahoo.com',
  'brave.com',
  'yandex.com',
  'facebook.com',
  'x.com',
  'twitter.com',
  'instagram.com',
  'linkedin.com',
  'youtube.com',
  'youtu.be',
  'tiktok.com',
  'reddit.com',
  'pinterest.com',
  'quora.com',
  'en.wikipedia.org',
  'wikipedia.org',
  'wikimedia.org',
  'wikidata.org',
  'wiktionary.org',
  'wikihow.com',
  'britannica.com',
  'biography.com',
  'investopedia.com',
  'crunchbase.com',
  'researchgate.net',
  'semanticscholar.org',
  'grokipedia.com',
  'everipedia.org',
  'encyclopedia.com',
  'fandom.com',
  'imdb.com',
  'dictionary.cambridge.org',
  'cambridge.org',
  'merriam-webster.com',
  'dictionary.com',
  'thesaurus.com',
  'collinsdictionary.com',
  'vocabulary.com',
  'oxfordlearnersdictionaries.com',
  'oed.com',
  'answers.com',
  'webmd.com',
  'drugs.com',
  'mayoclinic.org',
  'healthline.com',
  'medlineplus.gov',
  'nih.gov',
  'cdc.gov',
  'nhs.uk',
  'who.int',
  'clevelandclinic.org',
  'everydayhealth.com',
  'rxlist.com',
  'medicalnewstoday.com',
  'verywellhealth.com',
  'patient.info',
  'goodrx.com',
  'forbes.com',
  'theguardian.com',
  'aljazeera.com',
  'businessinsider.com',
  'nytimes.com',
  'washingtonpost.com',
  'wsj.com',
  'bbc.com',
  'bbc.co.uk',
  'cnn.com',
  'cnbc.com',
  'reuters.com',
  'apnews.com',
  'bloomberg.com',
  'techcrunch.com',
  'theverge.com',
  'wired.com',
  'github.com',
  'gitlab.com',
  'medium.com',
  'substack.com',
  'amazon.com',
  'ebay.com',
  'etsy.com',
]);

function isGenericSkipDomain(domain: string): boolean {
  const clean = domain.trim().toLowerCase().replace(/^www\./, '');
  if (!clean) return true;
  if (GENERIC_SKIP_DOMAINS.has(clean)) return true;
  for (const skip of GENERIC_SKIP_DOMAINS) {
    if (clean.endsWith(`.${skip}`)) {
      return true;
    }
  }
  return false;
}

function isValidExtractedHandle(raw: string): boolean {
  const clean = raw.trim().replace(/^@+/, '').toLowerCase();
  if (clean.length < 2 || clean.length > 32) return false;
  if (!/^[a-z0-9][a-z0-9._-]*[a-z0-9]$|^[a-z0-9]{2}$/i.test(clean)) return false;
  if (/^\d+$/.test(clean)) return false;
  if (RESERVED_HANDLE_SLUGS.has(clean)) return false;
  return true;
}

function extractHandlesFromUrl(urlStr: string): Array<{ handle: string; platformHint: string }> {
  const out: Array<{ handle: string; platformHint: string }> = [];
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    return out;
  }
  const host = parsed.hostname.replace(/^www\./i, '').replace(/^mobile\./i, '').toLowerCase();
  const segs = parsed.pathname.split('/').filter(Boolean);
  if (segs.length === 0) return out;

  if (host === 'x.com' || host === 'twitter.com') {
    const first = segs[0];
    if (first && first !== 'i' && isValidExtractedHandle(first)) {
      out.push({ handle: first.replace(/^@/, '').toLowerCase(), platformHint: 'X / Twitter' });
    }
  } else if (host === 'github.com' || host === 'gitlab.com' || host === 'keybase.io' || host === 'dev.to') {
    const first = segs[0];
    if (first && isValidExtractedHandle(first)) {
      const label =
        host === 'github.com'
          ? 'GitHub'
          : host === 'gitlab.com'
            ? 'GitLab'
            : host === 'keybase.io'
              ? 'Keybase'
              : 'DevTo';
      out.push({ handle: first.toLowerCase(), platformHint: label });
    }
  } else if (host === 'linkedin.com' && (segs[0] === 'in' || segs[0] === 'pub') && segs[1]) {
    if (isValidExtractedHandle(segs[1])) {
      out.push({ handle: segs[1].toLowerCase(), platformHint: 'LinkedIn' });
    }
  } else if (
    (host === 'reddit.com' || host.endsWith('.reddit.com')) &&
    (segs[0] === 'user' || segs[0] === 'u') &&
    segs[1]
  ) {
    if (isValidExtractedHandle(segs[1])) {
      out.push({ handle: segs[1].toLowerCase(), platformHint: 'Reddit' });
    }
  } else if (host === 'medium.com' && segs[0]?.startsWith('@')) {
    const h = segs[0].slice(1);
    if (isValidExtractedHandle(h)) {
      out.push({ handle: h.toLowerCase(), platformHint: 'Medium' });
    }
  } else if (host === 'instagram.com' && segs.length === 1 && isValidExtractedHandle(segs[0])) {
    out.push({ handle: segs[0].toLowerCase(), platformHint: 'Instagram' });
  } else if (host === 'youtube.com' && segs[0]?.startsWith('@')) {
    const h = segs[0].slice(1);
    if (isValidExtractedHandle(h)) {
      out.push({ handle: h.toLowerCase(), platformHint: 'YouTube' });
    }
  }

  return out;
}

const MENTION_REGEX = /(?:^|[\s([{"':;])@([A-Za-z][A-Za-z0-9._-]{1,30})/g;

function extractAtHandlesFromText(text: string): string[] {
  if (!text) return [];
  const results: string[] = [];
  // Remove email addresses so "@gmail" / "@example" are never mistaken for handles
  const withoutEmails = text.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, ' ');
  MENTION_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = MENTION_REGEX.exec(withoutEmails)) !== null) {
    const raw = (match[1] || '').replace(/[.,;:!?)]+$/, '');
    if (isValidExtractedHandle(raw)) {
      results.push(raw.toLowerCase());
    }
  }
  return results;
}

const ROLE_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'CEO', regex: /\b(?:CEO|chief executive officer)\b/i },
  { label: 'Co-founder', regex: /\bco-?founder\b/i },
  { label: 'Founder', regex: /\bfounder\b/i },
  { label: 'President', regex: /\bpresident\b/i },
  { label: 'Chairman', regex: /\bchair(?:man|person|woman)?\b/i },
  { label: 'CTO', regex: /\b(?:CTO|chief technology officer)\b/i },
  { label: 'COO', regex: /\b(?:COO|chief operating officer)\b/i },
  { label: 'CFO', regex: /\b(?:CFO|chief financial officer)\b/i },
  { label: 'Entrepreneur', regex: /\bentrepreneur\b/i },
  { label: 'Investor', regex: /\b(?:angel )?investor\b/i },
  { label: 'Staff Engineer', regex: /\bstaff (?:software )?engineer\b/i },
  { label: 'Software Engineer', regex: /\bsoftware engineer\b/i },
  { label: 'Engineer', regex: /\bengineer\b/i },
  { label: 'Researcher', regex: /\bresearch(?:er| scientist)\b/i },
  { label: 'Professor', regex: /\bprofessor\b/i },
  { label: 'Author', regex: /\bauthor\b/i },
  { label: 'Journalist', regex: /\bjournalist\b/i },
  { label: 'Executive', regex: /\bexecutive\b/i },
  { label: 'Director', regex: /\bdirector\b/i },
  { label: 'Scientist', regex: /\bscientist\b/i },
  { label: 'Developer', regex: /\bdeveloper\b/i },
  { label: 'Designer', regex: /\bdesigner\b/i },
  { label: 'Artist', regex: /\bartist\b/i },
  { label: 'Musician', regex: /\bmusician\b/i },
  { label: 'Lawyer', regex: /\b(?:lawyer|attorney)\b/i },
  { label: 'Doctor', regex: /\b(?:doctor|physician|dentist)\b/i },
];

const KNOWN_ORG_KEYWORDS: Array<{ label: string; regex: RegExp }> = [
  { label: 'OpenAI', regex: /\bOpenAI\b/i },
  { label: 'Y Combinator', regex: /\bY\s*Combinator\b/i },
  { label: 'Stanford', regex: /\bStanford(?:\s+University)?\b/i },
  { label: 'MIT', regex: /\bMIT\b/ },
  { label: 'Harvard', regex: /\bHarvard(?:\s+University)?\b/i },
  { label: 'Google', regex: /\bGoogle\b/i },
  { label: 'DeepMind', regex: /\bDeepMind\b/i },
  { label: 'Microsoft', regex: /\bMicrosoft\b/i },
  { label: 'Apple', regex: /\bApple\b/ },
  { label: 'Meta', regex: /\bMeta\b/ },
  { label: 'Amazon', regex: /\bAmazon\b/i },
  { label: 'Nvidia', regex: /\bNvidia\b/i },
  { label: 'Tesla', regex: /\bTesla\b/i },
  { label: 'SpaceX', regex: /\bSpaceX\b/i },
  { label: 'Anthropic', regex: /\bAnthropic\b/i },
  { label: 'Loopt', regex: /\bLoopt\b/i },
  { label: 'Worldcoin', regex: /\bWorldcoin\b|\bWorld\s+Network\b/i },
  { label: 'Helion', regex: /\bHelion(?:\s+Energy)?\b/i },
  { label: 'Oklo', regex: /\bOklo\b/i },
  { label: 'Reddit', regex: /\bReddit\b/i },
  { label: 'Stripe', regex: /\bStripe\b/i },
  { label: 'Airbnb', regex: /\bAirbnb\b/i },
  { label: 'GitHub', regex: /\bGitHub\b/i },
];

const GENERIC_ORG_STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'new',
  'york',
  'times',
  'guardian',
  'forbes',
  'wikipedia',
  'britannica',
  'business',
  'insider',
  'al',
  'jazeera',
  'news',
  'media',
  'press',
  'profile',
  'biography',
  'interview',
  'article',
  'latest',
  'today',
  'breaking',
  'official',
  'american',
  'british',
  'english',
  'global',
  'world',
  'united',
  'states',
  'twitter',
  'linkedin',
  'youtube',
  'openai',
  'ceo',
  'inc',
  'llc',
  'ltd',
  'corp',
  'company',
  'formerly',
  'born',
  'also',
  'about',
  'more',
  'read',
  'view',
  'april',
  'march',
  'november',
  'december',
  'january',
  'february',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
]);

/**
 * Extracts handles from titles, snippets, and known profile URLs across search hits.
 */
export function extractHandlesFromSources(
  sources: DisambiguatedSource[],
  limit = 10,
  seedName?: string
): DiscoveredHandle[] {
  const byHandle = new Map<
    string,
    { count: number; platformHint: string; sampleUrl?: string; seenUrls: Set<string> }
  >();

  const record = (handle: string, platformHint: string, sourceUrl?: string) => {
    const clean = handle.trim().replace(/^@+/, '').toLowerCase();
    if (!isValidExtractedHandle(clean)) return;
    const safeUrl = sanitizeHttpUrl(sourceUrl);
    const cur = byHandle.get(clean) || {
      count: 0,
      platformHint,
      sampleUrl: safeUrl,
      seenUrls: new Set<string>(),
    };
    const key = safeUrl || `${platformHint}:${cur.seenUrls.size}`;
    if (!cur.seenUrls.has(key)) {
      cur.seenUrls.add(key);
      cur.count += 1;
    }
    if (cur.platformHint === 'Mention' && platformHint !== 'Mention') {
      cur.platformHint = platformHint;
    }
    if (!cur.sampleUrl && safeUrl) cur.sampleUrl = safeUrl;
    byHandle.set(clean, cur);
  };

  for (const src of sources || []) {
    const urlHandles = extractHandlesFromUrl(src.url || '');
    for (const h of urlHandles) {
      record(h.handle, h.platformHint, src.url);
    }
    const textHandles = [
      ...extractAtHandlesFromText(src.title || ''),
      ...extractAtHandlesFromText(src.snippet || ''),
    ];
    const domain = normalizeCleanDomain(src.url, src.domain);
    const platformHint =
      domain === 'x.com' || domain === 'twitter.com'
        ? 'X / Twitter'
        : domain === 'github.com'
          ? 'GitHub'
          : domain === 'linkedin.com'
            ? 'LinkedIn'
            : 'Mention';
    for (const h of textHandles) {
      record(h, platformHint, src.url);
    }
  }

  const seedTokens = (seedName || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3);
  const resemblesSeed = (handle: string) =>
    seedTokens.length > 0 &&
    seedTokens.some((t) => handle.replace(/[^a-z0-9]/g, '').includes(t));

  return Array.from(byHandle.entries())
    .map(([handle, meta]) => ({
      handle,
      sourceCount: meta.count,
      platformHint: meta.platformHint,
      sampleUrl: meta.sampleUrl,
    }))
    // Noise gate: a handle mentioned once in passing (e.g. @cb_doge in a
    // news snippet) is not an identity pivot. Keep handles that recur, sit
    // on a real profile URL, or actually resemble the seed name.
    .filter(
      (h) => h.sourceCount >= 2 || h.platformHint !== 'Mention' || resemblesSeed(h.handle)
    )
    .sort((a, b) => {
      const score = (h: DiscoveredHandle) =>
        h.sourceCount * 2 +
        (h.platformHint !== 'Mention' ? 2 : 0) +
        (resemblesSeed(h.handle) ? 3 : 0);
      return score(b) - score(a) || a.handle.localeCompare(b.handle);
    })
    .slice(0, limit);
}

/**
 * Extracts recurring organizations/employers and roles mentioned across titles and snippets.
 */
export function extractKeyFactsFromSources(
  sources: DisambiguatedSource[],
  seedName?: string
): { orgs: string[]; roles: string[] } {
  const orgCounts = new Map<string, number>();
  const roleCounts = new Map<string, number>();
  const seedTokens = new Set(
    (seedName || '')
      .toLowerCase()
      .split(/\s+/)
      .filter((t) => t.length >= 2)
  );

  for (const src of sources || []) {
    const text = `${src.title || ''} ${src.snippet || ''}`;
    const seenOrgs = new Set<string>();
    const seenRoles = new Set<string>();

    for (const org of KNOWN_ORG_KEYWORDS) {
      if (org.regex.test(text) && !seenOrgs.has(org.label)) {
        seenOrgs.add(org.label);
        orgCounts.set(org.label, (orgCounts.get(org.label) || 0) + 1);
      }
    }

    // Also pick up multi-word or capitalized org cues right after "of", "at", "from"
    const cueRegex = /\b(?:of|at|CEO of|founder of|president of|joined|leads?|leading)\s+([A-Z][A-Za-z0-9&.-]+(?:\s+[A-Z][A-Za-z0-9&.-]+)?)/g;
    let m: RegExpExecArray | null;
    while ((m = cueRegex.exec(text)) !== null) {
      let candidate = (m[1] || '').trim().replace(/[.,;:!?)]+$/, '');
      // Title+snippet concatenation can duplicate the org word
      // ("...of Northlab" + "Northlab Scientist..."): collapse repeats.
      const candParts = candidate.split(/\s+/);
      if (candParts.length === 2 && candParts[0].toLowerCase() === candParts[1].toLowerCase()) {
        candidate = candParts[0];
      }
      const parts = candidate.toLowerCase().split(/\s+/);
      if (candidate.length < 3 || candidate.length > 30) continue;
      if (parts.every((p) => seedTokens.has(p) || GENERIC_ORG_STOPWORDS.has(p))) continue;
      if (seedTokens.has(parts[0])) continue;
      if (parts.some((p) => GENERIC_ORG_STOPWORDS.has(p))) continue;
      // Canonicalize by first token so "Buildwell Construction" and
      // "Buildwell" count as the same org.
      const canonical = Array.from(orgCounts.keys()).find(
        (k) => k.toLowerCase().split(/\s+/)[0] === parts[0]
      );
      const key = canonical || candidate;
      if (!seenOrgs.has(key)) {
        seenOrgs.add(key);
        orgCounts.set(key, (orgCounts.get(key) || 0) + 1);
      }
    }

    for (const role of ROLE_PATTERNS) {
      if (role.regex.test(text) && !seenRoles.has(role.label)) {
        seenRoles.add(role.label);
        roleCounts.set(role.label, (roleCounts.get(role.label) || 0) + 1);
      }
    }
  }

  const orgs = Array.from(orgCounts.entries())
    .filter(([label, count]) => count >= 2 || KNOWN_ORG_KEYWORDS.some((k) => k.label === label))
    .sort((a, b) => b[1] - a[1])
    .map(([label]) => label)
    .slice(0, 8);

  const roles = Array.from(roleCounts.entries())
    .filter(([, count]) => count >= 2 || sources.length <= 2)
    .sort((a, b) => b[1] - a[1])
    .map(([label]) => label)
    .slice(0, 6);

  return { orgs, roles };
}

/**
 * Extracts actionable identifiers (handles, pivotable domains, recurring orgs, and roles)
 * from raw search sources.
 */
export function extractDiscoveredIdentifiers(
  sources: DisambiguatedSource[],
  seedName?: string
): DiscoveredIdentifiers {
  const handles = extractHandlesFromSources(sources, 8, seedName);
  const { orgs, roles } = extractKeyFactsFromSources(sources, seedName);

  const domainCounts = new Map<string, { count: number; sampleUrl?: string }>();
  for (const src of sources || []) {
    const dom = normalizeCleanDomain(src.url, src.domain);
    if (!dom || isGenericSkipDomain(dom)) continue;
    const safeUrl = sanitizeHttpUrl(src.url);
    const cur = domainCounts.get(dom) || { count: 0, sampleUrl: safeUrl };
    cur.count += 1;
    if (!cur.sampleUrl && safeUrl) cur.sampleUrl = safeUrl;
    domainCounts.set(dom, cur);
  }

  const seedTokens = (seedName || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3);
  const orgTokens = orgs
    .flatMap((o) => o.toLowerCase().split(/[^a-z0-9]+/))
    .filter((t) => t.length >= 3);
  const domainResembles = (domain: string) => {
    // Any label counts: blog.samaltman.com resembles "Sam Altman" via the
    // registrable label, not the subdomain.
    const labels = domain.split('.').slice(0, -1).map((l) => l.replace(/[^a-z0-9]/g, ''));
    const joined = labels.join('');
    return [...seedTokens, ...orgTokens].some(
      (t) => joined.includes(t) || labels.some((l) => l.length >= 3 && t.includes(l))
    );
  };

  const domains: DiscoveredDomain[] = Array.from(domainCounts.entries())
    // News/reference/social domains are where coverage lives, not identity
    // pivots — usatoday.com tells you nothing about the person. A domain
    // pivots only if it recurs or resembles the person/org (tesla.com).
    .filter(([domain, meta]) => {
      const category = classifySourceCategory(`https://${domain}/`, domain);
      if (category === 'News & Media' || category === 'Reference / Wiki') return false;
      if (category === 'Social / Profiles') return false;
      // Structured-source domains (doi.org, sec.gov, archive.org…) are
      // provenance, not the subject's own domain — never pivot on them.
      if (
        category === 'Academic / Research' ||
        category === 'Business / Legal / Gov' ||
        category === 'Creative / Media'
      )
        return false;
      return meta.count >= 2 || domainResembles(domain);
    })
    .sort((a, b) => {
      const score = (d: string, c: number) => c * 2 + (domainResembles(d) ? 3 : 0);
      return score(b[0], b[1].count) - score(a[0], a[1].count) || a[0].localeCompare(b[0]);
    })
    .slice(0, 8)
    .map(([domain, meta]) => ({
      domain,
      sourceCount: meta.count,
      sampleUrl: meta.sampleUrl,
    }));

  return {
    handles,
    domains,
    orgs,
    roles,
  };
}
