/**
 * src/utils/battery.ts
 * Pure helpers and types for the browser Battery Status API (navigator.getBattery).
 */

export type BatteryTone = 'charging' | 'good' | 'medium' | 'low';

export interface BatteryManagerLike {
  level: number; // 0.0 to 1.0
  charging: boolean;
  chargingTime: number; // seconds, or Infinity
  dischargingTime: number; // seconds, or Infinity
  addEventListener?: (type: string, listener: EventListenerOrEventListenerObject) => void;
  removeEventListener?: (type: string, listener: EventListenerOrEventListenerObject) => void;
}

export interface BatteryStatusSnapshot {
  supported: boolean;
  levelPercent: number; // integer 0..100
  charging: boolean;
  chargingTimeSec: number | null;
  dischargingTimeSec: number | null;
  tone: BatteryTone;
}

function normalizeSeconds(value: number | undefined): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  return Math.round(value);
}

/**
 * Classifies battery health/state into a visual tone for compact status styling.
 */
export function classifyBatteryTone(levelPercent: number, charging: boolean): BatteryTone {
  if (charging) return 'charging';
  if (levelPercent >= 50) return 'good';
  if (levelPercent >= 20) return 'medium';
  return 'low';
}

/**
 * Normalizes a BatteryManager object into a serializable UI snapshot.
 */
export function normalizeBatterySnapshot(manager: {
  level: number;
  charging: boolean;
  chargingTime?: number;
  dischargingTime?: number;
}): BatteryStatusSnapshot {
  const clamped =
    typeof manager.level === 'number' && Number.isFinite(manager.level)
      ? Math.min(1, Math.max(0, manager.level))
      : 0;
  const levelPercent = Math.round(clamped * 100);
  const charging = Boolean(manager.charging);

  return {
    supported: true,
    levelPercent,
    charging,
    chargingTimeSec: charging ? normalizeSeconds(manager.chargingTime) : null,
    dischargingTimeSec: !charging ? normalizeSeconds(manager.dischargingTime) : null,
    tone: classifyBatteryTone(levelPercent, charging),
  };
}

function formatDurationMinutes(seconds: number): string {
  const totalMinutes = Math.max(1, Math.round(seconds / 60));
  if (totalMinutes < 60) return `${totalMinutes} min`;
  const hrs = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
}

/**
 * Builds a concise accessible tooltip/aria label describing battery level and timing.
 */
export function formatBatteryTooltip(snapshot: BatteryStatusSnapshot): string {
  if (snapshot.charging) {
    if (snapshot.levelPercent >= 100) return 'Battery: 100% · Fully charged';
    if (snapshot.chargingTimeSec && snapshot.chargingTimeSec > 0) {
      return `Battery: ${snapshot.levelPercent}% · Charging (~${formatDurationMinutes(snapshot.chargingTimeSec)} to full)`;
    }
    return `Battery: ${snapshot.levelPercent}% · Charging`;
  }

  if (snapshot.dischargingTimeSec && snapshot.dischargingTimeSec > 0) {
    return `Battery: ${snapshot.levelPercent}% · ~${formatDurationMinutes(snapshot.dischargingTimeSec)} remaining`;
  }
  return `Battery: ${snapshot.levelPercent}% · On battery`;
}
