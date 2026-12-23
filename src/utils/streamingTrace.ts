import type { PersonTraceResultBundle, TraceProgressEvent } from '../types/persontrace';

export type TraceStreamEvent =
  | { name: 'stage'; data: TraceProgressEvent }
  | { name: 'partial'; data: PersonTraceResultBundle }
  | { name: 'result'; data: PersonTraceResultBundle }
  | { name: 'error'; data: { error?: string; status?: number } };

/** Parse complete SSE blocks; returns events + leftover partial block. */
export function parseSseChunk(buffer: string): { events: TraceStreamEvent[]; rest: string } {
  const blocks = buffer.split('\n\n');
  const rest = blocks.pop() || '';
  const events: TraceStreamEvent[] = [];
  for (const block of blocks) {
    if (!block.trim() || block.startsWith(':')) continue; // heartbeat/comment
    const eventMatch = block.match(/^event:\s*(.+)$/m);
    const dataLines = [...block.matchAll(/^data:\s?(.*)$/gm)].map((m) => m[1]);
    if (dataLines.length === 0) continue;
    let parsed: unknown;
    try { parsed = JSON.parse(dataLines.join('\n')); } catch { continue; }
    const name = eventMatch ? eventMatch[1].trim() : 'message';
    if (name === 'stage' || name === 'partial' || name === 'result' || name === 'error') {
      events.push({ name, data: parsed } as TraceStreamEvent);
    }
  }
  return { events, rest };
}

/**
 * Merge a streamed partial into what's shown: hits/pivots only ever grow
 * (monotonic), so out-of-order or duplicate partials can't blank the UI.
 * The final `result` event replaces state wholesale and is identical to
 * the non-streamed endpoint's bundle.
 */
export function mergePartialBundle(
  prev: PersonTraceResultBundle | null,
  partial: PersonTraceResultBundle
): PersonTraceResultBundle {
  if (!prev || prev.id !== partial.id) return partial;
  const hitUrls = new Set(prev.hits.map((h) => h.url.toLowerCase()));
  const hits = [...prev.hits, ...partial.hits.filter((h) => !hitUrls.has(h.url.toLowerCase()))];
  const prevUsernames = prev.pivots?.usernames || [];
  const userKeys = new Set(prevUsernames.map((u) => `${u.platform}|${u.url}`.toLowerCase()));
  const usernames = [
    ...prevUsernames,
    ...(partial.pivots?.usernames || []).filter((u) => !userKeys.has(`${u.platform}|${u.url}`.toLowerCase())),
  ];
  return {
    ...partial,
    hits: hits.length >= partial.hits.length ? hits : partial.hits,
    pivots: partial.pivots
      ? { ...partial.pivots, usernames, identityGraph: partial.pivots.identityGraph || prev.pivots?.identityGraph }
      : prev.pivots,
    enginesUsed: [...new Set([...prev.enginesUsed, ...partial.enginesUsed])],
  };
}
