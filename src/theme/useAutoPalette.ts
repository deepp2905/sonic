import { useEffect } from 'react';
import { getPalettesByFamily, type PaletteId } from './palettes';
import { PALETTE_FADE_MS } from './usePaletteColors';

/** How long each palette rests, fully settled, before it starts flowing into the next */
const HOLD_MS = 2000;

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
  enabled: boolean,
  currentRef: React.RefObject<PaletteId>,
  onChange: (id: PaletteId) => void
): void {
  useEffect(() => {
    if (!enabled) return;
    let queue: PaletteId[] = [];
    const next = () => {
      if (document.hidden) return;
      if (queue.length === 0) queue = shuffledPalettes(currentRef.current);
      onChange(queue.shift()!);
    };

    next();
    const id = window.setInterval(next, PALETTE_FADE_MS + HOLD_MS);
    return () => window.clearInterval(id);
  }, [enabled, currentRef, onChange]);
}
