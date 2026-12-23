import type {
  EntityGraphEdge,
  EntityGraphNode,
  GraphNodeType,
  TimelineEvent,
  TimelineEventCategory,
} from '../types/persontrace';

export interface Point { x: number; y: number }
export interface Bounds { minX: number; minY: number; maxX: number; maxY: number }
export interface FitTransform { x: number; y: number; k: number }

const DAY = 86_400_000;

export function smartTruncateLabel(label: string, max = 24): string {
  const clean = label.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  // Candidate labels are usually "Name — Role, Org". The name is the useful
  // part; keep as much of it as possible instead of slicing mid-role.
  const [head, ...rest] = clean.split(/\s+[—–-]\s+/);
  if (rest.length && head.length >= 4) {
    if (head.length <= max) return head;
    return `${head.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
  }
  if (clean.startsWith('@')) return `${clean.slice(0, Math.max(2, max - 1))}…`;
  // Domains read better with both ends preserved.
  if (/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(clean) && max >= 12) {
    const keep = Math.floor((max - 1) / 2);
    return `${clean.slice(0, keep)}…${clean.slice(-keep)}`;
  }
  const words = clean.split(' ');
  let out = '';
  for (const word of words) {
    const next = out ? `${out} ${word}` : word;
    if (next.length > max - 1) break;
    out = next;
  }
  return out ? `${out}…` : `${clean.slice(0, Math.max(1, max - 1))}…`;
}

export function nodeInitials(label: string): string {
  const clean = label.replace(/^@/, '').split(/\s+[—–-]\s+/)[0].trim();
  const parts = clean.split(/[\s._-]+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

export function graphNodeImportance(node: EntityGraphNode, degree = 0): number {
  if (typeof node.importance === 'number') return Math.max(0, Math.min(100, node.importance));
  const base: Record<GraphNodeType, number> = {
    seed: 100, candidate: 82, organization: 76, username: 58, email: 62, domain: 60, source_domain: 34,
  };
  return Math.min(100, base[node.type] + Math.min(14, degree * 2) + (node.verified ? 10 : 0));
}

export function graphNodeRadius(node: EntityGraphNode, degree = 0): number {
  const importance = graphNodeImportance(node, degree);
  if (node.type === 'seed') return 17;
  if (node.type === 'candidate') return 13 + importance / 100 * 4;
  if (node.type === 'source_domain') return 6.5 + importance / 100 * 2.5;
  return 8.5 + importance / 100 * 3.5;
}

export function graphLabelPriority(node: EntityGraphNode, degree = 0): number {
  return graphNodeImportance(node, degree) + degree * 3 + (node.verified ? 8 : 0);
}

export function neighborhoodIds(
  centerId: string | null,
  edges: EntityGraphEdge[],
): Set<string> | null {
  if (!centerId) return null;
  const ids = new Set([centerId]);
  for (const edge of edges) {
    if (edge.source === centerId) ids.add(edge.target);
    if (edge.target === centerId) ids.add(edge.source);
  }
  return ids;
}

export function fitTransform(
  bounds: Bounds,
  width: number,
  height: number,
  padding = 48,
  maxScale = 1.35,
): FitTransform {
  const bw = Math.max(1, bounds.maxX - bounds.minX);
  const bh = Math.max(1, bounds.maxY - bounds.minY);
  const k = Math.max(0.25, Math.min(maxScale, (width - padding * 2) / bw, (height - padding * 2) / bh));
  return {
    k,
    x: width / 2 - ((bounds.minX + bounds.maxX) / 2) * k,
    y: height / 2 - ((bounds.minY + bounds.maxY) / 2) * k,
  };
}

export interface LabelBox { id: string; x: number; y: number; width: number; height: number; priority: number }

/** Greedy label de-collision: highest priority labels win. */
export function visibleLabelIds(boxes: LabelBox[]): Set<string> {
  const placed: LabelBox[] = [];
  const visible = new Set<string>();
  for (const box of [...boxes].sort((a, b) => b.priority - a.priority)) {
    const collides = placed.some((p) =>
      Math.abs(p.x - box.x) < (p.width + box.width) / 2 + 4 &&
      Math.abs(p.y - box.y) < (p.height + box.height) / 2 + 2);
    if (!collides) {
      placed.push(box);
      visible.add(box.id);
    }
  }
  return visible;
}

export function parseTimelineDate(iso: string): Date {
  const safe = /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : '2020-01-01';
  const [y, m, d] = safe.split('-').map(Number);
  return new Date(Date.UTC(y || 2020, Math.max(0, (m || 1) - 1), d || 1));
}

export function timelineDomain(events: TimelineEvent[]): [number, number] {
  if (!events.length) {
    const now = Date.now();
    return [now - 180 * DAY, now + 180 * DAY];
  }
  const times = events.map((e) => parseTimelineDate(e.date).getTime());
  const min = Math.min(...times);
  const max = Math.max(...times);
  const span = max - min;
  // Sparse/recent clusters get a human-scale window instead of a fake
  // year-long axis with three dots lost in the middle.
  const pad = span < 30 * DAY ? 21 * DAY : Math.max(7 * DAY, span * 0.06);
  return [min - pad, max + pad];
}

type TickUnit = 'day' | 'week' | 'month' | 'quarter' | 'year';
const TICK_STEPS: Array<{ unit: TickUnit; step: number; approxMs: number }> = [
  { unit: 'day', step: 1, approxMs: DAY },
  { unit: 'day', step: 2, approxMs: 2 * DAY },
  { unit: 'week', step: 1, approxMs: 7 * DAY },
  { unit: 'week', step: 2, approxMs: 14 * DAY },
  { unit: 'month', step: 1, approxMs: 30.44 * DAY },
  { unit: 'month', step: 2, approxMs: 60.88 * DAY },
  { unit: 'month', step: 3, approxMs: 91.31 * DAY },
  { unit: 'month', step: 6, approxMs: 182.6 * DAY },
  { unit: 'year', step: 1, approxMs: 365.25 * DAY },
  { unit: 'year', step: 2, approxMs: 730.5 * DAY },
  { unit: 'year', step: 5, approxMs: 1826 * DAY },
  { unit: 'year', step: 10, approxMs: 3652 * DAY },
];

function alignTick(time: number, unit: TickUnit, step: number): number {
  const d = new Date(time);
  if (unit === 'day' || unit === 'week') {
    const aligned = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
    const unitMs = unit === 'week' ? 7 * DAY : DAY;
    return Math.ceil(aligned / (unitMs * step)) * unitMs * step;
  }
  if (unit === 'month' || unit === 'quarter') {
    const monthStep = unit === 'quarter' ? 3 : step;
    const totalMonths = d.getUTCFullYear() * 12 + d.getUTCMonth();
    const aligned = Math.ceil(totalMonths / monthStep) * monthStep;
    return Date.UTC(Math.floor(aligned / 12), aligned % 12, 1);
  }
  const alignedYear = Math.ceil(d.getUTCFullYear() / step) * step;
  return Date.UTC(alignedYear, 0, 1);
}

function advanceTick(time: number, unit: TickUnit, step: number): number {
  const d = new Date(time);
  if (unit === 'day') return time + step * DAY;
  if (unit === 'week') return time + step * 7 * DAY;
  if (unit === 'month' || unit === 'quarter') {
    return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + (unit === 'quarter' ? 3 : step), 1);
  }
  return Date.UTC(d.getUTCFullYear() + step, 0, 1);
}

export interface TimelineTick { time: number; label: string; major: boolean }

export function timelineTicks(start: number, end: number, width = 760): TimelineTick[] {
  if (!(end > start)) return [];
  const target = Math.max(3, Math.min(10, Math.floor(width / 82)));
  const span = end - start;
  const chosen = TICK_STEPS.find((s) => span / s.approxMs <= target) || TICK_STEPS[TICK_STEPS.length - 1];
  const ticks: TimelineTick[] = [];
  let time = alignTick(start, chosen.unit, chosen.step);
  let guard = 0;
  while (time <= end && guard++ < 40) {
    const d = new Date(time);
    let label: string;
    if (chosen.unit === 'year') label = String(d.getUTCFullYear());
    else if (chosen.unit === 'month' || chosen.unit === 'quarter') {
      label = d.toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
    } else {
      label = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
      if (span > 300 * DAY) label += ` ’${String(d.getUTCFullYear()).slice(2)}`;
    }
    if (!ticks.length || ticks[ticks.length - 1].label !== label) {
      ticks.push({ time, label, major: d.getUTCMonth() === 0 || chosen.unit === 'year' });
    }
    time = advanceTick(time, chosen.unit, chosen.step);
  }
  return ticks;
}

export function relativeAgeLabel(time: number, now = Date.now()): string {
  const diff = now - time;
  const absDays = Math.abs(diff) / DAY;
  if (absDays < 1) return 'today';
  if (absDays < 30) return `${Math.round(absDays)}d ${diff >= 0 ? 'ago' : 'from now'}`;
  if (absDays < 365) return `${Math.round(absDays / 30.44)}mo ${diff >= 0 ? 'ago' : 'from now'}`;
  const years = absDays / 365.25;
  return `${years >= 10 ? Math.round(years) : years.toFixed(1).replace(/\.0$/, '')}y ${diff >= 0 ? 'ago' : 'from now'}`;
}

export interface TimelineCluster {
  id: string;
  category: TimelineEventCategory;
  events: TimelineEvent[];
  time: number;
}

/** Cluster same-lane events that would overlap at the current zoom. */
export function clusterTimelineEvents(
  events: TimelineEvent[],
  xForTime: (time: number) => number,
  minGapPx = 26,
): TimelineCluster[] {
  const byCategory = new Map<TimelineEventCategory, TimelineEvent[]>();
  for (const event of events) {
    const list = byCategory.get(event.category) || [];
    list.push(event);
    byCategory.set(event.category, list);
  }
  const clusters: TimelineCluster[] = [];
  for (const [category, list] of byCategory) {
    const sorted = [...list].sort((a, b) => a.date.localeCompare(b.date));
    let current: TimelineEvent[] = [];
    let lastX = -Infinity;
    const flush = () => {
      if (!current.length) return;
      const times = current.map((e) => parseTimelineDate(e.date).getTime());
      clusters.push({
        id: current.map((e) => e.id).join('+'),
        category,
        events: current,
        time: times.reduce((a, b) => a + b, 0) / times.length,
      });
      current = [];
    };
    for (const event of sorted) {
      const x = xForTime(parseTimelineDate(event.date).getTime());
      if (current.length && x - lastX >= minGapPx) flush();
      current.push(event);
      lastX = x;
    }
    flush();
  }
  return clusters.sort((a, b) => a.time - b.time);
}

export const TIMELINE_LANE_ORDER: TimelineEventCategory[] = [
  'life_event',
  'career',
  'account_created',
  'domain_registered',
  'code_activity',
  'web_mention',
  'other',
];
