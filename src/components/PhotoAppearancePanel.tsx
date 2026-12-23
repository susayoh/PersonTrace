import React from 'react';
import { Camera, CheckCircle2, HelpCircle, XCircle } from 'lucide-react';
import type { PhotoAppearanceAnalysis, PhotoSizeEstimate } from '../types/persontrace';

/**
 * Visible-trait estimates from the seed photo. Everything here is labeled
 * AI-estimated with per-trait confidence; height/weight show as broad
 * ranges or explicit "not estimable". Cross-checks vs Wikidata facts are
 * weak signals, shown with their verdicts and caveats.
 */
export const PhotoAppearancePanel: React.FC<{
  analysis?: PhotoAppearanceAnalysis;
  seedPhotoUrl?: string | null;
}> = ({ analysis, seedPhotoUrl }) => {
  if (!analysis) return null;

  const sizeRow = (label: string, est: PhotoSizeEstimate) => (
    <div className="flex items-baseline justify-between gap-2 text-[11px] font-mono">
      <span className="text-[#8E8A82] uppercase tracking-wider">{label}</span>
      {est.status === 'range' ? (
        <span className="text-[#ECEAE4]">
          ~{est.min}–{est.max} {est.unit}
          <span className="text-amber-400"> · ~{est.confidence}% est.</span>
        </span>
      ) : (
        <span className="text-[#A6A29A]" title={est.basis}>
          not estimable from this photo
        </span>
      )}
    </div>
  );

  return (
    <section
      data-testid="photo-appearance-panel"
      className="p-3.5 rounded-md bg-[#141311] border border-[#2A2824] space-y-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider text-[#A6A29A]">
          <Camera className="w-3.5 h-3.5 text-[#D97757]" />
          Photo Appearance (AI-estimated)
        </span>
        <span className="text-[10px] font-mono text-amber-400">
          estimated from photo · may be wrong
        </span>
      </div>

      <div className="flex items-start gap-3.5">
        {seedPhotoUrl && (
          <img
            src={seedPhotoUrl}
            alt="Seed photo"
            className="w-16 h-16 rounded-md object-cover border border-[#312F2B] shrink-0"
          />
        )}
        <div className="min-w-0 flex-1">
          {analysis.status === 'no_key' && (
            <p className="text-xs text-[#A6A29A] leading-relaxed">
              Appearance analysis needs a Gemini API key on the server. Reverse-image
              search still ran; add <code className="font-mono text-[#ECEAE4]">GEMINI_API_KEY</code>{' '}
              to enable visible-trait estimates (eye/hair color, build, age range).
            </p>
          )}
          {analysis.status === 'no_person_visible' && (
            <p className="text-xs text-[#A6A29A]">No person clearly visible in the seed photo.</p>
          )}
          {analysis.status === 'error' && (
            <p className="text-xs text-[#A6A29A]">
              Appearance analysis unavailable{analysis.error ? `: ${analysis.error}` : ''}.
            </p>
          )}
          {analysis.status === 'ok' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1.5">
              {analysis.traits.map((trait) => (
                <div
                  key={trait.key}
                  className="flex items-baseline justify-between gap-2 text-[11px] font-mono"
                  title={`${trait.label}: estimated from photo (${trait.visibility.replace('_', ' ')}), ~${trait.confidence}% confidence`}
                >
                  <span className="text-[#8E8A82] uppercase tracking-wider shrink-0">
                    {trait.label}
                  </span>
                  <span className="text-[#ECEAE4] text-right">
                    {trait.value}
                    <span className="text-amber-400"> · ~{trait.confidence}%</span>
                  </span>
                </div>
              ))}
              {sizeRow('Height', analysis.heightEstimate)}
              {sizeRow('Weight', analysis.weightEstimate)}
            </div>
          )}
        </div>
      </div>

      {analysis.crossChecks.length > 0 && (
        <div className="pt-2 border-t border-[#22211E] space-y-1">
          <div className="text-[10px] font-mono uppercase tracking-wider text-[#8E8A82]">
            Cross-check vs Wikidata (weak signal)
          </div>
          {analysis.crossChecks.map((check) => (
            <div
              key={check.trait}
              className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono"
              title={check.note}
            >
              {check.verdict === 'agrees' ? (
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              ) : check.verdict === 'conflicts' ? (
                <XCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
              ) : (
                <HelpCircle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              )}
              <span className="text-[#ECEAE4]">{check.trait}:</span>
              <span className="text-[#A6A29A]">
                photo “{check.photoValue}” vs {check.source} “{check.referenceValue}” —{' '}
                {check.verdict}
              </span>
            </div>
          ))}
        </div>
      )}

      <p className="text-[10px] font-mono text-[#8E8A82] leading-relaxed">
        {analysis.disclaimer} Ethnicity/heritage and gender identity are never inferred.
      </p>
    </section>
  );
};
