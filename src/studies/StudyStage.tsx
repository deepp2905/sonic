import { useEffect, useRef, useState } from 'react';
import type { AudioEngine } from '../audio/AudioEngine';
import { StageLoader } from '../components/StageLoader';
import type { PaletteId } from '../theme/palettes';
import { usePaletteColors } from '../theme/usePaletteColors';
import { getStudyByIndex, type MembraneVariant } from './studies';
import type { AllStudyTweaks } from './studyTweaks';
import { Study01Shutter } from './Study01Shutter';
import { Study02Membrane } from './Study02Membrane';
import { corridorChunk, horizonChunk, ribbonChunk, sculptureChunk } from './studyChunks';
import { useStudyLoader } from './useStudyLoader';

interface StudyStageProps {
  engine: AudioEngine;
  studyIndex: number;
  membraneVariant: MembraneVariant;
  studyTweaks: AllStudyTweaks;
  paletteId: PaletteId;
  /** Let a palette change flow in instead of switching at once */
  fadePalette: boolean;
  reducedMotion: boolean;
  instantSwitch: boolean;
}

export function StudyStage({
  engine,
  studyIndex,
  membraneVariant,
  studyTweaks,
  paletteId,
  fadePalette,
  reducedMotion,
  instantSwitch,
}: StudyStageProps) {
  const study = getStudyByIndex(studyIndex);
  const colors = usePaletteColors(paletteId, fadePalette);
  const phase = useStudyLoader(study.id);
  const Corridor = corridorChunk.Component;
  const Horizon = horizonChunk.Component;
  const Ribbon = ribbonChunk.Component;
  const Sculpture = sculptureChunk.Component;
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
        className={`sonic-stage-surface${transitioning && phase === 'ready' ? ' is-transitioning' : ''}`}
      >
        {phase !== 'ready' ? (
          <StageLoader finishing={phase === 'finishing'} />
        ) : (
          <>
            {study.id === 'shutter' && (
              <Study01Shutter
                engine={engine}
                colors={colors}
                reducedMotion={reducedMotion}
                tweaks={studyTweaks.shutter}
              />
            )}
            {study.id === 'membrane' && (
              <Study02Membrane
                engine={engine}
                colors={colors}
                reducedMotion={reducedMotion}
                variant={membraneVariant}
                tweaks={studyTweaks.membrane}
              />
            )}
            {study.id === 'horizon' && Horizon && (
              <Horizon
                engine={engine}
                colors={colors}
                reducedMotion={reducedMotion}
                tweaks={studyTweaks.horizon}
              />
            )}
            {study.id === 'sculpture' && Sculpture && (
              <Sculpture
                engine={engine}
                colors={colors}
                reducedMotion={reducedMotion}
                tweaks={studyTweaks.sculpture}
              />
            )}
            {study.id === 'corridor' && Corridor && (
              <Corridor
                engine={engine}
                colors={colors}
                reducedMotion={reducedMotion}
                corridorShape="cube"
                tweaks={studyTweaks.corridor}
              />
            )}
            {study.id === 'ribbon' && Ribbon && (
              <Ribbon
                engine={engine}
                colors={colors}
                reducedMotion={reducedMotion}
                tweaks={studyTweaks.ribbon}
              />
            )}
            {study.id === 'cylinder' && Corridor && (
              <Corridor
                engine={engine}
                colors={colors}
                reducedMotion={reducedMotion}
                corridorShape="cylinder"
                tweaks={studyTweaks.cylinder}
              />
            )}
          </>
        )}
      </div>
    </main>
  );
}
