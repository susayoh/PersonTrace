import React, { useEffect } from 'react';
import { Keyboard, X, HelpCircle, Search, FileDown, Settings } from 'lucide-react';
import type { StudioKeyboardShortcutItem } from '../types/persontrace';

interface KeyboardShortcutsModalProps {
  isOpen: boolean;
  onClose: () => void;
}

const PERSON_TRACE_SHORTCUTS: StudioKeyboardShortcutItem[] = [
  { keys: '⌘/Ctrl + Enter', action: 'Run Person Trace search from seed form', section: 'Search' },
  { keys: 'Esc', action: 'Close open modal or settings drawer', section: 'Navigation' },
  { keys: '?', action: 'Toggle this keyboard shortcuts reference', section: 'Navigation' },
  { keys: '⌘/Ctrl + K', action: 'Focus the Full Name seed input', section: 'Search' },
  { keys: 'Settings', action: 'Inspect two-tier cache, SearXNG, and passcode auth', section: 'Workspace' },
  { keys: 'Export PDF / ZIP', action: 'Download Subject Dossier (jsPDF / JSZip)', section: 'Export' },
];

function getSectionIcon(section: string) {
  switch (section) {
    case 'Search':
      return <Search className="w-3.5 h-3.5 text-[#D97757]" />;
    case 'Export':
      return <FileDown className="w-3.5 h-3.5 text-emerald-400" />;
    default:
      return <Settings className="w-3.5 h-3.5 text-[#A6A29A]" />;
  }
}

export const KeyboardShortcutsModal: React.FC<KeyboardShortcutsModalProps> = ({
  isOpen,
  onClose,
}) => {
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      data-testid="keyboard-shortcuts-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="keyboard-shortcuts-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-lg bg-[#1A1917] border border-[#312F2B] rounded-lg shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3 bg-[#141311] border-b border-[#2A2824]">
          <div className="flex items-center gap-2.5">
            <div className="w-7 h-7 rounded bg-[#D97757]/15 border border-[#D97757]/40 flex items-center justify-center text-[#D97757]">
              <Keyboard className="w-4 h-4" />
            </div>
            <div>
              <h2
                id="keyboard-shortcuts-modal-title"
                className="text-xs font-semibold uppercase tracking-wider text-[#ECEAE4]"
              >
                Person Trace — Keyboard Shortcuts
              </h2>
              <p className="text-[11px] text-[#A6A29A]">
                Quick navigation and research shortcuts
              </p>
            </div>
          </div>

          <button
            type="button"
            data-testid="close-keyboard-shortcuts-modal-btn"
            onClick={onClose}
            className="flex items-center gap-1 px-2.5 py-1 rounded bg-[#22211E] hover:bg-[#2C2A26] text-[#A6A29A] hover:text-[#ECEAE4] border border-[#312F2B] text-[11px] font-mono transition-colors cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
            <span>ESC</span>
          </button>
        </div>

        <div className="p-4 space-y-2">
          {PERSON_TRACE_SHORTCUTS.map((item) => (
            <div
              key={`${item.section}-${item.keys}`}
              className="flex items-center justify-between gap-3 px-3 py-2 rounded bg-[#141311] border border-[#2A2824]"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                {getSectionIcon(item.section)}
                <div className="min-w-0">
                  <div className="text-xs text-[#ECEAE4]">{item.action}</div>
                  <div className="text-[10px] font-mono uppercase tracking-wider text-[#8E8A82]">
                    {item.section}
                  </div>
                </div>
              </div>
              <kbd className="shrink-0 px-2 py-0.5 rounded bg-[#22211E] border border-[#3A3732] text-[11px] font-mono text-[#D97757]">
                {item.keys}
              </kbd>
            </div>
          ))}
        </div>

        <div className="px-4 py-2.5 bg-[#141311] border-t border-[#2A2824] flex items-center justify-between text-[11px] text-[#A6A29A]">
          <div className="flex items-center gap-1.5">
            <HelpCircle className="w-3.5 h-3.5 text-[#D97757]" />
            <span>
              Press{' '}
              <kbd className="px-1.5 py-0.5 rounded bg-[#22211E] border border-[#312F2B] font-mono text-[#ECEAE4]">
                ?
              </kbd>{' '}
              outside text inputs to toggle.
            </span>
          </div>
          <span className="font-mono text-[10px] text-[#8E8A82]">PERSON TRACE</span>
        </div>
      </div>
    </div>
  );
};
