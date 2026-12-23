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
  Search,
  Settings,
  Sparkles,
  Trash2,
  User,
  Users,
  X,
} from 'lucide-react';
import { SettingsDrawer } from './components/SettingsDrawer';
import { KeyboardShortcutsModal } from './components/KeyboardShortcutsModal';
import { StudioFooter } from './components/workspace/StudioFooter';
import { SourceDistributionChart } from './components/SourceDistributionChart';
import { ChronologyTimelineChart } from './components/ChronologyTimelineChart';
import { EntityGraphChart } from './components/EntityGraphChart';
import { IdentifierPivotPanel } from './components/IdentifierPivotPanel';
import { SnapshotDiffPanel } from './components/SnapshotDiffPanel';
import type {
  CandidateProfile,
  CaseSnapshot,
  DomainPivotResult,
  EntityMatchSignalType,
  HybridSearchMode,
  PersonSeedInput,
  PersonTraceHistoryRecord,
  PersonTraceResultBundle,
  SnapshotDiff,
  TimelineEvent,
  UsernamePivotHit,
} from './types/persontrace';
import { buildEntityGraph } from './utils/entityGraphBuilder';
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
  name_only: {
    label: 'name_only',
    className: 'bg-[#141311] border-[#3E3B36] text-[#A6A29A]',
  },
};

function getConfidenceBadgeClass(confidence: number): string {
  if (confidence >= 75) {
    return 'bg-emerald-950/60 border-emerald-500/40 text-emerald-300';
  }
  if (confidence >= 45) {
    return 'bg-amber-950/60 border-amber-500/40 text-amber-300';
  }
  return 'bg-[#141311] border-[#3E3B36] text-[#C8C4BC]';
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
  const [searchError, setSearchError] = useState<string | null>(null);
  const [result, setResult] = useState<PersonTraceResultBundle | null>(null);
  const [selectedCandidateId, setSelectedCandidateId] = useState<string | null>(null);
  const [expandedCandidateIds, setExpandedCandidateIds] = useState<Set<string>>(new Set());
  const [unassignedExpanded, setUnassignedExpanded] = useState(false);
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

  const updateSearxngUrl = useCallback((url: string) => {
    setSearxngUrl(url);
    try {
      if (url) localStorage.setItem(SEARXNG_STORAGE_KEY, url);
      else localStorage.removeItem(SEARXNG_STORAGE_KEY);
    } catch {
      // ignore
    }
  }, []);

  const filteredHistory = useMemo(() => {
    const q = historyFilter.trim().toLowerCase();
    if (!q) return history;
    return history.filter((item) => item.label.toLowerCase().includes(q));
  }, [history, historyFilter]);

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

  const entityGraphData = useMemo(() => {
    if (!result) return { nodes: [], edges: [] };
    const seedLabel = buildSeedDisplayLabel(result.seed);
    return buildEntityGraph(seedLabel, sortedCandidates, result.pivots);
  }, [result, sortedCandidates]);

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
      setResult((prev) => {
        if (!prev) return prev;
        const existingPivots = prev.pivots || { usernames: [], timelineEvents: [] };
        const mergedMap = new Map<string, UsernamePivotHit>();
        for (const u of existingPivots.usernames) {
          mergedMap.set(`${u.platform.toLowerCase()}|${u.handle.toLowerCase()}`, u);
        }
        for (const u of incomingHits) {
          mergedMap.set(`${u.platform.toLowerCase()}|${u.handle.toLowerCase()}`, u);
        }
        const mergedEvents: TimelineEvent[] = [...existingPivots.timelineEvents];
        const seenEventKeys = new Set(
          mergedEvents.map((e) => `${e.date}|${e.sourceUrl.trim().toLowerCase().replace(/\/+$/, '')}`)
        );
        for (const hit of incomingHits) {
          if (hit.status !== 'found' || !hit.createdAt) continue;
          const iso = hit.createdAt.slice(0, 10);
          if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) continue;
          const key = `${iso}|${hit.url.trim().toLowerCase().replace(/\/+$/, '')}`;
          if (seenEventKeys.has(key)) continue;
          seenEventKeys.add(key);
          mergedEvents.push({
            id: `tl_pivot_${mergedEvents.length + 1}_${iso.replace(/-/g, '')}`,
            date: iso,
            precision: 'day',
            category: 'account_created',
            label: `${hit.platform} account created (@${hit.handle})`,
            sourceUrl: hit.url,
            confidence: 90,
          });
        }
        mergedEvents.sort((a, b) => a.date.localeCompare(b.date));
        return {
          ...prev,
          pivots: {
            ...existingPivots,
            usernames: Array.from(mergedMap.values()),
            timelineEvents: mergedEvents,
          },
        };
      });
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
      setResult((prev) => {
        if (!prev) return prev;
        const existingPivots = prev.pivots || { usernames: [], timelineEvents: [] };
        const mergedEvents: TimelineEvent[] = [...existingPivots.timelineEvents];
        if (data.rdapCreatedAt) {
          const iso = data.rdapCreatedAt.slice(0, 10);
          const url = `https://${data.domain}`;
          const key = `${iso}|${url.toLowerCase()}`;
          if (
            /^\d{4}-\d{2}-\d{2}$/.test(iso) &&
            !mergedEvents.some(
              (e) => `${e.date}|${e.sourceUrl.trim().toLowerCase().replace(/\/+$/, '')}` === key
            )
          ) {
            mergedEvents.push({
              id: `tl_dom_${mergedEvents.length + 1}_${iso.replace(/-/g, '')}`,
              date: iso,
              precision: 'day',
              category: 'domain_registered',
              label: `Domain registered: ${data.domain}${data.rdapRegistrar ? ` (${data.rdapRegistrar})` : ''}`,
              sourceUrl: url,
              confidence: 92,
            });
            mergedEvents.sort((a, b) => a.date.localeCompare(b.date));
          }
        }
        return {
          ...prev,
          pivots: {
            ...existingPivots,
            domain: data,
            timelineEvents: mergedEvents,
          },
        };
      });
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

      setIsSearching(true);
      try {
        const resp = await fetch('/api/search/person-trace', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            seed,
            mode,
            localCacheHit: Boolean(photoMeta?.localCacheHit),
            localHammingDistance: photoMeta?.localHammingDistance ?? null,
            clientSearxngUrl: searxngUrl || undefined,
          }),
        });
        const data = (await resp.json()) as PersonTraceResultBundle & { error?: string };
        if (!resp.ok || data.error) {
          throw new Error(data.error || 'Trace request failed.');
        }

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
        setSearchError(err instanceof Error ? err.message : 'Unable to complete trace.');
      } finally {
        setIsSearching(false);
      }
    },
    [alias, domain, email, fullName, isSearching, mode, photoDataUrl, photoMeta, searxngUrl]
  );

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

  const handleExportPdf = (candidateOverride?: CandidateProfile) => {
    if (!result) return;
    const targetCandidate = candidateOverride || selectedCandidate;
    const filename = exportPersonTracePdf(result, targetCandidate, activeSnapshotDiff);
    setExportNotice(
      targetCandidate
        ? `Exported ${filename} (focused on ${targetCandidate.label})`
        : `Exported ${filename}`
    );
  };

  const handleExportZip = async (candidateOverride?: CandidateProfile) => {
    if (!result) return;
    const targetCandidate = candidateOverride || selectedCandidate;
    const filename = await exportPersonTraceZip(result, targetCandidate, activeSnapshotDiff);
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
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider text-[#A6A29A]">
                  <History className="w-3.5 h-3.5 text-[#D97757]" />
                  Recent Traces
                </span>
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
              <input
                type="search"
                value={historyFilter}
                onChange={(e) => setHistoryFilter(e.target.value)}
                placeholder="Filter traces…"
                className="w-full px-2.5 py-1.5 rounded bg-[#1A1917] border border-[#312F2B] text-xs text-[#ECEAE4] placeholder-[#6E6A63] focus:outline-none focus:border-[#D97757]"
              />
            </div>

            <div className="flex-1 overflow-y-auto p-2 space-y-1.5">
              {filteredHistory.length === 0 ? (
                <p className="px-2 py-6 text-center text-xs text-[#6E6A63]">
                  No saved traces yet. Run a seed lookup to populate history.
                </p>
              ) : (
                filteredHistory.map((item) => (
                  <div
                    key={item.id}
                    className="group p-2.5 rounded bg-[#1A1917] hover:bg-[#22211E] border border-[#2A2824] flex items-start justify-between gap-2 cursor-pointer"
                    onClick={() => handleRestoreHistory(item)}
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-[#ECEAE4] truncate">
                        {item.label}
                      </div>
                      <div className="text-[10px] font-mono text-[#8E8A82] mt-0.5 flex items-center gap-1.5">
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
                ))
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
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-lg font-serif font-semibold text-[#ECEAE4]">
                    Public-Footprint Seed Input
                  </h2>
                  <p className="text-xs text-[#A6A29A] mt-0.5">
                    Combine any public identifier below with an optional profile photo for 64-bit dHash caching, multi-engine grounding, and entity disambiguation.
                  </p>
                </div>

                <div className="inline-flex rounded bg-[#141311] border border-[#2A2824] p-0.5 text-[11px] font-mono">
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
                  Pipeline: SearXNG / SerpApi / Serper + gemini-2.5-flash Grounding &amp; Disambiguation
                </span>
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
            </form>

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

                {activeSnapshotDiff && (
                  <SnapshotDiffPanel
                    diff={activeSnapshotDiff}
                    onDismiss={() => setCompareSnapshotId('')}
                  />
                )}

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
                  <h3 className="text-base font-serif font-semibold text-[#ECEAE4]">
                    {result.likelyIdentity}
                  </h3>
                  <p className="text-sm text-[#C8C4BC] leading-relaxed whitespace-pre-line">
                    {result.summary}
                  </p>
                  {result.queriesExecuted.length > 0 && (
                    <div className="pt-2 border-t border-[#2E2C27] flex flex-wrap gap-1.5">
                      {result.queriesExecuted.map((q) => (
                        <code
                          key={q}
                          className="px-2 py-0.5 rounded bg-[#141311] border border-[#2A2824] text-[10px] font-mono text-[#A6A29A]"
                        >
                          {q}
                        </code>
                      ))}
                    </div>
                  )}
                </div>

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
                                  <div className="space-y-1 min-w-0 flex-1">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <h4 className="text-sm font-serif font-semibold text-[#ECEAE4]">
                                        {candidate.label}
                                      </h4>
                                      <span
                                        className={`px-2 py-0.5 rounded border text-[10px] font-mono font-semibold ${getConfidenceBadgeClass(
                                          candidate.confidence
                                        )}`}
                                      >
                                        {candidate.confidence}% confidence
                                      </span>
                                      {isSelected && (
                                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#D97757]/15 border border-[#D97757]/50 text-[10px] font-mono text-[#D97757]">
                                          <Check className="w-2.5 h-2.5" />
                                          Selected for Dossier
                                        </span>
                                      )}
                                    </div>
                                    <p className="text-xs text-[#C8C4BC] leading-relaxed">
                                      {candidate.summary || 'Corroborated public-footprint cluster.'}
                                    </p>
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
                                  {candidate.sources.map((src, idx) => (
                                    <li
                                      key={`${candidate.id}-src-${idx}`}
                                      className="px-4 py-3 space-y-0.5"
                                    >
                                      <div className="text-[10px] font-mono text-[#8E8A82]">
                                        {src.domain}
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
                                  ))}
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
                            {unassignedSources.map((src, idx) => (
                              <li key={`unassigned-${idx}`} className="p-4 space-y-1">
                                <div className="text-[10px] font-mono text-[#8E8A82]">
                                  {src.domain}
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
                            ))}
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

      <KeyboardShortcutsModal
        isOpen={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
      />
    </div>
  );
}
