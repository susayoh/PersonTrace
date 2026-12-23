import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  AtSign,
  BarChart3,
  Briefcase,
  Calendar,
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Database,
  ExternalLink,
  Eye,
  EyeOff,
  FileDown,
  GitCompare,
  Globe,
  History,
  ImagePlus,
  Loader2,
  Mail,
  MapPin,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  Pin,
  Search,
  Settings,
  Sparkles,
  Square,
  StickyNote,
  Tag,
  Trash2,
  User,
  Users,
  X,
} from 'lucide-react';
import { SettingsDrawer } from './components/SettingsDrawer';
import { CompareSubjectsModal } from './components/CompareSubjectsModal';
import { KeyboardShortcutsModal } from './components/KeyboardShortcutsModal';
import { StudioFooter } from './components/workspace/StudioFooter';
import { SourceDistributionChart } from './components/SourceDistributionChart';
import { ChronologyTimelineChart } from './components/ChronologyTimelineChart';
import { EntityGraphChart } from './components/EntityGraphChart';
import { IdentifierPivotPanel } from './components/IdentifierPivotPanel';
import { SnapshotDiffPanel } from './components/SnapshotDiffPanel';
import { IdentityLinksPanel } from './components/IdentityLinksPanel';
import { PhotoAppearancePanel } from './components/PhotoAppearancePanel';
import { WatchlistPanel } from './components/WatchlistPanel';
import { SubjectAvatar } from './components/SubjectAvatar';
import {
  TraceProgressStepper,
  createInitialTraceStages,
  type TraceStageMap,
} from './components/TraceProgressStepper';
import type {
  CandidateProfile,
  CaseSnapshot,
  DisambiguatedSource,
  DomainPivotResult,
  EntityGraphNode,
  EntityMatchSignalType,
  HybridSearchMode,
  PersonSeedInput,
  PersonTraceHistoryRecord,
  PersonTraceResultBundle,
  PersonTraceSearchHit,
  SnapshotDiff,
  TraceProgressEvent,
  UsernamePivotHit,
} from './types/persontrace';
import {
  getCaseNotes,
  loadAllCaseNotes,
  normalizeCaseTag,
  normalizeSourceUrlKey,
  saveCaseNotes,
  toggleUrlInList,
  type CaseNotesRecord,
} from './utils/caseNotesStore';
import {
  filterAndSortEvidence,
  getNormalizedSourceCategory,
  type EvidenceDateRange,
  type EvidenceFocusFilter,
} from './utils/evidenceFilters';
import {
  mergeDomainPivotIntoBundle,
  mergeUsernamePivotIntoBundle,
} from './utils/pivotMerge';
import { buildEntityGraph } from './utils/entityGraphBuilder';
import { extractDiscoveredIdentifiers } from './utils/entityExtractors';
import {
  buildSeedDisplayLabel,
  buildSeedKey,
  computeSnapshotDiff,
  createCaseSnapshot,
  loadAllSnapshots,
  saveSnapshot,
} from './utils/snapshotStore';
import { computeImageDataUrlDHash64 } from './utils/searchPrep';
import {
  lookupLocalFingerprintIndex,
  saveTraceToLocalFingerprintIndex,
} from './utils/localSearchCache';
import {
  exportPersonTracePdf,
  exportPersonTraceZip,
} from './utils/pdfExporter';
import { formatCompactBytes } from './utils/searchHelpers';
import { APP_VERSION_META } from './utils/appVersionMeta';
import { confidenceBand } from './utils/confidenceCalibration';
import { mergePartialBundle, parseSseChunk } from './utils/streamingTrace';

const HISTORY_STORAGE_KEY = 'persontrace_history_v1';
const SEARXNG_STORAGE_KEY = 'persontrace_searxng_url_v1';

const SIGNAL_STYLES: Record<EntityMatchSignalType, { label: string; className: string }> = {
  exact_email: {
    label: 'exact_email',
    className: 'bg-emerald-950/60 border-emerald-500/40 text-emerald-300',
  },
  dhash_avatar: {
    label: 'dhash_avatar',
    className: 'bg-amber-950/60 border-amber-500/40 text-amber-300',
  },
  username_match: {
    label: 'username_match',
    className: 'bg-sky-950/60 border-sky-500/40 text-sky-300',
  },
  domain_match: {
    label: 'domain_match',
    className: 'bg-indigo-950/60 border-indigo-500/40 text-indigo-300',
  },
  employer: {
    label: 'employer',
    className: 'bg-violet-950/60 border-violet-500/40 text-violet-300',
  },
  location: {
    label: 'location',
    className: 'bg-teal-950/60 border-teal-500/40 text-teal-300',
  },
  verified_link: {
    label: 'verified_link',
    className: 'bg-emerald-950/60 border-emerald-500/40 text-emerald-300',
  },
  identity_link: {
    label: 'identity_link',
    className: 'bg-cyan-950/60 border-cyan-500/40 text-cyan-300',
  },
  appearance_match: {
    label: 'appearance_match',
    className: 'bg-amber-950/60 border-amber-500/40 text-amber-300',
  },
  name_only: {
    label: 'name_only',
    className: 'bg-[#141311] border-[#3E3B36] text-[#A6A29A]',
  },
};

function getConfidenceBadgeClass(confidence: number): string {
  // Confidence is a model/heuristic estimate, not a verified probability —
  // never paint it green ("confirmed"). Amber = stronger signals, grey = weak.
  if (confidence >= 60) {
    return 'bg-amber-950/60 border-amber-500/40 text-amber-300';
  }
  if (confidence >= 35) {
    return 'bg-[#1A1917] border-[#4A463F] text-[#D8D3C8]';
  }
  return 'bg-[#141311] border-[#3E3B36] text-[#A6A29A]';
}

function loadHistory(): PersonTraceHistoryRecord[] {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveHistory(items: PersonTraceHistoryRecord[]): void {
  try {
    const compact = items.slice(0, 25).map((item) => ({
      ...item,
      result: {
        ...item.result,
        seed: {
          ...item.result.seed,
          profilePhotoDataUrl: null,
        },
      },
    }));
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(compact));
  } catch {
    // ignore storage quota errors
  }
}

export default function App() {
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  const [fullName, setFullName] = useState('');
  const [alias, setAlias] = useState('');
  const [email, setEmail] = useState('');
  const [domain, setDomain] = useState('');
  const [mode, setMode] = useState<HybridSearchMode>('auto');

  const [photoDataUrl, setPhotoDataUrl] = useState<string | null>(null);
  const [photoMeta, setPhotoMeta] = useState<{
    filename: string;
    width: number;
    height: number;
    sizeBytes: number;
    dHash64: string;
    localCacheHit: boolean;
    localHammingDistance: number | null;
  } | null>(null);

  const [isSearching, setIsSearching] = useState(false);
  const [hasPartialResults, setHasPartialResults] = useState(false);
  const [traceStages, setTraceStages] = useState<TraceStageMap>(() => createInitialTraceStages());
  const [traceElapsedSec, setTraceElapsedSec] = useState(0);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [result, setResult] = useState<PersonTraceResultBundle | null>(null);
  const [selectedCandidateId, setSelectedCandidateId] = useState<string | null>(null);
  const [expandedCandidateIds, setExpandedCandidateIds] = useState<Set<string>>(new Set());
  const [unassignedExpanded, setUnassignedExpanded] = useState(false);
  const [showHiddenSources, setShowHiddenSources] = useState(false);
  const [caseNotes, setCaseNotes] = useState<CaseNotesRecord>(() => getCaseNotes(''));
  const [allCaseNotesVersion, setAllCaseNotesVersion] = useState(0);
  const [tagDraft, setTagDraft] = useState('');
  const [historyTagFilter, setHistoryTagFilter] = useState('');
  const [notesSavedNotice, setNotesSavedNotice] = useState(false);
  const [compareModalOpen, setCompareModalOpen] = useState(false);
  const [evidenceQuery, setEvidenceQuery] = useState('');
  const [evidenceCategory, setEvidenceCategory] = useState<string>('All');
  const [evidenceDateRange, setEvidenceDateRange] = useState<EvidenceDateRange>('all');
  const [evidenceFocus, setEvidenceFocus] = useState<EvidenceFocusFilter | null>(null);
  const [analyticsTab, setAnalyticsTab] = useState<'timeline' | 'graph' | 'distribution'>('timeline');
  const [snapshots, setSnapshots] = useState<CaseSnapshot[]>(() => loadAllSnapshots());
  const [compareSnapshotId, setCompareSnapshotId] = useState<string>('');
  const [pivotingKey, setPivotingKey] = useState<string | null>(null);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [history, setHistory] = useState<PersonTraceHistoryRecord[]>(() => loadHistory());
  const [historyFilter, setHistoryFilter] = useState('');
  const [searxngUrl, setSearxngUrl] = useState(() => {
    try {
      return localStorage.getItem(SEARXNG_STORAGE_KEY) || '';
    } catch {
      return '';
    }
  });

  const fullNameInputRef = useRef<HTMLInputElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const traceAbortRef = useRef<AbortController | null>(null);
  const evidenceSectionRef = useRef<HTMLDivElement | null>(null);

  const updateSearxngUrl = useCallback((url: string) => {
    setSearxngUrl(url);
    try {
      if (url) localStorage.setItem(SEARXNG_STORAGE_KEY, url);
      else localStorage.removeItem(SEARXNG_STORAGE_KEY);
    } catch {
      // ignore
    }
  }, []);

  const allCaseNotesMap = useMemo(() => {
    void allCaseNotesVersion;
    return loadAllCaseNotes();
  }, [allCaseNotesVersion]);

  const availableHistoryTags = useMemo(() => {
    const tagSet = new Set<string>();
    for (const item of history) {
      const key = buildSeedKey(item.result.seed);
      for (const t of allCaseNotesMap[key]?.tags || []) tagSet.add(t);
    }
    return Array.from(tagSet).sort();
  }, [allCaseNotesMap, history]);

  const filteredHistory = useMemo(() => {
    const q = historyFilter.trim().toLowerCase();
    return history.filter((item) => {
      const key = buildSeedKey(item.result.seed);
      const tags = allCaseNotesMap[key]?.tags || [];
      if (historyTagFilter && !tags.includes(historyTagFilter)) return false;
      if (!q) return true;
      return (
        item.label.toLowerCase().includes(q) ||
        tags.some((t) => t.includes(q))
      );
    });
  }, [allCaseNotesMap, history, historyFilter, historyTagFilter]);

  const sortedCandidates = useMemo(() => {
    const list = result?.disambiguation?.candidates || [];
    return [...list].sort((a, b) => b.confidence - a.confidence);
  }, [result]);

  const unassignedSources = useMemo(() => {
    return result?.disambiguation?.unassignedSources || [];
  }, [result]);

  const selectedCandidate = useMemo<CandidateProfile | undefined>(() => {
    if (!selectedCandidateId) return undefined;
    return sortedCandidates.find((c) => c.id === selectedCandidateId);
  }, [selectedCandidateId, sortedCandidates]);

  const currentSeedKey = useMemo(() => {
    if (!result) return '';
    return buildSeedKey(result.seed);
  }, [result]);

  useEffect(() => {
    if (!currentSeedKey) return;
    setCaseNotes(getCaseNotes(currentSeedKey));
    setShowHiddenSources(false);
    setNotesSavedNotice(false);
  }, [currentSeedKey]);

  const hiddenUrlSet = useMemo(
    () => new Set(caseNotes.hiddenUrls.map(normalizeSourceUrlKey).filter(Boolean)),
    [caseNotes.hiddenUrls]
  );

  const pinnedUrlSet = useMemo(
    () => new Set(caseNotes.pinnedUrls.map(normalizeSourceUrlKey).filter(Boolean)),
    [caseNotes.pinnedUrls]
  );

  const updateInvestigatorNotesText = useCallback(
    (text: string) => {
      if (!currentSeedKey) return;
      const saved = saveCaseNotes({
        ...caseNotes,
        seedKey: currentSeedKey,
        notes: text,
      });
      setCaseNotes(saved);
      setAllCaseNotesVersion((v) => v + 1);
      setNotesSavedNotice(true);
      window.setTimeout(() => setNotesSavedNotice(false), 1200);
    },
    [caseNotes, currentSeedKey]
  );

  const handleAddCaseTag = useCallback(
    (rawTag: string) => {
      if (!currentSeedKey) return;
      const clean = normalizeCaseTag(rawTag);
      if (!clean) return;
      const saved = saveCaseNotes({
        ...caseNotes,
        seedKey: currentSeedKey,
        tags: [...(caseNotes.tags || []), clean],
      });
      setCaseNotes(saved);
      setAllCaseNotesVersion((v) => v + 1);
      setTagDraft('');
    },
    [caseNotes, currentSeedKey]
  );

  const handleRemoveCaseTag = useCallback(
    (tag: string) => {
      if (!currentSeedKey) return;
      const saved = saveCaseNotes({
        ...caseNotes,
        seedKey: currentSeedKey,
        tags: (caseNotes.tags || []).filter((t) => t !== tag),
      });
      setCaseNotes(saved);
      setAllCaseNotesVersion((v) => v + 1);
      if (historyTagFilter === tag) setHistoryTagFilter('');
    },
    [caseNotes, currentSeedKey, historyTagFilter]
  );

  const handleToggleHideSource = useCallback(
    (url: string) => {
      if (!currentSeedKey) return;
      const saved = saveCaseNotes({
        ...caseNotes,
        seedKey: currentSeedKey,
        hiddenUrls: toggleUrlInList(caseNotes.hiddenUrls, url),
      });
      setCaseNotes(saved);
      setAllCaseNotesVersion((v) => v + 1);
    },
    [caseNotes, currentSeedKey]
  );

  const handleTogglePinSource = useCallback(
    (url: string) => {
      if (!currentSeedKey) return;
      const saved = saveCaseNotes({
        ...caseNotes,
        seedKey: currentSeedKey,
        pinnedUrls: toggleUrlInList(caseNotes.pinnedUrls, url),
      });
      setCaseNotes(saved);
      setAllCaseNotesVersion((v) => v + 1);
    },
    [caseNotes, currentSeedKey]
  );

  const hitMetaByUrl = useMemo(() => {
    const map = new Map<string, PersonTraceSearchHit>();
    for (const h of result?.hits || []) {
      map.set(normalizeSourceUrlKey(h.url), h);
    }
    return map;
  }, [result?.hits]);

  const handleFocusEvidence = useCallback((focus: EvidenceFocusFilter) => {
    setEvidenceFocus((prev) =>
      prev && prev.kind === focus.kind && prev.value === focus.value ? null : focus
    );
    window.setTimeout(() => {
      evidenceSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 60);
  }, []);

  useEffect(() => {
    if (!isSearching) return;
    const started = Date.now();
    setTraceElapsedSec(0);
    const id = window.setInterval(() => {
      setTraceElapsedSec((Date.now() - started) / 1000);
    }, 100);
    return () => window.clearInterval(id);
  }, [isSearching]);

  const matchingPriorSnapshots = useMemo(() => {
    if (!currentSeedKey) return [];
    return snapshots
      .filter((s) => s.seedKey === currentSeedKey)
      .sort((a, b) => b.savedAt.localeCompare(a.savedAt));
  }, [currentSeedKey, snapshots]);

  const activeSnapshotDiff = useMemo<SnapshotDiff | undefined>(() => {
    if (!result || !compareSnapshotId) return undefined;
    const prev = matchingPriorSnapshots.find((s) => s.id === compareSnapshotId);
    if (!prev) return undefined;
    const currentVirtual = createCaseSnapshot({
      seed: result.seed,
      candidates: sortedCandidates,
      pivots: result.pivots,
      savedAt: result.createdAt,
    });
    return computeSnapshotDiff(prev, currentVirtual);
  }, [compareSnapshotId, matchingPriorSnapshots, result, sortedCandidates]);

  const allGraphSources = useMemo<DisambiguatedSource[]>(() => {
    if (!result) return [];
    const seen = new Set<string>();
    const list: DisambiguatedSource[] = [];
    const push = (src: DisambiguatedSource) => {
      const key = (src.url || '').trim().toLowerCase();
      if (!key || seen.has(key)) return;
      seen.add(key);
      list.push(src);
    };
    for (const h of result.hits || []) {
      push({
        title: h.title,
        url: h.url,
        snippet: h.snippet || '',
        domain: h.domain,
      });
    }
    for (const u of unassignedSources) push(u);
    return list;
  }, [result, unassignedSources]);

  const availableEvidenceCategories = useMemo(() => {
    const set = new Set<string>();
    for (const s of allGraphSources) set.add(getNormalizedSourceCategory(s));
    return ['All', ...Array.from(set).sort()];
  }, [allGraphSources]);

  const discoveredIdentifiers = useMemo(() => {
    if (!result || allGraphSources.length === 0) {
      return { handles: [], domains: [], orgs: [], roles: [] };
    }
    return extractDiscoveredIdentifiers(allGraphSources, result.seed.fullName);
  }, [allGraphSources, result]);

  const entityGraphData = useMemo(() => {
    if (!result) return { nodes: [], edges: [] };
    const seedLabel = buildSeedDisplayLabel(result.seed);
    return buildEntityGraph(seedLabel, sortedCandidates, result.pivots, allGraphSources);
  }, [allGraphSources, result, sortedCandidates]);

  const handleSaveSnapshot = useCallback(() => {
    if (!result) return;
    const snap = createCaseSnapshot({
      seed: result.seed,
      candidates: sortedCandidates,
      pivots: result.pivots,
    });
    const updated = saveSnapshot(snap);
    setSnapshots(updated);
    setCompareSnapshotId('');
    setExportNotice(`Saved snapshot for "${snap.label}" (${new Date(snap.savedAt).toLocaleTimeString()})`);
  }, [result, sortedCandidates]);

  const toggleCandidateExpanded = useCallback((id: string) => {
    setExpandedCandidateIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handlePivotHandle = useCallback(async (rawHandle: string) => {
    const cleanHandle = rawHandle.trim().replace(/^@+/, '');
    if (!cleanHandle) return;
    setSearchError(null);
    setPivotingKey(`handle:${cleanHandle}`);
    try {
      const resp = await fetch('/api/pivot/username', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ handle: cleanHandle }),
      });
      const data = (await resp.json()) as {
        handle?: string;
        hits?: UsernamePivotHit[];
        error?: string;
      };
      if (!resp.ok || data.error || !Array.isArray(data.hits)) {
        throw new Error(data.error || `Username pivot failed for @${cleanHandle}`);
      }
      const incomingHits = data.hits;
      let addedCount = 0;
      setResult((prev) => {
        if (!prev) return prev;
        const merged = mergeUsernamePivotIntoBundle(prev, incomingHits);
        addedCount = merged.addedFound;
        return merged.bundle;
      });
      setExportNotice(
        addedCount > 0
          ? `Merged ${addedCount} confirmed @${cleanHandle} account${addedCount === 1 ? '' : 's'} into dossier, timeline & graph.`
          : `Refreshed @${cleanHandle} pivot in dossier.`
      );
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'Unable to pivot username handle.');
    } finally {
      setPivotingKey(null);
    }
  }, []);

  const handlePivotDomain = useCallback(async (rawDomain: string) => {
    const cleanDomain = rawDomain.trim().replace(/^https?:\/\//i, '').split(/[/?#]/)[0];
    if (!cleanDomain) return;
    setSearchError(null);
    setPivotingKey(`domain:${cleanDomain}`);
    try {
      const resp = await fetch('/api/pivot/domain', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ domain: cleanDomain }),
      });
      const data = (await resp.json()) as DomainPivotResult & { error?: string };
      if (!resp.ok || data.error || !data.domain) {
        throw new Error(data.error || `Domain pivot failed for ${cleanDomain}`);
      }
      let addedEvents = 0;
      setResult((prev) => {
        if (!prev) return prev;
        const merged = mergeDomainPivotIntoBundle(prev, data);
        addedEvents = merged.addedEvents;
        return merged.bundle;
      });
      setExportNotice(
        `Merged ${data.domain} DNS/RDAP${data.wayback?.earliestArchiveDate ? ` + Wayback (${data.wayback.earliestArchiveDate})` : ''} into dossier${addedEvents > 0 ? ` (+${addedEvents} timeline event${addedEvents === 1 ? '' : 's'})` : ''}.`
      );
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'Unable to pivot domain.');
    } finally {
      setPivotingKey(null);
    }
  }, []);

  const handlePhotoFile = useCallback(async (file: File | null | undefined) => {
    if (!file || !file.type.startsWith('image/')) return;
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!dataUrl) return;
      const img = new Image();
      img.onload = async () => {
        const dHash64 = await computeImageDataUrlDHash64(dataUrl);
        const localCheck = await lookupLocalFingerprintIndex([dHash64]);
        setPhotoDataUrl(dataUrl);
        setPhotoMeta({
          filename: file.name,
          width: img.naturalWidth || img.width,
          height: img.naturalHeight || img.height,
          sizeBytes: file.size,
          dHash64,
          localCacheHit: localCheck.hit,
          localHammingDistance: localCheck.hit ? localCheck.minHammingDistance : null,
        });
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  }, []);

  const clearPhoto = useCallback(() => {
    setPhotoDataUrl(null);
    setPhotoMeta(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }, []);

  const handleRunTrace = useCallback(
    async (e?: React.FormEvent) => {
      if (e) e.preventDefault();
      if (isSearching) return;
      setSearchError(null);
      setExportNotice(null);

      const seed: PersonSeedInput = {
        fullName: fullName.trim(),
        alias: alias.trim(),
        email: email.trim(),
        domain: domain.trim(),
        profilePhotoDataUrl: photoDataUrl,
        profilePhotoFilename: photoMeta?.filename,
        profilePhotoWidth: photoMeta?.width,
        profilePhotoHeight: photoMeta?.height,
        profilePhotoSizeBytes: photoMeta?.sizeBytes,
        profilePhotoDHash: photoMeta?.dHash64,
      };

      if (
        !seed.fullName &&
        !seed.alias &&
        !seed.email &&
        !seed.domain &&
        !seed.profilePhotoDataUrl
      ) {
        setSearchError(
          'Enter at least one identifier (Full Name, Alias/Username, Email, Domain) or upload a Profile Photo.'
        );
        return;
      }

      traceAbortRef.current?.abort();
      const abortController = new AbortController();
      traceAbortRef.current = abortController;

      setIsSearching(true);
      setHasPartialResults(false);
      setEvidenceFocus(null);
      setTraceStages(createInitialTraceStages());
      try {
        const requestPayload = JSON.stringify({
          seed,
          mode,
          localCacheHit: Boolean(photoMeta?.localCacheHit),
          localHammingDistance: photoMeta?.localHammingDistance ?? null,
          clientSearxngUrl: searxngUrl || undefined,
        });

        let data: (PersonTraceResultBundle & { error?: string }) | null = null;
        const streamResp = await fetch('/api/search/person-trace/stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
          body: requestPayload,
          signal: abortController.signal,
        }).catch((err: unknown) => {
          if (err instanceof Error && err.name === 'AbortError') throw err;
          return null;
        });

        if (streamResp && streamResp.ok && streamResp.body) {
          const reader = streamResp.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          let streamError: string | null = null;

          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const { events, rest } = parseSseChunk(buffer);
            buffer = rest;
            for (const ev of events) {
              if (ev.name === 'stage') {
                setTraceStages((prev) => ({
                  ...prev,
                  [ev.data.stage]: { status: ev.data.status, detail: ev.data.detail },
                }));
              } else if (ev.name === 'partial') {
                setResult((prev) => mergePartialBundle(prev, ev.data));
                setHasPartialResults(true);
              } else if (ev.name === 'result') {
                data = ev.data as PersonTraceResultBundle & { error?: string };
              } else if (ev.name === 'error') {
                streamError = String(ev.data.error || 'Trace request failed.');
              }
            }
          }
          if (streamError) {
            throw new Error(streamError);
          }
        }

        if (!data && !abortController.signal.aborted) {
          const resp = await fetch('/api/search/person-trace', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: requestPayload,
            signal: abortController.signal,
          });
          data = (await resp.json()) as PersonTraceResultBundle & { error?: string };
          if (!resp.ok || data.error) {
            throw new Error(data.error || 'Trace request failed.');
          }
        }

        if (!data) return;
        setResult(data);
        const candidates = [...(data.disambiguation?.candidates || [])].sort(
          (a, b) => b.confidence - a.confidence
        );
        setSelectedCandidateId(candidates[0]?.id || null);
        setExpandedCandidateIds(new Set(candidates[0] ? [candidates[0].id] : []));
        setUnassignedExpanded(candidates.length === 0);

        if (photoMeta?.dHash64) {
          await saveTraceToLocalFingerprintIndex({
            videoFilename: photoMeta.filename,
            frameDHashes: [photoMeta.dHash64],
            geminiReport: {
              likelyTitle: data.likelyIdentity,
              likelyCreatorOrSource: data.seed.alias || data.seed.domain || 'Person Trace',
              confidenceLevel: data.confidenceLevel,
              executiveSummary: data.summary,
              visibleTextAndLogos: [],
              spokenQuotesOrLyrics: [],
              visualClues: {
                peopleOrCharacters: data.seed.fullName ? [data.seed.fullName] : [],
                locationsOrSettings: [],
                mediaOrGameElements: [],
              },
              searchQueriesSuggested: data.suggestedQueries,
              groundedLinks: data.groundedLinks,
            },
            lensMatches: data.visualMatches,
            hybridMode: mode,
          });
        }

        const label =
          seed.fullName || seed.alias || seed.email || seed.domain || photoMeta?.filename || 'Subject';
        const nextRecord: PersonTraceHistoryRecord = {
          id: data.id,
          label,
          searchedAt: data.createdAt,
          mode: data.mode,
          hitCount: data.hits.length,
          hasPhoto: data.dHashStatus.hasPhoto,
          dHashHex: data.dHashStatus.dHashHex,
          result: data,
        };
        setHistory((prev) => {
          const next = [nextRecord, ...prev.filter((r) => r.id !== nextRecord.id)].slice(0, 25);
          saveHistory(next);
          return next;
        });
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          setExportNotice('Trace cancelled. Any preliminary hits remain visible below.');
        } else {
          setSearchError(err instanceof Error ? err.message : 'Unable to complete trace.');
        }
      } finally {
        traceAbortRef.current = null;
        setIsSearching(false);
        setHasPartialResults(false);
      }
    },
    [alias, domain, email, fullName, isSearching, mode, photoDataUrl, photoMeta, searxngUrl]
  );

  const handleCancelTrace = useCallback(() => {
    traceAbortRef.current?.abort();
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable);

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        fullNameInputRef.current?.focus();
      } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        void handleRunTrace();
      } else if (!isInput && e.key === '?') {
        e.preventDefault();
        setShortcutsOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleRunTrace]);

  const handleExportPdf = async (candidateOverride?: CandidateProfile) => {
    if (!result) return;
    const targetCandidate = candidateOverride || selectedCandidate;
    setExportNotice('Preparing PDF dossier (embedding portrait & evidence table)…');
    const filename = await exportPersonTracePdf(result, targetCandidate, activeSnapshotDiff, {
      investigatorNotes: caseNotes.notes,
      hiddenUrls: caseNotes.hiddenUrls,
    });
    setExportNotice(
      targetCandidate
        ? `Exported ${filename} (focused on ${targetCandidate.label})`
        : `Exported ${filename}`
    );
  };

  const handleExportZip = async (candidateOverride?: CandidateProfile) => {
    if (!result) return;
    const targetCandidate = candidateOverride || selectedCandidate;
    setExportNotice('Packaging ZIP dossier…');
    const filename = await exportPersonTraceZip(result, targetCandidate, activeSnapshotDiff, {
      investigatorNotes: caseNotes.notes,
      hiddenUrls: caseNotes.hiddenUrls,
    });
    setExportNotice(
      targetCandidate
        ? `Exported ${filename} (focused on ${targetCandidate.label})`
        : `Exported ${filename}`
    );
  };

  const handleRestoreHistory = (rec: PersonTraceHistoryRecord) => {
    setFullName(rec.result.seed.fullName || '');
    setAlias(rec.result.seed.alias || '');
    setEmail(rec.result.seed.email || '');
    setDomain(rec.result.seed.domain || '');
    setMode(rec.result.mode);
    setResult(rec.result);
    const candidates = [...(rec.result.disambiguation?.candidates || [])].sort(
      (a, b) => b.confidence - a.confidence
    );
    setSelectedCandidateId(candidates[0]?.id || null);
    setExpandedCandidateIds(new Set(candidates[0] ? [candidates[0].id] : []));
    setUnassignedExpanded(candidates.length === 0);
    setSearchError(null);
    setExportNotice(null);
  };

  const handleDeleteHistory = (id: string) => {
    setHistory((prev) => {
      const next = prev.filter((item) => item.id !== id);
      saveHistory(next);
      return next;
    });
  };

  const handleClearHistory = () => {
    setHistory([]);
    saveHistory([]);
  };

  const hasDisambiguation = Boolean(result?.disambiguation);

  return (
    <div className="min-h-screen flex flex-col bg-[#1A1917] text-[#ECEAE4] font-sans">
      {/* Top Workstation Header */}
      <header className="h-14 px-4 sm:px-5 bg-[#141311] border-b border-[#2A2824] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => setSidebarOpen((p) => !p)}
            aria-label={sidebarOpen ? 'Hide history sidebar' : 'Show history sidebar'}
            className="p-1.5 rounded bg-[#1A1917] hover:bg-[#22211E] border border-[#312F2B] text-[#A6A29A] hover:text-[#ECEAE4] cursor-pointer"
          >
            {sidebarOpen ? (
              <PanelLeftClose className="w-4 h-4" />
            ) : (
              <PanelLeftOpen className="w-4 h-4" />
            )}
          </button>

          <div className="flex items-center min-w-0">
            <div className="leading-tight min-w-0">
              <div className="flex items-center gap-2">
                <h1 className="text-sm sm:text-base font-serif font-semibold tracking-tight text-[#ECEAE4] truncate">
                  Person Trace
                </h1>
                <span className="hidden sm:inline font-mono text-[10px] px-1.5 py-0.5 rounded bg-[#22211E] border border-[#312F2B] text-[#D97757]">
                  v{APP_VERSION_META.version}
                </span>
              </div>
              <p className="hidden sm:block text-[10px] font-mono uppercase tracking-wider text-[#8E8A82]">
                OSINT &amp; Public-Footprint Research
              </p>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            data-testid="export-dossier-pdf-btn"
            disabled={!result}
            onClick={() => handleExportPdf()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-[#22211E] hover:bg-[#2C2A26] border border-[#312F2B] text-xs font-mono text-[#ECEAE4] disabled:opacity-40 cursor-pointer transition-colors"
            title={
              selectedCandidate
                ? `Export PDF Dossier for ${selectedCandidate.label}`
                : 'Export Subject Dossier as PDF (jsPDF)'
            }
          >
            <FileDown className="w-3.5 h-3.5 text-[#D97757]" />
            <span className="hidden md:inline">
              {selectedCandidate ? 'Export Selected PDF' : 'Export PDF'}
            </span>
          </button>

          <button
            type="button"
            data-testid="export-dossier-zip-btn"
            disabled={!result}
            onClick={() => void handleExportZip()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-[#22211E] hover:bg-[#2C2A26] border border-[#312F2B] text-xs font-mono text-[#ECEAE4] disabled:opacity-40 cursor-pointer transition-colors"
            title={
              selectedCandidate
                ? `Export ZIP Dossier for ${selectedCandidate.label}`
                : 'Export Subject Dossier Bundle as ZIP (JSZip)'
            }
          >
            <Archive className="w-3.5 h-3.5 text-emerald-400" />
            <span className="hidden md:inline">
              {selectedCandidate ? 'Export Selected ZIP' : 'Export ZIP'}
            </span>
          </button>

          <button
            type="button"
            data-testid="open-settings-btn"
            onClick={() => setSettingsOpen(true)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-[#22211E] hover:bg-[#2C2A26] border border-[#312F2B] text-xs font-mono text-[#ECEAE4] cursor-pointer transition-colors"
          >
            <Settings className="w-3.5 h-3.5 text-[#A6A29A]" />
            <span className="hidden sm:inline">Settings</span>
          </button>
        </div>
      </header>

      {/* Main Split Body */}
      <div className="flex-1 flex min-h-0">
        {/* Collapsible Recent Traces Sidebar */}
        {sidebarOpen && (
          <aside className="hidden md:flex w-64 shrink-0 flex-col bg-[#141311] border-r border-[#2A2824]">
            <div className="p-3 border-b border-[#2A2824] space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider text-[#A6A29A]">
                  <History className="w-3.5 h-3.5 text-[#D97757]" />
                  Recent Traces
                </span>
                <div className="flex items-center gap-2">
                  {history.length >= 2 && (
                    <button
                      type="button"
                      data-testid="open-compare-subjects-btn"
                      onClick={() => setCompareModalOpen(true)}
                      className="inline-flex items-center gap-1 text-[10px] font-mono text-[#D97757] hover:underline cursor-pointer"
                    >
                      <GitCompare className="w-3 h-3" />
                      Compare
                    </button>
                  )}
                  {history.length > 0 && (
                    <button
                      type="button"
                      onClick={handleClearHistory}
                      className="text-[10px] font-mono text-[#8E8A82] hover:text-rose-400 cursor-pointer"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>
              <input
                type="search"
                value={historyFilter}
                onChange={(e) => setHistoryFilter(e.target.value)}
                placeholder="Filter traces or tags…"
                className="w-full px-2.5 py-1.5 rounded bg-[#1A1917] border border-[#312F2B] text-xs text-[#ECEAE4] placeholder-[#6E6A63] focus:outline-none focus:border-[#D97757]"
              />
              {availableHistoryTags.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {availableHistoryTags.map((tag) => {
                    const active = historyTagFilter === tag;
                    return (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => setHistoryTagFilter(active ? '' : tag)}
                        className={`px-1.5 py-0.5 rounded border text-[9px] font-mono cursor-pointer transition-colors ${
                          active
                            ? 'bg-[#D97757] border-[#D97757] text-[#141311] font-semibold'
                            : 'bg-[#1A1917] border-[#312F2B] text-[#A6A29A] hover:text-[#ECEAE4]'
                        }`}
                      >
                        #{tag}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
              {filteredHistory.length === 0 ? (
                <p className="px-2 py-6 text-center text-xs text-[#6E6A63]">
                  No saved traces match. Run a seed lookup to populate history.
                </p>
              ) : (
                filteredHistory.map((item) => {
                  const itemTags = allCaseNotesMap[buildSeedKey(item.result.seed)]?.tags || [];
                  return (
                    <div
                      key={item.id}
                      className="group p-2.5 rounded bg-[#1A1917] hover:bg-[#22211E] border border-[#2A2824] flex items-start justify-between gap-2 cursor-pointer"
                      onClick={() => handleRestoreHistory(item)}
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="text-xs font-medium text-[#ECEAE4] truncate">
                          {item.label}
                        </div>
                        <div className="text-[10px] font-mono text-[#8E8A82] flex items-center gap-1.5">
                          <span>{item.hitCount} hits</span>
                          <span>·</span>
                          <span>{item.mode}</span>
                          {item.hasPhoto && (
                            <>
                              <span>·</span>
                              <span className="text-[#D97757]">dHash</span>
                            </>
                          )}
                        </div>
                        {itemTags.length > 0 && (
                          <div className="flex flex-wrap gap-1 pt-0.5">
                            {itemTags.slice(0, 3).map((t) => (
                              <span
                                key={t}
                                className="px-1 py-0.2 rounded bg-[#141311] border border-[#312F2B] text-[8.5px] font-mono text-[#D97757]"
                              >
                                #{t}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        aria-label={`Delete ${item.label}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeleteHistory(item.id);
                        }}
                        className="opacity-0 group-hover:opacity-100 p-1 text-[#8E8A82] hover:text-rose-400 cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  );
                })
              )}
            </div>
          </aside>
        )}

        {/* Primary Research Workspace */}
        <main className="flex-1 overflow-y-auto">
          <div className="max-w-5xl mx-auto p-4 sm:p-6 space-y-6">
            {/* Seed Input Card */}
            <form
              onSubmit={handleRunTrace}
              data-testid="person-trace-seed-form"
              className="rounded-lg bg-[#22211E] border border-[#312F2B] p-4 sm:p-5 space-y-4 shadow-sm"
            >
              <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <h2 className="text-lg font-serif font-semibold text-[#ECEAE4]">
                    Public-Footprint Seed Input
                  </h2>
                  <p className="text-xs text-[#A6A29A] mt-0.5">
                    Name alone works, but name + alias/domain/photo corroborates far better. FAST checks core sources; AUTO adds the full 170-site sweep and extended APIs; DEEP spends longer on expansion and retries.
                  </p>
                </div>

                <div className="inline-flex shrink-0 self-start rounded bg-[#141311] border border-[#2A2824] p-0.5 text-[11px] font-mono">
                  {(['fast', 'auto', 'deep'] as HybridSearchMode[]).map((m) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => setMode(m)}
                      className={`px-2.5 py-1 rounded uppercase cursor-pointer transition-colors ${
                        mode === m
                          ? 'bg-[#D97757] text-[#141311] font-semibold'
                          : 'text-[#A6A29A] hover:text-[#ECEAE4]'
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider text-[#A6A29A]">
                    <User className="w-3 h-3 text-[#D97757]" />
                    Full Name
                  </span>
                  <input
                    ref={fullNameInputRef}
                    data-testid="seed-fullname-input"
                    type="text"
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    placeholder="e.g. Jane Doe"
                    className="w-full px-3 py-2 rounded bg-[#141311] border border-[#312F2B] text-sm text-[#ECEAE4] placeholder-[#6E6A63] focus:outline-none focus:border-[#D97757]"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider text-[#A6A29A]">
                    <AtSign className="w-3 h-3 text-[#D97757]" />
                    Alias / Username
                  </span>
                  <input
                    data-testid="seed-alias-input"
                    type="text"
                    value={alias}
                    onChange={(e) => setAlias(e.target.value)}
                    placeholder="e.g. @janedoe"
                    className="w-full px-3 py-2 rounded bg-[#141311] border border-[#312F2B] text-sm text-[#ECEAE4] placeholder-[#6E6A63] focus:outline-none focus:border-[#D97757]"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider text-[#A6A29A]">
                    <Mail className="w-3 h-3 text-[#D97757]" />
                    Email
                  </span>
                  <input
                    data-testid="seed-email-input"
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="e.g. jane@example.org"
                    className="w-full px-3 py-2 rounded bg-[#141311] border border-[#312F2B] text-sm text-[#ECEAE4] placeholder-[#6E6A63] focus:outline-none focus:border-[#D97757]"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider text-[#A6A29A]">
                    <Globe className="w-3 h-3 text-[#D97757]" />
                    Domain
                  </span>
                  <input
                    data-testid="seed-domain-input"
                    type="text"
                    value={domain}
                    onChange={(e) => setDomain(e.target.value)}
                    placeholder="e.g. example.org"
                    className="w-full px-3 py-2 rounded bg-[#141311] border border-[#312F2B] text-sm text-[#ECEAE4] placeholder-[#6E6A63] focus:outline-none focus:border-[#D97757]"
                  />
                </label>
              </div>

              {/* Optional Profile Photo Upload + Live dHash Preview */}
              <div
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  void handlePhotoFile(e.dataTransfer.files?.[0]);
                }}
                className="rounded-md bg-[#141311] border border-dashed border-[#3E3B36] p-3.5 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="flex items-center gap-3 min-w-0">
                  {photoDataUrl ? (
                    <img
                      src={photoDataUrl}
                      alt="Uploaded subject preview"
                      className="w-12 h-12 rounded object-cover border border-[#312F2B] shrink-0"
                    />
                  ) : (
                    <div className="w-12 h-12 rounded bg-[#1A1917] border border-[#312F2B] flex items-center justify-center shrink-0">
                      <ImagePlus className="w-5 h-5 text-[#8E8A82]" />
                    </div>
                  )}
                  <div className="min-w-0">
                    {photoMeta ? (
                      <>
                        <div className="text-xs font-medium text-[#ECEAE4] truncate">
                          {photoMeta.filename} ({photoMeta.width}×{photoMeta.height} ·{' '}
                          {formatCompactBytes(photoMeta.sizeBytes)})
                        </div>
                        <div className="text-[11px] font-mono text-[#A6A29A] mt-0.5 flex flex-wrap items-center gap-2">
                          <span>
                            dHash: <span className="text-[#D97757]">{photoMeta.dHash64}</span>
                          </span>
                          <span
                            className={
                              photoMeta.localCacheHit ? 'text-emerald-400' : 'text-[#8E8A82]'
                            }
                          >
                            Local Cache:{' '}
                            {photoMeta.localCacheHit
                              ? `HIT (dist ${photoMeta.localHammingDistance ?? 0})`
                              : 'MISS'}
                          </span>
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="text-xs font-medium text-[#ECEAE4]">
                          Optional Profile Photo (dHash + Reverse-Image Lookup)
                        </div>
                        <div className="text-[11px] text-[#8E8A82]">
                          Drag &amp; drop a PNG, JPEG, or WebP image to compute its 64-bit perceptual hash locally.
                        </div>
                        <div className="text-[11px] text-[#8E8A82] mt-1">
                          Privacy: reverse-image lookup uploads this photo to a third-party
                          host (ImgBB, auto-deletes in ~10 min, or Litterbox, ~1 hour) so
                          Google Lens / Yandex can fetch it. Seed identifiers are also sent
                          to the search providers you have configured (SearXNG, Serper,
                          SerpApi, Gemini) and to public pivot sources (GitHub, Reddit,
                          Gravatar, PGP keyservers, RDAP, Wayback).
                        </div>
                      </>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    ref={fileInputRef}
                    data-testid="seed-photo-input"
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => void handlePhotoFile(e.target.files?.[0])}
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="px-3 py-1.5 rounded bg-[#22211E] hover:bg-[#2C2A26] border border-[#312F2B] text-xs font-mono text-[#ECEAE4] cursor-pointer"
                  >
                    {photoMeta ? 'Replace Photo' : 'Upload Photo'}
                  </button>
                  {photoMeta && (
                    <button
                      type="button"
                      onClick={clearPhoto}
                      aria-label="Remove profile photo"
                      className="p-1.5 rounded bg-[#22211E] hover:bg-rose-950/50 border border-[#312F2B] text-[#A6A29A] hover:text-rose-300 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {searchError && (
                <div
                  data-testid="search-error-banner"
                  className="px-3 py-2 rounded bg-rose-950/40 border border-rose-500/40 text-xs text-rose-200"
                >
                  {searchError}
                </div>
              )}

              {exportNotice && (
                <div
                  data-testid="export-notice-banner"
                  className="px-3 py-2 rounded bg-emerald-950/30 border border-emerald-500/40 text-xs font-mono text-emerald-300"
                >
                  {exportNotice}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <span className="text-[11px] font-mono text-[#8E8A82]">
                  Providers run only when configured — check Settings for readiness. Missing Gemini/Serper keys reduce synthesis and Lens quality, not core pivots.
                </span>
                <div className="flex items-center gap-2">
                  {isSearching && (
                    <button
                      type="button"
                      onClick={handleCancelTrace}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded bg-rose-950/50 hover:bg-rose-900/60 border border-rose-500/40 text-rose-200 text-xs font-mono uppercase tracking-wider cursor-pointer transition-colors"
                    >
                      <Square className="w-3 h-3 fill-current" />
                      <span>Stop</span>
                    </button>
                  )}
                  <button
                    type="submit"
                    data-testid="run-trace-btn"
                    disabled={isSearching}
                    className="inline-flex items-center gap-2 px-5 py-2 rounded bg-[#D97757] hover:bg-[#C66646] text-[#141311] text-xs font-semibold uppercase tracking-wider cursor-pointer disabled:opacity-60 transition-colors"
                  >
                    {isSearching ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span>Tracing…</span>
                      </>
                    ) : (
                      <>
                        <Search className="w-3.5 h-3.5" />
                        <span>Run Trace</span>
                      </>
                    )}
                  </button>
                </div>
              </div>
            </form>

            {isSearching && (
              <TraceProgressStepper
                stages={traceStages}
                elapsedSeconds={traceElapsedSec}
                hasPartialResults={hasPartialResults}
                onCancel={handleCancelTrace}
              />
            )}

            {/* Results Container */}
            {result ? (
              <section data-testid="person-trace-results" className="space-y-4">
                {/* Cached dHash & Run Telemetry Strip */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs font-mono">
                  <div className="p-3 rounded-md bg-[#141311] border border-[#2A2824] space-y-1">
                    <span className="text-[10px] uppercase tracking-wider text-[#8E8A82] flex items-center gap-1.5">
                      <Database className="w-3 h-3 text-[#D97757]" />
                      dHash Status
                    </span>
                    <div className="text-[#ECEAE4]">
                      {result.dHashStatus.hasPhoto
                        ? result.dHashStatus.dHashHex || 'computed'
                        : 'No photo uploaded'}
                    </div>
                  </div>
                  <div className="p-3 rounded-md bg-[#141311] border border-[#2A2824] space-y-1">
                    <span className="text-[10px] uppercase tracking-wider text-[#8E8A82]">
                      Two-Tier Cache
                    </span>
                    <div className="text-[#ECEAE4]">
                      Local:{' '}
                      <span
                        className={
                          result.dHashStatus.localCacheHit
                            ? 'text-emerald-400'
                            : 'text-[#A6A29A]'
                        }
                      >
                        {result.dHashStatus.localCacheHit ? 'HIT' : 'MISS'}
                      </span>{' '}
                      · Server:{' '}
                      <span
                        className={
                          result.dHashStatus.serverCacheHit
                            ? 'text-emerald-400'
                            : 'text-[#A6A29A]'
                        }
                      >
                        {result.dHashStatus.serverCacheHit ? 'HIT' : 'MISS'}
                      </span>
                    </div>
                  </div>
                  <div className="p-3 rounded-md bg-[#141311] border border-[#2A2824] space-y-1">
                    <span className="text-[10px] uppercase tracking-wider text-[#8E8A82] flex items-center gap-1.5">
                      <Clock className="w-3 h-3 text-[#D97757]" />
                      Execution
                    </span>
                    <div className="text-[#ECEAE4]">
                      {sortedCandidates.length}{' '}
                      {sortedCandidates.length === 1 ? 'candidate' : 'candidates'} ·{' '}
                      {result.hits.length} {result.hits.length === 1 ? 'hit' : 'hits'} ·{' '}
                      {result.elapsedMs}ms
                    </div>
                  </div>
                </div>

                {/* Snapshot Controls & Diff Banner */}
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 rounded-md bg-[#141311] border border-[#2A2824]">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      data-testid="save-snapshot-btn"
                      onClick={handleSaveSnapshot}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#22211E] hover:bg-[#2C2A26] border border-[#312F2B] text-[11px] font-mono text-[#ECEAE4] cursor-pointer transition-colors"
                    >
                      <Camera className="w-3.5 h-3.5 text-[#D97757]" />
                      Save Snapshot
                    </button>
                    {matchingPriorSnapshots.length > 0 && (
                      <label className="inline-flex items-center gap-1.5 text-[11px] font-mono text-[#A6A29A]">
                        <GitCompare className="w-3.5 h-3.5 text-[#D97757]" />
                        <span className="hidden sm:inline">Compare:</span>
                        <select
                          data-testid="compare-snapshot-select"
                          value={compareSnapshotId}
                          onChange={(e) => setCompareSnapshotId(e.target.value)}
                          className="px-2 py-1 rounded bg-[#1A1917] border border-[#312F2B] text-[11px] font-mono text-[#ECEAE4] focus:outline-none focus:border-[#D97757]"
                        >
                          <option value="">Select prior snapshot…</option>
                          {matchingPriorSnapshots.map((snap) => (
                            <option key={snap.id} value={snap.id}>
                              {new Date(snap.savedAt).toLocaleString('en-US', {
                                month: 'short',
                                day: 'numeric',
                                hour: '2-digit',
                                minute: '2-digit',
                              })}{' '}
                              ({snap.candidates.length} cand)
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                  </div>
                  <span className="text-[10px] font-mono text-[#8E8A82]">
                    {matchingPriorSnapshots.length}{' '}
                    {matchingPriorSnapshots.length === 1 ? 'snapshot' : 'snapshots'} saved for this seed
                  </span>
                </div>

                <IdentityLinksPanel graph={result.pivots?.identityGraph} />
                <PhotoAppearancePanel
                  analysis={result.photoAppearance}
                  seedPhotoUrl={result.seed.profilePhotoDataUrl}
                />
                <WatchlistPanel seed={result.seed} mode={result.mode} />

                {activeSnapshotDiff && (
                  <SnapshotDiffPanel
                    diff={activeSnapshotDiff}
                    onDismiss={() => setCompareSnapshotId('')}
                  />
                )}

                {/* Investigator Notes (saved per-seed in localStorage & included in dossier exports) */}
                <div
                  data-testid="investigator-notes-panel"
                  className="p-3.5 rounded-md bg-[#141311] border border-[#2A2824] space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider text-[#A6A29A]">
                      <StickyNote className="w-3.5 h-3.5 text-[#D97757]" />
                      Investigator Notes
                    </span>
                    <div className="flex items-center gap-3 text-[10px] font-mono text-[#8E8A82]">
                      {caseNotes.hiddenUrls.length > 0 && (
                        <button
                          type="button"
                          data-testid="toggle-hidden-sources-btn"
                          onClick={() => setShowHiddenSources((prev) => !prev)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#22211E] border border-[#312F2B] text-[#C8C4BC] hover:text-[#ECEAE4] cursor-pointer"
                        >
                          {showHiddenSources ? (
                            <Eye className="w-3 h-3 text-[#D97757]" />
                          ) : (
                            <EyeOff className="w-3 h-3 text-[#D97757]" />
                          )}
                          <span>
                            {showHiddenSources ? 'Hide' : 'Show'} hidden ({caseNotes.hiddenUrls.length})
                          </span>
                        </button>
                      )}
                      <span>
                        {notesSavedNotice ? 'Saved locally' : 'Stored in browser · included in PDF/ZIP'}
                      </span>
                    </div>
                  </div>
                  <textarea
                    data-testid="investigator-notes-textarea"
                    rows={2}
                    value={caseNotes.notes}
                    onChange={(e) => updateInvestigatorNotesText(e.target.value)}
                    placeholder="Record hypotheses, verified aliases, follow-up leads, or notes on excluded noise…"
                    className="w-full rounded bg-[#1A1917] border border-[#2E2C27] focus:border-[#D97757] focus:outline-none px-3 py-2 text-xs text-[#ECEAE4] placeholder:text-[#6E6A63] resize-y"
                  />
                  <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-[#22211E]">
                    <Tag className="w-3 h-3 text-[#8E8A82] shrink-0" />
                    {(caseNotes.tags || []).map((t) => (
                      <span
                        key={t}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#22211E] border border-[#312F2B] text-[10px] font-mono text-[#D97757]"
                      >
                        #{t}
                        <button
                          type="button"
                          onClick={() => handleRemoveCaseTag(t)}
                          aria-label={`Remove tag ${t}`}
                          className="text-[#8E8A82] hover:text-rose-300 cursor-pointer"
                        >
                          <X className="w-2.5 h-2.5" />
                        </button>
                      </span>
                    ))}
                    <input
                      data-testid="case-tag-input"
                      type="text"
                      value={tagDraft}
                      onChange={(e) => setTagDraft(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ',') {
                          e.preventDefault();
                          handleAddCaseTag(tagDraft);
                        }
                      }}
                      placeholder="+ Add tag & press Enter"
                      className="px-2 py-0.5 rounded bg-[#1A1917] border border-[#2E2C27] focus:border-[#D97757] focus:outline-none text-[10px] font-mono text-[#ECEAE4] placeholder:text-[#6E6A63] w-40"
                    />
                  </div>
                </div>

                {/* Grounded Synthesis */}
                <div className="p-4 rounded-md bg-[#22211E] border border-[#312F2B] space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider text-[#D97757]">
                      <Sparkles className="w-3.5 h-3.5" />
                      Grounded Synthesis · {result.confidenceLevel}
                    </span>
                    {result.enginesUsed.length > 0 && (
                      <span className="text-[10px] font-mono text-[#8E8A82]">
                        {result.enginesUsed.join(' · ')}
                      </span>
                    )}
                  </div>
                  <div className="flex items-start gap-3.5">
                    <SubjectAvatar
                      src={result.avatarUrl || selectedCandidate?.avatarUrl || sortedCandidates[0]?.avatarUrl}
                      name={result.likelyIdentity}
                      size="lg"
                      shape="rounded"
                      testId="synthesis-avatar"
                    />
                    <div className="min-w-0 flex-1 space-y-1">
                      <h3 className="text-base font-serif font-semibold text-[#ECEAE4] leading-snug">
                        {result.likelyIdentity}
                      </h3>
                      {(result.subjectDescription || selectedCandidate?.subjectDescription) && (
                        <p
                          data-testid="synthesis-subject-description"
                          className="text-xs font-mono text-[#A6A29A]"
                        >
                          {result.subjectDescription || selectedCandidate?.subjectDescription}
                        </p>
                      )}
                      {result.synthesisReport ? (
                        <div className="space-y-2 pt-0.5" data-testid="synthesis-report">
                          <p className="text-xs font-mono text-[#D6D2C9]">{result.synthesisReport.headline}</p>
                          <ul className="space-y-1.5 text-sm text-[#C8C4BC] leading-relaxed">
                            {result.synthesisReport.findings.map((f, i) => (
                              <li key={i} className="flex gap-2">
                                <span className={`mt-1.5 h-1.5 w-1.5 rounded-full shrink-0 ${f.strength === 'strong' ? 'bg-emerald-400' : f.strength === 'moderate' ? 'bg-amber-400' : 'bg-[#8E8A82]'}`} />
                                <span>{f.text}{' '}
                                  {f.citations.map((c, ci) => (
                                    <a key={`${c.url}-${ci}`} href={c.url} target="_blank" rel="noopener noreferrer" className="text-[11px] font-mono text-sky-300 hover:underline">[{c.title.slice(0, 28)}]</a>
                                  ))}
                                </span>
                              </li>
                            ))}
                          </ul>
                          {result.synthesisReport.contradictions.length > 0 && (
                            <div className="text-xs text-amber-200/90"><span className="font-mono uppercase">Ambiguity:</span> {result.synthesisReport.contradictions.join(' ')}</div>
                          )}
                          {result.synthesisReport.unknowns.length > 0 && (
                            <div className="text-xs text-[#A6A29A]"><span className="font-mono uppercase">Unknowns:</span> {result.synthesisReport.unknowns.join(' ')}</div>
                          )}
                          <div className={`text-[11px] font-mono ${result.synthesisReport.coverage.degraded ? 'text-amber-300' : 'text-[#8E8A82]'}`}>
                            Coverage: {result.synthesisReport.coverage.note}
                          </div>
                        </div>
                      ) : (
                        <p className="text-sm text-[#C8C4BC] leading-relaxed whitespace-pre-line pt-0.5">{result.summary}</p>
                      )}
                    </div>
                  </div>
                  {result.queriesExecuted.length > 0 && (
                    <details className="pt-2 border-t border-[#2E2C27]">
                      <summary className="cursor-pointer text-[11px] font-mono text-[#8E8A82] hover:text-[#ECEAE4]">Queries executed ({result.queriesExecuted.length})</summary>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                      {result.queriesExecuted.map((q) => (
                        <code
                          key={q}
                          className="px-2 py-0.5 rounded bg-[#141311] border border-[#2A2824] text-[10px] font-mono text-[#A6A29A]"
                        >
                          {q}
                        </code>
                      ))}
                      </div>
                    </details>
                  )}
                </div>

                {/* Auto-Discovered Identifiers Strip */}
                {(discoveredIdentifiers.handles.length > 0 ||
                  discoveredIdentifiers.domains.length > 0 ||
                  discoveredIdentifiers.orgs.length > 0 ||
                  discoveredIdentifiers.roles.length > 0) && (
                  <div
                    data-testid="auto-discovered-identifiers"
                    className="p-3.5 rounded-md bg-[#141311] border border-[#2A2824] space-y-2.5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider text-[#A6A29A]">
                        <AtSign className="w-3.5 h-3.5 text-[#D97757]" />
                        Auto-Discovered Identifiers
                      </span>
                      <span className="text-[10px] font-mono text-[#8E8A82]">
                        Click a handle or domain to pivot immediately
                      </span>
                    </div>

                    {(discoveredIdentifiers.handles.length > 0 ||
                      discoveredIdentifiers.domains.length > 0) && (
                      <div className="flex flex-wrap gap-1.5">
                        {discoveredIdentifiers.handles.map((item) => {
                          const isBusy = pivotingKey === `handle:${item.handle}`;
                          return (
                            <button
                              key={`auto-h-${item.handle}`}
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handlePivotHandle(item.handle)}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-sky-950/50 hover:bg-sky-900/60 border border-sky-500/40 text-sky-200 text-[11px] font-mono cursor-pointer transition-colors disabled:opacity-50"
                              title={`Run OSINT username pivot for @${item.handle} (${item.platformHint})`}
                            >
                              {isBusy ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <AtSign className="w-3 h-3 text-sky-400" />
                              )}
                              <span>Pivot @{item.handle}</span>
                              <span className="text-[10px] text-sky-300/75">
                                {item.platformHint}
                              </span>
                            </button>
                          );
                        })}

                        {discoveredIdentifiers.domains.slice(0, 5).map((item) => {
                          const isBusy = pivotingKey === `domain:${item.domain}`;
                          return (
                            <button
                              key={`auto-d-${item.domain}`}
                              type="button"
                              disabled={isBusy}
                              onClick={() => void handlePivotDomain(item.domain)}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-indigo-950/50 hover:bg-indigo-900/60 border border-indigo-500/40 text-indigo-200 text-[11px] font-mono cursor-pointer transition-colors disabled:opacity-50"
                              title={`Run DNS/RDAP pivot for ${item.domain}`}
                            >
                              {isBusy ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <Globe className="w-3 h-3 text-indigo-400" />
                              )}
                              <span>Pivot {item.domain}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {(discoveredIdentifiers.orgs.length > 0 ||
                      discoveredIdentifiers.roles.length > 0) && (
                      <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-[#22211E]">
                        {discoveredIdentifiers.roles.map((role) => (
                          <span
                            key={`auto-role-${role}`}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#1A1917] border border-[#312F2B] text-[10px] font-mono text-[#D6D2C9]"
                          >
                            <Briefcase className="w-2.5 h-2.5 text-[#D97757]" />
                            {role}
                          </span>
                        ))}
                        {discoveredIdentifiers.orgs.map((org) => (
                          <span
                            key={`auto-org-${org}`}
                            className="px-2 py-0.5 rounded bg-[#1A1917] border border-[#312F2B] text-[10px] font-mono text-[#A6A29A]"
                          >
                            {org}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* Tabbed Analytics Workbench: Timeline / Entity Graph / Distribution */}
                <div className="space-y-2.5">
                  <div
                    role="tablist"
                    aria-label="Analytics visualizations"
                    className="inline-flex rounded-md bg-[#141311] border border-[#2A2824] p-0.5 text-[11px] font-mono"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={analyticsTab === 'timeline'}
                      data-testid="tab-analytics-timeline"
                      onClick={() => setAnalyticsTab('timeline')}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded cursor-pointer transition-colors ${
                        analyticsTab === 'timeline'
                          ? 'bg-[#D97757] text-[#141311] font-semibold'
                          : 'text-[#A6A29A] hover:text-[#ECEAE4]'
                      }`}
                    >
                      <Calendar className="w-3.5 h-3.5" />
                      Timeline
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={analyticsTab === 'graph'}
                      data-testid="tab-analytics-graph"
                      onClick={() => setAnalyticsTab('graph')}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded cursor-pointer transition-colors ${
                        analyticsTab === 'graph'
                          ? 'bg-[#D97757] text-[#141311] font-semibold'
                          : 'text-[#A6A29A] hover:text-[#ECEAE4]'
                      }`}
                    >
                      <Network className="w-3.5 h-3.5" />
                      Entity Graph
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={analyticsTab === 'distribution'}
                      data-testid="tab-analytics-distribution"
                      onClick={() => setAnalyticsTab('distribution')}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded cursor-pointer transition-colors ${
                        analyticsTab === 'distribution'
                          ? 'bg-[#D97757] text-[#141311] font-semibold'
                          : 'text-[#A6A29A] hover:text-[#ECEAE4]'
                      }`}
                    >
                      <BarChart3 className="w-3.5 h-3.5" />
                      Distribution
                    </button>
                  </div>

                  {analyticsTab === 'timeline' && (
                    <ChronologyTimelineChart
                      events={result.pivots?.timelineEvents || []}
                      selectedCandidateId={selectedCandidateId}
                      selectedCandidateLabel={selectedCandidate?.label}
                      activeFocusValue={evidenceFocus?.kind === 'url' ? evidenceFocus.value : null}
                      onSelectEvent={(ev) =>
                        handleFocusEvidence({
                          kind: 'url',
                          value: ev.sourceUrl,
                          label: `${ev.date} · ${ev.label.slice(0, 32)}`,
                        })
                      }
                    />
                  )}
                  {analyticsTab === 'graph' && (
                    <EntityGraphChart
                      nodes={entityGraphData.nodes}
                      edges={entityGraphData.edges}
                      selectedCandidateId={selectedCandidateId}
                      onSelectCandidate={(id) => {
                        setSelectedCandidateId(id);
                        setExpandedCandidateIds((prev) => new Set(prev).add(id));
                      }}
                      onFocusNode={(node: EntityGraphNode) => {
                        if (node.type === 'username') {
                          handleFocusEvidence({
                            kind: 'handle',
                            value: node.label,
                            label: node.label,
                          });
                        } else if (node.type === 'domain' || node.type === 'source_domain') {
                          handleFocusEvidence({
                            kind: 'domain',
                            value: node.label,
                            label: node.label,
                          });
                        }
                      }}
                    />
                  )}
                  {analyticsTab === 'distribution' && (
                    <SourceDistributionChart hits={result.hits} />
                  )}
                </div>

                {/* Identifier Pivot Results Panel */}
                {result.pivots && (
                  <IdentifierPivotPanel
                    pivots={result.pivots}
                    pivotingKey={pivotingKey}
                    onPivotHandle={(h) => void handlePivotHandle(h)}
                    onPivotDomain={(d) => void handlePivotDomain(d)}
                  />
                )}

                {/* Evidence Filter & Triage Bar */}
                <div
                  ref={evidenceSectionRef}
                  data-testid="evidence-filter-bar"
                  className="p-3 rounded-md bg-[#141311] border border-[#2A2824] space-y-2"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative flex-1 min-w-[180px]">
                      <Search className="w-3 h-3 text-[#6E6A63] absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        data-testid="evidence-search-input"
                        type="search"
                        value={evidenceQuery}
                        onChange={(e) => setEvidenceQuery(e.target.value)}
                        placeholder="Search titles, snippets, or domains…"
                        className="w-full pl-7 pr-2.5 py-1.5 rounded bg-[#1A1917] border border-[#312F2B] text-[11px] font-mono text-[#ECEAE4] placeholder-[#6E6A63] focus:outline-none focus:border-[#D97757]"
                      />
                    </div>
                    <select
                      data-testid="evidence-date-range-select"
                      value={evidenceDateRange}
                      onChange={(e) => setEvidenceDateRange(e.target.value as EvidenceDateRange)}
                      className="px-2.5 py-1.5 rounded bg-[#1A1917] border border-[#312F2B] text-[11px] font-mono text-[#ECEAE4] focus:outline-none focus:border-[#D97757]"
                    >
                      <option value="all">All dates</option>
                      <option value="30d">Last 30 days</option>
                      <option value="1y">Last 1 year</option>
                      <option value="older">Older than 1 year</option>
                    </select>
                    {(evidenceQuery || evidenceCategory !== 'All' || evidenceDateRange !== 'all' || evidenceFocus) && (
                      <button
                        type="button"
                        data-testid="clear-evidence-filters-btn"
                        onClick={() => {
                          setEvidenceQuery('');
                          setEvidenceCategory('All');
                          setEvidenceDateRange('all');
                          setEvidenceFocus(null);
                        }}
                        className="px-2 py-1 rounded bg-[#22211E] border border-[#312F2B] text-[10px] font-mono text-[#D97757] hover:text-[#ECEAE4] cursor-pointer"
                      >
                        Reset filters
                      </button>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {availableEvidenceCategories.map((cat) => (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => setEvidenceCategory(cat)}
                        className={`px-2 py-0.5 rounded border text-[10px] font-mono cursor-pointer transition-colors ${
                          evidenceCategory === cat
                            ? 'bg-[#D97757] border-[#D97757] text-[#141311] font-semibold'
                            : 'bg-[#1A1917] border-[#312F2B] text-[#A6A29A] hover:text-[#ECEAE4]'
                        }`}
                      >
                        {cat}
                      </button>
                    ))}
                    {evidenceFocus && (
                      <span
                        data-testid="active-evidence-focus-pill"
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-sky-950/60 border border-sky-500/40 text-[10px] font-mono text-sky-200 ml-auto"
                      >
                        Focus: {evidenceFocus.label}
                        <button
                          type="button"
                          onClick={() => setEvidenceFocus(null)}
                          className="hover:text-white cursor-pointer"
                          aria-label="Clear focus filter"
                        >
                          <X className="w-2.5 h-2.5" />
                        </button>
                      </span>
                    )}
                  </div>
                </div>

                {/* Disambiguated Candidate Profile Cards */}
                {hasDisambiguation && (
                  <div data-testid="candidate-profiles-section" className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Users className="w-4 h-4 text-[#D97757]" />
                        <h3 className="text-xs font-mono uppercase tracking-wider text-[#ECEAE4]">
                          Disambiguated Candidate Profiles ({sortedCandidates.length})
                        </h3>
                      </div>
                      {selectedCandidate && (
                        <button
                          type="button"
                          onClick={() => setSelectedCandidateId(null)}
                          className="text-[11px] font-mono text-[#A6A29A] hover:text-[#ECEAE4] cursor-pointer"
                        >
                          Clear dossier selection ({selectedCandidate.label.slice(0, 28)}…)
                        </button>
                      )}
                    </div>

                    {(result.disambiguation?.disambiguationError ||
                      result.disambiguation?.disambiguationMode === 'deterministic_fallback') && (
                      <div
                        data-testid="disambiguation-status-notice"
                        className="px-3 py-2 rounded-md bg-amber-950/40 border border-amber-500/35 text-[11px] font-mono text-amber-200/90"
                      >
                        {result.disambiguation?.disambiguationError ||
                          'Used deterministic fallback clustering based on shared organizations, roles, and extracted handles.'}
                      </div>
                    )}

                    {sortedCandidates.length === 0 ? (
                      <div className="p-4 rounded-md bg-[#141311] border border-[#2A2824] text-xs text-[#A6A29A]">
                        No high-confidence candidate clusters were formed from corroborating signals. Review the unassigned / ambiguous sources below.
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {sortedCandidates.map((candidate) => {
                          const isSelected = selectedCandidateId === candidate.id;
                          const isExpanded = expandedCandidateIds.has(candidate.id);
                          return (
                            <article
                              key={candidate.id}
                              data-testid={`candidate-card-${candidate.id}`}
                              className={`rounded-md bg-[#22211E] border transition-colors ${
                                isSelected ? 'border-[#D97757]' : 'border-[#312F2B]'
                              }`}
                            >
                              <div className="p-4 space-y-3">
                                <div className="flex flex-wrap items-start justify-between gap-3">
                                  <div className="flex items-start gap-3 min-w-0 flex-1">
                                    <SubjectAvatar
                                      src={candidate.avatarUrl || candidate.avatarUrls[0]}
                                      name={candidate.label}
                                      size="md"
                                      shape="circle"
                                      testId={`candidate-avatar-${candidate.id}`}
                                    />
                                    <div className="space-y-1 min-w-0 flex-1">
                                      <div className="flex flex-wrap items-center gap-2">
                                        <h4 className="text-sm font-serif font-semibold text-[#ECEAE4]">
                                          {candidate.label}
                                        </h4>
                                        <span
                                          title={confidenceBand(candidate.confidence).description}
                                          className={`px-2 py-0.5 rounded border text-[10px] font-mono font-semibold ${getConfidenceBadgeClass(
                                            candidate.confidence
                                          )}`}
                                        >
                                          {confidenceBand(candidate.confidence).label} · ~
                                          {candidate.confidence}% est. confidence
                                        </span>
                                        {isSelected && (
                                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#D97757]/15 border border-[#D97757]/50 text-[10px] font-mono text-[#D97757]">
                                            <Check className="w-2.5 h-2.5" />
                                            Selected for Dossier
                                          </span>
                                        )}
                                      </div>
                                      {candidate.subjectDescription && (
                                        <p className="text-[11px] font-mono text-[#A6A29A]">
                                          {candidate.subjectDescription}
                                        </p>
                                      )}
                                      <p className="text-xs text-[#C8C4BC] leading-relaxed">
                                        {candidate.summary || 'Corroborated public-footprint cluster.'}
                                      </p>
                                      <p className="text-[11px] text-[#A6A29A] leading-relaxed">
                                        Why ~{candidate.confidence}%: {candidate.sources.length} linked source(s), {candidate.signals.length} signal(s)
                                        {candidate.signals.length ? ` (${candidate.signals.slice(0,3).map((x)=>x.type.replaceAll('_',' ')).join(', ')})` : ''}
                                        {candidate.confidence < 65 ? '. Below high confidence — corroborate with another identifier before relying on this cluster.' : '. Still an estimate; verify signals before relying on it.'}
                                      </p>
                                    </div>
                                  </div>

                                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                                    <button
                                      type="button"
                                      data-testid={`select-candidate-${candidate.id}`}
                                      onClick={() =>
                                        setSelectedCandidateId(isSelected ? null : candidate.id)
                                      }
                                      className={`px-2.5 py-1.5 rounded border text-[11px] font-mono cursor-pointer transition-colors ${
                                        isSelected
                                          ? 'bg-[#D97757] text-[#141311] border-[#D97757] font-semibold'
                                          : 'bg-[#141311] hover:bg-[#2A2824] text-[#ECEAE4] border-[#312F2B]'
                                      }`}
                                    >
                                      {isSelected ? 'Selected' : 'Select for Dossier'}
                                    </button>
                                    <button
                                      type="button"
                                      data-testid={`export-candidate-${candidate.id}`}
                                      onClick={() => handleExportPdf(candidate)}
                                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-[#141311] hover:bg-[#2A2824] border border-[#312F2B] text-[11px] font-mono text-[#ECEAE4] cursor-pointer"
                                    >
                                      <FileDown className="w-3 h-3 text-[#D97757]" />
                                      <span>Export Dossier</span>
                                    </button>
                                  </div>
                                </div>

                                {(candidate.roles.length > 0 ||
                                  candidate.locations.length > 0 ||
                                  candidate.usernames.length > 0) && (
                                  <div className="flex flex-wrap gap-3 text-[11px] text-[#A6A29A]">
                                    {candidate.roles.length > 0 && (
                                      <span className="inline-flex items-center gap-1">
                                        <Briefcase className="w-3 h-3 text-[#8E8A82]" />
                                        {candidate.roles.join(' · ')}
                                      </span>
                                    )}
                                    {candidate.locations.length > 0 && (
                                      <span className="inline-flex items-center gap-1">
                                        <MapPin className="w-3 h-3 text-[#8E8A82]" />
                                        {candidate.locations.join(' · ')}
                                      </span>
                                    )}
                                    {candidate.usernames.length > 0 && (
                                      <span className="inline-flex items-center gap-1 font-mono">
                                        <AtSign className="w-3 h-3 text-[#8E8A82]" />
                                        {candidate.usernames.join(' · ')}
                                      </span>
                                    )}
                                  </div>
                                )}

                                {/* Color-coded signal pills + quick follow-up pivot buttons */}
                                {candidate.signals.length > 0 && (
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    {candidate.signals.map((sig, idx) => {
                                      const style = SIGNAL_STYLES[sig.type] || SIGNAL_STYLES.name_only;
                                      return (
                                        <span
                                          key={`${sig.type}-${sig.value}-${idx}`}
                                          className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded border text-[10px] font-mono ${style.className}`}
                                          title={`Weight: ${sig.weight.toFixed(2)}`}
                                        >
                                          <span className="font-semibold">{style.label}</span>
                                          <span className="opacity-80">{sig.value}</span>
                                          <span className="opacity-60">
                                            ({Math.round(sig.weight * 100)}%)
                                          </span>
                                        </span>
                                      );
                                    })}
                                  </div>
                                )}

                                {(candidate.usernames.length > 0 ||
                                  candidate.signals.some((s) => s.type === 'domain_match')) && (
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    {candidate.usernames.slice(0, 3).map((handle) => {
                                      const clean = handle.replace(/^@+/, '');
                                      const busy = pivotingKey === `handle:${clean}`;
                                      return (
                                        <button
                                          key={`pivot-handle-${candidate.id}-${clean}`}
                                          type="button"
                                          disabled={busy}
                                          onClick={() => void handlePivotHandle(clean)}
                                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#141311] hover:bg-[#2A2824] border border-sky-500/30 text-[10px] font-mono text-sky-300 cursor-pointer disabled:opacity-50"
                                        >
                                          <AtSign className="w-2.5 h-2.5" />
                                          <span>{busy ? 'Pivoting…' : `Pivot Handle @${clean}`}</span>
                                        </button>
                                      );
                                    })}
                                    {Array.from(
                                      new Set(
                                        candidate.signals
                                          .filter((s) => s.type === 'domain_match')
                                          .map((s) => s.value.trim())
                                          .filter(Boolean)
                                      )
                                    )
                                      .slice(0, 2)
                                      .map((dom) => {
                                        const busy = pivotingKey === `domain:${dom}`;
                                        return (
                                          <button
                                            key={`pivot-domain-${candidate.id}-${dom}`}
                                            type="button"
                                            disabled={busy}
                                            onClick={() => void handlePivotDomain(dom)}
                                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#141311] hover:bg-[#2A2824] border border-indigo-500/30 text-[10px] font-mono text-indigo-300 cursor-pointer disabled:opacity-50"
                                          >
                                            <Globe className="w-2.5 h-2.5" />
                                            <span>{busy ? 'Pivoting…' : `Pivot Domain ${dom}`}</span>
                                          </button>
                                        );
                                      })}
                                  </div>
                                )}

                                {/* Expandable linked sources toggle */}
                                <div className="pt-2 border-t border-[#2E2C27]">
                                  <button
                                    type="button"
                                    onClick={() => toggleCandidateExpanded(candidate.id)}
                                    className="inline-flex items-center gap-1.5 text-[11px] font-mono text-[#A6A29A] hover:text-[#ECEAE4] cursor-pointer"
                                  >
                                    {isExpanded ? (
                                      <ChevronDown className="w-3.5 h-3.5 text-[#D97757]" />
                                    ) : (
                                      <ChevronRight className="w-3.5 h-3.5 text-[#D97757]" />
                                    )}
                                    <span>
                                      {isExpanded ? 'Hide' : 'Show'} linked sources (
                                      {candidate.sources.length})
                                    </span>
                                  </button>
                                </div>
                              </div>

                              {isExpanded && (
                                <ul className="border-t border-[#2E2C27] bg-[#141311]/70 divide-y divide-[#2A2824]">
                                  {filterAndSortEvidence(candidate.sources, {
                                      query: evidenceQuery,
                                      category: evidenceCategory,
                                      dateRange: evidenceDateRange,
                                      showHidden: showHiddenSources,
                                      hiddenUrlSet,
                                      pinnedUrlSet,
                                      focus: evidenceFocus,
                                      hitMetaByUrl,
                                    }).map((src, idx) => {
                                      const urlKey = normalizeSourceUrlKey(src.url);
                                      const isHidden = hiddenUrlSet.has(urlKey);
                                      const isPinned = pinnedUrlSet.has(urlKey);
                                      return (
                                        <li
                                          key={`${candidate.id}-src-${idx}`}
                                          className={`px-4 py-3 space-y-0.5 ${isHidden ? 'opacity-50' : ''} ${isPinned ? 'bg-[#D97757]/5 border-l-2 border-l-[#D97757]' : ''}`}
                                        >
                                          <div className="flex flex-wrap items-center justify-between gap-2">
                                            <div className="text-[10px] font-mono text-[#8E8A82]">
                                              {src.domain}
                                              {isPinned && (
                                                <span className="ml-2 text-[#D97757]">PINNED</span>
                                              )}
                                              {isHidden && (
                                                <span className="ml-2 text-amber-300">HIDDEN</span>
                                              )}
                                            </div>
                                            <div className="flex items-center gap-1.5">
                                              <button
                                                type="button"
                                                onClick={() => handleTogglePinSource(src.url)}
                                                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[9.5px] font-mono cursor-pointer ${
                                                  isPinned
                                                    ? 'bg-[#D97757]/20 border-[#D97757]/50 text-[#D97757]'
                                                    : 'bg-[#1A1917] border-[#2E2C27] text-[#8E8A82] hover:text-[#ECEAE4]'
                                                }`}
                                                title={isPinned ? 'Unpin source' : 'Pin key source to top'}
                                              >
                                                <Pin className="w-2.5 h-2.5" />
                                                <span>{isPinned ? 'Pinned' : 'Pin'}</span>
                                              </button>
                                              <button
                                                type="button"
                                                onClick={() => handleToggleHideSource(src.url)}
                                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border bg-[#1A1917] border-[#2E2C27] text-[9.5px] font-mono text-[#8E8A82] hover:text-[#ECEAE4] cursor-pointer"
                                                title={isHidden ? 'Restore hidden source' : 'Hide noisy source from view and exports'}
                                              >
                                                {isHidden ? (
                                                  <>
                                                    <Eye className="w-2.5 h-2.5" />
                                                    <span>Restore</span>
                                                  </>
                                                ) : (
                                                  <>
                                                    <EyeOff className="w-2.5 h-2.5" />
                                                    <span>Hide</span>
                                                  </>
                                                )}
                                              </button>
                                            </div>
                                          </div>
                                          <a
                                            href={src.url}
                                            target="_blank"
                                            rel="noreferrer"
                                            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#ECEAE4] hover:text-[#D97757]"
                                          >
                                            <span>{src.title}</span>
                                            <ExternalLink className="w-3 h-3 opacity-70 shrink-0" />
                                          </a>
                                          <div className="text-[10px] font-mono text-[#8E8A82] truncate">
                                            {src.url}
                                          </div>
                                          {src.snippet && (
                                            <p className="text-xs text-[#B8B4AC] leading-relaxed">
                                              {src.snippet}
                                            </p>
                                          )}
                                        </li>
                                      );
                                    })}
                                </ul>
                              )}
                            </article>
                          );
                        })}
                      </div>
                    )}

                    {/* Collapsible Unassigned / Ambiguous Sources */}
                    <div
                      data-testid="unassigned-sources-section"
                      className="rounded-md bg-[#1A1917] border border-[#2A2824] overflow-hidden"
                    >
                      <button
                        type="button"
                        onClick={() => setUnassignedExpanded((prev) => !prev)}
                        className="w-full px-4 py-3 bg-[#141311] flex items-center justify-between text-left cursor-pointer hover:bg-[#1E1C19] transition-colors"
                      >
                        <span className="inline-flex items-center gap-2 text-xs font-mono uppercase tracking-wider text-[#C8C4BC]">
                          {unassignedExpanded ? (
                            <ChevronDown className="w-3.5 h-3.5 text-[#D97757]" />
                          ) : (
                            <ChevronRight className="w-3.5 h-3.5 text-[#D97757]" />
                          )}
                          Unassigned / Ambiguous Sources ({unassignedSources.length})
                        </span>
                        <span className="text-[10px] font-mono text-[#8E8A82]">
                          No corroborating cluster signals
                        </span>
                      </button>

                      {unassignedExpanded && (
                        unassignedSources.length === 0 ? (
                          <div className="p-4 text-xs text-[#8E8A82]">
                            All retrieved sources were assigned to candidate clusters.
                          </div>
                        ) : (
                          <ul className="divide-y divide-[#2A2824]">
                            {filterAndSortEvidence(unassignedSources, {
                                query: evidenceQuery,
                                category: evidenceCategory,
                                dateRange: evidenceDateRange,
                                showHidden: showHiddenSources,
                                hiddenUrlSet,
                                pinnedUrlSet,
                                focus: evidenceFocus,
                                hitMetaByUrl,
                              }).map((src, idx) => {
                                const urlKey = normalizeSourceUrlKey(src.url);
                                const isHidden = hiddenUrlSet.has(urlKey);
                                const isPinned = pinnedUrlSet.has(urlKey);
                                return (
                                  <li
                                    key={`unassigned-${idx}`}
                                    className={`p-4 space-y-1 ${isHidden ? 'opacity-50' : ''} ${isPinned ? 'bg-[#D97757]/5 border-l-2 border-l-[#D97757]' : ''}`}
                                  >
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <div className="text-[10px] font-mono text-[#8E8A82]">
                                        {src.domain}
                                        {isPinned && <span className="ml-2 text-[#D97757]">PINNED</span>}
                                        {isHidden && <span className="ml-2 text-amber-300">HIDDEN</span>}
                                      </div>
                                      <div className="flex items-center gap-1.5">
                                        <button
                                          type="button"
                                          onClick={() => handleTogglePinSource(src.url)}
                                          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[9.5px] font-mono cursor-pointer ${
                                            isPinned
                                              ? 'bg-[#D97757]/20 border-[#D97757]/50 text-[#D97757]'
                                              : 'bg-[#141311] border-[#2E2C27] text-[#8E8A82] hover:text-[#ECEAE4]'
                                          }`}
                                        >
                                          <Pin className="w-2.5 h-2.5" />
                                          <span>{isPinned ? 'Pinned' : 'Pin'}</span>
                                        </button>
                                        <button
                                          type="button"
                                          onClick={() => handleToggleHideSource(src.url)}
                                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border bg-[#141311] border-[#2E2C27] text-[9.5px] font-mono text-[#8E8A82] hover:text-[#ECEAE4] cursor-pointer"
                                        >
                                          {isHidden ? (
                                            <>
                                              <Eye className="w-2.5 h-2.5" />
                                              <span>Restore</span>
                                            </>
                                          ) : (
                                            <>
                                              <EyeOff className="w-2.5 h-2.5" />
                                              <span>Hide</span>
                                            </>
                                          )}
                                        </button>
                                      </div>
                                    </div>
                                    <a
                                      href={src.url}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="inline-flex items-center gap-1.5 text-sm font-medium text-[#ECEAE4] hover:text-[#D97757]"
                                    >
                                      <span>{src.title}</span>
                                      <ExternalLink className="w-3.5 h-3.5 shrink-0 opacity-70" />
                                    </a>
                                    <div className="text-[11px] font-mono text-[#8E8A82] truncate">
                                      {src.url}
                                    </div>
                                    {src.snippet && (
                                      <p className="text-xs text-[#B8B4AC] leading-relaxed">
                                        {src.snippet}
                                      </p>
                                    )}
                                  </li>
                                );
                              })}
                          </ul>
                        )
                      )}
                    </div>
                  </div>
                )}

                {/* Fallback raw hits list when disambiguation payload is absent */}
                {!hasDisambiguation && (
                  <div className="rounded-md bg-[#22211E] border border-[#312F2B] overflow-hidden">
                    <div className="px-4 py-3 bg-[#141311] border-b border-[#2A2824] flex items-center justify-between">
                      <h3 className="text-xs font-mono uppercase tracking-wider text-[#ECEAE4]">
                        Matched URLs &amp; Search Hits ({result.hits.length})
                      </h3>
                      <span className="text-[10px] font-mono text-[#8E8A82]">
                        Grounded citations &amp; multi-engine results
                      </span>
                    </div>

                    {result.hits.length === 0 ? (
                      <div className="p-6 text-center text-xs text-[#8E8A82]">
                        No live URLs were returned for this query. Check your search provider keys in Settings or broaden your seed identifiers.
                      </div>
                    ) : (
                      <ul className="divide-y divide-[#2E2C27]">
                        {result.hits.map((hit) => (
                          <li
                            key={hit.id}
                            className="p-4 hover:bg-[#262521] transition-colors space-y-1"
                          >
                            <div className="flex flex-wrap items-center gap-2 text-[10px] font-mono text-[#8E8A82]">
                              <span className="text-[#D97757] uppercase">{hit.platform}</span>
                              <span>·</span>
                              <span>{hit.domain}</span>
                              <span>·</span>
                              <span>{hit.engine}</span>
                              {hit.isGrounded && (
                                <>
                                  <span>·</span>
                                  <span className="text-emerald-400">GROUNDED</span>
                                </>
                              )}
                            </div>
                            <a
                              href={hit.url}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1.5 text-sm font-medium text-[#ECEAE4] hover:text-[#D97757] transition-colors"
                            >
                              <span>{hit.title}</span>
                              <ExternalLink className="w-3.5 h-3.5 shrink-0 opacity-70" />
                            </a>
                            <div className="text-[11px] font-mono text-[#8E8A82] truncate">
                              {hit.url}
                            </div>
                            {hit.snippet && (
                              <p className="text-xs text-[#B8B4AC] leading-relaxed">
                                {hit.snippet}
                              </p>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}
              </section>
            ) : (
              <section
                data-testid="person-trace-empty-state"
                className="rounded-lg bg-[#141311] border border-[#2A2824] p-6 grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs"
              >
                <div className="space-y-1">
                  <div className="font-mono text-[10px] uppercase tracking-wider text-[#D97757]">
                    Multi-Engine Search
                  </div>
                  <p className="text-[#A6A29A]">
                    Queries SearXNG, SerpApi, Serper, DuckDuckGo, and Reddit simultaneously from one seed form.
                  </p>
                </div>
                <div className="space-y-1">
                  <div className="font-mono text-[10px] uppercase tracking-wider text-[#D97757]">
                    Entity Disambiguation
                  </div>
                  <p className="text-[#A6A29A]">
                    Clusters hits into confidence-scored candidate profiles using email, handle, domain, role, location, and avatar dHash signals.
                  </p>
                </div>
                <div className="space-y-1">
                  <div className="font-mono text-[10px] uppercase tracking-wider text-[#D97757]">
                    Dossier Export
                  </div>
                  <p className="text-[#A6A29A]">
                    Exports the selected candidate profile, signal breakdown, and verified source URLs to PDF (jsPDF) or ZIP (JSZip).
                  </p>
                </div>
              </section>
            )}
          </div>
        </main>
      </div>

      <StudioFooter
        onOpenShortcuts={() => setShortcutsOpen(true)}
        totalHits={result?.hits.length}
        hasPhoto={Boolean(photoMeta || result?.dHashStatus.hasPhoto)}
        dHashHex={result?.dHashStatus.dHashHex || photoMeta?.dHash64 || null}
      />

      <SettingsDrawer
        isOpen={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        searxngUrl={searxngUrl}
        onChangeSearxngUrl={updateSearxngUrl}
      />

      <CompareSubjectsModal
        isOpen={compareModalOpen}
        onClose={() => setCompareModalOpen(false)}
        history={history}
        initialLeftId={result?.id}
      />

      <KeyboardShortcutsModal
        isOpen={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
      />
    </div>
  );
}
