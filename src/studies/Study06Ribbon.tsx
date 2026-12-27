import { useEffect, useId, useMemo, useRef } from 'react';
import { useMotionValue, useSpring } from 'motion/react';
import type { AudioEngine, MotionFrame } from '../audio/AudioEngine';
import { getVisualStops, type ColorMode, type PaletteId } from '../theme/palettes';
import { EasedHit } from '../motion/SpringPrimitives';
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

const RIBBON_SPRING = { stiffness: 320, damping: 32, mass: 0.9 } as const;

const STRAND_INDICES = Array.from({ length: STRANDS }, (_, i) => i);

/**
 * Dynamic blur works like pulling focus between two sets of strings. The mids (voices, synths,
 * snares) decide which set glows: bass already drives the height and highs drive the ripple.
 * Each glow is a soft copy under its own sharp string, sharing that string's exact path.
 */
const GLOW_ON_MIDS: ReadonlySet<number> = new Set([1, 4, 10, 13]);
const GLOW_STRANDS = [1, 2, 4, 5, 9, 10, 12, 13] as const;
/** Room around the drawing so a clipped glow is cut only along its string, never at the edges */
const CLIP_PAD = 120;
const FOCUS_RISE_MS = 70;
const FOCUS_FALL_MS = 240;
const USUAL_MIDS_MS = 2500;

const MIN_BLUR = 0.15;

function setBlur(el: SVGElement | null, blur: number): void {
  if (!el) return;
  const next = blur < MIN_BLUR ? 'none' : `blur(${blur.toFixed(1)}px)`;
  if (el.style.filter !== next) el.style.filter = next;
}

function baseStrokeWidth(strand: number): number {
  const d = Math.abs(strand - 7);
  return d === 0 ? 2.6 : d === 1 ? 2.1 : d <= 3 ? 1.7 : 1.35;
}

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

function sampleStopColor(stops: readonly string[], t: number): string {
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
  const stops = useMemo(() => getVisualStops(paletteId, mode), [paletteId, mode]);

  const strandColors = useMemo(
    () => STRAND_INDICES.map((s) => sampleStopColor(stops, s / (STRANDS - 1))),
    [stops]
  );

  const pathRefs = useRef<(SVGPathElement | null)[]>([]);
  const sharpLayerRef = useRef<SVGGElement | null>(null);
  const glowRefs = useRef<(SVGPathElement | null)[]>([]);
  const clipRefs = useRef<(SVGPathElement | null)[]>([]);
  const reducedRef = useRef<boolean>(reducedMotion);
  reducedRef.current = reducedMotion;

  const tweaksRef = useRef<RibbonTweaks>(tweaks);
  tweaksRef.current = tweaks;

  // Responsive harmonic MotionValues & springs (zero React re-renders per frame)
  const subMV = useMotionValue(0.25);
  const midMV = useMotionValue(0.22);
  const airMV = useMotionValue(0.14);
  const energyMV = useMotionValue(0.32);
  const breakMV = useMotionValue(0);
  const buildMV = useMotionValue(0);
  const dropMV = useMotionValue(0);
  const tensionMV = useMotionValue(0);
  const lumMV = useMotionValue(0);
  const calmMV = useMotionValue(0);
  const micSilenceMV = useMotionValue(0);

  const subS = useSpring(subMV, RIBBON_SPRING);
  const midS = useSpring(midMV, RIBBON_SPRING);
  const airS = useSpring(airMV, RIBBON_SPRING);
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
    let focus = 0.5;
    let usualMids = engine.getMotionFrame().midBody;
    const bassHit = new EasedHit();
    const kickHit = new EasedHit();
    const snareHit = new EasedHit();
    const hatHit = new EasedHit();
    let lastDriftTime = engine.getMotionFrame().driftTime;

    // Pre-allocated buffers — zero GC allocations per frame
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
      subMV.set(frame.subWeight);
      midMV.set(frame.midBody);
      airMV.set(frame.airShimmer);
      energyMV.set(frame.energy);
      breakMV.set(frame.breakdownMix);
      buildMV.set(frame.buildMix);
      dropMV.set(frame.dropMix);
      tensionMV.set(frame.sceneTension);
      lumMV.set(frame.luminanceBoost);
      calmMV.set(frame.calmIdle);
      micSilenceMV.set(frame.micSilenceMix);

      // Drum hits use a quick ease so the whole ribbon swells with them instead of jumping
      const sBass = bassHit.step(frame.bassPunch, frame.dtMs);
      const sSnare = snareHit.step(frame.snarePulse, frame.dtMs);
      const sHat = hatHit.step(frame.hatPulse, frame.dtMs);
      const sSub = clamp01(subS.get());
      const sKick = kickHit.step(frame.kickPulse, frame.dtMs);
      const sMid = clamp01(midS.get());
      const sAir = clamp01(airS.get());
      const sBeat = clamp01(frame.beatPulse);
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
        (44 + (sBass * 60 + sSub * 42 + sKick * 30) * bassMul + sBeat * 14 * reactMul) *
        ampMul *
        ampScale;
      const midHarmonic =
        (8 + sMid * 42 + sBuild * sTension * 24) * reactMul * ampMul * ampScale;
      // House: long slow rolls. Techno: a standing wave that turns over on each beat. Rave: ripples.
      const { houseMix, technoMix, raveMix } = frame;
      const standMix = isReduced ? 0 : technoMix * 0.6 * clamp01(frame.beatLock);
      const airRipple =
        (3 + sAir * 12 + sHat * 9 + sDrop * 10) * (1 + raveMix * 0.8) * reactMul * ampScale;

      const twistStrength =
        Math.max(
          0.04,
          (0.28 +
            sMid * 0.28 * reactMul +
            sSnare * 0.22 * reactMul -
            sBreak * 0.14 +
            sBuild * (0.2 + sTension * 0.32) +
            sDrop * 0.16) *
            twistMul
        ) * silenceActive;

      // Mids pull the focus across: quick to follow, slower to let go, so it never flickers.
      // Measured against the song's own usual level, so busy music doesn't pin it to one side.
      const mids = Math.max(frame.midBody, frame.snarePulse * 0.8);
      usualMids += (mids - usualMids) * (1 - Math.exp(-Math.max(0, frame.dtMs) / USUAL_MIDS_MS));
      const focusGoal = clamp01(0.5 + (mids - usualMids) * 2.4);
      const focusMs = focusGoal > focus ? FOCUS_RISE_MS : FOCUS_FALL_MS;
      focus += (focusGoal - focus) * (1 - Math.exp(-Math.max(0, frame.dtMs) / focusMs));
      // Reduced motion keeps the chosen look but holds the blur still
      const pull = isReduced ? 0.5 : focus;
      const blurAmount = clamp(t.blurAmount, 0, 24) * silenceActive;
      const softMids = blurAmount * pull;
      const softQuiet = blurAmount * (1 - pull) * 0.7;
      const softAll = t.blurMode === 'all' ? blurAmount * (0.55 + pull * 0.45) : 0;
      setBlur(sharpLayerRef.current, softAll);

      for (let s = 0; s < STRANDS; s++) {
        const pathEl = pathRefs.current[s];
        if (!pathEl) continue;

        const u = (s / (STRANDS - 1)) * 2 - 1; // -1..+1
        const absU = Math.abs(u);

        // Per-strand phase offset creates the braided 3D ribbon twist
        const strandPhase =
          u * (1.12 + twistStrength * 2.25) * (1 - technoMix * 0.6 + raveMix * 0.25);
        const strandGain = 1.0 - absU * 0.34;
        const strandFreq = 2.0 - houseMix * 0.55 + raveMix * 0.5 + u * 0.22;

        for (let i = 0; i < RIBBON_SAMPLES; i++) {
          const sampleT = i / (RIBBON_SAMPLES - 1);
          const x = sampleX[i];

          // Pinned smooth window at left/right edges
          const env = Math.pow(Math.sin(sampleT * Math.PI), 0.78);
          const theta = sampleT * Math.PI * 2;

          const travel = Math.sin(theta * strandFreq + phase + strandPhase);
          const stand = Math.sin(theta * 2.0 + strandPhase * 0.5) * frame.beatSwing * 0.6;
          const wave1 = (travel + (stand - travel) * standMix) * baseAmp;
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

          pathParts[i] =
            i === 0 ? `M${x.toFixed(1)},${y.toFixed(1)}` : `L${x.toFixed(1)},${y.toFixed(1)}`;
        }

        const d = pathParts.join('');
        pathEl.setAttribute('d', d);

        const activeOp = isReduced
          ? clamp01(0.24 + (1 - absU) * 0.42 + sEnergy * 0.14 + sLum * 0.14)
          : clamp01(0.62 + (1 - absU) * 0.38 - sBreak * 0.08 + sLum * 0.12);
        const silenceOp = s === 7 ? 0.68 : 0.08 * (1 - absU);
        const op = activeOp * silenceActive + silenceOp * sMicSilence;
        pathEl.setAttribute('stroke-opacity', op.toFixed(3));

        // A blurred hairline would fade away, so soft strings widen to keep their brightness
        pathEl.setAttribute('stroke-width', (baseStrokeWidth(s) + softAll * 0.9).toFixed(2));

        const glowEl = glowRefs.current[s];
        if (!glowEl) continue;
        const blur = GLOW_ON_MIDS.has(s) ? softMids : softQuiet;
        glowEl.setAttribute('d', d);
        glowEl.setAttribute('stroke-width', (baseStrokeWidth(s) + blur * 0.9).toFixed(2));
        glowEl.setAttribute('stroke-opacity', (blur < MIN_BLUR ? 0 : op).toFixed(3));
        setBlur(glowEl, blur);

        // Everything under the string's own curve, angled away at both ends so the glow tapers off
        clipRefs.current[s]?.setAttribute(
          'd',
          `${d}L${RIBBON_W + CLIP_PAD},${RIBBON_MID_Y + CLIP_PAD}V${RIBBON_H + CLIP_PAD}H${-CLIP_PAD}V${RIBBON_MID_Y + CLIP_PAD}Z`
        );
      }
    };

    renderPaths(engine.getMotionFrame());
    return engine.subscribeMotion(renderPaths);
  }, [
    engine,
    subMV,
    midMV,
    airMV,
    energyMV,
    breakMV,
    buildMV,
    dropMV,
    tensionMV,
    lumMV,
    calmMV,
    micSilenceMV,
    subS,
    midS,
    airS,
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
            preserveAspectRatio="none"
          >
            <defs>
              <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="0%">
                {stops.map((color, i) => (
                  <stop key={i} offset={`${(i / (stops.length - 1)) * 100}%`} stopColor={color} />
                ))}
              </linearGradient>
              {tweaks.blurMode === 'dynamic' &&
                tweaks.blurBelowOnly &&
                GLOW_STRANDS.map((s) => (
                  <clipPath key={s} id={`${gradId}-below-${s}`} clipPathUnits="userSpaceOnUse">
                    <path
                      ref={(node) => {
                        clipRefs.current[s] = node;
                      }}
                    />
                  </clipPath>
                ))}
            </defs>

            {/* 15 phase-twisted multi-strand sine curves */}
            <g fill="none" strokeLinecap="round" strokeLinejoin="round">
              {tweaks.blurMode === 'dynamic' &&
                GLOW_STRANDS.map((s) => (
                  <g key={s} clipPath={tweaks.blurBelowOnly ? `url(#${gradId}-below-${s})` : undefined}>
                    <path
                      ref={(node) => {
                        glowRefs.current[s] = node;
                      }}
                      stroke={strandColors[s]}
                      strokeOpacity={0}
                    />
                  </g>
                ))}

              <g ref={sharpLayerRef}>
                {STRAND_INDICES.map((s) => (
                  <path
                    key={s}
                    ref={(node) => {
                      pathRefs.current[s] = node;
                    }}
                    stroke={Math.abs(s - 7) <= 1 ? `url(#${gradId})` : strandColors[s]}
                    strokeWidth={baseStrokeWidth(s)}
                    strokeOpacity={0.3 + (1 - Math.abs(s - 7) / 7) * 0.66}
                  />
                ))}
              </g>
            </g>
          </svg>
        </div>
      </div>
    </div>
  );
}

export default Study06Ribbon;
