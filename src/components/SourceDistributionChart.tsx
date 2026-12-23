import React, { useMemo } from 'react';
import * as d3 from 'd3';
import type { PersonTraceSearchHit } from '../types/persontrace';

interface SourceDistributionChartProps {
  hits: PersonTraceSearchHit[];
}

export const SourceDistributionChart: React.FC<SourceDistributionChartProps> = ({ hits }) => {
  const buckets = useMemo(() => {
    const counts = new Map<string, number>();
    for (const h of hits) {
      const key = h.platform || 'News & Web';
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    return Array.from(counts.entries())
      .map(([label, count]) => ({ label, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 6);
  }, [hits]);

  if (buckets.length === 0) return null;

  const width = 420;
  const rowH = 26;
  const labelW = 128;
  const barMaxW = width - labelW - 44;
  const height = buckets.length * rowH + 12;

  const xScale = d3
    .scaleLinear()
    .domain([0, Math.max(1, d3.max(buckets, (d) => d.count) || 1)])
    .range([0, barMaxW]);

  return (
    <div
      data-testid="source-distribution-chart"
      className="p-3.5 rounded-md bg-[#1A1917] border border-[#312F2B]"
    >
      <div className="flex items-center justify-between mb-2">
        <span className="text-[11px] font-mono uppercase tracking-wider text-[#A6A29A]">
          Source Distribution (D3.js)
        </span>
        <span className="text-[11px] font-mono text-[#D97757]">
          {hits.length} total {hits.length === 1 ? 'hit' : 'hits'}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-auto block"
        role="img"
        aria-label="Hit distribution by platform"
      >
        {buckets.map((bucket, idx) => {
          const y = idx * rowH + 6;
          const barW = Math.max(6, xScale(bucket.count));
          return (
            <g key={bucket.label} transform={`translate(0, ${y})`}>
              <text
                x={0}
                y={13}
                fill="#C8C4BC"
                fontSize={11}
                fontFamily="IBM Plex Mono, monospace"
              >
                {bucket.label.length > 16 ? `${bucket.label.slice(0, 15)}…` : bucket.label}
              </text>
              <rect
                x={labelW}
                y={3}
                width={barMaxW}
                height={14}
                rx={3}
                fill="#141311"
                stroke="#2A2824"
                strokeWidth={1}
              />
              <rect
                x={labelW}
                y={3}
                width={barW}
                height={14}
                rx={3}
                fill={idx === 0 ? '#D97757' : '#A65D46'}
              />
              <text
                x={labelW + barMaxW + 8}
                y={13}
                fill="#ECEAE4"
                fontSize={11}
                fontFamily="IBM Plex Mono, monospace"
              >
                {bucket.count}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
};
