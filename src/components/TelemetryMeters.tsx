import { useEffect, useRef } from 'react';
import type { AudioEngine } from '../audio/AudioEngine';

interface TelemetryMetersProps {
  engine: AudioEngine;
}

const BANDS = [
  { key: 'sub', label: 'SUB' },
  { key: 'kick', label: 'KCK' },
  { key: 'mid', label: 'MID' },
  { key: 'air', label: 'AIR' },
] as const;

export function TelemetryMeters({ engine }: TelemetryMetersProps) {
  const barRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const valRefs = useRef<(HTMLSpanElement | null)[]>([]);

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
    });
  }, [engine]);

  return (
    <div className="telemetry-panel" aria-label="Live audio band telemetry">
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
