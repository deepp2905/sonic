import { useEffect, useRef } from 'react';
import type { AudioEngine } from '../audio/AudioEngine';

interface TelemetryMetersProps {
  engine: AudioEngine;
  bpm: number;
  playing: boolean;
  reducedMotion: boolean;
}

const BANDS = [
  { key: 'sub', label: 'SUB' },
  { key: 'kick', label: 'KCK' },
  { key: 'mid', label: 'MID' },
  { key: 'air', label: 'AIR' },
] as const;

export function TelemetryMeters({
  engine,
  bpm,
  playing,
  reducedMotion,
}: TelemetryMetersProps) {
  const barRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const valRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const beatDotRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    return engine.subscribeMotion((frame) => {
      const values = [frame.subWeight, frame.kickPulse, frame.midBody, frame.airShimmer];
      for (let i = 0; i < 4; i++) {
        const v = Math.max(0, Math.min(1, values[i]));
        const bar = barRefs.current[i];
        if (bar) {
          bar.style.transform = `scaleX(${(0.03 + v * 0.97).toFixed(4)})`;
        }
        const val = valRefs.current[i];
        if (val) {
          const pct = Math.round(v * 99);
          val.textContent = pct < 10 ? `0${pct}` : `${pct}`;
        }
      }

      const dot = beatDotRef.current;
      if (dot) {
        if (!frame.playing) {
          dot.style.opacity = '0.24';
        } else if (reducedMotion) {
          dot.style.opacity = (0.45 + frame.energy * 0.45).toFixed(3);
        } else {
          const pulse = Math.max(frame.beatPulse * 0.85, Math.exp(-frame.beatPhase * 3.6) * 0.65);
          dot.style.opacity = (0.3 + pulse * 0.7).toFixed(3);
        }
      }
    });
  }, [engine, reducedMotion]);

  return (
    <div className="telemetry-panel" aria-label="Live audio band telemetry">
      <div className="telemetry-head">
        <span className="section-label">SIGNAL</span>
        <span className="telemetry-bpm tabular">
          <span
            ref={beatDotRef}
            className={`beat-dot${playing ? ' is-live' : ''}`}
            aria-hidden="true"
          />
          {bpm} BPM
        </span>
      </div>

      <div className="telemetry-grid">
        {BANDS.map((band, idx) => (
          <div key={band.key} className="telemetry-row">
            <span className="telemetry-label tabular">{band.label}</span>
            <span className="telemetry-track" aria-hidden="true">
              <span
                ref={(el) => {
                  barRefs.current[idx] = el;
                }}
                className={`telemetry-fill${band.key === 'kick' ? ' is-accent' : ''}`}
              />
            </span>
            <span
              ref={(el) => {
                valRefs.current[idx] = el;
              }}
              className="telemetry-val tabular"
            >
              00
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
