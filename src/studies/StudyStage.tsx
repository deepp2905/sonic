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
  instant: boolean;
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
  instantSwitch: boolean;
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
  instantSwitch,
  onLoadingChange,
}: StudyStageProps) {
  const study = getStudyByIndex(studyIndex);
  const colors = usePaletteColors(paletteId, fadePalette);
  const [layers, setLayers] = useState<Layer[]>(() => [{ key: 0, id: study.id, instant: false }]);

  const top = layers[layers.length - 1];
  if (top.id !== study.id) {
    const next = { key: top.key + 1, id: study.id, instant: instantSwitch };
    // Number keys switch at once. Otherwise the old study stays on the stage until it has left.
    setLayers(instantSwitch ? [next] : [...layers, next]);
  }

  const handleGone = useCallback((key: number) => {
    setLayers((current) => current.filter((layer) => layer.key !== key));
  }, []);

  return (
    <main
      className="sonic-stage"
      aria-label={`Active visualizer study: ${study.title}`}
      data-instant={instantSwitch ? 'true' : undefined}
    >
      <div className="sonic-stage-surface">
        {layers.map((layer, index) => (
          <StudyLayer
            key={layer.key}
            layerKey={layer.key}
            id={layer.id}
            instant={layer.instant}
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
