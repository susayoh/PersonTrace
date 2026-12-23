/**
 * src/hooks/useViewport.ts
 * Reactive viewport & input-capability hook (resize, orientation, pointer: coarse, hover).
 */
import { useEffect, useState } from 'react';
import { buildViewportSnapshot, ViewportSnapshot } from '../utils/viewport';

function readCurrentViewport(): ViewportSnapshot {
  if (typeof window === 'undefined') {
    return buildViewportSnapshot({ width: 1280, height: 720 });
  }
  const coarseMq =
    typeof window.matchMedia === 'function' ? window.matchMedia('(pointer: coarse)') : null;
  const hoverMq =
    typeof window.matchMedia === 'function' ? window.matchMedia('(hover: hover)') : null;
  return buildViewportSnapshot({
    width: window.innerWidth,
    height: window.innerHeight,
    devicePixelRatio: window.devicePixelRatio,
    isCoarsePointer: coarseMq?.matches ?? false,
    canHover: hoverMq ? hoverMq.matches : true,
  });
}

export function useViewport(): ViewportSnapshot {
  const [viewport, setViewport] = useState<ViewportSnapshot>(() => readCurrentViewport());

  useEffect(() => {
    if (typeof window === 'undefined') return;

    let rafId: number | null = null;
    const scheduleUpdate = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        const next = readCurrentViewport();
        setViewport((prev) =>
          prev.width === next.width &&
          prev.height === next.height &&
          prev.devicePixelRatio === next.devicePixelRatio &&
          prev.isCoarsePointer === next.isCoarsePointer &&
          prev.canHover === next.canHover
            ? prev
            : next
        );
      });
    };

    const coarseMq =
      typeof window.matchMedia === 'function' ? window.matchMedia('(pointer: coarse)') : null;
    const hoverMq =
      typeof window.matchMedia === 'function' ? window.matchMedia('(hover: hover)') : null;

    window.addEventListener('resize', scheduleUpdate, { passive: true });
    window.addEventListener('orientationchange', scheduleUpdate, { passive: true });
    coarseMq?.addEventListener?.('change', scheduleUpdate);
    hoverMq?.addEventListener?.('change', scheduleUpdate);

    // Sync immediately in case viewport changed between initial render and effect mount
    scheduleUpdate();

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', scheduleUpdate);
      window.removeEventListener('orientationchange', scheduleUpdate);
      coarseMq?.removeEventListener?.('change', scheduleUpdate);
      hoverMq?.removeEventListener?.('change', scheduleUpdate);
    };
  }, []);

  return viewport;
}
