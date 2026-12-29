import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AudioEngine } from '../audio/AudioEngine';
import { StageLoader } from '../components/StageLoader';
import type { StageColors } from '../theme/usePaletteColors';
import type { MembraneVariant, StudyId } from './studies';
import type { AllStudyTweaks } from './studyTweaks';
import { Study01Shutter } from './Study01Shutter';
import { Study02Membrane } from './Study02Membrane';
import { corridorChunk, horizonChunk, ribbonChunk, sculptureChunk } from './studyChunks';
import { useStudyLoader } from './useStudyLoader';

/** A little longer than --dur-study-out, so the stage is empty before the next study enters */
const EXIT_MS = 220;
/** A little longer than the full bar takes to fade (--dur-popover-out) */
const BAR_EXIT_MS = 160;
/** A little longer than --dur-study-in */
const ENTER_MS = 440;
/** A new study counts as drawing smoothly once it goes this long without a slow frame */
const STEADY_MS = 80;
const SLOW_FRAME_MS = 34;
/** Slow devices may never get there, so the study enters by now regardless */
const MAX_WARMUP_MS = 400;

/** A download stuck this long gives the controls back, so another study can be picked */
const STALLED_MS = 12000;

/** Studies that have been on screen. Their heavy first draws are done, so they need no warm-up. */
const warmed = new Set<StudyId>();

interface StudyLayerProps {
  layerKey: number;
  id: StudyId;
  /** Show at once instead of fading in */
  instant: boolean;
  /** Another study was picked, so this one is on its way out */
  leaving: boolean;
  /** Nothing else is on the stage any more */
  alone: boolean;
  /** This study has fully left the screen */
  onGone: (layerKey: number) => void;
  /** True while only the loading bar should be on screen */
  onLoadingChange: (loading: boolean) => void;
  engine: AudioEngine;
  colors: StageColors;
  reducedMotion: boolean;
  membraneVariant: MembraneVariant;
  studyTweaks: AllStudyTweaks;
}

/**
 * One study on the stage. Only one thing shows at a time: it gets ready unseen, while its loading
 * bar runs, and enters once that bar, or the study before it, has left.
 */
export function StudyLayer({
  layerKey,
  id,
  instant,
  leaving,
  alone,
  onGone,
  onLoadingChange,
  engine,
  colors,
  reducedMotion,
  membraneVariant,
  studyTweaks,
}: StudyLayerProps) {
  const phase = useStudyLoader(id);
  const ready = phase === 'ready';
  const loaded = phase !== 'loading';
  const [hasLoader] = useState(!ready);
  const [loaderGone, setLoaderGone] = useState(false);
  const [mounted, setMounted] = useState(instant);
  const [warm, setWarm] = useState(instant && ready);
  const [settled, setSettled] = useState(warm);
  const shown = warm && alone && !leaving && (!hasLoader || loaderGone);
  const [stalled, setStalled] = useState(false);
  const loading = hasLoader && !shown && !leaving && !stalled;
  const seenRef = useRef(false);
  const Corridor = corridorChunk.Component;
  const Horizon = horizonChunk.Component;
  const Ribbon = ribbonChunk.Component;
  const Sculpture = sculptureChunk.Component;

  useLayoutEffect(() => {
    if (!loading) return;
    onLoadingChange(true);
    const timer = window.setTimeout(() => setStalled(true), STALLED_MS);
    return () => {
      window.clearTimeout(timer);
      onLoadingChange(false);
    };
  }, [loading, onLoadingChange]);

  useEffect(() => {
    if (shown || hasLoader) seenRef.current = true;
  }, [shown, hasLoader]);

  useEffect(() => {
    if (!leaving) return;
    // Skipped past before it ever appeared: there is nothing to watch leave
    const timer = window.setTimeout(() => onGone(layerKey), seenRef.current ? EXIT_MS : 0);
    return () => window.clearTimeout(timer);
  }, [leaving, onGone, layerKey]);

  useEffect(() => {
    if (!ready || !hasLoader) return;
    const timer = window.setTimeout(() => setLoaderGone(true), BAR_EXIT_MS);
    return () => window.clearTimeout(timer);
  }, [ready, hasLoader]);

  useEffect(() => {
    if (!loaded || mounted) return;
    // Setting up a study blocks the page, so let the exit start moving first
    let raf = requestAnimationFrame(() => {
      raf = requestAnimationFrame(() => setMounted(true));
    });
    return () => cancelAnimationFrame(raf);
  }, [loaded, mounted]);

  useEffect(() => {
    if (!loaded || !mounted || warm) return;
    // The first few draws of a study are heavy. Let them pass unseen so the entrance never hitches.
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
        setWarm(true);
      } else {
        raf = requestAnimationFrame(warmUp);
      }
    };
    let raf = requestAnimationFrame(() => {
      raf = requestAnimationFrame(warmUp);
    });
    return () => cancelAnimationFrame(raf);
  }, [loaded, mounted, warm, id]);

  useEffect(() => {
    if (!shown || settled) return;
    const timer = window.setTimeout(() => setSettled(true), ENTER_MS);
    return () => window.clearTimeout(timer);
  }, [shown, settled]);

  const state = leaving ? ' is-leaving' : shown ? (settled ? ' is-shown is-settled' : ' is-shown') : '';

  return (
    <div className="study-layer" aria-hidden={leaving || undefined}>
      {hasLoader && alone && !loaderGone && (
        <StageLoader
          finishing={ready || phase === 'finishing'}
          leaving={ready || leaving}
          reducedMotion={reducedMotion}
        />
      )}
      {loaded && mounted && (
        <div className={`study-scene${state}`}>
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
