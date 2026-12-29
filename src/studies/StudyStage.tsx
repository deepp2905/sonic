import { useCallback, useState } from 'react';
import type { AudioEngine } from '../audio/AudioEngine';
import type { PaletteId } from '../theme/palettes';
import { usePaletteColors } from '../theme/usePaletteColors';
import { getStudyByIndex, type MembraneVariant, type StudyId } from './studies';
import type { AllStudyTweaks } from './studyTweaks';
import { isStudyLoaded } from './studyChunks';
import { StudyLayer } from './StudyLayer';

/** Quick switching can stack dissolves. Browsers limit live WebGL canvases, so keep the pile small. */
const MAX_LAYERS = 3;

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
  const [layers, setLayers] = useState<Layer[]>(() => [{ key: 0, id: study.id, instant: false }]);

  const top = layers[layers.length - 1];
  if (top.id !== study.id) {
    // Number keys switch at once, and so does a study that opens on its loading bar
    const cut = instantSwitch || !isStudyLoaded(study.id);
    const next = { key: top.key + 1, id: study.id, instant: instantSwitch };
    setLayers(cut ? [next] : [...layers.slice(1 - MAX_LAYERS), next]);
  }

  const handleSettled = useCallback((key: number) => {
    setLayers((current) => {
      const index = current.findIndex((layer) => layer.key === key);
      return index > 0 ? current.slice(index) : current;
    });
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
            covered={index < layers.length - 1}
            onSettled={handleSettled}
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
