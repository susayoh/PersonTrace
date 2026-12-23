/**
 * src/hooks/useBatteryStatus.ts
 * Reactive React hook subscribing to the browser Battery Status API.
 * Returns null gracefully when unsupported or blocked by browser permissions.
 */
import { useEffect, useState } from 'react';
import {
  BatteryManagerLike,
  BatteryStatusSnapshot,
  normalizeBatterySnapshot,
} from '../utils/battery';

interface NavigatorWithBattery extends Navigator {
  getBattery?: () => Promise<BatteryManagerLike>;
}

const BATTERY_EVENTS = [
  'levelchange',
  'chargingchange',
  'chargingtimechange',
  'dischargingtimechange',
] as const;

export function useBatteryStatus(): BatteryStatusSnapshot | null {
  const [snapshot, setSnapshot] = useState<BatteryStatusSnapshot | null>(null);

  useEffect(() => {
    if (typeof navigator === 'undefined') return;
    const nav = navigator as NavigatorWithBattery;
    if (typeof nav.getBattery !== 'function') return;

    let cancelled = false;
    let batteryManager: BatteryManagerLike | null = null;

    const handleChange = () => {
      if (cancelled || !batteryManager) return;
      const next = normalizeBatterySnapshot(batteryManager);
      setSnapshot((prev) =>
        prev &&
        prev.levelPercent === next.levelPercent &&
        prev.charging === next.charging &&
        prev.chargingTimeSec === next.chargingTimeSec &&
        prev.dischargingTimeSec === next.dischargingTimeSec
          ? prev
          : next
      );
    };

    nav
      .getBattery()
      .then((manager) => {
        if (cancelled || !manager) return;
        batteryManager = manager;
        setSnapshot(normalizeBatterySnapshot(manager));
        for (const eventName of BATTERY_EVENTS) {
          manager.addEventListener?.(eventName, handleChange);
        }
      })
      .catch(() => {
        // Unsupported or blocked by permissions policy — stay hidden
      });

    return () => {
      cancelled = true;
      if (batteryManager) {
        for (const eventName of BATTERY_EVENTS) {
          batteryManager.removeEventListener?.(eventName, handleChange);
        }
      }
    };
  }, []);

  return snapshot;
}
