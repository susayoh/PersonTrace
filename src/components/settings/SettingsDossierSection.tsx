import React, { useCallback, useEffect, useState } from 'react';
import { Check, Download, Lock, Unlock } from 'lucide-react';
import {
  clearInMemoryAdminSession,
  fetchAdminAuthStatus,
  getAdminAuthHeaders,
  getInMemoryAdminRole,
  logoutAdminSession,
  setupAdminPasscode,
  verifyAdminPasscode,
} from '../../utils/adminSession';

interface SettingsDossierSectionProps {
  totalLines: number;
}

interface DossierMeta {
  detail: 'full' | 'compact';
  lineCount: number;
  charCount: number;
  sizeBytes: number;
  filename: string;
  generatedAt: string;
}

export const SettingsDossierSection: React.FC<SettingsDossierSectionProps> = ({
  totalLines,
}) => {
  const [isUnlocked, setIsUnlocked] = useState(() => getInMemoryAdminRole() === 'admin');
  const [needsSetup, setNeedsSetup] = useState(false);
  const [isCheckingStatus, setIsCheckingStatus] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [passwordInput, setPasswordInput] = useState('');
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [detailMode, setDetailMode] = useState<'full' | 'compact'>('full');
  const [isLoading, setIsLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [meta, setMeta] = useState<DossierMeta | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void fetchAdminAuthStatus().then((status) => {
      if (!active) return;
      if (status) {
        setNeedsSetup(!status.configured);
        setIsUnlocked(status.authenticated && status.role === 'admin');
      }
      setIsCheckingStatus(false);
    });
    return () => {
      active = false;
    };
  }, []);

  const handleUnlock = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (isSubmitting) return;
    const entered = passwordInput.trim();
    if (!entered) {
      setPasswordError('Please enter a passcode.');
      return;
    }
    setIsSubmitting(true);
    setPasswordError(null);
    setError(null);
    try {
      const result = needsSetup
        ? await setupAdminPasscode(entered)
        : await verifyAdminPasscode(entered, 'admin');
      if (result.ok && result.role === 'admin') {
        setNeedsSetup(false);
        setIsUnlocked(true);
        setPasswordInput('');
        setPasswordError(null);
      } else if (!result.ok && result.setupRequired) {
        setNeedsSetup(true);
        setPasswordError('No passcode is set yet. Enter a new passcode (6+ characters) to configure it.');
      } else {
        setPasswordError(
          result.ok ? 'Admin passcode required.' : result.error || 'Incorrect passcode.'
        );
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleLock = async () => {
    await logoutAdminSession();
    setIsUnlocked(false);
    setPasswordInput('');
    setPasswordError(null);
    setError(null);
    setCopied(false);
  };

  const fetchDossier = useCallback(
    async (modeOverride?: 'full' | 'compact') => {
      const headers = getAdminAuthHeaders();
      if (!isUnlocked || !headers.Authorization) {
        throw new Error('Admin session required to access Executive Code Dossier.');
      }
      const targetMode = modeOverride || detailMode;
      const resp = await fetch(`/api/codebase/dossier?detail=${targetMode}`, {
        cache: 'no-store',
        headers,
      });
      if (resp.status === 401) {
        clearInMemoryAdminSession();
        setIsUnlocked(false);
        throw new Error('Session expired. Please unlock Executive Code Dossier again.');
      }
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const data = (await resp.json()) as {
        ok?: boolean;
        detail?: 'full' | 'compact';
        generatedAt?: string;
        filename?: string;
        lineCount?: number;
        charCount?: number;
        sizeBytes?: number;
        markdown?: string;
        error?: string;
      };
      if (!data?.ok || typeof data.markdown !== 'string') {
        throw new Error(data?.error || 'Invalid dossier payload');
      }
      const dateStr = new Date().toISOString().slice(0, 10);
      const resolvedFilename =
        data.filename ||
        (targetMode === 'compact'
          ? `persontrace-executive-code-dossier-compact-${dateStr}.md`
          : `persontrace-executive-code-dossier-${dateStr}.md`);
      const nextMeta: DossierMeta = {
        detail: data.detail === 'compact' ? 'compact' : 'full',
        lineCount:
          typeof data.lineCount === 'number'
            ? data.lineCount
            : data.markdown.split(/\r?\n/).length,
        charCount:
          typeof data.charCount === 'number' ? data.charCount : data.markdown.length,
        sizeBytes:
          typeof data.sizeBytes === 'number'
            ? data.sizeBytes
            : new Blob([data.markdown]).size,
        filename: resolvedFilename,
        generatedAt: data.generatedAt || new Date().toISOString(),
      };
      setMeta(nextMeta);
      return {
        markdown: data.markdown,
        ...nextMeta,
      };
    },
    [detailMode, isUnlocked]
  );

  const handleCopy = async () => {
    if (isLoading || !isUnlocked) return;
    setIsLoading(true);
    setError(null);
    try {
      const payload = await fetchDossier(detailMode);
      let copiedOk = false;
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(payload.markdown);
          copiedOk = true;
        } catch {
          copiedOk = false;
        }
      }
      if (!copiedOk && typeof document !== 'undefined') {
        const ta = document.createElement('textarea');
        ta.value = payload.markdown;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      setCopied(true);
      setTimeout(() => setCopied(false), 2600);
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'Failed to copy Executive Code Dossier'
      );
    } finally {
      setIsLoading(false);
    }
  };

  const handleDownload = async () => {
    if (isLoading || !isUnlocked) return;
    setIsLoading(true);
    setError(null);
    try {
      const payload = await fetchDossier(detailMode);
      const blob = new Blob([payload.markdown], {
        type: 'text/markdown;charset=utf-8',
      });
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = payload.filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(objectUrl);
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : 'Failed to download Executive Code Dossier'
      );
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div
      data-testid="settings-executive-dossier-section"
      className="p-3.5 rounded-md bg-[#1A1917] border border-[#312F2B] space-y-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {isUnlocked ? (
            <Unlock className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          ) : (
            <Lock className="w-3.5 h-3.5 text-[#D97757] shrink-0" />
          )}
          <span className="text-xs font-semibold text-[#ECEAE4] font-mono">
            Executive Code Dossier
          </span>
          <span
            data-testid="settings-dossier-line-badge"
            className="px-1.5 py-0.5 rounded bg-[#141311] border border-[#D97757]/45 text-[10px] font-mono text-[#D97757]"
          >
            {meta
              ? `${meta.lineCount} lines · ${(meta.sizeBytes / 1024).toFixed(1)} KB`
              : `${totalLines.toLocaleString()} codebase lines`}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {isUnlocked ? (
            <>
              <div
                role="group"
                aria-label="Dossier detail mode"
                data-testid="settings-dossier-detail-toggle"
                className="inline-flex items-center rounded bg-[#141311] border border-[#312F2B] p-0.5 text-[10px] font-mono"
              >
                <button
                  type="button"
                  data-testid="settings-dossier-mode-full"
                  onClick={() => setDetailMode('full')}
                  className={`px-2 py-0.5 rounded transition-colors cursor-pointer ${
                    detailMode === 'full'
                      ? 'bg-[#D97757] text-[#141311] font-semibold'
                      : 'text-[#A6A29A] hover:text-[#ECEAE4]'
                  }`}
                >
                  Full
                </button>
                <button
                  type="button"
                  data-testid="settings-dossier-mode-compact"
                  onClick={() => setDetailMode('compact')}
                  className={`px-2 py-0.5 rounded transition-colors cursor-pointer ${
                    detailMode === 'compact'
                      ? 'bg-[#D97757] text-[#141311] font-semibold'
                      : 'text-[#A6A29A] hover:text-[#ECEAE4]'
                  }`}
                >
                  Summary
                </button>
              </div>
              <span className="text-[10px] font-mono text-emerald-400">Key-Safe</span>
              <button
                type="button"
                data-testid="settings-dossier-lock-btn"
                onClick={handleLock}
                className="px-2 py-0.5 rounded bg-[#22211E] hover:bg-[#2C2A26] border border-[#312F2B] text-[10px] font-mono text-[#A6A29A] hover:text-[#ECEAE4] transition-colors cursor-pointer"
              >
                Lock
              </button>
            </>
          ) : (
            <span
              data-testid="settings-dossier-locked-badge"
              className="px-1.5 py-0.5 rounded bg-[#D97757]/15 border border-[#D97757]/35 text-[10px] font-mono font-semibold text-[#D97757]"
            >
              {needsSetup ? 'Setup Required' : 'Password Protected'}
            </span>
          )}
        </div>
      </div>

      <p className="text-[11px] text-[#A6A29A] leading-relaxed">
        Exports a live, key-safe architecture &amp; pipeline snapshot (module &amp; export map, Express routes, Electron IPC, tab matrix, search/classifier pipeline &amp; boolean env flags) scanned directly from disk.
      </p>

      {!isUnlocked ? (
        <div
          data-testid="settings-dossier-password-gate"
          className="pt-1 space-y-2"
        >
          <label
            htmlFor="executive-code-dossier-password-input"
            className="block text-[11px] font-mono text-[#ECEAE4]"
          >
            {isCheckingStatus
              ? 'Checking server passcode status...'
              : needsSetup
                ? 'First-run setup: create an admin passcode (6+ characters) to protect the dossier:'
                : 'Enter admin passcode to unlock Executive Code Dossier:'}
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <input
              id="executive-code-dossier-password-input"
              data-testid="settings-dossier-password-input"
              type="password"
              disabled={isSubmitting || isCheckingStatus}
              value={passwordInput}
              onChange={(e) => {
                setPasswordInput(e.target.value);
                if (passwordError) setPasswordError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleUnlock();
                } else if (e.key === 'Escape') {
                  setPasswordInput('');
                  setPasswordError(null);
                }
              }}
              placeholder={needsSetup ? 'Create admin passcode (6+ chars)...' : 'Enter admin passcode...'}
              className="flex-1 min-w-[160px] px-2.5 py-1.5 rounded bg-[#141311] border border-[#312F2B] focus:border-[#D97757] focus:outline-none text-xs font-mono text-[#ECEAE4] placeholder:text-[#6E6A63] disabled:opacity-60"
            />
            <button
              type="button"
              disabled={isSubmitting || isCheckingStatus}
              data-testid="settings-dossier-unlock-btn"
              onClick={() => void handleUnlock()}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded bg-[#D97757] hover:bg-[#E28769] text-[#141311] text-xs font-mono font-semibold transition-colors cursor-pointer disabled:opacity-60"
            >
              <Unlock className="w-3.5 h-3.5 shrink-0" />
              <span>
                {isSubmitting
                  ? 'Verifying...'
                  : needsSetup
                    ? 'Save & Unlock'
                    : 'Unlock Dossier'}
              </span>
            </button>
          </div>
          {passwordError && (
            <p
              data-testid="settings-dossier-password-error"
              className="text-[11px] font-mono text-rose-400"
            >
              {passwordError}
            </p>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2 pt-0.5">
          <button
            type="button"
            disabled={isLoading}
            onClick={() => void handleCopy()}
            data-testid="settings-copy-dossier-btn"
            className={`inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded text-xs font-mono font-semibold border transition-colors cursor-pointer disabled:opacity-50 ${
              copied
                ? 'bg-emerald-950/30 border-emerald-500/40 text-emerald-300'
                : 'bg-[#22211E] hover:bg-[#2C2A26] border-[#D97757]/55 text-[#D97757] hover:text-[#E28769]'
            }`}
          >
            {copied ? (
              <>
                <Check className="w-3.5 h-3.5 shrink-0" />
                <span>
                  Copied!
                  {meta
                    ? ` (${meta.lineCount}L · ${(meta.sizeBytes / 1024).toFixed(1)}KB)`
                    : ''}
                </span>
              </>
            ) : (
              <span>Copy Dossier ({detailMode === 'full' ? 'Full' : 'Summary'})</span>
            )}
          </button>

          <button
            type="button"
            disabled={isLoading}
            onClick={() => void handleDownload()}
            data-testid="settings-download-dossier-btn"
            className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded bg-[#22211E] hover:bg-[#2C2A26] border border-[#D97757]/45 text-xs font-mono font-semibold text-[#D97757] hover:text-[#E28769] transition-colors cursor-pointer disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5 shrink-0" />
            <span>Download .md</span>
          </button>
        </div>
      )}

      {error && (
        <div
          data-testid="settings-dossier-error"
          className="px-2.5 py-1.5 rounded bg-rose-950/30 border border-rose-500/40 text-[11px] font-mono text-rose-300"
        >
          {error}
        </div>
      )}
    </div>
  );
};
