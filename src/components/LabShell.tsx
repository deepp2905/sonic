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
  buildPaletteGradient,
  getNextPaletteId,
  getPalette,
  getPalettesByFamily,
  type ColorMode,
  type PaletteId,
} from '../theme/palettes';
import {
  STUDIES,
  getStudyByIndex,
  type MembraneVariant,
  type StudyId,
} from '../studies/studies';
import type { AllStudyTweaks, TweakValue } from '../studies/studyTweaks';
import { TuningPopover } from './TuningPopover';

interface LabShellProps {
  engine: AudioEngine;
  audioState: AudioEngineState;
  studyIndex: number;
  onSelectStudy: (index: number, viaKeyboard: boolean) => void;
  membraneVariant: MembraneVariant;
  onMembraneVariantChange: (variant: MembraneVariant) => void;
  studyTweaks: AllStudyTweaks;
  onUpdateStudyTweak: <K extends StudyId>(
    studyId: K,
    key: string,
    value: TweakValue
  ) => void;
  onResetStudyTweaks: (studyId: StudyId) => void;
  mode: ColorMode;
  onModeChange: (mode: ColorMode, viaKeyboard: boolean) => void;
  paletteId: PaletteId;
  onPaletteChange: (id: PaletteId, viaKeyboard: boolean) => void;
  autoPalette: boolean;
  onAutoPaletteToggle: () => void;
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

// Phones and tablets cannot share the sound they are playing, so only DEMO and MIC make sense there
const CAN_SHARE_DEVICE_AUDIO =
  typeof window === 'undefined' ||
  (!window.matchMedia('(hover: none) and (pointer: coarse)').matches &&
    (!navigator.mediaDevices || 'getDisplayMedia' in navigator.mediaDevices));

const AVAILABLE_SOURCES = SOURCE_OPTIONS.filter(
  (opt) => opt.id !== 'device' || CAN_SHARE_DEVICE_AUDIO
);

const IDLE_HIDE_MS = 2500;

// iPhone Safari cannot make a page fullscreen
const CAN_FULLSCREEN = typeof document !== 'undefined' && document.fullscreenEnabled;

export function LabShell({
  engine,
  audioState,
  studyIndex,
  onSelectStudy,
  membraneVariant,
  onMembraneVariantChange,
  studyTweaks,
  onUpdateStudyTweak,
  onResetStudyTweaks,
  mode,
  onModeChange,
  paletteId,
  onPaletteChange,
  autoPalette,
  onAutoPaletteToggle,
  instantSwitch,
  onMarkInstant,
}: LabShellProps) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [dockIdle, setDockIdle] = useState(false);
  const [dockHovered, setDockHovered] = useState(false);
  const [dockFocused, setDockFocused] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(
    () => typeof document !== 'undefined' && Boolean(document.fullscreenElement)
  );

  const popoverTriggerRef = useRef<HTMLButtonElement | null>(null);
  const idleTimerRef = useRef<number | null>(null);
  const dockIdleRef = useRef(dockIdle);
  dockIdleRef.current = dockIdle;
  // The tap that brings the hidden dock back must not also press the button under it
  const wakeTapRef = useRef(false);

  const activeStudy = getStudyByIndex(studyIndex);
  const activePalette = getPalette(paletteId);
  const dockPalettes = getPalettesByFamily('all');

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

  // Auto-hide dock after ~2.5s of no pointer movement (stays visible while hovered, keyboard-focused or panel open)
  useEffect(() => {
    if (popoverOpen || dockHovered || dockFocused) {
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

    const onPointerDown = () => {
      wakeTapRef.current = dockIdleRef.current;
      wakeDock();
    };

    // Tab brings the hidden dock back so it can take focus
    const wakeOnTab = (e: KeyboardEvent) => {
      if (e.key === 'Tab') wakeDock();
    };

    wakeDock();
    window.addEventListener('keydown', wakeOnTab);
    window.addEventListener('pointermove', wakeDock, { passive: true });
    window.addEventListener('pointerdown', onPointerDown, { passive: true });

    return () => {
      window.removeEventListener('keydown', wakeOnTab);
      window.removeEventListener('pointermove', wakeDock);
      window.removeEventListener('pointerdown', onPointerDown);
      if (idleTimerRef.current !== null) {
        window.clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }
    };
  }, [popoverOpen, dockHovered, dockFocused, onMarkInstant]);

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

      if (e.key >= '1' && e.key <= '7') {
        e.preventDefault();
        onSelectStudy(Number(e.key), true);
        return;
      }

      if (e.code === 'Space' || e.key === ' ') {
        // Let Space open and close a focused panel section instead of muting
        if (target?.closest('.panel-section-toggle')) return;
        e.preventDefault();
        void engine.togglePlayOrMute();
        return;
      }

      const lower = e.key.toLowerCase();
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
    (preset: GenrePreset | 'auto') => {
      if (preset === 'auto') engine.enableAutoGenre();
      else engine.setGenrePreset(preset);
    },
    [engine]
  );

  const handleTuningChange = useCallback(
    (partial: Partial<AudioTuning>) => {
      engine.setTuning(partial);
    },
    [engine]
  );

  const isDockHidden = dockIdle;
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
      <h1 className="sr-only">SONIC, an audio visualizer for house, techno and rave</h1>

      {/* Top bar: study title and credit (fades completely on idle for pure projection) */}
      <header
        className={`hud-top-bar${isDockHidden ? ' is-hidden' : ''}`}
        data-instant={instantSwitch ? 'true' : undefined}
        onFocus={(e) => setDockFocused(e.target.matches(':focus-visible'))}
        onBlur={() => setDockFocused(false)}
      >
        <span className="hud-text" aria-hidden="true">
          {activeStudy.title}
        </span>
        <span className="hud-text">
          Created by{' '}
          <a
            className="hud-credit-link"
            href="https://deeepatel.com"
            target="_blank"
            rel="noopener"
            tabIndex={isDockHidden ? -1 : 0}
            onClick={(e) => {
              // The tap that wakes a hidden bar should not also open the link
              if (wakeTapRef.current && e.detail > 0) e.preventDefault();
            }}
          >
            Deep Patel
          </a>
        </span>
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

      {audioState.awaitingMic && (
        <div className="status-banner tabular is-waiting" role="status">
          <span>Allow the mic in your browser to start</span>
        </div>
      )}

      {audioState.source === 'mic' && audioState.micHearsNothing && (
        <div className="status-banner is-hint" role="status">
          <span>
            Can&rsquo;t hear any music. Play some on another device, close enough for this one to
            pick it up.
          </span>
        </div>
      )}

      {/* Right-Edge Glass Inspector Panel (sibling of dock-anchor) */}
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
        studyTweaks={studyTweaks}
        onUpdateStudyTweak={onUpdateStudyTweak}
        onResetStudyTweaks={onResetStudyTweaks}
        mode={mode}
        paletteId={paletteId}
        onGenrePresetChange={handleGenrePresetChange}
        onTuningChange={handleTuningChange}
      />

      {/* Centered Floating Horizontal Dock (auto-hides on mouse idle) */}
      <div
        className={`dock-anchor${isDockHidden ? ' is-hidden' : ''}`}
        data-instant={instantSwitch ? 'true' : undefined}
        // Touch has no hover: a tap would otherwise hold the dock open forever
        onPointerEnter={(e) => {
          if (e.pointerType === 'mouse') setDockHovered(true);
        }}
        onPointerLeave={() => setDockHovered(false)}
        onClickCapture={(e) => {
          if (!wakeTapRef.current) return;
          wakeTapRef.current = false;
          // Keyboard clicks have no detail count
          if (e.detail > 0) e.stopPropagation();
        }}
        onFocus={(e) => setDockFocused(e.target.matches(':focus-visible'))}
        onBlur={() => setDockFocused(false)}
      >
        <nav className="floating-dock" aria-label="SONIC Visualizer Controls">
          {/* Study Switcher 01–07 */}
          <div className="dock-group dock-studies" role="tablist" aria-label="Studies 01 to 07">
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
                      style={{ backgroundColor: 'var(--accent)' }}
                      aria-hidden="true"
                    />
                  )}
                  <span>{study.code}</span>
                </button>
              );
            })}
          </div>

          <span className="dock-divider" aria-hidden="true" />

          {/* Audio Sources: DEMO | DEVICE | MIC (no DEVICE on phones and tablets) */}
          <div className="dock-group dock-sources" role="group" aria-label="Audio source">
            {AVAILABLE_SOURCES.map((opt) => {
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

          {/* Palette Circles */}
          <div className="dock-palette-group" role="group" aria-label="Color palettes">
            <button
              type="button"
              className={`dock-color-circle dock-color-auto pressable${autoPalette ? ' is-active' : ''}`}
              onClick={onAutoPaletteToggle}
              aria-label="Auto palette"
              aria-pressed={autoPalette}
              title="Auto · shuffles through every palette"
              tabIndex={isDockHidden ? -1 : 0}
            />
            {dockPalettes.map((palette) => {
              const active = !autoPalette && palette.id === paletteId;
              const tokens = palette.modes[mode];
              const fill =
                palette.family === 'oklch'
                  ? buildPaletteGradient(tokens, 135)
                  : `linear-gradient(135deg, ${tokens.bg} 0%, ${tokens.bg} 50%, ${tokens.accent} 50%, ${tokens.accent} 100%)`;
              return (
                <button
                  key={palette.id}
                  type="button"
                  className={`dock-color-circle pressable${active ? ' is-active' : ''}`}
                  style={{ background: fill }}
                  onClick={() => onPaletteChange(palette.id, false)}
                  aria-label={palette.label}
                  aria-pressed={active}
                  title={palette.label}
                  tabIndex={isDockHidden ? -1 : 0}
                />
              );
            })}
          </div>

          <span className="dock-divider" aria-hidden="true" />

          {/* Utility Icon Actions: Play/Mute, Dark/Light, Tuning Inspector, Fullscreen */}
          <div className="dock-group dock-actions">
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
                  <Volume2 size={14} strokeWidth={1.5} />
                ) : (
                  <VolumeX size={14} strokeWidth={1.5} />
                )
              ) : audioState.playing ? (
                <Pause size={14} strokeWidth={1.5} />
              ) : (
                <Play size={14} strokeWidth={1.5} />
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
                <Moon size={14} strokeWidth={1.5} />
              ) : (
                <Sun size={14} strokeWidth={1.5} />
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
              aria-label="Open visual feel and audio controls"
              title={`Controls · ${activePalette.label}`}
              tabIndex={isDockHidden ? -1 : 0}
            >
              <SlidersHorizontal size={14} strokeWidth={1.5} />
            </button>

            {CAN_FULLSCREEN && (
              <button
                type="button"
                className={`dock-icon-btn pressable${isFullscreen ? ' is-active' : ''}`}
                onClick={() => void toggleFullscreen()}
                aria-label={isFullscreen ? 'Exit Fullscreen (F)' : 'Enter Fullscreen (F)'}
                title={isFullscreen ? 'Exit Fullscreen (F)' : 'Fullscreen (F)'}
                tabIndex={isDockHidden ? -1 : 0}
              >
                {isFullscreen ? (
                  <Minimize2 size={14} strokeWidth={1.5} />
                ) : (
                  <Maximize2 size={14} strokeWidth={1.5} />
                )}
              </button>
            )}
          </div>
        </nav>
      </div>
    </>
  );
}
