import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildViewportSnapshot,
  classifyDeviceType,
  resolveRecommendedSidebarCollapsed,
  VIEWPORT_BREAKPOINTS,
} from './viewport';

test('classifyDeviceType maps viewport widths to phone, tablet, laptop, and desktop', () => {
  assert.equal(classifyDeviceType(390), 'phone');
  assert.equal(classifyDeviceType(VIEWPORT_BREAKPOINTS.tablet - 1), 'phone');
  assert.equal(classifyDeviceType(VIEWPORT_BREAKPOINTS.tablet), 'tablet');
  assert.equal(classifyDeviceType(768), 'tablet');
  assert.equal(classifyDeviceType(VIEWPORT_BREAKPOINTS.laptop - 1), 'tablet');
  assert.equal(classifyDeviceType(VIEWPORT_BREAKPOINTS.laptop), 'laptop');
  assert.equal(classifyDeviceType(1280), 'laptop');
  assert.equal(classifyDeviceType(VIEWPORT_BREAKPOINTS.desktop), 'desktop');
  assert.equal(classifyDeviceType(1920), 'desktop');
});

test('resolveRecommendedSidebarCollapsed collapses on phone and tablet widths only', () => {
  assert.equal(resolveRecommendedSidebarCollapsed(390), true);
  assert.equal(resolveRecommendedSidebarCollapsed(768), true);
  assert.equal(resolveRecommendedSidebarCollapsed(1023), true);
  assert.equal(resolveRecommendedSidebarCollapsed(1024), false);
  assert.equal(resolveRecommendedSidebarCollapsed(1920), false);
});

test('buildViewportSnapshot derives orientation, flags, and safe defaults', () => {
  const phone = buildViewportSnapshot({
    width: 390,
    height: 844,
    devicePixelRatio: 3,
    isCoarsePointer: true,
    canHover: false,
  });
  assert.equal(phone.deviceClass, 'phone');
  assert.equal(phone.orientation, 'portrait');
  assert.equal(phone.isPhone, true);
  assert.equal(phone.isCompact, true);
  assert.equal(phone.isCoarsePointer, true);
  assert.equal(phone.canHover, false);
  assert.equal(phone.shouldCollapseSidebarByDefault, true);
  assert.equal(phone.devicePixelRatio, 3);

  const desktop = buildViewportSnapshot({
    width: 1920,
    height: 1080,
    devicePixelRatio: 1,
    isCoarsePointer: false,
  });
  assert.equal(desktop.deviceClass, 'desktop');
  assert.equal(desktop.orientation, 'landscape');
  assert.equal(desktop.isDesktop, true);
  assert.equal(desktop.isCompact, false);
  assert.equal(desktop.canHover, true);
  assert.equal(desktop.shouldCollapseSidebarByDefault, false);

  const fallback = buildViewportSnapshot({ width: Number.NaN, height: -5 });
  assert.equal(fallback.width, 1280);
  assert.equal(fallback.height, 720);
  assert.equal(fallback.deviceClass, 'laptop');
});
