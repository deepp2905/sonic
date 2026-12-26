import { useEffect, useMemo, useRef } from 'react';
import type { AudioEngine, MotionFrame } from '../audio/AudioEngine';
import { getVisualStops, type ColorMode, type PaletteId } from '../theme/palettes';
import type { MembraneVariant } from './studies';
import { DEFAULT_STUDY_TWEAKS, type MembraneTweaks } from './studyTweaks';
import './Study02Membrane.css';

export interface Study02MembraneProps {
  engine: AudioEngine;
  paletteId: PaletteId;
  mode: ColorMode;
  reducedMotion: boolean;
  variant: MembraneVariant;
  tweaks?: MembraneTweaks;
}

const COLS = 20;
const ROWS = 12;
const ORIGIN_LINE_LEVEL = 1 / ROWS;
const MAX_SUB_DT = 1 / 120;

const COL_INDICES = Array.from({ length: COLS }, (_, i) => i);
const ROW_INDICES = Array.from({ length: ROWS }, (_, i) => i);

/** Steps in the colour ramp shared by every lit cell */
const RAMP_STEPS = 128;

/** The palette's own colours as one long ramp, so a cell only has to look its colour up. */
function buildRamp(stops: readonly string[]): string[] {
  const rgb = stops.map((hex) => {
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  });
  return Array.from({ length: RAMP_STEPS }, (_, i) => {
    const x = (i / (RAMP_STEPS - 1)) * (rgb.length - 1);
    const k = Math.min(rgb.length - 2, Math.floor(x));
    const mixed = rgb[k].map((v, ch) => Math.round(v + (rgb[k + 1][ch] - v) * (x - k)));
    return `rgb(${mixed.join(', ')})`;
  });
}

/** One gradient across the whole matrix, drifting slowly sideways like Horizon's. */
function rampIndex(c: number, r: number, flow: number): number {
  const t = (c / (COLS - 1)) * 0.85 + (r / (ROWS - 1)) * 0.45 + flow;
  const w = 1 - Math.abs((t * 0.5 - Math.floor(t * 0.5)) * 2 - 1);
  return Math.round(w * (RAMP_STEPS - 1));
}


// Precomputed sculptural column weights (zero per-frame Math.exp)
const W_SUB = new Float32Array(COLS);
const W_KICK = new Float32Array(COLS);
const W_BASS = new Float32Array(COLS);
const W_MID = new Float32Array(COLS);
const W_AIR = new Float32Array(COLS);

for (let c = 0; c < COLS; c++) {
  W_SUB[c] = Math.exp(-Math.pow((c - 0.8) / 2.1, 2));
  W_KICK[c] = Math.exp(-Math.pow((c - 3.8) / 2.35, 2));
  W_BASS[c] = Math.exp(-Math.pow((c - 2.6) / 3.4, 2));
  W_MID[c] = Math.exp(-Math.pow((c - 11.0) / 3.9, 2));
  W_AIR[c] = Math.exp(-Math.pow((c - 17.6) / 2.6, 2));
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  if (v <= min) return min;
  if (v >= max) return max;
  return v;
}

function clamp01(v: number): number {
  if (!Number.isFinite(v) || v <= 0) return 0;
  if (v >= 1) return 1;
  return v;
}

/** Each column's recent spectrum range, so it moves through its full height at any loudness. */
interface ColumnRange {
  low: Float32Array;
  high: Float32Array;
}

/** Smallest range a column is stretched from; keeps near-silent bands from flickering. */
const MIN_COLUMN_RANGE = 0.16;

const shapeScratch = new Float32Array(COLS);
/** Columns that move as one in the techno feel */
const TECHNO_GROUP = 4;

/** Rave folds the matrix around its centre, so column `c` plays the part of this one. */
function foldColumn(c: number): number {
  return Math.min(COLS - 1, Math.floor(Math.abs(c - (COLS - 1) / 2) * 2));
}

/** House: neighbours blend into a rolling hill. Techno: solid blocks. Rave: mirrored from the centre. */
function shapeByGenre(frame: Readonly<MotionFrame>, levels: Float32Array): void {
  const { houseMix, technoMix, raveMix, driftTime } = frame;
  const live = clamp01(1 - frame.micSilenceMix) * clamp01(1 - frame.calmIdle);
  if (live <= 0) return;
  shapeScratch.set(levels);
  for (let c = 0; c < COLS; c++) {
    const own = shapeScratch[c];
    const left = shapeScratch[Math.max(0, c - 1)];
    const right = shapeScratch[Math.min(COLS - 1, c + 1)];
    const farLeft = shapeScratch[Math.max(0, c - 2)];
    const farRight = shapeScratch[Math.min(COLS - 1, c + 2)];
    const roll = 0.07 * Math.sin(c * 0.42 - driftTime * 1.5) * Math.min(1, own * 3);
    const hill = own * 0.3 + (left + right) * 0.22 + (farLeft + farRight) * 0.13 + roll;

    const start = Math.floor(c / TECHNO_GROUP) * TECHNO_GROUP;
    let sum = 0;
    let top = 0;
    for (let k = start; k < start + TECHNO_GROUP; k++) {
      const v = shapeScratch[Math.min(COLS - 1, k)];
      sum += v;
      if (v > top) top = v;
    }
    const block = (sum / TECHNO_GROUP + top) / 2;

    const shaped =
      own +
      (hill - own) * houseMix +
      (block - own) * technoMix * 0.75 +
      (shapeScratch[foldColumn(c)] - own) * raveMix * 0.85;
    levels[c] = clamp01(own + (shaped - own) * live);
  }
}

/**
 * Maps the 64 spectrum bins and drum hits onto the 20 columns.
 * - Spectrum sets each column's resting level, always leaving headroom above it.
 * - Kick, snare and hat fill part of that headroom on the low, middle and high columns.
 * - Mic silence smoothly converges all columns onto the single origin baseline (row 0).
 */
function mapSpectrumToColumns(
  frame: Readonly<MotionFrame>,
  tweaks: Readonly<MembraneTweaks>,
  range: ColumnRange,
  out: Float32Array
): void {
  const spec = frame.spectrum;
  const specLen = spec.length;
  const {
    bassPunch,
    kickPulse,
    snarePulse,
    hatPulse,
    dtSec,
    energy,
    breakdownMix,
    buildMix,
    dropMix,
    sceneTension,
    luminanceBoost,
    calmIdle,
    driftTime,
    idleBreath,
    micSilenceMix,
  } = frame;

  const reactMul = clamp(tweaks.reactivity, 0.2, 2.5);
  const bassMul = clamp(tweaks.bassPunch, 0, 2.5);
  const micActive = clamp01(1 - micSilenceMix);

  const breakdownFactor = 1.0 - breakdownMix * 0.38;
  const dropGain = 1.0 + dropMix * 0.22 + luminanceBoost * 0.08;
  const activeFloor = (0.04 + idleBreath * 0.018 + breakdownMix * 0.025) * Math.min(1, reactMul);

  for (let c = 0; c < COLS; c++) {
    const u = c / (COLS - 1);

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

    range.high[c] += (specVal - range.high[c]) * (1 - Math.exp(-dtSec / (specVal > range.high[c] ? 0.06 : 5)));
    range.low[c] += (specVal - range.low[c]) * (1 - Math.exp(-dtSec / (specVal < range.low[c] ? 0.12 : 5)));
    const spread = Math.max(MIN_COLUMN_RANGE, range.high[c] - range.low[c]);
    const norm = clamp01((specVal - range.low[c]) / spread);
    const present = clamp01(specVal * 5);

    const body = Math.min(0.72, (0.1 + 0.42 * norm + energy * 0.12) * present * reactMul);
    const hit = clamp01(
      Math.max(bassPunch * W_BASS[c], kickPulse * W_KICK[c]) * 0.85 * bassMul +
        (snarePulse * 0.6 * W_MID[c] + hatPulse * 0.6 * W_AIR[c]) * reactMul
    );

    const contour = 0.93 + 0.07 * Math.sin(c * 0.92 + 0.35 + driftTime * 0.26);

    // Build lifts upper mids/air via sceneTension
    const upperFocus = clamp01((u - 0.28) / 0.72);
    const buildLift = buildMix * sceneTension * (0.1 + 0.32 * upperFocus) * reactMul;

    const structured = (body * contour * breakdownFactor + buildLift) * dropGain;
    const resting = clamp01(Math.max(activeFloor, structured));
    const activeLevel = resting + (1 - resting) * hit;

    // Gentle living wave during non-mic calm idle
    const idleWave =
      0.16 +
      0.045 * Math.sin(driftTime * 1.05 + u * 4.6) +
      0.022 * Math.sin(driftTime * 0.58 - u * 2.2) +
      0.014 * (idleBreath - 0.5);

    const grooveLevel = clamp01(activeLevel * (1 - calmIdle) + idleWave * calmIdle);

    // Mic-silence resting default state: crisp single horizontal origin baseline (row 0)
    out[c] = clamp01(grooveLevel * micActive + ORIGIN_LINE_LEVEL * (1 - micActive));
  }
  shapeByGenre(frame, out);
}

/* ==========================================================================
   Matrix Stage (dot-matrix / segmented-bars / halftone-grid)
   Zero-allocation Float32Array spring integrator respecting live tweaks.
   ========================================================================== */

interface MatrixStageProps {
  engine: AudioEngine;
  variant: MembraneVariant;
  reducedMotion: boolean;
  tweaksRef: React.RefObject<MembraneTweaks>;
  cellGap: number;
  unlitOpacity: number;
  peakHold: boolean;
  stops: readonly string[];
}

function MatrixStage({
  engine,
  variant,
  reducedMotion,
  tweaksRef,
  cellGap,
  unlitOpacity,
  peakHold,
  stops,
}: MatrixStageProps) {
  const gridRef = useRef<HTMLDivElement | null>(null);
  const rowPitchRef = useRef<number>(28.33);
  const cellRefs = useRef<(HTMLSpanElement | null)[]>(new Array(COLS * ROWS).fill(null));
  const peakAnchorRefs = useRef<(HTMLDivElement | null)[]>(new Array(COLS).fill(null));

  const variantRef = useRef<MembraneVariant>(variant);
  const reducedRef = useRef<boolean>(reducedMotion);
  variantRef.current = variant;
  reducedRef.current = reducedMotion;

  const ramp = useMemo(() => buildRamp(stops), [stops]);
  const rampRef = useRef(ramp);
  rampRef.current = ramp;

  const paintAllRef = useRef<() => void>(() => {});

  // Measure column row pitch via ResizeObserver & whenever cellGap changes
  useEffect(() => {
    const grid = gridRef.current;
    if (!grid) return;

    const measure = () => {
      const rect = grid.getBoundingClientRect();
      const computed = window.getComputedStyle(grid);
      const gapPx = parseFloat(computed.columnGap || computed.gap) || cellGap;
      const colHeight = rect.height;
      // 12 rows + 11 gaps = colHeight => pitch = cell + gap = (colHeight + gap) / 12
      rowPitchRef.current = Math.max(4, (colHeight + gapPx) / ROWS);
      paintAllRef.current();
    };

    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(grid);
    return () => {
      ro.disconnect();
    };
  }, [cellGap]);

  // Subscribe to authoritative MotionLayer stream — zero React re-renders per frame
  useEffect(() => {
    const targetLevels = new Float32Array(COLS);
    const range: ColumnRange = { low: new Float32Array(COLS), high: new Float32Array(COLS) };
    const heldPeaks = new Float32Array(COLS);
    const holdTimers = new Float32Array(COLS);

    // Per-column spring integrator state
    const pos = new Float32Array(COLS);
    const vel = new Float32Array(COLS);
    const peakPos = new Float32Array(COLS);
    const peakVel = new Float32Array(COLS);
    const colPulse = new Float32Array(COLS);
    colPulse.fill(1);

    let lastMicSilenceMix = 0;
    let colorFlow = 0;

    // Seed initial state from current frame so first render is immediate
    const initial = engine.getMotionFrame();
    mapSpectrumToColumns(initial, tweaksRef.current, range, targetLevels);
    for (let c = 0; c < COLS; c++) {
      pos[c] = targetLevels[c];
      peakPos[c] = targetLevels[c];
      heldPeaks[c] = targetLevels[c];
    }
    lastMicSilenceMix = clamp01(initial.micSilenceMix);

    const paintColumn = (c: number) => {
      const mode = variantRef.current;
      const isReduced = reducedRef.current;
      const t = tweaksRef.current;
      const unlitOp = clamp(t.unlitOpacity, 0.01, 0.3);
      const lvl = clamp01(pos[c]);
      const pk = clamp01(peakPos[c]);
      const activeFloat = lvl * ROWS;
      const pulse = isReduced ? 1 : colPulse[c];
      const silenceMask = clamp01((lastMicSilenceMix - 0.5) * 2);
      const baseIndex = c * ROWS;

      for (let r = 0; r < ROWS; r++) {
        const el = cellRefs.current[baseIndex + r];
        if (!el) continue;

        const cellColor = rampRef.current[rampIndex(c, r, colorFlow)];

        if (mode === 'dot-matrix') {
          if (isReduced) {
            const coverage = clamp01(activeFloat - r);
            const calmOpacity = unlitOp + coverage * 0.8;
            el.style.backgroundColor = coverage > 0.02 ? cellColor : 'var(--ink)';
            el.style.opacity = calmOpacity.toFixed(3);
            el.style.transform = 'scale(1)';
          } else {
            const lit = r < Math.floor(activeFloat + 0.18);
            const partial = activeFloat - r;
            if (lit) {
              el.style.backgroundColor = cellColor;
              el.style.opacity = '0.98';
              el.style.transform = `scale(${pulse.toFixed(3)})`;
            } else if (partial > 0.015) {
              el.style.backgroundColor = cellColor;
              el.style.opacity = (
                unlitOp +
                clamp01(partial * 2.2) * 0.62
              ).toFixed(3);
              const partialScale = 1 + (pulse - 1) * clamp01(partial * 1.4);
              el.style.transform = `scale(${partialScale.toFixed(3)})`;
            } else {
              el.style.backgroundColor = 'var(--ink)';
              el.style.opacity = unlitOp.toFixed(3);
              el.style.transform = 'scale(1)';
            }
          }
        } else if (mode === 'segmented-bars') {
          if (isReduced) {
            const coverage = clamp01(activeFloat - r);
            el.style.backgroundColor = coverage > 0.02 ? cellColor : 'var(--ink)';
            el.style.opacity = (unlitOp + coverage * 0.76).toFixed(3);
            el.style.transform = 'scale(1)';
          } else {
            const lit = r < Math.floor(activeFloat + 0.15);
            const partial = activeFloat - r;
            const pulseX = 1 + (pulse - 1) * 0.15;
            if (lit) {
              el.style.backgroundColor = cellColor;
              el.style.opacity = '0.98';
              el.style.transform = `scale(${pulseX.toFixed(3)}, ${pulse.toFixed(3)})`;
            } else if (partial > 0.015) {
              el.style.backgroundColor = cellColor;
              el.style.opacity = (
                unlitOp +
                clamp01(partial * 2.2) * 0.6
              ).toFixed(3);
              const pFactor = clamp01(partial * 1.4);
              el.style.transform = `scale(${(1 + (pulseX - 1) * pFactor).toFixed(3)}, ${(1 + (pulse - 1) * pFactor).toFixed(3)})`;
            } else {
              el.style.backgroundColor = 'var(--ink)';
              el.style.opacity = unlitOp.toFixed(3);
              el.style.transform = 'scale(1)';
            }
          }
        } else {
          // halftone-grid: smooth distance-modulated dot density
          const rowNorm = (r + 0.5) / ROWS;
          const dist = lvl - rowNorm;

          if (isReduced) {
            const activeOp =
              dist >= 0
                ? 0.45 + Math.min(1, dist * 1.4) * 0.44
                : unlitOp + 0.1 * Math.exp(dist * 3.8);
            const restOp = r === 0 ? 0.88 : unlitOp;
            const op = activeOp * (1 - silenceMask) + restOp * silenceMask;
            el.style.backgroundColor = dist >= -0.04 || (r === 0 && silenceMask > 0.5) ? cellColor : 'var(--ink)';
            el.style.opacity = clamp01(op).toFixed(3);
            el.style.transform = 'scale(0.68)';
          } else {
            let scale: number;
            let op: number;
            if (dist >= 0) {
              const depth = clamp01(dist * 1.45);
              scale = (0.66 + depth * 0.36) * pulse;
              op = 0.92 + depth * 0.06;
            } else {
              const falloff = Math.exp(dist * 4.2);
              scale = 0.18 + 0.14 * falloff;
              op = unlitOp + 0.16 * falloff;
            }

            if (silenceMask > 0) {
              const restScale = r === 0 ? 0.78 : 0.24;
              const restOp = r === 0 ? 0.92 : unlitOp;
              scale = scale * (1 - silenceMask) + restScale * silenceMask;
              op = op * (1 - silenceMask) + restOp * silenceMask;
            }

            el.style.backgroundColor = dist >= -0.08 || (r === 0 && silenceMask > 0.5) ? cellColor : 'var(--ink)';
            el.style.opacity = clamp01(op).toFixed(3);
            el.style.transform = `scale(${scale.toFixed(3)})`;
          }
        }
      }

      const peakEl = peakAnchorRefs.current[c];
      if (peakEl) {
        if (
          mode === 'halftone-grid' ||
          !t.peakHold ||
          isReduced ||
          lastMicSilenceMix > 0.75 ||
          pk <= 0.04
        ) {
          peakEl.style.opacity = '0';
          peakEl.style.transform = 'translate3d(0, 0, 0)';
        } else {
          const pitch = rowPitchRef.current;
          const peakRowIdx = Math.min(ROWS - 1, Math.max(0, Math.round(pk * ROWS - 0.5)));
          const yPx = -peakRowIdx * pitch;
          peakEl.style.color = rampRef.current[rampIndex(c, peakRowIdx, colorFlow)];
          const silenceFade = 1 - clamp01((lastMicSilenceMix - 0.5) / 0.25);
          peakEl.style.opacity = (clamp01((pk - 0.04) * 6) * silenceFade).toFixed(3);
          peakEl.style.transform = `translate3d(0, ${yPx.toFixed(2)}px, 0)`;
        }
      }
    };

    paintAllRef.current = () => {
      for (let c = 0; c < COLS; c++) {
        paintColumn(c);
      }
    };

    const applyFrame = (frame: Readonly<MotionFrame>) => {
      const dtSec =
        Number.isFinite(frame.dtSec) && frame.dtSec > 0
          ? Math.min(0.05, frame.dtSec)
          : 1 / 60;

      const t = tweaksRef.current;
      const tension = clamp(t.springTension, 0.4, 2.0);
      const bassMul = clamp(t.bassPunch, 0, 2.5);
      const isReduced = reducedRef.current;
      const micSilenceMix = clamp01(frame.micSilenceMix);
      const micActive = 1 - micSilenceMix;
      lastMicSilenceMix = micSilenceMix;
      if (!isReduced) colorFlow = frame.driftTime * 0.12;

      mapSpectrumToColumns(frame, t, range, targetLevels);

      // Liquid peak decay: slower in breakdown, brisker in groove
      const peakFallRate = 0.9 - frame.breakdownMix * 0.16;

      // Dynamic spring constants driven live by tweaks.springTension
      const levelK = (isReduced ? 110 : 1500) * tension;
      const levelZeta = isReduced ? 1.0 : 0.9;
      const levelC = 2 * Math.sqrt(levelK) * levelZeta;

      const peakK = 120 * tension;
      const peakC = 2 * Math.sqrt(peakK) * 0.88;

      const steps = Math.max(1, Math.ceil(dtSec / MAX_SUB_DT));
      const subDt = dtSec / steps;

      for (let c = 0; c < COLS; c++) {
        const tgt = targetLevels[c];

        if (isReduced || micSilenceMix > 0.75) {
          heldPeaks[c] = tgt;
          holdTimers[c] = 0;
        } else if (tgt >= heldPeaks[c]) {
          heldPeaks[c] = tgt;
          holdTimers[c] = 0.28; // crisp ~280ms hardware peak hold
        } else if (holdTimers[c] > 0) {
          holdTimers[c] -= dtSec;
        } else {
          heldPeaks[c] = Math.max(tgt, heldPeaks[c] - dtSec * peakFallRate);
        }

        const pTgt = heldPeaks[c];
        let x = pos[c];
        let v = vel[c];
        let px = peakPos[c];
        let pv = peakVel[c];

        for (let s = 0; s < steps; s++) {
          const a = (tgt - x) * levelK - v * levelC;
          v += a * subDt;
          x += v * subDt;

          const pa = (pTgt - px) * peakK - pv * peakC;
          pv += pa * subDt;
          px += pv * subDt;
        }

        pos[c] = clamp01(x);
        vel[c] = Math.abs(v) < 1e-4 && Math.abs(tgt - pos[c]) < 1e-4 ? 0 : v;
        peakPos[c] = clamp01(px);
        peakVel[c] = Math.abs(pv) < 1e-4 && Math.abs(pTgt - peakPos[c]) < 1e-4 ? 0 : pv;

        // Subtle kick-driven dot/bar scale pulse (eased to 1.0 in mic silence & reduced motion)
        colPulse[c] = isReduced
          ? 1
          : clamp(
              1 +
                frame.kickPulse *
                  0.16 *
                  bassMul *
                  (W_BASS[c] + (W_BASS[foldColumn(c)] - W_BASS[c]) * frame.raveMix) *
                  micActive,
              1,
              1.24
            );

        paintColumn(c);
      }
    };

    paintAllRef.current();
    return engine.subscribeMotion(applyFrame);
  }, [engine, tweaksRef]);

  // Immediately repaint when visual props/tweaks change (even while paused)
  useEffect(() => {
    paintAllRef.current();
  }, [variant, reducedMotion, unlitOpacity, peakHold, ramp]);

  const cellClass =
    variant === 'segmented-bars'
      ? 's02-cell s02-cell--bar'
      : variant === 'halftone-grid'
        ? 's02-cell s02-cell--halftone'
        : 's02-cell s02-cell--dot';

  const gapPx = clamp(cellGap, 2, 14);

  return (
    <div
      ref={gridRef}
      className="s02-matrix"
      role="img"
      aria-label="Audio spectrum membrane matrix"
      style={{ '--s02-gap': `${gapPx}px` } as React.CSSProperties}
    >
      {COL_INDICES.map((c) => (
        <div key={c} className="s02-col">
          <div className="s02-col-cells">
            {ROW_INDICES.map((r) => (
              <div key={r} className="s02-cell-slot">
                <span
                  ref={(node) => {
                    cellRefs.current[c * ROWS + r] = node;
                  }}
                  className={cellClass}
                />
              </div>
            ))}
          </div>

          {variant !== 'halftone-grid' && (
            <div className="s02-peak-layer" aria-hidden="true">
              <div
                ref={(node) => {
                  peakAnchorRefs.current[c] = node;
                }}
                className="s02-peak-anchor"
              >
                {variant === 'dot-matrix' ? (
                  <span className="s02-peak-dot" />
                ) : (
                  <span className="s02-peak-bar" />
                )}
              </div>
            </div>
          )}
        </div>
      ))}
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
  tweaks = DEFAULT_STUDY_TWEAKS.membrane,
}: Study02MembraneProps) {
  const tweaksRef = useRef<MembraneTweaks>(tweaks);
  tweaksRef.current = tweaks;
  const stops = useMemo(() => getVisualStops(paletteId, mode), [paletteId, mode]);

  return (
    <div className="s02-root" data-variant={variant} data-reduced-motion={reducedMotion}>
      <div className="s02-stage-wrap">
        <MatrixStage
          engine={engine}
          variant={variant}
          reducedMotion={reducedMotion}
          tweaksRef={tweaksRef}
          cellGap={tweaks.cellGap}
          unlitOpacity={tweaks.unlitOpacity}
          peakHold={tweaks.peakHold}
          stops={stops}
        />
      </div>
    </div>
  );
}

export default Study02Membrane;
