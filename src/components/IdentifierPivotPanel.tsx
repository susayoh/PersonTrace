import React from 'react';
import {
  AlertTriangle,
  AtSign,
  Calendar,
  ExternalLink,
  Globe,
  Loader2,
  Mail,
  Server,
  ShieldCheck,
} from 'lucide-react';
import type {
  DomainPivotResult,
  EmailPivotResult,
  PivotBundle,
  PivotStatus,
  UsernamePivotHit,
} from '../types/persontrace';
import { isCorroboratedProfile } from '../utils/evidenceSynthesis';

interface IdentifierPivotPanelProps {
  pivots: PivotBundle;
  pivotingKey: string | null;
  onPivotHandle: (handle: string) => void;
  onPivotDomain: (domain: string) => void;
}

const STATUS_STYLE: Record<PivotStatus, { label: string; className: string }> = {
  found: {
    label: 'found',
    className: 'bg-emerald-950/60 border-emerald-500/40 text-emerald-300',
  },
  not_found: {
    label: 'not_found',
    className: 'bg-[#141311] border-[#312F2B] text-[#8E8A82]',
  },
  timeout: {
    label: 'timeout',
    className: 'bg-amber-950/60 border-amber-500/40 text-amber-300',
  },
  error: {
    label: 'error',
    className: 'bg-rose-950/50 border-rose-500/40 text-rose-300',
  },
  unknown: {
    label: 'unknown',
    className: 'bg-[#1A1917] border-[#3E3B36] text-[#A6A29A]',
  },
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

function formatIsoDay(iso?: string): string {
  if (!iso) return '—';
  return iso.slice(0, 10);
}

const UsernamePivotCard: React.FC<{ hit: UsernamePivotHit }> = ({ hit }) => {
  const status = STATUS_STYLE[hit.status] || STATUS_STYLE.error;
  const isFound = hit.status === 'found';
  const metricEntries = hit.publicMetrics ? Object.entries(hit.publicMetrics).slice(0, 3) : [];
  const safeUrl = isSafeHttpUrl(hit.url);
  const safeAvatar = isSafeHttpUrl(hit.avatarUrl);

  return (
    <div
      data-testid={`username-pivot-${hit.platform.toLowerCase()}-${hit.handle.toLowerCase()}`}
      className={`p-3 rounded-md border flex flex-col gap-2 ${
        isFound
          ? 'bg-[#22211E] border-[#3E3B36]'
          : 'bg-[#141311] border-[#2A2824] opacity-80'
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {isFound && safeAvatar ? (
            <img
              src={hit.avatarUrl}
              alt={`${hit.platform} avatar for ${hit.handle}`}
              className="w-8 h-8 rounded object-cover border border-[#3E3B36] shrink-0"
              loading="lazy"
            />
          ) : (
            <div className="w-8 h-8 rounded bg-[#1A1917] border border-[#2A2824] flex items-center justify-center shrink-0">
              <AtSign className="w-3.5 h-3.5 text-[#8E8A82]" />
            </div>
          )}
          <div className="min-w-0">
            <div className="text-xs font-mono font-semibold text-[#ECEAE4] truncate">
              {hit.platform}
            </div>
            <div className="text-[10px] font-mono text-[#A6A29A] truncate">
              @{hit.handle}
            </div>
          </div>
        </div>
        <span className="flex flex-col items-end gap-1 shrink-0">
          <span
            className={`px-1.5 py-0.5 rounded border text-[9px] font-mono uppercase ${status.className}`}
          >
            {status.label}
          </span>
          {hit.derivedFromName && (
            <span
              className={`px-1.5 py-0.5 rounded border text-[9px] font-mono uppercase ${
                hit.corroborated
                  ? 'bg-sky-950/60 border-sky-500/40 text-sky-300'
                  : 'bg-[#141311] border-[#3E3B36] text-[#A6A29A]'
              }`}
              title={
                hit.corroborated
                  ? 'Handle derived from name; profile itself names this person'
                  : 'Handle derived from name; existence only — not confirmed as this person'
              }
            >
              {hit.corroborated ? 'name matches' : 'lead only'}
            </span>
          )}
        </span>
      </div>

      {isFound && (
        <div className="space-y-1.5 text-[11px]">
          {hit.displayName && (
            <div className="font-medium text-[#ECEAE4] truncate">{hit.displayName}</div>
          )}
          {hit.bio && (
            <p className="text-[#B8B4AC] line-clamp-2 leading-relaxed">{hit.bio}</p>
          )}
          <div className="flex flex-wrap items-center gap-2 text-[10px] font-mono text-[#8E8A82]">
            {hit.createdAt && (
              <span className="inline-flex items-center gap-1 text-sky-300">
                <Calendar className="w-2.5 h-2.5" />
                {formatIsoDay(hit.createdAt)}
              </span>
            )}
            {metricEntries.map(([k, v]) => (
              <span
                key={k}
                className="px-1.5 py-0.5 rounded bg-[#141311] border border-[#2A2824] text-[#C8C4BC]"
              >
                {k}: {String(v)}
              </span>
            ))}
          </div>
        </div>
      )}

      {safeUrl && (
        <a
          href={hit.url}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-auto inline-flex items-center gap-1 text-[10px] font-mono text-[#D97757] hover:underline w-fit"
        >
          <span>{isFound ? 'Open profile' : 'Verify URL'}</span>
          <ExternalLink className="w-2.5 h-2.5" />
        </a>
      )}
    </div>
  );
};

const EmailIntelCard: React.FC<{
  email: EmailPivotResult;
  pivotingKey: string | null;
  onPivotDomain: (domain: string) => void;
}> = ({ email, pivotingKey, onPivotDomain }) => (
  <div
    data-testid="email-pivot-card"
    className="p-3.5 rounded-md bg-[#22211E] border border-[#312F2B] space-y-2.5"
  >
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-center gap-2 min-w-0">
        <Mail className="w-3.5 h-3.5 text-[#D97757] shrink-0" />
        <span className="text-xs font-mono font-semibold text-[#ECEAE4] truncate">
          {email.email}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <span
          className={`px-2 py-0.5 rounded border text-[10px] font-mono ${
            email.gravatarFound
              ? 'bg-emerald-950/60 border-emerald-500/40 text-emerald-300'
              : 'bg-[#141311] border-[#312F2B] text-[#8E8A82]'
          }`}
        >
          {email.gravatarFound ? 'Gravatar: found' : 'Gravatar: none'}
        </span>
        {email.disposableLikely && (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border bg-amber-950/60 border-amber-500/40 text-amber-300 text-[10px] font-mono">
            <AlertTriangle className="w-2.5 h-2.5" />
            Disposable likely
          </span>
        )}
      </div>
    </div>

    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] font-mono">
      <div className="p-2 rounded bg-[#141311] border border-[#2A2824]">
        <span className="text-[9px] uppercase tracking-wider text-[#8E8A82] block">
          Mail Provider
        </span>
        <span className="text-[#ECEAE4] inline-flex items-center gap-1 mt-0.5">
          <ShieldCheck className="w-3 h-3 text-[#D97757]" />
          {email.providerHint || (email.mxRecords.length > 0 ? 'Custom' : 'No MX found')}
        </span>
      </div>
      <div className="p-2 rounded bg-[#141311] border border-[#2A2824]">
        <span className="text-[9px] uppercase tracking-wider text-[#8E8A82] block">
          Domain
        </span>
        <div className="flex items-center justify-between gap-2 mt-0.5">
          <span className="text-[#ECEAE4] truncate">{email.domain}</span>
          <button
            type="button"
            disabled={pivotingKey === `domain:${email.domain}`}
            onClick={() => onPivotDomain(email.domain)}
            className="text-[10px] text-[#D97757] hover:underline cursor-pointer shrink-0 disabled:opacity-50"
          >
            {pivotingKey === `domain:${email.domain}` ? 'Pivoting…' : 'Pivot'}
          </button>
        </div>
      </div>
    </div>

    {email.mxRecords.length > 0 && (
      <div className="text-[10px] font-mono text-[#A6A29A] truncate">
        MX: {email.mxRecords.slice(0, 3).join(', ')}
      </div>
    )}

    <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-[#2A2824]">
      <span
        data-testid="email-pgp-status"
        className={`px-2 py-0.5 rounded border text-[10px] font-mono ${
          email.pgpKeyFound
            ? 'bg-emerald-950/60 border-emerald-500/40 text-emerald-300'
            : 'bg-[#141311] border-[#312F2B] text-[#8E8A82]'
        }`}
      >
        {email.pgpKeyFound
          ? `OpenPGP: found${email.pgpFingerprint ? ` (${email.pgpFingerprint.slice(-8)})` : ''}`
          : 'OpenPGP: none'}
      </span>
      {email.pgpKeyFound && isSafeHttpUrl(email.pgpKeyserverUrl) && (
        <a
          href={email.pgpKeyserverUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-[10px] font-mono text-[#D97757] hover:underline"
        >
          <span>View PGP key</span>
          <ExternalLink className="w-2.5 h-2.5" />
        </a>
      )}
      {email.gravatarFound && isSafeHttpUrl(email.gravatarUrl) && (
        <a
          href={email.gravatarUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-[10px] font-mono text-[#D97757] hover:underline"
        >
          <span>Open Gravatar profile</span>
          <ExternalLink className="w-2.5 h-2.5" />
        </a>
      )}
    </div>
  </div>
);

const DomainIntelCard: React.FC<{ domain: DomainPivotResult }> = ({ domain }) => (
  <div
    data-testid="domain-pivot-card"
    className="p-3.5 rounded-md bg-[#22211E] border border-[#312F2B] space-y-2.5"
  >
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-center gap-2 min-w-0">
        <Globe className="w-3.5 h-3.5 text-[#D97757] shrink-0" />
        <span className="text-xs font-mono font-semibold text-[#ECEAE4] truncate">
          {domain.domain}
        </span>
      </div>
      {domain.rdapCreatedAt && (
        <span className="px-2 py-0.5 rounded border bg-amber-950/60 border-amber-500/40 text-amber-300 text-[10px] font-mono">
          Registered {formatIsoDay(domain.rdapCreatedAt)}
        </span>
      )}
    </div>

    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px] font-mono">
      <div className="p-2 rounded bg-[#141311] border border-[#2A2824]">
        <span className="text-[9px] uppercase tracking-wider text-[#8E8A82] block">
          Registrar
        </span>
        <span className="text-[#ECEAE4] truncate block mt-0.5">
          {domain.rdapRegistrar || 'Unavailable via RDAP'}
        </span>
      </div>
      <div className="p-2 rounded bg-[#141311] border border-[#2A2824]">
        <span className="text-[9px] uppercase tracking-wider text-[#8E8A82] block">
          RDAP Expires
        </span>
        <span className="text-[#ECEAE4] block mt-0.5">
          {formatIsoDay(domain.rdapExpiresAt)}
        </span>
      </div>
    </div>

    <div className="space-y-1 text-[10px] font-mono text-[#A6A29A]">
      <div className="flex items-center gap-1.5 truncate">
        <Server className="w-3 h-3 text-[#8E8A82] shrink-0" />
        <span>
          A: {domain.resolvedIps.length > 0 ? domain.resolvedIps.slice(0, 4).join(', ') : '—'}
        </span>
      </div>
      {domain.nsRecords.length > 0 && (
        <div className="truncate">NS: {domain.nsRecords.slice(0, 3).join(', ')}</div>
      )}
      {domain.mxRecords.length > 0 && (
        <div className="truncate">MX: {domain.mxRecords.slice(0, 3).join(', ')}</div>
      )}
      {domain.txtRecords.length > 0 && (
        <div className="truncate">
          TXT: {domain.txtRecords[0].slice(0, 88)}
          {domain.txtRecords.length > 1 ? ` (+${domain.txtRecords.length - 1} more)` : ''}
        </div>
      )}
    </div>

    {domain.wayback && (
      <div
        data-testid="domain-wayback-summary"
        className="pt-2 border-t border-[#2A2824] flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono"
      >
        <div className="text-[#C8C4BC]">
          Wayback Archive:{' '}
          {domain.wayback.earliestArchiveDate ? (
            <span className="text-sky-300">first {domain.wayback.earliestArchiveDate}</span>
          ) : (
            <span className="text-[#8E8A82]">first —</span>
          )}
          {domain.wayback.latestArchiveDate && (
            <span className="text-[#A6A29A]"> · latest {domain.wayback.latestArchiveDate}</span>
          )}
        </div>
        {isSafeHttpUrl(domain.wayback.snapshotUrl) && (
          <a
            href={domain.wayback.snapshotUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-[#D97757] hover:underline"
          >
            <span>Open archive</span>
            <ExternalLink className="w-2.5 h-2.5" />
          </a>
        )}
      </div>
    )}
  </div>
);

export const IdentifierPivotPanel: React.FC<IdentifierPivotPanelProps> = ({
  pivots,
  pivotingKey,
  onPivotHandle,
  onPivotDomain,
}) => {
  const hasUsernames = pivots.usernames.length > 0;
  const foundCount = pivots.usernames.filter((u) => u.status === 'found').length;
  const hasEmail = Boolean(pivots.email);
  const hasDomain = Boolean(pivots.domain);

  if (!hasUsernames && !hasEmail && !hasDomain) {
    return null;
  }

  return (
    <section
      data-testid="identifier-pivots-panel"
      className="rounded-md bg-[#1A1917] border border-[#312F2B] p-4 space-y-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <AtSign className="w-4 h-4 text-[#D97757]" />
          <h3 className="text-xs font-mono uppercase tracking-wider text-[#ECEAE4]">
            Identifier Pivot Results
          </h3>
          {hasUsernames && (
            <span className="px-2 py-0.5 rounded bg-[#141311] border border-[#2A2824] text-[10px] font-mono text-[#A6A29A]">
              {foundCount} found / {pivots.usernames.length} checked
            </span>
          )}
        </div>
        {pivotingKey && (
          <span className="inline-flex items-center gap-1.5 text-[10px] font-mono text-[#D97757]">
            <Loader2 className="w-3 h-3 animate-spin" />
            Running pivot…
          </span>
        )}
      </div>

      {hasUsernames && (
        <>
          {(() => {
            const timedOut = pivots.usernames.filter((h) => h.status === 'timeout').length;
            const completion = Math.round(((pivots.usernames.length - timedOut) / Math.max(1, pivots.usernames.length)) * 100);
            return timedOut > 0 ? (
              <div className={`px-3 py-2 rounded border text-[11px] font-mono ${completion < 70 ? 'bg-amber-950/40 border-amber-500/35 text-amber-200' : 'bg-[#141311] border-[#2A2824] text-[#A6A29A]'}`}>
                Sweep completion {completion}% — {timedOut} check(s) timed out. Missing profiles may exist; absence is not evidence here.
              </div>
            ) : null;
          })()}
          {(['corroborated','leads'] as const).map((group) => {
            const hits = pivots.usernames.filter((hit) => hit.status === 'found' && (group === 'corroborated' ? isCorroboratedProfile(hit) : !isCorroboratedProfile(hit)));
            if (!hits.length) return null;
            return (
              <div key={group} className="space-y-2">
                <div className="text-[11px] font-mono uppercase tracking-wider text-[#A6A29A]">
                  {group === 'corroborated' ? `Corroborated profiles (${hits.length})` : `Uncorroborated handle leads (${hits.length}) — existence only, not identity evidence`}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {hits.map((hit) => <UsernamePivotCard key={`${hit.platform}-${hit.handle}`} hit={hit} />)}
                </div>
              </div>
            );
          })}
          {pivots.usernames.some((hit) => hit.status !== 'found') && (
            <details className="text-[11px] font-mono text-[#A6A29A]">
              <summary className="cursor-pointer hover:text-[#ECEAE4]">
                {pivots.usernames.filter((h) => h.status === 'not_found').length} not found ·{' '}
                {pivots.usernames.filter((h) => h.status === 'unknown').length} unknown
                (blocked/rate-limited) ·{' '}
                {pivots.usernames.filter((h) => h.status === 'timeout' || h.status === 'error').length}{' '}
                timed out — across {pivots.usernames.length} sites checked
              </summary>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {pivots.usernames
                  .filter((hit) => hit.status !== 'found')
                  .map((hit) => (
                    <span
                      key={`${hit.platform}-${hit.handle}`}
                      className="px-1.5 py-0.5 rounded bg-[#141311] border border-[#2A2824]"
                      title={hit.status}
                    >
                      {hit.platform}: {hit.status}
                    </span>
                  ))}
              </div>
            </details>
          )}
        </>
      )}

      {(hasEmail || hasDomain) && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {pivots.email && (
            <EmailIntelCard
              email={pivots.email}
              pivotingKey={pivotingKey}
              onPivotDomain={onPivotDomain}
            />
          )}
          {pivots.domain && <DomainIntelCard domain={pivots.domain} />}
        </div>
      )}

      {/* Quick handle re-pivot strip if multiple unique handles appeared */}
      {hasUsernames && (
        <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-[#2A2824]">
          {Array.from(new Set(pivots.usernames.map((u) => u.handle))).map((h) => (
            <button
              key={`repivot-${h}`}
              type="button"
              disabled={pivotingKey === `handle:${h}`}
              onClick={() => onPivotHandle(h)}
              className="px-2 py-0.5 rounded bg-[#141311] hover:bg-[#22211E] border border-[#312F2B] text-[10px] font-mono text-[#A6A29A] hover:text-[#ECEAE4] cursor-pointer disabled:opacity-50"
            >
              {pivotingKey === `handle:${h}` ? `Pivoting @${h}…` : `Refresh @${h}`}
            </button>
          ))}
        </div>
      )}
    </section>
  );
};
