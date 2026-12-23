import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as d3 from 'd3';
import { Check, ExternalLink, Maximize, Minus, Network, Plus, RotateCcw, Search } from 'lucide-react';
import type { EntityGraphEdge, EntityGraphNode, GraphNodeType } from '../types/persontrace';
import {
  fitTransform,
  graphLabelPriority,
  graphNodeRadius,
  neighborhoodIds,
  nodeInitials,
  smartTruncateLabel,
  visibleLabelIds,
  type FitTransform,
} from '../utils/vizHelpers';

interface EntityGraphChartProps {
  nodes: EntityGraphNode[];
  edges: EntityGraphEdge[];
  selectedCandidateId?: string | null;
  onSelectCandidate?: (candidateId: string) => void;
  onFocusNode?: (node: EntityGraphNode) => void;
}

interface SimNode extends d3.SimulationNodeDatum, EntityGraphNode { degree: number; radius: number }
interface SimLink extends d3.SimulationLinkDatum<SimNode> {
  relation: string; weight: number; verified?: boolean; detail?: string; curve: number;
}

const NODE_META: Record<GraphNodeType, { label: string; color: string }> = {
  seed: { label: 'Seed', color: '#D97757' },
  candidate: { label: 'Candidate', color: '#10B981' },
  organization: { label: 'Organization', color: '#F472B6' },
  username: { label: 'Username', color: '#38BDF8' },
  email: { label: 'Email', color: '#F59E0B' },
  domain: { label: 'Domain', color: '#818CF8' },
  source_domain: { label: 'Source', color: '#94A3B8' },
};

const RELATION_LABELS: Record<string, string> = {
  candidate_match: 'Candidate match', username_match: 'Username match', exact_email: 'Exact email',
  domain_match: 'Domain match', mentioned_on: 'Mentioned on', extracted_handle: 'Extracted handle',
  dhash_avatar: 'Avatar match', verified_link: 'Verified identity link', identity_link: 'Identity link',
  rel_me: 'rel="me" link', keybase_proof: 'Keybase proof', bio_link: 'Bio link',
  founded: 'Founded', owner: 'Owner of', employer: 'Employed by', position: 'Position at',
  member: 'Member of', educated_at: 'Studied at', affiliated: 'Affiliated with',
  website_link: 'Website link', avatar_match: 'Avatar match', profile_link: 'Profile link',
};

function isSafeHttpUrl(urlStr?: string): boolean {
  if (!urlStr) return false;
  try {
    const p = new URL(urlStr);
    return p.protocol === 'http:' || p.protocol === 'https:';
  } catch { return false; }
}

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReduced(mq.matches);
    const fn = (e: MediaQueryListEvent) => setReduced(e.matches);
    mq.addEventListener?.('change', fn);
    return () => mq.removeEventListener?.('change', fn);
  }, []);
  return reduced;
}

export const EntityGraphChart: React.FC<EntityGraphChartProps> = ({
  nodes, edges, selectedCandidateId, onSelectCandidate, onFocusNode,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const zoomRef = useRef<d3.ZoomBehavior<SVGSVGElement, unknown> | null>(null);
  const reducedMotion = useReducedMotion();
  const [width, setWidth] = useState(900);
  const height = nodes.length > 34 ? 470 : nodes.length > 16 ? 430 : 384;
  const [transform, setTransform] = useState<FitTransform>({ x: 0, y: 0, k: 1 });
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredEdge, setHoveredEdge] = useState<SimLink | null>(null);
  const [query, setQuery] = useState('');
  const [dragPos, setDragPos] = useState<Record<string, { x: number; y: number }>>({});
  const [brokenAvatars, setBrokenAvatars] = useState<Set<string>>(new Set());
  const dragRef = useRef<{ id: string; moved: boolean; startX: number; startY: number } | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w && w > 280) setWidth(Math.round(w));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const degreeById = useMemo(() => {
    const map = new Map<string, number>();
    for (const e of edges) {
      map.set(e.source, (map.get(e.source) || 0) + 1);
      map.set(e.target, (map.get(e.target) || 0) + 1);
    }
    return map;
  }, [edges]);

  const layout = useMemo(() => {
    if (!nodes.length) return { simNodes: [] as SimNode[], simLinks: [] as SimLink[] };
    const ring: Record<GraphNodeType, number> = {
      seed: 0, candidate: 96, organization: 128, email: 148, domain: 156, username: 168, source_domain: 204,
    };
    const sorted = [...nodes].sort((a, b) =>
      (ring[a.type] - ring[b.type]) || ((b.importance || 0) - (a.importance || 0)) || a.label.localeCompare(b.label));
    const perRing = new Map<number, number>();
    const simNodes: SimNode[] = sorted.map((n) => {
      const r = ring[n.type];
      const idx = perRing.get(r) || 0;
      perRing.set(r, idx + 1);
      const totalInRing = sorted.filter((m) => ring[m.type] === r).length;
      const angle = (idx / Math.max(1, totalInRing)) * Math.PI * 2 - Math.PI / 2 + r * 0.001;
      const degree = degreeById.get(n.id) || 0;
      return {
        ...n, degree, radius: graphNodeRadius(n, degree),
        x: width / 2 + Math.cos(angle) * r,
        y: height / 2 + Math.sin(angle) * r * 0.72,
      };
    });
    const lookup = new Map(simNodes.map((n) => [n.id, n]));
    const pairCounts = new Map<string, number>();
    const simLinks: SimLink[] = edges
      .filter((e) => lookup.has(e.source) && lookup.has(e.target))
      .map((e) => {
        const key = [e.source, e.target].sort().join('|');
        const seen = pairCounts.get(key) || 0;
        pairCounts.set(key, seen + 1);
        return {
          source: lookup.get(e.source)!, target: lookup.get(e.target)!,
          relation: e.relation, weight: e.weight, verified: e.verified, detail: e.detail,
          curve: seen === 0 ? 0 : (seen % 2 === 1 ? 1 : -1) * Math.ceil(seen / 2) * 22,
        };
      });

    const simulation = d3.forceSimulation<SimNode>(simNodes)
      .force('link', d3.forceLink<SimNode, SimLink>(simLinks).id((d) => d.id)
        .distance((l) => l.verified ? 88 : l.relation === 'candidate_match' ? 104 : l.relation === 'mentioned_on' ? 94 : 98)
        .strength((l) => Math.max(0.22, Math.min(0.9, l.weight * 0.8))))
      .force('charge', d3.forceManyBody().strength(nodes.length > 34 ? -360 : -420))
      .force('center', d3.forceCenter(width / 2, height / 2))
      .force('x', d3.forceX(width / 2).strength(0.045))
      .force('y', d3.forceY(height / 2).strength(0.07))
      .force('collision', d3.forceCollide<SimNode>().radius((d) =>
        d.radius + (d.type === 'seed' || d.type === 'candidate' ? 22 : d.type === 'source_domain' ? 13 : 18)).iterations(2))
      .stop();
    // Settle synchronously: deterministic layout, no animation churn,
    // and correct first paint (also for PDF capture).
    simulation.tick(reducedMotion ? 160 : 300);
    return { simNodes, simLinks };
    // Width is intentionally excluded: resize re-fits instead of re-laying out.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodes, edges, degreeById, height, reducedMotion]);

  const posOf = useCallback((n: SimNode) => dragPos[n.id] || { x: n.x ?? width / 2, y: n.y ?? height / 2 },
    [dragPos, width, height]);

  const fit = useCallback((animate = true) => {
    if (!layout.simNodes.length) return;
    const pts = layout.simNodes.map((n) => ({ n, ...posOf(n) }));
    const bounds = {
      minX: Math.min(...pts.map((p) => p.x - p.n.radius - 46)),
      maxX: Math.max(...pts.map((p) => p.x + p.n.radius + 46)),
      minY: Math.min(...pts.map((p) => p.y - p.n.radius - 18)),
      maxY: Math.max(...pts.map((p) => p.y + p.n.radius + 34)),
    };
    const next = fitTransform(bounds, width, height, 18, 1.5);
    const svg = svgRef.current; const zoom = zoomRef.current;
    if (svg && zoom) {
      const sel = d3.select(svg);
      const t = d3.zoomIdentity.translate(next.x, next.y).scale(next.k);
      if (animate && !reducedMotion) sel.transition().duration(320).call(zoom.transform, t);
      else sel.call(zoom.transform, t);
    } else setTransform(next);
  }, [layout, posOf, width, height, reducedMotion]);

  // Zoom behavior + auto-fit on new data.
  const dataSignature = useMemo(() => nodes.map((n) => n.id).join('|') + '#' + edges.length, [nodes, edges]);
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const zoom = d3.zoom<SVGSVGElement, unknown>()
      .scaleExtent([0.3, 3.2])
      .filter((event) => !(event.target as Element).closest?.('[data-graph-node]'))
      .on('zoom', (event) => setTransform({ x: event.transform.x, y: event.transform.y, k: event.transform.k }));
    zoomRef.current = zoom;
    d3.select(svg).call(zoom);
    return () => { d3.select(svg).on('.zoom', null); };
  }, [nodes.length]);

  useEffect(() => { setDragPos({}); setSelectedId(null); }, [dataSignature]);
  useEffect(() => { const id = requestAnimationFrame(() => fit(false)); return () => cancelAnimationFrame(id); },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [dataSignature, width]);

  const zoomBy = (factor: number) => {
    const svg = svgRef.current; const zoom = zoomRef.current;
    if (!svg || !zoom) return;
    const sel = d3.select(svg);
    if (reducedMotion) sel.call(zoom.scaleBy, factor);
    else sel.transition().duration(220).call(zoom.scaleBy, factor);
  };

  const activeId = hoveredId || focusedId || selectedId;
  const neighborhood = useMemo(() => neighborhoodIds(activeId, edges), [activeId, edges]);
  const searchMatches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return null;
    return new Set(nodes.filter((n) =>
      n.label.toLowerCase().includes(q) || (n.meta || '').toLowerCase().includes(q)).map((n) => n.id));
  }, [nodes, query]);

  const labelVisible = useMemo(() => {
    const boxes = layout.simNodes.map((n) => {
      const p = posOf(n);
      const label = smartTruncateLabel(n.label, n.type === 'candidate' ? 26 : 22);
      const forced = n.id === activeId || n.id === selectedId || searchMatches?.has(n.id);
      const zoomAllows = transform.k >= 0.72 || n.type !== 'source_domain';
      return {
        id: n.id,
        x: p.x * transform.k + transform.x,
        y: (p.y + (p.y < height / 2 ? -n.radius - 13 : n.radius + 13)) * transform.k + transform.y,
        width: Math.max(40, label.length * 5.8 + 8),
        height: n.type === 'username' ? 27 : 15,
        priority: graphLabelPriority(n, n.degree) + (forced ? 1000 : 0),
        eligible: forced || zoomAllows,
      };
    }).filter((b) => b.eligible);
    return visibleLabelIds(boxes);
  }, [layout, posOf, transform, activeId, selectedId, searchMatches]);

  const activateNode = (node: SimNode) => {
    setSelectedId((prev) => (prev === node.id ? null : node.id));
    if (node.type === 'candidate' && onSelectCandidate) {
      onSelectCandidate(node.id.replace(/^candidate:/, ''));
    } else if (onFocusNode && (node.type === 'domain' || node.type === 'source_domain' || node.type === 'username')) {
      onFocusNode(node);
    }
  };

  const toGraphCoords = (e: React.PointerEvent) => {
    const rect = svgRef.current!.getBoundingClientRect();
    const sx = (e.clientX - rect.left) * (width / rect.width);
    const sy = (e.clientY - rect.top) * (height / rect.height);
    return { x: (sx - transform.x) / transform.k, y: (sy - transform.y) / transform.k };
  };

  const typesPresent = useMemo(() => {
    const counts = new Map<GraphNodeType, number>();
    for (const n of nodes) counts.set(n.type, (counts.get(n.type) || 0) + 1);
    return [...counts.entries()];
  }, [nodes]);

  const hoveredNode = layout.simNodes.find((n) => n.id === (hoveredId || focusedId)) || null;
  const verifiedCount = edges.filter((e) => e.verified).length;

  return (
    <div data-testid="entity-graph-chart" className="p-3.5 rounded-md bg-[#1A1917] border border-[#312F2B] flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Network className="w-3.5 h-3.5 text-[#D97757] shrink-0" />
          <span className="text-[11px] font-mono uppercase tracking-wider text-[#A6A29A]">Entity Relationship Graph</span>
          <span className="text-[10px] font-mono text-[#6E6A63]">
            {nodes.length} nodes · {edges.length} links{verifiedCount ? ` · ${verifiedCount} verified` : ''}
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <label className="relative">
            <Search className="w-3 h-3 absolute left-2 top-1/2 -translate-y-1/2 text-[#6E6A63]" />
            <input
              value={query} onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && searchMatches?.size) {
                  const first = layout.simNodes.find((n) => searchMatches.has(n.id));
                  if (first) activateNode(first);
                }
              }}
              placeholder="Find node…" aria-label="Find graph node by name"
              className="w-32 pl-6 pr-2 py-1 rounded bg-[#141311] border border-[#312F2B] text-[11px] text-[#ECEAE4] placeholder-[#6E6A63] focus:outline-none focus:border-[#D97757]"
            />
          </label>
          {[
            { label: 'Zoom in', icon: <Plus className="w-3 h-3" />, fn: () => zoomBy(1.3) },
            { label: 'Zoom out', icon: <Minus className="w-3 h-3" />, fn: () => zoomBy(1 / 1.3) },
            { label: 'Fit graph to view', icon: <Maximize className="w-3 h-3" />, fn: () => fit() },
            { label: 'Reset view', icon: <RotateCcw className="w-3 h-3" />, fn: () => fit() },
          ].map((b) => (
            <button key={b.label} type="button" aria-label={b.label} title={b.label} onClick={b.fn}
              data-testid={b.label === 'Reset view' ? 'entity-graph-reset-btn' : undefined}
              className="p-1.5 rounded bg-[#141311] hover:bg-[#22211E] border border-[#312F2B] text-[#A6A29A] hover:text-[#ECEAE4] cursor-pointer">
              {b.icon}
            </button>
          ))}
        </div>
      </div>

      {nodes.length === 0 ? (
        <div className="h-64 rounded bg-[#141311] border border-dashed border-[#2A2824] flex flex-col items-center justify-center text-center px-4">
          <Network className="w-6 h-6 text-[#3E3B36] mb-2" />
          <span className="text-xs text-[#A6A29A]">No relationships mapped yet.</span>
          <span className="text-[10px] font-mono text-[#6E6A63] mt-1">
            Run a trace to connect the seed to candidates, handles, and domains.
          </span>
        </div>
      ) : (
        <>
          <div ref={containerRef} className="rounded bg-[#141311] border border-[#2A2824] overflow-hidden relative">
            <svg
              ref={svgRef} viewBox={`0 0 ${width} ${height}`}
              className="w-full block select-none cursor-grab active:cursor-grabbing"
              style={{ height }}
              role="group" aria-label="Interactive entity relationship graph. Tab through nodes, Enter selects."
              onMouseLeave={() => { setHoveredId(null); setHoveredEdge(null); }}
              onClick={(e) => { if (e.target === e.currentTarget) setSelectedId(null); }}
            >
              <defs>
                <radialGradient id="graph-vignette" cx="50%" cy="46%" r="75%">
                  <stop offset="0%" stopColor="#1E1C19" />
                  <stop offset="100%" stopColor="#141311" />
                </radialGradient>
                {layout.simNodes.filter((n) => n.avatarUrl && !brokenAvatars.has(n.id)).map((n) => (
                  <clipPath key={n.id} id={`avatar-clip-${n.id.replace(/[^a-z0-9_-]/gi, '_')}`}>
                    <circle r={n.radius - 1.5} />
                  </clipPath>
                ))}
              </defs>
              <rect x={0} y={0} width={width} height={height} fill="url(#graph-vignette)"
                onClick={() => setSelectedId(null)} />
              <g transform={`translate(${transform.x},${transform.y}) scale(${transform.k})`}>
                {layout.simLinks.map((link, idx) => {
                  const s = link.source as SimNode; const t = link.target as SimNode;
                  const sp = posOf(s); const tp = posOf(t);
                  const mx = (sp.x + tp.x) / 2; const my = (sp.y + tp.y) / 2;
                  const dx = tp.x - sp.x; const dy = tp.y - sp.y;
                  const len = Math.max(1, Math.hypot(dx, dy));
                  const cx = mx + (-dy / len) * link.curve;
                  const cy = my + (dx / len) * link.curve;
                  const inNeighborhood = !neighborhood || (neighborhood.has(s.id) && neighborhood.has(t.id));
                  const isHovered = hoveredEdge === link;
                  const stroke = link.verified ? '#34D399' : isHovered ? '#D97757' : '#57534C';
                  return (
                    <g key={`edge-${idx}`} opacity={inNeighborhood ? 1 : 0.12}
                      style={reducedMotion ? undefined : { transition: 'opacity 160ms ease' }}>
                      <path d={`M ${sp.x} ${sp.y} Q ${cx} ${cy} ${tp.x} ${tp.y}`} fill="none"
                        stroke="transparent" strokeWidth={12} className="cursor-pointer"
                        onMouseEnter={() => setHoveredEdge(link)} onMouseLeave={() => setHoveredEdge(null)}>
                        <title>{`${s.label} — ${RELATION_LABELS[link.relation] || link.relation} → ${t.label}`}</title>
                      </path>
                      <path d={`M ${sp.x} ${sp.y} Q ${cx} ${cy} ${tp.x} ${tp.y}`} fill="none"
                        stroke={stroke}
                        strokeOpacity={isHovered ? 0.98 : link.verified ? 0.85 : Math.max(0.32, link.weight * 0.72)}
                        strokeWidth={(link.verified ? 2.1 : 1) + link.weight * 1.7 + (isHovered ? 0.8 : 0)}
                        strokeDasharray={!link.verified && ['identity_link','bio_link','website_link','profile_link','avatar_match','rel_me','keybase_proof'].includes(link.relation) ? '6 4' : undefined}
                        strokeLinecap="round" pointerEvents="none" />
                      {(isHovered || (selectedId && inNeighborhood && link.relation !== 'mentioned_on' && (s.id === selectedId || t.id === selectedId))) && (
                        <text x={cx} y={cy - 5} textAnchor="middle" fontSize={9}
                          fontFamily="IBM Plex Mono, monospace" fill="#ECEAE4"
                          stroke="#141311" strokeWidth={3.5} strokeLinejoin="round" style={{ paintOrder: 'stroke' }}>
                          {link.detail && ['founded','owner','employer','position','member','educated_at'].includes(link.relation) ? link.detail : (RELATION_LABELS[link.relation] || link.relation)}
                        </text>
                      )}
                    </g>
                  );
                })}

                {layout.simNodes.map((node) => {
                  const meta = NODE_META[node.type];
                  const p = posOf(node);
                  const isSelectedCandidate = node.type === 'candidate' && selectedCandidateId &&
                    node.id === `candidate:${selectedCandidateId}`;
                  const isActive = node.id === activeId || node.id === selectedId;
                  const dimmed = searchMatches
                    ? !searchMatches.has(node.id)
                    : Boolean(neighborhood && !neighborhood.has(node.id));
                  const showLabel = labelVisible.has(node.id);
                  const label = smartTruncateLabel(node.label, node.type === 'candidate' ? 26 : 22);
                  const hasAvatar = Boolean(node.avatarUrl) && !brokenAvatars.has(node.id);
                  return (
                    <g key={node.id} data-graph-node="true"
                      data-testid={`graph-node-${node.type}-${node.id.replace(/[^a-z0-9_-]/gi, '_')}`}
                      transform={`translate(${p.x},${p.y})`}
                      opacity={dimmed ? 0.18 : 1}
                      style={reducedMotion ? undefined : { transition: 'opacity 160ms ease' }}
                      className="cursor-pointer outline-none"
                      tabIndex={0} role="button"
                      aria-label={`${meta.label}: ${node.label}${node.meta ? `, ${node.meta}` : ''}${node.verified ? ', verified identity' : ''}${typeof node.confidence === 'number' ? `, ${node.confidence}% confidence` : ''}`}
                      onMouseEnter={() => setHoveredId(node.id)}
                      onMouseLeave={() => setHoveredId(null)}
                      onFocus={() => setFocusedId(node.id)}
                      onBlur={() => setFocusedId(null)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activateNode(node); }
                        if (e.key === 'Escape') setSelectedId(null);
                      }}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        dragRef.current = { id: node.id, moved: false, startX: e.clientX, startY: e.clientY };
                        (e.currentTarget as SVGGElement).setPointerCapture(e.pointerId);
                      }}
                      onPointerMove={(e) => {
                        const drag = dragRef.current;
                        if (!drag || drag.id !== node.id) return;
                        if (Math.abs(e.clientX - drag.startX) + Math.abs(e.clientY - drag.startY) > 4) drag.moved = true;
                        if (drag.moved) setDragPos((prev) => ({ ...prev, [node.id]: toGraphCoords(e) }));
                      }}
                      onPointerUp={(e) => {
                        const drag = dragRef.current;
                        dragRef.current = null;
                        if (drag && !drag.moved) activateNode(node);
                        e.stopPropagation();
                      }}
                    >
                      <title>{node.label}{node.meta ? ` · ${node.meta}` : ''}</title>
                      {node.type === 'organization' ? (
                        <>
                          <rect x={-(node.radius + 4.5)} y={-(node.radius + 4.5)}
                            width={(node.radius + 4.5) * 2} height={(node.radius + 4.5) * 2} rx={4}
                            transform="rotate(45)" fill={meta.color}
                            fillOpacity={isActive ? 0.22 : 0.09}
                            stroke={node.id === selectedId ? '#D97757' : meta.color}
                            strokeOpacity={isActive ? 0.95 : 0.42} strokeWidth={isActive ? 2 : 1.1} />
                          <rect x={-node.radius} y={-node.radius}
                            width={node.radius * 2} height={node.radius * 2} rx={3.5}
                            transform="rotate(45)" fill={meta.color} stroke="#141311" strokeWidth={1.6} />
                        </>
                      ) : (
                        <>
                          <circle r={node.radius + (isActive ? 7 : 4.5)} fill={meta.color}
                            fillOpacity={isActive || isSelectedCandidate ? 0.22 : 0.09}
                            stroke={isSelectedCandidate || node.id === selectedId ? '#D97757' : meta.color}
                            strokeOpacity={isActive ? 0.95 : 0.42} strokeWidth={isActive ? 2 : 1.1} />
                          <circle r={node.radius} fill={meta.color} stroke="#141311" strokeWidth={1.6} />
                        </>
                      )}
                      {hasAvatar ? (
                        <image href={node.avatarUrl} x={-node.radius + 1.5} y={-node.radius + 1.5}
                          width={(node.radius - 1.5) * 2} height={(node.radius - 1.5) * 2}
                          preserveAspectRatio="xMidYMid slice"
                          clipPath={`url(#avatar-clip-${node.id.replace(/[^a-z0-9_-]/gi, '_')})`}
                          onError={() => setBrokenAvatars((prev) => new Set(prev).add(node.id))} />
                      ) : (
                        <text y={node.radius * 0.36} textAnchor="middle" fill="#141311"
                          fontSize={Math.max(7.5, node.radius * 0.72)} fontWeight={700}
                          fontFamily="IBM Plex Mono, monospace" pointerEvents="none">
                          {node.type === 'domain' || node.type === 'source_domain' ? '◍' : nodeInitials(node.label)}
                        </text>
                      )}
                      {node.verified && (
                        <g transform={`translate(${node.radius * 0.78},${-node.radius * 0.78})`}>
                          <circle r={6} fill="#10B981" stroke="#141311" strokeWidth={1.4} />
                          <path d="M -2.6 0 L -0.8 2 L 2.8 -2.2" fill="none" stroke="#06281C"
                            strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" />
                        </g>
                      )}
                      {showLabel && (
                        <>
                          <text y={p.y < height / 2 ? -node.radius - 10 : node.radius + 14} textAnchor="middle"
                            fill={isActive ? '#FFFFFF' : '#ECEAE4'}
                            stroke="#141311" strokeWidth={3.5} strokeLinejoin="round"
                            style={{ paintOrder: 'stroke' }}
                            fontSize={node.type === 'seed' || node.type === 'candidate' ? 11 : 9.5}
                            fontFamily="IBM Plex Mono, monospace"
                            fontWeight={node.type === 'seed' || node.type === 'candidate' || isActive ? 600 : 400}>
                            {label}
                          </text>
                          {(node.type === 'username' || node.type === 'organization') && node.meta && (
                            <text y={p.y < height / 2 ? -node.radius - 21 : node.radius + 25} textAnchor="middle" fill="#8E8A82"
                              stroke="#141311" strokeWidth={3} strokeLinejoin="round"
                              style={{ paintOrder: 'stroke' }} fontSize={8}
                              fontFamily="IBM Plex Mono, monospace">
                              {smartTruncateLabel(node.meta, 20)}
                            </text>
                          )}
                        </>
                      )}
                    </g>
                  );
                })}
              </g>
            </svg>

            {(hoveredNode || hoveredEdge) && (
              <div data-testid="entity-graph-tooltip"
                className="absolute left-2.5 bottom-2.5 max-w-[92%] px-3 py-2 rounded bg-[#100F0E]/95 border border-[#3E3B36] shadow-lg text-xs pointer-events-none">
                {hoveredNode ? (
                  <div className="flex items-start gap-2.5">
                    {hoveredNode.avatarUrl && !brokenAvatars.has(hoveredNode.id) && (
                      <img src={hoveredNode.avatarUrl} alt="" className="w-8 h-8 rounded-full object-cover border border-[#3E3B36]" />
                    )}
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="w-2 h-2 rounded-full" style={{ backgroundColor: NODE_META[hoveredNode.type].color }} />
                        <span className="font-mono text-[9px] uppercase tracking-wider text-[#A6A29A]">{NODE_META[hoveredNode.type].label}</span>
                        {hoveredNode.verified && (
                          <span className="inline-flex items-center gap-0.5 text-[9px] font-mono text-emerald-300">
                            <Check className="w-2.5 h-2.5" /> verified
                          </span>
                        )}
                        {hoveredNode.depth === 2 && <span className="text-[9px] font-mono text-[#8E8A82]">depth 2</span>}
                      </div>
                      <div className="text-[#ECEAE4] font-medium break-words">{hoveredNode.label}</div>
                      <div className="text-[10px] font-mono text-[#8E8A82] break-words">
                        {[hoveredNode.meta,
                          typeof hoveredNode.confidence === 'number' ? `${hoveredNode.confidence}% conf` : null,
                          `${hoveredNode.degree} link${hoveredNode.degree === 1 ? '' : 's'}`,
                          hoveredNode.provenance,
                        ].filter(Boolean).join(' · ')}
                      </div>
                      <div className="text-[9px] font-mono text-[#6E6A63] mt-0.5">
                        Click to highlight neighborhood{hoveredNode.type === 'candidate' ? ' + select dossier' : ' + filter evidence'}
                      </div>
                    </div>
                  </div>
                ) : hoveredEdge && (
                  <div className="font-mono text-[10px] text-[#ECEAE4]">
                    {(hoveredEdge.source as SimNode).label}
                    <span className={hoveredEdge.verified ? 'text-emerald-300' : 'text-[#D97757]'}>
                      {' '}—[{RELATION_LABELS[hoveredEdge.relation] || hoveredEdge.relation}
                      {hoveredEdge.verified ? ' · verified' : ''}]→{' '}
                    </span>
                    {(hoveredEdge.target as SimNode).label}
                    <span className="text-[#8E8A82]"> ({Math.round(hoveredEdge.weight * 100)}%)</span>
                    {hoveredEdge.detail && <div className="text-[#8E8A82] mt-0.5 break-words">{hoveredEdge.detail}</div>}
                  </div>
                )}
              </div>
            )}
            {nodes.length <= 2 && (
              <div className="absolute right-2.5 top-2.5 px-2.5 py-1.5 rounded bg-[#100F0E]/90 border border-[#312F2B] text-[10px] font-mono text-[#A6A29A]">
                Sparse graph — add an alias, email, or domain to expand it.
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-[#2A2824]">
            <div className="flex flex-wrap items-center gap-3">
              {typesPresent.map(([type, count]) => (
                <span key={type} className="inline-flex items-center gap-1.5 text-[10px] font-mono text-[#A6A29A]">
                  <span className="w-2 h-2 rounded-full" style={{ backgroundColor: NODE_META[type].color }} />
                  {NODE_META[type].label} <span className="text-[#6E6A63]">{count}</span>
                </span>
              ))}
              <span className="inline-flex items-center gap-1.5 text-[10px] font-mono text-[#A6A29A]">
                <svg width="22" height="4"><line x1="0" y1="2" x2="22" y2="2" stroke="#34D399" strokeWidth="2.4" /></svg>
                Verified
              </span>
              <span className="inline-flex items-center gap-1.5 text-[10px] font-mono text-[#A6A29A]">
                <svg width="22" height="4"><line x1="0" y1="2" x2="22" y2="2" stroke="#8E8A82" strokeWidth="1.6" strokeDasharray="5 3" /></svg>
                Unverified
              </span>
            </div>
            <span className="text-[10px] font-mono text-[#6E6A63]">Drag nodes · Scroll to zoom · Click to focus</span>
          </div>
          {selectedId && (() => {
            const node = nodes.find((n) => n.id === selectedId);
            return node && isSafeHttpUrl(node.url) ? (
              <a href={node.url} target="_blank" rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[10px] font-mono text-[#D97757] hover:underline self-start">
                Open {smartTruncateLabel(node.label, 32)} <ExternalLink className="w-2.5 h-2.5" />
              </a>
            ) : null;
          })()}
        </>
      )}
    </div>
  );
};
