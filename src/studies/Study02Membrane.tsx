import { useEffect, useId, useMemo, useRef } from 'react';
import { useMotionValue, useMotionValueEvent, useSpring } from 'motion/react';
import type { AudioEngine, MotionFrame } from '../audio/AudioEngine';
import { getPaletteTokens, type ColorMode, type PaletteId } from '../theme/palettes';
import type { MembraneVariant } from './studies';
import './Study02Membrane.css';

export interface Study02MembraneProps {
  engine: AudioEngine;
  paletteId: PaletteId;
  mode: ColorMode;
  reducedMotion: boolean;
  variant: MembraneVariant;
}

const COLS = 20;
const ROWS = 12;
const STRANDS = 15;
const RIBBON_W = 920;
const RIBBON_H = 370;
const RIBBON_MID_Y = RIBBON_H / 2; // 185
const RIBBON_SAMPLES = 72;
const RULER_INSET_X = 18;
const RULER_TICKS = 21;
const CREST_NODE_COUNT = 5;

const FREQ_LABELS = ['20 Hz', '120 Hz', '480 Hz', '1.8 kHz', '6.4 kHz', '18 kHz'] as const;

// Calm liquid spring configs (Study 05 architectural reference)
const MATRIX_SPRING = { stiffness: 120, damping: 22, mass: 1.0 } as const;
const PEAK_SPRING = { stiffness: 85, damping: 20, mass: 1.1 } as const;
const RIBBON_SPRING = { stiffness: 110, damping: 22, mass: 1.0 } as const;

const COL_INDICES = Array.from({ length: COLS }, (_, i) => i);
const ROW_INDICES = Array.from({ length: ROWS }, (_, i) => i);
const STRAND_INDICES = Array.from({ length: STRANDS }, (_, i) => i);
const TICK_INDICES = Array.from({ length: RULER_TICKS }, (_, i) => i);
const CREST_INDICES = Array.from({ length: CREST_NODE_COUNT }, (_, i) => i);

const ACCENT_ROW_DOT = 8; // Bottom 8/12 (66.7%) ink, top 4/12 (33.3%) accent
const ACCENT_ROW_BAR = 8; // Bottom ~70% ink (rows 0..7), top ~30% accent (rows 8..11)

interface ColumnHandle {
  setTarget: (level: number, peak: number) => void;
  repaint: () => void;
}

function clamp01(v: number): number {
  if (v <= 0) return 0;
  if (v >= 1) return 1;
  return v;
}

function parseHex(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2]
      : clean;
  const n = parseInt(full, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function sampleStopColor(stops: readonly [string, string, string, string], t: number): string {
  const u = clamp01(t) * (stops.length - 1);
  const i0 = Math.min(stops.length - 2, Math.floor(u));
  const f = u - i0;
  const [r0, g0, b0] = parseHex(stops[i0]);
  const [r1, g1, b1] = parseHex(stops[i0 + 1]);
  const r = Math.round(r0 + (r1 - r0) * f);
  const g = Math.round(g0 + (g1 - g0) * f);
  const b = Math.round(b0 + (b1 - b0) * f);
  return `rgb(${r}, ${g}, ${b})`;
}

/**
 * Maps 64 smoothed motion spectrum bins blended with liquid band envelopes and
 * song-structure weights onto the 20 sculptural columns.
 *
 * Headroom calibration:
 * - Normal groove: ~0.40–0.55 average (5–7 of 12 rows lit)
 * - Breakdown: calm lower contour ~0.18–0.32
 * - Build: upper mids/air climb smoothly to ~0.55–0.72 via sceneTension
 * - Drop: unlocks full headroom (~0.85–0.98) into accent rows 8–11
 * - Calm idle / silence: gentle rolling alive wave ~0.10–0.22 driven by driftTime
 */
function mapSpectrumToColumns(frame: Readonly<MotionFrame>, out: Float32Array): void {
  const spec = frame.spectrum;
  const specLen = spec.length;
  const {
    subWeight,
    kickPulse,
    midBody,
    airShimmer,
    beatPulse,
    energy,
    breakdownMix,
    buildMix,
    dropMix,
    sceneTension,
    luminanceBoost,
    calmIdle,
    driftTime,
    idleBreath,
  } = frame;

  const breakdownFactor = 1.0 - breakdownMix * 0.42;
  const dropGain = 1.0 + dropMix * 0.62 + luminanceBoost * 0.14;
  const kneeStart = 0.58 + buildMix * 0.14 + dropMix * 0.26;
  const kneeSlope = 0.26 + dropMix * 0.24;
  const activeFloor = 0.055 + idleBreath * 0.02 + breakdownMix * 0.04;

  for (let c = 0; c < COLS; c++) {
    const u = c / (COLS - 1); // 0..1 across array

    // Log-biased slice over 64 spectrum bins
    const startIdx = Math.floor(Math.pow(u, 1.08) * (specLen - 4));
    const endIdx = Math.min(
      specLen - 1,
      Math.max(startIdx + 1, Math.floor(Math.pow((c + 1) / COLS, 1.08) * (specLen - 1)))
    );
    let specSum = 0;
    let count = 0;
    for (let b = startIdx; b <= endIdx; b++) {
      specSum += spec[b];
      count++;
    }
    const specVal = count > 0 ? specSum / count : 0;

    // Sculptural band weighting matching Paper balance
    const wSub = Math.exp(-Math.pow((c - 0.8) / 2.1, 2));
    const wKick = Math.exp(-Math.pow((c - 3.8) / 2.35, 2));
    const wMid = Math.exp(-Math.pow((c - 11.0) / 3.9, 2));
    const wAir = Math.exp(-Math.pow((c - 17.6) / 2.6, 2));

    const envVal =
      subWeight * 0.54 * wSub +
      (kickPulse * 0.64 + beatPulse * 0.24) * wKick +
      midBody * 0.60 * wMid +
      airShimmer * 0.62 * wAir;

    // Gentle living contour drift so sustained energy never looks static
    const contour = 0.93 + 0.07 * Math.sin(c * 0.95 + 0.4 + driftTime * 0.22);

    // Build lifts upper mids and air smoothly toward 0.55–0.72 via sceneTension
    const upperFocus = clamp01((u - 0.30) / 0.70);
    const buildLift = buildMix * sceneTension * (0.12 + 0.36 * upperFocus);

    const baseRaw = (specVal * 0.48 + envVal * 0.60 + energy * 0.16) * contour;
    const structured = (baseRaw * breakdownFactor + buildLift) * dropGain;

    // Progressive soft-knee ceiling reserves top accent rows (8–11) strictly for drops
    const shaped =
      structured > kneeStart
        ? kneeStart + (structured - kneeStart) * kneeSlope
        : structured;

    const activeLevel = Math.max(activeFloor, shaped);

    // Gentle rolling alive wave (~0.10–0.22) during silence / calm idle
    const idleWave =
      0.155 +
      0.036 * Math.sin(driftTime * 0.95 + u * 4.6) +
      0.017 * Math.sin(driftTime * 0.52 - u * 2.2) +
      0.014 * (idleBreath - 0.5);

    const blended = activeLevel * (1 - calmIdle) + idleWave * calmIdle;
    out[c] = clamp01(blended);
  }
}

/* ==========================================================================
   Matrix Column — fixed Motion hooks updating 12 DOM refs directly
   ========================================================================== */

interface MatrixColumnProps {
  index: number;
  variant: MembraneVariant;
  reducedMotion: boolean;
  rowPitchRef: React.RefObject<number>;
  register: (index: number, handle: ColumnHandle | null) => void;
}

function MatrixColumn({
  index,
  variant,
  reducedMotion,
  rowPitchRef,
  register,
}: MatrixColumnProps) {
  const cellRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const peakAnchorRef = useRef<HTMLDivElement | null>(null);

  const variantRef = useRef<MembraneVariant>(variant);
  const reducedRef = useRef<boolean>(reducedMotion);
  variantRef.current = variant;
  reducedRef.current = reducedMotion;

  const targetLevel = useMotionValue(0);
  const targetPeak = useMotionValue(0);
  const smoothLevel = useSpring(targetLevel, MATRIX_SPRING);
  const smoothPeak = useSpring(targetPeak, PEAK_SPRING);

  const paintRef = useRef<(lvl: number, pk: number) => void>(() => {});

  paintRef.current = (rawLvl: number, rawPk: number) => {
    const mode = variantRef.current;
    const isReduced = reducedRef.current;
    const lvl = clamp01(rawLvl);
    const pk = clamp01(rawPk);

    // Effective active height in row units (0..12)
    const activeFloat = lvl * ROWS;

    for (let r = 0; r < ROWS; r++) {
      const el = cellRefs.current[r];
      if (!el) continue;

      if (mode === 'dot-matrix') {
        const isAccent = r >= ACCENT_ROW_DOT;
        if (isReduced) {
          // Gentle opacity modulation only, zero displacement/scale jump
          const coverage = clamp01(activeFloat - r);
          const calmOpacity = isAccent
            ? 0.14 + coverage * 0.68
            : 0.14 + coverage * 0.62;
          el.style.backgroundColor = isAccent && coverage > 0.25 ? 'var(--accent)' : 'var(--ink)';
          el.style.opacity = calmOpacity.toFixed(3);
          el.style.transform = 'scale(1)';
        } else {
          const lit = r < Math.floor(activeFloat + 0.18);
          const partial = activeFloat - r;
          if (lit) {
            el.style.backgroundColor = isAccent ? 'var(--accent)' : 'var(--ink)';
            el.style.opacity = (isAccent ? 0.98 : 0.92).toFixed(3);
            el.style.transform = 'scale(1)';
          } else if (partial > 0) {
            // Subtle feather on the leading dot for spring smoothness
            el.style.backgroundColor = isAccent ? 'var(--accent)' : 'var(--ink)';
            el.style.opacity = (0.14 + clamp01(partial * 2.2) * (isAccent ? 0.52 : 0.44)).toFixed(3);
            el.style.transform = 'scale(1)';
          } else {
            el.style.backgroundColor = 'var(--ink)';
            el.style.opacity = '0.14';
            el.style.transform = 'scale(1)';
          }
        }
      } else if (mode === 'segmented-bars') {
        const isAccent = r >= ACCENT_ROW_BAR;
        if (isReduced) {
          const coverage = clamp01(activeFloat - r);
          el.style.backgroundColor = isAccent && coverage > 0.25 ? 'var(--accent)' : 'var(--ink)';
          el.style.opacity = (0.12 + coverage * 0.66).toFixed(3);
          el.style.transform = 'scale(1)';
        } else {
          const lit = r < Math.floor(activeFloat + 0.15);
          const partial = activeFloat - r;
          if (lit) {
            el.style.backgroundColor = isAccent ? 'var(--accent)' : 'var(--ink)';
            el.style.opacity = (isAccent ? 0.98 : 0.92).toFixed(3);
            el.style.transform = 'scale(1)';
          } else if (partial > 0) {
            el.style.backgroundColor = isAccent ? 'var(--accent)' : 'var(--ink)';
            el.style.opacity = (0.12 + clamp01(partial * 2.2) * (isAccent ? 0.48 : 0.42)).toFixed(3);
            el.style.transform = 'scale(1)';
          } else {
            el.style.backgroundColor = 'var(--ink)';
            el.style.opacity = '0.12';
            el.style.transform = 'scale(1)';
          }
        }
      } else {
        // halftone-grid: smooth distance-modulated dot density
        const rowNorm = (r + 0.5) / ROWS;
        const isAccent = rowNorm > 0.62;
        const dist = lvl - rowNorm; // >= 0 below crest, < 0 above crest

        if (isReduced) {
          // Hold calm dot diameter; express level through gentle opacity
          const op = dist >= 0 ? 0.45 + Math.min(1, dist * 1.4) * 0.42 : 0.16 + 0.12 * Math.exp(dist * 3.8);
          el.style.backgroundColor = isAccent && dist >= -0.04 ? 'var(--accent)' : 'var(--ink)';
          el.style.opacity = op.toFixed(3);
          el.style.transform = 'scale(0.68)';
        } else {
          let scale: number;
          let op: number;
          if (dist >= 0) {
            const depth = clamp01(dist * 1.45);
            scale = 0.66 + depth * 0.36;
            op = (isAccent ? 0.94 : 0.86) + depth * 0.06;
          } else {
            const falloff = Math.exp(dist * 4.2);
            scale = 0.18 + 0.14 * falloff;
            op = 0.18 + 0.24 * falloff;
          }
          el.style.backgroundColor = isAccent && dist >= -0.08 ? 'var(--accent)' : 'var(--ink)';
          el.style.opacity = clamp01(op).toFixed(3);
          el.style.transform = `scale(${scale.toFixed(3)})`;
        }
      }
    }

    const peakEl = peakAnchorRef.current;
    if (peakEl) {
      if (mode === 'halftone-grid' || isReduced || pk <= 0.04) {
        peakEl.style.opacity = '0';
        peakEl.style.transform = 'translate3d(0, 0, 0)';
      } else {
        const pitch = rowPitchRef.current;
        const peakRowIdx = Math.min(ROWS - 1, Math.max(0, Math.round(pk * ROWS - 0.5)));
        const yPx = -peakRowIdx * pitch;
        peakEl.style.opacity = clamp01((pk - 0.04) * 6).toFixed(3);
        peakEl.style.transform = `translate3d(0, ${yPx.toFixed(2)}px, 0)`;
      }
    }
  };

  useMotionValueEvent(smoothLevel, 'change', (latest) => {
    paintRef.current(latest, smoothPeak.get());
  });

  useMotionValueEvent(smoothPeak, 'change', (latest) => {
    paintRef.current(smoothLevel.get(), latest);
  });

  useEffect(() => {
    register(index, {
      setTarget: (lvl, pk) => {
        targetLevel.set(lvl);
        targetPeak.set(pk);
      },
      repaint: () => {
        paintRef.current(smoothLevel.get(), smoothPeak.get());
      },
    });
    return () => {
      register(index, null);
    };
  }, [index, register, smoothLevel, smoothPeak, targetLevel, targetPeak]);

  // Immediately repaint when topology or reducedMotion changes (even while paused)
  useEffect(() => {
    paintRef.current(smoothLevel.get(), smoothPeak.get());
  }, [variant, reducedMotion, smoothLevel, smoothPeak]);

  const cellClass =
    variant === 'segmented-bars'
      ? 's02-cell s02-cell--bar'
      : variant === 'halftone-grid'
        ? 's02-cell s02-cell--halftone'
        : 's02-cell s02-cell--dot';

  return (
    <div className="s02-col">
      <div className="s02-col-cells">
        {ROW_INDICES.map((r) => (
          <div key={r} className="s02-cell-slot">
            <span
              ref={(node) => {
                cellRefs.current[r] = node;
              }}
              className={cellClass}
            />
          </div>
        ))}
      </div>

      {variant !== 'halftone-grid' && (
        <div className="s02-peak-layer" aria-hidden="true">
          <div ref={peakAnchorRef} className="s02-peak-anchor">
            {variant === 'dot-matrix' ? (
              <span className="s02-peak-dot-wrap">
                <span className="s02-peak-halo" />
                <span className="s02-peak-dot" />
              </span>
            ) : (
              <span className="s02-peak-bar" />
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/* ==========================================================================
   Matrix Stage (dot-matrix / segmented-bars / halftone-grid)
   ========================================================================== */

interface MatrixStageProps {
  engine: AudioEngine;
  variant: MembraneVariant;
  reducedMotion: boolean;
}

function MatrixStage({ engine, variant, reducedMotion }: MatrixStageProps) {
  const gridRef = useRef<HTMLDivElement | null>(null);
  const rowPitchRef = useRef<number>(28.33);
  const columnHandlesRef = useRef<(ColumnHandle | null)[]>(new Array(COLS).fill(null));
  const reducedRef = useRef<boolean>(reducedMotion);
  reducedRef.current = reducedMotion;

  const registerColumn = useMemo(
    () => (idx: number, handle: ColumnHandle | null) => {
      columnHandlesRef.current[idx] = handle;
    },
    []
  );

  // Measure column row pitch via ResizeObserver for exact compositor peak-hold travel
  useEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;

    const measure = () => {
      const rect = grid.getBoundingClientRect();
      const computed = window.getComputedStyle(grid);
      const gapPx = parseFloat(computed.columnGap || computed.gap) || 5;
      const colHeight = rect.height;
      // 12 rows + 11 gaps = colHeight => pitch = cell + gap = (colHeight + gap) / 12
      rowPitchRef.current = Math.max(4, (colHeight + gapPx) / ROWS);
      for (let i = 0; i < COLS; i++) {
        columnHandlesRef.current[i]?.repaint();
      }
    };

    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(grid);
    return () => {
      ro.disconnect();
    };
  }, []);

  // Subscribe to authoritative MotionLayer frame stream — zero React re-renders per frame
  useEffect(() => {
    const levels = new Float32Array(COLS);
    const peaks = new Float32Array(COLS);
    const holdTimers = new Float32Array(COLS);

    const applyFrame = (frame: Readonly<MotionFrame>) => {
      const dtSec =
        Number.isFinite(frame.dtSec) && frame.dtSec > 0
          ? Math.min(0.05, frame.dtSec)
          : 1 / 60;

      mapSpectrumToColumns(frame, levels);
      const isReduced = reducedRef.current;
      // Liquid peak decay: 0.22 in breakdown vs 0.36 in groove
      const peakFallRate = 0.36 - frame.breakdownMix * 0.14;

      for (let c = 0; c < COLS; c++) {
        const lvl = levels[c];
        if (isReduced) {
          peaks[c] = lvl;
          holdTimers[c] = 0;
        } else if (lvl >= peaks[c]) {
          peaks[c] = lvl;
          holdTimers[c] = 0.28; // crisp ~280ms hardware peak hold
        } else if (holdTimers[c] > 0) {
          holdTimers[c] -= dtSec;
        } else {
          peaks[c] = Math.max(lvl, peaks[c] - dtSec * peakFallRate);
        }
        columnHandlesRef.current[c]?.setTarget(lvl, peaks[c]);
      }
    };

    // Paint initial frame immediately
    applyFrame(engine.getMotionFrame());
    return engine.subscribeMotion(applyFrame);
  }, [engine]);

  return (
    <div ref={gridRef} className="s02-matrix" role="img" aria-label="Audio spectrum membrane matrix">
      {COL_INDICES.map((c) => (
        <MatrixColumn
          key={c}
          index={c}
          variant={variant}
          reducedMotion={reducedMotion}
          rowPitchRef={rowPitchRef}
          register={registerColumn}
        />
      ))}
    </div>
  );
}

/* ==========================================================================
   Sine Ribbon Stage — 15 phase-twisted curves driven by harmonic springs
   ========================================================================== */

interface SineRibbonStageProps {
  engine: AudioEngine;
  paletteId: PaletteId;
  mode: ColorMode;
  reducedMotion: boolean;
}

function SineRibbonStage({ engine, paletteId, mode, reducedMotion }: SineRibbonStageProps) {
  const gradId = useId();
  const tokens = useMemo(() => getPaletteTokens(paletteId, mode), [paletteId, mode]);

  const strandColors = useMemo(
    () =>
      STRAND_INDICES.map((s) => sampleStopColor(tokens.stops, s / (STRANDS - 1))),
    [tokens.stops]
  );

  const pathRefs = useRef<(SVGPathElement | null)[]>([]);
  const crestRefs = useRef<(SVGCircleElement | null)[]>([]);
  const primaryHaloRef = useRef<SVGCircleElement | null>(null);
  const reducedRef = useRef<boolean>(reducedMotion);
  reducedRef.current = reducedMotion;

  // Harmonic MotionValues & tuned springs (zero React re-renders per frame)
  const subMV = useMotionValue(0.25);
  const kickMV = useMotionValue(0.32);
  const midMV = useMotionValue(0.22);
  const airMV = useMotionValue(0.14);
  const beatMV = useMotionValue(0);
  const energyMV = useMotionValue(0.32);
  const breakMV = useMotionValue(0);
  const buildMV = useMotionValue(0);
  const dropMV = useMotionValue(0);
  const tensionMV = useMotionValue(0);
  const lumMV = useMotionValue(0);
  const calmMV = useMotionValue(0);

  const subS = useSpring(subMV, RIBBON_SPRING);
  const kickS = useSpring(kickMV, RIBBON_SPRING);
  const midS = useSpring(midMV, RIBBON_SPRING);
  const airS = useSpring(airMV, RIBBON_SPRING);
  const beatS = useSpring(beatMV, RIBBON_SPRING);
  const energyS = useSpring(energyMV, RIBBON_SPRING);
  const breakS = useSpring(breakMV, RIBBON_SPRING);
  const buildS = useSpring(buildMV, RIBBON_SPRING);
  const dropS = useSpring(dropMV, RIBBON_SPRING);
  const tensionS = useSpring(tensionMV, RIBBON_SPRING);
  const lumS = useSpring(lumMV, RIBBON_SPRING);
  const calmS = useSpring(calmMV, RIBBON_SPRING);

  useEffect(() => {
    let phase = 0;
    let lastDriftTime = engine.getMotionFrame().driftTime;
    // Pre-allocated buffers (zero per-frame JS allocations)
    const centerY = new Float32Array(RIBBON_SAMPLES);
    const sampleX = new Float32Array(RIBBON_SAMPLES);
    const pathParts = new Array<string>(RIBBON_SAMPLES);
    for (let i = 0; i < RIBBON_SAMPLES; i++) {
      sampleX[i] = (i / (RIBBON_SAMPLES - 1)) * RIBBON_W;
    }

    const renderPaths = (frame: Readonly<MotionFrame>) => {
      const isReduced = reducedRef.current;

      // Feed authoritative MotionLayer envelopes into target MotionValues
      subMV.set(frame.subWeight);
      kickMV.set(frame.kickPulse);
      midMV.set(frame.midBody);
      airMV.set(frame.airShimmer);
      beatMV.set(frame.beatPulse);
      energyMV.set(frame.energy);
      breakMV.set(frame.breakdownMix);
      buildMV.set(frame.buildMix);
      dropMV.set(frame.dropMix);
      tensionMV.set(frame.sceneTension);
      lumMV.set(frame.luminanceBoost);
      calmMV.set(frame.calmIdle);

      // Read spring-damped values directly
      const sSub = subS.get();
      const sKick = kickS.get();
      const sMid = midS.get();
      const sAir = airS.get();
      const sBeat = beatS.get();
      const sEnergy = energyS.get();
      const sBreak = breakS.get();
      const sBuild = buildS.get();
      const sDrop = dropS.get();
      const sTension = tensionS.get();
      const sLum = lumS.get();
      const sCalm = calmS.get();

      // Advance phase from always-moving driftTime (keeps silk gliding in silence);
      // freeze displacement cleanly when reducedMotion is active.
      const driftNow = Number.isFinite(frame.driftTime) ? frame.driftTime : lastDriftTime;
      const driftDelta = Math.min(0.15, Math.max(0, driftNow - lastDriftTime));
      lastDriftTime = driftNow;

      if (!isReduced) {
        phase +=
          driftDelta *
          (1.25 + sEnergy * 0.95 + sBuild * sTension * 0.55 + sDrop * 0.45 - sBreak * 0.25);
      }

      // Distinct structure choreography:
      // - calmIdle: low-amplitude open silk breathing
      // - breakdown: calmer open low-twist silk waves
      // - build: tighter braiding twist driven by sceneTension
      // - drop: full amplitude wave opening + brighter crest nodes via luminanceBoost
      const calmFactor = 1 - sCalm * 0.50;
      const breakFactor = 1 - sBreak * 0.30;
      const dropOpen = 1 + sDrop * 0.42 + sLum * 0.14;
      const structureAmp = calmFactor * breakFactor * dropOpen;

      const ampScale = isReduced ? 0.24 : structureAmp;
      const baseAmp = (28 + sSub * 20 + sKick * 24 + sBeat * 10) * ampScale;
      const midHarmonic =
        (5 + sMid * 16 + sBuild * sTension * 10) *
        (isReduced ? 0.20 : structureAmp * (1 - sBreak * 0.35));
      const airRipple =
        (1.5 + sAir * 7.5 + sDrop * 3.0) *
        (isReduced ? 0.18 : structureAmp * (1 - sBreak * 0.45));

      const rawTwist =
        0.20 +
        sMid * 0.12 +
        sKick * 0.06 -
        sBreak * 0.14 -
        sCalm * 0.09 +
        sBuild * (0.14 + sTension * 0.24) +
        sDrop * 0.10;
      const twistStrength = isReduced ? 0.10 : Math.max(0.05, rawTwist);

      for (let s = 0; s < STRANDS; s++) {
        const pathEl = pathRefs.current[s];
        if (!pathEl) continue;

        const u = (s / (STRANDS - 1)) * 2 - 1; // -1..+1
        const absU = Math.abs(u);
        const isCenter = s === 7;

        // Per-strand phase offset creates the braided 3D ribbon twist
        const strandPhase = u * (1.12 + twistStrength * 2.25);
        const strandGain = 1.0 - absU * 0.34;
        const strandFreq = 2.0 + u * 0.22;

        for (let i = 0; i < RIBBON_SAMPLES; i++) {
          const t = i / (RIBBON_SAMPLES - 1);
          const x = sampleX[i];

          // Pinned smooth window at left/right edges
          const env = Math.pow(Math.sin(t * Math.PI), 0.78);
          const theta = t * Math.PI * 2;

          const wave1 = Math.sin(theta * strandFreq + phase + strandPhase) * baseAmp;
          const wave2 =
            Math.sin(theta * 3.5 - phase * 1.35 + strandPhase * 1.55) * midHarmonic * (1 - absU * 0.25);
          const wave3 =
            Math.sin(theta * 7.0 + phase * 2.1 + u * 2.4) * airRipple * (0.4 + 0.6 * t);

          const y = RIBBON_MID_Y + (wave1 + wave2 + wave3) * env * strandGain;

          if (isCenter) {
            centerY[i] = y;
          }

          pathParts[i] =
            i === 0 ? `M${x.toFixed(1)},${y.toFixed(1)}` : `L${x.toFixed(1)},${y.toFixed(1)}`;
        }

        pathEl.setAttribute('d', pathParts.join(''));

        const op = isReduced
          ? clamp01(0.24 + (1 - absU) * 0.42 + sEnergy * 0.14 + sLum * 0.14)
          : clamp01(0.28 + (1 - absU) * 0.62 - sBreak * 0.08 + sLum * 0.12);
        pathEl.setAttribute('stroke-opacity', op.toFixed(3));
      }

      // Pin floating 2.8px accent crest nodes to local extrema along center strand
      let maxAbsDev = -1;
      let maxX = RIBBON_W / 2;
      let maxY = RIBBON_MID_Y;

      const winStart = Math.floor(RIBBON_SAMPLES * 0.1);
      const winEnd = Math.floor(RIBBON_SAMPLES * 0.9);
      const winSpan = (winEnd - winStart) / CREST_NODE_COUNT;

      const nodeOpacity = (
        isReduced
          ? clamp01(0.45 + sEnergy * 0.26 + sLum * 0.24)
          : clamp01(0.76 + sLum * 0.22 + sDrop * 0.08)
      ).toFixed(3);

      for (let k = 0; k < CREST_NODE_COUNT; k++) {
        const i0 = Math.floor(winStart + k * winSpan);
        const i1 = Math.min(RIBBON_SAMPLES - 1, Math.floor(winStart + (k + 1) * winSpan));

        let bestIdx = i0;
        let bestDev = -1;
        for (let i = i0; i <= i1; i++) {
          const dev = Math.abs(centerY[i] - RIBBON_MID_Y);
          if (dev > bestDev) {
            bestDev = dev;
            bestIdx = i;
          }
        }

        const cx = sampleX[bestIdx];
        const cy = centerY[bestIdx];
        const node = crestRefs.current[k];
        if (node) {
          node.setAttribute('cx', cx.toFixed(1));
          node.setAttribute('cy', cy.toFixed(1));
          node.setAttribute('opacity', nodeOpacity);
        }

        if (bestDev > maxAbsDev) {
          maxAbsDev = bestDev;
          maxX = cx;
          maxY = cy;
        }
      }

      if (primaryHaloRef.current) {
        const haloOpacity = (
          isReduced ? clamp01(0.14 + sLum * 0.16) : clamp01(0.16 + sLum * 0.26 + sDrop * 0.10)
        ).toFixed(3);
        primaryHaloRef.current.setAttribute('cx', maxX.toFixed(1));
        primaryHaloRef.current.setAttribute('cy', maxY.toFixed(1));
        primaryHaloRef.current.setAttribute('opacity', haloOpacity);
      }
    };

    renderPaths(engine.getMotionFrame());
    return engine.subscribeMotion(renderPaths);
  }, [
    engine,
    subMV,
    kickMV,
    midMV,
    airMV,
    beatMV,
    energyMV,
    breakMV,
    buildMV,
    dropMV,
    tensionMV,
    lumMV,
    calmMV,
    subS,
    kickS,
    midS,
    airS,
    beatS,
    energyS,
    breakS,
    buildS,
    dropS,
    tensionS,
    lumS,
    calmS,
  ]);

  return (
    <div className="s02-ribbon" role="img" aria-label="Phase-twisted sine ribbon spectrum">
      <svg
        className="s02-ribbon-svg"
        viewBox={`0 0 ${RIBBON_W} ${RIBBON_H}`}
        preserveAspectRatio="xMidYMid meet"
      >
        <defs>
          <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor={tokens.stops[0]} />
            <stop offset="34%" stopColor={tokens.stops[1]} />
            <stop offset="68%" stopColor={tokens.stops[2]} />
            <stop offset="100%" stopColor={tokens.stops[3]} />
          </linearGradient>
        </defs>

        {/* Dashed centerline at y = 185 */}
        <line
          x1="0"
          y1={RIBBON_MID_Y}
          x2={RIBBON_W}
          y2={RIBBON_MID_Y}
          stroke="var(--ink)"
          strokeOpacity="0.18"
          strokeWidth="1"
          strokeDasharray="3 5"
        />

        {/* 21 bottom ruler ticks along y = 363 (major tall ticks at 0,4,8,12,16,20) */}
        <g aria-hidden="true">
          {TICK_INDICES.map((i) => {
            const x = RULER_INSET_X + (i / (RULER_TICKS - 1)) * (RIBBON_W - RULER_INSET_X * 2);
            const isMajor = i % 4 === 0;
            const yTop = isMajor ? 351 : 358;
            return (
              <line
                key={i}
                x1={x.toFixed(1)}
                y1={yTop}
                x2={x.toFixed(1)}
                y2="363"
                stroke="var(--ink)"
                strokeOpacity={isMajor ? 0.40 : 0.20}
                strokeWidth="1"
              />
            );
          })}
        </g>

        {/* 15 phase-twisted multi-strand sine curves */}
        <g fill="none" strokeLinecap="round" strokeLinejoin="round">
          {STRAND_INDICES.map((s) => {
            const distFromCenter = Math.abs(s - 7);
            const isCenterGradient = distFromCenter <= 1;
            const strokeWidth =
              s === 7 ? 2.0 : distFromCenter === 1 ? 1.55 : distFromCenter <= 3 ? 1.25 : 0.95;

            return (
              <path
                key={s}
                ref={(node) => {
                  pathRefs.current[s] = node;
                }}
                stroke={isCenterGradient ? `url(#${gradId})` : strandColors[s]}
                strokeWidth={strokeWidth}
                strokeOpacity={0.3 + (1 - distFromCenter / 7) * 0.66}
              />
            );
          })}
        </g>

        {/* Soft halo on highest crest node */}
        <circle
          ref={primaryHaloRef}
          cx={RIBBON_W / 2}
          cy={RIBBON_MID_Y}
          r="6.2"
          fill="var(--accent)"
          opacity="0.22"
        />

        {/* Floating 2.8px accent peak crest nodes along the center strand */}
        {CREST_INDICES.map((k) => (
          <circle
            key={k}
            ref={(node) => {
              crestRefs.current[k] = node;
            }}
            cx={RIBBON_W / 2}
            cy={RIBBON_MID_Y}
            r="2.8"
            fill="var(--accent)"
            opacity="0.96"
          />
        ))}
      </svg>
    </div>
  );
}

/* ==========================================================================
   Main Study Export
   ========================================================================== */

export function Study02Membrane({
  engine,
  paletteId,
  mode,
  reducedMotion,
  variant,
}: Study02MembraneProps) {
  const isRibbon = variant === 'sine-ribbon';

  return (
    <div className="s02-root" data-variant={variant} data-reduced-motion={reducedMotion}>
      <div className="s02-backdrop-grid" aria-hidden="true" />

      <div
        className={`s02-stage-wrap ${
          isRibbon ? 's02-stage-wrap--ribbon' : 's02-stage-wrap--matrix'
        }`}
      >
        {isRibbon ? (
          <SineRibbonStage
            engine={engine}
            paletteId={paletteId}
            mode={mode}
            reducedMotion={reducedMotion}
          />
        ) : (
          <MatrixStage
            engine={engine}
            variant={variant}
            reducedMotion={reducedMotion}
          />
        )}

        <div className="s02-baseline" aria-hidden="true" />

        <div
          className={`s02-freq-axis${isRibbon ? ' s02-freq-axis--ribbon' : ''}`}
          aria-hidden="true"
        >
          {FREQ_LABELS.map((label, idx) =>
            isRibbon ? (
              <span
                key={label}
                className="s02-freq-label-centered"
                style={{
                  left: `${(((RULER_INSET_X + (idx / (FREQ_LABELS.length - 1)) * (RIBBON_W - RULER_INSET_X * 2)) / RIBBON_W) * 100).toFixed(4)}%`,
                }}
              >
                {label}
              </span>
            ) : (
              <span key={label}>{label}</span>
            )
          )}
        </div>
      </div>
    </div>
  );
}

export default Study02Membrane;
