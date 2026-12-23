import React from 'react';
import { CheckCircle2, Circle, Loader2, MinusCircle, Square } from 'lucide-react';
import type { TraceProgressStageId } from '../types/persontrace';

export interface TraceStageState {
  status: 'pending' | 'active' | 'done' | 'skipped';
  detail?: string;
}

export type TraceStageMap = Record<TraceProgressStageId, TraceStageState>;

const STAGE_ORDER: Array<{ id: TraceProgressStageId; label: string }> = [
  { id: 'search', label: 'Web Search' },
  { id: 'pivots', label: 'Identifier Pivots' },
  { id: 'identity', label: 'Identity Links' },
  { id: 'avatar', label: 'Portrait Lookup' },
  { id: 'synthesis', label: 'Grounded Synthesis' },
  { id: 'disambiguate', label: 'Disambiguation' },
];

export function createInitialTraceStages(): TraceStageMap {
  return {
    search: { status: 'active', detail: 'Querying search engines…' },
    pivots: { status: 'pending' },
    identity: { status: 'pending' },
    avatar: { status: 'pending' },
    synthesis: { status: 'pending' },
    disambiguate: { status: 'pending' },
  };
}

interface TraceProgressStepperProps {
  stages: TraceStageMap;
  elapsedSeconds: number;
  hasPartialResults?: boolean;
  onCancel?: () => void;
}

export const TraceProgressStepper: React.FC<TraceProgressStepperProps> = ({
  stages,
  elapsedSeconds,
  hasPartialResults,
  onCancel,
}) => {
  return (
    <section
      data-testid="trace-progress-stepper"
      aria-live="polite"
      className="rounded-lg bg-[#1A1917] border border-[#312F2B] p-4 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono">
        <div className="flex items-center gap-2.5">
          <span className="inline-flex items-center gap-2 uppercase tracking-wider text-[#D97757]">
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
            Live Trace Pipeline
          </span>
          {hasPartialResults && (
            <span className="text-[10px] text-emerald-300">
              Preliminary hits loaded · finalizing Gemini…
            </span>
          )}
        </div>
        <div className="flex items-center gap-2.5">
          <span className="text-[#A6A29A]">{elapsedSeconds.toFixed(1)}s elapsed</span>
          {onCancel && (
            <button
              type="button"
              data-testid="cancel-trace-btn"
              onClick={onCancel}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-950/50 hover:bg-rose-900/60 border border-rose-500/40 text-[10px] font-mono uppercase tracking-wider text-rose-200 cursor-pointer transition-colors"
            >
              <Square className="w-2.5 h-2.5 fill-current" />
              Cancel
            </button>
          )}
        </div>
      </div>

      <ol className="grid grid-cols-1 sm:grid-cols-6 gap-2">
        {STAGE_ORDER.map(({ id, label }) => {
          const state = stages[id] || { status: 'pending' };
          const isActive = state.status === 'active';
          const isDone = state.status === 'done';
          const isSkipped = state.status === 'skipped';
          return (
            <li
              key={id}
              data-testid={`trace-stage-${id}`}
              data-status={state.status}
              className={`rounded-md border px-2.5 py-2 space-y-1 transition-colors ${
                isActive
                  ? 'bg-[#22211E] border-[#D97757]/60'
                  : isDone
                    ? 'bg-emerald-950/20 border-emerald-500/30'
                    : 'bg-[#141311] border-[#2A2824] opacity-75'
              }`}
            >
              <div className="flex items-center gap-1.5 text-[11px] font-mono">
                {isActive ? (
                  <Loader2 className="w-3.5 h-3.5 text-[#D97757] animate-spin shrink-0" />
                ) : isDone ? (
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                ) : isSkipped ? (
                  <MinusCircle className="w-3.5 h-3.5 text-[#6E6A63] shrink-0" />
                ) : (
                  <Circle className="w-3.5 h-3.5 text-[#4A4741] shrink-0" />
                )}
                <span
                  className={
                    isActive
                      ? 'text-[#ECEAE4] font-semibold truncate'
                      : isDone
                        ? 'text-emerald-200 truncate'
                        : 'text-[#8E8A82] truncate'
                  }
                >
                  {label}
                </span>
              </div>
              {state.detail && (
                <div className="text-[9.5px] font-mono text-[#A6A29A] leading-tight line-clamp-2">
                  {state.detail}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
};
