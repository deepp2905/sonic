import { useCallback, useState } from 'react';
import type { AudioEngine } from '../audio/AudioEngine';
import type { PaletteId } from '../theme/palettes';
import { usePaletteColors } from '../theme/usePaletteColors';
import { getStudyByIndex, type MembraneVariant, type StudyId } from './studies';
import type { AllStudyTweaks } from './studyTweaks';
import { StudyLayer } from './StudyLayer';

interface Layer {
  key: number;
  id: StudyId;
}

interface StudyStageProps {
  engine: AudioEngine;
  studyIndex: number;
  membraneVariant: MembraneVariant;
  studyTweaks: AllStudyTweaks;
  paletteId: PaletteId;
  /** Let a palette change flow in instead of switching at once */
  fadePalette: boolean;
  reducedMotion: boolean;
  onLoadingChange: (loading: boolean) => void;
}

export function StudyStage({
  engine,
  studyIndex,
  membraneVariant,
  studyTweaks,
  paletteId,
  fadePalette,
  reducedMotion,
  onLoadingChange,
}: StudyStageProps) {
  const study = getStudyByIndex(studyIndex);
  const colors = usePaletteColors(paletteId, fadePalette);
  const [layers, setLayers] = useState<Layer[]>(() => [{ key: 0, id: study.id }]);

  const top = layers[layers.length - 1];
  if (top.id !== study.id) {
    // The old study stays on the stage until it has left
    setLayers([...layers, { key: top.key + 1, id: study.id }]);
  }

  const handleGone = useCallback((key: number) => {
    setLayers((current) => current.filter((layer) => layer.key !== key));
  }, []);

  return (
    <main
      className="sonic-stage"
      aria-label={`Active visualizer study: ${study.title}`}
    >
      <div className="sonic-stage-surface">
        {layers.map((layer, index) => (
          <StudyLayer
            key={layer.key}
            layerKey={layer.key}
            id={layer.id}
            leaving={index < layers.length - 1}
            alone={layers.length === 1}
            onGone={handleGone}
            onLoadingChange={onLoadingChange}
            engine={engine}
            colors={colors}
            reducedMotion={reducedMotion}
            membraneVariant={membraneVariant}
            studyTweaks={studyTweaks}
          />
        ))}
      </div>
    </main>
  );
}
