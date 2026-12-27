import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { AudioEngine, type AudioEngineState } from './audio/AudioEngine';
import { LabShell } from './components/LabShell';
import { StudyStage } from './studies/StudyStage';
import type { MembraneVariant, StudyId } from './studies/studies';
import {
  DEFAULT_STUDY_TWEAKS,
  createDefaultStudyTweaks,
  type AllStudyTweaks,
  type TweakValue,
} from './studies/studyTweaks';
import {
  applyThemeToDocument,
  type ColorMode,
  type PaletteId,
} from './theme/palettes';
import { useAutoPalette } from './theme/useAutoPalette';

function readOsReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function App() {
  const [engine] = useState(() => new AudioEngine());
  const [audioState, setAudioState] = useState<AudioEngineState>(() => engine.getState());

  const [studyIndex, setStudyIndex] = useState<number>(1);
  const [membraneVariant, setMembraneVariant] = useState<MembraneVariant>('dot-matrix');
  const [studyTweaks, setStudyTweaks] = useState<AllStudyTweaks>(createDefaultStudyTweaks);
  const [mode, setMode] = useState<ColorMode>('dark');
  const [paletteId, setPaletteId] = useState<PaletteId>('oklch-sunrise');
  const [autoPalette, setAutoPalette] = useState<boolean>(false);
  const [instantSwitch, setInstantSwitch] = useState<boolean>(false);
  const [osReducedMotion, setOsReducedMotion] = useState<boolean>(readOsReducedMotion);
  const [reducedMotionOverride, setReducedMotionOverride] = useState<boolean>(false);

  const reducedMotion = osReducedMotion || reducedMotionOverride;

  // Subscribe to low-frequency AudioEngine UI state (never per-frame)
  useEffect(() => {
    const win = window as unknown as { __sonicEngine?: AudioEngine };
    win.__sonicEngine = engine;
    engine.ensureRunning();
    const unsub = engine.subscribeState((next) => {
      setAudioState(next);
    });
    return () => {
      unsub();
      if (win.__sonicEngine === engine) {
        delete win.__sonicEngine;
      }
      engine.stopLoop();
    };
  }, [engine]);

  // Apply data-mode and data-palette to document.documentElement
  useEffect(() => {
    applyThemeToDocument(mode, paletteId);
  }, [mode, paletteId]);

  // Reflect manual reduced-motion override onto document root
  useEffect(() => {
    const root = document.documentElement;
    if (reducedMotionOverride) {
      root.setAttribute('data-reduced-motion', 'true');
    } else {
      root.removeAttribute('data-reduced-motion');
    }
  }, [reducedMotionOverride]);

  // Track OS prefers-reduced-motion changes
  useEffect(() => {
    if (!window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (e: MediaQueryListEvent) => setOsReducedMotion(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const handleSelectStudy = useCallback((index: number, viaKeyboard: boolean) => {
    setInstantSwitch(viaKeyboard);
    setStudyIndex(index);
  }, []);

  const handleModeChange = useCallback((nextMode: ColorMode, viaKeyboard: boolean) => {
    setInstantSwitch(viaKeyboard);
    setMode(nextMode);
  }, []);

  const handlePaletteChange = useCallback((nextId: PaletteId, viaKeyboard: boolean) => {
    setInstantSwitch(viaKeyboard);
    setAutoPalette(false);
    setPaletteId(nextId);
  }, []);

  const paletteRef = useRef(paletteId);
  paletteRef.current = paletteId;
  const reducedMotionRef = useRef(reducedMotion);
  reducedMotionRef.current = reducedMotion;

  // Auto changes nobody asked for at that moment, so they fade instead of cutting
  const handleAutoPaletteChange = useCallback((nextId: PaletteId) => {
    if (reducedMotionRef.current || document.hidden || !document.startViewTransition) {
      setPaletteId(nextId);
      return;
    }
    document.startViewTransition(() => flushSync(() => setPaletteId(nextId)));
  }, []);

  useAutoPalette(engine, autoPalette, paletteRef, handleAutoPaletteChange);

  const handleReducedMotionToggle = useCallback(() => {
    setReducedMotionOverride((v) => !v);
  }, []);

  const handleUpdateStudyTweak = useCallback(
    <K extends StudyId>(studyId: K, key: string, value: TweakValue) => {
      setStudyTweaks((prev) => ({
        ...prev,
        [studyId]: {
          ...prev[studyId],
          [key]: value,
        },
      }));
    },
    []
  );

  const handleResetStudyTweaks = useCallback((studyId: StudyId) => {
    setStudyTweaks((prev) => ({
      ...prev,
      [studyId]: { ...DEFAULT_STUDY_TWEAKS[studyId] },
    }));
  }, []);

  return (
    <div className="lab-root">
      <StudyStage
        engine={engine}
        studyIndex={studyIndex}
        membraneVariant={membraneVariant}
        studyTweaks={studyTweaks}
        paletteId={paletteId}
        mode={mode}
        reducedMotion={reducedMotion}
        instantSwitch={instantSwitch}
      />

      <LabShell
        engine={engine}
        audioState={audioState}
        studyIndex={studyIndex}
        onSelectStudy={handleSelectStudy}
        membraneVariant={membraneVariant}
        onMembraneVariantChange={setMembraneVariant}
        studyTweaks={studyTweaks}
        onUpdateStudyTweak={handleUpdateStudyTweak}
        onResetStudyTweaks={handleResetStudyTweaks}
        mode={mode}
        onModeChange={handleModeChange}
        paletteId={paletteId}
        onPaletteChange={handlePaletteChange}
        autoPalette={autoPalette}
        onAutoPaletteToggle={() => setAutoPalette((on) => !on)}
        reducedMotion={reducedMotion}
        reducedMotionOverride={reducedMotionOverride}
        osReducedMotion={osReducedMotion}
        onReducedMotionToggle={handleReducedMotionToggle}
        instantSwitch={instantSwitch}
        onMarkInstant={setInstantSwitch}
      />
    </div>
  );
}

export default App;
