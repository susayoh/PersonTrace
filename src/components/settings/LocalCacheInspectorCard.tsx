import React, { useCallback, useEffect, useState } from 'react';
import { HardDrive, RefreshCw, Trash2 } from 'lucide-react';
import {
  clearLocalFingerprintIndex,
  clearLocalSearchStorageCaches,
  inspectLocalBrowserCacheStats,
  type LocalBrowserCacheStats,
} from '../../utils/localSearchCache';
import { formatCompactBytes } from '../../utils/searchHelpers';

export const LocalCacheInspectorCard: React.FC = () => {
  const [stats, setStats] = useState<LocalBrowserCacheStats | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const refreshStats = useCallback(async () => {
    setIsBusy(true);
    try {
      const next = await inspectLocalBrowserCacheStats();
      setStats(next);
    } finally {
      setIsBusy(false);
    }
  }, []);

  useEffect(() => {
    void refreshStats();
  }, [refreshStats]);

  const handleClearFingerprints = async () => {
    setIsBusy(true);
    try {
      await clearLocalFingerprintIndex();
      await refreshStats();
      setNotice('Cleared local dHash fingerprint index. Saved settings were kept.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleClearSearchCaches = async () => {
    setIsBusy(true);
    try {
      const removed = clearLocalSearchStorageCaches();
      await refreshStats();
      setNotice(
        removed > 0
          ? `Cleared ${removed} local cache ${removed === 1 ? 'entry' : 'entries'}. Settings and Safe Mode stayed intact.`
          : 'No extra local cache keys needed clearing.'
      );
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <div
      data-testid="local-browser-cache-inspector"
      className="p-3 rounded-md bg-[#1A1917] border border-[#312F2B] space-y-2.5 text-[11px] font-mono"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#2A2824] pb-1.5">
        <span className="inline-flex items-center gap-1.5 font-semibold uppercase tracking-wider text-[10px] text-[#ECEAE4]">
          <HardDrive className="w-3.5 h-3.5 text-[#D97757]" />
          <span>Local Browser Cache Inspector (Offline-First)</span>
        </span>
        <button
          type="button"
          disabled={isBusy}
          onClick={() => void refreshStats()}
          data-testid="local-cache-refresh-btn"
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#141311] hover:bg-[#2C2A26] border border-[#312F2B] text-[10px] text-[#A6A29A] hover:text-[#ECEAE4] transition-colors cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-2.5 h-2.5 ${isBusy ? 'animate-spin' : ''}`} />
          <span>Refresh</span>
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <div className="p-2.5 rounded bg-[#141311] border border-[#2A2824] space-y-1">
          <span className="block text-[10px] text-[#A6A29A] uppercase">
            Fingerprint Index (IndexedDB)
          </span>
          <p className="text-xs text-[#ECEAE4] font-semibold" data-testid="local-cache-fingerprint-count">
            {stats?.fingerprintEntriesCount ?? 0} traces ·{' '}
            <span className="text-emerald-400">
              {formatCompactBytes(stats?.fingerprintBytesEstimate ?? 0)}
            </span>
          </p>
        </div>
        <div className="p-2.5 rounded bg-[#141311] border border-[#2A2824] space-y-1">
          <span className="block text-[10px] text-[#A6A29A] uppercase">
            Browser Storage (Local)
          </span>
          <p className="text-xs text-[#ECEAE4] font-semibold" data-testid="local-cache-storage-summary">
            {stats?.localStorageKeysCount ?? 0} keys ({stats?.cacheKeysCount ?? 0} cache) ·{' '}
            <span className="text-sky-300">
              {formatCompactBytes(stats?.localStorageBytesEstimate ?? 0)}
            </span>
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={isBusy || (stats?.fingerprintEntriesCount ?? 0) === 0}
          onClick={() => void handleClearFingerprints()}
          data-testid="local-cache-clear-fingerprints-btn"
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#22211E] hover:bg-rose-950/40 border border-rose-500/35 text-[11px] text-rose-300 transition-colors cursor-pointer disabled:opacity-40"
        >
          <Trash2 className="w-3 h-3 shrink-0" />
          <span>Clear Fingerprints</span>
        </button>

        <button
          type="button"
          disabled={isBusy || (stats?.cacheKeysCount ?? 0) === 0}
          onClick={() => void handleClearSearchCaches()}
          data-testid="local-cache-clear-storage-btn"
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#22211E] hover:bg-amber-950/40 border border-amber-500/35 text-[11px] text-amber-300 transition-colors cursor-pointer disabled:opacity-40"
        >
          <Trash2 className="w-3 h-3 shrink-0" />
          <span>Clear Cached Keys</span>
        </button>
      </div>

      {notice && (
        <div
          data-testid="local-cache-action-notice"
          className="px-2.5 py-1.5 rounded bg-emerald-950/30 border border-emerald-500/40 text-[10px] text-emerald-300"
        >
          {notice}
        </div>
      )}
    </div>
  );
};
