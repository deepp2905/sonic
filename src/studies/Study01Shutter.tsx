import { Fragment, useEffect, useMemo, useRef } from 'react';
import type { AudioEngine } from '../audio/AudioEngine';
import { getPaletteTokens, type ColorMode, type PaletteId } from '../theme/palettes';
import './Study01Shutter.css';

export interface Study01ShutterProps {
  engine: AudioEngine;
  paletteId: PaletteId;
  mode: ColorMode;
  reducedMotion: boolean;
}

const SHUTTER_SLATS = 20;
const VERNIER_TICKS = 11;

interface SlatGeometry {
  index: number;
  t: number;
  chord: number;
  specBin: number;
  troughChord: number | null;
}

const SLAT_GEOMETRY: readonly SlatGeometry[] = (() => {
  const chords: number[] = [];
  for (let i = 0; i < SHUTTER_SLATS; i++) {
    const t = (i + 0.5) / SHUTTER_SLATS;
    const ny = (t - 0.5) * 2;
    chords.push(Math.sqrt(Math.max(0, 1 - ny * ny * 0.96)));
  }

  return chords.map((chord, i) => {
    const t = (i + 0.5) / SHUTTER_SLATS;
    return {
      index: i,
      t,
      chord,
      specBin: Math.min(63, Math.floor(t * 48)),
      troughChord: i < SHUTTER_SLATS - 1 ? Math.max(chord, chords[i + 1]) : null,
    };
  });
})();

const TICK_INDICES = Array.from({ length: VERNIER_TICKS }, (_, i) => i);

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

export function Study01Shutter({
  engine,
  paletteId,
  mode,
  reducedMotion,
}: Study01ShutterProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const haloRef = useRef<HTMLDivElement | null>(null);
  const orbRef = useRef<HTMLDivElement | null>(null);
  const slatRefs = useRef<(HTMLDivElement | null)[]>([]);

  // Persistent phase state across palette / mode / reducedMotion toggles
  const phaseTimeRef = useRef(0);
  const orbAngleRef = useRef(0);
  const lastTsRef = useRef<number | null>(null);
  const vpScaleRef = useRef(1);

  const isLight = mode === 'light';
  const tokens = useMemo(() => getPaletteTokens(paletteId, mode), [paletteId, mode]);

  const visuals = useMemo(() => {
    const [s0, s1, s2, s3] = tokens.stops;
    const bevelLight = isLight ? 'rgba(255, 255, 255, 0.58)' : 'rgba(255, 255, 255, 0.22)';
    const bevelDark = isLight ? 'rgba(0, 0, 0, 0.28)' : 'rgba(0, 0, 0, 0.42)';
    const fresnel = `linear-gradient(180deg, ${bevelLight} 0%, rgba(255, 255, 255, 0.04) 24%, rgba(0, 0, 0, 0) 48%, ${bevelDark} 100%)`;

    const haloBg = [
      `radial-gradient(circle at 50% 24%, ${hexToRgba(s3, isLight ? 0.52 : 0.72)} 0%, rgba(0, 0, 0, 0) 50%)`,
      `radial-gradient(circle at 28% 34%, ${hexToRgba(s0, isLight ? 0.68 : 0.84)} 0%, rgba(0, 0, 0, 0) 56%)`,
      `radial-gradient(circle at 74% 30%, ${hexToRgba(s2, isLight ? 0.62 : 0.78)} 0%, rgba(0, 0, 0, 0) 54%)`,
      `radial-gradient(circle at 34% 72%, ${hexToRgba(s2, isLight ? 0.64 : 0.80)} 0%, rgba(0, 0, 0, 0) 58%)`,
      `radial-gradient(circle at 70% 68%, ${hexToRgba(s1, isLight ? 0.58 : 0.72)} 0%, rgba(0, 0, 0, 0) 55%)`,
      `radial-gradient(circle at 50% 50%, ${hexToRgba(s2, isLight ? 0.30 : 0.48)} 0%, rgba(0, 0, 0, 0) 70%)`,
    ].join(', ');

    const orbBg = isLight
      ? [
          `radial-gradient(circle at 28% 26%, ${hexToRgba(s0, 0.96)} 0%, ${hexToRgba(s1, 0.62)} 42%, rgba(0, 0, 0, 0) 74%)`,
          `radial-gradient(circle at 74% 28%, ${hexToRgba(s1, 0.92)} 0%, ${hexToRgba(s2, 0.52)} 40%, rgba(0, 0, 0, 0) 72%)`,
          `radial-gradient(circle at 70% 74%, ${hexToRgba(s0, 0.94)} 0%, ${hexToRgba(s1, 0.56)} 42%, rgba(0, 0, 0, 0) 74%)`,
          `radial-gradient(circle at 26% 72%, ${hexToRgba(s2, 0.88)} 0%, ${hexToRgba(s3, 0.48)} 38%, rgba(0, 0, 0, 0) 70%)`,
          `conic-gradient(from 32deg at 50% 50%, ${s0}, ${s1}, ${s2}, ${s0}, ${s1}, ${s0})`,
        ].join(', ')
      : [
          `radial-gradient(circle at 26% 24%, ${hexToRgba(s0, 0.94)} 0%, ${hexToRgba(s0, 0.4)} 34%, rgba(0, 0, 0, 0) 68%)`,
          `radial-gradient(circle at 76% 24%, ${hexToRgba(s1, 0.92)} 0%, ${hexToRgba(s1, 0.38)} 36%, rgba(0, 0, 0, 0) 70%)`,
          `radial-gradient(circle at 74% 76%, ${hexToRgba(s2, 0.94)} 0%, ${hexToRgba(s2, 0.42)} 36%, rgba(0, 0, 0, 0) 70%)`,
          `radial-gradient(circle at 26% 76%, ${hexToRgba(s3, 0.92)} 0%, ${hexToRgba(s3, 0.4)} 35%, rgba(0, 0, 0, 0) 68%)`,
          `conic-gradient(from 32deg at 50% 50%, ${s0}, ${s1}, ${s2}, ${s3}, ${s0})`,
        ].join(', ');

    const evenSlatBg = isLight
      ? `${fresnel}, linear-gradient(90deg, ${hexToRgba(s3, 0.35)} 0%, ${hexToRgba(s2, 0.86)} 18%, ${hexToRgba(s1, 0.94)} 48%, ${hexToRgba(s0, 0.96)} 72%, ${hexToRgba(s2, 0.78)} 88%, ${hexToRgba(s3, 0.32)} 100%)`
      : `${fresnel}, linear-gradient(90deg, ${hexToRgba(s0, 0.14)} 0%, ${hexToRgba(s0, 0.92)} 22%, ${hexToRgba(s1, 0.95)} 56%, ${hexToRgba(s2, 0.88)} 82%, ${hexToRgba(s3, 0.12)} 100%)`;
    const oddSlatBg = isLight
      ? `${fresnel}, linear-gradient(90deg, ${hexToRgba(s2, 0.36)} 0%, ${hexToRgba(s0, 0.92)} 22%, ${hexToRgba(s2, 0.84)} 52%, ${hexToRgba(s1, 0.96)} 78%, ${hexToRgba(s3, 0.36)} 100%)`
      : `${fresnel}, linear-gradient(90deg, ${hexToRgba(s1, 0.12)} 0%, ${hexToRgba(s2, 0.86)} 26%, ${hexToRgba(s3, 0.92)} 60%, ${hexToRgba(s0, 0.82)} 84%, ${hexToRgba(s1, 0.1)} 100%)`;

    return {
      haloBg,
      orbBg,
      evenSlatBg,
      oddSlatBg,
      bevelShadow: isLight
        ? `inset 0 1px 0 ${bevelLight}, inset 0 -1px 0 ${bevelDark}, 0 1px 2px rgba(0, 0, 0, 0.08)`
        : `inset 0 1px 0 ${bevelLight}, inset 0 -1px 0 ${bevelDark}`,
      tickColor: isLight ? 'rgba(15, 16, 20, 0.24)' : 'rgba(244, 244, 242, 0.22)',
      haloBaseOpacity: isLight ? 0.26 : 0.40,
      orbBaseOpacity: isLight ? 0.92 : 0.96,
    };
  }, [tokens, isLight]);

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

    const haloBaseOpacity = isLight ? 0.26 : 0.40;
    const orbBaseOpacity = isLight ? 0.92 : 0.96;

    // Reset transforms immediately when reducedMotion is active
    if (reducedMotion) {
      if (haloRef.current) haloRef.current.style.transform = 'none';
      if (orbRef.current) orbRef.current.style.transform = 'none';
      for (let i = 0; i < SHUTTER_SLATS; i++) {
        const slatEl = slatRefs.current[i];
        if (slatEl) slatEl.style.transform = 'none';
      }
    }

    const unsubscribe = engine.subscribe((frame) => {
      const nowTs = frame.timestamp;
      if (lastTsRef.current === null) {
        lastTsRef.current = nowTs;
      }
      const dt = Math.min(0.05, Math.max(0, (nowTs - lastTsRef.current) / 1000));
      lastTsRef.current = nowTs;

      const motionFactor = frame.playing ? 1 : 0.1;
      phaseTimeRef.current += dt * motionFactor;
      const time = phaseTimeRef.current;

      const { sub, kick, onset, energy, spectrum } = frame;
      const vpScale = vpScaleRef.current;

      // Layer 1: Ambient Spectral Halo
      const haloEl = haloRef.current;
      if (haloEl) {
        const haloOpacity = clamp(
          haloBaseOpacity + sub * 0.1 + energy * 0.08 + onset * 0.04,
          0.14,
          isLight ? 0.42 : 0.56
        );
        haloEl.style.opacity = haloOpacity.toFixed(3);
        if (!reducedMotion) {
          const haloScale = 1 + sub * 0.075 + energy * 0.045;
          haloEl.style.transform = `translateZ(0) scale(${haloScale.toFixed(4)})`;
        }
      }

      // Layer 2: Spectral Core Orb
      const orbEl = orbRef.current;
      if (orbEl) {
        const orbOpacity = clamp(
          orbBaseOpacity - 0.06 + energy * 0.08 + kick * 0.04,
          isLight ? 0.72 : 0.8,
          1
        );
        orbEl.style.opacity = orbOpacity.toFixed(3);
        if (!reducedMotion) {
          orbAngleRef.current = (orbAngleRef.current + dt * (11 + energy * 16 + kick * 10) * motionFactor) % 360;
          const orbScale = 1 + sub * 0.048 + kick * 0.036 + onset * 0.024;
          orbEl.style.transform = `rotate(${orbAngleRef.current.toFixed(2)}deg) scale(${orbScale.toFixed(4)})`;
        }
      }

      // Layer 3: 20 Horizontal Fluted-Glass Circular-Chord Louver Slices
      const slats = slatRefs.current;
      for (let i = 0; i < SHUTTER_SLATS; i++) {
        const slatEl = slats[i];
        if (!slatEl) continue;

        const geo = SLAT_GEOMETRY[i];
        const spec = spectrum[geo.specBin];

        if (reducedMotion) {
          const gentleOpacity = clamp(
            0.78 + energy * 0.12 + kick * 0.06 + spec * 0.08,
            0.74,
            1
          );
          slatEl.style.opacity = gentleOpacity.toFixed(3);
        } else {
          const wave =
            Math.sin(geo.t * Math.PI * 3.0 + time * 1.15 + kick * 2.6 + onset * 0.9) * 0.65 +
            Math.cos(geo.t * Math.PI * 5.0 - time * 0.72 - sub * 2.1) * 0.35;

          const dx =
            wave * 0.62 * (30 + kick * 46 + onset * 26 + energy * 16 + spec * 18) * vpScale;
          const scaleX = 1 + 0.16 * Math.abs(wave) + kick * 0.05;
          const opacity = clamp(0.84 + spec * 0.12 + energy * 0.06 + onset * 0.04, 0.76, 1);

          slatEl.style.transform = `translate3d(${dx.toFixed(2)}px, 0, 0) scaleX(${scaleX.toFixed(4)})`;
          slatEl.style.opacity = opacity.toFixed(3);
        }
      }
    });

    return () => {
      unsubscribe();
      ro.disconnect();
      lastTsRef.current = null;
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
        {/* Layer 1: Ambient Spectral Halo */}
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

        {/* Layer 2: Spectral Core Orb */}
        <div className="study01-layer study01-orb-wrap">
          <div
            ref={orbRef}
            className="study01-orb"
            style={{
              backgroundImage: visuals.orbBg,
              opacity: visuals.orbBaseOpacity,
            }}
          />
        </div>

        {/* Layer 3: 20 Horizontal Fluted-Glass Circular-Chord Louver Slices */}
        <div className="study01-layer study01-stack-wrap">
          <div className="study01-stack">
            {SLAT_GEOMETRY.map((geo) => {
              const isEven = geo.index % 2 === 0;
              return (
                <Fragment key={geo.index}>
                  <div
                    ref={(el) => {
                      slatRefs.current[geo.index] = el;
                    }}
                    className="study01-slat"
                    style={{
                      width: `calc(var(--shutter-r) * 2.02 * ${geo.chord.toFixed(5)})`,
                      backgroundImage: isEven ? visuals.evenSlatBg : visuals.oddSlatBg,
                      boxShadow: visuals.bevelShadow,
                    }}
                  />
                  {geo.troughChord !== null && (
                    <div
                      className="study01-trough"
                      style={{
                        width: `calc(var(--shutter-r) * 2.12 * ${geo.troughChord.toFixed(5)})`,
                      }}
                    />
                  )}
                </Fragment>
              );
            })}
          </div>
        </div>

        {/* Layer 4: Flanking Vernier Scale Ticks */}
        <div className="study01-vernier study01-vernier--left">
          {TICK_INDICES.map((i) => (
            <div
              key={i}
              className={`study01-tick ${i % 2 === 0 ? 'study01-tick--major' : 'study01-tick--minor'}`}
              style={{ backgroundColor: visuals.tickColor }}
            />
          ))}
        </div>

        <div className="study01-vernier study01-vernier--right">
          {TICK_INDICES.map((i) => (
            <div
              key={i}
              className={`study01-tick ${i % 2 === 0 ? 'study01-tick--major' : 'study01-tick--minor'}`}
              style={{ backgroundColor: visuals.tickColor }}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

export default Study01Shutter;
