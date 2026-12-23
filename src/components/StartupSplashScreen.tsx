import React from 'react';
import { motion, AnimatePresence } from 'motion/react';

export interface BrandLogoMarkProps {
  size?: number;
  className?: string;
  spin?: boolean;
}

/**
 * Computes a single spoke/blade SVG quadratic Bezier path `M x1 y1 Q cx cy x2 y2`
 * that smoothly morphs from a straight radial spoke (`spiralFactor = 0`, resting original `+` design)
 * into a curved spiral iris blade (`spiralFactor = 1`, counter-clockwise moving spiral design).
 */
function buildMorphingSpokeToSpiralPath(idx: number, spiralFactor: number): string {
  const s = Math.max(0, Math.min(1, spiralFactor));
  const startAngle = idx * 30;
  const isCardinal = startAngle % 90 === 0;

  // At rest (s=0): the 4 cardinal spokes (0, 90, 180, 270 -> "+") extend prominently to r=44.5,
  // while the 8 diagonal spokes stay shorter at r=35.5, matching the original "+" logo silhouette.
  const baseInner = isCardinal ? 18.5 : 21.0;
  const baseOuter = isCardinal ? 44.5 : 35.5;
  const innerRadius = baseInner - s * 1.2;
  const outerRadius = baseOuter + (isCardinal ? -1.0 : 3.0) * s;

  // At s=0 (resting), controlTwist and outerTwist are 0 deg -> 100% straight radial line.
  // As s->1 (spinning counter-clockwise), the blade trails smoothly in the +angle direction.
  const controlAngle = startAngle + s * 24;
  const outerAngle = startAngle + s * 42;
  const midRadius = (innerRadius + outerRadius) * (0.5 + s * 0.06);

  const startRad = ((startAngle - 90) * Math.PI) / 180;
  const ctrlRad = ((controlAngle - 90) * Math.PI) / 180;
  const endRad = ((outerAngle - 90) * Math.PI) / 180;

  const x1 = (50 + innerRadius * Math.cos(startRad)).toFixed(2);
  const y1 = (50 + innerRadius * Math.sin(startRad)).toFixed(2);
  const cx = (50 + midRadius * Math.cos(ctrlRad)).toFixed(2);
  const cy = (50 + midRadius * Math.sin(ctrlRad)).toFixed(2);
  const x2 = (50 + outerRadius * Math.cos(endRad)).toFixed(2);
  const y2 = (50 + outerRadius * Math.sin(endRad)).toFixed(2);

  return `M ${x1} ${y1} Q ${cx} ${cy} ${x2} ${y2}`;
}

/**
 * Bespoke Person Trace vector emblem designed for OSINT & Public-Footprint Research:
 * - Spins counter-clockwise (`-360deg`).
 * - Smoothly morphs its 12 spokes between the original non-spiral radial design (with prominent
 *   upright `+` cardinal lines at 0°, 90°, 180°, 270°) when resting/stopped, and a curved spiral
 *   iris + Archimedean spiral vortex when moving.
 */
export const BrandLogoMark: React.FC<BrandLogoMarkProps> = ({
  size = 24,
  className = '',
  spin = false,
}) => {
  const svgRef = React.useRef<SVGSVGElement | null>(null);
  const outerRingRef = React.useRef<SVGGElement | null>(null);
  const bladesGroupRef = React.useRef<SVGGElement | null>(null);
  const bladePathRefs = React.useRef<Array<SVGPathElement | null>>([]);
  const vortexGroupRef = React.useRef<SVGGElement | null>(null);
  const vortexPathRef = React.useRef<SVGPathElement | null>(null);
  const apertureRingRef = React.useRef<SVGGElement | null>(null);
  const corePulseRef = React.useRef<SVGGElement | null>(null);
  const isHoveredRef = React.useRef(false);
  const spinPropRef = React.useRef(spin);
  spinPropRef.current = spin;

  const bladeConfigs = React.useMemo(
    () =>
      Array.from({ length: 12 }, (_, idx) => {
        const angle = idx * 30;
        const isCardinal = angle % 90 === 0;
        return {
          idx,
          angle,
          isCardinal,
          baseStrokeWidth: isCardinal ? 6.8 : 4.6,
          spiralStrokeWidth: isCardinal ? 5.2 : 3.9,
          color: isCardinal ? '#E08262' : '#C96D4E',
        };
      }),
    []
  );

  // Continuous 2.3-turn counter-clockwise Archimedean spiral vortex path from outer ring inward to core
  const spiralVortexPath = React.useMemo(() => {
    const steps = 64;
    const maxTurns = 2.25;
    const rStart = 42.5;
    const rEnd = 9.5;
    const points: string[] = [];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const theta = -t * maxTurns * Math.PI * 2 - Math.PI / 2;
      const r = rStart - (rStart - rEnd) * t;
      const x = Number((50 + r * Math.cos(theta)).toFixed(2));
      const y = Number((50 + r * Math.sin(theta)).toFixed(2));
      points.push(`${i === 0 ? 'M' : 'L'} ${x} ${y}`);
    }
    return points.join(' ');
  }, []);

  React.useEffect(() => {
    let rafId = 0;
    let lastTime = performance.now();
    let cycleElapsedMs = 0;
    let currentSpiral = spinPropRef.current ? 1 : 0;
    let bladesAngle = 0; // Always 0 (or exact multiple of -90) when stopped so "+" cardinal lines are upright
    let outerRingAngle = 0;
    let vortexAngle = 0;
    let vortexDashOffset = 180;

    // Track smooth homing back to upright "+" after continuous spin/hover ends
    let wasForcedSpiral = spinPropRef.current;
    let homingActive = false;
    let homingStartAngle = 0;
    let homingTargetAngle = 0;
    let homingStartSpiral = 0;
    let homingProgress = 0;

    const CYCLE_DURATION_MS = 6200;

    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      const parentGroupHovered =
        Boolean(svgRef.current?.closest('.group:hover')) || isHoveredRef.current;
      const forceContinuousSpiral = spinPropRef.current || parentGroupHovered;

      if (forceContinuousSpiral) {
        wasForcedSpiral = true;
        homingActive = false;
        const smoothing = 1 - Math.exp(-dt * 7.5);
        currentSpiral += (1 - currentSpiral) * smoothing;
        if (currentSpiral > 0.999) currentSpiral = 1;

        // Spin counter-clockwise (negative angle)
        bladesAngle -= dt * 165 * currentSpiral;
        outerRingAngle -= dt * 125 * currentSpiral;
        vortexAngle -= dt * 210 * currentSpiral;
        vortexDashOffset -= dt * 160 * currentSpiral;
      } else {
        if (wasForcedSpiral) {
          // Transitioning out of continuous spin/hover: glide counter-clockwise to the next upright "+" (-90 deg multiple)
          wasForcedSpiral = false;
          homingActive = true;
          homingStartAngle = bladesAngle;
          const nextQuarterTurn = Math.floor((bladesAngle - 15) / 90) * 90;
          homingTargetAngle = nextQuarterTurn;
          homingStartSpiral = currentSpiral;
          homingProgress = 0;
        }

        if (homingActive) {
          homingProgress = Math.min(1, homingProgress + dt / 0.65);
          // Smooth ease-out cubic
          const easeOut = 1 - Math.pow(1 - homingProgress, 3);
          bladesAngle =
            homingStartAngle + (homingTargetAngle - homingStartAngle) * easeOut;
          currentSpiral = homingStartSpiral * (1 - easeOut);
          outerRingAngle -= dt * 110 * currentSpiral;
          vortexAngle -= dt * 180 * currentSpiral;
          vortexDashOffset -= dt * 140 * currentSpiral;

          if (homingProgress >= 1) {
            homingActive = false;
            bladesAngle = 0;
            currentSpiral = 0;
            cycleElapsedMs = 0;
          }
        } else {
          // Standard cyclic animation:
          // - 0.00 .. 0.36: Stopped at exact 0 deg ("+" prominent lines upright, non-spiral original logo)
          // - 0.36 .. 0.96: Smooth counter-clockwise 360-deg spin; morphs into spiral while moving and uncurls back to "+" as it stops at -360 deg (0 deg)
          // - 0.96 .. 1.00: Stopped at exact 0 deg ("+" prominent lines upright)
          cycleElapsedMs = (cycleElapsedMs + dt * 1000) % CYCLE_DURATION_MS;
          const phase = cycleElapsedMs / CYCLE_DURATION_MS;

          if (phase <= 0.36 || phase >= 0.96) {
            currentSpiral = 0;
            bladesAngle = 0;
          } else {
            const u = (phase - 0.36) / 0.60; // 0..1 across the spin window
            // Quintic ease-in-out E(u) = 6u^5 - 15u^4 + 10u^3 guarantees zero velocity at u=0 and u=1,
            // and rotates counter-clockwise from 0 deg to exactly -360 deg (upright "+").
            const quinticEase =
              6 * Math.pow(u, 5) - 15 * Math.pow(u, 4) + 10 * Math.pow(u, 3);
            bladesAngle = -360 * quinticEase;

            // Smooth bell curve for spiral factor: 0 at start (u=0), 1 at peak speed (u=0.5), 0 at stop (u=1)
            currentSpiral = Math.pow(Math.sin(Math.PI * u), 1.35);
            outerRingAngle = -360 * quinticEase;
            vortexAngle = -540 * quinticEase;
            vortexDashOffset -= dt * 165 * currentSpiral;
          }
        }
      }

      // 1. Update each of the 12 morphing blade paths (straight "+" radial at rest -> curved spiral when moving)
      for (let i = 0; i < 12; i++) {
        const pathEl = bladePathRefs.current[i];
        if (pathEl) {
          const cfg = bladeConfigs[i];
          pathEl.setAttribute('d', buildMorphingSpokeToSpiralPath(i, currentSpiral));
          const sw =
            cfg.baseStrokeWidth +
            (cfg.spiralStrokeWidth - cfg.baseStrokeWidth) * currentSpiral;
          pathEl.setAttribute('stroke-width', sw.toFixed(2));
        }
      }

      // 2. Rotate the 12 blades group counter-clockwise (lands at exact 0 deg / -360 deg upright "+" when stopped)
      if (bladesGroupRef.current) {
        const bladeScale = 1 - 0.035 * Math.sin(currentSpiral * Math.PI);
        bladesGroupRef.current.setAttribute(
          'transform',
          `translate(50 50) rotate(${bladesAngle.toFixed(2)}) scale(${bladeScale.toFixed(3)}) translate(-50 -50)`
        );
      }

      // 3. Outer scanner ring is hidden (opacity 0) when stopped so the original "+" silhouette is clean,
      // and fades in while spinning counter-clockwise
      if (outerRingRef.current) {
        const ringOpacity = Math.pow(currentSpiral, 1.2);
        outerRingRef.current.setAttribute('opacity', ringOpacity.toFixed(3));
        outerRingRef.current.setAttribute(
          'transform',
          `rotate(${outerRingAngle.toFixed(2)} 50 50)`
        );
      }

      // 4. Smoothly fade, scale, rotate counter-clockwise, and draw the Archimedean spiral vortex ribbon
      if (vortexGroupRef.current) {
        const vortexOpacity = Math.pow(currentSpiral, 1.25) * 0.9;
        const vortexScale = 0.88 + 0.12 * currentSpiral;
        vortexGroupRef.current.setAttribute('opacity', vortexOpacity.toFixed(3));
        vortexGroupRef.current.setAttribute(
          'transform',
          `translate(50 50) rotate(${vortexAngle.toFixed(2)}) scale(${vortexScale.toFixed(3)}) translate(-50 -50)`
        );
      }
      if (vortexPathRef.current) {
        vortexPathRef.current.setAttribute(
          'stroke-dashoffset',
          vortexDashOffset.toFixed(1)
        );
      }

      // 5. Subtle core reflex breathing synced to spiral motion
      if (corePulseRef.current) {
        const coreScale = 1 + 0.12 * currentSpiral;
        corePulseRef.current.setAttribute(
          'transform',
          `translate(50 50) scale(${coreScale.toFixed(3)}) translate(-50 -50)`
        );
      }

      if (svgRef.current) {
        svgRef.current.setAttribute(
          'data-logo-mode',
          currentSpiral > 0.15 ? 'moving-spiral' : 'resting-static'
        );
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [bladeConfigs]);

  const initialSpiral = spin ? 1 : 0;

  return (
    <svg
      ref={svgRef}
      width={size}
      height={size}
      viewBox="0 0 100 100"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      role="img"
      aria-label="Person Trace Research Emblem"
      data-testid="persontrace-brand-logo-svg"
      data-logo-mode={spin ? 'moving-spiral' : 'resting-static'}
      onMouseEnter={() => {
        isHoveredRef.current = true;
      }}
      onMouseLeave={() => {
        isHoveredRef.current = false;
      }}
      className={`shrink-0 select-none logo-svg-root ${className}`}
    >
      {/* Outer Scanner Ring (Hidden at rest so the "+" prominent lines stand out like the original logo) */}
      <g ref={outerRingRef} opacity={spin ? 1 : 0}>
        <circle
          cx="50"
          cy="50"
          r="46"
          stroke="#D97757"
          strokeOpacity="0.34"
          strokeWidth="2"
          strokeDasharray="6 6.5"
        />
        <circle
          cx="50"
          cy="50"
          r="46"
          stroke="#F2B89B"
          strokeOpacity="0.9"
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeDasharray="38 258"
        />
      </g>

      {/* 12 Smoothly Morphing Spokes (Upright "+" Original Radial Logo at Rest -> Counter-Clockwise Spiral When Moving) */}
      <g
        ref={bladesGroupRef}
        data-testid="persontrace-logo-resting-spokes"
      >
        {bladeConfigs.map(({ idx, baseStrokeWidth, spiralStrokeWidth, color }) => (
          <path
            key={idx}
            ref={(el) => {
              bladePathRefs.current[idx] = el;
            }}
            d={buildMorphingSpokeToSpiralPath(idx, initialSpiral)}
            stroke={color}
            strokeWidth={spin ? spiralStrokeWidth : baseStrokeWidth}
            strokeLinecap="round"
            fill="none"
          />
        ))}
      </g>

      {/* Archimedean Spiral Vortex Ribbon (Smoothly Fades & Draws Inward While Spinning Counter-Clockwise) */}
      <g
        ref={vortexGroupRef}
        opacity={spin ? 0.9 : 0}
        data-testid="persontrace-logo-moving-spiral"
      >
        <g data-testid="persontrace-logo-spiral-vortex">
          <path
            ref={vortexPathRef}
            d={spiralVortexPath}
            stroke="#F5D0B8"
            strokeOpacity="0.9"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeDasharray="82 158"
            fill="none"
          />
        </g>
      </g>

      {/* Warm Peach / Apricot Optical Aperture Ring (Original Logo Center Ring) */}
      <g ref={apertureRingRef}>
        <circle cx="50" cy="50" r="16.5" fill="#F2B89B" />
      </g>

      {/* Deep Obsidian Inner Core Aperture */}
      <circle cx="50" cy="50" r="9.6" fill="#08080A" />

      {/* Terracotta Optical Lens Reflex Dot */}
      <g ref={corePulseRef}>
        <circle cx="47.2" cy="47.2" r="2.4" fill="#D97757" />
      </g>
    </svg>
  );
};

interface StartupSplashScreenProps {
  isVisible: boolean;
  onDismiss: () => void;
}

/**
 * Professional startup screen tailored for Person Trace
 * featuring a continuously counter-clockwise spinning emblem.
 */
export const StartupSplashScreen: React.FC<StartupSplashScreenProps> = ({
  isVisible,
  onDismiss,
}) => {
  return (
    <AnimatePresence>
      {isVisible && (
        <motion.div
          key="persontrace-startup-splash"
          data-testid="startup-splash-screen"
          role="region"
          aria-label="Person Trace Startup Screen"
          onClick={onDismiss}
          initial={{ opacity: 1 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, scale: 1.01 }}
          transition={{ duration: 0.36, ease: [0.16, 1, 0.3, 1] }}
          className="fixed inset-0 z-[100] bg-[#050505] flex flex-col items-center justify-center px-6 select-none cursor-pointer overflow-hidden"
        >
          {/* Subtle Warm Radial Ambient Glow */}
          <div
            aria-hidden="true"
            className="absolute inset-0 pointer-events-none"
            style={{
              background:
                'radial-gradient(circle at 50% 44%, rgba(217, 119, 87, 0.07) 0%, rgba(15, 14, 12, 0.02) 38%, transparent 68%)',
            }}
          />

          <motion.div
            initial={{ opacity: 0, y: 6, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ duration: 0.42, ease: [0.16, 1, 0.3, 1] }}
            className="relative z-10 flex flex-col items-center text-center max-w-lg w-full"
          >
            {/* Compact, Continuously Counter-Clockwise Spinning Custom Person Trace Logo */}
            <div className="relative mb-5 flex items-center justify-center">
              <div
                data-testid="startup-spinning-logo"
                className="w-9 h-9 sm:w-10 sm:h-10 flex items-center justify-center"
              >
                <BrandLogoMark size={38} spin className="w-full h-full" />
              </div>
            </div>

            {/* Ultra-Fine Terracotta Horizon Divider Line */}
            <div
              aria-hidden="true"
              className="w-36 sm:w-44 h-px mb-5"
              style={{
                background:
                  'linear-gradient(90deg, transparent 0%, rgba(217, 119, 87, 0.5) 50%, transparent 100%)',
              }}
            />

            {/* Primary Engine Title & Version Tag */}
            <div className="flex flex-wrap items-baseline justify-center gap-2.5 sm:gap-3 mb-2.5">
              <h2 className="text-base sm:text-xl font-mono font-semibold tracking-[0.2em] text-[#F5F3EE] uppercase">
                PERSON TRACE
              </h2>
              <span className="text-xs sm:text-sm font-mono font-medium tracking-widest text-[#D97757]">
                OSINT
              </span>
            </div>

            {/* Secondary Attribution Sub-Caption */}
            <p className="text-[10px] sm:text-[11px] font-mono tracking-[0.25em] text-[#8E8A82] uppercase leading-relaxed max-w-md">
              OPEN-SOURCE PUBLIC-FOOTPRINT RESEARCH WORKSTATION
            </p>

            {/* Subtle Progress Hairline & Dismiss Hint */}
            <div className="mt-7 flex flex-col items-center gap-2">
              <div className="w-24 h-[2px] bg-[#1A1917] rounded-full overflow-hidden">
                <motion.div
                  initial={{ x: '-100%' }}
                  animate={{ x: '0%' }}
                  transition={{ duration: 1.4, ease: 'easeInOut' }}
                  className="w-full h-full bg-[#D97757]"
                />
              </div>
              <span className="text-[10px] font-mono tracking-[0.18em] text-[#5C5953] uppercase">
                Click anywhere to enter studio
              </span>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
