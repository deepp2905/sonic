import { useCallback, useEffect, useRef, useState } from 'react';
import ArrowExpand01Icon from '@hugeicons/core-free-icons/ArrowExpand01Icon';
import ArrowShrink01Icon from '@hugeicons/core-free-icons/ArrowShrink01Icon';
import ArrowUp01Icon from '@hugeicons/core-free-icons/ArrowUp01Icon';
import ArrowUpRight01Icon from '@hugeicons/core-free-icons/ArrowUpRight01Icon';
import ComputerIcon from '@hugeicons/core-free-icons/ComputerIcon';
import Mic01Icon from '@hugeicons/core-free-icons/Mic01Icon';
import PauseIcon from '@hugeicons/core-free-icons/PauseIcon';
import PlayIcon from '@hugeicons/core-free-icons/PlayIcon';
import SlidersHorizontalIcon from '@hugeicons/core-free-icons/SlidersHorizontalIcon';
import UnfoldMoreIcon from '@hugeicons/core-free-icons/UnfoldMoreIcon';
import VolumeMute02Icon from '@hugeicons/core-free-icons/VolumeMute02Icon';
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
  type PaletteDefinition,
  type PaletteId,
} from '../theme/palettes';
import {
  STUDIES,
  getStudyByIndex,
  type MembraneVariant,
  type StudyId,
} from '../studies/studies';
import type { AllStudyTweaks, TweakValue } from '../studies/studyTweaks';
import { DockMenu, type DockMenuItem } from './DockMenu';
import { Icon } from './Icon';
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

const SOURCE_OPTIONS = [
  { id: 'demo', label: 'PLAY DEMO', icon: PlayIcon, hint: 'Built-in house, techno and rave tracks' },
  { id: 'device', label: 'DEVICE', icon: ComputerIcon, hint: 'Capture system / tab audio (Spotify, YouTube)' },
  { id: 'mic', label: 'MIC', icon: Mic01Icon, hint: 'Raw microphone input (no browser DSP)' },
] as const;

/** Auto shows a colour wheel, so it reads as "all of them" beside the single palettes */
const AUTO_SWATCH = 'conic-gradient(#ff3b30, #ffb000, #c8ff00, #2fd6c3, #2f6bff, #b14bff, #ff3b30)';

function paletteSwatch(palette: PaletteDefinition): string {
  const { bg, accent } = palette.tokens;
  return palette.family === 'oklch'
    ? buildPaletteGradient(palette.tokens, 135)
    : `linear-gradient(135deg, ${bg} 0%, ${bg} 50%, ${accent} 50%, ${accent} 100%)`;
}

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
  paletteId,
  onPaletteChange,
  autoPalette,
  onAutoPaletteToggle,
  instantSwitch,
  onMarkInstant,
}: LabShellProps) {
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [openMenu, setOpenMenu] = useState<'study' | 'color' | null>(null);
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
    if (popoverOpen || openMenu || dockHovered || dockFocused) {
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
  }, [popoverOpen, openMenu, dockHovered, dockFocused, onMarkInstant]);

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
        // Let Space press a focused panel section, or a dock menu reached by keyboard, instead of muting
        if (target?.closest('.panel-section-toggle') || target?.matches('.dock-menu :focus-visible')) {
          return;
        }
        e.preventDefault();
        void engine.togglePlayOrMute();
        return;
      }

      const lower = e.key.toLowerCase();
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

      if (e.key === 'Escape' && (popoverOpen || openMenu)) {
        e.preventDefault();
        onMarkInstant(true);
        setPopoverOpen(false);
        setOpenMenu(null);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    engine,
    paletteId,
    popoverOpen,
    openMenu,
    onSelectStudy,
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

  const handleStudyMenu = useCallback(
    (open: boolean, viaKeyboard: boolean) => {
      onMarkInstant(viaKeyboard);
      setOpenMenu((current) => (open ? 'study' : current === 'study' ? null : current));
    },
    [onMarkInstant]
  );

  const handleColorMenu = useCallback(
    (open: boolean, viaKeyboard: boolean) => {
      onMarkInstant(viaKeyboard);
      setOpenMenu((current) => (open ? 'color' : current === 'color' ? null : current));
    },
    [onMarkInstant]
  );

  /** Pressing the source in use plays / mutes the demo, or pauses / resumes live input */
  const handleSourcePress = (id: AudioSourceType) => {
    if (id === audioState.source) {
      void engine.togglePlayOrMute();
      return;
    }
    void engine.setSource(id);
    if (id === 'demo' && !engine.getState().demoAudible) void engine.togglePlayOrMute();
  };

  const isDockHidden = dockIdle;
  const dockTabIndex = isDockHidden ? -1 : 0;

  const studyItems: DockMenuItem[] = STUDIES.map((study) => ({
    id: study.id,
    label: `STUDY ${study.index}`,
    detail: study.id.toUpperCase(),
    active: study.index === studyIndex,
    onSelect: () => onSelectStudy(study.index, false),
  }));

  const colorItems: DockMenuItem[] = [
    {
      id: 'auto',
      label: 'AUTO',
      swatch: AUTO_SWATCH,
      active: autoPalette,
      onSelect: () => {
        if (!autoPalette) onAutoPaletteToggle();
      },
    },
    ...dockPalettes.map((palette) => ({
      id: palette.id,
      label: palette.label.toUpperCase(),
      swatch: paletteSwatch(palette),
      active: !autoPalette && palette.id === paletteId,
      onSelect: () => onPaletteChange(palette.id, false),
    })),
  ];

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
            }}
          >
            Deep Patel
            <Icon icon={ArrowUpRight01Icon} size={14} />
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
          <div className="dock-cluster">
            <DockMenu
              id="sonic-study-menu"
              label={`Study: ${activeStudy.title}`}
              items={studyItems}
              open={openMenu === 'study'}
              onOpenChange={handleStudyMenu}
              tabIndex={dockTabIndex}
            >
              <span>STUDY {studyIndex}</span>
              <Icon icon={ArrowUp01Icon} />
            </DockMenu>

            <DockMenu
              id="sonic-color-menu"
              label={`Color palette: ${autoPalette ? 'Auto' : activePalette.label}`}
              items={colorItems}
              open={openMenu === 'color'}
              onOpenChange={handleColorMenu}
              tabIndex={dockTabIndex}
            >
              <span
                className="dock-swatch"
                style={{ background: autoPalette ? AUTO_SWATCH : paletteSwatch(activePalette) }}
                aria-hidden="true"
              />
              <span>{autoPalette ? 'AUTO' : activePalette.label.toUpperCase()}</span>
              <Icon icon={UnfoldMoreIcon} />
            </DockMenu>

            {CAN_FULLSCREEN && (
              <div className="dock-pill dock-fullscreen">
                <button
                  type="button"
                  className={`dock-btn is-icon pressable${isFullscreen ? ' is-open' : ''}`}
                  onClick={() => void toggleFullscreen()}
                  aria-label={isFullscreen ? 'Exit Fullscreen (F)' : 'Enter Fullscreen (F)'}
                  title={isFullscreen ? 'Exit Fullscreen (F)' : 'Fullscreen (F)'}
                  tabIndex={dockTabIndex}
                >
                  <Icon icon={isFullscreen ? ArrowShrink01Icon : ArrowExpand01Icon} />
                </button>
              </div>
            )}
          </div>

          <div className="dock-cluster">
            {/* Audio sources: demo, device, mic (no device on phones and tablets) */}
            <div className="dock-pill dock-sources" role="group" aria-label="Audio source">
              {AVAILABLE_SOURCES.map((opt) => {
                const active = audioState.source === opt.id;
                const canMute = opt.id === 'demo' && active && audioState.demoAudible;
                const paused = opt.id !== 'demo' && active && !audioState.playing;
                const action = !active
                  ? opt.hint
                  : opt.id === 'demo'
                    ? `${canMute ? 'Mute' : 'Play'} demo track (Space)`
                    : `${paused ? 'Resume' : 'Pause'} live audio (Space)`;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    className={`dock-btn pressable tabular${active ? ' is-active' : ''}`}
                    onClick={() => handleSourcePress(opt.id)}
                    aria-pressed={active}
                    title={action}
                    tabIndex={dockTabIndex}
                  >
                    <Icon icon={canMute ? VolumeMute02Icon : paused ? PauseIcon : opt.icon} />
                    <span>{canMute ? 'MUTE DEMO' : opt.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="dock-pill">
              <button
                ref={popoverTriggerRef}
                type="button"
                className={`dock-btn is-icon dock-tuning-btn pressable${popoverOpen ? ' is-open' : ''}`}
                onClick={() => {
                  onMarkInstant(false);
                  setPopoverOpen((v) => !v);
                }}
                aria-expanded={popoverOpen}
                aria-controls="sonic-tuning-popover"
                aria-label="Open visual feel and audio controls"
                title="Controls"
                tabIndex={dockTabIndex}
              >
                <Icon icon={SlidersHorizontalIcon} />
              </button>
            </div>
          </div>
        </nav>
      </div>
    </>
  );
}
