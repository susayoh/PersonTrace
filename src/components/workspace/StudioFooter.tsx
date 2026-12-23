import React from 'react';
import { HelpCircle, ShieldAlert } from 'lucide-react';
import { BrandLogoMark } from '../StartupSplashScreen';

interface StudioFooterProps {
  onOpenShortcuts: () => void;
  totalHits?: number;
  hasPhoto?: boolean;
  dHashHex?: string | null;
}

export const StudioFooter: React.FC<StudioFooterProps> = ({
  onOpenShortcuts,
  totalHits,
  hasPhoto,
  dHashHex,
}) => {
  return (
    <footer
      data-testid="studio-footer"
      className="safe-area-px safe-area-pb sm:px-6 py-2.5 bg-[#141311] border-t border-[#2A2824] flex flex-wrap items-center justify-between gap-2.5 text-xs text-[#A6A29A] shrink-0"
    >
      <div className="flex flex-wrap items-center gap-2.5 min-w-0">
        <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-[#ECEAE4] shrink-0">
          <BrandLogoMark size={13} />
          <span>Person Trace</span>
        </span>
        <span aria-hidden="true" className="text-[#3E3B36]">
          ·
        </span>
        <span
          data-testid="fcra-disclaimer"
          className="inline-flex items-center gap-1.5 text-[11px] text-[#A6A29A]"
        >
          <ShieldAlert className="w-3.5 h-3.5 text-[#D97757] shrink-0" />
          <span>
            Open-source research &amp; educational use only. Not an FCRA consumer reporting or hiring/screening tool.
          </span>
        </span>
        {typeof totalHits === 'number' && totalHits > 0 && (
          <>
            <span aria-hidden="true" className="hidden lg:inline text-[#3E3B36]">
              ·
            </span>
            <span className="hidden lg:inline font-mono text-[11px] text-[#C8C4BC]">
              {totalHits} {totalHits === 1 ? 'hit' : 'hits'}
            </span>
          </>
        )}
        {hasPhoto && dHashHex && (
          <>
            <span aria-hidden="true" className="hidden xl:inline text-[#3E3B36]">
              ·
            </span>
            <span className="hidden xl:inline font-mono text-[11px] text-[#A6A29A]">
              dHash {dHashHex.slice(0, 8)}…
            </span>
          </>
        )}
      </div>

      <div className="flex items-center gap-2.5 shrink-0">
        <span className="hidden md:inline text-[11px] font-mono text-[#A6A29A]">
          Press{' '}
          <kbd className="px-1.5 py-0.5 rounded bg-[#1A1917] border border-[#312F2B] text-[#ECEAE4]">
            ?
          </kbd>{' '}
          for hotkeys
        </span>
        <button
          type="button"
          data-testid="footer-shortcuts-help-btn"
          onClick={onOpenShortcuts}
          aria-label="Open Person Trace Keyboard Shortcuts (?)"
          title="Keyboard Shortcuts Reference (?)"
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#22211E] hover:bg-[#2C2A26] border border-[#312F2B] text-[#ECEAE4] hover:text-white text-xs font-mono transition-colors cursor-pointer"
        >
          <HelpCircle className="w-3.5 h-3.5 text-[#D97757]" />
          <span>Shortcuts</span>
        </button>
      </div>
    </footer>
  );
};
