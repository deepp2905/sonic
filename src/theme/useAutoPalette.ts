import { useEffect } from 'react';
import type { AudioEngine } from '../audio/AudioEngine';
import { getPalettesByFamily, type PaletteId } from './palettes';

/** A palette stays at least this long, then changes on the next beat. */
const HOLD_MS = 15_000;
/** Longest extra wait for a beat, so quiet or beatless music still moves on. */
const MAX_WAIT_MS = 2_000;

/** Every palette once, in random order, never opening with the one already on screen. */
function shuffledPalettes(current: PaletteId): PaletteId[] {
  const ids = getPalettesByFamily('all').map((p) => p.id);
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  if (ids[0] === current) ids.push(ids.shift()!);
  return ids;
}

/** Shuffles through all palettes while enabled, starting with an immediate change. */
export function useAutoPalette(
  engine: AudioEngine,
  enabled: boolean,
  currentRef: React.RefObject<PaletteId>,
  onChange: (id: PaletteId) => void
): void {
  useEffect(() => {
    if (!enabled) return;
    let queue: PaletteId[] = [];
    let changedAt = 0;
    let lastPhase = 0;

    const next = () => {
      if (queue.length === 0) queue = shuffledPalettes(currentRef.current);
      changedAt = performance.now();
      onChange(queue.shift()!);
    };

    next();
    return engine.subscribeMotion((frame) => {
      const onBeat = frame.beatPhase < lastPhase - 0.5;
      lastPhase = frame.beatPhase;
      const held = performance.now() - changedAt;
      if (held >= HOLD_MS + MAX_WAIT_MS || (held >= HOLD_MS && onBeat)) next();
    });
  }, [engine, enabled, currentRef, onChange]);
}
