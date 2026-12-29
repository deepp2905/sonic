import { useCallback, useEffect, useRef, useState } from 'react';
import AlertCircleIcon from '@hugeicons/core-free-icons/AlertCircleIcon';
import ArrowUp01Icon from '@hugeicons/core-free-icons/ArrowUp01Icon';
import ArrowUpRight01Icon from '@hugeicons/core-free-icons/ArrowUpRight01Icon';
import FullScreenIcon from '@hugeicons/core-free-icons/FullScreenIcon';
import Mic01Icon from '@hugeicons/core-free-icons/Mic01Icon';
import MicOff01Icon from '@hugeicons/core-free-icons/MicOff01Icon';
import PauseIcon from '@hugeicons/core-free-icons/PauseIcon';
import PlayIcon from '@hugeicons/core-free-icons/PlayIcon';
import SlidersHorizontalIcon from '@hugeicons/core-free-icons/SlidersHorizontalIcon';
import UnfoldMoreIcon from '@hugeicons/core-free-icons/UnfoldMoreIcon';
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
  PALETTES,
  type PaletteDefinition,
  type PaletteId,
} from '../theme/palettes';
import {
  STUDIES,
  getStudyByIndex,
  type MembraneVariant,
  type StudyId,
} from '../studies/studies';
import { STUDY_ICONS } from '../studies/studyIcons';
import { initializeSound, play, stepAt } from '../sound/engine';
import type { AllStudyTweaks, TweakValue } from '../studies/studyTweaks';
import { DockMenu, type DockMenuItem } from './DockMenu';
import { Icon } from './Icon';
import { MINIMIZE_ICON } from './minimizeIcon';
import { StatusBanner } from './StatusBanner';
import { SwapLabel, type SwapOption } from './SwapLabel';
import { Tooltips } from './Tooltips';
import { TuningPopover } from './TuningPopover';

interface LabShellProps {
  engine: AudioEngine;
  audioState: AudioEngineState;
  studyIndex: number;
  onSelectStudy: (index: number) => void;
  membraneVariant: MembraneVariant;
  onMembraneVariantChange: (variant: MembraneVariant) => void;
  studyTweaks: AllStudyTweaks;
  onUpdateStudyTweak: <K extends StudyId>(
    studyId: K,
    key: string,
    value: TweakValue
  ) => void;
  onResetStudyTweaks: (studyId: StudyId) => void;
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
  /** Everything here stays out of sight while a study loads */
  loading: boolean;
}

// The engine also supports 'device' (system / tab audio); it is left out of the menu on purpose
const SOURCE_OPTIONS = [
  { id: 'demo', label: 'PLAY AUDIO', icon: PlayIcon, hint: 'House, techno and rave tracks' },
  { id: 'mic', label: 'MIC', icon: Mic01Icon, hint: 'Listen with the microphone' },
] as const;

/** Auto shows a colour wheel, so it reads as "all of them" beside the single palettes */
const AUTO_SWATCH = 'conic-gradient(#ff3b30, #ffb000, #c8ff00, #2fd6c3, #2f6bff, #b14bff, #ff3b30)';

function paletteSwatch(palette: PaletteDefinition): string {
  if (palette.family === 'oklch') return buildPaletteGradient(palette.tokens, 135);
  // The darkest stop would vanish into the dock and make the dot look cut off
  return `linear-gradient(135deg, ${palette.tokens.stops.slice(0, 3).join(', ')})`;
}

const COLOR_OPTIONS: readonly SwapOption[] = [
  ...PALETTES.map((palette) => ({
    id: palette.id,
    label: palette.label.toUpperCase(),
    swatch: paletteSwatch(palette),
  })),
  { id: 'auto', label: 'AUTO', swatch: AUTO_SWATCH },
];

const STUDY_OPTIONS: readonly SwapOption[] = STUDIES.map(({ id, title }) => ({
  id,
  label: title,
  icon: STUDY_ICONS[id],
}));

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
  paletteId,
  onPaletteChange,
  autoPalette,
  onAutoPaletteToggle,
  instantSwitch,
  onMarkInstant,
  loading,
}: LabShellProps) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [studyMenuOpen, setStudyMenuOpen] = useState(false);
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

  // The mic would hear the clicks and the study would jump, so they stay silent while it listens
  useEffect(
    () =>
      initializeSound(() => {
        const { source, playing } = engine.getState();
        return source !== 'demo' && playing;
      }),
    [engine]
  );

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

  // Auto-hide dock after ~2.5s of no pointer movement (stays visible while hovered, keyboard-focused or panel open).
  // The countdown waits for loading to end, so the dock is always there when a study first appears.
  useEffect(() => {
    if (loading || popoverOpen || studyMenuOpen || dockHovered || dockFocused) {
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
  }, [loading, popoverOpen, studyMenuOpen, dockHovered, dockFocused, onMarkInstant]);

  /** Steps through every palette, then Auto, then around again */
  const showNextColor = useCallback(
    (viaKeyboard: boolean) => {
      onMarkInstant(viaKeyboard);
      const first = PALETTES[0].id;
      const next = getNextPaletteId(paletteId);
      if (autoPalette) onPaletteChange(first, viaKeyboard);
      else if (next === first) onAutoPaletteToggle();
      else onPaletteChange(next, viaKeyboard);
    },
    [autoPalette, paletteId, onAutoPaletteToggle, onPaletteChange, onMarkInstant]
  );

  // Global keyboard shortcuts: the controls change at once, while studies switch as they do from the menu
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
        onSelectStudy(Number(e.key));
        return;
      }

      if (e.code === 'Space' || e.key === ' ') {
        // Let Space press a focused panel section, or a dock pill reached by keyboard, instead of muting
        if (target?.closest('.panel-section-toggle') || target?.matches('.dock-menu :focus-visible, .dock-color:focus-visible')) {
          return;
        }
        e.preventDefault();
        void engine.togglePlayOrMute();
        return;
      }

      const lower = e.key.toLowerCase();
      if (lower === 'p') {
        e.preventDefault();
        showNextColor(true);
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

      if (e.key === 'Escape' && (popoverOpen || studyMenuOpen)) {
        e.preventDefault();
        onMarkInstant(true);
        setPopoverOpen(false);
        setStudyMenuOpen(false);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    engine,
    popoverOpen,
    studyMenuOpen,
    onSelectStudy,
    showNextColor,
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

  const handleStudyMenu = useCallback(
    (open: boolean, viaKeyboard: boolean) => {
      onMarkInstant(viaKeyboard);
      setStudyMenuOpen(open);
    },
    [onMarkInstant]
  );

  /** Pressing the source in use plays / pauses the demo track, or mutes / unmutes the mic */
  const handleSourcePress = (id: AudioSourceType) => {
    if (id === audioState.source) {
      void engine.togglePlayOrMute();
      if (id === 'demo') play(engine.getState().demoAudible ? 'playTick' : 'pauseTick');
      else play('toggleOff');
      return;
    }
    if (id === 'mic') play('toggleOn');
    void engine.setSource(id);
    if (id === 'demo') {
      if (!engine.getState().demoAudible) void engine.togglePlayOrMute();
      play('playTick');
    }
  };

  const isDockHidden = dockIdle;
  const dockTabIndex = isDockHidden ? -1 : 0;

  const studyItems: DockMenuItem[] = STUDIES.map((study) => ({
    id: study.id,
    label: study.title,
    icon: STUDY_ICONS[study.id],
    active: study.index === studyIndex,
    onSelect: () => onSelectStudy(study.index),
  }));

  return (
    <>
      <h1 className="sr-only">Sonic: Audio Visualizer for Electronic Music</h1>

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
        <span className="hud-text hud-credit">
          Created by{' '}
          <a
            className="hud-credit-link"
            href="https://deeepatel.com"
            target="_blank"
            rel="noopener"
            tabIndex={dockTabIndex}
            onClick={(e) => {
              // The tap that wakes a hidden bar should not also open the link
              if (wakeTapRef.current && e.detail > 0) e.preventDefault();
              else play('leave');
            }}
          >
            Deep Patel
            <Icon icon={ArrowUpRight01Icon} size={14} />
          </a>
        </span>
      </header>

      {/* Crisp 1-line Inline Status / Error Toast */}
      {audioState.error && (
        <StatusBanner
          kind="error"
          icon={AlertCircleIcon}
          onDismiss={() => engine.clearError()}
        >
          {audioState.error}
        </StatusBanner>
      )}

      {audioState.awaitingMic && (
        <StatusBanner kind="waiting" icon={Mic01Icon}>
          Allow the mic in your browser to start
        </StatusBanner>
      )}

      {audioState.source === 'mic' && audioState.playing && audioState.micHearsNothing && (
        <StatusBanner kind="hint" icon={Mic01Icon}>
          Can&rsquo;t hear any music. Play some out loud near this device.
        </StatusBanner>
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
        paletteId={paletteId}
        onGenrePresetChange={handleGenrePresetChange}
        onTuningChange={handleTuningChange}
      />

      {/* Centered Floating Horizontal Dock (auto-hides on mouse idle) */}
      <div
        className={`dock-anchor${isDockHidden ? ' is-hidden' : ''}`}
        inert={loading}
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
          {/* Audio sources: demo, mic */}
          <div className="dock-pill dock-sources" role="group" aria-label="Audio source">
            {SOURCE_OPTIONS.map((opt) => {
              const active = audioState.source === opt.id;
              const audible = opt.id === 'demo' && active && audioState.demoAudible;
              const micMuted = opt.id === 'mic' && active && !audioState.playing;
              const action = !active
                ? opt.hint
                : opt.id === 'demo'
                  ? `${audible ? 'Pause' : 'Play'} audio`
                  : `${micMuted ? 'Unmute' : 'Mute'} mic`;
              return (
                <button
                  key={opt.id}
                  type="button"
                  className={`dock-btn pressable tabular${active ? ' is-active' : ''}`}
                  onClick={() => handleSourcePress(opt.id)}
                  aria-pressed={active}
                  aria-description={action}
                  data-tip={action}
                  data-tip-key={active ? 'Space' : undefined}
                  tabIndex={dockTabIndex}
                >
                  <Icon icon={audible ? PauseIcon : micMuted ? MicOff01Icon : opt.icon} />
                  {opt.id === 'demo' ? (
                    // Both names share one cell, so the dock keeps its width
                    <span className="swap">
                      <span data-state={audible ? undefined : 'current'} aria-hidden={audible}>
                        {opt.label}
                      </span>
                      <span data-state={audible ? 'current' : undefined} aria-hidden={!audible}>
                        PAUSE AUDIO
                      </span>
                    </span>
                  ) : (
                    <span>{opt.label}</span>
                  )}
                </button>
              );
            })}
          </div>

          <DockMenu
            id="sonic-study-menu"
            label={`Study: ${activeStudy.title}`}
            items={studyItems}
            open={studyMenuOpen}
            onOpenChange={handleStudyMenu}
            tabIndex={dockTabIndex}
          >
            <SwapLabel options={STUDY_OPTIONS} value={activeStudy.id} />
            <Icon icon={ArrowUp01Icon} />
          </DockMenu>

          <div className="dock-pill dock-palette">
            <button
              type="button"
              className="dock-btn dock-color pressable tabular"
              onClick={(e) => {
                const shown = COLOR_OPTIONS.findIndex(({ id }) => id === (autoPalette ? 'auto' : paletteId));
                const next = (shown + 1) % COLOR_OPTIONS.length;
                play('drop', { at: stepAt(next, COLOR_OPTIONS.length, 1.5) });
                showNextColor(e.detail === 0);
                // Otherwise Space would change the color again instead of playing the demo
                if (e.detail > 0) e.currentTarget.blur();
              }}
              aria-label={`Color: ${autoPalette ? 'Auto' : activePalette.label}. Show the next one`}
              data-tip="Next color"
              data-tip-key="P"
              tabIndex={dockTabIndex}
            >
              <SwapLabel options={COLOR_OPTIONS} value={autoPalette ? 'auto' : paletteId} />
              <Icon icon={UnfoldMoreIcon} />
            </button>
          </div>

          <div className="dock-pill dock-tuning">
            <button
              ref={popoverTriggerRef}
              type="button"
              className={`dock-btn is-icon dock-tuning-btn pressable${popoverOpen ? ' is-open' : ''}`}
              onClick={() => {
                play(popoverOpen ? 'collapse' : 'expand');
                onMarkInstant(false);
                setPopoverOpen(!popoverOpen);
              }}
              aria-expanded={popoverOpen}
              aria-controls="sonic-tuning-popover"
              aria-label="Open visual feel and audio controls"
              data-tip="Tweak"
              tabIndex={dockTabIndex}
            >
              <Icon icon={SlidersHorizontalIcon} />
            </button>
          </div>

          {CAN_FULLSCREEN && (
            <div className="dock-pill dock-fullscreen">
              <button
                type="button"
                className="dock-btn is-icon pressable"
                onClick={() => {
                  play(isFullscreen ? 'collapse' : 'expand');
                  void toggleFullscreen();
                }}
                aria-label={isFullscreen ? 'Exit Fullscreen (F)' : 'Enter Fullscreen (F)'}
                data-tip={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
                data-tip-key="F"
                tabIndex={dockTabIndex}
              >
                <Icon icon={isFullscreen ? MINIMIZE_ICON : FullScreenIcon} />
              </button>
            </div>
          )}
        </nav>
      </div>

      <Tooltips />
    </>
  );
}
