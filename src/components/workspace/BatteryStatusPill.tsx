/**
 * src/components/workspace/BatteryStatusPill.tsx
 * Compact live battery indicator pill for the workspace metadata header.
 * Renders nothing when the Battery Status API is unsupported or unavailable.
 */
import React from 'react';
import {
  BatteryCharging,
  BatteryFull,
  BatteryLow,
  BatteryMedium,
  BatteryWarning,
} from 'lucide-react';
import { useBatteryStatus } from '../../hooks/useBatteryStatus';
import { formatBatteryTooltip } from '../../utils/battery';

export const BatteryStatusPill: React.FC = () => {
  const battery = useBatteryStatus();
  if (!battery) return null;

  const tooltip = formatBatteryTooltip(battery);

  const iconClass =
    battery.tone === 'charging' || battery.tone === 'good'
      ? 'text-emerald-400'
      : battery.tone === 'medium'
        ? 'text-amber-400'
        : 'text-rose-400';

  const Icon = battery.charging
    ? BatteryCharging
    : battery.levelPercent >= 75
      ? BatteryFull
      : battery.levelPercent >= 40
        ? BatteryMedium
        : battery.levelPercent >= 15
          ? BatteryLow
          : BatteryWarning;

  return (
    <span
      data-testid="battery-status-pill"
      data-battery-tone={battery.tone}
      role="status"
      aria-label={tooltip}
      title={tooltip}
      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#141311] border border-[#2A2824] text-[11px] font-mono text-[#A6A29A] whitespace-nowrap shrink-0"
    >
      <Icon className={`w-3.5 h-3.5 shrink-0 ${iconClass}`} />
      <span className="tabular-nums text-[#ECEAE4]">{battery.levelPercent}%</span>
    </span>
  );
};
