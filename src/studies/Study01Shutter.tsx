import { useEffect, useMemo, useRef } from 'react';
import type { AudioEngine, MotionFrame } from '../audio/AudioEngine';
import { getVisualStops, type ColorMode, type PaletteId } from '../theme/palettes';
import { DEFAULT_STUDY_TWEAKS, type ShutterTweaks } from './studyTweaks';
import './Study01Shutter.css';

export interface Study01ShutterProps {
  engine: AudioEngine;
  paletteId: PaletteId;
  mode: ColorMode;
  reducedMotion: boolean;
  tweaks?: ShutterTweaks;
}

const SHUTTER_SLATS = 20;
/** Slats that move together in the techno feel */
const BLOCK_SLATS = 5;

interface SlatGeometry {
  index: number;
  t: number;
  chord: number;
  specBin: number;
}

const SLAT_GEOMETRY: readonly SlatGeometry[] = (() => {
  const out: SlatGeometry[] = [];
  for (let i = 0; i < SHUTTER_SLATS; i++) {
    const t = (i + 0.5) / SHUTTER_SLATS;
    const ny = (t - 0.5) * 2;
    const chord = Math.sqrt(Math.max(0, 1 - ny * ny * 0.96));
    out.push({
      index: i,
      t,
      chord,
      specBin: Math.min(63, Math.floor(t * 48)),
    });
  }
  return out;
})();

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.trim().replace(/^#/, '');
  let r = 255;
  let g = 255;
  let b = 255;

  if (clean.length === 3) {
    r = parseInt(clean[0] + clean[0], 16);
    g = parseInt(clean[1] + clean[1], 16);
    b = parseInt(clean[2] + clean[2], 16);
  } else if (clean.length >= 6) {
    r = parseInt(clean.slice(0, 2), 16);
    g = parseInt(clean.slice(2, 4), 16);
    b = parseInt(clean.slice(4, 6), 16);
  }

  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) {
    return `rgba(255, 255, 255, ${alpha})`;
  }
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function safeNum(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

export function Study01Shutter({
  engine,
  paletteId,
  mode,
  reducedMotion,
  tweaks = DEFAULT_STUDY_TWEAKS.shutter,
}: Study01ShutterProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const haloRef = useRef<HTMLDivElement | null>(null);
  const stackRef = useRef<HTMLDivElement | null>(null);
  const slatRefs = useRef<(HTMLDivElement | null)[]>([]);
  const tweaksRef = useRef<ShutterTweaks>(tweaks);
  tweaksRef.current = tweaks;

  // Persistent per-slat smoothing buffers across palette / mode / reducedMotion toggles
  const prevDxRef = useRef<Float32Array | null>(null);
  const prevScaleXRef = useRef<Float32Array | null>(null);
  const vpScaleRef = useRef(1);

  if (prevDxRef.current === null) {
    prevDxRef.current = new Float32Array(SHUTTER_SLATS);
  }
  if (prevScaleXRef.current === null) {
    const initScale = new Float32Array(SHUTTER_SLATS);
    initScale.fill(1);
    prevScaleXRef.current = initScale;
  }

  const isLight = mode === 'light';

  const visuals = useMemo(() => {
    const [s0, s1, s2, s3, s4] = getVisualStops(paletteId, mode);
    const bevelLight = isLight ? 'rgba(255, 255, 255, 0.32)' : 'rgba(255, 255, 255, 0.14)';
    const bevelDark = isLight ? 'rgba(0, 0, 0, 0.12)' : 'rgba(0, 0, 0, 0.24)';
    const fresnel = `linear-gradient(180deg, ${bevelLight} 0%, rgba(255, 255, 255, 0.03) 24%, rgba(0, 0, 0, 0) 48%, ${bevelDark} 100%)`;

    // Single outer ambient glow
    const haloBg = `radial-gradient(circle at 50% 50%, ${hexToRgba(s1, 0.52)} 0%, ${hexToRgba(s2, 0.22)} 46%, rgba(0, 0, 0, 0) 72%)`;

    // One continuous gradient spanning the whole circular orb across all slats
    const continuousOrbBg = `${fresnel}, linear-gradient(155deg, ${s0} 6%, ${s1} 28%, ${s2} 50%, ${s3} 72%, ${s4} 94%)`;

    return {
      haloBg,
      continuousOrbBg,
      bevelShadow: isLight
        ? `inset 0 1px 0 ${bevelLight}, inset 0 -1px 0 ${bevelDark}, 0 1px 2px rgba(0, 0, 0, 0.06)`
        : `inset 0 1px 0 ${bevelLight}, inset 0 -1px 0 ${bevelDark}`,
      haloBaseOpacity: DEFAULT_STUDY_TWEAKS.shutter.glow * (isLight ? 0.55 : 0.9) * 0.5,
    };
  }, [paletteId, mode, isLight]);

  useEffect(() => {
    const rootEl = rootRef.current;
    if (!rootEl) return;

    const updateScale = (w: number, h: number) => {
      vpScaleRef.current = clamp(Math.min(w / 1440, h / 900), 0.45, 1.25);
    };

    const initialRect = rootEl.getBoundingClientRect();
    updateScale(initialRect.width, initialRect.height);

    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      updateScale(entry.contentRect.width, entry.contentRect.height);
    });
    ro.observe(rootEl);

    const prevDx = prevDxRef.current!;
    const prevScaleX = prevScaleXRef.current!;

    // Reset transforms & buffers immediately when reducedMotion is active
    if (reducedMotion) {
      prevDx.fill(0);
      prevScaleX.fill(1);
      if (haloRef.current) haloRef.current.style.transform = 'none';
      if (stackRef.current) stackRef.current.style.transform = 'none';
      for (let i = 0; i < SHUTTER_SLATS; i++) {
        const slatEl = slatRefs.current[i];
        if (slatEl) slatEl.style.transform = 'none';
      }
    }

    const applyFrame = (frame: Readonly<MotionFrame>) => {
      const t = tweaksRef.current;
      const reactMul = clamp(safeNum(t.reactivity, 1), 0.2, 2.5);
      const bassMul = clamp(safeNum(t.bassPunch, 1), 0, 2.5);
      const travelMul = clamp(safeNum(t.slatTravel, 1), 0.2, 2.0);
      const breathMul = clamp(safeNum(t.orbBreath, 1), 0, 2.5);
      const speedMul = clamp(safeNum(t.waveSpeed, 1), 0.2, 2.5);
      const glowLevel = clamp(safeNum(t.glow, DEFAULT_STUDY_TWEAKS.shutter.glow), 0, 0.65);

      const dtSec = clamp(safeNum(frame.dtSec, 1 / 60), 0, 0.05);
      const driftTime = safeNum(frame.driftTime, 0);
      const idleBreath = clamp(safeNum(frame.idleBreath, 0), 0, 1);
      const bassPunch = clamp(safeNum(frame.bassPunch, 0), 0, 1);
      const micSilenceMix = clamp(safeNum(frame.micSilenceMix, 0), 0, 1);
      const subWeight = clamp(safeNum(frame.subWeight, 0), 0, 1);
      const kickPulse = clamp(safeNum(frame.kickPulse, 0), 0, 1);
      const snarePulse = clamp(safeNum(frame.snarePulse, 0), 0, 1);
      const hatPulse = clamp(safeNum(frame.hatPulse, 0), 0, 1);
      const beatPulse = clamp(safeNum(frame.beatPulse, 0), 0, 1);
      const energy = clamp(safeNum(frame.energy, 0), 0, 1);
      const sceneTension = clamp(safeNum(frame.sceneTension, 0), 0, 1);
      const luminanceBoost = clamp(safeNum(frame.luminanceBoost, 0), 0, 1);
      const breakdownMix = clamp(safeNum(frame.breakdownMix, 0), 0, 1);
      const buildMix = clamp(safeNum(frame.buildMix, 0), 0, 1);
      const dropMix = clamp(safeNum(frame.dropMix, 0), 0, 1);
      const calmIdle = clamp(safeNum(frame.calmIdle, 0), 0, 1);
      const houseMix = clamp(safeNum(frame.houseMix, 0), 0, 1);
      const technoMix = clamp(safeNum(frame.technoMix, 0), 0, 1);
      const raveMix = clamp(safeNum(frame.raveMix, 0), 0, 1);
      const beatSwing = clamp(safeNum(frame.beatSwing, 0), -1, 1);
      // House: one long roll. Techno: blocks trading sides on the beat. Rave: tight zigzag.
      const waveTurns = 3 - houseMix * 1.1 + raveMix * 1.5;
      const rippleAmount = 1 - houseMix * 0.55 + raveMix * 0.25;
      const blockMix = technoMix * 0.6 * clamp(safeNum(frame.beatLock, 0), 0, 1);
      const spectrum = frame.spectrum;
      const playing = frame.playing;

      // 1 = fully audio-reactive, 0 = pure still circle during mic silence
      const micActive = clamp(1 - micSilenceMix, 0, 1);

      const vpScale = safeNum(vpScaleRef.current, 1);
      const frameScale = Math.min(1, dtSec / (1 / 60));
      const maxDxDelta = 44.0 * frameScale;
      const maxScaleDelta = 0.12 * frameScale;
      const dxEase = 0.5 * frameScale;
      const scaleEase = 0.5 * frameScale;

      const idleWeight = playing ? calmIdle : 1;
      const activityScale = 1 - 0.65 * idleWeight;
      const buildOsc = buildMix * sceneTension;
      const structureSpread = clamp(
        1 - breakdownMix * 0.52 - buildMix * 0.14 + dropMix * 0.36,
        0.42,
        1.38
      );

      // Layer 1: Outer ambient glow driven by glow tweak + subtle bass pulse
      const haloEl = haloRef.current;
      if (haloEl) {
        const haloCalm = 1 - breakdownMix * 0.28;
        const glowBase = glowLevel * (isLight ? 0.55 : 0.9);
        const haloOpacity = clamp(
          glowBase * (0.5 + 0.5 * micActive) +
            (bassPunch * 0.12 * bassMul + energy * 0.06 * reactMul + luminanceBoost * 0.06) *
              haloCalm *
              micActive,
          0,
          0.75
        );
        haloEl.style.opacity = haloOpacity.toFixed(3);
        if (!reducedMotion) {
          const haloScale = clamp(
            1 +
              (0.025 * idleBreath +
                bassPunch * 0.16 * bassMul +
                subWeight * 0.08 * bassMul +
                energy * 0.06 * reactMul +
                dropMix * 0.05) *
                (1 - breakdownMix * 0.4) *
                micActive,
            0.9,
            1.8
          );
          haloEl.style.transform = `translateZ(0) scale(${haloScale.toFixed(4)})`;
        }
      }

      // Layer 2: Whole slatted orb bass-driven breathing (blends to 1.0 in mic silence)
      const stackEl = stackRef.current;
      if (stackEl && !reducedMotion) {
        const orbScaleRaw =
          0.94 +
          0.036 * idleBreath +
          (bassPunch * 0.14 + subWeight * 0.085 + kickPulse * 0.055 + dropMix * 0.05) *
            breathMul *
            bassMul;
        const orbScaleActive = clamp(orbScaleRaw, 0.88, 1.28);
        const orbScale = 1 + (orbScaleActive - 1) * micActive;
        stackEl.style.transform = `translateZ(0) scale(${orbScale.toFixed(4)})`;
      }

      // Layer 3: 20 Horizontal Fluted-Glass Circular-Chord Louver Slices
      const slats = slatRefs.current;
      const baseWaveSpeed =
        (1.15 + buildOsc * 0.55 - breakdownMix * 0.35) *
        speedMul;
      const cosAmp = 0.38 - breakdownMix * 0.12;
      const rawAmpBase =
        (32 +
          (bassPunch * 92 + kickPulse * 56 + subWeight * 44) * bassMul +
          (beatPulse * 20 + energy * 34 + buildOsc * 20) * reactMul) *
        travelMul *
        activityScale *
        structureSpread *
        vpScale;
      const specAmpScale = 36 * reactMul * travelMul * activityScale * structureSpread * vpScale;
      const scaleSpreadFactor = activityScale * (0.55 + 0.45 * structureSpread);
      const maxTargetDx = 170 * vpScale;

      for (let i = 0; i < SHUTTER_SLATS; i++) {
        const slatEl = slats[i];
        if (!slatEl) continue;

        const geo = SLAT_GEOMETRY[i];
        const spec = clamp(safeNum(spectrum ? spectrum[geo.specBin] : 0, 0), 0, 1);

        if (reducedMotion) {
          const activeOpacity = clamp(
            0.84 -
              breakdownMix * 0.04 +
              idleBreath * 0.03 +
              (energy * 0.08 + kickPulse * 0.04 + bassPunch * 0.05 * bassMul + spec * 0.05) *
                reactMul,
            0.78,
            1
          );
          const gentleOpacity = 0.94 + (activeOpacity - 0.94) * micActive;
          slatEl.style.opacity = gentleOpacity.toFixed(3);
        } else {
          const dropSCurve = Math.sin((geo.t - 0.5) * Math.PI * 2.0);
          const flowWave =
            Math.sin(
              geo.t * Math.PI * waveTurns +
                driftTime * baseWaveSpeed +
                snarePulse * 0.9 * reactMul +
                buildOsc * 0.65
            ) *
              0.62 +
            Math.cos(geo.t * Math.PI * 5.0 - driftTime * 0.68 * speedMul - subWeight * 1.15) *
              cosAmp *
              rippleAmount +
            dropSCurve * dropMix * 0.55;
          const blockSide = Math.floor(i / BLOCK_SLATS) % 2 === 0 ? 1 : -1;
          const wave = flowWave + (blockSide * beatSwing * 0.85 - flowWave) * blockMix;

          const hatJitter = (i % 2 === 0 ? 1 : -1) * hatPulse * (9 + raveMix * 2) * reactMul * vpScale;
          const targetDx =
            clamp(
              wave * 0.62 * (rawAmpBase + spec * specAmpScale) + hatJitter,
              -maxTargetDx,
              maxTargetDx
            ) *
            micActive;
          const currDx = Number.isFinite(prevDx[i]) ? prevDx[i] : 0;
          const dx = currDx + clamp((targetDx - currDx) * dxEase, -maxDxDelta, maxDxDelta);
          prevDx[i] = dx;

          const rawScaleX = clamp(
            1 +
              (0.24 * Math.abs(wave) +
                bassPunch * 0.1 * bassMul +
                kickPulse * 0.06 * bassMul +
                dropMix * 0.06) *
                scaleSpreadFactor *
                travelMul,
            1,
            1.36
          );
          const targetScaleX = 1 + (rawScaleX - 1) * micActive;
          const currScaleX = Number.isFinite(prevScaleX[i]) ? prevScaleX[i] : 1;
          const scaleX =
            currScaleX +
            clamp((targetScaleX - currScaleX) * scaleEase, -maxScaleDelta, maxScaleDelta);
          prevScaleX[i] = scaleX;

          const activeOpacity = clamp(
            0.9 -
              breakdownMix * 0.04 +
              spec * 0.06 +
              energy * 0.04 +
              beatPulse * 0.02 +
              bassPunch * 0.04 +
              dropMix * 0.02,
            0.82,
            1
          );
          const opacity = 0.94 + (activeOpacity - 0.94) * micActive;

          const dxStr = Math.abs(dx) < 0.005 ? '0' : dx.toFixed(2);
          slatEl.style.transform = `translate3d(${dxStr}px, 0, 0) scaleX(${scaleX.toFixed(4)})`;
          slatEl.style.opacity = opacity.toFixed(3);
        }
      }
    };

    // Initial paint from the authoritative MotionFrame
    applyFrame(engine.getMotionFrame());
    const unsubscribe = engine.subscribeMotion(applyFrame);

    return () => {
      unsubscribe();
      ro.disconnect();
    };
  }, [engine, isLight, reducedMotion]);

  return (
    <div
      ref={rootRef}
      className="study01-root"
      data-reduced-motion={reducedMotion ? 'true' : 'false'}
      aria-hidden="true"
    >
      <div className="study01-anchor">
        {/* Layer 1: Barely-visible outer ambient glow */}
        <div className="study01-layer study01-halo-wrap">
          <div
            ref={haloRef}
            className="study01-halo"
            style={{
              backgroundImage: visuals.haloBg,
              opacity: visuals.haloBaseOpacity,
            }}
          />
        </div>

        {/* Layer 2: 20 Horizontal Fluted-Glass Circular-Chord Louver Slices (one continuous orb gradient) */}
        <div className="study01-layer study01-stack-wrap">
          <div ref={stackRef} className="study01-stack">
            {SLAT_GEOMETRY.map((geo) => {
              const posYPct = `${((geo.index / (SHUTTER_SLATS - 1)) * 100).toFixed(4)}%`;
              return (
                <div
                  key={geo.index}
                  ref={(el) => {
                    slatRefs.current[geo.index] = el;
                  }}
                  className="study01-slat"
                  style={{
                    width: `calc(var(--shutter-r) * 2.02 * ${geo.chord.toFixed(5)})`,
                    backgroundImage: visuals.continuousOrbBg,
                    backgroundSize: '100% 100%, var(--shutter-aperture-w) var(--shutter-aperture-h)',
                    backgroundPosition: `center center, center ${posYPct}`,
                    boxShadow: visuals.bevelShadow,
                  }}
                />
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

export default Study01Shutter;
