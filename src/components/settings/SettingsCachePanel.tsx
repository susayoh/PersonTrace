import React from 'react';
import * as d3 from 'd3';
import { Database, Download, RefreshCw, Trash2, Upload } from 'lucide-react';
import type { CacheImportMode, CacheStatusResponse } from '../../types/cache';
import { LocalCacheInspectorCard } from './LocalCacheInspectorCard';

interface SettingsCachePanelProps {
  cacheStatus: CacheStatusResponse | null;
  clientBuildVersion: string;
  cacheImportMode: CacheImportMode;
  onChangeImportMode: (mode: CacheImportMode) => void;
  cacheActionNotice: { ok: boolean; message: string } | null;
  isCacheBusy: boolean;
  cacheFileInputRef: React.RefObject<HTMLInputElement | null>;
  onRefreshStatus: () => void | Promise<void>;
  onExportBundle: () => void | Promise<void>;
  onImportFileSelected: (e: React.ChangeEvent<HTMLInputElement>) => void | Promise<void>;
  onPurgeLegacy: () => void | Promise<void>;
}

export const SettingsCachePanel: React.FC<SettingsCachePanelProps> = ({
  cacheStatus,
  clientBuildVersion,
  cacheImportMode,
  onChangeImportMode,
  cacheActionNotice,
  isCacheBusy,
  cacheFileInputRef,
  onRefreshStatus,
  onExportBundle,
  onImportFileSelected,
  onPurgeLegacy,
}) => {
  const maxLimit = cacheStatus?.maxEntries || 500;
  const totalCount = cacheStatus?.totalEntries ?? 0;
  const legacyCount = cacheStatus?.legacyEntriesCount ?? 0;
  const expiredCount =
    cacheStatus?.ageBuckets?.expiredCount ?? cacheStatus?.expiredEntriesCount ?? 0;
  const freshCount =
    cacheStatus?.ageBuckets?.freshUnder6hCount ??
    Math.max(0, totalCount - legacyCount - expiredCount);
  const warmCount = cacheStatus?.ageBuckets?.warm6hTo24hCount ?? 0;
  const agingCount = cacheStatus?.ageBuckets?.agingOver24hCount ?? legacyCount;
  const avgAgeHours =
    cacheStatus?.ageBuckets?.averageAgeMs !== undefined
      ? cacheStatus.ageBuckets.averageAgeMs / (1000 * 60 * 60)
      : legacyCount > 0
        ? 30
        : 1;

  const rawRatio = Math.min(1, Math.max(0, totalCount / maxLimit));
  const visualProgressRatio =
    totalCount === 0 ? 0 : Math.min(1, Math.max(0.12, rawRatio));
  const fullCircle = 2 * Math.PI;
  const totalSweepAngle = visualProgressRatio * fullCircle;

  const trackArcGen = d3
    .arc<d3.DefaultArcObject>()
    .innerRadius(33)
    .outerRadius(43)
    .startAngle(0)
    .endAngle(fullCircle);

  const segmentArcGen = d3
    .arc<d3.DefaultArcObject>()
    .innerRadius(33)
    .outerRadius(43)
    .cornerRadius(3);

  const bucketDefs = [
    { id: 'fresh', label: 'Fresh (< 6h)', count: freshCount, color: '#10B981' },
    { id: 'warm', label: 'Warm (6–24h)', count: warmCount, color: '#38BDF8' },
    { id: 'aging', label: 'Aging (> 24h / Legacy)', count: agingCount, color: '#F59E0B' },
    { id: 'expired', label: 'Expired (> TTL)', count: expiredCount, color: '#F43F5E' },
  ];

  const bucketSum = Math.max(
    1,
    bucketDefs.reduce((acc, b) => acc + b.count, 0)
  );
  let cursorAngle = 0;
  const d3Segments =
    totalCount > 0
      ? bucketDefs
          .filter((b) => b.count > 0)
          .map((b) => {
            const sweep = (b.count / bucketSum) * totalSweepAngle;
            const startAngle = cursorAngle;
            const endAngle = cursorAngle + sweep;
            cursorAngle = endAngle;
            const pathData =
              segmentArcGen({
                innerRadius: 33,
                outerRadius: 43,
                startAngle,
                endAngle,
              }) || '';
            return { ...b, startAngle, endAngle, pathData };
          })
      : [];

  const dominantAgeColor =
    totalCount === 0
      ? '#6E6A63'
      : expiredCount > totalCount * 0.5
        ? '#F43F5E'
        : agingCount >= freshCount + warmCount || avgAgeHours >= 24
          ? '#F59E0B'
          : warmCount > freshCount || avgAgeHours >= 6
            ? '#38BDF8'
            : '#10B981';

  const trackPathData =
    trackArcGen({
      innerRadius: 33,
      outerRadius: 43,
      startAngle: 0,
      endAngle: fullCircle,
    }) || '';

  return (
    <div
      role="tabpanel"
      aria-label="Cache & Build Provenance"
      data-testid="settings-cache-manager-section"
      className="space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Database className="w-4 h-4 text-[#D4A853]" />
          <h3 className="text-xs font-semibold text-[#ECEAE4]">
            Cache &amp; Build Provenance
          </h3>
        </div>
        <div className="flex items-center gap-1.5">
          <span
            data-testid="cache-status-build-version-badge"
            className="px-2 py-0.5 rounded bg-[#141311] border border-[#D4A853]/45 text-[10px] font-mono font-semibold text-[#D4A853]"
          >
            Build v{cacheStatus?.currentBuildVersion || clientBuildVersion}
          </span>
          <span
            data-testid="cache-status-environment-badge"
            className="px-2 py-0.5 rounded bg-[#141311] border border-[#312F2B] text-[10px] font-mono uppercase text-[#A6A29A]"
          >
            {cacheStatus?.environment || 'local'}
          </span>
        </div>
      </div>

      <p className="text-xs text-[#A6A29A] leading-relaxed">
        Portable 64-bit <code className="font-mono text-[#ECEAE4]">dHash</code> (Hamming{' '}
        <code className="font-mono text-[#ECEAE4]">&le; 3</code> bits) &amp; DeepSearch
        cache shared across Git seed bundle, Electron{' '}
        <code className="font-mono text-[#ECEAE4]">userData</code>, and Render LRU memory.
      </p>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 p-3 rounded-md bg-[#1A1917] border border-[#312F2B] text-center font-mono">
        <div className="space-y-0.5">
          <span className="block text-[10px] text-[#A6A29A] uppercase">Build Version</span>
          <span
            data-testid="cache-status-current-build-version"
            className="text-sm font-semibold text-[#D4A853]"
          >
            v{cacheStatus?.currentBuildVersion || clientBuildVersion}
          </span>
        </div>
        <div className="space-y-0.5 sm:border-l border-[#2A2824]">
          <span className="block text-[10px] text-[#A6A29A] uppercase">Total Entries</span>
          <span
            data-testid="cache-status-total-entries"
            className="text-sm font-semibold text-[#ECEAE4]"
          >
            {cacheStatus?.totalEntries ?? 0}
          </span>
        </div>
        <div className="space-y-0.5 sm:border-l border-[#2A2824]">
          <span className="block text-[10px] text-[#A6A29A] uppercase">Current Build</span>
          <span
            data-testid="cache-status-current-entries"
            className="text-sm font-semibold text-emerald-400"
          >
            {Math.max(
              0,
              (cacheStatus?.totalEntries ?? 0) - (cacheStatus?.legacyEntriesCount ?? 0)
            )}
          </span>
        </div>
        <div className="space-y-0.5 sm:border-l border-[#2A2824]">
          <span className="block text-[10px] text-[#A6A29A] uppercase">Legacy Entries</span>
          <span
            data-testid="cache-status-legacy-entries"
            className={`text-sm font-semibold ${
              (cacheStatus?.legacyEntriesCount ?? 0) > 0 ? 'text-amber-400' : 'text-[#A6A29A]'
            }`}
          >
            {cacheStatus?.legacyEntriesCount ?? 0}
          </span>
        </div>
      </div>

      <div
        data-testid="cache-memory-disk-status-card"
        className="p-3 rounded-md bg-[#1A1917] border border-[#312F2B] space-y-2.5 text-[11px] font-mono"
      >
        <div className="flex items-center justify-between text-[#ECEAE4] border-b border-[#2A2824] pb-1.5">
          <span className="font-semibold uppercase tracking-wider text-[10px] text-[#A6A29A]">
            Memory / Disk Status &amp; Entry Age Gauge
          </span>
          <span
            data-testid="cache-storage-mode-label"
            className="px-1.5 py-0.5 rounded bg-[#141311] border border-[#312F2B] text-[10px] text-emerald-400"
          >
            {cacheStatus?.storageMode === 'electron_userdata'
              ? 'Electron userData Disk'
              : cacheStatus?.storageMode === 'render_in_memory_lru'
                ? 'Render In-Memory LRU'
                : 'Local Disk + Memory'}
          </span>
        </div>

        <div className="flex flex-col sm:flex-row items-center gap-3.5 py-1.5 border-b border-[#2A2824]">
          <div className="relative shrink-0 flex items-center justify-center">
            <svg
              data-testid="cache-memory-d3-radial-chart"
              role="img"
              aria-label={`Cache memory usage radial progress chart: ${totalCount} of ${maxLimit} entries`}
              width={104}
              height={104}
              viewBox="0 0 104 104"
              className="overflow-visible"
            >
              <g transform="translate(52, 52)">
                <path data-testid="cache-radial-track-path" d={trackPathData} fill="#262420" />
                {d3Segments.map((seg) => (
                  <path
                    key={seg.id}
                    data-testid={`cache-radial-segment-${seg.id}`}
                    d={seg.pathData}
                    fill={seg.color}
                  >
                    <title>{`${seg.label}: ${seg.count} entries`}</title>
                  </path>
                ))}
                <text
                  x={0}
                  y={-4}
                  textAnchor="middle"
                  fill={dominantAgeColor}
                  className="text-[12px] font-bold font-mono"
                >
                  {totalCount}/{maxLimit}
                </text>
                <text
                  x={0}
                  y={11}
                  textAnchor="middle"
                  fill="#A6A29A"
                  className="text-[9px] font-mono"
                >
                  {rawRatio * 100 < 1 && totalCount > 0
                    ? (rawRatio * 100).toFixed(1)
                    : Math.round(rawRatio * 100)}
                  % cap
                </text>
              </g>
            </svg>
          </div>

          <div className="flex-1 w-full space-y-1.5">
            <div className="flex items-center justify-between text-[10px] text-[#A6A29A]">
              <span>500-Entry LRU Limit (By Age):</span>
              <span
                data-testid="cache-radial-age-summary"
                style={{ color: dominantAgeColor }}
                className="font-semibold"
              >
                {totalCount === 0
                  ? 'Empty'
                  : avgAgeHours < 6
                    ? 'Fresh (< 6h)'
                    : avgAgeHours < 24
                      ? 'Warm (6–24h)'
                      : 'Aging (> 24h / Legacy)'}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-1.5 text-[10px]">
              {bucketDefs.map((b) => (
                <div
                  key={b.id}
                  data-testid={`cache-age-bucket-${b.id}`}
                  className="flex items-center justify-between px-2 py-1 rounded bg-[#141311] border border-[#2A2824]"
                >
                  <span className="inline-flex items-center gap-1.5 text-[#A6A29A] truncate">
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: b.color }}
                    />
                    <span className="truncate">{b.label}</span>
                  </span>
                  <span className="font-semibold text-[#ECEAE4] ml-1">{b.count}</span>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 text-[#A6A29A]">
          <span>Memory Footprint / Capacity:</span>
          <span data-testid="cache-memory-usage-value" className="text-[#ECEAE4]">
            {((cacheStatus?.memoryUsageBytesEstimate ?? 0) / 1024).toFixed(1)} KB ·{' '}
            {cacheStatus?.totalEntries ?? 0}/{cacheStatus?.maxEntries ?? 500} slots
          </span>
        </div>
        <div className="flex items-center justify-between gap-2 text-[#A6A29A]">
          <span>Runtime Disk Store:</span>
          <span
            data-testid="cache-runtime-disk-path"
            className="text-[#ECEAE4] truncate max-w-[240px]"
            title={cacheStatus?.runtimeCachePath || 'In-Memory LRU (ephemeral filesystem)'}
          >
            {cacheStatus?.runtimeCachePath || 'In-Memory LRU (ephemeral)'}
          </span>
        </div>
        <div className="flex items-center justify-between gap-2 text-[#A6A29A]">
          <span>Git Seed Bundle:</span>
          <span
            data-testid="cache-seed-disk-path"
            className="text-[#ECEAE4] truncate max-w-[240px]"
            title={cacheStatus?.seedCachePath || 'data/seed-cache.json'}
          >
            {cacheStatus?.seedCachePath || 'data/seed-cache.json'}
          </span>
        </div>
        <div className="flex items-center justify-between gap-2 text-[#A6A29A]">
          <span>Legacy Builds Detected:</span>
          <span data-testid="cache-legacy-versions-found" className="text-amber-300">
            {cacheStatus?.legacyVersionsFound && cacheStatus.legacyVersionsFound.length > 0
              ? cacheStatus.legacyVersionsFound.map((v) => `v${v}`).join(', ')
              : 'None'}
          </span>
        </div>
      </div>

      <div className="p-3 rounded-md bg-[#1A1917] border border-[#312F2B] space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex items-center gap-1 p-0.5 rounded bg-[#141311] border border-[#312F2B] text-[11px] font-mono">
            <button
              type="button"
              data-testid="cache-import-mode-merge-btn"
              onClick={() => onChangeImportMode('merge')}
              className={`px-2 py-0.5 rounded-xs transition-colors cursor-pointer ${
                cacheImportMode === 'merge'
                  ? 'bg-[#D97757] text-[#141311] font-semibold'
                  : 'text-[#A6A29A] hover:text-[#ECEAE4]'
              }`}
            >
              Mode: Merge
            </button>
            <button
              type="button"
              data-testid="cache-import-mode-replace-btn"
              onClick={() => onChangeImportMode('replace')}
              className={`px-2 py-0.5 rounded-xs transition-colors cursor-pointer ${
                cacheImportMode === 'replace'
                  ? 'bg-[#D97757] text-[#141311] font-semibold'
                  : 'text-[#A6A29A] hover:text-[#ECEAE4]'
              }`}
            >
              Mode: Replace
            </button>
          </div>

          <button
            type="button"
            onClick={() => void onRefreshStatus()}
            data-testid="cache-refresh-status-btn"
            title="Refresh cache telemetry"
            className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#141311] hover:bg-[#2C2A26] border border-[#312F2B] text-[11px] font-mono text-[#A6A29A] hover:text-[#ECEAE4] transition-colors cursor-pointer"
          >
            <RefreshCw className="w-3 h-3" />
            <span>Sync Status</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <button
            type="button"
            onClick={() => void onExportBundle()}
            data-testid="cache-export-json-btn"
            className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded bg-[#22211E] hover:bg-[#2C2A26] border border-[#D4A853]/40 text-xs font-mono font-medium text-[#D4A853] transition-colors cursor-pointer"
          >
            <Download className="w-3.5 h-3.5 shrink-0" />
            <span>Export Cache</span>
          </button>

          <button
            type="button"
            disabled={isCacheBusy}
            onClick={() => cacheFileInputRef.current?.click()}
            data-testid="cache-import-json-btn"
            className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded bg-[#22211E] hover:bg-[#2C2A26] border border-[#312F2B] text-xs font-mono font-medium text-[#ECEAE4] transition-colors cursor-pointer disabled:opacity-50"
          >
            <Upload className="w-3.5 h-3.5 text-[#D97757] shrink-0" />
            <span>Import Cache</span>
          </button>

          <button
            type="button"
            disabled={isCacheBusy}
            onClick={() => void onPurgeLegacy()}
            data-testid="cache-purge-legacy-btn"
            className="inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded bg-[#22211E] hover:bg-amber-950/40 border border-amber-500/40 text-xs font-mono font-medium text-amber-300 transition-colors cursor-pointer disabled:opacity-40"
          >
            <Trash2 className="w-3.5 h-3.5 shrink-0" />
            <span>Purge Legacy Entries</span>
          </button>
        </div>

        <div className="pt-1 border-t border-[#2A2824] flex flex-wrap items-center justify-between gap-2">
          <label
            htmlFor="cache-import-file-input"
            className="text-[11px] font-mono text-[#A6A29A]"
          >
            Import Cache JSON Bundle ({cacheImportMode.toUpperCase()}):
          </label>
          <input
            id="cache-import-file-input"
            ref={cacheFileInputRef}
            type="file"
            accept="application/json,.json"
            aria-label="Import Cache"
            onChange={onImportFileSelected}
            data-testid="cache-import-file-input"
            className="text-[11px] font-mono text-[#A6A29A] file:mr-2 file:py-1 file:px-2.5 file:rounded file:border file:border-[#312F2B] file:bg-[#141311] file:text-[11px] file:font-mono file:text-[#ECEAE4] hover:file:bg-[#2C2A26] file:cursor-pointer"
          />
        </div>

        {cacheActionNotice && (
          <div
            data-testid="cache-action-notice"
            className={`px-2.5 py-1.5 rounded text-[11px] font-mono border ${
              cacheActionNotice.ok
                ? 'bg-emerald-950/30 border-emerald-500/40 text-emerald-300'
                : 'bg-rose-950/30 border-rose-500/40 text-rose-300'
            }`}
          >
            {cacheActionNotice.message}
          </div>
        )}
      </div>

      <LocalCacheInspectorCard />
    </div>
  );
};
