import { useLayoutEffect, useRef } from 'react';
import { buildBarGradients } from '../theme/palettes';

const GRADIENTS = buildBarGradients();

/** The bar fills in this long. All times here are in seconds, all positions in percent. */
const FILL_S = 2.5;
const FINISH_MS = 300;
/** It jumps off the line, then keeps gaining speed, so the fastest part is the end: that is what feels quick */
const KICK_S = 0.15;
const KICK_TO = 12;
const CRUISE_SPEED = 15;
const RUN_S = FILL_S - KICK_S;
const ACCELERATION = (2 * (100 - KICK_TO - CRUISE_SPEED * RUN_S)) / RUN_S ** 2;
/** Past this point the study is late, so the bar eases into a crawl that never quite fills */
const LATE_S = 2.35;
const CRAWL_S = 12;

function onTimeProgress(t: number): number {
  if (t < KICK_S) {
    const left = 1 - t / KICK_S;
    return CRUISE_SPEED * t + (KICK_TO - CRUISE_SPEED * KICK_S) * (1 - left * left);
  }
  const s = t - KICK_S;
  return KICK_TO + CRUISE_SPEED * s + (ACCELERATION * s * s) / 2;
}

function progressAt(t: number): number {
  if (t <= LATE_S) return onTimeProgress(t);
  const late = t - LATE_S;
  return onTimeProgress(LATE_S) + 3 * (1 - Math.exp(-late / 0.06)) + 4 * (1 - Math.exp(-late / 4));
}

/** When the running bar has covered this share (0 to 1) of the way from the kick to full */
function timeAtShare(share: number): number {
  const distance = (100 - KICK_TO) * share;
  return KICK_S + (Math.sqrt(CRUISE_SPEED ** 2 + 2 * ACCELERATION * distance) - CRUISE_SPEED) / ACCELERATION;
}

const TOTAL_S = LATE_S + CRAWL_S;
const SAMPLE_TIMES = [
  ...Array.from({ length: 55 }, (_, i) => i * 0.05),
  ...Array.from({ length: 24 }, (_, i) => 2.75 + i * 0.5),
  TOTAL_S,
];

interface StageLoaderProps {
  finishing: boolean;
  leaving: boolean;
  reducedMotion: boolean;
}

export function StageLoader({ finishing, leaving, reducedMotion }: StageLoaderProps) {
  const fillRef = useRef<HTMLDivElement | null>(null);
  const colorsRef = useRef<HTMLDivElement | null>(null);
  const startedAtRef = useRef(0);

  // The colors move exactly against the fill, so they stay still while the bar uncovers them
  useLayoutEffect(() => {
    const fill = fillRef.current;
    const colors = colorsRef.current;
    if (reducedMotion || !fill || !colors) return;

    const now = performance.now();
    if (!startedAtRef.current) startedAtRef.current = now;
    const elapsed = (now - startedAtRef.current) / 1000;
    const points = finishing
      ? [
          { at: progressAt(elapsed), offset: 0 },
          { at: 100, offset: 1 },
        ]
      : SAMPLE_TIMES.map((t) => ({ at: progressAt(t), offset: t / TOTAL_S }));
    const timing: KeyframeAnimationOptions = {
      duration: finishing ? FINISH_MS : TOTAL_S * 1000,
      delay: finishing ? 0 : -elapsed * 1000,
      fill: 'both',
    };
    const moves = [
      fill.animate(points.map(({ at, offset }) => ({ offset, transform: `translateX(${at - 100}%)` })), timing),
      colors.animate(points.map(({ at, offset }) => ({ offset, transform: `translateX(${100 - at}%)` })), timing),
    ];
    return () => moves.forEach((move) => move.cancel());
  }, [finishing, reducedMotion]);

  // Each gradient fades in over the one before it. The fades follow the bar's speed, so they get
  // quicker toward the end, and each overlaps the next so the color never stops changing.
  useLayoutEffect(() => {
    const layers = Array.from(colorsRef.current?.children ?? []).slice(1);
    const steps = layers.length + 1;
    const fades = layers.map((layer, i) =>
      layer.animate(
        [
          { opacity: 0, offset: 0 },
          { opacity: 0, offset: timeAtShare(i / steps) / FILL_S, easing: 'ease-in-out' },
          { opacity: 1, offset: Math.min(1, timeAtShare((i + 2) / steps) / FILL_S) },
          { opacity: 1, offset: 1 },
        ],
        // Slow loads play the fades back and forth
        { duration: FILL_S * 1000, iterations: Infinity, direction: 'alternate' }
      )
    );
    return () => fades.forEach((fade) => fade.cancel());
  }, []);

  return (
    <div
      className={`stage-loader${leaving ? ' is-leaving' : ''}`}
      role="status"
      aria-busy="true"
      aria-label="Loading"
    >
      <div className="stage-loader-track">
        <div ref={fillRef} className="stage-loader-fill">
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
