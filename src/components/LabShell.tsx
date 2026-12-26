import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Maximize2,
  Minimize2,
  Moon,
  Pause,
  Play,
  SlidersHorizontal,
  Sun,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  AudioEngine,
  AudioEngineState,
  AudioSourceType,
  AudioTuning,
  GenrePreset,
} from '../audio/AudioEngine';
import {
  getNextPaletteId,
  getPalette,
  getPaletteTokens,
  type ColorMode,
  type PaletteId,
} from '../theme/palettes';
import {
  CORRIDOR_SHAPE_LABELS,
  MEMBRANE_VARIANT_LABELS,
  STUDIES,
  getStudyByIndex,
  type CorridorShape,
  type MembraneVariant,
} from '../studies/studies';
import { TuningPopover } from './TuningPopover';

interface LabShellProps {
  engine: AudioEngine;
  audioState: AudioEngineState;
  studyIndex: number;
  onSelectStudy: (index: number, viaKeyboard: boolean) => void;
  membraneVariant: MembraneVariant;
  onMembraneVariantChange: (variant: MembraneVariant) => void;
  corridorShape: CorridorShape;
  onCorridorShapeChange: (shape: CorridorShape) => void;
  mode: ColorMode;
  onModeChange: (mode: ColorMode, viaKeyboard: boolean) => void;
  paletteId: PaletteId;
  onPaletteChange: (id: PaletteId, viaKeyboard: boolean) => void;
  reducedMotion: boolean;
  reducedMotionOverride: boolean;
  osReducedMotion: boolean;
  onReducedMotionToggle: () => void;
  instantSwitch: boolean;
  onMarkInstant: (instant: boolean) => void;
}

const SOURCE_OPTIONS: readonly { id: AudioSourceType; label: string; hint: string }[] = [
  { id: 'demo', label: 'DEMO', hint: '125 BPM Deep Minimal House pulse' },
  { id: 'device', label: 'DEVICE', hint: 'Capture system / tab audio (Spotify, YouTube)' },
  { id: 'mic', label: 'MIC', hint: 'Raw microphone input (no browser DSP)' },
];

const IDLE_HIDE_MS = 2500;

export function LabShell({
  engine,
  audioState,
  studyIndex,
  onSelectStudy,
  membraneVariant,
  onMembraneVariantChange,
  corridorShape,
  onCorridorShapeChange,
  mode,
  onModeChange,
  paletteId,
  onPaletteChange,
  reducedMotion,
  reducedMotionOverride,
  osReducedMotion,
  onReducedMotionToggle,
  instantSwitch,
  onMarkInstant,
}: LabShellProps) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [hudHidden, setHudHidden] = useState(false);
  const [dockIdle, setDockIdle] = useState(false);
  const [dockHovered, setDockHovered] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(
    () => typeof document !== 'undefined' && Boolean(document.fullscreenElement)
  );

  const popoverTriggerRef = useRef<HTMLButtonElement | null>(null);
  const idleTimerRef = useRef<number | null>(null);

  const activeStudy = getStudyByIndex(studyIndex);
  const activePalette = getPalette(paletteId);
  const activeTokens = getPaletteTokens(paletteId, mode);
  const activeMedium =
    activeStudy.id === 'membrane'
      ? MEMBRANE_VARIANT_LABELS[membraneVariant].medium
      : activeStudy.id === 'corridor'
        ? CORRIDOR_SHAPE_LABELS[corridorShape].medium
        : activeStudy.medium;

  const GENRE_BAR_LABELS: Record<GenrePreset, string> = {
    house: 'DEEP MINIMAL HOUSE',
    techno: 'MINIMAL TECHNO',
    rave: 'HYPNOTIC RAVE',
  };
  const liveBpm =
    audioState.source === 'demo' && !audioState.demoAudible
      ? audioState.tuning.bpm
      : audioState.detectedBpm;
  const formattedBpm = `${String(Math.round(liveBpm)).padStart(3, '0')} BPM`;
  const clockTag = audioState.ambiguousTempo
    ? ' · BLEND'
    : audioState.holdingTempo
      ? ' · HOLD'
      : '';
  const genreBarLabel = `${GENRE_BAR_LABELS[audioState.preset]}${clockTag}`;

  // Track Fullscreen API state changes
  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Ignore fullscreen denial or unsupported environments gracefully
    }
  }, []);

  // Auto-hide dock after ~2.5s of no pointer movement (stays visible while hovered or popover open)
  useEffect(() => {
    if (popoverOpen || dockHovered || hudHidden) {
      setDockIdle(false);
      if (idleTimerRef.current !== null) {
        window.clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }
      return;
    }

    const wakeDock = () => {
      onMarkInstant(false);
      setDockIdle(false);
      if (idleTimerRef.current !== null) {
        window.clearTimeout(idleTimerRef.current);
      }
      idleTimerRef.current = window.setTimeout(() => {
        setDockIdle(true);
      }, IDLE_HIDE_MS);
    };

    wakeDock();
    window.addEventListener('pointermove', wakeDock, { passive: true });
    window.addEventListener('pointerdown', wakeDock, { passive: true });

    return () => {
      window.removeEventListener('pointermove', wakeDock);
      window.removeEventListener('pointerdown', wakeDock);
      if (idleTimerRef.current !== null) {
        window.clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }
    };
  }, [popoverOpen, dockHovered, hudHidden, onMarkInstant]);

  // Global keyboard shortcuts — zero animation (0ms instant switch)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        if (e.key === 'Escape') {
          target.blur();
          onMarkInstant(true);
          setPopoverOpen(false);
        }
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key >= '1' && e.key <= '5') {
        e.preventDefault();
        onSelectStudy(Number(e.key), true);
        return;
      }

      if (e.code === 'Space' || e.key === ' ') {
        e.preventDefault();
        void engine.togglePlayOrMute();
        return;
      }

      const lower = e.key.toLowerCase();
      if (lower === 'h') {
        e.preventDefault();
        onMarkInstant(true);
        setHudHidden((prev) => {
          const next = !prev;
          if (next) setPopoverOpen(false);
          else setDockIdle(false);
          return next;
        });
        return;
      }

      if (lower === 'd') {
        e.preventDefault();
        onModeChange(mode === 'dark' ? 'light' : 'dark', true);
        return;
      }

      if (lower === 'p') {
        e.preventDefault();
        const nextId = getNextPaletteId(paletteId, 'all');
        onPaletteChange(nextId, true);
        return;
      }

      if (lower === 'f') {
        e.preventDefault();
        void toggleFullscreen();
        return;
      }

      if (lower === 't') {
        e.preventDefault();
        engine.tapTempo();
        return;
      }

      if (lower === 'r') {
        e.preventDefault();
        engine.resyncBeat();
        return;
      }

      if (e.key === 'Escape' && popoverOpen) {
        e.preventDefault();
        onMarkInstant(true);
        setPopoverOpen(false);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    engine,
    mode,
    paletteId,
    popoverOpen,
    onSelectStudy,
    onModeChange,
    onPaletteChange,
    onMarkInstant,
    toggleFullscreen,
  ]);

  const handleGenrePresetChange = useCallback(
    (preset: GenrePreset) => {
      engine.setGenrePreset(preset);
    },
    [engine]
  );

  const handleTuningChange = useCallback(
    (partial: Partial<AudioTuning>) => {
      engine.setTuning(partial);
    },
    [engine]
  );

  const isDockHidden = hudHidden || dockIdle;
  const isDemoSource = audioState.source === 'demo';
  const playMuteActive = isDemoSource ? audioState.demoAudible : audioState.playing;
  const playMuteLabel = isDemoSource
    ? audioState.demoAudible
      ? 'Mute Demo Synth (Space)'
      : 'Unmute Demo House Synth (Space)'
    : audioState.playing
      ? 'Pause Live Audio Analysis (Space)'
      : 'Resume Live Audio Analysis (Space)';

  return (
    <>
      {/* Swiss Top Telemetry Bar (fades completely on idle for pure projection) */}
      <header
        className={`hud-top-bar${isDockHidden ? ' is-hidden' : ''}`}
        data-instant={instantSwitch ? 'true' : undefined}
        aria-hidden="true"
      >
        <div className="hud-top-left">
          <span className="hud-study-title">{activeStudy.title}</span>
          <span className="hud-study-medium">{activeMedium}</span>
        </div>

        <div className="hud-top-right tabular">
          <span
            className={`hud-signal-dot${audioState.playing ? ' is-playing' : ''}`}
            style={
              audioState.playing
                ? {
                    backgroundColor: activeTokens.accent,
                    boxShadow: `0 0 10px ${activeTokens.accent}`,
                  }
                : undefined
            }
          />
          <span className="hud-bpm">{formattedBpm}</span>
          <span className="hud-sep">·</span>
          <span className="hud-genre">{genreBarLabel}</span>
        </div>
      </header>

      {/* Crisp 1-line Inline Status / Error Toast */}
      {audioState.error && (
        <div className="status-banner tabular is-error" role="alert">
          <span>{audioState.error}</span>
          <button
            type="button"
            className="banner-dismiss pressable"
            onClick={() => engine.clearError()}
            aria-label="Dismiss status message"
          >
            ×
          </button>
        </div>
      )}

      {/* Centered Floating Horizontal Dock (auto-hides on mouse idle) */}
      <div
        className={`dock-anchor${isDockHidden ? ' is-hidden' : ''}`}
        data-instant={instantSwitch ? 'true' : undefined}
        onMouseEnter={() => setDockHovered(true)}
        onMouseLeave={() => setDockHovered(false)}
      >
        <TuningPopover
          open={popoverOpen}
          onClose={() => {
            onMarkInstant(false);
            setPopoverOpen(false);
          }}
          triggerRef={popoverTriggerRef}
          engine={engine}
          audioState={audioState}
          activeStudy={activeStudy}
          membraneVariant={membraneVariant}
          onMembraneVariantChange={onMembraneVariantChange}
          corridorShape={corridorShape}
          onCorridorShapeChange={onCorridorShapeChange}
          mode={mode}
          onModeChange={(nextMode) => onModeChange(nextMode, false)}
          paletteId={paletteId}
          onPaletteChange={(nextId) => onPaletteChange(nextId, false)}
          onGenrePresetChange={handleGenrePresetChange}
          onTuningChange={handleTuningChange}
          reducedMotion={reducedMotion}
          reducedMotionOverride={reducedMotionOverride}
          osReducedMotion={osReducedMotion}
          onReducedMotionToggle={onReducedMotionToggle}
          onHideDock={() => {
            onMarkInstant(false);
            setHudHidden(true);
          }}
        />

        <nav className="floating-dock" aria-label="SONIC Visualizer Controls">
          {/* Study Switcher 01–05 */}
          <div className="dock-group" role="tablist" aria-label="Studies 01 to 05">
            {STUDIES.map((study) => {
              const active = study.index === studyIndex;
              return (
                <button
                  key={study.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={`dock-study-btn pressable tabular${active ? ' is-active' : ''}`}
                  onClick={() => onSelectStudy(study.index, false)}
                  title={`${study.title} (${study.stack}) · Key ${study.index}`}
                  tabIndex={isDockHidden ? -1 : 0}
                >
                  {active && (
                    <span
                      className="dock-study-dot"
                      style={{ backgroundColor: activeTokens.accent }}
                      aria-hidden="true"
                    />
                  )}
                  <span>{study.code}</span>
                </button>
              );
            })}
          </div>

          <span className="dock-divider" aria-hidden="true" />

          {/* Audio Sources: DEMO | DEVICE | MIC */}
          <div className="dock-group" role="group" aria-label="Audio source">
            {SOURCE_OPTIONS.map((opt) => {
              const active = audioState.source === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  className={`dock-source-btn pressable tabular${active ? ' is-active' : ''}`}
                  onClick={() => void engine.setSource(opt.id)}
                  title={opt.hint}
                  tabIndex={isDockHidden ? -1 : 0}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <span className="dock-divider" aria-hidden="true" />

          {/* Utility Icon Actions: Play/Mute, Dark/Light, Tuning Popover, Fullscreen */}
          <div className="dock-group">
            <button
              type="button"
              className={`dock-icon-btn pressable${playMuteActive ? ' is-active' : ''}`}
              onClick={() => void engine.togglePlayOrMute()}
              aria-label={playMuteLabel}
              title={playMuteLabel}
              tabIndex={isDockHidden ? -1 : 0}
            >
              {isDemoSource ? (
                audioState.demoAudible ? (
                  <Volume2 size={13} strokeWidth={1.75} />
                ) : (
                  <VolumeX size={13} strokeWidth={1.75} />
                )
              ) : audioState.playing ? (
                <Pause size={13} strokeWidth={1.75} />
              ) : (
                <Play size={13} strokeWidth={1.75} />
              )}
            </button>

            <button
              type="button"
              className="dock-icon-btn pressable"
              onClick={() => onModeChange(mode === 'dark' ? 'light' : 'dark', false)}
              aria-label={`Switch to ${mode === 'dark' ? 'light' : 'dark'} mode (D)`}
              title="Toggle Dark / Light (D)"
              tabIndex={isDockHidden ? -1 : 0}
            >
              {mode === 'dark' ? (
                <Moon size={13} strokeWidth={1.75} />
              ) : (
                <Sun size={13} strokeWidth={1.75} />
              )}
            </button>

            <button
              ref={popoverTriggerRef}
              type="button"
              className={`dock-icon-btn dock-tuning-btn pressable${popoverOpen ? ' is-active' : ''}`}
              onClick={() => {
                onMarkInstant(false);
                setPopoverOpen((v) => !v);
              }}
              aria-expanded={popoverOpen}
              aria-controls="sonic-tuning-popover"
              aria-label="Open palette, feel preset, and tuning controls"
              title={`Tuning & Palettes · ${activePalette.label}`}
              tabIndex={isDockHidden ? -1 : 0}
            >
              <span
                className="dock-accent-dot"
                style={{ backgroundColor: activeTokens.accent }}
                aria-hidden="true"
              />
              <SlidersHorizontal size={13} strokeWidth={1.75} />
            </button>

            <button
              type="button"
              className={`dock-icon-btn pressable${isFullscreen ? ' is-active' : ''}`}
              onClick={() => void toggleFullscreen()}
              aria-label={isFullscreen ? 'Exit Fullscreen (F)' : 'Enter Fullscreen (F)'}
              title={isFullscreen ? 'Exit Fullscreen (F)' : 'Fullscreen (F)'}
              tabIndex={isDockHidden ? -1 : 0}
            >
              {isFullscreen ? (
                <Minimize2 size={13} strokeWidth={1.75} />
              ) : (
                <Maximize2 size={13} strokeWidth={1.75} />
              )}
            </button>
          </div>
        </nav>
      </div>
    </>
  );
}
