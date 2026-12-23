import type {
  AggregatedLensMatch,
  CrossPlatformFootprintItem,
  DescriptionCandidateEntity,
  DescriptionSubjectCategory,
  GeminiDetectiveReport,
  MatchClassification,
  PhotoAppearanceAnalysis,
  PlatformCategory,
  SubjectContentAutoTagProfile,
  SubjectContentCategoryBucket,
  WebIntelligenceProfile,
  WebMentionCategory,
  WebMentionItem,
} from '../types/persontrace';
import { isCorroboratedProfile } from './evidenceSynthesis';
import type { UsernamePivotHit } from '../types/persontrace';

/**
 * Extracts clean hostname from a URL string.
 */
export function extractDomain(urlStr: string): string {
  try {
    const u = new URL(urlStr);
    return u.hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return 'web';
  }
}

/**
 * Normalizes a URL for deduplication across multiple search and visual engines.
 */
export function normalizeMatchUrl(urlStr: string): string {
  try {
    const u = new URL(urlStr.trim());
    const host = u.hostname.replace(/^www\./i, '').toLowerCase();
    const keepParams = ['v', 'id', 'q', 'p'];
    const filteredParams = new URLSearchParams();
    for (const key of keepParams) {
      if (u.searchParams.has(key)) {
        filteredParams.set(key, u.searchParams.get(key)!);
      }
    }
    const cleanPath = u.pathname.replace(/\/+$/, '') || '/';
    const queryStr = filteredParams.toString();
    return `${host}${cleanPath}${queryStr ? `?${queryStr}` : ''}`;
  } catch {
    return urlStr.trim().toLowerCase();
  }
}

/**
 * Classifies a URL/domain into broad platform buckets for OSINT footprint grouping.
 */
export function classifyPlatform(
  urlStr: string,
  sourceLabel?: string
): Exclude<PlatformCategory, 'All'> {
  const domain = extractDomain(urlStr);
  const combined = `${domain} ${(sourceLabel || '').toLowerCase()}`;

  if (
    domain.includes('youtube.com') ||
    domain.includes('youtu.be') ||
    combined.includes('youtube')
  ) {
    return 'YouTube';
  }

  if (
    domain.includes('reddit.com') ||
    domain.includes('redd.it') ||
    combined.includes('reddit')
  ) {
    return 'Reddit';
  }

  const socialKeywords = [
    'tiktok.com',
    'instagram.com',
    'twitter.com',
    'x.com',
    'facebook.com',
    'fb.watch',
    'linkedin.com',
    'github.com',
    'threads.net',
    'mastodon',
    'bluesky',
    'bsky.app',
    'pinterest.com',
  ];
  if (
    socialKeywords.some(
      (kw) => domain.includes(kw) || combined.includes(kw.replace('.com', ''))
    )
  ) {
    return 'TikTok / Social';
  }

  return 'News & Web';
}

/**
 * Classifies a match into Complete, Partial, or Edited / Remixed variant buckets.
 */
export function classifyMatchVariant(
  hits: number,
  totalInputs: number,
  title = '',
  url = ''
): MatchClassification {
  const combined = `${title} ${url}`.toLowerCase();
  const editedKeywords = [
    'breakdown',
    'remix',
    'edited',
    'reaction',
    'compilation',
    'reupload',
    're-upload',
    'recap',
    'explained',
  ];
  const isEditedKeyword = editedKeywords.some((kw) => combined.includes(kw));
  const hitRatio = hits / Math.max(1, totalInputs);

  if (isEditedKeyword && hitRatio < 1) {
    return 'Edited / Remixed Version';
  }
  if (hitRatio >= 0.75 && !isEditedKeyword) {
    return 'Complete Match';
  }
  if (isEditedKeyword) {
    return 'Edited / Remixed Version';
  }
  return 'Partial Match';
}

/**
 * Synthesizes ranked, platform-categorized matches from a Gemini synthesis report.
 */
export function synthesizeVisualMatchesFromGeminiReport(
  report: GeminiDetectiveReport | null | undefined,
  inputs: Array<{
    id: string;
    timestamp: number;
    formattedTime: string;
    dataUrl?: string;
  }> = []
): AggregatedLensMatch[] {
  if (!report) return [];

  const totalInputs = Math.max(1, inputs.length);
  const allTimestamps =
    inputs.length > 0 ? inputs.map((f) => f.formattedTime) : ['Profile Seed'];
  const allIds =
    inputs.length > 0 ? inputs.map((f) => f.id) : ['person_seed_1'];
  const primaryThumb = inputs[0]?.dataUrl || '';

  const cleanTitle = (report.likelyTitle || 'Public Footprint Research').trim();
  const cleanCreator =
    report.likelyCreatorOrSource &&
    report.likelyCreatorOrSource.trim() !== 'Unknown Creator'
      ? report.likelyCreatorOrSource.trim()
      : '';
  const suggestedQueries = Array.isArray(report.searchQueriesSuggested)
    ? report.searchQueriesSuggested.map((q) => String(q || '').trim()).filter(Boolean)
    : [];
  const primaryQuery =
    suggestedQueries[0] ||
    (cleanCreator ? `${cleanTitle} ${cleanCreator}` : cleanTitle);

  const map = new Map<string, AggregatedLensMatch>();
  let positionCounter = 1;

  const addCandidateMatch = (params: {
    url: string;
    title: string;
    sourceHint?: string;
    hits: number;
    timestamps: string[];
    frameIds: string[];
    thumbnail?: string;
    matchClassification?: MatchClassification;
    similarityScore?: number;
  }) => {
    if (!params.url) return;
    const normUrl = normalizeMatchUrl(params.url);
    if (map.has(normUrl)) return;

    const domain = extractDomain(params.url);
    const platform = classifyPlatform(params.url, params.sourceHint || params.title);
    const clampedHits = Math.max(1, Math.min(totalInputs, params.hits));
    const position = positionCounter++;
    const classification =
      params.matchClassification ||
      classifyMatchVariant(clampedHits, totalInputs, params.title, params.url);
    const score =
      params.similarityScore ??
      Math.min(
        99,
        Math.max(
          75,
          Math.round((clampedHits / totalInputs) * 80 + Math.max(4, 20 - position * 2))
        )
      );

    map.set(normUrl, {
      url: params.url,
      normalizedUrl: normUrl,
      title: params.title,
      domain,
      platform,
      thumbnail: params.thumbnail || primaryThumb,
      hits: clampedHits,
      totalFrames: totalInputs,
      matchedTimestamps:
        params.timestamps.length > 0 ? params.timestamps : allTimestamps.slice(0, clampedHits),
      matchedFrameIds:
        params.frameIds.length > 0 ? params.frameIds : allIds.slice(0, clampedHits),
      bestPosition: position,
      matchClassification: classification,
      similarityScore: score,
    });
  };

  if (Array.isArray(report.groundedLinks)) {
    report.groundedLinks.forEach((link, idx) => {
      if (!link || !link.uri) return;
      addCandidateMatch({
        url: link.uri,
        title: link.title || `${cleanTitle} (${link.domain || extractDomain(link.uri)})`,
        sourceHint: link.domain,
        hits: idx === 0 ? totalInputs : 1,
        timestamps: allTimestamps.slice(0, idx === 0 ? totalInputs : 1),
        frameIds: allIds.slice(0, idx === 0 ? totalInputs : 1),
        thumbnail: primaryThumb,
        matchClassification: idx === 0 ? 'Complete Match' : undefined,
        similarityScore: Math.max(82, 97 - idx * 3),
      });
    });
  }

  if (Array.isArray(report.webIntelligence?.webMentions)) {
    report.webIntelligence.webMentions.forEach((mention, idx) => {
      if (!mention || !mention.url || !mention.title) return;
      addCandidateMatch({
        url: mention.url,
        title: `${mention.title}${mention.sourceName ? ` · ${mention.sourceName}` : ''}`,
        sourceHint: mention.sourceName,
        hits: 1,
        timestamps: allTimestamps.slice(0, 1),
        frameIds: allIds.slice(0, 1),
        thumbnail: primaryThumb,
        matchClassification:
          mention.category === 'Official Release' ? 'Complete Match' : 'Partial Match',
        similarityScore: Math.max(76, 92 - idx * 2),
      });
    });
  }

  if (map.size === 0 && primaryQuery) {
    addCandidateMatch({
      url: `https://www.google.com/search?q=${encodeURIComponent(primaryQuery)}`,
      title: `${cleanTitle} — Public Web Lookup`,
      sourceHint: 'Google Search',
      hits: 1,
      timestamps: allTimestamps,
      frameIds: allIds,
      thumbnail: primaryThumb,
      matchClassification: 'Complete Match',
      similarityScore: 88,
    });
  }

  return Array.from(map.values()).sort((a, b) => {
    if (b.hits !== a.hits) return b.hits - a.hits;
    return a.bestPosition - b.bestPosition;
  });
}

function normalizeWebMentionCategory(
  raw?: string,
  sourceHint?: string
): WebMentionCategory {
  const lower = `${raw || ''} ${sourceHint || ''}`.toLowerCase();
  if (lower.includes('official') || lower.includes('release')) {
    return 'Official Release';
  }
  if (
    lower.includes('wiki') ||
    lower.includes('database') ||
    lower.includes('github') ||
    lower.includes('linkedin')
  ) {
    return 'Database & Wiki';
  }
  if (
    lower.includes('social') ||
    lower.includes('community') ||
    lower.includes('reddit') ||
    lower.includes('twitter') ||
    lower.includes('x.com')
  ) {
    return 'Social & Community';
  }
  return 'News & Press';
}

/**
 * Builds and enriches a WebIntelligenceProfile from a Gemini synthesis report.
 */
export function buildEnrichedWebIntelligence(
  report: Partial<GeminiDetectiveReport> | null | undefined
): WebIntelligenceProfile {
  const title = (report?.likelyTitle || 'Public Footprint Research').trim();
  const creator = (report?.likelyCreatorOrSource || 'Open-Source Web Index').trim();
  const existing = report?.webIntelligence;
  const people = Array.isArray(report?.visualClues?.peopleOrCharacters)
    ? report.visualClues.peopleOrCharacters
    : [];
  const queries = Array.isArray(report?.searchQueriesSuggested)
    ? report.searchQueriesSuggested
    : [];
  const groundedLinks = Array.isArray(report?.groundedLinks) ? report.groundedLinks : [];

  const firstSeenOrReleaseDate =
    (existing?.firstSeenOrReleaseDate || '').trim() || 'Indexed across public web sources';
  const mediaFormatAndGenre =
    (existing?.mediaFormatAndGenre || '').trim() || 'Open-Source Public Footprint Profile';
  const officialDistributorOrNetwork =
    (existing?.officialDistributorOrNetwork || '').trim() || creator;

  const castAndKeyCredits = Array.from(
    new Set(
      (Array.isArray(existing?.castAndKeyCredits) && existing.castAndKeyCredits.length > 0
        ? existing.castAndKeyCredits
        : [...people.slice(0, 4), creator]
      )
        .map((c) => String(c || '').trim())
        .filter(Boolean)
    )
  ).slice(0, 6);

  const publicReceptionOrViralContext =
    (existing?.publicReceptionOrViralContext || '').trim() ||
    `Public web references aggregated for "${title}" from indexed open-source platforms.`;

  const mentions: WebMentionItem[] = [];
  const seenMentionUrls = new Set<string>();

  if (Array.isArray(existing?.webMentions)) {
    for (const m of existing.webMentions) {
      if (!m || !m.title) continue;
      const cleanUrl =
        (m.url || '').trim() ||
        `https://www.google.com/search?q=${encodeURIComponent(`${title} ${m.title}`)}`;
      if (seenMentionUrls.has(cleanUrl)) continue;
      seenMentionUrls.add(cleanUrl);
      mentions.push({
        title: m.title.trim(),
        sourceName: (m.sourceName || extractDomain(cleanUrl) || 'Web Source').trim(),
        category: normalizeWebMentionCategory(m.category, m.sourceName || cleanUrl),
        publishedOrSeenDate: (m.publishedOrSeenDate || firstSeenOrReleaseDate).trim(),
        snippet: (m.snippet || '').trim() || `Public web mention matching "${title}".`,
        url: cleanUrl,
      });
    }
  }

  for (const link of groundedLinks) {
    if (!link || !link.uri || seenMentionUrls.has(link.uri)) continue;
    seenMentionUrls.add(link.uri);
    const domain = link.domain || extractDomain(link.uri);
    mentions.push({
      title: link.title || `${title} — ${domain}`,
      sourceName: domain,
      category: normalizeWebMentionCategory(undefined, `${domain} ${link.title}`),
      publishedOrSeenDate: firstSeenOrReleaseDate,
      snippet: `Grounded source on ${domain} referencing "${title}".`,
      url: link.uri,
    });
  }

  const primaryQuery = queries[0] || title;
  const crossPlatformFootprint: CrossPlatformFootprintItem[] =
    Array.isArray(existing?.crossPlatformFootprint) && existing.crossPlatformFootprint.length >= 3
      ? existing.crossPlatformFootprint
      : [
          {
            platform: 'GitHub',
            status: 'Public Repos & Profiles',
            matchCountEstimate: 'Direct Lookup',
            searchUrl: `https://github.com/search?q=${encodeURIComponent(primaryQuery)}&type=users`,
          },
          {
            platform: 'Reddit',
            status: 'Community Posts',
            matchCountEstimate: 'Direct Lookup',
            searchUrl: `https://www.reddit.com/search/?q=${encodeURIComponent(primaryQuery)}`,
          },
          {
            platform: 'X / Twitter',
            status: 'Public Handles',
            matchCountEstimate: 'Direct Lookup',
            searchUrl: `https://x.com/search?q=${encodeURIComponent(primaryQuery)}`,
          },
          {
            platform: 'Google News',
            status: 'Press & Articles',
            matchCountEstimate: 'Direct Lookup',
            searchUrl: `https://news.google.com/search?q=${encodeURIComponent(primaryQuery)}`,
          },
        ];

  return {
    firstSeenOrReleaseDate,
    mediaFormatAndGenre,
    officialDistributorOrNetwork,
    castAndKeyCredits,
    publicReceptionOrViralContext,
    webMentions: mentions,
    crossPlatformFootprint,
  };
}

/**
 * Classifies a synthesis report into generic OSINT/content category tags.
 */
export function computeSubjectContentTags(params: {
  geminiReport?: Partial<GeminiDetectiveReport> | null;
  subjectLabel?: string;
  videoFilename?: string;
}): SubjectContentAutoTagProfile {
  const report = params.geminiReport;
  if (report?.contentAutoTags?.primaryCategory) {
    return report.contentAutoTags;
  }

  const corpus = [
    report?.likelyTitle,
    report?.likelyCreatorOrSource,
    report?.executiveSummary,
    ...(report?.visibleTextAndLogos || []),
    ...(report?.visualClues?.peopleOrCharacters || []),
    params.subjectLabel,
    params.videoFilename,
  ]
    .filter(Boolean)
    .join(' ');

  const rules: Array<{ bucket: SubjectContentCategoryBucket; regex: RegExp }> = [
    { bucket: 'Identity & Profile', regex: /\b(profile|author|engineer|developer|researcher|handle|username|linkedin|github|portfolio|bio|email|domain)\b/i },
    { bucket: 'News & Broadcast', regex: /\b(news|press|article|interview|journalist|reuters|bbc|cnn)\b/i },
    { bucket: 'Social Media', regex: /\b(twitter|x\.com|reddit|instagram|tiktok|threads|social|forum)\b/i },
    { bucket: 'Tutorial & Tech', regex: /\b(tech|software|code|github|docs|engineering|security|osint)\b/i },
    { bucket: 'Documentary', regex: /\b(archive|record|history|document|report|paper)\b/i },
  ];

  const matched: SubjectContentCategoryBucket[] = [];
  for (const rule of rules) {
    if (rule.regex.test(corpus)) matched.push(rule.bucket);
  }

  const primaryCategory: SubjectContentCategoryBucket = matched[0] || 'Identity & Profile';
  const secondaryTags = matched.slice(1, 4).map(String);
  return {
    primaryCategory,
    secondaryTags: secondaryTags.length > 0 ? secondaryTags : ['Public Footprint'],
    allBucketsMatched: matched.length > 0 ? matched : [primaryCategory],
    confidence: matched.length >= 2 ? 'High' : matched.length === 1 ? 'Medium' : 'Inferred',
    rationale: `Classified from open-source signals for "${report?.likelyTitle || params.subjectLabel || 'subject'}".`,
  };
}

/**
 * Deterministic fallback search result builder used when offline or no external keys are set.
 */
export function buildDeterministicDescriptionSearchResult(params: {
  description: string;
  subjectCategory?: DescriptionSubjectCategory;
  eraOrYearHint?: string;
  quoteOrDialogueHint?: string;
  visualDetailsHint?: string;
}): {
  report: GeminiDetectiveReport;
  candidateEntities: DescriptionCandidateEntity[];
  matches: AggregatedLensMatch[];
} {
  const rawDesc = (params.description || '').trim();
  const queryBase = [
    rawDesc,
    params.eraOrYearHint || '',
    params.quoteOrDialogueHint || '',
    params.visualDetailsHint || '',
  ]
    .filter(Boolean)
    .join(' ')
    .trim();

  const cleanTitle =
    rawDesc.length > 68 ? `${rawDesc.slice(0, 65).trim()}…` : rawDesc || 'Public Footprint Query';

  const candidateEntities: DescriptionCandidateEntity[] = [
    {
      id: 'cand_osint_1',
      name: cleanTitle,
      entityType: 'Open-Source Web Lookup',
      creatorOrOrigin: 'Public Web & Social Indexes',
      releaseYearOrEra: params.eraOrYearHint || 'Active Web Index',
      confidencePercent: 72,
      whyItMatches: `Direct open-source search links generated from seed "${queryBase || rawDesc}".`,
      matchingTraits: [rawDesc, params.visualDetailsHint || ''].filter(Boolean),
      primaryUrl: `https://www.google.com/search?q=${encodeURIComponent(queryBase || rawDesc)}`,
      verificationQueries: [queryBase || rawDesc],
    },
  ];

  const report: GeminiDetectiveReport = {
    likelyTitle: cleanTitle,
    likelyCreatorOrSource: 'Open-Source Public Research',
    confidenceLevel: 'Exploratory',
    confidenceScore: 72,
    executiveSummary: `Seed query prepared for "${queryBase || rawDesc}". Configure SEARXNG_URL, SERPAPI_KEY, or GEMINI_API_KEY on the server for live multi-engine results and AI grounding.`,
    visibleTextAndLogos: [],
    spokenQuotesOrLyrics: params.quoteOrDialogueHint ? [params.quoteOrDialogueHint] : [],
    visualClues: {
      peopleOrCharacters: rawDesc ? [rawDesc] : [],
      locationsOrSettings: [],
      mediaOrGameElements: ['Public Web Research'],
    },
    searchQueriesSuggested: [queryBase || rawDesc].filter(Boolean),
    groundedLinks: [
      {
        title: `Google Web Lookup: ${cleanTitle}`,
        uri: `https://www.google.com/search?q=${encodeURIComponent(queryBase || rawDesc)}`,
        domain: 'google.com',
      },
      {
        title: `GitHub Lookup: ${cleanTitle}`,
        uri: `https://github.com/search?q=${encodeURIComponent(queryBase || rawDesc)}`,
        domain: 'github.com',
      },
      {
        title: `Reddit Lookup: ${cleanTitle}`,
        uri: `https://www.reddit.com/search/?q=${encodeURIComponent(queryBase || rawDesc)}`,
        domain: 'reddit.com',
      },
    ],
    analyzedWithVideoAudio: false,
    searchMode: 'standard',
  };

  return {
    report,
    candidateEntities,
    matches: synthesizeVisualMatchesFromGeminiReport(report),
  };
}

/**
 * Formats byte count into a compact human-readable string (e.g., "14.2 KB").
 */
export function formatCompactBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(1)} MB`;
}

/**
 * Resolves a safe display image URL for an aggregated match preview.
 */
export function resolveMatchThumbnail(match?: {
  thumbnail?: string;
  url?: string;
}): string {
  if (!match?.thumbnail) return '';
  if (
    match.thumbnail.startsWith('data:image/') ||
    match.thumbnail.startsWith('http://') ||
    match.thumbnail.startsWith('https://')
  ) {
    return match.thumbnail;
  }
  return '';
}


/**
 * Plain-text appearance lines shared by Markdown/PDF dossier exports.
 * Labeling travels with the data: AI-estimated, per-trait confidence,
 * height/weight as broad ranges or explicit not-estimable.
 */
export function formatPhotoAppearanceLines(
  analysis: PhotoAppearanceAnalysis | undefined
): string[] {
  if (!analysis) return [];
  if (analysis.status === 'no_key') {
    return ['Appearance analysis not run (no Gemini API key configured).'];
  }
  if (analysis.status !== 'ok') {
    return [`Appearance analysis unavailable (${analysis.status}).`];
  }
  const lines = analysis.traits.map(
    (t) => `${t.label}: ${t.value} (~${t.confidence}% est. confidence, estimated from photo)`
  );
  const size = (label: string, est: PhotoAppearanceAnalysis['heightEstimate']) =>
    est.status === 'range'
      ? `${label}: ~${est.min}-${est.max} ${est.unit} broad range (~${est.confidence}% est., not a measurement)`
      : `${label}: not estimable from this photo`;
  lines.push(size('Height', analysis.heightEstimate));
  lines.push(size('Weight', analysis.weightEstimate));
  for (const check of analysis.crossChecks) {
    lines.push(
      `Cross-check ${check.trait}: photo "${check.photoValue}" vs ${check.source} "${check.referenceValue}" — ${check.verdict} (weak signal). ${check.note}`
    );
  }
  lines.push(analysis.disclaimer);
  return lines;
}

/**
 * Builds a clean Markdown dossier string from a Person Trace result bundle.
 */
export function buildPersonDossierMarkdown(
  bundle: {
    createdAt: string;
    mode: string;
    seed: {
      fullName?: string;
      alias?: string;
      email?: string;
      domain?: string;
      profilePhotoFilename?: string;
      profilePhotoDHash?: string;
    };
    likelyIdentity: string;
    confidenceLevel: string;
    summary: string;
    synthesisReport?: import('../types/persontrace').SynthesisReport;
    queriesExecuted: string[];
    suggestedQueries: string[];
    photoAppearance?: PhotoAppearanceAnalysis;
    dHashStatus: {
      hasPhoto: boolean;
      dHashHex: string | null;
      localCacheHit: boolean;
      localHammingDistance: number | null;
      serverCacheHit: boolean;
      serverHammingDistance: number | null;
    };
    hits: Array<{
      title: string;
      url: string;
      domain: string;
      platform: string;
      engine: string;
      snippet: string;
    }>;
    pivots?: {
      usernames: Array<{
        platform: string;
        handle: string;
        url: string;
        status: string;
        createdAt?: string;
        displayName?: string;
        derivedFromName?: boolean;
        corroborated?: boolean;
        expansionDepth?: number;
      }>;
      email?: {
        email: string;
        domain: string;
        gravatarFound: boolean;
        gravatarUrl?: string;
        mxRecords: string[];
        disposableLikely: boolean;
        providerHint?: string;
      };
      domain?: {
        domain: string;
        resolvedIps: string[];
        mxRecords: string[];
        nsRecords: string[];
        rdapCreatedAt?: string;
        rdapRegistrar?: string;
        rdapExpiresAt?: string;
      };
      organizations?: Array<{name:string;relationLabel:string;startDate?:string;sourceUrl:string}>;
      identityGraph?: {links:Array<{verified:boolean;fromUrl:string;toUrl:string;kind:string}>};
      timelineEvents: Array<{
        date: string;
        category: string;
        label: string;
        sourceUrl: string;
        confidence: number;
      }>;
    };
  },
  selectedCandidate?: {
    id: string;
    label: string;
    confidence: number;
    summary: string;
    locations: string[];
    roles: string[];
    usernames: string[];
    signals: Array<{ type: string; value: string; weight: number }>;
    sources: Array<{ title: string; url: string; snippet: string; domain: string }>;
  },
  snapshotDiff?: {
    previousSavedAt: string;
    currentSavedAt: string;
    addedUsernames: string[];
    removedUsernames: string[];
    dnsChanges: string[];
    confidenceShifts: Array<{ label: string; before: number; after: number; delta: number }>;
  }
): string {
  const subjectTitle =
    selectedCandidate?.label ||
    bundle.seed.fullName ||
    bundle.seed.alias ||
    bundle.seed.email ||
    bundle.seed.domain ||
    'Unspecified';
  const lines: string[] = [
    '# Person Trace — Public-Footprint Research Dossier',
    '',
    `> **Disclaimer:** For open-source research and educational use only. Not an FCRA consumer reporting or hiring/screening tool.`,
    '',
    `- **Generated:** ${bundle.createdAt}`,
    `- **Pipeline Mode:** ${bundle.mode}`,
    `- **Subject:** ${subjectTitle}`,
  ];
  if (selectedCandidate) {
    lines.push(`- **Disambiguation Confidence:** ${selectedCandidate.confidence}%`);
    if (selectedCandidate.roles.length > 0) {
      lines.push(`- **Roles:** ${selectedCandidate.roles.join(', ')}`);
    }
    if (selectedCandidate.locations.length > 0) {
      lines.push(`- **Locations:** ${selectedCandidate.locations.join(', ')}`);
    }
    if (selectedCandidate.usernames.length > 0) {
      lines.push(`- **Usernames:** ${selectedCandidate.usernames.join(', ')}`);
    }
  }
  if (bundle.seed.alias) lines.push(`- **Seed Alias / Username:** ${bundle.seed.alias}`);
  if (bundle.seed.email) lines.push(`- **Seed Email:** ${bundle.seed.email}`);
  if (bundle.seed.domain) lines.push(`- **Seed Domain:** ${bundle.seed.domain}`);
  if (bundle.dHashStatus.hasPhoto) {
    lines.push(
      `- **Profile Photo dHash (64-bit):** \`${bundle.dHashStatus.dHashHex || 'n/a'}\` (local cache: ${bundle.dHashStatus.localCacheHit ? `HIT, dist=${bundle.dHashStatus.localHammingDistance ?? 0}` : 'MISS'}; server cache: ${bundle.dHashStatus.serverCacheHit ? `HIT, dist=${bundle.dHashStatus.serverHammingDistance ?? 0}` : 'MISS'})`
    );
  }
  lines.push(
    '',
    '## Synthesis',
    selectedCandidate
      ? `**Selected Candidate:** ${selectedCandidate.label} (${selectedCandidate.confidence}% confidence)`
      : `**Likely Identity / Context:** ${bundle.likelyIdentity} (${bundle.confidenceLevel})`,
    '',
    bundle.synthesisReport
      ? [
          bundle.synthesisReport.headline,
          '',
          ...bundle.synthesisReport.findings.map((f) => `- **${f.strength}:** ${f.text}${f.citations.length ? ` (${f.citations.map((c) => c.url).join('; ')})` : ''}`),
          ...(bundle.synthesisReport.contradictions.length ? ['', '**Ambiguity:**', ...bundle.synthesisReport.contradictions.map((c) => `- ${c}`)] : []),
          ...(bundle.synthesisReport.unknowns.length ? ['', '**Unknowns:**', ...bundle.synthesisReport.unknowns.map((u) => `- ${u}`)] : []),
          '',
          `**Coverage:** ${bundle.synthesisReport.coverage.note}`,
        ].join('\n')
      : selectedCandidate?.summary || bundle.summary,
    ''
  );
  if (selectedCandidate && selectedCandidate.signals.length > 0) {
    lines.push('## Match Signals Breakdown');
    for (const sig of selectedCandidate.signals) {
      lines.push(`- **${sig.type}** (weight ${sig.weight.toFixed(2)}): ${sig.value}`);
    }
    lines.push('');
  }
  const appearanceLines = formatPhotoAppearanceLines(bundle.photoAppearance);
  if (appearanceLines.length > 0) {
    lines.push('## Photo Appearance (AI-estimated, may be wrong)');
    for (const line of appearanceLines) lines.push(`- ${line}`);
    lines.push('');
  }
  if (bundle.pivots) {
    const foundUsers = bundle.pivots.usernames.filter((u) => u.status === 'found');
    const corroboratedUsers = foundUsers.filter((u) => isCorroboratedProfile(u as UsernamePivotHit));
    const leadUsers = foundUsers.filter((u) => !isCorroboratedProfile(u as UsernamePivotHit));
    if (foundUsers.length > 0 || bundle.pivots.email || bundle.pivots.domain) {
      lines.push('## Corroborated Identifier Pivots');
      if (!corroboratedUsers.length) lines.push('_None corroborated._');
      for (const u of corroboratedUsers) {
        lines.push(
          `- **${u.platform}** (@${u.handle}): ${u.url}${u.createdAt ? ` · Created ${u.createdAt.slice(0, 10)}` : ''}${u.displayName ? ` · ${u.displayName}` : ''}`
        );
      }
      if (leadUsers.length) {
        lines.push('', '## Uncorroborated Handle Leads (existence only, not identity evidence)');
        for (const u of leadUsers) lines.push(`- **${u.platform}** (@${u.handle}): ${u.url}`);
      }
      if (bundle.pivots.email) {
        lines.push(
          `- **Email (${bundle.pivots.email.email}):** Gravatar ${bundle.pivots.email.gravatarFound ? 'found' : 'not found'} · Provider: ${bundle.pivots.email.providerHint || 'Unknown'}${bundle.pivots.email.disposableLikely ? ' · Disposable likely' : ''}`
        );
      }
      if (bundle.pivots.domain) {
        lines.push(
          `- **Domain (${bundle.pivots.domain.domain}):**${bundle.pivots.domain.rdapCreatedAt ? ` Registered ${bundle.pivots.domain.rdapCreatedAt.slice(0, 10)}` : ''}${bundle.pivots.domain.rdapRegistrar ? ` (${bundle.pivots.domain.rdapRegistrar})` : ''}${bundle.pivots.domain.resolvedIps.length > 0 ? ` · IPs: ${bundle.pivots.domain.resolvedIps.join(', ')}` : ''}`
        );
      }
      lines.push('');
    }
    if (bundle.pivots.organizations?.length) {
      lines.push('## Organizations');
      for (const o of bundle.pivots.organizations.filter((o) => !/^owner of\b/i.test(o.name) && !(/^owner of$/i.test(o.relationLabel) && /'s\s|roadster|vehicle/i.test(o.name)) && !/\bholdings?\s+(i{1,3}|iv|v|\d+)\b/i.test(o.name))) lines.push(`- **${o.relationLabel} ${o.name}**${o.startDate ? ` since ${o.startDate.slice(0,10)}` : ''} — ${o.sourceUrl}`);
      lines.push('');
    }
    if (bundle.pivots.identityGraph?.links.length) {
      lines.push('## Identity Links');
      for (const l of bundle.pivots.identityGraph.links) lines.push(`- ${l.verified ? '**Verified**' : 'Unverified lead'}: ${l.fromUrl} → ${l.toUrl} (${l.kind})`);
      lines.push('');
    }
    if (bundle.pivots.timelineEvents.length > 0) {
      lines.push('## Chronological Timeline');
      lines.push('| Date | Category | Event | Confidence | Source |');
      lines.push('| --- | --- | --- | --- | --- |');
      for (const ev of bundle.pivots.timelineEvents) {
        lines.push(`| ${ev.date} | ${ev.category} | ${ev.label} | ${ev.confidence}% | ${ev.sourceUrl} |`);
      }
      lines.push('');
    }
  }
  if (snapshotDiff) {
    const total =
      snapshotDiff.addedUsernames.length +
      snapshotDiff.removedUsernames.length +
      snapshotDiff.dnsChanges.length +
      snapshotDiff.confidenceShifts.length;
    lines.push(`## Footprint Changes Since Last Snapshot (${total})`);
    lines.push(`- **Window:** ${snapshotDiff.previousSavedAt} → ${snapshotDiff.currentSavedAt}`);
    if (total === 0) {
      lines.push('_No footprint differences detected._');
    } else {
      for (const u of snapshotDiff.addedUsernames) lines.push(`- **[ADDED]** ${u}`);
      for (const u of snapshotDiff.removedUsernames) lines.push(`- **[REMOVED]** ${u}`);
      for (const d of snapshotDiff.dnsChanges) lines.push(`- **[DNS/RDAP]** ${d}`);
      for (const c of snapshotDiff.confidenceShifts) {
        lines.push(`- **[CONFIDENCE]** ${c.label}: ${c.before}% → ${c.after}% (${c.delta > 0 ? `+${c.delta}` : c.delta}%)`);
      }
    }
    lines.push('');
  }
  if (bundle.queriesExecuted.length > 0) {
    lines.push('## Queries Executed');
    for (const q of bundle.queriesExecuted) {
      lines.push(`- \`${q}\``);
    }
    lines.push('');
  }
  if (selectedCandidate) {
    lines.push(`## Candidate Sources (${selectedCandidate.sources.length})`);
    if (selectedCandidate.sources.length === 0) {
      lines.push('_No sources linked to this candidate._');
    } else {
      for (let i = 0; i < selectedCandidate.sources.length; i++) {
        const s = selectedCandidate.sources[i];
        lines.push(
          `### ${i + 1}. ${s.title}`,
          `- **URL:** ${s.url}`,
          `- **Domain:** ${s.domain}`,
          s.snippet ? `- **Snippet:** ${s.snippet}` : '',
          ''
        );
      }
    }
  } else {
    lines.push(`## Matched URLs & Raw Hits (${bundle.hits.length})`);
    if (bundle.hits.length === 0) {
      lines.push('_No matches returned._');
    } else {
      for (let i = 0; i < bundle.hits.length; i++) {
        const h = bundle.hits[i];
        lines.push(
          `### ${i + 1}. ${h.title}`,
          `- **URL:** ${h.url}`,
          `- **Source:** ${h.platform} (${h.domain}) · **Engine:** ${h.engine}`,
          h.snippet ? `- **Snippet:** ${h.snippet}` : '',
          ''
        );
      }
    }
  }
  if (bundle.suggestedQueries.length > 0) {
    lines.push('## Suggested Follow-Up Queries');
    for (const q of bundle.suggestedQueries) {
      lines.push(`- ${q}`);
    }
  }
  return lines.join('\n');
}

/**
 * Re-exports computeVideoContentAutoTags alias for backwards compatibility in search modules.
 */
export const computeVideoContentAutoTags = computeSubjectContentTags;
