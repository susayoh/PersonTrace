import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Database,
  Globe,
  Loader2,
  Lock,
  RefreshCw,
  Settings,
  X,
  XCircle,
} from 'lucide-react';
import type { CacheImportMode, CacheStatusResponse } from '../types/cache';
import { SettingsCachePanel } from './settings/SettingsCachePanel';
import { SettingsDossierSection } from './settings/SettingsDossierSection';
import { SettingsGlobalSafeModeCard } from './settings/SettingsGlobalSafeModeCard';
import { useGlobalSafeMode } from '../utils/safeModeStore';
import { APP_VERSION_META } from '../utils/appVersionMeta';

export interface SettingsDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  searxngUrl: string;
  onChangeSearxngUrl: (url: string) => void;
}

type SettingsTab = 'general' | 'cache' | 'dossier';

const SEARXNG_URL_PLACEHOLDER = 'https://searx.example.com';

interface ServerConfigStatus {
  hasServerSerpApiKey?: boolean;
  hasServerSerperKey?: boolean;
  hasServerSearxngUrl?: boolean;
  searxngConfigured?: boolean;
  hasGeminiKey?: boolean;
  searxngUrl?: string;
}

export const SettingsDrawer: React.FC<SettingsDrawerProps> = ({
  isOpen,
  onClose,
  searxngUrl,
  onChangeSearxngUrl,
}) => {
  const [activeTab, setActiveTab] = useState<SettingsTab>('general');
  const [globalSafeMode, setGlobalSafeMode] = useGlobalSafeMode();
  const [serverStatus, setServerStatus] = useState<ServerConfigStatus | null>(null);
  const [searxngDraft, setSearxngDraft] = useState(searxngUrl);
  const [searxngTestState, setSearxngTestState] = useState<{
    busy: boolean;
    ok?: boolean;
    message?: string;
  }>({ busy: false });
  const [healthState, setHealthState] = useState<{
    busy: boolean;
    checkedAt?: string;
    totalElapsedMs?: number;
    checks: Array<{
      id: string;
      label: string;
      status: 'ok' | 'unconfigured' | 'error';
      latencyMs: number;
      detail: string;
    }>;
  }>({ busy: false, checks: [] });

  const [cacheStatus, setCacheStatus] = useState<CacheStatusResponse | null>(null);
  const [cacheImportMode, setCacheImportMode] = useState<CacheImportMode>('merge');
  const [cacheActionNotice, setCacheActionNotice] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [isCacheBusy, setIsCacheBusy] = useState(false);
  const cacheFileInputRef = useRef<HTMLInputElement | null>(null);

  const activeAutoSearxngUrl = serverStatus?.searxngUrl || '';

  useEffect(() => {
    setSearxngDraft(searxngUrl);
  }, [searxngUrl]);

  const refreshServerStatus = useCallback(async () => {
    try {
      const resp = await fetch('/api/config/status');
      if (resp.ok) {
        const data = (await resp.json()) as ServerConfigStatus;
        setServerStatus(data);
      }
    } catch {
      // ignore offline
    }
  }, []);

  const refreshCacheStatus = useCallback(async () => {
    try {
      const resp = await fetch('/api/cache/status');
      if (resp.ok) {
        const data = (await resp.json()) as CacheStatusResponse;
        setCacheStatus(data);
      }
    } catch {
      // ignore offline
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    void refreshServerStatus();
    void refreshCacheStatus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose, refreshCacheStatus, refreshServerStatus]);

  if (!isOpen) return null;

  const handleSaveAndTestSearxng = async () => {
    const clean = searxngDraft.trim();
    onChangeSearxngUrl(clean);
    setSearxngTestState({ busy: true });
    try {
      await fetch('/api/config/searxng', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ searxngUrl: clean }),
      });
      if (!clean) {
        setSearxngTestState({
          busy: false,
          ok: true,
          message: activeAutoSearxngUrl
            ? `Using server-configured SearXNG (${activeAutoSearxngUrl}).`
            : 'No SearXNG instance configured. Enter your own instance URL — queries are sent to it, so use one you trust.',
        });
        void refreshServerStatus();
        return;
      }
      const testResp = await fetch('/api/searxng/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ searxngUrl: clean }),
      });
      const testJson = (await testResp.json()) as {
        ok?: boolean;
        latencyMs?: number;
        resultCount?: number;
        error?: string;
      };
      if (testJson.ok) {
        setSearxngTestState({
          busy: false,
          ok: true,
          message: `Connected (${testJson.latencyMs ?? 0}ms · ${testJson.resultCount ?? 0} sample hits)`,
        });
      } else {
        setSearxngTestState({
          busy: false,
          ok: false,
          message: testJson.error || 'Could not reach SearXNG instance.',
        });
      }
      void refreshServerStatus();
    } catch {
      setSearxngTestState({
        busy: false,
        ok: false,
        message: 'Network error while testing SearXNG.',
      });
    }
  };

  const handleRunProviderHealth = async (probeLlm = true) => {
    setHealthState((prev) => ({ ...prev, busy: true }));
    try {
      const resp = await fetch('/api/health/providers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          clientSearxngUrl: searxngUrl || undefined,
          probeLlm,
        }),
      });
      if (!resp.ok) throw new Error('Health check failed');
      const data = (await resp.json()) as {
        checkedAt?: string;
        totalElapsedMs?: number;
        checks?: Array<{
          id: string;
          label: string;
          status: 'ok' | 'unconfigured' | 'error';
          latencyMs: number;
          detail: string;
        }>;
      };
      setHealthState({
        busy: false,
        checkedAt: data.checkedAt,
        totalElapsedMs: data.totalElapsedMs,
        checks: Array.isArray(data.checks) ? data.checks : [],
      });
    } catch {
      setHealthState((prev) => ({ ...prev, busy: false }));
    }
  };

  const handleExportCache = async () => {
    setIsCacheBusy(true);
    setCacheActionNotice(null);
    try {
      const resp = await fetch('/api/cache/export');
      if (!resp.ok) throw new Error('Export failed');
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `persontrace-cache-v${APP_VERSION_META.version}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setCacheActionNotice({ ok: true, message: 'Exported cache JSON bundle.' });
    } catch {
      setCacheActionNotice({ ok: false, message: 'Failed to export cache bundle.' });
    } finally {
      setIsCacheBusy(false);
    }
  };

  const handleImportCache = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsCacheBusy(true);
    setCacheActionNotice(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const resp = await fetch('/api/cache/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: cacheImportMode, bundle: parsed }),
      });
      const json = (await resp.json()) as {
        ok?: boolean;
        importedCount?: number;
        error?: string;
      };
      if (!resp.ok || !json.ok) {
        throw new Error(json.error || 'Import rejected');
      }
      setCacheActionNotice({
        ok: true,
        message: `Imported ${json.importedCount ?? 0} cache entries (${cacheImportMode} mode).`,
      });
      await refreshCacheStatus();
    } catch (err) {
      setCacheActionNotice({
        ok: false,
        message: err instanceof Error ? err.message : 'Invalid cache JSON file.',
      });
    } finally {
      setIsCacheBusy(false);
      e.target.value = '';
    }
  };

  const handlePurgeLegacy = async () => {
    setIsCacheBusy(true);
    setCacheActionNotice(null);
    try {
      const resp = await fetch('/api/cache/legacy', { method: 'DELETE' });
      const json = (await resp.json()) as { ok?: boolean; purgedCount?: number };
      setCacheActionNotice({
        ok: true,
        message: `Purged ${json.purgedCount ?? 0} legacy cache entries.`,
      });
      await refreshCacheStatus();
    } catch {
      setCacheActionNotice({ ok: false, message: 'Failed to purge legacy cache entries.' });
    } finally {
      setIsCacheBusy(false);
    }
  };

  const tabItems: Array<{ id: SettingsTab; label: string; icon: React.ReactNode }> = [
    { id: 'general', label: 'Providers & Safety', icon: <Globe className="w-3.5 h-3.5" /> },
    { id: 'cache', label: 'Two-Tier Cache', icon: <Database className="w-3.5 h-3.5" /> },
    { id: 'dossier', label: 'Admin Access', icon: <Lock className="w-3.5 h-3.5" /> },
  ];

  return (
    <div
      data-testid="settings-drawer"
      role="dialog"
      aria-modal="true"
      aria-label="Person Trace Settings"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-3xl max-h-[88vh] flex flex-col bg-[#1A1917] border border-[#312F2B] rounded-lg shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 bg-[#141311] border-b border-[#2A2824]">
          <div className="flex items-center gap-2.5">
            <Settings className="w-4 h-4 text-[#D97757]" />
            <div>
              <h2 className="text-sm font-semibold text-[#ECEAE4]">Person Trace Settings</h2>
              <p className="text-[11px] font-mono text-[#8E8A82]">
                Search providers, two-tier cache &amp; passcode-protected admin access
              </p>
            </div>
          </div>
          <button
            type="button"
            data-testid="close-settings-btn"
            onClick={onClose}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#22211E] hover:bg-[#2C2A26] border border-[#312F2B] text-xs font-mono text-[#A6A29A] hover:text-[#ECEAE4] cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
            <span>Close</span>
          </button>
        </div>

        <div className="flex items-center gap-1 px-5 py-2 bg-[#141311] border-b border-[#2A2824]">
          {tabItems.map((tab) => (
            <button
              key={tab.id}
              type="button"
              data-testid={`settings-tab-${tab.id}`}
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium transition-colors cursor-pointer ${
                activeTab === tab.id
                  ? 'bg-[#2A2824] text-[#ECEAE4] border border-[#3E3B36]'
                  : 'text-[#A6A29A] hover:text-[#ECEAE4] border border-transparent'
              }`}
            >
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          ))}
        </div>

        <div className="p-5 overflow-y-auto space-y-4">
          {activeTab === 'general' && (
            <>
              <div className="p-3.5 rounded-md bg-[#141311] border border-[#2A2824] space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-mono uppercase tracking-wider text-[#A6A29A]">
                    Server Provider Readiness
                  </span>
                  <button
                    type="button"
                    onClick={() => void refreshServerStatus()}
                    className="inline-flex items-center gap-1 text-[11px] font-mono text-[#A6A29A] hover:text-[#ECEAE4] cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" />
                    Refresh
                  </button>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] font-mono">
                  {[
                    { label: 'Gemini Grounding', ok: Boolean(serverStatus?.hasGeminiKey), impact: 'synthesis + disambiguation + photo traits' },
                    { label: 'SerpApi Lens', ok: Boolean(serverStatus?.hasServerSerpApiKey), impact: 'reverse-image results' },
                    { label: 'Serper.dev', ok: Boolean(serverStatus?.hasServerSerperKey), impact: 'Google web/Lens results' },
                    {
                      label: 'SearXNG', impact: 'web search queries',
                      ok: Boolean(
                        serverStatus?.searxngConfigured ||
                          serverStatus?.hasServerSearxngUrl ||
                          searxngUrl ||
                          serverStatus?.searxngUrl
                      ),
                    },
                  ].map((item) => (
                    <div
                      key={item.label}
                      className="flex items-center justify-between gap-2 px-2.5 py-2 rounded bg-[#1A1917] border border-[#312F2B]"
                    >
                      <span className="min-w-0"><span className="block text-[#C8C4BC] truncate">{item.label}</span><span className="block text-[9px] leading-snug text-[#8E8A82]">{item.ok ? 'ready' : `missing — affects ${item.impact}`}</span></span>
                      {item.ok ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      ) : (
                        <XCircle className="w-3.5 h-3.5 text-[#6E6A63] shrink-0" />
                      )}
                    </div>
                  ))}
                </div>
              </div>

              <div
                data-testid="provider-health-panel"
                className="p-3.5 rounded-md bg-[#141311] border border-[#2A2824] space-y-2.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider text-[#A6A29A]">
                    <Activity className="w-3.5 h-3.5 text-[#D97757]" />
                    Provider Speed &amp; Health Check
                  </span>
                  <button
                    type="button"
                    data-testid="run-provider-health-btn"
                    disabled={healthState.busy}
                    onClick={() => void handleRunProviderHealth(true)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#22211E] hover:bg-[#2C2A26] border border-[#312F2B] text-[10px] font-mono text-[#ECEAE4] cursor-pointer disabled:opacity-50"
                  >
                    {healthState.busy ? (
                      <Loader2 className="w-3 h-3 animate-spin text-[#D97757]" />
                    ) : (
                      <Activity className="w-3 h-3 text-[#D97757]" />
                    )}
                    {healthState.busy ? 'Checking…' : 'Test All Providers'}
                  </button>
                </div>

                {healthState.checks.length > 0 ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] font-mono">
                    {healthState.checks.map((c) => (
                      <div
                        key={c.id}
                        data-testid={`health-row-${c.id}`}
                        className="px-2.5 py-2 rounded bg-[#1A1917] border border-[#312F2B] flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="text-[#ECEAE4] truncate">{c.label}</div>
                          <div className="text-[9.5px] text-[#8E8A82] truncate">{c.detail}</div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {c.latencyMs > 0 && (
                            <span className="text-[10px] text-[#A6A29A]">{c.latencyMs}ms</span>
                          )}
                          <span
                            className={`px-1.5 py-0.5 rounded border text-[9px] uppercase ${
                              c.status === 'ok'
                                ? 'bg-emerald-950/60 border-emerald-500/40 text-emerald-300'
                                : c.status === 'error'
                                  ? 'bg-rose-950/50 border-rose-500/40 text-rose-300'
                                  : 'bg-[#141311] border-[#312F2B] text-[#8E8A82]'
                            }`}
                          >
                            {c.status}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-[10px] font-mono text-[#8E8A82]">
                    Benchmarks live latency for SearXNG, SerpApi, RDAP, Wayback Archive, and Gemini API without exposing keys.
                  </p>
                )}
                {typeof healthState.totalElapsedMs === 'number' && healthState.checks.length > 0 && (
                  <div className="text-[9.5px] font-mono text-[#6E6A63] text-right">
                    Completed in {healthState.totalElapsedMs}ms
                  </div>
                )}
              </div>

              <div className="p-3.5 rounded-md bg-[#141311] border border-[#2A2824] space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor="searxng-url-input"
                    className="block text-[11px] font-mono uppercase tracking-wider text-[#A6A29A]"
                  >
                    SearXNG Instance URL
                  </label>
                  <span className="text-[10px] font-mono text-[#8E8A82]">
                    {searxngUrl ? 'Browser override active' : activeAutoSearxngUrl ? 'Using server SEARXNG_URL' : 'Not configured'}
                  </span>
                </div>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    id="searxng-url-input"
                    type="url"
                    value={searxngDraft}
                    onChange={(e) => setSearxngDraft(e.target.value)}
                    placeholder={SEARXNG_URL_PLACEHOLDER}
                    className="flex-1 px-3 py-2 rounded bg-[#1A1917] border border-[#312F2B] text-xs font-mono text-[#ECEAE4] placeholder-[#6E6A63] focus:outline-none focus:border-[#D97757]"
                  />
                  <button
                    type="button"
                    disabled={searxngTestState.busy}
                    onClick={() => void handleSaveAndTestSearxng()}
                    className="px-3.5 py-2 rounded bg-[#D97757] hover:bg-[#C66646] text-[#141311] text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {searxngTestState.busy ? 'Testing…' : 'Save & Test'}
                  </button>
                </div>
                <p className="text-[10px] font-mono text-[#8E8A82]">
                  {activeAutoSearxngUrl ? `Server instance: ${activeAutoSearxngUrl}. Enter a URL only to override it in this browser; clear and save to return to the server instance.` : 'No instance is bundled and none is configured on the server. Enter your SearXNG URL to enable web search.'}
                </p>
                {searxngTestState.message && (
                  <p
                    className={`text-[11px] font-mono ${
                      searxngTestState.ok ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {searxngTestState.message}
                  </p>
                )}
              </div>

              <SettingsGlobalSafeModeCard
                globalSafeMode={globalSafeMode}
                onApplySafeModeChange={setGlobalSafeMode}
              />
            </>
          )}

          {activeTab === 'cache' && (
            <SettingsCachePanel
              cacheStatus={cacheStatus}
              clientBuildVersion={APP_VERSION_META.version}
              cacheImportMode={cacheImportMode}
              onChangeImportMode={setCacheImportMode}
              cacheActionNotice={cacheActionNotice}
              isCacheBusy={isCacheBusy}
              cacheFileInputRef={cacheFileInputRef}
              onRefreshStatus={refreshCacheStatus}
              onExportBundle={handleExportCache}
              onImportFileSelected={handleImportCache}
              onPurgeLegacy={handlePurgeLegacy}
            />
          )}

          {activeTab === 'dossier' && <SettingsDossierSection totalLines={0} />}
        </div>

        <div className="px-5 py-2.5 bg-[#141311] border-t border-[#2A2824] flex items-center justify-between text-[11px] font-mono text-[#8E8A82]">
          <span>Person Trace v{cacheStatus?.currentBuildVersion || APP_VERSION_META.version}</span>
          <span>Two-Tier Cache · Open-Source Research Only</span>
        </div>
      </div>
    </div>
  );
};
