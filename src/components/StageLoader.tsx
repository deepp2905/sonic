import { useLayoutEffect, useRef } from 'react';
import { buildBarGradients } from '../theme/palettes';

const GRADIENTS = buildBarGradients();
/** One pass through every gradient, as long as the bar itself takes */
const CYCLE_MS = 2500;
/** Long enough that each fade overlaps the next and the colour never stops changing */
const FADE_MS = 600;

interface StageLoaderProps {
  finishing: boolean;
  leaving: boolean;
}

export function StageLoader({ finishing, leaving }: StageLoaderProps) {
  const colorsRef = useRef<HTMLDivElement | null>(null);

  // Each gradient fades in over the one before it. Slow loads play the fades back and forth.
  useLayoutEffect(() => {
    const layers = Array.from(colorsRef.current?.children ?? []).slice(1);
    const step = (CYCLE_MS - FADE_MS) / layers.length;
    const fades = layers.map((layer, i) => {
      const start = ((i + 1) * step) / CYCLE_MS;
      return layer.animate(
        [
          { opacity: 0, offset: 0 },
          { opacity: 0, offset: start, easing: 'ease-in-out' },
          { opacity: 1, offset: Math.min(1, start + FADE_MS / CYCLE_MS) },
          { opacity: 1, offset: 1 },
        ],
        { duration: CYCLE_MS, iterations: Infinity, direction: 'alternate' }
      );
    });
    return () => fades.forEach((fade) => fade.cancel());
  }, []);

  return (
    <div
      className={`stage-loader${finishing ? ' is-finishing' : ''}${leaving ? ' is-leaving' : ''}`}
      role="status"
      aria-busy="true"
      aria-label="Loading"
    >
      <div className="stage-loader-track">
        <div className="stage-loader-fill">
          <div ref={colorsRef} className="stage-loader-colors">
            {GRADIENTS.map((backgroundImage) => (
              <div key={backgroundImage} style={{ backgroundImage }} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
