import React, { useMemo, useState } from 'react';
import * as d3 from 'd3';
import { Calendar, ExternalLink } from 'lucide-react';
import type { TimelineEvent, TimelineEventCategory } from '../types/persontrace';

interface ChronologyTimelineChartProps {
  events: TimelineEvent[];
  selectedCandidateId?: string | null;
  selectedCandidateLabel?: string;
  activeFocusValue?: string | null;
  onSelectEvent?: (event: TimelineEvent) => void;
}

const CATEGORY_META: Record<
  TimelineEventCategory,
  { label: string; color: string; badgeClass: string }
> = {
  account_created: {
    label: 'Account Created',
    color: '#38BDF8',
    badgeClass: 'bg-sky-950/60 border-sky-500/40 text-sky-300',
  },
  domain_registered: {
    label: 'Domain Registered',
    color: '#F59E0B',
    badgeClass: 'bg-amber-950/60 border-amber-500/40 text-amber-300',
  },
  code_activity: {
    label: 'Code Activity',
    color: '#34D399',
    badgeClass: 'bg-emerald-950/60 border-emerald-500/40 text-emerald-300',
  },
  web_mention: {
    label: 'Web Mention',
    color: '#A78BFA',
    badgeClass: 'bg-violet-950/60 border-violet-500/40 text-violet-300',
  },
  other: {
    label: 'Other',
    color: '#94A3B8',
    badgeClass: 'bg-slate-900/60 border-slate-500/40 text-slate-300',
  },
};

function isSafeHttpUrl(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function getPreviewDomain(urlStr: string): string {
  try {
    return new URL(urlStr).hostname.replace(/^www\./i, '');
  } catch {
    return 'source';
  }
}

function parseIsoDate(iso: string): Date {
  const safe = /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : '2020-01-01';
  const [y, m, d] = safe.split('-').map(Number);
  return new Date(Date.UTC(y || 2020, Math.max(0, (m || 1) - 1), d || 1));
}

function formatEventDate(ev: TimelineEvent): string {
  const dt = parseIsoDate(ev.date);
  if (ev.precision === 'year') {
    return String(dt.getUTCFullYear());
  }
  if (ev.precision === 'month') {
    return dt.toLocaleDateString('en-US', {
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    });
  }
  return dt.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

export const ChronologyTimelineChart: React.FC<ChronologyTimelineChartProps> = ({
  events,
  selectedCandidateId,
  selectedCandidateLabel,
  activeFocusValue,
  onSelectEvent,
}) => {
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [filterToSelected, setFilterToSelected] = useState(false);

  const visibleEvents = useMemo(() => {
    const sorted = [...events].sort((a, b) => a.date.localeCompare(b.date));
    if (filterToSelected && selectedCandidateId) {
      return sorted.filter((ev) => ev.candidateId === selectedCandidateId);
    }
    return sorted;
  }, [events, filterToSelected, selectedCandidateId]);

  const layout = useMemo(() => {
    const width = 620;
    const height = 168;
    const marginLeft = 28;
    const marginRight = 28;
    const axisY = 128;

    if (visibleEvents.length === 0) {
      return {
        width,
        height,
        marginLeft,
        marginRight,
        axisY,
        ticks: [] as Array<{ x: number; label: string }>,
        nodes: [] as Array<{
          event: TimelineEvent;
          x: number;
          y: number;
          isHighlighted: boolean;
          isDimmed: boolean;
        }>,
      };
    }

    const dates = visibleEvents.map((e) => parseIsoDate(e.date));
    const minDate = d3.min(dates) || new Date();
    const maxDate = d3.max(dates) || minDate;

    let domainStart: Date;
    let domainEnd: Date;
    const spanMs = maxDate.getTime() - minDate.getTime();
    if (spanMs < 1000 * 60 * 60 * 24 * 30) {
      // Single-date or ultra-tight cluster: pad by +/- 6 months
      const padMs = 1000 * 60 * 60 * 24 * 180;
      domainStart = new Date(minDate.getTime() - padMs);
      domainEnd = new Date(maxDate.getTime() + padMs);
    } else {
      const padMs = Math.round(spanMs * 0.08);
      domainStart = new Date(minDate.getTime() - padMs);
      domainEnd = new Date(maxDate.getTime() + padMs);
    }

    const xScale = d3
      .scaleTime()
      .domain([domainStart, domainEnd])
      .range([marginLeft, width - marginRight]);

    const tickValues = xScale.ticks(5);
    const spanYears =
      (domainEnd.getTime() - domainStart.getTime()) / (1000 * 60 * 60 * 24 * 365);
    const tickFormat =
      spanYears >= 2 ? d3.utcFormat('%Y') : d3.utcFormat('%b %Y');
    const ticks = tickValues.map((d) => ({
      x: xScale(d),
      label: tickFormat(d),
    }));

    // Stack markers gently vertically when two events sit within 18px on the x-axis
    const placed: Array<{ x: number; lane: number }> = [];
    const nodes = visibleEvents.map((ev) => {
      const x = xScale(parseIsoDate(ev.date));
      let lane = 0;
      while (placed.some((p) => p.lane === lane && Math.abs(p.x - x) < 18)) {
        lane++;
      }
      placed.push({ x, lane });
      const clampedLane = Math.min(lane, 4);
      const y = axisY - 22 - clampedLane * 20;

      const hasCandidateFilter = Boolean(selectedCandidateId);
      const matchesCandidate = ev.candidateId === selectedCandidateId;
      return {
        event: ev,
        x,
        y,
        isHighlighted: hasCandidateFilter && matchesCandidate,
        isDimmed: hasCandidateFilter && !matchesCandidate,
      };
    });

    return { width, height, marginLeft, marginRight, axisY, ticks, nodes };
  }, [visibleEvents, selectedCandidateId]);

  const hoveredEvent = useMemo(() => {
    if (!hoveredId) return null;
    return layout.nodes.find((n) => n.event.id === hoveredId) || null;
  }, [hoveredId, layout.nodes]);

  const categoriesPresent = useMemo(() => {
    const set = new Set<TimelineEventCategory>();
    for (const ev of visibleEvents) set.add(ev.category);
    return Array.from(set);
  }, [visibleEvents]);

  const matchingCandidateCount = useMemo(() => {
    if (!selectedCandidateId) return 0;
    return events.filter((ev) => ev.candidateId === selectedCandidateId).length;
  }, [events, selectedCandidateId]);

  return (
    <div
      data-testid="chronology-timeline-chart"
      className="p-3.5 rounded-md bg-[#1A1917] border border-[#312F2B] flex flex-col gap-2 relative"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Calendar className="w-3.5 h-3.5 text-[#D97757] shrink-0" />
          <span className="text-[11px] font-mono uppercase tracking-wider text-[#A6A29A] truncate">
            Chronological Timeline (D3.js)
          </span>
        </div>
        <div className="flex items-center gap-2">
          {selectedCandidateId && matchingCandidateCount > 0 && (
            <button
              type="button"
              onClick={() => setFilterToSelected((p) => !p)}
              className={`px-2 py-0.5 rounded border text-[10px] font-mono cursor-pointer transition-colors ${
                filterToSelected
                  ? 'bg-[#D97757] border-[#D97757] text-[#141311] font-semibold'
                  : 'bg-[#141311] border-[#312F2B] text-[#A6A29A] hover:text-[#ECEAE4]'
              }`}
              title={
                selectedCandidateLabel
                  ? `Toggle filtering to ${selectedCandidateLabel}`
                  : 'Filter timeline to selected candidate'
              }
            >
              {filterToSelected
                ? `Selected (${matchingCandidateCount})`
                : `Highlight (${matchingCandidateCount})`}
            </button>
          )}
          <span className="text-[11px] font-mono text-[#D97757]">
            {visibleEvents.length} {visibleEvents.length === 1 ? 'event' : 'events'}
          </span>
        </div>
      </div>

      {visibleEvents.length === 0 ? (
        <div className="h-32 rounded bg-[#141311] border border-dashed border-[#2A2824] flex flex-col items-center justify-center text-center px-4">
          <span className="text-xs text-[#A6A29A]">
            No timestamped footprint events extracted yet.
          </span>
          <span className="text-[10px] font-mono text-[#6E6A63] mt-1">
            Add an alias, email, or domain to pull account creation &amp; RDAP registration dates.
          </span>
        </div>
      ) : (
        <div className="relative">
          <svg
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            className="w-full h-auto block overflow-visible"
            role="img"
            aria-label="Chronological timeline of public footprint events"
            onMouseLeave={() => setHoveredId(null)}
          >
            {/* Baseline axis */}
            <line
              x1={layout.marginLeft}
              y1={layout.axisY}
              x2={layout.width - layout.marginRight}
              y2={layout.axisY}
              stroke="#3E3B36"
              strokeWidth={1.5}
            />

            {/* Ticks */}
            {layout.ticks.map((t, idx) => (
              <g key={`tick-${idx}`} transform={`translate(${t.x}, ${layout.axisY})`}>
                <line x1={0} y1={0} x2={0} y2={6} stroke="#524E47" strokeWidth={1} />
                <text
                  x={0}
                  y={19}
                  textAnchor="middle"
                  fill="#8E8A82"
                  fontSize={10}
                  fontFamily="IBM Plex Mono, monospace"
                >
                  {t.label}
                </text>
              </g>
            ))}

            {/* Event stems & interactive dots */}
            {layout.nodes.map(({ event, x, y, isHighlighted, isDimmed }) => {
              const meta = CATEGORY_META[event.category] || CATEGORY_META.other;
              const isHovered = hoveredId === event.id;
              const safeUrl = isSafeHttpUrl(event.sourceUrl);
              return (
                <g
                  key={event.id}
                  data-testid={`timeline-node-${event.id}`}
                  style={{
                    cursor: safeUrl ? 'pointer' : 'default',
                    opacity: isHovered ? 1 : isDimmed ? 0.28 : 1,
                  }}
                  onMouseEnter={() => setHoveredId(event.id)}
                  onFocus={() => setHoveredId(event.id)}
                  onBlur={() => setHoveredId(null)}
                  onClick={() => {
                    if (onSelectEvent) {
                      onSelectEvent(event);
                    } else if (safeUrl) {
                      window.open(event.sourceUrl, '_blank', 'noopener,noreferrer');
                    }
                  }}
                  role={onSelectEvent ? 'button' : safeUrl ? 'link' : 'img'}
                  tabIndex={onSelectEvent || safeUrl ? 0 : -1}
                  aria-label={`${formatEventDate(event)} — ${meta.label}: ${event.label}`}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      if (onSelectEvent) {
                        onSelectEvent(event);
                      } else if (safeUrl) {
                        window.open(event.sourceUrl, '_blank', 'noopener,noreferrer');
                      }
                    }
                  }}
                >
                  <line
                    x1={x}
                    y1={layout.axisY}
                    x2={x}
                    y2={y}
                    stroke={isHovered || isHighlighted ? meta.color : '#3E3B36'}
                    strokeWidth={isHovered ? 1.8 : 1}
                    strokeDasharray={event.precision === 'year' ? '2,2' : undefined}
                  />
                  {(isHovered || isHighlighted || (activeFocusValue && activeFocusValue === event.sourceUrl)) && (
                    <circle
                      cx={x}
                      cy={y}
                      r={isHovered ? 10 : 8}
                      fill={meta.color}
                      opacity={0.28}
                    />
                  )}
                  <circle
                    cx={x}
                    cy={y}
                    r={isHovered ? 6 : isHighlighted ? 5.2 : 4.5}
                    fill={meta.color}
                    stroke={activeFocusValue && activeFocusValue === event.sourceUrl ? '#D97757' : '#141311'}
                    strokeWidth={activeFocusValue && activeFocusValue === event.sourceUrl ? 2.2 : 1.5}
                  />
                </g>
              );
            })}
          </svg>

          {/* Hover Tooltip */}
          {hoveredEvent && (
            <div
              data-testid="timeline-tooltip"
              className="mt-1 px-3 py-2 rounded bg-[#141311] border border-[#3E3B36] text-xs flex flex-wrap items-center justify-between gap-2 shadow-sm"
            >
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-mono text-[10px] text-[#ECEAE4] font-semibold">
                    {formatEventDate(hoveredEvent.event)}
                  </span>
                  <span
                    className={`px-1.5 py-0.5 rounded border text-[9px] font-mono ${
                      (CATEGORY_META[hoveredEvent.event.category] || CATEGORY_META.other)
                        .badgeClass
                    }`}
                  >
                    {(CATEGORY_META[hoveredEvent.event.category] || CATEGORY_META.other).label}
                  </span>
                  <span className="text-[10px] font-mono text-[#8E8A82]">
                    {hoveredEvent.event.confidence}% conf
                  </span>
                </div>
                <div className="text-xs text-[#ECEAE4] truncate">
                  {hoveredEvent.event.label}
                </div>
              </div>
              {isSafeHttpUrl(hoveredEvent.event.sourceUrl) && (
                <a
                  href={hoveredEvent.event.sourceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[10px] font-mono text-[#D97757] hover:underline shrink-0"
                >
                  <span>{getPreviewDomain(hoveredEvent.event.sourceUrl)}</span>
                  <ExternalLink className="w-2.5 h-2.5" />
                </a>
              )}
            </div>
          )}

          {/* Legend */}
          <div className="flex flex-wrap items-center gap-3 pt-1.5 border-t border-[#2A2824]">
            {categoriesPresent.map((cat) => {
              const meta = CATEGORY_META[cat] || CATEGORY_META.other;
              return (
                <span
                  key={cat}
                  className="inline-flex items-center gap-1.5 text-[10px] font-mono text-[#A6A29A]"
                >
                  <span
                    className="w-2 h-2 rounded-full inline-block"
                    style={{ backgroundColor: meta.color }}
                  />
                  {meta.label}
                </span>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
