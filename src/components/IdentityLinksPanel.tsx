import React from 'react';
import { BadgeCheck, Link2, ShieldQuestion } from 'lucide-react';
import type { IdentityGraph } from '../types/persontrace';

export const IdentityLinksPanel: React.FC<{ graph?: IdentityGraph }> = ({ graph }) => {
  if (!graph || graph.links.length === 0) return null;
  const verified = graph.links.filter((l) => l.verified);
  const oneWay = graph.links.filter((l) => !l.verified);
  const renderLink = (l: IdentityGraph['links'][number]) => (
    <li key={l.id} className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono">
      {l.verified
        ? <BadgeCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
        : <ShieldQuestion className="w-3.5 h-3.5 text-amber-400 shrink-0" />}
      <a href={l.fromUrl} target="_blank" rel="noreferrer" className="text-sky-300 hover:underline break-all">{l.fromUrl.replace(/^https?:\/\//, '')}</a>
      <span className="text-[#8E8A82]">→</span>
      <a href={l.toUrl} target="_blank" rel="noreferrer" className="text-sky-300 hover:underline break-all">{l.toUrl.replace(/^https?:\/\//, '')}</a>
      <span className="text-[#A6A29A]">{l.detail}</span>
    </li>
  );
  return (
    <section data-testid="identity-links-panel" className="p-3.5 rounded-md bg-[#141311] border border-[#2A2824] space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider text-[#A6A29A]">
          <Link2 className="w-3.5 h-3.5 text-[#D97757]" />
          Identity Links (depth-2 expansion)
        </span>
        <span className="text-[10px] font-mono text-[#8E8A82]">
          {graph.nodes.length} nodes · {verified.length} verified · {oneWay.length} unverified
          {graph.truncated ? ' · budget-truncated' : ''}
        </span>
      </div>
      {verified.length > 0 && <ul className="space-y-1">{verified.map(renderLink)}</ul>}
      {oneWay.length > 0 && (
        <details>
          <summary className="text-[11px] font-mono text-[#A6A29A] cursor-pointer">
            {oneWay.length} unverified link(s) — one-way or avatar matches, treat as leads
          </summary>
          <ul className="space-y-1 mt-1">{oneWay.map(renderLink)}</ul>
        </details>
      )}
    </section>
  );
};
