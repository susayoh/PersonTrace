import React, { useState } from 'react';
import {
  fetchAdminAuthStatus,
  setupAdminPasscode,
  verifyAdminPasscode,
} from '../../utils/adminSession';

interface SettingsGlobalSafeModeCardProps {
  globalSafeMode: boolean;
  onApplySafeModeChange: (nextSafeMode: boolean) => void;
}

export const SettingsGlobalSafeModeCard: React.FC<SettingsGlobalSafeModeCardProps> = ({
  globalSafeMode,
  onApplySafeModeChange,
}) => {
  const [isPromptOpen, setIsPromptOpen] = useState(false);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [passwordInput, setPasswordInput] = useState('');
  const [passwordError, setPasswordError] = useState<string | null>(null);

  const handleToggle = async () => {
    if (globalSafeMode) {
      setIsPromptOpen(true);
      setPasswordError(null);
      const status = await fetchAdminAuthStatus();
      if (status) {
        setNeedsSetup(!status.configured);
      }
      return;
    }
    setIsPromptOpen(false);
    setPasswordInput('');
    setPasswordError(null);
    onApplySafeModeChange(true);
  };

  const handleSubmitPassword = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (isSubmitting) return;
    const entered = passwordInput.trim();
    if (!entered) {
      setPasswordError('Please enter a passcode.');
      return;
    }
    setIsSubmitting(true);
    setPasswordError(null);
    try {
      const result = needsSetup
        ? await setupAdminPasscode(entered)
        : await verifyAdminPasscode(entered, 'admin');
      if (result.ok && result.role === 'admin') {
        setNeedsSetup(false);
        setIsPromptOpen(false);
        setPasswordInput('');
        setPasswordError(null);
        onApplySafeModeChange(false);
      } else if (!result.ok && result.setupRequired) {
        setNeedsSetup(true);
        setPasswordError('No admin passcode is set yet. Enter a new passcode (6+ chars) to set it up.');
      } else {
        setPasswordError(
          result.ok ? 'Admin passcode required.' : result.error || 'Incorrect password. Global Safe Mode remains ON.'
        );
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      data-testid="settings-global-safe-mode-card"
      className={`p-4 rounded-md border space-y-3 transition-colors ${
        globalSafeMode
          ? 'bg-emerald-950/20 border-emerald-500/35'
          : 'bg-amber-950/20 border-amber-500/40'
      }`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-[#ECEAE4]">
              Global Safe Mode
            </span>
            <span
              className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold ${
                globalSafeMode
                  ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                  : 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
              }`}
            >
              {globalSafeMode ? 'ON (Password Protected)' : 'OFF'}
            </span>
          </div>
          <p className="text-[11px] text-[#A6A29A] leading-relaxed">
            Automatically filters explicit/adult content across Reverse Video Search, Reverse Image Search, Search Engine, and Person Trace Search. Turning off requires server-verified admin passcode authorization.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={globalSafeMode}
          data-testid="settings-drawer-global-safe-mode-toggle"
          onClick={() => void handleToggle()}
          className={`px-3 py-1.5 rounded-md text-xs font-mono font-semibold border transition-colors cursor-pointer shrink-0 ${
            globalSafeMode
              ? 'bg-emerald-500 border-emerald-400 text-[#141311]'
              : 'bg-[#D97757] border-[#F2A88D] text-[#141311]'
          }`}
        >
          {globalSafeMode ? 'Safe Mode: ON' : 'Safe Mode: OFF'}
        </button>
      </div>

      {globalSafeMode && isPromptOpen && (
        <div
          data-testid="safe-mode-password-prompt"
          className="pt-2.5 border-t border-emerald-500/25 space-y-2"
        >
          <label
            htmlFor="safe-mode-password-input"
            className="block text-[11px] font-mono text-[#ECEAE4]"
          >
            {needsSetup
              ? 'First-run setup: create an admin passcode (6+ characters) to manage protected controls:'
              : 'Enter admin passcode to turn off Global Safe Mode:'}
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <input
              id="safe-mode-password-input"
              data-testid="safe-mode-password-input"
              type="password"
              autoFocus
              disabled={isSubmitting}
              value={passwordInput}
              onChange={(e) => {
                setPasswordInput(e.target.value);
                if (passwordError) setPasswordError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleSubmitPassword();
                } else if (e.key === 'Escape') {
                  setIsPromptOpen(false);
                  setPasswordInput('');
                  setPasswordError(null);
                }
              }}
              placeholder={needsSetup ? 'Create admin passcode...' : 'Enter admin passcode...'}
              className="flex-1 min-w-[160px] px-2.5 py-1.5 rounded bg-[#141311] border border-[#312F2B] focus:border-[#D97757] focus:outline-none text-xs font-mono text-[#ECEAE4] placeholder:text-[#6E6A63] disabled:opacity-60"
            />
            <button
              type="button"
              disabled={isSubmitting}
              data-testid="safe-mode-password-submit-btn"
              onClick={() => void handleSubmitPassword()}
              className="px-3 py-1.5 rounded bg-[#D97757] hover:bg-[#E28769] text-[#141311] text-xs font-mono font-semibold transition-colors cursor-pointer disabled:opacity-60"
            >
              {isSubmitting
                ? 'Verifying...'
                : needsSetup
                  ? 'Save & Disable'
                  : 'Disable Safe Mode'}
            </button>
            <button
              type="button"
              onClick={() => {
                setIsPromptOpen(false);
                setPasswordInput('');
                setPasswordError(null);
              }}
              data-testid="safe-mode-password-cancel-btn"
              className="px-2.5 py-1.5 rounded bg-[#141311] hover:bg-[#2C2A26] border border-[#312F2B] text-[#A6A29A] hover:text-[#ECEAE4] text-xs font-mono transition-colors cursor-pointer"
            >
              Cancel
            </button>
          </div>
          {passwordError && (
            <p
              data-testid="safe-mode-password-error"
              className="text-[11px] font-mono text-rose-400"
            >
              {passwordError}
            </p>
          )}
        </div>
      )}
    </div>
  );
};
