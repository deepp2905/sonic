import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import type { AudioEngine } from '../audio/AudioEngine';
import { StageLoader } from '../components/StageLoader';
import type { ColorMode, PaletteId } from '../theme/palettes';
import { getStudyByIndex, type MembraneVariant } from './studies';
import type { AllStudyTweaks } from './studyTweaks';
import { Study01Shutter } from './Study01Shutter';
import { Study02Membrane } from './Study02Membrane';

const Study03Horizon = lazy(() =>
  import('./Study03Horizon').then((mod) => ({ default: mod.Study03Horizon }))
);
const Study04Sculpture = lazy(() =>
  import('./Study04Sculpture').then((mod) => ({ default: mod.Study04Sculpture }))
);
const Study05Corridor = lazy(() =>
  import('./Study05Corridor').then((mod) => ({ default: mod.Study05Corridor }))
);
const Study06Ribbon = lazy(() =>
  import('./Study06Ribbon').then((mod) => ({ default: mod.Study06Ribbon }))
);

interface StudyStageProps {
  engine: AudioEngine;
  studyIndex: number;
  membraneVariant: MembraneVariant;
  studyTweaks: AllStudyTweaks;
  paletteId: PaletteId;
  mode: ColorMode;
  reducedMotion: boolean;
  instantSwitch: boolean;
}

export function StudyStage({
  engine,
  studyIndex,
  membraneVariant,
  studyTweaks,
  paletteId,
  mode,
  reducedMotion,
  instantSwitch,
}: StudyStageProps) {
  const study = getStudyByIndex(studyIndex);
  const [transitioning, setTransitioning] = useState(false);
  const prevStudyRef = useRef(studyIndex);

  useEffect(() => {
    if (prevStudyRef.current === studyIndex) return;
    prevStudyRef.current = studyIndex;
    if (instantSwitch || reducedMotion) {
      setTransitioning(false);
      return;
    }
    setTransitioning(true);
    const id = window.setTimeout(() => setTransitioning(false), 200);
    return () => window.clearTimeout(id);
  }, [studyIndex, instantSwitch, reducedMotion]);

  return (
    <main
      className="sonic-stage"
      aria-label={`Active visualizer study: ${study.title}`}
      data-instant={instantSwitch ? 'true' : undefined}
    >
      <div
        className={`sonic-stage-surface${transitioning ? ' is-transitioning' : ''}`}
      >
        <Suspense fallback={<StageLoader />}>
          {study.id === 'shutter' && (
            <Study01Shutter
              engine={engine}
              paletteId={paletteId}
              mode={mode}
              reducedMotion={reducedMotion}
              tweaks={studyTweaks.shutter}
            />
          )}
          {study.id === 'membrane' && (
            <Study02Membrane
              engine={engine}
              paletteId={paletteId}
              mode={mode}
              reducedMotion={reducedMotion}
              variant={membraneVariant}
              tweaks={studyTweaks.membrane}
            />
          )}
          {study.id === 'horizon' && (
            <Study03Horizon
              engine={engine}
              paletteId={paletteId}
              mode={mode}
              reducedMotion={reducedMotion}
              tweaks={studyTweaks.horizon}
            />
          )}
          {study.id === 'sculpture' && (
            <Study04Sculpture
              engine={engine}
              paletteId={paletteId}
              mode={mode}
              reducedMotion={reducedMotion}
              tweaks={studyTweaks.sculpture}
            />
          )}
          {study.id === 'corridor' && (
            <Study05Corridor
              engine={engine}
              paletteId={paletteId}
              mode={mode}
              reducedMotion={reducedMotion}
              corridorShape="cube"
              tweaks={studyTweaks.corridor}
            />
          )}
          {study.id === 'ribbon' && (
            <Study06Ribbon
              engine={engine}
              paletteId={paletteId}
              mode={mode}
              reducedMotion={reducedMotion}
              tweaks={studyTweaks.ribbon}
            />
          )}
          {study.id === 'cylinder' && (
            <Study05Corridor
              engine={engine}
              paletteId={paletteId}
              mode={mode}
              reducedMotion={reducedMotion}
              corridorShape="cylinder"
              tweaks={studyTweaks.cylinder}
            />
          )}
        </Suspense>
      </div>
    </main>
  );
}
