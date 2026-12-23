import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyBatteryTone,
  formatBatteryTooltip,
  normalizeBatterySnapshot,
} from './battery';

test('classifyBatteryTone prioritizes charging and maps thresholds accurately', () => {
  assert.equal(classifyBatteryTone(10, true), 'charging');
  assert.equal(classifyBatteryTone(100, true), 'charging');
  assert.equal(classifyBatteryTone(80, false), 'good');
  assert.equal(classifyBatteryTone(50, false), 'good');
  assert.equal(classifyBatteryTone(49, false), 'medium');
  assert.equal(classifyBatteryTone(20, false), 'medium');
  assert.equal(classifyBatteryTone(19, false), 'low');
  assert.equal(classifyBatteryTone(0, false), 'low');
});

test('normalizeBatterySnapshot clamps level and filters non-finite timings', () => {
  const charging = normalizeBatterySnapshot({
    level: 1.4,
    charging: true,
    chargingTime: 1800.2,
    dischargingTime: Infinity,
  });
  assert.equal(charging.levelPercent, 100);
  assert.equal(charging.charging, true);
  assert.equal(charging.chargingTimeSec, 1800);
  assert.equal(charging.dischargingTimeSec, null);
  assert.equal(charging.tone, 'charging');

  const discharging = normalizeBatterySnapshot({
    level: 0.346,
    charging: false,
    chargingTime: Infinity,
    dischargingTime: 5400,
  });
  assert.equal(discharging.levelPercent, 35);
  assert.equal(discharging.charging, false);
  assert.equal(discharging.chargingTimeSec, null);
  assert.equal(discharging.dischargingTimeSec, 5400);
  assert.equal(discharging.tone, 'medium');

  const invalid = normalizeBatterySnapshot({
    level: Number.NaN,
    charging: false,
    dischargingTime: Number.POSITIVE_INFINITY,
  });
  assert.equal(invalid.levelPercent, 0);
  assert.equal(invalid.dischargingTimeSec, null);
  assert.equal(invalid.tone, 'low');
});

test('formatBatteryTooltip describes charging, full, and remaining duration states', () => {
  assert.equal(
    formatBatteryTooltip(normalizeBatterySnapshot({ level: 1, charging: true })),
    'Battery: 100% · Fully charged'
  );
  assert.equal(
    formatBatteryTooltip(
      normalizeBatterySnapshot({ level: 0.62, charging: true, chargingTime: 2520 })
    ),
    'Battery: 62% · Charging (~42 min to full)'
  );
  assert.equal(
    formatBatteryTooltip(normalizeBatterySnapshot({ level: 0.62, charging: true })),
    'Battery: 62% · Charging'
  );
  assert.equal(
    formatBatteryTooltip(
      normalizeBatterySnapshot({ level: 0.4, charging: false, dischargingTime: 5400 })
    ),
    'Battery: 40% · ~1h 30m remaining'
  );
  assert.equal(
    formatBatteryTooltip(normalizeBatterySnapshot({ level: 0.14, charging: false })),
    'Battery: 14% · On battery'
  );
});
