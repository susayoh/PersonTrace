import React from 'react';
import { Lock, Unlock, X } from 'lucide-react';

interface SecretAccessModalProps {
  isOpen: boolean;
  passwordInput: string;
  passwordError: string | null;
  isSubmitting?: boolean;
  needsSetup?: boolean;
  onChangePassword: (value: string) => void;
  onSubmit: (e: React.FormEvent) => void;
  onClose: () => void;
}

export const SecretAccessModal: React.FC<SecretAccessModalProps> = ({
  isOpen,
  passwordInput,
  passwordError,
  isSubmitting = false,
  needsSetup = false,
  onChangePassword,
  onSubmit,
  onClose,
}) => {
  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="devtools-password-modal-title"
      data-testid="devtools-password-modal"
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
    >
      <div className="w-full max-w-md rounded-lg bg-[#22211E] border border-[#D97757]/60 shadow-2xl overflow-hidden">
        <div className="px-4 sm:px-5 py-3 sm:py-4 bg-[#1A1917] border-b border-[#312F2B] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Lock className="w-4 h-4 text-[#D97757]" />
            <h2
              id="devtools-password-modal-title"
              className="text-sm font-serif-editorial font-semibold text-[#ECEAE4]"
            >
              {needsSetup ? 'Set Up Admin Passcode' : 'Enter Access Passcode'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close access passcode prompt"
            className="p-1 text-[#A6A29A] hover:text-[#ECEAE4] rounded cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={onSubmit} className="p-4 sm:p-5 space-y-4">
          <p className="text-xs text-[#A6A29A] leading-relaxed">
            {needsSetup
              ? 'No admin passcode is configured on the server yet. Create one (6+ characters) to protect the Executive Code Dossier, Global Safe Mode, and hidden studio tools.'
              : 'Enter your passcode to unlock studio diagnostics or hidden audio workspace features. Verified on the server and kept in memory only for this session.'}
          </p>

          <div className="space-y-1.5">
            <label
              htmlFor="devtools-password-input"
              className="block text-xs font-mono text-[#ECEAE4]"
            >
              {needsSetup ? 'NEW ADMIN PASSCODE' : 'ACCESS PASSCODE'}
            </label>
            <input
              id="devtools-password-input"
              data-testid="devtools-password-input"
              type="password"
              autoFocus
              disabled={isSubmitting}
              value={passwordInput}
              onChange={(e) => onChangePassword(e.target.value)}
              placeholder={needsSetup ? 'Create passcode (6+ characters)...' : 'Enter passcode...'}
              className="w-full px-3 py-2 rounded-md bg-[#141311] border border-[#312F2B] focus:border-[#D97757] text-xs font-mono text-[#ECEAE4] focus:outline-none disabled:opacity-60"
            />
            {passwordError && (
              <p
                data-testid="devtools-password-error"
                className="text-xs text-rose-400 font-medium"
              >
                {passwordError}
              </p>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-md bg-[#141311] hover:bg-[#2C2A26] border border-[#312F2B] text-xs font-medium text-[#A6A29A] hover:text-[#ECEAE4] transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              data-testid="devtools-password-submit-btn"
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-[#D97757] hover:bg-[#E28769] text-xs font-semibold text-[#141311] transition-colors cursor-pointer disabled:opacity-60"
            >
              <Unlock className="w-3.5 h-3.5" />
              <span>{isSubmitting ? 'Verifying...' : needsSetup ? 'Save & Unlock' : 'Unlock'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
