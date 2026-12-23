import React, { useMemo, useState } from 'react';
import { AtSign, ExternalLink, GitCompare, Globe, Mail, X } from 'lucide-react';
import type { PersonTraceHistoryRecord } from '../types/persontrace';
import { compareSavedSubjects } from '../utils/caseComparison';

interface CompareSubjectsModalProps {
  isOpen: boolean;
  onClose: () => void;
  history: PersonTraceHistoryRecord[];
  initialLeftId?: string;
}

export const CompareSubjectsModal: React.FC<CompareSubjectsModalProps> = ({
  isOpen,
  onClose,
  history,
  initialLeftId,
}) => {
  const [leftId, setLeftId] = useState(initialLeftId || history[0]?.id || '');
  const [rightId, setRightId] = useState(history[1]?.id || history[0]?.id || '');

  const resolvedLeftId = history.some((h) => h.id === leftId) ? leftId : history[0]?.id || '';
  const resolvedRightId =
    history.some((h) => h.id === rightId && h.id !== resolvedLeftId)
      ? rightId
      : history.find((h) => h.id !== resolvedLeftId)?.id || '';

  const report = useMemo(() => {
    const left = history.find((h) => h.id === resolvedLeftId);
    const right = history.find((h) => h.id === resolvedRightId);
    if (!left || !right || left.id === right.id) return null;
    return compareSavedSubjects(left, right);
  }, [history, resolvedLeftId, resolvedRightId]);

  if (!isOpen) return null;

  return (
    <div
      data-testid="compare-subjects-modal"
      role="dialog"
      aria-modal="true"
      aria-label="Compare Saved Subjects"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl max-h-[85vh] flex flex-col bg-[#1A1917] border border-[#312F2B] rounded-lg shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-3.5 bg-[#141311] border-b border-[#2A2824]">
          <div className="flex items-center gap-2">
            <GitCompare className="w-4 h-4 text-[#D97757]" />
            <div>
              <h2 className="text-sm font-semibold text-[#ECEAE4]">Compare Saved Subjects</h2>
              <p className="text-[11px] font-mono text-[#8E8A82]">
                Find shared domains, handles, emails, organizations &amp; URLs across traces
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#22211E] hover:bg-[#2C2A26] border border-[#312F2B] text-xs font-mono text-[#A6A29A] hover:text-[#ECEAE4] cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
            Close
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-4">
          {history.length < 2 ? (
            <p className="text-xs text-[#A6A29A] py-8 text-center">
              Save at least two traces in Recent Traces to compare subjects for shared links.
            </p>
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="space-y-1 text-[10px] font-mono uppercase tracking-wider text-[#A6A29A]">
                  <span>Subject A</span>
                  <select
                    value={resolvedLeftId}
                    onChange={(e) => setLeftId(e.target.value)}
                    className="w-full px-2.5 py-2 rounded bg-[#141311] border border-[#312F2B] text-xs font-mono text-[#ECEAE4] focus:outline-none focus:border-[#D97757]"
                  >
                    {history.map((h) => (
                      <option key={h.id} value={h.id}>
                        {h.label} ({h.hitCount} hits)
                      </option>
                    ))}
                  </select>
                </label>

                <label className="space-y-1 text-[10px] font-mono uppercase tracking-wider text-[#A6A29A]">
                  <span>Subject B</span>
                  <select
                    value={resolvedRightId}
                    onChange={(e) => setRightId(e.target.value)}
                    className="w-full px-2.5 py-2 rounded bg-[#141311] border border-[#312F2B] text-xs font-mono text-[#ECEAE4] focus:outline-none focus:border-[#D97757]"
                  >
                    {history.map((h) => (
                      <option key={h.id} value={h.id}>
                        {h.label} ({h.hitCount} hits)
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {report && (
                <div className="space-y-3">
                  <div className="p-3 rounded-md bg-[#141311] border border-[#2A2824] flex items-center justify-between">
                    <div className="text-xs text-[#ECEAE4]">
                      <span className="font-semibold">{report.leftLabel}</span>
                      <span className="text-[#8E8A82] mx-2">vs.</span>
                      <span className="font-semibold">{report.rightLabel}</span>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded border text-[11px] font-mono font-semibold ${
                        report.overlapScore >= 50
                          ? 'bg-emerald-950/60 border-emerald-500/40 text-emerald-300'
                          : report.overlapScore > 0
                            ? 'bg-amber-950/60 border-amber-500/40 text-amber-300'
                            : 'bg-[#1A1917] border-[#312F2B] text-[#8E8A82]'
                      }`}
                    >
                      Overlap score: {report.overlapScore}%
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                    <div className="p-3 rounded bg-[#22211E] border border-[#312F2B] space-y-1.5">
                      <div className="text-[10px] font-mono uppercase text-[#A6A29A] inline-flex items-center gap-1">
                        <Globe className="w-3 h-3 text-indigo-400" />
                        Shared Domains ({report.sharedDomains.length})
                      </div>
                      {report.sharedDomains.length === 0 ? (
                        <div className="text-[11px] text-[#6E6A63]">None</div>
                      ) : (
                        <div className="flex flex-wrap gap-1">
                          {report.sharedDomains.map((d) => (
                            <span
                              key={d}
                              className="px-1.5 py-0.5 rounded bg-[#141311] border border-indigo-500/30 font-mono text-[10px] text-indigo-200"
                            >
                              {d}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="p-3 rounded bg-[#22211E] border border-[#312F2B] space-y-1.5">
                      <div className="text-[10px] font-mono uppercase text-[#A6A29A] inline-flex items-center gap-1">
                        <AtSign className="w-3 h-3 text-sky-400" />
                        Shared Handles &amp; Emails ({report.sharedHandles.length + report.sharedEmails.length})
                      </div>
                      {report.sharedHandles.length === 0 && report.sharedEmails.length === 0 ? (
                        <div className="text-[11px] text-[#6E6A63]">None</div>
                      ) : (
                        <div className="flex flex-wrap gap-1">
                          {report.sharedHandles.map((h) => (
                            <span
                              key={h}
                              className="px-1.5 py-0.5 rounded bg-[#141311] border border-sky-500/30 font-mono text-[10px] text-sky-200"
                            >
                              @{h}
                            </span>
                          ))}
                          {report.sharedEmails.map((em) => (
                            <span
                              key={em}
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#141311] border border-amber-500/30 font-mono text-[10px] text-amber-200"
                            >
                              <Mail className="w-2.5 h-2.5" />
                              {em}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>

                  {report.sharedOrganizations.length > 0 && (
                    <div className="p-3 rounded bg-[#22211E] border border-[#312F2B] space-y-1.5">
                      <div className="text-[10px] font-mono uppercase text-[#A6A29A]">
                        Shared Organizations ({report.sharedOrganizations.length})
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {report.sharedOrganizations.map((org) => (
                          <span
                            key={org}
                            className="px-2 py-0.5 rounded bg-[#141311] border border-[#312F2B] font-mono text-[10px] text-[#ECEAE4]"
                          >
                            {org}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {report.sharedUrls.length > 0 && (
                    <div className="p-3 rounded bg-[#22211E] border border-[#312F2B] space-y-1.5">
                      <div className="text-[10px] font-mono uppercase text-[#A6A29A]">
                        Shared Exact Source URLs ({report.sharedUrls.length})
                      </div>
                      <ul className="space-y-1">
                        {report.sharedUrls.map((u) => (
                          <li key={u.url} className="truncate">
                            <a
                              href={u.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-[11px] text-[#D97757] hover:underline"
                            >
                              <span>{u.title || u.domain}</span>
                              <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                            </a>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
