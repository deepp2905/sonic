import { useEffect, useMemo, useRef, useState } from 'react';
import type { AudioEngine } from '../audio/AudioEngine';
import { getPaletteTokens, type ColorMode, type PaletteId } from '../theme/palettes';
import {
  getStudyByIndex,
  type CorridorShape,
  type MembraneVariant,
  type StudyId,
} from './studies';

interface StudyStageProps {
  engine: AudioEngine;
  studyIndex: number;
  membraneVariant?: MembraneVariant;
  corridorShape?: CorridorShape;
  paletteId: PaletteId;
  mode: ColorMode;
  reducedMotion: boolean;
  instantSwitch: boolean;
}

export function StudyStage({
  engine,
  studyIndex,
  paletteId,
  mode,
  reducedMotion,
  instantSwitch,
}: StudyStageProps) {
  const study = getStudyByIndex(studyIndex);
  const [transitioning, setTransitioning] = useState(false);
  const prevStudyRef = useRef(studyIndex);

  useEffect(() => {
    if (prevStudyRef.current === studyIndex) return;
    prevStudyRef.current = studyIndex;
    if (instantSwitch || reducedMotion) {
      setTransitioning(false);
      return;
    }
    setTransitioning(true);
    const id = window.setTimeout(() => setTransitioning(false), 200);
    return () => window.clearTimeout(id);
  }, [studyIndex, instantSwitch, reducedMotion]);

  return (
    <main
      className="sonic-stage"
      aria-label={`Active visualizer study: ${study.title}`}
      data-instant={instantSwitch ? 'true' : undefined}
    >
      <div
        className={`sonic-stage-surface${transitioning ? ' is-transitioning' : ''}`}
      >
        <ActivePreview
          studyId={study.id}
          engine={engine}
          paletteId={paletteId}
          mode={mode}
          reducedMotion={reducedMotion}
        />
      </div>
    </main>
  );
}

interface PreviewProps {
  studyId: StudyId;
  engine: AudioEngine;
  paletteId: PaletteId;
  mode: ColorMode;
  reducedMotion: boolean;
}

function ActivePreview({
  studyId,
  engine,
  paletteId,
  mode,
  reducedMotion,
}: PreviewProps) {
  switch (studyId) {
    case 'shutter':
      return (
        <ShutterPreview
          engine={engine}
          paletteId={paletteId}
          mode={mode}
          reducedMotion={reducedMotion}
        />
      );
    case 'membrane':
      return (
        <MembranePreview
          engine={engine}
          paletteId={paletteId}
          mode={mode}
          reducedMotion={reducedMotion}
        />
      );
    case 'horizon':
      return (
        <HorizonPreview
          engine={engine}
          paletteId={paletteId}
          mode={mode}
          reducedMotion={reducedMotion}
        />
      );
    case 'sculpture':
      return (
        <SculpturePreview
          engine={engine}
          paletteId={paletteId}
          mode={mode}
          reducedMotion={reducedMotion}
        />
      );
    case 'corridor':
      return (
        <CorridorPreview
          engine={engine}
          paletteId={paletteId}
          mode={mode}
          reducedMotion={reducedMotion}
        />
      );
  }
}

/* ==========================================================================
   01 / SHUTTER (Pin 1 Preview) — Pure CSS Fluted Louvers + Spectral Orb
   Direct DOM ref mutation per frame (zero container CSS variable updates!)
   ========================================================================== */
const SHUTTER_SLAT_COUNT = 22;

function ShutterPreview({
  engine,
  paletteId,
  mode,
  reducedMotion,
}: Omit<PreviewProps, 'studyId'>) {
  const orbRef = useRef<HTMLDivElement | null>(null);
  const haloRef = useRef<HTMLDivElement | null>(null);
  const slatRefs = useRef<(HTMLDivElement | null)[]>([]);
  const tokens = useMemo(() => getPaletteTokens(paletteId, mode), [paletteId, mode]);

  const orbBackground = useMemo(() => {
    const [s1, s2, s3, s4] = tokens.stops;
    return `radial-gradient(circle at 48% 46%, ${s4} 0%, ${s3} 32%, ${s2} 62%, ${s1} 84%, transparent 100%)`;
  }, [tokens]);

  useEffect(() => {
    return engine.subscribe((frame) => {
      const orb = orbRef.current;
      const halo = haloRef.current;
      const kick = frame.kick;
      const sub = frame.sub;
      const energy = frame.energy;

      if (orb) {
        if (reducedMotion) {
          orb.style.transform = 'translate3d(-50%, -50%, 0) scale(1)';
          orb.style.opacity = (0.58 + energy * 0.25 + kick * 0.16).toFixed(3);
        } else {
          const scale = 0.92 + sub * 0.16 + kick * 0.14;
          const driftY = Math.sin(frame.timestamp * 0.0007) * 6 - kick * 4;
          orb.style.transform = `translate3d(-50%, calc(-50% + ${driftY.toFixed(2)}px), 0) scale(${scale.toFixed(4)})`;
          orb.style.opacity = (0.68 + energy * 0.2 + kick * 0.12).toFixed(3);
        }
      }

      if (halo) {
        halo.style.opacity = (0.18 + sub * 0.28 + frame.mid * 0.14).toFixed(3);
        if (!reducedMotion) {
          const haloScale = 1.0 + sub * 0.22;
          halo.style.transform = `translate3d(-50%, -50%, 0) scale(${haloScale.toFixed(4)})`;
        } else {
          halo.style.transform = 'translate3d(-50%, -50%, 0) scale(1)';
        }
      }

      const centerIdx = (SHUTTER_SLAT_COUNT - 1) / 2;
      for (let i = 0; i < SHUTTER_SLAT_COUNT; i++) {
        const slat = slatRefs.current[i];
        if (!slat) continue;
        const distFromCenter = (i - centerIdx) / centerIdx;
        const proximity = Math.max(0, 1 - Math.abs(distFromCenter) * 1.15);

        if (reducedMotion) {
          slat.style.transform = 'translate3d(0, 0, 0) scaleY(1)';
          slat.style.opacity = (0.82 - proximity * (0.14 + kick * 0.16)).toFixed(3);
        } else {
          // Louver aperture subtly parts & shifts on kick/sub near center
          const shiftY = distFromCenter * (kick * 5.5 + sub * 3.0) * proximity;
          const apertureScaleY = 0.88 - proximity * (kick * 0.22 + sub * 0.08);
          slat.style.transform = `translate3d(0, ${shiftY.toFixed(2)}px, 0) scaleY(${apertureScaleY.toFixed(4)})`;
          slat.style.opacity = (0.86 - proximity * (0.16 + frame.onset * 0.14)).toFixed(3);
        }
      }
    });
  }, [engine, reducedMotion]);

  const slats = useMemo(() => Array.from({ length: SHUTTER_SLAT_COUNT }, (_, i) => i), []);

  return (
    <div className="preview-shutter">
      <div
        ref={haloRef}
        className="shutter-halo"
        style={{ background: orbBackground }}
      />
      <div
        ref={orbRef}
        className="shutter-orb"
        style={{ background: orbBackground }}
      />
      <div className="shutter-louvers" aria-hidden="true">
        {slats.map((idx) => (
          <div
            key={idx}
            ref={(el) => {
              slatRefs.current[idx] = el;
            }}
            className="shutter-slat"
            style={{ backgroundColor: tokens.slat }}
          />
        ))}
      </div>
    </div>
  );
}

/* ==========================================================================
   02 / MEMBRANE (Pin 2 Preview) — Segmented LED Matrix + Peak-Hold Ticks
   Direct DOM ref updates inside rAF; compositor-only opacity & transform
   ========================================================================== */
const MEMBRANE_COLS = 16;
const MEMBRANE_ROWS = 12;

function MembranePreview({
  engine,
  paletteId,
  mode,
  reducedMotion,
}: Omit<PreviewProps, 'studyId'>) {
  const cellRefs = useRef<(HTMLSpanElement | null)[][]>(
    Array.from({ length: MEMBRANE_COLS }, () => Array(MEMBRANE_ROWS).fill(null))
  );
  const peakRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const peakValuesRef = useRef<Float32Array>(new Float32Array(MEMBRANE_COLS));
  const peakHoldTimersRef = useRef<Float32Array>(new Float32Array(MEMBRANE_COLS));
  const lastMsRef = useRef<number>(performance.now());
  const tokens = useMemo(() => getPaletteTokens(paletteId, mode), [paletteId, mode]);

  useEffect(() => {
    return engine.subscribe((frame) => {
      const dt = Math.min(0.05, Math.max(0.001, (frame.timestamp - lastMsRef.current) / 1000));
      lastMsRef.current = frame.timestamp;

      const peaks = peakValuesRef.current;
      const holds = peakHoldTimersRef.current;

      for (let c = 0; c < MEMBRANE_COLS; c++) {
        // Sample 4 spectrum bins per column for clean musical bar distribution
        const binStart = Math.floor((c / MEMBRANE_COLS) * 56);
        const level =
          (frame.spectrum[binStart] +
            frame.spectrum[binStart + 1] +
            frame.spectrum[binStart + 2]) /
          3;
        const shaped = Math.min(1, Math.pow(level, 0.85) * 1.12);

        // Peak-hold physics with inertia decay
        if (shaped >= peaks[c]) {
          peaks[c] = shaped;
          holds[c] = 0.24; // 240ms hang at peak
        } else if (holds[c] > 0) {
          holds[c] -= dt;
        } else {
          peaks[c] = Math.max(0, peaks[c] - dt * 1.45);
        }

        const activeRows = shaped * MEMBRANE_ROWS;
        for (let r = 0; r < MEMBRANE_ROWS; r++) {
          const cell = cellRefs.current[c][r];
          if (!cell) continue;
          // Row 0 is bottom, row MEMBRANE_ROWS - 1 is top
          const rowIndexFromBottom = MEMBRANE_ROWS - 1 - r;
          const fill = Math.max(0, Math.min(1, activeRows - rowIndexFromBottom));
          const baseOpacity = 0.08 + fill * 0.88;
          cell.style.opacity = baseOpacity.toFixed(3);
          if (!reducedMotion && fill > 0.65) {
            const pulse = 1 + frame.onset * 0.06;
            cell.style.transform = `scale(${pulse.toFixed(3)})`;
          } else {
            cell.style.transform = 'scale(1)';
          }
        }

        const peakEl = peakRefs.current[c];
        if (peakEl) {
          if (reducedMotion) {
            peakEl.style.opacity = (0.2 + peaks[c] * 0.7).toFixed(3);
            peakEl.style.transform = 'translate3d(0, 0, 0)';
          } else {
            // Translate vertically across the column height (0% = top, 100% = bottom)
            const yPercent = (1 - Math.min(0.98, Math.max(0.02, peaks[c]))) * 100;
            peakEl.style.transform = `translate3d(0, ${yPercent.toFixed(2)}%, 0)`;
            peakEl.style.opacity = peaks[c] > 0.04 ? '0.95' : '0.18';
          }
        }
      }
    });
  }, [engine, reducedMotion]);

  const cols = useMemo(() => Array.from({ length: MEMBRANE_COLS }, (_, i) => i), []);
  const rows = useMemo(() => Array.from({ length: MEMBRANE_ROWS }, (_, i) => i), []);

  return (
    <div className="preview-membrane">
      <div className="membrane-grid" aria-hidden="true">
        {cols.map((c) => {
          const stopIdx = Math.min(3, Math.floor((c / MEMBRANE_COLS) * 4));
          const colColor = tokens.stops[stopIdx];
          return (
            <div key={c} className="membrane-col">
              <div className="membrane-peak-track">
                <span
                  ref={(el) => {
                    peakRefs.current[c] = el;
                  }}
                  className="membrane-peak-tick"
                  style={{ backgroundColor: tokens.accent }}
                />
              </div>
              {rows.map((r) => (
                <span
                  key={r}
                  ref={(el) => {
                    cellRefs.current[c][r] = el;
                  }}
                  className="membrane-cell"
                  style={{
                    backgroundColor: r < 3 ? tokens.accent : colColor,
                  }}
                />
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ==========================================================================
   03 / HORIZON (Pin 3 Preview) — Minimal Hairline + Mirrored Harmonic Spires
   ========================================================================== */
function HorizonPreview({
  engine,
  paletteId,
  mode,
  reducedMotion,
}: Omit<PreviewProps, 'studyId'>) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const tokens = useMemo(() => getPaletteTokens(paletteId, mode), [paletteId, mode]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = 0;
    let height = 0;
    let dpr = 1;

    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    const unsubscribe = engine.subscribe((frame) => {
      if (width === 0 || height === 0) return;
      ctx.clearRect(0, 0, width, height);

      const horizonY = height * 0.54;
      const spanW = Math.min(width * 0.78, 920);
      const startX = (width - spanW) / 2;
      const endX = startX + spanW;

      // Subtle horizon hairline
      ctx.strokeStyle = tokens.hairline;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(startX - 24, horizonY);
      ctx.lineTo(endX + 24, horizonY);
      ctx.stroke();

      // Bi-polar / spectral gradient across the horizon
      const grad = ctx.createLinearGradient(startX, horizonY, endX, horizonY);
      if (tokens.polarStop) {
        grad.addColorStop(0, tokens.stops[0]);
        grad.addColorStop(0.28, tokens.stops[1]);
        grad.addColorStop(0.5, tokens.stops[2]);
        grad.addColorStop(0.72, tokens.stops[3]);
        grad.addColorStop(1, tokens.polarStop);
      } else {
        grad.addColorStop(0, tokens.stops[0]);
        grad.addColorStop(0.35, tokens.stops[1]);
        grad.addColorStop(0.68, tokens.stops[2]);
        grad.addColorStop(1, tokens.stops[3]);
      }

      const spireCount = 56;
      const maxH = Math.min(height * 0.27, 210);
      const t = frame.timestamp * 0.0014;

      // Draw upper additive harmonic spires
      ctx.save();
      ctx.strokeStyle = grad;
      ctx.lineWidth = 1.5;
      ctx.lineCap = 'round';

      for (let i = 0; i < spireCount; i++) {
        const u = i / (spireCount - 1);
        const x = startX + u * spanW;
        // Center-weighted Gaussian envelope for tasteful framing
        const windowEnv = Math.exp(-Math.pow((u - 0.5) / 0.34, 2));
        const specVal = frame.spectrum[Math.min(63, Math.floor(u * 54))];
        const harmonic = reducedMotion
          ? 0.45
          : 0.5 + 0.5 * Math.sin(i * 0.55 + t * 2.2) * (0.4 + frame.mid * 0.6);
        const amp =
          (specVal * 0.72 + frame.kick * 0.26 * windowEnv + harmonic * 0.16) *
          windowEnv *
          maxH;

        if (amp < 1.5) continue;

        ctx.globalAlpha = 0.25 + (amp / maxH) * 0.72;
        ctx.beginPath();
        ctx.moveTo(x, horizonY);
        ctx.lineTo(x, horizonY - amp);
        ctx.stroke();

        // Mirrored liquid reflection below horizon
        const ripple = reducedMotion ? 0 : Math.sin(i * 0.9 - t * 3.8) * (1.8 + frame.air * 3.5);
        ctx.globalAlpha = (0.1 + (amp / maxH) * 0.28);
        ctx.beginPath();
        ctx.moveTo(x, horizonY + 2);
        ctx.lineTo(x + ripple, horizonY + 2 + amp * 0.52);
        ctx.stroke();
      }
      ctx.restore();

      // Luminous center core tick along horizon
      ctx.save();
      ctx.strokeStyle = grad;
      ctx.globalAlpha = 0.45 + frame.kick * 0.45;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(startX, horizonY);
      ctx.lineTo(endX, horizonY);
      ctx.stroke();
      ctx.restore();
    });

    return () => {
      unsubscribe();
      ro.disconnect();
    };
  }, [engine, tokens, reducedMotion]);

  return <canvas ref={canvasRef} className="preview-canvas" aria-hidden="true" />;
}

/* ==========================================================================
   04 / SCULPTURE (Pin 4 Preview) — Concentric Stipple Field Preview
   ========================================================================== */
function SculpturePreview({
  engine,
  paletteId,
  mode,
  reducedMotion,
}: Omit<PreviewProps, 'studyId'>) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const tokens = useMemo(() => getPaletteTokens(paletteId, mode), [paletteId, mode]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = 0;
    let height = 0;
    let dpr = 1;

    const resize = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    const rings = 9;
    const dotsPerRing = 64;

    const unsubscribe = engine.subscribe((frame) => {
      if (width === 0 || height === 0) return;
      ctx.clearRect(0, 0, width, height);

      const cx = width / 2;
      const cy = height / 2;
      const baseRadius = Math.min(width, height) * 0.24;
      const t = reducedMotion ? 0 : frame.timestamp * 0.00045;
      const breathe = reducedMotion ? 1 : 0.94 + frame.sub * 0.14 + frame.energy * 0.08;

      for (let r = 0; r < rings; r++) {
        const ringRatio = (r + 1) / rings;
        const ringColor =
          r === rings - 1 ? tokens.accent : tokens.stops[Math.min(3, Math.floor(ringRatio * 3.5))];
        ctx.fillStyle = ringColor;

        const count = Math.floor(dotsPerRing * (0.45 + ringRatio * 0.75));
        const rot = t * (r % 2 === 0 ? 1 : -0.7) * (0.5 + ringRatio * 0.6);

        for (let i = 0; i < count; i++) {
          const theta = (i / count) * Math.PI * 2 + rot;
          const fold = reducedMotion
            ? 0
            : Math.sin(theta * 3 + t * 2.1 + r * 0.65) * (6 + frame.sub * 16) +
              Math.cos(theta * 5 - t * 1.4) * (3 + frame.mid * 10);

          const radius = baseRadius * ringRatio * breathe + fold * ringRatio;
          const x = cx + Math.cos(theta) * radius;
          const y = cy + Math.sin(theta) * radius;

          // Rim-lit opacity emphasis toward outer shell
          const rimFactor = 0.22 + Math.pow(ringRatio, 1.4) * (0.45 + frame.energy * 0.3);
          ctx.globalAlpha = Math.min(0.95, rimFactor + (r === rings - 1 ? frame.kick * 0.22 : 0));
          const dotSize = 1.1 + ringRatio * 0.9;
          ctx.fillRect(x, y, dotSize, dotSize);
        }
      }
      ctx.globalAlpha = 1;
    });

    return () => {
      unsubscribe();
      ro.disconnect();
    };
  }, [engine, tokens, reducedMotion]);

  return <canvas ref={canvasRef} className="preview-canvas" aria-hidden="true" />;
}

/* ==========================================================================
   05 / CORRIDOR (Pin 5 Preview) — 1-Point Hairline Wireframe + Glowing Slab
   ========================================================================== */
function CorridorPreview({
  engine,
  paletteId,
  mode,
  reducedMotion,
}: Omit<PreviewProps, 'studyId'>) {
  const slabRef = useRef<HTMLDivElement | null>(null);
  const glowRef = useRef<HTMLDivElement | null>(null);
  const tokens = useMemo(() => getPaletteTokens(paletteId, mode), [paletteId, mode]);

  const slabGradient = useMemo(() => {
    const [s1, s2, s3, s4] = tokens.stops;
    return `linear-gradient(160deg, ${s1} 0%, ${s2} 36%, ${s3} 72%, ${s4} 100%)`;
  }, [tokens]);

  useEffect(() => {
    return engine.subscribe((frame) => {
      const slab = slabRef.current;
      const glow = glowRef.current;
      if (slab) {
        if (reducedMotion) {
          slab.style.transform = 'translate3d(-50%, -50%, 0) scale(1)';
          slab.style.opacity = (0.7 + frame.energy * 0.22 + frame.kick * 0.08).toFixed(3);
        } else {
          const scale = 0.96 + frame.kick * 0.075 + frame.mid * 0.035;
          const tiltY = Math.sin(frame.timestamp * 0.0008) * 3.5;
          slab.style.transform = `translate3d(-50%, -50%, 0) perspective(900px) rotateY(${tiltY.toFixed(2)}deg) scale(${scale.toFixed(4)})`;
          slab.style.opacity = (0.78 + frame.kick * 0.2).toFixed(3);
        }
      }
      if (glow) {
        glow.style.opacity = (0.2 + frame.kick * 0.34 + frame.sub * 0.2).toFixed(3);
      }
    });
  }, [engine, reducedMotion]);

  // Nested perspective frames converging to vanishing point (500, 300)
  const depths = [0.06, 0.16, 0.28, 0.42, 0.58, 0.76, 0.94];

  return (
    <div className="preview-corridor">
      <svg
        className="corridor-wireframe"
        viewBox="0 0 1000 600"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        {/* 4 corner vanishing rays */}
        <line x1="0" y1="0" x2="500" y2="300" stroke="var(--hairline)" strokeWidth="1" />
        <line x1="1000" y1="0" x2="500" y2="300" stroke="var(--hairline)" strokeWidth="1" />
        <line x1="0" y1="600" x2="500" y2="300" stroke="var(--hairline)" strokeWidth="1" />
        <line x1="1000" y1="600" x2="500" y2="300" stroke="var(--hairline)" strokeWidth="1" />

        {/* Subtle mid-axis guides */}
        <line
          x1="500"
          y1="0"
          x2="500"
          y2="600"
          stroke="var(--hairline)"
          strokeWidth="0.75"
          strokeDasharray="3 7"
        />
        <line
          x1="0"
          y1="300"
          x2="1000"
          y2="300"
          stroke="var(--hairline)"
          strokeWidth="0.75"
          strokeDasharray="3 7"
        />

        {/* Nested perspective rectangles */}
        {depths.map((d) => {
          const w = 1000 * d;
          const h = 600 * d;
          const x = (1000 - w) / 2;
          const y = (600 - h) / 2;
          return (
            <rect
              key={d}
              x={x}
              y={y}
              width={w}
              height={h}
              fill="none"
              stroke="var(--hairline)"
              strokeWidth="1"
              opacity={0.3 + d * 0.65}
            />
          );
        })}
      </svg>

      {/* Ambient radial glow + frameless glowing perspective slab */}
      <div
        ref={glowRef}
        className="corridor-slab-glow"
        style={{ background: slabGradient }}
      />
      <div
        ref={slabRef}
        className="corridor-slab"
        style={{ background: slabGradient }}
      />
    </div>
  );
}
