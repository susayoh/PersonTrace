/**
 * src/utils/viewport.ts
 * Pure viewport classification and responsive breakpoint helpers.
 * Uses live dimensions + input capabilities instead of brittle User-Agent sniffing.
 */

export type DeviceClass = 'phone' | 'tablet' | 'laptop' | 'desktop';
export type ViewportOrientation = 'portrait' | 'landscape';

export const VIEWPORT_BREAKPOINTS = {
  tablet: 640, // >= 640px (Tailwind sm)
  laptop: 1024, // >= 1024px (Tailwind lg)
  desktop: 1440, // >= 1440px (wide desktop)
} as const;

export interface ViewportSnapshot {
  width: number;
  height: number;
  deviceClass: DeviceClass;
  orientation: ViewportOrientation;
  devicePixelRatio: number;
  isCoarsePointer: boolean;
  canHover: boolean;
  isPhone: boolean;
  isTablet: boolean;
  isCompact: boolean; // phone or tablet (< 1024px)
  isLaptop: boolean;
  isDesktop: boolean;
  shouldCollapseSidebarByDefault: boolean;
}

/**
 * Classifies the active viewport width into a semantic device tier.
 */
export function classifyDeviceType(width: number): DeviceClass {
  const w = Number.isFinite(width) && width > 0 ? width : VIEWPORT_BREAKPOINTS.laptop;
  if (w < VIEWPORT_BREAKPOINTS.tablet) return 'phone';
  if (w < VIEWPORT_BREAKPOINTS.laptop) return 'tablet';
  if (w < VIEWPORT_BREAKPOINTS.desktop) return 'laptop';
  return 'desktop';
}

/**
 * Returns true when the viewport is too narrow to keep the 288px Past Traces rail
 * docked beside the main investigation workspace.
 */
export function resolveRecommendedSidebarCollapsed(width: number): boolean {
  const w = Number.isFinite(width) && width > 0 ? width : VIEWPORT_BREAKPOINTS.laptop;
  return w < VIEWPORT_BREAKPOINTS.laptop;
}

/**
 * Builds a complete normalized ViewportSnapshot from raw browser metrics.
 */
export function buildViewportSnapshot(input: {
  width: number;
  height: number;
  devicePixelRatio?: number;
  isCoarsePointer?: boolean;
  canHover?: boolean;
}): ViewportSnapshot {
  const width =
    Number.isFinite(input.width) && input.width > 0 ? Math.max(1, Math.round(input.width)) : 1280;
  const height =
    Number.isFinite(input.height) && input.height > 0 ? Math.max(1, Math.round(input.height)) : 720;
  const deviceClass = classifyDeviceType(width);
  const orientation: ViewportOrientation = width >= height ? 'landscape' : 'portrait';
  const devicePixelRatio =
    Number.isFinite(input.devicePixelRatio) && (input.devicePixelRatio as number) > 0
      ? Number(input.devicePixelRatio)
      : 1;
  const isCoarsePointer = Boolean(input.isCoarsePointer);
  const canHover = input.canHover !== undefined ? Boolean(input.canHover) : !isCoarsePointer;
  const isCompact = resolveRecommendedSidebarCollapsed(width);

  return {
    width,
    height,
    deviceClass,
    orientation,
    devicePixelRatio,
    isCoarsePointer,
    canHover,
    isPhone: deviceClass === 'phone',
    isTablet: deviceClass === 'tablet',
    isCompact,
    isLaptop: deviceClass === 'laptop',
    isDesktop: deviceClass === 'desktop',
    shouldCollapseSidebarByDefault: isCompact,
  };
}
