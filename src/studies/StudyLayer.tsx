import { useEffect, useState } from 'react';
import type { AudioEngine } from '../audio/AudioEngine';
import { StageLoader } from '../components/StageLoader';
import type { StageColors } from '../theme/usePaletteColors';
import type { MembraneVariant, StudyId } from './studies';
import type { AllStudyTweaks } from './studyTweaks';
import { Study01Shutter } from './Study01Shutter';
import { Study02Membrane } from './Study02Membrane';
import { corridorChunk, horizonChunk, ribbonChunk, sculptureChunk } from './studyChunks';
import { useStudyLoader } from './useStudyLoader';

/** A little longer than --dur-study, so nothing underneath leaves before it is covered */
const SETTLE_MS = 560;
/** A new study counts as drawing smoothly once it goes this long without a slow frame */
const STEADY_MS = 80;
const SLOW_FRAME_MS = 34;
/** Slow devices may never get there, so the dissolve starts by now regardless */
const MAX_WARMUP_MS = 400;

/** Studies that have been on screen. Their heavy first draws are done, so they need no warm-up. */
const warmed = new Set<StudyId>();

interface StudyLayerProps {
  layerKey: number;
  id: StudyId;
  /** Show at once instead of dissolving in */
  instant: boolean;
  /** A newer study is arriving on top of this one */
  covered: boolean;
  /** This study now fully covers whatever was below it */
  onSettled: (layerKey: number) => void;
  engine: AudioEngine;
  colors: StageColors;
  reducedMotion: boolean;
  membraneVariant: MembraneVariant;
  studyTweaks: AllStudyTweaks;
}

/** One study on the stage. It dissolves in over the study before it, or over its own loading bar. */
export function StudyLayer({
  layerKey,
  id,
  instant,
  covered,
  onSettled,
  engine,
  colors,
  reducedMotion,
  membraneVariant,
  studyTweaks,
}: StudyLayerProps) {
  const phase = useStudyLoader(id);
  const ready = phase === 'ready';
  const [hasLoader] = useState(!ready);
  const [shown, setShown] = useState(instant && ready);
  const [settled, setSettled] = useState(shown);
  const Corridor = corridorChunk.Component;
  const Horizon = horizonChunk.Component;
  const Ribbon = ribbonChunk.Component;
  const Sculpture = sculptureChunk.Component;

  useEffect(() => {
    if (!ready || shown) return;
    // The first few draws of a study are heavy. Let them pass unseen so the dissolve never hitches.
    const startedAt = performance.now();
    let last = startedAt;
    let steadySince = startedAt;
    const warmUp = () => {
      const now = performance.now();
      if (now - last > SLOW_FRAME_MS) steadySince = now;
      last = now;
      const steady = warmed.has(id) || now - steadySince >= STEADY_MS;
      if (steady || now - startedAt > MAX_WARMUP_MS) {
        warmed.add(id);
        setShown(true);
      } else {
        raf = requestAnimationFrame(warmUp);
      }
    };
    let raf = requestAnimationFrame(() => {
      raf = requestAnimationFrame(warmUp);
    });
    return () => cancelAnimationFrame(raf);
  }, [ready, shown, id]);

  useEffect(() => {
    if (!shown || settled) return;
    const timer = window.setTimeout(() => {
      setSettled(true);
      onSettled(layerKey);
    }, SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [shown, settled, onSettled, layerKey]);

  return (
    <div className="study-layer" aria-hidden={covered || undefined}>
      {hasLoader && !settled && <StageLoader finishing={phase !== 'loading'} />}
      {ready && (
        <div className={`study-scene${shown ? ' is-shown' : ''}${settled ? ' is-settled' : ''}`}>
          {id === 'shutter' && (
            <Study01Shutter
              engine={engine}
              colors={colors}
              reducedMotion={reducedMotion}
              tweaks={studyTweaks.shutter}
            />
          )}
          {id === 'membrane' && (
            <Study02Membrane
              engine={engine}
              colors={colors}
              reducedMotion={reducedMotion}
              variant={membraneVariant}
              tweaks={studyTweaks.membrane}
            />
          )}
          {id === 'horizon' && Horizon && (
            <Horizon
              engine={engine}
              colors={colors}
              reducedMotion={reducedMotion}
              tweaks={studyTweaks.horizon}
            />
          )}
          {id === 'sculpture' && Sculpture && (
            <Sculpture
              engine={engine}
              colors={colors}
              reducedMotion={reducedMotion}
              tweaks={studyTweaks.sculpture}
            />
          )}
          {id === 'corridor' && Corridor && (
            <Corridor
              engine={engine}
              colors={colors}
              reducedMotion={reducedMotion}
              corridorShape="cube"
              tweaks={studyTweaks.corridor}
            />
          )}
          {id === 'ribbon' && Ribbon && (
            <Ribbon
              engine={engine}
              colors={colors}
              reducedMotion={reducedMotion}
              tweaks={studyTweaks.ribbon}
            />
          )}
          {id === 'cylinder' && Corridor && (
            <Corridor
              engine={engine}
              colors={colors}
              reducedMotion={reducedMotion}
              corridorShape="cylinder"
              tweaks={studyTweaks.cylinder}
            />
          )}
        </div>
      )}
    </div>
  );
}
