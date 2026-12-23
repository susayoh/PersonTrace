import React, { useCallback, useEffect, useState } from 'react';
import { Bell, Play, Trash2 } from 'lucide-react';
import type { PersonSeedInput, WatchlistChange, WatchlistEntry } from '../types/persontrace';
import { getAdminAuthHeaders } from '../utils/adminSession';

interface Props { seed?: PersonSeedInput; mode?: string; }

export const WatchlistPanel: React.FC<Props> = ({ seed, mode }) => {
  const [entries, setEntries] = useState<WatchlistEntry[]>([]);
  const [changes, setChanges] = useState<WatchlistChange[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const resp = await fetch('/api/watchlist', { headers: getAdminAuthHeaders() });
      if (!resp.ok) { setNotice(resp.status === 401 ? 'Watchlist needs admin sign-in (Settings).' : null); return; }
      const data = await resp.json();
      setEntries(data.entries || []);
      setChanges(data.changes || []);
      setNotice(null);
    } catch { /* offline */ }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const call = async (fn: () => Promise<Response>, okMsg: string) => {
    setBusy(true);
    try {
      const resp = await fn();
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data.error || `HTTP ${resp.status}`);
      setNotice(okMsg);
      await refresh();
      return data;
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Watchlist request failed.');
      return null;
    } finally { setBusy(false); }
  };

  const canWatch = Boolean(seed && (seed.fullName || seed.alias || seed.email || seed.domain));
  return (
    <section data-testid="watchlist-panel" className="p-3.5 rounded-md bg-[#141311] border border-[#2A2824] space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-wider text-[#A6A29A]">
          <Bell className="w-3.5 h-3.5 text-[#D97757]" /> Watchlist
        </span>
        {canWatch && (
          <button
            type="button" disabled={busy} data-testid="watch-current-btn"
            onClick={() => void call(() => fetch('/api/watchlist', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', ...getAdminAuthHeaders() },
              body: JSON.stringify({ seed, mode, enabled: false, intervalHours: 24 }),
            }), 'Added to watchlist (scheduled re-runs off until enabled).')}
            className="px-2.5 py-1 rounded bg-[#22211E] hover:bg-[#2C2A26] border border-[#312F2B] text-[11px] font-mono text-[#ECEAE4] cursor-pointer disabled:opacity-50"
          >
            Watch this subject
          </button>
        )}
      </div>
      {notice && <p className="text-[11px] font-mono text-[#A6A29A]">{notice}</p>}
      {entries.length === 0 && !notice && (
        <p className="text-[11px] font-mono text-[#8E8A82]">Watch a subject to detect new profiles, bio changes, and confidence shifts. Scheduled re-runs stay off until you enable them.</p>
      )}
      <ul className="space-y-1.5">
        {entries.map((e) => (
          <li key={e.id} className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
            <span className="text-[#ECEAE4]">{e.label}</span>
            <span className="text-[#8E8A82]">
              {e.enabled ? `every ${e.intervalHours}h` : 'schedule off'}
              {e.lastRunAt ? ` · last ${new Date(e.lastRunAt).toLocaleString()}` : ' · never run'}
              {e.lastError ? ` · error: ${e.lastError}` : ''}
            </span>
            <label className="inline-flex items-center gap-1 text-[#A6A29A]">
              <input
                type="checkbox" checked={e.enabled} disabled={busy}
                onChange={(ev) => void call(() => fetch(`/api/watchlist/${e.id}`, {
                  method: 'PATCH',
                  headers: { 'Content-Type': 'application/json', ...getAdminAuthHeaders() },
                  body: JSON.stringify({ enabled: ev.target.checked }),
                }), ev.target.checked ? 'Scheduled re-runs enabled.' : 'Scheduled re-runs disabled.')}
              /> schedule
            </label>
            <button type="button" disabled={busy} title="Run now"
              onClick={() => void call(() => fetch(`/api/watchlist/${e.id}/run`, { method: 'POST', headers: getAdminAuthHeaders() }), 'Watch run complete.')}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#22211E] border border-[#312F2B] text-[#ECEAE4] cursor-pointer disabled:opacity-50">
              <Play className="w-3 h-3" /> Run
            </button>
            <button type="button" disabled={busy} title="Remove"
              onClick={() => void call(() => fetch(`/api/watchlist/${e.id}`, { method: 'DELETE', headers: getAdminAuthHeaders() }), 'Removed from watchlist.')}
              className="inline-flex items-center px-1.5 py-0.5 rounded bg-[#22211E] border border-[#312F2B] text-rose-200 cursor-pointer disabled:opacity-50">
              <Trash2 className="w-3 h-3" />
            </button>
          </li>
        ))}
      </ul>
      {changes.length > 0 && (
        <details open>
          <summary className="text-[11px] font-mono text-[#A6A29A] cursor-pointer">Change feed ({changes.length})</summary>
          <ul className="space-y-1 mt-1">
            {changes.slice(0, 20).map((c) => (
              <li key={c.id} className="text-[11px] font-mono text-[#A6A29A]">
                <span className="text-[#8E8A82]">{new Date(c.detectedAt).toLocaleString()}</span>{' '}
                <span className="text-[#ECEAE4]">{c.label}</span> — {c.detail}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
};
