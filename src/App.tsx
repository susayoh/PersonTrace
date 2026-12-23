import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  Clock,
  Database,
  ExternalLink,
  FileDown,
  Globe,
  History,
  ImagePlus,
  Loader2,
  Mail,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings,
  Sparkles,
  Trash2,
  User,
  AtSign,
  X,
} from 'lucide-react';
import { BrandLogoMark } from './components/StartupSplashScreen';
import { SettingsDrawer } from './components/SettingsDrawer';
import { KeyboardShortcutsModal } from './components/KeyboardShortcutsModal';
import { StudioFooter } from './components/workspace/StudioFooter';
import { SourceDistributionChart } from './components/SourceDistributionChart';
import type {
  HybridSearchMode,
  PersonSeedInput,
  PersonTraceHistoryRecord,
  PersonTraceResultBundle,
} from './types/persontrace';
import {
  computeImageDataUrlDHash64,
} from './utils/searchPrep';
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

  const handleExportPdf = () => {
    if (!result) return;
    const filename = exportPersonTracePdf(result);
    setExportNotice(`Exported ${filename}`);
  };

  const handleExportZip = async () => {
    if (!result) return;
    const filename = await exportPersonTraceZip(result);
    setExportNotice(`Exported ${filename}`);
  };

  const handleRestoreHistory = (rec: PersonTraceHistoryRecord) => {
    setFullName(rec.result.seed.fullName || '');
    setAlias(rec.result.seed.alias || '');
    setEmail(rec.result.seed.email || '');
    setDomain(rec.result.seed.domain || '');
    setMode(rec.result.mode);
    setResult(rec.result);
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

          <div className="flex items-center gap-2.5 min-w-0">
            <BrandLogoMark size={24} spin={isSearching} />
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
            onClick={handleExportPdf}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-[#22211E] hover:bg-[#2C2A26] border border-[#312F2B] text-xs font-mono text-[#ECEAE4] disabled:opacity-40 cursor-pointer transition-colors"
            title="Export Subject Dossier as PDF (jsPDF)"
          >
            <FileDown className="w-3.5 h-3.5 text-[#D97757]" />
            <span className="hidden md:inline">Export PDF</span>
          </button>

          <button
            type="button"
            data-testid="export-dossier-zip-btn"
            disabled={!result}
            onClick={() => void handleExportZip()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded bg-[#22211E] hover:bg-[#2C2A26] border border-[#312F2B] text-xs font-mono text-[#ECEAE4] disabled:opacity-40 cursor-pointer transition-colors"
            title="Export Subject Dossier Bundle as ZIP (JSZip)"
          >
            <Archive className="w-3.5 h-3.5 text-emerald-400" />
            <span className="hidden md:inline">Export ZIP</span>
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
                    Combine any public identifier below with an optional profile photo for 64-bit dHash caching and multi-engine grounding.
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
                <div className="px-3 py-2 rounded bg-emerald-950/30 border border-emerald-500/40 text-xs font-mono text-emerald-300">
                  {exportNotice}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <span className="text-[11px] font-mono text-[#8E8A82]">
                  Pipeline: SearXNG / SerpApi / Serper + gemini-2.5-flash Grounding + Two-Tier dHash Cache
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
                      {result.hits.length} hits · {result.elapsedMs}ms · {result.mode}
                    </div>
                  </div>
                </div>

                {/* Synthesis & D3 Source Chart */}
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                  <div className="lg:col-span-2 p-4 rounded-md bg-[#22211E] border border-[#312F2B] space-y-2.5">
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

                  <SourceDistributionChart hits={result.hits} />
                </div>

                {/* Raw Search & Grounding Hits */}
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
                    64-Bit dHash &amp; Cache
                  </div>
                  <p className="text-[#A6A29A]">
                    Computes perceptual hashes client-side and checks IndexedDB + persistent server cache before querying.
                  </p>
                </div>
                <div className="space-y-1">
                  <div className="font-mono text-[10px] uppercase tracking-wider text-[#D97757]">
                    Dossier Export
                  </div>
                  <p className="text-[#A6A29A]">
                    Exports matched URLs, grounded synthesis, dHash telemetry, and uploaded photos to PDF (jsPDF) or ZIP (JSZip).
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
