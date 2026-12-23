import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as d3 from 'd3';
import { ExternalLink, Network, RotateCcw } from 'lucide-react';
import type {
  EntityGraphEdge,
  EntityGraphNode,
  GraphNodeType,
} from '../types/persontrace';

interface EntityGraphChartProps {
  nodes: EntityGraphNode[];
  edges: EntityGraphEdge[];
  selectedCandidateId?: string | null;
  onSelectCandidate?: (candidateId: string) => void;
  onFocusNode?: (node: EntityGraphNode) => void;
}

interface SimNode extends d3.SimulationNodeDatum {
  id: string;
  label: string;
  type: GraphNodeType;
  confidence?: number;
  url?: string;
  meta?: string;
}

interface SimLink extends d3.SimulationLinkDatum<SimNode> {
  relation: string;
  weight: number;
}

const NODE_META: Record<GraphNodeType, { label: string; color: string; radius: number }> = {
  seed: { label: 'Seed', color: '#D97757', radius: 13 },
  candidate: { label: 'Candidate', color: '#10B981', radius: 11 },
  username: { label: 'Username', color: '#38BDF8', radius: 8.5 },
  email: { label: 'Email', color: '#F59E0B', radius: 8.5 },
  domain: { label: 'Domain', color: '#818CF8', radius: 9 },
  source_domain: { label: 'Source', color: '#94A3B8', radius: 6.5 },
};

function isSafeHttpUrl(urlStr?: string): boolean {
  if (!urlStr) return false;
  try {
    const parsed = new URL(urlStr);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export const EntityGraphChart: React.FC<EntityGraphChartProps> = ({
  nodes,
  edges,
  selectedCandidateId,
  onSelectCandidate,
  onFocusNode,
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const gRef = useRef<SVGGElement | null>(null);
  const zoomRef = useRef<d3.ZoomBehavior<SVGSVGElement, unknown> | null>(null);

  const [hoveredNode, setHoveredNode] = useState<EntityGraphNode | null>(null);
  const [hoveredEdge, setHoveredEdge] = useState<{
    sourceLabel: string;
    targetLabel: string;
    relation: string;
    weight: number;
  } | null>(null);
  const [renderTick, setRenderTick] = useState(0);
  const simNodesRef = useRef<SimNode[]>([]);
  const simLinksRef = useRef<SimLink[]>([]);

  const width = 760;
  const height = 360;

  const nodeById = useMemo(() => {
    const map = new Map<string, EntityGraphNode>();
    for (const n of nodes) map.set(n.id, n);
    return map;
  }, [nodes]);

  // Run D3 force simulation whenever graph nodes/edges change
  useEffect(() => {
    if (nodes.length === 0) {
      simNodesRef.current = [];
      simLinksRef.current = [];
      setRenderTick((t) => t + 1);
      return;
    }

    const simNodes: SimNode[] = nodes.map((n, idx) => {
      const angle = (idx / Math.max(1, nodes.length)) * Math.PI * 2;
      const radius = n.type === 'seed' ? 0 : 120 + (idx % 3) * 44;
      return {
        ...n,
        x: width / 2 + Math.cos(angle) * radius,
        y: height / 2 + Math.sin(angle) * radius,
      };
    });

    const nodeLookup = new Map(simNodes.map((n) => [n.id, n]));
    const simLinks: SimLink[] = edges
      .filter((e) => nodeLookup.has(e.source) && nodeLookup.has(e.target))
      .map((e) => ({
        source: nodeLookup.get(e.source)!,
        target: nodeLookup.get(e.target)!,
        relation: e.relation,
        weight: e.weight,
      }));

    simNodesRef.current = simNodes;
    simLinksRef.current = simLinks;

    const simulation = d3
      .forceSimulation<SimNode>(simNodes)
      .force(
        'link',
        d3
          .forceLink<SimNode, SimLink>(simLinks)
          .id((d) => d.id)
          .distance((l) => (l.relation === 'candidate_match' ? 142 : l.relation === 'mentioned_on' ? 112 : 126))
          .strength((l) => Math.max(0.18, l.weight * 0.65))
      )
      .force('charge', d3.forceManyBody().strength(-680))
      .force('center', d3.forceCenter(width / 2, height / 2))
      .force('x', d3.forceX(width / 2).strength(0.06))
      .force('y', d3.forceY(height / 2).strength(0.08))
      .force(
        'collision',
        d3.forceCollide<SimNode>().radius((d) => {
          const meta = NODE_META[d.type] || NODE_META.source_domain;
          return meta.radius + 42;
        })
      );

    let frame = 0;
    simulation.on('tick', () => {
      // Bound coordinates softly to keep layout tidy
      for (const n of simNodes) {
        n.x = Math.max(64, Math.min(width - 64, n.x ?? width / 2));
        n.y = Math.max(36, Math.min(height - 36, n.y ?? height / 2));
      }
      frame++;
      if (frame % 2 === 0 || simulation.alpha() < 0.08) {
        setRenderTick((t) => t + 1);
      }
    });

    // Attach drag behavior directly to rendered node groups on mount/update
    const svgEl = svgRef.current;
    if (svgEl) {
      const zoom = d3
        .zoom<SVGSVGElement, unknown>()
        .scaleExtent([0.45, 3])
        .on('zoom', (event) => {
          if (gRef.current) {
            gRef.current.setAttribute('transform', event.transform.toString());
          }
        });
      zoomRef.current = zoom;
      d3.select(svgEl).call(zoom);
    }

    // Store drag helper on ref via closure? Attach in separate effect below.
    const handlePointerUp = () => {
      simulation.alphaTarget(0);
    };
    window.addEventListener('pointerup', handlePointerUp);

    // Expose drag starter via SVG dataset callback stored on instance ref
    dragSimRef.current = simulation;

    return () => {
      window.removeEventListener('pointerup', handlePointerUp);
      simulation.stop();
    };
  }, [nodes, edges]);

  const dragSimRef = useRef<d3.Simulation<SimNode, SimLink> | null>(null);
  const draggingNodeRef = useRef<{ node: SimNode; moved: boolean; startX: number; startY: number } | null>(null);

  const handleResetView = () => {
    const svgEl = svgRef.current;
    const zoom = zoomRef.current;
    if (svgEl && zoom) {
      d3.select(svgEl).transition().duration(250).call(zoom.transform, d3.zoomIdentity);
    }
  };

  const handleNodePointerDown = (e: React.PointerEvent<SVGGElement>, node: SimNode) => {
    e.stopPropagation();
    const svgEl = svgRef.current;
    if (!svgEl) return;
    draggingNodeRef.current = { node, moved: false, startX: e.clientX, startY: e.clientY };
    node.fx = node.x;
    node.fy = node.y;
    dragSimRef.current?.alphaTarget(0.25).restart();
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleNodePointerMove = (e: React.PointerEvent<SVGGElement>, node: SimNode) => {
    const active = draggingNodeRef.current;
    if (!active || active.node.id !== node.id) return;
    const svgEl = svgRef.current;
    const gEl = gRef.current;
    if (!svgEl || !gEl) return;

    const dx = Math.abs(e.clientX - active.startX);
    const dy = Math.abs(e.clientY - active.startY);
    if (dx > 3 || dy > 3) active.moved = true;

    const pt = svgEl.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    const ctm = gEl.getScreenCTM();
    if (!ctm) return;
    const localPt = pt.matrixTransform(ctm.inverse());
    node.fx = localPt.x;
    node.fy = localPt.y;
    node.x = localPt.x;
    node.y = localPt.y;
    setRenderTick((t) => t + 1);
  };

  const handleNodePointerUp = (e: React.PointerEvent<SVGGElement>, node: SimNode) => {
    const active = draggingNodeRef.current;
    if (!active || active.node.id !== node.id) return;
    const wasMoved = active.moved;
    draggingNodeRef.current = null;
    node.fx = null;
    node.fy = null;
    dragSimRef.current?.alphaTarget(0);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }

    if (!wasMoved) {
      if (node.type === 'candidate' && onSelectCandidate) {
        const rawCandidateId = node.id.replace(/^candidate:/, '');
        onSelectCandidate(rawCandidateId);
      } else if (
        onFocusNode &&
        (node.type === 'domain' || node.type === 'source_domain' || node.type === 'username')
      ) {
        const raw = nodeById.get(node.id);
        if (raw) onFocusNode(raw);
      } else if (isSafeHttpUrl(node.url)) {
        window.open(node.url!, '_blank', 'noopener,noreferrer');
      }
    }
  };

  const typesPresent = useMemo(() => {
    const set = new Set<GraphNodeType>();
    for (const n of nodes) set.add(n.type);
    return Array.from(set);
  }, [nodes]);

  const simNodes = simNodesRef.current;
  const simLinks = simLinksRef.current;
  // Consume renderTick to ensure React reflects simulation updates cleanly
  void renderTick;

  return (
    <div
      data-testid="entity-graph-chart"
      className="p-3.5 rounded-md bg-[#1A1917] border border-[#312F2B] flex flex-col gap-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Network className="w-3.5 h-3.5 text-[#D97757] shrink-0" />
          <span className="text-[11px] font-mono uppercase tracking-wider text-[#A6A29A]">
            Entity Relationship Graph (D3.js)
          </span>
          <span className="text-[10px] font-mono text-[#6E6A63]">
            {nodes.length} nodes · {edges.length} links
          </span>
        </div>

        <button
          type="button"
          data-testid="entity-graph-reset-btn"
          onClick={handleResetView}
          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#141311] hover:bg-[#22211E] border border-[#312F2B] text-[10px] font-mono text-[#A6A29A] hover:text-[#ECEAE4] cursor-pointer"
        >
          <RotateCcw className="w-2.5 h-2.5" />
          Reset View
        </button>
      </div>

      {nodes.length === 0 ? (
        <div className="h-64 rounded bg-[#141311] border border-dashed border-[#2A2824] flex flex-col items-center justify-center text-center px-4">
          <span className="text-xs text-[#A6A29A]">
            No relationship graph data available yet.
          </span>
          <span className="text-[10px] font-mono text-[#6E6A63] mt-1">
            Run a trace with seed identifiers to map candidates, handles, emails, and domains.
          </span>
        </div>
      ) : (
        <>
          <div className="rounded bg-[#141311] border border-[#2A2824] overflow-hidden relative">
            <svg
              ref={svgRef}
              viewBox={`0 0 ${width} ${height}`}
              className="w-full h-[340px] block select-none cursor-grab active:cursor-grabbing"
              role="img"
              aria-label="Interactive force-directed entity relationship graph"
              onMouseLeave={() => {
                setHoveredNode(null);
                setHoveredEdge(null);
              }}
            >
              <g ref={gRef}>
                {/* Edges */}
                {simLinks.map((link, idx) => {
                  const s = link.source as SimNode;
                  const t = link.target as SimNode;
                  if (
                    typeof s?.x !== 'number' ||
                    typeof s?.y !== 'number' ||
                    typeof t?.x !== 'number' ||
                    typeof t?.y !== 'number'
                  ) {
                    return null;
                  }
                  const strokeW = Math.max(1, link.weight * 3.4);
                  const isEdgeHovered =
                    hoveredEdge?.sourceLabel === s.label &&
                    hoveredEdge?.targetLabel === t.label &&
                    hoveredEdge?.relation === link.relation;
                  return (
                    <line
                      key={`edge-${idx}`}
                      x1={s.x}
                      y1={s.y}
                      x2={t.x}
                      y2={t.y}
                      stroke={isEdgeHovered ? '#D97757' : '#43403A'}
                      strokeOpacity={isEdgeHovered ? 0.95 : Math.max(0.38, link.weight * 0.85)}
                      strokeWidth={isEdgeHovered ? strokeW + 1 : strokeW}
                      className="cursor-pointer"
                      onMouseEnter={() =>
                        setHoveredEdge({
                          sourceLabel: s.label,
                          targetLabel: t.label,
                          relation: link.relation,
                          weight: link.weight,
                        })
                      }
                      onMouseLeave={() => setHoveredEdge(null)}
                    />
                  );
                })}

                {/* Nodes */}
                {simNodes.map((node) => {
                  const meta = NODE_META[node.type] || NODE_META.source_domain;
                  const isCandidateSelected =
                    node.type === 'candidate' &&
                    Boolean(selectedCandidateId) &&
                    node.id === `candidate:${selectedCandidateId}`;
                  const isHovered = hoveredNode?.id === node.id;
                  const confRatio =
                    typeof node.confidence === 'number'
                      ? Math.max(0.25, Math.min(1, node.confidence / 100))
                      : 0.5;
                  const ringRadius = meta.radius + 3 + confRatio * 5;
                  const shortLabel =
                    node.label.length > 18 ? `${node.label.slice(0, 17)}…` : node.label;

                  return (
                    <g
                      key={node.id}
                      data-testid={`graph-node-${node.type}-${node.id.replace(/[^a-z0-9_-]/gi, '_')}`}
                      transform={`translate(${node.x ?? width / 2}, ${node.y ?? height / 2})`}
                      className="cursor-pointer"
                      onPointerDown={(e) => handleNodePointerDown(e, node)}
                      onPointerMove={(e) => handleNodePointerMove(e, node)}
                      onPointerUp={(e) => handleNodePointerUp(e, node)}
                      onMouseEnter={() => setHoveredNode(nodeById.get(node.id) || null)}
                      onMouseLeave={() => setHoveredNode(null)}
                    >
                      {/* Confidence outer ring */}
                      <circle
                        r={ringRadius}
                        fill={meta.color}
                        fillOpacity={isCandidateSelected || isHovered ? 0.24 : 0.1}
                        stroke={isCandidateSelected ? '#D97757' : meta.color}
                        strokeOpacity={isCandidateSelected || isHovered ? 0.9 : 0.4}
                        strokeWidth={isCandidateSelected ? 2 : 1}
                      />
                      {/* Core node */}
                      <circle
                        r={meta.radius}
                        fill={meta.color}
                        stroke="#141311"
                        strokeWidth={1.6}
                      />
                      <text
                        y={meta.radius + 14}
                        textAnchor="middle"
                        fill={isHovered || isCandidateSelected ? '#FFFFFF' : '#ECEAE4'}
                        stroke="#141311"
                        strokeWidth={3.5}
                        strokeLinejoin="round"
                        style={{ paintOrder: 'stroke' }}
                        fontSize={node.type === 'seed' || node.type === 'candidate' ? 10.5 : 9.5}
                        fontFamily="IBM Plex Mono, monospace"
                        fontWeight={node.type === 'seed' || isCandidateSelected ? 600 : 400}
                      >
                        {shortLabel}
                      </text>
                    </g>
                  );
                })}
              </g>
            </svg>
          </div>

          {/* Hover status / tooltip strip */}
          {(hoveredNode || hoveredEdge) && (
            <div
              data-testid="entity-graph-tooltip"
              className="px-3 py-2 rounded bg-[#141311] border border-[#3E3B36] text-xs flex flex-wrap items-center justify-between gap-2"
            >
              {hoveredNode ? (
                <>
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{
                        backgroundColor:
                          (NODE_META[hoveredNode.type] || NODE_META.source_domain).color,
                      }}
                    />
                    <span className="font-mono text-[10px] uppercase text-[#A6A29A]">
                      {(NODE_META[hoveredNode.type] || NODE_META.source_domain).label}
                    </span>
                    <span className="text-[#ECEAE4] font-medium truncate">
                      {hoveredNode.label}
                    </span>
                    {hoveredNode.meta && (
                      <span className="text-[10px] font-mono text-[#8E8A82]">
                        · {hoveredNode.meta}
                      </span>
                    )}
                    {typeof hoveredNode.confidence === 'number' && (
                      <span className="text-[10px] font-mono text-emerald-300">
                        · {hoveredNode.confidence}% conf
                      </span>
                    )}
                  </div>
                  {hoveredNode.type === 'candidate' ? (
                    <span className="text-[10px] font-mono text-[#D97757]">
                      Click node to select dossier
                    </span>
                  ) : (
                    isSafeHttpUrl(hoveredNode.url) && (
                      <a
                        href={hoveredNode.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[10px] font-mono text-[#D97757] hover:underline shrink-0"
                      >
                        Open link
                        <ExternalLink className="w-2.5 h-2.5" />
                      </a>
                    )
                  )}
                </>
              ) : (
                hoveredEdge && (
                  <div className="flex flex-wrap items-center gap-2 font-mono text-[10px]">
                    <span className="text-[#ECEAE4]">{hoveredEdge.sourceLabel}</span>
                    <span className="text-[#D97757]">—[{hoveredEdge.relation}]→</span>
                    <span className="text-[#ECEAE4]">{hoveredEdge.targetLabel}</span>
                    <span className="text-[#8E8A82]">
                      (weight {Math.round(hoveredEdge.weight * 100)}%)
                    </span>
                  </div>
                )
              )}
            </div>
          )}

          {/* Legend */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-[#2A2824]">
            <div className="flex flex-wrap items-center gap-3">
              {typesPresent.map((type) => {
                const meta = NODE_META[type] || NODE_META.source_domain;
                return (
                  <span
                    key={type}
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
            <span className="text-[10px] font-mono text-[#6E6A63]">
              Drag nodes · Scroll to zoom · Click nodes to filter evidence
            </span>
          </div>
        </>
      )}
    </div>
  );
};
