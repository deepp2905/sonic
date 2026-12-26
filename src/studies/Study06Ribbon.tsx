import { useEffect, useId, useMemo, useRef } from 'react';
import { useMotionValue, useSpring } from 'motion/react';
import type { AudioEngine, MotionFrame } from '../audio/AudioEngine';
import { getPaletteTokens, type ColorMode, type PaletteId } from '../theme/palettes';
import { DEFAULT_STUDY_TWEAKS, type RibbonTweaks } from './studyTweaks';
import './Study06Ribbon.css';

export interface Study06RibbonProps {
  engine: AudioEngine;
  paletteId: PaletteId;
  mode: ColorMode;
  reducedMotion: boolean;
  tweaks?: RibbonTweaks;
}

const STRANDS = 15;
const RIBBON_W = 920;
const RIBBON_H = 370;
const RIBBON_MID_Y = RIBBON_H / 2; // 185
const RIBBON_SAMPLES = 72;
const CREST_NODE_COUNT = 5;

const RIBBON_SPRING = { stiffness: 190, damping: 24, mass: 0.9 } as const;

const STRAND_INDICES = Array.from({ length: STRANDS }, (_, i) => i);
const CREST_INDICES = Array.from({ length: CREST_NODE_COUNT }, (_, i) => i);

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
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

export function Study06Ribbon({
  engine,
  paletteId,
  mode,
  reducedMotion,
  tweaks = DEFAULT_STUDY_TWEAKS.ribbon,
}: Study06RibbonProps) {
  const gradId = useId();
  const tokens = useMemo(() => getPaletteTokens(paletteId, mode), [paletteId, mode]);

  const strandColors = useMemo(
    () => STRAND_INDICES.map((s) => sampleStopColor(tokens.stops, s / (STRANDS - 1))),
    [tokens.stops]
  );

  const pathRefs = useRef<(SVGPathElement | null)[]>([]);
  const crestRefs = useRef<(SVGCircleElement | null)[]>([]);
  const reducedRef = useRef<boolean>(reducedMotion);
  reducedRef.current = reducedMotion;

  const tweaksRef = useRef<RibbonTweaks>(tweaks);
  tweaksRef.current = tweaks;

  // Responsive harmonic MotionValues & springs (zero React re-renders per frame)
  const bassMV = useMotionValue(0.28);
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
  const micSilenceMV = useMotionValue(0);

  const bassS = useSpring(bassMV, RIBBON_SPRING);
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
  const micSilenceS = useSpring(micSilenceMV, RIBBON_SPRING);

  useEffect(() => {
    let phase = 0;
    let lastDriftTime = engine.getMotionFrame().driftTime;

    // Pre-allocated buffers — zero GC allocations per frame
    const centerY = new Float32Array(RIBBON_SAMPLES);
    const sampleX = new Float32Array(RIBBON_SAMPLES);
    const pathParts = new Array<string>(RIBBON_SAMPLES);
    for (let i = 0; i < RIBBON_SAMPLES; i++) {
      sampleX[i] = (i / (RIBBON_SAMPLES - 1)) * RIBBON_W;
    }

    const renderPaths = (frame: Readonly<MotionFrame>) => {
      const isReduced = reducedRef.current;
      const t = tweaksRef.current;

      const reactMul = clamp(t.reactivity, 0.2, 2.5);
      const bassMul = clamp(t.bassPunch, 0, 2.5);
      const ampMul = clamp(t.amplitude, 0.3, 1.8);
      const twistMul = clamp(t.twist, 0.2, 2.2);
      const flowMul = clamp(t.flowSpeed, 0.2, 2.5);

      // Feed authoritative MotionLayer envelopes into target MotionValues
      bassMV.set(frame.bassPunch);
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
      micSilenceMV.set(frame.micSilenceMix);

      // Read spring-damped values directly and clamp to [0, 1] to prevent overshoot
      const sBass = clamp01(bassS.get());
      const sSub = clamp01(subS.get());
      const sKick = clamp01(kickS.get());
      const sMid = clamp01(midS.get());
      const sAir = clamp01(airS.get());
      const sBeat = clamp01(beatS.get());
      const sEnergy = clamp01(energyS.get());
      const sBreak = clamp01(breakS.get());
      const sBuild = clamp01(buildS.get());
      const sDrop = clamp01(dropS.get());
      const sTension = clamp01(tensionS.get());
      const sLum = clamp01(lumS.get());
      const sCalm = clamp01(calmS.get());
      const sMicSilence = clamp01(micSilenceS.get());
      const silenceActive = Math.max(0, 1 - sMicSilence);

      // Advance phase from driftTime (zero sweep when reducedMotion or mic silence)
      const driftNow = Number.isFinite(frame.driftTime) ? frame.driftTime : lastDriftTime;
      const driftDelta = Math.min(0.15, Math.max(0, driftNow - lastDriftTime));
      lastDriftTime = driftNow;

      if (!isReduced) {
        phase +=
          driftDelta *
          (1.4 +
            sEnergy * 1.6 * reactMul +
            sBass * 0.9 * bassMul +
            sBuild * sTension * 0.8 +
            sDrop * 0.65 -
            sBreak * 0.35) *
          flowMul *
          silenceActive;
      }

      // Dramatic 3x overall reactivity + 5x bass response, smoothly collapsing to
      // a single horizontal origin line during mic silence (micSilenceMix -> 1).
      const calmFactor = 1 - sCalm * 0.42;
      const breakFactor = 1 - sBreak * 0.28;
      const dropOpen = 1 + sDrop * 0.34 + sLum * 0.14;
      const structureAmp = calmFactor * breakFactor * dropOpen;
      const ampScale = (isReduced ? 0.22 : structureAmp) * silenceActive;

      const baseAmp =
        (34 + (sBass * 92 + sSub * 42 + sKick * 48) * bassMul + sBeat * 24 * reactMul) *
        ampMul *
        ampScale;
      const midHarmonic =
        (8 + sMid * 42 + sBuild * sTension * 24) * reactMul * ampMul * ampScale;
      const airRipple = (3 + sAir * 18 + sDrop * 10) * reactMul * ampScale;

      const twistStrength =
        Math.max(
          0.04,
          (0.28 +
            sMid * 0.28 * reactMul +
            sBass * 0.16 * bassMul -
            sBreak * 0.14 +
            sBuild * (0.2 + sTension * 0.32) +
            sDrop * 0.16) *
            twistMul
        ) * silenceActive;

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
          const sampleT = i / (RIBBON_SAMPLES - 1);
          const x = sampleX[i];

          // Pinned smooth window at left/right edges
          const env = Math.pow(Math.sin(sampleT * Math.PI), 0.78);
          const theta = sampleT * Math.PI * 2;

          const wave1 = Math.sin(theta * strandFreq + phase + strandPhase) * baseAmp;
          const wave2 =
            Math.sin(theta * 3.5 - phase * 1.35 + strandPhase * 1.55) *
            midHarmonic *
            (1 - absU * 0.25);
          const wave3 =
            Math.sin(theta * 7.0 + phase * 2.1 + u * 2.4) *
            airRipple *
            (0.4 + 0.6 * sampleT);

          const rawOffset = (wave1 + wave2 + wave3) * env * strandGain;
          // Smooth tanh soft-knee keeps sine crests rounded without flat horizontal clipping
          const smoothOffset = Math.tanh(rawOffset / 156) * 156;
          const y = RIBBON_MID_Y + smoothOffset;

          if (isCenter) {
            centerY[i] = y;
          }

          pathParts[i] =
            i === 0 ? `M${x.toFixed(1)},${y.toFixed(1)}` : `L${x.toFixed(1)},${y.toFixed(1)}`;
        }

        pathEl.setAttribute('d', pathParts.join(''));

        const activeOp = isReduced
          ? clamp01(0.24 + (1 - absU) * 0.42 + sEnergy * 0.14 + sLum * 0.14)
          : clamp01(0.28 + (1 - absU) * 0.62 - sBreak * 0.08 + sLum * 0.12);
        const silenceOp = isCenter ? 0.68 : 0.08 * (1 - absU);
        const op = activeOp * silenceActive + silenceOp * sMicSilence;
        pathEl.setAttribute('stroke-opacity', op.toFixed(3));
      }

      // Pin optional 5 accent crest nodes to local extrema along center strand
      const winStart = Math.floor(RIBBON_SAMPLES * 0.1);
      const winEnd = Math.floor(RIBBON_SAMPLES * 0.9);
      const winSpan = (winEnd - winStart) / CREST_NODE_COUNT;

      const activeNodeOpacity = isReduced
        ? clamp01(0.45 + sEnergy * 0.26 + sLum * 0.24)
        : clamp01(0.76 + sLum * 0.22 + sDrop * 0.08);
      const nodeOpacity = t.crestNodes
        ? (activeNodeOpacity * silenceActive + 0.34 * sMicSilence).toFixed(3)
        : '0';
      const nodeRadius = (2.6 + (0.2 + sBass * 2.1 * bassMul) * silenceActive).toFixed(2);

      for (let k = 0; k < CREST_NODE_COUNT; k++) {
        const node = crestRefs.current[k];
        if (!node) continue;

        if (!t.crestNodes) {
          node.setAttribute('opacity', '0');
          continue;
        }

        const i0 = Math.floor(winStart + k * winSpan);
        const i1 = Math.min(RIBBON_SAMPLES - 1, Math.floor(winStart + (k + 1) * winSpan));

        let bestIdx = Math.floor((i0 + i1) * 0.5);
        let bestDev = -1;
        for (let i = i0; i <= i1; i++) {
          const dev = Math.abs(centerY[i] - RIBBON_MID_Y);
          if (dev > bestDev) {
            bestDev = dev;
            bestIdx = i;
          }
        }
        // Keep crest nodes evenly spaced when settled on the single origin line
        if (bestDev < 0.15) {
          bestIdx = Math.floor((i0 + i1) * 0.5);
        }

        node.setAttribute('cx', sampleX[bestIdx].toFixed(1));
        node.setAttribute('cy', centerY[bestIdx].toFixed(1));
        node.setAttribute('r', nodeRadius);
        node.setAttribute('opacity', nodeOpacity);
      }
    };

    renderPaths(engine.getMotionFrame());
    return engine.subscribeMotion(renderPaths);
  }, [
    engine,
    bassMV,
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
    micSilenceMV,
    bassS,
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
    micSilenceS,
  ]);

  return (
    <div
      className="s06-root"
      data-reduced-motion={reducedMotion ? 'true' : 'false'}
    >
      <div className="s06-stage-wrap">
        <div className="s06-ribbon" role="img" aria-label="Phase-twisted sine ribbon spectrum">
          <svg
            className="s06-ribbon-svg"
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

            {/* 15 phase-twisted multi-strand sine curves */}
            <g fill="none" strokeLinecap="round" strokeLinejoin="round">
              {STRAND_INDICES.map((s) => {
                const distFromCenter = Math.abs(s - 7);
                const isCenterGradient = distFromCenter <= 1;
                const strokeWidth =
                  s === 7 ? 2.1 : distFromCenter === 1 ? 1.6 : distFromCenter <= 3 ? 1.25 : 0.95;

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

            {/* Optional 5 accent crest nodes along the center strand */}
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
                opacity={tweaks.crestNodes ? '0.96' : '0'}
              />
            ))}
          </svg>
        </div>
      </div>
    </div>
  );
}

export default Study06Ribbon;
