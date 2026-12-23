import type { CacheHitMetadata } from './cache';

export type SearchMode = 'standard' | 'deepsearch';

export type HybridSearchMode = 'auto' | 'fast' | 'deep';

export type DetectedContentCategory = 'live-action' | 'anime' | 'gaming' | 'news';

export type PipelineStageId =
  | 'local_cache'
  | 'tier1_fast'
  | 'thumbnail_verify'
  | 'tier2_deep';

export type PipelineStageStatus = 'pending' | 'active' | 'completed' | 'skipped';

export interface PipelineStageTelemetryItem {
  id: PipelineStageId;
  label: string;
  shortLabel?: string;
  status: PipelineStageStatus;
  detailText: string;
  detail?: string;
  elapsedMs?: number;
  durationMs?: number;
  apiCallsUsed?: number;
}

export interface StreamingPipelineTelemetry {
  mode: HybridSearchMode;
  isStreaming: boolean;
  activeStage: PipelineStageId;
  stages: PipelineStageTelemetryItem[];
  elapsedMs: number;
  apiCallsConsumed: number;
  earlyExitTriggered: boolean;
  earlyExitReason?: string;
  tier1ConfidenceScore: number;
  verifiedThumbnailsCount: number;
  clusteredFramesSent: number;
  blackBarsStrippedCount: number;
  mirroredFallbacksPrepared: number;
  activePivotClue?: string | null;
}

export interface ConditionedImagePayload {
  id: string;
  timestamp: number;
  formattedTime: string;
  dataUrl: string;
  dHash64: string;
  sharpnessScore: number;
  clusterIndex: number;
  clusterSize: number;
  blackBarsStripped: boolean;
  cropBounds?: { top: number; bottom: number; left: number; right: number };
  mirroredDataUrl?: string;
  mirroredDHash64?: string;
}

export type ConditionedFramePayload = ConditionedImagePayload;

export interface LocalFingerprintCacheEntry {
  id: string;
  videoFilename: string;
  likelyTitle?: string;
  cachedAt: string;
  frameDHashes: string[];
  primaryDHash: string;
  geminiReport: GeminiDetectiveReport;
  lensMatches: AggregatedLensMatch[];
  hybridMode: HybridSearchMode;
}

export interface LocalFingerprintMatchResult {
  hit: boolean;
  entry: LocalFingerprintCacheEntry | null;
  minHammingDistance: number;
  bestHammingDistance?: number;
  averageHammingDistance: number;
  similarityPercent: number;
  matchedFramesCount: number;
}

export interface ClueChipItem {
  id: string;
  text: string;
  label?: string;
  category: 'ocr' | 'quote' | 'handle' | 'entity';
  prefix: string;
  query: string;
}

export type MatchClassification =
  | 'Complete Match'
  | 'Partial Match'
  | 'Edited / Remixed Version';

export interface GroundedSourceLink {
  title: string;
  uri: string;
  domain: string;
  publishedDate?: string;
  verifiedVisualMatchPercent?: number;
  isEarliestKnownSource?: boolean;
}

export interface DeepSearchMatchVariant {
  title: string;
  matchType: MatchClassification;
  sourceOrPlatform: string;
  notes: string;
  url?: string;
}

export interface DeepSearchMetrics {
  totalFramesScanned: number;
  timelineCoverage?: string;
  sceneTransitionsDetected?: number;
  priorityQueueTier?: string;
  authenticityScore: number;
  processingTimeMs?: number;
  completeMatchesFound: number;
  partialMatchesFound: number;
  editedVersionsFound: number;
}

export type WebMentionCategory =
  | 'Official Release'
  | 'News & Press'
  | 'Social & Community'
  | 'Database & Wiki';

export interface WebMentionItem {
  title: string;
  sourceName: string;
  category: WebMentionCategory;
  publishedOrSeenDate: string;
  snippet: string;
  url: string;
}

export interface CrossPlatformFootprintItem {
  platform: string;
  status: string;
  matchCountEstimate: string;
  searchUrl: string;
}

export interface WebIntelligenceProfile {
  firstSeenOrReleaseDate: string;
  mediaFormatAndGenre: string;
  officialDistributorOrNetwork: string;
  castAndKeyCredits: string[];
  publicReceptionOrViralContext: string;
  webMentions: WebMentionItem[];
  crossPlatformFootprint: CrossPlatformFootprintItem[];
}

export type SubjectContentCategoryBucket =
  | 'Action'
  | 'Documentary'
  | 'Social Media'
  | 'Sci-Fi & Fantasy'
  | 'Gaming & Esports'
  | 'Animation & Anime'
  | 'News & Broadcast'
  | 'Drama & Cinema'
  | 'Music & Performance'
  | 'Tutorial & Tech'
  | 'Identity & Profile';

export interface SubjectContentAutoTagProfile {
  primaryCategory: SubjectContentCategoryBucket;
  secondaryTags: string[];
  allBucketsMatched: SubjectContentCategoryBucket[];
  confidence: 'High' | 'Medium' | 'Inferred';
  rationale: string;
}

export interface GeminiDetectiveReport {
  likelyTitle: string;
  likelyCreatorOrSource: string;
  confidenceLevel: 'High' | 'Medium' | 'Exploratory';
  confidenceScore?: number;
  detectedContentCategory?: DetectedContentCategory;
  extractedHandles?: string[];
  executiveSummary: string;
  visibleTextAndLogos: string[];
  spokenQuotesOrLyrics: string[];
  visualClues: {
    peopleOrCharacters: string[];
    locationsOrSettings: string[];
    mediaOrGameElements: string[];
  };
  searchQueriesSuggested: string[];
  groundedLinks: GroundedSourceLink[];
  analyzedWithVideoAudio?: boolean;
  searchMode?: SearchMode;
  hybridMode?: HybridSearchMode;
  hybridSearchMode?: HybridSearchMode;
  tierExecuted?: 'tier0_cache' | 'tier1_fast' | 'tier2_deep';
  earlyExitTriggered?: boolean;
  earlyExitReason?: string;
  apiCallsConsumed?: number;
  elapsedMs?: number;
  pivotClueQuery?: string;
  authenticityAssessment?: string;
  matchVariants?: DeepSearchMatchVariant[];
  deepSearchMetrics?: DeepSearchMetrics;
  webIntelligence?: WebIntelligenceProfile;
  contentAutoTags?: SubjectContentAutoTagProfile;
  fallbackUsed?: boolean;
  fallbackReason?: string;
  cacheMeta?: CacheHitMetadata;
}

export type PlatformCategory = 'All' | 'YouTube' | 'Reddit' | 'TikTok / Social' | 'News & Web';

export interface RawVisualMatch {
  title: string;
  link: string;
  source?: string;
  thumbnail?: string;
  position?: number;
  publishedDate?: string;
  verifiedVisualMatchPercent?: number;
  dHashHammingDistance?: number;
  thumbnailHammingDistance?: number;
  cacheMeta?: CacheHitMetadata;
}

export interface ImageMatchPayload {
  frameId: string;
  timestamp: number;
  formattedTime: string;
  matches: RawVisualMatch[];
}

export type FrameMatchPayload = ImageMatchPayload;

export interface AggregatedLensMatch {
  url: string;
  normalizedUrl: string;
  title: string;
  domain: string;
  platform: Exclude<PlatformCategory, 'All'>;
  thumbnail: string;
  hits: number;
  totalFrames: number;
  matchedTimestamps: string[];
  matchedFrameIds: string[];
  bestPosition: number;
  matchClassification?: MatchClassification;
  similarityScore?: number;
  verifiedVisualMatchPercent?: number;
  dHashHammingDistance?: number;
  thumbnailHammingDistance?: number;
  publishedDate?: string;
  publishedTimestampMs?: number;
  isEarliestKnownSource?: boolean;
  isMostFramesMatched?: boolean;
  discoveryTier?: 'tier0_cache' | 'tier1_fast' | 'tier2_deep' | 'trace_moe' | 'yandex';
  cacheMeta?: CacheHitMetadata;
  snippet?: string;
  sourceEngine?: string;
}

export type DescriptionSubjectCategory =
  | 'any'
  | 'person_character'
  | 'movie_tv_scene'
  | 'object_product'
  | 'anime_gaming'
  | 'viral_clip_meme';

export interface DescriptionCandidateEntity {
  id: string;
  name: string;
  entityType: string;
  creatorOrOrigin: string;
  releaseYearOrEra: string;
  confidencePercent: number;
  whyItMatches: string;
  matchingTraits: string[];
  primaryUrl: string;
  verificationQueries: string[];
  thumbnailUrl?: string;
  imageGallery?: string[];
  imageCaption?: string;
}

export interface PersonSeedInput {
  fullName: string;
  alias: string;
  email: string;
  domain: string;
  profilePhotoDataUrl?: string | null;
  profilePhotoFilename?: string;
  profilePhotoWidth?: number;
  profilePhotoHeight?: number;
  profilePhotoSizeBytes?: number;
  profilePhotoDHash?: string;
}

export interface PersonTraceSearchHit {
  id: string;
  title: string;
  url: string;
  domain: string;
  platform: string;
  engine: string;
  snippet: string;
  publishedDate?: string;
  thumbnail?: string;
  similarityScore?: number;
  isGrounded?: boolean;
}

export type EntityMatchSignalType =
  | 'exact_email'
  | 'username_match'
  | 'location'
  | 'employer'
  | 'dhash_avatar'
  | 'domain_match'
  | 'verified_link'
  | 'identity_link'
  | 'appearance_match'
  | 'name_only';

export interface EntityMatchSignal {
  type: EntityMatchSignalType;
  value: string;
  weight: number;
}

export interface DisambiguatedSource {
  title: string;
  url: string;
  snippet: string;
  domain: string;
}

export interface CandidateProfile {
  id: string;
  label: string;
  confidence: number;
  summary: string;
  locations: string[];
  roles: string[];
  usernames: string[];
  avatarUrls: string[];
  avatarUrl?: string;
  subjectDescription?: string;
  signals: EntityMatchSignal[];
  sources: DisambiguatedSource[];
}

export interface DisambiguationResult {
  querySeed: string;
  candidates: CandidateProfile[];
  unassignedSources: DisambiguatedSource[];
  disambiguationMode?: 'gemini' | 'deterministic_fallback' | 'empty';
  disambiguationModel?: string;
  disambiguationError?: string;
}

export type PivotStatus = 'found' | 'not_found' | 'error' | 'timeout' | 'unknown';

export interface UsernamePivotHit {
  platform: string;
  handle: string;
  url: string;
  status: PivotStatus;
  displayName?: string;
  bio?: string;
  avatarUrl?: string;
  createdAt?: string;
  publicMetrics?: Record<string, number | string>;
  checkedAt: string;
  /** Site category from the bundled dataset (developer/social/creator/...). */
  category?: string;
  /** True when the handle was derived from the seed name, not supplied. */
  derivedFromName?: boolean;
  /**
   * For derived handles: profile data (display name / bio) actually matches
   * the seed name. Uncorroborated derived hits are shown as possibilities,
   * never fed into disambiguation as identity evidence.
   */
  corroborated?: boolean;
  outboundLinks?: string[];
  avatarDHash?: string;
  /** Depth in identity expansion (1 = direct sweep, 2 = followed link). */
  expansionDepth?: 1 | 2;
  discoveredFrom?: string;
}

export interface EmailPivotResult {
  email: string;
  domain: string;
  gravatarFound: boolean;
  gravatarUrl?: string;
  mxRecords: string[];
  disposableLikely: boolean;
  providerHint?: string;
  pgpKeyFound?: boolean;
  pgpFingerprint?: string;
  pgpKeyserverUrl?: string;
}

export interface WaybackSummary {
  earliestArchiveDate?: string;
  latestArchiveDate?: string;
  snapshotUrl?: string;
  checkedAt: string;
}

export interface DomainPivotResult {
  domain: string;
  resolvedIps: string[];
  mxRecords: string[];
  nsRecords: string[];
  txtRecords: string[];
  rdapCreatedAt?: string;
  rdapRegistrar?: string;
  rdapExpiresAt?: string;
  wayback?: WaybackSummary;
  checkedAt: string;
  /** Subdomains seen in certificate-transparency logs (crt.sh). */
  subdomains?: string[];
  certificateCount?: number;
  earliestCertificateDate?: string;
}

export type TimelineEventCategory =
  | 'life_event'
  | 'career'
  | 'account_created'
  | 'domain_registered'
  | 'web_mention'
  | 'code_activity'
  | 'other';

export interface TimelineEvent {
  id: string;
  date: string;
  precision: 'day' | 'month' | 'year';
  category: TimelineEventCategory;
  label: string;
  sourceUrl: string;
  candidateId?: string;
  confidence: number;
  /** 0-100; drives major-event labeling and cap survival. */
  importance?: number;
  /** Provenance label, e.g. "Wikidata", "Wayback CDX", "SearXNG". */
  source?: string;
  /** End of a dated range (role/employer/education), when known. */
  endDate?: string;
}

/**
 * An organization the subject is affiliated with (employer, founded/owned
 * company, board/member affiliation, school). Sourced only from a
 * corroborated candidate or a confidently matched Wikidata entity.
 */
export interface OrganizationEntity {
  id: string;
  name: string;
  /** Relationship kind: founded | owner | employer | position | member | educated_at | affiliated */
  relation: string;
  /** Human edge label, e.g. "CEO of", "Founded", "Employed by". */
  relationLabel: string;
  startDate?: string;
  endDate?: string;
  sourceUrl: string;
  source: string;
  confidence: number;
  wikidataId?: string;
  aliases?: string[];
}

/**
 * Photo appearance analysis — visible-trait descriptors estimated from the
 * seed photo by a vision model. Every value is an estimate with a capped
 * confidence, never a fact. Deliberately excluded: ethnicity/heritage/race
 * inference and gender-identity claims. Height/weight are only ever broad
 * ranges when the full body and reference objects are visible, otherwise
 * explicitly not estimable.
 */
export type PhotoAppearanceTraitKey =
  | 'eye_color'
  | 'hair'
  | 'facial_hair'
  | 'glasses'
  | 'distinguishing_features'
  | 'age_range'
  | 'build'
  | 'skin_tone'
  | 'presentation';

export interface PhotoAppearanceTrait {
  key: PhotoAppearanceTraitKey;
  label: string;
  value: string;
  /** 0-100, capped per trait; an estimate, not a measurement. */
  confidence: number;
  visibility: 'clearly_visible' | 'partially_visible' | 'not_visible';
}

export interface PhotoSizeEstimate {
  status: 'range' | 'not_estimable';
  min?: number;
  max?: number;
  unit?: 'cm' | 'kg';
  /** Low by construction (height ≤40, weight ≤30). */
  confidence: number;
  basis: string;
}

export interface AppearanceCrossCheck {
  trait: string;
  photoValue: string;
  referenceValue: string;
  source: string;
  sourceUrl?: string;
  verdict: 'agrees' | 'conflicts' | 'inconclusive';
  note: string;
  /** Weak signed signal only; appearance never decides identity alone. */
  signalWeight: number;
}

export interface PhotoAppearanceAnalysis {
  status: 'ok' | 'no_key' | 'no_person_visible' | 'error';
  model?: string;
  analyzedAt: string;
  traits: PhotoAppearanceTrait[];
  heightEstimate: PhotoSizeEstimate;
  weightEstimate: PhotoSizeEstimate;
  crossChecks: AppearanceCrossCheck[];
  disclaimer: string;
  error?: string;
}

/** Structured physical facts from a confidently matched Wikidata entity. */
export interface WikidataPhysicalFacts {
  entityId: string;
  entityLabel: string;
  sourceUrl: string;
  heightCm?: number;
  birthDate?: string;
  eyeColor?: string;
  hairColor?: string;
}

export interface PivotBundle {
  usernames: UsernamePivotHit[];
  email?: EmailPivotResult;
  domain?: DomainPivotResult;
  timelineEvents: TimelineEvent[];
  identityGraph?: IdentityGraph;
  organizations?: OrganizationEntity[];
}

export type IdentityLinkKind =
  | 'rel_me'
  | 'keybase_proof'
  | 'bio_link'
  | 'website_link'
  | 'avatar_match'
  | 'profile_link';

export interface IdentityNode {
  id: string;
  url: string;
  platform: string;
  handle?: string;
  label: string;
  depth: 0 | 1 | 2;
  corroborated: boolean;
  /** URL of the profile that linked here; absent for seed/depth-1 nodes. */
  discoveredFrom?: string;
  avatarUrl?: string;
  avatarDHash?: string;
}

export interface IdentityLink {
  id: string;
  fromUrl: string;
  toUrl: string;
  kind: IdentityLinkKind;
  /** Bidirectional rel=me, Keybase proof, or reciprocal bio links. */
  verified: boolean;
  detail: string;
  avatarHammingDistance?: number;
}

export interface IdentityGraph {
  nodes: IdentityNode[];
  links: IdentityLink[];
  expandedFromCount: number;
  truncated: boolean;
  budget: { maxDepth: number; maxNodes: number; maxLinks: number; maxElapsedMs: number };
  checkedAt: string;
}

export interface WatchlistEntry {
  id: string;
  label: string;
  seed: PersonSeedInput;
  mode: HybridSearchMode;
  enabled: boolean;
  intervalHours: number;
  createdAt: string;
  lastRunAt?: string;
  nextRunAt?: string;
  lastError?: string;
}

export interface WatchlistChange {
  id: string;
  watchId: string;
  label: string;
  detectedAt: string;
  kind: 'new_profile' | 'removed_profile' | 'bio_change' | 'new_mention' | 'confidence_change' | 'identity_link';
  detail: string;
  url?: string;
}

export interface SynthesisFinding {
  text: string;
  citations: Array<{ title: string; url: string }>;
  strength: 'strong' | 'moderate' | 'weak';
}

export interface CoverageHealth {
  sitesChecked: number;
  profilesFound: number;
  corroboratedProfiles: number;
  timedOut: number;
  unknown: number;
  completionPercent: number;
  degraded: boolean;
  note: string;
}

export interface SynthesisReport {
  headline: string;
  findings: SynthesisFinding[];
  organizations: string[];
  timelineHighlights: string[];
  contradictions: string[];
  unknowns: string[];
  coverage: CoverageHealth;
  generatedBy: 'deterministic' | 'gemini+deterministic';
}

export interface PersonTraceResultBundle {
  id: string;
  createdAt: string;
  mode: HybridSearchMode;
  seed: PersonSeedInput;
  queriesExecuted: string[];
  summary: string;
  synthesisReport?: SynthesisReport;
  likelyIdentity: string;
  subjectDescription?: string;
  avatarUrl?: string;
  confidenceLevel: 'High' | 'Medium' | 'Exploratory';
  suggestedQueries: string[];
  hits: PersonTraceSearchHit[];
  visualMatches: AggregatedLensMatch[];
  groundedLinks: GroundedSourceLink[];
  disambiguation?: DisambiguationResult;
  pivots?: PivotBundle;
  photoAppearance?: PhotoAppearanceAnalysis;
  dHashStatus: {
    hasPhoto: boolean;
    dHashHex: string | null;
    localCacheHit: boolean;
    localHammingDistance: number | null;
    serverCacheHit: boolean;
    serverHammingDistance: number | null;
    serverCacheEntriesTotal: number | null;
  };
  enginesUsed: string[];
  elapsedMs: number;
}

export interface PersonTraceHistoryRecord {
  id: string;
  label: string;
  searchedAt: string;
  mode: HybridSearchMode;
  hitCount: number;
  hasPhoto: boolean;
  dHashHex: string | null;
  result: PersonTraceResultBundle;
}

export type GraphNodeType =
  | 'seed'
  | 'candidate'
  | 'organization'
  | 'username'
  | 'email'
  | 'domain'
  | 'source_domain';

export interface EntityGraphNode {
  id: string;
  label: string;
  type: GraphNodeType;
  confidence?: number;
  url?: string;
  meta?: string;
  avatarUrl?: string;
  /** 0-100 visual importance; drives node size and label priority. */
  importance?: number;
  /** Identity verified by a bidirectional/proof link. */
  verified?: boolean;
  /** Identity-expansion depth (1 = direct, 2 = followed link). */
  depth?: number;
  /** Human-readable provenance, e.g. "Linked from github.com/…". */
  provenance?: string;
}

export interface EntityGraphEdge {
  source: string;
  target: string;
  relation: string;
  weight: number;
  /** Verified identity link (solid) vs unverified lead (dashed). */
  verified?: boolean;
  detail?: string;
}

export interface CaseSnapshot {
  id: string;
  seedKey: string;
  label: string;
  savedAt: string;
  candidates: CandidateProfile[];
  pivots?: PivotBundle;
}

export interface SnapshotDiff {
  previousSavedAt: string;
  currentSavedAt: string;
  addedUsernames: string[];
  removedUsernames: string[];
  dnsChanges: string[];
  confidenceShifts: Array<{
    label: string;
    before: number;
    after: number;
    delta: number;
  }>;
}

export type TraceProgressStageId =
  | 'search'
  | 'pivots'
  | 'identity'
  | 'disambiguate'
  | 'avatar'
  | 'synthesis';

export interface TraceProgressEvent {
  stage: TraceProgressStageId;
  status: 'active' | 'done' | 'skipped';
  detail?: string;
  elapsedMs?: number;
}

export interface StudioKeyboardShortcutItem {
  keys: string;
  action: string;
  section: string;
}
