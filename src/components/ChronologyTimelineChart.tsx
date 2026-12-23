import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Calendar, ExternalLink, Maximize, Minus, Plus } from 'lucide-react';
import type { TimelineEvent, TimelineEventCategory } from '../types/persontrace';
import {
  clusterTimelineEvents,
  parseTimelineDate,
  relativeAgeLabel,
  smartTruncateLabel,
  timelineDomain,
  timelineTicks,
  TIMELINE_LANE_ORDER,
  type TimelineCluster,
} from '../utils/vizHelpers';

interface ChronologyTimelineChartProps {
  events: TimelineEvent[];
  selectedCandidateId?: string | null;
  selectedCandidateLabel?: string;
  activeFocusValue?: string | null;
  onSelectEvent?: (event: TimelineEvent) => void;
}

const CATEGORY_META: Record<TimelineEventCategory, { label: string; color: string; badgeClass: string; glyph: string }> = {
  life_event: { label: 'Life', color: '#F472B6', badgeClass: 'bg-pink-950/60 border-pink-500/40 text-pink-300', glyph: '✦' },
  career: { label: 'Career', color: '#FBBF24', badgeClass: 'bg-amber-950/60 border-amber-500/40 text-amber-300', glyph: '◆' },
  account_created: { label: 'Account Created', color: '#38BDF8', badgeClass: 'bg-sky-950/60 border-sky-500/40 text-sky-300', glyph: '@' },
  domain_registered: { label: 'Domain / Cert', color: '#F59E0B', badgeClass: 'bg-amber-950/60 border-amber-500/40 text-amber-300', glyph: '◍' },
  code_activity: { label: 'Code Activity', color: '#34D399', badgeClass: 'bg-emerald-950/60 border-emerald-500/40 text-emerald-300', glyph: '</>' },
  web_mention: { label: 'Web Mention', color: '#A78BFA', badgeClass: 'bg-violet-950/60 border-violet-500/40 text-violet-300', glyph: '✎' },
  other: { label: 'Archive / Other', color: '#94A3B8', badgeClass: 'bg-slate-900/60 border-slate-500/40 text-slate-300', glyph: '▣' },
};

function isSafeHttpUrl(urlStr: string): boolean {
  try {
    const p = new URL(urlStr);
    return p.protocol === 'http:' || p.protocol === 'https:';
  } catch { return false; }
}
function previewDomain(urlStr: string): string {
  try { return new URL(urlStr).hostname.replace(/^www\./i, ''); } catch { return 'source'; }
}
function formatEventDate(ev: TimelineEvent): string {
  const dt = parseTimelineDate(ev.date);
  if (ev.precision === 'year') return String(dt.getUTCFullYear());
  if (ev.precision === 'month') return dt.toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
  return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

export const ChronologyTimelineChart: React.FC<ChronologyTimelineChartProps> = ({
  events, selectedCandidateId, selectedCandidateLabel, activeFocusValue, onSelectEvent,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(900);
  const [hovered, setHovered] = useState<TimelineCluster | null>(null);
  const [focused, setFocused] = useState<TimelineCluster | null>(null);
  const [filterToSelected, setFilterToSelected] = useState(false);
  const [range, setRange] = useState<[number, number] | null>(null);
  const [brush, setBrush] = useState<{ startX: number; currentX: number } | null>(null);
  const reducedMotion = useMemo(() =>
    typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w && w > 300) setWidth(Math.round(w));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const visibleEvents = useMemo(() => {
    const sorted = [...events].sort((a, b) => a.date.localeCompare(b.date));
    return filterToSelected && selectedCandidateId
      ? sorted.filter((ev) => ev.candidateId === selectedCandidateId) : sorted;
  }, [events, filterToSelected, selectedCandidateId]);

  const fullDomain = useMemo(() => timelineDomain(visibleEvents), [visibleEvents]);
  const domain = range || fullDomain;
  useEffect(() => { setRange(null); }, [filterToSelected]);

  const lanes = useMemo(() =>
    TIMELINE_LANE_ORDER.filter((cat) => visibleEvents.some((e) => e.category === cat)),
  [visibleEvents]);

  const marginLeft = 118;
  const marginRight = 24;
  const laneHeight = 58;
  const topPad = 18;
  const axisHeight = 34;
  const height = topPad + Math.max(1, lanes.length) * laneHeight + axisHeight;
  const plotWidth = Math.max(220, width - marginLeft - marginRight);
  const xForTime = (time: number) => marginLeft + ((time - domain[0]) / (domain[1] - domain[0])) * plotWidth;
  const timeForX = (x: number) => domain[0] + ((x - marginLeft) / plotWidth) * (domain[1] - domain[0]);

  const inRange = useMemo(() => visibleEvents.filter((e) => {
    const t = parseTimelineDate(e.date).getTime();
    return t >= domain[0] && t <= domain[1];
  }), [visibleEvents, domain]);

  const clusters = useMemo(() =>
    clusterTimelineEvents(inRange, xForTime, 30),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [inRange, domain, width]);

  const ticks = useMemo(() => timelineTicks(domain[0], domain[1], plotWidth), [domain, plotWidth]);
  const laneY = (cat: TimelineEventCategory) => topPad + lanes.indexOf(cat) * laneHeight + laneHeight / 2;

  // Major-event labels with greedy collision avoidance per lane.
  const labeled = useMemo(() => {
    const placed = new Map<string, Array<{ x: number; w: number }>>();
    const result = new Map<string, { text: string; anchor: 'start' | 'middle' | 'end'; dy: number }>();
    const majors = clusters
      .filter((c) => c.events.length === 1)
      .map((c) => ({ c, ev: c.events[0] }))
      .filter(({ ev }) => (ev.importance ?? 0) >= 55 || ev.category !== 'web_mention' || ev.confidence >= 88)
      .sort((a, b) => (b.ev.importance ?? 0) - (a.ev.importance ?? 0) || b.ev.confidence - a.ev.confidence);
    for (const { c, ev } of majors) {
      const x = xForTime(c.time);
      const text = smartTruncateLabel(ev.label.replace(/\s+account created\b.*$/i, ' account').replace(/\s+domain registered\b.*$/i, ' domain'), 30);
      const w = text.length * 5.6 + 8;
      const lane = placed.get(c.category) || [];
      if (lane.some((p) => Math.abs(p.x - x) < (p.w + w) / 2 + 8)) continue;
      lane.push({ x, w });
      placed.set(c.category, lane);
      const anchor = x < marginLeft + w / 2 ? 'start' : x > width - marginRight - w / 2 ? 'end' : 'middle';
      result.set(c.id, { text, anchor, dy: -17 });
    }
    return result;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clusters, domain, width]);

  const zoomBy = (factor: number) => {
    const [a, b] = domain;
    const center = (a + b) / 2;
    const half = ((b - a) / 2) * factor;
    const minHalf = 3 * 86_400_000;
    setRange([center - Math.max(minHalf, half), center + Math.max(minHalf, half)]);
  };

  const activateCluster = (cluster: TimelineCluster) => {
    if (cluster.events.length > 1) {
      const times = cluster.events.map((e) => parseTimelineDate(e.date).getTime());
      const pad = Math.max(14 * 86_400_000, (Math.max(...times) - Math.min(...times)) * 0.8);
      setRange([Math.min(...times) - pad, Math.max(...times) + pad]);
      return;
    }
    const ev = cluster.events[0];
    if (onSelectEvent) onSelectEvent(ev);
    else if (isSafeHttpUrl(ev.sourceUrl)) window.open(ev.sourceUrl, '_blank', 'noopener,noreferrer');
  };

  const svgPoint = (e: React.PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: (e.clientX - rect.left) * (width / rect.width),
      y: (e.clientY - rect.top) * (height / rect.height),
    };
  };

  const activeRaw = hovered || focused;
  const active = activeRaw ? clusters.find((c) => c.id === activeRaw.id) || null : null;
  const matchingCandidateCount = selectedCandidateId
    ? events.filter((ev) => ev.candidateId === selectedCandidateId).length : 0;
  const earliest = visibleEvents[0];
  const latest = visibleEvents[visibleEvents.length - 1];

  return (
    <div data-testid="chronology-timeline-chart"
      className="p-3.5 rounded-md bg-[#1A1917] border border-[#312F2B] flex flex-col gap-2 relative">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Calendar className="w-3.5 h-3.5 text-[#D97757] shrink-0" />
          <span className="text-[11px] font-mono uppercase tracking-wider text-[#A6A29A]">Chronological Timeline</span>
          {earliest && latest && (
            <span className="text-[10px] font-mono text-[#6E6A63]">
              {formatEventDate(earliest)} → {formatEventDate(latest)}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {selectedCandidateId && matchingCandidateCount > 0 && (
            <button type="button" onClick={() => setFilterToSelected((p) => !p)}
              title={selectedCandidateLabel ? `Toggle filtering to ${selectedCandidateLabel}` : 'Filter to selected candidate'}
              className={`px-2 py-1 rounded border text-[10px] font-mono cursor-pointer ${filterToSelected
                ? 'bg-[#D97757] border-[#D97757] text-[#141311] font-semibold'
                : 'bg-[#141311] border-[#312F2B] text-[#A6A29A] hover:text-[#ECEAE4]'}`}>
              {filterToSelected ? `Selected (${matchingCandidateCount})` : `Highlight (${matchingCandidateCount})`}
            </button>
          )}
          {[
            { label: 'Zoom timeline in', icon: <Plus className="w-3 h-3" />, fn: () => zoomBy(0.55) },
            { label: 'Zoom timeline out', icon: <Minus className="w-3 h-3" />, fn: () => zoomBy(1.8) },
            { label: 'Fit timeline to data', icon: <Maximize className="w-3 h-3" />, fn: () => setRange(null) },
          ].map((b) => (
            <button key={b.label} type="button" aria-label={b.label} title={b.label} onClick={b.fn}
              className="p-1.5 rounded bg-[#141311] hover:bg-[#22211E] border border-[#312F2B] text-[#A6A29A] hover:text-[#ECEAE4] cursor-pointer">
              {b.icon}
            </button>
          ))}
          <span className="text-[11px] font-mono text-[#D97757] ml-1">
            {inRange.length}{range ? `/${visibleEvents.length}` : ''} {visibleEvents.length === 1 ? 'event' : 'events'}
          </span>
        </div>
      </div>

      {visibleEvents.length === 0 ? (
        <div className="h-36 rounded bg-[#141311] border border-dashed border-[#2A2824] flex flex-col items-center justify-center text-center px-4">
          <Calendar className="w-6 h-6 text-[#3E3B36] mb-2" />
          <span className="text-xs text-[#A6A29A]">No timestamped footprint events yet.</span>
          <span className="text-[10px] font-mono text-[#6E6A63] mt-1">
            Add an alias, email, or domain to pull account-creation and registration dates.
          </span>
        </div>
      ) : (
        <div ref={containerRef} className="relative rounded bg-[#141311] border border-[#2A2824] overflow-hidden">
          <svg viewBox={`0 0 ${width} ${height}`} className="w-full block select-none"
            style={{ height }} role="group"
            aria-label="Chronological timeline of public footprint events. Drag to zoom a range, double-click to reset."
            onMouseLeave={() => { setHovered(null); setBrush(null); }}
            onDoubleClick={() => setRange(null)}
            onPointerDown={(e) => {
              if ((e.target as Element).closest?.('[data-timeline-event]')) return;
              const p = svgPoint(e);
              if (p.x >= marginLeft) setBrush({ startX: p.x, currentX: p.x });
            }}
            onPointerMove={(e) => { if (brush) setBrush({ ...brush, currentX: svgPoint(e).x }); }}
            onPointerUp={() => {
              if (brush && Math.abs(brush.currentX - brush.startX) > 28) {
                const a = timeForX(Math.min(brush.startX, brush.currentX));
                const b = timeForX(Math.max(brush.startX, brush.currentX));
                if (b - a > 86_400_000) setRange([a, b]);
              }
              setBrush(null);
            }}
          >
            {/* Lane bands + labels */}
            {lanes.map((cat, i) => {
              const y = topPad + i * laneHeight;
              const meta = CATEGORY_META[cat];
              const count = visibleEvents.filter((e) => e.category === cat).length;
              return (
                <g key={cat}>
                  <rect x={0} y={y} width={width} height={laneHeight}
                    fill={i % 2 === 0 ? '#171614' : '#141311'} />
                  <line x1={marginLeft} y1={y + laneHeight / 2} x2={width - marginRight}
                    y2={y + laneHeight / 2} stroke="#2A2824" strokeWidth={1} />
                  <circle cx={16} cy={y + laneHeight / 2} r={4} fill={meta.color} />
                  <text x={26} y={y + laneHeight / 2 - 1} fill="#C9C5BC" fontSize={9.5}
                    fontFamily="IBM Plex Mono, monospace">{meta.label}</text>
                  <text x={26} y={y + laneHeight / 2 + 12} fill="#6E6A63" fontSize={8.5}
                    fontFamily="IBM Plex Mono, monospace">{count} event{count === 1 ? '' : 's'}</text>
                </g>
              );
            })}

            {/* Gridlines + axis */}
            {ticks.map((tick) => {
              const x = xForTime(tick.time);
              if (x < marginLeft - 2 || x > width - marginRight + 2) return null;
              return (
                <g key={tick.time}>
                  <line x1={x} y1={topPad} x2={x} y2={height - axisHeight}
                    stroke={tick.major ? '#332F2A' : '#24221F'} strokeWidth={1} />
                  <line x1={x} y1={height - axisHeight} x2={x} y2={height - axisHeight + 6}
                    stroke="#524E47" strokeWidth={1} />
                  <text x={x} y={height - axisHeight + 20} textAnchor="middle"
                    fill={tick.major ? '#B8B3A8' : '#8E8A82'} fontSize={10}
                    fontFamily="IBM Plex Mono, monospace">{tick.label}</text>
                </g>
              );
            })}
            <line x1={marginLeft} y1={height - axisHeight} x2={width - marginRight}
              y2={height - axisHeight} stroke="#3E3B36" strokeWidth={1.5} />

            {/* Today marker when in range */}
            {Date.now() >= domain[0] && Date.now() <= domain[1] && (
              <g>
                <line x1={xForTime(Date.now())} y1={topPad} x2={xForTime(Date.now())}
                  y2={height - axisHeight} stroke="#D97757" strokeWidth={1} strokeDasharray="3 4" opacity={0.65} />
                <text x={xForTime(Date.now())} y={topPad - 5} textAnchor="middle" fill="#D97757"
                  fontSize={8.5} fontFamily="IBM Plex Mono, monospace">today</text>
              </g>
            )}

            {brush && (
              <rect x={Math.min(brush.startX, brush.currentX)} y={topPad}
                width={Math.abs(brush.currentX - brush.startX)} height={height - axisHeight - topPad}
                fill="#D97757" fillOpacity={0.14} stroke="#D97757" strokeOpacity={0.6} />
            )}

            {/* Events */}
            {clusters.map((cluster) => {
              const meta = CATEGORY_META[cluster.category];
              const x = xForTime(cluster.time);
              const y = laneY(cluster.category);
              const isActive = active?.id === cluster.id;
              const isCluster = cluster.events.length > 1;
              const ev = cluster.events[0];
              const isHighlighted = Boolean(selectedCandidateId) &&
                cluster.events.some((e) => e.candidateId === selectedCandidateId);
              const isDimmed = Boolean(selectedCandidateId) && !isHighlighted && !filterToSelected;
              const label = labeled.get(cluster.id);
              const r = isCluster ? 11 : isActive ? 8 : 6.5;
              return (
                <g key={cluster.id} data-timeline-event="true"
                  data-testid={`timeline-node-${ev.id}`}
                  opacity={isDimmed && !isActive ? 0.3 : 1}
                  style={reducedMotion ? undefined : { transition: 'opacity 160ms ease' }}
                  className="cursor-pointer outline-none" tabIndex={0} role="button"
                  aria-label={isCluster
                    ? `${cluster.events.length} ${meta.label} events around ${formatEventDate(ev)}. Activate to zoom.`
                    : `${formatEventDate(ev)} — ${meta.label}: ${ev.label}`}
                  onMouseEnter={() => setHovered(cluster)}
                  onMouseLeave={() => setHovered(null)}
                  onFocus={() => setFocused(cluster)}
                  onBlur={() => setFocused(null)}
                  onClick={() => activateCluster(cluster)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activateCluster(cluster); }
                  }}
                >
                  <title>{isCluster ? `${cluster.events.length} events` : `${formatEventDate(ev)} · ${ev.label}`}</title>
                  {(isActive || isHighlighted) && (
                    <circle cx={x} cy={y} r={r + 6} fill={meta.color} opacity={0.22} />
                  )}
                  <circle cx={x} cy={y} r={r} fill={meta.color}
                    stroke={activeFocusValue && cluster.events.some((e) => e.sourceUrl === activeFocusValue) ? '#D97757' : '#141311'}
                    strokeWidth={2} />
                  <text x={x} y={y + (isCluster ? 3.5 : 3)} textAnchor="middle"
                    fill="#141311" fontSize={isCluster ? 9 : meta.glyph.length > 1 ? 6.5 : 8.5}
                    fontWeight={700} fontFamily="IBM Plex Mono, monospace" pointerEvents="none">
                    {isCluster ? cluster.events.length : meta.glyph}
                  </text>
                  {label && (
                    <text x={label.anchor === 'start' ? marginLeft + 2 : label.anchor === 'end' ? width - marginRight - 2 : x}
                      y={y + label.dy} textAnchor={label.anchor} fill={isActive ? '#FFFFFF' : '#C9C5BC'}
                      stroke="#141311" strokeWidth={3.5} strokeLinejoin="round"
                      style={{ paintOrder: 'stroke' }} fontSize={10}
                      fontFamily="IBM Plex Mono, monospace" pointerEvents="none">
                      {label.text}
                    </text>
                  )}
                  {(isActive || (visibleEvents.length <= 4 && !isCluster)) && (
                    <text x={x} y={y + 22} textAnchor="middle" fill="#8E8A82"
                      stroke="#141311" strokeWidth={3} strokeLinejoin="round"
                      style={{ paintOrder: 'stroke' }} fontSize={8.5}
                      fontFamily="IBM Plex Mono, monospace" pointerEvents="none">
                      {formatEventDate(ev)} · {relativeAgeLabel(cluster.time)}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>

          {active && (
            <div data-testid="timeline-tooltip"
              style={{ left: Math.max(8, Math.min(width - 380, xForTime(active.time) - 150)) }}
              className="absolute bottom-2.5 w-[360px] max-w-[94%] px-3 py-2 rounded bg-[#100F0E]/95 border border-[#3E3B36] shadow-lg text-xs pointer-events-none">
              {active.events.length > 1 ? (
                <div>
                  <div className="font-mono text-[10px] text-[#ECEAE4] font-semibold">
                    {active.events.length} {CATEGORY_META[active.category].label} events
                    <span className="text-[#8E8A82] font-normal"> · click to zoom in</span>
                  </div>
                  <ul className="mt-1 space-y-0.5">
                    {active.events.slice(0, 5).map((ev) => (
                      <li key={ev.id} className="text-[11px] text-[#C9C5BC] truncate">
                        <span className="font-mono text-[#8E8A82]">{formatEventDate(ev)}</span> · {ev.label}
                      </li>
                    ))}
                    {active.events.length > 5 && (
                      <li className="text-[10px] font-mono text-[#6E6A63]">+{active.events.length - 5} more</li>
                    )}
                  </ul>
                </div>
              ) : (() => {
                const ev = active.events[0];
                const meta = CATEGORY_META[ev.category];
                return (
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono text-[10px] text-[#ECEAE4] font-semibold">{formatEventDate(ev)}</span>
                        <span className="text-[10px] font-mono text-[#8E8A82]">{relativeAgeLabel(active.time)}</span>
                        <span className={`px-1.5 py-0.5 rounded border text-[9px] font-mono ${meta.badgeClass}`}>{meta.label}</span>
                        <span className="text-[10px] font-mono text-[#8E8A82]">{ev.confidence}% conf</span>
                        {ev.source && <span className="text-[10px] font-mono text-[#6E6A63]">via {ev.source}</span>}
                      </div>
                      <div className="text-xs text-[#ECEAE4] break-words mt-0.5">{ev.label}</div>
                    </div>
                    {isSafeHttpUrl(ev.sourceUrl) && (
                      <a href={ev.sourceUrl} target="_blank" rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[10px] font-mono text-[#D97757] hover:underline shrink-0 pointer-events-auto">
                        {previewDomain(ev.sourceUrl)} <ExternalLink className="w-2.5 h-2.5" />
                      </a>
                    )}
                  </div>
                );
              })()}
            </div>
          )}
        </div>
      )}
      {visibleEvents.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono text-[#6E6A63]">
          <span>{range ? 'Zoomed — double-click or Fit to reset' : 'Drag across the timeline to zoom a range'}</span>
          <span>Clusters expand on click</span>
        </div>
      )}
    </div>
  );
};
