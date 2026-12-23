import React from 'react';
import {
  ArrowDownRight,
  ArrowUpRight,
  GitCompare,
  Minus,
  Plus,
  Server,
  X,
} from 'lucide-react';
import type { SnapshotDiff } from '../types/persontrace';

interface SnapshotDiffPanelProps {
  diff: SnapshotDiff;
  onDismiss?: () => void;
}

function formatIsoStamp(iso: string): string {
  try {
    return new Date(iso).toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso.slice(0, 16);
  }
}

export const SnapshotDiffPanel: React.FC<SnapshotDiffPanelProps> = ({
  diff,
  onDismiss,
}) => {
  const totalChanges =
    diff.addedUsernames.length +
    diff.removedUsernames.length +
    diff.dnsChanges.length +
    diff.confidenceShifts.length;

  return (
    <section
      data-testid="snapshot-diff-panel"
      className="rounded-md bg-[#1A1917] border border-[#D97757]/50 p-3.5 space-y-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <GitCompare className="w-3.5 h-3.5 text-[#D97757]" />
          <span className="text-[11px] font-mono uppercase tracking-wider text-[#ECEAE4]">
            Snapshot Diff ({totalChanges} {totalChanges === 1 ? 'change' : 'changes'})
          </span>
          <span className="text-[10px] font-mono text-[#8E8A82]">
            {formatIsoStamp(diff.previousSavedAt)} → {formatIsoStamp(diff.currentSavedAt)}
          </span>
        </div>
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Close snapshot comparison"
            className="p-1 rounded hover:bg-[#22211E] text-[#8E8A82] hover:text-[#ECEAE4] cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {totalChanges === 0 ? (
        <p className="text-xs font-mono text-[#A6A29A]">
          No footprint changes detected compared to the selected prior snapshot.
        </p>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {diff.addedUsernames.map((item) => (
            <span
              key={`add-${item}`}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded border bg-emerald-950/60 border-emerald-500/40 text-emerald-300 text-[10px] font-mono"
            >
              <Plus className="w-2.5 h-2.5" />
              {item}
            </span>
          ))}

          {diff.removedUsernames.map((item) => (
            <span
              key={`rem-${item}`}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded border bg-rose-950/50 border-rose-500/40 text-rose-300 text-[10px] font-mono"
            >
              <Minus className="w-2.5 h-2.5" />
              {item}
            </span>
          ))}

          {diff.dnsChanges.map((item, idx) => (
            <span
              key={`dns-${idx}`}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded border bg-amber-950/60 border-amber-500/40 text-amber-300 text-[10px] font-mono"
            >
              <Server className="w-2.5 h-2.5" />
              {item}
            </span>
          ))}

          {diff.confidenceShifts.map((shift) => {
            const positive = shift.delta > 0;
            return (
              <span
                key={`conf-${shift.label}`}
                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border text-[10px] font-mono ${
                  positive
                    ? 'bg-sky-950/60 border-sky-500/40 text-sky-300'
                    : 'bg-orange-950/60 border-orange-500/40 text-orange-300'
                }`}
              >
                {positive ? (
                  <ArrowUpRight className="w-2.5 h-2.5" />
                ) : (
                  <ArrowDownRight className="w-2.5 h-2.5" />
                )}
                <span className="truncate max-w-[200px]">{shift.label}:</span>
                <span>
                  {shift.before}% → {shift.after}% ({positive ? `+${shift.delta}` : shift.delta}%)
                </span>
              </span>
            );
          })}
        </div>
      )}
    </section>
  );
};
